// oxlint-disable effecttsgo/global-date -- Calendar boundaries follow the viewing device, including local DST transitions.
import { USAGE_CONTRACT_VERSION, UsageDay, type UsageSummaryInput } from "@t3tools/contracts/usage";
import { mergeUsage, usageByComputer } from "@t3tools/shared/usageMerge";
import type { EnvironmentUsageStatus } from "./state/usageSelection.ts";

import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
export interface InsightThread {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  projectId: ProjectId;
  project: string;
  title: string;
  created: number;
  automated?: boolean;
  imported?: boolean;
  messages: readonly { id: string; at: number; provider: string; model: string; effort?: string }[];
  runs: readonly {
    id: string;
    at: number;
    end: number | null;
    provider: string;
    model: string;
    effort?: string;
    child: boolean;
  }[];
  tasks: readonly {
    id: string;
    at: number;
    end: number | null;
    provider?: string;
    from: string;
    to: string;
    status: "completed" | "failed" | "cancelled" | "interrupted" | "active" | "unknown";
  }[];
}
export interface InsightSource {
  environmentId: EnvironmentId;
  label: string;
  threads: readonly InsightThread[];
  status: "ready" | "loading" | "partial" | "denied" | "offline" | "failed";
  updatedAt?: number;
}
export interface InsightProps {
  incomplete?: boolean;
  threads: readonly InsightThread[];
  previous: readonly InsightThread[];
  start: number;
  end: number;
  previousStart: number;
  previousEnd: number;
  openThread: (thread: InsightThread) => void;
}

export type InsightPeriod =
  | "today"
  | "week"
  | "seven"
  | "month"
  | "thirty"
  | "year"
  | "all"
  | "custom";
export interface InsightRange {
  period: InsightPeriod;
  offset: number;
  from: string;
  to: string;
}

export function localDay(time: number) {
  const date = new Date(time);
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}
function dayStart(day: string) {
  return Date.parse(day + "T00:00:00");
}

function move(time: number, days: number) {
  const date = new Date(time);
  return date.setDate(date.getDate() + days);
}

export function insightRange({ period, offset, from, to }: InsightRange, now: number, oldest = 0) {
  const date = new Date(now);
  const y = date.getFullYear(),
    m = date.getMonth(),
    d = date.getDate();
  const today = new Date(y, m, d).getTime();
  if (period === "all") {
    const start = dayStart(localDay(oldest));
    return { start, end: now, previousStart: start, previousEnd: start };
  }
  if (period === "custom") {
    const first = dayStart(from),
      last = dayStart(to);
    if (
      !Number.isFinite(first) ||
      !Number.isFinite(last) ||
      first > last ||
      first > today ||
      last > today ||
      first < 0 ||
      localDay(first) !== from ||
      localDay(last) !== to
    )
      return null;
    const length = Math.round((last - first) / 86400000) + 1;
    const start = move(first, offset * length);
    const prev = move(start, -length);
    return {
      start,
      end: Math.min(now, move(start, length)),
      previousStart: prev,
      previousEnd: last === today && offset === 0 ? move(now, -length) : start,
    };
  }
  const days = period === "today" ? 1 : period === "thirty" ? 30 : 7;
  const base = period === "week" ? move(today, -((date.getDay() + 6) % 7)) : move(today, 1 - days);
  const boundary = (i: number) =>
    period === "year"
      ? new Date(y + i, 0, 1).getTime()
      : period === "month"
        ? new Date(y, m + i, 1).getTime()
        : move(base, days * i);
  const start = boundary(offset),
    previousStart = boundary(offset - 1),
    end = Math.min(now, boundary(offset + 1));
  const prior = new Date(previousStart);
  if (period === "year") prior.setMonth(m, Math.min(d, new Date(y - 1, m + 1, 0).getDate()));
  else prior.setDate(prior.getDate() + Math.round((today - start) / 86400000));
  prior.setHours(date.getHours(), date.getMinutes(), date.getSeconds(), date.getMilliseconds());
  return {
    start,
    end,
    previousStart,
    previousEnd: offset === 0 ? Math.min(start, prior.getTime()) : start,
  };
}

export function projectKey(thread: InsightThread) {
  return JSON.stringify([thread.environmentId, thread.projectId]);
}
export interface InsightFilters {
  project: string;
  provider: string;
  model: string;
}
export function filterInsights(
  threads: readonly InsightThread[],
  start: number,
  end: number,
  { project, provider, model }: InsightFilters,
) {
  const matches = (row: { provider: string; model: string }) =>
    (!provider || row.provider === provider) && (!model || row.model === model);
  const result: InsightThread[] = [];
  if (start >= end) return result;
  for (const thread of threads) {
    if (project && project !== projectKey(thread)) continue;
    const messages = thread.messages.filter(
      (row) => row.at >= start && row.at < end && matches(row),
    );
    const runs = thread.runs.filter(
      (row) =>
        row.at < end && (row.end === null || row.end > start || row.at >= start) && matches(row),
    );
    const tasks = thread.tasks.filter(
      (row) =>
        row.at >= start &&
        row.at < end &&
        (!provider || row.provider === provider) &&
        (!model || row.from === model || row.to === model),
    );
    if (
      messages.length ||
      runs.length ||
      tasks.length ||
      (!model && !provider && thread.created >= start && thread.created < end)
    ) {
      result.push({ ...thread, messages, runs, tasks });
    }
  }
  return result;
}

export function insightUsageWindow(
  start: number,
  end: number,
  previousStart = start,
): UsageSummaryInput {
  const hourly = start < end && end - start <= 86_400_000 && localDay(start) === localDay(end - 1);
  return {
    sinceDay: UsageDay.make(localDay(hourly ? start : previousStart)),
    untilDay: UsageDay.make(localDay(end - 1)),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    ...(hourly
      ? {
          resolution: "hour",
          sinceTime: new Date(start).toISOString(),
          untilTime: new Date(end).toISOString(),
        }
      : { resolution: "day" }),
  };
}
export function insightUsage(
  sources: readonly EnvironmentUsageStatus[],
  start: number,
  end: number,
  filter: InsightFilters,
) {
  const provider = filter.provider === "claudeAgent" ? "claude" : filter.provider;
  const from = localDay(start),
    to = localDay(end - 1);
  const filtered = sources.flatMap(({ environmentId, label, summary }) =>
    summary === null
      ? []
      : [
          {
            environmentId,
            label,
            summary: {
              ...summary,
              buckets: summary.buckets.filter(
                (b) =>
                  start < end &&
                  b.day >= from &&
                  b.day <= to &&
                  (!provider || provider === b.provider) &&
                  (!filter.model || filter.model === b.model),
              ),
            },
          },
        ],
  );
  const totals = mergeUsage(filtered, USAGE_CONTRACT_VERSION);
  let attributed = 0;
  for (const computer of usageByComputer(filtered, USAGE_CONTRACT_VERSION)) {
    for (const spend of computer.spend.values()) attributed += spend.t3Usd;
  }
  return { ...totals, attributed };
}
