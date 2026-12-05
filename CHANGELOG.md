# Changelog

All notable changes to this project will be documented in this file.

## [1.0.0] - 2026-12-05

### Added
- **Unblur & Lock Overlay Removal:** Automatically strips client-side CSS blur filters and hides fake lock icon overlays on Yupoo album cards and thumbnails.
- **Selective Batch Downloader:** Injects clean selection checkboxes onto album cards and a floating progress toolbar (plus an Album Detail mode to download all original images on the current album).
- **Original Resolution Extraction:** Reads `data-origin-src` URLs directly from album pages, including multi-page pagination support.
- **Referer Protection Handling:** Uses Manifest V3 `declarativeNetRequest` session rules to attach the proper `Referer` header for `photo.yupoo.com` requests.
- **Adaptive Hardware Concurrency:** Automatically scales concurrent downloads based on `navigator.hardwareConcurrency` and `navigator.deviceMemory` with a safe anti-ban ceiling.
- **Hybrid Turbo Native Mode:** Optional local Python + `curl.exe` daemon (`native_helper.py` / `start_helper.bat`) on `127.0.0.1:48921` for direct-to-disk streaming without Base64 or Chrome download manager overhead.
