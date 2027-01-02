import { T, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { useProjects } from "../../state/entities";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  fetchCompanionInstructions,
  previewCompanionInstructions,
  writeCompanionInstructions,
  type CompanionExtrasView,
  type CompanionInstructionWriteResult,
  type CompanionInstructionsView,
} from "./companionMemory.logic";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

type InstructionsLoadState =
  | { readonly phase: "idle" }
  | { readonly phase: "loading" }
  | { readonly phase: "ready"; readonly view: CompanionExtrasView<CompanionInstructionsView> };

function instructionWriteError(
  result: Extract<CompanionInstructionWriteResult, { ok: false }>,
  labels: {
    readonly unavailable: string;
    readonly session: string;
    readonly forbidden: string;
    readonly missing: string;
    readonly unconfirmed: string;
    readonly check: string;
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
    case "unconfirmed":
      return labels.unconfirmed;
    case "check":
      return labels.check;
    case "write":
      return labels.failed;
  }
}

export function CompanionInstructionsSection({ extrasReady }: { readonly extrasReady: boolean }) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const projects = useProjects();
  const defaultProject = projects.find((project) => project.archivedAt == null) ?? projects[0];
  const [cwd, setCwd] = useState(defaultProject?.workspaceRoot ?? "");
  const [load, setLoad] = useState<InstructionsLoadState>({ phase: "idle" });
  const [preview, setPreview] = useState<InstructionsLoadState>({ phase: "idle" });
  const [selectedPath, setSelectedPath] = useState("");
  const [draft, setDraft] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const loadGeneration = useRef(0);

  const readInstructions = () => {
    if (!extrasReady) return;
    const generation = ++loadGeneration.current;
    setLoad({ phase: "loading" });
    void fetchCompanionInstructions(cwd).then((view) => {
      if (loadGeneration.current !== generation) return;
      setLoad({ phase: "ready", view });
      if (view.state === "ready") {
        const next =
          view.data.sources.find((source) => source.path === selectedPath) ?? view.data.sources[0];
        setSelectedPath(next?.path ?? "");
        setDraft(next?.text ?? "");
      }
    });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Instruction sources live on a local HTTP service outside React
  useEffect(() => {
    if (!extrasReady) return;
    const generation = ++loadGeneration.current;
    void fetchCompanionInstructions(cwd).then((view) => {
      if (loadGeneration.current !== generation) return;
      setLoad({ phase: "ready", view });
      if (view.state === "ready") {
        const next = view.data.sources[0];
        setSelectedPath(next?.path ?? "");
        setDraft(next?.text ?? "");
      }
    });
    return () => {
      loadGeneration.current += 1;
    };
  }, [cwd, extrasReady]);

  const runPreview = () => {
    if (!extrasReady || busy) return;
    setBusy(true);
    setPreview({ phase: "loading" });
    setConfirmed(false);
    void previewCompanionInstructions(
      cwd,
      undefined,
      undefined,
      selectedPath ? { path: selectedPath, content: draft } : undefined,
    )
      .then((view) => setPreview({ phase: "ready", view }))
      .finally(() => setBusy(false));
  };

  const writeFiles = () => {
    if (!extrasReady || busy) return;
    setBusy(true);
    void writeCompanionInstructions({ cwd, path: selectedPath, content: draft, confirmed })
      .then((result) => {
        if (!result.ok) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Companion did not write instruction files`,
              description: instructionWriteError(result, {
                unavailable: gt`Companion is unavailable.`,
                session: gt`Companion refused a write session.`,
                forbidden: gt`Companion refused the write token.`,
                missing: gt`Companion instruction extras are unavailable.`,
                unconfirmed: gt`Confirm the instruction write before continuing.`,
                check: gt`Companion could not complete the write check.`,
                failed: gt`Companion could not write the instruction files.`,
              }),
            }),
          );
          return;
        }
        setConfirmed(false);
        readInstructions();
      })
      .finally(() => setBusy(false));
  };

  const view = load.phase === "ready" ? load.view : null;
  const extrasMissing = view?.state === "missing";
  const inventory = view?.state === "ready" ? view.data : null;
  const previewView = preview.phase === "ready" ? preview.view : null;
  const previewData = previewView?.state === "ready" ? previewView.data : null;

  return (
    <SettingsSection
      id="companion-instructions"
      title={gt`Instructions`}
      description={gt`List AGENTS.md and CLAUDE.md sources for a working directory, then preview conflicts before any write.`}
    >
      {!extrasReady ? (
        <SettingsRow
          title={gt`Instruction extras`}
          description={gt`Companion instructions stay off until the local service is running. Chat still works.`}
          status={gt({ context: "companion process state" })`Unavailable`}
        />
      ) : extrasMissing ? (
        <SettingsRow
          title={gt`Instruction extras`}
          description={gt`This Companion does not expose instruction extras yet. Status and management still work. Chat still works.`}
          status={gt({ context: "companion process state" })`Unavailable`}
        />
      ) : (
        <>
          <SettingsRow
            {...setting("companion-instructions")}
            description={gt`Reads do not need a write token. File writes stay off until you confirm and the write check succeeds.`}
          >
            <div className="space-y-2 px-3 pb-3 sm:px-4">
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  size="sm"
                  font="mono"
                  value={cwd}
                  onChange={(event) => setCwd(event.target.value)}
                  placeholder={gt`Working directory`}
                  aria-label={gt`Working directory`}
                  className="min-w-40 flex-1"
                />
                <Button
                  size="sm"
                  variant="outline"
                  onClick={readInstructions}
                  disabled={load.phase === "loading"}
                >
                  <T>Refresh</T>
                </Button>
                <Button size="sm" variant="outline" onClick={runPreview} disabled={busy}>
                  <T>Preview diff</T>
                </Button>
              </div>
              {load.phase === "loading" ? (
                <p className="text-xs text-muted-foreground">
                  <T>Loading instructions…</T>
                </p>
              ) : null}
              {view?.state === "unavailable" || view?.state === "error" ? (
                <p className="text-xs text-muted-foreground">
                  {view.state === "error" && view.message
                    ? view.message
                    : gt`Companion instructions could not be read.`}
                </p>
              ) : null}
              {inventory ? (
                <div className="space-y-2">
                  {inventory.sources.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      <T>No AGENTS.md or CLAUDE.md sources were found.</T>
                    </p>
                  ) : (
                    inventory.sources.map((source) => (
                      <div key={source.path} className="space-y-1">
                        <p className="text-xs text-muted-foreground">
                          {source.name}
                          {source.exists ? "" : ` · ${gt`Missing`}`}
                        </p>
                        <p dir="ltr" className="select-text font-mono text-xs wrap-anywhere">
                          {source.path}
                        </p>
                        {source.text ? (
                          <pre className="max-h-40 overflow-auto whitespace-pre-wrap wrap-anywhere text-xs">
                            {source.text}
                          </pre>
                        ) : null}
                      </div>
                    ))
                  )}
                  {inventory.conflicts.length > 0 ? (
                    <div className="space-y-1">
                      <p className="text-xs font-medium">
                        <T>Conflicts</T>
                      </p>
                      {inventory.conflicts.map((conflict) => (
                        <p key={conflict.id} className="text-xs text-muted-foreground">
                          {conflict.summary}
                          {conflict.paths.length > 0 ? ` · ${conflict.paths.join(" · ")}` : ""}
                        </p>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      <T>No instruction conflicts were reported.</T>
                    </p>
                  )}
                </div>
              ) : null}
            </div>
          </SettingsRow>

          <SettingsRow
            {...setting("companion-instructions-preview")}
            description={gt`Review the proposed instruction diff. This page does not write files until you confirm.`}
          >
            <div className="space-y-2 px-3 pb-3 sm:px-4">
              {preview.phase === "loading" ? (
                <p className="text-xs text-muted-foreground">
                  <T>Previewing instruction diff…</T>
                </p>
              ) : null}
              {previewView?.state === "missing" ? (
                <p className="text-xs text-muted-foreground">
                  <T>Companion instruction extras are unavailable.</T>
                </p>
              ) : null}
              {inventory && inventory.sources.length > 0 ? (
                <div className="space-y-2">
                  <Select
                    value={selectedPath}
                    onValueChange={(value) => {
                      if (!value) return;
                      setSelectedPath(value);
                      const source = inventory.sources.find((item) => item.path === value);
                      setDraft(source?.text ?? "");
                      setConfirmed(false);
                    }}
                  >
                    <SelectTrigger
                      size="sm"
                      aria-label={gt`Instruction file`}
                      className="max-w-full"
                    >
                      <SelectValue>{selectedPath || gt`Instruction file`}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup align="start" alignItemWithTrigger={false}>
                      {inventory.sources.map((source) => (
                        <SelectItem key={source.path} value={source.path}>
                          {source.path}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                  <Textarea
                    size="sm"
                    value={draft}
                    onChange={(event) => {
                      setDraft(event.target.value);
                      setConfirmed(false);
                    }}
                    aria-label={gt`Proposed instruction content`}
                    placeholder={gt`Proposed instruction content`}
                  />
                </div>
              ) : null}
              {previewData?.diff ? (
                <pre className="max-h-56 overflow-auto whitespace-pre-wrap wrap-anywhere rounded-lg bg-muted/40 p-2 font-mono text-xs">
                  {previewData.diff}
                </pre>
              ) : preview.phase === "ready" && previewView?.state === "ready" ? (
                <p className="text-xs text-muted-foreground">
                  <T>The preview did not include a diff.</T>
                </p>
              ) : null}
              {previewData?.conflicts.map((conflict) => (
                <p key={conflict.id} className="text-xs text-muted-foreground">
                  {conflict.summary}
                </p>
              ))}
              <label className="flex items-start gap-2 text-sm">
                <Checkbox
                  checked={confirmed}
                  onCheckedChange={(value) => setConfirmed(value === true)}
                />
                <span>
                  <T>I reviewed the diff and want Companion to write these instruction files.</T>
                </span>
              </label>
              <Button
                size="sm"
                onClick={writeFiles}
                disabled={busy || !confirmed || previewData === null || selectedPath.length === 0}
              >
                <T>Write instruction files</T>
              </Button>
            </div>
          </SettingsRow>
        </>
      )}
    </SettingsSection>
  );
}
