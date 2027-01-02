import { describe, expect, it, vi } from "vite-plus/test";

import { fetchCompanionPage } from "./companionSettings.logic";
import {
  applyCompanionSkill,
  companionSkillListPath,
  fetchCompanionSkillItem,
  fetchCompanionSkills,
  parseCompanionSkillEnabled,
  parseCompanionSkillItem,
  parseCompanionSkillList,
  parseCompanionSkillPreview,
  previewCompanionSkill,
} from "./companionSkills.logic";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("companion skills parse", () => {
  it("keeps unknown source, version, scope, and enabled unknown", () => {
    expect(parseCompanionSkillEnabled("maybe")).toBeNull();
    expect(parseCompanionSkillEnabled(undefined)).toBeNull();
    expect(
      parseCompanionSkillItem({
        id: "skill-1",
        name: "review",
      }),
    ).toEqual({
      id: "skill-1",
      name: "review",
      source: null,
      version: null,
      scope: null,
      enabled: null,
      path: null,
      harness: null,
    });
    expect(
      parseCompanionSkillList({
        ok: true,
        skills: [
          {
            id: "skill-1",
            name: "review",
            sourcePath: "/tmp/skein/.codex/skills/review",
            version: "1.2.0",
            scope: "project",
            enabled: true,
            path: "/tmp/skein/.codex/skills/review",
          },
        ],
      }),
    ).toEqual([
      expect.objectContaining({
        id: "skill-1",
        source: "/tmp/skein/.codex/skills/review",
        version: "1.2.0",
        scope: "project",
        enabled: true,
      }),
    ]);
    expect(
      parseCompanionSkillPreview({
        ok: true,
        action: "install",
        targets: [{ path: "/tmp/skein/.agents/skills/review" }],
        conflicts: [{ name: "review", path: "/tmp/skein/.codex/skills/review" }],
      }),
    ).toMatchObject({
      action: "install",
      targetPath: "/tmp/skein/.agents/skills/review",
      conflicts: [{ name: "review", path: "/tmp/skein/.codex/skills/review" }],
    });
    expect(companionSkillListPath({ cwd: "/tmp/skein", project: "skein" })).toBe(
      "/v1/skills?cwd=%2Ftmp%2Fskein&project=skein",
    );
  });
});

describe("companion skills reads", () => {
  it("lists and loads an item without a write token", async () => {
    const fetchImpl = vi.fn(async (input: string, init?: RequestInit) => {
      expect(init?.method).toBe("GET");
      expect(new Headers(init?.headers).get("Authorization")).toBeNull();
      if (input.includes("/v1/skills/item")) {
        expect(input).toContain("id=skill-1&cwd=%2Ftmp%2Fskein&project=skein");
        return jsonResponse({
          ok: true,
          item: { id: "skill-1", name: "review", source: "codex", enabled: false },
        });
      }
      expect(input).toContain("/v1/skills?");
      expect(input).toContain("cwd=%2Ftmp%2Fskein");
      return jsonResponse({
        ok: true,
        skills: [{ id: "skill-1", name: "review", source: "codex" }],
      });
    });

    await expect(
      fetchCompanionSkills({ cwd: "/tmp/skein", project: "skein" }, fetchImpl),
    ).resolves.toMatchObject({
      state: "ready",
      data: [{ id: "skill-1", source: "codex", version: null, enabled: null }],
    });
    await expect(
      fetchCompanionSkillItem("skill-1", fetchImpl, undefined, {
        cwd: "/tmp/skein",
        project: "skein",
      }),
    ).resolves.toMatchObject({
      state: "ready",
      data: { id: "skill-1", source: "codex", enabled: false },
    });
  });

  it("treats a missing skills route as extras unavailable", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ ok: false }, 404));
    await expect(fetchCompanionSkills({ cwd: "/tmp/skein" }, fetchImpl)).resolves.toEqual({
      state: "missing",
    });
    await expect(fetchCompanionSkillItem("skill-1", fetchImpl)).resolves.toEqual({
      state: "missing",
    });
  });

  it("keeps P25/P26 status and management when skills routes 404", async () => {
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
    await expect(fetchCompanionSkills({}, fetchImpl)).resolves.toEqual({ state: "missing" });
  });

  it("previews a skill action without a token when the route allows it", async () => {
    const fetchImpl = vi.fn(async (input: string, init?: RequestInit) => {
      expect(input.endsWith("/v1/skills/preview")).toBe(true);
      expect(init?.method).toBe("POST");
      expect(new Headers(init?.headers).get("Authorization")).toBeNull();
      expect(JSON.parse(String(init?.body))).toEqual({
        action: "install",
        harness: "agents",
        scope: "project",
        path: "/tmp/review",
        cwd: "/tmp/skein",
        project: "skein",
      });
      return jsonResponse({
        ok: true,
        action: "install",
        targetPath: "/tmp/skein/.agents/skills/review",
        conflicts: ["review already exists"],
      });
    });

    await expect(
      previewCompanionSkill(
        {
          action: "install",
          harness: "agents",
          scope: "project",
          path: "/tmp/review",
          cwd: "/tmp/skein",
          project: "skein",
        },
        fetchImpl,
      ),
    ).resolves.toMatchObject({
      state: "ready",
      data: {
        targetPath: "/tmp/skein/.agents/skills/review",
        allowed: false,
        conflicts: [{ summary: "review already exists" }],
      },
    });
  });
});

describe("companion skills writes", () => {
  it("refuses ambiguous sync destinations and reports a skipped change", async () => {
    const fetchImpl = vi.fn(async (input: string) => {
      if (input.endsWith("/v1/session")) return jsonResponse({ token: "token" });
      if (input.endsWith("/v1/manage/write-check")) return jsonResponse({ ok: true, write: true });
      return jsonResponse({ ok: true, written: false });
    });
    await expect(previewCompanionSkill({ action: "sync", id: "copy" }, fetchImpl)).resolves.toEqual(
      { state: "error" },
    );
    expect(fetchImpl).not.toHaveBeenCalled();
    await expect(
      applyCompanionSkill(
        { action: "update", id: "copy", confirmed: true, previewId: "one" },
        { fetchImpl },
      ),
    ).resolves.toMatchObject({ ok: false, code: "write" });
  });
  it("does not apply a skill change without confirmation or a successful write check", async () => {
    const refused = vi.fn(async (input: string) => {
      if (input.endsWith("/v1/session")) return jsonResponse({ token: "session-token" });
      expect(input.endsWith("/v1/manage/write-check")).toBe(true);
      return jsonResponse({ ok: false, error: "write denied" }, 403);
    });

    await expect(
      applyCompanionSkill(
        {
          action: "remove",
          id: "skill-1",
          cwd: "/tmp/skein",
          confirmed: false,
        },
        { fetchImpl: refused },
      ),
    ).resolves.toEqual({ ok: false, code: "unconfirmed" });
    expect(refused).not.toHaveBeenCalled();

    await expect(
      applyCompanionSkill(
        {
          action: "remove",
          id: "skill-1",
          cwd: "/tmp/skein",
          confirmed: true,
        },
        { fetchImpl: refused },
      ),
    ).resolves.toEqual({ ok: false, code: "forbidden", message: "write denied" });
    expect(refused.mock.calls.some(([input]) => String(input).endsWith("/v1/skills/apply"))).toBe(
      false,
    );
  });

  it("does not call apply when the session is refused", async () => {
    const fetchImpl = vi.fn(async (input: string) => {
      expect(input.endsWith("/v1/session")).toBe(true);
      return jsonResponse({ ok: false }, 403);
    });

    await expect(
      applyCompanionSkill({ action: "disable", id: "skill-1", confirmed: true }, { fetchImpl }),
    ).resolves.toEqual({ ok: false, code: "session" });
    expect(fetchImpl.mock.calls.some(([input]) => String(input).endsWith("/v1/skills/apply"))).toBe(
      false,
    );
  });

  it("applies a skill change only after confirmation, write check, and a session", async () => {
    const fetchImpl = vi.fn(async (input: string, init?: RequestInit) => {
      if (input.endsWith("/v1/session")) return jsonResponse({ token: "session-token" });
      if (input.endsWith("/v1/manage/write-check")) {
        expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer session-token");
        return jsonResponse({ ok: true, write: true });
      }
      expect(input.endsWith("/v1/skills/apply")).toBe(true);
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer session-token");
      expect(JSON.parse(String(init?.body))).toEqual({
        action: "sync",
        harness: "claude",
        scope: "project",
        previewId: "preview-one",
        id: "skill-1",
        cwd: "/tmp/skein",
        project: "skein",
        confirm: true,
      });
      return jsonResponse({ ok: true, written: true });
    });

    await expect(
      applyCompanionSkill(
        {
          action: "sync",
          harness: "claude",
          scope: "project",
          previewId: "preview-one",
          id: "skill-1",
          cwd: "/tmp/skein",
          project: "skein",
          confirmed: true,
        },
        { fetchImpl },
      ),
    ).resolves.toEqual({ ok: true });
  });
});
