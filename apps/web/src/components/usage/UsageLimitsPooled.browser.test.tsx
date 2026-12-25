import { RegistryContext } from "@effect/atom-react";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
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
    expect(cards).toEqual(["codex", "claudeAgent", "antigravity", "cursor"]);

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
});
