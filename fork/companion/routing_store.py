"""Project routing snapshots and the local desktop pairing challenge."""
import hashlib
import hmac
import json
import os
from pathlib import Path
import secrets
import threading
import time

import recommend
import store

MAX_AGE = 900
PAIR_TTL = 120
PAIR_LOCK = threading.Lock()


def issue_code(home):
    code = secrets.token_urlsafe(12)
    challenge = dict(digest=hashlib.sha256(code.encode()).hexdigest(), expires=time.time() + PAIR_TTL)
    home.mkdir(mode=0o700, parents=True, exist_ok=True)
    store.save(home / "pair.json", json.dumps(challenge).encode())
    return code


def consume_code(home, code):
    if not isinstance(code, str) or not code:
        return False
    path = home / "pair.json"
    with PAIR_LOCK:
        try:
            challenge = json.loads(path.read_text())
            if not 0 < challenge["expires"] - time.time() <= PAIR_TTL:
                return False
            if not hmac.compare_digest(challenge["digest"], hashlib.sha256(code.encode()).hexdigest()):
                return False
            path.unlink()
            return True
        except (OSError, ValueError, TypeError, KeyError):
            return False


def string(value):
    return isinstance(value, str) and bool(value.strip()) and value.strip() == value


def scope(data):
    environment, project, cwd = (data.get(field) for field in ("environment", "project", "cwd"))
    if not all(map(string, (environment, project, cwd))) or not os.path.isabs(cwd):
        raise ValueError("routing requires environment, project and absolute cwd")
    return dict(environment=environment, project=project, cwd=store.normalize_cwd(cwd))


def snapshot_path(home, identity):
    key = hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()
    return home / "routing" / (key + ".json")


def model_row(row):
    if not isinstance(row, dict) or not all(string(row.get(k)) for k in ("key", "providerInstanceId", "model")):
        raise ValueError("invalid model identity")
    if set(row) - {"key", "providerInstanceId", "model", "load", "accountKey", "usage"}:
        raise ValueError("unexpected model fields")
    load, account, usage = row.get("load"), row.get("accountKey"), row.get("usage")
    if load is not None and (not recommend.finite(load) or load < 0):
        raise ValueError("invalid load")
    if account is not None and not string(account):
        raise ValueError("invalid account key")
    if usage is not None:
        if not isinstance(usage, dict):
            raise ValueError("invalid usage")
        if set(usage) - {"updatedAt", "remainingPercent", "resetsAt", "stale"}:
            raise ValueError("unexpected usage fields")
        remaining = usage.get("remainingPercent")
        if remaining is not None and (not recommend.finite(remaining) or not 0 <= remaining <= 100):
            raise ValueError("invalid remaining percentage")
        if not isinstance(usage.get("stale"), bool):
            raise ValueError("invalid stale flag")
        for field in ("updatedAt", "resetsAt"):
            if usage.get(field) is not None and recommend.parse_date(usage[field]) is None:
                raise ValueError("invalid usage timestamp")
        usage = {field: usage.get(field) for field in ("updatedAt", "remainingPercent", "resetsAt", "stale")}
    return dict(key=row["key"], providerInstanceId=row["providerInstanceId"], model=row["model"],
                accountKey=account, load=load, usage=usage)


def snapshot(data):
    mode, strategy = data.get("mode"), data.get("strategy")
    tasks, models = data.get("taskTypes"), data.get("models")
    if mode not in ("suggest", "auto") or strategy not in ("auto", "quality", "economy", "speed"):
        raise ValueError("invalid routing mode or strategy")
    if not isinstance(tasks, list) or not all(map(string, tasks)) or not isinstance(models, list):
        raise ValueError("invalid task types or models")
    return dict(scope(data), mode=mode, strategy=strategy, taskTypes=tasks,
                models=[model_row(item) for item in models], savedAt=data.get("savedAt"))


def write_snapshot(home, data):
    path = snapshot_path(home, scope(data))
    if data.get("mode") == "off":
        path.unlink(missing_ok=True)
        return dict(ok=True, mode="off")
    record = snapshot(data)
    record["savedAt"] = store.now()
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    store.save(path, json.dumps(record, allow_nan=False).encode())
    return dict(ok=True, mode=record["mode"], savedAt=record["savedAt"])


def route_worker(home, request):
    def manual(reason):
        return dict(decision="manual", reasons=[reason], alternatives=[],
                    requestId=request.get("requestId"))

    try:
        identity = scope({key: os.environ.get("SKEIN_COMPANION_" + key.upper())
                          for key in ("environment", "project", "cwd")})
        if not Path(identity["cwd"]).is_dir():
            return manual("missingScope")
    except (ValueError, OSError):
        return manual("missingScope")
    if not {"requestId", "taskType", "difficulty", "candidates"} <= set(request):
        return manual("invalidRequest")
    if set(request) - {"requestId", "taskType", "difficulty", "requirements", "explicitTarget", "candidates"}:
        return manual("invalidRequest")
    try:
        data = json.loads(snapshot_path(home, identity).read_text())
        if not isinstance(data, dict) or scope(data) != identity:
            return manual("invalidSnapshot")
        record = snapshot(data)
        saved = recommend.parse_date(record["savedAt"])
        if saved is None or not 0 <= time.time() - saved / 1000 < MAX_AGE:
            return manual("staleSnapshot")
    except (ValueError, OSError, TypeError):
        return manual("missingSnapshot")
    import router
    return router.route(request, record)
