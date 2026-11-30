import { createHash } from 'node:crypto';
import type { Config } from '../config.js';
import { TtlCache } from '../cache.js';
import type { QobuzProvider, QobuzStream, QobuzTrack, Quality } from '../types.js';
import { UpstreamError } from './http.js';

type JsonRecord = Record<string, unknown>;

const QUALITY_PLANS: Record<Quality, readonly string[]> = {
  LOSSLESS: ['HI_RES_LOSSLESS', 'LOSSLESS', 'HIGH'],
  HIGH: ['HIGH', 'LOW'],
  LOW: ['LOW'],
};

const ATMOS_QUALITIES = ['LOSSLESS', 'HIGH', 'LOW', 'HI_RES_LOSSLESS'] as const;

export const tidalDashManifestCache = new TtlCache<string>(2 * 60 * 60 * 1000);

/**
 * Direct Tidal API v1 provider ported from confih-addon.
 * Supports Hi-Res FLAC (BTS & MPEG-DASH), CD Lossless, AAC, and Dolby Atmos (E-AC-3 JOC / AC-4).
 */
export class TidalProvider implements QobuzProvider {
  private accessToken: string;
  private refreshTokenValue: string;
  private expiresAt = 0;
  private refreshing?: Promise<void>;

  constructor(private readonly config: Config) {
    this.accessToken = (config.tidalAccessToken ?? '').trim();
    this.refreshTokenValue = (config.tidalRefreshToken ?? '').trim();
  }

  get isConfigured(): boolean {
    const hasAccess = Boolean(this.accessToken);
    const hasRefresh = Boolean(this.refreshTokenValue && this.config.tidalClientSecret?.trim());
    return hasAccess || hasRefresh;
  }

  async search(query: string, quality: Quality, atmos: string): Promise<QobuzTrack[]> {
    if (!this.isConfigured) {
      throw new UpstreamError(503, 'Tidal direct provider is not configured');
    }
    const data = await this.request('search/tracks', {
      query,
      limit: '25',
      offset: '0',
    });
    const items = isRecord(data) && Array.isArray(data.items) ? data.items : [];
    const mapped = items
      .filter(isRecord)
      .map(item => mapTidalTrack(item, quality))
      .filter((track): track is QobuzTrack => track !== null);

    const normAtmos = atmos.trim().toLowerCase();
    if (normAtmos === 'true') {
      const atmosOnly = mapped.filter(t => t.atmos === true || t.audioModes?.includes('DOLBY_ATMOS'));
      return atmosOnly;
    }
    if (normAtmos === 'false') {
      const nonAtmos = mapped.filter(t => t.atmos !== true);
      return nonAtmos.length > 0 ? nonAtmos : mapped;
    }
    return mapped;
  }

  async getStream(trackId: string, quality: Quality, atmos: string): Promise<QobuzStream | null> {
    if (!this.isConfigured) {
      throw new UpstreamError(503, 'Tidal direct provider is not configured');
    }
    const cleanId = trackId.includes(':') ? trackId.slice(trackId.lastIndexOf(':') + 1) : trackId;
    if (!/^[A-Za-z0-9_-]+$/.test(cleanId)) return null;

    const normAtmos = atmos.trim().toLowerCase();
    const requireAtmos = normAtmos === 'true';
    const preferAtmos = requireAtmos || (normAtmos !== 'false' && quality === 'LOSSLESS');
    const endpoints = [
      `tracks/${encodeURIComponent(cleanId)}/playbackinfopostpaywall`,
      `tracks/${encodeURIComponent(cleanId)}/playbackinfo`,
    ];

    let lastError: unknown;

    if (preferAtmos) {
      for (const ep of endpoints) {
        for (const tidalQuality of ATMOS_QUALITIES) {
          try {
            const data = await this.request(ep, {
              playbackmode: 'STREAM',
              assetpresentation: 'FULL',
              audioquality: tidalQuality,
              audioMode: 'DOLBY_ATMOS',
            });
            if (isRecord(data)) {
              const stream = this.parsePlaybackInfo(data, tidalQuality);
              if (stream) return stream;
            }
          } catch (err) {
            if (err instanceof UpstreamError && err.status === 404) continue;
            lastError = err;
          }
        }
      }
      if (requireAtmos) return null;
    }

    const plan = QUALITY_PLANS[quality] ?? QUALITY_PLANS.LOSSLESS;
    for (const ep of endpoints) {
      for (const tidalQuality of plan) {
        try {
          const data = await this.request(ep, {
            playbackmode: 'STREAM',
            assetpresentation: 'FULL',
            audioquality: tidalQuality,
          });
          if (isRecord(data)) {
            const stream = this.parsePlaybackInfo(data, tidalQuality);
            if (stream) return stream;
          }
        } catch (err) {
          if (err instanceof UpstreamError && err.status === 404) {
            lastError = err;
            continue;
          }
          lastError = err;
        }
      }
    }

    if (lastError instanceof UpstreamError && lastError.status !== 404) {
      throw lastError;
    }
    return null;
  }

  private parsePlaybackInfo(data: JsonRecord, requestedQuality: string): QobuzStream | null {
    const manifestB64 = typeof data.manifest === 'string' ? data.manifest.trim() : '';
    const mimeType = typeof data.manifestMimeType === 'string' ? data.manifestMimeType.trim().toLowerCase() : '';
    if (!manifestB64) return null;

    const audioQuality = String(data.audioQuality ?? requestedQuality).toUpperCase();
    const audioMode = String(data.audioMode ?? '').toUpperCase();
    let isAtmos = audioMode === 'DOLBY_ATMOS';
    let bitDepth = asPositiveInt(data.bitDepth);
    let sampleRate = asPositiveInt(data.sampleRate);

    let rawManifest: string;
    try {
      rawManifest = Buffer.from(manifestB64, 'base64').toString('utf8');
    } catch {
      throw new UpstreamError(502, 'Tidal returned malformed base64 manifest');
    }

    if (mimeType.includes('vnd.tidal.bts')) {
      let bts: unknown;
      try {
        bts = JSON.parse(rawManifest);
      } catch {
        throw new UpstreamError(502, 'Tidal BTS manifest was invalid JSON');
      }
      if (!isRecord(bts)) return null;
      const encryption = String(bts.encryptionType ?? 'NONE').toUpperCase();
      if (encryption !== 'NONE') {
        throw new UpstreamError(502, 'Tidal returned an encrypted stream');
      }
      const urls = Array.isArray(bts.urls) ? bts.urls : [];
      const streamUrl = typeof urls[0] === 'string' ? urls[0].trim() : '';
      if (!streamUrl || !/^https:\/\//i.test(streamUrl)) return null;

      const codecRaw = String(bts.codecs ?? 'flac').toLowerCase();
      const resolved = resolveCodecMetadata(codecRaw, audioQuality, bitDepth, sampleRate, asPositiveInt(bts.bitrate), isAtmos);
      isAtmos = resolved.isAtmos;
      bitDepth = resolved.bitDepth;
      sampleRate = resolved.sampleRate;

      return {
        url: streamUrl,
        format: resolved.codec,
        codec: resolved.codec,
        container: resolved.container,
        quality: formatTidalLabel(resolved.codec, bitDepth, sampleRate, audioQuality, isAtmos),
        sampleRate,
        bitDepth,
        bitrate: resolved.bitrate,
        manifest: 'none',
        encrypted: false,
        ...(isAtmos ? { audioMode: 'DOLBY_ATMOS', audioModes: ['DOLBY_ATMOS'], atmos: true } : {}),
      };
    }

    if (mimeType.includes('dash+xml') || rawManifest.trimStart().startsWith('<')) {
      const parsed = parseMpdMetadata(rawManifest);
      if (!sampleRate && parsed.sampleRate) {
        sampleRate = parsed.sampleRate;
      }
      const mpdCodec = (parsed.codec ?? '').toLowerCase();
      const resolved = resolveCodecMetadata(
        mpdCodec || 'flac',
        audioQuality,
        bitDepth,
        sampleRate,
        undefined,
        isAtmos,
        true,
      );
      isAtmos = resolved.isAtmos;
      bitDepth = resolved.bitDepth;
      sampleRate = resolved.sampleRate;
      const label = formatTidalLabel(resolved.codec, bitDepth, sampleRate, audioQuality, isAtmos);

      if (parsed.directUrl && /^https:\/\//i.test(parsed.directUrl)) {
        return {
          url: parsed.directUrl,
          format: resolved.codec,
          codec: resolved.codec,
          container: resolved.container,
          quality: label,
          sampleRate,
          bitDepth,
          bitrate: resolved.bitrate,
          manifest: 'none',
          encrypted: false,
          ...(isAtmos ? { audioMode: 'DOLBY_ATMOS', audioModes: ['DOLBY_ATMOS'], atmos: true } : {}),
        };
      }

      const manifestId = createHash('sha256').update(rawManifest).digest('hex').slice(0, 32);
      tidalDashManifestCache.set(manifestId, rawManifest);
      const base = (this.config.appBaseUrl ?? 'https://aurabeat-server.vercel.app').replace(/\/$/, '');
      return {
        url: `${base}/dash/${manifestId}.mpd`,
        format: resolved.codec,
        codec: resolved.codec,
        container: resolved.container,
        quality: label,
        sampleRate,
        bitDepth,
        bitrate: resolved.bitrate,
        manifest: 'dash',
        encrypted: false,
        ...(isAtmos ? { audioMode: 'DOLBY_ATMOS', audioModes: ['DOLBY_ATMOS'], atmos: true } : {}),
      };
    }

    throw new UpstreamError(502, `Unsupported Tidal manifest type: ${mimeType}`);
  }

  private async ensureAccessToken(): Promise<void> {
    const nowSec = Date.now() / 1000;
    if (this.accessToken && (this.expiresAt === 0 || nowSec < this.expiresAt - 120)) {
      return;
    }
    if (!this.refreshTokenValue || !this.config.tidalClientSecret?.trim()) {
      if (this.accessToken) return;
      throw new UpstreamError(503, 'Tidal access token is missing and refresh credentials are not configured');
    }
    await this.refreshAccessToken();
  }

  private async refreshAccessToken(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = this.performRefresh().finally(() => {
      this.refreshing = undefined;
    });
    return this.refreshing;
  }

  private async performRefresh(): Promise<void> {
    const secret = this.config.tidalClientSecret?.trim();
    if (!this.refreshTokenValue || !secret) {
      throw new UpstreamError(502, 'Tidal refresh_token or client_secret is missing');
    }
    const body = new URLSearchParams({
      client_id: this.config.tidalClientId,
      client_secret: secret,
      refresh_token: this.refreshTokenValue,
      grant_type: 'refresh_token',
      scope: 'r_usr w_usr w_sub',
    });

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), Math.max(this.config.requestTimeoutMs, 10000));
    try {
      const response = await fetch(`${this.config.tidalAuthBaseUrl.replace(/\/$/, '')}/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body,
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new UpstreamError(502, `Tidal OAuth refresh failed (HTTP ${response.status})`);
      }
      const data = await response.json();
      if (!isRecord(data) || typeof data.access_token !== 'string' || !data.access_token.trim()) {
        throw new UpstreamError(502, 'Tidal OAuth refresh returned no access_token');
      }
      this.accessToken = data.access_token.trim();
      if (typeof data.refresh_token === 'string' && data.refresh_token.trim()) {
        this.refreshTokenValue = data.refresh_token.trim();
      }
      const expiresIn = asPositiveInt(data.expires_in) ?? 86400;
      this.expiresAt = Date.now() / 1000 + expiresIn;
    } finally {
      clearTimeout(timeout);
    }
  }

  private async request(
    endpoint: string,
    params: Record<string, string>,
    allowRefresh = true,
  ): Promise<unknown> {
    await this.ensureAccessToken();
    const base = this.config.tidalApiBaseUrl.endsWith('/')
      ? this.config.tidalApiBaseUrl
      : `${this.config.tidalApiBaseUrl}/`;
    const url = new URL(endpoint.replace(/^\/+/, ''), base);
    url.searchParams.set('countryCode', this.config.tidalCountryCode);
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, value);
    }

    const maxAttempts = Math.max(this.config.upstreamRetries ?? 1, 2);
    let lastError: unknown;

    for (let attempt = 0; attempt <= maxAttempts; attempt += 1) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), Math.max(this.config.requestTimeoutMs, 10000));
      try {
        const response = await fetch(url, {
          headers: {
            accept: 'application/json',
            authorization: `Bearer ${this.accessToken}`,
          },
          signal: controller.signal,
        });

        if (response.status === 404) {
          throw new UpstreamError(404, 'Track not found on Tidal');
        }

        if (response.status === 401 || response.status === 403) {
          const errBody = await response.json().catch(() => ({}));
          const subStatus = isRecord(errBody) ? errBody.subStatus : undefined;
          const userMsg = isRecord(errBody) ? String(errBody.userMessage ?? '') : '';
          if (subStatus === 4005 || subStatus === 4034 || /not ready|capabilities/i.test(userMsg)) {
            throw new UpstreamError(404, `Tidal track unavailable: ${userMsg}`);
          }
          if (allowRefresh && this.refreshTokenValue && this.config.tidalClientSecret?.trim()) {
            await this.refreshAccessToken();
            return this.request(endpoint, params, false);
          }
          throw new UpstreamError(502, `Tidal auth rejected (HTTP ${response.status})`);
        }

        if (response.status === 429 || response.status >= 500) {
          const err = new UpstreamError(response.status === 429 ? 503 : 502, `Tidal HTTP ${response.status}`);
          if (attempt >= maxAttempts) throw err;
          lastError = err;
        } else if (!response.ok) {
          throw new UpstreamError(400, `Unexpected Tidal response (HTTP ${response.status})`);
        } else {
          try {
            return await response.json();
          } catch {
            throw new UpstreamError(502, 'Tidal returned invalid JSON');
          }
        }
      } catch (error) {
        lastError = error;
        if (error instanceof UpstreamError && error.status !== 502 && error.status !== 503) {
          throw error;
        }
        if (attempt >= maxAttempts) {
          throw error instanceof UpstreamError ? error : new UpstreamError(502, 'Tidal request failed');
        }
      } finally {
        clearTimeout(timeout);
      }

      await delay(200 * (2 ** attempt) + Math.floor(Math.random() * 100));
    }

    throw lastError instanceof UpstreamError ? lastError : new UpstreamError(502, 'Tidal request failed');
  }
}

function mapTidalTrack(item: JsonRecord, requestedQuality: Quality): QobuzTrack | null {
  const rawId = item.id;
  const rawTitle = typeof item.title === 'string' ? item.title.trim() : '';
  if ((typeof rawId !== 'number' && typeof rawId !== 'string') || !rawTitle) return null;
  if (item.allowStreaming === false || item.streamReady === false) return null;

  const version = typeof item.version === 'string' ? item.version.trim() : '';
  const title = version && !rawTitle.toLowerCase().includes(version.toLowerCase())
    ? `${rawTitle} (${version})`
    : rawTitle;

  let artist: string | undefined;
  if (isRecord(item.artist) && typeof item.artist.name === 'string' && item.artist.name.trim()) {
    artist = item.artist.name.trim();
  } else if (Array.isArray(item.artists)) {
    const names = item.artists
      .filter(isRecord)
      .map(a => (typeof a.name === 'string' ? a.name.trim() : ''))
      .filter(Boolean);
    if (names.length > 0) artist = names.join(', ');
  }

  const albumObj = isRecord(item.album) ? item.album : undefined;
  const albumTitle = albumObj && typeof albumObj.title === 'string' ? albumObj.title.trim() || undefined : undefined;
  const coverUuid = albumObj && typeof albumObj.cover === 'string' ? albumObj.cover.trim().replace(/-/g, '/') : '';
  const artworkURL = coverUuid ? `https://resources.tidal.com/images/${coverUuid}/640x640.jpg` : undefined;

  const audioQualityRaw = String(item.audioQuality ?? 'LOSSLESS').toUpperCase();
  const mediaMeta = isRecord(item.mediaMetadata) ? item.mediaMetadata : undefined;
  const tags = mediaMeta && Array.isArray(mediaMeta.tags) ? mediaMeta.tags.map(t => String(t)) : [];
  const hires =
    tags.includes('HIRES_LOSSLESS') ||
    tags.includes('HI_RES_LOSSLESS') ||
    audioQualityRaw === 'HI_RES_LOSSLESS' ||
    audioQualityRaw === 'HI_RES';

  const modesRaw = Array.isArray(item.audioModes) ? item.audioModes.map(m => String(m).toUpperCase()).filter(Boolean) : ['STEREO'];
  const isAtmos = modesRaw.includes('DOLBY_ATMOS');

  const isLossyTier = requestedQuality === 'HIGH' || requestedQuality === 'LOW';
  const format = isLossyTier ? 'aac' : isAtmos ? 'eac3' : 'flac';
  const audioQuality = isLossyTier
    ? 'AAC_320'
    : isAtmos
      ? 'DOLBY_ATMOS'
      : hires
        ? 'HI_RES_LOSSLESS'
        : 'LOSSLESS';

  return {
    upstreamId: String(rawId),
    title,
    artist,
    album: albumTitle,
    duration: asPositiveInt(item.duration),
    artworkURL,
    format,
    audioQuality,
    audioModes: modesRaw,
    atmos: isAtmos ? true : undefined,
  };
}

function resolveCodecMetadata(
  codecRaw: string,
  audioQuality: string,
  bitDepth?: number,
  sampleRate?: number,
  bitrate?: number,
  isAtmos = false,
  isDash = false,
): { codec: string; container: string; bitDepth?: number; sampleRate?: number; bitrate?: number; isAtmos: boolean } {
  if (codecRaw.includes('eac3') || codecRaw.includes('ec-3') || codecRaw.includes('ec3')) {
    return {
      codec: 'eac3',
      container: 'm4a',
      sampleRate: sampleRate ?? 48_000,
      bitDepth: bitDepth ?? 16,
      bitrate: bitrate ?? 768_000,
      isAtmos: true,
    };
  }
  if (codecRaw.includes('ac-4') || codecRaw.includes('ac4')) {
    return {
      codec: 'ac4',
      container: 'm4a',
      sampleRate: sampleRate ?? 48_000,
      bitDepth: bitDepth ?? 16,
      bitrate: bitrate ?? 448_000,
      isAtmos: true,
    };
  }
  if (codecRaw.includes('flac')) {
    const resolvedBitDepth = bitDepth ?? (audioQuality.includes('HI_RES') || (sampleRate ?? 0) > 48_000 ? 24 : 16);
    const resolvedSampleRate = sampleRate ?? (isDash && resolvedBitDepth >= 24 ? 96_000 : 44_100);
    return {
      codec: 'flac',
      container: 'flac',
      bitDepth: resolvedBitDepth,
      sampleRate: resolvedSampleRate,
      bitrate: undefined,
      isAtmos,
    };
  }
  return {
    codec: 'aac',
    container: 'm4a',
    sampleRate: sampleRate ?? 44_100,
    bitDepth: bitDepth ?? 16,
    bitrate: bitrate ?? 320_000,
    isAtmos,
  };
}

function formatTidalLabel(
  codec: string,
  bitDepth: number | undefined,
  sampleRate: number | undefined,
  audioQuality: string,
  isAtmos: boolean,
): string {
  if (isAtmos || codec === 'eac3' || codec === 'ac4') {
    const details: string[] = [];
    if (codec === 'eac3') details.push('E-AC-3 JOC');
    else if (codec === 'ac4') details.push('AC-4');
    if (sampleRate) details.push(`${Number((sampleRate / 1000).toFixed(2))} kHz`);
    return details.length > 0 ? `Dolby Atmos (${details.join(' · ')})` : 'Dolby Atmos';
  }
  if (codec !== 'flac') {
    return 'AAC 320 kbps';
  }
  const isHires = (bitDepth ?? 0) >= 24 || (sampleRate ?? 0) > 48_000 || audioQuality.includes('HI_RES');
  const prefix = isHires ? 'Hi-Res' : 'Lossless';
  if (bitDepth && sampleRate) {
    return `${prefix} · ${bitDepth}-bit / ${Number((sampleRate / 1000).toFixed(2))} kHz`;
  }
  return prefix;
}

function parseMpdMetadata(mpdXml: string): { directUrl?: string; sampleRate?: number; codec?: string } {
  let sampleRate: number | undefined;
  let codec: string | undefined;
  const repMatch = /<Representation\b([^>]*)>/i.exec(mpdXml);
  if (repMatch) {
    const attrs = repMatch[1];
    const srMatch = /audioSamplingRate=["'](\d+)["']/i.exec(attrs);
    if (srMatch) sampleRate = Number(srMatch[1]);
    const codecMatch = /codecs=["']([^"']+)["']/i.exec(attrs);
    if (codecMatch) codec = codecMatch[1].toLowerCase();
  }
  const hasSegmentTemplate = /<SegmentTemplate\b/i.test(mpdXml);
  const baseUrls: string[] = [];
  const baseUrlRegex = /<BaseURL[^>]*>([^<]+)<\/BaseURL>/gi;
  let match: RegExpExecArray | null;
  while ((match = baseUrlRegex.exec(mpdXml)) !== null) {
    const text = match[1].trim();
    if (/^https?:\/\//i.test(text)) baseUrls.push(text);
  }
  const directUrl = !hasSegmentTemplate && baseUrls.length === 1 ? baseUrls[0] : undefined;
  return { directUrl, sampleRate, codec };
}

function asPositiveInt(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.round(value);
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed > 0) return Math.round(parsed);
  }
  return undefined;
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null;
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
