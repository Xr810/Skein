import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  collectLimitAccounts,
  collectLimitPools,
  displayLimitWindows,
  elapsedShare,
  type LimitAccount,
  type LimitPool,
  type LimitPoolWindow,
  type LimitPresentations,
  providersWithLimits,
} from "@t3tools/shared/usageLimits";

import { PROVIDER_ORDER, PROVIDER_PRESENTATION } from "../usage/usageProviders";

type Driver = ServerProvider["driver"];

export type LimitRemainingTone = "error" | "warning" | null;

/** Agents list in the Usage page's order; agents it does not know go last. */
export function agentRank(driver: Driver | undefined): number {
  const index = PROVIDER_ORDER.findIndex(
    (kind) => PROVIDER_PRESENTATION[kind].driverKind === driver,
  );
  return index === -1 ? PROVIDER_ORDER.length : index;
}

/** Threshold tones by percent remaining: <=10% red, <=20% amber, otherwise neutral. */
export function limitRemainingTone(left: number): LimitRemainingTone {
  if (left <= 10) return "error";
  if (left <= 20) return "warning";
  return null;
}

/** Unique subscription plan names across an agent's accounts, joined for card headers. */
export function agentPlanLabel(accounts: ReadonlyArray<Pick<LimitAccount, "plan">>): string | null {
  const plans = [
    ...new Set(
      accounts.flatMap((account) => {
        const plan = account.plan?.trim();
        return plan ? [plan] : [];
      }),
    ),
  ];
  return plans.length > 0 ? plans.join(" · ") : null;
}

/**
 * Where an account's limits were read from: its signed-in machine names, or its hub source label.
 */
export function accountLocationLabel(
  account: Pick<LimitAccount, "environments" | "sourceLabel">,
): string | null {
  if (account.environments.length > 0) {
    return account.environments.map((environment) => environment.label).join(", ");
  }
  return account.sourceLabel?.trim() || null;
}

/**
 * Distinguishing label for one account row inside a multi-account card whose header already names
 * the agent. Uses a custom display name when distinct from the agent name and falls back to the
 * machine/source name so unmerged accounts without emails stay distinguishable.
 */
export function memberAccountLabel(
  account: Pick<LimitAccount, "displayName" | "email" | "environments" | "sourceLabel">,
  driverLabel: string,
): { readonly primary: string | null; readonly location: string | null } {
  const displayName = account.displayName?.trim() || null;
  const distinctName =
    displayName !== null && displayName.toLowerCase() !== driverLabel.trim().toLowerCase()
      ? displayName
      : null;
  const location = accountLocationLabel(account);
  if (distinctName !== null) return { primary: distinctName, location };
  if (account.email) return { primary: null, location };
  if (location !== null) return { primary: location, location: null };
  return { primary: driverLabel, location: null };
}

/**
 * Packs cards into two independent columns by placing each item into whichever column is currently
 * shorter (ties go to the left column). Preserves relative order within each column and avoids
 * row-alignment blank areas when one card is much taller than its neighbor.
 */
export function packTwoColumns<T>(
  items: readonly T[],
  weightOf: (item: T) => number,
): readonly [readonly T[], readonly T[]] {
  const left: T[] = [];
  const right: T[] = [];
  let leftWeight = 0;
  let rightWeight = 0;
  for (const item of items) {
    const weight = Math.max(1, weightOf(item));
    if (leftWeight <= rightWeight) {
      left.push(item);
      leftWeight += weight;
    } else {
      right.push(item);
      rightWeight += weight;
    }
  }
  return [left, right];
}

export interface MissingAgentLimits {
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
}

export interface AgentLimitsSummary {
  readonly pools: readonly LimitPool[];
  /** Agents that should have limits, but wait for usage access or failed to read them. */
  readonly missing: readonly MissingAgentLimits[];
}

export interface OtherAgentLimits {
  readonly windows: ReadonlyArray<{ readonly driver: Driver; readonly window: LimitPoolWindow }>;
  /** Agents that should have limits, but wait for usage access or failed to read them. */
  readonly missing: readonly MissingAgentLimits[];
}

/** Limits of every agent from all connected machines, merging the same account across machines. */
export function collectAgentLimits(
  presentations: LimitPresentations,
  now: number,
  excludedDrivers: ReadonlySet<Driver> = new Set(),
): AgentLimitsSummary {
  const { pools, missing } = collectAgentLimitsRaw(presentations, now, excludedDrivers);
  return {
    pools: [...pools].sort((left, right) => agentRank(left.driver) - agentRank(right.driver)),
    missing,
  };
}

function collectAgentLimitsRaw(
  presentations: LimitPresentations,
  now: number,
  excludedDrivers: ReadonlySet<Driver>,
): AgentLimitsSummary {
  const pools = collectLimitPools(collectLimitAccounts(presentations), now).filter(
    (pool) => !excludedDrivers.has(pool.driver),
  );
  const seen = new Set([...excludedDrivers, ...pools.map((pool) => pool.driver)]);
  const missing: MissingAgentLimits[] = [];
  for (const [environmentId, presentation] of presentations) {
    for (const provider of providersWithLimits(presentation.serverConfig?.providers ?? [])) {
      const limits = provider.usageLimits;
      if (seen.has(provider.driver)) continue;
      if (!limits?.needsUsageAccess && limits?.unavailable?.reason !== "probeFailed") continue;
      seen.add(provider.driver);
      missing.push({ environmentId, provider });
    }
  }
  missing.sort((left, right) => agentRank(left.provider.driver) - agentRank(right.provider.driver));
  return { pools, missing };
}

/** Limits of every agent that `shownDrivers` leaves out, from all connected machines. */
export function collectOtherAgentLimits(
  presentations: LimitPresentations,
  shownDrivers: ReadonlySet<Driver>,
  now: number,
): OtherAgentLimits {
  const { pools, missing } = collectAgentLimitsRaw(presentations, now, shownDrivers);
  return {
    windows: pools.flatMap((pool) =>
      displayLimitWindows(pool).map((window) => ({ driver: pool.driver, window })),
    ),
    missing,
  };
}

export type WeeklyForecast =
  | { readonly kind: "exhausted" }
  | { readonly kind: "lasts" }
  | { readonly kind: "runsOut"; readonly hours: number };

/** Whether the week's average use so far lasts until the reset. Null while there is too little to go on. */
export function weeklyForecast(
  window: ServerProviderUsageWindow,
  now: number,
): WeeklyForecast | null {
  if (window.kind !== "weekly") return null;
  const used = window.usedPercent;
  if (used >= 100) return { kind: "exhausted" };
  const elapsed = elapsedShare(window, now);
  // Under 1% of either, one request swings the estimate by days.
  if (elapsed === null || window.windowDurationMins === undefined) return null;
  if (elapsed < 0.01 || elapsed >= 1 || used < 1) return null;
  if (used <= elapsed * 100) return { kind: "lasts" };
  const elapsedHours = (elapsed * window.windowDurationMins) / 60;
  return { kind: "runsOut", hours: (elapsedHours * (100 - used)) / used };
}

/** Fixed Chinese copy, as in the Clawd Unified theme that this line comes from. */
export function weeklyForecastText(forecast: WeeklyForecast): string {
  if (forecast.kind === "exhausted") return "本周额度已用完";
  if (forecast.kind === "lasts") return "按当前均速够用";
  const total = Math.max(1, Math.round(forecast.hours));
  const days = Math.floor(total / 24);
  const hours = total % 24;
  const duration =
    days === 0 ? `${hours} 小时` : hours === 0 ? `${days} 天` : `${days} 天零 ${hours} 小时`;
  return `按当前均速，预计 ${duration}后用完`;
}
