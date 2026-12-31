import { ProjectPreferences } from "./ProjectPreferences";
import { ProjectContextFiles } from "./ProjectContextFiles";
import {
  projectTaskDetail,
  type ThreadSubagentOverviewRow,
} from "@t3tools/client-runtime/state/thread-subagents";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { copySorted } from "@t3tools/shared/Array";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages } from "gt-react";
import { Fragment, useState, type ReactNode } from "react";
import { useComposerDraftStore } from "~/composerDraftStore";
import { readLocalStorageValue, useLocalStorage } from "~/hooks/useLocalStorage";
import { textDirection } from "~/textDirection";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { threadRelationshipStatusLabel } from "./ThreadRelationshipIcon";

interface ProjectMemoryProps {
  browse?: boolean;
  threadRef: ScopedThreadRef;
  cwd: string;
  rows: readonly ThreadSubagentOverviewRow[];
  renderTask: (row: ThreadSubagentOverviewRow) => ReactNode;
}

export function ProjectMemory(props: ProjectMemoryProps) {
  const { threadRef, cwd } = props;
  const scope = JSON.stringify([threadRef.environmentId, threadRef.threadId, cwd]);
  return <MemoryPanel key={scope} {...props} scope={scope} />;
}

function MemoryPanel({
  threadRef,
  cwd,
  rows,
  renderTask,
  scope,
  browse,
}: ProjectMemoryProps & { scope: string }) {
  const gt = useGT();
  const m = useMessages();
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(10);
  const query = search.trim().toLowerCase();
  const labels = {
    rules: gt`Project rules`,
    description: gt`Project description`,
    goals: gt`Project goals`,
    decisions: gt`Confirmed decisions`,
    summaries: gt`Stage summaries`,
  };
  const matches = copySorted(
    rows.filter((row) => {
      if (!query) return true;
      const { subagent, childShell, sortTimeMs, status } = row;
      const date = sortTimeMs > 0 ? new Date(sortTimeMs) : null;
      return [
        childShell?.title,
        subagent?.title,
        subagent?.prompt,
        projectTaskDetail(row),
        subagent?.model,
        subagent?.modelSelection?.model,
        childShell?.modelSelection?.model,
        childShell?.branch,
        status,
        threadRelationshipStatusLabel(status, m),
        date?.toLocaleDateString(),
        date?.toISOString().slice(0, 10),
      ].some((value) => value?.toLowerCase().includes(query));
    }),
    (a, b) => b.sortTimeMs - a.sortTimeMs,
  );
  const placeholder = gt`Search notes, tasks, models, status or date`;
  const memory = (
    <div className={browse ? "mt-3 space-y-3 text-xs" : "space-y-3 p-3 text-xs"}>
      <Input
        type="search"
        size="compact"
        placeholder={placeholder}
        aria-label={placeholder}
        value={search}
        onChange={(event) => {
          setSearch(event.target.value);
          setLimit(10);
        }}
      />
      {cwd ? (
        <section className="space-y-2">
          <p className="text-muted-foreground">
            <T>
              Notes stay on this device for this environment, thread and worktree. Add them to a
              draft to share them.
            </T>
          </p>
          <p dir="ltr" className="select-text font-mono text-2xs wrap-anywhere">
            {cwd}
          </p>
          {Object.entries(labels)
            .filter(([kind]) => !browse || kind === "decisions" || kind === "summaries")
            .map(([kind, label]) => (
              <MemoryNote
                key={kind}
                storageKey={`skein.projectMemory.v1.${scope}.${kind}`}
                threadRef={threadRef}
                label={label}
                query={query}
              />
            ))}
        </section>
      ) : (
        <p>
          <T>Choose a workspace to save notes.</T>
        </p>
      )}
      <section className="space-y-1 border-t border-border/60 pt-2">
        <h3 className="font-medium">
          <T>Task history</T> · {matches.length}
        </h3>
        <div role="list">
          {matches.slice(0, limit).map((row) => (
            <Fragment key={row.key}>
              {row.sortTimeMs > 0 ? (
                <div className="pt-2 text-2xs text-muted-foreground">
                  {new Date(row.sortTimeMs).toLocaleDateString()}
                </div>
              ) : null}
              {renderTask(row)}
            </Fragment>
          ))}
        </div>
        {matches.length > limit ? (
          <Button size="xs" variant="ghost" onClick={() => setLimit(limit + 10)}>
            <T>Show more</T>
          </Button>
        ) : null}
      </section>
    </div>
  );
  if (!browse) return memory;
  return (
    <ProjectContextFiles
      threadRef={threadRef}
      cwd={cwd}
      advanced={
        <div className="space-y-2">
          <details className="border-t pt-2 text-xs">
            <summary className="cursor-pointer font-medium">
              <T>Project overview</T>
            </summary>
            <div className="mt-2 space-y-2">
              {(["description", "goals"] as const).map((kind) => (
                <MemoryNote
                  key={kind}
                  storageKey={`skein.projectMemory.v1.${scope}.${kind}`}
                  threadRef={threadRef}
                  label={labels[kind]}
                  query=""
                />
              ))}
            </div>
          </details>
          <details className="border-t pt-2 text-xs">
            <summary className="cursor-pointer font-medium">
              <T>Memory</T>
            </summary>
            {memory}
          </details>
          <ProjectPreferences threadRef={threadRef} />
        </div>
      }
    >
      <MemoryNote
        storageKey={`skein.projectMemory.v1.${scope}.rules`}
        threadRef={threadRef}
        label={labels.rules}
        query=""
        instruction
      />
    </ProjectContextFiles>
  );
}

function MemoryNote({
  instruction,
  storageKey,
  threadRef,
  label,
  query,
}: {
  storageKey: string;
  threadRef: ScopedThreadRef;
  label: string;
  instruction?: boolean;
  query: string;
}) {
  const gt = useGT();
  const [saved, setSaved] = useLocalStorage(storageKey, "", Schema.String);
  const [edit, setEdit] = useState<{ base: string; value: string } | null>(null);
  const [undo, setUndo] = useState<{ before: string; after: string } | null>(null);
  if (!edit && query && ![label, saved].some((value) => value.toLowerCase().includes(query)))
    return null;
  function save(base: string, value: string, reverting = false) {
    if (readLocalStorageValue(storageKey, "", Schema.String) !== base) {
      toastManager.add({
        type: "error",
        title: gt`This note changed in another window. Check the latest version before saving.`,
      });
      return;
    }
    setSaved(value);
    if (readLocalStorageValue(storageKey, "", Schema.String) !== value) {
      toastManager.add({ type: "error", title: gt`Could not save this note on this device.` });
      return;
    }
    setUndo(reverting ? null : { before: base, after: value });
    setEdit(null);
  }
  function append() {
    const drafts = useComposerDraftStore.getState();
    const prompt = drafts.getComposerDraft(threadRef)?.prompt ?? "";
    drafts.setPrompt(threadRef, [prompt, `${label}\n${saved}`].filter(Boolean).join("\n\n"));
    toastManager.add({ type: "success", title: gt`Added to draft` });
  }
  const beginEdit = () => setEdit({ base: saved, value: saved });
  return (
    <section
      className={
        instruction ? (edit ? "space-y-2 p-4" : "") : "space-y-1 border-t border-border/60 pt-2"
      }
    >
      {instruction && !edit ? (
        <button
          type="button"
          className="block w-full rounded-t-lg px-4 py-3.5 text-start hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          onClick={beginEdit}
        >
          <span className="block text-base font-medium">{gt`Instructions`}</span>
          <span
            dir={saved ? textDirection(saved) : undefined}
            className="mt-1 line-clamp-3 text-sm whitespace-pre-wrap wrap-anywhere text-muted-foreground"
          >
            {saved || gt`Describe how to work on this project.`}
          </span>
        </button>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-1">
          <h3 className="font-medium">{instruction ? gt`Instructions` : label}</h3>
          {!edit ? (
            <Button size="xs" variant="ghost" onClick={beginEdit}>
              <T>Edit</T>
            </Button>
          ) : null}
        </div>
      )}
      {edit ? (
        <>
          <Textarea
            size="sm"
            aria-label={instruction ? gt`Instructions` : label}
            value={edit.value}
            onChange={(event) => setEdit({ ...edit, value: event.target.value })}
          />
          {saved !== edit.base ? (
            <p className="select-text whitespace-pre-wrap wrap-anywhere">
              <T>Latest saved version</T> · {saved}
            </p>
          ) : null}
          <div className="flex gap-1">
            <Button
              size="xs"
              disabled={edit.value === edit.base || saved !== edit.base}
              onClick={() => save(edit.base, edit.value)}
            >
              <T>Save</T>
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setEdit(null)}>
              <T>Cancel</T>
            </Button>
          </div>
        </>
      ) : (
        <>
          {!instruction && saved ? (
            <p dir={textDirection(saved)} className="select-text whitespace-pre-wrap wrap-anywhere">
              {saved}
            </p>
          ) : null}
          <div
            className={
              instruction ? "flex flex-wrap gap-1 px-4 pb-3 empty:hidden" : "flex flex-wrap gap-1"
            }
          >
            {saved.trim() ? (
              <Button size="xs" variant="outline" onClick={append}>
                <T>Add to draft</T>
              </Button>
            ) : null}
            {undo && undo.after === saved ? (
              <Button size="xs" variant="ghost" onClick={() => save(undo.after, undo.before, true)}>
                <T>Undo</T>
              </Button>
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}
