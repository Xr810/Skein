import {
  COMPANION_BASE_URL,
  companionFetch,
  COMPANION_FETCH_TIMEOUT_MS,
  checkCompanionWriteAccess,
  companionTimeoutSignal,
  isCompanionRecord,
  readCompanionErrorMessage,
  readCompanionJson,
  readCompanionOptionalString,
  requestCompanionSession,
  type CompanionFetch,
  type CompanionWriteCheckResult,
} from "./companionSettings.logic";

export const COMPANION_MEMORY_KINDS = ["preference", "decision", "summary"] as const;
export const COMPANION_MEMORY_SHARES = ["private", "project", "global"] as const;

export type CompanionMemoryKind = (typeof COMPANION_MEMORY_KINDS)[number];
export type CompanionMemoryShare = (typeof COMPANION_MEMORY_SHARES)[number];

export type CompanionMemoryItem = {
  readonly id: string;
  readonly kind: CompanionMemoryKind | null;
  readonly text: string;
  readonly project: string | null;
  readonly cwd: string | null;
  readonly share: CompanionMemoryShare | null;
  readonly source: string | null;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
};

export type CompanionMemoryImportCandidate = {
  readonly id: string;
  readonly kind: CompanionMemoryKind | null;
  readonly text: string;
  readonly source: string | null;
  readonly duplicate: boolean;
};

export type CompanionInstructionSource = {
  readonly path: string;
  readonly name: string;
  readonly text: string | null;
  readonly exists: boolean;
};

export type CompanionInstructionConflict = {
  readonly id: string;
  readonly summary: string;
  readonly paths: readonly string[];
};

export type CompanionInstructionsView = {
  readonly sources: readonly CompanionInstructionSource[];
  readonly conflicts: readonly CompanionInstructionConflict[];
  readonly diff: string | null;
};

export type CompanionExtrasView<T> =
  | { readonly state: "ready"; readonly data: T }
  | { readonly state: "missing" }
  | { readonly state: "unavailable" }
  | { readonly state: "error"; readonly message?: string };

export type CompanionMemoryWriteResult =
  | { readonly ok: true; readonly item: CompanionMemoryItem | null }
  | {
      readonly ok: false;
      readonly code: "unavailable" | "session" | "forbidden" | "missing" | "write" | "invalid";
      readonly message?: string;
    };

export type CompanionInstructionWriteResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code:
        | "unavailable"
        | "session"
        | "forbidden"
        | "missing"
        | "write"
        | "unconfirmed"
        | "check";
      readonly message?: string;
    };

export type CompanionMemoryScope = {
  readonly q?: string;
  readonly project?: string;
  readonly cwd?: string;
  readonly kind?: CompanionMemoryKind | "";
};

function trimToNull(value: unknown): string | null {
  const text = readCompanionOptionalString(value)?.trim();
  return text ? text : null;
}

function readBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

export function parseCompanionMemoryKind(value: unknown): CompanionMemoryKind | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase().replace(/[_ ]+/g, "-");
  if (
    normalized === "preference" ||
    normalized === "global" ||
    normalized === "global-preference"
  ) {
    return "preference";
  }
  if (normalized === "decision" || normalized === "project-decision") return "decision";
  if (normalized === "summary" || normalized === "stage-summary") return "summary";
  return null;
}

function parseCompanionMemoryShare(value: unknown): CompanionMemoryShare | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === "private" || normalized === "project" || normalized === "global") {
    return normalized;
  }
  if (normalized === "shared") return "project";
  return null;
}

function readMemorySource(value: unknown): string | null {
  const text = trimToNull(value);
  if (text) return text;
  if (!isCompanionRecord(value)) return null;
  return (
    trimToNull(value.path) ??
    trimToNull(value.file) ??
    trimToNull(value.harness) ??
    trimToNull(value.kind) ??
    trimToNull(value.label) ??
    trimToNull(value.origin)
  );
}

function readMemoryText(value: Record<string, unknown>): string | null {
  return trimToNull(value.text) ?? trimToNull(value.body) ?? trimToNull(value.content);
}

export function parseCompanionMemoryItem(value: unknown): CompanionMemoryItem | null {
  if (!isCompanionRecord(value)) return null;
  const id = trimToNull(value.id);
  const text = readMemoryText(value);
  if (!id || text === null) return null;
  return {
    id,
    kind: parseCompanionMemoryKind(value.kind),
    text,
    project: trimToNull(value.project),
    cwd: trimToNull(value.cwd),
    share: parseCompanionMemoryShare(value.share),
    source: readMemorySource(value.source) ?? trimToNull(value.origin),
    createdAt: trimToNull(value.createdAt) ?? trimToNull(value.created),
    updatedAt: trimToNull(value.updatedAt) ?? trimToNull(value.updated),
  };
}

function readArrayField(value: unknown, keys: readonly string[]): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (!isCompanionRecord(value)) return null;
  for (const key of keys) {
    if (Array.isArray(value[key])) return value[key] as unknown[];
  }
  return null;
}

export function parseCompanionMemorySearch(value: unknown): CompanionMemoryItem[] | null {
  if (isCompanionRecord(value) && value.ok === false) return null;
  const rows = readArrayField(value, ["results", "items", "records", "memories"]);
  if (rows === null) return isCompanionRecord(value) && value.ok === true ? [] : null;
  return rows.flatMap((row) => {
    const item = parseCompanionMemoryItem(row);
    return item ? [item] : [];
  });
}

function parseCompanionMemoryItemPayload(value: unknown): CompanionMemoryItem | null {
  if (!isCompanionRecord(value) || value.ok === false) return parseCompanionMemoryItem(value);
  return (
    parseCompanionMemoryItem(value.item) ??
    parseCompanionMemoryItem(value.record) ??
    parseCompanionMemoryItem(value.memory) ??
    parseCompanionMemoryItem(value)
  );
}

export function parseCompanionMemoryImportPreview(
  value: unknown,
): CompanionMemoryImportCandidate[] | null {
  if (isCompanionRecord(value) && value.ok === false) return null;
  const rows = readArrayField(value, ["candidates", "items", "results", "preview"]);
  if (rows === null) return isCompanionRecord(value) && value.ok === true ? [] : null;
  return rows.flatMap((row, index) => {
    if (!isCompanionRecord(row)) return [];
    const text = readMemoryText(row);
    if (text === null) return [];
    const id = trimToNull(row.id) ?? `candidate-${index + 1}`;
    return [
      {
        id,
        kind: parseCompanionMemoryKind(row.kind),
        text,
        source: readMemorySource(row.source) ?? trimToNull(row.origin) ?? trimToNull(row.path),
        duplicate: readBoolean(row.duplicate) === true || readBoolean(row.deduped) === true,
      },
    ];
  });
}

function instructionName(path: string, name: string | null): string {
  if (name) return name;
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function parseCompanionInstructionSource(value: unknown): CompanionInstructionSource | null {
  if (typeof value === "string") {
    const path = value.trim();
    return path ? { path, name: instructionName(path, null), text: null, exists: true } : null;
  }
  if (!isCompanionRecord(value)) return null;
  const path = trimToNull(value.path) ?? trimToNull(value.file) ?? trimToNull(value.name);
  if (!path) return null;
  const exists = readBoolean(value.exists);
  return {
    path,
    name: instructionName(path, trimToNull(value.name)),
    text: trimToNull(value.text) ?? trimToNull(value.content),
    exists: exists ?? true,
  };
}

function parseCompanionInstructionConflict(
  value: unknown,
  index: number,
): CompanionInstructionConflict | null {
  if (typeof value === "string") {
    const summary = value.trim();
    return summary ? { id: `conflict-${index + 1}`, summary, paths: [] } : null;
  }
  if (!isCompanionRecord(value)) return null;
  const summary =
    trimToNull(value.summary) ??
    trimToNull(value.message) ??
    trimToNull(value.reason) ??
    trimToNull(value.text) ??
    trimToNull(value.kind);
  const paths = Array.isArray(value.paths)
    ? value.paths.flatMap((path) => {
        const text = trimToNull(path);
        return text ? [text] : [];
      })
    : [trimToNull(value.path), trimToNull(value.left), trimToNull(value.right)].flatMap((path) =>
        path ? [path] : [],
      );
  if (!summary && paths.length === 0) return null;
  return {
    id: trimToNull(value.id) ?? `conflict-${index + 1}`,
    summary: summary ?? paths.join(" · "),
    paths,
  };
}

function readDiffText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return value.trim().length > 0 ? value : null;
}

function readDiff(value: unknown): string | null {
  const text = readDiffText(value);
  if (text) return text;
  if (!isCompanionRecord(value)) return null;
  return (
    readDiffText(value.diff) ??
    readDiffText(value.preview) ??
    readDiffText(value.patch) ??
    readDiffText(value.unifiedDiff) ??
    readDiffText(value.text)
  );
}

export function parseCompanionInstructions(value: unknown): CompanionInstructionsView | null {
  if (!isCompanionRecord(value) || value.ok === false) return null;
  const sourceRows = readArrayField(value, ["sources", "files", "instructions"]) ?? [];
  const conflictRows = readArrayField(value, ["conflicts", "conflict"]) ?? [];
  return {
    sources: sourceRows.flatMap((row) => {
      const source = parseCompanionInstructionSource(row);
      return source ? [source] : [];
    }),
    conflicts: conflictRows.flatMap((row, index) => {
      const conflict = parseCompanionInstructionConflict(row, index);
      return conflict ? [conflict] : [];
    }),
    diff: readDiff(value),
  };
}

export function companionMemorySearchPath(scope: CompanionMemoryScope): string {
  const params = new URLSearchParams();
  const query = scope.q?.trim();
  const project = scope.project?.trim();
  const cwd = scope.cwd?.trim();
  if (query) params.set("q", query);
  if (project) params.set("project", project);
  if (cwd) params.set("cwd", cwd);
  if (scope.kind) params.set("kind", scope.kind);
  const encoded = params.toString();
  return encoded ? `/v1/memory/search?${encoded}` : "/v1/memory/search";
}

function companionMemoryItemPath(id: string): string {
  return `/v1/memory/item?id=${encodeURIComponent(id)}`;
}

function companionInstructionsPath(cwd: string): string {
  const trimmed = cwd.trim();
  return trimmed ? `/v1/instructions?cwd=${encodeURIComponent(trimmed)}` : "/v1/instructions";
}

type CompanionHttpResult =
  | { readonly ok: true; readonly status: number; readonly body: unknown }
  | { readonly ok: false; readonly status: number | null; readonly body: unknown };

async function companionRequest(
  fetchImpl: CompanionFetch,
  path: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<CompanionHttpResult> {
  const signal = companionTimeoutSignal(timeoutMs);
  try {
    const response = await fetchImpl(`${COMPANION_BASE_URL}${path}`, {
      ...init,
      ...(signal ? { signal } : {}),
    });
    return { ok: response.ok, status: response.status, body: await readCompanionJson(response) };
  } catch {
    return { ok: false, status: null, body: null };
  }
}

function extrasFromRead<T>(
  result: CompanionHttpResult,
  parse: (value: unknown) => T | null,
): CompanionExtrasView<T> {
  if (result.status === 404) return { state: "missing" };
  if (result.status === null) return { state: "unavailable" };
  if (!result.ok) {
    const message = readCompanionErrorMessage(result.body);
    return { state: "error", ...(message ? { message } : {}) };
  }
  const data = parse(result.body);
  if (data === null) return { state: "unavailable" };
  return { state: "ready", data };
}

function writeFailure(
  result: CompanionHttpResult,
): Extract<CompanionMemoryWriteResult, { ok: false }> {
  const message = readCompanionErrorMessage(result.body);
  if (result.status === null) return { ok: false, code: "unavailable" };
  if (result.status === 404) return { ok: false, code: "missing", ...(message ? { message } : {}) };
  if (result.status === 401 || result.status === 403) {
    return { ok: false, code: "forbidden", ...(message ? { message } : {}) };
  }
  return { ok: false, code: "write", ...(message ? { message } : {}) };
}

async function getCompanionRead(
  fetchImpl: CompanionFetch,
  path: string,
  timeoutMs: number,
): Promise<CompanionHttpResult> {
  return companionRequest(
    fetchImpl,
    path,
    { method: "GET", headers: { Accept: "application/json" } },
    timeoutMs,
  );
}

async function postCompanionJson(
  fetchImpl: CompanionFetch,
  path: string,
  body: unknown,
  timeoutMs: number,
  token?: string,
): Promise<CompanionHttpResult> {
  return companionRequest(
    fetchImpl,
    path,
    {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    },
    timeoutMs,
  );
}

/** Preview POSTs stay reads: try without a token, then retry with a session if refused. */
async function postCompanionPreview(
  fetchImpl: CompanionFetch,
  path: string,
  body: unknown,
  timeoutMs: number,
): Promise<CompanionHttpResult> {
  const first = await postCompanionJson(fetchImpl, path, body, timeoutMs);
  if (first.status !== 401 && first.status !== 403) return first;
  const session = await requestCompanionSession(fetchImpl, timeoutMs);
  if (!session.ok) return first;
  return postCompanionJson(fetchImpl, path, body, timeoutMs, session.token);
}

async function postCompanionWrite(
  fetchImpl: CompanionFetch,
  path: string,
  body: unknown,
  timeoutMs: number,
): Promise<CompanionHttpResult | CompanionMemoryWriteResult> {
  const session = await requestCompanionSession(fetchImpl, timeoutMs);
  if (!session.ok) return session;
  return postCompanionJson(fetchImpl, path, body, timeoutMs, session.token);
}

function isWriteResult(
  value: CompanionHttpResult | CompanionMemoryWriteResult,
): value is CompanionMemoryWriteResult {
  return "code" in value || ("ok" in value && value.ok === false && !("status" in value));
}

export async function fetchCompanionMemorySearch(
  scope: CompanionMemoryScope,
  fetchImpl: CompanionFetch = companionFetch,
  timeoutMs = COMPANION_FETCH_TIMEOUT_MS,
): Promise<CompanionExtrasView<CompanionMemoryItem[]>> {
  return extrasFromRead(
    await getCompanionRead(fetchImpl, companionMemorySearchPath(scope), timeoutMs),
    parseCompanionMemorySearch,
  );
}

export async function fetchCompanionMemoryItem(
  id: string,
  fetchImpl: CompanionFetch = companionFetch,
  timeoutMs = COMPANION_FETCH_TIMEOUT_MS,
): Promise<CompanionExtrasView<CompanionMemoryItem>> {
  const trimmed = id.trim();
  if (!trimmed) return { state: "error" };
  return extrasFromRead(
    await getCompanionRead(fetchImpl, companionMemoryItemPath(trimmed), timeoutMs),
    parseCompanionMemoryItemPayload,
  );
}

export async function fetchCompanionInstructions(
  cwd: string,
  fetchImpl: CompanionFetch = companionFetch,
  timeoutMs = COMPANION_FETCH_TIMEOUT_MS,
): Promise<CompanionExtrasView<CompanionInstructionsView>> {
  return extrasFromRead(
    await getCompanionRead(fetchImpl, companionInstructionsPath(cwd), timeoutMs),
    parseCompanionInstructions,
  );
}

export async function previewCompanionMemoryImport(
  scope: { readonly project?: string; readonly cwd?: string },
  fetchImpl: CompanionFetch = companionFetch,
  timeoutMs = COMPANION_FETCH_TIMEOUT_MS,
): Promise<CompanionExtrasView<CompanionMemoryImportCandidate[]>> {
  return extrasFromRead(
    await postCompanionPreview(
      fetchImpl,
      "/v1/memory/import-preview",
      { project: scope.project?.trim() || undefined, cwd: scope.cwd?.trim() || undefined },
      timeoutMs,
    ),
    parseCompanionMemoryImportPreview,
  );
}

export async function previewCompanionInstructions(
  cwd: string,
  fetchImpl: CompanionFetch = companionFetch,
  timeoutMs = COMPANION_FETCH_TIMEOUT_MS,
  proposed?: { readonly path: string; readonly content: string },
): Promise<CompanionExtrasView<CompanionInstructionsView>> {
  const path = proposed?.path.trim();
  return extrasFromRead(
    await postCompanionPreview(
      fetchImpl,
      "/v1/instructions/preview",
      {
        cwd: cwd.trim(),
        ...(path ? { path, proposed: proposed?.content ?? "" } : {}),
      },
      timeoutMs,
    ),
    parseCompanionInstructions,
  );
}

export async function writeCompanionMemory(
  input: {
    readonly kind: CompanionMemoryKind;
    readonly text: string;
    readonly project?: string;
    readonly cwd?: string;
    readonly share: CompanionMemoryShare;
    readonly id?: string;
  },
  options: { readonly fetchImpl?: CompanionFetch; readonly timeoutMs?: number } = {},
): Promise<CompanionMemoryWriteResult> {
  const text = input.text.trim();
  if (!text) return { ok: false, code: "invalid" };
  const fetchImpl = options.fetchImpl ?? companionFetch;
  const timeoutMs = options.timeoutMs ?? COMPANION_FETCH_TIMEOUT_MS;
  const posted = await postCompanionWrite(
    fetchImpl,
    "/v1/memory/write",
    {
      kind: input.kind,
      text,
      project: input.project?.trim() || undefined,
      cwd: input.cwd?.trim() || undefined,
      share: input.share,
      ...(input.id?.trim() ? { id: input.id.trim() } : {}),
    },
    timeoutMs,
  );
  if (isWriteResult(posted)) return posted;
  if (!posted.ok || (isCompanionRecord(posted.body) && posted.body.ok === false)) {
    return writeFailure(posted);
  }
  return { ok: true, item: parseCompanionMemoryItemPayload(posted.body) };
}

export async function deleteCompanionMemory(
  id: string,
  options: { readonly fetchImpl?: CompanionFetch; readonly timeoutMs?: number } = {},
): Promise<CompanionMemoryWriteResult> {
  const trimmed = id.trim();
  if (!trimmed) return { ok: false, code: "invalid" };
  const fetchImpl = options.fetchImpl ?? companionFetch;
  const timeoutMs = options.timeoutMs ?? COMPANION_FETCH_TIMEOUT_MS;
  const posted = await postCompanionWrite(
    fetchImpl,
    "/v1/memory/delete",
    { id: trimmed },
    timeoutMs,
  );
  if (isWriteResult(posted)) return posted;
  if (!posted.ok || (isCompanionRecord(posted.body) && posted.body.ok === false)) {
    return writeFailure(posted);
  }
  return { ok: true, item: null };
}

export async function importCompanionMemory(
  input: {
    readonly project?: string;
    readonly cwd?: string;
    readonly ids: readonly string[];
  },
  options: { readonly fetchImpl?: CompanionFetch; readonly timeoutMs?: number } = {},
): Promise<CompanionMemoryWriteResult> {
  const ids = input.ids.map((id) => id.trim()).filter((id) => id.length > 0);
  if (ids.length === 0) return { ok: false, code: "invalid" };
  const fetchImpl = options.fetchImpl ?? companionFetch;
  const timeoutMs = options.timeoutMs ?? COMPANION_FETCH_TIMEOUT_MS;
  const posted = await postCompanionWrite(
    fetchImpl,
    "/v1/memory/import",
    {
      project: input.project?.trim() || undefined,
      cwd: input.cwd?.trim() || undefined,
      ids,
      confirm: true,
    },
    timeoutMs,
  );
  if (isWriteResult(posted)) return posted;
  if (!posted.ok || (isCompanionRecord(posted.body) && posted.body.ok === false)) {
    return writeFailure(posted);
  }
  return { ok: true, item: null };
}

export async function undoCompanionMemoryImport(
  options: { readonly fetchImpl?: CompanionFetch; readonly timeoutMs?: number } = {},
): Promise<CompanionMemoryWriteResult> {
  const fetchImpl = options.fetchImpl ?? companionFetch;
  const timeoutMs = options.timeoutMs ?? COMPANION_FETCH_TIMEOUT_MS;
  const posted = await postCompanionWrite(fetchImpl, "/v1/memory/import-undo", {}, timeoutMs);
  if (isWriteResult(posted)) return posted;
  if (!posted.ok || (isCompanionRecord(posted.body) && posted.body.ok === false)) {
    return writeFailure(posted);
  }
  return { ok: true, item: null };
}

/**
 * Instruction files stay untouched unless the user confirmed and the write check
 * succeeded. The write route is never called without a session token.
 */
export async function writeCompanionInstructions(
  input: {
    readonly cwd: string;
    readonly path: string;
    readonly content: string;
    readonly confirmed: boolean;
  },
  options: { readonly fetchImpl?: CompanionFetch; readonly timeoutMs?: number } = {},
): Promise<CompanionInstructionWriteResult> {
  if (!input.confirmed) return { ok: false, code: "unconfirmed" };
  const cwd = input.cwd.trim();
  const path = input.path.trim();
  if (!cwd || !path) return { ok: false, code: "write" };
  const fetchImpl = options.fetchImpl ?? companionFetch;
  const timeoutMs = options.timeoutMs ?? COMPANION_FETCH_TIMEOUT_MS;
  const check: CompanionWriteCheckResult = await checkCompanionWriteAccess({
    fetchImpl,
    timeoutMs,
  });
  if (!check.ok) {
    return {
      ok: false,
      code: check.code === "missing" ? "missing" : check.code === "write" ? "check" : check.code,
      ...(check.message ? { message: check.message } : {}),
    };
  }
  const session = await requestCompanionSession(fetchImpl, timeoutMs);
  if (!session.ok) return session;
  const posted = await postCompanionJson(
    fetchImpl,
    "/v1/instructions/write",
    { cwd, path, content: input.content, confirm: true },
    timeoutMs,
    session.token,
  );
  if (!posted.ok || (isCompanionRecord(posted.body) && posted.body.ok === false)) {
    const failure = writeFailure(posted);
    return {
      ok: false,
      code: failure.code === "invalid" ? "write" : failure.code,
      ...(failure.message ? { message: failure.message } : {}),
    };
  }
  return { ok: true };
}
