import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  projectModelCatalog,
  recommendProjectModel,
  summarizeProjectFeedback,
} from "./projectModels.ts";

const environmentId = EnvironmentId.make("test");
const now = Date.parse("2026-12-20T10:00:00Z");
function entry(id: string, age: number, usedPercent: number) {
  const checkedAt = DateTime.formatIso(DateTime.makeUnsafe(now - age * 60_000));
  const snapshot: ServerProvider = {
    instanceId: ProviderInstanceId.make(id),
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated", profileId: "shared-profile" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt,
      windows: [{ id: "primary", kind: "weekly", label: "Week", usedPercent, modelIds: ["one"] }],
    },
  };
  return {
    snapshot,
    displayName: id,
    options: [
      { slug: "one", name: "One" },
      { slug: "two", name: "Two" },
    ],
  };
}

describe("project model routing", () => {
  it("expires the entire model reading at the first applicable reset until a fresh probe", () => {
    const iso = (minutes: number) =>
      DateTime.formatIso(DateTime.makeUnsafe(now + minutes * 60_000));
    const catalog = (minute: number, usedPercent: number, checked = 0) => {
      const provider = entry("a", -checked, usedPercent);
      const session = {
        id: "five_hour",
        kind: "session",
        label: "Session",
        usedPercent,
        modelIds: ["one"],
        resetsAt: iso(checked + 1),
      } as const;
      const snapshot: ServerProvider = {
        ...provider.snapshot,
        driver: ProviderDriverKind.make("claudeAgent"),
        usageLimits: {
          checkedAt: iso(checked),
          windows: [
            { id: "seven_day", kind: "weekly", label: "Week", usedPercent: 20, resetsAt: iso(60) },
            session,
            { ...session, id: "other", providerIds: ["elsewhere"], resetsAt: iso(-1) },
            { ...session, id: "monthly_spend", resetsAt: iso(-1) },
          ],
        },
      };
      return projectModelCatalog(
        environmentId,
        [{ ...provider, snapshot }],
        [],
        [],
        now + minute * 60_000,
      );
    };

    expect(catalog(0, 100).map((m) => m.model)).toEqual(["two"]);
    expect(catalog(0, 5)[0]?.usage).toMatchObject({ remainingPercent: 80, resetsAt: iso(1) });
    expect(catalog(1, 5)[0]?.usage).toMatchObject({ stale: true, remainingPercent: null });
    const expired = catalog(2, 100);
    expect(expired[0]?.usage).toMatchObject({ stale: true, remainingPercent: null });
    expect(expired[1]?.usage).toMatchObject({
      stale: false,
      remainingPercent: 80,
      resetsAt: iso(60),
    });
    expect(catalog(2, 10, 2)[0]?.usage).toMatchObject({
      stale: false,
      remainingPercent: 80,
      resetsAt: iso(3),
    });
  });

  it("shares the newest quota across logins, respects model scope and never infers capacity from expired reports", () => {
    const entries = [entry("a", 10, 100), entry("b", 2, 10)];
    const catalog = projectModelCatalog(environmentId, entries, [], [], now);
    expect(catalog.map((m) => m.usage?.remainingPercent)).toEqual([90, null, 90, null]);
    const future = entry("future", -5, 100);
    for (const duplicates of [
      [future, ...entries],
      [...entries, future],
    ]) {
      expect(
        projectModelCatalog(environmentId, duplicates, [], [], now)
          .filter((m) => m.model === "one")
          .map((m) => m.usage?.remainingPercent),
      ).toEqual([90, 90, 90]);
    }
    expect(new Set(catalog.map((m) => m.key)).size).toBe(4);
    expect(catalog.map((m) => m.key).join()).not.toContain("shared-profile");
    expect(
      projectModelCatalog(environmentId, [entry("a", 1, 100)], [], [], now).map((m) => m.model),
    ).toEqual(["two"]);
    expect(
      projectModelCatalog(environmentId, [entry("a", 30, 100)], [], [], now)[0]?.usage,
    ).toMatchObject({ stale: true, remainingPercent: null });
  });

  const models = projectModelCatalog(environmentId, [entry("a", 1, 10)], [], [], now);
  const benchmarks = models.map((m, i) => ({
    key: m.key,
    category: "code",
    source: "suite",
    version: "1",
    conditions: "same",
    date: "2026-12-20",
    score: i,
    priceUsd: i,
  }));
  const input = {
    models,
    category: "code",
    fixedKey: models[0]!.key,
    benchmarks,
    feedback: [],
    difficulty: "hard",
  } as const;
  it("waits for an unavailable manual choice and falls back when versions differ", () => {
    expect(recommendProjectModel({ ...input, manualKey: models[0]!.key })).toMatchObject({
      choice: models[0],
      mode: "manual",
      reasons: ["manual"],
    });
    expect(recommendProjectModel({ ...input, manualKey: "gone" })).toMatchObject({
      choice: null,
      mode: "unavailable",
    });
    const mixed = benchmarks.map((b, i) => ({ ...b, version: String(i) }));
    expect(recommendProjectModel({ ...input, benchmarks: mixed })).toMatchObject({
      choice: models[0],
      mode: "fixed",
    });
    expect(recommendProjectModel(input)).toMatchObject({
      choice: models[1],
      reasons: ["benchmark", "unknownQuota"],
    });
    expect(recommendProjectModel({ ...input, difficulty: "easy" })).toMatchObject({
      choice: models[0],
      reasons: ["price"],
    });
  });
  it("requires repeated outcomes from the same task category and keeps unreported cost unknown", () => {
    const feedback = models.flatMap((m, i) =>
      Array.from({ length: 3 }, () => ({
        key: m.key,
        category: "code",
        success: true,
        rework: i === 0,
      })),
    );
    expect(summarizeProjectFeedback(feedback)).toEqual({
      count: 6,
      successes: 6,
      rework: 3,
      costUsd: null,
    });
    expect(recommendProjectModel({ ...input, benchmarks: [], feedback })).toMatchObject({
      choice: models[1],
      reasons: ["history", "unknownQuota"],
    });
    expect(recommendProjectModel({ ...input, category: "review", feedback }).mode).toBe("fixed");
  });
});
