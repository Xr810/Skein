import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "@t3tools/contracts/chatAttachment";
import {
  isAttachmentOnlyBootstrapPrompt,
  replaceComposerContextReferences,
} from "@t3tools/shared/composerContextReferences";
import type { ProviderInteractionMode } from "@t3tools/contracts/providerPolicy";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as Schema from "effect/Schema";
import { isMainChatThread } from "./operations/mainChat.ts";

type ProjectThread = {
  readonly id?: OrchestrationV2ThreadShell["id"];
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

const planOnly = "本轮不得执行任务、修改文件或派发子任务。";
const continueChild = "请用 t3_thread_send 继续当前环境中的原子对话";
const delegationPreference =
  "\n\n[项目协作偏好] 复杂任务（如跨模块实现、独立排查和验证）请主动用 delegate_task 派发可独立完成的子任务，无需再问。先按工具要求检查能力，最多并行 3 个，明确范围和验收标准，避免重复工作，最后亲自核验并汇总。简单问答、小改动、仅规划、指定继续已有子任务或明确不委派时不要新派。以本次具体要求为准。";

const mainChatPreference =
  "\n\n[主对话调度职责] 你是项目调度者。以用户本轮要求为准。简单问答和小改动直接处理，仅规划时不实施，明确不委派或指定继续原任务时不新派。其余实施任务先分析需求、拆分依赖，默认用 delegate_task 交给 Worker。按工具规则在本线程首次委派前用 orchestrator_capabilities 确认能力。明确每项范围、交付物与验收标准，最多并行 3 个，编码优先独立 worktree，非 Git 项目不并行写入。跟踪进度，避免重复派工。亲自检查成果并验证，不能仅凭完成通知判定通过。验收不通过时优先用 t3_thread_send 将问题和复验标准发回原 Worker 继续修改，保留上下文。原 Worker 无法继续时说明原因并移交必要信息。复验后汇报结果、证据和遗留风险。";

function projectPreference(text: string) {
  if (text.endsWith(mainChatPreference)) return mainChatPreference;
  if (text.endsWith(delegationPreference)) return delegationPreference;
  return undefined;
}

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
    return projectMessageBody(text);
  const preference =
    thread !== "new" && thread.id && isMainChatThread(thread.id)
      ? mainChatPreference
      : delegationPreference;
  return withProjectPreference(text, preference);
}

export function projectEditText(text: string, previous: string | undefined) {
  const preference = previous && projectPreference(previous);
  return preference ? withProjectPreference(text, preference) : projectMessageBody(text);
}

function withProjectPreference(input: string, preference: string) {
  const text = projectMessageBody(input);
  const prompt = text.trim().replace(/^Ultrathink:\s*/i, "");
  if (
    !prompt ||
    prompt.startsWith("/") ||
    prompt.endsWith(planOnly) ||
    prompt.includes(continueChild) ||
    text.length + preference.length > PROVIDER_SEND_TURN_MAX_INPUT_CHARS ||
    isAttachmentOnlyBootstrapPrompt(prompt) ||
    !replaceComposerContextReferences(prompt, ({ kind, source }) =>
      kind === "image" || kind === "file" ? "" : source,
    ).trim()
  )
    return text;
  return text + preference;
}

export function projectMessageBody(text: string) {
  const preference = projectPreference(text);
  return preference ? text.slice(0, -preference.length) : text;
}
