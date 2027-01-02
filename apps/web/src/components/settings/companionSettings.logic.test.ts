import { describe, expect, it, vi } from "vite-plus/test";

import {
  COMPANION_API_VERSION,
  COMPANION_MCP_COMMAND,
  checkCompanionWriteAccess,
  companionFrontendKind,
  companionProcessState,
  deriveCompanionManageView,
  deriveCompanionView,
  fetchCompanionManageStatus,
  fetchCompanionPage,
  fetchCompanionView,
  parseCompanionHealth,
  parseCompanionManageStatus,
  parseCompanionStatus,
  readCompanionFlag,
  restartCompanion,
} from "./companionSettings.logic";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("deriveCompanionView", () => {
  it("treats a missing health payload as unavailable", () => {
    expect(deriveCompanionView(null, null)).toEqual({ state: "unavailable" });
  });

  it("treats a non-1 API as incompatible", () => {
    expect(
      deriveCompanionView(
        { ok: true, name: "skein-companion", version: "0.2.0", api: 2 },
        { ok: true, api: 2, companion: "running" },
      ),
    ).toMatchObject({ state: "incompatible" });
  });

  it("treats a stopped companion process as stopped", () => {
    expect(
      deriveCompanionView(
        { ok: true, name: "skein-companion", version: "0.1.0", api: COMPANION_API_VERSION },
        { ok: true, api: 1, companion: "stopped", frontend: "skein" },
      ),
    ).toMatchObject({ state: "stopped" });
  });

  it("treats a healthy companion as running", () => {
    expect(
      deriveCompanionView(
        { ok: true, name: "skein-companion", version: "0.1.0", api: 1 },
        {
          ok: true,
          api: 1,
          companion: true,
          t3App: true,
          t3Service: false,
          frontend: "skein",
        },
      ),
    ).toMatchObject({ state: "running" });
  });
});

describe("companion helpers", () => {
  it("reads process, flag, and frontend values from status JSON", () => {
    expect(companionProcessState("running")).toBe("running");
    expect(companionProcessState(false)).toBe("stopped");
    expect(readCompanionFlag(true)).toEqual({ kind: "boolean", value: true });
    expect(readCompanionFlag("  Beta  ")).toEqual({ kind: "text", value: "Beta" });
    expect(companionFrontendKind("skein")).toBe("skein");
    expect(companionFrontendKind("official")).toBe("official");
    expect(parseCompanionHealth({ ok: true, name: "skein-companion", api: 1 })).toEqual({
      ok: true,
      name: "skein-companion",
      api: 1,
    });
    expect(parseCompanionStatus({ companion: "running", t3App: false })).toEqual({
      companion: "running",
      t3App: false,
    });
  });
});

describe("fetchCompanionView", () => {
  it("returns unavailable when health cannot be reached", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    await expect(fetchCompanionView(fetchImpl)).resolves.toEqual({ state: "unavailable" });
  });

  it("returns incompatible when health reports another API", async () => {
    const fetchImpl = vi.fn(async (input: string) => {
      if (input.endsWith("/v1/health")) {
        return jsonResponse({ ok: true, name: "skein-companion", version: "9", api: 9 });
      }
      return jsonResponse({ ok: true, api: 9, companion: "running" });
    });
    await expect(fetchCompanionView(fetchImpl)).resolves.toMatchObject({
      state: "incompatible",
    });
  });

  it("returns running with status flags when health and status succeed", async () => {
    const fetchImpl = vi.fn(async (input: string) => {
      if (input.endsWith("/v1/health")) {
        return jsonResponse({
          ok: true,
          name: "skein-companion",
          version: "0.1.0",
          api: 1,
        });
      }
      return jsonResponse({
        ok: true,
        api: 1,
        version: "0.1.0",
        companion: "running",
        t3App: true,
        t3Service: false,
        shouldRun: true,
        frontend: "skein",
        port: 18765,
        lastError: null,
      });
    });
    await expect(fetchCompanionView(fetchImpl)).resolves.toMatchObject({
      state: "running",
      status: { t3App: true, t3Service: false, frontend: "skein", port: 18765 },
    });
  });
});

describe("restartCompanion", () => {
  it("creates a session then posts restart with the bearer token", async () => {
    const fetchImpl = vi.fn(async (input: string, init?: RequestInit) => {
      if (input.endsWith("/v1/session")) {
        expect(init?.method).toBe("POST");
        return jsonResponse({ token: "session-token" });
      }
      expect(input.endsWith("/v1/restart")).toBe(true);
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer session-token");
      return jsonResponse({ ok: true });
    });

    await expect(restartCompanion({ fetchImpl })).resolves.toEqual({ ok: true });
  });

  it("returns unavailable when the session request fails", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    await expect(restartCompanion({ fetchImpl })).resolves.toEqual({
      ok: false,
      code: "unavailable",
    });
  });
});

describe("companion management extras", () => {
  it("parses manage status and falls back to the default MCP command", () => {
    expect(
      parseCompanionManageStatus({
        ok: true,
        api: 1,
        mcpCommand: "  python3 -B ~/Developer/Skein-Companion/mcp.py  ",
        read: true,
        write: false,
        lastError: " token missing ",
      }),
    ).toEqual({
      ok: true,
      api: 1,
      mcpCommand: "  python3 -B ~/Developer/Skein-Companion/mcp.py  ",
      read: true,
      write: false,
      lastError: " token missing ",
    });
    expect(deriveCompanionManageView(null)).toEqual({ state: "unavailable" });
    expect(
      deriveCompanionManageView({
        ok: true,
        api: 1,
        read: true,
        write: true,
      }),
    ).toMatchObject({
      state: "ready",
      mcpCommand: COMPANION_MCP_COMMAND,
      read: true,
      write: true,
      lastError: null,
    });
  });

  it("reads manage status without a write token", async () => {
    const fetchImpl = vi.fn(async (input: string, init?: RequestInit) => {
      expect(input.endsWith("/v1/manage/status")).toBe(true);
      expect(init?.method).toBe("GET");
      expect(new Headers(init?.headers).get("Authorization")).toBeNull();
      return jsonResponse({
        ok: true,
        api: 1,
        mcpCommand: COMPANION_MCP_COMMAND,
        read: true,
        write: false,
        lastError: null,
      });
    });

    await expect(fetchCompanionManageStatus(fetchImpl)).resolves.toMatchObject({
      state: "ready",
      write: false,
      mcpCommand: COMPANION_MCP_COMMAND,
    });
  });

  it("keeps P25 status when the manage route is missing", async () => {
    const fetchImpl = vi.fn(async (input: string) => {
      if (input.endsWith("/v1/health")) {
        return jsonResponse({
          ok: true,
          name: "skein-companion",
          version: "0.1.0",
          api: 1,
        });
      }
      if (input.endsWith("/v1/status")) {
        return jsonResponse({ ok: true, api: 1, companion: "running", frontend: "skein" });
      }
      return jsonResponse({ ok: false }, 404);
    });

    await expect(fetchCompanionPage(fetchImpl)).resolves.toMatchObject({
      companion: { state: "running" },
      manage: { state: "unavailable" },
    });
  });

  it("creates a session then posts write-check with the bearer token", async () => {
    const fetchImpl = vi.fn(async (input: string, init?: RequestInit) => {
      if (input.endsWith("/v1/session")) {
        expect(init?.method).toBe("POST");
        return jsonResponse({ token: "session-token" });
      }
      expect(input.endsWith("/v1/manage/write-check")).toBe(true);
      expect(init?.method).toBe("POST");
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer session-token");
      return jsonResponse({ ok: true });
    });

    await expect(checkCompanionWriteAccess({ fetchImpl })).resolves.toEqual({ ok: true });
  });

  it("does not call write-check when the session is refused", async () => {
    const fetchImpl = vi.fn(async (input: string) => {
      expect(input.endsWith("/v1/session")).toBe(true);
      return jsonResponse({ ok: false }, 403);
    });

    await expect(checkCompanionWriteAccess({ fetchImpl })).resolves.toEqual({
      ok: false,
      code: "session",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("returns forbidden when write-check refuses the token", async () => {
    const fetchImpl = vi.fn(async (input: string, init?: RequestInit) => {
      if (input.endsWith("/v1/session")) {
        return jsonResponse({ token: "session-token" });
      }
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer session-token");
      return jsonResponse({ ok: false, error: "write denied" }, 403);
    });

    await expect(checkCompanionWriteAccess({ fetchImpl })).resolves.toEqual({
      ok: false,
      code: "forbidden",
      message: "write denied",
    });
  });
});
