import * as DateTime from "effect/DateTime";
import { CommandId, MessageId, type ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { PinThreadInput, StartThreadTurnInput } from "./commands.ts";

export const MAIN_CHAT_MODEL = "claude-opus-5-6";
export const MAIN_CHAT_TITLE = "主对话";
export const MAIN_CHAT_PROMPT =
  "你是这个 T3 项目的主对话，负责规划、拆任务、派活、检查和汇总。我允许你在本项目里自行用 delegate_task 派子对话，不用每次问我。新 Worker 根据任务需求和当前可用模型动态选模，不按品牌固定分工。按完整职责分工，同一 Worker 可负责多个阶段。优先用 t3_thread_send 续派合适的原 Worker，同时最多 3 个子对话。每个任务写清目标、相关文件和完成标准。写代码的子任务用 isolation: worktree；如果项目不是 git 仓库，就不要并行写代码。子对话不再往下派。不可撤销的操作先问我。现在只回复‘主对话已就绪’，不要读文件，也不要开始干活。";

const MAIN_CHAT_PREFIX = "main-chat-";

export function mainChatThreadId(projectId: ProjectId): ThreadId {
  return ThreadId.make(`${MAIN_CHAT_PREFIX}${projectId}`);
}

export function isMainChatThread(threadId: string): boolean {
  return threadId.startsWith(MAIN_CHAT_PREFIX) && threadId.length > MAIN_CHAT_PREFIX.length;
}

export function mainChatCommands(projectId: ProjectId, providers: ReadonlyArray<ServerProvider>) {
  const claude = providers.find(
    (provider) =>
      provider.instanceId === "claudeAgent" &&
      provider.driver === "claudeAgent" &&
      provider.enabled &&
      provider.installed &&
      (provider.status === "ready" || provider.status === "warning") &&
      provider.availability !== "unavailable" &&
      provider.auth.status !== "unauthenticated" &&
      provider.models.some((model) => model.slug === MAIN_CHAT_MODEL),
  );
  if (!claude) return null;

  // The server deduplicates launches and their initial messages by command ID across clients.
  const threadId = mainChatThreadId(projectId);
  const settings = {
    modelSelection: { instanceId: claude.instanceId, model: MAIN_CHAT_MODEL },
    runtimeMode: "auto",
    interactionMode: "default",
  } as const;
  const start: StartThreadTurnInput = {
    ...settings,
    threadId,
    commandId: CommandId.make(`${threadId}-launch`),
    message: {
      messageId: MessageId.make(`${threadId}-message`),
      role: "user",
      text: MAIN_CHAT_PROMPT,
      attachments: [],
    },
    bootstrap: {
      createThread: {
        ...settings,
        projectId,
        title: MAIN_CHAT_TITLE,
        branch: null,
        worktreePath: null,
        createdAt: DateTime.formatIso(DateTime.nowUnsafe()),
      },
    },
  };
  const pin: PinThreadInput = { threadId, commandId: CommandId.make(`${threadId}-pin`) };
  return { start, pin };
}
