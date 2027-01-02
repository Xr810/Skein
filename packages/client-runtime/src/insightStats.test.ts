// oxlint-disable effecttsgo/global-date -- Tests exercise the local calendar.
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import type { InsightThread } from "./insights.ts";
import {
  comparableRange,
  insightCollaboration,
  insightData,
  insightHabits,
  insightOverview,
  insightProjects,
  insightSeries,
  insightTimeline,
  insightUnits,
  mergedLength,
  peakParallel,
} from "./insightStats.ts";

const at = (day: number, hour = 0, minute = 0) => new Date(2026, 10, day, hour, minute).getTime();
const range = { start: at(1), end: at(31) };
const message = (id: string, time: number) => ({ id, at: time, provider: "codex", model: "gpt" });
const run = (id: string, start: number, end: number | null, child = false) => ({
  id,
  at: start,
  end,
  provider: "codex",
  model: "gpt",
  child,
});
const thread = (id: string, values: Partial<InsightThread> = {}): InsightThread => ({
  environmentId: EnvironmentId.make("mac"),
  threadId: ThreadId.make(id),
  projectId: ProjectId.make("skein"),
  project: "Skein",
  title: id,
  created: at(1),
  messages: [],
  runs: [],
  tasks: [],
  ...values,
});

describe("insight intervals", () => {
  it("merges overlaps and ends a run before the next one starts", () => {
    const intervals = [
      { start: 0, end: 10 },
      { start: 5, end: 8 },
      { start: 10, end: 20 },
      { start: 30, end: 40 },
    ];
    expect(mergedLength(intervals)).toBe(30);
    expect(peakParallel(intervals)).toEqual({ count: 2, at: 5 });
  });

  it("cuts runs to the range, and a running one to now", () => {
    const data = insightData(
      [
        thread("a", {
          runs: [
            run("early", at(0, 23), at(1, 1)),
            run("open", at(2, 10), null, true),
            run("gone", at(0, 1), at(0, 2)),
          ],
        }),
      ],
      range,
      at(2, 12),
    );
    expect(insightOverview(data).runtime).toBe(3 * 3_600_000);
    expect(data.startedRuns.map(({ item }) => item.id)).toEqual(["open"]);
    const series = insightSeries(data, "runtime", "day");
    expect(series.map(({ value }) => value / 3_600_000)).toEqual([1, 2]);
    expect(insightTimeline(data, at(2)).runs).toMatchObject([{ lane: 0, running: true }]);
  });
});

describe("insight totals", () => {
  const data = insightData(
    [
      thread("a", {
        messages: [message("1", at(2, 9)), message("2", at(3, 1, 30)), message("3", at(4, 9))],
      }),
      // A second connection to the same machine reports the same message.
      thread("a", { messages: [message("1", at(2, 9))] }),
      thread("b", { created: at(0), messages: [message("4", at(7, 20)), message("5", range.end)] }),
      thread("child", { created: at(5), runs: [run("r", at(5), at(5, 1), true)] }),
      thread("other", {
        environmentId: EnvironmentId.make("server"),
        created: at(0),
        messages: [message("1", at(7, 21))],
      }),
    ],
    range,
    at(8),
  );

  it("counts each message, thread and local day once", () => {
    expect(insightOverview(data)).toMatchObject({
      messages: 5,
      threads: 3,
      created: 1,
      createdByAgents: 1,
      activeDays: 4,
      longestStreak: 3,
      peakHour: { value: 9, count: 2, tied: 0 },
      peakDay: { value: at(7), count: 2 },
    });
    const days = insightSeries(data, "threads", "day");
    expect(days).toHaveLength(7);
    expect(days.at(-1)?.value).toBe(2);
  });

  it("keeps same-named projects on two machines apart", () => {
    expect(insightProjects(data).map(({ messages, sharedName }) => [messages, sharedName])).toEqual(
      [
        [4, true],
        [1, true],
      ],
    );
  });

  it("reads 01:30 as a late finish", () => {
    const habits = insightHabits(data);
    expect(habits.earliest).toBe(at(2, 9));
    expect(habits.latest).toBe(at(3, 1, 30));
    expect(habits.lateNight).toBe(1 / 5);
  });

  it("starts all history at its first record", () => {
    const all = insightData(
      [thread("a", { created: at(2), messages: [message("1", at(2, 9))] })],
      { start: 0, end: at(8) },
      at(8),
    );
    expect(insightUnits(all).initial).toBe("day");
    expect(insightSeries(all, "messages", "day").map(({ value }) => value)).toEqual([
      1, 0, 0, 0, 0, 0,
    ]);
  });
});

it("rates completion over ended delegations only", () => {
  const task = (
    id: string,
    status: InsightThread["tasks"][number]["status"],
    end: number | null,
  ) => ({ id, at: at(2), end, from: "gpt", to: "opus", status });
  const result = insightCollaboration(
    insightData(
      [
        thread("a", {
          tasks: [
            task("1", "completed", at(2, 1)),
            task("2", "failed", at(2, 3)),
            task("3", "cancelled", null),
            task("4", "active", null),
            task("5", "unknown", null),
            task("6", "interrupted", at(2, 2)),
          ],
        }),
      ],
      range,
      at(8),
    ),
  );
  expect(result).toMatchObject({
    total: 6,
    ended: 4,
    completionRate: 1 / 4,
    averageDuration: 2 * 3_600_000,
    untimed: 1,
    pairs: [{ from: "gpt", to: "opus", count: 6 }],
  });
});

it("compares an unfinished range with the same progress of the last one", () => {
  const previous = { start: at(-29), end: at(1) };
  expect(comparableRange(range, previous, at(4))).toEqual({
    start: previous.start,
    end: previous.start + at(4) - range.start,
  });
  expect(comparableRange(range, previous, at(40))).toBe(previous);
  expect(comparableRange(range, { start: 0, end: 0 }, at(4))).toBeNull();
});
