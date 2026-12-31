import {
  scopedProjectKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { isProjectMainChat } from "@t3tools/client-runtime/state/thread-list";
import {
  projectTaskSection,
  type ThreadSubagentOverviewRow,
} from "@t3tools/client-runtime/state/thread-subagents";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ArrowUpRightIcon, FolderIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useProjects, useQuietThreadShells } from "~/state/entities";
import { useConnectedEnvironmentIds } from "~/state/environments";
import { buildThreadRouteParams } from "~/threadRoutes";
import { useEnvironmentLookups } from "../CommandPaletteLookups";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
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
  threadRef,
  open,
}: { title: string; threadRef: ScopedThreadRef; open: (section: string) => void } & TaskProps) {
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
      <section className="space-y-2">
        <h3 className="font-medium">
          <T>Task plan</T>
        </h3>
        <p className="line-clamp-4 whitespace-pre-wrap text-muted-foreground">
          {plan.task.trim() || gt`Describe a goal and choose who should work on it.`}
        </p>
        <div className="flex flex-wrap gap-1">
          <Button size="sm" onClick={() => open("plan")}>
            {plan.task.trim() ? gt`Edit plan` : gt`Create plan`}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => open("tasks")}
          >{gt`Task board`}</Button>
        </div>
      </section>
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
        <T>No subagents yet</T>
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

export function ProjectDirectory({ threadRef }: { threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(30);
  const { environmentLabelById } = useEnvironmentLookups();
  const projects = useProjects();
  const shells = useQuietThreadShells();
  const connected = new Set(useConnectedEnvironmentIds());
  const main = new Map(
    shells
      .filter((t) => isProjectMainChat(t) && t.archivedAt === null)
      .map((t) => [scopedProjectKey(t), t]),
  );
  const results = projects
    .flatMap((p) => {
      const key = scopedProjectKey(scopeProjectRef(p.environmentId, p.id));
      const thread = main.get(key);
      const env = environmentLabelById.get(p.environmentId) ?? p.environmentId;
      if (
        p.archivedAt ||
        !thread ||
        ![p.title, env, p.workspaceRoot].some((s) =>
          s.toLowerCase().includes(search.trim().toLowerCase()),
        )
      )
        return [];
      const attention =
        thread.hasPendingApprovals || thread.hasPendingUserInput || !!thread.pendingSubagentRequest;
      const active =
        threadRuntimeIsActive(thread.runtime) ||
        !!thread.runningSubagentCount ||
        !!thread.remoteWorking;
      return [{ key, thread, p, env, attention, active }];
    })
    .sort(
      (a, b) =>
        Number(b.attention) - Number(a.attention) ||
        Number(b.active ?? false) - Number(a.active ?? false) ||
        b.thread.updatedAt.localeCompare(a.thread.updatedAt),
    );
  return (
    <div className="space-y-2 text-xs">
      <Input
        size="compact"
        placeholder={gt`Search projects or environments`}
        aria-label={gt`Search projects or environments`}
        value={search}
        onChange={(e) => {
          setSearch(e.target.value);
          setLimit(30);
        }}
      />
      <p className="text-muted-foreground">
        <T>Visible projects with a main conversation</T> · {results.length}
      </p>
      {results.slice(0, limit).map(({ key, thread, p, env, attention, active }) => {
        const current =
          thread.environmentId === threadRef.environmentId && thread.id === threadRef.threadId;
        return (
          <button
            type="button"
            key={key}
            aria-current={current ? "page" : undefined}
            disabled={current}
            className="block w-full space-y-1 rounded-lg border border-border/70 p-2.5 text-left enabled:cursor-pointer enabled:hover:bg-accent aria-current:bg-muted/60"
            onClick={() =>
              void navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id)),
              })
            }
          >
            <span className="flex items-center justify-between gap-2">
              <strong className="truncate">{p.title}</strong>
              {current ? (
                gt`Current project`
              ) : (
                <ArrowUpRightIcon aria-hidden className="size-3.5" />
              )}
            </span>
            <span className="block truncate text-muted-foreground">
              {env} · {p.workspaceRoot}
            </span>
            <span className="block truncate">
              {!connected.has(p.environmentId)
                ? gt`Offline`
                : attention
                  ? gt`Needs attention`
                  : thread.latestRun?.status === "failed"
                    ? gt`Failed`
                    : active
                      ? gt`In progress`
                      : gt`Idle`}{" "}
              · {thread.modelSelection.model} · {new Date(thread.updatedAt).toLocaleDateString()}
            </span>
          </button>
        );
      })}
      {results.length > limit ? (
        <Button
          size="xs"
          variant="ghost"
          onClick={() => setLimit(limit + 30)}
        >{gt`Show more`}</Button>
      ) : null}
    </div>
  );
}
