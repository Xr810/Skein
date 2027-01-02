"""Minimal P26 record store. P27 replaces this with shared memory."""
import json
import os
from pathlib import Path
import tempfile
import uuid

HOME = Path.home() / "Library/Application Support/Skein Companion"
STORE = "records.json"
MAX_TEXT = 8000
MAX_RECORDS = 200


def save(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as file:
        file.write(data)
    os.replace(file.name, path)


def store_path():
    return HOME / STORE


def normalize_cwd(cwd):
    if not cwd or not isinstance(cwd, str):
        return None
    text = cwd.strip()
    if not text:
        return None
    return os.path.realpath(os.path.abspath(os.path.expanduser(text)))


def normalize_project(project):
    if not project or not isinstance(project, str):
        return None
    text = project.strip()
    return text or None


def scope_mismatch(project, cwd, caller_project=None, caller_cwd=None):
    wanted_project = normalize_project(project)
    wanted_cwd = normalize_cwd(cwd)
    current_project = normalize_project(caller_project)
    current_cwd = normalize_cwd(caller_cwd)
    if current_project and wanted_project and current_project != wanted_project:
        return True
    if current_cwd and wanted_cwd and current_cwd != wanted_cwd:
        return True
    return False


def load():
    try:
        data = json.loads(store_path().read_text())
    except (OSError, ValueError):
        return []
    records = data.get("records") if isinstance(data, dict) else data
    if not isinstance(records, list):
        return []
    return [item for item in records if isinstance(item, dict)]


def dump(records):
    HOME.mkdir(parents=True, exist_ok=True, mode=0o700)
    save(store_path(), json.dumps({"records": records}, indent=2).encode())


def in_scope(record, project, cwd):
    wanted_project = normalize_project(project)
    wanted_cwd = normalize_cwd(cwd)
    if wanted_project and normalize_project(record.get("project")) != wanted_project:
        return False
    if wanted_cwd and normalize_cwd(record.get("cwd")) != wanted_cwd:
        return False
    return bool(wanted_project or wanted_cwd)


def search(query, project=None, cwd=None):
    if not normalize_project(project) and not normalize_cwd(cwd):
        raise ValueError("search requires a project or cwd scope")
    needle = (query or "").strip().lower()
    hits = []
    for record in load():
        if not in_scope(record, project, cwd):
            continue
        text = str(record.get("text") or "")
        record_id = str(record.get("id") or "")
        if needle and needle not in text.lower() and needle not in record_id.lower():
            continue
        hits.append(record)
    return hits


def write(text, project=None, cwd=None, record_id=None):
    body = (text or "").strip()
    if not body:
        raise ValueError("write requires text")
    if len(body) > MAX_TEXT:
        raise ValueError("text is too long")
    project = normalize_project(project)
    cwd = normalize_cwd(cwd)
    if not project and not cwd:
        raise ValueError("write requires a project or cwd scope")
    records = load()
    record = dict(id=record_id or uuid.uuid4().hex, project=project, cwd=cwd, text=body)
    replaced = False
    if record_id:
        for index, existing in enumerate(records):
            if existing.get("id") == record_id:
                if not in_scope(existing, project, cwd):
                    raise ValueError("record is outside the requested scope")
                records[index] = record
                replaced = True
                break
    if not replaced:
        records.append(record)
    dump(records[-MAX_RECORDS:])
    return record
