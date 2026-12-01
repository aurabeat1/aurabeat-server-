# AuraBeat Server — Provider Test & Diagnostic Report

- **Generated:** 2026-12-01T13:35:56.099Z
- **Total Providers:** 36 | **PASS:** 9 | **PARTIAL:** 4 | **FAIL:** 11 | **BLOCKED:** 12 | **UNTESTED:** 0

## 1. Provider Test Matrix

| ID | Name | Route | Manifest | Search | Stream | Detected Format | Atmos | E-AC-3 | JOC | Status |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `qobuzdl` | Legacy Source (Qobuz-DL) | `/a` | OK (allowDownloads=0) | FAIL | NONE | unverified | NO | NO | NO | **FAIL** |
| `lastbabe` | LastBabe Source | `/b` | OK (allowDownloads=0) | FAIL | NONE | unverified | NO | NO | NO | **FAIL** |
| `monochrome` | Monochrome Lossless Core | `/c` | OK (allowDownloads=0) | FAIL | NONE | unverified | NO | NO | NO | **FAIL** |
| `deezer` | Deezer Fallback | `/d` | OK (allowDownloads=0) | FAIL | NONE | unverified | NO | NO | NO | **FAIL** |
| `eljohnzc` | Lossless Alternate | `/e` | OK (allowDownloads=0) | FAIL | NONE | unverified | NO | NO | NO | **FAIL** |
| `instable` | Arcod Lossless Source | `/f` | OK (allowDownloads=0) | PASS | PASS | flac / flac (bitstream) | NO | NO | NO | **PASS** |
| `qobuz` | Qobuz Direct API | `/g` | OK (allowDownloads=0) | BLOCKED | BLOCKED | unverified (blocked) | NO | NO | NO | **BLOCKED** |
| `tidal` | Tidal Direct API | `/h` | OK (allowDownloads=0) | BLOCKED | BLOCKED | unverified (blocked) | UNVERIFIED | UNVERIFIED | UNVERIFIED | **BLOCKED** |
| `stub` | Stub Test Provider | `(none)` | N/A (no route) | EMPTY | NONE | unverified | NO | NO | NO | **PARTIAL** |
| `http` | Generic HTTP Provider | `(none)` | N/A (no route) | BLOCKED | BLOCKED | unverified (blocked) | NO | NO | NO | **BLOCKED** |
| `archive-org` | Internet Archive Audio | `/p/archive-org` | OK (allowDownloads=0) | PASS | PASS | flac / flac (bitstream) | NO | NO | NO | **PASS** |
| `relisten` | Relisten Live Archive | `/p/relisten` | OK (allowDownloads=0) | PASS | FAIL | unverified | NO | NO | NO | **PARTIAL** |
| `phishin` | Phish.in Live Archive | `/p/phishin` | OK (allowDownloads=0) | PASS | PASS | mp3 / mpeg (container-box) | NO | NO | NO | **PASS** |
| `wikimedia` | Wikimedia Commons Audio | `/p/wikimedia` | OK (allowDownloads=0) | PASS | PASS | mp3 / mpeg (bitstream) | NO | NO | NO | **PASS** |
| `ccmixter` | ccMixter Creative Commons | `/p/ccmixter` | OK (allowDownloads=0) | FAIL | NONE | unverified | NO | NO | NO | **FAIL** |
| `loc-audio` | Library of Congress Audio | `/p/loc-audio` | OK (allowDownloads=0) | FAIL | NONE | unverified | NO | NO | NO | **FAIL** |
| `openopus-musopen` | OpenOpus & Musopen Classical | `/p/openopus-musopen` | OK (allowDownloads=0) | PASS | FAIL | unverified | NO | NO | NO | **PARTIAL** |
| `audius` | Audius Decentralized Music | `/p/audius` | OK (allowDownloads=0) | PASS | PASS | mp3 / mpeg (bitstream) | NO | NO | NO | **PASS** |
| `radio-browser` | Radio Browser Directory | `/p/radio-browser` | OK (allowDownloads=0) | PASS | PASS | mp3 / mpeg (bitstream) | NO | NO | NO | **PASS** |
| `somafm` | SomaFM Radio | `/p/somafm` | OK (allowDownloads=0) | PASS | FAIL | unverified | NO | NO | NO | **PARTIAL** |
| `hearthis` | Hearthis.at | `/p/hearthis` | OK (allowDownloads=0) | PASS | PASS | mp3 / mpeg (bitstream) | NO | NO | NO | **PASS** |
| `xiph-icecast` | Xiph / Icecast Directory | `/p/xiph-icecast` | OK (allowDownloads=0) | EMPTY | NONE | unverified | NO | NO | NO | **FAIL** |
| `invidious` | Invidious Audio Proxy | `/p/invidious` | OK (allowDownloads=0) | FAIL | NONE | unverified | NO | NO | NO | **FAIL** |
| `piped` | Piped Audio Proxy | `/p/piped` | OK (allowDownloads=0) | FAIL | NONE | unverified | NO | NO | NO | **FAIL** |
| `jamendo` | Jamendo Creative Commons | `/p/jamendo` | OK (allowDownloads=0) | BLOCKED | BLOCKED | unverified (blocked) | NO | NO | NO | **BLOCKED** |
| `freesound` | Freesound CC Audio | `/p/freesound` | OK (allowDownloads=0) | BLOCKED | BLOCKED | unverified (blocked) | NO | NO | NO | **BLOCKED** |
| `podcast-index` | Podcast Index Open Directory | `/p/podcast-index` | OK (allowDownloads=0) | BLOCKED | BLOCKED | unverified (blocked) | NO | NO | NO | **BLOCKED** |
| `europeana` | Europeana Audio Archive | `/p/europeana` | OK (allowDownloads=0) | BLOCKED | BLOCKED | unverified (blocked) | NO | NO | NO | **BLOCKED** |
| `soundcloud` | SoundCloud Official API | `/p/soundcloud` | OK (allowDownloads=0) | BLOCKED | BLOCKED | unverified (blocked) | NO | NO | NO | **BLOCKED** |
| `funkwhale` | Funkwhale Federated Pod | `/p/funkwhale` | OK (allowDownloads=0) | FAIL | NONE | unverified | NO | NO | NO | **FAIL** |
| `peertube` | PeerTube Federated Audio | `/p/peertube` | OK (allowDownloads=0) | PASS | PASS | unknown / mp4 (container-box) | NO | NO | NO | **PASS** |
| `jellyfin` | Jellyfin Media Server | `/p/jellyfin` | OK (allowDownloads=0) | BLOCKED | BLOCKED | unverified (blocked) | UNVERIFIED | UNVERIFIED | UNVERIFIED | **BLOCKED** |
| `emby` | Emby Media Server | `/p/emby` | OK (allowDownloads=0) | BLOCKED | BLOCKED | unverified (blocked) | UNVERIFIED | UNVERIFIED | UNVERIFIED | **BLOCKED** |
| `plex` | Plex Media Server | `/p/plex` | OK (allowDownloads=0) | BLOCKED | BLOCKED | unverified (blocked) | UNVERIFIED | UNVERIFIED | UNVERIFIED | **BLOCKED** |
| `opensubsonic` | OpenSubsonic / Navidrome | `/p/opensubsonic` | OK (allowDownloads=0) | BLOCKED | BLOCKED | unverified (blocked) | NO | NO | NO | **BLOCKED** |
| `atmos-test-vectors` | Public E-AC-3 / Atmos Test Vectors | `/p/atmos-test-vectors` | OK (allowDownloads=0) | PASS | PASS | eac3 / hls (container-box) | NO | VERIFIED | NO | **PASS** |

## 2. Audio Verification Breakdown

- **Dolby Atmos Verified:** 0
- **E-AC-3 JOC Verified:** 0
- **E-AC-3 Verified (Non-Atmos):** 1
- **Hi-Res Verified:** 1
- **Lossless Verified:** 1
- **Standard Audio Only:** 5
- **Unknown / Unverified:** 28
