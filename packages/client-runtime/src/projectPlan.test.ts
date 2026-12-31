import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";
import { projectTurnText, projectMessageBody, projectEditText } from "./projectPlan.ts";
import { v2ThreadShell } from "./state/orchestrationV2TestFixtures.ts";

const child = { id: ThreadId.make("prior-child") };
it("applies the delegation preference only to normal top-level project messages", () => {
  const body = "Implement the importer and verify it independently";
  const wire = projectTurnText(body, {}, v2ThreadShell, "default");
  expect(wire).toContain("delegate_task");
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
