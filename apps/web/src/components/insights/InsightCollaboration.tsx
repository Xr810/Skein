import {
  insightCollaboration,
  insightRunDays,
  insightTimeline,
  type InsightData,
} from "@t3tools/client-runtime/insight-stats";
import type { InsightProps } from "@t3tools/client-runtime/insights";
import { T, useGT } from "gt-react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  InsightFact,
  InsightFacts,
  InsightFigure,
  InsightNote,
  InsightSection,
  useInsightFormat,
  useRovingFocus,
} from "./insightUi";

type Collaboration = ReturnType<typeof insightCollaboration>;

export function InsightCollaboration({
  data,
  openThread,
}: {
  readonly data: InsightData;
  readonly openThread: InsightProps["openThread"];
}) {
  const gt = useGT();
  const text = useInsightFormat();
  const stats = insightCollaboration(data);
  const facts = (
    <>
      <InsightFact label={gt`Agent time, added up`} value={text.duration(stats.runtime)} />
      <InsightFact
        label={gt`Agent time, overlaps once`}
        value={text.duration(stats.mergedRuntime)}
      />
      {stats.mainModel === null ? null : (
        <InsightFact label={gt`Usual main model`} value={text.model(stats.mainModel)} />
      )}
      {stats.childModel === null ? null : (
        <InsightFact label={gt`Usual subagent model`} value={text.model(stats.childModel)} />
      )}
    </>
  );
  return (
    <InsightSection
      title={gt`Working with agents`}
      info={
        <T>
          Agent time includes any time a main agent spent waiting for its subagents. It measures
          tasks running, not time you worked or saved.
        </T>
      }
    >
      <dl className="grid grid-cols-2 gap-x-6 gap-y-5 @2xl:grid-cols-4">
        <InsightFigure
          label={gt`Delegated tasks`}
          value={text.count(stats.total)}
          note={stats.project === null ? null : text.project(stats.project[0])}
        />
        <InsightFigure
          label={gt`Completion rate`}
          value={stats.completionRate === null ? "–" : text.percent(stats.completionRate)}
          note={
            stats.ended === 0
              ? null
              : gt`${{ done: stats.statuses.completed }} of ${{ ended: stats.ended }} ended`
          }
        />
        <InsightFigure
          label={gt`Average task`}
          value={stats.averageDuration === null ? "–" : text.duration(stats.averageDuration)}
          note={stats.untimed > 0 ? gt`${{ count: stats.untimed }} without times` : null}
        />
        <InsightFigure
          label={gt`Most at once`}
          value={text.count(stats.peak.count)}
          note={stats.peak.at === null ? null : text.day(stats.peak.at)}
        />
      </dl>
      {stats.pairs.length > 1 ? (
        <div className="grid gap-x-10 gap-y-6 @3xl:grid-cols-2">
          <div className="space-y-4">
            <TaskStatuses stats={stats} />
            <dl>{facts}</dl>
          </div>
          <DelegationFlow pairs={stats.pairs} />
        </div>
      ) : (
        <div className="space-y-4">
          {stats.total > 0 ? <TaskStatuses stats={stats} /> : null}
          <InsightFacts>{facts}</InsightFacts>
        </div>
      )}
      {data.runs.length > 0 ? (
        <RunTimeline data={data} peakAt={stats.peak.at} openThread={openThread} />
      ) : null}
    </InsightSection>
  );
}

function TaskStatuses({ stats }: { readonly stats: Collaboration }) {
  const gt = useGT();
  const text = useInsightFormat();
  const statuses = [
    { key: "completed", label: gt`Completed`, color: "bg-success" },
    { key: "failed", label: gt`Failed`, color: "bg-destructive" },
    { key: "cancelled", label: gt`Cancelled`, color: "bg-warning" },
    { key: "interrupted", label: gt`Interrupted`, color: "bg-warning" },
    { key: "active", label: gt`In progress`, color: "bg-info" },
    { key: "unknown", label: gt`Unknown`, color: "bg-icon-muted" },
  ] as const;
  const shown = statuses.filter(({ key }) => stats.statuses[key] > 0);
  return (
    <div className="space-y-2.5">
      <h3 className="text-xs text-muted-foreground">
        <T>Task results</T>
      </h3>
      <div aria-hidden className="flex h-2 gap-0.5">
        {shown.map(({ key, color }) => (
          <div
            key={key}
            className={cn("min-w-1 rounded-xs first:rounded-l-full last:rounded-r-full", color)}
            style={{ flex: `${stats.statuses[key]} 1 0` }}
          />
        ))}
      </div>
      <ul className="flex flex-wrap gap-x-5 gap-y-1 text-xs">
        {shown.map(({ key, label, color }) => (
          <li key={key} className="flex items-center gap-1.5">
            <span aria-hidden className={cn("size-2 rounded-xs", color)} />
            <span className="text-muted-foreground">{label}</span>
            <span className="text-foreground tabular-nums">{text.count(stats.statuses[key])}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const FLOW_PAIRS = 10;
const FLOW_SIZE = 84;
const ROW_GAP = 20;

/** One row per pair, grouped by the delegating model so that ribbons never cross. */
function flowLayout(pairs: Collaboration["pairs"]) {
  const shown = pairs.slice(0, FLOW_PAIRS);
  const total = shown.reduce((sum, { count }) => sum + count, 0);
  let top = 0;
  const sources = [...new Set(shown.map(({ from }) => from))].map((from) => {
    const group = shown.filter((pair) => pair.from === from);
    const sizes = group.map(({ count }) => Math.max(2, (count / total) * FLOW_SIZE));
    const size = sizes.reduce((sum, part) => sum + part, 0);
    const height = size + ROW_GAP * group.length;
    const start = top + (height - size) / 2;
    let left = start;
    let right = top + ROW_GAP / 2;
    top += height;
    const links = group.map((pair, index) => {
      const part = sizes[index]!;
      const link = {
        ...pair,
        key: JSON.stringify([pair.from, pair.to]),
        size: part,
        top: right,
        path: `M0,${left} C50,${left} 50,${right} 100,${right} V${right + part} C50,${right + part} 50,${left + part} 0,${left + part} Z`,
      };
      left += part;
      right += part + ROW_GAP;
      return link;
    });
    // Counts hidden pairs too, so the total stays true when rows are left out.
    const count = pairs.reduce((sum, pair) => sum + (pair.from === from ? pair.count : 0), 0);
    return { from, count, height, size, top: start, links };
  });
  return { sources, height: top, hidden: pairs.length - shown.length };
}

/** Models on each side, joined by ribbons as thick as the number of tasks. */
function DelegationFlow({ pairs }: { readonly pairs: Collaboration["pairs"] }) {
  const gt = useGT();
  const text = useInsightFormat();
  const [active, setActive] = useState<string | null>(null);
  const { sources, height, hidden } = flowLayout(pairs);
  const links = sources.flatMap((source) => source.links);
  const digits = Math.max(...links.map(({ count }) => text.count(count).length));
  return (
    <div className="space-y-3">
      <h3 className="text-xs text-muted-foreground">
        <T>Who delegates to whom</T>
      </h3>
      <div className="grid grid-cols-[minmax(0,auto)_minmax(2rem,1fr)_minmax(0,auto)] gap-x-2 text-xs">
        <div aria-hidden>
          {sources.map((source) => (
            <div
              key={source.from}
              className="flex items-center justify-end gap-1.5"
              style={{ height: source.height }}
            >
              <span className="min-w-0 truncate text-muted-foreground">
                {text.model(source.from)}
              </span>
              <span className="font-medium text-foreground tabular-nums">
                {text.count(source.count)}
              </span>
            </div>
          ))}
        </div>
        <svg
          aria-hidden
          className="w-full text-primary"
          style={{ height }}
          viewBox={`0 0 100 ${height}`}
          preserveAspectRatio="none"
        >
          {links.map(({ key, path }) => (
            <path
              key={key}
              d={path}
              fill="currentColor"
              className="transition-opacity"
              opacity={active === null ? 0.35 : active === key ? 0.7 : 0.15}
              onPointerEnter={() => setActive(key)}
              onPointerLeave={() => setActive(null)}
            />
          ))}
          {sources.map(({ from, top, size }) => (
            <rect key={from} x={0} y={top} width={1} height={size} fill="currentColor" />
          ))}
          {links.map(({ key, top, size }) => (
            <rect key={key} x={99} y={top} width={1} height={size} fill="currentColor" />
          ))}
        </svg>
        <ul>
          {links.map((link) => {
            const label = gt`${{ from: text.model(link.from) }} to ${{ to: text.model(link.to) }}`;
            return (
              <SharedTooltipTrigger
                key={link.key}
                label={label}
                render={
                  <li
                    className="relative flex items-center gap-1.5"
                    style={{ height: link.size + ROW_GAP }}
                    onPointerEnter={() => setActive(link.key)}
                    onPointerLeave={() => setActive(null)}
                  >
                    <span className="sr-only">{label}</span>
                    <span
                      className="shrink-0 text-right font-medium text-foreground tabular-nums"
                      style={{ minWidth: `${digits}ch` }}
                    >
                      {text.count(link.count)}
                    </span>
                    <span
                      aria-hidden
                      className={cn(
                        "min-w-0 truncate text-muted-foreground",
                        active === link.key && "text-foreground",
                      )}
                    >
                      {text.model(link.to)}
                    </span>
                  </li>
                }
              />
            );
          })}
        </ul>
      </div>
      {hidden > 0 ? (
        <InsightNote>{gt`${{ count: hidden }} less common pairs are not shown.`}</InsightNote>
      ) : null}
    </div>
  );
}

const HOUR = 3_600_000;
const LANE = 16;

function RunTimeline({
  data,
  peakAt,
  openThread,
}: {
  readonly data: InsightData;
  readonly peakAt: number | null;
  readonly openThread: InsightProps["openThread"];
}) {
  const gt = useGT();
  const text = useInsightFormat();
  const [chosen, setChosen] = useState<number | null>(null);
  const days = insightRunDays(data);
  const initial = days.findLastIndex((day) => peakAt !== null && day <= peakAt);
  const index = chosen !== null && days.includes(chosen) ? days.indexOf(chosen) : initial;
  const day = days[index] ?? days.at(-1)!;
  const { start, end, lanes, runs } = insightTimeline(data, day);
  const roving = useRovingFocus(runs.length, { x: 1, y: 1 });
  const firstHour = Math.floor((Math.min(...runs.map((run) => run.start)) - start) / HOUR);
  const lastHour = Math.ceil((Math.max(...runs.map((run) => run.end)) - start) / HOUR);
  const from = start + firstHour * HOUR;
  const to = Math.min(end, start + Math.max(lastHour, firstHour + 1) * HOUR);
  const place = (at: number) => ((at - from) / (to - from)) * 100;
  const hours = Math.round((to - from) / HOUR);
  const step = [1, 2, 3, 4, 6].find((size) => hours / size <= 5) ?? 6;
  const marks = Array.from(
    { length: Math.ceil(hours / step) },
    (_, mark) => from + mark * step * HOUR,
  );
  const running = runs.some((run) => run.running);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs text-muted-foreground">
          <T>Timeline</T>
        </h3>
        <div className="flex items-center gap-1 text-xs text-muted-foreground">
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Earlier day`}
            disabled={index <= 0}
            onClick={() => setChosen(days[index - 1] ?? null)}
          >
            <ChevronLeftIcon />
          </Button>
          <span aria-live="polite" className="min-w-32 text-center tabular-nums">
            {text.longDay(day)}
          </span>
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Later day`}
            disabled={index >= days.length - 1}
            onClick={() => setChosen(days[index + 1] ?? null)}
          >
            <ChevronRightIcon />
          </Button>
        </div>
      </div>
      <div className="max-h-80 overflow-y-auto">
        <div
          role="group"
          aria-label={gt`Agent runs on ${{ day: text.longDay(day) }}`}
          onKeyDown={roving.onKeyDown}
          className="relative overflow-hidden border-b border-border"
          style={{ height: lanes * LANE + 4 }}
        >
          {marks.map((at) => (
            <div
              key={at}
              className="absolute inset-y-0 border-l border-border/50"
              style={{ left: `${place(at)}%` }}
            />
          ))}
          {runs.map((run, mark) => {
            const title = run.thread.title || gt`Untitled chat`;
            const times = gt`${{ from: text.time(run.start) }} to ${{ to: run.running ? gt`now` : text.time(run.end) }}`;
            const label = `${title} · ${text.model(run.model)} · ${times}`;
            return (
              <SharedTooltipTrigger
                key={run.id}
                label={label}
                render={
                  <button
                    type="button"
                    {...roving.mark(mark)}
                    aria-label={label}
                    onClick={() => openThread(run.thread)}
                    className={cn(
                      "absolute h-3 min-w-1 cursor-pointer rounded-xs outline-none hover:brightness-110 focus-visible:ring-2 focus-visible:ring-foreground focus-visible:ring-inset",
                      run.child ? "bg-primary/40" : "bg-primary",
                      run.running && "rounded-r-none border-r-3 border-foreground",
                    )}
                    style={{
                      top: run.lane * LANE + 2,
                      left: `${place(run.start)}%`,
                      width: `calc(${((run.end - run.start) / (to - from)) * 100}% - 1px)`,
                    }}
                  />
                }
              />
            );
          })}
        </div>
      </div>
      <div aria-hidden className="relative h-4 text-2xs text-muted-foreground">
        {marks.map((at) => (
          <span key={at} className="absolute whitespace-nowrap" style={{ left: `${place(at)}%` }}>
            {text.time(at)}
          </span>
        ))}
      </div>
      <ul className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
        <li className="flex items-center gap-1.5">
          <span aria-hidden className="size-2 rounded-xs bg-primary" />
          <T>Main agent</T>
        </li>
        <li className="flex items-center gap-1.5">
          <span aria-hidden className="size-2 rounded-xs bg-primary/40" />
          <T>Subagent</T>
        </li>
        {running ? (
          <li className="flex items-center gap-1.5">
            <span aria-hidden className="h-3 w-0.75 bg-foreground" />
            <T>Still running</T>
          </li>
        ) : null}
      </ul>
    </div>
  );
}
