"""Isolated P30 HTTP, CLI and read-only MCP integration."""
import http.client
import io
import json
import os
import stat
import subprocess
import sys
import unittest
from unittest.mock import patch

import companion
import install
import mcp
import routing_store
import store
import test_companion


class Gateway(test_companion.CompanionServer):
    def setUp(self):
        super().setUp()
        self.scope = dict(environment="local", project="alpha", cwd=str(self.root))
        self.binding = {"SKEIN_COMPANION_" + key.upper(): value for key, value in self.scope.items()}
        self.target = dict(providerInstanceId="provider", model="model")
        self.request_body = dict(requestId="task-1", taskType="code", difficulty="normal",
                                 candidates=[dict(self.target, canRunChildTask=True, constraints=[])])
        model = dict(self.target, key="key", accountKey="shared", load=0,
                     usage=dict(remainingPercent=75, updatedAt=store.now(), stale=False, resetsAt=None))
        self.snapshot = dict(self.scope, mode="suggest", strategy="auto", taskTypes=["code"], models=[model])
        self.auth = "Bearer " + self.server.token

    def fetch(self, path, body=None, method="POST", **headers):
        conn = http.client.HTTPConnection(companion.HOST, self.port, timeout=3)
        try:
            conn.request(method, "/v1/" + path, json.dumps(body) if body is not None else None, headers)
            response = conn.getresponse()
            return response.status, response.getheader("Access-Control-Allow-Origin"), json.loads(response.read() or b"null")
        finally:
            conn.close()

    def test_pair_once_and_cors(self):
        with patch("sys.argv", ["install.py", "pair"]), patch("sys.stdout", new_callable=io.StringIO) as output:
            mask = os.umask(0o077)
            try:
                install.main()
            finally:
                os.umask(mask)
        body = {"code": output.getvalue().strip()}
        path = self.home / "pair.json"
        self.assertNotIn(body["code"], path.read_text())
        self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
        self.assertEqual(self.fetch("pair", method="OPTIONS")[:2], (204, "t3code://app"))
        self.assertEqual(self.fetch("pair", body, Origin="https://example.org")[:2], (403, None))
        self.assertEqual(self.fetch("pair", {"code": "wrong"})[0], 401)
        status, origin, payload = self.fetch("pair", body)
        self.assertEqual((status, origin), (200, "t3code://app"))
        self.assertEqual(self.fetch("pair", body)[0], 401)
        auth = "Bearer " + payload["token"]
        self.assertEqual(self.fetch("status", method="GET", Authorization=auth)[:2], (200, "t3code://app"))
        self.assertEqual(self.fetch("session", Authorization=auth)[2], payload)
        self.assertEqual(self.fetch("routing/snapshot", self.snapshot, Authorization=auth)[0], 200)
        self.assertEqual(self.fetch("status", method="GET", **{"User-Agent": "Electron"})[:2],
                         (401, "t3code://app"))
        with patch.object(routing_store.time, "time", return_value=1000):
            code = routing_store.issue_code(self.home)
        self.assertEqual(self.fetch("pair", dict(code=code))[0], 401)

    def route(self, request=None, binding=None):
        with patch.dict(os.environ, self.binding if binding is None else binding, clear=True):
            return mcp.call_tool("companion_route_worker", request or self.request_body)["structuredContent"]

    def test_stdio_routes_without_http_or_write_permission(self):
        routing_store.write_snapshot(self.home, self.snapshot)
        call = dict(jsonrpc="2.0", id=1, method="tools/call", params=dict(
            name="companion_route_worker", arguments=self.request_body))
        response = subprocess.run(
            [sys.executable, "-B", mcp.__file__], cwd=self.root,
            env=dict(self.binding, HOME=str(self.root), SKEIN_COMPANION_URL="invalid"),
            input=json.dumps(call) + "\n", text=True, capture_output=True, check=True, timeout=5)
        result = json.loads(response.stdout)["result"]["structuredContent"]
        self.assertEqual(result["decision"], "suggest")
        self.assertEqual(result["target"], self.target)

    def test_snapshot_isolation_expiry_and_disable(self):
        self.assertIn("companion_route_worker", [item["name"] for item in mcp.available_tools()
                                                if item["annotations"]["readOnlyHint"]])
        path = "routing/snapshot"
        for auth in ("", "Bearer " + self.server.read_token):
            self.assertEqual(self.fetch(path, self.snapshot, Authorization=auth)[0], 401)
        self.assertEqual(self.fetch(path, self.snapshot, Authorization=self.auth)[0], 200)
        files = list((self.home / "routing").iterdir())
        self.assertEqual(len(files), 1)
        original = files[0].read_bytes()
        for field in self.binding:
            partial = dict(self.binding)
            del partial[field]
            self.assertEqual(self.route(binding=partial)["decision"], "manual")
            other = dict(self.binding)
            other[field] = str(self.home)
            self.assertEqual(self.route(binding=other)["decision"], "manual")
        self.assertEqual(self.route(dict(self.request_body, project="beta"))["decision"], "manual")
        result = self.route()
        self.assertEqual(result["decision"], "suggest")
        self.assertEqual(result["target"], self.target)
        self.assertEqual(files[0].read_bytes(), original)
        with patch.object(routing_store.time, "time", return_value=routing_store.time.time() + 901):
            self.assertEqual(self.route()["decision"], "manual")
        invalid = dict(self.snapshot, strategy="other")
        self.assertEqual(self.fetch(path, invalid, Authorization=self.auth)[0], 400)
        self.assertEqual(files[0].read_bytes(), original)
        other = dict(self.snapshot, project="beta")
        self.assertEqual(self.fetch(path, other, Authorization=self.auth)[0], 200)
        self.assertEqual(self.fetch(path, dict(self.scope, mode="off"), Authorization=self.auth)[0], 200)
        self.assertEqual(self.route()["decision"], "manual")
        self.assertEqual(len(list(files[0].parent.iterdir())), 1)
        self.assertFalse(files[0].exists())


if __name__ == "__main__":
    unittest.main()
