import type { Config } from '../config.js';
import type {
  ProviderCapabilities,
  ProviderHealth,
  QobuzProvider,
  QobuzStream,
  QobuzTrack,
  Quality,
} from '../types.js';
import { validateExternalUrl } from '../audio/audio-validation.js';
import { UpstreamError } from './http.js';

export type JsonRecord = Record<string, unknown>;

export function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function cleanTrackId(trackId: string): string {
  return trackId.includes(':') ? trackId.slice(trackId.lastIndexOf(':') + 1) : trackId;
}

export function isSafeHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  return validateExternalUrl(value, { allowHttp: false, allowPrivate: false }).valid;
}

export class ProviderCircuitBreaker {
  private failures = 0;
  private openedAt = 0;

  constructor(
    private readonly failureThreshold = 3,
    private readonly cooldownMs = 60_000,
  ) {}

  isOpen(now = Date.now()): boolean {
    if (this.failures < this.failureThreshold) return false;
    if (now - this.openedAt >= this.cooldownMs) {
      // Allow a half-open probe
      return false;
    }
    return true;
  }

  recordSuccess(): void {
    this.failures = 0;
    this.openedAt = 0;
  }

  recordFailure(now = Date.now()): void {
    this.failures += 1;
    if (this.failures >= this.failureThreshold) {
      this.openedAt = now;
    }
  }

  get state(): 'closed' | 'open' | 'half-open' {
    if (this.failures < this.failureThreshold) return 'closed';
    return Date.now() - this.openedAt >= this.cooldownMs ? 'half-open' : 'open';
  }
}

export interface UpstreamFetchOptions {
  timeoutMs?: number;
  retries?: number;
  headers?: Record<string, string>;
  allowHttp?: boolean;
  allowPrivate?: boolean;
  fetchImpl?: typeof fetch;
}

/**
 * Perform an SSRF-guarded HTTP GET request with timeout, retries, and jittered backoff.
 */
export async function fetchGuarded<T = unknown>(
  rawUrl: string,
  responseType: 'json' | 'text',
  options: UpstreamFetchOptions = {},
): Promise<T> {
  const urlCheck = validateExternalUrl(rawUrl, {
    allowHttp: options.allowHttp ?? false,
    allowPrivate: options.allowPrivate ?? false,
  });
  if (!urlCheck.valid || !urlCheck.url) {
    throw new UpstreamError(400, `Blocked unsafe upstream URL: ${urlCheck.reason ?? 'invalid'}`);
  }

  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = Math.max(500, options.timeoutMs ?? 8000);
  const maxAttempts = Math.max(0, Math.min(options.retries ?? 1, 3));
  let lastError: unknown;

  for (let attempt = 0; attempt <= maxAttempts; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchFn(urlCheck.url.toString(), {
        headers: {
          accept: responseType === 'json' ? 'application/json' : 'text/plain, application/xml, */*',
          'user-agent': 'AuraBeat-Server/1.0 (+https://github.com/KATx-dev/ReZenOnance)',
          ...(options.headers ?? {}),
        },
        signal: controller.signal,
      });

      if (!response.ok) {
        const status = response.status;
        const retryable = status === 408 || status === 425 || status === 429 || status >= 500;
        const mapped =
          status === 404 ? 404 :
          status === 429 || status === 503 ? 503 :
          status >= 500 || status === 401 || status === 403 || status === 408 ? 502 :
          400;
        const err = new UpstreamError(mapped, `Upstream returned HTTP ${status}`);
        lastError = err;
        if (!retryable || attempt >= maxAttempts) throw err;
        await delay(backoffWithJitter(attempt));
        continue;
      }

      if (responseType === 'text') {
        return (await response.text()) as T;
      }
      try {
        return (await response.json()) as T;
      } catch {
        throw new UpstreamError(502, 'Upstream returned invalid JSON');
      }
    } catch (error) {
      lastError = error;
      if (error instanceof UpstreamError) {
        if ((error.status !== 502 && error.status !== 503) || attempt >= maxAttempts) throw error;
      } else if (attempt >= maxAttempts) {
        throw new UpstreamError(502, 'Upstream request failed');
      }
      await delay(backoffWithJitter(attempt));
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError instanceof UpstreamError ? lastError : new UpstreamError(502, 'Upstream request failed');
}

export abstract class BasePublicProvider implements QobuzProvider {
  protected readonly breaker = new ProviderCircuitBreaker(3, 60_000);

  constructor(
    protected readonly config: Config,
    protected readonly fetchImpl?: typeof fetch,
  ) {}

  abstract getCapabilities(): ProviderCapabilities;
  protected abstract doSearch(query: string, quality: Quality, atmos: string): Promise<QobuzTrack[]>;
  protected abstract doGetStream(trackId: string, quality: Quality, atmos: string): Promise<QobuzStream | null>;

  get isConfigured(): boolean {
    return true;
  }

  async search(query: string, quality: Quality, atmos: string): Promise<QobuzTrack[]> {
    if (!this.isConfigured) {
      throw new UpstreamError(503, `${this.getCapabilities().name} is not configured`);
    }
    if (this.breaker.isOpen()) {
      throw new UpstreamError(503, `${this.getCapabilities().name} circuit breaker is open`);
    }
    try {
      const tracks = await this.doSearch(query, quality, atmos);
      this.breaker.recordSuccess();
      return tracks;
    } catch (error) {
      this.breaker.recordFailure();
      throw error;
    }
  }

  async getStream(trackId: string, quality: Quality, atmos: string): Promise<QobuzStream | null> {
    if (!this.isConfigured) {
      throw new UpstreamError(503, `${this.getCapabilities().name} is not configured`);
    }
    if (this.breaker.isOpen()) {
      throw new UpstreamError(503, `${this.getCapabilities().name} circuit breaker is open`);
    }
    try {
      const stream = await this.doGetStream(trackId, quality, atmos);
      this.breaker.recordSuccess();
      return stream;
    } catch (error) {
      this.breaker.recordFailure();
      throw error;
    }
  }

  async healthCheck(): Promise<ProviderHealth> {
    const checkedAt = Date.now();
    if (!this.isConfigured) {
      return { ok: false, latencyMs: 0, status: 'unconfigured', checkedAt };
    }
    const t0 = Date.now();
    try {
      const tracks = await this.doSearch('ambient', 'LOSSLESS', 'auto');
      this.breaker.recordSuccess();
      return {
        ok: true,
        latencyMs: Date.now() - t0,
        status: tracks.length > 0 ? 'operational' : 'degraded',
        checkedAt,
      };
    } catch (err) {
      this.breaker.recordFailure();
      return {
        ok: false,
        latencyMs: Date.now() - t0,
        status: 'offline',
        error: err instanceof Error ? err.message : 'Health check failed',
        checkedAt,
      };
    }
  }

  protected getJson<T = unknown>(url: string, headers?: Record<string, string>, allowPrivate = false): Promise<T> {
    return fetchGuarded<T>(url, 'json', {
      timeoutMs: this.config.requestTimeoutMs,
      retries: this.config.upstreamRetries,
      headers,
      allowHttp: allowPrivate,
      allowPrivate,
      fetchImpl: this.fetchImpl,
    });
  }

  protected getText(url: string, headers?: Record<string, string>, allowPrivate = false): Promise<string> {
    return fetchGuarded<string>(url, 'text', {
      timeoutMs: this.config.requestTimeoutMs,
      retries: this.config.upstreamRetries,
      headers,
      allowHttp: allowPrivate,
      allowPrivate,
      fetchImpl: this.fetchImpl,
    });
  }
}

function backoffWithJitter(attempt: number): number {
  return 150 * (2 ** attempt) + Math.floor(Math.random() * 80);
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
