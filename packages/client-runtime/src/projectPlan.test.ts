import * as DateTime from "effect/DateTime";
import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "@t3tools/contracts/chatAttachment";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";
import {
  projectTurnText,
  projectMessageBody,
  projectEditText,
  taskSnapshotKey,
  findTaskReview,
  isSupersededReview,
  taskReviewPrompt,
} from "./projectPlan.ts";
import { v2ThreadShell } from "./state/orchestrationV2TestFixtures.ts";

const child = { id: ThreadId.make("prior-child") };
it("applies the delegation preference only to normal top-level project messages", () => {
  const body = "Implement the importer and verify it independently";
  const wire = projectTurnText(body, {}, v2ThreadShell, "default");
  expect(wire).toContain("delegate_task");
  expect(wire).toContain("[项目协作偏好]");
  expect(wire).toContain("优先复用");
  expect(wire).toContain("t3_thread_send");
  expect(projectTurnText(body, {}, "new", "default")).toBe(wire);
  expect(projectTurnText(wire, {}, v2ThreadShell, "default")).toBe(wire);
  expect(projectMessageBody(wire)).toBe(body);
  expect(projectEditText("Edited", wire)).toContain("delegate_task");
  expect(projectEditText("Edited", body)).toBe("Edited");
  expect(projectEditText("/compact", wire)).toBe("/compact");
  for (const draft of [
    "本轮不得执行任务、修改文件或派发子任务。",
    "请用 t3_thread_send 继续当前环境中的原子对话",
  ]) {
    expect(projectTurnText(draft, {}, v2ThreadShell, "default")).toBe(draft);
  }
  expect(projectTurnText(body, { isScratch: true }, v2ThreadShell, "default")).toBe(body);
  expect(projectTurnText(body, {}, v2ThreadShell, "plan")).toBe(body);
  for (const lineage of [
    { ...v2ThreadShell.lineage, parentThreadId: child.id },
    { ...v2ThreadShell.lineage, sideChat: true },
    { ...v2ThreadShell.lineage, workflowStep: true },
  ]) {
    expect(projectTurnText(body, {}, { lineage }, "default")).toBe(body);
  }
  for (const text of ["/compact", "![a.png](t3-context://v1/image/ctx_1)", ""]) {
    expect(projectTurnText(text, {}, v2ThreadShell, "default")).toBe(text);
  }
});

it("keeps main-chat scheduling instructions exclusive to eligible root turns and their edits", () => {
  const main = { ...v2ThreadShell, id: ThreadId.make("main-chat-project") };
  const body = "  Review the importer\n";
  const wire = projectTurnText(body, {}, main, "default");
  const routed = projectTurnText(body, {}, main, "default", true);
  expect(wire).not.toContain("companion_route_worker");
  expect(routed).toContain("companion_route_worker");
  expect(projectTurnText(routed, {}, main, "default", false)).toBe(wire);
  expect(projectEditText(body, routed)).toBe(routed);
  expect(projectTurnText(body, {}, main, "plan", true)).toBe(body);
  expect(projectTurnText(body, {}, v2ThreadShell, "default", true)).not.toContain(
    "companion_route_worker",
  );
  expect(wire).toContain("[主对话调度职责]");
  expect(wire).toContain("delegate_task");
  expect(wire).toContain("t3_thread_send");
  expect(wire).toContain("bindToCurrentThread=true");
  expect(wire).toContain("type:'once'");
  expect(wire).not.toContain("everyMs");
  expect(wire).toContain("delete_scheduled_task");
  expect(wire).not.toContain("直接 delegate_task 派新 Agent");
  expect(wire).toContain("优先复用");
  expect(wire).toContain("[worker:api7]");
  expect(wire).not.toContain("[项目协作偏好]");
  expect(projectTurnText(wire, {}, main, "default")).toBe(wire);
  expect(projectMessageBody(wire)).toBe(body);
  expect(projectEditText("Edited", wire)).toBe(projectTurnText("Edited", {}, main, "default"));

  const legacy = projectTurnText(body, {}, "new", "default");
  expect(projectTurnText(legacy, {}, main, "default")).toBe(wire);
  expect(projectTurnText(body, {}, main, "default")).toBe(wire);
  const nested = { ...main, lineage: { ...main.lineage, parentThreadId: child.id } };
  expect(projectTurnText(body, {}, nested, "default")).toBe(body);
  expect(projectTurnText(body, {}, main, "plan")).toBe(body);
  expect(projectTurnText(wire, {}, nested, "default")).toBe(body);
  expect(projectTurnText(wire, {}, main, "plan")).toBe(body);
  expect(projectEditText(wire, undefined)).toBe(body);
  const file = "[a.txt](t3-context://v1/file/ctx_1)";
  const image = "![b.png](t3-context://v1/image/ctx_2)";
  for (const draft of [
    file,
    file + "\n" + image,
    "Ultrathink: " + image,
    "本轮不得执行任务、修改文件或派发子任务。  \n",
  ]) {
    expect(projectTurnText(draft, {}, main, "default")).toBe(draft);
    expect(projectEditText(draft, wire)).toBe(draft);
  }
  expect(projectTurnText(file + body, {}, main, "default")).toBe(file + wire);
  const suffixLength = wire.length - body.length;
  const tooLong = "x".repeat(PROVIDER_SEND_TURN_MAX_INPUT_CHARS - suffixLength + 1);
  for (const text of ["/compact", tooLong]) {
    expect(projectTurnText(text, {}, main, "default")).toBe(text);
    expect(projectEditText(text, wire)).toBe(text);
  }
});

it("matches progress across turns only for a complete set of distinct scoped step keys", () => {
  const train = { text: "[task:job7/train] 96/132" };
  const report = { text: "[task:job7/report] Compare results" };
  const key = taskSnapshotKey([train, report]);
  expect(key).toBe("job7/report,job7/train");
  expect(taskSnapshotKey([report, { text: "[task:job7/train] 100/132" }])).toBe(key);
  expect(taskSnapshotKey([train])).not.toBe(key);
  expect(taskSnapshotKey([train, train])).toBeNull();
  expect(taskSnapshotKey([train, { text: "[task:job8/report] Compare results" }])).toBeNull();
  expect(taskSnapshotKey([train, { text: "Compare results" }])).toBeNull();
});

it("keeps a paused agent review attached to its own main chat and batch", () => {
  const review = {
    id: "server-id",
    threadId: "main-chat-a",
    threadMode: "continue",
    creationSource: "mcp",
    title: "Skein · job7",
    prompt: "[skein-review:job7] read progress",
    enabled: false,
  };
  const tasks = [
    { ...review, threadId: "main-chat-b" },
    { ...review, prompt: "unrelated" },
    review,
  ];
  expect(findTaskReview(tasks, "main-chat-a", "job7", "manual")).toBe(review);
  expect(findTaskReview(tasks, "main-chat-a", "job8", "manual")).toBeUndefined();
  expect(
    findTaskReview([{ ...review, threadMode: "new_thread" }], "main-chat-a", "job7", "manual"),
  ).toBeUndefined();
});

it("retires an early Worker alarm without touching a pause, a sibling or a new estimate", () => {
  const review = {
    title: "Skein · train7",
    prompt: taskReviewPrompt("train7", "review-7", "train7/fit"),
    enabled: true,
    updatedAt: "2027-01-01T14:00:00+08:00",
    nextRunAt: "2027-01-01T16:00:00+08:00",
    schedule: { type: "once" as const, runAt: "2027-01-01T16:00:00+08:00" },
  };
  const worker = {
    title: "[task:train7/fit] Train",
    status: "completed" as const,
    origin: "app_owned" as const,
    completedAt: DateTime.makeUnsafe("2027-01-01T15:30:00+08:00"),
  };
  expect(isSupersededReview(review, [worker])).toBe(true);
  const delegated = {
    ...worker,
    childThreadId: child.id,
    title: "[worker:ml] Training",
    prompt: "[task:train7/fit] [worker:ml] Fit",
  };
  expect(isSupersededReview(review, [delegated])).toBe(true);
  expect(
    isSupersededReview(review, [
      { ...delegated, title: worker.title, prompt: "[task:train7/report] [worker:ml] Report" },
    ]),
  ).toBe(false);
  expect(
    isSupersededReview(review, [
      delegated,
      { ...delegated, status: "running", completedAt: null, prompt: "", title: "Renamed" },
    ]),
  ).toBe(false);
  expect(isSupersededReview(review, [{ ...worker, status: "failed" }])).toBe(true);
  expect(isSupersededReview(review, [{ ...worker, title: "[task:train7/report] Compare" }])).toBe(
    false,
  );
  expect(isSupersededReview({ ...review, enabled: false }, [worker])).toBe(false);
  expect(
    isSupersededReview(
      { ...review, updatedAt: "2027-01-01T15:40:00+08:00", nextRunAt: "2027-01-01T17:40:00+08:00" },
      [worker],
    ),
  ).toBe(false);
  expect(
    isSupersededReview(review, [worker, { ...worker, status: "running", completedAt: null }]),
  ).toBe(false);
  expect(isSupersededReview({ ...review, nextRunAt: null }, [worker])).toBe(false);
});
