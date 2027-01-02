"""P30 selection against isolated P29 data and a fixed clock."""
from copy import deepcopy
import unittest
from unittest.mock import patch

import evals
import recommend
import router


NOW = "2027-01-02T12:00:00Z"


def candidate(key):
    return dict(providerInstanceId="instance-" + key, model=key, canRunChildTask=True,
                constraints=[], capabilities=["code"], optionDescriptors=[
                    dict(id="fast", values=[True, False]), dict(id="effort", values=["high", "low"])])


def model(key, remaining):
    return dict(providerInstanceId="instance-" + key, model=key, key="key-" + key,
                accountKey="account-" + key, load=0,
                usage=dict(updatedAt=NOW, remainingPercent=remaining, stale=False, resetsAt=None))


class Routing(unittest.TestCase):
    def setUp(self):
        self.state = evals.empty_state()
        for context in (patch.object(router.time, "time", return_value=recommend.parse_date(NOW) / 1000),
                        patch.object(evals, "load_state", return_value=self.state),
                        patch.object(evals, "dump_state", side_effect=AssertionError("unexpected write"))):
            context.start()
            self.addCleanup(context.stop)
        self.request = dict(requestId="r", taskType="code", difficulty="normal",
                            candidates=[candidate("a"), candidate("b")])
        self.snapshot = dict(mode="auto", strategy="auto", models=[model("a", 20), model("b", 80)])
        self.a, self.b = self.snapshot["models"]
        self.first, self.second = self.request["candidates"]

    def route(self):
        before = deepcopy((self.request, self.snapshot, self.state))
        response = router.route(self.request, self.snapshot)
        self.assertEqual(before, (self.request, self.snapshot, self.state))
        self.assertEqual(response["requestId"], "r")
        return response

    def test_controls_and_cold_start(self):
        self.snapshot["mode"] = "off"
        self.assertEqual(self.route()["decision"], "off")
        self.snapshot.update(mode="suggest", taskTypes=["review"])
        self.assertEqual(self.route()["decision"], "off")
        self.snapshot["taskTypes"] = ["code"]
        result = self.route()
        self.assertEqual(result["decision"], "suggest")
        self.assertEqual(result["target"]["model"], "b")
        self.assertEqual(result["expiresAt"], "2027-01-02T12:15:00Z")
        self.assertIn("quota", result["reasons"])
        self.assertEqual(result["alternatives"], [dict(providerInstanceId="instance-a", model="a")])

    def test_no_tie_break_by_order_or_brand(self):
        self.a["usage"]["remainingPercent"] = 80
        for _ in range(2):
            result = self.route()
            self.assertEqual(result["decision"], "manual")
            self.assertNotIn("target", result)
            self.request["candidates"].reverse()
        self.b["usage"]["resetsAt"] = "2027-01-02T12:05:00Z"
        self.a["usage"]["resetsAt"] = "2027-01-02T12:10:00Z"
        self.assertEqual(self.route()["expiresAt"], "2027-01-02T12:05:00Z")

    def test_intersection_and_permissions(self):
        self.request["requirements"] = ["code"]
        self.request["candidates"].append(candidate("phantom"))
        self.snapshot["models"].append(model("offline", 100))
        for changes in (dict(canRunChildTask=False), dict(constraints=["disabled"]),
                        dict(capabilities=[]), dict(projectEnabled=False), dict(providerInstanceId="x")):
            for obj in (self.b, self.second):
                with self.subTest(changes=changes), patch.dict(obj, changes):
                    result = self.route()
                    self.assertEqual(result["target"]["model"], "a")
                    self.assertFalse(result["alternatives"])
        self.request["candidates"].append(dict(self.second, canRunChildTask=False))
        self.assertEqual(self.route()["target"]["model"], "a")

    def test_quota_spoof_and_reset(self):
        self.second.update(usage=model("x", 100)["usage"], accountKey="fake", load=0, key="x")
        for changes in (dict(stale=True), dict(updatedAt="2027-01-02T11:45:00Z"),
                        dict(updatedAt="2027-01-02T12:02:00Z"), dict(resetsAt=NOW),
                        dict(remainingPercent=None), dict(remainingPercent=0), dict(needsUsageAccess=True)):
            with self.subTest(changes=changes), patch.dict(self.b["usage"], changes):
                self.assertEqual(self.route()["target"]["model"], "a")
        self.assertEqual(self.route()["target"]["model"], "b")
        self.snapshot["models"] = []
        self.assertEqual(self.route()["decision"], "manual")

    def test_snapshot_lifetime_caps_quota_lifetime(self):
        self.snapshot["savedAt"] = "2027-01-02T11:50:00Z"
        self.assertEqual(self.route()["expiresAt"], "2027-01-02T12:05:00Z")
        self.snapshot["savedAt"] = "2027-01-02T11:45:00Z"
        self.assertEqual(self.route()["decision"], "manual")

    def test_shared_account(self):
        alias = model("alias", 100)
        alias["accountKey"] = self.a["accountKey"]
        self.snapshot["models"].append(alias)
        self.request["candidates"].append(candidate("alias"))
        result = self.route()
        self.assertEqual(result["target"]["model"], "b")
        self.assertEqual(len(result["alternatives"]), 1)
        self.a["usage"]["remainingPercent"] = 0
        result = self.route()
        self.assertEqual(result["alternatives"], [])
        self.assertIn("exhausted", result["reasons"])

    def test_explicit_target_and_options(self):
        target = dict(providerInstanceId="instance-a", model="a", options={"fast": False})
        self.request["explicitTarget"] = target
        self.first["options"] = {"fast": True}
        result = self.route()
        self.assertEqual(result["target"], target)
        self.assertEqual(result["alternatives"], [])
        target["options"] = {}
        self.assertEqual(self.route()["target"]["options"], {})
        for options in ({"fast": 1}, {"effort": "invalid"}, {"bogus": "x"}, None):
            target["options"] = options
            self.assertEqual(self.route()["decision"], "blocked")
        del target["options"]
        self.assertNotIn("options", self.route()["target"])
        self.a["usage"]["remainingPercent"] = 0
        result = self.route()
        self.assertEqual(result["decision"], "blocked")
        self.assertNotIn("target", result)
        self.assertFalse(result["alternatives"])

    def test_option_constraints_cannot_be_widened(self):
        self.second.update(options={"fast": True}, runtimeMode="full-access")
        self.b["optionDescriptors"] = [dict(id="fast", values=[False])]
        self.assertEqual(self.route()["target"]["model"], "a")
        self.second["options"] = {"fast": False}
        self.assertEqual(self.route()["target"], dict(providerInstanceId="instance-b", model="b",
                                                     options={"fast": False}))
        self.second.update(options={"runtimeMode": "full-access"},
                           optionDescriptors=[dict(id="runtimeMode", values=["full-access"])])
        del self.b["optionDescriptors"]
        self.assertEqual(self.route()["target"]["model"], "a")

    def test_strategy_and_comparable_data(self):
        self.state["benchmarks"] = [
            dict(key="key-" + key, category="code", source="suite", version="1",
                 conditions="same", date="2027-01-01", score=score, priceUsd=score)
            for key, score in (("a", 1), ("b", 0))]
        self.b["load"] = 5
        for strategy, winner in (("quality", "a"), ("economy", "b"), ("speed", "a"), ("auto", "b")):
            self.snapshot["strategy"] = strategy
            self.assertEqual(self.route()["target"]["model"], winner)
        self.request["difficulty"] = "hard"
        self.assertEqual(self.route()["target"]["model"], "a")
        self.state["benchmarks"][0]["version"] = "2"
        self.assertEqual(self.route()["target"]["model"], "b")

    def test_history_requires_known_outcomes(self):
        self.snapshot["strategy"] = "quality"
        self.state["feedback"] = [
            dict(key="key-" + key, category="code", success=key == "a", task=str(i))
            for key in ("a", "b") for i in range(3)]
        self.assertEqual(self.route()["target"]["model"], "a")
        self.state["feedback"][0]["success"] = "unknown"
        self.assertEqual(self.route()["target"]["model"], "b")
