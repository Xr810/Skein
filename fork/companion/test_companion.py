import http.client
import json
import os
from pathlib import Path
import plistlib
import subprocess
import sys
import tempfile
from urllib.parse import quote
import threading
import unittest
from unittest.mock import Mock, patch

import companion
import install
import mcp
import extract
import skills
import store
import watcher


class TemporaryHome(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.home = self.root / "Library/Application Support/Skein Companion"
        self.home.mkdir(parents=True)
        env = patch.dict(os.environ, HOME=str(self.root))
        env.start()
        self.addCleanup(env.stop)
        for module in (companion, watcher, install, store):
            self.patch(module, "HOME", self.home)
        self.patch(skills, "HOME", self.root)
        self.patch(skills, "COMPANION_HOME", self.home)

    def patch(self, obj, key, value):
        context = patch.object(obj, key, value)
        self.addCleanup(context.stop)
        return context.start()


class Save(TemporaryHome):
    def test_creates_missing_home(self):
        self.home.rmdir()
        companion.save(self.home / "token", b"secret")
        self.assertEqual((self.home / "token").read_bytes(), b"secret")
        self.assertTrue(self.home.is_dir())


class Lifecycle(TemporaryHome):
    def test_reconcile(self):
        spawned = Mock(side_effect=lambda *a, **kw: Mock(**{
            "stdout.readline.return_value": b"ready\n", "poll.return_value": None}))
        self.patch(subprocess, "Popen", spawned)
        self.patch(watcher.select, "select", Mock(return_value=([True], [], [])))
        self.patch(watcher, "detect", Mock(side_effect=[
            (True, False), (True, False), (False, True), (False, False),
            (True, False), (True, False)]))
        agent = watcher.Watcher()
        agent.reconcile()  # already open
        first = agent.child
        self.assertIsNotNone(first)
        agent.reconcile()  # window closed
        agent.reconcile()  # background only
        self.assertIs(first, agent.child)
        self.assertEqual(spawned.call_count, 1)
        agent.reconcile()
        first.stdin.close.assert_called_once()
        self.assertIsNone(agent.child)
        agent.reconcile()  # upgrade / reopen
        self.assertIsNot(first, agent.child)
        agent.child.poll.return_value = 75
        agent.reconcile()
        self.assertEqual(spawned.call_count, 3)

    def test_startup_timeout_cleans_up_worker(self):
        with patch.object(watcher, "detect", return_value=(True, False)), \
                patch.object(subprocess, "Popen") as spawned, \
                patch.object(watcher.select, "select", return_value=([], [], [])):
            agent = watcher.Watcher()
            agent.reconcile()
            self.assertIsNone(agent.child)
            self.assertIn("timed out", agent.state["lastError"])
            spawned.return_value.stdin.close.assert_called_once()

    def test_one_watcher(self):
        with watcher.lock():
            with self.assertRaises(SystemExit):
                with watcher.lock():
                    self.fail()
        with watcher.lock():
            pass

    def test_launchd_state(self):
        with patch("subprocess.check_output", return_value=b""), patch("subprocess.run") as run:
            run.return_value.returncode = 0
            run.return_value.stdout = "state = not running\n"
            self.assertEqual(watcher.detect(), (False, False))
            run.return_value.stdout = "\tstate = running\n"
            self.assertEqual(watcher.detect(), (False, True))
            self.assertTrue(run.call_args.args[0][-1].endswith("/com.t3tools.t3code.service"))

    def test_frontend_switch(self):
        path = self.root / ".t3/userdata/desktop-settings.json"
        path.parent.mkdir(parents=True)
        path.write_text('{"customFrontend":{"directory":"/tmp/test"}}')
        self.assertEqual(watcher.frontend(), "skein")
        path.write_text('{"customFrontend":{"server":"http://127.0.0.1:5733","publicKey":"pin"}}')
        self.assertEqual(watcher.frontend(), "skein")
        path.write_text("{}")
        self.assertEqual(watcher.frontend(), "official")
        path.write_text("{")
        self.assertEqual(watcher.frontend(), "unknown")

    def test_install_and_remove_only_own_files(self):
        root = self.root / "Developer/Skein-Companion"
        plist = self.root / "Library/LaunchAgents/com.max.skein-companion.plist"
        self.patch(install, "ROOT", root)
        self.patch(install, "PLIST", plist)
        launch = self.patch(install, "launch", Mock())
        launch.return_value.returncode = 113
        mask = os.umask(0o077)
        self.addCleanup(os.umask, mask)
        with patch("sys.argv", ["install.py"]):
            install.main()
        self.assertEqual(plistlib.loads(plist.read_bytes())["Label"], "com.max.skein-companion")
        launch.assert_called_with("bootstrap", install.DOMAIN, plist)
        launch.return_value.returncode = 0
        with patch("sys.argv", ["install.py", "disable"]):
            install.main()
        launch.assert_any_call("bootout", "--wait", install.TARGET)
        launch.assert_called_with("disable", install.TARGET)
        self.assertTrue((root / "watcher.py").exists())
        self.assertTrue((root / "mcp.py").exists())
        self.assertTrue((root / "store.py").exists())
        self.assertTrue((root / "importer.py").exists())
        self.assertTrue((root / "instructions.py").exists())
        self.assertTrue((root / "extract.py").exists())
        self.assertTrue((root / "skills.py").exists())
        self.assertTrue((root / "evals.py").exists())
        self.assertTrue((root / "recommend.py").exists())
        (root / "project").touch()
        with patch("sys.argv", ["install.py", "uninstall"]):
            install.main()
        self.assertFalse(plist.exists())
        self.assertEqual(list(root.iterdir()), [root / "project"])


class CompanionServer(TemporaryHome):
    def setUp(self):
        super().setUp()
        self.server = companion.Server(companion.HOST, 0)
        self.addCleanup(self.server.server_close)
        self.port = self.server.server_port
        self.state = dict(t3App=True, t3Service=False, shouldRun=True,
                          frontend="skein", lastError=None, companion="running", port=self.port)
        companion.save(self.home / "state.json", json.dumps(self.state).encode())
        thread = threading.Thread(target=self.server.serve_forever)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(self.server.shutdown)

    def request(self, path, method="GET", body=None, **headers):
        if headers.pop("authenticated", True) and "Origin" not in headers:
            headers.setdefault("Authorization", "Bearer " + self.server.read_token)
        conn = http.client.HTTPConnection(companion.HOST, self.port, timeout=3)
        payload = None if body is None else json.dumps(body)
        if payload is not None:
            headers = dict(headers)
            headers.setdefault("Content-Type", "application/json")
        try:
            conn.request(method, "/v1/" + path, body=payload, headers=headers)
            response = conn.getresponse()
            allowed_origin = headers.get("Origin")
            self.assertEqual(response.getheader("Access-Control-Allow-Origin"),
                             None if response.status == 403 and not companion.allowed(allowed_origin or "") else allowed_origin)
            return response.status, json.loads(response.read() or b"null")
        finally:
            conn.close()


class HTTP(CompanionServer):
    def test_handshake(self):
        self.assertEqual(self.request("health"), (200, dict(
            ok=True, name="skein-companion", api=1, version="0.1.0")))
        self.assertEqual(self.request("status"), (200, dict(
            self.state, ok=True, api=1, version="0.1.0")))
        (self.home / "state.json").unlink()
        self.assertEqual(self.request("status")[0], 200)
        self.assertEqual(self.request("status")[1]["lastError"], "status unavailable")
        with patch.object(companion, "API", 2):
            for path in ("health", "status"):
                self.assertEqual(self.request(path)[1]["api"], 2)

    def test_auth_and_cors(self):
        for origin in ("null", "http://localhost:42.evil", "https://example.org", ""):
            for path, method in (("session", "POST"), ("status", "GET"), ("health", "OPTIONS")):
                self.assertEqual(self.request(path, method, Origin=origin)[0], 403)
        self.assertEqual(self.request("session", "POST")[0], 403)
        self.assertEqual(self.request("manage/search?project=x", authenticated=False)[0], 401)
        self.assertEqual(self.request("session", "POST", Origin="http://localhost:5173")[0], 403)
        self.assertEqual(self.request("health", Host="untrusted.example")[0], 403)
        with patch.dict(os.environ, SKEIN_COMPANION_DEV_ORIGIN="http://localhost:5173"):
            self.assertEqual(self.request("session", "POST", Origin="http://localhost:5173")[0], 200)
            self.assertEqual(self.request("session", "POST", Origin="http://localhost:5174")[0], 403)
        for origin in ("t3code://app",):
            self.assertEqual(self.request("session", "OPTIONS", Origin=origin)[0], 204)
            self.assertEqual(self.request("session", "POST", Origin=origin),
                             (200, {"token": self.server.token}))
        self.assertEqual(self.request("restart", "POST", Authorization="Bearer wrong")[0], 401)
        self.assertFalse(self.server.restart.is_set())
        auth = "Bearer " + self.server.token
        self.assertEqual(self.request("restart", "POST", Authorization=auth)[0], 200)
        self.assertTrue(self.server.restart.wait(2))

    def test_bind(self):
        with self.assertRaises(ValueError):
            companion.Server("0.0.0.0", 0)
        with self.assertRaises(OSError):
            companion.Server(companion.HOST, self.port)

    def test_manage_read_with_read_token(self):
        status, payload = self.request("manage/status")
        self.assertEqual(status, 200)
        self.assertEqual(payload["ok"], True)
        self.assertEqual(payload["api"], 1)
        self.assertEqual(payload["mcpCommand"], companion.MCP_COMMAND)
        self.assertEqual(payload["read"], True)
        self.assertEqual(payload["write"], False)
        origin = "t3code://app"
        self.assertEqual(self.request("manage/status", Origin=origin)[0], 200)
        self.assertEqual(self.request("manage/search?q=known&project=alpha")[0], 200)

    def test_manage_write_requires_token(self):
        self.assertEqual(self.request("manage/write-check", "POST")[0], 401)
        self.assertEqual(self.request("manage/write", "POST",
                                      body=dict(text="secret", project="alpha"))[0], 401)
        self.assertEqual(self.request("restart", "POST")[0], 401)
        auth = "Bearer " + self.server.token
        self.assertEqual(self.request("manage/write-check", "POST", Authorization=auth),
                         (200, {"ok": True, "write": True}))
        status, payload = self.request("manage/status", Authorization=auth)
        self.assertEqual((status, payload["write"]), (200, True))
        written = self.request("manage/write", "POST", Authorization=auth,
                               body=dict(text="known record", project="alpha",
                                         cwd=str(self.root / "alpha")))
        self.assertEqual(written[0], 200)
        self.assertEqual(written[1]["record"]["text"], "known record")

    def test_origin_rejection_on_manage_routes(self):
        for origin in ("null", "http://localhost:42.evil", "https://example.org", ""):
            for path, method in (("manage/status", "GET"), ("manage/search?project=alpha", "GET"),
                                 ("manage/write-check", "POST"), ("manage/write", "POST")):
                self.assertEqual(self.request(path, method, Origin=origin)[0], 403)

    def test_scoped_search_miss_and_mismatch(self):
        cwd = str(self.root / "alpha")
        other = str(self.root / "beta")
        Path(cwd).mkdir()
        Path(other).mkdir()
        store.write("known record", project="alpha", cwd=cwd)
        hit = self.request("manage/search?q=known&project=alpha&cwd=" + quote(cwd))
        self.assertEqual(hit[0], 200)
        self.assertEqual(len(hit[1]["results"]), 1)
        miss = self.request("manage/search?q=known&project=beta&cwd=" + quote(other))
        self.assertEqual(miss[0], 200)
        self.assertEqual(miss[1]["results"], [])
        refused = self.request(
            "manage/search?q=known&project=alpha&cwd=" + quote(cwd)
            + "&callerProject=beta&callerCwd=" + quote(other))
        self.assertEqual(refused[0], 403)
        self.assertEqual(refused[1]["error"], "scope mismatch")


class MCP(TemporaryHome):
    def setUp(self):
        super().setUp()
        self.server = companion.Server(companion.HOST, 0)
        self.addCleanup(self.server.server_close)
        companion.save(self.home / "token", self.server.token.encode())
        companion.save(self.home / "read-token", self.server.read_token.encode())
        thread = threading.Thread(target=self.server.serve_forever)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(self.server.shutdown)
        env = os.environ.copy()
        env["HOME"] = str(self.root)
        for key in list(env):
            if key.startswith("SKEIN_COMPANION_"):
                del env[key]
        env["SKEIN_COMPANION_PROJECT"] = "alpha"
        env["SKEIN_COMPANION_URL"] = f"http://{companion.HOST}:{self.server.server_port}"
        self.mcp = subprocess.Popen(
            [sys.executable, "-B", str(Path(__file__).with_name("mcp.py"))],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            cwd=str(self.root), env=env, text=True)
        self.addCleanup(self.stop_mcp)

    def stop_mcp(self):
        if self.mcp.poll() is None:
            self.mcp.stdin.close()
            try:
                self.mcp.wait(timeout=2)
            except subprocess.TimeoutExpired:
                self.mcp.kill()
                self.mcp.wait()
        self.mcp.stdout.close()
        self.mcp.stderr.close()

    def rpc(self, method, params=None, message_id=1):
        payload = dict(jsonrpc="2.0", id=message_id, method=method)
        if params is not None:
            payload["params"] = params
        self.mcp.stdin.write(json.dumps(payload) + "\n")
        self.mcp.stdin.flush()
        return json.loads(self.mcp.stdout.readline())

    def test_tool_list(self):
        hello = self.rpc("initialize", dict(protocolVersion="2025-06-18",
                                            capabilities={}, clientInfo=dict(name="test", version="0")))
        self.assertEqual(hello["result"]["serverInfo"]["name"], "skein-companion")
        self.mcp.stdin.write(json.dumps(dict(jsonrpc="2.0", method="notifications/initialized")) + "\n")
        self.mcp.stdin.flush()
        listed = self.rpc("tools/list", message_id=2)
        names = [tool["name"] for tool in listed["result"]["tools"]]
        self.assertIn("companion_search", names)
        self.assertIn("companion_recommendations", names)
        self.assertNotIn("companion_write", names)
        self.assertNotIn("companion_undo", names)
        self.assertNotIn("companion_skill_apply", names)

    def test_opt_in_write_and_scoped_undo(self):
        with patch.dict(os.environ, SKEIN_COMPANION_ALLOW_WRITE="1",
                        SKEIN_COMPANION_PROJECT="alpha", SKEIN_COMPANION_CWD=str(self.root),
                        SKEIN_COMPANION_URL=f"http://127.0.0.1:{self.server.server_port}"):
            created = mcp.call_tool("companion_write", {"text": "local decision"})
            self.assertFalse(created["isError"])
            record = created["structuredContent"]["record"]
            self.assertEqual(record["project"], "alpha")
            self.assertEqual(record["cwd"], str(self.root.resolve()))
            self.assertFalse(mcp.call_tool("companion_undo", {})["isError"])
            broad = mcp.call_tool("companion_import", dict(confirm=True, items=[
                dict(text="should not be global", share="global")]))
            self.assertTrue(broad["isError"])
            store.write("other project", "beta", str(self.root))
            self.assertTrue(mcp.call_tool("companion_undo", {})["isError"])
            self.assertEqual(len(store.search("", "beta", str(self.root))), 1)

    def test_mcp_search_and_write_permission(self):
        cwd = str(self.root)
        store.write("known record", project="alpha", cwd=cwd)
        found = self.rpc("tools/call", dict(name="companion_search", arguments=dict(
            query="known", project="alpha", cwd=cwd, callerProject="alpha", callerCwd=cwd)), 3)
        body = found["result"]["structuredContent"]
        self.assertEqual(found["result"]["isError"], False)
        self.assertEqual(body["results"][0]["text"], "known record")
        missed = self.rpc("tools/call", dict(name="companion_search", arguments=dict(
            query="known", project="beta", cwd=cwd, callerProject="beta", callerCwd=cwd)), 4)
        self.assertTrue(missed["result"]["isError"])
        refused = self.rpc("tools/call", dict(name="companion_search", arguments=dict(
            query="known", project="alpha", cwd=str(self.root / "other"))), 5)
        self.assertEqual(refused["result"]["isError"], True)
        crossed = self.rpc("tools/call", dict(name="companion_write", arguments=dict(
            text="cross project", project="alpha", cwd=str(self.root / "other"))), 8)
        self.assertEqual(crossed["result"]["isError"], True)
        spoofed = self.rpc("tools/call", dict(name="companion_search", arguments=dict(
            query="known", project="alpha", cwd=str(self.root / "other"),
            callerProject="alpha", callerCwd=str(self.root / "other"))), 7)
        self.assertEqual(spoofed["result"]["isError"], True)
        denied = self.rpc("tools/call", dict(name="companion_write", arguments=dict(
            text="nope", project="alpha", cwd=cwd)), 6)
        self.assertEqual(denied["result"]["isError"], True)
        self.assertIn("write permission", denied["result"]["structuredContent"]["error"])


class SharedMemory(CompanionServer):
    def auth(self):
        return "Bearer " + self.server.token

    def test_unreadable_store_is_not_overwritten(self):
        store.store_path().write_text("{")
        with self.assertRaises(ValueError):
            store.write("new text", project="alpha")
        self.assertEqual(store.store_path().read_text(), "{")

    def test_scope_isolation(self):
        alpha = str(self.root / "alpha")
        beta = str(self.root / "beta")
        Path(alpha).mkdir()
        Path(beta).mkdir()
        store.write("alpha decision", project="alpha", cwd=alpha, environment="mac",
                    kind="project_decision", share="project")
        store.write("beta decision", project="beta", cwd=beta, environment="mac",
                    kind="project_decision", share="project")
        store.write("other env", project="alpha", cwd=alpha, environment="linux",
                    kind="project_decision", share="project")
        hit = self.request("manage/search?q=decision&project=alpha&cwd=" + quote(alpha)
                           + "&environment=mac")
        texts = [item["text"] for item in hit[1]["results"]]
        self.assertEqual(hit[0], 200)
        self.assertEqual(texts, ["alpha decision"])
        self.assertEqual(store.search("", "alpha", alpha), [])
        self.assertEqual(store.search("", "alpha", environment="mac"), [])
        self.assertEqual(store.search("", cwd=alpha, environment="mac"), [])
        miss = self.request("manage/search?q=decision&project=beta&cwd=" + quote(beta)
                            + "&environment=mac")
        self.assertEqual([item["text"] for item in miss[1]["results"]], ["beta decision"])
        env_miss = self.request("manage/search?q=env&project=alpha&cwd=" + quote(alpha)
                                + "&environment=mac")
        self.assertEqual(env_miss[1]["results"], [])
        refused = self.request(
            "manage/search?q=decision&project=alpha&cwd=" + quote(alpha)
            + "&environment=mac&callerProject=beta&callerCwd=" + quote(beta)
            + "&callerEnvironment=mac")
        self.assertEqual(refused[0], 403)

    def test_write_auth_and_get(self):
        cwd = str(self.root / "alpha")
        Path(cwd).mkdir()
        body = dict(text="keep the branch green", project="alpha", cwd=cwd,
                    environment="mac", kind="project_decision", share="project",
                    source="codex")
        self.assertEqual(self.request("manage/write", "POST", body=body)[0], 401)
        self.assertEqual(self.request("manage/delete", "POST", body=dict(id="x", project="alpha"))[0], 401)
        written = self.request("manage/write", "POST", Authorization=self.auth(), body=body)
        self.assertEqual(written[0], 200)
        record = written[1]["record"]
        self.assertEqual(record["kind"], "project_decision")
        self.assertEqual(record["share"], "project")
        self.assertEqual(record["source"], "codex")
        self.assertTrue(record["createdAt"])
        self.assertTrue(record["updatedAt"])
        got = self.request("manage/get?id=" + record["id"] + "&project=alpha&cwd=" + quote(cwd)
                           + "&environment=mac")
        self.assertEqual(got[0], 200)
        self.assertEqual(got[1]["record"]["text"], "keep the branch green")
        hidden = self.request("manage/get?id=" + record["id"] + "&project=beta&cwd=" + quote(cwd))
        self.assertEqual(hidden[0], 404)

    def test_delete_then_search_miss(self):
        cwd = str(self.root / "alpha")
        Path(cwd).mkdir()
        record = store.write("temporary decision", project="alpha", cwd=cwd, environment="mac")
        found = self.request("manage/search?q=temporary&project=alpha&environment=mac&cwd=" + quote(cwd))
        self.assertEqual(len(found[1]["results"]), 1)
        deleted = self.request("manage/delete", "POST", Authorization=self.auth(),
                               body=dict(id=record["id"], project="alpha", cwd=cwd,
                                         environment="mac"))
        self.assertEqual(deleted[0], 200)
        miss = self.request("manage/search?q=temporary&project=alpha&environment=mac&cwd=" + quote(cwd))
        self.assertEqual(miss[1]["results"], [])
        gone = self.request("manage/get?id=" + record["id"] + "&project=alpha&cwd=" + quote(cwd))
        self.assertEqual(gone[0], 404)

    def test_import_preview_and_undo(self):
        cwd = str(self.root / "alpha")
        Path(cwd).mkdir()
        legacy = dict(records=[dict(id="old", project="alpha", cwd=cwd, text="legacy note")])
        (self.home / "records.json").write_text(json.dumps(legacy))
        local = Path(cwd) / ".skein"
        local.mkdir()
        memory = local / "project-memory.json"
        memory.write_text(json.dumps(dict(items=[
            dict(kind="decisions", text="legacy note", project="alpha", cwd=cwd),
            dict(kind="summaries", text="stage one finished", project="alpha", cwd=cwd),
        ])))
        preview = self.request("manage/import-preview?project=alpha&cwd=" + quote(cwd)
                               + "&environment=mac")
        self.assertEqual(preview[0], 200)
        texts = [item["text"] for item in preview[1]["candidates"]]
        self.assertIn("legacy note", texts)
        self.assertIn("stage one finished", texts)
        self.assertEqual(len(texts), 2)
        self.assertTrue(preview[1]["keptOriginals"])
        self.assertEqual(self.request("manage/import", "POST",
                                      body=dict(confirm=True, project="alpha", cwd=cwd))[0], 401)
        imported = self.request("manage/import", "POST", Authorization=self.auth(),
                                body=dict(confirm=True, project="alpha", cwd=cwd,
                                          environment="mac"))
        self.assertEqual(imported[0], 200)
        self.assertEqual(len(imported[1]["imported"]), 2)
        self.assertTrue((self.home / "records.json").exists())
        self.assertTrue(memory.exists())
        found = self.request("manage/search?q=stage&project=alpha&environment=mac&cwd=" + quote(cwd))
        self.assertEqual(found[1]["results"][0]["kind"], "stage_summary")
        undone = self.request("manage/import-undo", "POST", Authorization=self.auth(), body={})
        self.assertEqual(undone[0], 200)
        miss = self.request("manage/search?q=stage&project=alpha&environment=mac&cwd=" + quote(cwd))
        self.assertEqual(miss[1]["results"], [])
        self.assertTrue(memory.exists())
        self.assertEqual(json.loads(memory.read_text())["items"][1]["text"], "stage one finished")

    def test_instruction_conflict_listing(self):
        cwd = self.root / "proj"
        nested = cwd / "pkg"
        nested.mkdir(parents=True)
        (cwd / "AGENTS.md").write_text("Use tabs.\n")
        (cwd / "CLAUDE.md").write_text("Use spaces.\n")
        (nested / "AGENTS.md").write_text("Nested agents.\n")
        listed = self.request("manage/instructions?cwd=" + quote(str(nested)))
        self.assertEqual(listed[0], 200)
        paths = [item["path"] for item in listed[1]["sources"] if item["origin"] == "project"]
        self.assertIn(str((cwd / "AGENTS.md").resolve()), paths)
        self.assertIn(str((cwd / "CLAUDE.md").resolve()), paths)
        self.assertIn(str((nested / "AGENTS.md").resolve()), paths)
        nested_source = next(
            item for item in listed[1]["sources"]
            if item["path"] == str((nested / "AGENTS.md").resolve()))
        self.assertEqual(nested_source["text"], "Nested agents.\n")
        kinds = [item["kind"] for item in listed[1]["conflicts"]]
        self.assertIn("sibling-mismatch", kinds)
        self.assertIn("divergent-copies", kinds)
        sibling = next(item for item in listed[1]["conflicts"] if item["kind"] == "sibling-mismatch")
        self.assertIn("Use tabs.", sibling["diff"])
        self.assertIn("Use spaces.", sibling["diff"])
        diff = self.request("manage/instructions/diff?cwd=" + quote(str(cwd)))
        self.assertEqual(diff[0], 200)
        self.assertTrue(diff[1]["diff"])
        target = str((cwd / "AGENTS.md").resolve())
        self.assertEqual(self.request("manage/instructions/write", "POST", body=dict(
            cwd=str(cwd), path=target, content="Use tabs everywhere.\n", confirm=True))[0], 401)
        denied = self.request("manage/instructions/write", "POST", Authorization=self.auth(),
                              body=dict(cwd=str(cwd), path=target, content="Use tabs everywhere.\n"))
        self.assertEqual(denied[0], 400)
        self.assertEqual((cwd / "AGENTS.md").read_text(), "Use tabs.\n")
        written = self.request("manage/instructions/write", "POST", Authorization=self.auth(),
                               body=dict(cwd=str(cwd), path=target,
                                         content="Use tabs everywhere.\n", confirm=True))
        self.assertEqual(written[0], 200)
        self.assertEqual((cwd / "AGENTS.md").read_text(), "Use tabs everywhere.\n")

    def test_extract_filters_secrets_until_confirm(self):
        cwd = str(self.root / "alpha")
        Path(cwd).mkdir()
        text = "We decided to keep Companion loopback only.\n\napi_key=sk-abcdefghijklmnopqrstuvwxyz\n"
        denied = self.request("manage/extract", "POST",
                              body=dict(text=text, project="alpha", cwd=cwd))
        self.assertEqual(denied[0], 400)
        preview = self.request("manage/extract", "POST", body=dict(
            text=text, authorized=True, project="alpha", cwd=cwd, environment="mac"))
        self.assertEqual(preview[0], 200)
        self.assertEqual(preview[1]["written"], False)
        self.assertEqual(len(preview[1]["candidates"]), 1)
        self.assertTrue(preview[1]["filtered"])
        self.assertEqual(self.request("manage/search?q=loopback&project=alpha&environment=mac&cwd=" + quote(cwd))[1]["results"], [])
        self.assertEqual(self.request("manage/extract-confirm", "POST", body=dict(
            confirm=True, authorized=True, candidates=preview[1]["candidates"],
            project="alpha", cwd=cwd))[0], 401)
        confirmed = self.request("manage/extract-confirm", "POST", Authorization=self.auth(),
                                 body=dict(confirm=True, authorized=True,
                                           candidates=preview[1]["candidates"],
                                           project="alpha", cwd=cwd, environment="mac"))
        self.assertEqual(confirmed[0], 200)
        found = self.request("manage/search?q=loopback&project=alpha&environment=mac&cwd=" + quote(cwd))
        self.assertEqual(len(found[1]["results"]), 1)

    def test_extract_rejects_scope_changes_and_untrusted_flags(self):
        with self.assertRaises(ValueError):
            extract.preview("A readable decision", "true", project="alpha")
        item = extract.preview("Always prefer scoped data", True, project="alpha")["candidates"][0]
        self.assertEqual(item["share"], "project")
        for change in (dict(project="beta"), dict(share="global"), dict(environment="other"),
                       dict(text="changed after preview")):
            with self.assertRaises(ValueError):
                extract.confirm([dict(item, **change)], True, project="alpha")
        extract.confirm([item], True, project="alpha")
        extract.confirm([item], True, project="alpha")
        with self.assertRaises(ValueError):
            store.undo_import(project="beta")
        store.undo_import(project="alpha")
        self.assertEqual(store.search("", "alpha"), [])

    def test_ui_aliases_and_kind_names(self):
        cwd = str(self.root / "alpha")
        Path(cwd).mkdir()
        written = self.request("memory/write", "POST", Authorization=self.auth(), body=dict(
            kind="decision", text="alias write", project="alpha", cwd=cwd, share="project"))
        self.assertEqual(written[0], 200)
        self.assertEqual(written[1]["record"]["kind"], "project_decision")
        found = self.request("memory/search?q=alias&project=alpha&cwd=" + quote(cwd) + "&kind=decision")
        self.assertEqual(found[0], 200)
        self.assertEqual(found[1]["results"][0]["text"], "alias write")
        item = self.request("memory/item?id=" + written[1]["record"]["id"])
        self.assertEqual(item[0], 200)
        self.assertEqual(item[1]["record"]["text"], "alias write")
        deleted = self.request("memory/delete", "POST", Authorization=self.auth(),
                               body=dict(id=written[1]["record"]["id"]))
        self.assertEqual(deleted[0], 200)
        miss = self.request("memory/search?q=alias&project=alpha&cwd=" + quote(cwd))
        self.assertEqual(miss[1]["results"], [])

    def test_instruction_diff_stays_in_scope(self):
        cwd = self.root / "proj"
        cwd.mkdir()
        (cwd / "AGENTS.md").write_text("Use tabs.\n")
        secret = self.root / "secret.txt"
        secret.write_text("do not read\n")
        denied = self.request("manage/instructions/diff?cwd=" + quote(str(cwd))
                              + "&left=" + quote(str(secret))
                              + "&right=" + quote(str(cwd / "AGENTS.md")))
        self.assertEqual(denied[0], 400)
        preview = self.request("instructions/preview", "POST", body=dict(cwd=str(cwd)))
        self.assertEqual(preview[0], 200)
        self.assertTrue(preview[1]["sources"])


def write_skill(directory, name, body, version=None):
    directory.mkdir(parents=True, exist_ok=True)
    lines = ["---", f"name: {name}", f"description: {name} skill"]
    if version:
        lines.append(f"version: {version}")
    lines.extend(["---", "", body, ""])
    (directory / "SKILL.md").write_text("\n".join(lines))


class Skills(CompanionServer):
    def auth(self):
        return "Bearer " + self.server.token

    def seed(self):
        userdata = self.root / ".t3/userdata"
        userdata.mkdir(parents=True)
        (userdata / "settings.json").write_text(json.dumps(dict(disabledSkills=["muted"])))
        write_skill(self.root / ".claude/skills/review", "review", "Review carefully.", "1.2.0")
        write_skill(self.root / ".codex/skills/review", "review", "Codex review.")
        write_skill(self.root / ".agents/skills/muted", "muted", "Muted skill.")
        write_skill(self.root / ".agents/skills/shared", "shared", "Original shared skill.")
        return userdata

    def test_inventory_listing(self):
        self.seed()
        listed = self.request("skills")
        self.assertEqual(listed[0], 200)
        names = {(item["name"], item["harness"], item["sourcePath"]) for item in listed[1]["skills"]}
        self.assertIn(("review", "claude", str((self.root / ".claude/skills/review").resolve())), names)
        self.assertIn(("review", "codex", str((self.root / ".codex/skills/review").resolve())), names)
        claude = next(item for item in listed[1]["skills"]
                      if item["harness"] == "claude" and item["name"] == "review")
        self.assertEqual(claude["version"], "1.2.0")
        self.assertEqual(claude["scope"], "user")
        self.assertEqual(claude["enabled"], True)
        self.assertEqual(claude["path"], str((self.root / ".claude/skills/review/SKILL.md").resolve()))
        self.assertEqual(claude["source"], claude["sourcePath"])
        muted = next(item for item in listed[1]["skills"] if item["name"] == "muted")
        self.assertEqual(muted["enabled"], False)
        self.assertEqual(muted["enabledSource"], "t3-environment")
        unknown = next(item for item in listed[1]["skills"]
                       if item["harness"] == "codex" and item["name"] == "review")
        self.assertEqual(unknown["version"], "unknown")
        item = self.request("skills/item?id=" + claude["id"])
        self.assertEqual(item[0], 200)
        self.assertEqual(item[1]["skill"]["sourcePath"], claude["sourcePath"])
        managed = self.request("manage/skills")
        self.assertEqual(managed[0], 200)
        self.assertEqual(managed[1]["count"], listed[1]["count"])

    def test_conflict_preview(self):
        self.seed()
        source = str(self.root / ".agents/skills/shared")
        preview = self.request("skills/preview", "POST", body=dict(
            action="install", path=source, harness="claude"))
        self.assertEqual(preview[0], 200)
        self.assertEqual(preview[1]["written"], False)
        self.assertEqual(preview[1]["targets"][0]["path"],
                         str(self.root / ".claude/skills/shared"))
        self.assertEqual(preview[1]["targetPath"], str(self.root / ".claude/skills/shared"))
        outside = self.request("skills/preview", "POST", body=dict(
            action="install", path=source, harness="claude",
            target=str(self.root / "outside")))
        self.assertEqual(outside[0], 400)
        write_skill(self.root / ".claude/skills/shared", "shared", "Already here.")
        conflict = self.request("skills/preview", "POST", body=dict(
            action="install", path=source, harness="claude"))
        self.assertEqual(conflict[0], 200)
        self.assertTrue(conflict[1]["conflicts"])
        self.assertTrue(conflict[1]["targets"][0]["conflict"])
        self.assertIn("Already here.", (self.root / ".claude/skills/shared/SKILL.md").read_text())
        self.assertEqual(self.request("skills/apply", "POST", body=dict(
            action="install", path=source, harness="claude", confirm=True))[0], 401)

    def test_write_auth(self):
        self.seed()
        source = str(self.root / ".agents/skills/shared")
        self.assertEqual(self.request("skills/preview", "POST", body=dict(
            action="sync", path=source, harness="claude"))[0], 200)
        self.assertEqual(self.request("skills/apply", "POST", body=dict(
            action="sync", path=source, harness="claude", confirm=True))[0], 401)
        self.assertEqual(self.request("manage/skills/apply", "POST", body=dict(
            action="disable", id="missing", confirm=True))[0], 401)
        self.assertFalse((self.root / ".claude/skills/shared").exists())
        denied = self.request("skills/apply", "POST", Authorization=self.auth(), body=dict(
            action="sync", path=source, harness="claude"))
        self.assertEqual(denied[0], 400)
        applied = self.request("skills/apply", "POST", Authorization=self.auth(), body=dict(
            action="sync", path=source, harness="claude", confirm=True))
        self.assertEqual(applied[0], 200)
        self.assertTrue((self.root / ".claude/skills/shared/SKILL.md").exists())
        self.assertTrue((self.root / ".agents/skills/shared/SKILL.md").exists())

    def test_remove_shared_keeps_original(self):
        self.seed()
        source = self.root / ".agents/skills/shared"
        original = (source / "SKILL.md").read_text()
        applied = self.request("skills/apply", "POST", Authorization=self.auth(), body=dict(
            action="sync", path=str(source), harness="claude", confirm=True))
        self.assertEqual(applied[0], 200)
        copy = self.root / ".claude/skills/shared"
        self.assertTrue((copy / "SKILL.md").exists())
        listed = self.request("skills")
        copied = next(item for item in listed[1]["skills"]
                      if item["sourcePath"] == str(copy.resolve()))
        self.assertEqual(copied["sharedCopy"], True)
        preview = self.request("skills/preview", "POST", body=dict(
            action="remove", id=copied["id"]))
        self.assertEqual(preview[0], 200)
        self.assertEqual(preview[1]["keptOriginals"], True)
        self.assertEqual(self.request("skills/apply", "POST", body=dict(
            action="remove", id=copied["id"], confirm=True))[0], 401)
        note = copy / "local.txt"
        note.write_text("keep")
        refused = self.request("skills/apply", "POST", Authorization=self.auth(), body=dict(
            action="remove", id=copied["id"], confirm=True))
        self.assertEqual(refused[0], 400)
        self.assertEqual(note.read_text(), "keep")
        note.unlink()
        removed = self.request("skills/apply", "POST", Authorization=self.auth(), body=dict(
            action="remove", id=copied["id"], confirm=True))
        self.assertEqual(removed[0], 200)
        self.assertEqual(removed[1]["keptOriginal"], True)
        self.assertFalse(copy.exists())
        self.assertTrue(source.exists())
        self.assertEqual((source / "SKILL.md").read_text(), original)
        original_item = next(item for item in self.request("skills")[1]["skills"]
                             if item["sourcePath"] == str(source.resolve()))
        refused = self.request("skills/apply", "POST", Authorization=self.auth(), body=dict(
            action="remove", id=original_item["id"], confirm=True))
        self.assertEqual(refused[0], 200)
        self.assertEqual(refused[1]["removed"], False)
        self.assertTrue(source.exists())

    def test_switches_require_official_settings_command(self):
        userdata = self.seed()
        listed = self.request("skills")
        review = next(item for item in listed[1]["skills"]
                      if item["harness"] == "claude" and item["name"] == "review")
        preview = self.request("skills/preview", "POST", body=dict(
            action="disable", id=review["id"]))
        self.assertEqual(preview[0], 200)
        self.assertEqual(preview[1]["targets"][0]["path"], str(userdata / "settings.json"))
        self.assertEqual(self.request("skills/apply", "POST", body=dict(
            action="disable", id=review["id"], confirm=True))[0], 401)
        before = (userdata / "settings.json").read_bytes()
        for action in ("disable", "enable"):
            response = self.request("skills/apply", "POST", Authorization=self.auth(), body=dict(
                action=action, id=review["id"], confirm=True))
            self.assertEqual(response[0], 400)
            self.assertEqual((userdata / "settings.json").read_bytes(), before)


class Evals(CompanionServer):
    def auth(self):
        return "Bearer " + self.server.token

    def sample(self, **extra):
        item = dict(key="model-a", category="code", source="suite", version="1",
                    date="2026-12-20", conditions="same", score=80)
        item.update(extra)
        return item

    def test_import_dedupe_and_unknown_fields(self):
        home_file = self.home / "benchmarks.json"
        home_file.write_text(json.dumps(dict(benchmarks=[
            self.sample(),
            dict(key="model-b", category="code", source="suite", version="1",
                 date="2026-12-20", conditions="same"),
        ])))
        preview = self.request("benchmarks/import-preview", "POST", body=dict(items=[
            self.sample(),
            self.sample(score=81),
        ]))
        self.assertEqual(preview[0], 200)
        self.assertEqual(preview[1]["written"], False)
        self.assertEqual(len(preview[1]["candidates"]), 2)
        self.assertEqual(preview[1]["items"], preview[1]["candidates"])
        self.assertGreaterEqual(len(preview[1]["duplicates"]), 1)
        missing = next(item for item in preview[1]["candidates"] if item["key"] == "model-b")
        self.assertEqual(missing["score"], "unknown")
        self.assertEqual(missing["priceUsd"], "unknown")
        self.assertEqual(missing["version"], "1")
        self.assertEqual(missing["date"], "2026-12-20")
        outside = self.root / "outside.json"
        outside.write_text(json.dumps([self.sample(key="model-c")]))
        denied_path = self.request("benchmarks/import-preview", "POST",
                                   body=dict(path=str(outside)))
        self.assertEqual(denied_path[0], 400)
        self.assertEqual(self.request("benchmarks/import", "POST",
                                      body=dict(confirm=True, items=[self.sample()]))[0], 401)
        imported = self.request("benchmarks/import", "POST", Authorization=self.auth(),
                                body=dict(confirm=True))
        self.assertEqual(imported[0], 200)
        self.assertEqual(len(imported[1]["imported"]), 2)
        self.assertTrue(home_file.exists())
        again = self.request("benchmarks/import-preview", "POST", body=dict(items=[self.sample()]))
        self.assertEqual(again[1]["candidates"], [])
        self.assertTrue(again[1]["duplicates"])
        listed = self.request("benchmarks")
        self.assertEqual(listed[0], 200)
        self.assertEqual(listed[1]["count"], 2)
        unknown = next(item for item in listed[1]["benchmarks"] if item["key"] == "model-b")
        self.assertEqual(unknown["score"], "unknown")
        self.assertEqual(unknown["conditions"], "same")
        managed = self.request("manage/benchmarks?taskType=code")
        self.assertEqual(managed[0], 200)
        self.assertEqual(managed[1]["count"], 2)

    def test_feedback_aggregation_and_correction(self):
        first = self.request("feedback", "POST", Authorization=self.auth(), body=dict(
            confirm=True, task="task-1", taskType="code", key="model-a",
            success=True, rework=False, feedback="looks good", duration=12, usage=3))
        self.assertEqual(first[0], 200)
        second = self.request("feedback", "POST", Authorization=self.auth(), body=dict(
            confirm=True, task="task-1", taskType="code", key="model-a",
            completed=False, rework=True))
        self.assertEqual(second[0], 200)
        listed = self.request("feedback?task=task-1")
        self.assertEqual(listed[0], 200)
        self.assertEqual(listed[1]["count"], 2)
        self.assertEqual(listed[1]["summary"]["completed"], 1)
        self.assertEqual(listed[1]["summary"]["rework"], 1)
        self.assertEqual(listed[1]["summary"]["time"], 12)
        missing = next(item for item in listed[1]["records"] if item["rework"] is True)
        self.assertEqual(missing["feedback"], "unknown")
        self.assertEqual(missing["usage"], "unknown")
        self.assertEqual(missing["duration"], "unknown")
        record_id = missing["id"]
        self.assertEqual(self.request("feedback/correct", "POST", body=dict(
            confirm=True, id=record_id, rework=False, success=True))[0], 401)
        denied = self.request("feedback/correct", "POST", Authorization=self.auth(),
                              body=dict(id=record_id, rework=False, success=True))
        self.assertEqual(denied[0], 400)
        corrected = self.request("feedback/correct", "POST", Authorization=self.auth(),
                                 body=dict(confirm=True, id=record_id, rework=False,
                                           success=True, feedback="fixed after review",
                                           duration=9, usage=2))
        self.assertEqual(corrected[0], 200)
        self.assertEqual(corrected[1]["record"]["rework"], False)
        self.assertEqual(corrected[1]["record"]["success"], True)
        self.assertEqual(corrected[1]["record"]["corrected"], True)
        after = self.request("feedback?task=task-1")
        self.assertEqual(after[1]["summary"]["completed"], 2)
        self.assertEqual(after[1]["summary"]["rework"], 0)
        self.assertEqual(after[1]["summary"]["usage"], 2.5)

    def test_recommendations_record_choice_without_dispatch(self):
        imported = self.request("benchmarks/import", "POST", Authorization=self.auth(), body=dict(
            confirm=True, items=[
                self.sample(key="model-a", score=10, priceUsd=2),
                self.sample(key="model-b", score=90, priceUsd=4),
            ]))
        self.assertEqual(imported[0], 200)
        self.assertEqual(self.request("feedback", "POST", Authorization=self.auth(), body=dict(
            confirm=True, task="task-a", taskType="code", key="model-a",
            success=True, rework=True, duration=20, usage=8))[0], 200)
        self.assertEqual(self.request("feedback", "POST", Authorization=self.auth(), body=dict(
            confirm=True, task="task-b", taskType="code", key="model-b",
            success=True, rework=False, duration=10, usage=4))[0], 200)
        suggested = self.request("recommendations?taskType=code&difficulty=hard")
        self.assertEqual(suggested[0], 200)
        self.assertEqual(suggested[1]["suggested"], "unknown")
        self.assertEqual(suggested[1]["alternatives"], [])
        self.assertEqual(suggested[1]["actualChoice"], "unknown")
        self.assertEqual(suggested[1]["dispatchChanged"], False)
        self.assertEqual(self.request("recommendations", "POST", body=dict(
            confirm=True, taskType="code", actualChoice="model-a"))[0], 401)
        recorded = self.request("recommendations", "POST", Authorization=self.auth(), body=dict(
            confirm=True, taskType="code", difficulty="hard", actualChoice="model-a",
            models=[dict(key=key, model=key, providerInstanceId="test",
                         usage=dict(updatedAt=store.now(), remainingPercent=50))
                    for key in ("model-a", "model-b")]))
        self.assertEqual(recorded[0], 200)
        self.assertEqual(recorded[1]["record"]["suggested"], "model-b")
        self.assertIn("model-a", recorded[1]["alternatives"])
        self.assertIn("benchmark", recorded[1]["reasons"])
        self.assertEqual(recorded[1]["record"]["actualChoice"], "model-a")
        self.assertEqual(recorded[1]["record"]["dispatchChanged"], False)
        again = self.request("recommendations?taskType=code")
        self.assertEqual(again[1]["actualChoice"], "model-a")
        self.assertEqual(again[1]["dispatchChanged"], False)
        compared = {item["model"]: item for item in again[1]["comparison"]}
        self.assertEqual(compared["model-a"]["successRate"], 1)
        self.assertEqual(compared["model-a"]["rework"], 1)
        self.assertEqual(compared["model-a"]["time"], 20)
        self.assertEqual(compared["model-a"]["usage"], 8)
        self.assertEqual(compared["model-b"]["rework"], 0)
        self.assertEqual(compared["model-b"]["time"], 10)
        self.assertEqual(compared["model-b"]["usage"], 4)
        unknown = self.request("feedback", "POST", Authorization=self.auth(), body=dict(
            confirm=True, task="task-c", taskType="code", key="model-a"))
        self.assertEqual(unknown[0], 200)
        after_unknown = self.request("recommendations?taskType=code")
        compared_unknown = {item["model"]: item for item in after_unknown[1]["comparison"]}
        self.assertEqual(compared_unknown["model-a"]["samples"], 2)
        self.assertEqual(compared_unknown["model-a"]["successRate"], 1)

    def test_write_auth(self):
        self.assertEqual(self.request("benchmarks")[0], 200)
        self.assertEqual(self.request("feedback")[0], 200)
        self.assertEqual(self.request("recommendations?taskType=code")[0], 200)
        self.assertEqual(self.request("benchmarks/import-preview", "POST", body={})[0], 200)
        self.assertEqual(self.request("benchmarks/import", "POST",
                                      body=dict(confirm=True))[0], 401)
        self.assertEqual(self.request("feedback", "POST",
                                      body=dict(confirm=True, task="t"))[0], 401)
        self.assertEqual(self.request("feedback/correct", "POST",
                                      body=dict(confirm=True, id="missing"))[0], 401)
        self.assertEqual(self.request("recommendations", "POST",
                                      body=dict(confirm=True, taskType="code"))[0], 401)
        self.assertEqual(self.request("manage/benchmarks/import", "POST",
                                      body=dict(confirm=True))[0], 401)
        unconfirmed = self.request("benchmarks/import", "POST", Authorization=self.auth(),
                                   body=dict(items=[self.sample()]))
        self.assertEqual(unconfirmed[0], 400)
        listed = self.request("benchmarks")
        self.assertEqual(listed[1]["count"], 0)
