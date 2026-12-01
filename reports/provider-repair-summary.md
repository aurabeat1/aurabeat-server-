# AuraBeat Provider Repair Summary

- **Generated:** 2026-12-01T13:35:56.099Z

| Provider ID | Previous Status | Previous Error | Changes Made | File Modified | Final Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `wikimedia` | PARTIAL | format parsed as "org&utm_campaign=imageinfo&utm_content=original" due to query string | Parse URL pathname before extracting file extension in doGetStream() | `src/providers/catalog/wikimedia.ts` | **PASS** |
| `archive-org` | PARTIAL | Search returned restricted inlibrary items yielding HTTP 401 on download | Exclude access-restricted-item:true and inlibrary/printdisabled collections; skip private files | `src/providers/catalog/archive-org.ts` | **PASS** |
| `openopus-musopen` | FAIL | HTTP 404 on /work/list/search/... | Updated search endpoint to https://api.openopus.org/omnisearch/<query>/0.json | `src/providers/catalog/openopus-musopen.ts` | **PARTIAL** |
| `relisten` | PARTIAL | Search returned 0 tracks (expected data.tracks instead of v2 Songs/Artists) | Mapped Relisten v2 Songs/Artists and added /shows/<uuid> track resolution | `src/providers/catalog/relisten.ts` | **PARTIAL** |
