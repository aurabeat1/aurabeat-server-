import type { AudioCodec, AudioEvidenceSource, FormatDetectionResult, JocMetadata } from './audio-types.js';
import { detectJoc } from './joc-detector.js';

export interface AtmosDetectionResult {
  codec: AudioCodec;
  spatial: boolean;
  atmos: boolean;
  atmosVerified: boolean;
  upstreamAtmosHint: boolean;
  joc: JocMetadata;
  evidenceSource: AudioEvidenceSource;
  warnings: string[];
}

export interface UpstreamAtmosHints {
  codec?: string;
  audioMode?: string;
  audioModes?: string[];
  atmos?: boolean;
}

function hasUpstreamAtmosHint(hints?: UpstreamAtmosHints): boolean {
  if (!hints) return false;
  if (hints.atmos === true) return true;
  if (hints.codec && /joc|atmos/i.test(hints.codec)) return true;
  if (hints.audioMode && /atmos|spatial|joc/i.test(hints.audioMode)) return true;
  if (Array.isArray(hints.audioModes) && hints.audioModes.some(m => typeof m === 'string' && /atmos|spatial|joc/i.test(m))) {
    return true;
  }
  return false;
}

/**
 * Evaluate genuine Dolby Atmos / spatial audio presence.
 *
 * Rules:
 * - E-AC-3 JOC verified from bitstream EMDF or ISO BMFF `dec3` => atmos: true, atmosVerified: true.
 * - Ordinary E-AC-3, AC-3, FLAC, ALAC, WAV, AIFF, AAC, MP3 => atmos: false, atmosVerified: false.
 * - Dolby TrueHD without verified object metadata => spatial: false, atmos: false.
 * - Upstream metadata hints (`atmos`, `audioMode`, `audioModes`, `codec`) NEVER produce
 *   `atmos: true` or `atmosVerified: true` on their own; they are tracked separately via `upstreamAtmosHint`.
 */
export function detectAtmos(
  detection: FormatDetectionResult,
  upstreamHints?: UpstreamAtmosHints,
  options?: { enabled?: boolean },
): AtmosDetectionResult {
  const enabled = options?.enabled !== false;
  const warnings: string[] = [...(detection.warnings ?? [])];
  const hinted = hasUpstreamAtmosHint(upstreamHints);

  const joc = enabled
    ? detectJoc(detection)
    : { present: false, verified: false, evidenceSource: detection.evidenceSource };

  if (joc.present && joc.verified) {
    return {
      codec: 'eac3-joc',
      spatial: true,
      atmos: true,
      atmosVerified: true,
      upstreamAtmosHint: hinted,
      joc,
      evidenceSource: joc.evidenceSource,
      warnings,
    };
  }

  // Confirmed non-Atmos bitstream/container formats (including ordinary E-AC-3 and TrueHD without object proof)
  const verifiedByContainerOrBitstream =
    detection.codec !== 'unknown' &&
    (detection.evidenceSource === 'bitstream' || detection.evidenceSource === 'container-box');

  if (verifiedByContainerOrBitstream) {
    if (hinted) {
      warnings.push(
        `Upstream metadata hinted Atmos/JOC, but ${detection.evidenceSource} inspection found ${detection.codec} without JOC evidence`,
      );
    }
    return {
      codec: detection.codec,
      spatial: false,
      atmos: false,
      atmosVerified: false,
      upstreamAtmosHint: hinted,
      joc,
      evidenceSource: detection.evidenceSource,
      warnings,
    };
  }

  // Unverified stream (e.g. prefix not yet inspected or codec unknown) with an upstream Atmos hint
  if (enabled && hinted) {
    warnings.push('Upstream metadata hints Atmos/JOC; unverified without bitstream or container JOC evidence');
    return {
      codec: detection.codec,
      spatial: false,
      atmos: false,
      atmosVerified: false,
      upstreamAtmosHint: true,
      joc: {
        present: false,
        verified: false,
        evidenceSource: 'upstream-metadata',
      },
      evidenceSource: detection.evidenceSource !== 'unknown' ? detection.evidenceSource : 'upstream-metadata',
      warnings,
    };
  }

  return {
    codec: detection.codec,
    spatial: false,
    atmos: false,
    atmosVerified: false,
    upstreamAtmosHint: false,
    joc,
    evidenceSource: detection.evidenceSource,
    warnings,
  };
}
