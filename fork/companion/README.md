# Skein Companion (P25/P26)

Run from the checkout on macOS with Command Line Tools installed.

```sh
python3 -B fork/companion/install.py
python3 -B fork/companion/install.py status
python3 -B fork/companion/install.py update
```

The same script accepts `stop` (unload until login), `disable` (stay unloaded
across logins), `start` (enable and load), `restart` (reload), and `uninstall`.
Install and update both enable the watcher. Run update from the new checkout.
The installed scripts are under `~/Developer/Skein-Companion/`.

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
servers. Send it as a Bearer token to write routes, including `POST /v1/restart`.

## Management API

Read routes accept loopback requests from an allowed Origin (or no Origin, for
local command clients). They do not require a token:

- `GET /v1/health`
- `GET /v1/status`
- `GET /v1/manage/status` → `{ok, api, mcpCommand, read:true, write, lastError}`
- `GET /v1/manage/search?q=&project=&cwd=&callerProject=&callerCwd=`

Write routes require `Authorization: Bearer` with the session token or the
token file at `~/Library/Application Support/Skein Companion/token`:

- `POST /v1/restart`
- `POST /v1/manage/write-check`
- `POST /v1/manage/write` with JSON `{text, project, cwd, id?}`

Search refuses a caller project/cwd that does not match the requested scope.
P26 stores a small `records.json` under Companion home so a phone-originated
Mac thread can retrieve a known record. P27 replaces that store.

## MCP command

T3 agents call Companion through a local MCP command server. Do not register
it here; add it later in T3 Tools after review:

```sh
python3 -B ~/Developer/Skein-Companion/mcp.py
```

Tools: `companion_status` and `companion_search` are reads. `companion_write`
requires the local write token. Companion itself does not join T3 Connect.

If the port is busy the watcher reports the error and retries on the next
check. Diagnostics are in `~/Library/Application Support/Skein Companion/`.
Uninstall retains the log and last state, removes the token and installed
scripts, and leaves unrelated files alone.

```sh
python3 -B -m unittest discover -s fork/companion
```
