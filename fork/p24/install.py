"""Enroll the verified P22-D deployment once, or refresh the companion scripts."""
import filecmp
import os
from pathlib import Path
import plistlib
import shutil
import subprocess

from candidate import INITIAL_BASE, _git
from maintenance import BRANCH
from update import HOME, ROOT, STATE, configured, digest, installed, save

LABEL = "com.max.skein-p24"
BASE = "d7972a1638fae6a39398ae2016f1b15907c8d825"


def install():
    os.umask(0o077)
    folder = ROOT / "bin"
    folder.mkdir(parents=True, exist_ok=True)
    source = ROOT / "source"
    if not source.exists():
        _git(ROOT, "clone", "--single-branch", "--no-tags", "-b", BRANCH,
             "https://github.com/Xr810/Skein.git", str(source))
    _git(source, "merge-base", "--is-ancestor", BASE, "HEAD")
    if not STATE.exists():
        release = installed()
        active = Path(configured())
        reference = HOME / "Developer" / ("Skein-Projects-V2-P22D-0.1.18-" + BASE[:10])
        if (release["version"] != "0.1.18" or not INITIAL_BASE.startswith(release["commit"])
                or active.parent != HOME / "Developer" or not active.name.startswith("Skein-Projects-")
                or active == reference or not (reference / "index.html").is_file()):
            raise RuntimeError("Expected the verified P22-D installation")
        for file in reference.rglob("*"):
            if file.is_file() and not filecmp.cmp(file, active / file.relative_to(reference), shallow=False):
                raise RuntimeError(f"Unexpected frontend: {file}")
        save(dict(directory=str(active), status="current",
                  current=dict(release=release, head=BASE, digest=digest(active))))
    for name in ("candidate.py", "deploy.py", "maintenance.py", "update.py"):
        shutil.copyfile(Path(__file__).with_name(name), folder / name)
    path = HOME / "Library/LaunchAgents" / (LABEL + ".plist")
    path.parent.mkdir(parents=True, exist_ok=True)
    log = str(ROOT / "update.log")
    paths = [str(Path(shutil.which("corepack")).parent),
             str(HOME / ".nvm/versions/node/v22.23.2/bin"), "/opt/homebrew/bin",
             "/usr/bin", "/bin", "/usr/sbin", "/sbin"]
    path.write_bytes(plistlib.dumps(dict(
        Label=LABEL, ProgramArguments=["/usr/bin/python3", "-B", str(folder / "update.py")],
        RunAtLoad=True, StartInterval=900, WorkingDirectory=str(ROOT),
        StandardOutPath=log, StandardErrorPath=log, ProcessType="Background",
        EnvironmentVariables=dict(PATH=":".join(paths), GIT_TERMINAL_PROMPT="0"))))
    domain = f"gui/{os.getuid()}"
    if subprocess.run(["launchctl", "print", domain + "/" + LABEL],
                      capture_output=True).returncode == 0:
        subprocess.run(["launchctl", "bootout", domain + "/" + LABEL], check=True)
    subprocess.run(["launchctl", "bootstrap", domain, path], check=True)


if __name__ == "__main__":
    install()
