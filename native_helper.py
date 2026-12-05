import json
import os
import re
import subprocess
import threading
import time
import random
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HOST = "127.0.0.1"
PORT = 48921
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/120.0.0.0 Safari/537.36"
)


def get_recommended_workers() -> int:
    cores = os.cpu_count() or 2
    if cores <= 2:
        return 1
    if cores <= 4:
        return 4
    if cores <= 8:
        return 6
    return 8  # Safe ceiling to avoid Yupoo/EdgeOne rate-limit bans


def sanitize_path_part(name: str, fallback: str = "item") -> str:
    if not name or not isinstance(name, str):
        return fallback
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name)
    cleaned = re.sub(r"\s+", " ", cleaned).strip().rstrip(". ")
    return cleaned[:100] if cleaned else fallback


def get_extension(url: str, fallback_name: str) -> str:
    m = re.search(r"\.([a-zA-Z0-9]{2,5})(?:[?#]|$)", url)
    if m:
        return m.group(1).lower()
    if fallback_name:
        m2 = re.search(r"\.([a-zA-Z0-9]{2,5})$", fallback_name)
        if m2:
            return m2.group(1).lower()
    return "jpg"


def unique_path(path: Path) -> Path:
    if not path.exists():
        return path
    stem = path.stem
    suffix = path.suffix
    parent = path.parent
    counter = 1
    while True:
        candidate = parent / f"{stem} ({counter}){suffix}"
        if not candidate.exists():
            return candidate
        counter += 1


class DownloadManager:
    def __init__(self):
        self.lock = threading.Lock()
        self.cancel_event = threading.Event()
        self.state = {
            "running": False,
            "total": 0,
            "completed": 0,
            "failed": 0,
            "skipped": 0,
            "workers": get_recommended_workers(),
            "mode": "native",
        }
        self.worker_thread = None

    def get_status(self):
        with self.lock:
            return dict(self.state)

    def cancel(self):
        self.cancel_event.set()
        with self.lock:
            self.state["running"] = False

    def start_batch(self, items, referer_origin, root_folder, skipped=0, requested_workers=None):
        self.cancel_event.clear()
        workers = requested_workers or get_recommended_workers()
        workers = max(1, min(8, int(workers)))

        downloads_dir = Path.home() / "Downloads" / sanitize_path_part(root_folder, "YupooDownloads")
        referer = referer_origin if referer_origin.endswith("/") else f"{referer_origin}/"

        with self.lock:
            self.state = {
                "running": True,
                "total": len(items),
                "completed": 0,
                "failed": 0,
                "skipped": int(skipped or 0),
                "workers": workers,
                "mode": "native",
            }

        def run():
            def download_one(item):
                if self.cancel_event.is_set():
                    return False

                url = item.get("url", "")
                if not url:
                    return False

                album_folder = sanitize_path_part(item.get("albumTitle", "album"), "album")
                raw_name = item.get("name", "")
                idx = int(item.get("index", 0))
                ext = get_extension(url, raw_name)
                base = re.sub(r"\.[a-zA-Z0-9]{2,5}$", "", raw_name, flags=re.I)
                base = sanitize_path_part(base, f"img_{idx + 1:03d}")
                filename = f"{idx + 1:03d}_{base}.{ext}"

                out_dir = downloads_dir / album_folder
                out_dir.mkdir(parents=True, exist_ok=True)
                out_file = unique_path(out_dir / filename)

                for attempt in range(3):
                    if self.cancel_event.is_set():
                        return False
                    cmd = [
                        "curl.exe",
                        "-sS",
                        "-L",
                        "-f",
                        "--connect-timeout",
                        "15",
                        "--max-time",
                        "60",
                        "-A",
                        USER_AGENT,
                        "-H",
                        f"Referer: {referer}",
                        "-o",
                        str(out_file),
                        url,
                    ]
                    res = subprocess.run(
                        cmd,
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                        creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
                    )
                    if res.returncode == 0 and out_file.exists() and out_file.stat().st_size > 0:
                        return True
                    if out_file.exists():
                        try:
                            out_file.unlink()
                        except OSError:
                            pass
                    if attempt < 2:
                        time.sleep(0.4 + random.uniform(0.2, 0.7) * (attempt + 1))
                return False

            with ThreadPoolExecutor(max_workers=workers) as executor:
                for ok in executor.map(download_one, items):
                    if self.cancel_event.is_set():
                        break
                    with self.lock:
                        if ok:
                            self.state["completed"] += 1
                        else:
                            self.state["failed"] += 1

            with self.lock:
                self.state["running"] = False

        self.worker_thread = threading.Thread(target=run, daemon=True)
        self.worker_thread.start()


manager = DownloadManager()


class Handler(BaseHTTPRequestHandler):
    def _send_json(self, code: int, payload: dict):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self._send_json(204, {})

    def do_GET(self):
        if self.path == "/health":
            self._send_json(
                200,
                {
                    "ok": True,
                    "cpuCount": os.cpu_count() or 2,
                    "recommendedWorkers": get_recommended_workers(),
                },
            )
            return
        if self.path == "/status":
            self._send_json(200, manager.get_status())
            return
        self._send_json(404, {"ok": False, "error": "Not found"})

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length) if length > 0 else b"{}"
        try:
            data = json.loads(raw.decode("utf-8"))
        except json.JSONDecodeError:
            self._send_json(400, {"ok": False, "error": "Invalid JSON"})
            return

        if self.path == "/download":
            items = data.get("items", [])
            if not items:
                self._send_json(400, {"ok": False, "error": "No items"})
                return
            manager.start_batch(
                items=items,
                referer_origin=data.get("refererOrigin", "https://x.yupoo.com/"),
                root_folder=data.get("rootFolder", "YupooDownloads"),
                skipped=data.get("skipped", 0),
                requested_workers=data.get("workers"),
            )
            self._send_json(200, {"ok": True, "queued": len(items), "workers": manager.get_status()["workers"]})
            return

        if self.path == "/cancel":
            manager.cancel()
            self._send_json(200, {"ok": True})
            return

        self._send_json(404, {"ok": False, "error": "Not found"})

    def log_message(self, format, *args):
        pass


if __name__ == "__main__":
    print(f"Yupoo Native Helper running on http://{HOST}:{PORT} (auto workers: {get_recommended_workers()})")
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
