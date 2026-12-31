import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentThreadShell, ThreadOutline } from "./models.ts";

export type UsageDriver = "claudeAgent" | "codex";
type Scope = { environmentId: EnvironmentId; projectId: ProjectId };
type Sample = { driver: UsageDriver; tokens: number };
export type UsageLedger = ReadonlyMap<string, ReadonlyMap<string, Sample>>;

function scopeKey(scope: Scope, id: ThreadId) {
  return JSON.stringify([scope.environmentId, scope.projectId, id]);
}

// A context snapshot can repeat the same input across turns. Only the provider's turn ledger counts.
export function recordProjectUsage(
  ledger: UsageLedger,
  environmentId: EnvironmentId,
  projection: {
    thread: Pick<ThreadOutline["thread"], "id" | "projectId">;
    providerThreads: ReadonlyArray<
      Pick<ThreadOutline["providerThreads"][number], "appThreadId" | "id" | "driver">
    >;
    providerTurns: ReadonlyArray<
      Pick<ThreadOutline["providerTurns"][number], "id" | "providerThreadId" | "turnTokenUsage">
    >;
  },
): UsageLedger {
  const { thread, providerThreads, providerTurns } = projection;
  const key = scopeKey({ environmentId, projectId: thread.projectId }, thread.id);
  const previous = ledger.get(key);
  const drivers = new Map(
    providerThreads.filter((p) => p.appThreadId === thread.id).map((p) => [p.id, p.driver]),
  );
  let changed: Map<string, Sample> | undefined;
  for (const turn of providerTurns) {
    const usage = turn.turnTokenUsage;
    const driver = drivers.get(turn.providerThreadId);
    if (
      !usage ||
      usage.localCommand ||
      usage.usageStatus !== "complete" ||
      (driver !== "claudeAgent" && driver !== "codex")
    )
      continue;
    const tokens = usage.inputTokens + usage.outputTokens;
    const old = previous?.get(turn.id);
    if (old?.driver === driver && old.tokens === tokens) continue;
    changed ??= new Map(previous);
    changed.set(turn.id, { driver: driver === "codex" ? "codex" : "claudeAgent", tokens });
  }
  return changed ? new Map(ledger).set(key, changed) : ledger;
}

export function projectUsageRanking(
  ledger: UsageLedger,
  scope: Scope,
  threads: ReadonlyArray<
    Pick<EnvironmentThreadShell, "id" | "environmentId" | "projectId" | "title">
  >,
  driver?: UsageDriver,
) {
  const rows = [];
  let total = 0;
  for (const thread of threads) {
    if (thread.environmentId !== scope.environmentId || thread.projectId !== scope.projectId)
      continue;
    const turns = ledger.get(scopeKey(scope, thread.id));
    if (!turns) continue;
    let tokens = 0;
    for (const sample of turns.values()) {
      if (driver === undefined || sample.driver === driver) tokens += sample.tokens;
    }
    if (tokens === 0) continue;
    total += tokens;
    rows.push({ id: thread.id, title: thread.title, tokens });
  }
  rows.sort((a, b) => b.tokens - a.tokens || a.title.localeCompare(b.title));
  return { total, rows: rows.map((row) => ({ ...row, share: row.tokens / total })) };
}
