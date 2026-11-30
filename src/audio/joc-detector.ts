import type { Eac3FrameInfo, FormatDetectionResult, JocMetadata } from './audio-types.js';
import { BitReader, formatChannelLayout } from './format-detector.js';

const EMDF_SYNC_WORD = 0x5838;
const EMDF_PAYLOAD_OAMD = 11;
const EMDF_PAYLOAD_JOC = 14;
const AC3_SAMPLE_RATES = [48000, 44100, 32000] as const;
const MAX_VARIABLE_GROUPS = 31;

export interface Dec3ParsedInfo {
  dataRateKbps: number;
  numIndependentSubstreams: number;
  sampleRate?: number;
  channels?: number;
  channelLayout?: string;
  hasJocExtension: boolean;
  complexityIndex?: number;
}

/**
 * Parse an ISO BMFF `dec3` (EC3SpecificBox) payload per ETSI TS 102 366 Annex F & TS 103 420.
 * Checks `flag_ec3_extension_type_a` and `complexity_index_type_a` to detect JOC signaling.
 */
export function parseDec3Box(payload: Uint8Array): Dec3ParsedInfo | null {
  if (payload.length < 5) return null;
  const reader = new BitReader(payload, 0);
  const dataRateKbps = reader.readBits(13);
  const numIndSubMinusOne = reader.readBits(3);
  if (dataRateKbps === undefined || numIndSubMinusOne === undefined) return null;

  const numIndependentSubstreams = numIndSubMinusOne + 1;
  let sampleRate: number | undefined;
  let channels: number | undefined;
  let channelLayout: string | undefined;

  for (let i = 0; i < numIndependentSubstreams; i += 1) {
    if (reader.bitsRemaining < 24) return null;
    const fscod = reader.readBits(2);
    reader.skipBits(5); // bsid
    reader.skipBits(1); // reserved
    reader.skipBits(1); // asvc
    reader.skipBits(3); // bsmod
    const acmod = reader.readBits(3);
    const lfeBit = reader.readBits(1);
    reader.skipBits(3); // reserved
    const numDepSub = reader.readBits(4);
    if (fscod === undefined || acmod === undefined || lfeBit === undefined || numDepSub === undefined) return null;

    if (i === 0) {
      if (fscod < AC3_SAMPLE_RATES.length) sampleRate = AC3_SAMPLE_RATES[fscod];
      const layout = formatChannelLayout(acmod, lfeBit === 1);
      channels = layout.channels;
      channelLayout = layout.layout;
    }

    if (numDepSub > 0) {
      if (!reader.skipBits(9)) return null; // chan_loc
    } else {
      if (!reader.skipBits(1)) return null; // reserved
    }
  }

  let hasJocExtension = false;
  let complexityIndex: number | undefined;
  if (reader.bitsRemaining >= 8) {
    reader.skipBits(7); // reserved
    const flagTypeA = reader.readBits(1);
    if (flagTypeA === 1 && reader.bitsRemaining >= 8) {
      const idx = reader.readBits(8);
      if (idx !== undefined && idx > 0) {
        hasJocExtension = true;
        complexityIndex = idx;
      }
    }
  }

  return {
    dataRateKbps,
    numIndependentSubstreams,
    sampleRate,
    channels,
    channelLayout,
    hasJocExtension,
    complexityIndex,
  };
}

/**
 * Parse a complete ETSI TS 102 366 Annex H EMDF container starting at `offset`.
 * Enforces exact version=0, payload loop termination (`id == 0`), payload sizes,
 * primary/secondary protection block bounds, and zero-padded byte alignment.
 */
export function parseEmdfContainer(
  bytes: Uint8Array,
  offset = 0,
): {
  ok: true;
  bytesConsumed: number;
  payloadIds: number[];
  jocPresent: boolean;
  oamdPresent: boolean;
} | { ok: false; reason: string } {
  if (offset + 4 > bytes.length) return { ok: false, reason: 'EMDF header truncated' };
  const sync = (bytes[offset] << 8) | bytes[offset + 1];
  if (sync !== EMDF_SYNC_WORD) return { ok: false, reason: 'missing EMDF syncword' };

  const declaredLen = (bytes[offset + 2] << 8) | bytes[offset + 3];
  const end = offset + 4 + declaredLen;
  if (declaredLen < 2 || end > bytes.length) {
    return { ok: false, reason: 'truncated EMDF container' };
  }

  const reader = new BitReader(bytes.subarray(offset + 4, end), 0);
  const versionBase = reader.readBits(2);
  const version = extendedValue(reader, versionBase, 3, 2);
  if (version === undefined) return { ok: false, reason: 'truncated EMDF version' };
  if (version !== 0) return { ok: false, reason: `unsupported EMDF version ${version}` };

  const keyBase = reader.readBits(3);
  const keyId = extendedValue(reader, keyBase, 7, 3);
  if (keyId === undefined) return { ok: false, reason: 'truncated EMDF key_id' };

  const payloadIds: number[] = [];
  let jocPresent = false;
  let oamdPresent = false;

  for (let count = 0; count < 64; count += 1) {
    const idBase = reader.readBits(5);
    const id = extendedValue(reader, idBase, 31, 5);
    if (id === undefined) return { ok: false, reason: 'truncated EMDF payload_id' };
    if (id === 0) break;

    if (!skipEmdfPayloadConfig(reader)) {
      return { ok: false, reason: 'malformed EMDF payload config' };
    }

    const payloadSize = readVariableBits(reader, 8, 2);
    if (payloadSize === undefined || payloadSize * 8 > reader.bitsRemaining) {
      return { ok: false, reason: 'EMDF payload size exceeds container bounds' };
    }
    if (!reader.skipBits(payloadSize * 8)) {
      return { ok: false, reason: 'truncated EMDF payload data' };
    }

    payloadIds.push(id);
    if (id === EMDF_PAYLOAD_JOC) jocPresent = true;
    if (id === EMDF_PAYLOAD_OAMD) oamdPresent = true;
  }

  // Protection block (Table H.2.5)
  const primaryCode = reader.readBits(2);
  const secondaryCode = reader.readBits(2);
  if (primaryCode === undefined || secondaryCode === undefined) {
    return { ok: false, reason: 'truncated EMDF protection header' };
  }
  if (primaryCode === 0) {
    return { ok: false, reason: 'reserved EMDF primary protection length' };
  }
  const protectionLenTable = [0, 1, 4, 16] as const;
  const totalProtectionBytes = protectionLenTable[primaryCode] + protectionLenTable[secondaryCode];
  if (!reader.skipBits(totalProtectionBytes * 8)) {
    return { ok: false, reason: 'truncated EMDF protection bytes' };
  }

  // Remaining bits to declared byte boundary must be 0..7 zero padding bits
  const rem = reader.bitsRemaining;
  if (rem > 7) {
    return { ok: false, reason: `excess EMDF trailing data (${rem} bits)` };
  }
  if (rem > 0) {
    const pad = reader.readBits(rem);
    if (pad !== 0) {
      return { ok: false, reason: 'nonzero EMDF alignment padding' };
    }
  }

  return {
    ok: true,
    bytesConsumed: 4 + declaredLen,
    payloadIds,
    jocPresent,
    oamdPresent,
  };
}

function skipEmdfPayloadConfig(reader: BitReader): boolean {
  const smploffste = reader.readBits(1);
  if (smploffste === undefined) return false;
  if (smploffste === 1) {
    if (reader.readBits(11) === undefined) return false;
    const reserved = reader.readBits(1);
    if (reserved !== 0) return false;
  }

  const duratione = reader.readBits(1);
  if (duratione === undefined) return false;
  if (duratione === 1 && readVariableBits(reader, 11, 2) === undefined) return false;

  const groupide = reader.readBits(1);
  if (groupide === undefined) return false;
  if (groupide === 1 && readVariableBits(reader, 2, MAX_VARIABLE_GROUPS) === undefined) return false;

  const codecdatae = reader.readBits(1);
  if (codecdatae === undefined) return false;
  if (codecdatae === 1) {
    const codecData = reader.readBits(8);
    if (codecData !== 0) return false;
  }

  const discardUnknown = reader.readBits(1);
  if (discardUnknown === undefined) return false;
  if (discardUnknown === 0) {
    let aligned = false;
    if (smploffste === 0) {
      const alignedBit = reader.readBits(1);
      if (alignedBit === undefined) return false;
      aligned = alignedBit === 1;
      if (aligned && !reader.skipBits(2)) return false; // create_duplicate + remove_duplicate
    }
    if (smploffste === 1 || aligned) {
      if (!reader.skipBits(7)) return false; // priority(5) + proc_allowed(2)
    }
  }
  return true;
}

function extendedValue(
  reader: BitReader,
  base: number | undefined,
  escape: number,
  width: number,
): number | undefined {
  if (base === undefined) return undefined;
  if (base !== escape) return base;
  const ext = readVariableBits(reader, width, MAX_VARIABLE_GROUPS);
  return ext === undefined ? undefined : base + ext;
}

function readVariableBits(reader: BitReader, width: number, maxGroups: number): number | undefined {
  let value = 0;
  for (let group = 1; group <= maxGroups; group += 1) {
    const chunk = reader.readBits(width);
    const cont = reader.readBits(1);
    if (chunk === undefined || cont === undefined) return undefined;
    value += chunk;
    if (cont === 0) return value;
    if (group === maxGroups) return undefined;
    value = value * (2 ** width) + (2 ** width);
  }
  return undefined;
}

/**
 * Scan validated E-AC-3 frame bytes for valid ETSI TS 102 366 Annex H EMDF containers (`0x5838`).
 * Requires strict structural validation of the EMDF container to avoid false positives on ordinary E-AC-3.
 */
export function scanEac3FrameForEmdfJoc(frame: Eac3FrameInfo): {
  jocPresent: boolean;
  oamdPresent: boolean;
  payloadIds: number[];
  jocProfile?: string;
} {
  if (!frame.isEac3 || frame.rawFrame.length < 12) {
    return { jocPresent: false, oamdPresent: false, payloadIds: [] };
  }

  const raw = frame.rawFrame;
  const payloadIds = new Set<number>();
  let jocPresent = false;
  let oamdPresent = false;

  for (let i = 6; i + 6 <= raw.length; i += 1) {
    if (raw[i] !== 0x58 || raw[i + 1] !== 0x38) continue;
    const parsed = parseEmdfContainer(raw, i);
    if (!parsed.ok) continue;

    for (const pid of parsed.payloadIds) payloadIds.add(pid);
    if (parsed.jocPresent) jocPresent = true;
    if (parsed.oamdPresent) oamdPresent = true;
    i += parsed.bytesConsumed - 1;
  }

  return {
    jocPresent,
    oamdPresent,
    payloadIds: Array.from(payloadIds),
    ...(jocPresent ? { jocProfile: frame.channels >= 5 ? '5.X' : `${frame.channels}.X` } : {}),
  };
}

/**
 * Determine whether E-AC-3 JOC is genuinely present from bitstream EMDF or ISO BMFF `dec3`.
 * Never marks ordinary E-AC-3, AC-3, FLAC, ALAC, or stereo audio as JOC.
 */
export function detectJoc(detection: FormatDetectionResult): JocMetadata {
  if (detection.codec !== 'eac3' && detection.codec !== 'eac3-joc') {
    return {
      present: false,
      verified: false,
      evidenceSource: detection.evidenceSource,
    };
  }

  // 1. Raw E-AC-3 bitstream EMDF check
  if (detection.eac3Frames && detection.eac3Frames.length > 0) {
    const allPayloadIds = new Set<number>();
    let jocFound = false;
    let oamdFound = false;
    let profile: string | undefined;

    for (const frame of detection.eac3Frames) {
      const scan = scanEac3FrameForEmdfJoc(frame);
      for (const pid of scan.payloadIds) allPayloadIds.add(pid);
      if (scan.jocPresent) {
        jocFound = true;
        profile = profile ?? scan.jocProfile;
      }
      if (scan.oamdPresent) oamdFound = true;
    }

    if (jocFound) {
      return {
        present: true,
        verified: true,
        profile,
        oamdPresent: oamdFound,
        emdfPayloadIds: Array.from(allPayloadIds),
        evidenceSource: 'bitstream',
      };
    }
  }

  // 2. ISO BMFF `dec3` box check
  if (detection.dec3Payload) {
    const dec3 = parseDec3Box(detection.dec3Payload);
    if (dec3?.hasJocExtension) {
      return {
        present: true,
        verified: true,
        complexityIndex: dec3.complexityIndex,
        evidenceSource: 'container-box',
      };
    }
  }

  return {
    present: false,
    verified: false,
    evidenceSource: detection.evidenceSource,
  };
}
