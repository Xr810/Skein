import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  projectTaskSection,
  type ThreadSubagentOverviewRow,
} from "@t3tools/client-runtime/state/thread-subagents";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react";
import { FolderIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "../ui/button";
import { ThreadDetailsTasks } from "./ThreadDetailsTasks";
import type { TaskListPlan } from "../../session-logic";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { initialProjectPlan, ProjectPlanDraft } from "@t3tools/client-runtime/project-plan";

type TaskProps = {
  rows: readonly ThreadSubagentOverviewRow[];
  renderTask: (row: ThreadSubagentOverviewRow) => ReactNode;
};

function lane(row: ThreadSubagentOverviewRow) {
  const group = projectTaskSection(row);
  switch (group) {
    case "attention":
    case "failed":
    case "review":
      return "attention";
    case "running":
    case "pending":
    case "waiting":
      return "active";
    case "completed":
    case "settled":
      return "done";
    default:
      return "other";
  }
}
function useLanes() {
  const gt = useGT();
  return {
    attention: gt`Needs attention`,
    active: gt`In progress`,
    done: gt`Completed & settled`,
    other: gt`Stopped or inactive`,
  };
}
const lanes = ["attention", "active", "done", "other"] as const;

export function ProjectHome({
  rows,
  renderTask,
  title,
  taskList,
  threadRef,
}: { title: string; taskList: TaskListPlan | null; threadRef: ScopedThreadRef } & TaskProps) {
  const gt = useGT();
  const [plan] = useLocalStorage(
    "skein:project-plan:v1:" + scopedThreadKey(threadRef),
    initialProjectPlan,
    ProjectPlanDraft,
  );
  const labels = useLanes();
  const recent = rows.toSorted((a, b) => b.sortTimeMs - a.sortTimeMs);
  const urgent = recent.filter((r) => lane(r) === "attention");
  return (
    <div className="space-y-4 text-xs">
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <FolderIcon aria-hidden className="size-4 shrink-0" />
        <span className="truncate">{title}</span>
      </h2>
      <div className="grid grid-cols-2 gap-2">
        {lanes.map((k) => (
          <div key={k} className="rounded-lg border border-border/70 px-3 py-2">
            <p className="text-muted-foreground">{labels[k]}</p>
            <span className="text-lg font-medium tabular-nums">
              {rows.filter((row) => lane(row) === k).length}
            </span>
          </div>
        ))}
      </div>
      {taskList ? (
        <ThreadDetailsTasks
          key={taskList.id}
          plan={taskList}
          compact={false}
          defaultExpanded
          headingId="project-overview-tasks-heading"
        />
      ) : null}
      {!taskList || plan.task.trim() ? (
        <section className="space-y-2">
          <h3 className="font-medium">
            <T>Task plan</T>
          </h3>
          <p className="line-clamp-4 whitespace-pre-wrap text-muted-foreground">
            {plan.task.trim() || gt`No Plan`}
          </p>
        </section>
      ) : null}
      {recent.length > 0 ? (
        <section>
          <h3 className="mb-1 font-medium">
            {urgent.length ? labels.attention : gt`Recent tasks`}
          </h3>
          {(urgent.length ? urgent : recent).slice(0, 5).map(renderTask)}
        </section>
      ) : null}
    </div>
  );
}

export function ProjectBoard({ rows, renderTask }: TaskProps) {
  const labels = useLanes();
  const [limit, setLimit] = useState(12);
  const gt = useGT();
  if (!rows.length)
    return (
      <p className="py-6 text-center text-sm text-muted-foreground">
        <T>No matching discussions</T>
      </p>
    );
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] items-start gap-2">
      {lanes.map((key) => {
        const tasks = rows.filter((row) => lane(row) === key);
        if (!tasks.length) return null;
        return (
          <section key={key} className="min-w-0 space-y-1 rounded-lg bg-muted/40 p-1.5">
            <h3 className="flex justify-between px-1.5 py-1 text-xs font-medium">
              {labels[key]}
              <span className="tabular-nums text-muted-foreground">{tasks.length}</span>
            </h3>
            {tasks.slice(0, limit).map((row) => (
              <div className="rounded-md border border-border/60 bg-card" key={row.key}>
                {renderTask(row)}
              </div>
            ))}
            {tasks.length > limit ? (
              <Button
                variant="ghost"
                size="xs"
                onClick={() => setLimit(limit + 12)}
              >{gt`Show more`}</Button>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}
