# Skein Companion (P25)

Run from the checkout on macOS with Command Line Tools installed.

```sh
python3 -B fork/companion/install.py
python3 -B fork/companion/install.py status
python3 -B fork/companion/install.py update
```

The same script accepts `stop` (unload until login), `disable` (stay unloaded
across logins), `start` (enable and load), `restart` (reload), and `uninstall`.
Install and update both enable the watcher. Run update from the new checkout.
The installed script is at `~/Developer/Skein-Companion/install.py`.

The user LaunchAgent `com.max.skein-companion` checks at startup and every
four seconds. It starts a worker only while Launch Services sees the T3 app
or launchd reports the local T3 service running. Closing a window has no
effect. An authenticated HTTP restart replaces just the worker at the next
check. Fetch a fresh session after restart. No T3 or P24 files are changed.

The worker listens only on `127.0.0.1:18765`. Check `GET /v1/health` for
`name: skein-companion` and `api: 1` before using the extension. Treat absence
or mismatch as unavailable. `GET /v1/status` reports the latest watcher sample.
Only `t3code://app` and HTTP localhost or 127.0.0.1 origins with explicit ports
can request a token via `POST /v1/session`. This trusts local development
servers. Send it as a Bearer token to `POST /v1/restart`.

If the port is busy the watcher reports the error and retries on the next
check. Diagnostics are in `~/Library/Application Support/Skein Companion/`.
Uninstall retains the log and last state, removes the token and installed
scripts, and leaves unrelated files alone.

```sh
python3 -B -m unittest discover -s fork/companion
```
