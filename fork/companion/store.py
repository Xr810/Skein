"""Shared Companion memory. Harness-private stores are never read or written."""
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import tempfile
import threading
import uuid

HOME = Path.home() / "Library/Application Support/Skein Companion"
STORE = "memory.json"
LEGACY = "records.json"
MAX_TEXT = 8000
MAX_RECORDS = 2000
KINDS = ("global_preference", "project_decision", "stage_summary")
KIND_ALIASES = {
    "preference": "global_preference",
    "global": "global_preference",
    "global-preference": "global_preference",
    "decision": "project_decision",
    "project-decision": "project_decision",
    "summary": "stage_summary",
    "stage-summary": "stage_summary",
}
SHARES = ("private", "project", "environment", "global")
LOCK = threading.Lock()


def save(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as file:
        file.write(data)
    os.replace(file.name, path)


def store_path():
    return HOME / STORE


def legacy_path():
    return HOME / LEGACY


def now():
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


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


def normalize_environment(environment):
    if not environment or not isinstance(environment, str):
        return None
    text = environment.strip()
    return text or None


def normalize_kind(kind, project=None, cwd=None):
    if kind in KINDS:
        return kind
    if isinstance(kind, str):
        alias = KIND_ALIASES.get(kind.strip().lower().replace("_", "-").replace(" ", "-"))
        if alias:
            return alias
    if kind in (None, ""):
        return "global_preference" if not project and not cwd else "project_decision"
    raise ValueError("unknown memory kind")


def normalize_share(share, kind, project=None, cwd=None):
    if share in SHARES:
        return share
    if share in (None, ""):
        if kind == "global_preference":
            return "global"
        if cwd and not project:
            return "private"
        return "project"
    raise ValueError("unknown share scope")


def scope_mismatch(project, cwd, caller_project=None, caller_cwd=None,
                   environment=None, caller_environment=None):
    wanted_project = normalize_project(project)
    wanted_cwd = normalize_cwd(cwd)
    wanted_environment = normalize_environment(environment)
    current_project = normalize_project(caller_project)
    current_cwd = normalize_cwd(caller_cwd)
    current_environment = normalize_environment(caller_environment)
    if current_project and current_project != wanted_project:
        return True
    if current_cwd and current_cwd != wanted_cwd:
        return True
    if current_environment and current_environment != wanted_environment:
        return True
    return False


def empty_state():
    return dict(records=[], journal=[], lastImport=None)


def load_state():
    try:
        data = json.loads(store_path().read_text())
    except FileNotFoundError:
        return empty_state()
    except (OSError, ValueError) as error:
        raise ValueError("cannot read memory store") from error
    if (not isinstance(data, dict) or not isinstance(data.get("records"), list)
            or not all(isinstance(row, dict) for row in data["records"])):
        raise ValueError("invalid memory store")
    records = data.get("records")
    journal = data.get("journal")
    last_import = data.get("lastImport")
    return dict(
        records=[item for item in records if isinstance(item, dict)] if isinstance(records, list) else [],
        journal=[item for item in journal if isinstance(item, dict)] if isinstance(journal, list) else [],
        lastImport=last_import if isinstance(last_import, dict) else None,
    )


def dump_state(state):
    HOME.mkdir(parents=True, exist_ok=True, mode=0o700)
    save(store_path(), json.dumps(state, indent=2).encode())


def public_record(record):
    return dict(
        id=record.get("id"),
        kind=record.get("kind"),
        text=record.get("text"),
        environment=record.get("environment"),
        project=record.get("project"),
        cwd=record.get("cwd"),
        share=record.get("share"),
        source=record.get("source"),
        createdAt=record.get("createdAt"),
        updatedAt=record.get("updatedAt"),
    )


def live_records(state):
    return [item for item in state["records"] if not item.get("deleted")]


def find_record(state, record_id, include_deleted=False):
    for item in state["records"]:
        if item.get("id") == record_id and (include_deleted or not item.get("deleted")):
            return item
    return None


def visible(record, environment=None, project=None, cwd=None):
    share = record.get("share") or "project"
    rec_env = normalize_environment(record.get("environment"))
    rec_project = normalize_project(record.get("project"))
    rec_cwd = normalize_cwd(record.get("cwd"))
    environment = normalize_environment(environment)
    project = normalize_project(project)
    cwd = normalize_cwd(cwd)
    if share == "global":
        return True
    if rec_env != environment:
        return False
    if share == "environment":
        return bool(rec_env)
    return bool(rec_project or rec_cwd) and rec_project == project and rec_cwd == cwd


def owned(record, environment, project, cwd):
    return (normalize_environment(record.get("environment")) == normalize_environment(environment)
            and normalize_project(record.get("project")) == normalize_project(project)
            and normalize_cwd(record.get("cwd")) == normalize_cwd(cwd))


def in_scope(record, project, cwd, environment=None):
    return visible(record, environment, project, cwd)


def require_scope(environment, project, cwd, kind=None, share=None):
    if kind == "global_preference" or share == "global":
        return
    if not normalize_environment(environment) and not normalize_project(project) and not normalize_cwd(cwd):
        raise ValueError("search requires a project or cwd scope")


def search(query, project=None, cwd=None, environment=None, kind=None):
    environment = normalize_environment(environment)
    project = normalize_project(project)
    cwd = normalize_cwd(cwd)
    if not environment and not project and not cwd:
        raise ValueError("search requires a project or cwd scope")
    if kind not in (None, ""):
        kind = normalize_kind(kind)
    needle = (query or "").strip().lower()
    hits = []
    with LOCK:
        records = live_records(load_state())
    for record in records:
        if kind and record.get("kind") != kind:
            continue
        if not visible(record, environment, project, cwd):
            continue
        text = str(record.get("text") or "")
        record_id = str(record.get("id") or "")
        source = str(record.get("source") or "")
        if needle and needle not in text.lower() and needle not in record_id.lower() and needle not in source.lower():
            continue
        hits.append(public_record(record))
    return hits


def get(record_id, project=None, cwd=None, environment=None):
    if not record_id or not isinstance(record_id, str):
        raise ValueError("get requires an id")
    environment = normalize_environment(environment)
    project = normalize_project(project)
    cwd = normalize_cwd(cwd)
    with LOCK:
        record = find_record(load_state(), record_id)
    if not record:
        return None
    if not environment and not project and not cwd:
        return public_record(record)
    if not visible(record, environment, project, cwd):
        return None
    return public_record(record)


def push_journal(state, entry):
    state["journal"].append(entry)
    state["journal"] = state["journal"][-50:]


def write(text, project=None, cwd=None, record_id=None, kind=None, environment=None,
          share=None, source=None):
    body = (text or "").strip()
    if not body:
        raise ValueError("write requires text")
    if len(body) > MAX_TEXT:
        raise ValueError("text is too long")
    environment = normalize_environment(environment)
    project = normalize_project(project)
    cwd = normalize_cwd(cwd)
    kind = normalize_kind(kind, project, cwd)
    share = normalize_share(share, kind, project, cwd)
    if share == "environment" and not environment:
        raise ValueError("environment sharing requires an environment")
    if share in ("project", "private") and not (project or cwd):
        raise ValueError("write requires a project or cwd scope")
    source = (source or "manual").strip() or "manual"
    stamp = now()
    with LOCK:
        state = load_state()
        records = state["records"]
        if record_id:
            existing = find_record(state, record_id, include_deleted=True)
            if existing:
                if existing.get("deleted"):
                    raise ValueError("record is deleted")
                if not owned(existing, environment, project, cwd):
                    raise ValueError("record is outside the requested scope")
                previous = dict(existing)
                existing.update(kind=kind, text=body, environment=environment or existing.get("environment"),
                                project=project or existing.get("project"), cwd=cwd or existing.get("cwd"),
                                share=share, source=source, updatedAt=stamp, deleted=False)
                push_journal(state, dict(op="update", id=record_id, before=previous, after=dict(existing)))
                dump_state(state)
                return public_record(existing)
        live = live_records(state)
        if len(live) >= MAX_RECORDS:
            raise ValueError("memory store is full")
        record = dict(id=record_id or uuid.uuid4().hex, kind=kind, text=body, environment=environment,
                      project=project, cwd=cwd, share=share, source=source, createdAt=stamp,
                      updatedAt=stamp, deleted=False)
        records.append(record)
        push_journal(state, dict(op="create", id=record["id"], after=dict(record)))
        dump_state(state)
        return public_record(record)


def delete(record_id, project=None, cwd=None, environment=None):
    if not record_id or not isinstance(record_id, str):
        raise ValueError("delete requires an id")
    environment = normalize_environment(environment)
    project = normalize_project(project)
    cwd = normalize_cwd(cwd)
    stamp = now()
    with LOCK:
        state = load_state()
        record = find_record(state, record_id)
        if not record:
            raise ValueError("record not found")
        if (environment or project or cwd) and not owned(record, environment, project, cwd):
            raise ValueError("record not found")
        previous = dict(record)
        record["deleted"] = True
        record["updatedAt"] = stamp
        push_journal(state, dict(op="delete", id=record_id, before=previous, after=dict(record)))
        dump_state(state)
        return public_record(record)


def check_undo_scope(state, ids, environment, project, cwd):
    if not (environment or project or cwd):
        return  # Desktop management may undo the last change across all scopes.
    for record_id in ids:
        record = find_record(state, record_id, include_deleted=True)
        if not record or not owned(record, environment, project, cwd):
            raise ValueError("undo outside the requested scope")


def undo(environment=None, project=None, cwd=None):
    with LOCK:
        state = load_state()
        if not state["journal"]:
            raise ValueError("nothing to undo")
        entry = state["journal"].pop()
        op = entry.get("op")
        record_id = entry.get("id")
        check_undo_scope(state, entry.get("ids") if op == "import" else [record_id],
                         environment, project, cwd)
        if op == "import":
            ids = set(entry.get("ids") or [])
            state["records"] = [item for item in state["records"] if item.get("id") not in ids]
            state["lastImport"] = None
        elif op == "create":
            state["records"] = [item for item in state["records"] if item.get("id") != record_id]
        elif op in ("update", "delete"):
            before = entry.get("before")
            if not isinstance(before, dict):
                raise ValueError("undo state is missing")
            replaced = False
            for index, item in enumerate(state["records"]):
                if item.get("id") == record_id:
                    state["records"][index] = before
                    replaced = True
                    break
            if not replaced:
                state["records"].append(before)
        else:
            raise ValueError("unknown undo operation")
        dump_state(state)
        return dict(ok=True, undone=op, id=record_id)


def fingerprint(kind, text, environment, project, cwd):
    compact = " ".join((text or "").split()).lower()
    return (kind, compact, environment or "", project or "", cwd or "")


def existing_fingerprints(state):
    found = set()
    for record in live_records(state):
        found.add(fingerprint(record.get("kind"), record.get("text"),
                              normalize_environment(record.get("environment")),
                              normalize_project(record.get("project")),
                              normalize_cwd(record.get("cwd"))))
    return found


def apply_import(candidates, environment=None, project=None, cwd=None):
    environment = normalize_environment(environment)
    project = normalize_project(project)
    cwd = normalize_cwd(cwd)
    stamp = now()
    imported = []
    with LOCK:
        state = load_state()
        seen = existing_fingerprints(state)
        ids = []
        for candidate in candidates:
            text = str(candidate.get("text") or "").strip()
            if not text or len(text) > MAX_TEXT:
                continue
            kind = normalize_kind(candidate.get("kind"), candidate.get("project") or project,
                                  candidate.get("cwd") or cwd)
            rec_env = normalize_environment(candidate.get("environment")) or environment
            rec_project = normalize_project(candidate.get("project")) or project
            rec_cwd = normalize_cwd(candidate.get("cwd")) or cwd
            share = normalize_share(candidate.get("share"), kind, rec_project, rec_cwd)
            key = fingerprint(kind, text, rec_env, rec_project, rec_cwd)
            if key in seen:
                continue
            if len(live_records(state)) >= MAX_RECORDS:
                break
            record = dict(id=uuid.uuid4().hex, kind=kind, text=text, environment=rec_env,
                          project=rec_project, cwd=rec_cwd, share=share,
                          source=candidate.get("source") or "import", createdAt=stamp,
                          updatedAt=stamp, deleted=False)
            state["records"].append(record)
            seen.add(key)
            ids.append(record["id"])
            imported.append(public_record(record))
        if not ids:
            return []
        state["lastImport"] = dict(ids=ids, createdAt=stamp)
        push_journal(state, dict(op="import", ids=ids))
        dump_state(state)
    return imported


def undo_import(environment=None, project=None, cwd=None):
    with LOCK:
        state = load_state()
        last = state.get("lastImport")
        if not last or not last.get("ids"):
            raise ValueError("no import to undo")
        ids = set(last.get("ids") or [])
        check_undo_scope(state, ids, environment, project, cwd)
        if any(change.get("id") in ids for change in state["journal"]):
            raise ValueError("undo later edits before removing this import")
        state["records"] = [item for item in state["records"] if item.get("id") not in ids]
        state["journal"] = [item for item in state["journal"] if item.get("op") != "import" or set(item.get("ids") or []) != ids]
        state["lastImport"] = None
        dump_state(state)
        return dict(ok=True, removed=len(ids))
