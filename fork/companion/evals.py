"""Import benchmarks, aggregate task feedback, and record P20 recommendations."""
import hashlib
import json
import os
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
import threading
import uuid

import recommend
import store

STORE = "evals.json"
MAX_RECORDS = 4000
BENCHMARK_FILES = ("benchmarks.json", "local-benchmarks.json", "evals-import.json")
FEEDBACK_FILES = ("feedback.json", "local-feedback.json")
LOCK = threading.Lock()
UNKNOWN = "unknown"
COLLECTION = "feedback-collection.json"
TASK_TYPES = ("code", "ui", "review", "research", "test", "plan", "other", UNKNOWN)


def store_path():
    return store.HOME / STORE


def unknown(value):
    if value in (None, "", UNKNOWN):
        return UNKNOWN
    return value


def text_field(value):
    if value in (None, ""):
        return UNKNOWN
    if isinstance(value, str):
        body = value.strip()
        return body or UNKNOWN
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return str(value)
    return UNKNOWN


def number_field(value):
    if value in (None, "", UNKNOWN):
        return UNKNOWN
    if isinstance(value, bool):
        return UNKNOWN
    if recommend.finite(value):
        return value
    if isinstance(value, str):
        try:
            parsed = float(value.strip())
        except ValueError:
            return UNKNOWN
        if recommend.finite(parsed):
            return parsed
    return UNKNOWN


def bool_field(value):
    if value in (None, "", UNKNOWN):
        return UNKNOWN
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)) and value in (0, 1):
        return bool(value)
    if isinstance(value, str):
        normalized = value.strip().lower()
        if normalized in ("true", "yes", "pass", "passed", "success", "completed", "complete", "1"):
            return True
        if normalized in ("false", "no", "fail", "failed", "rework", "0"):
            return False
    return UNKNOWN


def now():
    return store.now()


def empty_state():
    return dict(benchmarks=[], feedback=[], recommendations=[])


def load_state(*, strict=False):
    try:
        data = json.loads(store_path().read_text())
    except FileNotFoundError:
        return empty_state()
    except (OSError, ValueError):
        if strict:
            raise
        return empty_state()
    if strict and (not isinstance(data, dict) or any(
            not isinstance(data.get(key), list) or not all(isinstance(row, dict) for row in data[key])
            for key in empty_state())):
        raise ValueError("invalid evaluation store")
    if not isinstance(data, dict):
        return empty_state()
    for row in data.get("feedback") or []:
        if isinstance(row, dict) and row.get("collected") and not row.get("corrected"):
            row["success"] = UNKNOWN
    return dict(
        benchmarks=[item for item in data.get("benchmarks") or [] if isinstance(item, dict)],
        feedback=[item for item in data.get("feedback") or [] if isinstance(item, dict)],
        recommendations=[item for item in data.get("recommendations") or [] if isinstance(item, dict)],
    )


def dump_state(state):
    store.HOME.mkdir(parents=True, exist_ok=True, mode=0o700)
    store.save(store_path(), json.dumps(state, indent=2).encode())


def inside_home(path):
    try:
        resolved = Path(os.path.realpath(os.path.abspath(os.path.expanduser(str(path)))))
        home = Path(os.path.realpath(str(store.HOME)))
    except (OSError, RuntimeError, TypeError):
        return False
    return resolved == home or home in resolved.parents


def read_json(path):
    try:
        target = Path(path)
        if not target.is_file() or target.stat().st_size > 1_000_000:
            return None
        return json.loads(target.read_text())
    except (OSError, ValueError):
        return None


def model_key(item):
    for key in ("key", "modelKey", "model_key", "model"):
        value = text_field(item.get(key) if isinstance(item, dict) else None)
        if value != UNKNOWN:
            return value
    return UNKNOWN


def task_type(item):
    for key in ("taskType", "category", "task_type", "type"):
        value = text_field(item.get(key) if isinstance(item, dict) else None)
        if value != UNKNOWN:
            return value
    return UNKNOWN


def public_benchmark(record):
    return dict(
        id=record.get("id"),
        key=unknown(record.get("key")),
        model=unknown(record.get("model") or record.get("key")),
        category=unknown(record.get("category")),
        taskType=unknown(record.get("taskType") or record.get("category")),
        source=unknown(record.get("source")),
        version=unknown(record.get("version")),
        date=unknown(record.get("date")),
        conditions=unknown(record.get("conditions")),
        score=unknown(record.get("score")),
        priceUsd=unknown(record.get("priceUsd")),
        origin=unknown(record.get("origin")),
        importedAt=unknown(record.get("importedAt")),
    )


def public_feedback(record):
    success = record.get("success")
    completed = record.get("completed")
    if completed in (None, "", UNKNOWN):
        completed = success
    return dict(
        id=record.get("id"),
        task=unknown(record.get("task")),
        taskType=unknown(record.get("taskType") or record.get("category")),
        category=unknown(record.get("category") or record.get("taskType")),
        key=unknown(record.get("key") or record.get("model")),
        model=unknown(record.get("model") or record.get("key")),
        providerInstanceId=unknown(record.get("providerInstanceId")),
        childRunId=unknown(record.get("childRunId")),
        success=unknown(success),
        completed=unknown(completed),
        rework=unknown(record.get("rework")),
        feedback=unknown(record.get("feedback") or record.get("note") or record.get("comment")),
        duration=unknown(record.get("duration") if record.get("duration") not in (None, "") else record.get("time")),
        time=unknown(record.get("time") if record.get("time") not in (None, "") else record.get("duration")),
        usage=unknown(record.get("usage")),
        costUsd=unknown(record.get("costUsd")),
        source=unknown(record.get("source")),
        corrected=bool(record.get("corrected")),
        createdAt=unknown(record.get("createdAt")),
        updatedAt=unknown(record.get("updatedAt")),
    )


def public_recommendation(record):
    return dict(
        id=record.get("id"),
        taskType=unknown(record.get("taskType")),
        task=unknown(record.get("task")),
        childRunId=unknown(record.get("childRunId")),
        requestId=unknown(record.get("requestId")),
        choice=record.get("choice"),
        alternativeTargets=record.get("alternativeTargets", []),
        executedModel=unknown(record.get("executedModel")),
        actualTarget=record.get("actualTarget"),
        suggested=unknown(record.get("suggested")),
        alternatives=record.get("alternatives") if isinstance(record.get("alternatives"), list) else [],
        reasons=record.get("reasons") if isinstance(record.get("reasons"), list) else [],
        actualChoice=unknown(record.get("actualChoice")),
        mode=unknown(record.get("mode")),
        difficulty=unknown(record.get("difficulty")),
        dispatchChanged=False,
        createdAt=unknown(record.get("createdAt")),
    )


def benchmark_fingerprint(record):
    return (
        text_field(record.get("key") or record.get("model")),
        text_field(record.get("category") or record.get("taskType")),
        text_field(record.get("source")),
        text_field(record.get("version")),
        text_field(record.get("date")),
        text_field(record.get("conditions")),
    )


def feedback_fingerprint(record):
    run = text_field(record.get("childRunId"))
    if run != UNKNOWN:
        return ("run", run)
    return (
        text_field(record.get("providerInstanceId")),
        str(record.get("completed")),
        text_field(record.get("task")),
        text_field(record.get("taskType") or record.get("category")),
        text_field(record.get("key") or record.get("model")),
        str(record.get("success")),
        str(record.get("rework")),
        text_field(record.get("feedback")),
        str(record.get("duration") if record.get("duration") not in (None, "") else record.get("time")),
        str(record.get("usage")),
        str(record.get("costUsd")),
    )


def candidate_id(kind, key):
    return hashlib.sha256((kind + ":" + repr(key)).encode()).hexdigest()[:16]


def normalize_benchmark(item, origin):
    if not isinstance(item, dict):
        return None
    key = model_key(item)
    category = task_type(item)
    record = dict(
        key=key,
        model=key,
        category=category,
        taskType=category,
        source=text_field(item.get("source")),
        version=text_field(item.get("version")),
        date=text_field(item.get("date")),
        conditions=text_field(item.get("conditions")),
        score=number_field(item.get("score")),
        priceUsd=number_field(item.get("priceUsd") if item.get("priceUsd") not in (None, "") else item.get("price")),
        origin=origin,
    )
    record["id"] = candidate_id("benchmark", benchmark_fingerprint(record))
    return record


def normalize_feedback(item, origin):
    if not isinstance(item, dict):
        return None
    success = bool_field(item.get("success"))
    instance = text_field(item.get("providerInstanceId") or item.get("instanceId"))
    key = model_key(item)
    model = text_field(item.get("model") or key)
    selected = item.get("actualChoice")
    if isinstance(selected, dict):
        instance = text_field(selected.get("providerInstanceId") or selected.get("instanceId") or instance)
        key = model_key(selected)
        model = text_field(selected.get("model") or key)
    elif text_field(selected) != UNKNOWN:
        key = model = text_field(selected)
    if "executedModel" in item:
        actual = text_field(item["executedModel"])
        if actual != model or actual == UNKNOWN:
            key = actual
        model = actual
    completed = bool_field(item.get("completed") if item.get("completed") not in (None, "") else item.get("success"))
    rework = bool_field(item.get("rework"))
    record = dict(
        task=text_field(item.get("task") or item.get("taskId") or item.get("task_id")),
        taskType=task_type(item),
        category=task_type(item),
        key=key,
        model=model,
        providerInstanceId=instance,
        childRunId=text_field(item.get("childRunId") or item.get("runId")),
        success=success,
        completed=completed,
        rework=rework,
        feedback=text_field(item.get("feedback") or item.get("note") or item.get("comment")),
        duration=number_field(item.get("duration") if item.get("duration") not in (None, "") else item.get("time")),
        time=number_field(item.get("time") if item.get("time") not in (None, "") else item.get("duration")),
        usage=text_field(item.get("usage")) if isinstance(item.get("usage"), str) or item.get("usage") in (None, "")
        else number_field(item.get("usage")),
        costUsd=number_field(item.get("costUsd") if item.get("costUsd") not in (None, "") else item.get("cost")),
        source=text_field(item.get("source") or origin),
        origin=origin,
    )
    record["id"] = candidate_id("feedback", feedback_fingerprint(record))
    return record


def from_mapping(data, origin, kind):
    found = []
    if isinstance(data, list):
        for item in data:
            found.extend(from_mapping(item, origin, kind))
        return found
    if not isinstance(data, dict):
        return found
    keys = ("benchmarks", "items", "records") if kind == "benchmark" else ("feedback", "items", "records")
    nested = None
    for key in keys:
        if isinstance(data.get(key), list):
            nested = data.get(key)
            break
    if nested is not None:
        for item in nested:
            found.extend(from_mapping(item, origin, kind))
        return found
    record = normalize_benchmark(data, origin) if kind == "benchmark" else normalize_feedback(data, origin)
    if record:
        found.append(record)
    return found


def home_files(names):
    found = []
    home = store.HOME
    for name in names:
        path = home / name
        if path.is_file() and inside_home(path):
            found.append(path)
    return found


def authorized_path(path):
    if not path or not isinstance(path, str):
        raise ValueError("import path is required")
    if not inside_home(path):
        raise ValueError("import path is outside Companion home")
    target = Path(os.path.realpath(os.path.abspath(os.path.expanduser(path))))
    if not target.is_file():
        raise ValueError("import path is not readable")
    return target


def collect_benchmarks(items=None, path=None):
    raw = []
    originals = []
    for file in home_files(BENCHMARK_FILES):
        data = read_json(file)
        if data is None:
            continue
        originals.append(str(file))
        raw.extend(from_mapping(data, "file:" + str(file), "benchmark"))
    if path:
        target = authorized_path(path)
        data = read_json(target)
        if data is None:
            raise ValueError("import path is not readable")
        originals.append(str(target))
        raw.extend(from_mapping(data, "file:" + str(target), "benchmark"))
    if items is not None:
        raw.extend(from_mapping(items, "supplied", "benchmark"))
    with LOCK:
        seen = {benchmark_fingerprint(item) for item in load_state()["benchmarks"]}
    preview = []
    duplicates = []
    batch = set()
    for item in raw:
        key = benchmark_fingerprint(item)
        item["id"] = candidate_id("benchmark", key)
        if key in seen or key in batch:
            duplicates.append(public_benchmark(item))
            continue
        batch.add(key)
        preview.append(item)
    listed = [public_benchmark(item) for item in preview]
    return dict(candidates=listed, items=listed,
                duplicates=duplicates, originals=originals, keptOriginals=True, written=False)


def preview_benchmarks(items=None, path=None):
    return collect_benchmarks(items, path)


def import_benchmarks(confirm, items=None, path=None, ids=None):
    if confirm is not True:
        raise ValueError("benchmark import requires confirm")
    report = collect_benchmarks(items, path)
    chosen = report["candidates"]
    if ids:
        wanted = {str(item).strip() for item in ids if str(item).strip()}
        chosen = [item for item in chosen if item.get("id") in wanted]
    stamp = now()
    imported = []
    with LOCK:
        state = load_state()
        seen = {benchmark_fingerprint(item) for item in state["benchmarks"]}
        for item in chosen:
            key = benchmark_fingerprint(item)
            if key in seen:
                continue
            if len(state["benchmarks"]) >= MAX_RECORDS:
                break
            record = dict(item, importedAt=stamp)
            state["benchmarks"].append(record)
            seen.add(key)
            imported.append(public_benchmark(record))
        dump_state(state)
    report.update(imported=imported, written=True, originalsDeleted=False)
    return report


def list_benchmarks(task_type_filter=None):
    wanted = text_field(task_type_filter) if task_type_filter not in (None, "") else None
    with LOCK:
        rows = [public_benchmark(item) for item in load_state()["benchmarks"]]
    if wanted and wanted != UNKNOWN:
        rows = [item for item in rows if item.get("taskType") == wanted or item.get("category") == wanted]
    return dict(ok=True, benchmarks=rows, count=len(rows))


def known_numbers(values):
    found = [item for item in values if recommend.finite(item)]
    return found


def summarize_task(records):
    def positives(field):
        known = [item[field] for item in records if isinstance(item.get(field), bool)]
        return sum(known) if known else UNKNOWN
    times = known_numbers([item.get("time") if item.get("time") != UNKNOWN else item.get("duration")
                           for item in records])
    usage = known_numbers([item.get("usage") for item in records])
    notes = [item.get("feedback") for item in records if item.get("feedback") not in (None, "", UNKNOWN)]
    return dict(
        count=len(records),
        completed=positives("completed"),
        successes=positives("success"),
        rework=positives("rework"),
        time=sum(times) / len(times) if times else UNKNOWN,
        duration=sum(times) / len(times) if times else UNKNOWN,
        usage=sum(usage) / len(usage) if usage else UNKNOWN,
        feedback=notes if notes else UNKNOWN,
    )


def matches_task(record, task):
    if not task:
        return True
    needle = str(task).strip()
    return needle in (
        str(record.get("task") or ""),
        str(record.get("taskType") or ""),
        str(record.get("category") or ""),
        str(record.get("id") or ""),
    )


def list_feedback(task=None):
    with LOCK:
        rows = [public_feedback(item) for item in load_state()["feedback"]]
    filtered = [item for item in rows if matches_task(item, task)]
    grouped = {}
    for item in filtered:
        grouped.setdefault(item.get("task") or UNKNOWN, []).append(item)
    by_task = [dict(task=key, records=value, summary=summarize_task(value))
               for key, value in grouped.items()]
    return dict(ok=True, task=task or None, records=filtered, summary=summarize_task(filtered),
                byTask=by_task, count=len(filtered))


def collection_policy():
    try:
        policy = json.loads((store.HOME / COLLECTION).read_text())
    except FileNotFoundError:
        return dict(enabled=False)
    if (not isinstance(policy, dict) or policy.get("enabled") is not True
            or not isinstance(policy.get("projectId"), str) or not policy["projectId"].strip()
            or policy.get("defaultTaskType") not in TASK_TYPES
            or recommend.parse_date(policy.get("since")) is None):
        raise ValueError("invalid feedback authorization")
    return policy


def configure_collection(body):
    if (not isinstance(body, dict) or body.get("confirm") is not True
            or not isinstance(body.get("enabled"), bool)
            or set(body) - {"confirm", "enabled", "projectId", "defaultTaskType"}):
        raise ValueError("confirm feedback collection explicitly")
    with LOCK:
        path = store.HOME / COLLECTION
        if not body["enabled"]:
            path.unlink(missing_ok=True)
            return dict(enabled=False)
        project = body.get("projectId")
        category = body.get("defaultTaskType", UNKNOWN)
        if not isinstance(project, str) or not project.strip() or category not in TASK_TYPES:
            raise ValueError("a local project id and valid default task type are required")
        previous = collection_policy()
        if previous.get("projectId") == project and previous.get("defaultTaskType") == category:
            return previous
        policy = dict(enabled=True, projectId=project, defaultTaskType=category,
                      since=datetime.now(timezone.utc).isoformat(timespec="milliseconds"))
        store.HOME.mkdir(parents=True, exist_ok=True, mode=0o700)
        store.save(path, json.dumps(policy).encode())
        return policy


# Initial workers share the child's creation timestamp. A later assignment on
# that same thread carries its own delegatedTaskId. Never inspect prompt/result.
_LOCAL_RUNS = """
SELECT s.subagent_id, r.run_id, r.provider_instance_id, r.status,
       json_extract(r.payload_json, '$.startedAt'), r.completed_at,
       (SELECT json_extract(t.payload_json, '$.model')
          FROM orchestration_v2_projection_provider_turns t
         WHERE t.run_attempt_id = json_extract(r.payload_json, '$.activeAttemptId')
           AND t.thread_id = r.thread_id ORDER BY t.ordinal DESC LIMIT 1),
       (SELECT CASE WHEN min(
                  json_extract(t.payload_json, '$.turnTokenUsage.usageStatus') IS 'complete'
                  AND json_extract(t.payload_json, '$.turnTokenUsage.usageScope') IS 'main_agent'
                  AND NOT coalesce(json_extract(t.payload_json, '$.turnTokenUsage.localCommand'), 0)
                  AND json_type(t.payload_json, '$.turnTokenUsage.inputTokens') IS 'integer'
                  AND json_type(t.payload_json, '$.turnTokenUsage.outputTokens') IS 'integer')
               THEN sum(json_extract(t.payload_json, '$.turnTokenUsage.inputTokens') +
                        json_extract(t.payload_json, '$.turnTokenUsage.outputTokens')) END
          FROM orchestration_v2_projection_provider_turns t
         WHERE t.run_attempt_id = json_extract(r.payload_json, '$.activeAttemptId')
           AND t.thread_id = r.thread_id)
  FROM orchestration_v2_projection_subagents s
  JOIN orchestration_v2_projection_threads p ON p.thread_id = s.thread_id
  JOIN orchestration_v2_projection_threads c ON c.thread_id = s.child_thread_id
  JOIN orchestration_v2_projection_runs r ON r.thread_id = c.thread_id
 WHERE p.project_id = :projectId AND c.project_id = :projectId
   AND p.deleted_at IS NULL AND c.deleted_at IS NULL
   AND s.origin = 'app_owned' AND s.status = r.status
   AND r.status IN ('completed', 'failed') AND r.completed_at IS NOT NULL
   AND julianday(r.requested_at) > julianday(:since)
   AND (json_extract(r.payload_json, '$.delegatedTaskId') = s.subagent_id
        OR (r.ordinal = 1 AND s.started_at = c.created_at
            AND json_extract(r.payload_json, '$.delegatedTaskId') IS NULL))
 ORDER BY r.completed_at DESC LIMIT :limit
"""


def collect_feedback():
    with LOCK:
        policy = collection_policy()
        if not policy["enabled"]:
            return 0
        db = Path.home() / ".t3" / "userdata" / "statev2.sqlite"
        with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True, timeout=0.25)) as conn:
            conn.execute("PRAGMA query_only=ON")
            rows = conn.execute(_LOCAL_RUNS, dict(policy, limit=MAX_RECORDS)).fetchall()
        if not rows:
            return 0
        state = load_state(strict=True)
        existing = {row.get("childRunId"): row for row in state["feedback"]}
        decisions = {row.get("childRunId"): row for row in state["recommendations"]}
        changed = 0
        stamp = now()
        for task, run, instance, status, start, end, model, tokens in rows:
            prior = decisions.get(run, {})
            category = task_type(prior)
            if category == UNKNOWN:
                category = policy["defaultTaskType"]
            previous = existing.get(run)
            if previous:
                if not previous.get("collected") or previous.get("corrected"):
                    continue
                updates = {}
                if category != UNKNOWN and (task_type(previous) == UNKNOWN or
                                             (task_type(prior) != UNKNOWN and category != task_type(previous))):
                    updates.update(category=category, taskType=category)
                if previous["model"] == UNKNOWN and text_field(model) != UNKNOWN:
                    updates.update(model=model, key=model)
                if previous["usage"] == UNKNOWN and tokens is not None:
                    updates["usage"] = tokens
                if updates:
                    previous.update(**updates, updatedAt=stamp)
                    changed += 1
                continue
            if len(state["feedback"]) >= MAX_RECORDS:
                break
            begin, finish = recommend.parse_date(start), recommend.parse_date(end)
            duration = None
            if begin is not None and finish is not None and finish >= begin:
                duration = (finish - begin) / 1000
            completed = status == "completed"
            record = normalize_feedback(dict(taskId=task, childRunId=run, providerInstanceId=instance,
                                             executedModel=model, taskType=category, completed=completed,
                                             usage=tokens, duration=duration), "local-run")
            record.update(id=uuid.uuid4().hex, createdAt=stamp, updatedAt=stamp,
                          corrected=False, collected=True)
            existing[run] = record
            state["feedback"].append(record)
            changed += 1
        if changed:
            dump_state(state)
        return changed


def feedback_loop(stop):
    while not stop.is_set():
        try:
            collect_feedback()
        except (OSError, ValueError, sqlite3.Error):
            # An offline host or incompatible projection must not stop Companion.
            pass
        stop.wait(60)


def record_feedback(confirm, payload):
    if confirm is not True:
        raise ValueError("feedback record requires confirm")
    if not isinstance(payload, dict):
        raise ValueError("feedback record requires fields")
    items = payload.get("items") if isinstance(payload.get("items"), list) else [payload]
    stamp = now()
    written = []
    with LOCK:
        state = load_state()
        seen = {feedback_fingerprint(item): item for item in state["feedback"]}
        runs = {row["childRunId"]: row for row in state["recommendations"]
                if row.get("childRunId") not in (None, UNKNOWN)}
        for item in items:
            if not isinstance(item, dict):
                continue
            run = text_field(item.get("childRunId") or item.get("runId"))
            prior = runs.get(run)
            if prior:
                item = dict(item)
                if task_type(item) == UNKNOWN:
                    item["taskType"] = prior["taskType"]
                if not item.get("task") and not item.get("taskId"):
                    item["task"] = prior["task"]
                if "executedModel" not in item and prior.get("executedModel") not in (None, UNKNOWN):
                    item["executedModel"] = prior["executedModel"]
                if model_key(item) == UNKNOWN and "actualChoice" not in item:
                    item["actualChoice"] = prior.get("actualTarget") or prior.get("actualChoice")
            record = normalize_feedback(item, item.get("source") or "manual")
            if not record:
                continue
            key = feedback_fingerprint(record)
            if key in seen:
                # A confirmed assessment can arrive after the execution metadata.
                previous = seen[key]
                if previous.get("collected") and not previous.get("corrected"):
                    updates = {field: record[field] for field in
                               ("success", "rework", "feedback", "costUsd", "taskType", "category")
                               if record[field] != UNKNOWN and previous.get(field) != record[field]}
                    if updates:
                        previous.update(**updates, corrected=True, updatedAt=stamp)
                        written.append(public_feedback(previous))
                continue
            if len(state["feedback"]) >= MAX_RECORDS:
                break
            record.update(id=uuid.uuid4().hex, createdAt=stamp, updatedAt=stamp, corrected=False)
            state["feedback"].append(record)
            seen[key] = record
            written.append(public_feedback(record))
        if written:
            dump_state(state)
    return dict(ok=True, records=written, written=bool(written))


def import_feedback_home(confirm):
    if confirm is not True:
        raise ValueError("feedback import requires confirm")
    items = []
    for file in home_files(FEEDBACK_FILES):
        data = read_json(file)
        if data is None:
            continue
        items.extend(from_mapping(data, "file:" + str(file), "feedback"))
    return record_feedback(True, dict(items=items, source="import"))


CORRECTABLE = (
    "task", "taskType", "category", "key", "model", "success", "completed", "rework",
    "feedback", "duration", "time", "usage", "costUsd", "source",
)


def correct_feedback(confirm, record_id, fields):
    if confirm is not True:
        raise ValueError("feedback correction requires confirm")
    if not record_id or not isinstance(record_id, str):
        raise ValueError("feedback correction requires an id")
    if not isinstance(fields, dict):
        raise ValueError("feedback correction requires fields")
    stamp = now()
    with LOCK:
        state = load_state()
        record = next((item for item in state["feedback"] if item.get("id") == record_id), None)
        if not record:
            raise ValueError("feedback not found")
        before = dict(record)
        updates = {}
        for key in CORRECTABLE:
            if key not in fields:
                continue
            value = fields.get(key)
            if key in ("success", "completed", "rework"):
                updates[key] = bool_field(value)
            elif key in ("duration", "time", "costUsd"):
                updates[key] = number_field(value)
            elif key == "usage":
                updates[key] = text_field(value) if isinstance(value, str) or value in (None, "") else number_field(value)
            else:
                updates[key] = text_field(value)
        if "taskType" in updates and "category" not in updates:
            updates["category"] = updates["taskType"]
        if "category" in updates and "taskType" not in updates:
            updates["taskType"] = updates["category"]
        if "key" in updates and "model" not in updates:
            updates["model"] = updates["key"]
        if "model" in updates and "key" not in updates:
            updates["key"] = updates["model"]
        if "success" in updates and "completed" not in updates and not record.get("collected"):
            updates["completed"] = updates["success"]
        if "time" in updates and "duration" not in updates:
            updates["duration"] = updates["time"]
        if "duration" in updates and "time" not in updates:
            updates["time"] = updates["duration"]
        if not updates:
            raise ValueError("feedback correction requires fields")
        record.update(updates)
        record["corrected"] = True
        record["updatedAt"] = stamp
        history = record.get("corrections") if isinstance(record.get("corrections"), list) else []
        history.append(dict(at=stamp, before={key: before.get(key) for key in updates}, after=updates))
        record["corrections"] = history[-20:]
        dump_state(state)
        return dict(ok=True, record=public_feedback(record), written=True)


def ranking_benchmarks(rows):
    found = []
    for item in rows:
        score = item.get("score")
        price = item.get("priceUsd")
        found.append(dict(
            key=item.get("key"),
            category=item.get("category") or item.get("taskType"),
            source="" if item.get("source") in (None, UNKNOWN) else item.get("source"),
            version="" if item.get("version") in (None, UNKNOWN) else item.get("version"),
            date="" if item.get("date") in (None, UNKNOWN) else item.get("date"),
            conditions="" if item.get("conditions") in (None, UNKNOWN) else item.get("conditions"),
            score=score if recommend.finite(score) else float("nan"),
            **({"priceUsd": price} if recommend.finite(price) else {}),
        ))
    return found


def ranking_feedback(rows, models=None):
    found = []
    for item in rows:
        key = item.get("key") or item.get("model")
        instance = item.get("providerInstanceId")
        if models is not None:
            matches = {model["key"] for model in models
                       if (model["key"] == key or model.get("model") == key)
                       and (instance in (None, UNKNOWN) or instance ==
                            (model.get("providerInstanceId") or model.get("instanceId")))}
            if len(matches) != 1:
                continue
            key = next(iter(matches))
        found.append(dict(
            key=key,
            category=item.get("category") or item.get("taskType"),
            success=item.get("success"),
            rework=item.get("rework"),
            **({"costUsd": item.get("costUsd")} if recommend.finite(item.get("costUsd")) else {}),
        ))
    return found


def catalog(state, supplied=None):
    models = []
    if not isinstance(supplied, (list, tuple)):
        return models
    for item in supplied:
        if not isinstance(item, dict):
            continue
        key = model_key(item)
        if key == UNKNOWN and isinstance(item.get("target"), dict):
            key = model_key(item["target"])
        if key == UNKNOWN:
            continue
        model = {field: item[field] for field in (
            "environmentId", "instanceId", "providerInstanceId", "driverKind", "model", "options",
            "needsUsageAccess", "runtimeModes", "enabled", "available", "allowed", "canRunChildTask",
            "projectEnabled", "disabled", "blocked", "constraints", "exhausted", "unavailable"
        ) if field in item}
        if isinstance(item.get("target"), dict):
            model["target"] = {field: item["target"][field] for field in
                               ("environmentId", "projectId", "providerInstanceId", "driverKind", "model", "options")
                               if field in item["target"]}
            for field in ("providerInstanceId", "model", "options"):
                if field in model["target"]:
                    if field in model and model[field] != model["target"][field]:
                        model["blocked"] = True
                    model.setdefault(field, model["target"][field])
        model.update(key=key, label=text_field(item.get("label") or key),
                     usage=item.get("usage") if isinstance(item.get("usage"), dict) else None,
                     load=item.get("load") if recommend.finite(item.get("load")) else None)
        models.append(model)
    return models


def comparison(task_type_filter, state):
    wanted = text_field(task_type_filter) if task_type_filter not in (None, "") else None
    rows = [public_feedback(item) for item in state["feedback"]]
    if wanted and wanted != UNKNOWN:
        rows = [item for item in rows if item.get("taskType") == wanted or item.get("category") == wanted]
    grouped = {}
    for item in rows:
        grouped.setdefault(item.get("model") or UNKNOWN, []).append(item)
    models = []
    for model, records in grouped.items():
        summary = summarize_task(records)
        known = [item["success"] for item in records if isinstance(item.get("success"), bool)]
        models.append(dict(
            model=model,
            samples=summary["count"],
            successRate=(sum(known) / len(known)) if known else UNKNOWN,
            rework=summary["rework"],
            time=summary["time"],
            usage=summary["usage"],
        ))
    return models


def latest_choice(state, task_type_filter):
    wanted = text_field(task_type_filter) if task_type_filter not in (None, "") else None
    chosen = UNKNOWN
    for item in state["recommendations"]:
        if wanted and wanted != UNKNOWN and item.get("taskType") != wanted:
            continue
        if item.get("actualChoice") not in (None, "", UNKNOWN):
            chosen = item.get("actualChoice")
    return chosen


def recommendations(task_type_filter=None, difficulty="normal", models=None, fixed_key=None,
                    manual_key=None):
    with LOCK:
        state = load_state()
    category = text_field(task_type_filter) if task_type_filter not in (None, "") else UNKNOWN
    catalog_models = catalog(state, models)
    benches = ranking_benchmarks(state["benchmarks"])
    history = ranking_feedback(state["feedback"], catalog_models)
    result = recommend.recommend_project_model(
        catalog_models, category if category != UNKNOWN else "",
        difficulty=difficulty or "normal", fixed_key=fixed_key, manual_key=manual_key,
        benchmarks=benches, feedback=history)
    choice = result.get("choice")
    records = [public_recommendation(item) for item in state["recommendations"]
               if category == UNKNOWN or item.get("taskType") == category]
    return dict(
        ok=True,
        taskType=category,
        suggested=choice.get("key") if choice else UNKNOWN,
        choice=choice,
        alternativeTargets=result.get("alternatives") or [],
        alternatives=[item.get("key") for item in result.get("alternatives") or []],
        reasons=result.get("reasons") or [],
        mode=result.get("mode") or UNKNOWN,
        actualChoice=latest_choice(state, category if category != UNKNOWN else None),
        records=records,
        comparison=comparison(category if category != UNKNOWN else None, state),
        dispatchChanged=False,
    )


def target_snapshot(model):
    if not model:
        return None
    snapshot = {key: model[key] for key in ("key", "environmentId", "projectId", "instanceId",
                                             "providerInstanceId", "driverKind", "model", "options")
                if key in model}
    if isinstance(model.get("target"), dict):
        snapshot["target"] = target_snapshot(model["target"])
    return snapshot


def record_recommendation(confirm, payload):
    if confirm is not True:
        raise ValueError("recommendation record requires confirm")
    if not isinstance(payload, dict):
        raise ValueError("recommendation record requires fields")
    task = text_field(payload.get("taskType") or payload.get("category"))
    computed = recommendations(task if task != UNKNOWN else None,
                               payload.get("difficulty") or "normal",
                               payload.get("models"), payload.get("fixedKey"),
                               payload.get("manualKey") if "manualKey" in payload else None)
    stamp = now()
    selected = payload.get("actualChoice") or payload.get("choice") or payload.get("selected")
    actual = model_key(selected) if isinstance(selected, dict) else text_field(selected)
    run = text_field(payload.get("childRunId") or payload.get("runId"))
    task_id = text_field(payload.get("task") or payload.get("taskId"))
    # Record the decision made before dispatch. Quotas may have changed since then.
    decision = payload.get("routingDecision")
    request_id = UNKNOWN
    if decision is not None:
        if not isinstance(decision, dict) or run == UNKNOWN or task_id == UNKNOWN:
            raise ValueError("routing feedback requires a task and run")
        request_id = text_field(decision.get("requestId"))
        target = decision.get("target")
        alternatives = decision.get("alternatives", [])
        reasons = decision.get("reasons", [])
        if (request_id == UNKNOWN or decision.get("decision") not in ("auto", "suggest")
                or not isinstance(alternatives, list) or not isinstance(reasons, list)
                or not all(isinstance(reason, str) for reason in reasons)
                or not all(isinstance(t, dict) and text_field(t.get("model")) != UNKNOWN
                           and text_field(t.get("providerInstanceId")) != UNKNOWN
                           for t in [target, *alternatives])):
            raise ValueError("invalid routing decision")
        computed.update(choice=target_snapshot(target), suggested=target["model"],
                        alternatives=[t["model"] for t in alternatives],
                        alternativeTargets=[target_snapshot(t) for t in alternatives],
                        reasons=reasons, mode=decision["decision"])
    record = dict(
        requestId=request_id,
        id=uuid.uuid4().hex,
        task=task_id,
        childRunId=run,
        executedModel=text_field(payload.get("executedModel")),
        actualTarget=target_snapshot(selected) if isinstance(selected, dict) else None,
        choice=target_snapshot(computed.get("choice")),
        alternativeTargets=[target_snapshot(item) for item in computed.get("alternativeTargets", [])],
        taskType=task,
        suggested=computed.get("suggested"),
        alternatives=computed.get("alternatives") or [],
        reasons=computed.get("reasons") or [],
        actualChoice=actual,
        mode=computed.get("mode"),
        difficulty=text_field(payload.get("difficulty") or "normal"),
        dispatchChanged=False,
        createdAt=stamp,
    )
    with LOCK:
        state = load_state()
        for existing in state["recommendations"]:
            if run != UNKNOWN:
                duplicate = existing.get("childRunId") == run
            else:
                duplicate = all(existing.get(field) == record[field] for field in record
                                if field not in ("id", "createdAt"))
            if duplicate:
                saved = public_recommendation(existing)
                for field in ("suggested", "choice", "alternatives", "alternativeTargets",
                              "reasons", "mode", "actualChoice"):
                    computed[field] = saved[field]
                computed.update(record=saved, written=False)
                return computed
        if len(state["recommendations"]) >= MAX_RECORDS:
            raise ValueError("recommendation store is full")
        state["recommendations"].append(record)
        dump_state(state)
    computed.update(ok=True, record=public_recommendation(record), written=True,
                    actualChoice=actual, dispatchChanged=False)
    return computed
