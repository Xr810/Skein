import { comparableRange, insightData } from "@t3tools/client-runtime/insight-stats";
import type { InsightProps } from "@t3tools/client-runtime/insights";
import { T } from "gt-react";

import { InsightRhythm } from "./InsightActivity";
import { InsightModels, InsightProjects } from "./InsightBreakdowns";
import { InsightCollaboration } from "./InsightCollaboration";
import { InsightTrend } from "./InsightTrend";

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
    <>
      <InsightTrend
        data={data}
        before={before}
        openThread={openThread}
        incomplete={!!props.incomplete}
      />
      {data.messages.length > 0 ? <InsightRhythm data={data} openThread={openThread} /> : null}
      <div className="grid gap-4 has-[li>button[aria-expanded=true]]:items-start lg:grid-cols-2">
        <InsightProjects data={data} openThread={openThread} />
        <InsightModels data={data} before={before} openThread={openThread} />
      </div>
      {data.runs.length + data.tasks.length > 0 ? (
        <InsightCollaboration data={data} openThread={openThread} />
      ) : null}
    </>
  );
}
