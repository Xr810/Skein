import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";
import {
  filterInsights,
  insightRange,
  insightUsageWindow,
  type InsightThread,
} from "./insights.ts";

const range = { period: "month", offset: 0, from: "", to: "" } as const;
describe("insight periods", () => {
  it("requests hourly usage within one local day only and includes the comparison in daily scans", () => {
    const start = Date.parse("2027-01-02T00:00:00");
    const next = Date.parse("2027-01-03T00:00:00");
    const prior = Date.parse("2027-01-01T00:00:00");
    expect(insightUsageWindow(start, next, prior)).toMatchObject({
      resolution: "hour",
      sinceDay: "2027-01-02",
      untilDay: "2027-01-02",
    });
    expect(insightUsageWindow(start, next + 1, prior)).toMatchObject({
      resolution: "day",
      sinceDay: "2027-01-01",
      untilDay: "2027-01-03",
    });
  });
  it("compares a partial month at the same local time and clamps a shorter previous month", () => {
    const now = Date.parse("2027-01-02T00:30:00");
    expect(insightRange(range, now)).toEqual({
      start: Date.parse("2027-01-01T00:00:00"),
      end: now,
      previousStart: Date.parse("2026-12-01T00:00:00"),
      previousEnd: Date.parse("2026-12-02T00:30:00"),
    });
    const march = Date.parse("2028-03-31T12:00:00");
    expect(insightRange(range, march)?.previousEnd).toBe(Date.parse("2028-03-01T00:00:00"));
    expect(insightRange({ ...range, offset: -1 }, march)?.previousEnd).toBe(
      Date.parse("2028-02-01T00:00:00"),
    );
  });
  it("keeps custom days inclusive across daylight saving changes without counting the following midnight", () => {
    const now = Date.parse("2026-04-01T00:00:00");
    const custom = { period: "custom", offset: 0, from: "2026-03-07", to: "2026-03-09" } as const;
    expect(insightRange(custom, now)).toEqual({
      start: Date.parse("2026-03-07T00:00:00"),
      end: Date.parse("2026-03-10T00:00:00"),
      previousStart: Date.parse("2026-03-04T00:00:00"),
      previousEnd: Date.parse("2026-03-07T00:00:00"),
    });
    expect(insightRange({ ...custom, to: "2026-03-01" }, now)).toBeNull();
  });
  it("counts a crossing run without leaking messages from another period or model", () => {
    const base = { model: "x", provider: "codex" };
    const thread: InsightThread = {
      environmentId: EnvironmentId.make("one"),
      threadId: ThreadId.make("thread"),
      projectId: ProjectId.make("a"),
      project: "a",
      title: "test",
      created: 1,
      messages: [
        { ...base, id: "first", at: 10 },
        { ...base, id: "last", at: 20 },
        { ...base, id: "other", at: 12, model: "y" },
      ],
      runs: [
        { ...base, id: "overlap", at: 1, end: 12, child: false },
        { ...base, id: "before", at: 1, end: 10, child: false },
      ],
      tasks: [],
    };
    const [selected] = filterInsights([thread], 10, 20, { project: "", provider: "", model: "x" });
    expect(selected?.messages.map((m) => m.id)).toEqual(["first"]);
    expect(selected?.runs.map((r) => r.id)).toEqual(["overlap"]);
  });
});
