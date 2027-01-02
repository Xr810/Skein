import {
  comparableRange,
  insightData,
  insightOverview,
  type InsightData,
} from "@t3tools/client-runtime/insight-stats";
import type { InsightProps } from "@t3tools/client-runtime/insights";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { InsightActivity } from "./InsightActivity";
import { InsightModels, InsightProjects } from "./InsightBreakdowns";
import { InsightCollaboration } from "./InsightCollaboration";
import { InsightTrend } from "./InsightTrend";
import {
  INSIGHT_COLORS,
  InsightFact,
  InsightFacts,
  InsightNote,
  useInsightFormat,
} from "./insightUi";

export function InsightStats(props: InsightProps) {
  const { threads, previous, start, end, previousStart, previousEnd, openThread } = props;
  const now = end;
  const data = insightData(threads, { start, end }, now);
  const compared = comparableRange({ start, end }, { start: previousStart, end: previousEnd }, now);
  const before = compared === null ? null : insightData(previous, compared, compared.end);
  const records =
    data.messages.length +
    data.runs.length +
    data.tasks.length +
    data.created.length +
    data.createdByAgents;
  if (records === 0) {
    return (
      <p className="py-16 text-center text-sm text-muted-foreground">
        <T>No activity in this period.</T>
      </p>
    );
  }
  return (
    <div className={cn("space-y-8", INSIGHT_COLORS)}>
      <InsightOverview data={data} before={before} />
      <InsightTrend data={data} openThread={openThread} incomplete={!!props.incomplete} />
      {data.messages.length > 0 ? <InsightActivity data={data} openThread={openThread} /> : null}
      <InsightProjects data={data} openThread={openThread} />
      <InsightModels data={data} before={before} openThread={openThread} />
      {data.runs.length + data.tasks.length > 0 ? (
        <InsightCollaboration data={data} openThread={openThread} />
      ) : null}
    </div>
  );
}

function InsightOverview({
  data,
  before,
}: {
  readonly data: InsightData;
  readonly before: InsightData | null;
}) {
  const gt = useGT();
  const text = useInsightFormat();
  const [more, setMore] = useState(false);
  const now = insightOverview(data);
  const last = before === null ? null : insightOverview(before);
  // A previous period with no messages may only be missing history, so it is not a baseline.
  const comparable = last !== null && last.messages > 0;
  const change = (value: number, old: number | undefined) => {
    if (!comparable || old === undefined || old === 0) return null;
    if (value === old) return gt`No change`;
    const percent = text.percent(Math.abs(value - old) / old);
    return value > old ? gt`Up ${{ percent }}` : gt`Down ${{ percent }}`;
  };
  const tied = (count: number) => (count > 0 ? gt`${{ count }} more tied` : null);
  const none = gt`No data`;
  const headline = [
    {
      label: gt`Active chats`,
      value: text.count(now.threads),
      note: change(now.threads, last?.threads),
    },
    {
      label: gt`Messages you sent`,
      value: text.count(now.messages),
      note: change(now.messages, last?.messages),
    },
    {
      label: gt`Active days`,
      value: text.count(now.activeDays),
      note: change(now.activeDays, last?.activeDays),
    },
    {
      label: gt`Peak hour`,
      value: now.peakHour === null ? "-" : text.hourOfDay(now.peakHour.value),
      note: now.peakHour === null ? null : tied(now.peakHour.tied),
    },
  ];
  return (
    <section aria-label={gt`Overview`} className="space-y-5">
      <dl className="grid grid-cols-2 gap-x-6 gap-y-7 sm:grid-cols-4">
        {headline.map(({ label, value, note }) => (
          <div key={label} className="flex min-w-0 flex-col">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="mt-1 text-3xl font-medium tracking-tight text-foreground tabular-nums">
              {value}
            </dd>
            <dd className="mt-1 min-h-4 text-xs text-muted-foreground tabular-nums">{note}</dd>
          </div>
        ))}
      </dl>
      {more ? (
        <InsightFacts>
          <InsightFact
            label={gt`New chats`}
            value={text.count(now.created)}
            note={
              now.createdByAgents > 0
                ? gt`${{ count: now.createdByAgents }} more by agents`
                : change(now.created, last?.created)
            }
          />
          <InsightFact
            label={gt`Messages per active day`}
            value={now.perActiveDay === null ? none : text.decimal(now.perActiveDay)}
          />
          <InsightFact label={gt`Longest streak, days`} value={text.count(now.longestStreak)} />
          <InsightFact
            label={gt`Busiest weekday`}
            value={now.peakWeekday === null ? none : text.weekday(now.peakWeekday.value, "long")}
            note={now.peakWeekday === null ? null : tied(now.peakWeekday.tied)}
          />
          <InsightFact
            label={gt`Busiest day`}
            value={now.peakDay === null ? none : text.day(now.peakDay.value)}
            note={now.peakDay === null ? null : tied(now.peakDay.tied)}
          />
          <InsightFact
            label={gt`Agent time, added up`}
            value={text.duration(now.runtime)}
            note={change(now.runtime, last?.runtime)}
          />
          <InsightFact
            label={gt`Agent time, overlaps once`}
            value={text.duration(now.mergedRuntime)}
            note={change(now.mergedRuntime, last?.mergedRuntime)}
          />
        </InsightFacts>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <InsightNote>
          {comparable && before !== null
            ? gt`Compared with ${{ from: text.longDay(before.range.start) }} to ${{ to: text.longDay(before.range.end - 1) }}`
            : gt`No earlier activity to compare with`}
        </InsightNote>
        <Button size="xs" variant="ghost-muted" aria-expanded={more} onClick={() => setMore(!more)}>
          {more ? gt`Show fewer` : gt`More figures`}
        </Button>
      </div>
    </section>
  );
}
