import path from 'node:path';
import net from 'node:net';

export interface ValidatedUrlResult {
  valid: boolean;
  url?: URL;
  reason?: string;
}

export interface ExternalUrlValidationOptions {
  allowHttp?: boolean;
  allowPrivate?: boolean;
}

/**
 * Detect loopback, link-local, metadata, and RFC1918/ULA private IP/hostnames to prevent SSRF.
 */
export function isPrivateOrLoopbackHost(rawHostname: string): boolean {
  const host = rawHostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    return true;
  }

  const ipVersion = net.isIP(host);
  if (ipVersion === 4) {
    const parts = host.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    return false;
  }

  if (ipVersion === 6) {
    if (host === '::' || host === '::1') return true;
    if (host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) return true;
    const v4Mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(host);
    if (v4Mapped) return isPrivateOrLoopbackHost(v4Mapped[1]);
    return false;
  }

  return false;
}

export function validateExternalUrl(rawUrl: string, options: ExternalUrlValidationOptions = {}): ValidatedUrlResult {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { valid: false, reason: 'URL must be a non-empty string' };
  }
  try {
    const parsed = new URL(rawUrl.trim());
    const allowedProtocols = options.allowHttp ? ['https:', 'http:'] : ['https:'];
    if (!allowedProtocols.includes(parsed.protocol)) {
      return { valid: false, reason: `unsupported URL protocol: ${parsed.protocol}` };
    }
    if (!options.allowPrivate && isPrivateOrLoopbackHost(parsed.hostname)) {
      return { valid: false, reason: `blocked private/loopback host: ${parsed.hostname}` };
    }
    return { valid: true, url: parsed };
  } catch {
    return { valid: false, reason: 'malformed URL' };
  }
}

const MIME_TO_CONTAINER_CODEC: Record<string, { codec?: string; container?: string }> = {
  'audio/flac': { codec: 'flac', container: 'flac' },
  'audio/x-flac': { codec: 'flac', container: 'flac' },
  'audio/eac3': { codec: 'eac3', container: 'raw-ec3' },
  'audio/x-eac3': { codec: 'eac3', container: 'raw-ec3' },
  'audio/ac3': { codec: 'ac3', container: 'raw-ac3' },
  'audio/x-ac3': { codec: 'ac3', container: 'raw-ac3' },
  'audio/mp4': { container: 'mp4' },
  'video/mp4': { container: 'mp4' },
  'audio/m4a': { container: 'm4a' },
  'audio/x-m4a': { container: 'm4a' },
  'audio/aac': { codec: 'aac', container: 'aac-adts' },
  'audio/aacp': { codec: 'aac', container: 'aac-adts' },
  'audio/mpeg': { codec: 'mp3', container: 'mpeg' },
  'audio/mp3': { codec: 'mp3', container: 'mpeg' },
  'audio/wav': { codec: 'wav', container: 'wav' },
  'audio/x-wav': { codec: 'wav', container: 'wav' },
  'audio/wave': { codec: 'wav', container: 'wav' },
  'audio/aiff': { codec: 'aiff', container: 'aiff' },
  'audio/x-aiff': { codec: 'aiff', container: 'aiff' },
  'audio/ogg': { container: 'ogg' },
  'audio/opus': { codec: 'opus', container: 'ogg' },
  'audio/matroska': { container: 'matroska' },
  'audio/x-matroska': { container: 'matroska' },
  'application/dash+xml': { container: 'dash' },
  'application/vnd.apple.mpegurl': { container: 'hls' },
  'application/x-mpegurl': { container: 'hls' },
};

export function validateUpstreamStreamUrl(rawUrl: string): ValidatedUrlResult {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { valid: false, reason: 'stream URL must be a non-empty string' };
  }
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { valid: false, reason: `unsupported URL protocol: ${parsed.protocol}` };
    }
    return { valid: true, url: parsed };
  } catch {
    return { valid: false, reason: 'malformed stream URL' };
  }
}

export function normalizeMimeType(raw?: string | null): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const semi = raw.indexOf(';');
  const clean = (semi >= 0 ? raw.slice(0, semi) : raw).trim().toLowerCase();
  if (!clean || !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(clean)) return undefined;
  return clean;
}

export function parseValidContentLength(raw?: string | null): number | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 0) return undefined;
  return parsed;
}

export function hintFromMimeType(raw?: string | null): { codec?: string; container?: string } {
  const normalized = normalizeMimeType(raw);
  if (!normalized) return {};
  return MIME_TO_CONTAINER_CODEC[normalized] ?? {};
}

export function sanitizeExecutablePath(candidate?: string): string | undefined {
  if (!candidate || typeof candidate !== 'string') return undefined;
  const trimmed = candidate.trim();
  if (!trimmed || trimmed.includes('\0')) return undefined;
  return path.resolve(trimmed);
}

export function isValidLocalInputFilePath(filePath: string): boolean {
  if (!filePath || typeof filePath !== 'string' || filePath.includes('\0')) return false;
  return path.isAbsolute(filePath);
}

export const DEFAULT_AUDIO_METADATA_BYTES = 65536;

export function clampMetadataBytes(value?: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : DEFAULT_AUDIO_METADATA_BYTES;
  return Math.max(512, Math.min(n, 1024 * 1024));
}

export function redactUrlForLog(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    return '[invalid-url]';
  }
}
