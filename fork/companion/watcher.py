"""Reconcile the HTTP worker with the local T3 app and launchd job."""
from contextlib import contextmanager
import fcntl
import json
import os
from pathlib import Path
import re
import select
import signal
import subprocess
import sys
import threading

from companion import HOME, HOST, PORT, save

BUNDLE = "com.t3tools.t3code"


def frontend():
    try:
        settings = Path.home() / ".t3/userdata/desktop-settings.json"
        custom = json.loads(settings.read_text()).get("customFrontend")
        return "skein" if custom else "official"
    except FileNotFoundError:
        return "official"
    except (OSError, ValueError, AttributeError):
        return "unknown"


def detect():
    app = subprocess.check_output(
        ["/usr/bin/lsappinfo", "find", "bundleID=" + BUNDLE], timeout=3).strip()
    job = subprocess.run(
        ["/bin/launchctl", "print", f"gui/{os.getuid()}/{BUNDLE}.service"],
        capture_output=True, text=True, timeout=3)
    service = job.returncode == 0 and bool(re.search(r"^\t?state = running$", job.stdout, re.M))
    return bool(app and app != b"()"), service


@contextmanager
def lock():
    with (HOME / "watcher.lock").open("a") as file:
        try:
            fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SystemExit("Companion watcher already running")
        yield


class Watcher:
    def __init__(self):
        self.child = None
        self.state = {}

    def record(self, **changes):
        state = dict(self.state, **changes)
        if state != self.state:
            save(HOME / "state.json", json.dumps(state).encode())
            self.state = state
            if changes.get("lastError"):
                print(changes["lastError"], file=sys.stderr, flush=True)

    def stop(self):
        if self.child:
            self.child.stdin.close()
            try:
                self.child.wait(timeout=3)
            except subprocess.TimeoutExpired:
                self.child.kill()
                self.child.wait()
            self.child.stdout.close()
            self.child = None
        (HOME / "read-token").unlink(missing_ok=True)
        (HOME / "token").unlink(missing_ok=True)
        self.record(companion="stopped")

    def reconcile(self):
        app, service = detect()
        self.record(t3App=app, t3Service=service, shouldRun=app or service, frontend=frontend(),
                    port=PORT, lastError=self.state.get("lastError"))
        if not (app or service):
            self.stop()
            self.record(lastError=None)
            return
        if self.child:
            if self.child.poll() is None:
                self.record(lastError=None)
                return
            self.stop()
        self.child = subprocess.Popen(
            [sys.executable, "-B", str(Path(__file__).with_name("companion.py"))],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        if not select.select([self.child.stdout], [], [], 5)[0]:
            self.stop()
            self.record(lastError="Companion startup timed out")
            return
        message = self.child.stdout.readline().decode(errors="replace").strip()
        if message != "ready":
            self.stop()
            self.record(lastError=message or f"Cannot start on {HOST}:{PORT}. Check companion.log")
        else:
            self.record(companion="running", lastError=None)


def main():
    HOME.mkdir(mode=0o700, parents=True, exist_ok=True)
    done = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: done.set())
    with lock():
        watcher = Watcher()
        try:
            while not done.is_set():
                try:
                    watcher.reconcile()
                except (OSError, subprocess.SubprocessError) as error:
                    watcher.record(lastError=str(error))
                done.wait(4)
        finally:
            watcher.stop()


if __name__ == "__main__":
    main()
