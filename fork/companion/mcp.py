"""Local MCP command server for Skein Companion. Speaks MCP over stdio."""
import json
import os
import sys
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

import companion
from companion import HOST, PORT, VERSION

PROTOCOL = "2025-06-18"
MCP_COMMAND = "python3 -B ~/Developer/Skein-Companion/mcp.py"
TOOLS = (
    dict(name="companion_status",
         description="Read Companion health and management status. Does not require write permission.",
         inputSchema=dict(type="object", properties={}, additionalProperties=False),
         annotations=dict(readOnlyHint=True, destructiveHint=False)),
    dict(name="companion_search",
         description="Search Companion records in the requested project/cwd scope. Refuses a mismatched caller scope.",
         inputSchema=dict(type="object",
                          properties=dict(query=dict(type="string"),
                                          project=dict(type="string"),
                                          cwd=dict(type="string")),
                          additionalProperties=False),
         annotations=dict(readOnlyHint=True, destructiveHint=False)),
    dict(name="companion_write",
         description="Write a Companion record. Requires the local write token.",
         inputSchema=dict(type="object",
                          properties=dict(text=dict(type="string"),
                                          project=dict(type="string"),
                                          cwd=dict(type="string"),
                                          id=dict(type="string")),
                          required=["text"],
                          additionalProperties=False),
         annotations=dict(readOnlyHint=False, destructiveHint=False)),
)


def base_url():
    return os.environ.get("SKEIN_COMPANION_URL") or f"http://{HOST}:{PORT}"


def token():
    try:
        value = (companion.HOME / "token").read_text().strip()
    except OSError:
        return None
    return value or None


def http(method, path, body=None, write=False):
    headers = {"Accept": "application/json"}
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    if write:
        secret = token()
        if not secret:
            raise PermissionError("write permission required")
        headers["Authorization"] = "Bearer " + secret
    request = Request(base_url() + path, data=data, headers=headers, method=method)
    try:
        with urlopen(request, timeout=3) as response:
            payload = response.read()
            return response.status, json.loads(payload or b"null")
    except HTTPError as error:
        payload = error.read()
        try:
            parsed = json.loads(payload or b"null")
        except ValueError:
            parsed = {"ok": False, "error": error.reason}
        return error.code, parsed
    except URLError as error:
        raise ConnectionError(str(error.reason) if error.reason else "companion unavailable")


def text_result(payload, is_error=False):
    return dict(content=[dict(type="text", text=json.dumps(payload))],
                structuredContent=payload, isError=is_error)


def caller_scope():
    cwd = os.environ.get("SKEIN_COMPANION_CWD") or os.getcwd()
    project = os.environ.get("SKEIN_COMPANION_PROJECT")
    return project, cwd


def call_tool(name, arguments):
    arguments = arguments if isinstance(arguments, dict) else {}
    if name == "companion_status":
        status, health = http("GET", "/v1/health")
        _, manage = http("GET", "/v1/manage/status")
        payload = dict(ok=status == 200, health=health, manage=manage, mcpCommand=MCP_COMMAND)
        return text_result(payload, is_error=status != 200)
    if name == "companion_search":
        project, cwd = arguments.get("project"), arguments.get("cwd")
        caller_project, caller_cwd = caller_scope()
        if not project and not cwd:
            cwd = caller_cwd
        query = urlencode({key: value for key, value in dict(
            q=arguments.get("query") or "", project=project, cwd=cwd,
            callerProject=caller_project, callerCwd=caller_cwd).items() if value})
        status, payload = http("GET", "/v1/manage/search?" + query)
        return text_result(payload, is_error=status != 200 or payload.get("ok") is False)
    if name == "companion_write":
        body = dict(text=arguments.get("text"), project=arguments.get("project"),
                    cwd=arguments.get("cwd") or caller_scope()[1],
                    id=arguments.get("id"))
        status, payload = http("POST", "/v1/manage/write", body, write=True)
        return text_result(payload, is_error=status != 200 or payload.get("ok") is False)
    raise KeyError(name)


def reply(message_id, result=None, error=None):
    payload = dict(jsonrpc="2.0", id=message_id)
    if error is not None:
        payload["error"] = error
    else:
        payload["result"] = result
    sys.stdout.write(json.dumps(payload) + "\n")
    sys.stdout.flush()


def handle(message):
    method = message.get("method")
    message_id = message.get("id")
    params = message.get("params") if isinstance(message.get("params"), dict) else {}
    if method == "initialize":
        requested = params.get("protocolVersion") or PROTOCOL
        return reply(message_id, dict(
            protocolVersion=requested if isinstance(requested, str) else PROTOCOL,
            capabilities=dict(tools=dict(listChanged=False)),
            serverInfo=dict(name="skein-companion", version=VERSION),
            instructions="Local Skein Companion tools. companion_write needs the loopback write token."))
    if method in ("notifications/initialized", "notifications/cancelled"):
        return
    if method == "ping":
        return reply(message_id, {})
    if method == "tools/list":
        return reply(message_id, dict(tools=list(TOOLS)))
    if method == "tools/call":
        name = params.get("name")
        try:
            result = call_tool(name, params.get("arguments") or {})
        except PermissionError as error:
            result = text_result(dict(ok=False, error=str(error)), is_error=True)
        except KeyError:
            return reply(message_id, error=dict(code=-32601, message=f"Unknown tool: {name}"))
        except (ConnectionError, OSError, ValueError) as error:
            result = text_result(dict(ok=False, error=str(error)), is_error=True)
        return reply(message_id, result)
    if message_id is not None:
        return reply(message_id, error=dict(code=-32601, message=f"Unknown method: {method}"))


def serve():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            message = json.loads(line)
        except ValueError:
            continue
        if isinstance(message, dict):
            handle(message)
    return 0


if __name__ == "__main__":
    sys.exit(serve())
