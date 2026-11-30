import type {
  AudioCodec,
  AudioContainer,
  AudioEvidenceSource,
  AudioMetadataSummary,
  DetectionConfidence,
  FormatDetectionResult,
} from './audio-types.js';
import { detectAtmos, type UpstreamAtmosHints } from './atmos-detector.js';
import { normalizeMimeType } from './audio-validation.js';

export interface SpatialMetadataInput {
  detection: FormatDetectionResult;
  upstream?: UpstreamAtmosHints & {
    format?: string;
    container?: string;
    sampleRate?: number;
    bitDepth?: number;
    channels?: number;
    bitrate?: number;
    duration?: number;
    mimeType?: string;
  };
  atmosDetectionEnabled?: boolean;
  passthroughEnabled?: boolean;
  extraWarnings?: string[];
}

/**
 * Assemble truthful, normalized audio metadata.
 * Missing metadata remains `undefined` rather than being fabricated.
 */
export function buildSpatialMetadata(input: SpatialMetadataInput): AudioMetadataSummary {
  const { detection, upstream } = input;
  const atmosResult = detectAtmos(detection, upstream, {
    enabled: input.atmosDetectionEnabled !== false,
  });

  const codec: AudioCodec = atmosResult.codec;
  const container: AudioContainer = detection.container !== 'unknown'
    ? detection.container
    : normalizeContainerHint(upstream?.container);

  const sampleRate = validPositiveNumber(detection.sampleRate) ?? validPositiveNumber(upstream?.sampleRate);
  const bitDepth = validPositiveNumber(detection.bitDepth) ?? validPositiveNumber(upstream?.bitDepth);
  const channels = validPositiveNumber(detection.channels) ?? validPositiveNumber(upstream?.channels);
  const bitrate = validPositiveNumber(detection.bitrate) ?? validPositiveNumber(upstream?.bitrate);
  const duration = validPositiveNumber(detection.duration) ?? validPositiveNumber(upstream?.duration);
  const mimeType = detection.mimeType ?? normalizeMimeType(upstream?.mimeType);
  const evidenceSource: AudioEvidenceSource = atmosResult.evidenceSource !== 'unknown'
    ? atmosResult.evidenceSource
    : detection.evidenceSource;
  const allWarnings = [...atmosResult.warnings, ...(input.extraWarnings ?? [])];
  const confidence = computeConfidence(atmosResult.atmosVerified, evidenceSource, codec, atmosResult.upstreamAtmosHint);

  return {
    codec,
    container,
    ...(sampleRate !== undefined ? { sampleRate } : {}),
    ...(bitDepth !== undefined ? { bitDepth } : {}),
    ...(channels !== undefined ? { channels } : {}),
    ...(detection.channelLayout ? { channelLayout: detection.channelLayout } : {}),
    ...(bitrate !== undefined ? { bitrate } : {}),
    ...(duration !== undefined ? { duration } : {}),
    spatial: atmosResult.spatial,
    atmos: atmosResult.atmos,
    atmosVerified: atmosResult.atmosVerified,
    ...(atmosResult.upstreamAtmosHint ? { upstreamAtmosHint: true } : {}),
    confidence,
    ...(detection.encrypted ? { encrypted: true } : {}),
    ...(atmosResult.joc.present ? { joc: atmosResult.joc } : {}),
    passthrough: input.passthroughEnabled !== false,
    ...(mimeType ? { mimeType } : {}),
    ...(upstream?.format ? { sourceFormat: upstream.format } : {}),
    evidenceSource,
    ...(allWarnings.length > 0 ? { warnings: allWarnings } : {}),
  };
}

function computeConfidence(
  atmosVerified: boolean,
  evidenceSource: AudioEvidenceSource,
  codec: AudioCodec,
  upstreamAtmosHint: boolean,
): DetectionConfidence {
  if (atmosVerified || evidenceSource === 'bitstream' || evidenceSource === 'decoder-inspector') return 'high';
  if (evidenceSource === 'container-box' && codec !== 'unknown') return 'high';
  if (evidenceSource === 'container-box' || evidenceSource === 'mime') return 'medium';
  if (evidenceSource === 'upstream-metadata' || upstreamAtmosHint) return 'low';
  return 'none';
}

function validPositiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

function normalizeContainerHint(value?: string): AudioContainer {
  if (!value) return 'unknown';
  const v = value.trim().toLowerCase();
  switch (v) {
    case 'flac': return 'flac';
    case 'mp4': return 'mp4';
    case 'm4a': return 'm4a';
    case 'cmaf': return 'cmaf';
    case 'dash': return 'dash';
    case 'hls': return 'hls';
    case 'wav': return 'wav';
    case 'aiff': return 'aiff';
    case 'ogg': return 'ogg';
    case 'mp3':
    case 'mpeg': return 'mpeg';
    case 'ec3':
    case 'eac3':
    case 'raw-ec3': return 'raw-ec3';
    case 'ac3':
    case 'raw-ac3': return 'raw-ac3';
    case 'truehd':
    case 'raw-truehd': return 'raw-truehd';
    case 'mkv':
    case 'matroska': return 'matroska';
    default: return 'unknown';
  }
}
