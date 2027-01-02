// oxlint-disable effecttsgo/global-date -- Groups by the local calendar in React render, outside an Effect runtime.
import type { InsightThread } from "./insights.ts";

export interface InsightRange {
  readonly start: number;
  /** Exclusive. */
  readonly end: number;
}
type Message = InsightThread["messages"][number];
type Run = InsightThread["runs"][number];
type Task = InsightThread["tasks"][number];
interface Entry<T> {
  readonly item: T;
  readonly thread: InsightThread;
}
interface Span extends Entry<Run>, InsightRange {}

export type InsightMetric = "messages" | "threads" | "created" | "runtime" | "tasks";
export type InsightUnit = "hour" | "day" | "week" | "month";
export interface InsightThreadCount {
  readonly thread: InsightThread;
  readonly count: number;
}

/** The range's records, each counted once, with run intervals cut to the range. */
export interface InsightData {
  readonly range: InsightRange;
  /** The elapsed part of the range. */
  readonly until: number;
  readonly messages: readonly Entry<Message>[];
  readonly runs: readonly Span[];
  /** Started in the range. */
  readonly startedRuns: readonly Entry<Run>[];
  /** Delegated in the range. */
  readonly tasks: readonly Entry<Task>[];
  readonly created: readonly InsightThread[];
  /** Threads that only hold subagent runs. */
  readonly createdByAgents: number;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const LATE_NIGHT_ENDS = 5;
const MAX_BUCKETS = 400;

export const insightThreadKey = (thread: InsightThread) =>
  `${thread.environmentId}:${thread.threadId}`;
export const insightProjectKey = (thread: InsightThread) =>
  `${thread.environmentId}:${thread.projectId}`;

const sum = (values: Iterable<number>) => {
  let total = 0;
  for (const value of values) total += value;
  return total;
};
const increment = <K>(counts: Map<K, number>, key: K, by = 1) =>
  counts.set(key, (counts.get(key) ?? 0) + by);
const ranked = <K>(counts: ReadonlyMap<K, number>) =>
  [...counts].sort((left, right) => right[1] - left[1]);

export function insightData(
  threads: readonly InsightThread[],
  range: InsightRange,
  now: number,
): InsightData {
  const until = Math.max(range.start, Math.min(range.end, now));
  const inRange = (at: number) => at >= range.start && at < range.end;
  const seen = new Set<string>();
  const once = (kind: string, thread: InsightThread, id: string) => {
    const key = `${kind}:${thread.environmentId}:${id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  };
  const messages: Entry<Message>[] = [];
  const runs: Span[] = [];
  const startedRuns: Entry<Run>[] = [];
  const tasks: Entry<Task>[] = [];
  const created: InsightThread[] = [];
  let createdByAgents = 0;
  for (const thread of threads) {
    for (const item of thread.messages) {
      if (inRange(item.at) && once("message", thread, item.id)) messages.push({ item, thread });
    }
    for (const item of thread.runs) {
      if (!once("run", thread, item.id)) continue;
      if (inRange(item.at)) startedRuns.push({ item, thread });
      const start = Math.max(item.at, range.start);
      const end = Math.min(item.end ?? now, until);
      if (end > start) runs.push({ item, thread, start, end });
    }
    for (const item of thread.tasks) {
      if (inRange(item.at) && once("task", thread, item.id)) tasks.push({ item, thread });
    }
    if (inRange(thread.created) && once("thread", thread, thread.threadId)) {
      const automatic =
        thread.automated ??
        (thread.messages.length === 0 &&
          thread.runs.length > 0 &&
          thread.runs.every((run) => run.child));
      if (automatic) createdByAgents += 1;
      else created.push(thread);
    }
  }
  messages.sort((left, right) => left.item.at - right.item.at);
  return { range, until, messages, runs, startedRuns, tasks, created, createdByAgents };
}

/** Cuts the previous range to the same progress as a range that has not ended. */
export function comparableRange(
  current: InsightRange,
  previous: InsightRange,
  now: number,
): InsightRange | null {
  if (previous.end <= previous.start || now <= current.start) return null;
  if (now >= current.end) return previous;
  const end = Math.min(previous.end, previous.start + now - current.start);
  return end > previous.start ? { start: previous.start, end } : null;
}

function startOfDay(at: number) {
  return new Date(at).setHours(0, 0, 0, 0);
}
function shiftDay(at: number, days: number) {
  const date = new Date(at);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days).getTime();
}
function unitStart(at: number, unit: InsightUnit) {
  const date = new Date(at);
  if (unit === "hour") return at - (date.getMinutes() * 60_000 + (at % 60_000));
  if (unit === "day") return startOfDay(at);
  if (unit === "week") return shiftDay(at, -((date.getDay() + 6) % 7));
  return new Date(date.getFullYear(), date.getMonth(), 1).getTime();
}
function nextUnit(start: number, unit: InsightUnit) {
  if (unit === "hour") return start + HOUR;
  if (unit === "day") return shiftDay(start, 1);
  if (unit === "week") return shiftDay(start, 7);
  const date = new Date(start);
  return new Date(date.getFullYear(), date.getMonth() + 1, 1).getTime();
}

/** An open-ended range such as all history starts at its first record. */
function visibleStart(data: InsightData) {
  const { range, until } = data;
  if (range.start > 0 && until - range.start <= 3 * 366 * DAY) return range.start;
  let first = until;
  for (const { item } of data.messages) first = Math.min(first, item.at);
  for (const run of data.runs) first = Math.min(first, run.start);
  for (const { item } of data.tasks) first = Math.min(first, item.at);
  for (const thread of data.created) first = Math.min(first, thread.created);
  return Math.max(range.start, first);
}

const UNIT_LENGTH = { hour: HOUR, day: DAY, week: 7 * DAY, month: 30 * DAY } as const;
/** Units that give a readable chart, finest first, and the one to start with. */
export function insightUnits(data: InsightData): {
  readonly units: readonly InsightUnit[];
  readonly initial: InsightUnit;
} {
  const length = data.until - visibleStart(data);
  const all = ["hour", "day", "week", "month"] as const;
  const units = all.filter(
    (unit) =>
      length / UNIT_LENGTH[unit] <= MAX_BUCKETS &&
      (unit === "hour" || length > UNIT_LENGTH[unit]) &&
      (unit !== "hour" || length <= 7 * DAY),
  );
  const fitting: InsightUnit =
    length <= 2 * DAY
      ? "hour"
      : length <= 93 * DAY
        ? "day"
        : length <= 800 * DAY
          ? "week"
          : "month";
  return { units: units.length > 0 ? units : ["month"], initial: fitting };
}

export interface InsightBucket extends InsightRange {
  readonly value: number;
}

function insightBuckets(data: InsightData, unit: InsightUnit): readonly InsightRange[] {
  const buckets: InsightRange[] = [];
  const first = visibleStart(data);
  if (data.until <= first) return buckets;
  for (let at = unitStart(first, unit); at < data.until;) {
    const end = nextUnit(at, unit);
    buckets.push({ start: Math.max(at, data.range.start), end: Math.min(end, data.range.end) });
    at = end;
  }
  return buckets;
}

function bucketIndex(buckets: readonly InsightRange[], at: number) {
  let low = 0;
  let high = buckets.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const bucket = buckets[middle]!;
    if (at < bucket.start) high = middle - 1;
    else if (at >= bucket.end) low = middle + 1;
    else return middle;
  }
  return -1;
}

export function insightSeries(
  data: InsightData,
  metric: InsightMetric,
  unit: InsightUnit,
): readonly InsightBucket[] {
  const buckets = insightBuckets(data, unit);
  const values = buckets.map(() => 0);
  const add = (at: number, by = 1) => {
    const index = bucketIndex(buckets, at);
    if (index >= 0) values[index]! += by;
  };
  if (metric === "messages") for (const { item } of data.messages) add(item.at);
  if (metric === "created") for (const thread of data.created) add(thread.created);
  if (metric === "tasks") for (const { item } of data.tasks) add(item.at);
  if (metric === "threads") {
    const seen = new Set<string>();
    for (const { item, thread } of data.messages) {
      const index = bucketIndex(buckets, item.at);
      const key = `${index}:${insightThreadKey(thread)}`;
      if (index < 0 || seen.has(key)) continue;
      seen.add(key);
      values[index]! += 1;
    }
  }
  if (metric === "runtime") {
    for (const run of data.runs) {
      for (
        let index = bucketIndex(buckets, run.start);
        index >= 0 && index < buckets.length && buckets[index]!.start < run.end;
        index += 1
      ) {
        const bucket = buckets[index]!;
        values[index]! += Math.min(run.end, bucket.end) - Math.max(run.start, bucket.start);
      }
    }
  }
  return buckets.map((bucket, index) => ({ ...bucket, value: values[index]! }));
}

/** The conversations behind one value of a chart, largest first. */
export function insightThreadsFor(
  data: InsightData,
  metric: InsightMetric,
  window: InsightRange = data.range,
  includes: (at: number) => boolean = (at) => at >= window.start && at < window.end,
): readonly InsightThreadCount[] {
  const threads = new Map<string, InsightThread>();
  const counts = new Map<string, number>();
  const add = (thread: InsightThread, by = 1) => {
    const key = insightThreadKey(thread);
    threads.set(key, thread);
    increment(counts, key, by);
  };
  if (metric === "messages" || metric === "threads") {
    for (const { item, thread } of data.messages) if (includes(item.at)) add(thread);
  } else if (metric === "created") {
    for (const thread of data.created) if (includes(thread.created)) add(thread);
  } else if (metric === "tasks") {
    for (const { item, thread } of data.tasks) if (includes(item.at)) add(thread);
  } else {
    for (const run of data.runs) {
      const length = Math.min(run.end, window.end) - Math.max(run.start, window.start);
      if (length > 0) add(run.thread, length);
    }
  }
  return ranked(counts).map(([key, count]) => ({ thread: threads.get(key)!, count }));
}

/** Total time covered by at least one interval. */
export function mergedLength(intervals: readonly InsightRange[]): number {
  let total = 0;
  let covered = Number.NEGATIVE_INFINITY;
  for (const { start, end } of [...intervals].sort((left, right) => left.start - right.start)) {
    if (end <= covered) continue;
    total += end - Math.max(start, covered);
    covered = end;
  }
  return total;
}

/** The most intervals open at once. One that ends as another starts does not overlap it. */
export function peakParallel(intervals: readonly InsightRange[]): {
  readonly count: number;
  readonly at: number | null;
} {
  const events = intervals
    .filter(({ start, end }) => end > start)
    .flatMap(({ start, end }) => [
      { at: start, by: 1 },
      { at: end, by: -1 },
    ])
    .sort((left, right) => left.at - right.at || left.by - right.by);
  let open = 0;
  let count = 0;
  let at: number | null = null;
  for (const event of events) {
    open += event.by;
    if (open > count) {
      count = open;
      at = event.at;
    }
  }
  return { count, at };
}

interface Peak {
  readonly value: number;
  readonly count: number;
  /** How many others share the count. */
  readonly tied: number;
}
function peakOf(counts: ReadonlyMap<number, number>): Peak | null {
  const count = Math.max(0, ...counts.values());
  if (count === 0) return null;
  const top = [...counts].filter((entry) => entry[1] === count).map(([value]) => value);
  return { value: Math.min(...top), count, tied: top.length - 1 };
}

export function insightOverview(data: InsightData) {
  const days = new Map<number, number>();
  const hours = new Map<number, number>();
  const weekdays = new Map<number, number>();
  const threads = new Set<string>();
  for (const { item, thread } of data.messages) {
    const date = new Date(item.at);
    increment(days, startOfDay(item.at));
    increment(hours, date.getHours());
    increment(weekdays, date.getDay());
    threads.add(insightThreadKey(thread));
  }
  let streak = 0;
  let longest = 0;
  let expected = Number.NaN;
  for (const day of [...days.keys()].sort((left, right) => left - right)) {
    streak = day === expected ? streak + 1 : 1;
    longest = Math.max(longest, streak);
    expected = shiftDay(day, 1);
  }
  return {
    messages: data.messages.length,
    threads: threads.size,
    created: data.created.length,
    createdByAgents: data.createdByAgents,
    activeDays: days.size,
    longestStreak: longest,
    perActiveDay: days.size === 0 ? null : data.messages.length / days.size,
    peakHour: peakOf(hours),
    /** 0 is Sunday. */
    peakWeekday: peakOf(weekdays),
    peakDay: peakOf(days),
    runtime: sum(data.runs.map((run) => run.end - run.start)),
    mergedRuntime: mergedLength(data.runs),
  };
}

export interface InsightDay {
  readonly start: number;
  readonly count: number;
}

export function insightDays(data: InsightData): readonly InsightDay[] {
  return insightSeries(data, "messages", "day").map(({ start, value }) => ({
    start: startOfDay(start),
    count: value,
  }));
}

/** Monday first, then hour. */
export function insightWeekHours(data: InsightData): readonly (readonly number[])[] {
  const grid = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0));
  for (const { item } of data.messages) {
    const date = new Date(item.at);
    grid[(date.getDay() + 6) % 7]![date.getHours()]! += 1;
  }
  return grid;
}

/**
 * Night is 18:00 to 06:00 and late night 00:00 to 05:00. A day runs from 05:00 when looking for the
 * earliest and latest message, so 01:30 counts as a late finish rather than an early start.
 */
export function insightHabits(data: InsightData) {
  let weekend = 0;
  let night = 0;
  let lateNight = 0;
  let earliest: { readonly at: number; readonly minute: number } | null = null;
  let latest: { readonly at: number; readonly minute: number } | null = null;
  const spans = new Map<string, { thread: InsightThread; start: number; end: number }>();
  for (const { item, thread } of data.messages) {
    const date = new Date(item.at);
    const hour = date.getHours();
    if (date.getDay() % 6 === 0) weekend += 1;
    if (hour < 6 || hour >= 18) night += 1;
    if (hour < LATE_NIGHT_ENDS) lateNight += 1;
    const minute = ((hour - LATE_NIGHT_ENDS + 24) % 24) * 60 + date.getMinutes();
    if (earliest === null || minute < earliest.minute) earliest = { at: item.at, minute };
    if (latest === null || minute > latest.minute) latest = { at: item.at, minute };
    const key = insightThreadKey(thread);
    const span = spans.get(key);
    if (span) span.end = item.at;
    else spans.set(key, { thread, start: item.at, end: item.at });
  }
  let longest: { readonly thread: InsightThread; readonly length: number } | null = null;
  for (const { thread, start, end } of spans.values()) {
    if (end - start > (longest?.length ?? 0)) longest = { thread, length: end - start };
  }
  const total = data.messages.length;
  const share = (count: number) => (total === 0 ? null : count / total);
  return {
    weekend: share(weekend),
    night: share(night),
    lateNight: share(lateNight),
    earliest: earliest?.at ?? null,
    latest: latest?.at ?? null,
    longest,
  };
}

interface Tally {
  messages: number;
  runs: number;
  childRuns: number;
  runtime: number;
  tasks: number;
  readonly threads: Map<string, InsightThread>;
  readonly threadMessages: Map<string, number>;
  readonly days: Set<number>;
  readonly models: Map<string, number>;
  readonly projects: Map<string, number>;
  readonly efforts: Map<string, number>;
}
const tally = (): Tally => ({
  messages: 0,
  runs: 0,
  childRuns: 0,
  runtime: 0,
  tasks: 0,
  threads: new Map(),
  threadMessages: new Map(),
  days: new Set(),
  models: new Map(),
  projects: new Map(),
  efforts: new Map(),
});
function tallies() {
  const groups = new Map<string, Tally>();
  return {
    groups,
    of: (key: string) => {
      const known = groups.get(key);
      if (known) return known;
      const group = tally();
      groups.set(key, group);
      return group;
    },
  };
}
const threadCounts = (group: Tally): readonly InsightThreadCount[] =>
  ranked(group.threadMessages).map(([key, count]) => ({ thread: group.threads.get(key)!, count }));
const top = (counts: ReadonlyMap<string, number>) => ranked(counts)[0]?.[0] ?? null;

export function insightProjects(data: InsightData) {
  const { groups, of } = tallies();
  const samples = new Map<string, InsightThread>();
  const group = (thread: InsightThread) => {
    const key = insightProjectKey(thread);
    if (!samples.has(key)) samples.set(key, thread);
    return of(key);
  };
  for (const { item, thread } of data.messages) {
    const entry = group(thread);
    entry.messages += 1;
    entry.threads.set(insightThreadKey(thread), thread);
    increment(entry.threadMessages, insightThreadKey(thread));
    entry.days.add(startOfDay(item.at));
    if (item.model !== "") increment(entry.models, item.model);
  }
  for (const run of data.runs) group(run.thread).runtime += run.end - run.start;
  for (const { thread } of data.tasks) group(thread).tasks += 1;
  const names = new Map<string, number>();
  for (const thread of samples.values()) increment(names, thread.project);
  return [...groups]
    .map(([key, entry]) => {
      const sample = samples.get(key)!;
      return {
        key,
        name: sample.project,
        environmentId: sample.environmentId,
        /** Another project in the list has this name. */
        sharedName: names.get(sample.project)! > 1,
        messages: entry.messages,
        share: data.messages.length === 0 ? 0 : entry.messages / data.messages.length,
        activeDays: entry.days.size,
        model: top(entry.models),
        runtime: entry.runtime,
        tasks: entry.tasks,
        threads: threadCounts(entry),
      };
    })
    .sort((left, right) => right.messages - left.messages || right.runtime - left.runtime);
}
export type InsightProject = ReturnType<typeof insightProjects>[number];

export function insightModels(data: InsightData, by: "provider" | "model") {
  const { groups, of } = tallies();
  const labels = new Map<string, { readonly provider: string; readonly model: string }>();
  const group = ({ provider, model }: { readonly provider: string; readonly model: string }) => {
    const key = by === "provider" ? provider : JSON.stringify([provider, model]);
    if (!labels.has(key)) labels.set(key, { provider, model });
    return of(key);
  };
  for (const { item, thread } of data.messages) {
    const entry = group(item);
    entry.messages += 1;
    entry.threads.set(insightThreadKey(thread), thread);
    increment(entry.threadMessages, insightThreadKey(thread));
    increment(entry.projects, thread.project);
  }
  for (const { item } of data.startedRuns) {
    const entry = group(item);
    entry.runs += 1;
    if (item.child) entry.childRuns += 1;
    if (item.effort) increment(entry.efforts, item.effort);
  }
  for (const run of data.runs) group(run.item).runtime += run.end - run.start;
  return [...groups]
    .map(([key, entry]) => ({
      key,
      ...labels.get(key)!,
      messages: entry.messages,
      share: data.messages.length === 0 ? 0 : entry.messages / data.messages.length,
      runs: entry.runs,
      childRuns: entry.childRuns,
      runtime: entry.runtime,
      project: top(entry.projects),
      efforts: ranked(entry.efforts),
      threads: threadCounts(entry),
    }))
    .sort((left, right) => right.messages - left.messages || right.runs - left.runs);
}
export type InsightModel = ReturnType<typeof insightModels>[number];

export function insightCollaboration(data: InsightData) {
  const statuses = { completed: 0, failed: 0, cancelled: 0, interrupted: 0, active: 0, unknown: 0 };
  const pairs = new Map<string, { from: string; to: string; count: number }>();
  const projects = new Map<string, number>();
  const durations: number[] = [];
  let untimed = 0;
  for (const { item, thread } of data.tasks) {
    statuses[item.status] += 1;
    const key = JSON.stringify([item.from, item.to]);
    const pair = pairs.get(key) ?? { from: item.from, to: item.to, count: 0 };
    pair.count += 1;
    pairs.set(key, pair);
    increment(projects, thread.project);
    if (item.status === "active" || item.status === "unknown") continue;
    if (item.end !== null && item.end >= item.at) durations.push(item.end - item.at);
    else untimed += 1;
  }
  const ended = statuses.completed + statuses.failed + statuses.cancelled + statuses.interrupted;
  const models = (child: boolean) => {
    const counts = new Map<string, number>();
    for (const { item } of data.startedRuns) {
      if (item.child === child && item.model !== "") increment(counts, item.model);
    }
    return top(counts);
  };
  return {
    total: data.tasks.length,
    statuses,
    ended,
    completionRate: ended === 0 ? null : statuses.completed / ended,
    averageDuration: durations.length === 0 ? null : sum(durations) / durations.length,
    timed: durations.length,
    untimed,
    peak: peakParallel(data.runs),
    runtime: sum(data.runs.map((run) => run.end - run.start)),
    mergedRuntime: mergedLength(data.runs),
    mainModel: models(false),
    childModel: models(true),
    project: ranked(projects)[0] ?? null,
    pairs: [...pairs.values()].sort((left, right) => right.count - left.count),
  };
}

export interface InsightTimelineRun extends InsightRange {
  readonly id: string;
  readonly lane: number;
  readonly child: boolean;
  readonly running: boolean;
  readonly model: string;
  readonly thread: InsightThread;
}
/** One local day's runs, each in the first lane that is free when it starts. */
export function insightTimeline(data: InsightData, day: number) {
  const start = startOfDay(day);
  const end = shiftDay(start, 1);
  const free: number[] = [];
  const runs: InsightTimelineRun[] = [];
  for (const run of [...data.runs].sort((left, right) => left.start - right.start)) {
    if (run.end <= start || run.start >= end) continue;
    const from = Math.max(run.start, start);
    const to = Math.min(run.end, end);
    const open = free.findIndex((until) => until <= from);
    const lane = open < 0 ? free.length : open;
    free[lane] = to;
    runs.push({
      id: `${run.thread.environmentId}:${run.item.id}`,
      start: from,
      end: to,
      lane,
      child: run.item.child,
      running: run.item.end === null && run.end === to,
      model: run.item.model,
      thread: run.thread,
    });
  }
  return { start, end, lanes: free.length, runs };
}

/** Local days with a run, oldest first. */
export function insightRunDays(data: InsightData): readonly number[] {
  const days = new Set<number>();
  for (const run of data.runs) {
    for (let day = startOfDay(run.start); day < run.end; day = shiftDay(day, 1)) days.add(day);
  }
  return [...days].sort((left, right) => left - right);
}
