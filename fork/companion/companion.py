"""Loopback-only P25–P30 HTTP worker. The watcher owns its lifetime."""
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
from urllib.parse import parse_qs, urlparse

import evals
import extract
import importer
import instructions
import routing_store
import skills
import store

HOST = "127.0.0.1"
PORT = 18765
VERSION = "0.1.0"
API = 1
HOME = Path.home() / "Library/Application Support/Skein Companion"
MCP_COMMAND = "python3 -B ~/Developer/Skein-Companion/mcp.py"
MAX_BODY = 262144
READ_ROUTES = {
    ("GET", "/v1/health"),
    ("GET", "/v1/status"),
    ("GET", "/v1/manage/status"),
    ("GET", "/v1/manage/search"),
    ("GET", "/v1/manage/get"),
    ("GET", "/v1/manage/import-preview"),
    ("GET", "/v1/manage/instructions"),
    ("GET", "/v1/manage/instructions/diff"),
    ("POST", "/v1/manage/import-preview"),
    ("POST", "/v1/manage/extract"),
    ("GET", "/v1/memory/search"),
    ("GET", "/v1/memory/item"),
    ("POST", "/v1/memory/import-preview"),
    ("GET", "/v1/instructions"),
    ("POST", "/v1/instructions/preview"),
    ("GET", "/v1/manage/skills"),
    ("GET", "/v1/manage/skills/get"),
    ("POST", "/v1/manage/skills/preview"),
    ("GET", "/v1/skills"),
    ("GET", "/v1/skills/item"),
    ("POST", "/v1/skills/preview"),
    ("GET", "/v1/manage/benchmarks"),
    ("GET", "/v1/manage/feedback"),
    ("GET", "/v1/manage/feedback/collection"),
    ("GET", "/v1/manage/recommendations"),
    ("POST", "/v1/manage/benchmarks/import-preview"),
    ("GET", "/v1/benchmarks"),
    ("GET", "/v1/feedback"),
    ("GET", "/v1/recommendations"),
    ("POST", "/v1/benchmarks/import-preview"),
}
WRITE_ROUTES = {
    ("POST", "/v1/routing/snapshot"),
    ("POST", "/v1/restart"),
    ("POST", "/v1/manage/write-check"),
    ("POST", "/v1/manage/write"),
    ("POST", "/v1/manage/delete"),
    ("POST", "/v1/manage/undo"),
    ("POST", "/v1/manage/import"),
    ("POST", "/v1/manage/import-undo"),
    ("POST", "/v1/manage/extract-confirm"),
    ("POST", "/v1/manage/instructions/write"),
    ("POST", "/v1/memory/write"),
    ("POST", "/v1/memory/delete"),
    ("POST", "/v1/memory/import"),
    ("POST", "/v1/memory/import-undo"),
    ("POST", "/v1/instructions/write"),
    ("POST", "/v1/manage/skills/apply"),
    ("POST", "/v1/skills/apply"),
    ("POST", "/v1/manage/benchmarks/import"),
    ("POST", "/v1/manage/feedback"),
    ("POST", "/v1/manage/feedback/collection"),
    ("POST", "/v1/manage/feedback/correct"),
    ("POST", "/v1/manage/recommendations"),
    ("POST", "/v1/benchmarks/import"),
    ("POST", "/v1/feedback"),
    ("POST", "/v1/feedback/correct"),
    ("POST", "/v1/recommendations"),
}
ROUTE_ALIASES = {
    ("GET", "/v1/memory/search"): ("GET", "/v1/manage/search"),
    ("GET", "/v1/memory/item"): ("GET", "/v1/manage/get"),
    ("POST", "/v1/memory/import-preview"): ("POST", "/v1/manage/import-preview"),
    ("GET", "/v1/instructions"): ("GET", "/v1/manage/instructions"),
    ("POST", "/v1/instructions/preview"): ("GET", "/v1/manage/instructions/diff"),
    ("POST", "/v1/memory/write"): ("POST", "/v1/manage/write"),
    ("POST", "/v1/memory/delete"): ("POST", "/v1/manage/delete"),
    ("POST", "/v1/memory/import"): ("POST", "/v1/manage/import"),
    ("POST", "/v1/memory/import-undo"): ("POST", "/v1/manage/import-undo"),
    ("POST", "/v1/instructions/write"): ("POST", "/v1/manage/instructions/write"),
    ("GET", "/v1/skills"): ("GET", "/v1/manage/skills"),
    ("GET", "/v1/skills/item"): ("GET", "/v1/manage/skills/get"),
    ("POST", "/v1/skills/preview"): ("POST", "/v1/manage/skills/preview"),
    ("POST", "/v1/skills/apply"): ("POST", "/v1/manage/skills/apply"),
    ("GET", "/v1/benchmarks"): ("GET", "/v1/manage/benchmarks"),
    ("GET", "/v1/feedback"): ("GET", "/v1/manage/feedback"),
    ("GET", "/v1/recommendations"): ("GET", "/v1/manage/recommendations"),
    ("POST", "/v1/benchmarks/import-preview"): ("POST", "/v1/manage/benchmarks/import-preview"),
    ("POST", "/v1/benchmarks/import"): ("POST", "/v1/manage/benchmarks/import"),
    ("POST", "/v1/feedback"): ("POST", "/v1/manage/feedback"),
    ("POST", "/v1/feedback/correct"): ("POST", "/v1/manage/feedback/correct"),
    ("POST", "/v1/recommendations"): ("POST", "/v1/manage/recommendations"),
}


def save(path, data):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as file:
        file.write(data)
    os.replace(file.name, path)


def allowed(origin):
    if origin == "t3code://app":
        return True
    match = re.fullmatch(r"http://(?:127\.0\.0\.1|localhost):([0-9]{1,5})", origin)
    return bool(match and 0 < int(match[1]) <= 65535
                and origin == os.environ.get("SKEIN_COMPANION_DEV_ORIGIN"))


def first(query, key):
    values = query.get(key) or []
    return values[0] if values else None


def read_state():
    try:
        return json.loads((HOME / "state.json").read_text())
    except (OSError, ValueError):
        return dict(t3App=False, t3Service=False, shouldRun=False,
                    frontend="unknown", lastError="status unavailable")


def query_scope(query):
    return dict(environment=first(query, "environment"), project=first(query, "project"),
                cwd=first(query, "cwd"), callerEnvironment=first(query, "callerEnvironment"),
                callerProject=first(query, "callerProject"), callerCwd=first(query, "callerCwd"))


def body_scope(body):
    return dict(environment=body.get("environment"), project=body.get("project"),
                cwd=body.get("cwd"), callerEnvironment=body.get("callerEnvironment"),
                callerProject=body.get("callerProject"), callerCwd=body.get("callerCwd"))


def refuse_mismatch(scope):
    return store.scope_mismatch(scope.get("project"), scope.get("cwd"),
                                scope.get("callerProject"), scope.get("callerCwd"),
                                scope.get("environment"), scope.get("callerEnvironment"))


class Handler(BaseHTTPRequestHandler):
    timeout = 3

    def log_message(self, *args):
        pass  # Never log client-supplied request data.

    def reply(self, code, data=None, origin=None):
        body = json.dumps(data).encode() if data is not None else b""
        self.send_response(code)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Vary", "Origin")
        # Electron strips Origin and Sec-Fetch-* on production loopback requests.
        # The fallback is a response header only, never a grant of desktop identity.
        if origin is None and self.desktop_response:
            origin = "t3code://app"
        if origin:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def authorized(self, read=False):
        if len(self.headers.get_all("Authorization", [])) != 1:
            return False
        auth = self.headers.get("Authorization", "")
        expected = b"Bearer " + (self.server.read_token if read else self.server.token).encode()
        return hmac.compare_digest(auth.encode(), expected) or (not read and self.paired())

    def paired(self):
        auth = self.headers.get("Authorization", "")
        return hmac.compare_digest(auth.encode(), b"Bearer " + self.server.paired_token.encode())

    def read_json(self):
        length = self.headers.get("Content-Length")
        if not length:
            return {}
        try:
            size = int(length)
        except ValueError:
            raise ValueError("invalid body")
        if size < 0 or size > MAX_BODY:
            raise ValueError("invalid body")
        raw = self.rfile.read(size) if size else b""
        if not raw:
            return {}
        data = json.loads(raw)
        if not isinstance(data, dict):
            raise ValueError("invalid body")
        return data

    def dispatch(self):
        self.desktop_response = False
        origins = self.headers.get_all("Origin", [])
        origin = self.headers.get("Origin")
        if (self.client_address[0] != HOST or len(origins) > 1
                or self.headers.get_all("Host", []) != [f"{HOST}:{self.server.server_port}"]
                or (origin is not None and not allowed(origin))):
            return self.reply(403, {"ok": False})
        path = urlparse(self.path).path
        self.desktop_response = origin is None and (
            self.command == "OPTIONS" or path in ("/v1/pair", "/v1/routing/snapshot")
            or self.paired() or "User-Agent" in self.headers)
        if self.command == "OPTIONS":
            return self.reply(204, origin=origin)
        parsed = urlparse(self.path)
        route = self.command, parsed.path
        query = parse_qs(parsed.query)
        if route == ("POST", "/v1/pair"):
            if origin not in (None, "t3code://app"):
                return self.reply(403, {"ok": False})
            try:
                code = self.read_json().get("code")
            except ValueError:
                return self.reply(400, {"ok": False}, origin)
            if not routing_store.consume_code(HOME, code):
                return self.reply(401, {"ok": False, "error": "invalid or expired code"}, origin)
            return self.reply(200, {"token": self.server.paired_token}, origin)
        if (route in READ_ROUTES and route != ("GET", "/v1/health") and not origin
                and not self.authorized(read=True) and not self.authorized()):
            return self.reply(401, {"ok": False, "error": "read permission required"})
        if route in WRITE_ROUTES and not self.authorized():
            return self.reply(401, {"ok": False, "error": "write permission required"}, origin)
        if route not in READ_ROUTES and route not in WRITE_ROUTES and route != ("POST", "/v1/session"):
            return self.reply(404, {"ok": False}, origin)
        route = ROUTE_ALIASES.get(route, route)
        if route == ("GET", "/v1/health"):
            data = dict(ok=True, name="skein-companion", version=VERSION, api=API)
        elif route == ("GET", "/v1/status"):
            data = read_state()
            data.update(ok=True, api=API, version=VERSION, companion="running",
                        port=self.server.server_port)
        elif route == ("POST", "/v1/session"):
            if not origin and not self.authorized():
                return self.reply(403, {"ok": False})
            data = dict(token=self.server.paired_token if self.paired() else self.server.token)
        elif route == ("POST", "/v1/routing/snapshot"):
            try:
                data = routing_store.write_snapshot(HOME, self.read_json())
            except ValueError as error:
                return self.reply(400, {"ok": False, "error": str(error)}, origin)
            except OSError:
                return self.reply(500, {"ok": False, "error": "cannot save snapshot"}, origin)
        elif route == ("POST", "/v1/restart"):
            self.reply(200, {"ok": True}, origin)
            self.server.restart.set()
            return
        elif route == ("GET", "/v1/manage/status"):
            state = read_state()
            data = dict(ok=True, api=API, mcpCommand=MCP_COMMAND, read=True,
                        write=self.authorized(), lastError=state.get("lastError"))
        elif route == ("GET", "/v1/manage/search"):
            scope = query_scope(query)
            if refuse_mismatch(scope):
                return self.reply(403, {"ok": False, "error": "scope mismatch"}, origin)
            try:
                results = store.search(first(query, "q"), scope["project"], scope["cwd"],
                                       scope["environment"], first(query, "kind"))
            except ValueError as error:
                return self.reply(400, {"ok": False, "error": str(error)}, origin)
            data = dict(ok=True, results=results, scope=dict(
                environment=store.normalize_environment(scope["environment"]),
                project=store.normalize_project(scope["project"]),
                cwd=store.normalize_cwd(scope["cwd"])))
        elif route == ("GET", "/v1/manage/get"):
            scope = query_scope(query)
            if refuse_mismatch(scope):
                return self.reply(403, {"ok": False, "error": "scope mismatch"}, origin)
            try:
                record = store.get(first(query, "id"), scope["project"], scope["cwd"],
                                   scope["environment"])
            except ValueError as error:
                return self.reply(400, {"ok": False, "error": str(error)}, origin)
            if not record:
                return self.reply(404, {"ok": False, "error": "record not found"}, origin)
            data = dict(ok=True, record=record)
        elif route in (("GET", "/v1/manage/import-preview"), ("POST", "/v1/manage/import-preview")):
            try:
                body = self.read_json() if self.command == "POST" else {}
                scope = body_scope(body) if self.command == "POST" else query_scope(query)
                if refuse_mismatch(scope):
                    return self.reply(403, {"ok": False, "error": "scope mismatch"}, origin)
                report = importer.preview(scope["environment"], scope["project"], scope["cwd"],
                                          body.get("items") if body else None)
            except (ValueError, json.JSONDecodeError) as error:
                return self.reply(400, {"ok": False, "error": str(error)}, origin)
            data = dict(ok=True, **report)
        elif route == ("GET", "/v1/manage/instructions"):
            scope = query_scope(query)
            if refuse_mismatch(scope):
                return self.reply(403, {"ok": False, "error": "scope mismatch"}, origin)
            try:
                data = instructions.inventory(scope["cwd"] or first(query, "cwd"))
            except ValueError as error:
                return self.reply(400, {"ok": False, "error": str(error)}, origin)
        elif route == ("GET", "/v1/manage/instructions/diff"):
            try:
                body = self.read_json() if self.command == "POST" else {}
                scope = body_scope(body) if self.command == "POST" else query_scope(query)
                if refuse_mismatch(scope):
                    return self.reply(403, {"ok": False, "error": "scope mismatch"}, origin)
                cwd = scope["cwd"] or (body.get("cwd") if body else None) or first(query, "cwd")
                if self.command == "POST" and not first(query, "left") and not (body or {}).get("proposed"):
                    data = instructions.inventory(cwd)
                    preview = instructions.diff_preview(cwd)
                    data["diff"] = preview.get("diff") or data.get("diff") or ""
                else:
                    data = instructions.diff_preview(
                        cwd,
                        (body or {}).get("left") or first(query, "left"),
                        (body or {}).get("right") or first(query, "right"),
                        (body or {}).get("proposed") or first(query, "proposed"),
                        (body or {}).get("path") or first(query, "path"))
            except (ValueError, json.JSONDecodeError) as error:
                return self.reply(400, {"ok": False, "error": str(error)}, origin)
        elif route == ("POST", "/v1/manage/extract"):
            try:
                body = self.read_json()
                scope = body_scope(body)
                if refuse_mismatch(scope):
                    return self.reply(403, {"ok": False, "error": "scope mismatch"}, origin)
                data = extract.preview(body.get("text"), body.get("authorized"),
                                       scope["environment"], scope["project"], scope["cwd"],
                                       body.get("source"))
            except (ValueError, json.JSONDecodeError) as error:
                return self.reply(400, {"ok": False, "error": str(error)}, origin)
        elif route == ("POST", "/v1/manage/write-check"):
            data = dict(ok=True, write=True)
        elif route == ("POST", "/v1/manage/write"):
            try:
                body = self.read_json()
                scope = body_scope(body)
                if refuse_mismatch(scope):
                    return self.reply(403, {"ok": False, "error": "scope mismatch"}, origin)
                record = store.write(body.get("text"), body.get("project"), body.get("cwd"),
                                     body.get("id"), body.get("kind"), body.get("environment"),
                                     body.get("share"), body.get("source"))
            except (ValueError, json.JSONDecodeError) as error:
                return self.reply(400, {"ok": False, "error": str(error)}, origin)
            data = dict(ok=True, record=record)
        elif route == ("POST", "/v1/manage/delete"):
            try:
                body = self.read_json()
                scope = body_scope(body)
                if refuse_mismatch(scope):
                    return self.reply(403, {"ok": False, "error": "scope mismatch"}, origin)
                record = store.delete(body.get("id"), scope["project"], scope["cwd"],
                                      scope["environment"])
            except (ValueError, json.JSONDecodeError) as error:
                message = str(error)
                code = 404 if message == "record not found" else 400
                return self.reply(code, {"ok": False, "error": message}, origin)
            data = dict(ok=True, record=record)
        elif route == ("POST", "/v1/manage/undo"):
            try:
                scope = body_scope(self.read_json())
                if refuse_mismatch(scope):
                    return self.reply(403, {"ok": False, "error": "scope mismatch"}, origin)
                data = store.undo(scope["environment"], scope["project"], scope["cwd"])
            except ValueError as error:
                return self.reply(400, {"ok": False, "error": str(error)}, origin)
        elif route == ("POST", "/v1/manage/import"):
            try:
                body = self.read_json()
                if body.get("confirm") is not True:
                    raise ValueError("import requires confirm")
                scope = body_scope(body)
                if refuse_mismatch(scope):
                    return self.reply(403, {"ok": False, "error": "scope mismatch"}, origin)
                report = importer.confirm(scope["environment"], scope["project"], scope["cwd"],
                                          body.get("items"), body.get("ids"),
                                          project_only=bool(scope["callerCwd"]))
            except (ValueError, json.JSONDecodeError) as error:
                return self.reply(400, {"ok": False, "error": str(error)}, origin)
            data = dict(ok=True, **report)
        elif route == ("POST", "/v1/manage/import-undo"):
            try:
                scope = body_scope(self.read_json())
                if refuse_mismatch(scope):
                    return self.reply(403, {"ok": False, "error": "scope mismatch"}, origin)
                data = store.undo_import(scope["environment"], scope["project"], scope["cwd"])
            except ValueError as error:
                return self.reply(400, {"ok": False, "error": str(error)}, origin)
        elif route == ("POST", "/v1/manage/extract-confirm"):
            try:
                body = self.read_json()
                if body.get("confirm") is not True:
                    raise ValueError("extract confirm requires confirm")
                scope = body_scope(body)
                if refuse_mismatch(scope):
                    return self.reply(403, {"ok": False, "error": "scope mismatch"}, origin)
                data = extract.confirm(body.get("candidates"), body.get("authorized"),
                                       scope["environment"], scope["project"], scope["cwd"])
            except (ValueError, json.JSONDecodeError) as error:
                return self.reply(400, {"ok": False, "error": str(error)}, origin)
        elif route == ("GET", "/v1/manage/skills"):
            scope = query_scope(query)
            if refuse_mismatch(scope):
                return self.reply(403, {"ok": False, "error": "scope mismatch"}, origin)
            try:
                data = skills.inventory(scope["cwd"] or first(query, "cwd"),
                                        scope["project"] or first(query, "project"))
            except ValueError as error:
                return self.reply(400, {"ok": False, "error": str(error)}, origin)
        elif route == ("GET", "/v1/manage/skills/get"):
            scope = query_scope(query)
            if refuse_mismatch(scope):
                return self.reply(403, {"ok": False, "error": "scope mismatch"}, origin)
            try:
                record = skills.get(first(query, "id"), scope["cwd"] or first(query, "cwd"),
                                    scope["project"] or first(query, "project"))
            except ValueError as error:
                return self.reply(400, {"ok": False, "error": str(error)}, origin)
            if not record:
                return self.reply(404, {"ok": False, "error": "skill not found"}, origin)
            data = dict(ok=True, skill=record)
        elif route == ("POST", "/v1/manage/skills/preview"):
            try:
                body = self.read_json()
                scope = body_scope(body)
                if refuse_mismatch(scope):
                    return self.reply(403, {"ok": False, "error": "scope mismatch"}, origin)
                data = skills.preview(body.get("action"), body.get("id"), body.get("path"),
                                      scope["cwd"] or body.get("cwd"),
                                      scope["project"] or body.get("project"),
                                      body.get("harness"), body.get("scope"), body.get("target"))
            except (ValueError, json.JSONDecodeError) as error:
                return self.reply(400, {"ok": False, "error": str(error)}, origin)
        elif route == ("POST", "/v1/manage/skills/apply"):
            try:
                body = self.read_json()
                if body.get("confirm") is not True:
                    raise ValueError("skill apply requires confirm")
                scope = body_scope(body)
                if refuse_mismatch(scope):
                    return self.reply(403, {"ok": False, "error": "scope mismatch"}, origin)
                data = skills.apply(body.get("action"), body.get("confirm"), body.get("id"),
                                    body.get("path"), scope["cwd"] or body.get("cwd"),
                                    scope["project"] or body.get("project"),
                                    body.get("harness"), body.get("scope"), body.get("target"),
                                    preview_id=body.get("previewId"))
            except (ValueError, json.JSONDecodeError) as error:
                return self.reply(400, {"ok": False, "error": str(error)}, origin)
        elif route == ("GET", "/v1/manage/benchmarks"):
            try:
                data = evals.list_benchmarks(first(query, "taskType") or first(query, "category"))
            except ValueError as error:
                return self.reply(400, {"ok": False, "error": str(error)}, origin)
        elif route[1] == "/v1/manage/feedback/collection":
            if not self.authorized():
                return self.reply(401, {"ok": False, "error": "management permission required"}, origin)
            try:
                policy = (evals.configure_collection(self.read_json())
                          if self.command == "POST" else evals.collection_policy())
                data = dict(ok=True, **policy)
            except (ValueError, OSError):
                return self.reply(400, {"ok": False, "error": "invalid feedback authorization"}, origin)
        elif route == ("GET", "/v1/manage/feedback"):
            try:
                data = evals.list_feedback(first(query, "task") or first(query, "taskType"))
            except ValueError as error:
                return self.reply(400, {"ok": False, "error": str(error)}, origin)
        elif route == ("GET", "/v1/manage/recommendations"):
            try:
                data = evals.recommendations(
                    first(query, "taskType") or first(query, "category"),
                    first(query, "difficulty") or "normal",
                    None, first(query, "fixedKey"),
                    first(query, "manualKey") if first(query, "manualKey") is not None else None)
            except ValueError as error:
                return self.reply(400, {"ok": False, "error": str(error)}, origin)
        elif route == ("POST", "/v1/manage/benchmarks/import-preview"):
            try:
                body = self.read_json()
                data = evals.preview_benchmarks(body.get("items"), body.get("path"))
                data["ok"] = True
            except (ValueError, json.JSONDecodeError) as error:
                return self.reply(400, {"ok": False, "error": str(error)}, origin)
        elif route == ("POST", "/v1/manage/benchmarks/import"):
            try:
                body = self.read_json()
                if body.get("confirm") is not True:
                    raise ValueError("benchmark import requires confirm")
                data = evals.import_benchmarks(body.get("confirm"), body.get("items"),
                                               body.get("path"), body.get("ids"))
                data["ok"] = True
            except (ValueError, json.JSONDecodeError) as error:
                return self.reply(400, {"ok": False, "error": str(error)}, origin)
        elif route == ("POST", "/v1/manage/feedback"):
            try:
                body = self.read_json()
                if body.get("confirm") is not True:
                    raise ValueError("feedback record requires confirm")
                if body.get("fromHome") is True:
                    data = evals.import_feedback_home(body.get("confirm"))
                else:
                    data = evals.record_feedback(body.get("confirm"), body)
            except (ValueError, json.JSONDecodeError) as error:
                return self.reply(400, {"ok": False, "error": str(error)}, origin)
        elif route == ("POST", "/v1/manage/feedback/correct"):
            try:
                body = self.read_json()
                if body.get("confirm") is not True:
                    raise ValueError("feedback correction requires confirm")
                data = evals.correct_feedback(body.get("confirm"), body.get("id"), body)
            except (ValueError, json.JSONDecodeError) as error:
                message = str(error)
                code = 404 if message == "feedback not found" else 400
                return self.reply(code, {"ok": False, "error": message}, origin)
        elif route == ("POST", "/v1/manage/recommendations"):
            try:
                body = self.read_json()
                if body.get("confirm") is not True:
                    raise ValueError("recommendation record requires confirm")
                data = evals.record_recommendation(body.get("confirm"), body)
            except (ValueError, json.JSONDecodeError) as error:
                return self.reply(400, {"ok": False, "error": str(error)}, origin)
        elif route == ("POST", "/v1/manage/instructions/write"):
            try:
                body = self.read_json()
                scope = body_scope(body)
                if refuse_mismatch(scope):
                    return self.reply(403, {"ok": False, "error": "scope mismatch"}, origin)
                data = instructions.write(scope["cwd"], body.get("path"), body.get("content"),
                                          body.get("confirm"))
            except (ValueError, json.JSONDecodeError) as error:
                return self.reply(400, {"ok": False, "error": str(error)}, origin)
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
        self.read_token = secrets.token_urlsafe(32)
        self.paired_token = secrets.token_urlsafe(32)


def serve():
    try:
        server = Server()
    except OSError as error:
        print(f"Cannot bind {HOST}:{PORT}: {error}", flush=True)
        return 1
    with server:
        save(HOME / "read-token", server.read_token.encode())
        save(HOME / "token", server.token.encode())
        threading.Thread(target=evals.feedback_loop, args=(server.restart,), daemon=True).start()
        print("ready", flush=True)
        # EOF on the private pipe also stops us if the watcher crashes.
        while not server.restart.is_set():
            ready, _, _ = select.select([server, sys.stdin], [], [], 0.5)
            if sys.stdin in ready:
                server.restart.set()
                return 0
            if server in ready:
                server.handle_request()
        return 75


if __name__ == "__main__":
    sys.exit(serve())
