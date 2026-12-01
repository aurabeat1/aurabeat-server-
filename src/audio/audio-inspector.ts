import { TtlCache } from '../cache.js';
import type { AudioInspectionResult, FormatDetectionResult } from './audio-types.js';
import { detectAudioFormat } from './format-detector.js';
import { buildSpatialMetadata } from './spatial-metadata.js';
import {
  DEFAULT_AUDIO_METADATA_BYTES,
  clampMetadataBytes,
  normalizeMimeType,
  parseValidContentLength,
  validateUpstreamStreamUrl,
} from './audio-validation.js';
import type { UpstreamAtmosHints } from './atmos-detector.js';

export interface InspectStreamOptions {
  url: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxMetadataBytes?: number;
  atmosDetectionEnabled?: boolean;
  passthroughEnabled?: boolean;
  upstreamHints?: UpstreamAtmosHints & {
    format?: string;
    container?: string;
    sampleRate?: number;
    bitDepth?: number;
    channels?: number;
    bitrate?: number;
    duration?: number;
  };
  fetchImpl?: typeof fetch;
}

export interface AudioInspectorStats {
  inspectionsCompleted: number;
  verifiedAtmosCount: number;
  upstreamHintCount: number;
  suppliedAtmosStreamCount: number;
  bySource: Record<string, {
    upstreamClaimsAtmos: boolean;
    upstreamSuppliedAtmosStream: boolean;
    atmosIndependentlyVerified: boolean;
  }>;
}

const DEFAULT_TIMEOUT_MS = 4000;

export class AudioInspector {
  private readonly cache: TtlCache<AudioInspectionResult>;
  private readonly inFlight = new Map<string, Promise<AudioInspectionResult>>();
  private inspectionsCompleted = 0;
  private verifiedAtmosCount = 0;
  private upstreamHintCount = 0;
  private suppliedAtmosStreamCount = 0;
  private readonly sourceStats = new Map<string, {
    upstreamClaimsAtmos: boolean;
    upstreamSuppliedAtmosStream: boolean;
    atmosIndependentlyVerified: boolean;
  }>();

  constructor(ttlMs = 300_000, maxEntries = 200) {
    this.cache = new TtlCache<AudioInspectionResult>(ttlMs, maxEntries);
  }

  recordOutcome(result: AudioInspectionResult, sourceId?: string): void {
    if (result.bytesInspected > 0) {
      this.inspectionsCompleted += 1;
    }
    if (result.metadata.atmosVerified) {
      this.verifiedAtmosCount += 1;
    }
    if (result.metadata.upstreamAtmosHint) {
      this.upstreamHintCount += 1;
    }
    const suppliedAtmosStream = result.bytesInspected > 0 && result.metadata.atmosVerified;
    if (suppliedAtmosStream) {
      this.suppliedAtmosStreamCount += 1;
    }
    if (sourceId) {
      const prev = this.sourceStats.get(sourceId) ?? {
        upstreamClaimsAtmos: false,
        upstreamSuppliedAtmosStream: false,
        atmosIndependentlyVerified: false,
      };
      this.sourceStats.set(sourceId, {
        upstreamClaimsAtmos: prev.upstreamClaimsAtmos || Boolean(result.metadata.upstreamAtmosHint),
        upstreamSuppliedAtmosStream: prev.upstreamSuppliedAtmosStream || suppliedAtmosStream,
        atmosIndependentlyVerified: prev.atmosIndependentlyVerified || Boolean(result.metadata.atmosVerified),
      });
    }
  }

  getStats(): AudioInspectorStats {
    const bySource: Record<string, {
      upstreamClaimsAtmos: boolean;
      upstreamSuppliedAtmosStream: boolean;
      atmosIndependentlyVerified: boolean;
    }> = {};
    for (const [k, v] of this.sourceStats.entries()) {
      bySource[k] = { ...v };
    }
    return {
      inspectionsCompleted: this.inspectionsCompleted,
      verifiedAtmosCount: this.verifiedAtmosCount,
      upstreamHintCount: this.upstreamHintCount,
      suppliedAtmosStreamCount: this.suppliedAtmosStreamCount,
      bySource,
    };
  }

  getCached(url: string, maxMetadataBytes = DEFAULT_AUDIO_METADATA_BYTES): AudioInspectionResult | undefined {
    return this.cache.get(`${url}\u0000${clampMetadataBytes(maxMetadataBytes)}`);
  }

  setCached(url: string, result: AudioInspectionResult, maxMetadataBytes = DEFAULT_AUDIO_METADATA_BYTES): void {
    this.cache.set(`${url}\u0000${clampMetadataBytes(maxMetadataBytes)}`, result);
  }

  inspectBuffer(
    bytes: Uint8Array,
    options?: {
      contentType?: string | null;
      contentLength?: number;
      acceptRanges?: boolean;
      upstreamStatus?: number;
      atmosDetectionEnabled?: boolean;
      passthroughEnabled?: boolean;
      upstreamHints?: InspectStreamOptions['upstreamHints'];
      extraWarnings?: string[];
    },
  ): AudioInspectionResult {
    const extraWarnings: string[] = [...(options?.extraWarnings ?? [])];
    if (bytes.length === 0) {
      extraWarnings.push('no audio bytes available for inspection');
    }

    const detection: FormatDetectionResult = detectAudioFormat(bytes, {
      contentType: options?.contentType,
      sourceFormat: options?.upstreamHints?.format,
    });

    const metadata = buildSpatialMetadata({
      detection,
      upstream: {
        ...options?.upstreamHints,
        mimeType: options?.contentType ?? undefined,
      },
      atmosDetectionEnabled: options?.atmosDetectionEnabled,
      passthroughEnabled: options?.passthroughEnabled,
      extraWarnings,
    });

    return {
      metadata,
      bytesInspected: bytes.length,
      upstreamStatus: options?.upstreamStatus,
      upstreamContentType: normalizeMimeType(options?.contentType),
      upstreamContentLength: options?.contentLength,
      acceptRanges: options?.acceptRanges,
      warnings: metadata.warnings ?? [],
    };
  }

  async inspectRemoteStream(options: InspectStreamOptions): Promise<AudioInspectionResult> {
    const urlCheck = validateUpstreamStreamUrl(options.url);
    if (!urlCheck.valid) {
      const warning = urlCheck.reason ?? 'invalid URL';
      return {
        metadata: buildSpatialMetadata({
          detection: { codec: 'unknown', container: 'unknown', evidenceSource: 'unknown' },
          upstream: options.upstreamHints,
          atmosDetectionEnabled: options.atmosDetectionEnabled,
          passthroughEnabled: options.passthroughEnabled,
          extraWarnings: [warning],
        }),
        bytesInspected: 0,
        warnings: [warning],
      };
    }

    const maxBytes = clampMetadataBytes(options.maxMetadataBytes);
    const cacheKey = `${options.url}\u0000${maxBytes}`;
    const cached = this.cache.get(cacheKey);
    if (cached) return cached;

    const existingFlight = this.inFlight.get(cacheKey);
    if (existingFlight) return existingFlight;

    const promise = this.performRemoteInspection(options, maxBytes, cacheKey).finally(() => {
      this.inFlight.delete(cacheKey);
    });
    this.inFlight.set(cacheKey, promise);
    return promise;
  }

  private async performRemoteInspection(
    options: InspectStreamOptions,
    maxBytes: number,
    cacheKey: string,
  ): Promise<AudioInspectionResult> {
    const timeoutMs = Math.max(250, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const fetcher = options.fetchImpl ?? fetch;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const extraWarnings: string[] = [];

    try {
      const baseHeaders: Record<string, string> = {
        Accept: '*/*',
        ...(options.headers ?? {}),
      };
      let response = await fetcher(options.url, {
        headers: { ...baseHeaders, Range: `bytes=0-${maxBytes - 1}` },
        signal: controller.signal,
      });

      // Safely fall back once without Range if upstream rejects Range requests (405/416/501)
      if (response.status === 416 || response.status === 405 || response.status === 501) {
        await response.body?.cancel().catch(() => {});
        extraWarnings.push(`upstream returned HTTP ${response.status} for Range probe; used bounded prefix read`);
        response = await fetcher(options.url, {
          headers: baseHeaders,
          signal: controller.signal,
        });
      }

      const contentType = response.headers.get('content-type');
      const contentLength = parseValidContentLength(response.headers.get('content-length'));
      const acceptRanges =
        (response.headers.get('accept-ranges') ?? '').toLowerCase().includes('bytes') ||
        response.status === 206;

      if (!response.ok && response.status !== 206) {
        await response.body?.cancel().catch(() => {});
        const warning = `upstream probe returned HTTP ${response.status}`;
        return {
          metadata: buildSpatialMetadata({
            detection: { codec: 'unknown', container: 'unknown', evidenceSource: 'unknown' },
            upstream: options.upstreamHints,
            atmosDetectionEnabled: options.atmosDetectionEnabled,
            passthroughEnabled: options.passthroughEnabled,
            extraWarnings: [...extraWarnings, warning],
          }),
          bytesInspected: 0,
          upstreamStatus: response.status,
          upstreamContentType: normalizeMimeType(contentType),
          upstreamContentLength: contentLength,
          acceptRanges,
          warnings: [...extraWarnings, warning],
        };
      }

      const prefixBytes = await readBoundedPrefix(response.body, maxBytes, () => controller.abort());
      let result = this.inspectBuffer(prefixBytes, {
        contentType,
        contentLength,
        acceptRanges,
        upstreamStatus: response.status,
        atmosDetectionEnabled: options.atmosDetectionEnabled,
        passthroughEnabled: options.passthroughEnabled,
        upstreamHints: options.upstreamHints,
        extraWarnings,
      });

      // Follow HLS/DASH manifest one hop to inspect actual init/media segment bytes for E-AC-3 JOC / dec3
      if (
        (result.metadata.container === 'dash' || result.metadata.container === 'hls') &&
        !result.metadata.encrypted &&
        !result.metadata.atmosVerified
      ) {
        const manifestText = Buffer.from(prefixBytes).toString('utf8');
        const segUrl = await resolveManifestSegmentUrl(options.url, result.metadata.container, manifestText, fetcher, controller.signal);
        if (segUrl && validateUpstreamStreamUrl(segUrl).valid) {
          try {
            const segResp = await fetcher(segUrl, {
              headers: { ...baseHeaders, Range: `bytes=0-${maxBytes - 1}` },
              signal: controller.signal,
            });
            if (segResp.ok || segResp.status === 206) {
              const segBytes = await readBoundedPrefix(segResp.body, maxBytes, () => controller.abort());
              if (segBytes.length > 0) {
                result = this.inspectBuffer(segBytes, {
                  contentType: segResp.headers.get('content-type') ?? contentType,
                  contentLength: parseValidContentLength(segResp.headers.get('content-length')),
                  acceptRanges: segResp.status === 206,
                  upstreamStatus: segResp.status,
                  atmosDetectionEnabled: options.atmosDetectionEnabled,
                  passthroughEnabled: options.passthroughEnabled,
                  upstreamHints: options.upstreamHints,
                  extraWarnings,
                });
              }
            } else {
              await segResp.body?.cancel().catch(() => {});
            }
          } catch {
            // Keep manifest-level inspection result if segment probe fails
          }
        }
      }

      if (result.bytesInspected > 0) {
        this.cache.set(cacheKey, result);
      }
      return result;
    } catch (err: any) {
      const warning = err?.name === 'AbortError'
        ? 'audio metadata inspection timed out'
        : (err?.message || 'audio inspection failed');
      return {
        metadata: buildSpatialMetadata({
          detection: { codec: 'unknown', container: 'unknown', evidenceSource: 'unknown' },
          upstream: options.upstreamHints,
          atmosDetectionEnabled: options.atmosDetectionEnabled,
          passthroughEnabled: options.passthroughEnabled,
          extraWarnings: [...extraWarnings, warning],
        }),
        bytesInspected: 0,
        warnings: [...extraWarnings, warning],
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

async function readBoundedPrefix(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
  onLimitReached: () => void,
): Promise<Uint8Array> {
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let collected = 0;

  try {
    while (collected < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const needed = maxBytes - collected;
      const slice = value.byteLength > needed ? value.subarray(0, needed) : value;
      chunks.push(slice);
      collected += slice.byteLength;
      if (collected >= maxBytes) {
        await reader.cancel().catch(() => {});
        onLimitReached();
        break;
      }
    }
  } catch {
    // Ignore abort errors after collecting bounded prefix
  } finally {
    reader.releaseLock();
  }

  const out = new Uint8Array(collected);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function resolveManifestSegmentUrl(
  manifestUrl: string,
  container: 'hls' | 'dash',
  text: string,
  fetcher: typeof fetch,
  signal: AbortSignal,
): Promise<string | undefined> {
  try {
    if (container === 'dash') {
      const topBaseMatch = /<BaseURL>([^<]+)<\/BaseURL>/i.exec(text);
      const baseOrigin = topBaseMatch ? new URL(topBaseMatch[1].trim(), manifestUrl).toString() : manifestUrl;
      const ec3Section = /codecs\s*=\s*["'][^"']*ec[-+]3[^"']*["'][\s\S]{0,600}/i.exec(text)?.[0] ?? text;
      const repBase = /<BaseURL>([^<]+)<\/BaseURL>/i.exec(ec3Section);
      if (repBase) return new URL(repBase[1].trim(), baseOrigin).toString();
      const segInit = /<SegmentTemplate[^>]*initialization\s*=\s*["']([^"']+)["']/i.exec(ec3Section);
      if (segInit) return new URL(segInit[1].trim(), baseOrigin).toString();
      return undefined;
    }

    const audioUriMatch =
      /#EXT-X-MEDIA:[^\n]*TYPE=AUDIO[^\n]*(?:e-ac-3|eac3|atmos|joc)[^\n]*URI="([^"]+)"/i.exec(text) ??
      /#EXT-X-MEDIA:[^\n]*TYPE=AUDIO[^\n]*URI="([^"]+)"/i.exec(text);
    const targetUrl = audioUriMatch ? new URL(audioUriMatch[1].trim(), manifestUrl).toString() : undefined;

    if (targetUrl && targetUrl.toLowerCase().includes('.m3u8')) {
      const subResp = await fetcher(targetUrl, { signal });
      if (!subResp.ok) {
        await subResp.body?.cancel().catch(() => {});
        return undefined;
      }
      const subText = await subResp.text();
      const mapMatch = /#EXT-X-MAP:[^\n]*URI="([^"]+)"/i.exec(subText);
      if (mapMatch) return new URL(mapMatch[1].trim(), targetUrl).toString();
      const segLine = subText.split(/\r?\n/).find(l => l.trim() && !l.trim().startsWith('#'));
      return segLine ? new URL(segLine.trim(), targetUrl).toString() : undefined;
    }

    const mapMatch = /#EXT-X-MAP:[^\n]*URI="([^"]+)"/i.exec(text);
    if (mapMatch) return new URL(mapMatch[1].trim(), manifestUrl).toString();
    const firstSeg = text.split(/\r?\n/).find(l => l.trim() && !l.trim().startsWith('#'));
    return firstSeg ? new URL(firstSeg.trim(), manifestUrl).toString() : undefined;
  } catch {
    return undefined;
  }
}
