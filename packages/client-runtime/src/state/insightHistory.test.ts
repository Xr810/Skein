import { describe, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import { canShowHistory, insightCandidates, readInsightThread } from "./insightHistory.ts";
import {
  v2MessageRow,
  v2Now,
  v2Projection,
  v2ShellSnapshot,
  v2ThreadShell,
} from "./orchestrationV2TestFixtures.ts";

const at = DateTime.toEpochMillis(v2Now);
const sent = DateTime.makeUnsafe(at - 1000);
const shell = { ...v2ThreadShell, latestUserMessageAt: v2Now };
const run: OrchestrationV2Run = {
  id: RunId.make("run"),
  threadId: shell.id,
  ordinal: 1,
  providerInstanceId: shell.providerInstanceId,
  modelSelection: { ...shell.modelSelection, options: [{ id: "reasoningEffort", value: "high" }] },
  userMessageId: MessageId.make("prompt"),
  rootNodeId: NodeId.make("root"),
  activeAttemptId: null,
  providerThreadId: null,
  status: "completed",
  requestedAt: sent,
  workStartedAt: DateTime.makeUnsafe(at - 3_600_000),
  startedAt: v2Now,
  completedAt: DateTime.makeUnsafe(at + 2000),
  checkpointId: null,
  contextHandoffId: null,
};
type Prompt = Extract<OrchestrationV2ProjectedTurnItem["item"], { type: "user_message" }>;
function row(id: string, patch: Partial<Prompt> = {}): OrchestrationV2ProjectedTurnItem {
  const base = v2MessageRow(id, 1);
  if (base.item.type !== "user_message") throw new Error();
  return { ...base, item: { ...base.item, text: "private text", runId: run.id, ...patch } };
}

describe("Insights history", () => {
  it.effect(
    "counts native child execution once and does not extend an interrupted run with a missing end",
    () =>
      Effect.gen(function* () {
        const task = {
          id: NodeId.make("native"),
          threadId: shell.id,
          runId: run.id,
          parentNodeId: NodeId.make("root"),
          origin: "provider_native",
          createdBy: "agent",
          driver: ProviderDriverKind.make("codex"),
          providerInstanceId: run.providerInstanceId,
          providerThreadId: null,
          childThreadId: null,
          nativeTaskRef: null,
          prompt: "private",
          title: null,
          model: "child",
          status: "interrupted",
          result: null,
          startedAt: sent,
          completedAt: v2Now,
          updatedAt: v2Now,
        } as const;
        const history = yield* readInsightThread(
          shell,
          new Map(),
          0,
          {
            ...v2Projection,
            runs: [{ ...run, status: "interrupted", completedAt: null }],
            subagents: [
              task,
              { ...task, id: NodeId.make("linked"), childThreadId: ThreadId.make("child") },
            ],
          },
          () => Effect.succeed({ items: [], nextCursor: null, hasMoreHistory: false }),
        );
        expect(history.partial).toBe(true);
        expect(history.runs).toEqual([
          { id: task.id, at: at - 1000, end: at, provider: "codex", model: "child", child: true },
        ]);
        expect(history.tasks.map((t) => t.status)).toEqual(["interrupted", "interrupted"]);
      }),
  );
  it.effect(
    "counts local human sends and steers once across pages at send time, without retaining the bodies",
    () =>
      Effect.gen(function* () {
        const steer = row("steer", { inputIntent: "steer" });
        const projection = {
          ...v2Projection,
          runs: [run],
          providerTurns: [
            {
              id: ProviderTurnId.make("turn"),
              providerThreadId: ProviderThreadId.make("provider"),
              nodeId: NodeId.make("root"),
              ordinal: 1,
              model: "actual",
              status: "completed" as const,
              runAttemptId: null,
              nativeTurnRef: null,
              startedAt: v2Now,
              completedAt: run.completedAt,
            },
          ],
        };
        const history = yield* readInsightThread(
          shell,
          new Map([["codex", "driver"]]),
          0,
          projection,
          (cursor) =>
            Effect.succeed(
              cursor === null
                ? {
                    items: [
                      steer,
                      row("scheduled", { scheduledTaskId: ScheduledTaskId.make("schedule") }),
                      row("wake", { createdBy: "system" }),
                      row("agent", { senderThreadId: shell.id }),
                      row("promoted", { inputIntent: "promoted_queued_to_steer" }),
                    ],
                    hasMoreHistory: true,
                    nextCursor: "older",
                  }
                : {
                    items: [
                      row("prompt", { inputIntent: "queued_turn" }),
                      steer,
                      { ...row("fork"), visibility: "inherited" as const },
                    ],
                    messages: [
                      {
                        id: run.userMessageId,
                        threadId: shell.id,
                        runId: run.id,
                        nodeId: null,
                        role: "user" as const,
                        text: "secret",
                        attachments: [],
                        streaming: false,
                        createdBy: "user" as const,
                        creationSource: "web" as const,
                        createdAt: sent,
                        updatedAt: v2Now,
                      },
                    ],
                    hasMoreHistory: false,
                    nextCursor: null,
                  },
            ),
        );
        const model = { model: "actual", provider: "driver", effort: "high" };
        expect(history).toEqual({
          partial: false,
          messages: [
            { id: "steer", at, ...model },
            { id: "promoted", at, ...model },
            { id: "prompt", at: at - 1000, ...model },
          ],
          runs: [{ id: run.id, at, end: at + 2000, child: false, ...model }],
          tasks: [],
        });
      }),
  );
  it.effect("keeps confirmed sends but flags a repeated page cursor as a gap", () =>
    Effect.gen(function* () {
      const history = yield* readInsightThread(shell, new Map(), at, v2Projection, () =>
        Effect.succeed({ items: [row("prompt")], nextCursor: "stuck", hasMoreHistory: true }),
      );
      expect(history.partial).toBe(true);
      expect(history.messages).toHaveLength(1);
    }),
  );
  it.effect("interrupts outstanding history reads when the panel leaves the query", () =>
    Effect.gen(function* () {
      const opened = yield* Deferred.make<void>();
      const stopped = yield* Deferred.make<void>();
      const reading = yield* readInsightThread(shell, new Map(), at, v2Projection, () =>
        Deferred.succeed(opened, undefined).pipe(
          Effect.andThen(Effect.never),
          Effect.onInterrupt(() => Deferred.succeed(stopped, undefined)),
        ),
      ).pipe(Effect.forkChild);
      yield* Deferred.await(opened);
      yield* Fiber.interrupt(reading);
      expect(yield* Deferred.isDone(stopped)).toBe(true);
    }),
  );
  it("merges archived and active rows by id and omits deleted, moved and review conversations", () => {
    const archived = { ...shell, id: ThreadId.make("archive"), archivedAt: v2Now };
    const deleted = { ...shell, id: ThreadId.make("deleted"), deletedAt: v2Now };
    const moved = {
      ...shell,
      id: ThreadId.make("moved"),
      handoff: {
        state: "departed" as const,
        threadId: shell.id,
        environmentId: EnvironmentId.make("remote"),
        label: "host",
        handoffId: "move",
      },
    };
    const review = { ...shell, id: ThreadId.make("review"), title: "[Insights] 2026" };
    const renamed = { ...shell, id: ThreadId.make("insights-example") };
    const child = {
      ...shell,
      id: ThreadId.make("child"),
      lineage: { ...shell.lineage, rootThreadId: review.id },
    };
    const result = insightCandidates(
      {
        active: { ...v2ShellSnapshot, threads: [shell, deleted, moved, review, renamed, child] },
        archived: { ...v2ShellSnapshot, threads: [archived, { ...shell, title: "older title" }] },
      },
      { start: at, end: at + 1 },
    );
    expect(result).toEqual([archived, shell]);
  });
  it("never reuses another session's history or a snapshot covering a disjoint period", () => {
    const window = { accountId: "account", sessionId: "alice", start: 1, end: 10 };
    expect(canShowHistory(window, { ...window, accountId: null })).toBe(false);
    expect(canShowHistory(window, { ...window, sessionId: "bob" })).toBe(false);
    expect(canShowHistory(window, { ...window, start: 10, end: 20 })).toBe(false);
    expect(canShowHistory(window, { ...window, end: 12 })).toBe(true);
  });
});
