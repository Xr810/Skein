import type { EnvironmentId, ServerProvider, ServerProviderUsageWindow } from "@t3tools/contracts";
import {
  collectLimitAccounts,
  collectLimitPools,
  displayLimitWindows,
  elapsedShare,
  type LimitPoolWindow,
  type LimitPresentations,
  providersWithLimits,
} from "@t3tools/shared/usageLimits";

import { PROVIDER_ORDER, PROVIDER_PRESENTATION } from "../usage/usageProviders";

type Driver = ServerProvider["driver"];

/** Agents list in the Usage page's order; agents it does not know go last. */
export function agentRank(driver: Driver | undefined): number {
  const index = PROVIDER_ORDER.findIndex(
    (kind) => PROVIDER_PRESENTATION[kind].driverKind === driver,
  );
  return index === -1 ? PROVIDER_ORDER.length : index;
}

export interface OtherAgentLimits {
  readonly windows: ReadonlyArray<{ readonly driver: Driver; readonly window: LimitPoolWindow }>;
  /** Agents that should have limits, but wait for usage access or failed to read them. */
  readonly missing: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly provider: ServerProvider;
  }>;
}

/** Limits of every agent that `shownDrivers` leaves out, from all connected machines. */
export function collectOtherAgentLimits(
  presentations: LimitPresentations,
  shownDrivers: ReadonlySet<Driver>,
  now: number,
): OtherAgentLimits {
  const pools = collectLimitPools(collectLimitAccounts(presentations), now).filter(
    (pool) => !shownDrivers.has(pool.driver),
  );
  const seen = new Set([...shownDrivers, ...pools.map((pool) => pool.driver)]);
  const missing: Array<OtherAgentLimits["missing"][number]> = [];
  for (const [environmentId, presentation] of presentations) {
    for (const provider of providersWithLimits(presentation.serverConfig?.providers ?? [])) {
      const limits = provider.usageLimits;
      if (seen.has(provider.driver)) continue;
      if (!limits?.needsUsageAccess && limits?.unavailable?.reason !== "probeFailed") continue;
      seen.add(provider.driver);
      missing.push({ environmentId, provider });
    }
  }
  return {
    windows: pools.flatMap((pool) =>
      displayLimitWindows(pool).map((window) => ({ driver: pool.driver, window })),
    ),
    missing: missing.sort(
      (left, right) => agentRank(left.provider.driver) - agentRank(right.provider.driver),
    ),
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
