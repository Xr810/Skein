import { describe, expect, it, vi } from "vite-plus/test";

import { fetchCompanionPage } from "./companionSettings.logic";
import {
  companionFeedbackPath,
  companionRecommendationsPath,
  correctCompanionFeedback,
  fetchCompanionBenchmarks,
  fetchCompanionFeedback,
  fetchFeedbackCollection,
  saveFeedbackCollection,
  fetchCompanionRecommendations,
  importCompanionBenchmarks,
  parseCompanionBenchmarkItem,
  parseCompanionBenchmarkList,
  parseCompanionBenchmarkPreview,
  parseCompanionEvalBoolean,
  parseCompanionFeedbackItem,
  parseCompanionFeedbackList,
  parseCompanionRecommendationList,
  previewCompanionBenchmarkImport,
} from "./companionEval.logic";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("companion eval parse", () => {
  it("keeps missing version, date, completion, rework, and usage unknown", () => {
    expect(parseCompanionEvalBoolean("maybe")).toBeNull();
    expect(
      parseCompanionBenchmarkItem({
        id: "bench-1",
        name: "SWE-bench",
        version: "unknown",
      }),
    ).toEqual({
      id: "bench-1",
      name: "SWE-bench",
      model: null,
      taskType: null,
      version: null,
      date: null,
      source: null,
      completion: null,
      rework: null,
      usage: null,
      score: null,
      duplicate: false,
    });
    expect(
      parseCompanionBenchmarkList({
        ok: true,
        benchmarks: [
          {
            id: "bench-1",
            version: "1.2.0",
            date: "2027-01-02",
            completion: true,
            rework: false,
            usage: 1200,
          },
          { id: "bench-1", version: "dup" },
        ],
      }),
    ).toEqual([
      expect.objectContaining({
        id: "bench-1",
        version: "1.2.0",
        date: "2027-01-02",
        completion: true,
        rework: false,
        usage: "1200",
      }),
    ]);
    expect(
      parseCompanionFeedbackItem({
        id: "fb-1",
        task: "thread-1",
        success: "completed",
        reworked: "yes",
      }),
    ).toMatchObject({
      id: "fb-1",
      task: "thread-1",
      completion: true,
      rework: true,
      usage: null,
      version: null,
      date: null,
    });
    expect(
      parseCompanionRecommendationList({
        ok: true,
        taskType: "coding",
        suggested: "gpt-5",
        alternatives: ["claude"],
        reasons: ["benchmark"],
        actual: "claude",
        success: 0.8,
      }),
    ).toEqual([
      expect.objectContaining({
        taskType: "coding",
        suggested: "gpt-5",
        alternatives: ["claude"],
        reasons: ["benchmark"],
        actual: "claude",
        successRate: "0.8",
        usage: null,
        duration: null,
      }),
    ]);
    expect(companionFeedbackPath("thread 1")).toBe("/v1/feedback?task=thread%201");
    expect(companionRecommendationsPath("code review")).toBe(
      "/v1/recommendations?taskType=code%20review",
    );
    expect(
      parseCompanionBenchmarkPreview({
        ok: true,
        items: [{ id: "bench-2", duplicate: true }],
        summary: "1 duplicate skipped",
      }),
    ).toMatchObject({
      summary: "1 duplicate skipped",
      items: [{ id: "bench-2", duplicate: true, version: null }],
    });
    expect(
      parseCompanionBenchmarkPreview({
        ok: true,
        items: [],
        duplicates: [{ id: "bench-3", model: "model-a", version: "1" }],
      }),
    ).toMatchObject({
      items: [{ id: "bench-3", model: "model-a", duplicate: true, version: "1" }],
    });
    expect(parseCompanionFeedbackList({ ok: true })).toEqual([]);
    expect(
      parseCompanionRecommendationList({
        ok: true,
        records: [],
        taskType: "code",
        suggested: "model-b",
        actualChoice: "unknown",
        comparison: [{ model: "model-a", successRate: 1, rework: 1, time: 20, usage: 8 }],
      }),
    ).toEqual([
      expect.objectContaining({ suggested: "model-b", actual: null, taskType: "code" }),
      expect.objectContaining({ suggested: "model-a", successRate: "1", duration: "20" }),
    ]);
  });
});

describe("companion eval reads", () => {
  it("lists benchmarks, feedback, and recommendations without a write token", async () => {
    const fetchImpl = vi.fn(async (input: string, init?: RequestInit) => {
      expect(init?.method).toBe("GET");
      expect(new Headers(init?.headers).get("Authorization")).toBeNull();
      if (input.endsWith("/v1/benchmarks")) {
        return jsonResponse({
          ok: true,
          benchmarks: [{ id: "bench-1", version: "1.0.0", date: "2027-01-01" }],
        });
      }
      if (input.includes("/v1/feedback")) {
        expect(input).toContain("task=thread-1");
        return jsonResponse({
          ok: true,
          feedback: [{ id: "fb-1", task: "thread-1", completion: false, rework: true }],
        });
      }
      expect(input).toContain("/v1/recommendations?taskType=coding");
      return jsonResponse({
        ok: true,
        recommendations: [{ id: "rec-1", suggested: "gpt-5", usage: 42 }],
      });
    });

    await expect(fetchCompanionBenchmarks(fetchImpl)).resolves.toMatchObject({
      state: "ready",
      data: [{ id: "bench-1", version: "1.0.0", completion: null, usage: null }],
    });
    await expect(fetchCompanionFeedback("thread-1", fetchImpl)).resolves.toMatchObject({
      state: "ready",
      data: [{ id: "fb-1", completion: false, rework: true, usage: null }],
    });
    await expect(fetchCompanionRecommendations("coding", fetchImpl)).resolves.toMatchObject({
      state: "ready",
      data: [{ id: "rec-1", suggested: "gpt-5", usage: "42", version: null }],
    });
  });

  it("treats missing eval routes as extras unavailable", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ ok: false }, 404));
    await expect(fetchCompanionBenchmarks(fetchImpl)).resolves.toEqual({ state: "missing" });
    await expect(fetchCompanionFeedback("", fetchImpl)).resolves.toEqual({ state: "missing" });
    await expect(fetchCompanionRecommendations("", fetchImpl)).resolves.toEqual({
      state: "missing",
    });
    await expect(previewCompanionBenchmarkImport(undefined, fetchImpl)).resolves.toEqual({
      state: "missing",
    });
  });

  it("keeps P25–P28 status when eval routes 404", async () => {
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
    await expect(fetchCompanionBenchmarks(fetchImpl)).resolves.toEqual({ state: "missing" });
  });

  it("previews a benchmark import without a token when the route allows it", async () => {
    const fetchImpl = vi.fn(async (input: string, init?: RequestInit) => {
      expect(input.endsWith("/v1/benchmarks/import-preview")).toBe(true);
      expect(init?.method).toBe("POST");
      expect(new Headers(init?.headers).get("Authorization")).toBeNull();
      expect(JSON.parse(String(init?.body))).toEqual({});
      return jsonResponse({
        ok: true,
        items: [{ id: "bench-1", version: "1.0.0", duplicate: false }],
      });
    });

    await expect(previewCompanionBenchmarkImport(undefined, fetchImpl)).resolves.toMatchObject({
      state: "ready",
      data: { items: [{ id: "bench-1", version: "1.0.0" }] },
    });
  });
});

describe("companion eval writes", () => {
  it("keeps execution and acceptance independent", () => {
    expect(
      parseCompanionFeedbackItem({ id: "a", completed: true, success: "unknown" }),
    ).toMatchObject({ completion: true, accepted: null });
    expect(parseCompanionFeedbackItem({ id: "a", completed: true, success: false })).toMatchObject({
      completion: true,
      accepted: false,
    });
  });

  it("requires a confirmed project and reads the protected grant back after enabling and disabling", async () => {
    let policy: Record<string, unknown> = { enabled: false };
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/v1/session")) return jsonResponse({ token: "session-token" });
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer session-token");
      if (url.endsWith("/v1/manage/write-check")) return jsonResponse({ ok: true, write: true });
      expect(url.endsWith("/v1/manage/feedback/collection")).toBe(true);
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        expect(body).toEqual(
          policy.enabled
            ? { enabled: false, confirm: true }
            : { enabled: true, confirm: true, projectId: "local" },
        );
        policy = body.enabled
          ? { enabled: true, projectId: "local", since: "2027-01-01T10:00:00Z" }
          : { enabled: false };
      }
      return jsonResponse({ ok: true, ...policy });
    });
    await expect(
      saveFeedbackCollection({ enabled: true, projectId: "", confirmed: true }, fetchImpl),
    ).resolves.toMatchObject({ ok: false });
    await expect(
      saveFeedbackCollection({ enabled: true, projectId: "local", confirmed: false }, fetchImpl),
    ).resolves.toMatchObject({ ok: false });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await fetchFeedbackCollection(fetchImpl)).toEqual({ enabled: false });
    expect(
      await saveFeedbackCollection(
        { enabled: true, projectId: "local", confirmed: true },
        fetchImpl,
      ),
    ).toEqual({ ok: true });
    expect(await fetchFeedbackCollection(fetchImpl)).toMatchObject({
      enabled: true,
      projectId: "local",
    });
    expect(await saveFeedbackCollection({ enabled: false }, fetchImpl)).toEqual({ ok: true });
    expect(await fetchFeedbackCollection(fetchImpl)).toEqual({ enabled: false });
    expect(await fetchFeedbackCollection(async () => jsonResponse({}, 403))).toBeNull();
  });
  it("does not import or correct without confirmation or a successful write check", async () => {
    const refused = vi.fn(async (input: string) => {
      if (input.endsWith("/v1/session")) return jsonResponse({ token: "session-token" });
      expect(input.endsWith("/v1/manage/write-check")).toBe(true);
      return jsonResponse({ ok: false, error: "write denied" }, 403);
    });

    await expect(
      importCompanionBenchmarks({ confirmed: false }, { fetchImpl: refused }),
    ).resolves.toEqual({ ok: false, code: "unconfirmed" });
    await expect(
      correctCompanionFeedback(
        { id: "fb-1", confirmed: false, completion: true },
        { fetchImpl: refused },
      ),
    ).resolves.toEqual({ ok: false, code: "unconfirmed" });
    expect(refused).not.toHaveBeenCalled();

    await expect(
      saveFeedbackCollection({ enabled: true, projectId: "local", confirmed: true }, refused),
    ).resolves.toMatchObject({ ok: false, code: "forbidden" });
    expect(refused.mock.calls.some(([url]) => url.endsWith("/feedback/collection"))).toBe(false);

    await expect(
      importCompanionBenchmarks({ confirmed: true }, { fetchImpl: refused }),
    ).resolves.toEqual({ ok: false, code: "forbidden", message: "write denied" });
    expect(
      refused.mock.calls.some(([input]) => String(input).endsWith("/v1/benchmarks/import")),
    ).toBe(false);

    await expect(
      correctCompanionFeedback(
        { id: "fb-1", confirmed: true, rework: false },
        { fetchImpl: refused },
      ),
    ).resolves.toEqual({ ok: false, code: "forbidden", message: "write denied" });
    expect(
      refused.mock.calls.some(([input]) => String(input).endsWith("/v1/feedback/correct")),
    ).toBe(false);
  });

  it("does not call write routes when the session is refused", async () => {
    const fetchImpl = vi.fn(async (input: string) => {
      expect(input.endsWith("/v1/session")).toBe(true);
      return jsonResponse({ ok: false }, 403);
    });

    await expect(importCompanionBenchmarks({ confirmed: true }, { fetchImpl })).resolves.toEqual({
      ok: false,
      code: "session",
    });
    await expect(
      correctCompanionFeedback({ id: "fb-1", confirmed: true, comment: "fixed" }, { fetchImpl }),
    ).resolves.toEqual({ ok: false, code: "session" });
    expect(
      fetchImpl.mock.calls.some(
        ([input]) =>
          String(input).endsWith("/v1/benchmarks/import") ||
          String(input).endsWith("/v1/feedback/correct"),
      ),
    ).toBe(false);
  });

  it("imports and corrects only after confirmation, write check, and a session", async () => {
    const fetchImpl = vi.fn(async (input: string, init?: RequestInit) => {
      if (input.endsWith("/v1/session")) return jsonResponse({ token: "session-token" });
      if (input.endsWith("/v1/manage/write-check")) {
        expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer session-token");
        return jsonResponse({ ok: true, write: true });
      }
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer session-token");
      if (input.endsWith("/v1/benchmarks/import")) {
        expect(JSON.parse(String(init?.body))).toEqual({
          confirm: true,
          items: [{ id: "bench-1" }],
        });
        return jsonResponse({ ok: true });
      }
      expect(input.endsWith("/v1/feedback/correct")).toBe(true);
      expect(JSON.parse(String(init?.body))).toEqual({
        confirm: true,
        id: "fb-1",
        completion: true,
        completed: true,
        success: false,
        rework: false,
        usage: "12",
        comment: "corrected",
        feedback: "corrected",
      });
      return jsonResponse({ ok: true });
    });

    await expect(
      importCompanionBenchmarks({ confirmed: true, items: [{ id: "bench-1" }] }, { fetchImpl }),
    ).resolves.toEqual({ ok: true });
    await expect(
      correctCompanionFeedback(
        {
          id: "fb-1",
          confirmed: true,
          completion: true,
          accepted: false,
          rework: false,
          usage: "12",
          comment: "corrected",
        },
        { fetchImpl },
      ),
    ).resolves.toEqual({ ok: true });
  });
});
