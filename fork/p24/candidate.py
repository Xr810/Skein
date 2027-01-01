"""Prepare a disposable Skein merge without writing to the source checkout."""

import os
from pathlib import Path
import re
import subprocess


PROTECTED = (
    "apps/server",
    "apps/desktop/src",
    "infra/relay",
    "packages/contracts",
    "apps/web/src/connection",
    "apps/web/src/cloud",
    "packages/client-runtime/src/connection",
    "packages/client-runtime/src/relay",
)
VERSION = re.compile(r"[0-9]+\.[0-9]+\.[0-9]+")
# P22-E verified this release before the fork started retaining upstream tags.
INITIAL_BASE = "54edf6af83e72fefa86c2977afdd762b9075101c"


def _git(repo: Path, *args: str) -> str:
    env = os.environ.copy()
    for key in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR",
                "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"):
        env.pop(key, None)
    env.update(GIT_TERMINAL_PROMPT="0", GIT_NO_REPLACE_OBJECTS="1")
    result = subprocess.run(
        ["git", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgSign=false",
         "-c", "user.name=Skein P24", "-c", "user.email=p24@skein.invalid", *args],
        cwd=repo, env=env, capture_output=True, text=True, errors="replace", timeout=300,
    )
    if result.returncode:
        raise RuntimeError(f"git {args[0]} failed in {repo}\n{result.stdout}{result.stderr}")
    return result.stdout.strip()


def _number(version: str):
    return tuple(map(int, version.split(".")))


def prepare(repo: Path, target: Path, version: str, commit: str,
            upstream: str = "https://github.com/pingdotgg/t3code.git") -> str:
    """Return the candidate HEAD. Leave failed merges in target for inspection."""
    if not VERSION.fullmatch(version) or not re.fullmatch(r"[0-9a-fA-F]{10,40}", commit):
        raise ValueError("Invalid installed version or commit prefix")
    repo = repo.resolve(strict=True)
    if target.is_symlink() or target.exists():
        raise FileExistsError(target)
    target = target.resolve()
    if target.is_relative_to(repo):
        raise ValueError("Candidate must be outside the source repository")

    head = _git(repo, "rev-parse", "--verify", "HEAD^{commit}")
    tags = _git(repo, "tag", "--merged", head, "--list", "v*").splitlines()
    versions = [tag[1:] for tag in tags if VERSION.fullmatch(tag[1:])]
    if versions and max(map(_number, versions)) > _number(version):
        raise RuntimeError("Refusing to downgrade the merged release baseline")

    target.mkdir(parents=True)
    _git(target.parent, "clone", "--no-hardlinks", "--dissociate", "--no-tags", "--single-branch",
         "--", str(repo), str(target))
    if _git(target, "rev-parse", "HEAD") != head:
        raise RuntimeError("Source HEAD changed during clone")
    tag = f"refs/tags/v{version}"
    _git(target, "fetch", "--no-tags", "--no-recurse-submodules", "--",
         str(upstream), f"{tag}:{tag}")
    base = _git(target, "rev-parse", "--verify", tag + "^{commit}")
    if not base.startswith(commit.lower()):
        raise RuntimeError(f"Official {tag} ({base}) does not match installed commit {commit}")

    # Enforce lineage as well as version order, even for a divergent upstream tag.
    if (_git(target, "rev-parse", "--disambiguate=" + INITIAL_BASE)
            and _git(target, "merge-base", INITIAL_BASE, head) == INITIAL_BASE):
        if _number(version) < (0, 1, 18):
            raise RuntimeError("Refusing to downgrade below v0.1.18")
        _git(target, "merge-base", "--is-ancestor", INITIAL_BASE, base)
    if versions:
        latest = "refs/tags/v" + max(versions, key=_number)
        previous = _git(repo, "rev-parse", latest + "^{commit}")
        _git(target, "merge-base", "--is-ancestor", previous, base)

    _git(target, "merge", "--no-edit", "--no-autostash", base)
    changed = _git(target, "diff", "--name-only", "--no-renames", "--ignore-submodules=none",
                   base, "HEAD", "--", *PROTECTED)
    if changed:
        raise RuntimeError(f"Protected paths differ from {tag}:\n{changed}")
    return _git(target, "rev-parse", "HEAD")
