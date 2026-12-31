import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import {
  mainChatCommands,
  MAIN_CHAT_MODEL,
  MAIN_CHAT_TITLE,
} from "@t3tools/client-runtime/operations/projects";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { getMessages, msg } from "gt-react";
import { toastManager, stackedThreadToast } from "../components/ui/toast";
import { resolveStorage } from "../lib/storage";
import { serverEnvironment } from "./server";
import { threadEnvironment } from "./threads";

const starting = new Set<string>();
export function isStartingMainChat(ref: ScopedProjectRef) {
  return starting.has(scopedProjectKey(ref));
}

export async function startMainChat(registry: AtomRegistry.AtomRegistry, ref: ScopedProjectRef) {
  const { environmentId, projectId } = ref;
  const key = scopedProjectKey(ref);
  if (starting.has(key)) return;
  starting.add(key);
  try {
    const providers = registry.get(serverEnvironment.providersValueAtom(environmentId)) ?? [];
    const commands = mainChatCommands(projectId, providers);
    if (!commands) {
      const m = await getMessages();
      throw new Error(
        m(msg`${{ provider: `Claude (${MAIN_CHAT_MODEL})` }} provider is unavailable.`),
      );
    }
    const started = await runAtomCommand(
      registry,
      threadEnvironment.startTurn,
      { environmentId, input: commands.start },
      { reportFailure: false },
    );
    if (started._tag === "Failure") throw squashAtomCommandFailure(started);
    await pinMainChat(registry, ref, commands.pin);
  } catch (error) {
    await reportFailure(error, false, () => startMainChat(registry, ref));
  } finally {
    starting.delete(key);
  }
}

async function pinMainChat(
  registry: AtomRegistry.AtomRegistry,
  ref: ScopedProjectRef,
  input: NonNullable<ReturnType<typeof mainChatCommands>>["pin"],
) {
  try {
    const pinned = await runAtomCommand(
      registry,
      threadEnvironment.pin,
      { environmentId: ref.environmentId, input },
      { reportFailure: false },
    );
    if (pinned._tag === "Failure") throw squashAtomCommandFailure(pinned);
  } catch (error) {
    await reportFailure(error, true, () => pinMainChat(registry, ref, input));
  }
}

async function reportFailure(error: unknown, pinning: boolean, retry: () => Promise<void>) {
  const m = await getMessages();
  const toastId = toastManager.add(
    stackedThreadToast({
      type: "error",
      title: `${MAIN_CHAT_TITLE} · ${pinning ? m(msg("Failed to pin thread")) : m(msg("Could not start thread"))}`,
      description: error instanceof Error ? error.message : String(error),
      actionProps: {
        children: m(msg("Retry")),
        onClick: () => {
          toastManager.close(toastId);
          void retry();
        },
      },
    }),
  );
}

// Only a clone requested by this frontend can opt in. The server can reuse an old project ID.
const pending = resolveStorage(typeof window === "undefined" ? null : window.localStorage);
const cloneKey = (ref: ScopedProjectRef) => `skein:main-chat:clone:${scopedProjectKey(ref)}`;

export function isPendingMainChatClone(ref: ScopedProjectRef) {
  return pending.getItem(cloneKey(ref)) === "1";
}

export function markMainChatClone(ref: ScopedProjectRef) {
  pending.setItem(cloneKey(ref), "1");
}

export function finishMainChatClone(registry: AtomRegistry.AtomRegistry, ref: ScopedProjectRef) {
  const key = cloneKey(ref);
  if (pending.getItem(key) !== "1") return;
  pending.removeItem(key);
  void startMainChat(registry, ref);
}
