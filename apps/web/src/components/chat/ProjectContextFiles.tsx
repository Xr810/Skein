import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ProjectEntry } from "@t3tools/contracts/project";
import { fileBasename } from "@t3tools/shared/path";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  FileText,
  Folder,
  FolderOpen,
  Pin,
  PinOff,
  Search,
  RefreshCw,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useProjectEntriesQuery } from "../files/projectFilesQueryState";
import { openFileLinkFromChat } from "../files/FilePreviewDialog";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { MiddleTruncate } from "../ui/middle-truncate";

const pinsSchema = Schema.Array(
  Schema.Struct({ path: Schema.String, kind: Schema.Literals(["directory", "file"]) }),
);
const dragType = "application/x-skein-project-entry";

export function ProjectContextFiles({
  threadRef,
  cwd,
  children,
}: {
  threadRef: ScopedThreadRef;
  cwd: string;
  children: ReactNode;
}) {
  const gt = useGT();
  const [dir, setDir] = useState("");
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState(false);
  const [descending, setDescending] = useState(false);
  const [limit, setLimit] = useState(60);
  const [pins, setPins] = useLocalStorage(
    "skein.context.pins." + JSON.stringify([threadRef.environmentId, threadRef.threadId, cwd]),
    [],
    pinsSchema,
  );
  const listing = useProjectEntriesQuery(threadRef.environmentId, cwd, dir);
  const entries = listing.data?.entries ?? [];
  const filtered = entries
    .filter((e) => fileBasename(e.path).toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) =>
      a.kind !== b.kind
        ? a.kind === "directory"
          ? -1
          : 1
        : a.path.localeCompare(b.path, undefined, { numeric: true }) * (descending ? -1 : 1),
    );
  function visit(path: string) {
    setDir(path);
    setQuery("");
    setLimit(60);
  }
  function pin(entry: ProjectEntry) {
    setPins((old) =>
      old.some((p) => p.path === entry.path)
        ? old
        : [...old, { kind: entry.kind, path: entry.path }],
    );
  }
  function row(entry: ProjectEntry, pinned: boolean) {
    const folder = entry.kind === "directory";
    const Icon = folder ? Folder : FileText;
    const saved = pinned || pins.some((p) => p.path === entry.path);
    return (
      <div
        key={entry.path}
        className="flex items-center gap-1 border-b border-border/50 py-1"
        draggable
        onDragStart={(event) => event.dataTransfer.setData(dragType, entry.path)}
      >
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-3 rounded-md px-1 py-1.5 text-start hover:bg-accent"
          onClick={() =>
            folder ? visit(entry.path) : openFileLinkFromChat(threadRef, entry.path, undefined)
          }
        >
          <Icon
            aria-hidden
            className={
              folder ? "size-4 shrink-0 text-info" : "size-4 shrink-0 text-muted-foreground"
            }
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium" dir="auto">
              {fileBasename(entry.path)}
            </span>
            <span className="block truncate text-xs text-muted-foreground">
              {pinned ? entry.path : folder ? gt`Folder` : gt`File`}
            </span>
          </span>
        </button>
        <Button
          variant="ghost-muted"
          size="icon-xs"
          aria-label={saved ? gt`Unpin ${{ name: entry.path }}` : gt`Pin ${{ name: entry.path }}`}
          onClick={() =>
            saved ? setPins((old) => old.filter((p) => p.path !== entry.path)) : pin(entry)
          }
        >
          {saved ? <PinOff /> : <Pin />}
        </Button>
      </div>
    );
  }
  return (
    <>
      <div className="flex items-center gap-1 border-b border-border/60 px-3 py-2">
        {dir ? (
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Back`}
            onClick={() => visit(dir.split("/").slice(0, -1).join("/"))}
          >
            <ChevronLeft />
          </Button>
        ) : null}
        <span className="min-w-0 flex-1 text-sm font-medium">
          <MiddleTruncate value={dir || gt`All files`} showTitle />
        </span>
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Search files`}
          aria-pressed={search}
          onClick={() => {
            setSearch(!search);
            setQuery("");
          }}
        >
          <Search />
        </Button>
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Refresh`}
          onClick={listing.refresh}
        >
          <RefreshCw />
        </Button>
      </div>
      <div className="space-y-3 px-4 py-3">
        {search ? (
          <Input
            type="search"
            size="compact"
            placeholder={gt`Search this folder`}
            aria-label={gt`Search this folder`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        ) : null}
        <div hidden={!!dir || !!query} className="rounded-xl bg-muted/60 p-3">
          <div className="rounded-lg border bg-background p-3 text-sm shadow-sm">{children}</div>
        </div>
        <div
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes(dragType)) e.preventDefault();
          }}
          onDrop={(e) => {
            const path = e.dataTransfer.getData(dragType);
            const entry = entries.find((item) => item.path === path);
            if (entry) {
              e.preventDefault();
              pin(entry);
            }
          }}
        >
          <p className="mb-2 text-xs text-muted-foreground">{gt`Pinned`}</p>
          {pins.length ? (
            pins.map((p) => row(p, true))
          ) : (
            <div className="rounded-xl border border-dashed py-4 text-center text-xs text-muted-foreground">{gt`Drag files here to pin them`}</div>
          )}
        </div>
        <div>
          <button
            type="button"
            className="flex w-full items-center justify-between border-b py-2 text-xs text-muted-foreground hover:text-foreground"
            onClick={() => setDescending(!descending)}
          >
            {gt`Name`}
            {descending ? <ArrowDown className="size-3.5" /> : <ArrowUp className="size-3.5" />}
          </button>
          <button
            type="button"
            onClick={() => visit("")}
            className="flex w-full items-center gap-3 border-b px-1 py-3 text-start text-xs text-muted-foreground"
          >
            <FolderOpen className="size-4 shrink-0 text-info" />
            <MiddleTruncate value={cwd} showTitle />
          </button>
          {listing.error ??
            (listing.isPending
              ? gt`Loading…`
              : filtered.length
                ? filtered.slice(0, limit).map((e) => row(e, false))
                : gt`No files found.`)}
          {filtered.length > limit ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setLimit(limit + 60)}
            >{gt`Show more`}</Button>
          ) : null}
          {listing.data?.truncated ? (
            <p className="text-xs text-muted-foreground">{gt`Only part of this folder is available.`}</p>
          ) : null}
        </div>
      </div>
    </>
  );
}
