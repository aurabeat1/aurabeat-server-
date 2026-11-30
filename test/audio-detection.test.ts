import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AudioInspector,
  buildSpatialMetadata,
  detectAtmos,
  detectAudioFormat,
  detectJoc,
  parseDec3Box,
  parseEmdfContainer,
} from '../src/audio/index.js';

/**
 * NOTE: All binary payloads in this suite are synthetic/controlled bitstream and
 * container fixtures constructed from ETSI TS 102 366 / TS 103 420 / ISO BMFF /
 * FLAC / ALAC specifications. They validate parser and detector behavior, not
 * live commercial Atmos streaming.
 */

class BitWriter {
  private bits: number[] = [];

  writeBits(value: number, count: number): void {
    for (let i = count - 1; i >= 0; i -= 1) {
      this.bits.push((value >> i) & 1);
    }
  }

  toBytes(): Uint8Array {
    while (this.bits.length % 8 !== 0) this.bits.push(0);
    const out = new Uint8Array(this.bits.length / 8);
    for (let i = 0; i < out.length; i += 1) {
      let b = 0;
      for (let j = 0; j < 8; j += 1) {
        b = (b << 1) | this.bits[i * 8 + j];
      }
      out[i] = b;
    }
    return out;
  }
}

function buildValidEmdfContainer(payloadIds: number[]): Uint8Array {
  const bw = new BitWriter();
  bw.writeBits(0, 2); // emdf_version = 0
  bw.writeBits(0, 3); // key_id = 0

  for (const id of payloadIds) {
    bw.writeBits(id, 5); // emdf_payload_id
    bw.writeBits(0, 1);  // smploffste = 0
    bw.writeBits(0, 1);  // duratione = 0
    bw.writeBits(0, 1);  // groupide = 0
    bw.writeBits(1, 1);  // codecdatae = 1
    bw.writeBits(0, 8);  // codecdata = 0
    bw.writeBits(0, 1);  // discard_unknown_payload = 0
    bw.writeBits(1, 1);  // payload_frame_aligned = 1
    bw.writeBits(0, 1);  // create_duplicate = 0
    bw.writeBits(0, 1);  // remove_duplicate = 0
    bw.writeBits(0, 5);  // priority = 0
    bw.writeBits(0, 2);  // proc_allowed = 0
    // payload_size via variable_bits(8): 2 bytes, cont=0
    bw.writeBits(2, 8);
    bw.writeBits(0, 1);
    bw.writeBits(0xaa, 8);
    bw.writeBits(0xbb, 8);
  }

  bw.writeBits(0, 5); // payload_id = 0 terminator
  bw.writeBits(1, 2); // primary protection code = 1 (1 byte)
  bw.writeBits(0, 2); // secondary protection code = 0 (0 bytes)
  bw.writeBits(0, 8); // 1 protection byte

  const body = bw.toBytes();
  const out = new Uint8Array(4 + body.length);
  out[0] = 0x58;
  out[1] = 0x38;
  out[2] = (body.length >> 8) & 0xff;
  out[3] = body.length & 0xff;
  out.set(body, 4);
  return out;
}

function makeEac3Frame(options?: {
  frameSizeBytes?: number;
  emdfBytes?: Uint8Array;
  fakeSyncBytes?: boolean;
}): Uint8Array {
  const size = options?.frameSizeBytes ?? 96;
  const buf = new Uint8Array(size);
  buf[0] = 0x0b;
  buf[1] = 0x77;
  const frmsiz = (size / 2) - 1;
  buf[2] = (frmsiz >> 8) & 0x07;
  buf[3] = frmsiz & 0xff;
  buf[4] = 0x3f; // 48kHz, 6 blocks, acmod=7 (5.0), lfeon=1
  buf[5] = 0x87; // bsid=16

  if (options?.emdfBytes) {
    buf.set(options.emdfBytes, 16);
  } else if (options?.fakeSyncBytes) {
    // Random/corrupt bytes starting with 0x5838 that must NOT pass Annex H validation
    buf[16] = 0x58;
    buf[17] = 0x38;
    buf[18] = 0x00;
    buf[19] = 0x0a;
    buf[20] = 0xff; // invalid version=3 & bogus payload
  }
  return buf;
}

function makeAc3Frame(): Uint8Array {
  const buf = new Uint8Array(2048);
  buf[0] = 0x0b;
  buf[1] = 0x77;
  buf[4] = (0 << 6) | 32; // fscod=0 (48kHz), frmsizecod=32
  buf[5] = (8 << 3) | 0;  // bsid=8, bsmod=0
  buf[6] = 0xe1;          // acmod=7 (5.0), lfeon=1
  return buf;
}

function makeFlacHeader(sampleRate = 96000, channels = 2, bitDepth = 24, totalSamples = 96000 * 10): Uint8Array {
  const buf = new Uint8Array(42);
  buf[0] = 0x66; buf[1] = 0x4c; buf[2] = 0x61; buf[3] = 0x43;
  buf[4] = 0x80;
  buf[5] = 0x00; buf[6] = 0x00; buf[7] = 0x22;
  const s = 8;
  buf[s + 10] = (sampleRate >> 12) & 0xff;
  buf[s + 11] = (sampleRate >> 4) & 0xff;
  buf[s + 12] = ((sampleRate & 0x0f) << 4) | (((channels - 1) & 0x07) << 1) | (((bitDepth - 1) >> 4) & 0x01);
  buf[s + 13] = (((bitDepth - 1) & 0x0f) << 4) | Math.floor(totalSamples / 0x1_0000_0000);
  const lo = totalSamples >>> 0;
  buf[s + 14] = (lo >>> 24) & 0xff;
  buf[s + 15] = (lo >>> 16) & 0xff;
  buf[s + 16] = (lo >>> 8) & 0xff;
  buf[s + 17] = lo & 0xff;
  return buf;
}

function box(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, out.length, false);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(payload, 8);
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((acc, p) => acc + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function makeMp4WithDec3(withJoc: boolean, corruptDec3 = false): Uint8Array {
  let dec3Payload: Uint8Array;
  if (corruptDec3) {
    dec3Payload = new Uint8Array([0x18, 0x00, 0x20]); // truncated dec3
  } else {
    dec3Payload = new Uint8Array(withJoc ? 7 : 5);
    dec3Payload[0] = 0x18;
    dec3Payload[1] = 0x00; // data_rate=768 kbps, num_ind_sub=0
    dec3Payload[2] = 0x20; // fscod=0 (48kHz, 0b00), bsid=16 (0b10000), res=0
    dec3Payload[3] = 0x0f; // acmod=7, lfeon=1 (5.1)
    dec3Payload[4] = 0x00;
    if (withJoc) {
      dec3Payload[5] = 0x01; // flag_ec3_extension_type_a = 1
      dec3Payload[6] = 16;   // complexity_index_type_a = 16
    }
  }

  const dec3Box = box('dec3', dec3Payload);
  const sampleEntryHeader = new Uint8Array(28);
  const seView = new DataView(sampleEntryHeader.buffer);
  seView.setUint16(16, 2, false);  // generic muxer channelcount=2; dec3 has true 5.1
  seView.setUint16(18, 16, false);
  seView.setUint16(24, 48000, false);
  const ec3Box = box('ec-3', concat(sampleEntryHeader, dec3Box));

  const stsdHeader = new Uint8Array(8);
  new DataView(stsdHeader.buffer).setUint32(4, 1, false);
  const stsdBox = box('stsd', concat(stsdHeader, ec3Box));
  const moovBox = box('moov', box('trak', box('mdia', box('minf', box('stbl', stsdBox)))));
  const ftypPayload = new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 1]);
  return concat(box('ftyp', ftypPayload), moovBox);
}

function makeM4aWithAlac(sampleRate = 96000, channels = 2, bitDepth = 24): Uint8Array {
  const alacCfg = new Uint8Array(28); // 4-byte version/flags + 24-byte ALACSpecificConfig
  const view = new DataView(alacCfg.buffer);
  alacCfg[4 + 5] = bitDepth;
  alacCfg[4 + 9] = channels;
  view.setUint32(4 + 20, sampleRate, false);

  const sampleEntryHeader = new Uint8Array(28);
  const seView = new DataView(sampleEntryHeader.buffer);
  seView.setUint16(16, 2, false);
  seView.setUint16(18, 16, false);
  seView.setUint16(24, 44100, false);
  const alacEntry = box('alac', concat(sampleEntryHeader, box('alac', alacCfg)));

  const stsdHeader = new Uint8Array(8);
  new DataView(stsdHeader.buffer).setUint32(4, 1, false);
  const stsdBox = box('stsd', concat(stsdHeader, alacEntry));
  const moovBox = box('moov', box('trak', box('mdia', box('minf', box('stbl', stsdBox)))));
  const ftypPayload = new Uint8Array([0x4d, 0x34, 0x41, 0x20, 0, 0, 0, 0]); // "M4A "
  return concat(box('ftyp', ftypPayload), moovBox);
}

test('identifies synthetic E-AC-3 JOC bitstream with valid Annex H EMDF JOC + OAMD payloads', () => {
  const emdf = buildValidEmdfContainer([11, 14]); // OAMD + JOC
  const parsedEmdf = parseEmdfContainer(emdf, 0);
  assert.equal(parsedEmdf.ok, true);

  const frame = makeEac3Frame({ frameSizeBytes: 96, emdfBytes: emdf });
  const detection = detectAudioFormat(frame);
  assert.equal(detection.codec, 'eac3');
  assert.equal(detection.container, 'raw-ec3');
  assert.equal(detection.sampleRate, 48000);
  assert.equal(detection.channels, 6);

  const atmos = detectAtmos(detection);
  assert.equal(atmos.codec, 'eac3-joc');
  assert.equal(atmos.spatial, true);
  assert.equal(atmos.atmos, true);
  assert.equal(atmos.atmosVerified, true);
  assert.equal(atmos.joc.present, true);
  assert.equal(atmos.joc.verified, true);
  assert.equal(atmos.joc.oamdPresent, true);
  assert.equal(atmos.evidenceSource, 'bitstream');
});

test('identifies ISO BMFF MP4 ec-3 with valid dec3 JOC complexity signaling', () => {
  const mp4 = makeMp4WithDec3(true);
  const detection = detectAudioFormat(mp4);
  assert.equal(detection.codec, 'eac3');
  assert.equal(detection.container, 'mp4');
  assert.equal(detection.channels, 6);
  assert.equal(detection.sampleRate, 48000);
  assert.equal(detection.bitrate, 768000);
  assert.ok(detection.dec3Payload);

  const dec3 = parseDec3Box(detection.dec3Payload!);
  assert.ok(dec3);
  assert.equal(dec3.hasJocExtension, true);
  assert.equal(dec3.complexityIndex, 16);

  const atmos = detectAtmos(detection);
  assert.equal(atmos.codec, 'eac3-joc');
  assert.equal(atmos.atmos, true);
  assert.equal(atmos.atmosVerified, true);
  assert.equal(atmos.evidenceSource, 'container-box');
});

test('ordinary E-AC-3 (including false 0x5838 bytes or upstream hints) is never falsely marked Atmos', () => {
  const ordinaryRaw = makeEac3Frame({ frameSizeBytes: 96, fakeSyncBytes: true });
  const rawDet = detectAudioFormat(ordinaryRaw);
  const rawAtmos = detectAtmos(rawDet, { codec: 'eac3-joc', atmos: true, audioMode: 'atmos' });
  assert.equal(rawAtmos.codec, 'eac3');
  assert.equal(rawAtmos.atmos, false);
  assert.equal(rawAtmos.atmosVerified, false);
  assert.equal(rawAtmos.upstreamAtmosHint, true);
  assert.equal(rawAtmos.joc.present, false);
  assert.ok(rawAtmos.warnings.some(w => /without JOC evidence/i.test(w)));

  const ordinaryMp4 = makeMp4WithDec3(false);
  const mp4Det = detectAudioFormat(ordinaryMp4);
  const mp4Atmos = detectAtmos(mp4Det, { atmos: true });
  assert.equal(mp4Atmos.codec, 'eac3');
  assert.equal(mp4Atmos.atmos, false);
  assert.equal(mp4Atmos.atmosVerified, false);
});

test('AC-3 5.1 bitstream is never falsely marked Atmos', () => {
  const ac3 = makeAc3Frame();
  const det = detectAudioFormat(ac3);
  assert.equal(det.codec, 'ac3');
  assert.equal(det.container, 'raw-ac3');
  assert.equal(det.sampleRate, 48000);
  assert.equal(det.channels, 6);

  const atmos = detectAtmos(det, { codec: 'eac3-joc', atmos: true });
  assert.equal(atmos.codec, 'ac3');
  assert.equal(atmos.atmos, false);
  assert.equal(atmos.atmosVerified, false);
});

test('FLAC and ALAC are accurately detected and never falsely marked Atmos', () => {
  const flac = makeFlacHeader(96000, 2, 24, 96000 * 12);
  const flacDet = detectAudioFormat(flac);
  assert.equal(flacDet.codec, 'flac');
  assert.equal(flacDet.container, 'flac');
  assert.equal(flacDet.sampleRate, 96000);
  assert.equal(flacDet.bitDepth, 24);
  assert.equal(flacDet.channels, 2);
  assert.equal(flacDet.duration, 12);

  const flacMeta = buildSpatialMetadata({
    detection: flacDet,
    upstream: { atmos: true, codec: 'atmos', format: 'flac' },
  });
  assert.equal(flacMeta.codec, 'flac');
  assert.equal(flacMeta.atmos, false);
  assert.equal(flacMeta.atmosVerified, false);
  assert.equal(flacMeta.spatial, false);

  const flac192 = makeFlacHeader(192000, 2, 24, 192000 * 10);
  const flac192Det = detectAudioFormat(flac192);
  assert.equal(flac192Det.codec, 'flac');
  assert.equal(flac192Det.container, 'flac');
  assert.equal(flac192Det.sampleRate, 192000);
  assert.equal(flac192Det.bitDepth, 24);
  assert.equal(flac192Det.channels, 2);
  assert.equal(flac192Det.duration, 10);
  const flac192Meta = buildSpatialMetadata({ detection: flac192Det });
  assert.equal(flac192Meta.sampleRate, 192000);
  assert.equal(flac192Meta.bitDepth, 24);
  assert.equal(flac192Meta.atmos, false);
  assert.equal(flac192Meta.atmosVerified, false);

  const alac = makeM4aWithAlac(96000, 2, 24);
  const alacDet = detectAudioFormat(alac);
  assert.equal(alacDet.codec, 'alac');
  assert.equal(alacDet.container, 'm4a');
  assert.equal(alacDet.sampleRate, 96000);
  assert.equal(alacDet.bitDepth, 24);
  assert.equal(alacDet.channels, 2);

  const alacMeta = buildSpatialMetadata({
    detection: alacDet,
    upstream: { atmos: true, audioMode: 'Dolby Atmos' },
  });
  assert.equal(alacMeta.codec, 'alac');
  assert.equal(alacMeta.atmos, false);
  assert.equal(alacMeta.atmosVerified, false);
});

test('handles invalid or incomplete JOC metadata and keeps upstream Atmos hints unverified', () => {
  const corruptMp4 = makeMp4WithDec3(false, true);
  const corruptDet = detectAudioFormat(corruptMp4);
  assert.equal(corruptDet.codec, 'eac3');
  assert.ok(corruptDet.warnings?.some(w => /dec3/i.test(w)));

  const corruptAtmos = detectAtmos(corruptDet);
  assert.equal(corruptAtmos.atmos, false);
  assert.equal(corruptAtmos.atmosVerified, false);

  // Uninspected stream with upstream Atmos hint must remain unverified (`atmos: false`)
  const hintOnly = buildSpatialMetadata({
    detection: { codec: 'unknown', container: 'unknown', evidenceSource: 'unknown' },
    upstream: { atmos: true, audioMode: 'Dolby Atmos', codec: 'eac3-joc' },
  });
  assert.equal(hintOnly.atmos, false);
  assert.equal(hintOnly.atmosVerified, false);
  assert.equal(hintOnly.upstreamAtmosHint, true);
  assert.equal(hintOnly.evidenceSource, 'upstream-metadata');
  assert.ok(hintOnly.warnings?.some(w => /unverified/i.test(w)));
});

test('identifies AAC ADTS and handles missing/unknown inputs safely', () => {
  const adts = new Uint8Array([0xff, 0xf1, 0x50, 0x80, 0x02, 0x00, 0xfc, 0x00]);
  const det = detectAudioFormat(adts);
  assert.equal(det.codec, 'aac');
  assert.equal(det.container, 'aac-adts');
  assert.equal(det.sampleRate, 44100);
  assert.equal(det.channels, 2);

  const inspector = new AudioInspector();
  const empty = inspector.inspectBuffer(new Uint8Array(0));
  assert.equal(empty.metadata.codec, 'unknown');
  assert.equal(empty.metadata.atmos, false);
  assert.equal(empty.metadata.sampleRate, undefined);
  assert.ok(empty.warnings.length > 0);

  const invalidJoc = detectJoc({ codec: 'flac', container: 'flac', evidenceSource: 'bitstream' });
  assert.equal(invalidJoc.present, false);
  assert.equal(invalidJoc.verified, false);
});

test('recognizes Dolby TrueHD, Matroska, encrypted ISO BMFF, and HLS/DASH manifests safely', () => {
  // 1. Raw Dolby TrueHD major sync (0xF8726FBA, 96 kHz -> rateBits=1)
  const rawTrueHd = new Uint8Array([0x00, 0x00, 0x00, 0x00, 0xf8, 0x72, 0x6f, 0xba, 0x10, 0x00, 0x00, 0x00]);
  const thdDet = detectAudioFormat(rawTrueHd);
  assert.equal(thdDet.codec, 'truehd');
  assert.equal(thdDet.container, 'raw-truehd');
  assert.equal(thdDet.sampleRate, 96000);
  const thdMeta = buildSpatialMetadata({ detection: thdDet });
  assert.equal(thdMeta.atmos, false);
  assert.equal(thdMeta.atmosVerified, false);
  assert.equal(thdMeta.confidence, 'high');

  // 1b. Raw Dolby TrueHD major sync at 192 kHz (rateBits=2 -> baseRate 48000 * 4)
  const rawTrueHd192 = new Uint8Array([0x00, 0x00, 0x00, 0x00, 0xf8, 0x72, 0x6f, 0xba, 0x20, 0x00, 0x00, 0x00]);
  const thd192Det = detectAudioFormat(rawTrueHd192);
  assert.equal(thd192Det.codec, 'truehd');
  assert.equal(thd192Det.sampleRate, 192000);

  // 2. Matroska EBML header carrying A_TRUEHD CodecID
  const mkv = concat(
    new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x00, 0x00, 0x00]),
    new TextEncoder().encode('A_TRUEHD'),
  );
  const mkvDet = detectAudioFormat(mkv);
  assert.equal(mkvDet.container, 'matroska');
  assert.equal(mkvDet.codec, 'truehd');

  // 3. Encrypted ISO BMFF (enca + sinf) must flag encrypted and never mark Atmos
  const encaBox = box('enca', concat(new Uint8Array(28), box('sinf', box('frma', new TextEncoder().encode('ec-3')))));
  const encStsd = box('stsd', concat(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), encaBox));
  const encMp4 = concat(
    box('ftyp', new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 1])),
    box('moov', box('trak', box('mdia', box('minf', box('stbl', encStsd))))),
  );
  const encDet = detectAudioFormat(encMp4);
  assert.equal(encDet.encrypted, true);
  assert.equal(encDet.codec, 'eac3');
  const encMeta = buildSpatialMetadata({ detection: encDet, upstream: { atmos: true } });
  assert.equal(encMeta.encrypted, true);
  assert.equal(encMeta.atmos, false);
  assert.equal(encMeta.atmosVerified, false);

  // 4. DASH MPD manifest declaring ec-3 must NOT mark atmosVerified
  const mpd = new TextEncoder().encode('<MPD><Period><AdaptationSet codecs="ec-3"></AdaptationSet></Period></MPD>');
  const mpdDet = detectAudioFormat(mpd);
  assert.equal(mpdDet.container, 'dash');
  assert.equal(mpdDet.codec, 'eac3');
  const mpdMeta = buildSpatialMetadata({ detection: mpdDet });
  assert.equal(mpdMeta.atmosVerified, false);
  assert.ok(mpdMeta.warnings?.some(w => /segment/i.test(w)));
});
