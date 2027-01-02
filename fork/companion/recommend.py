"""P20 model recommendation rules. Missing quota, price, and load stay unknown."""
from datetime import datetime


REASONS = (
    "manual", "unavailable", "insufficient", "benchmark", "quota",
    "price", "load", "history", "unknownQuota",
)


def finite(value):
    return isinstance(value, (int, float)) and value == value and value not in (True, False)


def parse_date(value):
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not text or text == "unknown":
        return None
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        return datetime.fromisoformat(text).timestamp() * 1000
    except ValueError:
        try:
            return datetime.strptime(text[:10], "%Y-%m-%d").timestamp() * 1000
        except ValueError:
            return None


def summarize_feedback(feedback):
    rows = [row for row in feedback if isinstance(row, dict)]
    costs = []
    for row in rows:
        cost = row.get("costUsd")
        if finite(cost) and cost >= 0:
            costs.append(cost)
    return dict(
        count=len(rows),
        successes=sum(1 for row in rows if row.get("success") is True),
        rework=sum(1 for row in rows if row.get("rework") is True),
        costUsd=sum(costs) if costs else None,
    )


def remaining_percent(model):
    usage = model.get("usage") if isinstance(model, dict) else None
    if not isinstance(usage, dict) or usage.get("stale") is True:
        return None
    value = usage.get("remainingPercent")
    return value if finite(value) else None


def recommend_project_model(models, category, difficulty="normal", fixed_key="",
                            manual_key=None, benchmarks=None, feedback=None,
                            disabled_keys=None):
    models = [item for item in (models or []) if isinstance(item, dict) and item.get("key")]
    disabled = set(disabled_keys or [])
    eligible = [item for item in models if item.get("key") not in disabled]
    benchmarks = [item for item in (benchmarks or []) if isinstance(item, dict)]
    feedback = [item for item in (feedback or []) if isinstance(item, dict)]
    difficulty = difficulty if difficulty in ("easy", "normal", "hard") else "normal"

    def finish(choice, mode, reasons):
        reasons = list(reasons)
        if not choice:
            reasons.append("unavailable")
        elif remaining_percent(choice) is None:
            reasons.append("unknownQuota")
        return dict(
            choice=choice,
            mode=mode if choice else "unavailable",
            reasons=reasons,
            alternatives=[item for item in eligible if item is not choice],
        )

    if manual_key is not None:
        return finish(next((item for item in eligible if item.get("key") == manual_key), None),
                      "manual", ["manual"])
    fixed = next((item for item in eligible if item.get("key") == fixed_key), None)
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
        history.append(dict(model=model, count=summary["count"],
                            successes=summary["successes"], rework=summary["rework"]))
    measured = bool(comparable) and len(comparable) >= 2
    candidates = [row for row in history
                  if (row["model"].get("key") in comparable if measured else row["count"] >= 3)]
    if len(candidates) < 2:
        return finish(fixed, "fixed", ["insufficient"])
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
        select("history", lambda row: -row["rework"] / row["count"] if row["count"] >= 3 else None)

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
        return finish(fixed, "fixed", ["insufficient"])
    unique = []
    for reason in reasons:
        if reason not in unique:
            unique.append(reason)
    return finish(finalists[0]["model"], "recommended", unique)
