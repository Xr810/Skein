import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  collectLimitAccounts,
  collectLimitPools,
  collectProviderUsageLimits,
  displayLimitWindows,
  hubRoutes,
  instanceHubs,
  sortUsageWindows,
  type LimitPoolWindow,
} from "@t3tools/shared/usageLimits";
import { limitsNotice } from "@t3tools/shared/usageLimitsCopy";

export type ThreadDetailsLimits =
  | { readonly kind: "instance"; readonly limits: ServerProviderUsageLimits }
  | { readonly kind: "pool"; readonly windows: readonly LimitPoolWindow[] };

// collectLimitAccounts keys its input by environment; the card reads one, so any id serves.
const CARD_ENVIRONMENT = EnvironmentId.make("thread-details");

export function resolveThreadDetailsLimits(
  providerInstanceId: ProviderInstanceId | null,
  model: string | null,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  now: number,
): ThreadDetailsLimits | null {
  const provider = providers.find((entry) => entry.instanceId === providerInstanceId);
  if (!provider?.enabled) return null;
  const report = collectProviderUsageLimits(provider.instanceId, providers, sources, now, model);
  // Only this instance's data: the report keeps one instance per login, and any other entry may be
  // a different login or workspace, so fall back to the instance's own snapshot.
  const fallbackOwn = provider.usageLimits;
  const fallbackWindows = fallbackOwn
    ? sortUsageWindows(provider.driver, fallbackOwn.windows)
    : undefined;
  const own =
    report?.accounts.find((entry) => entry.instanceId === provider.instanceId)?.limits ??
    (fallbackOwn && fallbackWindows !== fallbackOwn.windows
      ? { ...fallbackOwn, windows: fallbackWindows! }
      : fallbackOwn);
  if (!own) return null;
  const hubs = instanceHubs(provider, sources);
  if (limitsNotice(own) === null || hubs.length === 0) return { kind: "instance", limits: own };
  // An instance sent to a hub reads no limits of its own; its hub pools the accounts it spends.
  return hubPool(provider.driver, model, providers, hubs, now) ?? { kind: "instance", limits: own };
}

export function resolveThreadHttpQuotas(
  providerInstanceId: ProviderInstanceId | null,
  sources: UsageLimitSourceSnapshots,
) {
  if (providerInstanceId === null) return [];
  return sources.flatMap((source) =>
    source.kind === "http"
      ? (source.quotaAccounts ?? []).flatMap((account) =>
          account.providerInstanceId === providerInstanceId
            ? account.windows.map((window) => ({
                key: JSON.stringify([source.id, account.id, window.id]),
                accountLabel: account.label,
                window,
              }))
            : [],
        )
      : [],
  );
}

export function nextPoolReset(window: LimitPoolWindow, now: number) {
  const pooled = window.members.length > 1;
  return (
    window.resets.find((reset) => reset.at > now && (!pooled || reset.restoresPercent > 0)) ?? null
  );
}

type UsageWindow = ServerProviderUsageWindow | LimitPoolWindow;

export function collapsedUsagePeriod(
  driver: ServerProvider["driver"] | undefined,
  window: UsageWindow,
) {
  if (driver !== "cursor") return null;
  // The Cursor adapter labels every billing cycle monthly, even for weekly plans.
  const minutes = windowMinutes(window);
  if (Math.abs(minutes - 7 * 24 * 60) <= 60) return "weekly";
  if (minutes === 5 * 60) return "session";
  if (minutes >= 28 * 24 * 60 - 60 && minutes <= 31 * 24 * 60 + 60) return "monthly";
  return null;
}

function windowMinutes(window: UsageWindow) {
  const duration =
    "members" in window
      ? window.members.find((member) => member.window.windowDurationMins)?.window.windowDurationMins
      : window.windowDurationMins;
  if (duration) return duration;
  switch (window.kind) {
    case "session":
      return 5 * 60;
    case "weekly":
      return 7 * 24 * 60;
    case "monthly":
      return 30 * 24 * 60;
    case "other":
      return Infinity;
  }
}

function resetTime(window: UsageWindow, now: number) {
  if ("members" in window) return nextPoolReset(window, now)?.at ?? Infinity;
  const at = window.resetsAt && Date.parse(window.resetsAt);
  return at && at > now ? at : Infinity;
}

export function orderedUsageWindows<T extends { readonly window: UsageWindow }>(
  rows: readonly T[],
  now: number,
) {
  return rows.toSorted((left, right) => {
    const a = windowMinutes(left.window);
    const b = windowMinutes(right.window);
    if (a !== b) return a - b;
    if (a !== Infinity) return 0;
    const leftReset = resetTime(left.window, now);
    const rightReset = resetTime(right.window, now);
    return leftReset === rightReset ? 0 : leftReset - rightReset;
  });
}

export function poolResetCredits(windows: readonly LimitPoolWindow[]) {
  const accounts = new Map(
    windows.flatMap((window) =>
      window.columns.map(({ account }) => [account.key, account] as const),
    ),
  );
  return [...accounts.values()].flatMap((account, index) => {
    const credits = account.limits.resetCredits?.availableCount;
    return credits === undefined || credits < 1
      ? []
      : [
          {
            key: account.key,
            label:
              accounts.size > 1 ? account.displayName || account.email || `#${index + 1}` : null,
            credits,
          },
        ];
  });
}

function hubPool(
  driver: ServerProvider["driver"],
  model: string | null,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  now: number,
): ThreadDetailsLimits | null {
  const routes = hubRoutes(sources, driver, model);
  const routed = sources.map((source) => ({
    ...source,
    accounts: source.accounts.filter(routes),
  }));
  const readable = routed
    .flatMap((source) => source.accounts)
    .filter((account) => limitsNotice(account.usageLimits) === null);
  if (readable.length === 0) return null;
  // A signed-in login joins the pool only as a fresher reading of an account the hub routes to.
  const signedIn = providers.filter((provider) =>
    readable.some(
      (account) =>
        account.driver === provider.driver &&
        account.workspaceId === provider.auth.workspaceId &&
        account.email !== undefined &&
        account.email.toLowerCase() === provider.auth.email?.toLowerCase(),
    ),
  );
  const presentations = new Map([
    [
      CARD_ENVIRONMENT,
      {
        entry: { target: { label: "" } },
        serverConfig: { providers: signedIn, usageLimitSources: routed },
      },
    ],
  ]);
  const pools = collectLimitPools(collectLimitAccounts(presentations), now);
  return pools.length > 0 ? { kind: "pool", windows: pools.flatMap(displayLimitWindows) } : null;
}

export function poolSources(window: Pick<LimitPoolWindow, "members">) {
  const hubs = window.members.flatMap(({ account }) =>
    account.environments.length === 0 && account.sourceLabel ? [account.sourceLabel] : [],
  );
  const signedIn = window.members.some(({ account }) => account.environments.length > 0);
  return { hubs: [...new Set(hubs)], signedIn };
}
