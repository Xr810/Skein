import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  initialProjectPlan,
  ProjectPlanDraft,
  projectPlanPrompt,
  projectWorkerLimit,
  reusableProjectChildren,
} from "@t3tools/client-runtime/project-plan";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react";
import type { ReactNode } from "react";

import { composerDraftHasUserContent, useComposerDraftStore } from "../../composerDraftStore";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useThreadRelationshipShells } from "../../state/entities";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";

type PlanProps = {
  threadRef: ScopedThreadRef;
  children?: ReactNode;
  runningWorkers?: number | undefined;
  modelHint?: string | null | undefined;
};

export function ProjectPlan({
  preferencesOnly,
  ...props
}: PlanProps & { preferencesOnly?: boolean | undefined }) {
  return preferencesOnly ? (
    <div className="space-y-3">
      <ProjectRoles threadRef={props.threadRef} />
      {props.children}
    </div>
  ) : (
    <TaskPlanEditor {...props} />
  );
}

function TaskPlanEditor({ threadRef, children, modelHint, runningWorkers = 0 }: PlanProps) {
  const gt = useGT();
  const [plan, setPlan] = useProjectPlan(threadRef);
  const shells = useThreadRelationshipShells(threadRef);
  const candidates = reusableProjectChildren(threadRef.threadId, shells);
  const selected = candidates.find((child) => child.id === plan.childId);
  const missingChild = Boolean(plan.childId && !selected);
  const occupied = useComposerDraftStore((store) => {
    const draft = store.getComposerDraft(threadRef);
    return Boolean(draft?.prompt) || composerDraftHasUserContent(draft);
  });
  const disabled = occupied || !plan.task.trim();

  function update(patch: Partial<typeof plan>) {
    setPlan((current) => ({ ...current, ...patch }));
  }

  function prepare(intent: "plan" | "confirm") {
    const store = useComposerDraftStore.getState();
    const current = store.getComposerDraft(threadRef);
    if (current?.prompt || composerDraftHasUserContent(current)) return;
    const prompt = projectPlanPrompt(plan, intent, candidates, modelHint, runningWorkers);
    if (prompt) store.setPrompt(threadRef, prompt);
  }

  return (
    <div className="min-w-0 text-xs">
      <h3 className="font-medium">
        <T>Task plan</T>
      </h3>
      <div className="mt-2 grid min-w-0 grid-cols-1 gap-2">
        <Textarea
          size="sm"
          aria-label={gt`Task plan`}
          placeholder={gt`Describe the goal, tasks and acceptance criteria`}
          value={plan.task}
          onChange={(event) => update({ task: event.currentTarget.value })}
        />
        <details>
          <summary className="cursor-pointer text-muted-foreground">
            <T>Role preferences</T>
          </summary>
          <ProjectRoles threadRef={threadRef} />
        </details>
        {(candidates.length > 0 || missingChild) && (
          <Select<string>
            value={plan.childId}
            onValueChange={(childId) => {
              if (childId !== null) update({ childId });
            }}
          >
            <SelectTrigger size="compact" aria-label={gt`Task destination`}>
              <SelectValue>
                {selected ? (
                  <bdi>
                    {selected.title} · {selected.id.slice(-6)}
                  </bdi>
                ) : missingChild ? (
                  gt`Child thread unavailable`
                ) : (
                  gt`Delegate as needed`
                )}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="">
                <T>Delegate as needed</T>
              </SelectItem>
              {candidates.map((child) => (
                <SelectItem key={child.id} value={child.id}>
                  <span className="truncate" dir="auto">
                    {child.title} · {child.id.slice(-6)}
                  </span>
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        )}
        {children}
        <div className="space-y-1 text-muted-foreground">
          <p>
            {gt`Active tasks`} · {runningWorkers} / {projectWorkerLimit}
          </p>
          {runningWorkers >= projectWorkerLimit ? (
            <p
              role="status"
              className="text-foreground"
            >{gt`Wait for a worker to finish before starting another.`}</p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="xs" variant="outline" disabled={disabled} onClick={() => prepare("plan")}>
            <T>Draft plan request</T>
          </Button>
          <Button
            size="xs"
            disabled={
              disabled || runningWorkers >= projectWorkerLimit || missingChild || modelHint === null
            }
            onClick={() => prepare("confirm")}
          >
            <T>Confirm and draft</T>
          </Button>
        </div>
        <p role="status" className="text-muted-foreground">
          {occupied ? (
            <T>Review or clear the main thread draft before preparing another.</T>
          ) : (
            <T>Saved locally. Nothing starts until you send the draft in the main thread.</T>
          )}
        </p>
      </div>
    </div>
  );
}

function useProjectPlan(threadRef: ScopedThreadRef) {
  return useLocalStorage(
    `skein:project-plan:v1:${scopedThreadKey(threadRef)}`,
    initialProjectPlan,
    ProjectPlanDraft,
  );
}

function ProjectRoles({ threadRef }: { threadRef: ScopedThreadRef }) {
  const [plan, setPlan] = useProjectPlan(threadRef);
  function update(patch: Pick<typeof plan, "design"> | Pick<typeof plan, "engineering">) {
    setPlan((current) => ({ ...current, ...patch }));
  }
  return (
    <div className="mt-2 grid gap-2">
      <label className="grid gap-1">
        <T>Design and review</T>
        <Input
          size="compact"
          value={plan.design}
          onChange={(event) => update({ design: event.currentTarget.value })}
        />
      </label>
      <label className="grid gap-1">
        <T>Engineering and testing</T>
        <Input
          size="compact"
          value={plan.engineering}
          onChange={(event) => update({ engineering: event.currentTarget.value })}
        />
      </label>
    </div>
  );
}
