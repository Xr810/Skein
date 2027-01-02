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

export type CompanionBenchmarkItem = {
  readonly id: string;
  readonly name: string | null;
  readonly model: string | null;
  readonly taskType: string | null;
  readonly version: string | null;
  readonly date: string | null;
  readonly source: string | null;
  readonly completion: boolean | null;
  readonly rework: boolean | null;
  readonly usage: string | null;
  readonly score: string | null;
  readonly duplicate: boolean;
};

export type CompanionBenchmarkPreview = {
  readonly items: readonly CompanionBenchmarkItem[];
  readonly summary: string | null;
};

export type CompanionFeedbackItem = {
  readonly accepted: boolean | null;
  readonly id: string;
  readonly task: string | null;
  readonly taskType: string | null;
  readonly model: string | null;
  readonly version: string | null;
  readonly date: string | null;
  readonly completion: boolean | null;
  readonly rework: boolean | null;
  readonly usage: string | null;
  readonly comment: string | null;
};

export type CompanionRecommendationItem = {
  readonly id: string;
  readonly taskType: string | null;
  readonly suggested: string | null;
  readonly alternatives: readonly string[];
  readonly reasons: readonly string[];
  readonly actual: string | null;
  readonly version: string | null;
  readonly date: string | null;
  readonly completion: boolean | null;
  readonly successRate: string | null;
  readonly rework: string | null;
  readonly duration: string | null;
  readonly usage: string | null;
};

export type CompanionEvalWriteResult =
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

export type CompanionFeedbackCorrection = {
  readonly accepted?: boolean | null;
  readonly id: string;
  readonly confirmed: boolean;
  readonly completion?: boolean | null;
  readonly rework?: boolean | null;
  readonly usage?: string | null;
  readonly comment?: string | null;
};

function trimToNull(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  const text = readCompanionOptionalString(value)?.trim();
  if (!text || text.toLowerCase() === "unknown") return null;
  return text;
}

function readArrayField(value: unknown, keys: readonly string[]): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (!isCompanionRecord(value)) return null;
  for (const key of keys) {
    if (Array.isArray(value[key])) return value[key] as unknown[];
  }
  return null;
}

function firstString(record: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const text = trimToNull(record[key]);
    if (text) return text;
  }
  return null;
}

export function parseCompanionEvalBoolean(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) {
    if (value === 1) return true;
    if (value === 0) return false;
    return null;
  }
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (
    normalized === "true" ||
    normalized === "yes" ||
    normalized === "y" ||
    normalized === "complete" ||
    normalized === "completed" ||
    normalized === "success" ||
    normalized === "succeeded" ||
    normalized === "passed" ||
    normalized === "done"
  ) {
    return true;
  }
  if (
    normalized === "false" ||
    normalized === "no" ||
    normalized === "n" ||
    normalized === "incomplete" ||
    normalized === "failed" ||
    normalized === "failure"
  ) {
    return false;
  }
  return null;
}

function parseRework(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) {
    if (value === 1) return true;
    if (value === 0) return false;
    return null;
  }
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (
    normalized === "true" ||
    normalized === "yes" ||
    normalized === "y" ||
    normalized === "rework" ||
    normalized === "reworked" ||
    normalized === "needed"
  ) {
    return true;
  }
  if (
    normalized === "false" ||
    normalized === "no" ||
    normalized === "n" ||
    normalized === "none"
  ) {
    return false;
  }
  return null;
}

function parseUsage(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  const text = trimToNull(value);
  if (text) return text;
  if (!isCompanionRecord(value)) return null;
  return (
    firstString(value, ["usage", "tokens", "total", "costUsd", "cost", "label", "text"]) ?? null
  );
}

function parseRate(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return trimToNull(value);
}

function recordIdentity(value: Record<string, unknown>, fallback: string): string | null {
  const named = firstString(value, ["id", "key", "task", "taskId", "name", "model"]);
  if (named) return named;
  const hasFields = [
    "version",
    "date",
    "completion",
    "success",
    "rework",
    "usage",
    "suggested",
    "taskType",
    "category",
    "comment",
    "feedback",
  ].some((key) => key in value);
  return hasFields && fallback.length > 0 ? fallback : null;
}

function dedupeById<T extends { readonly id: string }>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  const unique: T[] = [];
  for (const item of items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    unique.push(item);
  }
  return unique;
}

function stringList(value: unknown): string[] {
  if (typeof value === "string") {
    const text = value.trim();
    return text ? [text] : [];
  }
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (typeof entry === "string") {
      const text = entry.trim();
      return text ? [text] : [];
    }
    if (!isCompanionRecord(entry)) return [];
    const text =
      firstString(entry, ["model", "name", "label", "id", "reason", "text", "summary"]) ?? null;
    return text ? [text] : [];
  });
}

export function parseCompanionBenchmarkItem(
  value: unknown,
  index = 0,
): CompanionBenchmarkItem | null {
  if (!isCompanionRecord(value)) return null;
  const id = recordIdentity(value, `benchmark-${index + 1}`);
  if (!id) return null;
  return {
    id,
    name: firstString(value, ["name", "title", "label"]),
    model: firstString(value, ["model", "modelId"]),
    taskType: firstString(value, ["taskType", "category", "type"]),
    version: firstString(value, ["version"]),
    date: firstString(value, ["date", "recordedAt", "createdAt", "updatedAt"]),
    source: firstString(value, ["source", "origin"]),
    completion: parseCompanionEvalBoolean(value.completion ?? value.success ?? value.completed),
    rework: parseRework(value.rework ?? value.reworked),
    usage: parseUsage(value.usage ?? value.tokens ?? value.costUsd ?? value.cost),
    score: parseRate(value.score),
    duplicate: value.duplicate === true || value.alreadyImported === true,
  };
}

export function parseCompanionBenchmarkList(value: unknown): CompanionBenchmarkItem[] | null {
  if (isCompanionRecord(value) && value.ok === false) return null;
  const rows = readArrayField(value, ["benchmarks", "items", "results", "records"]);
  if (rows === null) return isCompanionRecord(value) && value.ok === true ? [] : null;
  return dedupeById(
    rows.flatMap((row, index) => {
      const item = parseCompanionBenchmarkItem(row, index);
      return item ? [item] : [];
    }),
  );
}

export function parseCompanionBenchmarkPreview(value: unknown): CompanionBenchmarkPreview | null {
  if (!isCompanionRecord(value) || value.ok === false) return null;
  const items = parseCompanionBenchmarkList(value);
  const duplicates = Array.isArray(value.duplicates)
    ? value.duplicates.flatMap((row, index) => {
        const item = parseCompanionBenchmarkItem(
          isCompanionRecord(row) ? { ...row, duplicate: true } : row,
          index,
        );
        return item ? [item] : [];
      })
    : [];
  if (
    items === null &&
    duplicates.length === 0 &&
    !Array.isArray(value.items) &&
    !Array.isArray(value.benchmarks)
  ) {
    if (value.ok === true) {
      return { items: [], summary: firstString(value, ["summary", "message", "preview"]) };
    }
    return null;
  }
  return {
    items: dedupeById([...(items ?? []), ...duplicates]),
    summary: firstString(value, ["summary", "message", "preview"]),
  };
}

export function parseCompanionFeedbackItem(
  value: unknown,
  index = 0,
): CompanionFeedbackItem | null {
  if (!isCompanionRecord(value)) return null;
  const id = recordIdentity(value, `feedback-${index + 1}`);
  if (!id) return null;
  return {
    id,
    task: firstString(value, ["task", "taskId"]),
    accepted: typeof value.success === "boolean" ? value.success : null,
    taskType: firstString(value, ["taskType", "category", "type"]),
    model: firstString(value, ["model", "modelId"]),
    version: firstString(value, ["version"]),
    date: firstString(value, ["date", "recordedAt", "createdAt", "updatedAt"]),
    completion: parseCompanionEvalBoolean(value.completed ?? value.completion ?? value.success),
    rework: parseRework(value.rework ?? value.reworked),
    usage: parseUsage(value.usage ?? value.tokens ?? value.costUsd ?? value.cost),
    comment: firstString(value, ["comment", "feedback", "note", "text", "userFeedback"]),
  };
}

export function parseCompanionFeedbackList(value: unknown): CompanionFeedbackItem[] | null {
  if (isCompanionRecord(value) && value.ok === false) return null;
  const rows = readArrayField(value, ["feedback", "items", "results", "records"]);
  if (rows === null) {
    const single = parseCompanionFeedbackItem(value);
    if (single) return [single];
    return isCompanionRecord(value) && value.ok === true ? [] : null;
  }
  return dedupeById(
    rows.flatMap((row, index) => {
      const item = parseCompanionFeedbackItem(row, index);
      return item ? [item] : [];
    }),
  );
}

function parseCompanionRecommendationItem(
  value: unknown,
  index = 0,
): CompanionRecommendationItem | null {
  if (!isCompanionRecord(value)) return null;
  const taskType = firstString(value, ["taskType", "category", "type"]);
  const suggested = firstString(value, [
    "suggested",
    "choice",
    "recommended",
    "model",
    "suggestedModel",
  ]);
  const id =
    firstString(value, ["id", "key"]) ??
    (taskType || suggested ? `${taskType ?? "task"}:${suggested ?? index + 1}` : null);
  if (!id) return null;
  const completion = parseCompanionEvalBoolean(value.completion ?? value.success);
  return {
    id,
    taskType,
    suggested,
    alternatives: stringList(value.alternatives ?? value.alternate ?? value.backups),
    reasons: stringList(value.reasons ?? value.reason ?? value.why),
    actual: firstString(value, ["actual", "actualChoice", "selected", "userChoice", "chosen"]),
    version: firstString(value, ["version"]),
    date: firstString(value, ["date", "recordedAt", "createdAt", "updatedAt"]),
    completion,
    successRate: parseRate(
      value.successRate ??
        value.success_rate ??
        value.completionRate ??
        (typeof value.success === "number" ? value.success : undefined),
    ),
    rework:
      parseRate(value.reworkRate) ??
      (parseRework(value.rework ?? value.reworked) === null
        ? parseRate(value.rework ?? value.reworked)
        : parseRework(value.rework ?? value.reworked)
          ? "true"
          : "false"),
    duration: parseRate(value.duration ?? value.elapsed ?? value.time ?? value.durationMs),
    usage: parseUsage(value.usage ?? value.tokens ?? value.costUsd ?? value.cost),
  };
}

export function parseCompanionRecommendationList(
  value: unknown,
): CompanionRecommendationItem[] | null {
  if (isCompanionRecord(value) && value.ok === false) return null;
  const rows = readArrayField(value, ["recommendations", "items", "results", "records"]);
  const parsed =
    rows === null
      ? []
      : rows.flatMap((row, index) => {
          const item = parseCompanionRecommendationItem(row, index);
          return item ? [item] : [];
        });
  if (isCompanionRecord(value)) {
    const live = parseCompanionRecommendationItem(value, parsed.length);
    if (live && (live.suggested || live.actual || live.reasons.length > 0)) {
      parsed.unshift(live);
    }
    const comparison = Array.isArray(value.comparison) ? value.comparison : [];
    comparison.forEach((row, index) => {
      if (!isCompanionRecord(row)) return;
      const item = parseCompanionRecommendationItem(
        {
          ...row,
          id: firstString(row, ["id", "model", "key"]) ?? `comparison-${index + 1}`,
          suggested: firstString(row, ["suggested", "model", "key"]),
        },
        parsed.length + index,
      );
      if (item) parsed.push(item);
    });
  }
  if (parsed.length > 0) return dedupeById(parsed);
  if (rows === null) {
    const single = parseCompanionRecommendationItem(value);
    if (single) return [single];
    return isCompanionRecord(value) && value.ok === true ? [] : null;
  }
  return [];
}

export function companionFeedbackPath(task?: string): string {
  const trimmed = task?.trim();
  return trimmed ? `/v1/feedback?task=${encodeURIComponent(trimmed)}` : "/v1/feedback";
}

export function companionRecommendationsPath(taskType?: string): string {
  const trimmed = taskType?.trim();
  return trimmed
    ? `/v1/recommendations?taskType=${encodeURIComponent(trimmed)}`
    : "/v1/recommendations";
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
): Extract<CompanionEvalWriteResult, { ok: false }> {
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

function importPreviewBody(items?: readonly unknown[]): Record<string, unknown> {
  return items === undefined ? {} : { items };
}

function correctionBody(input: CompanionFeedbackCorrection): Record<string, unknown> | null {
  const id = input.id.trim();
  if (!id) return null;
  const body: Record<string, unknown> = { confirm: true, id };
  let changed = false;
  if (input.completion !== undefined) {
    body.completion = input.completion;
    body.completed = input.completion;
    changed = true;
  }
  if (input.accepted !== undefined) {
    body.success = input.accepted;
    changed = true;
  }
  if (input.rework !== undefined) {
    body.rework = input.rework;
    changed = true;
  }
  if (input.usage !== undefined) {
    body.usage = input.usage;
    changed = true;
  }
  if (input.comment !== undefined) {
    body.comment = input.comment;
    body.feedback = input.comment;
    changed = true;
  }
  return changed ? body : null;
}

async function writeAfterCheck(
  path: string,
  body: unknown,
  fetchImpl: CompanionFetch,
  timeoutMs: number,
): Promise<CompanionEvalWriteResult> {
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
  const posted = await postCompanionJson(fetchImpl, path, body, timeoutMs, session.token);
  if (!posted.ok || (isCompanionRecord(posted.body) && posted.body.ok === false)) {
    return writeFailure(posted);
  }
  return { ok: true };
}

const collectionPath = "/v1/manage/feedback/collection";
export type FeedbackCollection =
  | { enabled: false }
  | { enabled: true; projectId: string; since: string };

export async function fetchFeedbackCollection(
  fetchImpl: CompanionFetch = companionFetch,
  timeoutMs = COMPANION_FETCH_TIMEOUT_MS,
): Promise<FeedbackCollection | null> {
  const session = await requestCompanionSession(fetchImpl, timeoutMs);
  if (!session.ok) return null;
  const { ok, body } = await companionRequest(
    fetchImpl,
    collectionPath,
    {
      method: "GET",
      headers: { Authorization: `Bearer ${session.token}` },
    },
    timeoutMs,
  );
  if (!ok || !isCompanionRecord(body) || body.ok !== true) return null;
  if (body.enabled === false) return { enabled: false };
  const projectId = readCompanionOptionalString(body.projectId);
  const since = readCompanionOptionalString(body.since);
  return body.enabled === true && projectId?.trim() && since && Number.isFinite(Date.parse(since))
    ? { enabled: true, projectId, since }
    : null;
}

export async function saveFeedbackCollection(
  input: { enabled: false } | { enabled: true; projectId: string; confirmed: boolean },
  fetchImpl: CompanionFetch = companionFetch,
  timeoutMs = COMPANION_FETCH_TIMEOUT_MS,
): Promise<CompanionEvalWriteResult> {
  if (input.enabled && !input.confirmed) return { ok: false, code: "unconfirmed" };
  if (input.enabled && !input.projectId.trim()) return { ok: false, code: "invalid" };
  const body = input.enabled
    ? { enabled: true, confirm: true, projectId: input.projectId }
    : { enabled: false, confirm: true };
  return writeAfterCheck(collectionPath, body, fetchImpl, timeoutMs);
}

export async function fetchCompanionBenchmarks(
  fetchImpl: CompanionFetch = companionFetch,
  timeoutMs = COMPANION_FETCH_TIMEOUT_MS,
): Promise<CompanionExtrasView<CompanionBenchmarkItem[]>> {
  return extrasFromRead(
    await getCompanionRead(fetchImpl, "/v1/benchmarks", timeoutMs),
    parseCompanionBenchmarkList,
  );
}

export async function fetchCompanionFeedback(
  task: string,
  fetchImpl: CompanionFetch = companionFetch,
  timeoutMs = COMPANION_FETCH_TIMEOUT_MS,
): Promise<CompanionExtrasView<CompanionFeedbackItem[]>> {
  return extrasFromRead(
    await getCompanionRead(fetchImpl, companionFeedbackPath(task), timeoutMs),
    parseCompanionFeedbackList,
  );
}

export async function fetchCompanionRecommendations(
  taskType: string,
  fetchImpl: CompanionFetch = companionFetch,
  timeoutMs = COMPANION_FETCH_TIMEOUT_MS,
): Promise<CompanionExtrasView<CompanionRecommendationItem[]>> {
  return extrasFromRead(
    await getCompanionRead(fetchImpl, companionRecommendationsPath(taskType), timeoutMs),
    parseCompanionRecommendationList,
  );
}

export async function previewCompanionBenchmarkImport(
  items?: readonly unknown[],
  fetchImpl: CompanionFetch = companionFetch,
  timeoutMs = COMPANION_FETCH_TIMEOUT_MS,
): Promise<CompanionExtrasView<CompanionBenchmarkPreview>> {
  return extrasFromRead(
    await postCompanionPreview(
      fetchImpl,
      "/v1/benchmarks/import-preview",
      importPreviewBody(items),
      timeoutMs,
    ),
    parseCompanionBenchmarkPreview,
  );
}

/**
 * Benchmark rows stay untouched unless the user previewed, confirmed, and the
 * write check succeeded. The import route is never called without a session token.
 */
export async function importCompanionBenchmarks(
  input: {
    readonly confirmed: boolean;
    readonly items?: readonly unknown[];
  },
  options: { readonly fetchImpl?: CompanionFetch; readonly timeoutMs?: number } = {},
): Promise<CompanionEvalWriteResult> {
  if (!input.confirmed) return { ok: false, code: "unconfirmed" };
  const fetchImpl = options.fetchImpl ?? companionFetch;
  const timeoutMs = options.timeoutMs ?? COMPANION_FETCH_TIMEOUT_MS;
  return writeAfterCheck(
    "/v1/benchmarks/import",
    { confirm: true, ...importPreviewBody(input.items) },
    fetchImpl,
    timeoutMs,
  );
}

/**
 * Feedback stays as stored unless the user confirmed and the write check
 * succeeded. The correct route is never called without a session token.
 */
export async function correctCompanionFeedback(
  input: CompanionFeedbackCorrection,
  options: { readonly fetchImpl?: CompanionFetch; readonly timeoutMs?: number } = {},
): Promise<CompanionEvalWriteResult> {
  if (!input.confirmed) return { ok: false, code: "unconfirmed" };
  const body = correctionBody(input);
  if (body === null) return { ok: false, code: "invalid" };
  const fetchImpl = options.fetchImpl ?? companionFetch;
  const timeoutMs = options.timeoutMs ?? COMPANION_FETCH_TIMEOUT_MS;
  return writeAfterCheck("/v1/feedback/correct", body, fetchImpl, timeoutMs);
}
