import type { OrchestrationV2PlanStep } from "@t3tools/contracts/orchestrationV2";
import { CheckIcon, ChevronDownIcon, CircleDotIcon, CircleDashedIcon } from "lucide-react";
import { msg, useGT, useMessages, type Msg } from "gt-react";
import { useState } from "react";

import { textDirection } from "~/textDirection";
import { cn } from "../../lib/utils";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { type TaskListPlan } from "../../session-logic";
import { Button } from "../ui/button";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

const STATUS_LABEL = {
  pending: msg({ context: "task step that has not started" })`Pending`,
  running: msg("Running"),
  completed: msg("Completed"),
} satisfies Record<OrchestrationV2PlanStep["status"], string | Msg>;

/** The agent's latest task list; collapsed, or in a short card, it keeps only the current step. */
export function ThreadDetailsTasks({
  plan,
  compact,
  headingId = "thread-details-tasks-heading",
}: {
  headingId?: string;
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
    const label = current?.text ?? gt`All done`;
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
        <TaskSteps steps={expanded ? plan.steps : current ? [current] : []} />
      </ul>
    </ThreadDetailsSection>
  );
}

type Steps = readonly OrchestrationV2PlanStep[];

function TaskSteps({ steps, inline = false }: { steps: Steps; inline?: boolean }) {
  const m = useMessages();
  return (
    <>
      {steps.map((step) => (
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
            {step.text}
          </span>
          {!inline && step.durationMs !== undefined ? (
            <span className="shrink-0 text-3xs/5 text-muted-foreground/50 tabular-nums">
              {formatDuration(step.durationMs, m)}
            </span>
          ) : null}
        </li>
      ))}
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
  const [expanded, setExpanded] = useState(done !== steps.length);
  const current =
    steps.find((step) => step.status === "running") ??
    steps.find((step) => step.status === "pending");
  return (
    <div data-inline-tasks className="my-2 min-w-0 rounded-xl bg-muted/50 p-2 text-sm">
      <div className="flex items-center gap-2 ps-2.5">
        <span className="shrink-0 font-medium">{gt`Tasks`}</span>
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" dir="auto">
          {!expanded && current?.text}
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
          <TaskSteps steps={steps} inline />
        </ul>
      )}
    </div>
  );
}
