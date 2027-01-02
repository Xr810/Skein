"""Install or manage the optional per-user Skein Companion LaunchAgent."""
import argparse
import http.client
import json
import os
from pathlib import Path
import plistlib
import subprocess

import routing_store
from companion import API, HOME, HOST, MCP_COMMAND, PORT, VERSION, allowed, save

LABEL = "com.max.skein-companion"
DOMAIN = f"gui/{os.getuid()}"
TARGET = DOMAIN + "/" + LABEL
ROOT = Path.home() / "Developer/Skein-Companion"
PLIST = Path.home() / "Library/LaunchAgents" / (LABEL + ".plist")
MARKER = ".skein-companion"
FILES = ("companion.py", "watcher.py", "install.py", "mcp.py", "store.py",
         "importer.py", "instructions.py", "extract.py", "skills.py",
         "evals.py", "recommend.py", "routing_store.py", "router.py")


def launch(*args, check=True):
    return subprocess.run(["/bin/launchctl", *args], check=check, timeout=20,
                          stdout=subprocess.DEVNULL, stderr=None if check else subprocess.DEVNULL)


def loaded():
    return launch("print", TARGET, check=False).returncode == 0


def stop():
    if loaded():
        launch("bootout", "--wait", TARGET)


def start():
    if not PLIST.is_file():
        raise SystemExit("Run install first")
    launch("enable", TARGET)
    if not loaded():
        launch("bootstrap", DOMAIN, PLIST)


def install():
    source = Path(__file__).resolve().parent
    ROOT.mkdir(parents=True, exist_ok=True)
    HOME.mkdir(parents=True, exist_ok=True, mode=0o700)
    PLIST.parent.mkdir(parents=True, exist_ok=True)
    log = str(HOME / "companion.log")
    config = dict(Label=LABEL, RunAtLoad=True, KeepAlive=True, ProcessType="Background",
                  ProgramArguments=["/usr/bin/python3", "-B", str(ROOT / "watcher.py")],
                  StandardOutPath=log, StandardErrorPath=log)
    dev_origin = os.environ.get("SKEIN_COMPANION_DEV_ORIGIN")
    if dev_origin:
        if not allowed(dev_origin):
            raise SystemExit("Expected an exact HTTP loopback origin with a port")
        config["EnvironmentVariables"] = {"SKEIN_COMPANION_DEV_ORIGIN": dev_origin}
    copies = {name: (source / name).read_bytes() for name in FILES}
    if not (ROOT / MARKER).exists() and any((ROOT / name).exists() for name in FILES):
        raise SystemExit(f"Refusing to overwrite unmanaged files in {ROOT}")
    stop()
    save(ROOT / MARKER, LABEL.encode())
    for name, contents in copies.items():
        save(ROOT / name, contents)
    save(PLIST, plistlib.dumps(config))
    start()


def status():
    running = loaded()
    try:
        state = json.loads((HOME / "state.json").read_text())
    except (OSError, ValueError):
        state = {}
    result = dict(state, watcher="loaded" if running else "unloaded", companion="stopped",
                  api=API, version=VERSION, port=PORT, mcpCommand=MCP_COMMAND)
    if running:
        connection = http.client.HTTPConnection(HOST, PORT, timeout=2)
        try:
            connection.request("GET", "/v1/health")
            health = json.loads(connection.getresponse().read(4096))
            if health.get("name") != "skein-companion" or health.get("api") != API:
                raise ValueError("Unexpected service or incompatible API")
            secret = (HOME / "read-token").read_text().strip()
            connection.request("GET", "/v1/status", headers={"Authorization": "Bearer " + secret})
            result.update(json.loads(connection.getresponse().read(4096)))
        except (OSError, ValueError, AttributeError, TypeError, http.client.HTTPException) as error:
            if state.get("shouldRun") or not isinstance(error, ConnectionRefusedError):
                result["lastError"] = state.get("lastError") or str(error)
        finally:
            connection.close()
    print(json.dumps(result))


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", nargs="?", default="install", choices=[
        "install", "update", "start", "stop", "restart", "disable", "uninstall", "status", "pair"])
    command = parser.parse_args().command
    if command in ("install", "update"):
        install()
    elif command == "pair":
        print(routing_store.issue_code(HOME))
    elif command == "status":
        status()
    elif command == "start":
        start()
    else:
        stop()
        if command == "restart":
            start()
        elif command == "disable":
            launch("disable", TARGET)
        elif command == "uninstall":
            PLIST.unlink(missing_ok=True)
            if (ROOT / MARKER).is_file():
                for name in (*FILES, MARKER):
                    (ROOT / name).unlink(missing_ok=True)
                if not any(ROOT.iterdir()):
                    ROOT.rmdir()
            (HOME / "pair.json").unlink(missing_ok=True)
            (HOME / "read-token").unlink(missing_ok=True)
            (HOME / "token").unlink(missing_ok=True)


if __name__ == "__main__":
    main()
