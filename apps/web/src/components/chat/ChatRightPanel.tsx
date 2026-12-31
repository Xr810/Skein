import { useState } from "react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { previewRuntimeTabId } from "../../browser/previewRuntimeTabId";
import { usePreviewPanelInlineSize } from "../../hooks/usePreviewPanelInlineSize";
import { useThreadPreviewState } from "../../previewStateStore";
import { RightPanelSheet } from "../RightPanelSheet";
import { ProjectPanelContext, RightPanelTabs, type RightPanelTabsProps } from "../RightPanelTabs";

type ChatRightPanelProps = Omit<
  RightPanelTabsProps,
  | "mode"
  | "inlineSize"
  | "maximized"
  | "previewSessions"
  | "desktopByTabId"
  | "previewRuntimeTabId"
  | "widthStorageKey"
> & {
  readonly threadRef: ScopedThreadRef;
  readonly sheet: boolean;
  readonly maximized: boolean;
  readonly workspaceLayoutElement: HTMLElement | null;
  readonly widthStorageKey: string | undefined;
  readonly sheetAnimationDurationMs: number;
  readonly onCloseSheet: () => void;
};

/**
 * The right panel, inline beside the chat column or as a sheet on narrow
 * layouts. Resize drag width and browser preview session state live here rather
 * than in ChatView so frequent updates stay localized to the panel.
 */
export function ChatRightPanel(props: ChatRightPanelProps) {
  const {
    threadRef,
    sheet,
    workspaceLayoutElement,
    widthStorageKey,
    sheetAnimationDurationMs,
    onCloseSheet,
    maximized,
    layoutControls,
    ...tabs
  } = props;
  const inlineSize = usePreviewPanelInlineSize({
    container: workspaceLayoutElement,
    defaultWidth: tabs.projectOverview ? Math.round(window.innerWidth * 0.32) : undefined,
    widthStorageKey,
  });
  const previewState = useThreadPreviewState(threadRef);
  const resolvePreviewRuntimeTabId = (tabId: string) =>
    previewRuntimeTabId(threadRef, previewState.serverEpoch, tabId);
  const [view, setView] = useState({ scope: tabs.selectionScope, section: "tasks" });
  const panel = (
    <RightPanelTabs
      {...tabs}
      mode={sheet ? "sheet" : "inline"}
      maximized={!sheet && maximized}
      inlineSize={inlineSize}
      layoutControls={sheet ? layoutControls : undefined}
      previewSessions={previewState.sessions}
      desktopByTabId={previewState.desktopByTabId}
      previewRuntimeTabId={resolvePreviewRuntimeTabId}
    />
  );
  return (
    <ProjectPanelContext
      value={
        tabs.projectOverview
          ? {
              section: view.scope === tabs.selectionScope ? view.section : "tasks",
              setSection: (section) => setView({ scope: tabs.selectionScope, section }),
            }
          : null
      }
    >
      {sheet ? (
        <RightPanelSheet
          animationDurationMs={sheetAnimationDurationMs}
          open={tabs.open === true}
          onClose={onCloseSheet}
        >
          {panel}
        </RightPanelSheet>
      ) : (
        panel
      )}
    </ProjectPanelContext>
  );
}
