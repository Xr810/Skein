"""Collect AGENTS.md and CLAUDE.md sources, conflicts, and write previews."""
import difflib
import hashlib
import os
from pathlib import Path

import store

NAMES = ("AGENTS.md", "CLAUDE.md")
MAX_FILE = 200_000


def file_hash(text):
    return hashlib.sha256(text.encode()).hexdigest()


def read_text(path):
    try:
        path = Path(path)
        if path.resolve() != path or not path.is_file():
            return None
        with path.open("rb") as file:
            data = file.read(MAX_FILE)
    except OSError:
        return None
    if len(data) > MAX_FILE:
        data = data[:MAX_FILE]
    return data.decode("utf-8", errors="replace")


STOP_NAMES = {"/", "Users", "home", "var", "tmp", "private", "opt", "usr", "Volumes"}


def git_root(path):
    current = path if path.is_dir() else path.parent
    while True:
        if (current / ".git").exists():
            return current
        if current.parent == current:
            return None
        current = current.parent


def walk_roots(cwd):
    cwd = store.normalize_cwd(cwd)
    if not cwd:
        raise ValueError("instructions require a cwd")
    path = Path(cwd)
    if not path.exists():
        raise ValueError("cwd does not exist")
    roots = []
    current = path if path.is_dir() else path.parent
    home = Path.home().resolve()
    repo = git_root(current)
    seen = set()
    while True:
        resolved = str(current)
        if resolved in seen:
            break
        seen.add(resolved)
        roots.append(current)
        if repo and current == repo:
            break
        if current == home or current.parent == current or current.name in STOP_NAMES:
            break
        parent = current.parent
        if not repo and parent.name in STOP_NAMES:
            break
        current = parent
    user_claude = home / ".claude" / "CLAUDE.md"
    return roots, user_claude


def collect(cwd):
    roots, user_claude = walk_roots(cwd)
    sources = []
    for directory in roots:
        for name in NAMES:
            path = directory / name
            text = read_text(path)
            if text is None:
                continue
            sources.append(dict(path=str(path), name=name, directory=str(directory),
                                text=text, sha256=file_hash(text), origin="project"))
    text = read_text(user_claude)
    if text is not None:
        sources.append(dict(path=str(user_claude), name="CLAUDE.md", directory=str(user_claude.parent),
                            text=text, sha256=file_hash(text), origin="user"))
    return sources


def public_source(source):
    return dict(path=source["path"], name=source["name"], directory=source["directory"],
                sha256=source["sha256"], origin=source["origin"], bytes=len(source["text"]),
                text=source["text"])


def unified(left, right):
    return "".join(difflib.unified_diff(
        left["text"].splitlines(True), right["text"].splitlines(True),
        fromfile=left["path"], tofile=right["path"]))


def conflicts(sources):
    found = []
    by_dir = {}
    by_name = {}
    for source in sources:
        by_dir.setdefault(source["directory"], []).append(source)
        by_name.setdefault(source["name"], []).append(source)
    for directory, group in by_dir.items():
        agents = next((item for item in group if item["name"] == "AGENTS.md"), None)
        claude = next((item for item in group if item["name"] == "CLAUDE.md"), None)
        if agents and claude and agents["sha256"] != claude["sha256"]:
            found.append(dict(kind="sibling-mismatch", directory=directory,
                              paths=[agents["path"], claude["path"]],
                              diff=unified(agents, claude)))
    for name, group in by_name.items():
        hashes = {item["sha256"] for item in group}
        if len(group) > 1 and len(hashes) > 1:
            first = group[0]
            for other in group[1:]:
                if other["sha256"] == first["sha256"]:
                    continue
                found.append(dict(kind="divergent-copies", name=name,
                                  paths=[first["path"], other["path"]],
                                  diff=unified(first, other)))
    return found


def inventory(cwd):
    sources = collect(cwd)
    listed = conflicts(sources)
    preview = ""
    if listed:
        preview = listed[0]["diff"]
    elif len(sources) >= 2:
        preview = unified(sources[0], sources[1])
    return dict(ok=True, cwd=store.normalize_cwd(cwd),
                sources=[public_source(item) for item in sources],
                conflicts=listed, conflictCount=len(listed), diff=preview)


def diff_preview(cwd, left=None, right=None, proposed=None, path=None):
    sources = collect(cwd)
    by_path = {item["path"]: item for item in sources}
    if proposed is not None:
        target = allowed_path(cwd, path or (sources[0]["path"] if sources else None))
        current = by_path.get(target) or dict(path=target, text=read_text(target) or "")
        dummy = dict(path=target + " (proposed)", text=proposed)
        return dict(ok=True, path=target, diff=unified(current, dummy),
                    current=current.get("text") or "", proposed=proposed)
    if left and right:
        left_path = allowed_path(cwd, left)
        right_path = allowed_path(cwd, right)
        left_src = by_path.get(left_path) or dict(path=left_path, text=read_text(left_path) or "")
        right_src = by_path.get(right_path) or dict(path=right_path, text=read_text(right_path) or "")
        return dict(ok=True, diff=unified(left_src, right_src), left=left_src["path"], right=right_src["path"])
    listed = conflicts(sources)
    if listed:
        return dict(ok=True, diff=listed[0]["diff"], conflict=listed[0])
    if len(sources) >= 2:
        return dict(ok=True, diff=unified(sources[0], sources[1]),
                    left=sources[0]["path"], right=sources[1]["path"])
    if sources:
        return dict(ok=True, diff="", path=sources[0]["path"], text=sources[0]["text"])
    return dict(ok=True, diff="", sources=[])


def allowed_path(cwd, path):
    cwd = store.normalize_cwd(cwd)
    if not cwd or not path or not isinstance(path, str):
        raise ValueError("instruction write requires cwd and path")
    target = Path(os.path.realpath(os.path.abspath(os.path.expanduser(path))))
    if target.name not in NAMES:
        raise ValueError("only AGENTS.md and CLAUDE.md can be written")
    roots, user_claude = walk_roots(cwd)
    allowed = {str(directory / name) for directory in roots for name in NAMES}
    allowed.add(str(user_claude))
    if str(target) not in allowed:
        raise ValueError("path is outside the requested instruction scope")
    return str(target)


def write(cwd, path, content, confirm=False):
    if confirm is not True:
        raise ValueError("instruction write requires confirm")
    if not isinstance(content, str):
        raise ValueError("instruction write requires content")
    if len(content) > MAX_FILE:
        raise ValueError("content is too long")
    target = Path(allowed_path(cwd, path))
    preview = diff_preview(cwd, proposed=content, path=str(target))
    target.parent.mkdir(parents=True, exist_ok=True)
    store.save(target, content.encode())
    return dict(ok=True, path=str(target), diff=preview.get("diff") or "", written=True)
