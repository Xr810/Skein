import { expect, it } from "@effect/vitest";
import { NodeId, ProviderThreadId, ProviderTurnId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProviderTurn } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";

import { v2Now, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import { summarizeProjectUsage, summarizeThreadUsage } from "./projectUsage.ts";

const turn = {
  id: ProviderTurnId.make("turn"),
  providerThreadId: ProviderThreadId.make("provider"),
  nodeId: NodeId.make("node"),
  runAttemptId: null,
  nativeTurnRef: null,
  ordinal: 1,
  startedAt: v2Now,
  completedAt: v2Now,
  status: "completed",
  turnTokenUsage: {
    usageScope: "main_agent",
    usageStatus: "complete",
    hasSubagents: false,
    inputTokens: 370,
    cachedInputTokens: 100,
    cacheCreationTokens: 20,
    outputTokens: 50,
    reasoningTokens: 5,
  },
} satisfies OrchestrationV2ProviderTurn;

it("splits cache tokens once without duplicating reasoning, repeated turns or local commands", () => {
  const usage = summarizeThreadUsage(v2ThreadShell, {
    providerTurns: [
      turn,
      turn,
      { ...turn, id: ProviderTurnId.make("active"), status: "running" },
      { ...turn, id: ProviderTurnId.make("dropped"), promptDropped: true },
      {
        ...turn,
        id: ProviderTurnId.make("local"),
        turnTokenUsage: { ...turn.turnTokenUsage, localCommand: true },
      },
    ],
    checkpoints: [],
  });
  expect(usage.partial).toBe(false);
  expect(usage.row).toMatchObject({
    input: 250,
    output: 50,
    cacheRead: 100,
    cacheWrite: 20,
    total: 420,
    turns: 1,
  });
});

it("counts archived work and distinguishes missing counters from a measured zero", () => {
  const missing = summarizeThreadUsage(v2ThreadShell, {
    providerTurns: [
      { ...turn, turnTokenUsage: { ...turn.turnTokenUsage, usageStatus: "partial" } },
    ],
    checkpoints: [],
  });
  const archived = summarizeThreadUsage(
    {
      ...v2ThreadShell,
      id: ThreadId.make("archived"),
      archivedAt: v2Now,
      settledOverride: "settled",
    },
    { providerTurns: [turn], checkpoints: [] },
  );
  const zero = summarizeThreadUsage(
    { ...v2ThreadShell, id: ThreadId.make("zero") },
    {
      providerTurns: [
        {
          ...turn,
          turnTokenUsage: {
            usageScope: "main_agent",
            usageStatus: "complete",
            hasSubagents: false,
            inputTokens: 0,
            outputTokens: 0,
          },
        },
      ],
      checkpoints: [],
    },
  );
  const usage = summarizeProjectUsage([missing, zero, archived], false);
  expect(usage).toMatchObject({ partial: true, total: 420, completed: 1, turns: 2 });
  expect(usage.rows.map((row) => row.total)).toEqual([420, 0, null]);
  expect(usage.rows[0]?.archived).toBe(true);
});

it("counts provider extras once alongside separately metered child threads", () => {
  const extra = {
    ...turn,
    turnTokenUsage: {
      ...turn.turnTokenUsage,
      otherUsage: { inputTokens: 85, outputTokens: 15 },
    },
  };
  const parent = summarizeThreadUsage(v2ThreadShell, {
    providerTurns: [
      extra,
      extra,
      {
        ...extra,
        id: ProviderTurnId.make("incomplete"),
        turnTokenUsage: { ...extra.turnTokenUsage, usageStatus: "partial" },
      },
    ],
    checkpoints: [],
  });
  const child = summarizeThreadUsage(
    {
      ...v2ThreadShell,
      id: ThreadId.make("child"),
      lineage: {
        ...v2ThreadShell.lineage,
        parentThreadId: v2ThreadShell.id,
        relationshipToParent: "subagent",
      },
    },
    { providerTurns: [{ ...turn, id: ProviderTurnId.make("child-turn") }], checkpoints: [] },
  );
  const usage = summarizeProjectUsage([child, parent], false);
  expect(usage).toMatchObject({
    input: 500,
    output: 100,
    cacheRead: 200,
    cacheWrite: 40,
    additional: 100,
    total: 940,
    turns: 2,
    partial: true,
  });
  expect(usage.rows.map(({ total, additional }) => [total, additional])).toEqual([
    [520, 100],
    [420, 0],
  ]);
});

it("flags a missing Claude child ledger without discarding the measured main turn", () => {
  const claude = {
    ...turn,
    nativeTurnRef: {
      driver: ProviderDriverKind.make("claudeAgent"),
      nativeId: "root",
      strength: "weak" as const,
    },
    turnTokenUsage: { ...turn.turnTokenUsage, hasSubagents: true },
  };
  const missing = summarizeThreadUsage(v2ThreadShell, { providerTurns: [claude], checkpoints: [] });
  expect(missing).toMatchObject({ partial: true, row: { total: 420, additional: 0 } });
  const measured = summarizeThreadUsage(v2ThreadShell, {
    providerTurns: [
      {
        ...claude,
        turnTokenUsage: {
          ...claude.turnTokenUsage,
          otherUsage: { inputTokens: 14, outputTokens: 6 },
        },
      },
    ],
    checkpoints: [],
  });
  expect(measured).toMatchObject({ partial: false, row: { total: 440, additional: 20 } });
});
