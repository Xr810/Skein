"""P20 model recommendation rules. Missing quota, price, and load stay unknown."""
from datetime import datetime, timezone
import math
import time


REASONS = (
    "manual", "unavailable", "insufficient", "benchmark", "quota",
    "price", "load", "history", "unknownQuota",
)


def finite(value):
    return type(value) is int or (type(value) is float and math.isfinite(value))


def parse_date(value):
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not text or text == "unknown":
        return None
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.timestamp() * 1000
    except (ValueError, OverflowError, OSError):
        return None


def summarize_feedback(feedback):
    rows = [row for row in feedback if isinstance(row, dict)]
    costs = [row["costUsd"] for row in rows if finite(row.get("costUsd")) and row["costUsd"] >= 0]
    return dict(
        count=sum(isinstance(row.get("success"), bool) for row in rows),
        successes=sum(row.get("success") is True for row in rows),
        rework_count=sum(isinstance(row.get("rework"), bool) for row in rows),
        rework=sum(row.get("rework") is True for row in rows),
        costUsd=sum(costs) if costs else None,
    )


def remaining_percent(model, now_ms=None):
    usage = model.get("usage") if isinstance(model, dict) else None
    flags = ("stale", "unavailable", "needsUsageAccess", "exhausted", "blocked")
    if not isinstance(usage, dict) or any(usage.get(flag) for flag in flags):
        return None
    now_ms = time.time() * 1000 if now_ms is None else now_ms
    checked = parse_date(usage.get("updatedAt") or usage.get("checkedAt"))
    if checked is None or not -60_000 <= now_ms - checked < 900_000:
        return None
    if usage.get("resetsAt") is not None:
        reset = parse_date(usage["resetsAt"])
        if reset is None or reset <= max(now_ms, checked):
            return None
    value = usage.get("remainingPercent")
    return value if finite(value) and 0 <= value <= 100 else None


def eligible_models(models, disabled_keys):
    now_ms = time.time() * 1000
    unique = {}
    for model in models or []:
        if not isinstance(model, dict):
            continue
        key = model.get("key")
        if not isinstance(key, str) or not key.strip() or key == "unknown" or key in disabled_keys:
            continue
        # Conflicting snapshots for one key cannot be resolved by input order.
        if key in unique and unique[key] != model:
            unique[key] = None
        else:
            unique[key] = model
    return [model for model in unique.values() if model
            and all(model.get(flag, True) is True for flag in
                    ("enabled", "available", "allowed", "canRunChildTask", "projectEnabled"))
            and not any(model.get(flag) for flag in
                        ("disabled", "blocked", "constraints", "exhausted", "unavailable", "needsUsageAccess"))
            and (remaining_percent(model, now_ms) or 0) > 0]


def recommend_project_model(models, category, difficulty="normal", fixed_key="",
                            manual_key=None, benchmarks=None, feedback=None,
                            disabled_keys=None):
    # fixed_key is retained for older callers. Only manual_key overrides evidence.
    eligible = eligible_models(models, set(disabled_keys or []))
    benchmarks = [item for item in (benchmarks or []) if isinstance(item, dict)]
    feedback = [item for item in (feedback or []) if isinstance(item, dict)]
    difficulty = difficulty if difficulty in ("easy", "normal", "hard") else "normal"

    def finish(choice, mode, reasons):
        reasons = list(reasons)
        if not choice and (not eligible or manual_key is not None):
            reasons.append("unavailable")
        return dict(
            choice=choice,
            mode=mode,
            reasons=reasons,
            alternatives=[item for item in eligible if item is not choice],
        )

    if manual_key is not None:
        return finish(next((item for item in eligible if item.get("key") == manual_key), None),
                      "manual", ["manual"])
    eligible_keys = {item.get("key") for item in eligible}
    groups = {}
    for row in benchmarks:
        source = str(row.get("source") or "").strip()
        version = str(row.get("version") or "").strip()
        conditions = str(row.get("conditions") or "").strip()
        score = row.get("score")
        dated = parse_date(row.get("date"))
        if (row.get("category") != category or not source or source == "unknown"
                or not version or version == "unknown" or not conditions
                or conditions == "unknown" or dated is None or not finite(score)
                or row.get("key") not in eligible_keys):
            continue
        group = (source, version, conditions)
        rows = groups.setdefault(group, {})
        existing = rows.get(row.get("key"))
        if not existing or parse_date(existing.get("date")) < dated:
            rows[row.get("key")] = row
    comparable = None
    if groups:
        comparable = sorted(groups.values(), key=lambda rows: len(rows), reverse=True)[0]
    by_model = {}
    for row in feedback:
        if row.get("category") != category or row.get("key") not in eligible_keys:
            continue
        by_model.setdefault(row.get("key"), []).append(row)
    history = []
    for model in eligible:
        summary = summarize_feedback(by_model.get(model.get("key")) or [])
        history.append(dict(model=model, **summary))
    measured = bool(comparable) and len(comparable) >= 2
    candidates = [row for row in history
                  if (row["model"].get("key") in comparable if measured else row["count"] >= 3)]
    if len(candidates) < 2:
        return finish(None, "manual", ["insufficient"])
    reasons = []
    finalists = list(candidates)

    def select(reason, value):
        nonlocal finalists
        if len(finalists) < 2:
            return
        values = [value(row) for row in finalists]
        if any(item is None or not finite(item) for item in values):
            return
        best = max(values)
        nxt = [row for row, item in zip(finalists, values) if item == best]
        if len(nxt) < len(finalists):
            reasons.append(reason)
        finalists = nxt

    def price():
        def amount(row):
            found = comparable.get(row["model"].get("key")) if comparable else None
            value = found.get("priceUsd") if found else None
            return -value if finite(value) and value >= 0 else None
        select("price", amount)

    def quality():
        if measured:
            select("benchmark", lambda row: (comparable.get(row["model"].get("key")) or {}).get("score"))
        select("history", lambda row: row["successes"] / row["count"] if row["count"] >= 3 else None)
        select("history", lambda row: -row["rework"] / row["rework_count"] if row["rework_count"] >= 3 else None)

    def quota():
        select("quota", lambda row: remaining_percent(row["model"]))

    if difficulty == "easy":
        price()
    if difficulty == "hard":
        quality()
    quota()
    if difficulty != "hard":
        quality()
    if difficulty != "easy":
        price()
    select("load", lambda row: None if not finite(row["model"].get("load")) else -row["model"]["load"])
    if len(finalists) != 1:
        return finish(None, "manual", ["insufficient"])
    unique = []
    for reason in reasons:
        if reason not in unique:
            unique.append(reason)
    return finish(finalists[0]["model"], "recommended", unique)
