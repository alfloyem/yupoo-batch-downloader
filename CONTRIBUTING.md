# Contributing

Contributions, bug reports, and pull requests are welcome!

## Development Setup

1. Clone or download this repository.
2. Open `chrome://extensions` in Chrome (or any Chromium-based browser).
3. Enable **Developer mode**.
4. Click **Load unpacked** and select the repository root folder.
5. After editing any extension file:
   - Click **Reload** on the extension card in `chrome://extensions`.
   - Refresh your open `*.yupoo.com` tab (`F5`).

## Syntax Verification

Before opening a PR, verify that all JavaScript and Python files pass syntax checks:

```powershell
node --check background.js
node --check content.js
node --check popup.js
python -B -c "import ast; ast.parse(open('native_helper.py', encoding='utf-8').read())"
```

## Native Helper HTTP Contract (Rust / Go / Python)

The Chrome extension communicates with the optional local native helper on `http://127.0.0.1:48921`. Any replacement binary (e.g., written in Rust or Go) can drop in seamlessly by implementing these endpoints with CORS enabled (`Access-Control-Allow-Origin: *`):

- `GET /health`
  - Response: `{ "ok": true, "cpuCount": 8, "recommendedWorkers": 6 }`
- `POST /download`
  - Body: `{ "items": [{ "url": "...", "name": "...", "albumTitle": "...", "index": 0 }], "refererOrigin": "https://example.x.yupoo.com/", "rootFolder": "YupooDownloads", "skipped": 0, "workers": 6 }`
  - Response: `{ "ok": true, "queued": 42, "workers": 6 }`
- `GET /status`
  - Response: `{ "running": true, "total": 42, "completed": 10, "failed": 0, "skipped": 0, "workers": 6, "mode": "native" }`
- `POST /cancel`
  - Response: `{ "ok": true }`

## Style Guidelines

- Follow `.editorconfig` formatting rules (2 spaces for JS/CSS/HTML/JSON, 4 spaces for Python).
- Keep the extension UI minimal and non-intrusive.
- Avoid introducing external npm/pip dependencies unless strictly necessary.
