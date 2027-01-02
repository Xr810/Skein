import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  projectTaskLanes,
  projectTaskSection,
  type ThreadSubagentOverviewRow,
} from "@t3tools/client-runtime/state/thread-subagents";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react";
import { FolderIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "../ui/button";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { initialProjectPlan, ProjectPlanDraft } from "@t3tools/client-runtime/project-plan";

type TaskProps = {
  rows: readonly ThreadSubagentOverviewRow[];
  renderTask: (row: ThreadSubagentOverviewRow) => ReactNode;
};

function useLanes(groups: ReturnType<typeof projectTaskLanes>) {
  const gt = useGT();
  return {
    attention: gt`Needs attention`,
    active: gt`In progress`,
    done: gt`Completed & settled`,
    other: groups.other?.every((row) => projectTaskSection(row) === "idle")
      ? gt({ context: "worker status" })`Idle`
      : gt`Stopped or inactive`,
  };
}
const lanes = ["attention", "active", "done", "other"] as const;

export function ProjectHome({
  rows,
  renderTask,
  title,
  threadRef,
}: { title: string; threadRef: ScopedThreadRef } & TaskProps) {
  const gt = useGT();
  const [plan] = useLocalStorage(
    "skein:project-plan:v1:" + scopedThreadKey(threadRef),
    initialProjectPlan,
    ProjectPlanDraft,
  );
  const recent = rows.toSorted((a, b) => b.sortTimeMs - a.sortTimeMs);
  const [selected, setSelected] = useState<(typeof lanes)[number] | null>(null);
  const groups = projectTaskLanes(recent);
  const labels = useLanes(groups);
  const visible = selected ? (groups[selected] ?? []) : recent;
  return (
    <div className="space-y-4 text-xs">
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <FolderIcon aria-hidden className="size-4 shrink-0" />
        <span className="truncate">{title}</span>
      </h2>
      <div className="grid grid-cols-2 gap-2">
        {lanes.map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={selected === k}
            onClick={() => setSelected(selected === k ? null : k)}
            className="rounded-lg border border-border/70 px-3 py-2 text-start hover:bg-muted/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-pressed:border-primary aria-pressed:bg-primary/5 aria-pressed:ring-1 aria-pressed:ring-inset aria-pressed:ring-primary"
          >
            <span className="block text-muted-foreground">{labels[k]}</span>
            <span className="text-lg font-medium tabular-nums">{groups[k]?.length ?? 0}</span>
          </button>
        ))}
      </div>
      {plan.task.trim() ? (
        <section className="space-y-2">
          <h3 className="font-medium">
            <T>Task plan</T>
          </h3>
          <p className="line-clamp-4 whitespace-pre-wrap text-muted-foreground">
            {plan.task.trim()}
          </p>
        </section>
      ) : null}
      {visible.length > 0 ? (
        <section>
          <h3 className="mb-1 font-medium">{selected ? labels[selected] : gt`Recent tasks`}</h3>
          {visible.map(renderTask)}
        </section>
      ) : selected ? (
        <p className="py-6 text-center text-muted-foreground">
          <T>No matching discussions</T>
        </p>
      ) : null}
    </div>
  );
}

export function ProjectBoard({ rows, renderTask }: TaskProps) {
  const groups = projectTaskLanes(rows);
  const labels = useLanes(groups);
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
        const tasks = groups[key] ?? [];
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
