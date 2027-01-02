import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { mainChatThreadId } from "@t3tools/client-runtime/operations/projects";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { type Policy, defaults, identity, usePolicies } from "./workerRoutingPolicy";
import { T, useGT } from "gt-react";
import { useEffect, useState } from "react";

import { useProjectModels } from "~/hooks/useProjectModels";
import { useProjects } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentScope } from "~/state/session";
import { Button } from "../ui/button";
import { Select, SelectTrigger, SelectPopup, SelectItem } from "../ui/select";
import {
  COMPANION_BASE_URL,
  companionFetch,
  requestCompanionSession,
} from "./companionSettings.logic";
import { SettingsRow, SettingsSection } from "./settingsLayout";

function useSnapshot(p: EnvironmentProject, policy: Policy) {
  const models = useProjectModels(scopeThreadRef(p.environmentId, mainChatThreadId(p.id)), p.id);
  return JSON.stringify({
    ...identity(p),
    ...policy,
    models:
      policy.mode === "off"
        ? []
        : models.map(({ key, instanceId, model, load, usage, accountKey }) => ({
            key,
            providerInstanceId: instanceId,
            model,
            load,
            accountKey,
            usage: usage && {
              remainingPercent: usage.remainingPercent,
              updatedAt: usage.updatedAt,
              resetsAt: usage.resetsAt,
              stale: usage.stale,
            },
          })),
  });
}
const pending = new Map<string, Promise<boolean>>();
function publish(key: string, body: string) {
  const send = async () => {
    const session = await requestCompanionSession(companionFetch, 3000);
    if (!session.ok) return false;
    const response = await companionFetch(COMPANION_BASE_URL + "/v1/routing/snapshot", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.token },
      body,
      signal: AbortSignal.timeout(3000),
    });
    return response.ok;
  };
  const current = (pending.get(key) ?? Promise.resolve(true)).then(send).catch(() => false);
  pending.set(key, current);
  void current.then(() => {
    if (pending.get(key) === current) pending.delete(key);
  });
  return current;
}
function SyncProject({ project, policy }: { project: EnvironmentProject; policy: Policy }) {
  const body = useSnapshot(project, policy);
  const key = JSON.stringify(identity(project));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Send changed quota readings to Companion.
  useEffect(() => {
    const sync = () => {
      void publish(key, body);
    };
    sync();
    window.addEventListener("skein-companion-paired", sync);
    return () => window.removeEventListener("skein-companion-paired", sync);
  }, [key, body]);
  return null;
}
export function WorkerRoutingSync() {
  const [policies] = usePolicies();
  const env = usePrimaryEnvironmentId();
  const allowed = useEnvironmentScope(env, AuthSettingsWriteScope);
  const projects = useProjects();
  if (!allowed) return null;
  return projects.map((project) => {
    const key = JSON.stringify(identity(project));
    const policy = policies[key];
    return project.environmentId === env &&
      !project.archivedAt &&
      policy &&
      policy.mode !== "off" ? (
      <SyncProject key={key} project={project} policy={policy} />
    ) : null;
  });
}

function Controls({ project }: { project: EnvironmentProject }) {
  const gt = useGT();
  const key = JSON.stringify(identity(project));
  const [policies, setPolicies] = usePolicies();
  const [draft, setDraft] = useState<Policy>(policies[key] ?? defaults);
  const [state, setState] = useState<"idle" | "busy" | "saved" | "failed">("idle");
  const body = useSnapshot(project, draft);
  const change = (patch: Partial<Policy>) => {
    setDraft({ ...draft, ...patch });
    setState("idle");
  };
  const labels = [
    gt`Code`,
    gt`Interface design`,
    gt`Review`,
    gt`Research`,
    gt`Tests`,
    gt`Planning`,
    gt`Other`,
  ];
  const busy = state === "busy";
  return (
    <div className="space-y-3 px-3 pb-4 sm:px-4">
      <div className="flex flex-wrap gap-1">
        {(["off", "suggest", "auto"] as const).map((mode, i) => (
          <Button
            key={mode}
            size="sm"
            disabled={busy}
            aria-pressed={draft.mode === mode}
            variant={draft.mode === mode ? "default" : "outline"}
            onClick={() => change({ mode })}
          >
            {[gt`Off`, gt`Suggest only`, gt`Automatic`][i]}
          </Button>
        ))}
      </div>
      {draft.mode !== "off" && (
        <>
          <div className="flex flex-wrap gap-1">
            {(["auto", "quality", "economy", "speed"] as const).map((strategy, i) => (
              <Button
                key={strategy}
                size="xs"
                disabled={busy}
                aria-pressed={draft.strategy === strategy}
                variant={draft.strategy === strategy ? "default" : "outline"}
                onClick={() => change({ strategy })}
              >
                {[gt`Auto`, gt`Quality`, gt`Economy`, gt`Speed`][i]}
              </Button>
            ))}
          </div>
          <div className="flex flex-wrap gap-1">
            {defaults.taskTypes.map((type, i) => {
              const selected = draft.taskTypes.includes(type);
              return (
                <Button
                  key={type}
                  size="xs"
                  disabled={busy}
                  aria-pressed={selected}
                  variant={selected ? "secondary" : "outline"}
                  onClick={() =>
                    change({
                      taskTypes: selected
                        ? draft.taskTypes.filter((t) => t !== type)
                        : [...draft.taskTypes, type],
                    })
                  }
                >
                  {selected ? "✓ " : ""}
                  {labels[i]}
                </Button>
              );
            })}
          </div>
          <details className="text-xs text-muted-foreground">
            <summary>MCP</summary>
            <pre className="mt-1 whitespace-pre-wrap break-all">
              {Object.entries(identity(project))
                .map(([k, v]) => "SKEIN_COMPANION_" + k.toUpperCase() + "=" + v)
                .join("\n")}
            </pre>
          </details>
        </>
      )}
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          disabled={busy || (draft.mode !== "off" && !draft.taskTypes.length)}
          onClick={async () => {
            setState("busy");
            const ok = await publish(key, body);
            if (ok) setPolicies((prev) => ({ ...prev, [key]: draft }));
            setState(ok ? "saved" : "failed");
          }}
        >
          <T>Save</T>
        </Button>
        <span role="status" className="text-xs text-muted-foreground">
          {state === "failed" ? gt`Setting not saved` : state === "saved" ? gt`Saved` : null}
        </span>
      </div>
    </div>
  );
}
export function WorkerRoutingSettings({ ready }: { ready: boolean }) {
  const gt = useGT();
  const env = usePrimaryEnvironmentId();
  const allowed = useEnvironmentScope(env, AuthSettingsWriteScope);
  const projects = useProjects().filter(
    (p) => p.environmentId === env && !p.archivedAt && !p.isScratch,
  );
  const [id, setId] = useState("");
  const project = projects.find((p) => p.id === id) ?? projects[0];
  if (!ready || !allowed || !project) return null;
  return (
    <SettingsSection
      id="worker-routing"
      title={gt`Worker routing`}
      description={gt`Only new workers use this policy. Automatic selection requires fresh quota data and the Companion MCP tool.`}
    >
      <SettingsRow title={gt`Project`}>
        <Select
          value={project.id}
          onValueChange={(value) => {
            if (value) setId(value);
          }}
        >
          <SelectTrigger size="sm" aria-label={gt`Project`}>
            <span className="truncate">{project.title}</span>
          </SelectTrigger>
          <SelectPopup>
            {projects.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.title}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </SettingsRow>
      <Controls key={JSON.stringify(identity(project))} project={project} />
    </SettingsSection>
  );
}
