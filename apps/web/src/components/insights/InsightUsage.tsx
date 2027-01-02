import {
  insightUsage,
  insightUsageWindow,
  localDay,
  type InsightFilters,
  type InsightProps,
} from "@t3tools/client-runtime/insights";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  formatCount,
  enumerateDays,
  enumerateHourStarts,
  formatHourShort,
  formatTokens,
  formatUsd,
  formatPercent,
} from "@t3tools/shared/usageFormat";
import { formatCacheSavings } from "@t3tools/shared/usageFormatCopy";
import { isModelCostUnknown } from "@t3tools/shared/usageMerge";
import { Link } from "@tanstack/react-router";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { useState, useImperativeHandle, type RefObject } from "react";
import { useUsage } from "../../state/usage";
import { usePrimarySettings } from "../../hooks/useSettings";
import { resolveHour12 } from "../../timestampFormat";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { UsageProviderChart, type UsageChartMetric } from "../usage/UsageProviderChart";
import { PROVIDER_PRESENTATION, providersWithUsage } from "../usage/usageProviders";

interface Props extends Pick<InsightProps, "start" | "end" | "previousStart" | "previousEnd"> {
  refreshRef: RefObject<null | (() => void)>;
  filter: InsightFilters;
  selected: ReadonlySet<EnvironmentId> | null;
}

export function InsightUsage({
  start,
  end,
  previousStart,
  previousEnd,
  filter,
  selected,
  refreshRef,
}: Props) {
  const gt = useGT(),
    locale = useLocale(),
    messages = useMessages();
  const [daily, setDaily] = useState(false);
  const [metric, setMetric] = useState<UsageChartMetric>("tokens");
  const hour12 = usePrimarySettings((settings) => resolveHour12(settings.timestampFormat));
  const [input] = useState(() => insightUsageWindow(start, end, previousStart));
  const hours =
    input.sinceTime && input.untilTime ? enumerateHourStarts(input.sinceTime, input.untilTime) : [];
  const {
    selectedEnvironments: sources,
    isPending,
    isPartial,
    refresh,
  } = useUsage(input, selected);
  useImperativeHandle(refreshRef, () => () => void refresh(), [refresh]);
  const data = insightUsage(sources, start, end, filter);
  const prior = insightUsage(sources, previousStart, previousEnd, filter);
  const days = enumerateDays(localDay(start), localDay(end - 1));
  const tokens = (n: number) => formatTokens(n, locale);
  const usd = (n: number) => formatUsd(n, locale);
  const percent = (n: number) => formatPercent(n, 1, locale);
  const cost = metric === "cost";
  const format = cost ? usd : tokens;
  const total = cost ? data.costUsd : data.totalTokens;
  const previous = cost ? prior.costUsd : prior.totalTokens;
  const field = cost ? "costUsd" : "totalTokens";
  const peak = data.daily.toSorted((a, b) => b[field] - a[field])[0];
  const inputs = data.cachedInputTokens + data.uncachedInputTokens + data.cacheCreationTokens;
  const incomplete =
    isPartial ||
    data.contractMismatches.length > 0 ||
    sources.some(
      (s) =>
        s.accessRequests.length ||
        !s.summary ||
        s.summary.sources.some((row) => row.status !== "ok"),
    );
  const missingPrices = data.costQuality.unpricedShare > 0;
  const values = new Map<string, { totalTokens: number; costUsd: number }>(
    hours.length
      ? data.hourly.map((row) => [row.hourStart, row] as const)
      : data.daily.map((row) => [row.day, row] as const),
  );
  const figures = [
    [gt`Processed tokens`, tokens(data.totalTokens)],
    [
      gt`Estimated API cost`,
      data.costQuality.unpricedShare === 1 ? gt`Unavailable` : usd(data.costUsd),
    ],
    [gt`Uncached input`, tokens(data.uncachedInputTokens)],
    [gt`Output tokens`, tokens(data.outputTokens)],
    [gt`Cached input`, tokens(data.cachedInputTokens)],
    [gt`Cache writes`, tokens(data.cacheCreationTokens)],
    [gt`Cache hit rate`, inputs ? percent(data.cachedInputTokens / inputs) : gt`Unavailable`],
    [gt`Cache savings`, formatCacheSavings(data.costQuality, messages, locale)],
  ];
  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2">
        <h2 className="text-sm font-medium">
          <T>Tokens and cost</T>
        </h2>
        <ToggleGroup
          variant="segmented"
          aria-label={gt`Usage metric`}
          value={[metric]}
          onValueChange={(values) => {
            const value = values[0];
            if (value === "tokens" || value === "cost") setMetric(value);
          }}
        >
          <Toggle value="tokens">
            <T>Tokens</T>
          </Toggle>
          <Toggle value="cost">
            <T>Cost</T>
          </Toggle>
        </ToggleGroup>
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {filter.project ? (
          <T>Project attribution is unavailable. Showing all projects on the selected devices.</T>
        ) : null}{" "}
        <T>
          Provider records may include other CLI sessions. API value is not your subscription bill.
        </T>{" "}
        <Link to="/usage" className="underline underline-offset-2">
          <T>Usage</T>
        </Link>
      </p>
      {incomplete && !isPending ? (
        <p className="text-xs text-muted-foreground">
          <T>Some usage sources are missing or need access. Check Usage for details.</T>
        </p>
      ) : null}
      {!data.records ? (
        <p className="text-sm text-muted-foreground">
          {isPending ? gt`Loading…` : gt`No matching usage records.`}
        </p>
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            {figures.map(([label, value]) => (
              <div key={label}>
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="mt-1 text-lg tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
          <p className="text-xs text-muted-foreground">
            {gt`Provider-reported: ${{ reported: percent(data.costQuality.providerReportedShare) }} · Model pricing: ${{ estimated: percent(data.costQuality.modelPricedShare) }}`}
          </p>
          {data.attributed > 0 ? (
            <p className="text-xs text-muted-foreground">{gt`T3 Code sessions account for ${{ value: usd(data.attributed) }} of the reported API value. Other costs cannot be attributed to a project.`}</p>
          ) : null}
          {missingPrices ? (
            <p className="text-xs text-muted-foreground">{gt`${{ share: percent(data.costQuality.unpricedShare) }} of records have no price. Costs include priced records only.`}</p>
          ) : null}
          {cost && data.costQuality.unpricedShare === 1 ? null : (
            <>
              <UsageProviderChart
                providers={providersWithUsage(data.providers)}
                days={days}
                daily={data.daily}
                hours={hours}
                hourly={data.hourly}
                metric={metric}
                referenceTime={undefined}
                resolution={input.resolution ?? "day"}
                timeZone={input.timeZone}
                hour12={hour12}
              />
              <div className="flex flex-wrap gap-4 text-xs text-muted-foreground">
                <span>{gt`Daily average: ${{ value: format(total / days.length) }}`}</span>
                {peak ? (
                  <span>{gt`Peak: ${{ day: peak.day }} · ${{ value: format(peak[field]) }}`}</span>
                ) : null}
                {!incomplete &&
                previous > 0 &&
                (!cost || (!missingPrices && !prior.costQuality.unpricedShare)) ? (
                  <span>{gt`Previous period: ${{ value: format(previous) }} (${{ from: localDay(previousStart) }} – ${{ to: localDay(previousEnd - 1) }})`}</span>
                ) : null}
              </div>
            </>
          )}
          <details className="text-sm" onToggle={(event) => setDaily(event.currentTarget.open)}>
            <summary className="cursor-pointer">
              {hours.length ? gt`Hourly usage` : gt`Daily usage`}
            </summary>
            {daily ? (
              <div className="mt-2 max-h-64 overflow-auto">
                <table className="w-full text-xs tabular-nums">
                  <thead>
                    <tr>
                      <th className="text-start">{hours.length ? gt`Time` : gt`Date`}</th>
                      <th className="text-end">
                        <T>Tokens</T>
                      </th>
                      <th className="text-end">
                        <T>Cost</T>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {(hours.length ? hours : days).map((period) => {
                      const row = values.get(period);
                      const missing = !row && incomplete;
                      return (
                        <tr className="border-t" key={period}>
                          <td className="py-2">
                            {hours.length
                              ? formatHourShort(period, input.timeZone, hour12, locale)
                              : period}
                          </td>
                          <td className="text-end">
                            {missing ? gt`Unavailable` : formatCount(row?.totalTokens ?? 0, locale)}
                          </td>
                          <td className="text-end">
                            {missing || (!row?.costUsd && missingPrices)
                              ? gt`Unavailable`
                              : usd(row?.costUsd ?? 0)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : null}
          </details>
          <details className="text-sm">
            <summary className="cursor-pointer">
              <T>Usage by model</T>
            </summary>
            <div className="mt-2 max-h-64 overflow-auto">
              <table className="w-full text-start text-xs tabular-nums">
                <thead>
                  <tr>
                    <th className="text-start">
                      <T>Model</T>
                    </th>
                    <th className="text-end">
                      <T>Tokens</T>
                    </th>
                    <th className="text-end">
                      <T>Cost</T>
                    </th>
                    <th className="text-end">
                      <T>Share</T>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.models
                    .toSorted((a, b) => b[field] - a[field])
                    .map((m) => (
                      <tr className="border-t" key={JSON.stringify([m.provider, m.model])}>
                        <td className="py-2">
                          {PROVIDER_PRESENTATION[m.provider].label} · {m.model}
                        </td>
                        <td className="text-end">{tokens(m.totalTokens)}</td>
                        <td className="text-end">
                          {isModelCostUnknown(m) ? gt`Unavailable` : usd(m.costUsd)}
                        </td>
                        <td className="text-end">
                          {cost && isModelCostUnknown(m)
                            ? gt`Unavailable`
                            : percent(cost ? m.costShare : m.tokenShare)}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
    </section>
  );
}
