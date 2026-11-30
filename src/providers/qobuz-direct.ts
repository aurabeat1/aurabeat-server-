import { createHash } from 'node:crypto';
import type { Config } from '../config.js';
import type { QobuzProvider, QobuzStream, QobuzTrack, Quality } from '../types.js';
import { UpstreamError } from './http.js';

type JsonRecord = Record<string, unknown>;

const AUTH_RESTRICTION_MARKERS = [
  'unauthenticated',
  'notauthenticated',
  'invalidtoken',
  'tokenexpired',
  'subscription',
  'entitle',
  'sample',
  'preview',
];

const FORMAT_PLANS: Record<Quality, readonly number[]> = {
  LOSSLESS: [27, 7, 6, 5],
  HIGH: [5],
  LOW: [5],
};

interface QobuzDirectStreamCandidate {
  stream: QobuzStream;
  restricted: boolean;
  bitDepth: number;
  sampleRate: number;
}

/**
 * Direct Qobuz API v0.2 provider ported from confih-addon.
 * Requires QOBUZ_APP_SECRET and either QOBUZ_USER_AUTH_TOKEN or QOBUZ_EMAIL + QOBUZ_PASSWORD(_MD5).
 */
export class QobuzDirectProvider implements QobuzProvider {
  private token: string;
  private refreshing?: Promise<void>;

  constructor(private readonly config: Config) {
    this.token = (config.qobuzUserAuthToken ?? '').trim();
  }

  get isConfigured(): boolean {
    const hasSecret = Boolean(this.config.qobuzAppSecret?.trim());
    const hasToken = Boolean(this.token);
    const hasPasswordLogin = Boolean(
      this.config.qobuzEmail?.trim() &&
      (this.config.qobuzPassword?.trim() || this.config.qobuzPasswordMd5?.trim()),
    );
    return hasSecret && (hasToken || hasPasswordLogin);
  }

  async search(query: string, quality: Quality, _atmos: string): Promise<QobuzTrack[]> {
    if (!this.isConfigured) {
      throw new UpstreamError(503, 'Qobuz direct provider is not configured');
    }
    await this.ensureToken();
    const data = await this.request('track/search', { query, limit: '25' }, true);
    const tracksObj = isRecord(data) && isRecord(data.tracks) ? data.tracks : undefined;
    const items = tracksObj && Array.isArray(tracksObj.items) ? tracksObj.items : [];
    return items
      .filter(isRecord)
      .map(item => mapQobuzTrack(item, quality))
      .filter((track): track is QobuzTrack => track !== null);
  }

  async getStream(trackId: string, quality: Quality, _atmos: string): Promise<QobuzStream | null> {
    if (!this.isConfigured) {
      throw new UpstreamError(503, 'Qobuz direct provider is not configured');
    }
    const cleanId = trackId.includes(':') ? trackId.slice(trackId.lastIndexOf(':') + 1) : trackId;
    if (!/^[A-Za-z0-9_-]+$/.test(cleanId)) return null;
    await this.ensureToken();

    const plan = FORMAT_PLANS[quality] ?? FORMAT_PLANS.LOSSLESS;
    let restrictedFallback: QobuzDirectStreamCandidate | null = null;
    let lastError: UpstreamError | null = null;

    for (const formatId of plan) {
      let data: unknown;
      try {
        data = await this.getFileUrl(cleanId, formatId);
      } catch (err) {
        if (err instanceof UpstreamError && (err.status === 404 || err.status === 400)) {
          lastError = err;
          continue;
        }
        throw err;
      }

      if (!isRecord(data)) continue;

      const message = String(data.message ?? data.error ?? '').trim();
      const lowerMessage = message.toLowerCase();
      if (lowerMessage.includes('signature') || lowerMessage.includes('app secret')) {
        throw new UpstreamError(502, 'Qobuz rejected the app secret used to sign the request');
      }
      if (AUTH_RESTRICTION_MARKERS.some(marker => lowerMessage.includes(marker))) {
        throw new UpstreamError(502, message || 'Qobuz refused the stream because the account is not entitled');
      }

      const codes = extractRestrictionCodes(data.restrictions);
      if (codes.length > 0 && codes.every(isAuthRestriction)) {
        throw new UpstreamError(502, `Qobuz refused the stream (${codes.join(', ')})`);
      }

      const url = typeof data.url === 'string' ? data.url.trim() : '';
      if (!url || !/^https:\/\//i.test(url)) {
        lastError = new UpstreamError(404, 'Qobuz returned no stream URL');
        continue;
      }

      if (data.sample === true || url.includes('range=20-30') || url.includes('range%3D20-30')) {
        throw new UpstreamError(502, 'Qobuz returned a 30-second sample instead of the full track');
      }

      const actualFormatId = asPositiveInt(data.format_id) ?? formatId;
      const mimeType = typeof data.mime_type === 'string' ? data.mime_type : '';
      const bitDepth = asPositiveInt(data.bit_depth);
      const samplingRateKhz = asPositiveFloat(data.sampling_rate);
      const stream = buildQobuzStream(url, actualFormatId, mimeType, bitDepth, samplingRateKhz);
      const candidate: QobuzDirectStreamCandidate = {
        stream,
        restricted: codes.length > 0,
        bitDepth: stream.bitDepth ?? 0,
        sampleRate: stream.sampleRate ?? 0,
      };

      if (!candidate.restricted) {
        if (!restrictedFallback || compareRendition(candidate, restrictedFallback) >= 0) {
          return candidate.stream;
        }
        continue;
      }

      if (!restrictedFallback || compareRendition(candidate, restrictedFallback) > 0) {
        restrictedFallback = candidate;
      }
    }

    if (restrictedFallback) {
      return restrictedFallback.stream;
    }
    if (lastError && lastError.status !== 404 && lastError.status !== 400) {
      throw lastError;
    }
    return null;
  }

  private async getFileUrl(trackId: string, formatId: number): Promise<unknown> {
    const secret = this.config.qobuzAppSecret?.trim();
    if (!secret) {
      throw new UpstreamError(503, 'QOBUZ_APP_SECRET is required to sign Qobuz stream URLs');
    }
    const ts = String(Math.floor(Date.now() / 1000));
    const sigInput = `trackgetFileUrlformat_id${formatId}intentstreamtrack_id${trackId}${ts}${secret}`;
    const sig = createHash('md5').update(sigInput).digest('hex');
    return this.request(
      'track/getFileUrl',
      {
        track_id: trackId,
        format_id: String(formatId),
        intent: 'stream',
        request_ts: ts,
        request_sig: sig,
      },
      true,
    );
  }

  private async ensureToken(): Promise<void> {
    if (this.token) return;
    await this.refreshToken();
  }

  private async refreshToken(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = this.loginWithPassword().finally(() => {
      this.refreshing = undefined;
    });
    return this.refreshing;
  }

  private async loginWithPassword(): Promise<void> {
    const email = this.config.qobuzEmail?.trim();
    const md5Pass =
      this.config.qobuzPasswordMd5?.trim() ||
      (this.config.qobuzPassword
        ? createHash('md5').update(this.config.qobuzPassword).digest('hex')
        : '');

    if (!email || !md5Pass) {
      throw new UpstreamError(502, 'Qobuz user_auth_token is missing or expired and no email/password is configured');
    }

    const data = await this.request(
      'user/login',
      {
        email,
        password: md5Pass,
        app_id: this.config.qobuzAppId,
      },
      false,
    );

    if (!isRecord(data) || typeof data.user_auth_token !== 'string' || !data.user_auth_token.trim()) {
      throw new UpstreamError(502, 'Qobuz login did not return a user_auth_token');
    }
    this.token = data.user_auth_token.trim();
  }

  private async request(
    endpoint: string,
    params: Record<string, string>,
    auth: boolean,
    allowRefresh = true,
  ): Promise<unknown> {
    const base = this.config.qobuzDirectBaseUrl.endsWith('/')
      ? this.config.qobuzDirectBaseUrl
      : `${this.config.qobuzDirectBaseUrl}/`;
    const url = new URL(endpoint.replace(/^\/+/, ''), base);
    url.searchParams.set('app_id', this.config.qobuzAppId);
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, value);
    }

    const maxAttempts = Math.max(this.config.upstreamRetries ?? 1, 2);
    let lastError: unknown;

    for (let attempt = 0; attempt <= maxAttempts; attempt += 1) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), Math.max(this.config.requestTimeoutMs, 10000));
      try {
        const headers: Record<string, string> = {
          accept: 'application/json',
          'x-app-id': this.config.qobuzAppId,
        };
        if (auth && this.token) {
          headers['x-user-auth-token'] = this.token;
        }

        const response = await fetch(url, { headers, signal: controller.signal });

        if (response.status === 401 && auth && allowRefresh && this.config.qobuzEmail) {
          await this.refreshToken();
          return this.request(endpoint, params, auth, false);
        }

        let body: unknown;
        try {
          body = await response.json();
        } catch {
          throw new UpstreamError(502, 'Qobuz returned invalid JSON');
        }

        if (!response.ok) {
          const msg = isRecord(body) ? String(body.message ?? body.error ?? '') : '';
          if (response.status === 404) throw new UpstreamError(404, msg || 'Not held by Qobuz');
          if (response.status === 400) throw new UpstreamError(400, msg || 'Qobuz bad request');
          if (response.status === 401 || response.status === 403) {
            throw new UpstreamError(502, msg || `Qobuz auth rejected (HTTP ${response.status})`);
          }
          const retryable = response.status === 429 || response.status >= 500;
          const err = new UpstreamError(response.status === 429 ? 503 : 502, msg || `Qobuz HTTP ${response.status}`);
          if (!retryable || attempt >= maxAttempts) throw err;
          lastError = err;
        } else if (isRecord(body) && body.status === 'error') {
          const msg = String(body.message ?? body.error ?? 'Qobuz error');
          throw new UpstreamError(502, msg);
        } else {
          return body;
        }
      } catch (error) {
        lastError = error;
        if (error instanceof UpstreamError && error.status !== 502 && error.status !== 503) {
          throw error;
        }
        if (attempt >= maxAttempts) {
          throw error instanceof UpstreamError ? error : new UpstreamError(502, 'Qobuz request failed');
        }
      } finally {
        clearTimeout(timeout);
      }

      await delay(200 * (2 ** attempt) + Math.floor(Math.random() * 100));
    }

    throw lastError instanceof UpstreamError ? lastError : new UpstreamError(502, 'Qobuz request failed');
  }
}

function mapQobuzTrack(item: JsonRecord, requestedQuality: Quality): QobuzTrack | null {
  const id = item.id;
  const rawTitle = typeof item.title === 'string' ? item.title.trim() : '';
  if ((typeof id !== 'number' && typeof id !== 'string') || !rawTitle) return null;
  if (item.streamable === false) return null;

  const version = typeof item.version === 'string' ? item.version.trim() : '';
  const title = version && !rawTitle.toLowerCase().includes(version.toLowerCase())
    ? `${rawTitle} (${version})`
    : rawTitle;

  const performer = isRecord(item.performer) ? item.performer : undefined;
  const album = isRecord(item.album) ? item.album : undefined;
  const albumArtist = album && isRecord(album.artist) ? album.artist : undefined;
  const artist =
    (performer && typeof performer.name === 'string' && performer.name.trim()) ||
    (albumArtist && typeof albumArtist.name === 'string' && albumArtist.name.trim()) ||
    undefined;

  const image = album && isRecord(album.image) ? album.image : undefined;
  const artworkURL = pickArtwork(image);

  const bitDepth = asPositiveInt(item.maximum_bit_depth);
  let hires = Boolean(item.hires_streamable || item.hires);
  if (bitDepth !== undefined && bitDepth < 24) {
    hires = false;
  }

  const isLossyTier = requestedQuality === 'HIGH' || requestedQuality === 'LOW';
  const format = isLossyTier ? 'mp3' : 'flac';
  const audioQuality = isLossyTier
    ? 'MP3_320'
    : hires
      ? 'HI_RES_LOSSLESS'
      : 'LOSSLESS';

  return {
    upstreamId: String(id),
    title,
    artist,
    album: album && typeof album.title === 'string' ? album.title.trim() || undefined : undefined,
    duration: asPositiveInt(item.duration),
    artworkURL,
    format,
    audioQuality,
  };
}

function buildQobuzStream(
  url: string,
  formatId: number,
  mimeType: string,
  bitDepth?: number,
  samplingRateKhz?: number,
): QobuzStream {
  const mime = mimeType.toLowerCase();
  const isMp3 = formatId === 5 || mime.includes('mpeg') || mime.includes('mp3');
  const sampleRate = rateHz(samplingRateKhz);
  const resolvedBitDepth = bitDepth ?? (formatId === 5 || formatId === 6 ? 16 : formatId === 7 || formatId === 27 ? 24 : undefined);

  if (isMp3) {
    return {
      url,
      format: 'mp3',
      codec: 'mp3',
      container: 'mp3',
      quality: formatLabel('MP3', 16, sampleRate ?? 44_100, 'MP3 320 kbps'),
      sampleRate: sampleRate ?? 44_100,
      bitDepth: 16,
      bitrate: 320_000,
      manifest: 'none',
      encrypted: false,
    };
  }

  const isHires = (resolvedBitDepth ?? 0) >= 24 || (sampleRate ?? 0) > 48_000;
  const prefix = isHires ? 'Hi-Res' : 'Lossless';
  return {
    url,
    format: 'flac',
    codec: 'flac',
    container: 'flac',
    quality: formatLabel(prefix, resolvedBitDepth, sampleRate),
    sampleRate,
    bitDepth: resolvedBitDepth,
    manifest: 'none',
    encrypted: false,
  };
}

function formatLabel(prefix: string, bitDepth?: number, sampleRate?: number, fallback?: string): string {
  if (bitDepth && sampleRate) {
    const khz = Number((sampleRate / 1000).toFixed(2));
    return `${prefix} · ${bitDepth}-bit / ${khz} kHz`;
  }
  return fallback ?? prefix;
}

function rateHz(khz?: number): number | undefined {
  if (!khz || khz <= 0) return undefined;
  return khz < 1000 ? Math.round(khz * 1000) : Math.round(khz);
}

function pickArtwork(image?: JsonRecord): string | undefined {
  if (!image) return undefined;
  for (const key of ['large', 'small', 'thumbnail']) {
    const val = image[key];
    if (typeof val === 'string' && /^https?:\/\//i.test(val)) return val;
  }
  return undefined;
}

function extractRestrictionCodes(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const codes: string[] = [];
  for (const entry of raw) {
    const code = isRecord(entry) ? (entry.code ?? entry.name) : entry;
    if (typeof code === 'string' && code.trim()) codes.push(code.trim());
  }
  return codes;
}

function isAuthRestriction(code: string): boolean {
  const lower = code.toLowerCase();
  if (lower.includes('rightholder') || lower.includes('formatavailability')) return false;
  return AUTH_RESTRICTION_MARKERS.some(marker => lower.includes(marker));
}

function compareRendition(a: QobuzDirectStreamCandidate, b: QobuzDirectStreamCandidate): number {
  if (a.bitDepth !== b.bitDepth) return a.bitDepth - b.bitDepth;
  return a.sampleRate - b.sampleRate;
}

function asPositiveInt(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.round(value);
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed > 0) return Math.round(parsed);
  }
  return undefined;
}

function asPositiveFloat(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null;
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
