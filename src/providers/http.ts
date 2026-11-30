import type { Config } from '../config.js';
import type { QobuzProvider, QobuzStream, QobuzTrack, Quality } from '../types.js';

export class UpstreamError extends Error { constructor(public readonly status: number, message: string) { super(message); } }

/**
 * Adapter for an authorized, documented JSON provider. Endpoint paths are
 * explicit configuration; this class does not guess or scrape routes.
 * Expected search JSON: { tracks: QobuzTrack[] } or QobuzTrack[].
 * Expected stream JSON: QobuzStream.
 */
export class HttpQobuzProvider implements QobuzProvider {
  constructor(private readonly config: Config) {
    if (!config.apiBaseUrl || !config.searchPath || !config.streamPath) throw new Error('HTTP provider requires QOBUZ_API_BASE_URL, QOBUZ_SEARCH_PATH, and QOBUZ_STREAM_PATH');
  }

  async search(query: string, quality: Quality, atmos: string): Promise<QobuzTrack[]> {
    const body = await this.request(this.config.searchPath!, { q: query, quality, atmos });
    const raw = Array.isArray(body) ? body : (body as { tracks?: unknown }).tracks;
    if (!Array.isArray(raw)) throw new UpstreamError(502, 'provider search response is malformed');
    return raw.filter(isTrack);
  }

  async getStream(trackId: string, quality: Quality, atmos: string): Promise<QobuzStream | null> {
    const cleanId = trackId.includes(':') ? trackId.slice(trackId.lastIndexOf(':') + 1) : trackId;
    const path = this.config.streamPath!.replace('{id}', encodeURIComponent(cleanId));
    const body = await this.request(path, { quality, atmos });
    return sanitizeStream(body);
  }

  private async request(path: string, params: Record<string, string>): Promise<unknown> {
    const url = new URL(path, this.config.apiBaseUrl);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const headers: Record<string, string> = { accept: 'application/json' };
    if (this.config.apiToken) headers.authorization = `Bearer ${this.config.apiToken}`;

    let lastError: unknown;
    const maxAttempts = Math.max(this.config.upstreamRetries ?? 1, 2);
    for (let attempt = 0; attempt <= maxAttempts; attempt += 1) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), this.config.requestTimeoutMs);
      try {
        const response = await fetch(url, { headers, signal: controller.signal });
        if (response.status === 404) throw new UpstreamError(404, 'provider track not found');
        if (response.status === 429) {
          const err = new UpstreamError(503, 'provider rate limited');
          if (attempt >= maxAttempts) throw err;
          lastError = err;
          await delay(200 * (2 ** attempt) + Math.floor(Math.random() * 100));
          continue;
        }
        if (!response.ok) {
          if (response.status === 401 || response.status === 403) {
            throw new UpstreamError(502, `provider authentication failed (HTTP ${response.status})`);
          }
          const retryable = response.status >= 500 || response.status === 408;
          const mappedStatus = response.status === 503 ? 503 : 502;
          const err = new UpstreamError(mappedStatus, `provider returned HTTP ${response.status}`);
          if (!retryable || attempt >= maxAttempts) throw err;
          lastError = err;
          await delay(200 * (2 ** attempt) + Math.floor(Math.random() * 100));
          continue;
        }
        try {
          return await response.json();
        } catch {
          const err = new UpstreamError(502, 'provider returned invalid JSON');
          if (attempt >= maxAttempts) throw err;
          lastError = err;
          await delay(200 * (2 ** attempt) + Math.floor(Math.random() * 100));
          continue;
        }
      } catch (error) {
        lastError = error;
        if (error instanceof UpstreamError) {
          if (error.status !== 502 && error.status !== 503) throw error;
        }
      } finally {
        clearTimeout(timeout);
      }
      if (attempt < maxAttempts) {
        await delay(200 * (2 ** attempt) + Math.floor(Math.random() * 100));
      }
    }
    throw lastError instanceof UpstreamError ? lastError : new UpstreamError(502, 'provider request failed');
  }
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null; }
function isTrack(value: unknown): value is QobuzTrack {
  return isRecord(value) && typeof value.upstreamId === 'string' && typeof value.title === 'string';
}
function sanitizeStream(value: unknown): QobuzStream | null {
  if (!isRecord(value) || typeof value.url !== 'string' || !/^https:\/\//i.test(value.url)) return null;
  // Never accept an upstream-claimed `audio.atmosVerified = true` blindly;
  // map raw fields so local inspection / normalizeTrack rules apply uniformly.
  return {
    url: value.url,
    format: typeof value.format === 'string' ? value.format : undefined,
    quality: typeof value.quality === 'string' ? value.quality : undefined,
    codec: typeof value.codec === 'string' ? value.codec : undefined,
    container: typeof value.container === 'string' ? value.container : undefined,
    manifest: value.manifest === 'hls' || value.manifest === 'dash' ? value.manifest : value.manifest === 'none' ? 'none' : undefined,
    encrypted: value.encrypted === true,
    sampleRate: typeof value.sampleRate === 'number' ? value.sampleRate : undefined,
    bitDepth: typeof value.bitDepth === 'number' ? value.bitDepth : undefined,
    channels: typeof value.channels === 'number' ? value.channels : undefined,
    bitrate: typeof value.bitrate === 'number' ? value.bitrate : undefined,
    duration: typeof value.duration === 'number' ? value.duration : undefined,
    audioMode: typeof value.audioMode === 'string' ? value.audioMode : undefined,
    audioModes: Array.isArray(value.audioModes) ? value.audioModes.filter((x): x is string => typeof x === 'string') : undefined,
    atmos: typeof value.atmos === 'boolean' ? value.atmos : undefined,
  };
}
