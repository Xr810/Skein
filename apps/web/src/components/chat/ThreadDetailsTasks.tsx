import { useAtomValue } from "@effect/atom-react";
import { ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  findTaskReview,
  isSupersededReview,
  taskIdentity,
  taskSnapshotKey,
  taskReviewPrompt,
} from "@t3tools/client-runtime/project-plan";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { Link } from "@tanstack/react-router";
import { useQuietThreadProjection, useServerConfigs } from "~/state/entities";
import { buildThreadRouteParams } from "~/threadRoutes";
import { TimelineRowCtx } from "./timelineRowContext";
import type { OrchestrationV2PlanStep } from "@t3tools/contracts/orchestrationV2";
import {
  ClockIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleDotIcon,
  CircleDashedIcon,
} from "lucide-react";
import { msg, useGT, useMessages, type Msg } from "gt-react";
import { use, useEffect, useRef, useState } from "react";

import { textDirection } from "~/textDirection";
import { cn } from "../../lib/utils";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { findLatestTaskList, type TaskListPlan } from "../../session-logic";
import { isMainChatThread } from "@t3tools/client-runtime/operations/projects";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverTrigger, PopoverPopup } from "../ui/popover";
import { toDateTimeLocalValue } from "../settings/scheduledTasksSettings.logic";
import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

const STATUS_LABEL = {
  pending: msg({ context: "task step that has not started" })`Pending`,
  running: msg("Running"),
  completed: msg("Completed"),
} satisfies Record<OrchestrationV2PlanStep["status"], string | Msg>;

/** The agent's latest task list; collapsed, or in a short card, it keeps only the current step. */
export function ThreadDetailsTasks({
  threadRef,
  plan,
  compact,
  headingId = "thread-details-tasks-heading",
}: {
  headingId?: string;
  readonly threadRef: ScopedThreadRef;
  readonly plan: TaskListPlan;
  readonly compact: boolean;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const done = plan.steps.filter((step) => step.status === "completed").length;
  const current =
    plan.steps.find((step) => step.status === "running") ??
    plan.steps.find((step) => step.status === "pending");
  const count = (
    <span
      className={cn(
        "text-2xs font-medium tabular-nums",
        done === plan.steps.length ? "text-success-foreground" : "text-muted-foreground",
      )}
    >
      {done}/{plan.steps.length}
    </span>
  );

  if (compact) {
    const label =
      (current ? taskIdentity(current.text)?.label : undefined) ?? current?.text ?? gt`All done`;
    return (
      <ThreadDetailsSection
        headingId={headingId}
        title={gt`Tasks`}
        showHeading={false}
        data-thread-details-compact-rows
      >
        <div className="flex h-6 min-w-0 items-center gap-2 px-2.5 text-xs">
          <span className="shrink-0 text-muted-foreground">{gt`Tasks`}</span>
          <span
            className="min-w-0 flex-1 truncate text-left text-foreground/80"
            dir={textDirection(label)}
          >
            {label}
          </span>
          {count}
        </div>
      </ThreadDetailsSection>
    );
  }

  return (
    <ThreadDetailsSection
      headingId={headingId}
      title={gt`Tasks`}
      actions={
        <Button
          variant="ghost-muted"
          size="micro"
          aria-expanded={expanded}
          aria-label={
            expanded
              ? gt`Collapse tasks, ${{ done }} of ${{ total: plan.steps.length }} completed`
              : gt`Expand tasks, ${{ done }} of ${{ total: plan.steps.length }} completed`
          }
          onClick={() => setExpanded((value) => !value)}
        >
          {count}
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3 shrink-0 transition-transform", !expanded && "-rotate-90")}
          />
        </Button>
      }
    >
      <ul
        data-thread-details-task-list
        className={cn(
          "relative flex max-h-64 flex-col overflow-y-auto text-xs",
          expanded && "rounded-lg bg-muted/50 py-1",
        )}
      >
        {!expanded && !current ? (
          <li className="px-2.5 py-1 text-muted-foreground/60">{gt`All done`}</li>
        ) : null}
        <TaskSteps threadRef={threadRef} steps={expanded ? plan.steps : current ? [current] : []} />
      </ul>
    </ThreadDetailsSection>
  );
}

type Steps = readonly OrchestrationV2PlanStep[];

// The timeline virtualizes cards, so retire early results at the thread boundary.
export function TaskReviewLifecycle({
  threadRef,
  workers,
}: {
  threadRef: ScopedThreadRef;
  workers: readonly OrchestrationV2Subagent[];
}) {
  const { environmentId, threadId } = threadRef;
  const canDelete = useAtomValue(
    serverEnvironment.deleteScheduledTask.permissionAtom(environmentId),
  );
  const supported =
    useServerConfigs().get(environmentId)?.environment.capabilities.oneTimeSchedules;
  const query = useEnvironmentQuery(
    canDelete && supported && workers.length
      ? serverEnvironment.scheduledTasksLive({ environmentId, input: {} })
      : null,
  );
  const remove = useAtomCommand(serverEnvironment.deleteScheduledTask, {
    label: "retire early worker review",
  });
  const retired = useRef(new Set<string>());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Worker events invalidate future alarms on the server.
  useEffect(() => {
    if (!canDelete || !supported) return;
    for (const task of query.data?.tasks ?? []) {
      if (
        task.threadId !== threadId ||
        task.threadMode !== "continue" ||
        (task.creationSource !== "mcp" &&
          !task.id.startsWith("scheduled-task:skein:" + threadId + ":")) ||
        !isSupersededReview(task, workers)
      )
        continue;
      const key = task.id + ":" + task.updatedAt;
      if (retired.current.has(key)) continue;
      retired.current.add(key);
      void remove({ environmentId, input: { id: task.id } });
    }
  }, [canDelete, supported, environmentId, threadId, query.data, workers, remove]);
  return null;
}

function TaskReview({
  threadRef,
  batch,
  complete,
}: {
  threadRef: ScopedThreadRef;
  batch: string;
  complete: boolean;
}) {
  const { environmentId, threadId } = threadRef;
  const gt = useGT();
  const projection = useQuietThreadProjection(threadRef)?.projection;
  const thread = projection?.thread;
  const capabilities = useServerConfigs().get(environmentId)?.environment.capabilities;
  const supported = capabilities?.scheduledTaskThreadModes && capabilities.oneTimeSchedules;
  const canSave = useAtomValue(serverEnvironment.upsertScheduledTask.permissionAtom(environmentId));
  const canToggle = useAtomValue(
    serverEnvironment.setScheduledTaskEnabled.permissionAtom(environmentId),
  );
  const query = useEnvironmentQuery(
    supported && canSave
      ? serverEnvironment.scheduledTasksLive({ environmentId, input: {} })
      : null,
  );
  const save = useAtomCommand(serverEnvironment.upsertScheduledTask, {
    label: "schedule progress review",
  });
  const toggle = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    label: "pause progress review",
  });
  const manualId = ScheduledTaskId.make(`scheduled-task:skein:${threadId}:${batch}`);
  const task = findTaskReview(query.data?.tasks ?? [], threadId, batch, manualId);
  const id = task?.id ?? manualId;
  const bound = task?.threadId === threadId && task.threadMode === "continue";
  const latest = findLatestTaskList(projection ?? null);
  const stop =
    complete &&
    latest?.steps.every(
      (step) => taskIdentity(step.text)?.batch === batch && step.status === "completed",
    ) &&
    bound &&
    task.enabled &&
    canToggle;
  const attempted = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Pause the server schedule when the final progress snapshot arrives.
  useEffect(() => {
    if (stop && attempted.current !== id) {
      attempted.current = id;
      void toggle({ environmentId, input: { id, enabled: false } });
    }
  }, [stop, id, environmentId, toggle]);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [minimum, setMinimum] = useState("");
  if (!thread || !query.data || !canToggle || (task && !bound) || (complete && !task?.enabled))
    return null;
  const savedAt = task?.schedule.type === "once" ? task.schedule.runAt : task?.nextRunAt;
  const label = task?.enabled ? gt`Pause` : task ? gt`Resume` : gt`Schedule a task`;
  const next = task?.nextRunAt
    ? new Date(task.nextRunAt).toLocaleString([], {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : null;
  const current =
    latest?.steps.find((step) => step.status === "running") ??
    latest?.steps.find((step) => step.status === "pending");
  const identity = current ? taskIdentity(current.text) : null;
  return (
    <>
      <Popover
        open={open}
        onOpenChange={(show) => {
          if (show) setMinimum(toDateTimeLocalValue(new Date(Date.now() + 60000)));
          if (show)
            setValue(
              savedAt && Date.parse(savedAt) > Date.now()
                ? toDateTimeLocalValue(new Date(savedAt))
                : "",
            );
          setOpen(show);
        }}
      >
        <PopoverTrigger
          render={<Button variant="ghost-muted" size="micro" />}
          disabled={busy}
          title={gt`Schedule a task`}
        >
          <ClockIcon className="size-3.5" />
          {next ?? (task?.enabled ? gt`Schedule a task` : label)}
        </PopoverTrigger>
        <PopoverPopup side="bottom" align="start" width="md">
          <form
            className="flex flex-col gap-2"
            onSubmit={async (event) => {
              event.preventDefault();
              const date = new Date(value);
              if (
                busy ||
                !Number.isFinite(date.getTime()) ||
                date.getTime() <= Date.now() ||
                toDateTimeLocalValue(date) !== value
              )
                return;
              setBusy(true);
              const step = identity?.batch === batch ? identity.key : undefined;
              const result = await save({
                environmentId,
                input: {
                  id,
                  ...(task ? { requireExisting: true } : {}),
                  title: task?.title ?? ["Skein", batch].join(" · "),
                  prompt:
                    task?.schedule.type === "once"
                      ? task.prompt
                      : taskReviewPrompt(batch, id, step),
                  enabled: true,
                  schedule: { type: "once", runAt: date.toISOString() },
                  projectId: thread.projectId,
                  threadId,
                  threadMode: "continue",
                  sendMode: "queue",
                  modelSelection: task?.modelSelection ?? thread.modelSelection,
                  runtimeMode: task?.runtimeMode ?? thread.runtimeMode,
                  interactionMode: task?.interactionMode ?? "default",
                  workspaceStrategy: task?.workspaceStrategy ?? { type: "root" },
                  creationSource: task?.creationSource ?? "web",
                  ...(task ? { createdBy: task.createdBy } : {}),
                },
              });
              setBusy(false);
              if (result._tag === "Success") setOpen(false);
            }}
          >
            <label className="flex flex-col gap-2 text-xs">
              {gt`Schedule a task`}
              <Input
                type="datetime-local"
                nativeInput
                required
                min={minimum}
                value={value}
                onChange={(event) => setValue(event.target.value)}
              />
            </label>
            <Button type="submit" size="sm" disabled={busy || !value || value < minimum}>
              {task && !task.enabled ? gt`Resume` : gt`Save`}
            </Button>
          </form>
        </PopoverPopup>
      </Popover>
      {task?.enabled && (
        <Button
          variant="ghost-muted"
          size="micro"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await toggle({ environmentId, input: { id, enabled: false } });
            setBusy(false);
          }}
        >{gt`Pause`}</Button>
      )}
    </>
  );
}

function TaskSteps({
  steps,
  inline = false,
  threadRef,
}: {
  steps: Steps;
  inline?: boolean;
  threadRef: ScopedThreadRef | null;
}) {
  const workers = useQuietThreadProjection(
    steps.some((step) => taskIdentity(step.text)) ? threadRef : null,
  )?.projection.subagents;
  const m = useMessages();
  return (
    <>
      {steps.map((step) => {
        const identity = taskIdentity(step.text);
        const matches = identity
          ? workers?.filter(
              (worker) =>
                worker.origin === "app_owned" &&
                taskIdentity(worker.title ?? "")?.key === identity.key,
            )
          : undefined;
        const active = matches?.filter(
          (worker) =>
            worker.status === "running" ||
            worker.status === "pending" ||
            worker.status === "waiting",
        );
        const worker =
          active?.length === 1 ? active[0] : matches?.length === 1 ? matches[0] : undefined;
        return (
          <li key={step.id} className="flex min-w-0 items-start gap-2 px-2.5 py-1.5 leading-5">
            <span
              aria-hidden
              className={cn(
                "flex h-5 shrink-0 items-center [&>svg]:size-3.5",
                step.status === "completed"
                  ? "text-muted-foreground"
                  : step.status === "running"
                    ? "text-primary"
                    : "text-muted-foreground/70",
              )}
            >
              {step.status === "completed" ? (
                <CheckIcon
                  className="rounded-full bg-muted-foreground p-0.5 text-background"
                  strokeWidth={3}
                />
              ) : step.status === "running" ? (
                <CircleDotIcon />
              ) : (
                <CircleDashedIcon />
              )}
            </span>
            <span
              className={cn(
                "min-w-0 flex-1 wrap-anywhere",
                step.status === "completed"
                  ? "text-muted-foreground line-through"
                  : step.status === "running"
                    ? "font-medium text-foreground"
                    : "text-muted-foreground",
              )}
            >
              <span className="sr-only">{m(STATUS_LABEL[step.status])}: </span>
              {identity?.label ?? step.text}
              {threadRef && worker?.childThreadId ? (
                <Link
                  className="ms-2 text-xs text-primary hover:underline"
                  to="/$environmentId/$threadId"
                  params={buildThreadRouteParams({ ...threadRef, threadId: worker.childThreadId })}
                >
                  {taskIdentity(worker.title ?? "")?.label} ↗
                </Link>
              ) : null}
            </span>
            {!inline && step.durationMs !== undefined ? (
              <span className="shrink-0 text-3xs/5 text-muted-foreground/50 tabular-nums">
                {formatDuration(step.durationMs, m)}
              </span>
            ) : null}
          </li>
        );
      })}
    </>
  );
}

export function InlineTasks({ steps }: { steps: Steps }) {
  const done = steps.filter((step) => step.status === "completed").length;
  const complete = done === steps.length;
  return <TaskCard key={complete ? "done" : "active"} steps={steps} done={done} />;
}

function TaskCard({ steps, done }: { steps: Steps; done: number }) {
  const gt = useGT();
  const ctx = use(TimelineRowCtx);
  const batch = taskSnapshotKey(steps) ? taskIdentity(steps[0]!.text)?.batch : null;
  const [expanded, setExpanded] = useState(done !== steps.length);
  const current =
    steps.find((step) => step.status === "running") ??
    steps.find((step) => step.status === "pending");
  return (
    <div data-inline-tasks className="my-2 min-w-0 rounded-xl bg-muted/50 p-2 text-sm">
      <div className="flex items-center gap-2 ps-2.5">
        <span className="shrink-0 font-medium">{gt`Tasks`}</span>
        {batch && ctx.threadRef && isMainChatThread(ctx.threadRef.threadId) && (
          <TaskReview threadRef={ctx.threadRef} batch={batch} complete={done === steps.length} />
        )}
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" dir="auto">
          {!expanded && current && (taskIdentity(current.text)?.label ?? current.text)}
        </span>
        <Button
          variant="ghost-muted"
          size="sm"
          aria-expanded={expanded}
          aria-label={
            expanded
              ? gt`Collapse tasks, ${{ done }} of ${{ total: steps.length }} completed`
              : gt`Expand tasks, ${{ done }} of ${{ total: steps.length }} completed`
          }
          onClick={() => setExpanded((value) => !value)}
        >
          <span className="tabular-nums">
            {done}/{steps.length}
          </span>
          <ChevronDownIcon aria-hidden className={cn("size-3.5", !expanded && "-rotate-90")} />
        </Button>
      </div>
      {expanded && (
        <ul>
          <TaskSteps threadRef={ctx.threadRef} steps={steps} inline />
        </ul>
      )}
    </div>
  );
}
