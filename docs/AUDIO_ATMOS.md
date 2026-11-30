# AuraBeat Addon Server-Side Spatial & Dolby Atmos Audio Architecture

> **Server-Only Subsystem** — All audio detection, metadata inspection, passthrough, and optional OpenJOC integration live inside the AuraBeat Addon server (`src/audio/`). Existing client applications, addon manifest contracts (`allowDownloads: 0`), search routes, and provider pipelines remain fully backward-compatible.

---

## 1. Capability Distinction (Do Not Conflate)

| Capability | Meaning | Server Status |
| :--- | :--- | :--- |
| **1. Atmos Detection** | Inspecting bitstream frames (`0x0B77` E-AC-3 + EMDF `0x5838` JOC/OAMD payloads) and ISO BMFF boxes (`ec-3` / `dec3` `flag_ec3_extension_type_a`) to verify whether a stream carries genuine E-AC-3 JOC rather than ordinary stereo, FLAC, or ordinary E-AC-3. | **Built-in** (pure TypeScript, zero native dependencies) |
| **2. Atmos Passthrough** | Relaying upstream audio bytes unchanged over HTTP with accurate `Content-Type`, `Accept-Ranges: bytes`, `Range` / `206 Partial Content`, validated `Content-Length`, and client-disconnect cleanup. | **Built-in** (no transcoding, no temp files, no full-file RAM buffering) |
| **3. Atmos Decoding** | Decoding an E-AC-3 JOC stream into carrier-local reconstruction signals (`OpenJocDecoderAdapter`). | **Optional** via external `openjoc` CLI (`OPENJOC_ENABLED=true`, `OPENJOC_BINARY_PATH`) |
| **4. Atmos Rendering** | Rendering spatial objects to speaker layouts (`2.0`–`22.2`) or binaural headphones (SADIE II / SOFA). | **Optional** via external `openjoc` CLI; normally performed by downstream client/AVR over passthrough |

AuraBeat Addon is **not** Dolby-certified and does not bundle proprietary Dolby binaries, SDKs, or keys.

---

## 2. Genuine Atmos & JOC Detection Rules

Located in `src/audio/`:

- `format-detector.ts`: Bounded prefix parser supporting:
  - **E-AC-3** (`0x0B77`, `bsid` 11–16) and **AC-3** (`bsid` ≤ 10)
  - **Dolby TrueHD / MLP** raw sync (`0xF8726FBA`) and MP4 `mlpa`
  - **FLAC** (`fLaC` + `STREAMINFO`: sample rate, bit depth, channels, duration)
  - **ALAC** (`alac` in MP4/M4A)
  - **WAV** (`RIFF`/`WAVE`) & **AIFF** (`FORM`/`AIFF`)
  - **AAC** (ADTS `0xFFF` & MP4 `mp4a`)
  - **MP3** (ID3v2 + MPEG Layer III)
  - **Opus / Vorbis** (`OggS`), **HLS** (`#EXTM3U`), **DASH** (`<MPD`)
  - **ISO BMFF / MP4 / M4A / CMAF** (`ftyp`, `stsd`, `dec3`, `dac3`, `dfLa`)
- `joc-detector.ts`:
  - Raw E-AC-3: walks validated E-AC-3 syncframes for ETSI TS 102 366 EMDF containers (`0x5838`) carrying JOC (`emdf_payload_id = 14`) and OAMD (`emdf_payload_id = 11`).
  - ISO BMFF: parses `dec3` (`EC3SpecificBox`) for `flag_ec3_extension_type_a = 1` and `complexity_index_type_a > 0`.
- `atmos-detector.ts`:
  - Marks `atmos: true, atmosVerified: true` **only** when JOC is positively verified from bitstream EMDF, `dec3` extension signaling, or OpenJOC inspection.
  - Never classifies FLAC, ALAC, WAV, AIFF, AAC, MP3, AC-3, ordinary E-AC-3, or TrueHD without object evidence as Dolby Atmos.
- `spatial-metadata.ts`: Preserves observed metadata (`codec`, `container`, `sampleRate`, `bitDepth`, `channels`, `channelLayout`, `bitrate`, `duration`, `spatial`, `atmos`, `atmosVerified`, `joc`, `passthrough`, `mimeType`, `sourceFormat`, `evidenceSource`) and leaves missing fields `undefined`.

---

## 3. Passthrough Behavior (`src/audio/passthrough.ts`)

`/stream/:id/audio` uses `streamPassthrough()`:
- Preserves original upstream bytes bit-for-bit without transcoding or temporary disk files.
- Relays `Range` headers and `206 Partial Content` + `Content-Range` responses.
- Validates `Content-Length` (omits malformed values) and sets truthful `Content-Type` from upstream/codec rather than hardcoding `audio/flac`.
- Aborts upstream fetches immediately on client disconnect or header timeout.
- Non-destructively taps up to `AUDIO_MAX_METADATA_SIZE` bytes at stream start (when `ATMOS_DETECTION_ENABLED=true`) to populate cached stream metadata without delaying playback.

---

## 4. Open-Source Components Evaluated & Integrated

| Project | Version / Commit Evaluated | License | Integration Status |
| :--- | :--- | :--- | :--- |
| **[OpenJOC](https://github.com/chyinan/OpenJOC)** | `v0.21.0` (`a4ed13b8f48d7350bb100d1903f895944d4f862f`) | Apache-2.0 (compatible with AuraBeat Addon GPL-3.0-or-later) | **Optional external CLI adapter** (`src/audio/decoder-adapter.ts`). Disabled by default; server runs cleanly without it. |
| [ICL Forge](https://github.com/iainchesworthlabs/iclforge) | `v0.11.0-beta.1` (`c7b69d76488cf44d407a1580e51bd1ec3244de9c`) | GPL-3.0 | Evaluated, not integrated (0.x beta API, heavy C++23/CMake/vcpkg build). |
| [Harletty Bridge](https://github.com/harletty/harletty-bridge) | `v0.9.0` (`06c769ec670dccc1c2092779d858739175c86fd0`) | Mixed Apache-2.0 / LGPL-2.1-or-later / LGPL-3.0 / GPL-3.0-or-later | Evaluated, not integrated (Omniphony renderer plugin architecture). |

### Optional OpenJOC Setup
1. Obtain a prebuilt `openjoc` binary (v0.21.0+) from OpenJOC releases for your platform (`win32/x64`, `linux/x64`, `linux/arm64`, `darwin/x64`, `darwin/arm64`) or build with Rust 1.89+:
   ```sh
   cargo build -p openjoc-cli --release --locked
   ```
   *(Note: inspecting MP4/CMAF files with `openjoc-cli` additionally requires `ffprobe`/`ffmpeg` on `PATH`; raw `.ec3` inspection has no external runtime dependency.)*
2. Configure environment variables:
   ```dotenv
   OPENJOC_ENABLED=true
   OPENJOC_BINARY_PATH=/path/to/openjoc
   ```
3. Verify server status via `GET /api/audio/capabilities`.

---

## 5. Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `ATMOS_DETECTION_ENABLED` | `true` | Enables bounded bitstream/container Atmos & JOC detection. |
| `ATMOS_PASSTHROUGH_ENABLED` | `true` | Allows original-byte passthrough for verified Atmos streams. |
| `AUDIO_AUTO_INSPECT` | `false` | When `true`, `/stream/:id` runs bounded prefix inspection automatically when uncached (otherwise use `?inspect=1` or let `/stream/:id/audio` populate cache). |
| `AUDIO_INSPECTION_TIMEOUT_MS` | `4000` | Timeout in ms for bounded remote header/prefix inspection. |
| `AUDIO_MAX_METADATA_SIZE` | `65536` | Maximum prefix bytes inspected per stream. |
| `OPENJOC_ENABLED` | `false` | Enables optional external `openjoc` CLI adapter. |
| `OPENJOC_BINARY_PATH` | *(unset)* | Absolute path to the `openjoc` CLI executable. |
| `OPENJOC_TIMEOUT_MS` | `15000` | Subprocess timeout in ms for OpenJOC operations. |
| `OPENJOC_MAX_CONCURRENCY` | `2` | Maximum concurrent OpenJOC subprocess executions. |

---

## 6. Known Limitations

- Built-in music providers (`Monochrome`, `Instable`, `QobuzDL`, `LastBabe`, `RemoteAddon`) serve standard lossless/lossy streams unless an upstream explicitly delivers an E-AC-3 JOC stream.
- OpenJOC decodes **E-AC-3 JOC** only (not Dolby TrueHD or AC-4), and decoded JOC objects are carrier-local reconstructions, not original authored studio stems.
- Tests in `test/audio-detection.test.ts` use synthetic/controlled bitstream and container fixtures built to published specifications; end-to-end commercial Atmos playback requires a real E-AC-3 JOC stream and downstream Atmos-capable playback/AVR (or optional OpenJOC binary).

---

## 7. Testing Instructions

```bash
npm install
npm run build
npm test
```

Inspect server capabilities at runtime:
```bash
curl http://127.0.0.1:3000/api/audio/capabilities
curl http://127.0.0.1:3000/manifest.json
```
