import type { AudioCodec, AudioContainer, Eac3FrameInfo, FormatDetectionResult } from './audio-types.js';
import { hintFromMimeType, normalizeMimeType } from './audio-validation.js';
import { parseDec3Box } from './joc-detector.js';

const AC3_SAMPLE_RATES = [48000, 44100, 32000] as const;
const EAC3_HALF_SAMPLE_RATES = [24000, 22050, 16000] as const;
const EAC3_BLOCKS_TABLE = [1, 2, 3, 6] as const;

// Frame size in 16-bit words for standard AC-3 (ATSC A/52 Table 5.18)
const AC3_FRAME_SIZE_TABLE: ReadonlyArray<readonly [number, number, number]> = [
  [64, 69, 96], [64, 70, 96], [80, 87, 120], [80, 88, 120],
  [96, 104, 144], [96, 105, 144], [112, 121, 168], [112, 122, 168],
  [128, 139, 192], [128, 140, 192], [160, 174, 240], [160, 175, 240],
  [192, 208, 288], [192, 209, 288], [224, 243, 336], [224, 244, 336],
  [256, 278, 384], [256, 279, 384], [320, 348, 480], [320, 349, 480],
  [384, 417, 576], [384, 418, 576], [448, 487, 672], [448, 488, 672],
  [512, 557, 768], [512, 558, 768], [640, 696, 960], [640, 697, 960],
  [768, 835, 1152], [768, 836, 1152], [896, 975, 1344], [896, 976, 1344],
  [1024, 1114, 1536], [1024, 1115, 1536], [1152, 1253, 1728], [1152, 1254, 1728],
  [1280, 1393, 1920], [1280, 1394, 1920],
];

const AC3_BITRATE_KBPS = [
  32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, 448, 512, 576, 640,
] as const;

const ACMOD_BASE_CHANNELS = [2, 1, 2, 3, 3, 4, 4, 5] as const;
const ACMOD_LAYOUT_NAMES = [
  '1+1 (dual mono)',
  '1.0 (C)',
  '2.0 (L R)',
  '3.0 (L C R)',
  '2/1 (L R S)',
  '3/1 (L C R S)',
  '2/2 (L R Ls Rs)',
  '5.0 (L C R Ls Rs)',
] as const;

const MPEG_V1_SAMPLE_RATES = [44100, 48000, 32000] as const;
const MPEG_V2_SAMPLE_RATES = [22050, 24000, 16000] as const;
const MPEG_V25_SAMPLE_RATES = [11025, 12000, 8000] as const;
const ADTS_SAMPLE_RATES = [
  96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
] as const;

const MP3_V1_L3_BITRATES = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0] as const;
const MP3_V2_L3_BITRATES = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0] as const;

export class BitReader {
  private bitOffset = 0;

  constructor(private readonly data: Uint8Array, byteOffset = 0) {
    this.bitOffset = byteOffset * 8;
  }

  get bitsRemaining(): number {
    return Math.max(0, this.data.length * 8 - this.bitOffset);
  }

  get bytePosition(): number {
    return Math.floor(this.bitOffset / 8);
  }

  readBits(count: number): number | undefined {
    if (count < 0 || count > 32 || this.bitsRemaining < count) return undefined;
    let value = 0;
    for (let i = 0; i < count; i += 1) {
      const byteIdx = (this.bitOffset + i) >> 3;
      const bitIdx = 7 - ((this.bitOffset + i) & 7);
      value = (value * 2) + ((this.data[byteIdx] >> bitIdx) & 1);
    }
    this.bitOffset += count;
    return value;
  }

  skipBits(count: number): boolean {
    if (count < 0 || this.bitsRemaining < count) return false;
    this.bitOffset += count;
    return true;
  }
}

export function formatChannelLayout(acmod: number, lfeon: boolean): { channels: number; layout: string } {
  const base = ACMOD_BASE_CHANNELS[acmod] ?? 2;
  const channels = base + (lfeon ? 1 : 0);
  if (acmod === 7 && lfeon) return { channels, layout: '5.1 (L C R Ls Rs LFE)' };
  if (acmod === 2 && !lfeon) return { channels, layout: '2.0 (L R)' };
  if (acmod === 2 && lfeon) return { channels, layout: '2.1 (L R LFE)' };
  const baseName = ACMOD_LAYOUT_NAMES[acmod] ?? `${base}ch`;
  return { channels, layout: lfeon ? `${baseName} + LFE` : baseName };
}

/**
 * Inspect bounded audio prefix bytes (and optional upstream MIME type) to identify
 * container and codec using structural signatures rather than guesswork.
 */
export function detectAudioFormat(
  bytes: Uint8Array,
  options?: { contentType?: string | null; sourceFormat?: string | null },
): FormatDetectionResult {
  const mimeType = normalizeMimeType(options?.contentType);

  if (bytes.length >= 4) {
    // 1. FLAC ("fLaC")
    if (bytes[0] === 0x66 && bytes[1] === 0x4c && bytes[2] === 0x61 && bytes[3] === 0x43) {
      return parseFlac(bytes, mimeType);
    }

    // 2. RIFF / WAVE
    if (
      bytes.length >= 12 &&
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x41 && bytes[10] === 0x56 && bytes[11] === 0x45
    ) {
      return parseWav(bytes, mimeType);
    }

    // 3. FORM / AIFF / AIFC
    if (
      bytes.length >= 12 &&
      bytes[0] === 0x46 && bytes[1] === 0x4f && bytes[2] === 0x52 && bytes[3] === 0x4d &&
      bytes[8] === 0x41 && bytes[9] === 0x49 && bytes[10] === 0x46 && (bytes[11] === 0x46 || bytes[11] === 0x43)
    ) {
      return parseAiff(bytes, mimeType);
    }

    // 4. Ogg ("OggS")
    if (bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) {
      return parseOgg(bytes, mimeType);
    }

    // 5. EBML / Matroska / WebM
    if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
      return parseMatroskaPrefix(bytes, mimeType);
    }

    // 6. ISO BMFF / MP4 / M4A / CMAF (ftyp / styp / moof / moov)
    if (isIsoBmffPrefix(bytes)) {
      return parseIsoBmff(bytes, mimeType);
    }

    // 7. Dolby TrueHD / MLP raw access unit (major sync word 0xF8726FBA or 0xF8726FBB at offset 4)
    if (bytes.length >= 12 && bytes[4] === 0xf8 && bytes[5] === 0x72 && bytes[6] === 0x6f && (bytes[7] === 0xba || bytes[7] === 0xbb)) {
      return parseTrueHdRaw(bytes, mimeType);
    }
  }

  // 8. AC-3 / E-AC-3 raw syncframe (0x0B77)
  if (bytes.length >= 8 && bytes[0] === 0x0b && bytes[1] === 0x77) {
    const ac3Result = parseAc3OrEac3Stream(bytes, mimeType);
    if (ac3Result) return ac3Result;
  }

  // 9. Playlist text (HLS / DASH)
  const textHead = decodeAsciiPrefix(bytes, 4096);
  if (textHead) {
    if (textHead.trimStart().startsWith('#EXTM3U')) {
      return parseManifestPrefix('hls', textHead, mimeType ?? 'application/vnd.apple.mpegurl');
    }
    if (textHead.includes('<MPD')) {
      return parseManifestPrefix('dash', textHead, mimeType ?? 'application/dash+xml');
    }
  }

  // 10. ID3v2-prefixed or raw MPEG Audio / AAC ADTS
  const mpegResult = parseMpegOrAdts(bytes, mimeType);
  if (mpegResult) return mpegResult;

  // 11. MIME fallback (still never claims Atmos from MIME alone)
  const mimeHint = hintFromMimeType(mimeType);
  if (mimeHint.codec || mimeHint.container) {
    return {
      codec: (mimeHint.codec as AudioCodec) ?? 'unknown',
      container: (mimeHint.container as AudioContainer) ?? 'unknown',
      mimeType,
      evidenceSource: 'mime',
    };
  }

  return {
    codec: 'unknown',
    container: 'unknown',
    mimeType,
    evidenceSource: 'unknown',
  };
}

function parseFlac(bytes: Uint8Array, mimeType?: string): FormatDetectionResult {
  const result: FormatDetectionResult = {
    codec: 'flac',
    container: 'flac',
    mimeType: mimeType ?? 'audio/flac',
    evidenceSource: 'bitstream',
  };

  if (bytes.length >= 42) {
    const blockHeader = bytes[4];
    const blockType = blockHeader & 0x7f;
    const blockLen = (bytes[5] << 16) | (bytes[6] << 8) | bytes[7];
    if (blockType === 0 && blockLen >= 34 && bytes.length >= 42) {
      const s = 8; // STREAMINFO start
      const sampleRate = (bytes[s + 10] << 12) | (bytes[s + 11] << 4) | (bytes[s + 12] >> 4);
      const channels = ((bytes[s + 12] >> 1) & 0x07) + 1;
      const bitDepth = (((bytes[s + 12] & 0x01) << 4) | (bytes[s + 13] >> 4)) + 1;
      const totalSamplesHi = bytes[s + 13] & 0x0f;
      const totalSamplesLo = ((bytes[s + 14] << 24) | (bytes[s + 15] << 16) | (bytes[s + 16] << 8) | bytes[s + 17]) >>> 0;
      const totalSamples = totalSamplesHi * 0x1_0000_0000 + totalSamplesLo;
      if (sampleRate > 0) result.sampleRate = sampleRate;
      if (channels > 0) {
        result.channels = channels;
        result.channelLayout = channels === 2 ? '2.0 (L R)' : channels === 1 ? '1.0 (C)' : `${channels}ch`;
      }
      if (bitDepth >= 4 && bitDepth <= 32) result.bitDepth = bitDepth;
      if (totalSamples > 0 && sampleRate > 0) {
        result.duration = totalSamples / sampleRate;
      }
    }
  }
  return result;
}

function parseWav(bytes: Uint8Array, mimeType?: string): FormatDetectionResult {
  const result: FormatDetectionResult = {
    codec: 'wav',
    container: 'wav',
    mimeType: mimeType ?? 'audio/wav',
    evidenceSource: 'container-box',
  };

  let offset = 12;
  let byteRate = 0;
  while (offset + 8 <= bytes.length) {
    const id = ascii(bytes, offset, 4);
    const size = readU32LE(bytes, offset + 4);
    const dataOffset = offset + 8;
    if (id === 'fmt ' && size >= 16 && dataOffset + 16 <= bytes.length) {
      const channels = readU16LE(bytes, dataOffset + 2);
      const sampleRate = readU32LE(bytes, dataOffset + 4);
      byteRate = readU32LE(bytes, dataOffset + 8);
      const bitsPerSample = readU16LE(bytes, dataOffset + 14);
      if (channels > 0) result.channels = channels;
      if (sampleRate > 0) result.sampleRate = sampleRate;
      if (bitsPerSample > 0) result.bitDepth = bitsPerSample;
      if (byteRate > 0) result.bitrate = byteRate * 8;
      if (channels === 2) result.channelLayout = '2.0 (L R)';
      else if (channels === 1) result.channelLayout = '1.0 (C)';
      else if (channels > 0) result.channelLayout = `${channels}ch`;
    } else if (id === 'data' && byteRate > 0 && size > 0) {
      result.duration = size / byteRate;
    }
    const padded = size + (size & 1);
    if (padded < 0 || dataOffset + padded <= offset) break;
    offset = dataOffset + padded;
  }

  return result;
}

function parseAiff(bytes: Uint8Array, mimeType?: string): FormatDetectionResult {
  const result: FormatDetectionResult = {
    codec: 'aiff',
    container: 'aiff',
    mimeType: mimeType ?? 'audio/aiff',
    evidenceSource: 'container-box',
  };

  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const id = ascii(bytes, offset, 4);
    const size = readU32BE(bytes, offset + 4);
    const dataOffset = offset + 8;
    if (id === 'COMM' && size >= 18 && dataOffset + 18 <= bytes.length) {
      const channels = readU16BE(bytes, dataOffset);
      const numSampleFrames = readU32BE(bytes, dataOffset + 2);
      const sampleSize = readU16BE(bytes, dataOffset + 6);
      const sampleRate = decodeIeeeExtended80(bytes, dataOffset + 8);
      if (channels > 0) result.channels = channels;
      if (sampleSize > 0) result.bitDepth = sampleSize;
      if (sampleRate && sampleRate > 0) {
        result.sampleRate = Math.round(sampleRate);
        if (numSampleFrames > 0) result.duration = numSampleFrames / sampleRate;
        if (channels > 0 && sampleSize > 0) result.bitrate = Math.round(sampleRate * channels * sampleSize);
      }
    }
    const padded = size + (size & 1);
    if (padded < 0 || dataOffset + padded <= offset) break;
    offset = dataOffset + padded;
  }

  return result;
}

function parseOgg(bytes: Uint8Array, mimeType?: string): FormatDetectionResult {
  const head = decodeAsciiPrefix(bytes, Math.min(bytes.length, 128)) ?? '';
  let codec: AudioCodec = 'unknown';
  if (head.includes('OpusHead')) codec = 'opus';
  else if (head.includes('vorbis')) codec = 'vorbis';
  else if (head.includes('FLAC')) codec = 'flac';

  return {
    codec,
    container: 'ogg',
    mimeType: mimeType ?? (codec === 'opus' ? 'audio/opus' : 'audio/ogg'),
    evidenceSource: codec === 'unknown' ? 'container-box' : 'bitstream',
  };
}

function parseMatroskaPrefix(bytes: Uint8Array, mimeType?: string): FormatDetectionResult {
  const head = decodeAsciiPrefix(bytes, Math.min(bytes.length, 16384)) ?? '';
  let codec: AudioCodec = 'unknown';
  if (head.includes('A_TRUEHD')) codec = 'truehd';
  else if (head.includes('A_EAC3')) codec = 'eac3';
  else if (head.includes('A_AC3')) codec = 'ac3';
  else if (head.includes('A_FLAC')) codec = 'flac';
  else if (head.includes('A_ALAC')) codec = 'alac';
  else if (head.includes('A_AAC')) codec = 'aac';
  else if (head.includes('A_MPEG/L3')) codec = 'mp3';
  else if (head.includes('A_OPUS')) codec = 'opus';
  else if (head.includes('A_VORBIS')) codec = 'vorbis';

  return {
    codec,
    container: 'matroska',
    mimeType: mimeType ?? 'audio/matroska',
    evidenceSource: 'container-box',
    ...(codec === 'eac3' || codec === 'truehd'
      ? { warnings: [`Matroska ${codec} track identified; in-band object metadata requires segment-level inspection`] }
      : {}),
  };
}

function parseManifestPrefix(
  container: 'hls' | 'dash',
  text: string,
  mimeType: string,
): FormatDetectionResult {
  const codecsMatch = /codecs\s*=\s*["']([^"']+)["']/i.exec(text);
  const declared = codecsMatch?.[1]?.toLowerCase() ?? '';
  let codec: AudioCodec = 'unknown';
  if (declared.includes('ec-3') || declared.includes('ec+3')) codec = 'eac3';
  else if (declared.includes('ac-3')) codec = 'ac3';
  else if (declared.includes('mlpa')) codec = 'truehd';
  else if (declared.includes('alac')) codec = 'alac';
  else if (declared.includes('flac')) codec = 'flac';
  else if (declared.includes('mp4a')) codec = 'aac';
  else if (declared.includes('opus')) codec = 'opus';

  const encrypted = /KEYFORMAT|ContentProtection|cenc:|#EXT-X-KEY:METHOD=SAMPLE-AES/i.test(text);
  const dashJocSignaled =
    container === 'dash' &&
    /tag:dolby\.com,2018:dash:EC3_ExtensionType:2018[^>]*value\s*=\s*["']JOC["']/i.test(text);
  const dashComplexityMatch =
    container === 'dash'
      ? /tag:dolby\.com,2018:dash:EC3_ExtensionComplexityIndex:2018[^>]*value\s*=\s*["'](\d+)["']/i.exec(text)
      : null;
  const hlsChannelsMatch =
    container === 'hls' ? /CHANNELS\s*=\s*["']([^"']*\/JOC)["']/i.exec(text) : null;

  const warnings: string[] = [
    `${container.toUpperCase()} manifest detected; in-band JOC bitstream verification requires inspecting an unencrypted media segment`,
  ];
  if (encrypted) {
    warnings.push('Manifest indicates encrypted/protected segments');
  }

  return {
    codec,
    container,
    mimeType,
    encrypted: encrypted || undefined,
    evidenceSource: codec !== 'unknown' ? 'container-box' : 'mime',
    warnings,
    ...(dashJocSignaled || hlsChannelsMatch
      ? {
          details: {
            ...(dashJocSignaled ? { dashJocSignaled: true } : {}),
            ...(dashComplexityMatch ? { jocComplexityIndex: Number(dashComplexityMatch[1]) } : {}),
            ...(hlsChannelsMatch ? { hlsJocChannels: hlsChannelsMatch[1] } : {}),
          },
        }
      : {}),
  };
}

function parseTrueHdRaw(bytes: Uint8Array, mimeType?: string): FormatDetectionResult {
  // TrueHD major sync word 0xF8726FBA at offset 4; format_info at offset 8..11
  const isTrueHd = bytes[7] === 0xba;
  let sampleRate: number | undefined;
  if (bytes.length >= 12 && isTrueHd) {
    const rateBits = (bytes[8] >> 4) & 0x0f;
    const baseRate = (rateBits & 0x08) ? 44100 : 48000;
    const mult = 1 << (rateBits & 0x03);
    if (mult <= 4) sampleRate = baseRate * mult;
  }
  return {
    codec: isTrueHd ? 'truehd' : 'unknown',
    container: isTrueHd ? 'raw-truehd' : 'unknown',
    sampleRate,
    bitDepth: isTrueHd ? 24 : undefined,
    mimeType: mimeType ?? 'audio/truehd',
    evidenceSource: 'bitstream',
  };
}

export function parseAc3OrEac3Stream(bytes: Uint8Array, mimeType?: string): FormatDetectionResult | null {
  const frames: Eac3FrameInfo[] = [];
  let offset = 0;

  while (offset + 8 <= bytes.length && frames.length < 32) {
    if (bytes[offset] !== 0x0b || bytes[offset + 1] !== 0x77) break;
    const frame = parseSingleAc3OrEac3Frame(bytes, offset);
    if (!frame) break;
    frames.push(frame);
    if (offset + frame.frameSizeBytes > bytes.length) break;
    offset += frame.frameSizeBytes;
  }

  if (frames.length === 0) return null;
  const primary = frames[0];
  const isEac3 = primary.isEac3;
  const totalBitrate = Math.round((primary.frameSizeBytes * 8 * primary.sampleRate) / (primary.blocksPerFrame * 256));

  return {
    codec: isEac3 ? 'eac3' : 'ac3',
    container: isEac3 ? 'raw-ec3' : 'raw-ac3',
    sampleRate: primary.sampleRate,
    channels: primary.channels,
    channelLayout: primary.channelLayout,
    bitrate: Number.isFinite(totalBitrate) && totalBitrate > 0 ? totalBitrate : undefined,
    mimeType: mimeType ?? (isEac3 ? 'audio/eac3' : 'audio/ac3'),
    evidenceSource: 'bitstream',
    eac3Frames: frames,
  };
}

export function parseSingleAc3OrEac3Frame(bytes: Uint8Array, offset: number): Eac3FrameInfo | null {
  if (offset + 8 > bytes.length) return null;
  if (bytes[offset] !== 0x0b || bytes[offset + 1] !== 0x77) return null;

  const bsid = (bytes[offset + 5] >> 3) & 0x1f;
  if (bsid <= 10) {
    // Standard AC-3
    const fscod = (bytes[offset + 4] >> 6) & 0x03;
    const frmsizecod = bytes[offset + 4] & 0x3f;
    if (fscod > 2 || frmsizecod >= AC3_FRAME_SIZE_TABLE.length) return null;
    const frameWords = AC3_FRAME_SIZE_TABLE[frmsizecod][fscod];
    const frameSizeBytes = frameWords * 2;
    const sampleRate = AC3_SAMPLE_RATES[fscod];
    const reader = new BitReader(bytes, offset + 5);
    reader.skipBits(5); // bsid
    reader.skipBits(3); // bsmod
    const acmod = reader.readBits(3);
    if (acmod === undefined) return null;
    if ((acmod & 1) && acmod !== 1) reader.skipBits(2); // cmixlev
    if (acmod & 4) reader.skipBits(2); // surmixlev
    if (acmod === 2) reader.skipBits(2); // dsurmod
    const lfeBit = reader.readBits(1);
    if (lfeBit === undefined) return null;
    const lfeon = lfeBit === 1;
    const { channels, layout } = formatChannelLayout(acmod, lfeon);
    const sliceEnd = Math.min(bytes.length, offset + frameSizeBytes);
    return {
      offset,
      frameSizeBytes,
      bsid,
      isEac3: false,
      sampleRate,
      blocksPerFrame: 6,
      acmod,
      lfeon,
      channels,
      channelLayout: layout,
      rawFrame: bytes.subarray(offset, sliceEnd),
    };
  }

  if (bsid >= 11 && bsid <= 16) {
    // E-AC-3 (ATSC A/52 Annex E)
    const reader = new BitReader(bytes, offset + 2);
    const streamType = reader.readBits(2);
    const substreamId = reader.readBits(3);
    const frmsiz = reader.readBits(11);
    const fscod = reader.readBits(2);
    if (streamType === undefined || substreamId === undefined || frmsiz === undefined || fscod === undefined) return null;
    if (streamType === 3) return null;

    let sampleRate: number;
    let blocksPerFrame: number;
    if (fscod === 3) {
      const fscod2 = reader.readBits(2);
      if (fscod2 === undefined || fscod2 > 2) return null;
      sampleRate = EAC3_HALF_SAMPLE_RATES[fscod2];
      blocksPerFrame = 6;
    } else {
      const numblkscod = reader.readBits(2);
      if (numblkscod === undefined) return null;
      sampleRate = AC3_SAMPLE_RATES[fscod];
      blocksPerFrame = EAC3_BLOCKS_TABLE[numblkscod];
    }

    const acmod = reader.readBits(3);
    const lfeBit = reader.readBits(1);
    if (acmod === undefined || lfeBit === undefined) return null;
    const lfeon = lfeBit === 1;
    const frameSizeBytes = (frmsiz + 1) * 2;
    const { channels, layout } = formatChannelLayout(acmod, lfeon);
    const sliceEnd = Math.min(bytes.length, offset + frameSizeBytes);

    return {
      offset,
      frameSizeBytes,
      bsid,
      isEac3: true,
      streamType,
      substreamId,
      sampleRate,
      blocksPerFrame,
      acmod,
      lfeon,
      channels,
      channelLayout: layout,
      rawFrame: bytes.subarray(offset, sliceEnd),
    };
  }

  return null;
}

function isIsoBmffPrefix(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false;
  const tag = ascii(bytes, 4, 4);
  return tag === 'ftyp' || tag === 'styp' || tag === 'moov' || tag === 'moof' || tag === 'sidx';
}

function parseIsoBmff(bytes: Uint8Array, mimeType?: string): FormatDetectionResult {
  const sampleEntries: string[] = [];
  const warnings: string[] = [];
  let container: AudioContainer = 'mp4';
  let dec3Payload: Uint8Array | undefined;
  let codec: AudioCodec = 'unknown';
  let sampleRate: number | undefined;
  let bitDepth: number | undefined;
  let channels: number | undefined;
  let channelLayout: string | undefined;
  let bitrate: number | undefined;
  let encrypted = false;
  let majorBrand = '';
  let sawStsd = false;

  const walkBoxes = (start: number, end: number, depth: number): void => {
    if (depth > 8) return;
    let pos = start;
    while (pos + 8 <= end) {
      let boxSize = readU32BE(bytes, pos);
      const boxType = ascii(bytes, pos + 4, 4);
      let headerSize = 8;
      if (boxSize === 1) {
        if (pos + 16 > end) break;
        const hi = readU32BE(bytes, pos + 8);
        const lo = readU32BE(bytes, pos + 12);
        boxSize = hi * 0x1_0000_0000 + lo;
        headerSize = 16;
      } else if (boxSize === 0) {
        boxSize = end - pos;
      }
      if (boxSize < headerSize || pos + boxSize > end) {
        // Still inspect partial container boxes if they fit within our bounded prefix
        const boundedEnd = end;
        if (boxType === 'moov' || boxType === 'trak' || boxType === 'mdia' || boxType === 'minf' || boxType === 'stbl') {
          walkBoxes(pos + headerSize, boundedEnd, depth + 1);
        }
        break;
      }

      const payloadStart = pos + headerSize;
      const payloadEnd = pos + boxSize;

      if (boxType === 'ftyp' && payloadStart + 4 <= payloadEnd) {
        majorBrand = ascii(bytes, payloadStart, 4);
        if (majorBrand === 'M4A ') container = 'm4a';
        else if (majorBrand === 'cmfc' || majorBrand === 'iso6' || majorBrand === 'dash' || majorBrand === 'msdh') container = 'cmaf';
      } else if (boxType === 'moof') {
        if (container === 'mp4') container = 'cmaf';
      } else if (boxType === 'stsd' && payloadStart + 8 <= payloadEnd) {
        sawStsd = true;
        walkStsd(payloadStart + 8, payloadEnd, depth + 1);
      } else if (boxType === 'pssh' || boxType === 'tenc' || boxType === 'schm') {
        encrypted = true;
      } else if (boxType === 'frma' && payloadStart + 4 <= payloadEnd) {
        const origFormat = ascii(bytes, payloadStart, 4);
        if (origFormat === 'ec-3') codec = 'eac3';
        else if (origFormat === 'ac-3') codec = 'ac3';
        else if (origFormat === 'mlpa') codec = 'truehd';
      } else if (boxType === 'moov' || boxType === 'trak' || boxType === 'mdia' || boxType === 'minf' || boxType === 'stbl' || boxType === 'sinf' || boxType === 'schi') {
        walkBoxes(payloadStart, payloadEnd, depth + 1);
      }

      pos = payloadEnd;
    }
  };

  const walkStsd = (start: number, end: number, depth: number): void => {
    let pos = start;
    while (pos + 8 <= end) {
      const boxSize = readU32BE(bytes, pos);
      const entryType = ascii(bytes, pos + 4, 4);
      if (boxSize < 8 || pos + boxSize > end) break;
      sampleEntries.push(entryType);

      if (entryType === 'ec-3') codec = 'eac3';
      else if (entryType === 'ac-3' && codec === 'unknown') codec = 'ac3';
      else if (entryType === 'mlpa' && codec === 'unknown') codec = 'truehd';
      else if (entryType === 'alac' && codec === 'unknown') codec = 'alac';
      else if (entryType === 'fLaC' && codec === 'unknown') codec = 'flac';
      else if (entryType === 'mp4a' && codec === 'unknown') codec = 'aac';
      else if (entryType === 'Opus' && codec === 'unknown') codec = 'opus';
      else if (entryType === 'enca') encrypted = true;

      // AudioSampleEntry v0=28 bytes, v1=44 bytes, v2=64 bytes after 8-byte header
      if (pos + 8 + 28 <= pos + boxSize) {
        const version = readU16BE(bytes, pos + 16);
        const entryChannels = readU16BE(bytes, pos + 24);
        const entrySampleSize = readU16BE(bytes, pos + 26);
        const entrySampleRate = readU16BE(bytes, pos + 32);
        const isPcmOrLossless = entryType === 'alac' || entryType === 'fLaC' || entryType === 'mlpa' || entryType === 'lpcm';
        if (!channels && entryChannels > 0) channels = entryChannels;
        if (!bitDepth && entrySampleSize > 0 && isPcmOrLossless) bitDepth = entrySampleSize;
        if (!sampleRate && entrySampleRate > 0) sampleRate = entrySampleRate;

        const childOffset = pos + 8 + (version === 2 ? 64 : version === 1 ? 44 : 28);
        if (childOffset < pos + boxSize) {
          walkSampleEntryChildren(childOffset, pos + boxSize, entryType, depth + 1);
        }
      }
      pos += boxSize;
    }
  };

  const walkSampleEntryChildren = (start: number, end: number, entryType: string, depth: number): void => {
    if (depth > 10) return;
    let pos = start;
    while (pos + 8 <= end) {
      const boxSize = readU32BE(bytes, pos);
      const boxType = ascii(bytes, pos + 4, 4);
      if (boxSize < 8 || pos + boxSize > end) break;
      const payloadStart = pos + 8;
      const payloadEnd = pos + boxSize;
      if (boxType === 'dec3') {
        dec3Payload = bytes.subarray(payloadStart, payloadEnd);
        codec = 'eac3';
        const parsedDec3 = parseDec3Box(dec3Payload);
        if (!parsedDec3) {
          warnings.push('ISO BMFF dec3 box is malformed or truncated');
        } else {
          if (parsedDec3.sampleRate) sampleRate = parsedDec3.sampleRate;
          if (parsedDec3.channels) channels = parsedDec3.channels;
          if (parsedDec3.channelLayout) channelLayout = parsedDec3.channelLayout;
          if (parsedDec3.dataRateKbps > 0) bitrate = parsedDec3.dataRateKbps * 1000;
        }
      } else if (boxType === 'dac3' && codec === 'unknown') {
        codec = 'ac3';
      } else if (boxType === 'dmlp') {
        codec = 'truehd';
        if (payloadEnd - payloadStart >= 4) {
          const rateBits = (bytes[payloadStart] >> 4) & 0x0f;
          const baseRate = (rateBits & 0x08) ? 44100 : 48000;
          const mult = 1 << (rateBits & 0x03);
          if (mult <= 4) sampleRate = baseRate * mult;
        }
      } else if (boxType === 'sinf') {
        encrypted = true;
        walkBoxes(payloadStart, payloadEnd, depth + 1);
      } else if (boxType === 'dfLa') {
        codec = 'flac';
      } else if (boxType === 'alac' && entryType === 'alac' && payloadEnd - payloadStart >= 28) {
        // 4-byte FullBox version/flags + 24-byte ALACSpecificConfig
        const cfg = payloadStart + 4;
        const alacBitDepth = bytes[cfg + 5];
        const alacChannels = bytes[cfg + 9];
        const alacSampleRate = readU32BE(bytes, cfg + 20);
        if (alacBitDepth >= 8 && alacBitDepth <= 32) bitDepth = alacBitDepth;
        if (alacChannels > 0) channels = alacChannels;
        if (alacSampleRate > 0) sampleRate = alacSampleRate;
      }
      pos = payloadEnd;
    }
  };

  walkBoxes(0, bytes.length, 0);

  if (!sawStsd && codec === 'unknown') {
    warnings.push('ISO BMFF sample description (stsd) not present in inspected prefix');
  }
  if (encrypted) {
    warnings.push('Encrypted/DRM-protected ISO BMFF stream cannot be verified for JOC/Atmos');
  }

  return {
    codec,
    container,
    sampleRate,
    bitDepth,
    channels,
    channelLayout: channelLayout ?? (channels === 2 ? '2.0 (L R)' : channels === 6 ? '5.1 (L C R Ls Rs LFE)' : channels ? `${channels}ch` : undefined),
    bitrate,
    mimeType: mimeType ?? 'audio/mp4',
    ...(encrypted ? { encrypted: true } : {}),
    evidenceSource: sawStsd ? 'container-box' : (warnings.length > 0 ? 'container-box' : 'unknown'),
    dec3Payload,
    sampleEntries: sampleEntries.length > 0 ? sampleEntries : undefined,
    ...(warnings.length > 0 ? { warnings } : {}),
    details: majorBrand ? { majorBrand } : undefined,
  };
}

function parseMpegOrAdts(bytes: Uint8Array, mimeType?: string): FormatDetectionResult | null {
  let offset = 0;

  // Skip ID3v2 tag if present
  if (
    bytes.length >= 10 &&
    bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33 &&
    bytes[6] < 0x80 && bytes[7] < 0x80 && bytes[8] < 0x80 && bytes[9] < 0x80
  ) {
    const tagSize =
      ((bytes[6] & 0x7f) << 21) |
      ((bytes[7] & 0x7f) << 14) |
      ((bytes[8] & 0x7f) << 7) |
      (bytes[9] & 0x7f);
    offset = 10 + tagSize;
  }

  if (offset + 7 > bytes.length) {
    // ID3v2 tag spans beyond prefix buffer; still likely MP3 if mime hints or ID3 present
    if (offset > 0) {
      return { codec: 'mp3', container: 'mpeg', mimeType: mimeType ?? 'audio/mpeg', evidenceSource: 'container-box' };
    }
    return null;
  }

  // Check MPEG/ADTS 12-bit syncword 0xFFF
  if (bytes[offset] !== 0xff || (bytes[offset + 1] & 0xe0) !== 0xe0) {
    if (offset > 0) {
      return { codec: 'mp3', container: 'mpeg', mimeType: mimeType ?? 'audio/mpeg', evidenceSource: 'container-box' };
    }
    return null;
  }

  const layer = (bytes[offset + 1] >> 1) & 0x03;
  if (layer === 0) {
    // ADTS AAC
    const freqIdx = (bytes[offset + 2] >> 2) & 0x0f;
    const chanCfg = ((bytes[offset + 2] & 0x01) << 2) | ((bytes[offset + 3] >> 6) & 0x03);
    if (freqIdx < ADTS_SAMPLE_RATES.length) {
      return {
        codec: 'aac',
        container: 'aac-adts',
        sampleRate: ADTS_SAMPLE_RATES[freqIdx],
        channels: chanCfg > 0 ? chanCfg : undefined,
        mimeType: mimeType ?? 'audio/aac',
        evidenceSource: 'bitstream',
      };
    }
  }

  if (layer === 1) {
    // MPEG Layer III (MP3)
    const versionBits = (bytes[offset + 1] >> 3) & 0x03;
    const bitrateIdx = (bytes[offset + 2] >> 4) & 0x0f;
    const srIdx = (bytes[offset + 2] >> 2) & 0x03;
    const channelMode = (bytes[offset + 3] >> 6) & 0x03;
    if (versionBits !== 1 && srIdx < 3 && bitrateIdx > 0 && bitrateIdx < 15) {
      const sampleRate =
        versionBits === 3 ? MPEG_V1_SAMPLE_RATES[srIdx] :
        versionBits === 2 ? MPEG_V2_SAMPLE_RATES[srIdx] :
        MPEG_V25_SAMPLE_RATES[srIdx];
      const bitrate = (versionBits === 3 ? MP3_V1_L3_BITRATES[bitrateIdx] : MP3_V2_L3_BITRATES[bitrateIdx]) * 1000;
      const channels = channelMode === 3 ? 1 : 2;
      return {
        codec: 'mp3',
        container: 'mpeg',
        sampleRate,
        channels,
        channelLayout: channels === 1 ? '1.0 (C)' : '2.0 (L R)',
        bitrate,
        mimeType: mimeType ?? 'audio/mpeg',
        evidenceSource: 'bitstream',
      };
    }
  }

  return null;
}

function decodeIeeeExtended80(bytes: Uint8Array, offset: number): number | undefined {
  const expon = ((bytes[offset] & 0x7f) << 8) | bytes[offset + 1];
  const hiMant = readU32BE(bytes, offset + 2);
  const loMant = readU32BE(bytes, offset + 6);
  if (expon === 0 && hiMant === 0 && loMant === 0) return 0;
  if (expon === 0x7fff) return undefined;
  const sign = (bytes[offset] & 0x80) !== 0 ? -1 : 1;
  const e = expon - 16383;
  const mant = hiMant * 2 ** (e - 31) + loMant * 2 ** (e - 63);
  return sign * mant;
}

function decodeAsciiPrefix(bytes: Uint8Array, maxLen: number): string | undefined {
  const len = Math.min(bytes.length, maxLen);
  let text = '';
  for (let i = 0; i < len; i += 1) {
    const b = bytes[i];
    if (b === 0) continue;
    text += String.fromCharCode(b);
  }
  return text;
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += String.fromCharCode(bytes[offset + i]);
  }
  return out;
}

function readU16BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 8) | bytes[offset + 1]) >>> 0;
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function readU16LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] | (bytes[offset + 1] << 8)) >>> 0;
}

function readU32LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

export function getAc3BitrateKbps(frmsizecod: number): number | undefined {
  const idx = Math.floor(frmsizecod / 2);
  return AC3_BITRATE_KBPS[idx];
}
