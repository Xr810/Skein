export const COMPANION_BASE_URL = "http://127.0.0.1:18765";
export const COMPANION_API_VERSION = 1;
export const COMPANION_INSTALL_COMMAND = "python3 -B ~/Developer/Skein-Companion/install.py";
export const COMPANION_STATUS_COMMAND = "python3 -B ~/Developer/Skein-Companion/install.py status";
export const COMPANION_MCP_COMMAND = "python3 -B ~/Developer/Skein-Companion/mcp.py";
export const COMPANION_FETCH_TIMEOUT_MS = 3000;

// Packaged Electron removes Origin. Only retain the paired credential for this window.
let pairedToken: string | null = null;
export const companionFetch: CompanionFetch = (input, init) => {
  if (!input.startsWith(COMPANION_BASE_URL + "/v1/")) throw new Error("Invalid Companion URL");
  const headers = new Headers(init?.headers);
  if (pairedToken && !headers.has("Authorization"))
    headers.set("Authorization", "Bearer " + pairedToken);
  return fetch(input, { ...init, headers, redirect: "error" });
};

export async function pairCompanion(code: string) {
  try {
    const response = await fetch(COMPANION_BASE_URL + "/v1/pair", {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: code.trim() }),
      signal: AbortSignal.timeout(COMPANION_FETCH_TIMEOUT_MS),
    });
    if (!response.ok) return false;
    const token = readSessionToken(await readCompanionJson(response));
    if (!token) return false;
    pairedToken = token;
    window.dispatchEvent(new Event("skein-companion-paired"));
    return true;
  } catch {
    return false;
  }
}

export type CompanionHealth = {
  readonly ok?: boolean;
  readonly name?: string;
  readonly version?: string;
  readonly api?: number;
};

export type CompanionStatusPayload = {
  readonly ok?: boolean;
  readonly api?: number;
  readonly version?: string;
  readonly companion?: unknown;
  readonly t3App?: unknown;
  readonly t3Service?: unknown;
  readonly shouldRun?: unknown;
  readonly frontend?: unknown;
  readonly port?: unknown;
  readonly lastError?: unknown;
};

export type CompanionProcessState = "running" | "stopped" | "unknown";

export type CompanionView =
  | { readonly state: "unavailable" }
  | {
      readonly state: "incompatible";
      readonly health: CompanionHealth;
      readonly status: CompanionStatusPayload | null;
    }
  | {
      readonly state: "stopped";
      readonly health: CompanionHealth;
      readonly status: CompanionStatusPayload | null;
    }
  | {
      readonly state: "running";
      readonly health: CompanionHealth;
      readonly status: CompanionStatusPayload | null;
    };

export type CompanionFlag =
  | { readonly kind: "boolean"; readonly value: boolean }
  | { readonly kind: "text"; readonly value: string };

export type CompanionManageStatus = {
  readonly ok?: boolean;
  readonly api?: number;
  readonly mcpCommand?: string;
  readonly read?: boolean;
  readonly write?: boolean;
  readonly lastError?: unknown;
};

export type CompanionManageView =
  | { readonly state: "unavailable" }
  | {
      readonly state: "ready";
      readonly status: CompanionManageStatus;
      readonly mcpCommand: string;
      readonly read: boolean;
      readonly write: boolean;
      readonly lastError: string | null;
    };

export type CompanionPageView = {
  readonly companion: CompanionView;
  readonly manage: CompanionManageView;
};

export type CompanionFetch = (input: string, init?: RequestInit) => Promise<Response>;

export function isCompanionRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function readCompanionOptionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function readOptionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function readOptionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

export function parseCompanionHealth(value: unknown): CompanionHealth | null {
  if (!isCompanionRecord(value)) return null;
  return {
    ...(readOptionalBoolean(value.ok) !== undefined ? { ok: value.ok as boolean } : {}),
    ...(readCompanionOptionalString(value.name) !== undefined
      ? { name: value.name as string }
      : {}),
    ...(readCompanionOptionalString(value.version) !== undefined
      ? { version: value.version as string }
      : {}),
    ...(readOptionalNumber(value.api) !== undefined ? { api: value.api as number } : {}),
  };
}

export function parseCompanionStatus(value: unknown): CompanionStatusPayload | null {
  if (!isCompanionRecord(value)) return null;
  return {
    ...(readOptionalBoolean(value.ok) !== undefined ? { ok: value.ok as boolean } : {}),
    ...(readOptionalNumber(value.api) !== undefined ? { api: value.api as number } : {}),
    ...(readCompanionOptionalString(value.version) !== undefined
      ? { version: value.version as string }
      : {}),
    ...("companion" in value ? { companion: value.companion } : {}),
    ...("t3App" in value ? { t3App: value.t3App } : {}),
    ...("t3Service" in value ? { t3Service: value.t3Service } : {}),
    ...("shouldRun" in value ? { shouldRun: value.shouldRun } : {}),
    ...("frontend" in value ? { frontend: value.frontend } : {}),
    ...("port" in value ? { port: value.port } : {}),
    ...("lastError" in value ? { lastError: value.lastError } : {}),
  };
}

export function parseCompanionManageStatus(value: unknown): CompanionManageStatus | null {
  if (!isCompanionRecord(value)) return null;
  return {
    ...(readOptionalBoolean(value.ok) !== undefined ? { ok: value.ok as boolean } : {}),
    ...(readOptionalNumber(value.api) !== undefined ? { api: value.api as number } : {}),
    ...(readCompanionOptionalString(value.mcpCommand) !== undefined
      ? { mcpCommand: value.mcpCommand as string }
      : {}),
    ...(readOptionalBoolean(value.read) !== undefined ? { read: value.read as boolean } : {}),
    ...(readOptionalBoolean(value.write) !== undefined ? { write: value.write as boolean } : {}),
    ...("lastError" in value ? { lastError: value.lastError } : {}),
  };
}

function companionManageMcpCommand(status: CompanionManageStatus | null): string {
  const command = status?.mcpCommand?.trim();
  return command && command.length > 0 ? command : COMPANION_MCP_COMMAND;
}

function companionManageLastError(status: CompanionManageStatus | null): string | null {
  const flag = readCompanionFlag(status?.lastError);
  return flag?.kind === "text" ? flag.value : null;
}

export function deriveCompanionManageView(
  status: CompanionManageStatus | null,
): CompanionManageView {
  if (status === null) return { state: "unavailable" };
  if (status.ok === false) return { state: "unavailable" };
  if (status.api !== undefined && status.api !== COMPANION_API_VERSION) {
    return { state: "unavailable" };
  }
  return {
    state: "ready",
    status,
    mcpCommand: companionManageMcpCommand(status),
    read: status.read !== false,
    write: status.write === true,
    lastError: companionManageLastError(status),
  };
}

export function companionProcessState(value: unknown): CompanionProcessState {
  if (value === true) return "running";
  if (value === false) return "stopped";
  if (typeof value !== "string") return "unknown";
  const normalized = value.trim().toLowerCase();
  if (normalized === "running" || normalized === "up" || normalized === "started") {
    return "running";
  }
  if (
    normalized === "stopped" ||
    normalized === "down" ||
    normalized === "exited" ||
    normalized === "idle"
  ) {
    return "stopped";
  }
  return "unknown";
}

export function readCompanionFlag(value: unknown): CompanionFlag | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "boolean") return { kind: "boolean", value };
  if (typeof value === "number" && Number.isFinite(value)) {
    return { kind: "text", value: String(value) };
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? { kind: "text", value: trimmed } : null;
  }
  return null;
}

export function companionFrontendKind(frontend: unknown): "skein" | "official" | "other" | null {
  if (typeof frontend !== "string") return null;
  const normalized = frontend.trim().toLowerCase();
  if (normalized.length === 0) return null;
  if (normalized === "skein") return "skein";
  if (normalized === "official") return "official";
  return "other";
}

export function deriveCompanionView(
  health: CompanionHealth | null,
  status: CompanionStatusPayload | null,
): CompanionView {
  if (health === null) return { state: "unavailable" };
  if (health.ok === false) return { state: "unavailable" };
  if (health.name !== undefined && health.name !== "skein-companion") {
    return { state: "incompatible", health, status };
  }
  const api = health.api ?? status?.api;
  if (api !== COMPANION_API_VERSION) {
    return { state: "incompatible", health, status };
  }
  const processState = companionProcessState(status?.companion);
  if (processState === "stopped") {
    return { state: "stopped", health, status };
  }
  return { state: "running", health, status };
}

export async function readCompanionJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export function companionTimeoutSignal(timeoutMs: number): AbortSignal | undefined {
  return typeof AbortSignal !== "undefined" && "timeout" in AbortSignal
    ? AbortSignal.timeout(timeoutMs)
    : undefined;
}

async function getJson(
  fetchImpl: CompanionFetch,
  path: string,
  timeoutMs: number,
): Promise<unknown | null> {
  try {
    const signal = companionTimeoutSignal(timeoutMs);
    const response = await fetchImpl(`${COMPANION_BASE_URL}${path}`, {
      method: "GET",
      headers: { Accept: "application/json" },
      ...(signal ? { signal } : {}),
    });
    if (!response.ok) return null;
    return await readCompanionJson(response);
  } catch {
    return null;
  }
}

export function readCompanionErrorMessage(value: unknown): string | undefined {
  if (!isCompanionRecord(value)) return undefined;
  for (const key of ["error", "lastError", "message"] as const) {
    const text = readCompanionOptionalString(value[key])?.trim();
    if (text) return text;
  }
  return undefined;
}

/** Probe Companion. Network, CORS, and parse failures become unavailable and never throw. */
export async function fetchCompanionView(
  fetchImpl: CompanionFetch = companionFetch,
  timeoutMs = COMPANION_FETCH_TIMEOUT_MS,
): Promise<CompanionView> {
  const health = parseCompanionHealth(await getJson(fetchImpl, "/v1/health", timeoutMs));
  if (health === null) return { state: "unavailable" };
  const status = parseCompanionStatus(await getJson(fetchImpl, "/v1/status", timeoutMs));
  return deriveCompanionView(health, status);
}

/** Read management extras. A missing route or parse failure stays unavailable and never throws. */
export async function fetchCompanionManageStatus(
  fetchImpl: CompanionFetch = companionFetch,
  timeoutMs = COMPANION_FETCH_TIMEOUT_MS,
): Promise<CompanionManageView> {
  return deriveCompanionManageView(
    parseCompanionManageStatus(await getJson(fetchImpl, "/v1/manage/status", timeoutMs)),
  );
}

/** Load P25 status first. Management extras degrade on their own when the new read route is missing. */
export async function fetchCompanionPage(
  fetchImpl: CompanionFetch = companionFetch,
  timeoutMs = COMPANION_FETCH_TIMEOUT_MS,
): Promise<CompanionPageView> {
  const companion = await fetchCompanionView(fetchImpl, timeoutMs);
  if (companion.state === "unavailable" || companion.state === "incompatible") {
    return { companion, manage: { state: "unavailable" } };
  }
  return { companion, manage: await fetchCompanionManageStatus(fetchImpl, timeoutMs) };
}

export type CompanionRestartResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: "unavailable" | "session" | "restart" };

export type CompanionWriteCheckResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: "unavailable" | "session" | "forbidden" | "missing" | "write";
      readonly message?: string;
    };

export type CompanionSessionResult =
  | { readonly ok: true; readonly token: string }
  | { readonly ok: false; readonly code: "unavailable" | "session" };

function readSessionToken(value: unknown): string | null {
  if (!isCompanionRecord(value)) return null;
  return typeof value.token === "string" && value.token.length > 0 ? value.token : null;
}

function companionBearerHeaders(token: string): HeadersInit {
  return {
    Accept: "application/json",
    Authorization: `Bearer ${token}`,
  };
}

export async function requestCompanionSession(
  fetchImpl: CompanionFetch,
  timeoutMs: number,
): Promise<CompanionSessionResult> {
  const signal = companionTimeoutSignal(timeoutMs);
  let sessionResponse: Response;
  try {
    sessionResponse = await fetchImpl(`${COMPANION_BASE_URL}/v1/session`, {
      method: "POST",
      headers: {
        Accept: "application/json",
      },
      ...(signal ? { signal } : {}),
    });
  } catch {
    return { ok: false, code: "unavailable" };
  }
  if (!sessionResponse.ok) {
    return { ok: false, code: "session" };
  }
  const token = readSessionToken(await readCompanionJson(sessionResponse));
  if (token === null) {
    return { ok: false, code: "session" };
  }
  return { ok: true, token };
}

/** Ask Companion to restart. Failures return a result so the settings page never throws. */
export async function restartCompanion(
  options: {
    readonly fetchImpl?: CompanionFetch;
    readonly timeoutMs?: number;
  } = {},
): Promise<CompanionRestartResult> {
  const fetchImpl = options.fetchImpl ?? companionFetch;
  const timeoutMs = options.timeoutMs ?? COMPANION_FETCH_TIMEOUT_MS;
  const session = await requestCompanionSession(fetchImpl, timeoutMs);
  if (!session.ok) return session;

  const signal = companionTimeoutSignal(timeoutMs);
  let restartResponse: Response;
  try {
    restartResponse = await fetchImpl(`${COMPANION_BASE_URL}/v1/restart`, {
      method: "POST",
      headers: companionBearerHeaders(session.token),
      ...(signal ? { signal } : {}),
    });
  } catch {
    return { ok: false, code: "unavailable" };
  }
  if (!restartResponse.ok) {
    return { ok: false, code: "restart" };
  }
  return { ok: true };
}

/**
 * Probe write access. The write route is never called without a session token,
 * and a refused write stays a failure.
 */
export async function checkCompanionWriteAccess(
  options: {
    readonly fetchImpl?: CompanionFetch;
    readonly timeoutMs?: number;
  } = {},
): Promise<CompanionWriteCheckResult> {
  const fetchImpl = options.fetchImpl ?? companionFetch;
  const timeoutMs = options.timeoutMs ?? COMPANION_FETCH_TIMEOUT_MS;
  const session = await requestCompanionSession(fetchImpl, timeoutMs);
  if (!session.ok) return session;

  const signal = companionTimeoutSignal(timeoutMs);
  let writeResponse: Response;
  try {
    writeResponse = await fetchImpl(`${COMPANION_BASE_URL}/v1/manage/write-check`, {
      method: "POST",
      headers: companionBearerHeaders(session.token),
      ...(signal ? { signal } : {}),
    });
  } catch {
    return { ok: false, code: "unavailable" };
  }

  const body = await readCompanionJson(writeResponse);
  const message = readCompanionErrorMessage(body);
  if (writeResponse.status === 404) {
    return { ok: false, code: "missing", ...(message ? { message } : {}) };
  }
  if (writeResponse.status === 401 || writeResponse.status === 403) {
    return { ok: false, code: "forbidden", ...(message ? { message } : {}) };
  }
  if (!writeResponse.ok || (isCompanionRecord(body) && body.ok === false)) {
    return { ok: false, code: "write", ...(message ? { message } : {}) };
  }
  return { ok: true };
}
