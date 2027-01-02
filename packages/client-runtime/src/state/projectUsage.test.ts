import { expect, it } from "@effect/vitest";
import { NodeId, ProviderThreadId, ProviderTurnId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProviderTurn } from "@t3tools/contracts/orchestrationV2";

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
