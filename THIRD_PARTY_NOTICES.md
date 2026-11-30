# Third-Party Notices

ReZenOnance itself is licensed under **GPL-3.0-or-later** (see [LICENSE](LICENSE)).

## Optional External Integration: OpenJOC

ReZenOnance includes an optional, disabled-by-default subprocess adapter (`src/audio/decoder-adapter.ts`) compatible with the **OpenJOC** CLI (`v0.21.0`, commit `a4ed13b8f48d7350bb100d1903f895944d4f862f`). ReZenOnance does **not** vendor or redistribute OpenJOC binaries or source code directly.

If an operator downloads or builds OpenJOC separately for use with `OPENJOC_ENABLED=true`:
- **Project**: OpenJOC — <https://github.com/chyinan/OpenJOC>
- **License**: Apache License, Version 2.0 (<https://www.apache.org/licenses/LICENSE-2.0>)
- **Third-Party Data Notice from OpenJOC (`THIRD_PARTY_NOTICES.md`)**: OpenJOC bundles derived representations of the **SADIE II Database** D1 (KU100) and D2 (KEMAR) HRIR datasets published by The Audio Lab, Department of Electronic Engineering, University of York, UK, licensed under Apache License 2.0 (measurements Copyright University of York).

## Trademarks & Certification Disclaimer

"Dolby", "Dolby Digital Plus", "Dolby TrueHD", and "Dolby Atmos" are trademarks of Dolby Laboratories. ReZenOnance is an independent open-source project and is **not** affiliated with, endorsed by, or certified by Dolby Laboratories. No proprietary Dolby binaries, SDKs, or keys are included or required.
