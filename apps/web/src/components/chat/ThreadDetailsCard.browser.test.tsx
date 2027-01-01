import { RegistryContext } from "@effect/atom-react";
import { StrictMode } from "react";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";
import { act, render } from "../../../test/render";
import { environmentCatalog } from "../../connection/catalog";
import { useRightPanelStore } from "../../rightPanelStore";
import { environmentPresentations } from "../../state/presentation";
import { primaryServerSettingsAtom, serverEnvironment } from "../../state/server";
import { PopoverCreateHandle } from "../ui/popover";
import { ChatCanvasContext } from "./ChatCanvasContext";
import { resolveChatCanvasLayout } from "./chatCanvasLayout";
import { ThreadDetailsBlocks } from "./ThreadDetailsBlocks";
import { ThreadDetailsCard } from "./ThreadDetailsCard";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { ThreadDetailsUsage } from "./ThreadDetailsUsage";

vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: () => ({ data: null, error: null }) as never,
}));
const threadB: ScopedThreadRef = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread-b"),
};
const container = { width: 1200, height: 800 };
const placement = { x: 908, y: 0, right: 12, width: 280, height: 400 } as const;

function setup() {
  useRightPanelStore.setState({ threadPanelVisibilityByThreadKey: {} });
  const anchor = document.createElement("div");
  document.body.append(anchor);
  return {
    anchor: { current: anchor },
    handle: PopoverCreateHandle(),
    [Symbol.dispose]: () => anchor.remove(),
  };
}

function Card({
  threadRef,
  inline,
  fixture,
  rows = 1,
  automationRows = 0,
  serverOverflowRows = 0,
  issueListRows = 0,
}: {
  threadRef: ScopedThreadRef;
  inline: boolean;
  fixture: ReturnType<typeof setup>;
  /** Rows of 100px shown at full density. Compact always takes 50px. */
  rows?: number;
  /** Rows of 100px in an automations list shown at full density. */
  automationRows?: number;
  /** Rows of 100px that expanded server lists add, which density ignores. */
  serverOverflowRows?: number;
  /** Rows of 100px that expanded linked issues add, which density ignores. */
  issueListRows?: number;
}) {
  return (
    // The web root renders in StrictMode, which re-runs ref callbacks on every mount.
    <StrictMode>
      <ChatCanvasContext
        value={{
          container,
          lane: { padding: 48, minChatWidth: 640 },
          layout: resolveChatCanvasLayout({ container, preview: null }),
          previewKey: null,
          measureDetailsCard: () => {},
          detailsCardTopInset: 0,
          preferredDetailsCard: placement,
          detailsCardPlacement: inline ? placement : null,
        }}
      >
        <ThreadDetailsCard
          threadRef={threadRef}
          anchor={fixture.anchor}
          handle={fixture.handle}
          contentKey={String(rows)}
        >
          {(density) => (
            <>
              <p style={{ height: density === "full" ? rows * 100 : 50 }}>
                Details for {threadRef.threadId}
              </p>
              <button type="button" aria-roledescription="sortable" aria-pressed="false">
                Grip
              </button>
              {density === "full" && automationRows > 0 ? (
                <section data-thread-automations-panel style={{ height: automationRows * 100 }} />
              ) : null}
              {density === "full" && serverOverflowRows > 0 ? (
                <div
                  data-thread-details-server-overflow
                  style={{ height: serverOverflowRows * 100 }}
                />
              ) : null}
              {issueListRows > 0 ? (
                <div data-thread-details-issue-list style={{ height: issueListRows * 100 }} />
              ) : null}
            </>
          )}
        </ThreadDetailsCard>
      </ChatCanvasContext>
    </StrictMode>
  );
}

it("reopens after a normal close", async () => {
  using fixture = setup();
  await using _screen = await render(<Card threadRef={threadB} inline={false} fixture={fixture} />);
  const setOpen = (open: boolean) =>
    act(() => useRightPanelStore.getState().setThreadPanelOpen(threadB, "popover", open));
  await setOpen(true);
  await expect.element(page.getByText("Details for thread-b")).toBeVisible();
  await setOpen(false);
  await expect.element(page.getByText("Details for thread-b")).not.toBeInTheDocument();
  await setOpen(true);
  await expect.element(page.getByText("Details for thread-b")).toBeVisible();
});

const HOUR = 3_600_000;
const FIXED_NOW = Date.parse("2099-01-01T12:00:00.000Z");
const CHECKED_AT = "2099-01-01T11:59:00.000Z";

function makeUsageWindow(
  overrides: Partial<ServerProviderUsageWindow> &
    Pick<ServerProviderUsageWindow, "id" | "kind" | "label" | "usedPercent">,
): ServerProviderUsageWindow {
  return {
    windowDurationMins: overrides.kind === "weekly" ? 7 * 24 * 60 : 5 * 60,
    resetsAt: new Date(FIXED_NOW + (overrides.kind === "weekly" ? 78 : 2.5) * HOUR).toISOString(),
    ...overrides,
  };
}

function makeProvider(
  driver: string,
  windows: readonly ServerProviderUsageWindow[],
): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(driver),
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated", email: "user@example.com" },
    checkedAt: CHECKED_AT,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: { checkedAt: CHECKED_AT, windows },
  };
}

it("keeps full density, running servers, and workspace rows visible at 540px with a five-agent usage list", async () => {
  using fixture = setup();
  const envId = EnvironmentId.make("server");
  const threadRef: ScopedThreadRef = {
    environmentId: envId,
    threadId: ThreadId.make("thread-docker"),
  };
  const providers = [
    makeProvider("codex", [
      makeUsageWindow({ id: "codex-5h", kind: "session", label: "Session", usedPercent: 45 }),
      makeUsageWindow({ id: "codex-7d", kind: "weekly", label: "Weekly", usedPercent: 68 }),
    ]),
    makeProvider("claudeAgent", [
      makeUsageWindow({ id: "claude-5h", kind: "session", label: "Session", usedPercent: 20 }),
      makeUsageWindow({ id: "claude-7d", kind: "weekly", label: "Weekly", usedPercent: 36 }),
    ]),
    makeProvider("cursor", [
      makeUsageWindow({
        id: "autoPercentUsed",
        kind: "monthly",
        label: "Cursor Models",
        windowDurationMins: 7 * 24 * 60,
        resetsAt: new Date(FIXED_NOW + 51 * HOUR).toISOString(),
        usedPercent: 10,
      }),
    ]),
    makeProvider("opencode", [
      makeUsageWindow({
        id: "opencode-7d",
        kind: "weekly",
        label: "Go weekly",
        usedPercent: 92,
      }),
    ]),
    makeProvider("antigravity", [
      makeUsageWindow({ id: "ag-5h", kind: "session", label: "Session", usedPercent: 2 }),
      makeUsageWindow({ id: "ag-7d", kind: "weekly", label: "Weekly", usedPercent: 1 }),
      makeUsageWindow({
        id: "ag-3p-5h",
        kind: "session",
        label: "Claude and GPT session",
        usedPercent: 0,
      }),
      makeUsageWindow({
        id: "ag-3p-7d",
        kind: "weekly",
        label: "Claude and GPT weekly",
        usedPercent: 12,
      }),
    ]),
  ];

  const providersAtom = serverEnvironment.providersValueAtom(envId);
  const presentationsAtom = environmentPresentations.presentationsWithProvidersAtom;
  const registry = AtomRegistry.make({
    initialValues: [
      Atom.initialValue(
        environmentCatalog.catalogAtom,
        AsyncResult.success({ isReady: true, entries: new Map() }),
        { skipInitialRun: true },
      ),
      Atom.initialValue(primaryServerSettingsAtom, DEFAULT_SERVER_SETTINGS, {
        skipInitialRun: true,
      }),
      Atom.initialValue(providersAtom, providers, { skipInitialRun: true }),
      Atom.initialValue(
        presentationsAtom,
        new Map([
          [
            envId,
            {
              entry: { target: { label: "Server" } },
              serverConfig: { providers },
            },
          ],
        ]) as never,
        { skipInitialRun: true },
      ),
    ],
  });
  registry.mount(environmentCatalog.catalogAtom);
  registry.mount(primaryServerSettingsAtom);
  registry.mount(providersAtom);
  registry.mount(presentationsAtom);

  const tallPlacement = { x: 938, y: 12, right: 12, width: 250, height: 540 } as const;
  const seenDensities: string[] = [];

  try {
    await using screen = await render(
      <StrictMode>
        <RegistryContext.Provider value={registry}>
          <ChatCanvasContext
            value={{
              container,
              lane: { padding: 48, minChatWidth: 640 },
              layout: resolveChatCanvasLayout({ container, preview: null }),
              previewKey: null,
              measureDetailsCard: () => {},
              detailsCardTopInset: 0,
              preferredDetailsCard: tallPlacement,
              detailsCardPlacement: tallPlacement,
            }}
          >
            <ThreadDetailsCard
              threadRef={threadRef}
              anchor={fixture.anchor}
              handle={fixture.handle}
              contentKey="five-agents-one-server"
            >
              {(density) => {
                seenDensities.push(density);
                return (
                  <div className="group/details-items">
                    <ThreadDetailsBlocks
                      order={[
                        "environment",
                        "workspace",
                        "openIn",
                        "scripts",
                        "branch",
                        "repositories",
                        "servers",
                        "usage",
                      ]}
                      blocks={{
                        environment:
                          density === "full" ? (
                            <ThreadDetailsControl size="sm" variant="ghost" part="row">
                              Server
                            </ThreadDetailsControl>
                          ) : null,
                        workspace:
                          density === "full" ? (
                            <ThreadDetailsControl size="sm" variant="ghost" part="row">
                              Local workspace
                            </ThreadDetailsControl>
                          ) : null,
                        openIn:
                          density !== "essential" ? (
                            <ThreadDetailsControl size="sm" variant="ghost" part="row">
                              Open in Cursor
                            </ThreadDetailsControl>
                          ) : null,
                        scripts: (
                          <ThreadDetailsControl size="sm" variant="ghost" part="row">
                            Add project script
                          </ThreadDetailsControl>
                        ),
                        branch: (
                          <ThreadDetailsControl size="sm" variant="ghost" part="row">
                            main
                          </ThreadDetailsControl>
                        ),
                        git: null,
                        repositories:
                          density !== "essential" ? (
                            <ThreadDetailsControl size="sm" variant="ghost" part="row">
                              ple-harness
                            </ThreadDetailsControl>
                          ) : null,
                        servers:
                          density === "full" ? (
                            <ThreadDetailsSection
                              headingId="thread-details-servers-heading"
                              title="Servers"
                            >
                              <ul className="m-0 list-none p-0">
                                <li>
                                  <ThreadDetailsControl
                                    size="sm"
                                    variant="ghost"
                                    part="row"
                                    multiline
                                  >
                                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                                      <span className="truncate text-sm font-medium leading-4">
                                        localhost:3000
                                      </span>
                                      <span className="truncate text-2xs leading-4 text-muted-foreground">
                                        Agent · node
                                      </span>
                                    </span>
                                  </ThreadDetailsControl>
                                </li>
                              </ul>
                            </ThreadDetailsSection>
                          ) : null,
                        automations: null,
                        relationships: null,
                        tasks: null,
                        usage: (
                          <ThreadDetailsUsage
                            projectId={ProjectId.make("usage-project")}
                            environmentId={envId}
                            providerInstanceId={ProviderInstanceId.make("antigravity")}
                            model={null}
                            sources={[]}
                            cwd={null}
                          />
                        ),
                        machineLoad: null,
                      }}
                    />
                  </div>
                );
              }}
            </ThreadDetailsCard>
          </ChatCanvasContext>
        </RegistryContext.Provider>
      </StrictMode>,
    );

    const panel = screen.container.querySelector<HTMLElement>(
      '[data-thread-details-panel="inline"]',
    );
    expect(panel).not.toBeNull();
    expect(panel?.dataset.density).toBe("full");

    await expect.element(screen.getByText("Server")).toBeVisible();
    await expect.element(screen.getByText("Local workspace")).toBeVisible();
    await expect.element(screen.getByText("localhost:3000")).toBeVisible();
    await expect.element(screen.getByText("Antigravity", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Codex", { exact: true })).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Show all", exact: true }).click();
    await expect.element(screen.getByText("Codex", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Claude", { exact: true })).toBeVisible();
    const grok = screen.getByRole("button", { name: /Grok/ });
    await expect.element(grok).toHaveAccessibleName(/Grok Weekly/);
    await grok.click();
    await expect.element(grok).toHaveAttribute("aria-expanded", "true");
    await expect.element(grok).toHaveAccessibleName(/Grok Weekly/);
    await expect.element(screen.getByRole("link", { name: /^Weekly:/ })).toBeVisible();
    await grok.click();
    await expect.element(grok).toHaveAttribute("aria-expanded", "false");
    await expect.element(grok).toHaveAccessibleName(/Grok Weekly/);
    await expect.element(screen.getByText("OpenCode", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Antigravity", { exact: true })).toBeVisible();
    const agy = screen.getByRole("button", { name: /Antigravity/ });
    await expect.element(agy).toHaveAttribute("aria-expanded", "false");
    await agy.click();
    await expect.element(screen.getByText("Claude and GPT session")).toBeVisible();

    const card = screen.container.querySelector<HTMLElement>("[data-thread-details-card]");
    const viewport = screen.container.querySelector<HTMLElement>(
      '[data-slot="scroll-area-viewport"]',
    );
    expect(card).not.toBeNull();
    expect(viewport).not.toBeNull();
    expect(card!.getBoundingClientRect().height).toBeLessThanOrEqual(540);
    expect(viewport!.scrollHeight).toBeGreaterThan(viewport!.clientHeight);

    // Expanding a second agent grows the usage section further; density must stay "full" without looping.
    const rendersBeforeExpand = seenDensities.length;
    const scrollHeightBeforeExpand = viewport!.scrollHeight;
    const codexTrigger = screen.getByRole("button", { name: /Codex/i });
    await codexTrigger.click();
    await expect.element(codexTrigger).toHaveAttribute("aria-expanded", "true");
    await vi.waitFor(() => {
      expect(viewport!.scrollHeight).toBeGreaterThan(scrollHeightBeforeExpand);
    });
    expect(panel?.dataset.density).toBe("full");
    expect(seenDensities.slice(rendersBeforeExpand).every((d) => d === "full")).toBe(true);
    expect(seenDensities.length - rendersBeforeExpand).toBeLessThan(10);

    await expect
      .element(screen.getByRole("link", { name: "Usage limits", exact: true }))
      .toBeVisible();
    await screen.getByRole("button", { name: "Show less", exact: true }).click();
    await expect.element(screen.getByText("Codex", { exact: true })).not.toBeInTheDocument();
    await expect.element(agy).toHaveAttribute("aria-expanded", "true");
  } finally {
    registry.dispose();
  }
});
