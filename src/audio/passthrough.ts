import { Readable, Transform } from 'node:stream';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { QobuzStream } from '../types.js';
import { notFound } from '../errors.js';
import { AudioInspector } from './audio-inspector.js';
import type { AudioInspectionResult, AudioMetadataSummary } from './audio-types.js';
import {
  clampMetadataBytes,
  normalizeMimeType,
  parseValidContentLength,
  validateUpstreamStreamUrl,
} from './audio-validation.js';

export interface PassthroughOptions {
  request: FastifyRequest;
  reply: FastifyReply;
  stream: QobuzStream;
  timeoutMs?: number;
  maxMetadataBytes?: number;
  detectionEnabled?: boolean;
  passthroughEnabled?: boolean;
  inspector?: AudioInspector;
  onMetadataDetected?: (metadata: AudioMetadataSummary, inspection: AudioInspectionResult) => void;
  fetchImpl?: typeof fetch;
}

const FORMAT_MIME_MAP: Record<string, string> = {
  flac: 'audio/flac',
  eac3: 'audio/eac3',
  'eac3-joc': 'audio/eac3',
  ec3: 'audio/eac3',
  ac3: 'audio/ac3',
  truehd: 'audio/truehd',
  mlp: 'audio/mlp',
  mp3: 'audio/mpeg',
  aac: 'audio/aac',
  alac: 'audio/mp4',
  m4a: 'audio/mp4',
  mp4: 'audio/mp4',
  wav: 'audio/wav',
  aiff: 'audio/aiff',
  ogg: 'audio/ogg',
  opus: 'audio/opus',
};

export function resolvePassthroughContentType(
  upstreamContentType?: string | null,
  stream?: Pick<QobuzStream, 'format' | 'codec' | 'container'>,
): string {
  const normalizedUpstream = normalizeMimeType(upstreamContentType);
  if (normalizedUpstream && normalizedUpstream !== 'application/octet-stream') {
    return normalizedUpstream;
  }
  const codecKey = (stream?.codec ?? '').trim().toLowerCase();
  if (codecKey && FORMAT_MIME_MAP[codecKey]) return FORMAT_MIME_MAP[codecKey];
  const formatKey = (stream?.format ?? '').trim().toLowerCase();
  if (formatKey && FORMAT_MIME_MAP[formatKey]) return FORMAT_MIME_MAP[formatKey];
  const containerKey = (stream?.container ?? '').trim().toLowerCase();
  if (containerKey && FORMAT_MIME_MAP[containerKey]) return FORMAT_MIME_MAP[containerKey];
  return normalizedUpstream ?? 'application/octet-stream';
}

/**
 * Stream original upstream audio bytes to the Fastify reply without transcoding,
 * full-file RAM buffering, or temporary files. Preserves Range/206 semantics and
 * aborts upstream fetches cleanly when the client disconnects.
 */
export async function streamPassthrough(options: PassthroughOptions): Promise<Readable> {
  const { request, reply, stream } = options;
  const urlCheck = validateUpstreamStreamUrl(stream.url);
  if (!urlCheck.valid) {
    throw notFound(urlCheck.reason ?? 'invalid stream URL');
  }

  const upstreamHeaders: Record<string, string> = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
    Accept: '*/*',
  };
  if (stream.url.includes('monochrome.st')) {
    upstreamHeaders['Referer'] = 'https://monochrome.st/';
    upstreamHeaders['Origin'] = 'https://monochrome.st';
  }
  const rangeHeader = request.headers.range;
  if (typeof rangeHeader === 'string' && rangeHeader.trim()) {
    upstreamHeaders['Range'] = rangeHeader.trim();
  }

  const controller = new AbortController();
  const timeoutMs = Math.max(1000, options.timeoutMs ?? 20_000);
  const headerTimer = setTimeout(() => controller.abort(), timeoutMs);
  const fetcher = options.fetchImpl ?? fetch;

  const onClientClose = () => {
    if (!reply.raw.writableEnded) {
      controller.abort();
    }
  };
  request.raw.on('close', onClientClose);

  let upstreamRes: Response;
  try {
    upstreamRes = await fetcher(stream.url, {
      headers: upstreamHeaders,
      signal: controller.signal,
    });
  } catch (err: any) {
    clearTimeout(headerTimer);
    request.raw.off('close', onClientClose);
    if (err?.name === 'AbortError') {
      throw notFound('upstream audio request timed out or aborted');
    }
    throw notFound(err?.message || 'failed to connect to upstream audio');
  }

  clearTimeout(headerTimer);

  if (!upstreamRes.ok && upstreamRes.status !== 206) {
    request.raw.off('close', onClientClose);
    await upstreamRes.body?.cancel().catch(() => {});
    throw notFound(`upstream audio returned HTTP ${upstreamRes.status}`);
  }

  if (!upstreamRes.body) {
    request.raw.off('close', onClientClose);
    throw notFound('upstream audio returned an empty body');
  }

  const upstreamContentType = upstreamRes.headers.get('content-type');
  const contentType = resolvePassthroughContentType(upstreamContentType, stream);
  const contentRange = upstreamRes.headers.get('content-range');
  const validContentLength = parseValidContentLength(upstreamRes.headers.get('content-length'));

  reply.code(upstreamRes.status);
  reply.header('Content-Type', contentType);
  reply.header('Accept-Ranges', 'bytes');
  reply.header('Access-Control-Allow-Origin', '*');
  reply.header('X-AuraBeat-Audio-Passthrough', '1');
  if (stream.audio?.atmosVerified) {
    reply.header('X-AuraBeat-Audio-Atmos', 'verified');
    reply.header('X-AuraBeat-Audio-Codec', stream.audio.codec);
  } else if (stream.audio?.upstreamAtmosHint) {
    reply.header('X-AuraBeat-Audio-Atmos', 'unverified-hint');
  }
  if (contentRange) {
    reply.header('Content-Range', contentRange);
  }
  if (validContentLength !== undefined) {
    reply.header('Content-Length', String(validContentLength));
  }

  const nodeStream = Readable.fromWeb(upstreamRes.body as any);
  const cleanup = () => {
    request.raw.off('close', onClientClose);
  };
  nodeStream.on('end', cleanup);
  nodeStream.on('error', () => {
    cleanup();
    controller.abort();
  });
  nodeStream.on('close', cleanup);

  // If detection is enabled, no valid cached result exists yet, and this is a start-of-stream request,
  // tap up to maxTapBytes non-destructively without buffering the full stream.
  const maxTapBytes = Math.min(clampMetadataBytes(options.maxMetadataBytes), 262_144);
  const alreadyCached = options.inspector?.getCached(stream.url, maxTapBytes);
  const isStartOfStream = !rangeHeader || /^bytes=0-/i.test(rangeHeader.trim());
  if (options.detectionEnabled && options.inspector && !alreadyCached && isStartOfStream) {
    let tappedChunks: Buffer[] = [];
    let tappedLen = 0;
    let inspected = false;

    const finalizeInspection = () => {
      if (inspected) return;
      inspected = true;
      const prefix = tappedChunks.length > 0 ? Buffer.concat(tappedChunks, tappedLen) : Buffer.alloc(0);
      tappedChunks = [];
      const result = options.inspector!.inspectBuffer(prefix, {
        contentType: upstreamContentType,
        contentLength: validContentLength,
        acceptRanges: true,
        upstreamStatus: upstreamRes.status,
        atmosDetectionEnabled: options.detectionEnabled !== false,
        passthroughEnabled: options.passthroughEnabled !== false,
        upstreamHints: {
          format: stream.format,
          codec: stream.codec,
          container: stream.container,
          sampleRate: stream.sampleRate,
          bitDepth: stream.bitDepth,
          channels: stream.channels,
          bitrate: stream.bitrate,
          duration: stream.duration,
          audioMode: stream.audioMode,
          audioModes: stream.audioModes,
          atmos: stream.atmos,
        },
      });
      // Avoid poisoning cache on tiny Range probes (e.g. Range: bytes=0-1)
      const safeToCache = !rangeHeader || (result.metadata.codec !== 'unknown' && prefix.length >= 32);
      if (safeToCache) {
        options.onMetadataDetected?.(result.metadata, result);
      }
    };

    const tap = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        if (!inspected && tappedLen < maxTapBytes) {
          const remaining = maxTapBytes - tappedLen;
          const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
          tappedChunks.push(Buffer.from(slice));
          tappedLen += slice.length;
          if (tappedLen >= maxTapBytes) {
            finalizeInspection();
          }
        }
        callback(null, chunk);
      },
      flush(callback) {
        finalizeInspection();
        callback();
      },
    });

    nodeStream.on('error', err => tap.destroy(err));
    tap.on('close', () => {
      cleanup();
      if (!nodeStream.destroyed) nodeStream.destroy();
    });

    return nodeStream.pipe(tap);
  }

  return nodeStream;
}
