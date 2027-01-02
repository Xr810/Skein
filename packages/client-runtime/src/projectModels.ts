import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ServerProviderUsageLimits,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  planUsageWindows,
  windowLimitsModel,
  hubRoutes,
  instanceHubs,
} from "@t3tools/shared/usageLimits";
import * as Hash from "effect/Hash";
import { threadRuntimeIsActive, type EnvironmentThreadShell } from "./state/models.ts";

export interface ProjectModel {
  key: string;
  label: string;
  accountKey?: string;
  instanceId: ProviderInstanceId;
  model: string;
  load: number;
  usage: {
    source: string;
    account: string;
    updatedAt: string | null;
    stale: boolean;
    remainingPercent: number | null;
    resetsAt: string | null;
    balance: string | null;
  } | null;
}

export interface ProjectBenchmark {
  key: string;
  category: string;
  source: string;
  version: string;
  date: string;
  conditions: string;
  score: number;
  priceUsd?: number;
}

export interface ProjectFeedback {
  key: string;
  category: string;
  success: boolean;
  rework: boolean;
  costUsd?: number;
}

export function summarizeProjectFeedback(feedback: readonly ProjectFeedback[]) {
  const costs = feedback.flatMap(({ costUsd }) =>
    costUsd !== undefined && Number.isFinite(costUsd) && costUsd >= 0 ? [costUsd] : [],
  );
  return {
    count: feedback.length,
    successes: feedback.filter((row) => row.success).length,
    rework: feedback.filter((row) => row.rework).length,
    costUsd: costs.length ? costs.reduce((sum, cost) => sum + cost, 0) : null,
  };
}

function accountKey(provider: ServerProvider) {
  const { auth, driver, instanceId, usageLimits } = provider;
  return JSON.stringify([
    driver,
    auth.endpoint,
    auth.workspaceId,
    auth.email?.trim().toLowerCase() ??
      auth.profileId ??
      usageLimits?.credentialFingerprint ??
      instanceId,
  ]);
}

type Report = { source: string; account: string; limits: ServerProviderUsageLimits };

function reportTime(limits: ServerProviderUsageLimits, now: number) {
  const time = Date.parse(limits.checkedAt);
  return time <= now + 60_000 ? time : -Infinity;
}

function readUsage(report: Report, driver: string, model: string, now: number) {
  const { source, account, limits } = report;
  const windows = planUsageWindows(driver, limits.windows);
  const hasPlan =
    driver === "claudeAgent" && windows.some((w) => w.id === "five_hour" || w.id === "seven_day");
  const applicable = windows.filter(
    (w) =>
      !(hasPlan && w.id === "monthly_spend") &&
      (!w.modelIds || w.modelIds.includes(model)) &&
      (!w.providerIds || w.providerIds.includes(model.split("/")[0] ?? "")) &&
      windowLimitsModel(w, model),
  );
  // The tightest window sets capacity, but any applicable reset invalidates the whole reading.
  let tightest: (typeof applicable)[number] | undefined;
  let resetsAt: string | null = null;
  let earliestReset = Infinity;
  for (const window of applicable) {
    if (!tightest || window.usedPercent > tightest.usedPercent) tightest = window;
    if (!window.resetsAt) continue;
    const reset = Date.parse(window.resetsAt);
    if (reset < earliestReset) {
      earliestReset = reset;
      resetsAt = window.resetsAt;
    }
  }
  const age = now - reportTime(limits, now);
  const stale =
    earliestReset <= now ||
    !Number.isFinite(age) ||
    age >= 15 * 60_000 ||
    Boolean(limits.unavailable || limits.needsUsageAccess || !tightest);
  return {
    blocked: !stale && applicable.some((w) => w.usedPercent >= 100 && !w.overageAllowed),
    usage: {
      source: tightest ? [source, tightest.label].join(" · ") : source,
      account,
      updatedAt: limits.checkedAt,
      stale,
      remainingPercent: stale || !tightest ? null : 100 - tightest.usedPercent,
      resetsAt,
      balance: null,
    },
  };
}

export function projectModelCatalog(
  environmentId: EnvironmentId,
  entries: readonly {
    snapshot: ServerProvider;
    displayName: string;
    options: readonly { slug: string; name: string }[];
  }[],
  sources: UsageLimitSourceSnapshots,
  threads: readonly EnvironmentThreadShell[],
  now: number,
): ProjectModel[] {
  const accounts = new Map<ProviderInstanceId, string>();
  const latest = new Map<string, Report>();
  const load = new Map<string, number>();
  for (const { snapshot, displayName } of entries) {
    const key = accountKey(snapshot);
    accounts.set(snapshot.instanceId, key);
    const previous = latest.get(key);
    const limits = snapshot.usageLimits;
    if (limits && (!previous || reportTime(limits, now) > reportTime(previous.limits, now))) {
      latest.set(key, {
        source: displayName,
        account: snapshot.auth.email ?? snapshot.auth.label ?? displayName,
        limits,
      });
    }
  }
  for (const thread of threads) {
    const key = accounts.get(thread.providerInstanceId);
    if (key && thread.environmentId === environmentId && threadRuntimeIsActive(thread.runtime)) {
      load.set(key, (load.get(key) ?? 0) + 1);
    }
  }
  return entries.flatMap(({ snapshot, displayName, options }) => {
    const { instanceId, driver } = snapshot;
    const key = accountKey(snapshot);
    const hubs = instanceHubs(snapshot, sources);
    const http = sources.flatMap((s) =>
      s.kind === "http" && !s.error
        ? (s.quotaAccounts ?? []).flatMap((a) =>
            a.providerInstanceId === instanceId
              ? [
                  {
                    source: s.label,
                    account: a.label,
                    limits: { checkedAt: s.checkedAt, windows: a.windows },
                  },
                ]
              : [],
          )
        : [],
    );
    return options.flatMap(({ slug, name }) => {
      const routes = hubRoutes(hubs, driver, slug);
      const routed = hubs.flatMap((h) =>
        h.error
          ? []
          : h.accounts.filter(routes).map((a) => ({
              source: h.label,
              account: a.email ?? displayName,
              limits: a.usageLimits,
            })),
      );
      // A pool with several possible logins does not promise any one login's quota.
      const report = http.length
        ? http.length === 1
          ? http[0]
          : null
        : hubs.length
          ? routed.length === 1
            ? routed[0]
            : null
          : latest.get(key);
      const result = report ? readUsage(report, driver, slug, now) : null;
      if (result?.blocked) return [];
      return [
        {
          key: JSON.stringify([environmentId, Hash.string(key), instanceId, slug]),
          instanceId,
          model: slug,
          accountKey: String(Hash.string(key)),
          label: [displayName, name].join(" · "),
          usage: result?.usage ?? null,
          load: load.get(key) ?? 0,
        },
      ];
    });
  });
}

export type ProjectModelReason =
  | "manual"
  | "unavailable"
  | "insufficient"
  | "benchmark"
  | "quota"
  | "price"
  | "load"
  | "history"
  | "unknownQuota";

export function recommendProjectModel(input: {
  models: readonly ProjectModel[];
  category: string;
  difficulty: "easy" | "normal" | "hard";
  fixedKey: string;
  manualKey?: string | undefined;
  benchmarks: readonly ProjectBenchmark[];
  feedback: readonly ProjectFeedback[];
  disabledKeys?: readonly string[];
}): {
  choice: ProjectModel | null;
  alternatives: readonly ProjectModel[];
  reasons: readonly ProjectModelReason[];
  mode: "manual" | "fixed" | "recommended" | "unavailable";
} {
  const eligible = input.models.filter((m) => !input.disabledKeys?.includes(m.key));
  const finish = (
    choice: ProjectModel | undefined,
    mode: "manual" | "fixed" | "recommended",
    reasons: ProjectModelReason[],
  ) => {
    if (!choice) reasons.push("unavailable");
    else if (choice.usage?.remainingPercent == null || choice.usage.stale)
      reasons.push("unknownQuota");
    return {
      choice: choice ?? null,
      mode: choice ? mode : ("unavailable" as const),
      reasons,
      alternatives: eligible.filter((m) => m !== choice),
    };
  };
  if (input.manualKey !== undefined)
    return finish(
      eligible.find((m) => m.key === input.manualKey),
      "manual",
      ["manual"],
    );
  const fixed = eligible.find((m) => m.key === input.fixedKey);
  const eligibleKeys = new Set(eligible.map((m) => m.key));
  const groups = new Map<string, Map<string, ProjectBenchmark>>();
  for (const b of input.benchmarks) {
    if (
      b.category !== input.category ||
      !b.source.trim() ||
      !b.version.trim() ||
      !b.conditions.trim() ||
      !Number.isFinite(Date.parse(b.date)) ||
      !Number.isFinite(b.score) ||
      !eligibleKeys.has(b.key)
    )
      continue;
    const group = JSON.stringify([b.source.trim(), b.version.trim(), b.conditions.trim()]);
    const rows = groups.get(group) ?? new Map<string, ProjectBenchmark>();
    const existing = rows.get(b.key);
    if (!existing || Date.parse(existing.date) < Date.parse(b.date)) rows.set(b.key, b);
    groups.set(group, rows);
  }
  const comparable = [...groups.values()].sort((a, b) => b.size - a.size)[0];
  const byModel = new Map<string, ProjectFeedback[]>();
  for (const row of input.feedback) {
    if (row.category !== input.category || !eligibleKeys.has(row.key)) continue;
    const samples = byModel.get(row.key) ?? [];
    samples.push(row);
    byModel.set(row.key, samples);
  }
  const history = eligible.map((model) => {
    const { count, successes, rework } = summarizeProjectFeedback(byModel.get(model.key) ?? []);
    return { model, count, successes, rework };
  });
  const measured = comparable && comparable.size >= 2;
  const candidates = history.filter((row) =>
    measured ? comparable.has(row.model.key) : row.count >= 3,
  );
  if (candidates.length < 2) return finish(fixed, "fixed", ["insufficient"]);
  const reasons: ProjectModelReason[] = [];
  let finalists = candidates;
  function select(
    reason: ProjectModelReason,
    value: (row: (typeof candidates)[number]) => number | undefined,
  ) {
    if (finalists.length < 2) return;
    const values = finalists.map(value);
    if (values.some((v) => v === undefined || !Number.isFinite(v))) return;
    const best = Math.max(...values.map((v) => v ?? -Infinity));
    const next = finalists.filter((_, i) => values[i] === best);
    if (next.length < finalists.length) reasons.push(reason);
    finalists = next;
  }
  function price() {
    select("price", ({ model }) => {
      const amount = comparable?.get(model.key)?.priceUsd;
      return amount !== undefined && amount >= 0 ? -amount : undefined;
    });
  }
  function quality() {
    if (measured) select("benchmark", ({ model }) => comparable.get(model.key)?.score);
    select("history", (row) => (row.count >= 3 ? row.successes / row.count : undefined));
    select("history", (row) => (row.count >= 3 ? -row.rework / row.count : undefined));
  }
  function quota() {
    select("quota", ({ model }) =>
      model.usage?.stale ? undefined : (model.usage?.remainingPercent ?? undefined),
    );
  }
  if (input.difficulty === "easy") price();
  if (input.difficulty === "hard") quality();
  quota();
  if (input.difficulty !== "hard") quality();
  if (input.difficulty !== "easy") price();
  select("load", ({ model }) => -model.load);
  if (finalists.length !== 1) return finish(fixed, "fixed", ["insufficient"]);
  return finish(finalists[0]?.model, "recommended", [...new Set(reasons)]);
}
