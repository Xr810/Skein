import { mergeProjectDisabledSkills } from "@t3tools/shared/projectSettings";
import { isSkillDisabled } from "@t3tools/shared/agentTools";
import { T, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentScope } from "~/state/session";
import { usePrimarySettings, useUpdatePrimarySettings } from "../../hooks/useSettings";
import { useProjects } from "../../state/entities";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { stackedThreadToast, toastManager } from "../ui/toast";
import type { CompanionExtrasView } from "./companionMemory.logic";
import {
  COMPANION_SKILL_ACTIONS,
  applyCompanionSkill,
  fetchCompanionSkillItem,
  fetchCompanionSkills,
  previewCompanionSkill,
  type CompanionSkillAction,
  type CompanionSkillItem,
  type CompanionSkillPreview,
  type CompanionSkillWriteResult,
} from "./companionSkills.logic";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const destinations = [
  "claude",
  "codex",
  "agents",
  "cursor",
  "opencode",
  "grok",
  "antigravity",
  "fx",
  "pi",
  "kiro",
] as const;

type SkillsLoadState =
  | { readonly phase: "idle" }
  | { readonly phase: "loading" }
  | { readonly phase: "ready"; readonly view: CompanionExtrasView<CompanionSkillItem[]> };

type SkillItemState =
  | { readonly phase: "idle" }
  | { readonly phase: "loading" }
  | { readonly phase: "ready"; readonly view: CompanionExtrasView<CompanionSkillItem> };

type SkillPreviewState =
  | { readonly phase: "idle" }
  | { readonly phase: "loading" }
  | { readonly phase: "ready"; readonly view: CompanionExtrasView<CompanionSkillPreview> };

function skillWriteError(
  result: Extract<CompanionSkillWriteResult, { ok: false }>,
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

export function CompanionSkillsSection({ extrasReady }: { readonly extrasReady: boolean }) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const environmentId = usePrimaryEnvironmentId();
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const settings = usePrimarySettings();
  const update = useUpdatePrimarySettings();
  const projects = useProjects().filter((item) => item.environmentId === environmentId);
  const defaultProject = projects.find((project) => project.archivedAt == null) ?? projects[0];
  const [project, setProject] = useState(defaultProject?.id ?? "");
  const [cwd, setCwd] = useState(defaultProject?.workspaceRoot ?? "");
  const [load, setLoad] = useState<SkillsLoadState>({ phase: "idle" });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<SkillItemState>({ phase: "idle" });
  const [action, setAction] = useState<CompanionSkillAction>("install");
  const [harness, setHarness] = useState<string>("");
  const [targetScope, setTargetScope] = useState<"user" | "project">("user");
  const copying = action === "install" || action === "sync";
  const [path, setPath] = useState("");
  const [preview, setPreview] = useState<SkillPreviewState>({ phase: "idle" });
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const loadGeneration = useRef(0);
  const detailGeneration = useRef(0);

  const unknown = gt({ context: "companion skill field, value not reported" })`Unknown`;
  const actionLabel = (value: CompanionSkillAction) => {
    if (value === "install") return gt({ context: "companion skill action" })`Install`;
    if (value === "update") return gt({ context: "companion skill action" })`Update`;
    if (value === "sync") return gt({ context: "companion skill action" })`Sync`;
    if (value === "disable") return gt({ context: "companion skill action" })`Disable`;
    if (value === "enable") return gt({ context: "companion skill action" })`Enable`;
    return gt({ context: "companion skill action" })`Remove`;
  };
  const enabledLabel = (value: boolean | null) => {
    if (value === true) return gt({ context: "companion skill enabled state" })`Enabled`;
    if (value === false) return gt({ context: "companion skill enabled state" })`Disabled`;
    return unknown;
  };
  const fieldOrUnknown = (value: string | null) => value ?? unknown;

  const readSkills = () => {
    if (!extrasReady) return;
    const generation = ++loadGeneration.current;
    setLoad({ phase: "loading" });
    void fetchCompanionSkills({ cwd, project }).then((view) => {
      if (loadGeneration.current !== generation) return;
      setLoad({ phase: "ready", view });
    });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Skills live on a local HTTP service outside React
  useEffect(() => {
    if (!extrasReady) return;
    const generation = ++loadGeneration.current;
    void fetchCompanionSkills({ cwd, project }).then((view) => {
      if (loadGeneration.current === generation) setLoad({ phase: "ready", view });
    });
    return () => {
      loadGeneration.current += 1;
    };
  }, [cwd, extrasReady, project]);

  const openItem = (id: string) => {
    setSelectedId(id);
    setPath("");
    setConfirmed(false);
    setPreview({ phase: "idle" });
    const generation = ++detailGeneration.current;
    setDetail({ phase: "loading" });
    void fetchCompanionSkillItem(id, undefined, undefined, { cwd, project }).then((view) => {
      if (detailGeneration.current !== generation) return;
      setDetail({ phase: "ready", view });
      if (view.state === "ready" && view.data.path) setPath(view.data.path);
    });
  };

  const request = {
    action,
    cwd,
    project,
    ...(copying ? { harness, scope: targetScope } : {}),
    ...(selectedId ? { id: selectedId } : { path: path.trim() }),
  };
  const runPreview = () => {
    if (!extrasReady || busy) return;
    setBusy(true);
    setConfirmed(false);
    setPreview({ phase: "loading" });
    void previewCompanionSkill(request)
      .then((view) => setPreview({ phase: "ready", view }))
      .finally(() => setBusy(false));
  };

  const isSwitch = action === "disable" || action === "enable";
  const projectTarget = projects.find((item) => item.id === project && item.workspaceRoot === cwd);
  const validScope = projectTarget !== undefined || (!project && !cwd);
  const disabledNames = mergeProjectDisabledSkills(
    settings.disabledSkills,
    projectTarget ? settings.projectSettingsOverrides[projectTarget.id]?.disabledSkills : undefined,
  );
  const skillEnabled = (item: CompanionSkillItem) =>
    validScope && item.name ? !isSkillDisabled(disabledNames, item.name) : item.enabled;
  const applyChange = () => {
    if (!extrasReady || busy || !confirmed || previewBlocked || !previewData) return;
    if (isSwitch) {
      const name = items.find((item) => item.id === selectedId)?.name;
      if (!name || !environmentId || !canWrite || !validScope) return;
      const disabled = action === "disable";
      const others = settings.disabledSkills.filter(
        (entry) => entry.toLowerCase() !== name.toLowerCase(),
      );
      const overrides =
        (projectTarget && settings.projectSettingsOverrides[projectTarget.id]?.disabledSkills) ??
        {};
      const key =
        Object.keys(overrides).find((entry) => entry.toLowerCase() === name.toLowerCase()) ?? name;
      setBusy(true);
      update(
        projectTarget
          ? {
              projectSettingsOverrides: {
                [projectTarget.id]: { disabledSkills: { ...overrides, [key]: disabled } },
              },
            }
          : { disabledSkills: disabled ? [...others, name] : others },
        {
          onFailed: () => setBusy(false),
          onSaved: () => {
            setBusy(false);
            setConfirmed(false);
            setPreview({ phase: "idle" });
            setSelectedId(null);
            readSkills();
          },
        },
      );
      return;
    }
    if (!previewData.previewId) return;
    setBusy(true);
    void applyCompanionSkill({
      ...request,
      confirmed,
      previewId: previewData.previewId,
    })
      .then((result) => {
        setConfirmed(false);
        setPreview({ phase: "idle" });
        if (!result.ok) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Companion did not change this skill`,
              description: skillWriteError(result, {
                unavailable: gt`Companion is unavailable.`,
                session: gt`Companion refused a write session.`,
                forbidden: gt`Companion refused the write token.`,
                missing: gt`Companion skills extras are unavailable.`,
                unconfirmed: gt`Confirm the skill change before continuing.`,
                check: gt`Companion could not complete the write check.`,
                invalid: gt`Choose a skill or enter a path before applying.`,
                failed: gt`Companion could not apply this skill change.`,
              }),
            }),
          );
          return;
        }
        setSelectedId(null);
        setPath("");
        setDetail({ phase: "idle" });
        readSkills();
      })
      .finally(() => setBusy(false));
  };

  const view = load.phase === "ready" ? load.view : null;
  const extrasMissing = view?.state === "missing";
  const items = view?.state === "ready" ? view.data : [];
  const detailItem =
    detail.phase === "ready" && detail.view.state === "ready" ? detail.view.data : null;
  const previewView = preview.phase === "ready" ? preview.view : null;
  const previewData = previewView?.state === "ready" ? previewView.data : null;
  const previewBlocked =
    !canWrite ||
    (copying && targetScope === "project" && !projectTarget) ||
    previewData?.allowed !== true ||
    (!isSwitch && !previewData.previewId) ||
    (isSwitch &&
      (!validScope || !canWrite || !items.some((item) => item.id === selectedId && item.name)));
  const canPreview =
    detail.phase !== "loading" &&
    (copying
      ? Boolean(harness && (targetScope === "user" || projectTarget) && (path.trim() || selectedId))
      : selectedId !== null);

  return (
    <SettingsSection
      id="companion-skills"
      title={gt({ context: "companion skills section" })`Skills`}
      description={gt`Inspect local skills across harnesses, then preview install, update, sync, disable, enable, or remove before any write.`}
    >
      {!extrasReady ? (
        <SettingsRow
          title={gt`Skills extras`}
          description={gt`Companion skills stay off until the local service is running. Chat still works.`}
          status={gt({ context: "companion process state" })`Unavailable`}
        />
      ) : extrasMissing ? (
        <SettingsRow
          title={gt`Skills extras`}
          description={gt`This Companion does not expose skills extras yet. Status, management, memory, and instructions still work. Chat still works.`}
          status={gt({ context: "companion process state" })`Unavailable`}
        />
      ) : (
        <>
          <SettingsRow
            {...setting("companion-skills")}
            description={gt`Reads do not need a write token. Unknown source, version, scope, and enabled values stay unknown.`}
          >
            <div className="space-y-2 px-3 pb-3 sm:px-4">
              <div className="grid gap-2 @min-[32rem]/settings-row:grid-cols-2">
                <Select
                  disabled={busy}
                  value={project || "__environment"}
                  onValueChange={(id) => {
                    if (!id) return;
                    const selected = projects.find((item) => item.id === id);
                    setProject(selected?.id ?? "");
                    setCwd(selected?.workspaceRoot ?? "");
                    setConfirmed(false);
                    setSelectedId(null);
                    setPath("");
                    detailGeneration.current++;
                    setDetail({ phase: "idle" });
                    setLoad({ phase: "idle" });
                    setPreview({ phase: "idle" });
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt`Project`}>
                    <SelectValue>
                      {projects.find((item) => item.id === project)?.title ?? gt`Environment`}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="start" alignItemWithTrigger={false}>
                    <SelectItem value="__environment">{gt`Environment`}</SelectItem>
                    {projects.map((item) => (
                      <SelectItem key={item.id} value={item.id}>
                        {item.title}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                <Input
                  size="sm"
                  font="mono"
                  value={cwd}
                  disabled={busy}
                  onChange={(event) => {
                    setCwd(event.target.value);
                    setConfirmed(false);
                    setSelectedId(null);
                    setPath("");
                    detailGeneration.current++;
                    setDetail({ phase: "idle" });
                    setLoad({ phase: "idle" });
                    setPreview({ phase: "idle" });
                  }}
                  placeholder={gt`Working directory`}
                  aria-label={gt`Working directory`}
                />
              </div>
              <Button
                size="sm"
                variant="outline"
                onClick={readSkills}
                disabled={load.phase === "loading"}
              >
                <T>Refresh</T>
              </Button>
              {load.phase === "loading" ? (
                <p className="text-xs text-muted-foreground">
                  <T>Loading skills…</T>
                </p>
              ) : null}
              {view?.state === "unavailable" || view?.state === "error" ? (
                <p className="text-xs text-muted-foreground">
                  {view.state === "error" && view.message
                    ? view.message
                    : gt`Companion skills could not be read.`}
                </p>
              ) : null}
              {view?.state === "ready" && items.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  <T>No local skills were reported for this scope.</T>
                </p>
              ) : null}
              <div role="list" className="space-y-1">
                {items.map((item) => (
                  <div key={item.id} className="flex flex-col items-start gap-1 py-1">
                    <p className="text-sm wrap-anywhere">
                      {item.name ?? item.id} · {item.harness ?? unknown}
                    </p>
                    {item.originalPath ? (
                      <p className="text-xs text-muted-foreground wrap-anywhere">{gt`Shared copy of ${{ original: item.originalPath }}`}</p>
                    ) : null}
                    <p className="text-xs text-muted-foreground">
                      {gt`Source ${{ source: fieldOrUnknown(item.source) }} · Version ${{ version: fieldOrUnknown(item.version) }} · Scope ${{ scope: fieldOrUnknown(item.scope) }} · ${{ enabled: enabledLabel(skillEnabled(item)) }}`}
                    </p>
                    {item.path ? (
                      <p dir="ltr" className="select-text font-mono text-xs wrap-anywhere">
                        {item.path}
                      </p>
                    ) : null}
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => openItem(item.id)}
                    >
                      <T>Inspect skill</T>
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          </SettingsRow>

          {selectedId ? (
            <SettingsRow
              title={gt`Skill details`}
              description={gt`The stored skill and the source, version, scope, and enabled state Companion reports.`}
            >
              <div className="space-y-2 px-3 pb-3 text-sm sm:px-4">
                {detail.phase === "loading" ? (
                  <p className="text-xs text-muted-foreground">
                    <T>Loading skill…</T>
                  </p>
                ) : null}
                {detail.phase === "ready" && detail.view.state !== "ready" ? (
                  <p className="text-xs text-muted-foreground">
                    <T>This skill could not be loaded.</T>
                  </p>
                ) : null}
                {detailItem ? (
                  <>
                    <p className="wrap-anywhere">{detailItem.name ?? detailItem.id}</p>
                    <p className="text-xs text-muted-foreground">
                      {gt`Source ${{ source: fieldOrUnknown(detailItem.source) }}`}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {gt`Version ${{ version: fieldOrUnknown(detailItem.version) }}`}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {gt`Scope ${{ scope: fieldOrUnknown(detailItem.scope) }}`}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {enabledLabel(skillEnabled(detailItem))}
                    </p>
                    {detailItem.path ? (
                      <p dir="ltr" className="select-text font-mono text-xs wrap-anywhere">
                        {detailItem.path}
                      </p>
                    ) : null}
                  </>
                ) : null}
              </div>
            </SettingsRow>
          ) : null}

          <SettingsRow
            {...setting("companion-skills-preview")}
            description={gt`Preview the target path and same-name conflicts. Writes stay off until you confirm and the write check succeeds.`}
          >
            <div className="space-y-2 px-3 pb-3 sm:px-4">
              <div className="flex flex-wrap items-center gap-2">
                <Select
                  disabled={busy}
                  value={action}
                  onValueChange={(value) => {
                    if (!value) return;
                    setAction(value as CompanionSkillAction);
                    setConfirmed(false);
                    setPreview({ phase: "idle" });
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt`Skill action`} className="max-w-40">
                    <SelectValue>{actionLabel(action)}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="start" alignItemWithTrigger={false}>
                    {COMPANION_SKILL_ACTIONS.map((value) => (
                      <SelectItem key={value} value={value}>
                        {actionLabel(value)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                {copying ? (
                  <>
                    <Select
                      disabled={busy}
                      value={harness || null}
                      onValueChange={(value) => {
                        if (!value) return;
                        setHarness(value);
                        setConfirmed(false);
                        setPreview({ phase: "idle" });
                      }}
                    >
                      <SelectTrigger size="sm" aria-label={gt`Destination harness`}>
                        <SelectValue>{harness || gt`Choose a harness`}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup align="start" alignItemWithTrigger={false}>
                        {destinations.map((id) => (
                          <SelectItem key={id} value={id}>
                            {id}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                    <Select
                      disabled={busy}
                      value={targetScope}
                      onValueChange={(value) => {
                        if (value !== "project" && value !== "user") return;
                        setTargetScope(value);
                        setConfirmed(false);
                        setPreview({ phase: "idle" });
                      }}
                    >
                      <SelectTrigger size="sm" aria-label={gt`Destination scope`}>
                        <SelectValue>
                          {targetScope === "project" ? gt`Project` : gt`User`}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup align="start" alignItemWithTrigger={false}>
                        <SelectItem value="user">{gt`User`}</SelectItem>
                        <SelectItem
                          value="project"
                          disabled={!projectTarget}
                        >{gt`Project`}</SelectItem>
                      </SelectPopup>
                    </Select>
                  </>
                ) : null}
                <Input
                  size="sm"
                  font="mono"
                  disabled={busy || !copying || detail.phase === "loading"}
                  value={path}
                  onChange={(event) => {
                    setPath(event.target.value);
                    setSelectedId(null);
                    setDetail({ phase: "idle" });
                    setConfirmed(false);
                    setPreview({ phase: "idle" });
                  }}
                  placeholder={gt`Skill path`}
                  aria-label={gt`Skill path`}
                  className="min-w-40 flex-1"
                />
                <Button
                  size="sm"
                  variant="outline"
                  onClick={runPreview}
                  disabled={busy || !canPreview || (isSwitch && (!canWrite || !validScope))}
                >
                  <T>Preview skill change</T>
                </Button>
              </div>
              {preview.phase === "loading" ? (
                <p className="text-xs text-muted-foreground">
                  <T>Previewing skill change…</T>
                </p>
              ) : null}
              {previewView?.state === "missing" ? (
                <p className="text-xs text-muted-foreground">
                  <T>Companion skills extras are unavailable.</T>
                </p>
              ) : null}
              {previewView?.state === "unavailable" || previewView?.state === "error" ? (
                <p className="text-xs text-muted-foreground">
                  {previewView.state === "error" && previewView.message
                    ? previewView.message
                    : gt`Companion could not preview this skill change.`}
                </p>
              ) : null}
              {previewData ? (
                <div className="space-y-1">
                  {previewData.originalPath ? (
                    <p className="text-xs wrap-anywhere">
                      {gt`Original skill ${{ path: previewData.originalPath }}`}
                    </p>
                  ) : null}
                  {action === "update" && previewData.sourceVersion ? (
                    <p className="text-xs">
                      {gt`Version ${{ current: detailItem?.version ?? unknown }} → ${{ next: previewData.sourceVersion }}`}
                    </p>
                  ) : null}
                  <p className="text-xs text-muted-foreground">
                    <T>Target path</T>
                  </p>
                  {previewBlocked && !previewData.summary && !previewData.conflicts.length ? (
                    <p className="text-xs text-muted-foreground">
                      <T>This change is unavailable. Check permissions and preview again.</T>
                    </p>
                  ) : null}
                  {previewData.targetPath ? (
                    <p dir="ltr" className="select-text font-mono text-xs wrap-anywhere">
                      {previewData.targetPath}
                    </p>
                  ) : null}
                  {previewData.summary ? (
                    <p className="text-xs text-muted-foreground">{previewData.summary}</p>
                  ) : null}
                  {previewData.conflicts.length > 0 ? (
                    <div className="space-y-1">
                      <p className="text-xs font-medium">
                        <T>Same-name conflicts</T>
                      </p>
                      {previewData.conflicts.map((conflict) => (
                        <p key={conflict.id} className="text-xs text-muted-foreground">
                          {conflict.summary}
                          {conflict.path ? ` · ${conflict.path}` : ""}
                        </p>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      <T>No same-name conflicts were reported.</T>
                    </p>
                  )}
                </div>
              ) : null}
              <label className="flex items-start gap-2 text-sm">
                <Checkbox
                  disabled={busy || previewBlocked}
                  checked={confirmed}
                  onCheckedChange={(value) => setConfirmed(value === true)}
                />
                <span>
                  <T>I reviewed the preview and want Companion to apply this skill change.</T>
                </span>
              </label>
              <Button
                size="sm"
                onClick={applyChange}
                disabled={busy || !confirmed || previewData === null || previewBlocked}
              >
                <T>Apply skill change</T>
              </Button>
            </div>
          </SettingsRow>
        </>
      )}
    </SettingsSection>
  );
}
