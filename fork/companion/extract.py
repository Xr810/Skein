"""Extract memory candidates from authorized task text. Never writes by itself."""
import hmac
import json
import re
import secrets

import store

# A worker restart invalidates pending previews. Never trust candidate fields echoed by a model.
PREVIEW_KEY = secrets.token_bytes(32)


def preview_id(item):
    payload = json.dumps(item, sort_keys=True).encode()
    return hmac.digest(PREVIEW_KEY, payload, "sha256").hex()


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
    return flag is True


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
    if not project and not cwd:
        raise ValueError("extract requires project or cwd")
    if not isinstance(source, (str, type(None))) or secret_hit(source):
        raise ValueError("invalid source")
    text = re.sub(r"-----BEGIN [A-Z ]*PRIVATE KEY-----.*?(?:-----END [A-Z ]*PRIVATE KEY-----|\Z)",
                  "-----BEGIN PRIVATE KEY-----", text, flags=re.S)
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
        share = "project"
        key = store.fingerprint(kind, chunk, environment, project, cwd)
        if key in seen:
            continue
        seen.add(key)
        item = dict(text=chunk[:store.MAX_TEXT], kind=kind, share=share,
                    environment=environment, project=project, cwd=cwd, source=source or "extract")
        candidates.append(dict(item, previewId=preview_id(item)))
    return dict(ok=True, candidates=candidates, filtered=filtered, written=False)


def confirm(candidates, authorized_flag=False, environment=None, project=None, cwd=None):
    if not authorized(authorized_flag):
        raise ValueError("extract confirm requires authorization")
    if not isinstance(candidates, list) or not candidates:
        raise ValueError("extract confirm requires candidates")
    if not store.normalize_project(project) and not store.normalize_cwd(cwd):
        raise ValueError("extract requires project or cwd")
    cleaned = []
    skipped = []
    for item in candidates:
        if not isinstance(item, dict):
            continue
        item = dict(item)
        signature = item.pop("previewId", None)
        if not isinstance(signature, str) or not hmac.compare_digest(signature.encode(), preview_id(item).encode()):
            raise ValueError("candidate requires an unchanged preview")
        text = str(item.get("text") or "")
        if not store.owned(item, environment, project, cwd) or item.get("share") != "project":
            raise ValueError("candidate scope mismatch")
        if not isinstance(item.get("source"), str) or secret_hit(item["source"]) or secret_hit(text):
            skipped.append(dict(reason="secret", text="[filtered]"))
            continue
        cleaned.append(item)
    written = store.apply_import(cleaned, environment, project, cwd)
    return dict(ok=True, records=written, filtered=skipped)
