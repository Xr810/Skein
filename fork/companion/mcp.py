"""Local MCP command server for Skein Companion. Speaks MCP over stdio."""
import json
import os
import sys
from http.client import HTTPConnection, HTTPException
from urllib.parse import urlencode, urlsplit

import companion
import routing_store
from companion import HOST, PORT, VERSION

PROTOCOL = "2025-06-18"
MCP_COMMAND = "python3 -B ~/Developer/Skein-Companion/mcp.py"
STRING_LIST = dict(type="array", items=dict(type="string"))
OPTION = dict(type=["string", "boolean"])
TARGET = dict(providerInstanceId=dict(type="string"), model=dict(type="string"),
              options=dict(type="object", additionalProperties=OPTION))
CANDIDATE = dict(
    **TARGET, canRunChildTask=dict(type="boolean", const=True), constraints=dict(type="array", maxItems=0),
    capabilities=STRING_LIST,
    optionDescriptors=dict(type="array", items=dict(
        type="object", properties=dict(id=dict(type="string"), values=dict(type="array", items=OPTION)),
        required=["id", "values"], additionalProperties=False)))
TOOLS = (
    dict(name="companion_route_worker",
         description="Suggest a target for a new Worker from current delegation candidates. Never starts a Worker. Manual means ask for a choice.",
         inputSchema=dict(type="object", properties=dict(
             requestId=dict(type="string"), taskType=dict(type="string", enum=["code", "ui", "review", "research", "test", "plan", "other"]), difficulty=dict(type="string", enum=["easy", "normal", "hard"]),
             requirements=STRING_LIST,
             explicitTarget=dict(type="object", properties=TARGET,
                                 required=["providerInstanceId", "model"], additionalProperties=False),
             candidates=dict(type="array", items=dict(
                 type="object", properties=CANDIDATE,
                 required=["providerInstanceId", "model", "canRunChildTask", "constraints"],
                 additionalProperties=False))),
             required=["requestId", "taskType", "difficulty", "candidates"], additionalProperties=False),
         annotations=dict(readOnlyHint=True, destructiveHint=False)),
    dict(name="companion_status",
         description="Read Companion health and management status. Does not require write permission.",
         inputSchema=dict(type="object", properties={}, additionalProperties=False),
         annotations=dict(readOnlyHint=True, destructiveHint=False)),
    dict(name="companion_search",
         description="Search shared Companion memory in the requested scope. Caller scope comes from the process, not tool arguments.",
         inputSchema=dict(type="object",
                          properties=dict(query=dict(type="string"),
                                          project=dict(type="string"),
                                          cwd=dict(type="string"),
                                          environment=dict(type="string"),
                                          kind=dict(type="string")),
                          additionalProperties=False),
         annotations=dict(readOnlyHint=True, destructiveHint=False)),
    dict(name="companion_get",
         description="Get one shared memory record by id in the requested scope.",
         inputSchema=dict(type="object",
                          properties=dict(id=dict(type="string"),
                                          project=dict(type="string"),
                                          cwd=dict(type="string"),
                                          environment=dict(type="string")),
                          required=["id"],
                          additionalProperties=False),
         annotations=dict(readOnlyHint=True, destructiveHint=False)),
    dict(name="companion_write",
         description="Write a shared memory record. Requires the local write token.",
         inputSchema=dict(type="object",
                          properties=dict(text=dict(type="string"),
                                          project=dict(type="string"),
                                          cwd=dict(type="string"),
                                          environment=dict(type="string"),
                                          kind=dict(type="string"),
                                          share=dict(type="string"),
                                          source=dict(type="string"),
                                          id=dict(type="string")),
                          required=["text"],
                          additionalProperties=False),
         annotations=dict(readOnlyHint=False, destructiveHint=False)),
    dict(name="companion_delete",
         description="Delete a shared memory record. Requires the local write token.",
         inputSchema=dict(type="object",
                          properties=dict(id=dict(type="string"),
                                          project=dict(type="string"),
                                          cwd=dict(type="string"),
                                          environment=dict(type="string")),
                          required=["id"],
                          additionalProperties=False),
         annotations=dict(readOnlyHint=False, destructiveHint=True)),
    dict(name="companion_import_preview",
         description="Preview local project memory import candidates. Does not write or delete originals.",
         inputSchema=dict(type="object",
                          properties=dict(project=dict(type="string"),
                                          cwd=dict(type="string"),
                                          environment=dict(type="string"),
                                          items=dict(type="array")),
                          additionalProperties=False),
         annotations=dict(readOnlyHint=True, destructiveHint=False)),
    dict(name="companion_import",
         description="Import previewed local memory after confirmation. Requires the local write token.",
         inputSchema=dict(type="object",
                          properties=dict(project=dict(type="string"),
                                          cwd=dict(type="string"),
                                          environment=dict(type="string"),
                                          items=dict(type="array"),
                                          confirm=dict(type="boolean")),
                          required=["confirm"],
                          additionalProperties=False),
         annotations=dict(readOnlyHint=False, destructiveHint=False)),
    dict(name="companion_import_undo",
         description="Undo the last memory import. Requires the local write token.",
         inputSchema=dict(type="object", properties={}, additionalProperties=False),
         annotations=dict(readOnlyHint=False, destructiveHint=True)),
    dict(name="companion_instructions",
         description="Collect AGENTS.md and CLAUDE.md sources for a cwd and list conflicts.",
         inputSchema=dict(type="object",
                          properties=dict(cwd=dict(type="string")),
                          additionalProperties=False),
         annotations=dict(readOnlyHint=True, destructiveHint=False)),
    dict(name="companion_instructions_diff",
         description="Preview a diff of instruction files for a cwd. Does not write files.",
         inputSchema=dict(type="object",
                          properties=dict(cwd=dict(type="string"),
                                          left=dict(type="string"),
                                          right=dict(type="string"),
                                          path=dict(type="string"),
                                          proposed=dict(type="string")),
                          additionalProperties=False),
         annotations=dict(readOnlyHint=True, destructiveHint=False)),
    dict(name="companion_instructions_write",
         description="Write AGENTS.md or CLAUDE.md after confirmation. Requires the local write token.",
         inputSchema=dict(type="object",
                          properties=dict(cwd=dict(type="string"),
                                          path=dict(type="string"),
                                          content=dict(type="string"),
                                          confirm=dict(type="boolean")),
                          required=["path", "content", "confirm"],
                          additionalProperties=False),
         annotations=dict(readOnlyHint=False, destructiveHint=True)),
    dict(name="companion_extract",
         description="Extract memory candidates from authorized task text. Filters secrets and does not write.",
         inputSchema=dict(type="object",
                          properties=dict(text=dict(type="string"),
                                          authorized=dict(type="boolean"),
                                          project=dict(type="string"),
                                          cwd=dict(type="string"),
                                          environment=dict(type="string"),
                                          source=dict(type="string")),
                          required=["text", "authorized"],
                          additionalProperties=False),
         annotations=dict(readOnlyHint=True, destructiveHint=False)),
    dict(name="companion_extract_confirm",
         description="Write confirmed extract candidates. Requires the local write token.",
         inputSchema=dict(type="object",
                          properties=dict(candidates=dict(type="array"),
                                          authorized=dict(type="boolean"),
                                          confirm=dict(type="boolean"),
                                          project=dict(type="string"),
                                          cwd=dict(type="string"),
                                          environment=dict(type="string")),
                          required=["candidates", "authorized", "confirm"],
                          additionalProperties=False),
         annotations=dict(readOnlyHint=False, destructiveHint=False)),
    dict(name="companion_undo",
         description="Undo the last shared-memory mutation. Requires the local write token.",
         inputSchema=dict(type="object", properties={}, additionalProperties=False),
         annotations=dict(readOnlyHint=False, destructiveHint=True)),
    dict(name="companion_skills",
         description="List local Harness skills with source path, version, scope, and enabled state.",
         inputSchema=dict(type="object",
                          properties=dict(cwd=dict(type="string"),
                                          project=dict(type="string")),
                          additionalProperties=False),
         annotations=dict(readOnlyHint=True, destructiveHint=False)),
    dict(name="companion_skill_get",
         description="Get one inventoried skill by id.",
         inputSchema=dict(type="object",
                          properties=dict(id=dict(type="string"),
                                          cwd=dict(type="string"),
                                          project=dict(type="string")),
                          required=["id"],
                          additionalProperties=False),
         annotations=dict(readOnlyHint=True, destructiveHint=False)),
    dict(name="companion_skill_preview",
         description="Preview install, update, sync, disable, enable, or remove. Does not write.",
         inputSchema=dict(type="object",
                          properties=dict(action=dict(type="string"),
                                          id=dict(type="string"),
                                          path=dict(type="string"),
                                          cwd=dict(type="string"),
                                          project=dict(type="string"),
                                          harness=dict(type="string"),
                                          scope=dict(type="string"),
                                          target=dict(type="string")),
                          required=["action"],
                          additionalProperties=False),
         annotations=dict(readOnlyHint=True, destructiveHint=False)),
    dict(name="companion_skill_apply",
         description="Apply a previewed skill action after confirmation. Requires the local write token.",
         inputSchema=dict(type="object",
                          properties=dict(action=dict(type="string"),
                                          confirm=dict(type="boolean"),
                                          previewId=dict(type="string"),
                                          id=dict(type="string"),
                                          path=dict(type="string"),
                                          cwd=dict(type="string"),
                                          project=dict(type="string"),
                                          harness=dict(type="string"),
                                          scope=dict(type="string"),
                                          target=dict(type="string")),
                          required=["action", "confirm"],
                          additionalProperties=False),
         annotations=dict(readOnlyHint=False, destructiveHint=True)),
    dict(name="companion_benchmarks",
         description="List imported benchmarks. Missing fields stay unknown. Does not require write permission.",
         inputSchema=dict(type="object",
                          properties=dict(taskType=dict(type="string"),
                                          category=dict(type="string")),
                          additionalProperties=False),
         annotations=dict(readOnlyHint=True, destructiveHint=False)),
    dict(name="companion_benchmark_import_preview",
         description="Preview benchmark import from Companion home or supplied items. Does not write.",
         inputSchema=dict(type="object",
                          properties=dict(items=dict(type="array"),
                                          path=dict(type="string")),
                          additionalProperties=False),
         annotations=dict(readOnlyHint=True, destructiveHint=False)),
    dict(name="companion_benchmark_import",
         description="Import previewed benchmarks after confirmation. Requires the local write token.",
         inputSchema=dict(type="object",
                          properties=dict(confirm=dict(type="boolean"),
                                          items=dict(type="array"),
                                          path=dict(type="string"),
                                          ids=dict(type="array")),
                          required=["confirm"],
                          additionalProperties=False),
         annotations=dict(readOnlyHint=False, destructiveHint=False)),
    dict(name="companion_feedback",
         description="Aggregate completion, rework, and user feedback by task. Missing fields stay unknown.",
         inputSchema=dict(type="object",
                          properties=dict(task=dict(type="string"),
                                          taskType=dict(type="string")),
                          additionalProperties=False),
         annotations=dict(readOnlyHint=True, destructiveHint=False)),
    dict(name="companion_feedback_record",
         description="Record task completion, rework, and user feedback after confirmation. Requires the local write token.",
         inputSchema=dict(type="object",
                          properties=dict(confirm=dict(type="boolean"),
                                          task=dict(type="string"),
                                          taskType=dict(type="string"),
                                          childRunId=dict(type="string"),
                                          providerInstanceId=dict(type="string"),
                                          executedModel=dict(type="string"),
                                          key=dict(type="string"),
                                          model=dict(type="string"),
                                          success=dict(type="boolean"),
                                          completed=dict(type="boolean"),
                                          rework=dict(type="boolean"),
                                          feedback=dict(type="string"),
                                          duration=dict(type="number"),
                                          time=dict(type="number"),
                                          usage=dict(type="number"),
                                          costUsd=dict(type="number"),
                                          items=dict(type="array"),
                                          fromHome=dict(type="boolean")),
                          required=["confirm"],
                          additionalProperties=False),
         annotations=dict(readOnlyHint=False, destructiveHint=False)),
    dict(name="companion_feedback_correct",
         description="Manually correct a stored feedback record after confirmation. Requires the local write token.",
         inputSchema=dict(type="object",
                          properties=dict(confirm=dict(type="boolean"),
                                          id=dict(type="string"),
                                          task=dict(type="string"),
                                          taskType=dict(type="string"),
                                          key=dict(type="string"),
                                          model=dict(type="string"),
                                          success=dict(type="boolean"),
                                          completed=dict(type="boolean"),
                                          rework=dict(type="boolean"),
                                          feedback=dict(type="string"),
                                          duration=dict(type="number"),
                                          time=dict(type="number"),
                                          usage=dict(type="number"),
                                          costUsd=dict(type="number")),
                          required=["confirm", "id"],
                          additionalProperties=False),
         annotations=dict(readOnlyHint=False, destructiveHint=False)),
    dict(name="companion_recommendations",
         description="Read P20 model recommendations and recorded choices. Does not change dispatch.",
         inputSchema=dict(type="object",
                          properties=dict(taskType=dict(type="string"),
                                          category=dict(type="string"),
                                          difficulty=dict(type="string"),
                                          fixedKey=dict(type="string"),
                                          manualKey=dict(type="string")),
                          additionalProperties=False),
         annotations=dict(readOnlyHint=True, destructiveHint=False)),
    dict(name="companion_recommendation_record",
         description="Record a suggested model, alternatives, reasons, and the user's actual choice. Does not change dispatch. Requires the local write token.",
         inputSchema=dict(type="object",
                          properties=dict(confirm=dict(type="boolean"),
                                          taskType=dict(type="string"),
                                          category=dict(type="string"),
                                          difficulty=dict(type="string"),
                                          taskId=dict(type="string"),
                                          childRunId=dict(type="string"),
                                          executedModel=dict(type="string"),
                                          routingDecision=dict(type="object", description="Unchanged companion_route_worker result for this run."),
                                          actualChoice=dict(anyOf=[dict(type="string"), dict(type="object", properties=TARGET, additionalProperties=False)]),
                                          models=dict(type="array"),
                                          fixedKey=dict(type="string"),
                                          manualKey=dict(type="string")),
                          required=["confirm"],
                          additionalProperties=False),
         annotations=dict(readOnlyHint=False, destructiveHint=False)),
)


def writable():
    return os.environ.get("SKEIN_COMPANION_ALLOW_WRITE") == "1"


def available_tools():
    return [tool for tool in TOOLS if tool["annotations"]["readOnlyHint"] or writable()]


def http(method, path, body=None, write=False):
    if write and not writable():
        raise PermissionError("write permission required")
    url = urlsplit(os.environ.get("SKEIN_COMPANION_URL") or f"http://{HOST}:{PORT}")
    if url.scheme != "http" or url.hostname != HOST or not url.port:
        raise ValueError("Companion requires loopback HTTP")
    name = "token" if write else "read-token"
    try:
        secret = (companion.HOME / name).read_text().strip()
    except OSError:
        secret = ""
    if not secret:
        raise PermissionError("write permission required" if write else "read permission required")
    headers = {"Accept": "application/json", "Authorization": "Bearer " + secret}
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    connection = HTTPConnection(HOST, url.port, timeout=3)
    try:
        connection.request(method, path, body=data, headers=headers)
        response = connection.getresponse()
        return response.status, json.loads(response.read() or b"null")
    except HTTPException as error:
        raise ConnectionError("companion unavailable") from error
    finally:
        connection.close()


def text_result(payload, is_error=False):
    return dict(content=[dict(type="text", text=json.dumps(payload))],
                structuredContent=payload, isError=is_error)


def caller_scope():
    cwd = os.environ.get("SKEIN_COMPANION_CWD") or os.getcwd()
    project = os.environ.get("SKEIN_COMPANION_PROJECT")
    environment = os.environ.get("SKEIN_COMPANION_ENVIRONMENT")
    return environment, project, cwd


def scoped_query(arguments, extra=None):
    environment, project, cwd = caller_scope()
    scope = dict(environment=companion.store.normalize_environment(environment),
                 project=companion.store.normalize_project(project),
                 cwd=companion.store.normalize_cwd(cwd))
    if not scope["cwd"] or not os.path.isdir(scope["cwd"]):
        raise PermissionError("invalid caller cwd")
    for key, expected in scope.items():
        value = arguments.get(key)
        if value in (None, ""):
            continue
        if not isinstance(value, str) or (companion.store.normalize_cwd(value)
                                         if key == "cwd" else value.strip()) != expected:
            raise PermissionError("scope mismatch")
    payload = dict(scope, callerProject=scope["project"], callerCwd=scope["cwd"],
                   callerEnvironment=scope["environment"])
    if extra:
        payload.update(extra)
    return {key: value for key, value in payload.items() if value not in (None, "")}


def scoped_body(arguments):
    body = {key: value for key, value in arguments.items()
            if key not in ("callerProject", "callerCwd", "callerEnvironment",
                           "project", "cwd", "environment")}
    body.update(scoped_query(arguments))
    return body


def call_tool(name, arguments):
    arguments = arguments if isinstance(arguments, dict) else {}
    if not any(tool["name"] == name for tool in available_tools()):
        if any(tool["name"] == name for tool in TOOLS):
            raise PermissionError("write permission required")
        raise KeyError(name)
    if name == "companion_route_worker":
        return text_result(routing_store.route_worker(companion.HOME, arguments))
    if name == "companion_instructions_write":
        target = companion.store.normalize_cwd(arguments.get("path"))
        if not target or os.path.dirname(target) != scoped_query(arguments)["cwd"]:
            raise PermissionError("scope mismatch")
    if name == "companion_write":
        if arguments.get("share") in ("global", "environment"):
            raise PermissionError("use desktop management for shared writes")
        arguments = dict(arguments, share=arguments.get("share") or "project")
    if name == "companion_status":
        status, health = http("GET", "/v1/health")
        _, manage = http("GET", "/v1/manage/status")
        payload = dict(ok=status == 200, health=health, manage=manage, mcpCommand=MCP_COMMAND)
        return text_result(payload, is_error=status != 200)
    if name == "companion_search":
        query = urlencode(scoped_query(arguments, dict(q=arguments.get("query") or "",
                                                       kind=arguments.get("kind"))))
        status, payload = http("GET", "/v1/manage/search?" + query)
        return text_result(payload, is_error=status != 200 or payload.get("ok") is False)
    if name == "companion_get":
        query = urlencode(scoped_query(arguments, dict(id=arguments.get("id"))))
        status, payload = http("GET", "/v1/manage/get?" + query)
        return text_result(payload, is_error=status != 200 or payload.get("ok") is False)
    if name == "companion_write":
        body = scoped_body(dict(text=arguments.get("text"), project=arguments.get("project"),
                                cwd=arguments.get("cwd"),
                                environment=arguments.get("environment"),
                                kind=arguments.get("kind"), share=arguments.get("share"),
                                source=arguments.get("source") or "mcp", id=arguments.get("id")))
        status, payload = http("POST", "/v1/manage/write", body, write=True)
        return text_result(payload, is_error=status != 200 or payload.get("ok") is False)
    if name == "companion_delete":
        status, payload = http("POST", "/v1/manage/delete", scoped_body(arguments), write=True)
        return text_result(payload, is_error=status != 200 or payload.get("ok") is False)
    if name == "companion_import_preview":
        if arguments.get("items") is not None:
            status, payload = http("POST", "/v1/manage/import-preview", scoped_body(arguments))
        else:
            status, payload = http("GET", "/v1/manage/import-preview?" + urlencode(scoped_query(arguments)))
        return text_result(payload, is_error=status != 200 or payload.get("ok") is False)
    if name == "companion_import":
        status, payload = http("POST", "/v1/manage/import", scoped_body(arguments), write=True)
        return text_result(payload, is_error=status != 200 or payload.get("ok") is False)
    if name == "companion_import_undo":
        status, payload = http("POST", "/v1/manage/import-undo", scoped_body(arguments), write=True)
        return text_result(payload, is_error=status != 200 or payload.get("ok") is False)
    if name == "companion_instructions":
        query = urlencode(scoped_query(arguments))
        status, payload = http("GET", "/v1/manage/instructions?" + query)
        return text_result(payload, is_error=status != 200 or payload.get("ok") is False)
    if name == "companion_instructions_diff":
        query = urlencode(scoped_query(arguments, dict(left=arguments.get("left"),
                                                       right=arguments.get("right"),
                                                       path=arguments.get("path"),
                                                       proposed=arguments.get("proposed"))))
        status, payload = http("GET", "/v1/manage/instructions/diff?" + query)
        return text_result(payload, is_error=status != 200 or payload.get("ok") is False)
    if name == "companion_instructions_write":
        status, payload = http("POST", "/v1/manage/instructions/write", scoped_body(arguments), write=True)
        return text_result(payload, is_error=status != 200 or payload.get("ok") is False)
    if name == "companion_extract":
        status, payload = http("POST", "/v1/manage/extract", scoped_body(arguments))
        return text_result(payload, is_error=status != 200 or payload.get("ok") is False)
    if name == "companion_extract_confirm":
        status, payload = http("POST", "/v1/manage/extract-confirm", scoped_body(arguments), write=True)
        return text_result(payload, is_error=status != 200 or payload.get("ok") is False)
    if name == "companion_undo":
        status, payload = http("POST", "/v1/manage/undo", scoped_body(arguments), write=True)
        return text_result(payload, is_error=status != 200 or payload.get("ok") is False)
    if name == "companion_skills":
        query = urlencode(scoped_query(arguments))
        status, payload = http("GET", "/v1/manage/skills?" + query)
        return text_result(payload, is_error=status != 200 or payload.get("ok") is False)
    if name == "companion_skill_get":
        query = urlencode(scoped_query(arguments, dict(id=arguments.get("id"))))
        status, payload = http("GET", "/v1/manage/skills/get?" + query)
        return text_result(payload, is_error=status != 200 or payload.get("ok") is False)
    if name == "companion_skill_preview":
        status, payload = http("POST", "/v1/manage/skills/preview", scoped_body(arguments))
        return text_result(payload, is_error=status != 200 or payload.get("ok") is False)
    if name == "companion_skill_apply":
        status, payload = http("POST", "/v1/manage/skills/apply", scoped_body(arguments), write=True)
        return text_result(payload, is_error=status != 200 or payload.get("ok") is False)
    if name == "companion_benchmarks":
        query = urlencode({key: value for key, value in dict(
            taskType=arguments.get("taskType") or arguments.get("category")).items()
                           if value not in (None, "")})
        status, payload = http("GET", "/v1/manage/benchmarks" + (("?" + query) if query else ""))
        return text_result(payload, is_error=status != 200 or payload.get("ok") is False)
    if name == "companion_benchmark_import_preview":
        status, payload = http("POST", "/v1/manage/benchmarks/import-preview", arguments)
        return text_result(payload, is_error=status != 200 or payload.get("ok") is False)
    if name == "companion_benchmark_import":
        status, payload = http("POST", "/v1/manage/benchmarks/import", arguments, write=True)
        return text_result(payload, is_error=status != 200 or payload.get("ok") is False)
    if name == "companion_feedback":
        query = urlencode({key: value for key, value in dict(
            task=arguments.get("task") or arguments.get("taskType")).items()
                           if value not in (None, "")})
        status, payload = http("GET", "/v1/manage/feedback" + (("?" + query) if query else ""))
        return text_result(payload, is_error=status != 200 or payload.get("ok") is False)
    if name == "companion_feedback_record":
        status, payload = http("POST", "/v1/manage/feedback", arguments, write=True)
        return text_result(payload, is_error=status != 200 or payload.get("ok") is False)
    if name == "companion_feedback_correct":
        status, payload = http("POST", "/v1/manage/feedback/correct", arguments, write=True)
        return text_result(payload, is_error=status != 200 or payload.get("ok") is False)
    if name == "companion_recommendations":
        query = urlencode({key: value for key, value in dict(
            taskType=arguments.get("taskType") or arguments.get("category"),
            difficulty=arguments.get("difficulty"),
            fixedKey=arguments.get("fixedKey"),
            manualKey=arguments.get("manualKey")).items() if value not in (None, "")})
        status, payload = http("GET", "/v1/manage/recommendations" + (("?" + query) if query else ""))
        return text_result(payload, is_error=status != 200 or payload.get("ok") is False)
    if name == "companion_recommendation_record":
        status, payload = http("POST", "/v1/manage/recommendations", arguments, write=True)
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
            instructions="Local Skein Companion tools. Writes need the loopback write token."))
    if method in ("notifications/initialized", "notifications/cancelled"):
        return
    if method == "ping":
        return reply(message_id, {})
    if method == "tools/list":
        return reply(message_id, dict(tools=available_tools()))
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
