import { deriveThreadSubagentsOverview } from "@t3tools/client-runtime/state/thread-subagents";
import { EnvironmentId, NodeId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import { useComposerDraftStore } from "~/composerDraftStore";
import { ProjectMemory } from "./ProjectMemory";

it("isolates local notes and only appends to the original draft on request", async () => {
  const threadRef = {
    environmentId: EnvironmentId.make("env"),
    threadId: ThreadId.make("memory-test"),
  };
  const panel = (cwd: string, ref = threadRef) => (
    <ProjectMemory threadRef={ref} cwd={cwd} rows={[]} renderTask={() => null} />
  );
  const drafts = useComposerDraftStore.getState();
  drafts.setPrompt(threadRef, "Original");
  await using screen = await render(panel("/one"));
  await screen.getByRole("button", { name: "Edit" }).first().click();
  await screen.getByRole("textbox", { name: "Project rules" }).fill("Use local fixtures");
  await screen.getByRole("button", { name: "Save" }).click();
  const note = screen.getByText("Use local fixtures");
  await expect.element(note).toBeVisible();
  expect(drafts.getComposerDraft(threadRef)?.prompt).toBe("Original");
  await screen.getByRole("button", { name: "Undo" }).click();
  await expect.element(note).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Edit" }).first().click();
  await screen.getByRole("textbox", { name: "Project rules" }).fill("Use local fixtures");
  await screen.getByRole("button", { name: "Save" }).click();
  const search = screen.getByRole("searchbox");
  await search.fill("unmatched");
  await expect.element(note).not.toBeInTheDocument();
  await search.fill("FIXTURES");
  await expect.element(note).toBeVisible();
  await screen.getByRole("button", { name: "Edit" }).click();
  await screen.getByRole("textbox", { name: "Project rules" }).fill("Updated fixtures");
  await screen.getByRole("button", { name: "Save" }).click();
  await expect.element(screen.getByText("Updated fixtures")).toBeVisible();
  await screen.getByRole("button", { name: "Undo" }).click();
  await expect.element(note).toBeVisible();
  await screen.rerender(panel("/two"));
  await expect.element(note).not.toBeInTheDocument();
  await screen.rerender(
    panel("/one", { ...threadRef, environmentId: EnvironmentId.make("other") }),
  );
  await expect.element(note).not.toBeInTheDocument();
  await screen.rerender(panel("/one", { ...threadRef, threadId: ThreadId.make("other") }));
  await expect.element(note).not.toBeInTheDocument();
  await screen.rerender(panel("/one"));
  await screen.getByRole("button", { name: "Add to draft" }).click();
  expect(drafts.getComposerDraft(threadRef)?.prompt).toBe(
    "Original\n\nProject rules\nUse local fixtures",
  );
});

it("finds native task rows by model, date, status and prompt", async () => {
  const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("main") };
  const date = DateTime.makeUnsafe("2026-06-19T10:00:00.000Z");
  const { rows } = deriveThreadSubagentsOverview({
    currentThreadId: threadRef.threadId,
    shells: [],
    projection: {
      runs: [],
      subagents: [
        {
          id: NodeId.make("worker"),
          threadId: threadRef.threadId,
          runId: RunId.make("run"),
          parentNodeId: NodeId.make("node"),
          origin: "app_owned",
          createdBy: "agent",
          driver: ProviderDriverKind.make("codex"),
          providerInstanceId: ProviderInstanceId.make("codex"),
          providerThreadId: null,
          childThreadId: ThreadId.make("child"),
          nativeTaskRef: null,
          prompt: "Check translations",
          title: "Worker",
          model: "gpt-5.4",
          status: "running",
          result: null,
          startedAt: date,
          completedAt: null,
          updatedAt: date,
        },
      ],
    },
  });
  await using screen = await render(
    <ProjectMemory
      threadRef={threadRef}
      cwd="/one"
      rows={rows}
      renderTask={(row) => <span>{row.childThreadId}</span>}
    />,
  );
  const search = screen.getByRole("searchbox");
  for (const query of ["GPT-5.4", "running", "2026-06-19", "translations"]) {
    await search.fill(query);
    await expect.element(screen.getByText("child")).toBeVisible();
  }
  await search.fill("unmatched");
  await expect.element(screen.getByText("child")).not.toBeInTheDocument();
});
