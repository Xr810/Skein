import {
  insightOverview,
  insightSeries,
  insightThreadsFor,
  insightUnits,
  type InsightBucket,
  type InsightData,
  type InsightMetric,
  type InsightUnit,
} from "@t3tools/client-runtime/insight-stats";
import type { InsightProps } from "@t3tools/client-runtime/insights";
import { msg, T, useGT, useMessages } from "gt-react";
import { ChartColumnIcon, ChartLineIcon, TableIcon } from "lucide-react";
import { useState, type KeyboardEvent, type MouseEvent } from "react";

import { cn } from "~/lib/utils";
import { InlineButton } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { InsightNote, InsightThreads, useInsightFormat } from "./insightUi";

const METRICS = {
  messages: msg("Messages"),
  threads: msg("Active chats"),
  created: msg("New chats"),
  runtime: msg("Agent time"),
  tasks: msg("Subagents"),
} satisfies Record<InsightMetric, string>;
const METRIC_ORDER = Object.keys(METRICS) as InsightMetric[];
const UNITS = {
  hour: msg("Hour"),
  day: msg("Day"),
  week: msg("Week"),
  month: msg("Month"),
} satisfies Record<InsightUnit, string>;
type View = "line" | "bar" | "table";

export function InsightTrend({
  data,
  before,
  openThread,
  incomplete,
}: {
  readonly data: InsightData;
  readonly before: InsightData | null;
  readonly openThread: InsightProps["openThread"];
  readonly incomplete: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const text = useInsightFormat();
  const [metric, setMetric] = useState<InsightMetric>("messages");
  const [view, setView] = useState<View>("bar");
  const [chosenUnit, setChosenUnit] = useState<InsightUnit | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const { units, initial } = insightUnits(data);
  const unit = chosenUnit !== null && units.includes(chosenUnit) ? chosenUnit : initial;
  const series = insightSeries(data, metric, unit);
  const picked = series.find(({ start }) => start === selected);
  const metricLabel = m(METRICS[metric]);

  const now = insightOverview(data);
  const last = before === null ? null : insightOverview(before);
  // A previous period with no messages may only be missing history, so it is not a baseline.
  const comparable = last !== null && last.messages > 0;
  const figures: Record<InsightMetric, readonly [number, number | undefined]> = {
    messages: [now.messages, last?.messages],
    threads: [now.threads, last?.threads],
    created: [now.created, last?.created],
    runtime: [now.runtime, last?.runtime],
    tasks: [data.tasks.length, before?.tasks.length],
  };
  const change = ([value, old]: readonly [number, number | undefined]) => {
    if (!comparable || !old) return null;
    if (value === old) return gt`No change`;
    const percent = text.percent(Math.abs(value - old) / old);
    return value > old ? gt`Up ${{ percent }}` : gt`Down ${{ percent }}`;
  };

  const format = (value: number) =>
    incomplete && value === 0
      ? gt`Unavailable`
      : metric === "runtime"
        ? text.duration(value)
        : text.count(value);
  const label = ({ start, end }: InsightBucket) => {
    if (unit === "hour") return `${text.day(start)}, ${text.time(start)}`;
    if (unit === "day") return text.longDay(start);
    if (unit === "month") return text.longMonth(start);
    return gt`${{ from: text.day(start) }} to ${{ to: text.day(end - 1) }}`;
  };
  const axisLabel = ({ start }: InsightBucket) => {
    if (unit === "hour")
      return new Date(start).getHours() === 0 && series.length > 24
        ? text.day(start)
        : text.time(start);
    return unit === "month" ? text.longMonth(start) : text.day(start);
  };

  return (
    <section
      aria-label={gt`Trend`}
      className="@container min-w-0 overflow-hidden rounded-xl border border-border/60 bg-card"
    >
      <div
        role="group"
        aria-label={gt`Trend metric`}
        className="grid grid-cols-2 border-b border-border/60 @lg:grid-cols-3 @3xl:grid-cols-5"
      >
        {METRIC_ORDER.map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={metric === option}
            onClick={() => setMetric(option)}
            className="group relative min-w-0 cursor-pointer px-4 py-3.5 text-left outline-none hover:bg-foreground/3 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-pressed:bg-foreground/4 sm:px-5"
          >
            <span className="block truncate text-xs text-muted-foreground group-aria-pressed:text-foreground">
              {m(METRICS[option])}
            </span>
            <span className="mt-1 block truncate text-xl font-semibold tracking-tight text-foreground">
              {option === "runtime"
                ? text.duration(figures[option][0])
                : text.count(figures[option][0])}
            </span>
            {comparable ? (
              <span className="mt-0.5 block min-h-4 truncate text-xs text-muted-foreground">
                {change(figures[option])}
              </span>
            ) : null}
            <span
              aria-hidden
              className="absolute inset-x-0 bottom-0 hidden h-0.5 bg-primary group-aria-pressed:block"
            />
          </button>
        ))}
      </div>
      <div className="space-y-5 p-4 sm:p-5">
        {metric === "runtime" ? (
          <InsightNote>
            {gt`How long agents ran, added up, so agents running at the same time each count. Counting overlaps once, it was ${{ time: text.duration(now.mergedRuntime) }}.`}
          </InsightNote>
        ) : null}
        <div className="flex min-h-7 flex-wrap items-center gap-1">
          <p className="me-auto text-xs text-muted-foreground">
            {comparable && before !== null
              ? gt`Compared with ${{ from: text.longDay(before.range.start) }} to ${{ to: text.longDay(before.range.end - 1) }}`
              : null}
          </p>
          {units.length > 1 ? (
            <Select
              value={unit}
              onValueChange={(next) => {
                if (next) setChosenUnit(next);
              }}
            >
              <SelectTrigger aria-label={gt`Group by`} size="compact" variant="ghost">
                <SelectValue>{m(UNITS[unit])}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {units.map((option) => (
                  <SelectItem key={option} value={option}>
                    {m(UNITS[option])}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
          <ToggleGroup
            aria-label={gt`Trend view`}
            value={[view]}
            onValueChange={(next) => {
              const value = next[0];
              if (value === "line" || value === "bar" || value === "table") setView(value);
            }}
          >
            <Toggle value="line" aria-label={gt`Line chart`}>
              <ChartLineIcon />
            </Toggle>
            <Toggle value="bar" aria-label={gt`Bar chart`}>
              <ChartColumnIcon />
            </Toggle>
            <Toggle value="table" aria-label={gt`Table`}>
              <TableIcon />
            </Toggle>
          </ToggleGroup>
        </div>
        {view === "table" ? (
          <div className="max-h-72 overflow-y-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{m(UNITS[unit])}</TableHead>
                  <TableHead>{metricLabel}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {series.map((bucket) => (
                  <TableRow key={bucket.start}>
                    <TableCell>
                      <InlineButton onClick={() => setSelected(bucket.start)}>
                        {label(bucket)}
                      </InlineButton>
                    </TableCell>
                    <TableCell>{format(bucket.value)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : (
          <TrendPlot
            name={metricLabel}
            series={series}
            bars={view === "bar"}
            ticks={trendTicks(
              Math.max(0, ...series.map(({ value }) => value)),
              metric === "runtime",
            )}
            selected={selected}
            onSelect={setSelected}
            format={format}
            label={label}
            axisLabel={axisLabel}
          />
        )}
        {incomplete && (
          <InsightNote>
            <T>Some history is unavailable. Empty periods may have missing activity.</T>
          </InsightNote>
        )}
        {picked ? (
          <InsightThreads
            key={`${metric}:${picked.start}`}
            title={label(picked)}
            items={insightThreadsFor(data, metric, picked)}
            format={metric === "threads" ? (count) => gt`${{ count }} sent` : format}
            openThread={openThread}
            onClose={() => setSelected(null)}
          />
        ) : null}
        {metric === "threads" ? (
          <InsightNote>
            <T>
              A chat active in several periods counts once in each, so these can add up to more than
              the total above.
            </T>
          </InsightNote>
        ) : null}
      </div>
    </section>
  );
}

const MINUTE = 60_000;
const DAY_MINUTES = 1440;
const TIME_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720, DAY_MINUTES];

function trendTicks(peak: number, time: boolean): readonly number[] {
  const unit = time ? MINUTE : 1;
  const raw = Math.max(peak / unit, 1) / 4;
  const scale = 10 ** Math.floor(Math.log10(raw));
  const nice = time
    ? (TIME_STEPS.find((step) => step >= raw) ?? Math.ceil(raw / DAY_MINUTES) * DAY_MINUTES)
    : Math.max(1, [1, 2, 5, 10].find((step) => step * scale >= raw)! * scale);
  const step = nice * unit;
  const count = Math.max(1, Math.ceil(peak / step));
  return Array.from({ length: count + 1 }, (_, index) => index * step);
}

function TrendPlot({
  name,
  series,
  bars,
  ticks,
  selected,
  onSelect,
  format,
  label,
  axisLabel,
}: {
  readonly name: string;
  readonly series: readonly InsightBucket[];
  readonly bars: boolean;
  readonly ticks: readonly number[];
  readonly selected: number | null;
  readonly onSelect: (start: number) => void;
  readonly format: (value: number) => string;
  readonly label: (bucket: InsightBucket) => string;
  readonly axisLabel: (bucket: InsightBucket) => string;
}) {
  const [active, setActive] = useState<number | null>(null);
  const count = series.length;
  const max = ticks.at(-1)!;
  const x = (index: number) => ((index + 0.5) / count) * 100;
  const y = (value: number) => 100 - (value / max) * 100;
  const shown = active === null ? undefined : series[active];
  const focused = shown ?? series[count - 1];
  const picked = series.findIndex(({ start }) => start === selected);
  const line = series.map(({ value }, index) => `${x(index)},${y(value)}`).join(" L");

  const indexAt = (event: MouseEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    const index = Math.floor(((event.clientX - bounds.left) / bounds.width) * count);
    return Math.max(0, Math.min(count - 1, index));
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const from = active ?? count - 1;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (focused) onSelect(focused.start);
      return;
    }
    const next = {
      ArrowLeft: from - 1,
      ArrowDown: from - 1,
      ArrowRight: from + 1,
      ArrowUp: from + 1,
      Home: 0,
      End: count - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setActive(Math.max(0, Math.min(count - 1, next)));
  };
  if (count === 0) return null;
  const stride = Math.ceil(count / 7);
  const axis = Array.from({ length: Math.ceil(count / stride) }, (_, index) => index * stride);
  const dots = [...new Set([active, picked, count === 1 ? 0 : null])];

  return (
    <div className="flex gap-3">
      <div aria-hidden className="relative h-52 w-11 shrink-0">
        {ticks.map((tick) => (
          <span
            key={tick}
            className="absolute right-0 -translate-y-1/2 text-2xs whitespace-nowrap text-muted-foreground tabular-nums"
            style={{ top: `${y(tick)}%` }}
          >
            {tick === 0 ? "0" : format(tick)}
          </span>
        ))}
      </div>
      <div className="min-w-0 flex-1">
        <div
          role="slider"
          tabIndex={0}
          aria-label={name}
          aria-valuemin={0}
          aria-valuemax={count - 1}
          aria-valuenow={active ?? count - 1}
          aria-valuetext={focused ? `${label(focused)}: ${format(focused.value)}` : undefined}
          className="relative h-52 cursor-pointer touch-pan-y rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          onPointerMove={(event) => setActive(indexAt(event))}
          onPointerLeave={() => setActive(null)}
          onFocus={(event) => {
            if (event.currentTarget.matches(":focus-visible")) setActive(count - 1);
          }}
          onBlur={() => setActive(null)}
          onKeyDown={onKeyDown}
          onClick={(event) => {
            const bucket = series[indexAt(event)];
            if (bucket) onSelect(bucket.start);
          }}
        >
          {ticks.map((tick) => (
            <div
              key={tick}
              className={cn(
                "absolute inset-x-0 border-t",
                tick === 0 ? "border-border" : "border-border/50",
              )}
              style={{ top: `${y(tick)}%` }}
            />
          ))}
          {active === null ? null : (
            <div
              className={cn(
                "absolute inset-y-0",
                bars ? "bg-foreground/5" : "w-px bg-foreground/30",
              )}
              style={
                bars
                  ? { left: `${(active / count) * 100}%`, width: `${100 / count}%` }
                  : { left: `${x(active)}%` }
              }
            />
          )}
          {bars ? (
            <div className="absolute inset-0 flex items-end">
              {series.map((bucket, index) => (
                <div
                  key={bucket.start}
                  className={cn(
                    "flex h-full min-w-0 flex-1 items-end",
                    count <= 48 ? "px-0.5" : count <= 100 && "px-px",
                  )}
                >
                  <div
                    className={cn(
                      "mx-auto w-full max-w-5 rounded-t-sm bg-primary",
                      picked >= 0 && picked !== index && "opacity-40",
                    )}
                    style={{ height: `${(bucket.value / max) * 100}%` }}
                  />
                </div>
              ))}
            </div>
          ) : (
            <svg
              aria-hidden
              className="absolute inset-0 size-full overflow-visible text-primary"
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
            >
              <path
                d={`M${x(0)},100 L${line} L${x(count - 1)},100 Z`}
                fill="currentColor"
                fillOpacity={0.1}
              />
              <path
                d={`M${line}`}
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            </svg>
          )}
          {bars
            ? null
            : dots.map((index) => {
                const bucket = index === null ? undefined : series[index];
                return index === null || bucket === undefined ? null : (
                  <div
                    key={index}
                    className="absolute size-2.5 -translate-1/2 rounded-full border-2 border-background bg-primary"
                    style={{ left: `${x(index)}%`, top: `${y(bucket.value)}%` }}
                  />
                );
              })}
          {shown && active !== null ? (
            <div
              className={cn(
                "surface-glass pointer-events-none absolute top-2 z-10 rounded-lg border border-border/50 px-2.5 py-1.5 text-xs whitespace-nowrap shadow-lg",
                active >= count / 2 ? "-translate-x-[calc(100%+0.625rem)]" : "translate-x-2.5",
              )}
              style={{ left: `${x(active)}%` }}
            >
              <div className="text-muted-foreground">{label(shown)}</div>
              <div className="mt-0.5 font-medium text-foreground tabular-nums">
                {format(shown.value)}
              </div>
            </div>
          ) : null}
        </div>
        <div aria-hidden className="relative mt-2 h-4 text-2xs text-muted-foreground">
          {axis.map((index) => (
            <span
              key={index}
              className="absolute -translate-x-1/2 whitespace-nowrap"
              style={{ left: `${x(index)}%` }}
            >
              {axisLabel(series[index]!)}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
