import { resolveThreadRequest } from "@t3tools/client-runtime/state/thread-status";
import { ThreadUnreadDot } from "../ThreadUnreadDot";
import {
  scopedProjectKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { isProjectMainChat } from "@t3tools/client-runtime/state/thread-list";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react";
import { ArrowUpRightIcon } from "lucide-react";
import { useState, type RefObject } from "react";
import { useQuietThreadShells } from "~/state/entities";
import { useConnectedEnvironmentIds } from "~/state/environments";
import { useEnvironmentLookups } from "../CommandPaletteLookups";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

import type { ContextMenuSource } from "@t3tools/contracts/ipc";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { ProjectFavicon } from "../ProjectFavicon";
import { Dialog, DialogPopup, DialogTitle, DialogHeader, DialogPanel } from "../ui/dialog";

type Props = {
  groups: readonly SidebarProjectSnapshot[];
  threadRef: ScopedThreadRef | null;
  onOpen: (thread: EnvironmentThreadShell) => void;
  onContextMenu: (
    group: SidebarProjectSnapshot,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
};

export function SidebarProjects({
  onClose,
  triggerRef,
  ...props
}: Props & { onClose: () => void; triggerRef: RefObject<HTMLButtonElement | null> }) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup finalFocus={triggerRef}>
        <DialogHeader>
          <DialogTitle>
            <T>Project overview</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <ProjectDirectory {...props} />
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function ProjectDirectory({ threadRef, groups, onOpen, onContextMenu }: Props) {
  const gt = useGT();
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(30);
  const { environmentLabelById } = useEnvironmentLookups();
  const projects = groups.flatMap((group) =>
    group.memberProjects.filter((p) => !p.isScratch).map((p) => ({ p, group })),
  );
  const shells = useQuietThreadShells();
  const connected = new Set(useConnectedEnvironmentIds());
  const main = new Map(
    shells
      .filter((t) => isProjectMainChat(t) && t.archivedAt === null)
      .map((t) => [scopedProjectKey(t), t]),
  );
  const results = projects
    .flatMap(({ p, group }) => {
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
      const attention = resolveThreadRequest(thread) !== null;
      const active =
        threadRuntimeIsActive(thread.runtime) ||
        !!thread.runningSubagentCount ||
        !!thread.remoteWorking;
      return [{ group, key, thread, p, env, attention, active, pinned: p.pinnedAt != null }];
    })
    .sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) ||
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
      {[true, false].map((pinned) => {
        const rows = results.slice(0, limit).filter((r) => r.pinned === pinned);
        return rows.length ? (
          <details open key={String(pinned)}>
            <summary className="cursor-pointer py-1 text-muted-foreground">
              {pinned ? gt`Pinned` : gt`Projects`}
            </summary>
            {rows.map(({ group, key, thread, p, env, attention, active }) => {
              const current =
                thread.environmentId === threadRef?.environmentId &&
                thread.id === threadRef.threadId;
              return (
                <button
                  type="button"
                  key={key}
                  aria-current={current ? "page" : undefined}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    onContextMenu(
                      {
                        ...group,
                        ...p,
                        displayName: p.title,
                        groupedProjectCount: 1,
                        memberProjects: [p],
                        memberProjectRefs: [scopeProjectRef(p.environmentId, p.id)],
                        pinned,
                      },
                      { x: event.clientX, y: event.clientY },
                      contextMenuSourceOf(event),
                    );
                  }}
                  className="block w-full cursor-pointer space-y-1 rounded-lg p-2 text-left hover:bg-accent aria-current:bg-muted"
                  onClick={() => onOpen(thread)}
                >
                  <span className="flex items-center justify-between gap-2">
                    <ProjectFavicon project={p} className="size-4 shrink-0" />
                    <strong className="min-w-0 flex-1 truncate">{p.title}</strong>
                    <ThreadUnreadDot threadRef={scopeThreadRef(thread.environmentId, thread.id)} />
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
                    · {thread.modelSelection.model} ·{" "}
                    {new Date(thread.updatedAt).toLocaleDateString()}
                  </span>
                </button>
              );
            })}
          </details>
        ) : null;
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
