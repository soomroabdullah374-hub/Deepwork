"""Stands in for the release page on GitHub: the newest version, and the small file that names it.

The older DeepWork of the test (phone-test.yml builds it) looks here for a newer one. A virtual
phone reaches this computer at 10.0.2.2. The line can break on purpose.
"""

from __future__ import annotations

import json
import re
import socket
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

PORT = 8765
SITE = f'http://10.0.2.2:{PORT}'
SPEED = 12_000_000  # bytes per second, so that there is something to see of the download
PIECE = 256 * 1024


class Releases:
    def __init__(self, apk: Path, folder: Path):
        folder.mkdir(parents=True, exist_ok=True)
        script = Path(__file__).resolve().parents[1] / 'release.mjs'
        link = f'{SITE}/releases/download/newest/DeepWork.apk'
        subprocess.run(['node', str(script), 'make', str(apk), link, str(folder), '--last', 'none'], check=True, timeout=60)
        feed = (folder / 'latest.json').read_bytes()
        self.newest = json.loads(feed)
        self.app = apk.read_bytes()
        self.files = {'/releases/latest/download/latest.json': feed, link.removeprefix(SITE): self.app}
        self.break_at: float | None = None  # after this part of the app the line breaks, once ...
        self.refuse = 0  # ... and then this many requests get no app
        self.asked: list[tuple[int, int]] = []  # for the app: from which byte on, and the answer's status
        self.given = 0  # bytes of the app that went out
        threading.Thread(target=ThreadingHTTPServer(('127.0.0.1', PORT), self._answer()).serve_forever, daemon=True).start()

    def _answer(self) -> type[BaseHTTPRequestHandler]:
        shop = self

        class Answer(BaseHTTPRequestHandler):
            def do_GET(self) -> None:
                data = shop.files.get(self.path)
                app = data is shop.app
                begin = int(found[1]) if (found := re.match(r'bytes=(\d+)-$', self.headers.get('Range', ''))) else 0
                down = app and shop.refuse and shop.break_at is None
                status = 404 if data is None else 503 if down else 206 if begin else 200
                if app:
                    shop.asked.append((begin, status))
                if status in (404, 503):
                    shop.refuse -= status == 503
                    self.send_error(status)
                    return
                self.send_response(status)
                self.send_header('Content-Length', str(len(data) - begin))
                if begin:
                    self.send_header('Content-Range', f'bytes {begin}-{len(data) - 1}/{len(data)}')
                self.end_headers()
                stop = len(data)
                if app and shop.break_at is not None:
                    stop, shop.break_at = int(len(data) * shop.break_at), None
                for at in range(begin, stop, PIECE):
                    self.wfile.write(data[at : min(at + PIECE, stop)])
                    if app:
                        shop.given += min(at + PIECE, stop) - at
                        time.sleep(PIECE / SPEED)
                if stop < len(data):
                    self.connection.shutdown(socket.SHUT_RDWR)

            def log_message(self, *_: object) -> None:
                pass

        return Answer
