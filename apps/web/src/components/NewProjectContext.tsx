import { AuthFilesystemWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Base64 from "effect/encoding/Base64";
import { useGT } from "gt-react";
import { FileText, Folder, Plus, X } from "lucide-react";
import { useRef, useState } from "react";
import { randomUUID } from "~/lib/utils";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { projectEnvironment } from "~/state/projects";
import { environmentSession, sessionHasScope, useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "./ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "./ui/menu";
import { toastManager } from "./ui/toast";

// Files obtained from dropped directory entries have an empty webkitRelativePath.
const droppedPaths = new WeakMap<File, string>();

function pathOf(file: File) {
  return droppedPaths.get(file) ?? (file.webkitRelativePath || file.name);
}

function safePart(name: string) {
  return (
    name.length > 0 &&
    name === name.trim() &&
    !name.startsWith(".") &&
    !name.endsWith(".") &&
    !/[\\/:*?"<>|]/.test(name) &&
    !Array.from(name).some((char) => char.charCodeAt(0) < 32) &&
    !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)
  );
}

function pathKey(file: File) {
  return pathOf(file).normalize("NFC").toLowerCase();
}

function collectFiles(files: readonly File[], existing: readonly File[] = []) {
  const seen = new Set(existing.map(pathKey));
  return files.filter((file) => {
    const parts = pathOf(file).split("/");
    if (
      file.size > 16 * 1024 * 1024 ||
      parts.at(-1) !== file.name ||
      !parts.every(safePart) ||
      seen.has(pathKey(file))
    )
      return false;
    seen.add(pathKey(file));
    return true;
  });
}

async function readDrop(entry: FileSystemEntry, prefix: string, files: File[]): Promise<number> {
  if (!safePart(entry.name)) return 1;
  const path = prefix + entry.name;
  if ("file" in entry) {
    const file = await new Promise<File>((resolve, reject) =>
      (entry as FileSystemFileEntry).file(resolve, reject),
    );
    droppedPaths.set(file, path);
    files.push(file);
    return 0;
  }
  if (!entry.isDirectory) return 1;
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  let skipped = 0;
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
      reader.readEntries(resolve, reject),
    );
    if (!batch.length) return skipped;
    for (const child of batch) skipped += await readDrop(child, path + "/", files);
  }
}

export function useImportProjectContext() {
  const gt = useGT();
  const write = useAtomCommand(projectEnvironment.writeFile, { reportFailure: false });
  return async (
    environmentId: EnvironmentId,
    cwd: string,
    files: readonly File[],
  ): Promise<void> => {
    if (!files.length) return;
    const session = appAtomRegistry.get(environmentSession.sessionStateAtom(environmentId));
    if (!sessionHasScope(session, AuthFilesystemWriteScope)) {
      toastManager.add({
        type: "error",
        title: gt`Cannot copy context without file write permission.`,
      });
      return;
    }
    const root = "assets/" + randomUUID() + "/";
    let copied = 0;
    for (const file of collectFiles(files)) {
      try {
        const contents = Base64.encode(new Uint8Array(await file.arrayBuffer()));
        const result = await write({
          environmentId,
          input: { cwd, relativePath: root + pathOf(file), contents, encoding: "base64" },
        });
        if (result._tag === "Success") copied++;
      } catch {
        // A local file may have moved since selection. Continue with the remaining files.
      }
    }
    if (copied !== files.length) {
      toastManager.add({
        type: "error",
        title: gt`Some context files could not be copied.`,
        description: gt`Copied ${{ copied }} of ${{ total: files.length }} files.`,
      });
    }
  };
}

export function NewProjectContext({
  environmentId,
  disabled,
  files,
  onChange,
  onReading,
}: {
  environmentId: EnvironmentId;
  disabled: boolean;
  files: readonly File[];
  onChange: (files: File[]) => void;
  onReading: (reading: boolean) => void;
}) {
  const gt = useGT();
  const canWrite = useEnvironmentScope(environmentId, AuthFilesystemWriteScope);
  const picker = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const blocked = disabled || !canWrite || reading;

  function pick(folder: boolean) {
    const input = picker.current;
    if (!input || blocked) return;
    input.toggleAttribute("webkitdirectory", folder);
    input.click();
  }

  function add(incoming: File[], skipped = 0) {
    const accepted = collectFiles(incoming, files);
    if (accepted.length) onChange([...files, ...accepted]);
    if (skipped || accepted.length !== incoming.length) {
      toastManager.add({
        type: "warning",
        title: gt`Some items were skipped.`,
        description: gt`Hidden files, unsafe paths, duplicate names in the same folder and files over 16 MB are excluded.`,
      });
    }
  }

  async function drop(transfer: DataTransfer) {
    setReading(true);
    onReading(true);
    try {
      const items = Array.from(transfer.items).filter((item) => item.kind === "file");
      const incoming: File[] = [];
      const entries: FileSystemEntry[] = [];
      let skipped = 0;
      // The browser only permits reading DataTransfer during the synchronous drop event.
      for (const item of items) {
        const entry = item.webkitGetAsEntry?.();
        if (entry?.isDirectory) entries.push(entry);
        else {
          const file = item.getAsFile();
          if (file) incoming.push(file);
          else skipped++;
        }
      }
      if (!items.length) incoming.push(...transfer.files);
      for (const entry of entries) skipped += await readDrop(entry, "", incoming);
      if (picker.current && !picker.current.disabled) add(incoming, skipped);
    } catch {
      toastManager.add({
        type: "error",
        title: gt`Could not read the dropped files. Try selecting them manually.`,
      });
    }
    setReading(false);
    onReading(false);
  }

  return (
    <section className="space-y-3 rounded-xl border border-border/70 p-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium">
          {gt`Context`} <span className="font-normal text-muted-foreground">{gt`(optional)`}</span>
        </h3>
        <input
          hidden
          type="file"
          multiple
          ref={picker}
          disabled={disabled || !canWrite}
          onChange={(event) => {
            add(Array.from(event.currentTarget.files ?? []));
            event.currentTarget.value = "";
          }}
        />
        <Menu>
          <MenuTrigger
            disabled={blocked}
            render={
              <Button
                type="button"
                variant="ghost-muted"
                size="icon-xs"
                aria-label={gt`Add context`}
              />
            }
          >
            <Plus aria-hidden />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem onClick={() => pick(false)}>
              <FileText aria-hidden />
              {gt`Add files`}
            </MenuItem>
            <MenuItem onClick={() => pick(true)}>
              <Folder aria-hidden />
              {gt`Add folder`}
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>
      <button
        type="button"
        disabled={blocked}
        data-dragging={dragging && !blocked}
        className="flex min-h-10 w-full flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border px-3 py-2 text-sm text-muted-foreground transition-colors enabled:hover:bg-accent/50 disabled:opacity-60 data-[dragging=true]:border-primary data-[dragging=true]:bg-accent"
        onClick={() => pick(false)}
        onDragOver={(event) => {
          event.preventDefault();
          event.dataTransfer.dropEffect = blocked ? "none" : "copy";
          setDragging(!blocked);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setDragging(false);
          if (!blocked) void drop(event.dataTransfer);
        }}
      >
        {!canWrite
          ? gt`File write permission required`
          : reading
            ? gt`Reading files…`
            : gt`Drop files or folders here, or click to select files`}
      </button>
      {files.length > 0 && (
        <ul className="max-h-40 overflow-y-auto">
          {files.map((file) => (
            <li key={pathOf(file)} className="flex items-center gap-2 py-1 text-sm">
              <FileText aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <span dir="auto" className="min-w-0 flex-1 truncate">
                {pathOf(file)}
              </span>
              <Button
                type="button"
                variant="ghost-muted"
                size="icon-xs"
                disabled={disabled || reading}
                aria-label={gt`Remove ${{ name: pathOf(file) }}`}
                onClick={() => onChange(files.filter((item) => item !== file))}
              >
                <X aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
