import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isDeliveredProviderTurn,
  ORCHESTRATION_V2_WS_METHODS as methods,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { request } from "../rpc/client.ts";
import { readHistoryShells, recoverHistoryRead } from "./historyShells.ts";

type Shell = OrchestrationV2ThreadShell;
type Records = Pick<OrchestrationV2ThreadProjection, "providerTurns" | "checkpoints">;

function counts() {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, additional: 0, turns: 0 };
}

export function summarizeThreadUsage(shell: Shell, records: Records | null) {
  const tokens = counts();
  const paths = new Set<string>();
  let partial = records === null;
  const seen = new Set<string>();
  for (const turn of records?.providerTurns ?? []) {
    const usage = turn.turnTokenUsage;
    if (
      seen.has(turn.id) ||
      !isDeliveredProviderTurn(turn) ||
      usage?.localCommand ||
      turn.status === "pending" ||
      turn.status === "running"
    )
      continue;
    seen.add(turn.id);
    // Context snapshots repeat earlier inputs. Only the turn ledger attributes work to this thread.
    if (usage?.usageStatus !== "complete") {
      partial = true;
      continue;
    }
    const read = usage.cachedInputTokens ?? 0;
    const write = usage.cacheCreationTokens ?? 0;
    if (read + write > usage.inputTokens) {
      partial = true;
      continue;
    }
    tokens.input += usage.inputTokens - read - write;
    tokens.output += usage.outputTokens;
    tokens.cacheRead += read;
    tokens.cacheWrite += write;
    // Claude's ledger delta includes native child work and compaction, without a cache split.
    if (usage.otherUsage) {
      tokens.additional += usage.otherUsage.inputTokens + usage.otherUsage.outputTokens;
    } else if (usage.hasSubagents && turn.nativeTurnRef?.driver === "claudeAgent") {
      partial = true;
    }
    tokens.turns++;
  }
  for (const checkpoint of records?.checkpoints ?? []) {
    if (
      checkpoint.threadId !== shell.id ||
      checkpoint.conversationOnly ||
      checkpoint.status === "stale" ||
      checkpoint.runId === null
    )
      continue;
    if (checkpoint.status !== "ready") {
      partial = true;
      continue;
    }
    if (checkpoint.filesTotal && checkpoint.filesTotal.count > checkpoint.files.length)
      partial = true;
    for (const file of checkpoint.files) paths.add(file.path);
  }
  return {
    row: {
      ...tokens,
      id: shell.id,
      title: shell.title,
      archived: shell.archivedAt !== null,
      files: paths.size,
      total: tokens.turns
        ? tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite + tokens.additional
        : null,
    },
    completed: shell.status === "completed" || shell.settledOverride === "settled",
    partial,
    paths,
    worktree: shell.worktreePath,
  };
}

export function summarizeProjectUsage(
  threads: readonly ReturnType<typeof summarizeThreadUsage>[],
  incomplete: boolean,
) {
  const tokens = counts();
  const files = new Set<string>();
  let completed = 0;
  let total = 0;
  const rows = threads.map(({ row, paths, worktree, completed: done }) => {
    if (done) completed++;
    tokens.input += row.input;
    tokens.output += row.output;
    tokens.cacheRead += row.cacheRead;
    tokens.cacheWrite += row.cacheWrite;
    tokens.additional += row.additional;
    tokens.turns += row.turns;
    total += row.total ?? 0;
    for (const path of paths) files.add(JSON.stringify([worktree, path]));
    return row;
  });
  rows.sort((a, b) => (b.total ?? -1) - (a.total ?? -1) || a.title.localeCompare(b.title));
  return {
    ...tokens,
    completed,
    files: files.size,
    total,
    rows,
    partial: incomplete || threads.some((t) => t.partial),
  };
}
export type ProjectUsage = ReturnType<typeof summarizeProjectUsage>;

class ProjectUsageError extends Schema.TaggedError<ProjectUsageError>()("ProjectUsageError", {}) {}

export const readProjectUsage = Effect.fn("ProjectUsage.read")(function* (input: {
  projectId: ProjectId;
}) {
  const { active, archived } = yield* readHistoryShells();
  if (!active) return yield* new ProjectUsageError();
  const shells = new Map<ThreadId, Shell>();
  for (const list of [active.archivedThreads, archived?.threads, active.threads]) {
    for (const shell of list ?? []) shells.set(shell.id, shell);
  }
  const candidates = [...shells.values()].filter(
    (shell) =>
      shell.projectId === input.projectId &&
      !shell.deletedAt &&
      shell.handoff?.state !== "departed",
  );
  let incomplete =
    !archived ||
    !!active.olderSettled?.counts.some((c) => c.projectId === input.projectId && c.count > 0);
  const results = yield* Effect.forEach(
    candidates,
    Effect.fnUntraced(function* (shell) {
      const records = yield* recoverHistoryRead(
        request(methods.getThreadProjection, {
          threadId: shell.id,
          fields: ["providerTurns", "checkpoints"],
        }).pipe(Effect.timeout("30 seconds")),
      );
      if (
        records &&
        (records.thread.id !== shell.id ||
          records.thread.projectId !== input.projectId ||
          records.thread.deletedAt ||
          records.thread.handoff?.state === "departed")
      )
        return null;
      if (records && (records.turnItems.length || records.visibleTurnItems.length))
        incomplete = true;
      return summarizeThreadUsage(shell, records);
    }),
    { concurrency: 4 },
  );
  return summarizeProjectUsage(
    results.filter((t) => t !== null),
    incomplete,
  );
});
