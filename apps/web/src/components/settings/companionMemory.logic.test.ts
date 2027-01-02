import { describe, expect, it, vi } from "vite-plus/test";

import { fetchCompanionPage } from "./companionSettings.logic";
import {
  companionMemorySearchPath,
  deleteCompanionMemory,
  fetchCompanionInstructions,
  fetchCompanionMemoryItem,
  fetchCompanionMemorySearch,
  importCompanionMemory,
  parseCompanionInstructions,
  parseCompanionMemoryImportPreview,
  parseCompanionMemoryItem,
  parseCompanionMemoryKind,
  parseCompanionMemorySearch,
  previewCompanionInstructions,
  previewCompanionMemoryImport,
  undoCompanionMemoryImport,
  writeCompanionInstructions,
  writeCompanionMemory,
} from "./companionMemory.logic";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("companion memory parse", () => {
  it("normalizes kinds and reads search, item, import, and instruction payloads", () => {
    expect(parseCompanionMemoryKind("global preference")).toBe("preference");
    expect(parseCompanionMemoryKind("project-decision")).toBe("decision");
    expect(parseCompanionMemoryKind("stage_summary")).toBe("summary");
    expect(
      parseCompanionMemoryItem({
        id: "mem-1",
        kind: "decision",
        text: "Keep chat working",
        project: "skein",
        cwd: "/tmp/skein",
        share: "project",
        source: { path: "notes.md" },
      }),
    ).toMatchObject({
      id: "mem-1",
      kind: "decision",
      source: "notes.md",
      share: "project",
    });
    expect(
      parseCompanionMemorySearch({
        ok: true,
        results: [{ id: "mem-1", text: "Keep chat working", kind: "summary" }],
      }),
    ).toEqual([
      expect.objectContaining({ id: "mem-1", text: "Keep chat working", kind: "summary" }),
    ]);
    expect(
      parseCompanionMemoryImportPreview({
        ok: true,
        candidates: [{ id: "old-1", text: "Local note", source: "local", duplicate: true }],
      }),
    ).toEqual([expect.objectContaining({ id: "old-1", duplicate: true, source: "local" })]);
    expect(
      parseCompanionInstructions({
        ok: true,
        sources: [{ path: "/tmp/skein/AGENTS.md", text: "Use worktrees." }],
        conflicts: [
          { summary: "AGENTS.md and CLAUDE.md disagree", paths: ["AGENTS.md", "CLAUDE.md"] },
        ],
        diff: "--- AGENTS.md\n+++ CLAUDE.md\n",
      }),
    ).toMatchObject({
      sources: [{ name: "AGENTS.md", exists: true }],
      conflicts: [{ summary: "AGENTS.md and CLAUDE.md disagree" }],
      diff: "--- AGENTS.md\n+++ CLAUDE.md\n",
    });
    expect(
      companionMemorySearchPath({
        q: "chat",
        project: "skein",
        cwd: "/tmp/skein",
        kind: "decision",
      }),
    ).toBe("/v1/memory/search?q=chat&project=skein&cwd=%2Ftmp%2Fskein&kind=decision");
  });
});

describe("companion memory reads", () => {
  it("searches and loads an item without a write token", async () => {
    const fetchImpl = vi.fn(async (input: string, init?: RequestInit) => {
      expect(init?.method).toBe("GET");
      expect(new Headers(init?.headers).get("Authorization")).toBeNull();
      if (input.includes("/v1/memory/search")) {
        expect(input).toContain("q=chat");
        return jsonResponse({
          ok: true,
          results: [{ id: "mem-1", text: "Keep chat working", source: "codex" }],
        });
      }
      expect(input).toContain("/v1/memory/item?id=mem-1");
      return jsonResponse({
        ok: true,
        item: { id: "mem-1", text: "Keep chat working", source: "codex" },
      });
    });

    await expect(
      fetchCompanionMemorySearch({ q: "chat", project: "skein" }, fetchImpl),
    ).resolves.toMatchObject({
      state: "ready",
      data: [{ id: "mem-1", source: "codex" }],
    });
    await expect(fetchCompanionMemoryItem("mem-1", fetchImpl)).resolves.toMatchObject({
      state: "ready",
      data: { id: "mem-1", source: "codex" },
    });
  });

  it("treats a missing memory route as extras unavailable", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ ok: false }, 404));
    await expect(fetchCompanionMemorySearch({ q: "chat" }, fetchImpl)).resolves.toEqual({
      state: "missing",
    });
    await expect(fetchCompanionInstructions("/tmp/skein", fetchImpl)).resolves.toEqual({
      state: "missing",
    });
  });

  it("keeps P25/P26 status and management when memory routes 404", async () => {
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
      if (input.endsWith("/v1/manage/status")) {
        return jsonResponse({ ok: true, api: 1, read: true, write: true });
      }
      return jsonResponse({ ok: false }, 404);
    });

    await expect(fetchCompanionPage(fetchImpl)).resolves.toMatchObject({
      companion: { state: "running" },
      manage: { state: "ready", write: true },
    });
    await expect(fetchCompanionMemorySearch({}, fetchImpl)).resolves.toEqual({ state: "missing" });
  });

  it("previews import and instructions without a token when the route allows it", async () => {
    const fetchImpl = vi.fn(async (input: string, init?: RequestInit) => {
      expect(init?.method).toBe("POST");
      expect(new Headers(init?.headers).get("Authorization")).toBeNull();
      if (input.endsWith("/v1/memory/import-preview")) {
        return jsonResponse({
          ok: true,
          candidates: [{ id: "old-1", text: "Local note" }],
        });
      }
      expect(input.endsWith("/v1/instructions/preview")).toBe(true);
      expect(JSON.parse(String(init?.body))).toMatchObject({
        cwd: "/tmp/skein",
        path: "/tmp/skein/AGENTS.md",
        proposed: "Use tabs.\n",
      });
      return jsonResponse({
        ok: true,
        sources: ["AGENTS.md"],
        conflicts: [],
        diff: "no changes",
      });
    });

    await expect(
      previewCompanionMemoryImport({ project: "skein", cwd: "/tmp/skein" }, fetchImpl),
    ).resolves.toMatchObject({
      state: "ready",
      data: [{ id: "old-1", text: "Local note" }],
    });
    await expect(
      previewCompanionInstructions("/tmp/skein", fetchImpl, undefined, {
        path: "/tmp/skein/AGENTS.md",
        content: "Use tabs.\n",
      }),
    ).resolves.toMatchObject({
      state: "ready",
      data: { diff: "no changes" },
    });
  });
});

describe("companion memory writes", () => {
  it("creates a session then posts write, delete, import, and undo with the bearer token", async () => {
    const fetchImpl = vi.fn(async (input: string, init?: RequestInit) => {
      if (input.endsWith("/v1/session")) {
        expect(init?.method).toBe("POST");
        return jsonResponse({ token: "session-token" });
      }
      expect(init?.method).toBe("POST");
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer session-token");
      if (input.endsWith("/v1/memory/write")) {
        expect(JSON.parse(String(init?.body))).toMatchObject({
          kind: "decision",
          text: "Keep chat working",
          share: "project",
        });
        return jsonResponse({
          ok: true,
          item: { id: "mem-1", text: "Keep chat working", kind: "decision" },
        });
      }
      if (input.endsWith("/v1/memory/delete")) {
        expect(JSON.parse(String(init?.body))).toEqual({ id: "mem-1" });
        return jsonResponse({ ok: true });
      }
      if (input.endsWith("/v1/memory/import")) {
        expect(JSON.parse(String(init?.body))).toMatchObject({ ids: ["old-1"], confirm: true });
        return jsonResponse({ ok: true });
      }
      expect(input.endsWith("/v1/memory/import-undo")).toBe(true);
      return jsonResponse({ ok: true });
    });

    await expect(
      writeCompanionMemory(
        {
          kind: "decision",
          text: "Keep chat working",
          project: "skein",
          cwd: "/tmp/skein",
          share: "project",
        },
        { fetchImpl },
      ),
    ).resolves.toMatchObject({ ok: true, item: { id: "mem-1" } });
    await expect(deleteCompanionMemory("mem-1", { fetchImpl })).resolves.toEqual({
      ok: true,
      item: null,
    });
    await expect(
      importCompanionMemory({ project: "skein", cwd: "/tmp/skein", ids: ["old-1"] }, { fetchImpl }),
    ).resolves.toEqual({ ok: true, item: null });
    await expect(undoCompanionMemoryImport({ fetchImpl })).resolves.toEqual({
      ok: true,
      item: null,
    });
  });

  it("does not call a write route when the session is refused", async () => {
    const fetchImpl = vi.fn(async (input: string) => {
      expect(input.endsWith("/v1/session")).toBe(true);
      return jsonResponse({ ok: false }, 403);
    });

    await expect(
      writeCompanionMemory(
        { kind: "summary", text: "Stage note", share: "private" },
        { fetchImpl },
      ),
    ).resolves.toEqual({ ok: false, code: "session" });
    await expect(deleteCompanionMemory("mem-1", { fetchImpl })).resolves.toEqual({
      ok: false,
      code: "session",
    });
    await expect(importCompanionMemory({ ids: ["old-1"] }, { fetchImpl })).resolves.toEqual({
      ok: false,
      code: "session",
    });
    await expect(undoCompanionMemoryImport({ fetchImpl })).resolves.toEqual({
      ok: false,
      code: "session",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it("returns forbidden when a write refuses the token", async () => {
    const fetchImpl = vi.fn(async (input: string, init?: RequestInit) => {
      if (input.endsWith("/v1/session")) return jsonResponse({ token: "session-token" });
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer session-token");
      return jsonResponse({ ok: false, error: "write denied" }, 403);
    });

    await expect(
      writeCompanionMemory(
        { kind: "preference", text: "Prefer worktrees", share: "global" },
        { fetchImpl },
      ),
    ).resolves.toEqual({ ok: false, code: "forbidden", message: "write denied" });
  });

  it("does not write instruction files without confirmation or a successful write check", async () => {
    const refused = vi.fn(async (input: string) => {
      if (input.endsWith("/v1/session")) return jsonResponse({ token: "session-token" });
      expect(input.endsWith("/v1/manage/write-check")).toBe(true);
      return jsonResponse({ ok: false, error: "write denied" }, 403);
    });

    await expect(
      writeCompanionInstructions(
        {
          cwd: "/tmp/skein",
          path: "/tmp/skein/AGENTS.md",
          content: "Use tabs.\n",
          confirmed: false,
        },
        { fetchImpl: refused },
      ),
    ).resolves.toEqual({ ok: false, code: "unconfirmed" });
    expect(refused).not.toHaveBeenCalled();

    await expect(
      writeCompanionInstructions(
        {
          cwd: "/tmp/skein",
          path: "/tmp/skein/AGENTS.md",
          content: "Use tabs.\n",
          confirmed: true,
        },
        { fetchImpl: refused },
      ),
    ).resolves.toEqual({ ok: false, code: "forbidden", message: "write denied" });
    expect(
      refused.mock.calls.some(([input]) => String(input).endsWith("/v1/instructions/write")),
    ).toBe(false);
  });

  it("writes instruction files only after confirmation, write check, and a session", async () => {
    const fetchImpl = vi.fn(async (input: string, init?: RequestInit) => {
      if (input.endsWith("/v1/session")) return jsonResponse({ token: "session-token" });
      if (input.endsWith("/v1/manage/write-check")) {
        expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer session-token");
        return jsonResponse({ ok: true, write: true });
      }
      expect(input.endsWith("/v1/instructions/write")).toBe(true);
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer session-token");
      expect(JSON.parse(String(init?.body))).toEqual({
        cwd: "/tmp/skein",
        path: "/tmp/skein/AGENTS.md",
        content: "Use tabs.\n",
        confirm: true,
      });
      return jsonResponse({ ok: true, written: true });
    });

    await expect(
      writeCompanionInstructions(
        {
          cwd: "/tmp/skein",
          path: "/tmp/skein/AGENTS.md",
          content: "Use tabs.\n",
          confirmed: true,
        },
        { fetchImpl },
      ),
    ).resolves.toEqual({ ok: true });
  });
});
