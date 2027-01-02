# Skein Companion (P25–P30)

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
The desktop origin is `t3code://app`. For isolated development only, set
`SKEIN_COMPANION_DEV_ORIGIN` to one trusted loopback HTTP origin including its port.
If Electron strips Origin, run `python3 -B ~/Developer/Skein-Companion/install.py pair`
locally and enter the one-time code in Settings → Companion within two minutes.
Pair again after restarting Companion or reloading the window. The paired token
stays in memory. Keep credentials out of prompts and tool arguments.

## Management API

Outside an allowed origin, reads except health require a read or write bearer token.

- `GET /v1/health`
- `GET /v1/status`
- `GET /v1/manage/status` → `{ok, api, mcpCommand, read:true, write, lastError}`
- `GET /v1/manage/search?q=&project=&cwd=&environment=&kind=&callerProject=&callerCwd=&callerEnvironment=`
- `GET /v1/manage/get?id=&project=&cwd=&environment=`
- `GET /v1/manage/import-preview?project=&cwd=&environment=`
- `POST /v1/manage/import-preview` with optional `{items}`
- `GET /v1/manage/instructions?cwd=`
- `GET /v1/manage/instructions/diff?cwd=&left=&right=&path=&proposed=`
- `POST /v1/manage/extract` with `{text, authorized:true, project, cwd}`
- `GET /v1/manage/skills?cwd=&project=`
- `GET /v1/manage/skills/get?id=&cwd=&project=`
- `POST /v1/manage/skills/preview` with `{action, id?, path?, cwd?, project?, harness?, scope?, target?}`
- `GET /v1/manage/benchmarks?taskType=`
- `GET /v1/manage/feedback?task=`
- `GET /v1/manage/recommendations?taskType=`
- `POST /v1/manage/benchmarks/import-preview` with optional `{items, path}`

Write routes require `Authorization: Bearer` with the session token or the
token file at `~/Library/Application Support/Skein Companion/token`:

- `POST /v1/restart`
- `POST /v1/manage/write-check`
- `POST /v1/manage/write` with JSON `{text, project, cwd, environment?, kind?, share?, source?, id?}`
- `POST /v1/manage/delete` with `{id, project, cwd, environment?}`
- `POST /v1/manage/undo`
- `POST /v1/manage/import` with `{confirm:true, project, cwd, environment?, items?}`
- `POST /v1/manage/import-undo`
- `POST /v1/manage/extract-confirm` with `{confirm:true, authorized:true, candidates}`
- `POST /v1/manage/instructions/write` with `{confirm:true, cwd, path, content}`
- `POST /v1/manage/skills/apply` with `{action, confirm:true, id?, path?, cwd?, project?, harness?, scope?, target?}`
- `POST /v1/manage/benchmarks/import` with `{confirm:true, items?, path?, ids?}`
- `POST /v1/manage/feedback` with `{confirm:true, ...fields}` or `{confirm:true, items}`
- `POST /v1/manage/feedback/correct` with `{confirm:true, id, ...fields}`
- `POST /v1/manage/recommendations` with `{confirm:true, taskType, actualChoice?, ...}`

The settings page also accepts these aliases: `GET /v1/memory/search`,
`GET /v1/memory/item`, `POST /v1/memory/write`, `POST /v1/memory/delete`,
`POST /v1/memory/import-preview`, `POST /v1/memory/import`,
`POST /v1/memory/import-undo`, `GET /v1/instructions`,
`POST /v1/instructions/preview`, and `POST /v1/instructions/write`.
Kind names `preference`, `decision`, and `summary` map to the stored kinds.
Skills aliases: `GET /v1/skills?cwd=&project=`, `GET /v1/skills/item?id=`,
`POST /v1/skills/preview` with `{action, id?, path?, cwd?, project?}`, and
`POST /v1/skills/apply` with `{action, confirm:true, ...preview fields}`.
Skill actions are `install`, `update`, `sync`, `disable`, `enable`, and `remove`.
Inventory records source path, version, scope, and enabled state; missing
values are `unknown`. Disable and enable are preview-only in Companion. The desktop client applies
these changes through the official T3 settings command for the selected project or environment. Writes preview target paths and
same-name conflicts first, keep user modifications, and removing a shared
copy does not delete the original.

For install and sync, select a destination harness and a user or project scope.
Pass the returned `previewId` with the same action, source, destination and
scope when confirming. The desktop does this automatically. If the source or
destination changes, preview again. Older clients without a preview ID still
check conflicts at apply time but cannot detect a changed preview.

Local Worker feedback collection is off by default. In Settings → Companion →
Feedback, authorize one local project at a time. Only runs requested after
authorization can be collected. Turning collection off stops future reads and
keeps previous feedback. The collector checks the local T3 projection read-only
once a minute. It stores identifiers and execution metrics without copying
prompts or responses. Execution completion does not establish acceptance.
Unknown task types, rework and missing usage need separate evidence.
The project MCP does not need write permission for this.

P29 aliases: `GET /v1/benchmarks`, `GET /v1/feedback?task=`,
`GET /v1/recommendations?taskType=`, `POST /v1/benchmarks/import-preview`,
`POST /v1/benchmarks/import`, and `POST /v1/feedback/correct`.
Benchmarks import only from caller-supplied items or readable files already in
Companion home. Version and date are kept. Repeats are deduplicated. Missing
fields stay `unknown`. Feedback is aggregated by task, with a confirmed manual
correction path. Recommendations reuse P20 rules and record the suggested
model, alternatives, reasons, and the user's actual choice. This stage does
not change dispatch.

Search refuses a caller project/cwd/environment that does not match the
requested scope. Shared memory lives in `memory.json` under Companion home.
Records have a kind (`global_preference`, `project_decision`, `stage_summary`),
an explicit share scope, source, and created/updated times. Harness-private
memory is never read. Import preview reads P26 `records.json`, optional
`local-memory.json`, `{cwd}/.skein/project-memory.json`, and supplied P5
localStorage dumps. Originals stay in place. Instruction writes happen only
after a token and `confirm:true`.

## MCP command

T3 agents call Companion through a local MCP command server. Do not register
it here; add it later in T3 Tools after review:

```sh
python3 -B ~/Developer/Skein-Companion/mcp.py
```

Read tools: `companion_status`, `companion_search`, `companion_get`,
`companion_import_preview`, `companion_instructions`,
`companion_instructions_diff`, `companion_extract`, `companion_skills`,
`companion_skill_get`, `companion_skill_preview`, `companion_benchmarks`,
`companion_benchmark_import_preview`, `companion_feedback`,
`companion_recommendations`, `companion_route_worker`.

Write tools require `SKEIN_COMPANION_ALLOW_WRITE=1` and a write token.
These include `companion_write`, `companion_delete`,
`companion_import`, `companion_import_undo`, `companion_instructions_write`,
`companion_extract_confirm`, `companion_undo`, `companion_skill_apply`,
`companion_benchmark_import`, `companion_feedback_record`,
`companion_feedback_correct`, `companion_recommendation_record`.

MCP caller scope comes from `SKEIN_COMPANION_ENVIRONMENT`,
`SKEIN_COMPANION_PROJECT`, and `SKEIN_COMPANION_CWD` or the process cwd.
Model-supplied caller fields are ignored. Companion itself does not join T3
Connect.

If the port is busy the watcher reports the error and retries on the next
check. Diagnostics are in `~/Library/Application Support/Skein Companion/`.
Uninstall retains the log and last state, removes the token and installed
scripts, and leaves unrelated files alone.

```sh
python3 -B -m unittest discover -s fork/companion
```

## Routing new workers

In Settings → Companion → Worker routing, select a project, choose Suggest only
and expand MCP. In T3 Tools, scope the command above to that project with the
displayed `SKEIN_COMPANION_ENVIRONMENT`, `SKEIN_COMPANION_PROJECT` and
`SKEIN_COMPANION_CWD` values. Save Automatic to allow the main chat to use a
recommended target for selected task types. Save Off to remove the snapshot
and omit routing instructions from new desktop turns.

The desktop publishes changed model and quota data to `POST /v1/routing/snapshot`.
Snapshots and quota readings expire within 15 minutes. Resets require a new
reading. Auto prioritizes quality for hard tasks, price for easy tasks and
quota otherwise. Quality uses comparable benchmarks and known outcomes.
Economy uses reported prices. Speed uses active load. Ties require manual choice.

The read-only tool returns reasons, alternatives and an expiring target.
T3 handles dispatch. After a timeout check existing workers before retrying,
especially across sessions. With write authorization, record the original
`routingDecision` and actual choice via `companion_recommendation_record`,
then link feedback by child run ID. Mobile and unattended turns may lack
desktop instructions or current quota data.
