"""P29 recommendation tests with an isolated store and a fixed clock."""
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import evals
import recommend
import store


NOW = "2027-01-02T12:00:00Z"


def candidate(key, **fields):
    item = dict(key=key, model="model-" + key, providerInstanceId="instance-" + key,
                options={"effort": "high", "fast": False}, canRunChildTask=True,
                usage=dict(updatedAt=NOW, remainingPercent=50, account="private"))
    item.update(fields)
    return item


class Recommendations(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        for context in (patch.object(store, "HOME", Path(folder.name)),
                        patch.object(recommend.time, "time", return_value=recommend.parse_date(NOW) / 1000)):
            context.start()
            self.addCleanup(context.stop)

    def benchmarks(self):
        evals.import_benchmarks(True, items=[
            dict(key=key, category="code", score=score, source="suite", version="1",
                 conditions="same", date="2027-01-01")
            for key, score in (("a", 0), ("b", 1), ("old", 99))
        ])

    def test_numeric_boundaries(self):
        for value in (0, 1, 0.0, 1.0):
            self.assertTrue(recommend.finite(value))
            self.assertEqual(evals.number_field(value), value)
        for value in (False, True, float("inf"), float("-inf"), float("nan")):
            self.assertFalse(recommend.finite(value))
            self.assertEqual(evals.number_field(value), "unknown")
        self.assertEqual(evals.number_field("inf"), "unknown")

    def test_only_current_candidates_preserve_targets(self):
        self.benchmarks()
        a, b = candidate("a"), candidate("b")
        result = evals.recommendations("code", models=[a, b, a])
        self.assertEqual(result["suggested"], "b")
        self.assertEqual(result["choice"]["options"], b["options"])
        self.assertEqual(result["choice"]["providerInstanceId"], b["providerInstanceId"])
        self.assertEqual(result["alternatives"], ["a"])
        self.assertEqual(result["alternativeTargets"][0]["model"], a["model"])
        self.assertFalse(result["dispatchChanged"])
        for models in (None, [], [a], [a, b, dict(b, canRunChildTask=False)]):
            result = evals.recommendations("code", models=models, fixed_key="a")
            self.assertEqual(result["mode"], "manual")
            self.assertIsNone(result["choice"])
            self.assertNotIn("old", result["alternatives"])

    def test_denials_apply_to_manual_and_alternatives(self):
        for fields in (dict(canRunChildTask=False), dict(enabled=False), dict(projectEnabled=False),
                       dict(constraints=["no access"]), dict(disabled=True), dict(usage=None)):
            result = evals.recommendations("code", models=[candidate("a"), candidate("b", **fields)],
                                           manual_key="b")
            self.assertIsNone(result["choice"])
            self.assertEqual(result["alternatives"], ["a"])
        self.assertEqual(evals.recommendations("code", models=[candidate("a")],
                                               manual_key="a")["suggested"], "a")

    def test_quota_requires_fresh_evidence_after_reset(self):
        for fields in (dict(stale=True), dict(updatedAt=None), dict(updatedAt="2027-01-02T11:45:00Z"),
                       dict(updatedAt="2027-01-02T12:02:00Z"), dict(resetsAt=NOW),
                       dict(resetsAt="broken"), dict(remainingPercent=0), dict(remainingPercent=101),
                       dict(unavailable=True), dict(needsUsageAccess=True)):
            item = candidate("a")
            item["usage"].update(fields)
            self.assertEqual(recommend.eligible_models([item], set()), [], fields)
        item = candidate("a")
        item["usage"].update(remainingPercent=1, resetsAt="2027-01-02T17:00:00Z")
        self.assertEqual(recommend.eligible_models([item], set()), [item])

    def test_missing_outcomes_are_not_failures(self):
        evals.record_feedback(True, dict(items=[
            dict(task="one", key="a", taskType="code", success=True),
            dict(task="two", key="a", taskType="code", completed=False),
            dict(task="three", key="a", taskType="code", duration=0),
        ]))
        result = evals.recommendations("code", models=[candidate("a"), candidate("b")])
        self.assertEqual(result["comparison"][0]["successRate"], 1)
        self.assertEqual(result["comparison"][0]["rework"], "unknown")
        summary = recommend.summarize_feedback(evals.ranking_feedback(evals.load_state()["feedback"]))
        self.assertEqual(summary["count"], 1)
        self.assertEqual(summary["rework_count"], 0)

    def test_nested_target_and_legacy_replay(self):
        target = dict(providerInstanceId="i", model="m", options={})
        model = dict(key="opaque", target=target, usage=dict(updatedAt=NOW, remainingPercent=75))
        payload = dict(taskId="one", taskType="code", models=[model], manualKey="opaque")
        result = evals.record_recommendation(True, payload)
        self.assertEqual(result["record"]["choice"]["target"], target)
        self.assertFalse(evals.record_recommendation(True, payload)["written"])
        model["model"] = "conflicting"
        self.assertIsNone(evals.recommendations("code", models=[model], manual_key="opaque")["choice"])

    def test_run_replay_and_executed_model(self):
        self.benchmarks()
        a, b = candidate("a"), candidate("b", providerInstanceId="instance-a")
        payload = dict(taskId="job", taskType="code", childRunId="r1", models=[a, b],
                       actualChoice=b, executedModel="model-a")
        record = evals.record_recommendation(True, payload)["record"]
        self.assertEqual(record["choice"]["options"], b["options"])
        self.assertNotIn("usage", record["choice"])
        self.assertEqual(record["actualChoice"], "b")
        self.assertEqual(record["executedModel"], "model-a")
        self.assertFalse(evals.record_recommendation(True, payload)["written"])
        row = evals.record_feedback(True, dict(childRunId="r1", success=True))["records"][0]
        self.assertEqual((row["task"], row["model"]), ("job", "model-a"))
        evals.correct_feedback(True, row["id"], dict(success=False))
        self.assertFalse(evals.record_feedback(True, dict(childRunId="r1", success=True))["written"])
        state = evals.load_state()
        self.assertEqual(len(state["recommendations"]), 1)
        history = evals.ranking_feedback(state["feedback"], [a, b])
        self.assertEqual(history[0]["key"], "a")
        self.assertFalse(history[0]["success"])
        self.assertEqual(evals.normalize_feedback(dict(model="b", executedModel=None), "test")["key"],
                         "unknown")

    def test_route_receipt_keeps_original_decision_after_quota_changes(self):
        chosen = dict(providerInstanceId="i", model="chosen", options={"effort": "high"})
        routed = dict(decision="auto", requestId="stable", target=chosen, reasons=["quota"])
        payload = dict(taskId="job", taskType="code", childRunId="run", routingDecision=routed,
                       actualChoice=chosen, executedModel="different")
        record = evals.record_recommendation(True, payload)["record"]
        self.assertEqual((record["requestId"], record["suggested"]), ("stable", "chosen"))
        self.assertEqual(record["choice"]["options"], chosen["options"])
        self.assertFalse(evals.record_recommendation(True, payload)["written"])
        result = evals.record_feedback(True, dict(childRunId="run", success=True))
        self.assertEqual(result["records"][0]["model"], "different")


if __name__ == "__main__":
    unittest.main()
