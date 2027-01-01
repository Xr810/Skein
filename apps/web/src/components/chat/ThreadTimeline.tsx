import { useNowMinute } from "~/hooks/useNowMinute";
import { useGT, useLocale } from "gt-react";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { BlocksIcon, ListChecksIcon } from "lucide-react";
import { readLocalStorageValue } from "~/hooks/useLocalStorage";
import { projectGoalsKey } from "./projectGoals";
import { Button } from "../ui/button";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import { mainChatReadyReply } from "@t3tools/client-runtime/user-message";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { type ComponentProps, useLayoutEffect } from "react";
import { useIncrementalTimelineEntries } from "../../hooks/useIncrementalTimelineEntries";
import type { TimelineEntriesInput, TimelineEntry } from "../../session-logic";
import { useThreadNodes, useTimelineVisibleTurnItems } from "../../state/entities";
import {
  peekRememberedThreadTimeline,
  rememberReadyThreadTimeline,
  resolveThreadSwitchTimeline,
  timelineHasEphemeralPreviewUrls,
} from "../ChatView.logic";
import { FileLinkOpenerContext } from "../files/fileLinkOpener";
import { openFileLinkFromChat } from "../files/FilePreviewDialog";
import { MessagesTimeline } from "./MessagesTimeline";

/**
 * The timeline with the streamed text. ChatView reads the thread through its quiet
 * atoms, which hold through text deltas; this reads the live turn items, so a
 * reasoning delta re-renders the timeline without re-rendering ChatView. Streamed
 * assistant text reaches only its own row, through useAssistantMessageText.
 */
export function ThreadTimeline({
  threadDetailRef,
  projectWelcome,
  entriesInput,
  draftEntries,
  activeThreadKey,
  syncing,
  detailLoading,
  ...timelineProps
}: Omit<ComponentProps<typeof MessagesTimeline>, "timelineEntries" | "mainChatReplyId" | "runs"> & {
  projectWelcome?: WelcomeActions | undefined;
  runs: ReadonlyArray<OrchestrationV2Run>;
  /** Null until the thread's detail may load; see resolveThreadDetailRef. */
  threadDetailRef: ScopedThreadRef | null;
  /** Without the nodes: every tool call replaces them, so the timeline reads them itself. */
  entriesInput: Omit<TimelineEntriesInput, "visibleTurnItems" | "nodes">;
  /** A local draft's optimistic rows; null for a server thread. */
  draftEntries: ReadonlyArray<TimelineEntry> | null;
  activeThreadKey: string | null;
  syncing: boolean;
  detailLoading: boolean;
}) {
  const visibleTurnItems = useTimelineVisibleTurnItems(threadDetailRef);
  const nodes = useThreadNodes(threadDetailRef);
  const remembered = peekRememberedThreadTimeline<ReadonlyArray<TimelineEntry>>(activeThreadKey);
  const serverEntries = useIncrementalTimelineEntries(
    activeThreadKey,
    {
      ...entriesInput,
      nodes,
      visibleTurnItems,
    },
    remembered,
  );
  const entries = draftEntries ?? serverEntries;
  const displayedEntries = resolveThreadSwitchTimeline({
    loading: entries.length === 0 && syncing,
    activeThreadKey,
    nextEntries: entries,
    rememberedForActive: remembered,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stores the committed ready timeline in the module-level cache used during thread switches
  useLayoutEffect(() => {
    if (detailLoading || entries.length === 0 || timelineHasEphemeralPreviewUrls(entries)) {
      return;
    }
    rememberReadyThreadTimeline({ threadKey: activeThreadKey, entries });
  }, [activeThreadKey, detailLoading, entries]);
  const first = timelineProps.runs[0];
  const readyReply = mainChatReadyReply(threadDetailRef?.threadId, first, visibleTurnItems);
  if (
    projectWelcome &&
    threadDetailRef &&
    readyReply &&
    first &&
    timelineProps.runs.length === 1 &&
    !timelineProps.isWorking &&
    !displayedEntries.some(
      (entry) =>
        entry.kind === "message" &&
        entry.message.id !== first.userMessageId &&
        entry.message.id !== readyReply,
    )
  ) {
    return (
      <ProjectWelcome
        {...projectWelcome}
        started={first.requestedAt}
        goalsKey={projectGoalsKey(threadDetailRef, timelineProps.workspaceRoot ?? "")}
      />
    );
  }
  return (
    <FileLinkOpenerContext value={openFileLinkFromChat}>
      <MessagesTimeline
        {...timelineProps}
        syncing={syncing}
        timelineEntries={displayedEntries}
        mainChatReplyId={readyReply}
      />
    </FileLinkOpenerContext>
  );
}

type WelcomeActions = { title: string; onPlan: (text: string) => void; onTools: () => void };

function ProjectWelcome({
  title,
  onPlan,
  onTools,
  started,
  goalsKey,
}: WelcomeActions & { started: DateTime.Utc; goalsKey: string }) {
  const gt = useGT();
  const locale = useLocale();
  const date = DateTime.toDateUtc(started);
  const time = date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  const day =
    date.toDateString() === new Date(useNowMinute()).toDateString()
      ? gt`Today`
      : date.toLocaleDateString(locale);
  return (
    <div className="mx-auto w-full max-w-3xl overflow-y-auto px-6 pt-4 pb-36 sm:px-10">
      <div className="mb-8 flex items-center gap-3 text-xs text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
        <time dateTime={date.toISOString()}>
          {day} {time}
        </time>
      </div>
      <p className="text-base leading-relaxed wrap-anywhere">{gt`Welcome! Let’s get started on ${{ title }}. Here are a few ways to begin.`}</p>
      <div className="mt-3 flex flex-wrap gap-3">
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            const goal = readLocalStorageValue(goalsKey, "", Schema.String);
            onPlan(
              goal
                ? gt`Help me make a plan for this goal: ${{ goal }}`
                : gt`Help me make a plan for ${{ title }}.`,
            );
          }}
        >
          <ListChecksIcon />
          {gt`Make a plan`}
        </Button>
        <Button variant="secondary" size="sm" onClick={onTools}>
          <BlocksIcon />
          {gt`Use my tools`}
        </Button>
      </div>
    </div>
  );
}
