import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { mainChatThreadId } from "@t3tools/client-runtime/operations/projects";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { AnyRouter } from "@tanstack/react-router";
import {
  composerTargetKey,
  useComposerDraftStore,
  composerDraftHasUserContent,
  type DraftId,
} from "../composerDraftStore";
import { hasPendingKeys } from "../components/chat/pendingKeys";
import { countPreparingComposerImages } from "../components/chat/preparingComposerImages";
import { readThreadShell, waitForThreadShell } from "../state/entities";
import { isStartingMainChat, isPendingMainChatClone } from "../state/mainChat";
import { buildThreadRouteParams, resolveThreadRouteTarget } from "../threadRoutes";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentThreadShells } from "../state/threads";

export function captureProjectLanding(router: AnyRouter) {
  const pathname = router.latestLocation.pathname;
  const current = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
  const target = current?.kind === "server" ? current.threadRef : current?.draftId;
  const read = () => target && useComposerDraftStore.getState().getComposerDraft(target);
  const before = read();
  return () => {
    if (router.latestLocation.pathname !== pathname) return false;
    if (!target) return true;
    const key = composerTargetKey(target);
    const after = read();
    return (
      !hasPendingKeys(key) &&
      !countPreparingComposerImages(key) &&
      (after === before || !composerDraftHasUserContent(after))
    );
  };
}

export async function openProjectMainChat(
  router: AnyRouter,
  project: ScopedProjectRef,
  current: () => boolean,
  replace = false,
) {
  const ref = scopeThreadRef(project.environmentId, mainChatThreadId(project.projectId));
  if (isStartingMainChat(project) && !readThreadShell(ref))
    await waitForThreadShell(ref, 3000).catch(() => false);
  const shell = readThreadShell(ref);
  if (!shell || shell.projectId !== project.projectId || shell.archivedAt !== null || !current())
    return null;
  await router.navigate({
    to: "/$environmentId/$threadId",
    params: buildThreadRouteParams(ref),
    replace,
  });
  return ref;
}

// A clone can finish after the empty project draft is already on screen.
export function followMainChatClone(
  router: AnyRouter,
  project: ScopedProjectRef,
  draftId: DraftId,
) {
  const ref = scopeThreadRef(project.environmentId, mainChatThreadId(project.projectId));
  if (!isPendingMainChatClone(project) && !isStartingMainChat(project) && !readThreadShell(ref))
    return;
  const stopRoute = router.subscribe("onBeforeNavigate", () => stop());
  const stopShell = appAtomRegistry.subscribe(environmentThreadShells.threadShellAtom(ref), check);
  function stop() {
    stopRoute();
    stopShell();
  }
  function check() {
    if (!readThreadShell(ref)) return;
    stop();
    const target = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
    const state = useComposerDraftStore.getState();
    const draft = state.getDraftSession(draftId);
    if (
      target?.kind !== "draft" ||
      target.draftId !== draftId ||
      draft?.projectId !== project.projectId ||
      draft.environmentId !== project.environmentId ||
      draft.promotedTo ||
      composerDraftHasUserContent(state.getComposerDraft(draftId))
    )
      return;
    void openProjectMainChat(router, project, captureProjectLanding(router), true);
  }
  check();
}
