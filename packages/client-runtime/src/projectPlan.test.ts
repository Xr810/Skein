import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";
import { initialProjectPlan, projectPlanPrompt, reusableProjectChildren } from "./projectPlan.ts";
import { v2ThreadShell } from "./state/orchestrationV2TestFixtures.ts";

const child = { id: ThreadId.make("prior-child") };
const plan = { ...initialProjectPlan, task: "Update the panel", childId: child.id };

it("only offers direct interactive children for a follow-up", () => {
  const parent = ThreadId.make("main");
  const direct = {
    ...v2ThreadShell,
    id: child.id,
    creationSource: "mcp",
    lineage: { parentThreadId: parent, rootThreadId: parent, relationshipToParent: "subagent" },
  } as const;
  expect(
    reusableProjectChildren(parent, [
      direct,
      { ...direct, creationSource: "provider" },
      { ...direct, lineage: { ...direct.lineage, relationshipToParent: "fork" } },
      { ...direct, lineage: { ...direct.lineage, parentThreadId: child.id } },
      { ...direct, archivedAt: direct.createdAt },
      { ...direct, deletedAt: direct.createdAt },
    ]),
  ).toEqual([direct]);
});

it("keeps delegation, continuation and model instructions out of planning requests", () => {
  const prompt = projectPlanPrompt(plan, "plan", [child], "selected model");
  expect(prompt).toContain("本轮不得执行任务");
  expect(prompt).not.toMatch(/delegate_task|t3_thread_send|prior-child|selected model/);
});

it("never silently starts a replacement when a selected child or model becomes unavailable", () => {
  expect(projectPlanPrompt(plan, "confirm", [])).toBeNull();
  expect(projectPlanPrompt(plan, "confirm", [child], null)).toBeNull();
  const prompt = projectPlanPrompt(plan, "confirm", [child], "selected model");
  expect(prompt).toContain("t3_thread_send");
  expect(prompt).toContain(child.id);
  expect(prompt).toContain("selected model");
  expect(prompt).not.toContain("delegate_task");
});

it("allows planning at capacity but holds execution drafts until a worker finishes", () => {
  expect(projectPlanPrompt(plan, "plan", [child], undefined, 3)).toBeTruthy();
  expect(projectPlanPrompt(plan, "confirm", [child], undefined, 3)).toBeNull();
  expect(projectPlanPrompt(plan, "confirm", [child], undefined, 2)).toBeTruthy();
});
