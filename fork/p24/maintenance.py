"""Only the updater's disposable installs. T3 owns linked worktree cleanup."""
import os
from pathlib import Path
import re
import shutil
import subprocess
import time

from candidate import _git

BRANCH = "auto-main-chat"
IDLE = 24 * 3600


def open_paths():
    output = subprocess.check_output(
        ["/usr/sbin/lsof", "-nP", "-u", str(os.getuid()), "-Fn"], timeout=20,
        text=True, errors="replace")
    return {line[1:] for line in output.splitlines() if line.startswith("n/")}


def busy(path, files):
    return any(name == str(path) or name.startswith(str(path) + "/") for name in files)


def ignored(path):
    return _git(path, "ls-files", "--others", "--ignored", "--exclude-standard",
                "--directory", "--with-tree=HEAD").splitlines()


def dependencies(path, entries, cutoff):
    for entry in entries:
        if not re.fullmatch(r"(?:[\w@.-]+/)*node_modules/", entry) or ".." in Path(entry).parts:
            continue
        folder = path / entry
        if (folder.resolve() == folder and folder.is_dir() and folder.stat().st_mtime < cutoff
                and (folder.parent / "package.json").is_file()
                and _git(path, "check-ignore", "--", entry) == entry):
            yield folder


def sweep(root, dry=False, active_run=None):
    # stage() installs into a clone. Its source checkout never needs dependencies.
    source = root / "source"
    repos = [(source, "https://github.com/Xr810/Skein")]
    for run in root.glob("v*"):
        if (re.fullmatch(r"v\d+\.\d+\.\d+-[a-z0-9_]{8}", run.name)
                and run != active_run and not run.is_symlink()
                and not (run / "backup").exists() and not (run / "dist").exists()):
            repos.append((run / "repo", str(source)))

    removed = 0
    cutoff = time.time() - IDLE
    for repo, origin in repos:
        if (repo.resolve() != repo or not repo.is_dir()
                or not (repo / ".git").is_dir() or (repo / ".git").is_symlink()
                or (repo / ".git/index.lock").exists() or (repo / ".git/MERGE_HEAD").exists()
                or _git(repo, "remote", "get-url", "origin").removesuffix(".git") != origin
                or _git(repo, "branch", "--show-current") != BRANCH
                or _git(repo, "--no-optional-locks", "status", "--porcelain")):
            continue
        folders = list(dependencies(repo, ignored(repo), cutoff))
        if not folders or busy(repo, open_paths()):
            continue
        for folder in folders:
            if folder.resolve() != folder or folder.stat().st_mtime >= cutoff:
                continue
            if not dry:
                shutil.rmtree(folder)
            removed += 1
    return {"dependency_dirs": removed}
