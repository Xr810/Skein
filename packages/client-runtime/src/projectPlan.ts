import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "@t3tools/contracts/chatAttachment";
import {
  isAttachmentOnlyBootstrapPrompt,
  isImageReferencesOnly,
} from "@t3tools/shared/composerContextReferences";
import type { ProviderInteractionMode } from "@t3tools/contracts/providerPolicy";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isProviderNativeSubagentThread,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as Schema from "effect/Schema";

type ProjectThread = {
  readonly lineage: OrchestrationV2ThreadShell["lineage"];
  readonly delegatedFrom?: OrchestrationV2ThreadShell["delegatedFrom"] | null;
  readonly workflowRun?: OrchestrationV2ThreadShell["workflowRun"] | null;
};

export function isProjectRoot(thread: ProjectThread) {
  return (
    thread.lineage.parentThreadId === null &&
    !thread.lineage.sideChat &&
    !thread.lineage.workflowStep &&
    !thread.workflowRun &&
    !thread.delegatedFrom
  );
}

export const ProjectPlanDraft = Schema.Struct({
  task: Schema.String,
  design: Schema.String,
  engineering: Schema.String,
  childId: Schema.String,
});

export const initialProjectPlan: typeof ProjectPlanDraft.Type = {
  task: "",
  design: "Claude",
  engineering: "Codex",
  childId: "",
};

export function reusableProjectChildren(
  parentId: ThreadId,
  shells: readonly OrchestrationV2ThreadShell[],
) {
  return shells.filter(
    (thread) =>
      thread.lineage.parentThreadId === parentId &&
      thread.lineage.relationshipToParent === "subagent" &&
      !isProviderNativeSubagentThread(thread) &&
      !thread.lineage.workflowStep &&
      thread.deletedAt === null &&
      thread.archivedAt === null,
  );
}

export const projectWorkerLimit = 3;

const planOnly = "本轮不得执行任务、修改文件或派发子任务。";
const continueChild = "请用 t3_thread_send 继续当前环境中的原子对话";
const delegationPreference =
  "\n\n[项目协作偏好] 复杂任务（如跨模块实现、独立排查和验证）请主动用 delegate_task 派发可独立完成的子任务，无需再问。先按工具要求检查能力，最多并行 3 个，明确范围和验收标准，避免重复工作，最后亲自核验并汇总。简单问答、小改动、仅规划、指定继续已有子任务或明确不委派时不要新派。以本次具体要求为准。";

export function projectTurnText(
  text: string,
  project: { readonly isScratch?: true } | null,
  thread: ProjectThread | "new",
  mode: ProviderInteractionMode,
) {
  if (
    !project ||
    project.isScratch ||
    (thread !== "new" && !isProjectRoot(thread)) ||
    mode === "plan"
  )
    return text;
  return withProjectPreference(text);
}

export function projectEditText(text: string, previous: string | undefined) {
  return previous?.endsWith(delegationPreference) ? withProjectPreference(text) : text;
}

function withProjectPreference(text: string) {
  if (
    text.endsWith(planOnly) ||
    text.includes(continueChild) ||
    !text.trim() ||
    text.trimStart().startsWith("/") ||
    isAttachmentOnlyBootstrapPrompt(text) ||
    isImageReferencesOnly(text) ||
    text.endsWith(delegationPreference) ||
    text.length + delegationPreference.length > PROVIDER_SEND_TURN_MAX_INPUT_CHARS
  )
    return text;
  return text + delegationPreference;
}

export function projectMessageBody(text: string) {
  return text.endsWith(delegationPreference) ? text.slice(0, -delegationPreference.length) : text;
}

export function projectPlanPrompt(
  draft: typeof ProjectPlanDraft.Type,
  intent: "plan" | "confirm",
  children: readonly Pick<OrchestrationV2ThreadShell, "id">[],
  modelHint?: string | null,
  runningWorkers = 0,
) {
  const task = draft.task.trim();
  if (!task) return null;
  const preferences = [
    draft.design.trim() && `UI、交互和审查优先使用 ${draft.design.trim()}。`,
    draft.engineering.trim() && `后端、数据、构建和测试优先使用 ${draft.engineering.trim()}。`,
  ]
    .filter(Boolean)
    .join("\n");
  if (intent === "plan") {
    return [
      "只提供方案。列出建议任务、分工、依赖和验收标准，等我明确确认后再实施。",
      preferences,
      task,
      planOnly,
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  if (
    runningWorkers >= projectWorkerLimit ||
    modelHint === null ||
    (draft.childId && !children.some((child) => child.id === draft.childId))
  ) {
    return null;
  }
  return [
    "我确认实施以下计划，范围以本条消息为准。",
    task,
    modelHint?.trim() || preferences,
    draft.childId
      ? `${continueChild}（threadId=${draft.childId}）。不要另建任务或更换原模型。无法继续或模型要求冲突时先问我。`
      : "按需使用 delegate_task，明确目标、相关文件、约束、交付物和完成标准。独立写入使用 isolation: worktree，非 Git 项目不并行写入。",
    "同时最多三个子任务，等待前置任务完成再继续。子任务不得再次委派。不可撤销操作先问我。收到完成事件后审查实际结果并汇总。",
  ]
    .filter(Boolean)
    .join("\n\n");
}
