import { createSourceControlEnvironmentAtoms } from "@t3tools/client-runtime/state/source-control";

import { connectionAtomRuntime } from "../connection/runtime";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { markMainChatClone, finishMainChatClone } from "./mainChat";

const commands = createSourceControlEnvironmentAtoms(connectionAtomRuntime);
export const sourceControlEnvironment: typeof commands = {
  ...commands,
  startProjectClone: {
    ...commands.startProjectClone,
    run: (registry, target) =>
      commands.startProjectClone.run(registry, target).pipe(
        Effect.tap(({ projectId }) =>
          Effect.sync(() => {
            if (projectId !== target.input.projectId) return;
            const { environmentId } = target;
            const ref = { environmentId, projectId };
            markMainChatClone(ref);
            // The completion event can beat the start reply for a small repository.
            const clones = registry.get(commands.projectClones({ environmentId, input: {} }));
            if (
              AsyncResult.getOrElse(clones, () => []).some(
                (clone) => clone.projectId === projectId && clone.phase === "done",
              )
            )
              finishMainChatClone(registry, ref);
          }),
        ),
      ),
  },
};
