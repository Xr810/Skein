import { createEnvironmentQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import {
  completedCompactions,
  mergeCompactions,
  readCompactionHistory,
} from "@t3tools/client-runtime/state/threads";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { connectionAtomRuntime } from "../connection/runtime";
import {
  useQuietThreadVisibleTurnItemsValue,
  useThreadError,
  useThreadHistory,
  useThreadStatus,
} from "../state/entities";
import { useEnvironmentQuery } from "../state/query";

const historyAtom = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "compaction-history",
  staleTimeMs: 5 * 60_000,
  execute: readCompactionHistory,
});

export function useCompactionHistory(threadRef: ScopedThreadRef | null, enabled: boolean) {
  const ref = enabled ? threadRef : null;
  const visible = useQuietThreadVisibleTurnItemsValue(ref, completedCompactions);
  const meta = useThreadHistory(ref);
  const status = useThreadStatus(ref);
  const error = useThreadError(ref);
  // The newest gap's cursor also reaches all older gaps and the original top of the window.
  const cursor = meta.gaps?.at(-1)?.cursor ?? meta.historyCursor;
  const query = useEnvironmentQuery(
    ref && status === "live" && cursor !== null
      ? historyAtom({ environmentId: ref.environmentId, input: { threadId: ref.threadId, cursor } })
      : null,
  );
  const isError =
    ref !== null &&
    (status === "deleted" ||
      error !== null ||
      (meta.hasMoreHistory && cursor === null) ||
      query.error !== null);
  return {
    history: mergeCompactions(query.data ?? [], visible),
    isLoading:
      ref !== null && !isError && (status !== "live" || (cursor !== null && !query.isSuccess)),
    isError,
  };
}
