import { T, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { isElectron } from "~/env";
import { useProjects } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentScope } from "~/state/session";

import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { stackedThreadToast, toastManager } from "../ui/toast";
import type { CompanionExtrasView } from "./companionMemory.logic";
import {
  correctCompanionFeedback,
  fetchCompanionFeedback,
  fetchFeedbackCollection,
  saveFeedbackCollection,
  type FeedbackCollection,
  type CompanionEvalWriteResult,
  type CompanionFeedbackItem,
} from "./companionEval.logic";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

type FeedbackLoadState =
  | { readonly phase: "idle" }
  | { readonly phase: "loading" }
  | { readonly phase: "ready"; readonly view: CompanionExtrasView<CompanionFeedbackItem[]> };

type FlagDraft = "unknown" | "yes" | "no";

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

function flagDraft(value: boolean | null): FlagDraft {
  if (value === true) return "yes";
  if (value === false) return "no";
  return "unknown";
}

function flagValue(value: FlagDraft): boolean | null {
  if (value === "yes") return true;
  if (value === "no") return false;
  return null;
}

function CollectionControls() {
  const gt = useGT();
  const env = usePrimaryEnvironmentId();
  const projects = useProjects().filter(
    (p) => p.environmentId === env && !p.archivedAt && !p.isScratch,
  );
  const [id, setId] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [policy, setPolicy] = useState<FeedbackCollection | null>(null);
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  const selected = projects.find((p) => p.id === id);
  const active = policy?.enabled ? policy.projectId : null;
  const activeName = projects.find((p) => p.id === active)?.title ?? active;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read the Companion grant for the current primary environment.
  useEffect(() => {
    let live = true;
    void fetchFeedbackCollection().then((value) => {
      if (live) {
        setPolicy(value);
        setBusy(false);
      }
    });
    return () => {
      live = false;
    };
  }, []);

  async function update(action: "enable" | "disable" | "refresh") {
    if (busy || (action === "enable" && (!selected || !confirmed))) return;
    setBusy(true);
    setConfirmed(false);
    const result =
      action === "refresh"
        ? null
        : await saveFeedbackCollection(
            action === "disable" ? { enabled: false } : { enabled: true, projectId: id, confirmed },
          );
    const actual = await fetchFeedbackCollection();
    setPolicy(actual);
    setFailed(
      result !== null &&
        (!result.ok ||
          !actual ||
          (action === "disable" ? actual.enabled : !actual.enabled || actual.projectId !== id)),
    );
    setId("");
    setBusy(false);
  }

  return (
    <SettingsRow
      title={gt`Collect local Worker results`}
      description={gt`Companion collects metadata only for Workers started after you enable collection for one project. It saves IDs, model, timing, token counts and completion. It excludes prompts and replies. You decide whether to accept the work.`}
    >
      <div className="space-y-2 px-3 pb-3 sm:px-4">
        <div className="flex flex-wrap items-center gap-2">
          <span role="status" className="text-sm wrap-anywhere">
            {busy
              ? gt`Checking…`
              : !policy
                ? gt`Collection status unavailable`
                : policy.enabled
                  ? gt`On for ${{ project: activeName ?? policy.projectId }} since ${{ date: new Date(policy.since).toLocaleString() }}`
                  : gt`Off`}
          </span>
          {policy?.enabled && (
            <Button size="sm" disabled={busy} onClick={() => void update("disable")}>
              <T>Stop collecting</T>
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void update("refresh")}
          >
            <T>Refresh status</T>
          </Button>
        </div>
        {failed && (
          <p role="alert" className="text-sm">
            <T>Could not verify the change. Check the current status.</T>
          </p>
        )}
        {policy?.enabled === false && (
          <>
            <Select
              value={id || null}
              disabled={busy}
              onValueChange={(value) => {
                setId(value ?? "");
                setConfirmed(false);
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`Project for feedback collection`}>
                <span className="truncate">{selected?.title ?? gt`Choose a project`}</span>
              </SelectTrigger>
              <SelectPopup>
                {projects.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.title} · {p.workspaceRoot}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            {selected && (
              <label className="flex items-start gap-2 text-sm wrap-anywhere">
                <Checkbox
                  checked={confirmed}
                  disabled={busy}
                  onCheckedChange={(v) => setConfirmed(v === true)}
                />
                {gt`Allow local metadata collection for ${{ project: selected.title }} (${{ path: selected.workspaceRoot }}).`}
              </label>
            )}
            <Button
              size="sm"
              disabled={busy || !selected || !confirmed}
              onClick={() => void update("enable")}
            >
              <T>Start collecting</T>
            </Button>
          </>
        )}
      </div>
    </SettingsRow>
  );
}

export function CompanionFeedbackSection({ extrasReady }: { readonly extrasReady: boolean }) {
  const gt = useGT();
  const env = usePrimaryEnvironmentId();
  const canManage = useEnvironmentScope(env, AuthSettingsWriteScope);
  const setting = useSearchableSetting();
  const [task, setTask] = useState("");
  const [load, setLoad] = useState<FeedbackLoadState>({ phase: "idle" });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [completion, setCompletion] = useState<FlagDraft>("unknown");
  const [accepted, setAccepted] = useState<FlagDraft>("unknown");
  const [rework, setRework] = useState<FlagDraft>("unknown");
  const [usage, setUsage] = useState("");
  const [comment, setComment] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const loadGeneration = useRef(0);

  const unknown = gt({ context: "companion eval field, value not reported" })`Unknown`;
  const yes = gt({ context: "companion eval flag, affirmative" })`Yes`;
  const no = gt({ context: "companion eval flag, negative" })`No`;
  const fieldOrUnknown = (value: string | null) => value ?? unknown;
  const flagOrUnknown = (value: boolean | null) => (value === null ? unknown : value ? yes : no);
  const flagLabel = (value: FlagDraft) => {
    if (value === "yes") return yes;
    if (value === "no") return no;
    return unknown;
  };

  const metricsLine = (item: CompanionFeedbackItem) =>
    gt`Version ${{ version: fieldOrUnknown(item.version) }} · Date ${{ date: fieldOrUnknown(item.date) }} · Completion ${{ completion: flagOrUnknown(item.completion) }} · Accepted ${{ accepted: flagOrUnknown(item.accepted) }} · Rework ${{ rework: flagOrUnknown(item.rework) }} · Usage ${{ usage: fieldOrUnknown(item.usage) }}`;

  const readFeedback = () => {
    if (!extrasReady) return;
    const generation = ++loadGeneration.current;
    setLoad({ phase: "loading" });
    void fetchCompanionFeedback(task).then((view) => {
      if (loadGeneration.current !== generation) return;
      setLoad({ phase: "ready", view });
    });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Feedback lives on a local HTTP service outside React
  useEffect(() => {
    if (!extrasReady) return;
    const generation = ++loadGeneration.current;
    void fetchCompanionFeedback(task).then((view) => {
      if (loadGeneration.current === generation) setLoad({ phase: "ready", view });
    });
    return () => {
      loadGeneration.current += 1;
    };
  }, [extrasReady, task]);

  const openItem = (item: CompanionFeedbackItem) => {
    setSelectedId(item.id);
    setCompletion(flagDraft(item.completion));
    setAccepted(flagDraft(item.accepted));
    setRework(flagDraft(item.rework));
    setUsage(item.usage ?? "");
    setComment(item.comment ?? "");
    setConfirmed(false);
  };

  const applyCorrection = () => {
    if (!extrasReady || busy || selectedId === null) return;
    setBusy(true);
    void correctCompanionFeedback({
      id: selectedId,
      confirmed,
      completion: flagValue(completion),
      accepted: flagValue(accepted),
      rework: flagValue(rework),
      usage: usage.trim() ? usage.trim() : null,
      comment: comment.trim() ? comment.trim() : null,
    })
      .then((result) => {
        if (!result.ok) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Companion did not correct this feedback`,
              description: evalWriteError(result, {
                unavailable: gt`Companion is unavailable.`,
                session: gt`Companion refused a write session.`,
                forbidden: gt`Companion refused the write token.`,
                missing: gt`Companion feedback extras are unavailable.`,
                unconfirmed: gt`Confirm the feedback correction before continuing.`,
                check: gt`Companion could not complete the write check.`,
                invalid: gt`Choose a feedback record before correcting it.`,
                failed: gt`Companion could not correct this feedback.`,
              }),
            }),
          );
          return;
        }
        setConfirmed(false);
        readFeedback();
      })
      .finally(() => setBusy(false));
  };

  const view = load.phase === "ready" ? load.view : null;
  const extrasMissing = view?.state === "missing";
  const items = view?.state === "ready" ? view.data : [];
  const selected = items.find((item) => item.id === selectedId) ?? null;

  return (
    <SettingsSection
      id="companion-feedback"
      title={gt({ context: "companion feedback section" })`Feedback`}
      description={gt`Inspect completion, rework, and usage collected by task. Missing values stay unknown. Manual correction needs confirmation and a write token.`}
    >
      {!extrasReady ? (
        <SettingsRow
          title={gt`Feedback extras`}
          description={gt`Companion feedback stays off until the local service is running. Chat still works.`}
          status={gt({ context: "companion process state" })`Unavailable`}
        />
      ) : extrasMissing ? (
        <SettingsRow
          title={gt`Feedback extras`}
          description={gt`This Companion does not expose feedback extras yet. Status, management, memory, instructions, skills, and benchmarks still work. Chat still works.`}
          status={gt({ context: "companion process state" })`Unavailable`}
        />
      ) : (
        <>
          {canManage && (isElectron || import.meta.env.DEV) && <CollectionControls key={env} />}
          <SettingsRow
            {...setting("companion-feedback")}
            description={gt`Reads do not need a write token. Filter by task when you know the task id.`}
          >
            <div className="space-y-2 px-3 pb-3 sm:px-4">
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  size="sm"
                  value={task}
                  onChange={(event) => setTask(event.target.value)}
                  placeholder={gt`Task`}
                  aria-label={gt`Task`}
                  className="min-w-40 flex-1"
                />
                <Button
                  size="sm"
                  variant="outline"
                  onClick={readFeedback}
                  disabled={load.phase === "loading"}
                >
                  <T>Refresh</T>
                </Button>
              </div>
              {load.phase === "loading" ? (
                <p className="text-xs text-muted-foreground">
                  <T>Loading feedback…</T>
                </p>
              ) : null}
              {view?.state === "unavailable" || view?.state === "error" ? (
                <p className="text-xs text-muted-foreground">
                  {view.state === "error" && view.message
                    ? view.message
                    : gt`Companion feedback could not be read.`}
                </p>
              ) : null}
              {view?.state === "ready" && items.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  <T>No task feedback was reported.</T>
                </p>
              ) : null}
              <div role="list" className="space-y-1">
                {items.map((item) => (
                  <div key={item.id} className="flex flex-col items-start gap-1 py-1">
                    <p className="text-sm wrap-anywhere">{item.task ?? item.id}</p>
                    <p className="text-xs text-muted-foreground">{metricsLine(item)}</p>
                    {item.comment ? (
                      <p className="text-xs text-muted-foreground wrap-anywhere">{item.comment}</p>
                    ) : null}
                    <Button size="xs" variant="ghost" onClick={() => openItem(item)}>
                      <T>Correct feedback</T>
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          </SettingsRow>

          {selected ? (
            <SettingsRow
              {...setting("companion-feedback-correct")}
              description={gt`Completion tracks execution. Only confirmed acceptance or rejection counts toward the success rate.`}
            >
              <div className="space-y-2 px-3 pb-3 sm:px-4">
                <p className="text-sm wrap-anywhere">{selected.task ?? selected.id}</p>
                <div className="flex flex-wrap gap-2">
                  <Select
                    value={completion}
                    onValueChange={(value) => {
                      if (!value) return;
                      setCompletion(value as FlagDraft);
                      setConfirmed(false);
                    }}
                  >
                    <SelectTrigger size="sm" aria-label={gt`Completion`} className="max-w-40">
                      <SelectValue>{flagLabel(completion)}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup align="start" alignItemWithTrigger={false}>
                      <SelectItem value="unknown">{unknown}</SelectItem>
                      <SelectItem value="yes">{yes}</SelectItem>
                      <SelectItem value="no">{no}</SelectItem>
                    </SelectPopup>
                  </Select>
                  <Select
                    value={accepted}
                    onValueChange={(value) => {
                      if (!value) return;
                      setAccepted(value as FlagDraft);
                      setConfirmed(false);
                    }}
                  >
                    <SelectTrigger size="sm" aria-label={gt`Accepted`}>
                      <SelectValue>{gt`Accepted · ${{ answer: flagLabel(accepted) }}`}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup align="start" alignItemWithTrigger={false}>
                      <SelectItem value="unknown">{unknown}</SelectItem>
                      <SelectItem value="yes">{yes}</SelectItem>
                      <SelectItem value="no">{no}</SelectItem>
                    </SelectPopup>
                  </Select>
                  <Select
                    value={rework}
                    onValueChange={(value) => {
                      if (!value) return;
                      setRework(value as FlagDraft);
                      setConfirmed(false);
                    }}
                  >
                    <SelectTrigger size="sm" aria-label={gt`Rework`} className="max-w-40">
                      <SelectValue>{flagLabel(rework)}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup align="start" alignItemWithTrigger={false}>
                      <SelectItem value="unknown">{unknown}</SelectItem>
                      <SelectItem value="yes">{yes}</SelectItem>
                      <SelectItem value="no">{no}</SelectItem>
                    </SelectPopup>
                  </Select>
                  <Input
                    size="sm"
                    value={usage}
                    onChange={(event) => {
                      setUsage(event.target.value);
                      setConfirmed(false);
                    }}
                    placeholder={gt`Usage`}
                    aria-label={gt`Usage`}
                    className="min-w-32 flex-1"
                  />
                </div>
                <Textarea
                  size="sm"
                  value={comment}
                  onChange={(event) => {
                    setComment(event.target.value);
                    setConfirmed(false);
                  }}
                  placeholder={gt`Feedback comment`}
                  aria-label={gt`Feedback comment`}
                />
                <label className="flex items-start gap-2 text-sm">
                  <Checkbox
                    checked={confirmed}
                    onCheckedChange={(value) => setConfirmed(value === true)}
                  />
                  <span>
                    <T>I reviewed this feedback and want Companion to save the correction.</T>
                  </span>
                </label>
                <Button size="sm" onClick={applyCorrection} disabled={busy || !confirmed}>
                  <T>Save feedback correction</T>
                </Button>
              </div>
            </SettingsRow>
          ) : null}
        </>
      )}
    </SettingsSection>
  );
}
