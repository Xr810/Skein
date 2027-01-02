"""Loopback-only P25 HTTP worker. The watcher owns its lifetime."""
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import secrets
import select
import sys
import tempfile
import threading

HOST = "127.0.0.1"
PORT = 18765
VERSION = "0.1.0"
API = 1
HOME = Path.home() / "Library/Application Support/Skein Companion"


def save(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as file:
        file.write(data)
    os.replace(file.name, path)


def allowed(origin):
    if origin == "t3code://app":
        return True
    match = re.fullmatch(r"http://(?:127\.0\.0\.1|localhost):([0-9]{1,5})", origin)
    return bool(match and 0 < int(match[1]) <= 65535)


class Handler(BaseHTTPRequestHandler):
    timeout = 3

    def log_message(self, *args):
        pass  # Never log client-supplied request data.

    def reply(self, code, data=None, origin=None):
        body = json.dumps(data).encode() if data is not None else b""
        self.send_response(code)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Vary", "Origin")
        if origin:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def dispatch(self):
        origins = self.headers.get_all("Origin", [])
        origin = self.headers.get("Origin")
        if (self.client_address[0] != HOST or len(origins) > 1
                or (origin is not None and not allowed(origin))):
            return self.reply(403, {"ok": False})
        if self.command == "OPTIONS":
            return self.reply(204, origin=origin)
        route = self.command, self.path
        if route == ("GET", "/v1/health"):
            data = dict(ok=True, name="skein-companion", version=VERSION, api=API)
        elif route == ("GET", "/v1/status"):
            try:
                data = json.loads((HOME / "state.json").read_text())
            except (OSError, ValueError):
                data = dict(t3App=False, t3Service=False, shouldRun=False,
                            frontend="unknown", lastError="status unavailable")
            data.update(ok=True, api=API, version=VERSION, companion="running",
                        port=self.server.server_port)
        elif route == ("POST", "/v1/session"):
            if not origin:
                return self.reply(403, {"ok": False})
            data = dict(token=self.server.token)
        elif route == ("POST", "/v1/restart"):
            auth = self.headers.get("Authorization", "")
            if not hmac.compare_digest(auth.encode(), b"Bearer " + self.server.token.encode()):
                return self.reply(401, {"ok": False}, origin)
            self.reply(200, {"ok": True}, origin)
            self.server.restart.set()
            return
        else:
            return self.reply(404, {"ok": False}, origin)
        self.reply(200, data, origin)

    do_GET = do_POST = do_OPTIONS = dispatch


class Server(ThreadingHTTPServer):
    def __init__(self, host=HOST, port=PORT):
        if host != HOST:
            raise ValueError("Companion requires 127.0.0.1")
        super().__init__((host, port), Handler)
        self.restart = threading.Event()
        self.token = secrets.token_urlsafe(32)


def serve():
    try:
        server = Server()
    except OSError as error:
        print(f"Cannot bind {HOST}:{PORT}: {error}", flush=True)
        return 1
    with server:
        save(HOME / "token", server.token.encode())
        print("ready", flush=True)
        # EOF on the private pipe also stops us if the watcher crashes.
        while not server.restart.is_set():
            ready, _, _ = select.select([server, sys.stdin], [], [], 0.5)
            if sys.stdin in ready:
                return 0
            if server in ready:
                server.handle_request()
        return 75


if __name__ == "__main__":
    sys.exit(serve())
