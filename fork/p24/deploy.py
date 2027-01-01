"""Install a static frontend on macOS. Callers serialize updates and use fresh backup names."""

import ctypes
from html.parser import HTMLParser
import os
from pathlib import Path
import re
import shutil
import stat
import sys
import tempfile
from typing import Optional
from urllib.parse import unquote, urlsplit


def _path(path: Path) -> Path:
    path = path.absolute()
    if not path.name or ".." in path.parts:
        raise ValueError(f"Unsafe directory: {path}")
    for part in (*reversed(path.parents), path):
        # macOS TemporaryDirectory paths commonly start with /var or /tmp.
        if part.is_symlink() and not (
            part != path and part in (Path("/var"), Path("/tmp"))
            and part.resolve() == Path("/private") / part.name
        ):
            raise ValueError(f"Symbolic link: {part}")
    return path.parent.resolve(strict=True) / path.name


class _Index(HTMLParser):
    def __init__(self, root: Path):
        super().__init__()
        self.root = root
        self.has_script = False

    def check(self, url: str) -> bool:
        url = url.strip()
        if not url:
            raise ValueError("Empty resource URL")
        ref = urlsplit(url)
        if ref.scheme == "file" or "\\" in url:
            raise ValueError(f"Unsafe resource URL: {url}")
        if ref.scheme or ref.netloc or not ref.path:
            return False
        name = unquote(ref.path, errors="strict")
        if ".." in Path(name).parts or "\\" in name or "\0" in name:
            raise ValueError(f"Unsafe resource URL: {url}")
        file = self.root / name.lstrip("/")
        if not file.is_file() or not file.stat().st_size:
            raise ValueError(f"Missing or empty resource: {url}")
        return True

    def handle_starttag(self, tag, attrs):
        for key, value in attrs:
            if tag == "base" and key == "href":
                if value not in ("/", "./"):
                    raise ValueError(f"Unsupported base URL: {value}")
            elif key in ("src", "href", "poster", "xlink:href") or (tag, key) == ("object", "data"):
                if self.check(value or "") and tag == "script" and key == "src":
                    self.has_script = True
            elif key in ("srcset", "imagesrcset"):
                # URL tokens may contain commas (especially data URLs).
                rest = (value or "").strip()
                while rest:
                    token = re.match(r"\S+", rest)[0]
                    self.check(token.rstrip(","))
                    rest = rest[len(token):].lstrip()
                    if not token.endswith(","):
                        rest = rest.partition(",")[2].lstrip()


def validate(build: Path) -> None:
    """Check the static tree and every local resource linked from index.html."""
    root = _path(build)
    if not root.is_dir():
        raise ValueError(f"Missing frontend directory: {root}")
    pending = [root]
    while pending:
        for entry in pending.pop().iterdir():
            mode = entry.lstat().st_mode
            if stat.S_ISDIR(mode):
                pending.append(entry)
            elif not stat.S_ISREG(mode):
                raise ValueError(f"Link or special file: {entry}")
    index = root / "index.html"
    if not index.is_file():
        raise ValueError(f"Missing {index}")
    parser = _Index(root)
    parser.feed(index.read_text(encoding="utf-8"))
    parser.close()
    if not parser.has_script:
        raise ValueError(f"No local script in {index}")


def _locations(active: Path, backup: Path, *sources: Path) -> None:
    if active.stat().st_dev != backup.parent.stat().st_dev:
        raise ValueError("Backup must be on the active volume")
    cwd = Path.cwd()
    for path in (active, backup):
        if path.exists() and any(path.samefile(p) for p in (cwd, *cwd.parents, Path.home())):
            raise ValueError(f"Protected directory: {path}")
    for path in (active, backup, *sources):
        # samefile also detects aliases on case-insensitive volumes.
        for other in (active, backup, *sources):
            if path is other or not path.exists():
                continue
            if any(p.exists() and p.samefile(path) for p in (other, *other.parents)):
                raise ValueError(f"Overlapping paths: {path}, {other}")


_RENAME_SWAP = 2
_RENAME_EXCL = 4


def _rename(src: Path, dst: Path, flags: int) -> None:
    if sys.platform != "darwin":
        raise OSError("Atomic frontend deployment requires macOS")
    rename = ctypes.CDLL(None, use_errno=True).renamex_np
    rename.argtypes = (ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint)
    rename.restype = ctypes.c_int
    if rename(os.fsencode(src), os.fsencode(dst), flags):
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error), str(src), None, str(dst))


def _activate(active: Path, candidate: Path, backup: Optional[Path] = None) -> None:
    _rename(active, candidate, _RENAME_SWAP)
    try:
        validate(active)
        if backup is not None:
            _rename(candidate, backup, _RENAME_EXCL)
    except BaseException:
        if candidate.exists():
            _rename(active, candidate, _RENAME_SWAP)
        raise


def deploy(build: Path, active: Path, backup: Path) -> None:
    """Replace an existing frontend. Never overwrite a previous backup."""
    build, active, backup = map(_path, (build, active, backup))
    if backup.exists():
        raise FileExistsError(backup)
    _locations(active, backup, build)
    validate(build)
    validate(active)
    stage = Path(tempfile.mkdtemp(prefix=".p24-", dir=active.parent))
    identity = stage.stat()
    try:
        shutil.copytree(build, stage, symlinks=True, dirs_exist_ok=True)
        validate(stage)
        _activate(active, stage, backup)
    finally:
        # A failed reverse swap can leave the only old copy here.
        if stage.exists() and os.path.samestat(identity, stage.lstat()):
            shutil.rmtree(stage)


def rollback(active: Path, backup: Path) -> None:
    """Restore the backup, retaining the displaced frontend at the same backup path."""
    active, backup = map(_path, (active, backup))
    _locations(active, backup)
    validate(active)
    validate(backup)
    _activate(active, backup)
