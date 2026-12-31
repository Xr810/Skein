import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import { useComposerDraftStore } from "~/composerDraftStore";
import { ProjectPlan } from "./ProjectPlan";

it("keeps a task plan local and protects the current main thread draft", async () => {
  const threadRef = {
    environmentId: EnvironmentId.make("env"),
    threadId: ThreadId.make("plan-test"),
  };
  const drafts = useComposerDraftStore.getState();
  drafts.setPrompt(threadRef, "Unsent");
  await using screen = await render(<ProjectPlan threadRef={threadRef} />);
  const task = screen.getByRole("textbox", { name: "Task plan" });
  const plan = screen.getByRole("button", { name: "Draft plan request" });
  const confirm = screen.getByRole("button", { name: "Confirm and draft" });
  await task.fill("Refactor");
  await expect.element(plan).toBeDisabled();
  await expect.element(confirm).toBeDisabled();
  expect(drafts.getComposerDraft(threadRef)?.prompt).toBe("Unsent");
  await screen.rerender(
    <ProjectPlan threadRef={{ ...threadRef, environmentId: EnvironmentId.make("other") }} />,
  );
  await expect.element(task).toHaveValue("");
  await screen.rerender(<ProjectPlan threadRef={threadRef} modelHint={null} />);
  await expect.element(task).toHaveValue("Refactor");
  drafts.setPrompt(threadRef, "");
  await expect.element(confirm).toBeDisabled();
  await plan.click();
  expect(drafts.getComposerDraft(threadRef)?.prompt).toContain("只提供方案");
  drafts.setPrompt(threadRef, "");
  await screen.rerender(<ProjectPlan threadRef={threadRef} runningWorkers={3} />);
  await expect.element(plan).toBeEnabled();
  await expect.element(confirm).toBeDisabled();
  await screen.rerender(
    <ProjectPlan threadRef={threadRef} runningWorkers={2} modelHint="Review model" />,
  );
  await confirm.click();
  expect(drafts.getComposerDraft(threadRef)?.prompt).toContain("Review model");
  await expect.element(confirm).toBeDisabled();
});
