import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  ProviderThreadId,
  ProviderTurnId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { expect, it } from "vite-plus/test";
import {
  projectUsageRanking,
  recordProjectUsage,
  type UsageLedger,
  type UsageDriver,
} from "./projectUsage.ts";

it("keeps project shares local across worker replays, provider changes and identical remote ids", () => {
  const main = {
    environmentId: EnvironmentId.make("local"),
    projectId: ProjectId.make("project"),
    id: ThreadId.make("main"),
    title: "Main",
  };
  const worker = { ...main, id: ThreadId.make("worker"), title: "Worker" };
  const remote = { ...main, environmentId: EnvironmentId.make("remote") };
  const other = { ...worker, projectId: ProjectId.make("other") };
  const threads = [main, worker, remote, other];
  let ledger: UsageLedger = new Map();
  function record(thread: typeof main, driver: UsageDriver, inputTokens: number) {
    const providerThreadId = ProviderThreadId.make(driver);
    const turn = {
      id: ProviderTurnId.make(driver + "-turn"),
      providerThreadId,
      turnTokenUsage: {
        usageScope: "main_agent" as const,
        usageStatus: "complete" as const,
        hasSubagents: false,
        inputTokens,
        cachedInputTokens: 5,
        outputTokens: 10,
      },
    };
    ledger = recordProjectUsage(ledger, thread.environmentId, {
      thread,
      providerThreads: [
        { appThreadId: thread.id, id: providerThreadId, driver: ProviderDriverKind.make(driver) },
      ],
      providerTurns: [
        turn,
        {
          ...turn,
          id: ProviderTurnId.make("partial"),
          turnTokenUsage: { ...turn.turnTokenUsage, usageStatus: "partial" },
        },
        {
          ...turn,
          id: ProviderTurnId.make("local"),
          turnTokenUsage: { ...turn.turnTokenUsage, localCommand: true },
        },
      ],
    });
  }
  record(main, "claudeAgent", 30);
  record(worker, "claudeAgent", 50);
  const previous = ledger;
  record(worker, "claudeAgent", 50);
  expect(ledger).toBe(previous);
  record(worker, "codex", 90);
  record(remote, "claudeAgent", 990);
  record(other, "claudeAgent", 490);
  expect(projectUsageRanking(ledger, main, threads)).toEqual({
    total: 200,
    rows: [
      { title: "Worker", id: worker.id, tokens: 160, share: 0.8 },
      { title: "Main", id: main.id, tokens: 40, share: 0.2 },
    ],
  });
  expect(projectUsageRanking(ledger, main, threads, "claudeAgent")).toEqual({
    total: 100,
    rows: [
      { title: "Worker", id: worker.id, tokens: 60, share: 0.6 },
      { title: "Main", id: main.id, tokens: 40, share: 0.4 },
    ],
  });
  expect(projectUsageRanking(ledger, other, threads, "claudeAgent").total).toBe(500);
  expect(projectUsageRanking(ledger, remote, threads, "claudeAgent").total).toBe(1000);
  expect(projectUsageRanking(ledger, main, threads, "codex").rows).toEqual([
    { title: "Worker", id: worker.id, tokens: 100, share: 1 },
  ]);
});
