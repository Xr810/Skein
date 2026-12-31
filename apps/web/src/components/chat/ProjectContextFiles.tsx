import { AuthFilesystemWriteScope } from "@t3tools/contracts/auth";
import * as Base64 from "effect/encoding/Base64";
import { randomUUID } from "~/lib/utils";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { projectEnvironment } from "~/state/projects";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { resolveLocalFilePath } from "./folderDrop";
import { splitTransferredFiles } from "./workspaceFileDrop";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ProjectEntry } from "@t3tools/contracts/project";
import { fileBasename, workspaceRelativeFilePath } from "@t3tools/shared/path";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  FileText,
  Folder,
  FolderSymlink,
  Plus,
  SlidersHorizontal,
  Pin,
  PinOff,
  Search,
  RefreshCw,
} from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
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
  advanced,
  children,
}: {
  threadRef: ScopedThreadRef;
  cwd: string;
  advanced: ReactNode;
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
  const [settings, setSettings] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [pending, setPending] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const primary = usePrimaryEnvironmentId();
  const canWrite = useEnvironmentScope(threadRef.environmentId, AuthFilesystemWriteScope);
  const write = useAtomCommand(projectEnvironment.writeFile, { reportFailure: false });
  function accept(files: File[], folders: File[] = []) {
    if (busy) return;
    const external: File[] = [];
    const invalid: string[] = [];
    for (const file of [...files, ...folders]) {
      const path =
        primary === threadRef.environmentId
          ? resolveLocalFilePath(file, window.desktopBridge?.getPathForFile)
          : null;
      const relative = path && workspaceRelativeFilePath(path, cwd);
      const folder = folders.includes(file);
      if (relative && relative !== ".")
        pin({ path: relative, kind: folder ? "directory" : "file" });
      else if (
        folder ||
        !file.name ||
        file.name === "." ||
        file.name === ".." ||
        /[\\/]/.test(file.name) ||
        file.size > 16 * 1024 * 1024
      )
        invalid.push(file.name);
      else external.push(file);
    }
    setFailure(
      invalid.length
        ? gt`Only individual files up to 16 MB can be copied.` + " " + invalid.join(", ")
        : "",
    );
    setPending(external);
  }
  async function copy() {
    if (busy || !canWrite) return;
    setBusy(true);
    const failed: File[] = [];
    for (const file of pending) {
      try {
        const contents = Base64.encode(new Uint8Array(await file.arrayBuffer()));
        const result = await write({
          environmentId: threadRef.environmentId,
          input: {
            cwd,
            relativePath: "assets/" + randomUUID() + "/" + file.name,
            contents,
            encoding: "base64",
          },
        });
        if (result._tag === "Success") pin({ kind: "file", path: result.value.relativePath });
        else failed.push(file);
      } catch {
        failed.push(file);
      }
    }
    setFailure(failed.length ? gt`Upload failed` : "");
    setPending(failed);
    setBusy(false);
    listing.refresh();
  }
  function row(entry: ProjectEntry, pinned: boolean) {
    const folder = entry.kind === "directory";
    const Icon = folder ? Folder : FileText;
    const saved = pinned || pins.some((p) => p.path === entry.path);
    return (
      <div key={entry.path} className="flex items-center gap-1 border-b border-border/50 py-1">
        <button
          draggable
          onDragStart={(event) => {
            event.dataTransfer.effectAllowed = "copy";
            event.dataTransfer.setData(dragType, entry.path);
          }}
          onDragEnd={() => setDragging(false)}
          type="button"
          className="flex min-w-0 flex-1 items-center gap-3 rounded-md px-1 py-2 text-start hover:bg-accent"
          onClick={() =>
            folder ? visit(entry.path) : openFileLinkFromChat(threadRef, entry.path, undefined)
          }
        >
          <Icon
            aria-hidden
            className={
              folder ? "size-5 shrink-0 text-info" : "size-5 shrink-0 text-muted-foreground"
            }
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium" dir="auto">
              {fileBasename(entry.path)}
            </span>
            <span className="block truncate text-xs text-muted-foreground">
              {pinned && entry.path.includes("/")
                ? entry.path
                : folder
                  ? gt`Folder`
                  : fileBasename(entry.path).split(".").slice(1).at(-1)?.toUpperCase() || gt`File`}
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
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b border-border/60 px-3 py-2">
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
        <input
          hidden
          type="file"
          multiple
          ref={input}
          onChange={(e) => {
            accept(Array.from(e.currentTarget.files ?? []));
            e.currentTarget.value = "";
          }}
        />
        <Button
          size="icon-xs"
          variant="ghost-muted"
          disabled={busy}
          aria-label={gt`Add files`}
          onClick={() => input.current?.click()}
        >
          <Plus />
        </Button>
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
          aria-label={gt`Project settings`}
          aria-expanded={settings}
          onClick={() => setSettings(!settings)}
        >
          <SlidersHorizontal />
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
      <div className="relative min-h-0 flex-1">
        <div
          className="h-full space-y-3 overflow-y-auto overscroll-contain px-5 py-5"
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes(dragType) && !e.dataTransfer.types.includes("Files"))
              return;
            e.preventDefault();
            e.stopPropagation();
            e.dataTransfer.dropEffect = "copy";
            setDragging(true);
          }}
          onDragLeave={(e) => {
            if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)))
              setDragging(false);
          }}
          onDrop={(e) => {
            if (!e.dataTransfer.types.includes(dragType) && !e.dataTransfer.types.includes("Files"))
              return;
            e.preventDefault();
            e.stopPropagation();
            setDragging(false);
            e.currentTarget.scrollTop = 0;
            const path = e.dataTransfer.getData(dragType);
            const entry = entries.find((item) => item.path === path);
            if (entry) pin(entry);
            else {
              const { files, folders } = splitTransferredFiles(e.dataTransfer);
              if (files.length || folders.length) accept(files, folders);
              else setFailure(gt`Upload failed`);
            }
          }}
        >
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
          <div
            hidden={!!dir || !!query}
            className="overflow-hidden rounded-xl bg-foreground/5 px-5 pt-5"
          >
            <div className="rounded-t-lg bg-background text-sm shadow-md dark:bg-foreground/6">
              {children}
            </div>
          </div>
          <div hidden={!settings}>{advanced}</div>
          <div>
            <p className="mb-2 text-xs text-muted-foreground">{gt`Pinned`}</p>
            {pins.length ? (
              pins.map((p) => row(p, true))
            ) : (
              <div className="rounded-xl border border-dashed border-muted-foreground/40 py-6 text-center text-xs text-muted-foreground">{gt`Drag files here to pin them`}</div>
            )}
          </div>
          {failure ? (
            <p role="alert" className="text-xs text-destructive">
              {failure}
            </p>
          ) : null}
          {pending.length ? (
            <div className="space-y-2 rounded-lg bg-muted p-3 text-xs">
              <p className="break-all">
                {pending.map((f) => f.name).join(", ")} → {cwd}/assets/
              </p>
              {canWrite ? (
                <Button size="sm" disabled={busy} onClick={copy}>{gt`Copy and pin`}</Button>
              ) : (
                gt`Read-only`
              )}
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setPending([]);
                  setFailure("");
                }}
              >{gt`Cancel`}</Button>
            </div>
          ) : null}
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
              <FolderSymlink className="size-5 shrink-0 text-info" />
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium text-foreground">
                  {fileBasename(cwd)}
                </span>
                {gt`Project folder`}
              </span>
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
        {dragging ? (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 rounded-lg ring-2 ring-inset ring-info inset-shadow-sm inset-shadow-info/20"
          />
        ) : null}
      </div>
    </div>
  );
}
