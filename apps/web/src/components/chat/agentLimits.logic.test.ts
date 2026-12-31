import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import {
  accountLocationLabel,
  agentPlanLabel,
  collectAgentLimits,
  collectOtherAgentLimits,
  limitRemainingTone,
  memberAccountLabel,
  packTwoColumns,
  weeklyForecast,
  weeklyForecastText,
} from "./agentLimits.logic";

const now = Date.parse("2026-12-24T12:00:00.000Z");
const checkedAt = "2026-12-24T11:59:00.000Z";
const HOUR = 3_600_000;

function weekly(usedPercent: number, hoursToReset: number): ServerProviderUsageWindow {
  return {
    id: "weekly",
    kind: "weekly",
    label: "Weekly",
    usedPercent,
    windowDurationMins: 7 * 24 * 60,
    resetsAt: new Date(now + hoursToReset * HOUR).toISOString(),
  };
}

function agent(
  driver: string,
  usageLimits: Partial<ServerProviderUsageLimits>,
  email?: string,
): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(driver),
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated", ...(email ? { email } : {}) },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: { checkedAt, windows: [], ...usageLimits },
  };
}

function machines(...configs: ReadonlyArray<readonly ServerProvider[]>) {
  return new Map(
    configs.map((providers, index) => [
      EnvironmentId.make(`machine-${index}`),
      { entry: { target: { label: `Machine ${index}` } }, serverConfig: { providers } },
    ]),
  );
}

const antigravity = new Set([ProviderDriverKind.make("antigravity")]);

describe("collectOtherAgentLimits", () => {
  it("lists other agents from every machine and leaves out the thread's own", () => {
    const { windows, missing } = collectOtherAgentLimits(
      machines(
        [agent("antigravity", { windows: [weekly(10, 48)] })],
        [
          agent("claudeAgent", { windows: [weekly(59, 78)] }),
          agent("codex", { windows: [weekly(23, 122)] }),
        ],
      ),
      antigravity,
      now,
    );
    expect(windows.map(({ driver, window }) => [driver, window.remainingPercent])).toEqual([
      ["claudeAgent", 41],
      ["codex", 77],
    ]);
    expect(missing).toEqual([]);
  });

  it("counts one account signed in on two machines once", () => {
    const claude = agent("claudeAgent", { windows: [weekly(59, 78)] }, "a@example.com");
    const { windows } = collectOtherAgentLimits(machines([claude], [claude]), antigravity, now);
    expect(windows).toHaveLength(1);
    expect(windows[0]?.window.members).toHaveLength(1);
  });

  it("names agents that need access or failed, but not ones without limits", () => {
    const { windows, missing } = collectOtherAgentLimits(
      machines([
        agent("opencode", { unavailable: { reason: "unsupported" } }),
        agent("codex", { unavailable: { reason: "probeFailed" } }),
        agent("claudeAgent", { needsUsageAccess: true }),
      ]),
      antigravity,
      now,
    );
    expect(windows).toEqual([]);
    expect(missing.map(({ provider }) => provider.driver)).toEqual(["codex", "claudeAgent"]);
  });
});

describe("weeklyForecast", () => {
  const text = (window: ServerProviderUsageWindow) => {
    const forecast = weeklyForecast(window, now);
    return forecast && weeklyForecastText(forecast);
  };

  it.each([
    // 59% used in 90 h leaves 41% for 62.5 h, short of the 78 h to the reset.
    [59, 78, "按当前均速，预计 2 天零 15 小时后用完"],
    [81, 97, "按当前均速，预计 17 小时后用完"],
    [23, 122, "按当前均速够用"],
    [100, 20, "本周额度已用完"],
    [0, 100, null],
    [5, 168, null],
  ])("%i%% used with %i h to the reset", (used, hours, expected) => {
    expect(text(weekly(used, hours))).toBe(expected);
  });

  it("skips windows that are not weekly", () => {
    expect(text({ ...weekly(59, 78), kind: "session" })).toBeNull();
  });
});

describe("collectAgentLimits", () => {
  it("orders agents by Usage page rank, merges same account across machines, and lists unavailable agents", () => {
    const claude = agent("claudeAgent", { windows: [weekly(59, 78)] }, "a@example.com");
    const { pools, missing } = collectAgentLimits(
      machines(
        [
          agent("antigravity", { windows: [weekly(10, 48)] }, "g@example.com"),
          claude,
          agent("opencode", { windows: [weekly(25, 96)] }),
          agent("grok", { windows: [weekly(45, 72)] }),
          agent("cursor", { unavailable: { reason: "probeFailed" } }),
        ],
        [
          claude,
          agent("codex", { windows: [weekly(23, 122)] }, "c@example.com"),
          agent("opencode", { unavailable: { reason: "unsupported" } }),
        ],
      ),
      now,
    );
    expect(pools.map((pool) => pool.driver)).toEqual([
      "codex",
      "claudeAgent",
      "grok",
      "opencode",
      "antigravity",
    ]);
    expect(pools[1]?.accounts).toHaveLength(1);
    expect(pools[1]?.accounts[0]?.environments).toHaveLength(2);
    expect(missing.map(({ provider }) => provider.driver)).toEqual(["cursor"]);
  });
});

describe("limitRemainingTone", () => {
  it.each([
    [0, "error"],
    [10, "error"],
    [11, "warning"],
    [20, "warning"],
    [21, null],
    [100, null],
  ] as const)("maps %i%% left to %s", (left, expected) => {
    expect(limitRemainingTone(left)).toBe(expected);
  });
});

describe("agentPlanLabel", () => {
  it("deduplicates and joins non-empty plans", () => {
    expect(agentPlanLabel([{ plan: undefined }, { plan: "  " }])).toBeNull();
    expect(agentPlanLabel([{ plan: "Max" }, { plan: "Max" }])).toBe("Max");
    expect(agentPlanLabel([{ plan: "Pro" }, { plan: "Max" }])).toBe("Pro · Max");
  });
});

describe("memberAccountLabel", () => {
  it("uses machine names when an unmerged account has no email or distinct display name", () => {
    expect(
      memberAccountLabel(
        {
          displayName: "OpenCode",
          email: undefined,
          environments: [{ environmentId: EnvironmentId.make("mac"), label: "MacBook" }],
          sourceLabel: null,
        },
        "OpenCode",
      ),
    ).toEqual({ primary: "MacBook", location: null });

    expect(
      memberAccountLabel(
        {
          displayName: null,
          email: undefined,
          environments: [{ environmentId: EnvironmentId.make("vps"), label: "Server" }],
          sourceLabel: null,
        },
        "OpenCode",
      ),
    ).toEqual({ primary: "Server", location: null });
  });

  it("keeps custom names and emails alongside the machine name", () => {
    expect(
      memberAccountLabel(
        {
          displayName: "Work",
          email: undefined,
          environments: [{ environmentId: EnvironmentId.make("mac"), label: "MacBook" }],
          sourceLabel: null,
        },
        "OpenCode",
      ),
    ).toEqual({ primary: "Work", location: "MacBook" });

    expect(
      memberAccountLabel(
        {
          displayName: null,
          email: "user@example.com",
          environments: [{ environmentId: EnvironmentId.make("mac"), label: "MacBook" }],
          sourceLabel: null,
        },
        "Claude",
      ),
    ).toEqual({ primary: null, location: "MacBook" });
  });

  it("reads hub source labels when there are no local environments", () => {
    expect(accountLocationLabel({ environments: [], sourceLabel: "Server · CLI Proxy" })).toBe(
      "Server · CLI Proxy",
    );
  });
});

describe("packTwoColumns", () => {
  it("packs five cards of varying heights into balanced independent columns", () => {
    const cards = [
      { id: "codex", h: 19 },
      { id: "claude", h: 19 },
      { id: "grok", h: 11 },
      { id: "opencode", h: 41 },
      { id: "antigravity", h: 33 },
    ];
    const [left, right] = packTwoColumns(cards, (card) => card.h);
    expect(left.map((card) => card.id)).toEqual(["codex", "grok", "antigravity"]);
    expect(right.map((card) => card.id)).toEqual(["claude", "opencode"]);
  });
});
