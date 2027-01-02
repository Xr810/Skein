import { T, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { stackedThreadToast, toastManager } from "../ui/toast";
import type { CompanionExtrasView } from "./companionMemory.logic";
import {
  fetchCompanionBenchmarks,
  importCompanionBenchmarks,
  previewCompanionBenchmarkImport,
  type CompanionBenchmarkItem,
  type CompanionBenchmarkPreview,
  type CompanionEvalWriteResult,
} from "./companionEval.logic";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

type BenchmarksLoadState =
  | { readonly phase: "idle" }
  | { readonly phase: "loading" }
  | { readonly phase: "ready"; readonly view: CompanionExtrasView<CompanionBenchmarkItem[]> };

type BenchmarkPreviewState =
  | { readonly phase: "idle" }
  | { readonly phase: "loading" }
  | { readonly phase: "ready"; readonly view: CompanionExtrasView<CompanionBenchmarkPreview> };

function evalWriteError(
  result: Extract<CompanionEvalWriteResult, { ok: false }>,
  labels: {
    readonly unavailable: string;
    readonly session: string;
    readonly forbidden: string;
    readonly missing: string;
    readonly unconfirmed: string;
    readonly check: string;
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
    case "unconfirmed":
      return labels.unconfirmed;
    case "check":
      return labels.check;
    case "invalid":
      return labels.invalid;
    case "write":
      return labels.failed;
  }
}

export function CompanionBenchmarksSection({ extrasReady }: { readonly extrasReady: boolean }) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const [load, setLoad] = useState<BenchmarksLoadState>({ phase: "idle" });
  const [preview, setPreview] = useState<BenchmarkPreviewState>({ phase: "idle" });
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const loadGeneration = useRef(0);

  const unknown = gt({ context: "companion eval field, value not reported" })`Unknown`;
  const yes = gt({ context: "companion eval flag, affirmative" })`Yes`;
  const no = gt({ context: "companion eval flag, negative" })`No`;
  const fieldOrUnknown = (value: string | null) => value ?? unknown;
  const flagOrUnknown = (value: boolean | null) => (value === null ? unknown : value ? yes : no);

  const metricsLine = (item: CompanionBenchmarkItem) =>
    gt`Version ${{ version: fieldOrUnknown(item.version) }} · Date ${{ date: fieldOrUnknown(item.date) }} · Completion ${{ completion: flagOrUnknown(item.completion) }} · Rework ${{ rework: flagOrUnknown(item.rework) }} · Usage ${{ usage: fieldOrUnknown(item.usage) }}`;

  const readBenchmarks = () => {
    if (!extrasReady) return;
    const generation = ++loadGeneration.current;
    setLoad({ phase: "loading" });
    void fetchCompanionBenchmarks().then((view) => {
      if (loadGeneration.current !== generation) return;
      setLoad({ phase: "ready", view });
    });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Benchmarks live on a local HTTP service outside React
  useEffect(() => {
    if (!extrasReady) return;
    const generation = ++loadGeneration.current;
    void fetchCompanionBenchmarks().then((view) => {
      if (loadGeneration.current === generation) setLoad({ phase: "ready", view });
    });
    return () => {
      loadGeneration.current += 1;
    };
  }, [extrasReady]);

  const runPreview = () => {
    if (!extrasReady || busy) return;
    setBusy(true);
    setConfirmed(false);
    setPreview({ phase: "loading" });
    void previewCompanionBenchmarkImport()
      .then((view) => setPreview({ phase: "ready", view }))
      .finally(() => setBusy(false));
  };

  const applyImport = () => {
    if (!extrasReady || busy) return;
    const previewView = preview.phase === "ready" ? preview.view : null;
    const previewItems = previewView?.state === "ready" ? previewView.data.items : [];
    setBusy(true);
    void importCompanionBenchmarks({
      confirmed,
      items: previewItems.filter((item) => !item.duplicate),
    })
      .then((result) => {
        if (!result.ok) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Companion did not import these benchmarks`,
              description: evalWriteError(result, {
                unavailable: gt`Companion is unavailable.`,
                session: gt`Companion refused a write session.`,
                forbidden: gt`Companion refused the write token.`,
                missing: gt`Companion benchmark extras are unavailable.`,
                unconfirmed: gt`Confirm the benchmark import before continuing.`,
                check: gt`Companion could not complete the write check.`,
                invalid: gt`Preview the benchmark import before writing.`,
                failed: gt`Companion could not import these benchmarks.`,
              }),
            }),
          );
          return;
        }
        setConfirmed(false);
        setPreview({ phase: "idle" });
        readBenchmarks();
      })
      .finally(() => setBusy(false));
  };

  const view = load.phase === "ready" ? load.view : null;
  const extrasMissing = view?.state === "missing";
  const items = view?.state === "ready" ? view.data : [];
  const previewView = preview.phase === "ready" ? preview.view : null;
  const previewData = previewView?.state === "ready" ? previewView.data : null;
  const importable = previewData?.items.filter((item) => !item.duplicate) ?? [];

  return (
    <SettingsSection
      id="companion-benchmarks"
      title={gt({ context: "companion benchmarks section" })`Benchmarks`}
      description={gt`Inspect imported benchmarks with version and date. Missing completion, rework, and usage stay unknown. Preview an import before any write.`}
    >
      {!extrasReady ? (
        <SettingsRow
          title={gt`Benchmark extras`}
          description={gt`Companion benchmarks stay off until the local service is running. Chat still works.`}
          status={gt({ context: "companion process state" })`Unavailable`}
        />
      ) : extrasMissing ? (
        <SettingsRow
          title={gt`Benchmark extras`}
          description={gt`This Companion does not expose benchmark extras yet. Status, management, memory, instructions, and skills still work. Chat still works.`}
          status={gt({ context: "companion process state" })`Unavailable`}
        />
      ) : (
        <>
          <SettingsRow
            {...setting("companion-benchmarks")}
            description={gt`Reads do not need a write token. Duplicate records are shown once.`}
          >
            <div className="space-y-2 px-3 pb-3 sm:px-4">
              <Button
                size="sm"
                variant="outline"
                onClick={readBenchmarks}
                disabled={load.phase === "loading"}
              >
                <T>Refresh</T>
              </Button>
              {load.phase === "loading" ? (
                <p className="text-xs text-muted-foreground">
                  <T>Loading benchmarks…</T>
                </p>
              ) : null}
              {view?.state === "unavailable" || view?.state === "error" ? (
                <p className="text-xs text-muted-foreground">
                  {view.state === "error" && view.message
                    ? view.message
                    : gt`Companion benchmarks could not be read.`}
                </p>
              ) : null}
              {view?.state === "ready" && items.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  <T>No imported benchmarks were reported.</T>
                </p>
              ) : null}
              <div role="list" className="space-y-1">
                {items.map((item) => (
                  <div key={item.id} className="flex flex-col items-start gap-1 py-1">
                    <p className="text-sm wrap-anywhere">{item.name ?? item.model ?? item.id}</p>
                    <p className="text-xs text-muted-foreground">{metricsLine(item)}</p>
                    {item.taskType || item.source || item.score ? (
                      <p className="text-xs text-muted-foreground">
                        {gt`Task type ${{ taskType: fieldOrUnknown(item.taskType) }} · Source ${{ source: fieldOrUnknown(item.source) }} · Score ${{ score: fieldOrUnknown(item.score) }}`}
                      </p>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>
          </SettingsRow>

          <SettingsRow
            {...setting("companion-benchmarks-import")}
            description={gt`Preview authorized benchmark rows and skip duplicates. Writes stay off until you confirm and the write check succeeds.`}
          >
            <div className="space-y-2 px-3 pb-3 sm:px-4">
              <Button size="sm" variant="outline" onClick={runPreview} disabled={busy}>
                <T>Preview benchmark import</T>
              </Button>
              {preview.phase === "loading" ? (
                <p className="text-xs text-muted-foreground">
                  <T>Previewing benchmark import…</T>
                </p>
              ) : null}
              {previewView?.state === "missing" ? (
                <p className="text-xs text-muted-foreground">
                  <T>Companion benchmark extras are unavailable.</T>
                </p>
              ) : null}
              {previewView?.state === "unavailable" || previewView?.state === "error" ? (
                <p className="text-xs text-muted-foreground">
                  {previewView.state === "error" && previewView.message
                    ? previewView.message
                    : gt`Companion could not preview this benchmark import.`}
                </p>
              ) : null}
              {previewData ? (
                <div className="space-y-1">
                  {previewData.summary ? (
                    <p className="text-xs text-muted-foreground">{previewData.summary}</p>
                  ) : null}
                  {previewData.items.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      <T>No benchmark rows were offered for import.</T>
                    </p>
                  ) : (
                    previewData.items.map((item) => (
                      <p key={item.id} className="text-xs text-muted-foreground">
                        {item.name ?? item.model ?? item.id}
                        {item.duplicate ? ` · ${gt`Already imported`}` : ""}
                        {` · ${metricsLine(item)}`}
                      </p>
                    ))
                  )}
                </div>
              ) : null}
              <label className="flex items-start gap-2 text-sm">
                <Checkbox
                  checked={confirmed}
                  onCheckedChange={(value) => setConfirmed(value === true)}
                />
                <span>
                  <T>I reviewed the preview and want Companion to import these benchmarks.</T>
                </span>
              </label>
              <Button
                size="sm"
                onClick={applyImport}
                disabled={busy || !confirmed || previewData === null}
              >
                <T>Import benchmarks</T>
              </Button>
              {previewData && previewData.items.length > 0 && importable.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  <T>Every previewed row is already imported.</T>
                </p>
              ) : null}
            </div>
          </SettingsRow>
        </>
      )}
    </SettingsSection>
  );
}
