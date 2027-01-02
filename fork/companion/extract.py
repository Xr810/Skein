"""Extract memory candidates from authorized task text. Never writes by itself."""
import re

import store

SECRET = re.compile(
    r"(?i)("
    r"-----BEGIN [A-Z ]*PRIVATE KEY-----|"
    r"\b(api[_-]?key|secret|password|passwd|token|authorization)\b\s*[:=]\s*\S+|"
    r"\bBearer\s+[A-Za-z0-9._\-+=/]{8,}|"
    r"\b(sk|rk|pk)-[A-Za-z0-9]{16,}|"
    r"\bghp_[A-Za-z0-9]{20,}|"
    r"\bgithub_pat_[A-Za-z0-9_]{20,}|"
    r"\bAKIA[0-9A-Z]{16}|"
    r"\bxox[baprs]-[A-Za-z0-9-]{10,}"
    r")")
KIND_HINTS = (
    ("stage_summary", re.compile(r"(?i)\b(summary|stage|milestone|completed|done)\b")),
    ("global_preference", re.compile(r"(?i)\b(prefer|preference|always|never use)\b")),
    ("project_decision", re.compile(r"(?i)\b(decide|decision|chosen|we will|use)\b")),
)


def authorized(flag):
    return flag is True or flag == "true" or flag == 1


def secret_hit(text):
    return bool(SECRET.search(text or ""))


def guess_kind(text):
    for kind, pattern in KIND_HINTS:
        if pattern.search(text):
            return kind
    return "project_decision"


def chunks(text):
    parts = []
    for block in re.split(r"\n\s*\n", text or ""):
        block = block.strip()
        if not block:
            continue
        if len(block) > 400:
            for line in block.splitlines():
                line = line.strip(" -\t")
                if line:
                    parts.append(line)
        else:
            parts.append(block)
    return parts


def preview(text, authorized_flag=False, environment=None, project=None, cwd=None, source=None):
    if not authorized(authorized_flag):
        raise ValueError("extract requires authorized readable task text")
    if not isinstance(text, str) or not text.strip():
        raise ValueError("extract requires task text")
    environment = store.normalize_environment(environment)
    project = store.normalize_project(project)
    cwd = store.normalize_cwd(cwd)
    candidates = []
    filtered = []
    seen = set()
    for chunk in chunks(text):
        if secret_hit(chunk):
            filtered.append(dict(reason="secret", text="[filtered]"))
            continue
        if len(chunk) < 12:
            continue
        kind = guess_kind(chunk)
        share = "global" if kind == "global_preference" else "project"
        key = store.fingerprint(kind, chunk, environment, project, cwd)
        if key in seen:
            continue
        seen.add(key)
        candidates.append(dict(text=chunk[:store.MAX_TEXT], kind=kind, share=share,
                               environment=environment, project=project, cwd=cwd,
                               source=source or "extract"))
    return dict(ok=True, candidates=candidates, filtered=filtered, written=False)


def confirm(candidates, authorized_flag=False, environment=None, project=None, cwd=None):
    if not authorized(authorized_flag):
        raise ValueError("extract confirm requires authorization")
    if not isinstance(candidates, list) or not candidates:
        raise ValueError("extract confirm requires candidates")
    cleaned = []
    skipped = []
    for item in candidates:
        if not isinstance(item, dict):
            continue
        text = str(item.get("text") or "")
        if secret_hit(text):
            skipped.append(dict(reason="secret", text="[filtered]"))
            continue
        cleaned.append(item)
    written = store.apply_import(cleaned, environment, project, cwd)
    return dict(ok=True, records=written, filtered=skipped)
