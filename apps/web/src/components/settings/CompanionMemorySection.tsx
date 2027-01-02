import { T, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { textDirection } from "../../textDirection";
import { useProjects } from "../../state/entities";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  COMPANION_MEMORY_KINDS,
  COMPANION_MEMORY_SHARES,
  deleteCompanionMemory,
  fetchCompanionMemoryItem,
  fetchCompanionMemorySearch,
  importCompanionMemory,
  previewCompanionMemoryImport,
  undoCompanionMemoryImport,
  writeCompanionMemory,
  type CompanionExtrasView,
  type CompanionMemoryImportCandidate,
  type CompanionMemoryItem,
  type CompanionMemoryKind,
  type CompanionMemoryShare,
  type CompanionMemoryWriteResult,
} from "./companionMemory.logic";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

type MemorySearchState =
  | { readonly phase: "idle" }
  | { readonly phase: "loading" }
  | { readonly phase: "ready"; readonly view: CompanionExtrasView<CompanionMemoryItem[]> };

type MemoryItemState =
  | { readonly phase: "idle" }
  | { readonly phase: "loading" }
  | { readonly phase: "ready"; readonly view: CompanionExtrasView<CompanionMemoryItem> };

type ImportPreviewState =
  | { readonly phase: "idle" }
  | { readonly phase: "loading" }
  | {
      readonly phase: "ready";
      readonly view: CompanionExtrasView<CompanionMemoryImportCandidate[]>;
    };

function writeErrorMessage(
  result: Extract<CompanionMemoryWriteResult, { ok: false }>,
  labels: {
    readonly unavailable: string;
    readonly session: string;
    readonly forbidden: string;
    readonly missing: string;
    readonly invalid: string;
    readonly failed: string;
  },
): string {
  if (result.message) return result.message;
  switch (result.code) {
    case "unavailable":
      return labels.unavailable;
    case "session":
      return labels.session;
    case "forbidden":
      return labels.forbidden;
    case "missing":
      return labels.missing;
    case "invalid":
      return labels.invalid;
    case "write":
      return labels.failed;
  }
}

export function CompanionMemorySection({ extrasReady }: { readonly extrasReady: boolean }) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const projects = useProjects();
  const defaultProject = projects.find((project) => project.archivedAt == null) ?? projects[0];
  const [project, setProject] = useState(defaultProject?.id ?? "");
  const [cwd, setCwd] = useState(defaultProject?.workspaceRoot ?? "");
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<CompanionMemoryKind | "">("");
  const [search, setSearch] = useState<MemorySearchState>({ phase: "idle" });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<MemoryItemState>({ phase: "idle" });
  const [draftKind, setDraftKind] = useState<CompanionMemoryKind>("decision");
  const [draftShare, setDraftShare] = useState<CompanionMemoryShare>("project");
  const [draftText, setDraftText] = useState("");
  const [editingId, setEditingId] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<ImportPreviewState>({ phase: "idle" });
  const [selectedImportIds, setSelectedImportIds] = useState<readonly string[]>([]);
  const searchGeneration = useRef(0);
  const detailGeneration = useRef(0);

  const kindLabel = (value: CompanionMemoryKind | null) => {
    if (value === "preference") return gt`Global preference`;
    if (value === "decision") return gt`Project decision`;
    if (value === "summary") return gt`Stage summary`;
    return gt`Unknown kind`;
  };
  const shareLabel = (value: CompanionMemoryShare) => {
    if (value === "private")
      return gt({ context: "companion memory share, this project only" })`Private`;
    if (value === "global") return gt({ context: "companion memory share, every project" })`Global`;
    return gt({ context: "companion memory share, this project" })`Project`;
  };

  const runSearch = () => {
    if (!extrasReady) return;
    if (!project.trim() && !cwd.trim()) return;
    const generation = ++searchGeneration.current;
    setSearch({ phase: "loading" });
    void fetchCompanionMemorySearch({ q: query, project, cwd, kind }).then((view) => {
      if (searchGeneration.current !== generation) return;
      setSearch({ phase: "ready", view });
    });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Companion memory lives on a local HTTP service outside React
  useEffect(() => {
    if (!extrasReady) return;
    if (!project.trim() && !cwd.trim()) return;
    const generation = ++searchGeneration.current;
    void fetchCompanionMemorySearch({ q: query, project, cwd, kind }).then((view) => {
      if (searchGeneration.current === generation) setSearch({ phase: "ready", view });
    });
    return () => {
      searchGeneration.current += 1;
    };
  }, [cwd, extrasReady, kind, project, query]);

  const openItem = (id: string) => {
    setSelectedId(id);
    const generation = ++detailGeneration.current;
    setDetail({ phase: "loading" });
    void fetchCompanionMemoryItem(id).then((view) => {
      if (detailGeneration.current !== generation) return;
      setDetail({ phase: "ready", view });
      if (view.state === "ready") {
        setEditingId(view.data.id);
        setDraftText(view.data.text);
        if (view.data.kind) setDraftKind(view.data.kind);
        if (view.data.share) setDraftShare(view.data.share);
      }
    });
  };

  const failWrite = (result: Extract<CompanionMemoryWriteResult, { ok: false }>) => {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`Companion refused the memory write`,
        description: writeErrorMessage(result, {
          unavailable: gt`Companion is unavailable.`,
          session: gt`Companion refused a write session.`,
          forbidden: gt`Companion refused the write token.`,
          missing: gt`Companion memory extras are unavailable.`,
          invalid: gt`Enter memory text before saving.`,
          failed: gt`Companion could not save this memory.`,
        }),
      }),
    );
  };

  const saveMemory = () => {
    if (!extrasReady || busy) return;
    setBusy(true);
    void writeCompanionMemory({
      kind: draftKind,
      text: draftText,
      project,
      cwd,
      share: draftShare,
      ...(editingId ? { id: editingId } : {}),
    })
      .then((result) => {
        if (!result.ok) {
          failWrite(result);
          return;
        }
        setDraftText("");
        setEditingId(undefined);
        runSearch();
      })
      .finally(() => setBusy(false));
  };

  const removeMemory = (id: string) => {
    if (!extrasReady || busy) return;
    setBusy(true);
    void deleteCompanionMemory(id)
      .then((result) => {
        if (!result.ok) {
          failWrite(result);
          return;
        }
        if (selectedId === id) {
          setSelectedId(null);
          setDetail({ phase: "idle" });
          setEditingId(undefined);
        }
        runSearch();
      })
      .finally(() => setBusy(false));
  };

  const loadImportPreview = () => {
    if (!extrasReady || busy) return;
    setBusy(true);
    setPreview({ phase: "loading" });
    void previewCompanionMemoryImport({ project, cwd })
      .then((view) => {
        setPreview({ phase: "ready", view });
        if (view.state === "ready") {
          setSelectedImportIds(view.data.filter((item) => !item.duplicate).map((item) => item.id));
        }
      })
      .finally(() => setBusy(false));
  };

  const confirmImport = () => {
    if (!extrasReady || busy || selectedImportIds.length === 0) return;
    setBusy(true);
    void importCompanionMemory({ project, cwd, ids: selectedImportIds })
      .then((result) => {
        if (!result.ok) {
          failWrite(result);
          return;
        }
        setPreview({ phase: "idle" });
        setSelectedImportIds([]);
        runSearch();
      })
      .finally(() => setBusy(false));
  };

  const undoImport = () => {
    if (!extrasReady || busy) return;
    setBusy(true);
    void undoCompanionMemoryImport()
      .then((result) => {
        if (!result.ok) {
          failWrite(result);
          return;
        }
        runSearch();
      })
      .finally(() => setBusy(false));
  };

  const scoped = Boolean(project.trim() || cwd.trim());
  const searchView = !scoped
    ? ({ state: "ready", data: [] } as const)
    : search.phase === "ready"
      ? search.view
      : null;
  const extrasMissing = searchView?.state === "missing";
  const items = searchView?.state === "ready" ? searchView.data : [];
  const detailItem =
    detail.phase === "ready" && detail.view.state === "ready" ? detail.view.data : null;
  const previewItems =
    preview.phase === "ready" && preview.view.state === "ready" ? preview.view.data : [];

  return (
    <SettingsSection
      id="companion-memory"
      title={gt({ context: "companion shared memory section" })`Memory`}
      description={gt`Search shared Companion memory, inspect its source, and import older local notes after a preview. Writes need a local session token.`}
    >
      {!extrasReady ? (
        <SettingsRow
          title={gt`Memory extras`}
          description={gt`Companion memory stays off until the local service is running. Chat still works.`}
          status={gt({ context: "companion process state" })`Unavailable`}
        />
      ) : extrasMissing ? (
        <SettingsRow
          title={gt`Memory extras`}
          description={gt`This Companion does not expose memory extras yet. Status and management still work. Chat still works.`}
          status={gt({ context: "companion process state" })`Unavailable`}
        />
      ) : (
        <>
          <SettingsRow
            {...setting("companion-memory-search")}
            description={gt`Search by text, project, working directory, and kind. Reads do not need a write token.`}
          >
            <div className="space-y-2 px-3 pb-3 sm:px-4">
              <div className="grid gap-2 @min-[32rem]/settings-row:grid-cols-2">
                <Input
                  size="sm"
                  value={project}
                  onChange={(event) => setProject(event.target.value)}
                  placeholder={gt`Project`}
                  aria-label={gt`Project`}
                />
                <Input
                  size="sm"
                  font="mono"
                  value={cwd}
                  onChange={(event) => setCwd(event.target.value)}
                  placeholder={gt`Working directory`}
                  aria-label={gt`Working directory`}
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  size="sm"
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={gt`Search memory`}
                  aria-label={gt`Search memory`}
                  className="min-w-40 flex-1"
                />
                <Select
                  value={kind || "all"}
                  onValueChange={(value) =>
                    setKind(value === "all" || value == null ? "" : (value as CompanionMemoryKind))
                  }
                >
                  <SelectTrigger size="sm" aria-label={gt`Memory kind`} className="max-w-48">
                    <SelectValue>{kind ? kindLabel(kind) : gt`All kinds`}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    <SelectItem value="all">
                      <T>All kinds</T>
                    </SelectItem>
                    {COMPANION_MEMORY_KINDS.map((value) => (
                      <SelectItem key={value} value={value}>
                        {kindLabel(value)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={runSearch}
                  disabled={search.phase === "loading"}
                >
                  <T>Search</T>
                </Button>
              </div>
              {search.phase === "loading" ? (
                <p className="text-xs text-muted-foreground">
                  <T>Searching memory…</T>
                </p>
              ) : null}
              {searchView?.state === "unavailable" || searchView?.state === "error" ? (
                <p className="text-xs text-muted-foreground">
                  {searchView.state === "error" && searchView.message
                    ? searchView.message
                    : gt`Companion memory could not be read.`}
                </p>
              ) : null}
              {searchView?.state === "ready" && items.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  <T>No shared memory matched this search.</T>
                </p>
              ) : null}
              <div role="list" className="space-y-1">
                {items.map((item) => (
                  <div key={item.id} className="flex flex-col items-start gap-1 py-1">
                    <p className="text-xs text-muted-foreground">
                      {kindLabel(item.kind)}
                      {item.source ? ` · ${item.source}` : ""}
                    </p>
                    <p
                      dir={textDirection(item.text)}
                      className="line-clamp-2 text-sm wrap-anywhere"
                    >
                      {item.text}
                    </p>
                    <Button size="xs" variant="ghost" onClick={() => openItem(item.id)}>
                      <T>Show source</T>
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          </SettingsRow>

          {selectedId ? (
            <SettingsRow
              title={gt`Memory source`}
              description={gt`The stored record and where Companion says it came from.`}
            >
              <div className="space-y-2 px-3 pb-3 text-sm sm:px-4">
                {detail.phase === "loading" ? (
                  <p className="text-xs text-muted-foreground">
                    <T>Loading memory…</T>
                  </p>
                ) : null}
                {detail.phase === "ready" && detail.view.state !== "ready" ? (
                  <p className="text-xs text-muted-foreground">
                    <T>This memory item could not be loaded.</T>
                  </p>
                ) : null}
                {detailItem ? (
                  <>
                    <p
                      dir={textDirection(detailItem.text)}
                      className="select-text whitespace-pre-wrap wrap-anywhere"
                    >
                      {detailItem.text}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {gt({ context: "companion memory provenance" })`Source`}:{" "}
                      {detailItem.source ?? gt`Unknown source`}
                    </p>
                    {detailItem.cwd ? (
                      <p dir="ltr" className="select-text font-mono text-xs wrap-anywhere">
                        {detailItem.cwd}
                      </p>
                    ) : null}
                    <Button
                      size="sm"
                      variant="destructive-outline"
                      onClick={() => removeMemory(detailItem.id)}
                      disabled={busy}
                    >
                      <T>Delete memory</T>
                    </Button>
                  </>
                ) : null}
              </div>
            </SettingsRow>
          ) : null}

          <SettingsRow
            {...setting("companion-memory-write")}
            description={gt`Save or update a shared memory. Companion asks for a session token first.`}
          >
            <div className="space-y-2 px-3 pb-3 sm:px-4">
              <div className="flex flex-wrap gap-2">
                <Select
                  value={draftKind}
                  onValueChange={(value) => {
                    if (value) setDraftKind(value as CompanionMemoryKind);
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt`Memory kind`} className="max-w-48">
                    <SelectValue>{kindLabel(draftKind)}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    {COMPANION_MEMORY_KINDS.map((value) => (
                      <SelectItem key={value} value={value}>
                        {kindLabel(value)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                <Select
                  value={draftShare}
                  onValueChange={(value) => {
                    if (value) setDraftShare(value as CompanionMemoryShare);
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt`Share scope`} className="max-w-40">
                    <SelectValue>{shareLabel(draftShare)}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    {COMPANION_MEMORY_SHARES.map((value) => (
                      <SelectItem key={value} value={value}>
                        {shareLabel(value)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
              <Textarea
                size="sm"
                value={draftText}
                onChange={(event) => setDraftText(event.target.value)}
                aria-label={gt`Memory text`}
                placeholder={gt`Memory text`}
              />
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  onClick={saveMemory}
                  disabled={busy || draftText.trim().length === 0}
                >
                  {editingId ? <T>Update memory</T> : <T>Save memory</T>}
                </Button>
                {editingId ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setEditingId(undefined);
                      setDraftText("");
                    }}
                  >
                    <T>Cancel</T>
                  </Button>
                ) : null}
              </div>
            </div>
          </SettingsRow>

          <SettingsRow
            {...setting("companion-memory-import")}
            description={gt`Preview older local notes, skip duplicates, then import the selected items. Original notes stay in place.`}
          >
            <div className="space-y-2 px-3 pb-3 sm:px-4">
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={loadImportPreview} disabled={busy}>
                  <T>Preview import</T>
                </Button>
                <Button
                  size="sm"
                  onClick={confirmImport}
                  disabled={busy || selectedImportIds.length === 0}
                >
                  <T>Import selected</T>
                </Button>
                <Button size="sm" variant="outline" onClick={undoImport} disabled={busy}>
                  <T>Undo import</T>
                </Button>
              </div>
              {preview.phase === "ready" && preview.view.state === "missing" ? (
                <p className="text-xs text-muted-foreground">
                  <T>Companion memory extras are unavailable.</T>
                </p>
              ) : null}
              {previewItems.map((item) => {
                const checked = selectedImportIds.includes(item.id);
                return (
                  <label key={item.id} className="flex items-start gap-2 text-sm">
                    <Checkbox
                      checked={checked}
                      disabled={item.duplicate}
                      onCheckedChange={(value) => {
                        setSelectedImportIds((current) =>
                          value === true
                            ? [...current, item.id]
                            : current.filter((id) => id !== item.id),
                        );
                      }}
                    />
                    <span className="min-w-0">
                      <span className="block text-xs text-muted-foreground">
                        {kindLabel(item.kind)}
                        {item.source ? ` · ${item.source}` : ""}
                        {item.duplicate ? ` · ${gt`Already imported`}` : ""}
                      </span>
                      <span dir={textDirection(item.text)} className="wrap-anywhere">
                        {item.text}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
          </SettingsRow>
        </>
      )}
    </SettingsSection>
  );
}
