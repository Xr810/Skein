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

    def patch(self, obj, key, value):
        context = patch.object(obj, key, value)
        self.addCleanup(context.stop)
        return context.start()


class Lifecycle(TemporaryHome):
    def test_reconcile(self):
        spawned = Mock(side_effect=lambda *a, **kw: Mock(**{
            "stdout.readline.return_value": b"ready\n", "poll.return_value": None}))
        self.patch(subprocess, "Popen", spawned)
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
        (root / "project").touch()
        with patch("sys.argv", ["install.py", "uninstall"]):
            install.main()
        self.assertFalse(plist.exists())
        self.assertEqual(list(root.iterdir()), [root / "project"])


class HTTP(TemporaryHome):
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
                             None if response.status == 403 else allowed_origin)
            return response.status, json.loads(response.read() or b"null")
        finally:
            conn.close()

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
        for origin in ("http://localhost:5173", "http://127.0.0.1:3000", "t3code://app"):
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

    def test_manage_read_without_token(self):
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
        thread = threading.Thread(target=self.server.serve_forever)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(self.server.shutdown)
        env = os.environ.copy()
        env["HOME"] = str(self.root)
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
        self.assertEqual(names, ["companion_status", "companion_search", "companion_write"])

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
        self.assertEqual(missed["result"]["structuredContent"]["results"], [])
        refused = self.rpc("tools/call", dict(name="companion_search", arguments=dict(
            query="known", project="alpha", cwd=str(self.root / "other"))), 5)
        self.assertEqual(refused["result"]["isError"], True)
        spoofed = self.rpc("tools/call", dict(name="companion_search", arguments=dict(
            query="known", project="alpha", cwd=str(self.root / "other"),
            callerProject="alpha", callerCwd=str(self.root / "other"))), 7)
        self.assertEqual(spoofed["result"]["isError"], True)
        (self.home / "token").unlink()
        denied = self.rpc("tools/call", dict(name="companion_write", arguments=dict(
            text="nope", project="alpha", cwd=cwd)), 6)
        self.assertEqual(denied["result"]["isError"], True)
        self.assertIn("write permission", denied["result"]["structuredContent"]["error"])
