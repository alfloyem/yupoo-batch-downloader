# Yupoo Unblur & Batch Downloader

A lightweight, hybrid **Chrome Extension (Manifest V3)** with an optional **Local Native Helper** (`curl.exe` + Python) for viewing unblurred Yupoo thumbnails and batch-downloading original-resolution album images.

## Features

- **Unblur & Hide Fake Lock Overlays:** Automatically removes client-side CSS `filter: blur(...)` rules and hides lock icon overlays (`album__lock`, `album3__lock`) on Yupoo album cards and thumbnails.
- **Selective Batch Downloading:** Adds clean selection checkboxes directly onto album cards. Select only the albums you want and click **Download** — no risky "select all" clutter.
- **Original Resolution Extraction:** Automatically parses `data-origin-src` URLs from each selected album (including multi-page albums) instead of low-resolution previews.
- **Automatic `Referer` Handling:** Uses MV3 `declarativeNetRequest` session rules so `photo.yupoo.com` requests include the required `Referer` header instead of failing with `HTTP 567`.
- **Adaptive Hardware Concurrency:** Automatically scales concurrent downloads based on `navigator.hardwareConcurrency` and `navigator.deviceMemory` (`1x` on low-spec devices up to `5x` in Browser mode / `8x` in Native mode) with jittered retry backoff to avoid rate-limiting.
- **Hybrid Turbo Native Mode (Optional):** If the local helper (`native_helper.py` via `start_helper.bat`) is running on `127.0.0.1:48921`, the extension automatically switches to Native mode and streams images directly to disk using `curl.exe` — bypassing Base64 conversion and Chrome's download manager bottleneck.

## Architecture

```text
+-----------------------------------+        (Optional, auto-detected)        +----------------------------------+
|  Chrome Extension (MV3)           |  POST /download (JSON + Referer)       |  Local Native Helper (Python)    |
|  - content.js / content.css       | -------------------------------------> |  - 127.0.0.1:48921               |
|  - background.js (Adaptive Queue) | <------------------------------------- |  - ThreadPoolExecutor + curl.exe |
|  - popup.html / popup.js          |  GET /status (Live progress polling)   |  - Direct stream to ~/Downloads  |
+-----------------------------------+                                        +----------------------------------+
                 |
                 | (Fallback when helper is not running)
                 v
     Browser Adaptive Mode (fetch + declarativeNetRequest + chrome.downloads)
```

## Installation

### 1. Load the Chrome Extension
1. Clone or download this repository.
2. Open `chrome://extensions` in Chrome (or Edge / Brave).
3. Enable **Developer mode** (top right).
4. Click **Load unpacked** and select this repository's root folder.

### 2. Optional: Enable Turbo Native Mode (Windows)
- Double-click `start_helper.bat` (requires Python 3.10+ and Windows' built-in `curl.exe`).
- Refresh your Yupoo tab — the floating toolbar header will show `• Native Nx`.
- If you close the helper, the extension seamlessly falls back to `• Browser Nx` mode.

## Usage

1. Open any `*.yupoo.com` catalog or album page.
2. Blurred thumbnails and fake lock icons are cleared automatically (can be toggled in the toolbar or extension popup).
3. **On catalog pages:** Check the boxes on the top-left of the albums you want, then click **Download**.
4. **On an album detail page:** Click **Download (N)** in the bottom-right toolbar to save all original-resolution images from that album.
5. Files are saved to `Downloads/YupooDownloads/<Album Name>/` (customizable from the extension popup).

## Project Structure

```text
.
├── manifest.json       # Chrome Extension Manifest V3 configuration
├── background.js       # Service worker: DNR Referer rules, adaptive queue, native bridge
├── content.js          # Album card checkboxes, floating toolbar, album/pagination scraper
├── content.css         # Unblur rules, checkbox & toolbar styling
├── popup.html          # Extension toolbar popup UI
├── popup.js            # Popup settings & state sync
├── native_helper.py    # Optional local HTTP server driving parallel curl.exe downloads
├── start_helper.bat    # Windows one-click launcher for the native helper
├── icons/              # Extension icons (16px, 48px, 128px)
├── CHANGELOG.md
├── CONTRIBUTING.md
├── LICENSE
└── README.md
```

## Notes & Disclaimer

- This tool only removes client-side CSS blur/overlay elements and automates downloading of images already accessible to your browser session. Server-side private or `404` albums are safely skipped.
- Intended for personal and authorized catalog archiving. Please respect website terms of service and rate limits.

## License

[MIT](LICENSE)
