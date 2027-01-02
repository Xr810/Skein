import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { createInsightHistory } from "@t3tools/client-runtime/state/insight-history";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentPresentations } from "./presentation";
import { environmentSession } from "./session";

const history = createInsightHistory(
  connectionAtomRuntime,
  environmentPresentations.presentationsAtom,
  environmentSession.sessionStateAtom,
);

export function useInsightHistory(
  start: number,
  end: number,
  selected: ReadonlySet<EnvironmentId> | null,
) {
  const sources = useAtomValue(history.view({ start, end, selected }));
  const bump = useAtomSet(history.generation);
  const clear = useAtomSet(history.clear);
  return { sources, refresh: () => bump((value) => (value ?? 0) + 1), clear: () => clear() };
}
