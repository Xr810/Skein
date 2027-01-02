"""Exercise the local projection reader against a disposable metadata-only database."""
import json
import sqlite3
import threading
from unittest.mock import patch

import evals
import test_companion


class Collection(test_companion.CompanionServer):
    def setUp(self):
        super().setUp()
        self.path = "manage/feedback/collection"
        self.auth = "Bearer " + self.server.token
        self.grant = dict(enabled=True, projectId="local", confirm=True)
        self.db = self.root / ".t3/userdata/statev2.sqlite"
        self.db.parent.mkdir(parents=True)
        self.conn = sqlite3.connect(self.db)
        self.addCleanup(self.conn.close)
        self.conn.executescript("""
            CREATE TABLE orchestration_v2_projection_threads (
                thread_id TEXT, project_id TEXT, created_at TEXT, deleted_at TEXT);
            CREATE TABLE orchestration_v2_projection_subagents (
                subagent_id TEXT, thread_id TEXT, child_thread_id TEXT, started_at TEXT,
                status TEXT, origin TEXT, payload_json TEXT);
            CREATE TABLE orchestration_v2_projection_runs (
                run_id TEXT, thread_id TEXT, provider_instance_id TEXT, ordinal INTEGER,
                requested_at TEXT, completed_at TEXT, status TEXT, payload_json TEXT);
            CREATE TABLE orchestration_v2_projection_provider_turns (
                thread_id TEXT, run_attempt_id TEXT, ordinal INTEGER, payload_json TEXT);
            INSERT INTO orchestration_v2_projection_threads VALUES ('parent', 'local', 'initial', NULL);
        """)

    def seed(self, run, project="local", status="completed", model="actual", followup=False,
             origin="app_owned", requested="2099-01-01T00:00:00Z", complete=True):
        thread = "child" if followup else run
        if not followup:
            self.conn.execute("INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?,NULL)",
                              (thread, project, requested))
        task = "task-" + run
        self.conn.execute("INSERT INTO orchestration_v2_projection_subagents VALUES (?,?,?,?,?,?,?)",
                          (task, "parent", thread, requested, status, origin,
                           json.dumps(dict(prompt="PRIVATE", result="PRIVATE"))))
        payload = dict(activeAttemptId=run, startedAt=requested, modelSelection=dict(model="requested"))
        if followup:
            payload["delegatedTaskId"] = task
        self.conn.execute("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?,?)",
                          (run, thread, "provider", 2 if followup else 1, requested,
                           "2099-01-01T00:00:12Z", status, json.dumps(payload)))
        for ordinal in (1, 2):
            turn = dict(model="earlier" if ordinal == 1 else model, text="PRIVATE",
                        turnTokenUsage=dict(usageScope="main_agent", inputTokens=5, outputTokens=2,
                                            usageStatus="complete" if complete or ordinal == 2 else "partial"))
            self.conn.execute("INSERT INTO orchestration_v2_projection_provider_turns VALUES (?,?,?,?)",
                              (thread, run, ordinal, json.dumps(turn)))
        self.conn.commit()

    def test_explicit_grant_and_revoke(self):
        with patch.object(evals.sqlite3, "connect", side_effect=AssertionError("unexpected read")):
            self.assertEqual(evals.collect_feedback(), 0)
        self.assertEqual(self.request(self.path, "POST", body=self.grant)[0], 401)
        self.assertEqual(self.request(self.path, "POST", body=dict(self.grant, confirm=False),
                                      Authorization=self.auth)[0], 400)
        self.assertEqual(self.request(self.path, "POST", body=dict(self.grant, since="2000-01-01"),
                                      Authorization=self.auth)[0], 400)
        self.assertEqual(self.request(self.path, "POST", body=self.grant, Authorization=self.auth)[0], 200)
        self.assertTrue(self.request(self.path, Authorization=self.auth)[1]["enabled"])
        self.assertEqual(self.request(self.path, "POST", body=dict(enabled=False, confirm=True),
                                      Authorization=self.auth)[0], 200)
        with patch.object(evals.sqlite3, "connect", side_effect=AssertionError("revoked")):
            self.assertEqual(evals.collect_feedback(), 0)

    def test_metadata_only_reuse_unknown_and_correction(self):
        evals.configure_collection(self.grant)
        self.seed("child")
        self.seed("again", followup=True, status="failed", model=None, complete=False)
        self.seed("old", requested="2000-01-01T00:00:00Z")
        self.seed("remote", project="other")
        self.seed("native", origin="provider_native")
        self.seed("cancelled", status="interrupted")
        self.seed("running", status="running")
        before = self.db.read_bytes()
        self.assertEqual(evals.collect_feedback(), 2)
        self.assertEqual(self.db.read_bytes(), before)
        self.assertNotIn("PRIVATE", evals.store_path().read_text())
        rows = {row["childRunId"]: row for row in evals.list_feedback()["records"]}
        first, second = rows["child"], rows["again"]
        self.assertEqual((first["model"], first["duration"], first["usage"]), ("actual", 12, 14))
        self.assertEqual((first["taskType"], first["rework"]), ("unknown", "unknown"))
        self.assertEqual((second["model"], second["usage"], second["success"]), ("unknown", "unknown", "unknown"))
        self.assertFalse(second["completed"])
        self.assertTrue(first["completed"])
        self.assertEqual(first["success"], "unknown")
        evals.correct_feedback(True, first["id"], dict(success=False, taskType="review"))
        evals.record_recommendation(True, dict(childRunId="child", taskType="code"))
        self.assertEqual(evals.collect_feedback(), 0)
        saved = evals.list_feedback("task-child")["records"][0]
        self.assertTrue(saved["completed"])
        self.assertEqual((saved["success"], saved["taskType"]), (False, "review"))

    def test_loop_and_recommendation_history(self):
        evals.configure_collection(self.grant)
        for i in range(3):
            self.seed(str(i))
        stop = threading.Event()
        with patch.object(stop, "wait", side_effect=lambda _: stop.set()):
            evals.feedback_loop(stop)
        for i in range(3):
            evals.record_recommendation(True, dict(childRunId=str(i), taskType="code"))
        self.assertEqual(evals.collect_feedback(), 3)
        self.assertEqual(evals.collect_feedback(), 0)
        rows = evals.load_state()["feedback"]
        history = evals.ranking_feedback(rows, [dict(key="k", providerInstanceId="provider", model="actual")])
        self.assertEqual([(row["category"], row["key"], row["success"]) for row in history],
                         [("code", "k", "unknown")] * 3)
        for i in range(3):
            self.seed("failure-" + str(i), status="failed", model="other")
            evals.record_recommendation(True, dict(childRunId="failure-" + str(i), taskType="code"))
        self.assertEqual(evals.collect_feedback(), 3)
        models = [dict(key=name, model=name, providerInstanceId="provider",
                       usage=dict(updatedAt=evals.now(), remainingPercent=50))
                  for name in ("other", "actual")]
        result = evals.recommendations("code", models=models)
        self.assertEqual(result["mode"], "manual")
        self.assertTrue(all(row["successRate"] == "unknown" for row in result["comparison"]))
        summary = evals.list_feedback()["summary"]
        self.assertEqual((summary["completed"], summary["successes"]), (3, "unknown"))
        for row in evals.list_feedback()["records"]:
            evals.correct_feedback(True, row["id"], dict(success=row["model"] == "actual"))
        result = evals.recommendations("code", models=models)
        self.assertEqual(result["suggested"], "actual")
        self.assertIn("history", result["reasons"])

    def test_assessment_arrives_after_collection(self):
        evals.configure_collection(dict(self.grant, defaultTaskType="test"))
        self.seed("child")
        self.assertEqual(evals.collect_feedback(), 1)
        self.assertEqual(evals.list_feedback()["records"][0]["taskType"], "test")
        assessment = dict(childRunId="child", success=False, rework=True)
        self.assertTrue(evals.record_feedback(True, assessment)["written"])
        self.assertFalse(evals.record_feedback(True, assessment)["written"])
        self.assertEqual(evals.collect_feedback(), 0)
        row, = evals.list_feedback()["records"]
        self.assertEqual((row["success"], row["rework"], row["model"]), (False, True, "actual"))

    def test_legacy_execution_flags_are_not_acceptance(self):
        evals.configure_collection(self.grant)
        self.seed("old-format")
        evals.collect_feedback()
        state = evals.load_state()
        row, = state["feedback"]
        row["success"] = True
        evals.dump_state(state)
        self.assertEqual(evals.list_feedback()["summary"]["successes"], "unknown")
        evals.correct_feedback(True, row["id"], dict(success=False))
        self.assertEqual(evals.collect_feedback(), 0)
        saved, = evals.list_feedback()["records"]
        self.assertEqual((saved["completed"], saved["success"]), (True, False))

    def test_missing_database_and_corrupt_store(self):
        evals.configure_collection(self.grant)
        self.seed("child")
        evals.store_path().write_text("broken")
        with self.assertRaises(ValueError):
            evals.collect_feedback()
        self.assertEqual(evals.store_path().read_text(), "broken")
        self.conn.close()
        self.db.unlink()
        with self.assertRaises(sqlite3.OperationalError):
            evals.collect_feedback()
        self.assertFalse(self.db.exists())
