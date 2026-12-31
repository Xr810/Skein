import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { LimitPresentations } from "@t3tools/shared/usageLimits";
import { describe, expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { UsageLimitsPooled } from "./UsageLimitsPooled";

const now = Date.parse("2026-12-25T12:00:00.000Z");
const checkedAt = "2026-12-25T11:59:00.000Z";
const HOUR = 3_600_000;

function usageWindow(
  overrides: Partial<ServerProviderUsageWindow> &
    Pick<ServerProviderUsageWindow, "id" | "kind" | "label" | "usedPercent">,
): ServerProviderUsageWindow {
  return {
    windowDurationMins: overrides.kind === "weekly" ? 7 * 24 * 60 : 5 * 60,
    resetsAt: new Date(now + (overrides.kind === "weekly" ? 78 : 2.5) * HOUR).toISOString(),
    ...overrides,
  };
}

function makeProvider(
  driver: string,
  usageLimits: Partial<ServerProviderUsageLimits>,
  options?: { readonly email?: string; readonly plan?: string },
): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(driver),
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: {
      status: "authenticated",
      ...(options?.email ? { email: options.email } : {}),
      ...(options?.plan ? { label: options.plan } : {}),
    },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: { checkedAt, windows: [], ...usageLimits },
  };
}

describe("UsageLimitsPooled", () => {
  it("renders agent cards with merged accounts, model groups, tones, weekly pace, and unavailable agents", async () => {
    const claude = makeProvider(
      "claudeAgent",
      {
        windows: [
          usageWindow({
            id: "five_hour",
            kind: "session",
            label: "Session",
            usedPercent: 84, // 16% left -> amber
            resetsAt: new Date(now + 2 * HOUR).toISOString(),
          }),
          usageWindow({
            id: "seven_day",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 59, // 41% left, 78h to reset -> runs out early
            resetsAt: new Date(now + 78 * HOUR).toISOString(),
          }),
        ],
      },
      { email: "user@example.com", plan: "Max" },
    );
    const codex = makeProvider(
      "codex",
      {
        windows: [
          usageWindow({
            id: "primary",
            kind: "session",
            label: "Session",
            usedPercent: 92, // 8% left -> red
            resetsAt: new Date(now + 1.5 * HOUR).toISOString(),
          }),
          usageWindow({
            id: "secondary",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 23, // 77% left, 122h to reset -> lasts
            resetsAt: new Date(now + 122 * HOUR).toISOString(),
          }),
        ],
      },
      { email: "user@example.com", plan: "ChatGPT Plus" },
    );
    const antigravity = makeProvider(
      "antigravity",
      {
        windows: [
          usageWindow({
            id: "gemini-5h",
            kind: "session",
            label: "Gemini · 5-hour",
            usedPercent: 30,
          }),
          usageWindow({
            id: "gemini-weekly",
            kind: "weekly",
            label: "Gemini · Weekly",
            usedPercent: 20,
            resetsAt: new Date(now + 120 * HOUR).toISOString(),
          }),
          usageWindow({
            id: "3p-5h",
            kind: "session",
            label: "Claude & GPT · 5-hour",
            usedPercent: 45,
          }),
          usageWindow({
            id: "3p-weekly",
            kind: "weekly",
            label: "Claude & GPT · Weekly",
            usedPercent: 60,
            resetsAt: new Date(now + 96 * HOUR).toISOString(),
          }),
        ],
      },
      { email: "user@example.com", plan: "Google AI Ultra" },
    );
    const cursor = makeProvider(
      "cursor",
      { unavailable: { reason: "probeFailed" } },
      { plan: "Pro" },
    );
    const opencode = makeProvider("opencode", { unavailable: { reason: "unsupported" } });

    const presentations: LimitPresentations = new Map([
      [
        EnvironmentId.make("macbook"),
        {
          entry: { target: { label: "MacBook" } },
          serverConfig: { providers: [claude, codex, antigravity, cursor, opencode] },
        },
      ],
      [
        EnvironmentId.make("vps"),
        {
          entry: { target: { label: "Server" } },
          // Same Claude account signed in on a second machine should merge into one card.
          serverConfig: { providers: [claude] },
        },
      ],
    ]);

    await using screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <UsageLimitsPooled presentations={presentations} now={now} />
      </RegistryContext.Provider>,
    );

    await expect.element(screen.getByRole("heading", { name: "Usage limits" })).toBeVisible();

    const cards = Array.from(
      screen.container.querySelectorAll<HTMLElement>("[data-usage-limit-card]"),
      (card) => card.dataset.usageLimitCard,
    );
    expect(cards).toHaveLength(4);
    expect(new Set(cards)).toEqual(new Set(["codex", "claudeAgent", "antigravity", "cursor"]));

    // Plans appear in headers.
    await expect.element(screen.getByText("ChatGPT Plus")).toBeVisible();
    await expect.element(screen.getByText("Max")).toBeVisible();
    await expect.element(screen.getByText("Google AI Ultra")).toBeVisible();

    // Threshold tones: <=10% red, <=20% amber, >20% neutral.
    const redValue = screen.getByText("8% left");
    const amberValue = screen.getByText("16% left");
    const neutralValue = screen.getByText("77% left");
    await expect.element(redValue).toHaveClass("text-error-foreground");
    await expect.element(amberValue).toHaveClass("text-warning-foreground");
    await expect.element(neutralValue).toHaveClass("text-foreground");

    // Weekly pace lines: enough vs runs out early (highlighted).
    const lastsPace = screen.getByText("按当前均速够用").first();
    const runsOutPace = screen.getByText("按当前均速，预计 2 天零 15 小时后用完");
    await expect.element(lastsPace).toHaveClass("text-muted-foreground");
    await expect.element(runsOutPace).toHaveClass("text-error-foreground");

    // Antigravity model groups both appear.
    await expect.element(screen.getByText("Gemini · 5-hour")).toBeVisible();
    await expect.element(screen.getByText("Claude & GPT · Weekly")).toBeVisible();

    // Unavailable agent stays listed, while unsupported agent is omitted.
    const unavailableCard = screen.container.querySelector(
      '[data-usage-limit-card="cursor"][data-usage-limit-unavailable="true"]',
    );
    expect(unavailableCard?.textContent).toContain("Unavailable");
    expect(screen.container.querySelector('[data-usage-limit-card="opencode"]')).toBeNull();

    // Clicking a Claude window opens the details popover showing both merged machines.
    await screen.getByText("16% left").click();
    await expect.element(page.getByText("MacBook, Server")).toBeVisible();
  });

  it("packs five unevenly sized cards into two independent columns and labels unmerged OpenCode rows by machine", async () => {
    const codex = makeProvider(
      "codex",
      {
        windows: [
          usageWindow({ id: "primary", kind: "session", label: "Session", usedPercent: 30 }),
          usageWindow({ id: "secondary", kind: "weekly", label: "Weekly", usedPercent: 20 }),
        ],
      },
      { email: "user@example.com", plan: "ChatGPT Pro" },
    );
    const claude = makeProvider(
      "claudeAgent",
      {
        windows: [
          usageWindow({ id: "five_hour", kind: "session", label: "Session", usedPercent: 40 }),
          usageWindow({ id: "seven_day", kind: "weekly", label: "Weekly", usedPercent: 50 }),
        ],
      },
      { email: "user@example.com", plan: "Max" },
    );
    const cursor = makeProvider(
      "cursor",
      {
        windows: [
          usageWindow({
            id: "autoPercentUsed",
            kind: "monthly",
            label: "Cursor Models",
            usedPercent: 10,
          }),
        ],
      },
      { email: "user@example.com", plan: "Pro" },
    );
    const openCodeWindows = [
      usageWindow({ id: "go_rolling", kind: "session", label: "Go session", usedPercent: 8 }),
      usageWindow({ id: "go_weekly", kind: "weekly", label: "Go weekly", usedPercent: 92 }),
      usageWindow({ id: "go_monthly", kind: "monthly", label: "Go monthly", usedPercent: 45 }),
    ];
    // Different API keys / fingerprints on two machines: cannot reliably confirm same account.
    const openCodeMac = makeProvider("opencode", {
      credentialFingerprint: "key-mac",
      windows: openCodeWindows,
    });
    const openCodeServer = makeProvider("opencode", {
      credentialFingerprint: "key-server",
      windows: openCodeWindows,
    });
    const antigravity = makeProvider(
      "antigravity",
      {
        windows: [
          usageWindow({
            id: "gemini-5h",
            kind: "session",
            label: "Gemini · 5-hour",
            usedPercent: 2,
          }),
          usageWindow({
            id: "gemini-weekly",
            kind: "weekly",
            label: "Gemini · Weekly",
            usedPercent: 5,
          }),
          usageWindow({
            id: "3p-5h",
            kind: "session",
            label: "Claude & GPT · 5-hour",
            usedPercent: 10,
          }),
          usageWindow({
            id: "3p-weekly",
            kind: "weekly",
            label: "Claude & GPT · Weekly",
            usedPercent: 15,
          }),
        ],
      },
      { email: "user@example.com", plan: "Google AI Ultra" },
    );

    const presentations: LimitPresentations = new Map([
      [
        EnvironmentId.make("macbook"),
        {
          entry: { target: { label: "MacBook" } },
          serverConfig: { providers: [codex, claude, cursor, openCodeMac, antigravity] },
        },
      ],
      [
        EnvironmentId.make("server"),
        {
          entry: { target: { label: "Server" } },
          serverConfig: { providers: [openCodeServer] },
        },
      ],
    ]);

    await page.viewport(1120, 900);
    await using screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <UsageLimitsPooled presentations={presentations} now={now} />
      </RegistryContext.Provider>,
    );

    // Wide viewport: 2 independent columns packing Antigravity directly below Grok Build.
    const grid = screen.container.querySelector<HTMLElement>("[data-usage-limits-columns]");
    expect(grid?.dataset.usageLimitsColumns).toBe("2");
    const col0 = Array.from(
      screen.container.querySelectorAll<HTMLElement>(
        '[data-usage-limits-column="0"] [data-usage-limit-card]',
      ),
      (card) => card.dataset.usageLimitCard,
    );
    const col1 = Array.from(
      screen.container.querySelectorAll<HTMLElement>(
        '[data-usage-limits-column="1"] [data-usage-limit-card]',
      ),
      (card) => card.dataset.usageLimitCard,
    );
    expect(col0).toEqual(["codex", "cursor", "antigravity"]);
    expect(col1).toEqual(["claudeAgent", "opencode"]);

    // Antigravity sits 14px below Grok Build, not pushed down below the tall OpenCode card.
    const cursorRect = screen.container
      .querySelector('[data-usage-limit-card="cursor"]')!
      .getBoundingClientRect();
    const antigravityRect = screen.container
      .querySelector('[data-usage-limit-card="antigravity"]')!
      .getBoundingClientRect();
    const openCodeRect = screen.container
      .querySelector('[data-usage-limit-card="opencode"]')!
      .getBoundingClientRect();
    expect(Math.round(antigravityRect.top - cursorRect.bottom)).toBe(14);
    expect(antigravityRect.top).toBeLessThan(openCodeRect.bottom);

    // Unmerged OpenCode rows are labelled by their machine names rather than repeating "OpenCode".
    const openCodeCard = screen.container.querySelector('[data-usage-limit-card="opencode"]')!;
    expect(openCodeCard.textContent).toContain("2 accounts");
    expect(openCodeCard.textContent).toContain("MacBook");
    expect(openCodeCard.textContent).toContain("Server");

    // Narrow viewport collapses to 1 column in natural agent rank order.
    await page.viewport(640, 900);
    await expect
      .poll(
        () =>
          screen.container.querySelector<HTMLElement>("[data-usage-limits-columns]")?.dataset
            .usageLimitsColumns,
      )
      .toBe("1");
    const narrowOrder = Array.from(
      screen.container.querySelectorAll<HTMLElement>("[data-usage-limit-card]"),
      (card) => card.dataset.usageLimitCard,
    );
    expect(narrowOrder).toEqual(["codex", "claudeAgent", "cursor", "opencode", "antigravity"]);
  });
});
