import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ServerProviderUsageLimits,
  UsageLimitSourceSnapshot,
} from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import { describe, expect, it } from "vite-plus/test";

import {
  poolResetCredits,
  poolSources,
  primaryUsageWindow,
  resolveThreadDetailsLimits,
} from "./ThreadDetailsUsage.logic";

const now = Date.parse("2026-10-30T12:00:00.000Z");
const checkedAt = "2026-10-30T11:59:00.000Z";
const claude = ProviderDriverKind.make("claudeAgent");
const codex = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("claudeAgent");

function limitsAt(usedPercent: number): ServerProviderUsageLimits {
  return {
    checkedAt,
    windows: [
      {
        id: "five_hour",
        kind: "session",
        label: "Session",
        usedPercent,
        windowDurationMins: 300,
        resetsAt: "2026-10-30T13:17:00.000Z",
      },
    ],
  };
}

const unsupported: ServerProviderUsageLimits = {
  checkedAt,
  windows: [],
  unavailable: { reason: "unsupported" },
};

function claudeInstance(usageLimits: ServerProviderUsageLimits): ServerProvider {
  return {
    instanceId,
    driver: claude,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: {
      status: "authenticated",
      type: "customEndpoint",
      label: "Custom API endpoint",
      endpoint: "http://127.0.0.1:8317",
    },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits,
  };
}

interface HubAccountInput {
  readonly id: string;
  readonly driver?: ProviderDriverKind;
  readonly models?: readonly string[];
  readonly limits: ServerProviderUsageLimits;
}

function hub(
  label: string,
  accounts: readonly HubAccountInput[],
  origin = "http://127.0.0.1:8317",
): UsageLimitSourceSnapshot {
  return {
    id: UsageLimitSourceId.make(label),
    kind: "cliproxy",
    label,
    origin,
    checkedAt,
    accounts: accounts.map((account) => ({
      id: account.id,
      driver: account.driver ?? claude,
      ...(account.models ? { models: account.models } : {}),
      usageLimits: account.limits,
    })),
  };
}

function shown(
  own: ServerProviderUsageLimits,
  sources: readonly UsageLimitSourceSnapshot[],
  model: string | null,
) {
  const resolved = resolveThreadDetailsLimits(
    instanceId,
    model,
    [claudeInstance(own)],
    sources,
    now,
  );
  if (resolved?.kind !== "pool") return resolved;
  return {
    kind: resolved.kind,
    rows: resolved.windows.map((window) => ({
      label: window.label,
      left: window.remainingPercent,
      accounts: window.members.length,
      from: poolSources(window),
    })),
  };
}

describe("resolveThreadDetailsLimits", () => {
  it("pools only the accounts the hub routes the model to, even of another driver", () => {
    const sources = [
      hub("Hub", [
        { id: "a.json", models: ["claude-opus-5-5"], limits: limitsAt(10) },
        { id: "c.json", driver: codex, models: ["gpt-5.6-sol"], limits: limitsAt(30) },
      ]),
    ];
    expect(shown(unsupported, sources, "gpt-5.6-sol[1m]")).toEqual({
      kind: "pool",
      rows: [{ label: "Session", left: 70, accounts: 1, from: { hubs: ["Hub"], signedIn: false } }],
    });
  });
});

describe("primaryUsageWindow", () => {
  it("keeps the short session first even when the weekly limit is nearly empty and resets sooner", () => {
    const session = { window: limitsAt(10).windows[0]! };
    const weekly = {
      window: {
        ...session.window,
        kind: "weekly" as const,
        id: "weekly",
        label: "Weekly",
        usedPercent: 99,
        windowDurationMins: undefined,
        resetsAt: "2026-10-30T12:01:00.000Z",
      },
    };
    expect(primaryUsageWindow([weekly, session], now)).toBe(session);
    const hourly = { window: { ...weekly.window, kind: "other" as const, windowDurationMins: 60 } };
    expect(primaryUsageWindow([session, hourly], now)).toBe(hourly);
  });

  it("uses the nearest future reset for otherwise unknown periods", () => {
    const unknown = {
      ...limitsAt(10).windows[0]!,
      kind: "other" as const,
      windowDurationMins: undefined,
    };
    const earlier = { window: { ...unknown, resetsAt: "2026-10-30T12:30:00.000Z" } };
    expect(
      primaryUsageWindow(
        [{ window: { ...unknown, resetsAt: checkedAt } }, { window: unknown }, earlier],
        now,
      ),
    ).toBe(earlier);
  });
});

it("shows each routed account's reported reset balance once, including zero", () => {
  const resolved = resolveThreadDetailsLimits(
    instanceId,
    null,
    [claudeInstance(unsupported)],
    [
      hub("Hub", [
        { id: "a.json", limits: { ...limitsAt(10), resetCredits: { availableCount: 0 } } },
        { id: "b.json", limits: { ...limitsAt(25), resetCredits: { availableCount: 3 } } },
        { id: "c.json", limits: limitsAt(40) },
      ]),
    ],
    now,
  );
  if (resolved?.kind !== "pool") throw new Error("Expected a pool");
  expect(
    poolResetCredits([...resolved.windows, ...resolved.windows]).map(({ label, credits }) => [
      label,
      credits,
    ]),
  ).toEqual([
    ["a", 0],
    ["b", 3],
  ]);
});
