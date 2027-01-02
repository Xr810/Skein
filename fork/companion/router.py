"""Read-only Worker selection. T3 owns dispatch and final permission checks."""
from datetime import datetime, timezone
import time

import evals
import recommend


def _text(value):
    return isinstance(value, str) and bool(value) and value == value.strip()


def _strings(values):
    return isinstance(values, list) and all(_text(v) for v in values)


def _identity(item):
    if isinstance(item, dict):
        pair = item.get("providerInstanceId"), item.get("model")
        if all(_text(v) for v in pair):
            return pair
    return None


def _index(items):
    indexed = {}
    for item in items if isinstance(items, list) else []:
        pair = _identity(item)
        if pair:
            # A duplicate cannot override a denial or change options by list order.
            indexed[pair] = item if indexed.get(pair, item) == item else None
    return indexed


def _allowed(item, required):
    return (item.get("constraints", []) == []
            and all(item.get(flag, True) is True for flag in
                    ("enabled", "projectEnabled", "available", "allowed", "canRunChildTask"))
            and not any(item.get(flag) for flag in
                        ("disabled", "blocked", "unavailable", "needsUsageAccess", "exhausted"))
            and _strings(item.get("capabilities", []))
            and required.issubset(item.get("capabilities", [])))


def _valid(options, descriptors):
    if not isinstance(options, dict) or not isinstance(descriptors, list):
        return False
    choices = {}
    for descriptor in descriptors:
        if not isinstance(descriptor, dict):
            return False
        key, values = descriptor.get("id"), descriptor.get("values")
        if not _text(key) or key in choices or not isinstance(values, list):
            return False
        choices[key] = values
    for key, value in options.items():
        if not _text(key) or not isinstance(value, (bool, str)):
            return False
        if key.lower().replace("-", "").replace("_", "") in (
                "runtimemode", "interactionmode", "permissionmode", "approvalpolicy", "sandboxmode"):
            return False
        if not any(type(value) is type(v) and value == v for v in choices.get(key, [])):
            return False
    return True


def _pools(models, now):
    pools = {}
    for model in models:
        if not model or not _text(model.get("accountKey")):
            continue
        remaining = recommend.remaining_percent(model, now)
        if remaining is None:
            continue
        usage = model["usage"]
        checked = recommend.parse_date(usage.get("updatedAt") or usage.get("checkedAt"))
        reset = recommend.parse_date(usage.get("resetsAt"))
        expires = min(checked + 900_000, reset or float("inf"))
        # Aliases cannot multiply shared capacity or bypass an exhausted window.
        pool = pools.setdefault(model["accountKey"], dict(quota=remaining, expires=expires,
                                                         reset=reset, load=None))
        pool["quota"] = min(remaining, pool["quota"])
        pool["expires"] = min(expires, pool["expires"])
        if reset != pool["reset"]:
            pool["reset"] = None
        load = model.get("load")
        if recommend.finite(load) and load >= 0:
            pool["load"] = max(pool["load"] or 0, load)
    return pools


def _evidence(rows, category, now):
    with evals.LOCK:
        state = evals.load_state()
    models = [row["model"] for row in rows]
    keys = {model["key"] for model in models}
    groups = {}
    for entry in evals.ranking_benchmarks(state["benchmarks"]):
        group = entry["source"], entry["version"], entry["conditions"]
        date = recommend.parse_date(entry["date"])
        key = entry["key"]
        if key not in keys:
            matches = [model["key"] for model in models if model.get("model") == key]
            if len(matches) == 1:
                key = matches[0]
        if (entry["category"] != category or not all(_text(v) for v in group)
                or date is None or date > now or not recommend.finite(entry["score"])
                or key not in keys):
            continue
        suite = groups.setdefault(group, {})
        if key not in suite or date > suite[key][0]:
            suite[key] = date, entry
    suites = [suite for suite in groups.values() if suite.keys() == keys]
    feedback = {key: [] for key in keys}
    for item in evals.ranking_feedback(state["feedback"], models):
        if item["category"] == category:
            feedback[item["key"]].append(item)
    for row in rows:
        key = row["model"]["key"]
        # Compare ranks within each common suite rather than mixing score scales.
        if suites:
            row["benchmark"] = sum(entry["score"] < suite[key][1]["score"]
                                   for suite in suites for _, entry in suite.values())
            prices = [(suite[key][0], suite[key][1].get("priceUsd")) for suite in suites]
            latest = max(date for date, _ in prices)
            values = {cost for date, cost in prices if date == latest}
            if len(values) == 1:
                cost = values.pop()
                if recommend.finite(cost) and cost >= 0:
                    row["price"] = -cost
        history = recommend.summarize_feedback(feedback[key])
        if history["count"] >= 3:
            row["history"] = history["successes"] / history["count"]
        if history["rework_count"] >= 3:
            row["rework"] = -history["rework"] / history["rework_count"]


def _select(rows, strategy, difficulty):
    if strategy == "auto":
        strategy = {"hard": "quality", "easy": "economy"}.get(difficulty, "auto")
    quality = ("benchmark", "history", "rework")
    order = {
        "quality": (*quality, "quota", "load", "price"),
        "economy": ("price", "quota", *quality, "load"),
        "speed": ("load", "quota", *quality, "price"),
        "auto": ("quota", *quality, "load", "price"),
    }[strategy]
    reasons = []
    for metric in (*order, "reset"):
        if len(rows) == 1:
            break
        if any(row.get(metric) is None for row in rows):
            continue
        best = max(row[metric] for row in rows)
        winners = [row for row in rows if row[metric] == best]
        if len(winners) < len(rows):
            reasons.append(metric)
        rows = winners
    return (rows[0] if len(rows) == 1 else None), reasons


def route(request, snapshot):
    request = request if isinstance(request, dict) else {}
    snapshot = snapshot if isinstance(snapshot, dict) else {}
    request_id = request.get("requestId")

    def result(decision, *reasons, **fields):
        return dict(requestId=request_id if _text(request_id) else None,
                    decision=decision, reasons=list(reasons), alternatives=[], **fields)

    mode = snapshot.get("mode", "off")
    strategy = snapshot.get("strategy", "auto")
    category = request.get("taskType")
    if mode not in ("auto", "suggest"):
        return result("off", "disabled")
    if "taskTypes" in snapshot and (not _strings(snapshot["taskTypes"])
                                    or category not in snapshot["taskTypes"]):
        return result("off", "taskTypeDisabled")
    requirements = request.get("requirements", [])
    difficulty = request.get("difficulty", "normal")
    if (not _text(request_id) or not _text(category) or not _strings(requirements)
            or difficulty not in ("easy", "normal", "hard")
            or strategy not in ("auto", "quality", "speed", "economy")):
        return result("blocked", "invalidRequest")
    explicit = request.get("explicitTarget")
    if "explicitTarget" in request and not _identity(explicit):
        return result("blocked", "invalidExplicitTarget")

    now = time.time() * 1000
    saved = recommend.parse_date(snapshot.get("savedAt"))
    if "savedAt" in snapshot and (saved is None or not 0 <= now - saved < 900_000):
        return result("blocked" if explicit else "manual", "staleSnapshot")
    models = _index(snapshot.get("models"))
    pools = _pools(models.values(), now)
    rows = []
    excluded = set()
    for pair, candidate in _index(request.get("candidates")).items():
        if explicit and pair != _identity(explicit):
            continue
        model = models.get(pair)
        if not model or not _text(model.get("key")) or model["key"] == "unknown":
            excluded.add("notInSnapshot")
            continue
        if (not candidate or candidate.get("canRunChildTask") is not True
                or candidate.get("constraints") != []
                or not _allowed(candidate, set(requirements))
                or not _allowed(model, set(requirements) if "capabilities" in model else set())):
            excluded.add("restricted")
            continue
        account = model.get("accountKey")
        if not _text(account) or recommend.remaining_percent(model, now) is None:
            excluded.add("unknownQuota")
            continue
        pool = pools[account]
        if pool["quota"] <= 0:
            excluded.add("exhausted")
            continue
        target = dict(providerInstanceId=pair[0], model=pair[1])
        source = explicit or candidate
        if "options" in source:
            options = source["options"]
            if (not _valid(options, candidate.get("optionDescriptors", []))
                    or ("optionDescriptors" in model and not _valid(options, model["optionDescriptors"]))):
                excluded.add("invalidOptions")
                continue
            target["options"] = dict(options)
        rows.append(dict(model=model, target=target, account=account, quota=pool["quota"],
                         load=-pool["load"] if pool["load"] is not None else None,
                         reset=-pool["reset"] if pool["reset"] is not None else None,
                         expires=pool["expires"]))
    if not rows:
        return result("blocked" if explicit else "manual", *sorted(excluded), "unavailable")
    if len(rows) > 1:
        _evidence(rows, category, now)
    winner, reasons = _select(rows, strategy, difficulty)
    reasons.extend(sorted(excluded))
    if winner:
        deadline = min(winner["expires"], saved + 900_000) if saved is not None else winner["expires"]
        expires = datetime.fromtimestamp(deadline / 1000, timezone.utc)
        response = result(mode, "explicit" if explicit else "available", *reasons,
                          target=winner["target"], expiresAt=expires.isoformat().replace("+00:00", "Z"))
    else:
        response = result("manual", "tie", *reasons)
    seen = {winner["account"]} if winner else set()
    for row in rows:
        if row["account"] not in seen:
            response["alternatives"].append(row["target"])
            seen.add(row["account"])
    return response
