#!/usr/bin/env python3
"""Beskar Kraken LCD web integration server (runs on legion-y540, port 7480)."""

from __future__ import annotations

import json
import mimetypes
import os
import queue
import threading
import time
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

BASE_DIR = Path(__file__).resolve().parent
MEDIA_DIR = BASE_DIR / "media"
CONFIG_FILE = BASE_DIR / "config.json"
HOST = os.environ.get("HOST", "0.0.0.0")
PORT = int(os.environ.get("PORT", "7480"))

DEFAULT_CONFIG: dict = {
    "sourceType": "video",
    "youtubeId": "",
    "videoUrl": "",
    "cropPreset": "full169",
    "zoom": 1.0,
    "panX": 0.0,
    "panY": 0.0,
    "loopStart": 0,
    "loopEnd": 0,
    "vignette": 0.54,
    "videoBrightness": 0.92,
    "videoContrast": 1.06,
    "videoSaturate": 1.04,
    "layout": "cockpit",
    "unit": "C",
    "gpuIndex": "auto",
    "machineName": "BESKAR",
    "showClocks": True,
    "showRam": True,
    "showArcs": True,
    "showTicks": True,
    "accent": "spice",
}

ALLOWED_KEYS = set(DEFAULT_CONFIG.keys())
STATIC_FILES = {
    "/": "index.html",
    "/index.html": "index.html",
    "/styles.css": "styles.css",
    "/app.js": "app.js",
}
MEDIA_EXTS = {".mp4", ".webm", ".mov", ".m4v"}


class ConfigStore:
    def __init__(self, path: Path) -> None:
        self._path = path
        self._lock = threading.Lock()
        self._subscribers: set[queue.Queue[str]] = set()
        self._config = self._load()

    def _load(self) -> dict:
        cfg = dict(DEFAULT_CONFIG)
        if self._path.exists():
            try:
                raw = json.loads(self._path.read_text(encoding="utf-8"))
                if isinstance(raw, dict):
                    for k, v in raw.items():
                        if k in ALLOWED_KEYS:
                            cfg[k] = v
            except (OSError, json.JSONDecodeError):
                pass
        return cfg

    def _save_locked(self) -> None:
        tmp = self._path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(self._config, indent=2) + "\n", encoding="utf-8")
        tmp.replace(self._path)

    def get(self) -> dict:
        with self._lock:
            return dict(self._config)

    def update(self, patch: dict) -> dict:
        with self._lock:
            for k, v in patch.items():
                if k in ALLOWED_KEYS:
                    self._config[k] = v
            self._save_locked()
            snapshot = dict(self._config)
            payload = json.dumps(snapshot)
            dead: list[queue.Queue[str]] = []
            for q in self._subscribers:
                try:
                    q.put_nowait(payload)
                except queue.Full:
                    dead.append(q)
            for q in dead:
                self._subscribers.discard(q)
            return snapshot

    def reset(self) -> dict:
        return self.update(dict(DEFAULT_CONFIG))

    def subscribe(self) -> queue.Queue[str]:
        q: queue.Queue[str] = queue.Queue(maxsize=16)
        with self._lock:
            self._subscribers.add(q)
            q.put_nowait(json.dumps(self._config))
        return q

    def unsubscribe(self, q: queue.Queue[str]) -> None:
        with self._lock:
            self._subscribers.discard(q)


STORE = ConfigStore(CONFIG_FILE)
LAST_DIAG: dict = {}
DIAG_LOCK = threading.Lock()


class BeskarHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt: str, *args) -> None:
        # Keep systemd journal quiet on normal static/poll traffic; log errors only.
        if args and str(args[1]).startswith(("4", "5")):
            super().log_message(fmt, *args)

    def _common_headers(self) -> None:
        self.send_header("Referrer-Policy", "strict-origin-when-cross-origin")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")

    def _send_json(self, data: dict, status: int = HTTPStatus.OK) -> None:
        body = json.dumps(data).encode("utf-8")
        self.send_response(status)
        self._common_headers()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _send_file(self, path: Path, allow_range: bool = False) -> None:
        if not path.is_file():
            self._send_json({"error": "not found"}, HTTPStatus.NOT_FOUND)
            return

        ctype, _ = mimetypes.guess_type(str(path))
        if not ctype:
            ctype = "application/octet-stream"
        if ctype.startswith(("text/", "application/javascript")):
            ctype += "; charset=utf-8"

        size = path.stat().st_size
        range_hdr = self.headers.get("Range") if allow_range else None

        if range_hdr and range_hdr.startswith("bytes="):
            spec = range_hdr[6:].split(",")[0].strip()
            start_s, _, end_s = spec.partition("-")
            try:
                start = int(start_s) if start_s else 0
                end = int(end_s) if end_s else size - 1
            except ValueError:
                self.send_error(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                return
            end = min(end, size - 1)
            if start < 0 or start > end or start >= size:
                self.send_error(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                return
            length = end - start + 1
            self.send_response(HTTPStatus.PARTIAL_CONTENT)
            self._common_headers()
            self.send_header("Content-Type", ctype)
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            self.send_header("Content-Length", str(length))
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            try:
                with path.open("rb") as f:
                    f.seek(start)
                    remaining = length
                    while remaining > 0:
                        chunk = f.read(min(65536, remaining))
                        if not chunk:
                            break
                        self.wfile.write(chunk)
                        remaining -= len(chunk)
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass
            return

        self.send_response(HTTPStatus.OK)
        self._common_headers()
        self.send_header("Content-Type", ctype)
        if allow_range:
            self.send_header("Accept-Ranges", "bytes")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Content-Length", str(size))
        self.end_headers()
        try:
            with path.open("rb") as f:
                while True:
                    chunk = f.read(65536)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass

    def _handle_sse(self) -> None:
        self.send_response(HTTPStatus.OK)
        self._common_headers()
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "keep-alive")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()

        q = STORE.subscribe()
        try:
            while True:
                try:
                    payload = q.get(timeout=20)
                    msg = f"data: {payload}\n\n".encode("utf-8")
                except queue.Empty:
                    msg = f": ping {int(time.time())}\n\n".encode("utf-8")
                self.wfile.write(msg)
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            STORE.unsubscribe(q)

    def do_OPTIONS(self) -> None:
        self.send_response(HTTPStatus.NO_CONTENT)
        self._common_headers()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_HEAD(self) -> None:
        parsed = urlparse(self.path)
        route = parsed.path
        if route in STATIC_FILES:
            path = BASE_DIR / STATIC_FILES[route]
            if path.is_file():
                ctype, _ = mimetypes.guess_type(str(path))
                self.send_response(HTTPStatus.OK)
                self._common_headers()
                self.send_header("Content-Type", (ctype or "application/octet-stream") + "; charset=utf-8")
                self.send_header("Cache-Control", "no-cache")
                self.send_header("Content-Length", str(path.stat().st_size))
                self.end_headers()
                return
        if route in ("/api/health", "/api/config", "/api/media"):
            self.send_response(HTTPStatus.OK)
            self._common_headers()
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.end_headers()
            return
        self.send_response(HTTPStatus.NOT_FOUND)
        self.end_headers()

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        route = parsed.path

        if route == "/favicon.ico":
            self.send_response(HTTPStatus.NO_CONTENT)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return

        if route == "/api/health":
            self._send_json({"ok": True, "service": "beskar-kraken", "port": PORT})
            return

        if route == "/api/diag":
            with DIAG_LOCK:
                self._send_json(dict(LAST_DIAG))
            return

        if route == "/api/config":
            self._send_json(STORE.get())
            return

        if route == "/api/events":
            self._handle_sse()
            return

        if route == "/api/media":
            MEDIA_DIR.mkdir(exist_ok=True)
            files = sorted(
                f.name
                for f in MEDIA_DIR.iterdir()
                if f.is_file() and f.suffix.lower() in MEDIA_EXTS
            )
            self._send_json({"files": [f"/media/{name}" for name in files]})
            return

        if route in STATIC_FILES:
            self._send_file(BASE_DIR / STATIC_FILES[route])
            return

        if route.startswith("/media/"):
            rel = unquote(route[len("/media/") :])
            if "/" in rel or "\\" in rel or rel in ("", ".", ".."):
                self._send_json({"error": "invalid path"}, HTTPStatus.BAD_REQUEST)
                return
            self._send_file(MEDIA_DIR / rel, allow_range=True)
            return

        self._send_json({"error": "not found"}, HTTPStatus.NOT_FOUND)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        route = parsed.path

        if route == "/api/config/reset":
            self._send_json(STORE.reset())
            return

        if route == "/api/diag":
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if 0 < length <= 32768:
                    payload = json.loads(self.rfile.read(length).decode("utf-8"))
                    if isinstance(payload, dict):
                        payload["remote"] = self.client_address[0]
                        payload["ts"] = int(time.time())
                        key = "kraken" if payload.get("isKraken") else "deck"
                        with DIAG_LOCK:
                            LAST_DIAG[key] = payload
            except Exception:
                pass
            self._send_json({"ok": True})
            return

        if route == "/api/config":
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                self._send_json({"error": "invalid length"}, HTTPStatus.BAD_REQUEST)
                return
            if length <= 0 or length > 65536:
                self._send_json({"error": "invalid body size"}, HTTPStatus.BAD_REQUEST)
                return
            try:
                patch = json.loads(self.rfile.read(length).decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                self._send_json({"error": "invalid json"}, HTTPStatus.BAD_REQUEST)
                return
            if not isinstance(patch, dict):
                self._send_json({"error": "object required"}, HTTPStatus.BAD_REQUEST)
                return
            self._send_json(STORE.update(patch))
            return

        self._send_json({"error": "not found"}, HTTPStatus.NOT_FOUND)


class ReusableThreadingHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True


def main() -> None:
    MEDIA_DIR.mkdir(exist_ok=True)
    if not CONFIG_FILE.exists():
        STORE.update({})
    server = ReusableThreadingHTTPServer((HOST, PORT), BeskarHandler)
    print(f"beskar-kraken listening on http://{HOST}:{PORT}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
