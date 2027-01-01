import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { useQuietThreadShell } from "~/state/entities";
import { useUiStateStore } from "~/uiStateStore";
import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import { resolveThreadLastVisitedAt } from "./Sidebar.logic";

export function ThreadUnreadDot({ threadRef }: { threadRef: ScopedThreadRef }) {
  const shell = useQuietThreadShell(threadRef);
  const visit = useUiStateStore(
    (state) => state.threadLastVisitedAtById[scopedThreadKey(threadRef)],
  );
  const gt = useGT();
  if (
    !shell ||
    !hasUnseenCompletion({
      ...shell,
      lastVisitedAt: resolveThreadLastVisitedAt(shell.lastVisitedAt, visit),
    })
  )
    return null;
  return (
    <span role="img" aria-label={gt`Unread`} className="size-1.5 shrink-0 rounded-full bg-info" />
  );
}
