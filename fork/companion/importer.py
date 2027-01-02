"""Preview and import local project memory without deleting the originals."""
import hashlib
import json
from pathlib import Path
import re

import store

P5_KEY = re.compile(
    r'^skein\.projectMemory\.v1\.(\[.*\])\.(rules|description|goals|decisions|summaries)$')
KIND_MAP = {
    "decisions": "project_decision",
    "summaries": "stage_summary",
    "rules": "project_decision",
    "description": "project_decision",
    "goals": "project_decision",
    "global_preference": "global_preference",
    "project_decision": "project_decision",
    "stage_summary": "stage_summary",
}


def read_json(path):
    try:
        if path.resolve() != path or not path.is_file():
            return None
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return None


def candidate_id(item):
    key = store.fingerprint(item.get("kind"), item.get("text"), item.get("environment"),
                            item.get("project"), item.get("cwd"))
    return hashlib.sha256(repr(key).encode()).hexdigest()[:16]


def candidate(text, kind, source, environment=None, project=None, cwd=None, share=None):
    body = (text or "").strip() if isinstance(text, str) else ""
    if not body:
        return None
    mapped = KIND_MAP.get(kind)
    if not mapped:
        try:
            mapped = store.normalize_kind(kind, project, cwd)
        except ValueError:
            mapped = "project_decision"
    item = dict(text=body, kind=mapped, source=source,
                environment=store.normalize_environment(environment),
                project=store.normalize_project(project),
                cwd=store.normalize_cwd(cwd),
                share=share or ("global" if mapped == "global_preference" else "project"))
    item["id"] = candidate_id(item)
    return item


def from_p5_key(key, value):
    match = P5_KEY.match(key)
    if not match or not isinstance(value, str):
        return None
    try:
        scope = json.loads(match.group(1))
    except ValueError:
        return None
    if not isinstance(scope, list) or len(scope) < 3:
        return None
    environment, _thread, cwd = scope[0], scope[1], scope[2]
    return candidate(value, match.group(2), "local:" + key, environment=environment, cwd=cwd)


def from_mapping(data, source, environment=None, project=None, cwd=None):
    found = []
    if isinstance(data, list):
        for item in data:
            found.extend(from_mapping(item, source, environment, project, cwd))
        return found
    if not isinstance(data, dict):
        return found
    if any(str(key).startswith("skein.projectMemory.v1.") for key in data):
        for key, value in data.items():
            item = from_p5_key(str(key), value)
            if item:
                found.append(item)
        return found
    records = data.get("records") if isinstance(data.get("records"), list) else None
    items = data.get("items") if isinstance(data.get("items"), list) else None
    if records is not None or items is not None:
        for item in (records or []) + (items or []):
            found.extend(from_mapping(item, source, environment, project, cwd))
        return found
    text = data.get("text") or data.get("value") or data.get("note")
    kind = data.get("kind") or data.get("type") or "project_decision"
    item = candidate(text, kind, data.get("source") or source,
                     environment=data.get("environment") or environment,
                     project=data.get("project") or project,
                     cwd=data.get("cwd") or cwd, share=data.get("share"))
    if item:
        found.append(item)
    return found


def local_paths(cwd=None):
    paths = [store.legacy_path(), store.HOME / "local-memory.json"]
    cwd = store.normalize_cwd(cwd)
    if cwd:
        paths.append(Path(cwd) / ".skein" / "project-memory.json")
    return paths


def collect(environment=None, project=None, cwd=None, items=None):
    environment = store.normalize_environment(environment)
    project = store.normalize_project(project)
    cwd = store.normalize_cwd(cwd)
    raw = []
    originals = []
    for path in local_paths(cwd):
        data = read_json(path)
        if data is None:
            continue
        originals.append(str(path))
        raw.extend(from_mapping(data, "file:" + str(path), environment, project, cwd))
    if items:
        raw.extend(from_mapping(items, "supplied", environment, project, cwd))
    with store.LOCK:
        seen = store.existing_fingerprints(store.load_state())
    preview = []
    duplicates = []
    batch = set()
    for item in raw:
        if item.get("environment") and item["environment"] != environment:
            continue
        if item.get("project") and item["project"] != project:
            continue
        if item.get("cwd") and item["cwd"] != cwd:
            continue
        if not item.get("environment"):
            item["environment"] = environment
        if not item.get("project"):
            item["project"] = project
        if not item.get("cwd"):
            item["cwd"] = cwd
        item["id"] = candidate_id(item)
        key = store.fingerprint(item["kind"], item["text"], item.get("environment"),
                                item.get("project"), item.get("cwd"))
        if key in seen or key in batch:
            duplicates.append(item)
            continue
        batch.add(key)
        preview.append(item)
    return dict(candidates=preview, duplicates=duplicates, originals=originals,
                keptOriginals=True)


def preview(environment=None, project=None, cwd=None, items=None):
    if not store.normalize_environment(environment) and not store.normalize_project(project) and not store.normalize_cwd(cwd):
        raise ValueError("import preview requires a project or cwd scope")
    return collect(environment, project, cwd, items)


def confirm(environment=None, project=None, cwd=None, items=None, ids=None, project_only=False):
    report = preview(environment, project, cwd, items)
    chosen = report["candidates"]
    if ids is not None:
        if not isinstance(ids, list):
            raise ValueError("expected import id list")
        wanted = {str(item).strip() for item in ids if str(item).strip()}
        chosen = [item for item in chosen if item.get("id") in wanted]
    if project_only and any(item.get("share") not in ("project", "private") for item in chosen):
        raise ValueError("use desktop management for shared imports")
    imported = store.apply_import(chosen, environment, project, cwd)
    report.update(imported=imported, originalsDeleted=False)
    return report
