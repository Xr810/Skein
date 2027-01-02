"""Inventory and manage local Harness skills. Missing fields stay unknown."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import tempfile
import threading

import store

HOME = Path.home()
COMPANION_HOME = Path.home() / "Library/Application Support/Skein Companion"
STORE = "skills.json"
MAX_SKILLS = 4000
MAX_DEPTH = 4
MAX_FILE = 1_000_000
SKIP_DIRS = {
    ".git", ".trash", ".tmp", "node_modules", "cache", "marketplace-cache",
    "marketplaces", "__pycache__",
}
FRONTMATTER = re.compile(r"^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)")
FIELD = re.compile(r"(?m)^([A-Za-z0-9_-]+):\s*(.*)$")
LOCK = threading.RLock()
ACTIONS = ("install", "update", "sync", "disable", "enable", "remove")

# Project roots may exist even if the CLI is absent from the launch agent PATH.
HARNESSES = (
    dict(id="claude", bins=("claude",), homes=(".claude",),
         user=((".claude", "skills"),),
         project=((".claude", "skills"),),
         system=(("/Library/Application Support/ClaudeCode/.claude/skills",),),
         install=(".claude", "skills")),
    dict(id="codex", bins=("codex",), homes=(".codex",),
         user=((".codex", "skills"),),
         project=((".codex", "skills"),),
         system=((".codex", "skills", ".system"),),
         install=(".codex", "skills")),
    dict(id="cursor", bins=("cursor-agent", "cursor"), homes=(".cursor",),
         user=((".cursor", "skills"), (".cursor", "skills-cursor")),
         project=((".cursor", "skills"), (".agents", "skills")),
         system=(),
         install=(".cursor", "skills")),
    dict(id="agents", bins=(), homes=(".agents",),
         user=((".agents", "skills"),),
         project=((".agents", "skills"),),
         system=(),
         install=(".agents", "skills")),
    dict(id="opencode", bins=("opencode",), homes=(".config/opencode", ".opencode"),
         user=((".config", "opencode", "skills"), (".opencode", "skills")),
         project=((".opencode", "skills"), (".agents", "skills")),
         system=(),
         install=(".config", "opencode", "skills")),
    dict(id="grok", bins=("grok",), homes=(".grok",),
         user=((".grok", "skills"),),
         project=((".grok", "skills"),),
         system=(),
         install=(".grok", "skills")),
    dict(id="antigravity", bins=("agy", "gemini"), homes=(".gemini",),
         user=((".gemini", "config", "skills"), (".gemini", "antigravity-cli", "skills")),
         project=((".agents", "skills"),),
         system=((".gemini", "antigravity", "builtin", "skills"),),
         install=(".gemini", "config", "skills")),
    dict(id="fx", bins=("fx",), homes=(".fx",),
         user=((".fx", "skills"),),
         project=((".fx", "skills"),),
         system=(),
         install=(".fx", "skills")),
    dict(id="pi", bins=("pi",), homes=(".pi",),
         user=((".pi", "agent", "skills"), (".agents", "skills")),
         project=((".agents", "skills"),),
         system=(),
         install=(".pi", "agent", "skills")),
    dict(id="kiro", bins=("kiro",), homes=(".kiro",),
         user=((".kiro", "skills"),),
         project=((".kiro", "skills"),),
         system=(),
         install=(".kiro", "skills")),
)


def companion_home():
    return COMPANION_HOME


def user_home():
    return HOME


def store_path():
    return companion_home() / STORE


def t3_userdata():
    override = os.environ.get("T3CODE_HOME")
    if override:
        return Path(override).expanduser() / "userdata"
    return user_home() / ".t3" / "userdata"


def which(name):
    for folder in os.environ.get("PATH", "").split(os.pathsep):
        candidate = Path(folder) / name
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return str(candidate)
    return None


def present_harnesses():
    found = []
    home = user_home()
    for spec in HARNESSES:
        homes = [home / item for item in spec["homes"]]
        if any(path.exists() for path in homes) or any(which(name) for name in spec["bins"]):
            found.append(spec)
    return found


def skill_id(path):
    resolved = os.path.realpath(os.path.abspath(os.path.expanduser(str(path))))
    return hashlib.sha256(resolved.encode()).hexdigest()[:16]


def read_text(path):
    try:
        data = Path(path).read_bytes()
    except OSError:
        return None
    if len(data) > MAX_FILE:
        data = data[:MAX_FILE]
    return data.decode("utf-8", errors="replace")


def unquote(value):
    text = (value or "").strip()
    if len(text) >= 2 and text[0] == text[-1] and text[0] in "\"'":
        return text[1:-1]
    return text


def parse_frontmatter(text):
    match = FRONTMATTER.match(text or "")
    fields = {}
    if not match:
        return fields
    lines = match.group(1).splitlines()
    index = 0
    while index < len(lines):
        line = lines[index]
        stripped = line.lstrip()
        parsed = FIELD.match(stripped)
        if not parsed:
            index += 1
            continue
        key, raw = parsed.group(1), parsed.group(2).strip()
        indented = stripped != line
        if indented and key in fields:
            index += 1
            continue
        if raw in (">", ">-", "|", "|-"):
            block = []
            index += 1
            while index < len(lines) and (lines[index].startswith(" ") or lines[index].startswith("\t")
                                          or lines[index] == ""):
                block.append(lines[index].strip())
                index += 1
            value = " ".join(part for part in block if part) if raw.startswith(">") else "\n".join(block).strip()
            fields[key] = value
            continue
        fields[key] = unquote(raw)
        index += 1
    return fields


def unknown(value):
    if value in (None, ""):
        return "unknown"
    return value


def skill_dir(path):
    target = Path(os.path.realpath(os.path.abspath(os.path.expanduser(str(path)))))
    if target.is_file() and target.name == "SKILL.md":
        return target.parent
    return target


def dir_hash(directory):
    root = Path(directory)
    if root.is_symlink() or not root.is_dir():
        return None
    digest = hashlib.sha256()
    try:
        entries = sorted(root.rglob("*"))
    except OSError:
        return None
    for path in entries:
        if path.is_symlink():
            return None
        if not path.is_file():
            continue
        relative = str(path.relative_to(root)).replace(os.sep, "/")
        digest.update(relative.encode())
        try:
            digest.update(path.read_bytes())
        except OSError:
            return None
    return digest.hexdigest()


def load_copies():
    try:
        data = json.loads(store_path().read_text())
    except (OSError, ValueError):
        return dict(copies=[])
    copies = data.get("copies") if isinstance(data, dict) else None
    return dict(copies=[item for item in copies if isinstance(item, dict)] if isinstance(copies, list) else [])


def dump_copies(state):
    companion_home().mkdir(parents=True, exist_ok=True, mode=0o700)
    store.save(store_path(), json.dumps(state, indent=2).encode())


def copy_record_for(path):
    resolved = os.path.realpath(str(path))
    for item in load_copies()["copies"]:
        if item.get("copyPath") == resolved:
            return item
    return None


def original_paths():
    found = set()
    for item in load_copies()["copies"]:
        original = item.get("originalPath")
        if original:
            found.add(os.path.realpath(str(original)))
    return found


def read_json(path):
    try:
        return json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return None


def t3_settings():
    data = read_json(t3_userdata() / "settings.json")
    return data if isinstance(data, dict) else None


def lookup_project_id(project=None, cwd=None):
    project = store.normalize_project(project)
    cwd = store.normalize_cwd(cwd)
    db = t3_userdata() / "statev2.sqlite"
    if not db.is_file():
        if project and re.fullmatch(r"[0-9a-fA-F-]{36}", project):
            return project
        return None
    try:
        connection = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    except sqlite3.Error:
        return project if project and re.fullmatch(r"[0-9a-fA-F-]{36}", project) else None
    try:
        rows = connection.execute(
            "SELECT project_id, title, workspace_root FROM projection_projects "
            "WHERE deleted_at IS NULL").fetchall()
    except sqlite3.Error:
        rows = []
    finally:
        connection.close()
    if project:
        for project_id, title, workspace in rows:
            if project_id == project or title == project:
                return project_id
            if cwd and store.normalize_cwd(workspace) == cwd:
                return project_id
        if re.fullmatch(r"[0-9a-fA-F-]{36}", project):
            return project
    if cwd:
        for project_id, _title, workspace in rows:
            if store.normalize_cwd(workspace) == cwd:
                return project_id
    return None


def merge_disabled(environment, project):
    disabled = {}
    for name in environment or []:
        if isinstance(name, str) and name.strip():
            disabled[name.lower()] = name
    if isinstance(project, dict):
        for name, off in project.items():
            if not isinstance(name, str) or not name.strip():
                continue
            if off is True:
                disabled[name.lower()] = disabled.get(name.lower(), name)
            elif off is False:
                disabled.pop(name.lower(), None)
    return disabled


def official_switches(project=None, cwd=None):
    settings = t3_settings()
    if settings is None:
        return dict(available=False, environment=None, project=None, effective=None,
                    projectId=None, source="unknown")
    environment = settings.get("disabledSkills")
    if environment is None:
        environment = []
    if not isinstance(environment, list):
        environment = []
    project_id = lookup_project_id(project, cwd)
    overrides = settings.get("projectSettingsOverrides")
    project_map = None
    if project_id and isinstance(overrides, dict):
        entry = overrides.get(project_id)
        if isinstance(entry, dict) and isinstance(entry.get("disabledSkills"), dict):
            project_map = entry.get("disabledSkills")
        elif isinstance(entry, dict):
            project_map = {}
    effective = merge_disabled(environment, project_map if project_id else None)
    return dict(available=True, environment=environment, project=project_map,
                effective=effective, projectId=project_id,
                source="t3-project" if project_id and project_map is not None else "t3-environment")


def enabled_state(name, switches):
    if not switches.get("available"):
        return "unknown", "unknown"
    disabled = switches.get("effective") or {}
    if name.lower() in disabled:
        return False, switches.get("source") or "t3-environment"
    return True, switches.get("source") or "t3-environment"


def walk_skills(root, depth=0, seen=None):
    found = []
    root = Path(root)
    seen = seen if seen is not None else set()
    if depth > MAX_DEPTH or not root.is_dir():
        return found
    try:
        resolved = str(root.resolve())
    except OSError:
        return found
    if resolved in seen:
        return found
    seen.add(resolved)
    skill_file = root / "SKILL.md"
    if skill_file.is_file():
        found.append(root)
    try:
        children = list(root.iterdir())
    except OSError:
        return found
    for child in children:
        if child.name in SKIP_DIRS:
            continue
        if child.name.startswith(".") and child.name != ".system":
            continue
        if child.is_dir():
            found.extend(walk_skills(child, depth + 1, seen))
        if len(found) >= MAX_SKILLS:
            break
    return found


def plugin_skill_roots():
    roots = []
    installed = read_json(user_home() / ".claude/plugins/installed_plugins.json")
    plugins = installed.get("plugins") if isinstance(installed, dict) else None
    if isinstance(plugins, dict):
        for name, entries in plugins.items():
            if not isinstance(entries, list):
                continue
            for entry in entries:
                if not isinstance(entry, dict):
                    continue
                install = entry.get("installPath")
                if not install:
                    continue
                base = Path(install)
                version = entry.get("version")
                for candidate in (base / "skills", base):
                    if candidate.is_dir():
                        roots.append(dict(harness="claude", scope="plugin", root=candidate,
                                          version=version, plugin=name))
    local = user_home() / ".cursor/plugins/local"
    if local.is_dir():
        try:
            children = list(local.iterdir())
        except OSError:
            children = []
        for child in children:
            if child.is_dir() and not child.name.startswith("."):
                roots.append(dict(harness="cursor", scope="plugin", root=child / "skills"
                                  if (child / "skills").is_dir() else child,
                                  version=None, plugin=child.name))
    return roots


def harness_roots(cwd=None):
    roots = []
    home = user_home()
    cwd_path = Path(store.normalize_cwd(cwd)) if store.normalize_cwd(cwd) else None
    for spec in HARNESSES:
        for parts in spec["user"]:
            roots.append(dict(harness=spec["id"], scope="user", root=home.joinpath(*parts),
                              version=None, plugin=None))
        for parts in spec["system"]:
            path = Path(parts[0]) if parts and str(parts[0]).startswith("/") else home.joinpath(*parts)
            roots.append(dict(harness=spec["id"], scope="system", root=path,
                              version=None, plugin=None))
        if cwd_path:
            for parts in spec["project"]:
                roots.append(dict(harness=spec["id"], scope="project", root=cwd_path.joinpath(*parts),
                                  version=None, plugin=None))
    roots.extend(plugin_skill_roots())
    return roots


def resolved_path(path):
    return Path(os.path.realpath(os.path.abspath(os.path.expanduser(str(path)))))


def under_root(path, root):
    try:
        resolved_path(path).relative_to(resolved_path(root))
        return True
    except ValueError:
        return False


def allowed_skill_roots(cwd=None):
    roots = []
    for item in harness_roots(cwd):
        roots.append(item["root"])
    for spec in HARNESSES:
        roots.append(user_home().joinpath(*spec["install"]))
        if cwd:
            try:
                roots.append(install_root(spec["id"], cwd, "project"))
            except ValueError:
                pass
    return roots


def require_skill_path(path, cwd=None):
    if not path:
        raise ValueError("skill path is required")
    if not any(under_root(path, root) for root in allowed_skill_roots(cwd)):
        raise ValueError("skill path is outside the known skill roots")
    return str(resolved_path(path))


def public_skill(record):
    return dict(
        id=record["id"],
        name=record["name"],
        path=record["path"],
        sourcePath=record["sourcePath"],
        source=record["sourcePath"],
        harness=record["harness"],
        version=record["version"],
        scope=record["scope"],
        enabled=record["enabled"],
        enabledSource=record["enabledSource"],
        description=record.get("description") or "unknown",
        sharedCopy=record.get("sharedCopy") is True,
        originalPath=record.get("originalPath"),
        plugin=record.get("plugin"),
    )


def record_from_dir(directory, harness, scope, switches, version=None, plugin=None):
    skill_file = Path(directory) / "SKILL.md"
    text = read_text(skill_file)
    if text is None:
        return None
    fields = parse_frontmatter(text)
    folder = Path(directory).name
    name = fields.get("name") or folder
    found_version = fields.get("version") or version
    enabled, source = enabled_state(name, switches)
    copy = copy_record_for(directory)
    path = str(Path(directory).resolve())
    return dict(
        id=skill_id(path),
        name=name,
        path=str(skill_file.resolve()) if skill_file.exists() else path,
        sourcePath=path,
        harness=(copy or {}).get("harness") or harness,
        version=unknown(found_version),
        scope=scope or "unknown",
        enabled=enabled,
        enabledSource=source,
        description=fields.get("description") or "unknown",
        sharedCopy=copy is not None,
        originalPath=copy.get("originalPath") if copy else None,
        plugin=plugin,
    )


def inventory(cwd=None, project=None):
    switches = official_switches(project, cwd)
    records = []
    seen = set()
    for root in harness_roots(cwd):
        directory = Path(root["root"])
        if not directory.exists():
            continue
        for skill_directory in walk_skills(directory):
            key = str(skill_directory.resolve())
            if key in seen:
                continue
            seen.add(key)
            harness = "agents" if directory.parent.name == ".agents" else root["harness"]
            record = record_from_dir(skill_directory, harness, root["scope"],
                                     switches, root.get("version"), root.get("plugin"))
            if record:
                records.append(record)
            if len(records) >= MAX_SKILLS:
                break
    records.sort(key=lambda item: (item["name"].lower(), item["harness"], item["sourcePath"]))
    return dict(ok=True, cwd=store.normalize_cwd(cwd), project=store.normalize_project(project),
                harnesses=[spec["id"] for spec in present_harnesses()],
                switches=dict(available=switches["available"], source=switches["source"],
                              projectId=switches["projectId"]),
                skills=[public_skill(item) for item in records],
                count=len(records))


def find_skill(skill_id_value=None, path=None, cwd=None, project=None):
    report = inventory(cwd, project)
    if skill_id_value:
        for item in report["skills"]:
            if item["id"] == skill_id_value:
                return item
    if path:
        wanted = os.path.realpath(os.path.abspath(os.path.expanduser(path)))
        for item in report["skills"]:
            if os.path.realpath(item["sourcePath"]) == wanted or os.path.realpath(item["path"]) == wanted:
                return item
        directory = skill_dir(path)
        if (directory / "SKILL.md").is_file() and any(
                under_root(directory, root) for root in allowed_skill_roots(cwd)):
            switches = official_switches(project, cwd)
            record = record_from_dir(directory, "unknown", "unknown", switches)
            return public_skill(record) if record else None
    return None


def get(skill_id_value, cwd=None, project=None):
    if not skill_id_value or not isinstance(skill_id_value, str):
        raise ValueError("get requires an id")
    record = find_skill(skill_id_value, cwd=cwd, project=project)
    if not record:
        return None
    return record


def install_root(harness, cwd=None, scope="user"):
    spec = next((item for item in HARNESSES if item["id"] == harness), None)
    if spec is None:
        raise ValueError("unknown harness")
    if scope == "project":
        cwd = store.normalize_cwd(cwd)
        if not cwd or not Path(cwd).is_dir():
            raise ValueError("project install requires an existing cwd")
        parts = spec["project"][0] if spec["project"] else spec["install"]
        return Path(cwd).joinpath(*parts)
    if scope != "user":
        raise ValueError("unknown target scope")
    return user_home().joinpath(*spec["install"])


def same_name_conflicts(name, target_root, ignore=None):
    conflicts = []
    ignore = os.path.realpath(ignore) if ignore else None
    if not Path(target_root).exists():
        return conflicts
    for directory in walk_skills(target_root):
        resolved = str(directory.resolve())
        if ignore and resolved == ignore:
            continue
        text = read_text(directory / "SKILL.md") or ""
        fields = parse_frontmatter(text)
        found = fields.get("name") or directory.name
        if found.lower() == name.lower() or directory.name.lower() == name.lower():
            conflicts.append(dict(name=found, path=resolved, harness=None))
    return conflicts


def user_modified(copy):
    if not copy:
        return False
    current = dir_hash(copy.get("copyPath"))
    recorded = copy.get("copiedHash")
    if not current or not recorded:
        return "unknown"
    return current != recorded


def checked_root(harness, cwd, scope, target):
    root = install_root(harness, cwd, scope)
    if target and Path(target) != root:
        raise ValueError("target must match harness and scope")
    anchor = Path(store.normalize_cwd(cwd)) if scope == "project" else user_home()
    if root.resolve() != anchor.resolve() / root.relative_to(anchor):
        raise ValueError("target root cannot redirect through a symlink")
    return root


def preview(action, skill_id_value=None, path=None, cwd=None, project=None, harness=None,
            scope=None, target=None):
    action = (action or "").strip().lower()
    report = build_preview(action, skill_id_value, path, cwd, project, harness, scope, target)
    if action in ("enable", "disable"):
        return report
    source = report.get("sourcePath")
    original = report["skill"].get("originalPath") if report.get("skill") else None
    if action in ("update", "remove"):
        report["originalPath"] = original
        if not report["skill"]["sharedCopy"]:
            report.update(allowed=False, summary="Choose a shared copy instead of its original.")
        elif not original or not (Path(original) / "SKILL.md").is_file():
            report.update(allowed=False, summary="Original skill is unavailable.")
        elif report["allowed"] is False:
            report["summary"] = "Only an unmodified shared copy can be changed."
        elif action == "update":
            require_skill_path(original, cwd)
            fields = parse_frontmatter(read_text(Path(original) / "SKILL.md") or "")
            report["sourceVersion"] = fields.get("version")
            dest = Path(report["targetPath"])
            report["conflicts"] = same_name_conflicts(fields.get("name") or Path(original).name,
                                                      dest.parent, ignore=dest)
    else:
        if not report["targets"]:
            report.update(allowed=False, summary="Choose a different destination.")
        for item in report["targets"]:
            if item["exists"] and not any(c["path"] == item["path"] for c in report["conflicts"]):
                report["conflicts"].append(dict(path=item["path"], reason="Target already exists."))
    if report["conflicts"]:
        report["allowed"] = False
    digest = dir_hash(source) if source else None
    if digest:
        report["sourceHash"] = digest
        if action == "update" and report["allowed"] and digest == dir_hash(report["targetPath"]):
            report.update(allowed=False, summary="This shared copy is up to date.")
    if source and not digest:
        report.update(allowed=False, summary="Source contains links or unreadable files.")
    report.setdefault("allowed", True)
    fingerprint = [report, cwd, project, harness, scope]
    report["previewId"] = hashlib.sha256(json.dumps(fingerprint, sort_keys=True).encode()).hexdigest()
    return report


def build_preview(action, skill_id_value=None, path=None, cwd=None, project=None, harness=None,
            scope=None, target=None):
    action = (action or "").strip().lower()
    if action not in ACTIONS:
        raise ValueError("unknown skill action")
    skill = find_skill(skill_id_value, path, cwd, project)
    if skill_id_value and (not skill or skill["id"] != skill_id_value or
                           (path and skill_dir(path) != Path(skill["sourcePath"]))):
        raise ValueError("selected skill and path do not match")
    if action != "install" and not skill:
        raise ValueError("skill not found")
    if action == "install":
        source = path or (skill["sourcePath"] if skill else None)
        if not source:
            raise ValueError("install requires a path")
        source = require_skill_path(source, cwd)
        directory = skill_dir(source)
        if not (directory / "SKILL.md").is_file():
            raise ValueError("install path is not a skill")
        skill = skill or find_skill(path=str(directory), cwd=cwd, project=project)
        name = (skill or {}).get("name") or directory.name
        dest_harness = harness or next((item["id"] for item in present_harnesses()
                                        if item["id"] != "agents"), None) or "agents"
        dest_scope = scope or ("project" if cwd and not harness else "user")
        dest_root = checked_root(dest_harness, cwd, dest_scope, target)
        dest = dest_root / directory.name
        conflicts = same_name_conflicts(name, dest_root)
        exists = os.path.lexists(dest)
        return dict(ok=True, action=action, skill=skill, name=name,
                    sourcePath=str(directory), targetPath=str(dest),
                    targets=[dict(path=str(dest), harness=dest_harness, scope=dest_scope,
                                  exists=exists, conflict=bool(conflicts) or exists)],
                    conflicts=conflicts, keptOriginals=True, keepUserModifications=True,
                    written=False)
    source_path = skill["sourcePath"]
    copy = copy_record_for(source_path)
    if action in ("disable", "enable"):
        switches = official_switches(project, cwd)
        settings_path = str(t3_userdata() / "settings.json")
        return dict(ok=True, action=action, skill=skill, name=skill["name"],
                    targetPath=settings_path,
                    targets=[dict(path=settings_path, kind="t3-settings",
                                  available=switches["available"],
                                  projectId=switches["projectId"],
                                  scope="project" if switches.get("projectId") and (project or cwd) else "environment")],
                    conflicts=[], keptOriginals=True, written=False,
                    officialSwitch=True)
    if action == "remove":
        shared = skill.get("sharedCopy") is True and user_modified(copy) is False
        return dict(ok=True, action=action, skill=skill, name=skill["name"],
                    targetPath=source_path, allowed=shared,
                    targets=[dict(path=source_path, sharedCopy=shared,
                                  originalPath=skill.get("originalPath"),
                                  remove=shared)],
                    conflicts=[], keptOriginals=True, written=False,
                    keptOriginal=True)
    if action == "update":
        original = (copy or {}).get("originalPath") or skill.get("originalPath")
        modified = user_modified(copy) if copy else False
        conflicts = []
        if not copy:
            conflicts.append(dict(kind="not-a-shared-copy", path=source_path))
        return dict(ok=True, action=action, skill=skill, name=skill["name"],
                    sourcePath=original, targetPath=source_path, allowed=bool(copy) and modified is False,
                    targets=[dict(path=source_path, originalPath=original,
                                  userModified=modified,
                                  keepUserModifications=True)],
                    conflicts=conflicts, keptOriginals=True, keepUserModifications=True,
                    written=False)
    # sync
    dest_harnesses = [item["id"] for item in present_harnesses() if item.get("install")]
    if harness:
        dest_harnesses = [harness]
    targets = []
    conflicts = []
    folder = Path(source_path).name
    for dest_harness in dest_harnesses:
        dest_root = checked_root(dest_harness, cwd, scope or "user", target)
        dest = dest_root / folder
        if any(item["path"] == str(dest) for item in targets):
            continue
        if os.path.realpath(dest) == os.path.realpath(source_path):
            continue
        named = same_name_conflicts(skill["name"], dest_root, ignore=str(dest) if dest.exists() else None)
        exists = os.path.lexists(dest)
        modified = False
        existing_copy = copy_record_for(dest) if exists else None
        if existing_copy:
            modified = user_modified(existing_copy)
        elif exists:
            modified = True
        conflict = bool(named) or exists
        targets.append(dict(path=str(dest), harness=dest_harness, scope=scope or "user", exists=exists,
                            conflict=conflict, userModified=modified,
                            keepUserModifications=True))
        conflicts.extend(named)
        if exists and modified is True:
            conflicts.append(dict(kind="user-modified", path=str(dest), name=skill["name"]))
    return dict(ok=True, action=action, skill=skill, name=skill["name"],
                sourcePath=source_path, targetPath=targets[0]["path"] if targets else None,
                targets=targets, conflicts=conflicts,
                keptOriginals=True, keepUserModifications=True, written=False)


def copy_skill(source, dest):
    source = skill_dir(source)
    dest = Path(dest)
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists():
        raise ValueError("target already exists")
    if not dir_hash(source):
        raise ValueError("cannot copy links or unreadable files")
    shutil.copytree(source, dest, symlinks=True, ignore=shutil.ignore_patterns(".git"))
    if not dir_hash(dest):
        raise ValueError("invalid skill copy")
    return dest


def remember_copy(name, original, copy_path, harness):
    with LOCK:
        state = load_copies()
        record = dict(id=skill_id(copy_path), name=name, originalPath=str(Path(original).resolve()),
                      copyPath=str(Path(copy_path).resolve()), harness=harness,
                      originalHash=dir_hash(original), copiedHash=dir_hash(copy_path),
                      createdAt=store.now())
        state["copies"] = [item for item in state["copies"]
                           if os.path.realpath(str(item.get("copyPath") or "")) != record["copyPath"]]
        state["copies"].append(record)
        dump_copies(state)
        return record


def apply(action, confirm=False, skill_id_value=None, path=None, cwd=None, project=None,
          harness=None, scope=None, target=None, preview_id=None):
    with LOCK:
        try:
            return apply_locked(action, confirm, skill_id_value, path, cwd, project, harness,
                                scope, target, preview_id)
        except OSError as error:
            raise ValueError("Cannot apply skill change: " + str(error)) from error


def apply_locked(action, confirm, skill_id_value, path, cwd, project, harness, scope, target, preview_id):
    if confirm is not True:
        raise ValueError("skill apply requires confirm")
    report = preview(action, skill_id_value, path, cwd, project, harness, scope, target)
    action = report["action"]
    if preview_id is not None and preview_id != report.get("previewId"):
        raise ValueError("Skill or destination changed. Preview again.")
    if report.get("allowed") is False and not (action == "remove" and not report["skill"]["sharedCopy"]):
        if action == "remove" and user_modified(copy_record_for(report["targetPath"])) is not False:
            raise ValueError("shared skill has local changes")
        raise ValueError(report.get("summary") or "Skill destination conflicts with an existing skill.")
    if action in ("install", "sync"):
        written = []
        for item in report["targets"]:
            dest = Path(item["path"])
            dest.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.TemporaryDirectory(dir=dest.parent, prefix=".skein-") as staging:
                replacement = copy_skill(report["sourcePath"], Path(staging) / "copy")
                if dir_hash(report["sourcePath"]) != report["sourceHash"]:
                    raise ValueError("Source changed. Preview again.")
                if os.path.lexists(dest) or same_name_conflicts(report["name"], dest.parent):
                    raise ValueError("Destination changed. Preview again.")
                replacement.rename(dest)
                try:
                    remember_copy(report["name"], report["sourcePath"], dest, item["harness"])
                except Exception:
                    dest.rename(replacement)
                    raise
            written.append(str(dest))
        report.update(written=bool(written), copied=written, keptOriginals=True)
        return report
    if action == "update":
        copy = copy_record_for(report["skill"]["sourcePath"])
        if not copy:
            raise ValueError("update applies only to a shared copy")
        if user_modified(copy) is not False:
            report.update(written=False, keptUserModifications=True, keptOriginals=True)
            return report
        original = Path(copy["originalPath"])
        dest = Path(copy["copyPath"])
        if not (original / "SKILL.md").is_file():
            raise ValueError("original skill is missing")
        with tempfile.TemporaryDirectory(dir=dest.parent, prefix=".skein-") as staging:
            replacement = copy_skill(original, Path(staging) / "new")
            if user_modified(copy) is not False or dir_hash(original) != report["sourceHash"]:
                raise ValueError("Skill changed during update. Preview again.")
            previous = Path(staging) / "previous"
            dest.rename(previous)
            try:
                replacement.rename(dest)
                remember_copy(copy["name"], original, dest, copy.get("harness"))
            except Exception:
                if dest.exists():
                    dest.rename(replacement)
                previous.rename(dest)
                raise
        report.update(written=True, keptOriginals=True, keptUserModifications=False)
        return report
    if action in ("disable", "enable"):
        raise ValueError("Change skill switches through T3 settings")
    if action == "remove":
        skill = report["skill"]
        copy = copy_record_for(skill["sourcePath"])
        original = (copy or {}).get("originalPath")
        if not copy:
            report.update(written=False, keptOriginals=True, keptOriginal=True,
                          removed=False, reason="not a shared copy")
            return report
        dest = Path(copy["copyPath"])
        if original and os.path.realpath(dest) == os.path.realpath(original):
            raise ValueError("refusing to delete the original skill")
        if dest.exists():
            if user_modified(copy) is not False:
                raise ValueError("shared skill has local changes")
            with tempfile.TemporaryDirectory(dir=dest.parent, prefix=".skein-") as staging:
                previous = Path(staging) / "previous"
                dest.rename(previous)
                try:
                    if dir_hash(previous) != copy.get("copiedHash"):
                        raise ValueError("shared skill changed during removal")
                    state = load_copies()
                    state["copies"] = [item for item in state["copies"]
                                       if item.get("copyPath") != str(dest)]
                    dump_copies(state)
                except Exception:
                    previous.rename(dest)
                    raise
        still_there = Path(original).exists() if original else True
        report.update(written=True, removed=True, keptOriginals=still_there,
                      originalPath=original, keptOriginal=still_there)
        return report
    raise ValueError("unknown skill action")
