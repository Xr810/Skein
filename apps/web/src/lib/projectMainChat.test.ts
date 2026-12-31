import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";
import { useComposerDraftStore } from "../composerDraftStore";
import { toastManager } from "../components/ui/toast";
import {
  isPendingMainChatClone,
  markMainChatClone,
  finishMainChatClone,
  startMainChat,
  isStartingMainChat,
} from "../state/mainChat";
import { captureProjectLanding } from "./projectMainChat";

const project = {
  environmentId: EnvironmentId.make("local"),
  projectId: ProjectId.make("example"),
};
it("leaves focus on the current conversation when text or the route changes during creation", async () => {
  const root = createRootRoute();
  const thread = createRoute({ getParentRoute: () => root, path: "/$environmentId/$threadId" });
  const router = createRouter({
    routeTree: root.addChildren([thread]),
    history: createMemoryHistory({ initialEntries: ["/local/first"] }),
  });
  await router.load();
  const current = captureProjectLanding(router);
  expect(current()).toBe(true);
  const ref = { environmentId: project.environmentId, threadId: ThreadId.make("first") };
  const store = useComposerDraftStore.getState();
  store.setPrompt(ref, "keep my draft");
  expect(current()).toBe(false);
  const next = captureProjectLanding(router);
  expect(next()).toBe(true);
  await router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: "local", threadId: "second" },
  });
  expect(next()).toBe(false);
  expect(store.getComposerDraft(ref)?.prompt).toBe("keep my draft");
  store.setPrompt(ref, "");
});
it("does not consume a clone marker for a different environment", () => {
  markMainChatClone(project);
  const remote = { ...project, environmentId: EnvironmentId.make("remote") };
  finishMainChatClone(AtomRegistry.make(), remote);
  expect(isPendingMainChatClone(remote)).toBe(false);
  expect(isPendingMainChatClone(project)).toBe(true);
});
it("reports a retriable error once when Claude is unavailable during overlapping launches", async () => {
  const registry = AtomRegistry.make();
  const notices: unknown[] = [];
  const unsubscribe = toastManager[" subscribe"]((event) => notices.push(event));
  try {
    const launch = startMainChat(registry, project);
    expect(isStartingMainChat(project)).toBe(true);
    await Promise.all([launch, startMainChat(registry, project)]);
    expect(isStartingMainChat(project)).toBe(false);
    expect(notices).toHaveLength(1);
    expect(JSON.stringify(notices)).toContain("claude-opus-5-6");
    expect(JSON.stringify(notices)).toContain("Retry");
  } finally {
    unsubscribe();
  }
});
