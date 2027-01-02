import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  ORCHESTRATION_V2_WS_METHODS as methods,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type * as HttpClient from "effect/http/HttpClient";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { RemoteEnvironmentAuthorization } from "../authorization/service.ts";
import type { EnvironmentPresentation } from "../connection/presentation.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { EnvironmentSupervisor } from "../connection/supervisor.ts";
import type { InsightSource, InsightThread } from "../insights.ts";
import { isMainChatThread } from "../operations/mainChat.ts";
import { managedRelaySessionAtom } from "../relay/managedRelayState.ts";
import { ManagedRelayDpopSigner } from "../relay/managedRelay.ts";
import {
  getInitialServerConfig,
  isAuthorizationFailure,
  request,
  subscribe,
} from "../rpc/client.ts";
import { fetchEnvironmentBoundedThreadSnapshot } from "./boundedThreadSnapshotHttp.ts";
import { EnvironmentQueryStore, persistQuery } from "./queryPersistence.ts";
import { createEnvironmentQueryAtomFamily } from "./runtime.ts";
import { type createEnvironmentSessionAtoms, sessionDeniesScope } from "./session.ts";
import { REASONING_EFFORT_OPTION_IDS } from "./threadExecution.ts";
import { fetchEnvironmentThreadHistoryPage } from "./threadHistoryHttp.ts";

const record = { id: Schema.String, at: Schema.Number };
const model = {
  provider: Schema.String,
  model: Schema.String,
  effort: Schema.optionalKey(Schema.String),
};
const end = Schema.NullOr(Schema.Number);
const cachedThread = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  projectId: ProjectId,
  project: Schema.String,
  title: Schema.String,
  created: Schema.Number,
  messages: Schema.Array(Schema.Struct({ ...record, ...model })),
  runs: Schema.Array(Schema.Struct({ ...record, ...model, end, child: Schema.Boolean })),
  tasks: Schema.Array(
    Schema.Struct({
      ...record,
      end,
      provider: Schema.optionalKey(Schema.String),
      from: Schema.String,
      to: Schema.String,
      status: Schema.Literals([
        "completed",
        "failed",
        "cancelled",
        "interrupted",
        "active",
        "unknown",
      ]),
    }),
  ),
  revision: Schema.String,
  imported: Schema.Boolean,
  automated: Schema.Boolean,
});

// Only the most recent window per environment. Raw timestamps can be rebucketed in any time zone.
const CACHE_KEY = "insights-v1";
const snapshot = Schema.Struct({
  // Raise it when records are derived differently: settled chats are otherwise never read again.
  version: Schema.Literal(2),
  sessionId: Schema.String,
  accountId: Schema.NullOr(Schema.String),
  start: Schema.Number,
  end: Schema.Number,
  eventLogId: Schema.optionalKey(Schema.String),
  updatedAt: Schema.Number,
  status: Schema.Literals(["ready", "partial", "failed", "denied"]),
  threads: Schema.Array(cachedThread),
});
type Snapshot = typeof snapshot.Type;
const version = snapshot.fields.version.literal;
const cache = persistQuery(snapshot);

type Shell = OrchestrationV2ThreadShell;
type Page = {
  items: readonly OrchestrationV2ProjectedTurnItem[];
  messages?: readonly OrchestrationV2ConversationMessage[];
  hasMoreHistory: boolean;
  nextCursor: string | null;
};
type Window = { start: number; end: number; accountId: string | null; sessionId: string };
const millis = DateTime.toEpochMillis;
const denied = (cause: Cause.Cause<unknown>) =>
  isAuthorizationFailure(cause) ||
  sessionDeniesScope(AsyncResult.failure(cause), AuthOrchestrationReadScope);

function recover<A, E, R>(read: Effect.Effect<A, E, R>) {
  return read.pipe(
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterruptsOnly(cause) && !denied(cause),
      () => Effect.succeed(null),
    ),
  );
}

function describeModel(
  selection: ModelSelection,
  drivers: ReadonlyMap<string, string>,
  reported?: string,
) {
  const effort = selection.options?.find(({ id }) =>
    REASONING_EFFORT_OPTION_IDS.includes(id),
  )?.value;
  return {
    provider: drivers.get(selection.instanceId) ?? selection.instanceId,
    model: reported ?? selection.model,
    ...(typeof effort === "string" ? { effort } : {}),
  };
}

export const readInsightThread = Effect.fn("Insights.readThread")(function* <E, R>(
  shell: Shell,
  drivers: ReadonlyMap<string, string>,
  start: number,
  projection: OrchestrationV2ThreadProjection | null,
  page: (cursor: string | null) => Effect.Effect<Page | null, E, R>,
) {
  const runs = new Map((projection?.runs ?? []).map((run) => [run.id, run]));
  const executed = new Map(
    (projection?.providerTurns ?? [])
      .filter((turn) => turn.model)
      .map((turn) => [turn.nodeId, turn.model]),
  );
  const selection = (runId: Shell["latestRunId"]) => {
    const run = runId && runs.get(runId);
    if (!run?.modelSelection) return { provider: "", model: "" };
    return describeModel(
      run.modelSelection,
      drivers,
      run?.rootNodeId ? executed.get(run.rootNodeId) : undefined,
    );
  };
  const child =
    shell.lineage.relationshipToParent === "subagent" || shell.delegatedFrom !== undefined;
  const intervals: InsightThread["runs"][number][] = [];
  let missingTime = false;
  for (const run of runs.values()) {
    // Not workStartedAt: every wake-up of one background task shares it, so its span would count again.
    const at = run.startedAt;
    if (!at || run.status === "queued" || run.status === "rolled_back") continue;
    if (
      !run.completedAt &&
      ["completed", "interrupted", "failed", "cancelled"].includes(run.status)
    ) {
      missingTime = true;
      continue;
    }
    intervals.push({
      id: run.id,
      at: millis(at),
      end: run.completedAt && millis(run.completedAt),
      child,
      ...selection(run.id),
    });
  }
  const tasks = new Map<string, InsightThread["tasks"][number]>();
  let partial =
    missingTime ||
    projection === null ||
    projection.turnItems.length > 0 ||
    projection.visibleTurnItems.length > 0;
  for (const task of projection?.subagents ?? []) {
    if (!task.startedAt) {
      partial = true;
      continue;
    }
    const status = task.status;
    const target = task.executedModel ?? task.modelSelection?.model ?? task.model ?? "";
    const parent = selection(task.runId);
    if (
      task.origin === "provider_native" &&
      !task.childThreadId &&
      !task.remoteChild &&
      status !== "pending"
    ) {
      if (task.completedAt || status === "running" || status === "waiting") {
        intervals.push({
          id: task.id,
          at: millis(task.startedAt),
          end: task.completedAt && millis(task.completedAt),
          child: true,
          provider: task.driver,
          model: target,
        });
      } else partial = true;
    }
    tasks.set(task.id, {
      id: task.id,
      at: millis(task.startedAt),
      end: task.completedAt && millis(task.completedAt),
      provider: parent.provider,
      from: parent.model,
      to: target,
      status:
        status === "idle"
          ? "unknown"
          : status === "pending" || status === "running" || status === "waiting"
            ? "active"
            : status,
    });
  }
  const messages = new Map<string, InsightThread["messages"][number]>();
  const cursors = new Set<string>();
  let cursor: string | null = null;
  const latest = shell.latestUserAuthoredMessageAt ?? shell.latestUserMessageAt;
  if (latest && millis(latest) >= start) {
    for (;;) {
      const batch: Page | null = yield* page(cursor);
      if (!batch) {
        partial = true;
        break;
      }
      const records = new Map(batch.messages?.map((message) => [message.id, message]));
      let beforeStart = false;
      for (const { visibility, item } of batch.items) {
        if (
          visibility !== "local" ||
          item.type !== "user_message" ||
          item.createdBy !== "user" ||
          item.scheduledTaskId ||
          item.senderThreadId ||
          item.linkedSender ||
          item.idleCompaction ||
          item.workflowScript ||
          item.creationSource === "mcp" ||
          (isMainChatThread(shell.id) && item.messageId === `${shell.id}-message`) ||
          messages.has(item.messageId)
        )
          continue;
        const message = records.get(item.messageId);
        if (
          message &&
          (message.createdBy !== "user" ||
            message.scheduledTaskId ||
            message.senderThreadId ||
            message.linkedSender ||
            message.idleCompaction ||
            message.workflowScript ||
            message.delegatedCompletion ||
            message.notification)
        )
          continue;
        const at = millis(message?.createdAt ?? item.startedAt ?? item.updatedAt);
        if (at < start) {
          if (item.inputIntent === "turn_start") beforeStart = true;
          continue;
        }
        messages.set(item.messageId, {
          id: item.messageId,
          at,
          ...(item.modelSwitch
            ? describeModel(item.modelSwitch.to, drivers)
            : selection(item.runId)),
        });
      }
      if (!batch.hasMoreHistory || beforeStart) break;
      cursor = batch.nextCursor;
      if (!cursor || cursors.has(cursor)) {
        partial = true;
        break;
      }
      cursors.add(cursor);
    }
  }
  return { messages: [...messages.values()], runs: intervals, tasks: [...tasks.values()], partial };
});

const readShells = () =>
  Effect.all(
    {
      active: recover(
        subscribe(methods.subscribeShell, { compactShell: true, compactIds: true }).pipe(
          Stream.filter((item) => item.kind === "snapshot"),
          Stream.runHead,
          Effect.map((item) => Option.getOrNull(item)?.snapshot ?? null),
          Effect.timeout("30 seconds"),
        ),
      ),
      archived: recover(
        request(methods.getArchivedShellSnapshot, { compactShell: true, compactIds: true }).pipe(
          Effect.timeout("30 seconds"),
        ),
      ),
    },
    { concurrency: 2 },
  );

export function insightCandidates(
  { active, archived }: Effect.Success<ReturnType<typeof readShells>>,
  { start, end }: Pick<Window, "start" | "end">,
) {
  const all = new Map<ThreadId, Shell>();
  for (const list of [active?.archivedThreads, archived?.threads, active?.threads]) {
    for (const shell of list ?? []) all.set(shell.id, shell);
  }
  return [...all.values()].filter(
    (shell) =>
      !shell.deletedAt &&
      shell.handoff?.state !== "departed" &&
      !shell.id.startsWith("insights-") &&
      !shell.lineage.rootThreadId.startsWith("insights-") &&
      !shell.title.trimStart().startsWith("[Insights]") &&
      !all.get(shell.lineage.rootThreadId)?.title.trimStart().startsWith("[Insights]") &&
      millis(shell.createdAt) < end &&
      (millis(shell.updatedAt) >= start || shell.activeRunId || shell.runningSubagentCount),
  );
}

const readHistory = Effect.fn("Insights.readHistory")(function* (
  input: Window,
  previous: Option.Option<Snapshot>,
) {
  const supervisor = yield* EnvironmentSupervisor;
  const { environmentId } = supervisor.target;
  const prepared = Option.getOrNull(yield* SubscriptionRef.get(supervisor.prepared));
  const signer = yield* Effect.serviceOption(ManagedRelayDpopSigner);
  const remoteAuthorization = yield* Effect.serviceOption(RemoteEnvironmentAuthorization);
  const { providers } = yield* getInitialServerConfig();
  const drivers = new Map(providers.map((p) => [p.instanceId, p.driver]));
  const { active, archived } = yield* readShells();
  const cached = Option.getOrNull(previous);
  if (!active && !archived) {
    if (cached && canShowHistory(cached, input)) return { ...cached, status: "failed" as const };
    return { ...input, version, updatedAt: 0, status: "failed" as const, threads: [] };
  }
  const reuse =
    cached &&
    cached.accountId === input.accountId &&
    cached.sessionId === input.sessionId &&
    input.sessionId &&
    cached.start <= input.start &&
    active?.eventLogId === cached.eventLogId
      ? new Map(cached.threads.map((t) => [t.threadId, t]))
      : undefined;
  const projects = new Map(
    [...(archived?.projects ?? []), ...(active?.projects ?? [])].map((p) => [p.id, p.title]),
  );
  let partial = !active || !archived || !!active.olderSettled;
  const threads = yield* Effect.forEach(
    insightCandidates({ active, archived }, input),
    Effect.fnUntraced(function* (shell) {
      const threadId = shell.id;
      const revision = [
        millis(shell.updatedAt),
        shell.itemCount,
        shell.visibleItemCount,
        shell.latestRunId,
        shell.status,
        shell.archivedAt && millis(shell.archivedAt),
      ].join("|");
      const project = projects.get(shell.projectId) ?? "";
      const saved = reuse?.get(threadId);
      if (saved?.revision === revision && !shell.activeRunId && !shell.runningSubagentCount) {
        return { ...saved, project, title: shell.title, projectId: shell.projectId };
      }
      const projection = yield* recover(
        request(methods.getThreadProjection, {
          threadId,
          fields: ["runs", "providerTurns", "subagents"],
        }).pipe(Effect.timeout("30 seconds")),
      );
      const { partial: incomplete, ...data } = yield* readInsightThread(
        shell,
        drivers,
        input.start,
        projection,
        (cursor) => {
          if (!prepared) return Effect.succeed(null);
          const common = { prepared, threadId, signer, remoteAuthorization, timeoutMs: 60_000 };
          return recover(
            cursor === null
              ? fetchEnvironmentBoundedThreadSnapshot(common).pipe(
                  Effect.map((first): Page => ({
                    items: first.projection.visibleTurnItems,
                    messages: first.projection.messages,
                    hasMoreHistory: first.hasMoreHistory,
                    nextCursor: first.historyCursor,
                  })),
                )
              : fetchEnvironmentThreadHistoryPage({ ...common, cursor }),
          );
        },
      );
      if (incomplete) partial = true;
      return {
        ...data,
        environmentId,
        threadId,
        projectId: shell.projectId,
        project,
        title: shell.title,
        created: millis(shell.createdAt),
        imported: shell.historyOrigin === "v1_import",
        automated:
          shell.createdBy !== "user" ||
          !!shell.delegatedFrom ||
          shell.lineage.relationshipToParent === "subagent",
        revision: incomplete ? "" : revision,
      };
    }),
    { concurrency: 4 },
  );
  return {
    ...input,
    version,
    ...(active?.eventLogId === undefined ? {} : { eventLogId: active.eventLogId }),
    updatedAt: yield* Clock.currentTimeMillis,
    status: partial ? ("partial" as const) : ("ready" as const),
    threads,
  };
});

export function canShowHistory(value: Window, input: Window) {
  return (
    value.accountId === input.accountId &&
    value.sessionId === input.sessionId &&
    value.start <= input.start &&
    value.end > input.start
  );
}

export function createInsightHistory<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | HttpClient.HttpClient | R, E>,
  presentations: Atom.Atom<ReadonlyMap<EnvironmentId, EnvironmentPresentation>>,
  session: ReturnType<typeof createEnvironmentSessionAtoms>["sessionStateAtom"],
) {
  const generation = Atom.make<number | null>(0).pipe(Atom.setIdleTTL(0));
  const clear = runtime.fn(
    Effect.fn("Insights.clear")(function* (_: void, get: Atom.FnContext) {
      // Keep the panel functional without repopulating disk until refresh or reopen.
      get.set(generation, null);
      const store = yield* EnvironmentQueryStore;
      if (store)
        yield* Effect.forEach(get(presentations).keys(), (id) => store.save(id, CACHE_KEY, ""), {
          concurrency: 4,
          discard: true,
        });
    }),
  );
  const scans = Semaphore.makeUnsafe(2);
  const options = {
    label: "insights",
    idleTtlMs: 0,
    staleTimeMs: 0,
    execute: (
      input: Window & { generation: number | null },
      _emit: (value: Snapshot) => Effect.Effect<void>,
      previous: Option.Option<Snapshot>,
    ) =>
      readHistory(input, previous).pipe(
        scans.withPermit,
        Effect.map((value): Snapshot => value),
        Effect.catchCauseIf(
          (cause) => denied(cause),
          () =>
            Effect.succeed<Snapshot>({
              ...input,
              version,
              status: "denied",
              threads: [],
              updatedAt: 0,
            }),
        ),
      ),
  };
  const uncached = createEnvironmentQueryAtomFamily(runtime, options);
  const query = createEnvironmentQueryAtomFamily(runtime, {
    ...options,
    persistence: {
      load: (id) => cache.load(id, CACHE_KEY).pipe(Effect.map(Option.filter((v) => !!v.sessionId))),
      save: (id, _key, value: Snapshot) =>
        value.status === "failed" || !value.sessionId
          ? Effect.void
          : cache.save(id, CACHE_KEY, value),
    },
  });
  const view = Atom.family(
    ({
      start,
      end,
      selected,
    }: {
      start: number;
      end: number;
      selected: ReadonlySet<EnvironmentId> | null;
    }) =>
      Atom.make((get) => {
        const revision = get(generation);
        const accountId = get(managedRelaySessionAtom)?.accountId ?? null;
        return Array.from(
          get(presentations),
          ([environmentId, { entry, connection }]): InsightSource => {
            const base = { environmentId, label: entry.target.label, threads: [] };
            const online = connection.phase === "connected";
            if (start >= end || (selected && !selected.has(environmentId)))
              return { ...base, status: online ? "ready" : "offline" };
            const auth = get(session(environmentId));
            if (connection.signInMissing || sessionDeniesScope(auth, AuthOrchestrationReadScope))
              return { ...base, status: "denied" };
            if (
              auth._tag !== "Success" ||
              (auth.waiting && online) ||
              (!online && !auth.value.sessionId)
            )
              return {
                ...base,
                status: !online ? "offline" : auth._tag === "Failure" ? "failed" : "loading",
              };
            const input = {
              start,
              end,
              accountId,
              sessionId: auth.value.sessionId ?? "",
              generation: revision,
            };
            const read = revision === null || !input.sessionId ? uncached : query;
            const result = get(read({ environmentId, input }));
            if (result._tag === "Failure" && denied(result.cause))
              return { ...base, status: "denied" };
            const value = Option.getOrNull(AsyncResult.value(result));
            const current = value && canShowHistory(value, input) ? value : null;
            return {
              ...base,
              status: !online
                ? "offline"
                : result.waiting
                  ? "loading"
                  : result._tag === "Failure"
                    ? "failed"
                    : (current?.status ?? "loading"),
              threads: current?.threads ?? [],
              ...(current?.updatedAt ? { updatedAt: current.updatedAt } : {}),
            };
          },
        );
      }).pipe(Atom.setIdleTTL(0)),
  );
  return { view, clear, generation };
}
