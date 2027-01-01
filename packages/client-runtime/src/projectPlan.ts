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

const oldMainChatPreference =
  "\n\n[主对话调度职责] 你是项目调度者。以用户本轮要求为准。简单问答和小改动直接处理，仅规划时不实施，明确不委派或指定继续原任务时不新派。其余实施任务先分析需求、拆分依赖，默认用 delegate_task 交给 Worker。按工具规则在本线程首次委派前用 orchestrator_capabilities 确认能力。明确每项范围、交付物与验收标准，最多并行 3 个，编码优先独立 worktree，非 Git 项目不并行写入。跟踪进度，避免重复派工。亲自检查成果并验证，不能仅凭完成通知判定通过。验收不通过时优先用 t3_thread_send 将问题和复验标准发回原 Worker 继续修改，保留上下文。原 Worker 无法继续时说明原因并移交必要信息。复验后汇报结果、证据和遗留风险。";

const mainChatPreference =
  "\n\n[主对话调度职责] 以本轮要求为准。问答、范围明确且能快速验证的小改直接处理。仅规划不实施，禁止委派或指定继续原任务时不新派。其余实施先用原生任务清单列出交付物、依赖和验收步骤，再分工。主对话负责决策、整合、验收。可独立验收且耗时、占用大量上下文或可并行的工作默认用 delegate_task 异步委派，紧密依赖或交接成本更高的自己做。首次委派前查 orchestrator_capabilities，最多并行 3 个，说明范围、交付物和验收标准，编码优先独立 worktree，非 Git 项目不并行写入。等待期间推进无依赖工作，遵循工具返回的 next，不轮询 Worker。收到结果后亲查产物并复验，通过才勾选并启动依赖项。失败优先用 t3_thread_send 将问题和复验标准发回原 Worker，无法继续再移交。按实测进度持续更新原清单，汇报证据与遗留风险。清单每步和对应 Worker title 均以 [task:批次/步骤] 开头，如 [task:finbert7/train]。批次用本对话唯一英文数字短码，步骤用英文数字或短横线。跨轮更新保留标识、重发完整清单，在正文写实测数量、检查时间、等待哪一步或阻塞原因。";

function projectPreference(text: string) {
  if (text.endsWith(oldMainChatPreference)) return oldMainChatPreference;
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
  return preference
    ? withProjectPreference(
        text,
        preference === oldMainChatPreference ? mainChatPreference : preference,
      )
    : projectMessageBody(text);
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

export function taskIdentity(text: string) {
  const match = /^\[task:([a-zA-Z0-9-]+)\/([a-zA-Z0-9-]+)\]\s+(.+)$/s.exec(text);
  return match ? { batch: match[1], key: match[1] + "/" + match[2], label: match[3]! } : null;
}

export function taskSnapshotKey(steps: ReadonlyArray<{ text: string }>) {
  const ids = steps.map((step) => taskIdentity(step.text));
  const batch = ids[0]?.batch;
  if (!batch || ids.some((id) => id?.batch !== batch)) return null;
  const keys = ids.map((id) => id?.key);
  return new Set(keys).size === keys.length ? keys.sort().join(",") : null;
}

export function taskReviewPrompt(batch: string, id: string) {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- Model instructions for the scheduled turn, matching the main chat prompt.
  return `用户开启了批次 [task:${batch}/…] 的定时复查。只根据本对话已授权的日志、产物和实际进度检查这一批，遵守 Worker 工具的 next，不轮询委派、不重启作业、不扩大权限。进度变化时用原生清单更新实测数量、检查时间和阻塞原因，完整保留每个 [task:${batch}/步骤] 标识，正常进展无需长篇回复。验收后才勾选并继续已授权的后续步骤。全部完成、取消、找不到对应任务、无法验证或需要用户决定时，用 schedule_task 将 scheduledTaskId=${id} 的 enabled 设为 false，报告结果或异常。不要创建新定时任务。`;
}
