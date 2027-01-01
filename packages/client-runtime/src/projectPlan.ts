import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "@t3tools/contracts/chatAttachment";
import {
  isAttachmentOnlyBootstrapPrompt,
  replaceComposerContextReferences,
} from "@t3tools/shared/composerContextReferences";
import type { ProviderInteractionMode } from "@t3tools/contracts/providerPolicy";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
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

const previousMainChatPreference =
  "\n\n[主对话调度职责] 以本轮要求为准。问答、范围明确且能快速验证的小改直接处理。仅规划不实施，禁止委派或指定继续原任务时不新派。其余实施先用原生任务清单列出交付物、依赖和验收步骤，再分工。主对话负责决策、整合、验收。可独立验收且耗时、占用大量上下文或可并行的工作默认用 delegate_task 异步委派，紧密依赖或交接成本更高的自己做。首次委派前查 orchestrator_capabilities，最多并行 3 个，说明范围、交付物和验收标准，编码优先独立 worktree，非 Git 项目不并行写入。等待期间推进无依赖工作，遵循工具返回的 next，不轮询 Worker。收到结果后亲查产物并复验，通过才勾选并启动依赖项。失败优先用 t3_thread_send 将问题和复验标准发回原 Worker，无法继续再移交。按实测进度持续更新原清单，汇报证据与遗留风险。清单每步和对应 Worker title 均以 [task:批次/步骤] 开头，如 [task:finbert7/train]。批次用本对话唯一英文数字短码，步骤用英文数字或短横线。跨轮更新保留标识、重发完整清单，在正文写实测数量、检查时间、等待哪一步或阻塞原因。";

const mainChatBase =
  "\n\n[主对话调度职责] 本轮要求优先。问答、可快速验证的小改直接处理，仅规划不实施，禁止委派或指定继续原任务时不新派。其余实施先用原生清单列出交付物、依赖和验收，再分工。每步和对应 Worker title 均以 [task:批次/步骤] 开头，如 [task:finbert7/train]，批次用本对话唯一英文数字短码。更新重发完整清单并保留标识，写实测数量、检查时间及阻塞原因。可独立验收且耗时、占用大量上下文或可并行的工作默认用 delegate_task 异步委派。首次先查 orchestrator_capabilities，最多并行 3 个，说明范围和验收条件，编码优先独立 worktree，非 Git 项目不并行写入。遵循工具 next，不轮询 Worker，等待时推进独立工作。完成通知唤醒后亲查产物并复验，通过才勾选。返工需原上下文时用 t3_thread_send；独立后续步骤或原 Worker 结束后更适合换人时，可直接 delegate_task 派新 Agent，移交已验证成果、工作区位置、剩余目标和验收条件。不得重复启动仍在运行的作业，用户取消后不自动重派。汇报证据和风险。";

const intervalPreference =
  mainChatBase +
  "用户授权你自主安排本项目长任务的定时复查。普通 Worker 只等通知。本轮禁止定时或只讨论时不得创建。仅当独立后台作业有可核验进度、需跨轮跟进且回调不足时，无需用户点击，先用 list_scheduled_tasks 查本线程同批次（已有或暂停均不重复、不自动恢复）。用 schedule_task，title 为 Skein · 批次，clientRequestId 为 skein-review-批次，bindToCurrentThread=true，sendMode=queue，schedule={type:'interval',everyMs:600000}。替换批次为实际短码。prompt 以 [skein-review:批次] 开头，写明进度来源、原清单标识、验收条件和停止规则。创建后用返回的 scheduledTaskId 更新 prompt 加入该 ID。定时仅查授权日志和产物，按实测更新清单，不轮询 Worker；完成、取消、无法核验或需用户决策时用该 ID 设 enabled=false 并汇报。告知下次检查时间。无权限或创建失败时不声称已安排。";

const mainChatPreference =
  mainChatBase +
  "用户授权自主安排动态单次复查，Worker 完成通知始终保留，可同时开启。普通短任务等通知；重要、高风险、耗时或进度不确定的任务按需设检查点。依据当前时间、实测速度、风险和预计结束时间选择未来时间，稳定任务可在预计结束时检查，高风险提前检查，不固定间隔。只讨论、禁止定时或无可验证进度时不建。先查 list_scheduled_tasks，按当前线程和批次去重，尊重手动暂停及改期。用 schedule_task，bindToCurrentThread=true，sendMode=queue，schedule={type:'once',runAt:带时区ISO时间}，title 为 Skein · 批次，clientRequestId 包含批次和本次检查时间。prompt 以 [skein-review:批次] [task:批次/步骤] 开头，替换实际短码，写明授权进度来源、验收条件和下述复查规则。创建后将返回的 scheduledTaskId 补入 prompt，报告下次检查时间。" +
  "提前收到对应 Worker 完成或失败通知即取消旧检查（delete_scheduled_task，已移除则跳过），验收后若仍有工作或已授权重试，重新估时并安排新单次检查。到点先核对任务仍需执行，只查授权日志和产物，不轮询 Worker；更新原清单。若仍需跟进，在本轮结束前用 schedule_task 携原 scheduledTaskId 更新下一次 once 时间，不传 enabled，不重复建；完成、取消、阻塞或无法核验则不续约，报告结果。不得重复启动作业。";

function projectPreference(text: string) {
  if (text.endsWith(intervalPreference)) return intervalPreference;
  if (text.endsWith(previousMainChatPreference)) return previousMainChatPreference;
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
        preference === delegationPreference ? preference : mainChatPreference,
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

export function findTaskReview<
  T extends {
    id: string;
    threadId: string | null;
    threadMode?: string | undefined;
    creationSource: string;
    prompt: string;
    title: string;
  },
>(tasks: readonly T[], threadId: string, batch: string, manualId: string) {
  return (
    tasks.find((task) => task.id === manualId) ??
    tasks.find(
      (task) =>
        task.threadId === threadId &&
        task.threadMode === "continue" &&
        task.creationSource === "mcp" &&
        task.title === ["Skein", batch].join(" · ") &&
        task.prompt.startsWith("[skein-review:" + batch + "]"),
    )
  );
}

export function isSupersededReview(
  task: Pick<
    ScheduledTask,
    "enabled" | "nextRunAt" | "schedule" | "updatedAt" | "prompt" | "title"
  >,
  workers: readonly Pick<OrchestrationV2Subagent, "title" | "status" | "origin" | "completedAt">[],
) {
  if (!task.enabled || task.schedule.type !== "once" || !task.nextRunAt) return false;
  const match = /^\[skein-review:([a-zA-Z0-9-]+)\]\s+\[task:\1\/([a-zA-Z0-9-]+)\]/.exec(
    task.prompt,
  );
  if (!match || task.title !== ["Skein", match[1]].join(" · ")) return false;
  const key = match[1] + "/" + match[2];
  const related = workers.filter(
    (worker) => worker.origin === "app_owned" && taskIdentity(worker.title ?? "")?.key === key,
  );
  if (
    related.some(
      (worker) =>
        !worker.completedAt ||
        !["completed", "failed", "cancelled", "interrupted"].includes(worker.status),
    )
  )
    return false;
  return related.some(
    (worker) =>
      worker.completedAt &&
      DateTime.toEpochMillis(worker.completedAt) > Date.parse(task.updatedAt) &&
      DateTime.toEpochMillis(worker.completedAt) < Date.parse(task.nextRunAt ?? ""),
  );
}

export function taskReviewPrompt(batch: string, id: string, stepKey?: string) {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- Model instructions for the scheduled turn, matching the main chat prompt.
  return `[skein-review:${batch}] ${stepKey ? "[task:" + stepKey + "] " : ""}用户安排了批次 [task:${batch}/…] 的单次复查。先核对仍需跟进，仅查授权日志和产物，不轮询 Worker、不重启作业。按实测更新原清单，保留每步标识。完成、取消、阻塞、找不到任务或无法验证时不续约，报告结果。仍需跟进时根据风险、速度和预计完成时间重新估时，本轮结束前用 schedule_task 更新 scheduledTaskId=${id}，schedule={type:'once',runAt:带时区的未来ISO时间}，不传 enabled，不重复创建，尊重手动暂停和改期。Worker 通知仍有效，提前结束时取消对应旧检查并验收。`;
}
