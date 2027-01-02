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
import type { CompanionExtrasView } from "./companionMemory.logic";

export const COMPANION_SKILL_ACTIONS = [
  "install",
  "update",
  "sync",
  "disable",
  "enable",
  "remove",
] as const;

export type CompanionSkillAction = (typeof COMPANION_SKILL_ACTIONS)[number];

export type CompanionSkillItem = {
  readonly id: string;
  readonly name: string | null;
  readonly source: string | null;
  readonly version: string | null;
  readonly scope: string | null;
  readonly enabled: boolean | null;
  readonly path: string | null;
  readonly harness: string | null;
  readonly originalPath?: string;
};

export type CompanionSkillConflict = {
  readonly id: string;
  readonly name: string | null;
  readonly path: string | null;
  readonly summary: string;
};

export type CompanionSkillPreview = {
  readonly action: CompanionSkillAction | null;
  readonly targetPath: string | null;
  readonly conflicts: readonly CompanionSkillConflict[];
  readonly summary: string | null;
  readonly allowed: boolean | null;
  readonly previewId: string | null;
  readonly originalPath: string | null;
  readonly sourceVersion: string | null;
};

export type CompanionSkillScope = {
  readonly cwd?: string;
  readonly project?: string;
};

export type CompanionSkillPreviewInput = CompanionSkillScope & {
  readonly action: CompanionSkillAction;
  readonly harness?: string;
  readonly scope?: "user" | "project";
  readonly previewId?: string;
  readonly id?: string;
  readonly path?: string;
};

export type CompanionSkillWriteResult =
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
        | "check"
        | "invalid";
      readonly message?: string;
    };

function trimToNull(value: unknown): string | null {
  const text = readCompanionOptionalString(value)?.trim();
  return text ? text : null;
}

function readBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function readArrayField(value: unknown, keys: readonly string[]): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (!isCompanionRecord(value)) return null;
  for (const key of keys) {
    if (Array.isArray(value[key])) return value[key] as unknown[];
  }
  return null;
}

function parseCompanionSkillAction(value: unknown): CompanionSkillAction | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  return COMPANION_SKILL_ACTIONS.find((action) => action === normalized) ?? null;
}

export function parseCompanionSkillEnabled(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (
    normalized === "enabled" ||
    normalized === "on" ||
    normalized === "true" ||
    normalized === "yes"
  ) {
    return true;
  }
  if (
    normalized === "disabled" ||
    normalized === "off" ||
    normalized === "false" ||
    normalized === "no"
  ) {
    return false;
  }
  return null;
}

function readSkillSource(value: unknown): string | null {
  const text = trimToNull(value);
  if (text) return text;
  if (!isCompanionRecord(value)) return null;
  return (
    trimToNull(value.path) ??
    trimToNull(value.file) ??
    trimToNull(value.harness) ??
    trimToNull(value.kind) ??
    trimToNull(value.label) ??
    trimToNull(value.origin) ??
    trimToNull(value.name)
  );
}

function skillIdentity(value: Record<string, unknown>): string | null {
  return trimToNull(value.id) ?? trimToNull(value.path) ?? trimToNull(value.name);
}

export function parseCompanionSkillItem(value: unknown): CompanionSkillItem | null {
  if (!isCompanionRecord(value)) return null;
  const id = skillIdentity(value);
  if (!id) return null;
  return {
    id,
    name: trimToNull(value.name) ?? trimToNull(value.displayName),
    source:
      readSkillSource(value.source) ??
      trimToNull(value.sourcePath) ??
      trimToNull(value.origin) ??
      trimToNull(value.harness),
    version: trimToNull(value.version),
    scope: trimToNull(value.scope),
    enabled: parseCompanionSkillEnabled(value.enabled),
    path: trimToNull(value.path) ?? trimToNull(value.file),
    harness: trimToNull(value.harness),
    ...(typeof value.originalPath === "string" ? { originalPath: value.originalPath } : {}),
  };
}

function parseCompanionSkillItemPayload(value: unknown): CompanionSkillItem | null {
  if (!isCompanionRecord(value) || value.ok === false) return parseCompanionSkillItem(value);
  return (
    parseCompanionSkillItem(value.item) ??
    parseCompanionSkillItem(value.skill) ??
    parseCompanionSkillItem(value.record) ??
    parseCompanionSkillItem(value)
  );
}

export function parseCompanionSkillList(value: unknown): CompanionSkillItem[] | null {
  if (isCompanionRecord(value) && value.ok === false) return null;
  const rows = readArrayField(value, ["skills", "items", "results", "records"]);
  if (rows === null) return isCompanionRecord(value) && value.ok === true ? [] : null;
  return rows.flatMap((row) => {
    const item = parseCompanionSkillItem(row);
    return item ? [item] : [];
  });
}

function parseCompanionSkillConflict(value: unknown, index: number): CompanionSkillConflict | null {
  if (typeof value === "string") {
    const summary = value.trim();
    return summary ? { id: `conflict-${index + 1}`, name: null, path: null, summary } : null;
  }
  if (!isCompanionRecord(value)) return null;
  const name = trimToNull(value.name) ?? trimToNull(value.skill);
  const path = trimToNull(value.path) ?? trimToNull(value.targetPath) ?? trimToNull(value.file);
  const summary =
    trimToNull(value.summary) ??
    trimToNull(value.message) ??
    trimToNull(value.reason) ??
    trimToNull(value.text) ??
    name ??
    path;
  if (!summary) return null;
  return {
    id: trimToNull(value.id) ?? `conflict-${index + 1}`,
    name,
    path,
    summary,
  };
}

export function parseCompanionSkillPreview(value: unknown): CompanionSkillPreview | null {
  if (!isCompanionRecord(value) || value.ok === false) return null;
  const conflictRows =
    readArrayField(value, ["conflicts", "conflict", "sameName", "collisions"]) ?? [];
  const firstTarget = Array.isArray(value.targets) ? value.targets[0] : null;
  const targetFromList = isCompanionRecord(firstTarget)
    ? (trimToNull(firstTarget.path) ?? trimToNull(firstTarget.targetPath))
    : trimToNull(firstTarget);
  return {
    action: parseCompanionSkillAction(value.action),
    targetPath:
      trimToNull(value.targetPath) ??
      trimToNull(value.target) ??
      targetFromList ??
      trimToNull(value.path) ??
      trimToNull(value.destination),
    conflicts: conflictRows.flatMap((row, index) => {
      const conflict = parseCompanionSkillConflict(row, index);
      return conflict ? [conflict] : [];
    }),
    summary: trimToNull(value.summary) ?? trimToNull(value.message) ?? trimToNull(value.preview),
    previewId: trimToNull(value.previewId),
    originalPath: trimToNull(value.originalPath),
    sourceVersion: trimToNull(value.sourceVersion),
    allowed:
      conflictRows.length || (isCompanionRecord(firstTarget) && firstTarget.conflict === true)
        ? false
        : (readBoolean(value.allowed) ?? readBoolean(value.ok) ?? null),
  };
}

export function companionSkillListPath(scope: CompanionSkillScope): string {
  const params = new URLSearchParams();
  const cwd = scope.cwd?.trim();
  const project = scope.project?.trim();
  if (cwd) params.set("cwd", cwd);
  if (project) params.set("project", project);
  const encoded = params.toString();
  return encoded ? `/v1/skills?${encoded}` : "/v1/skills";
}

function companionSkillItemPath(id: string, scope: CompanionSkillScope): string {
  const params = new URLSearchParams({ id });
  if (scope.cwd?.trim()) params.set("cwd", scope.cwd.trim());
  if (scope.project?.trim()) params.set("project", scope.project.trim());
  return `/v1/skills/item?${params.toString()}`;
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
): Extract<CompanionSkillWriteResult, { ok: false }> {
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

function skillRequestBody(input: CompanionSkillPreviewInput): Record<string, string> {
  const body: Record<string, string> = { action: input.action };
  const id = input.id?.trim();
  const path = input.path?.trim();
  const cwd = input.cwd?.trim();
  const project = input.project?.trim();
  if (input.action === "install" || input.action === "sync") {
    if (input.harness) body.harness = input.harness;
    if (input.scope) body.scope = input.scope;
  }
  if (input.previewId) body.previewId = input.previewId;
  if (id) body.id = id;
  if (path) body.path = path;
  if (cwd) body.cwd = cwd;
  if (project) body.project = project;
  return body;
}

function skillActionReady(input: CompanionSkillPreviewInput): boolean {
  if (parseCompanionSkillAction(input.action) === null) return false;
  if (input.action === "install" || input.action === "sync") {
    return Boolean(
      input.harness &&
      input.scope &&
      (input.scope !== "project" || input.cwd?.trim()) &&
      (input.path?.trim() || input.id?.trim()),
    );
  }
  return Boolean(input.id?.trim());
}

export async function fetchCompanionSkills(
  scope: CompanionSkillScope,
  fetchImpl: CompanionFetch = companionFetch,
  timeoutMs = COMPANION_FETCH_TIMEOUT_MS,
): Promise<CompanionExtrasView<CompanionSkillItem[]>> {
  return extrasFromRead(
    await getCompanionRead(fetchImpl, companionSkillListPath(scope), timeoutMs),
    parseCompanionSkillList,
  );
}

export async function fetchCompanionSkillItem(
  id: string,
  fetchImpl: CompanionFetch = companionFetch,
  timeoutMs = COMPANION_FETCH_TIMEOUT_MS,
  scope: CompanionSkillScope = {},
): Promise<CompanionExtrasView<CompanionSkillItem>> {
  const trimmed = id.trim();
  if (!trimmed) return { state: "error" };
  return extrasFromRead(
    await getCompanionRead(fetchImpl, companionSkillItemPath(trimmed, scope), timeoutMs),
    parseCompanionSkillItemPayload,
  );
}

export async function previewCompanionSkill(
  input: CompanionSkillPreviewInput,
  fetchImpl: CompanionFetch = companionFetch,
  timeoutMs = COMPANION_FETCH_TIMEOUT_MS,
): Promise<CompanionExtrasView<CompanionSkillPreview>> {
  if (!skillActionReady(input)) return { state: "error" };
  return extrasFromRead(
    await postCompanionPreview(fetchImpl, "/v1/skills/preview", skillRequestBody(input), timeoutMs),
    parseCompanionSkillPreview,
  );
}

/**
 * Skill files stay untouched unless the user confirmed and the write check
 * succeeded. The apply route is never called without a session token.
 */
export async function applyCompanionSkill(
  input: CompanionSkillPreviewInput & { readonly confirmed: boolean },
  options: { readonly fetchImpl?: CompanionFetch; readonly timeoutMs?: number } = {},
): Promise<CompanionSkillWriteResult> {
  if (!input.confirmed) return { ok: false, code: "unconfirmed" };
  if (!skillActionReady(input)) return { ok: false, code: "invalid" };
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
    "/v1/skills/apply",
    { ...skillRequestBody(input), confirm: true },
    timeoutMs,
    session.token,
  );
  if (
    !posted.ok ||
    !isCompanionRecord(posted.body) ||
    posted.body.ok !== true ||
    posted.body.written !== true
  ) {
    return writeFailure(posted);
  }
  return { ok: true };
}
