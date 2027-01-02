import {
  insightDays,
  insightHabits,
  insightOverview,
  insightThreadsFor,
  insightWeekHours,
  type InsightData,
  type InsightDay,
} from "@t3tools/client-runtime/insight-stats";
import type { InsightProps } from "@t3tools/client-runtime/insights";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  HOURS,
  WEEK,
  heatClass,
  HeatLegend,
  InsightFact,
  InsightSection,
  InsightThreads,
  useInsightFormat,
  useRovingFocus,
} from "./insightUi";

const mondayFirst = (at: number) => (new Date(at).getDay() + 6) % 7;

/** Messages per day over recent months. It stays put while the period below it changes. */
export function InsightCalendar({
  data,
  loading,
  openThread,
}: {
  readonly data: InsightData;
  readonly loading: boolean;
  readonly openThread: InsightProps["openThread"];
}) {
  const gt = useGT();
  const text = useInsightFormat();
  const [selected, setSelected] = useState<number | null>(null);
  const days = insightDays(data);
  const totals = insightOverview(data);
  const day = days.find(({ start }) => start === selected);
  const waiting = loading && totals.messages === 0;
  const figure = (value: number) => (waiting ? "–" : text.count(value));
  return (
    <InsightSection
      title={gt`Activity`}
      aside={
        <span className="text-xs text-muted-foreground">
          {text.longMonth(data.range.start)} – {text.longMonth(data.range.end - 1)}
        </span>
      }
    >
      <div className="flex flex-col gap-x-10 gap-y-5 @3xl:flex-row @3xl:items-center">
        <div className="min-w-0 flex-1 space-y-3">
          <DayHeatmap
            key={days[0]?.start}
            days={days}
            selected={selected}
            onSelect={(start) => setSelected(start === selected ? null : start)}
          />
          <div className="flex justify-end">
            <HeatLegend />
          </div>
        </div>
        <dl className="flex shrink-0 gap-x-10 gap-y-4 @3xl:w-52 @3xl:flex-col @3xl:border-s @3xl:border-border/60 @3xl:ps-8">
          <div>
            <dd className="text-4xl font-semibold tracking-tight text-foreground">
              {figure(totals.messages)}
            </dd>
            <dt className="mt-1 text-xs text-muted-foreground">
              <T>Messages you sent</T>
            </dt>
          </div>
          <div className="flex gap-x-8 @max-3xl:items-end">
            <div>
              <dd className="text-xl font-semibold tracking-tight text-foreground">
                {figure(totals.activeDays)}
              </dd>
              <dt className="mt-0.5 text-xs text-muted-foreground">
                <T>Active days</T>
              </dt>
            </div>
            <div>
              <dd className="text-xl font-semibold tracking-tight text-foreground">
                {figure(totals.longestStreak)}
              </dd>
              <dt className="mt-0.5 text-xs text-muted-foreground">
                <T>Longest streak</T>
              </dt>
            </div>
          </div>
        </dl>
      </div>
      {day ? (
        <div className="border-t border-border/60 pt-4">
          <InsightThreads
            key={day.start}
            title={text.longDay(day.start)}
            items={insightThreadsFor(data, "messages", {
              start: day.start,
              end: new Date(day.start).setHours(24, 0, 0, 0),
            })}
            format={(count) => gt`${{ count }} sent`}
            openThread={openThread}
            onClose={() => setSelected(null)}
          />
        </div>
      ) : null}
    </InsightSection>
  );
}

/** A narrow window opens on the latest weeks. */
function showLatest(node: HTMLDivElement | null) {
  if (node) node.scrollLeft = node.scrollWidth;
}

function DayHeatmap({
  days,
  selected,
  onSelect,
}: {
  readonly days: readonly InsightDay[];
  readonly selected: number | null;
  readonly onSelect: (start: number) => void;
}) {
  const gt = useGT();
  const text = useInsightFormat();
  const roving = useRovingFocus(days.length, { x: 7, y: 1 });
  const first = days[0];
  if (first === undefined) return null;
  const offset = mondayFirst(first.start);
  const weeks = Math.ceil((offset + days.length) / 7);
  const max = Math.max(1, ...days.map(({ count }) => count));
  const column = (index: number) => Math.floor((offset + index) / 7) + 2;
  const months = days.flatMap(({ start }, index) =>
    new Date(start).getDate() === 1 && column(index) <= weeks
      ? [{ start, column: column(index) }]
      : [],
  );
  return (
    <div ref={showLatest} className="overflow-x-auto p-0.5">
      <div
        role="group"
        aria-label={gt`Messages by day`}
        onKeyDown={roving.onKeyDown}
        className="grid gap-0.75"
        style={{
          gridTemplateColumns: `2rem repeat(${weeks}, minmax(0.625rem, 1.625rem))`,
          minWidth: `${weeks * 0.8125 + 2}rem`,
        }}
      >
        <span aria-hidden className="h-4" style={{ gridRow: 1, gridColumn: 1 }} />
        {months.map((month) => (
          <span
            key={month.start}
            aria-hidden
            className="w-0 text-2xs whitespace-nowrap text-muted-foreground"
            style={{ gridRow: 1, gridColumn: month.column }}
          >
            {text.month(month.start)}
          </span>
        ))}
        {[0, 2, 4, 6].map((weekday) => (
          <span
            key={weekday}
            aria-hidden
            className="h-0 self-center text-2xs leading-0 text-muted-foreground"
            style={{ gridRow: weekday + 2, gridColumn: 1 }}
          >
            {text.weekday((weekday + 1) % 7)}
          </span>
        ))}
        {days.map((day, index) => {
          const label = gt`${{ day: text.longDay(day.start) }}: ${{ count: day.count }} sent`;
          return (
            <SharedTooltipTrigger
              key={day.start}
              label={label}
              render={
                <button
                  type="button"
                  {...roving.mark(index)}
                  aria-label={label}
                  aria-pressed={selected === day.start}
                  onClick={() => onSelect(day.start)}
                  className={cn(
                    heatClass(day.count, max),
                    "aspect-square w-full rounded-xs @3xl:rounded-sm",
                  )}
                  style={{ gridRow: ((offset + index) % 7) + 2, gridColumn: column(index) }}
                />
              }
            />
          );
        })}
      </div>
    </div>
  );
}

export function InsightRhythm({
  data,
  openThread,
}: {
  readonly data: InsightData;
  readonly openThread: InsightProps["openThread"];
}) {
  const gt = useGT();
  const text = useInsightFormat();
  const [slot, setSlot] = useState<{ readonly day: number; readonly hour: number } | null>(null);
  const habits = insightHabits(data);
  const totals = insightOverview(data);
  const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const tied = (count: number) => (count > 0 ? gt`${{ count }} more tied` : null);
  return (
    <InsightSection
      title={gt`When you work`}
      info={gt`Shares are of the messages you sent, in ${{ zone }} time. Night is ${{ nightStart: text.hourOfDay(18) }} to ${{ nightEnd: text.hourOfDay(6) }}, and late is ${{ lateStart: text.hourOfDay(0) }} to ${{ lateEnd: text.hourOfDay(5) }}. For the earliest and latest times, a day starts at ${{ lateEnd: text.hourOfDay(5) }}. A chat's span runs from your first message to your last.`}
    >
      <div className="grid gap-x-10 gap-y-6 @3xl:grid-cols-[minmax(0,1fr)_17rem]">
        <div className="space-y-6">
          <WeekHeatmap
            grid={insightWeekHours(data)}
            selected={slot}
            onSelect={(day, hour) =>
              setSlot(slot?.day === day && slot.hour === hour ? null : { day, hour })
            }
          />
          <div className="grid gap-x-10 gap-y-4 @lg:grid-cols-2">
            {habits.night === null ? null : (
              <Split
                left={gt`Daytime`}
                right={gt`Night`}
                share={1 - habits.night}
                note={
                  habits.lateNight ? gt`${{ share: text.percent(habits.lateNight) }} late` : null
                }
              />
            )}
            {habits.weekend === null ? null : (
              <Split left={gt`Weekdays`} right={gt`Weekends`} share={1 - habits.weekend} />
            )}
          </div>
        </div>
        <dl className="@3xl:border-s @3xl:border-border/60 @3xl:ps-8">
          {totals.peakHour === null ? null : (
            <InsightFact
              label={gt`Peak hour`}
              value={text.hourOfDay(totals.peakHour.value)}
              note={tied(totals.peakHour.tied)}
            />
          )}
          {totals.peakWeekday === null ? null : (
            <InsightFact
              label={gt`Busiest weekday`}
              value={text.weekday(totals.peakWeekday.value, "long")}
              note={tied(totals.peakWeekday.tied)}
            />
          )}
          {totals.peakDay === null ? null : (
            <InsightFact
              label={gt`Busiest day`}
              value={text.day(totals.peakDay.value)}
              note={tied(totals.peakDay.tied)}
            />
          )}
          {totals.perActiveDay === null ? null : (
            <InsightFact
              label={gt`Messages per active day`}
              value={text.decimal(totals.perActiveDay)}
            />
          )}
          {habits.earliest === null ? null : (
            <InsightFact
              label={gt`Earliest start`}
              value={text.time(habits.earliest)}
              note={text.day(habits.earliest)}
            />
          )}
          {habits.latest === null ? null : (
            <InsightFact
              label={gt`Latest finish`}
              value={text.time(habits.latest)}
              note={text.day(habits.latest)}
            />
          )}
          {habits.longest === null ? null : (
            <InsightFact
              label={gt`Longest chat span`}
              value={
                <button
                  type="button"
                  className="cursor-pointer rounded-sm underline decoration-border underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  onClick={() => openThread(habits.longest!.thread)}
                >
                  {text.duration(habits.longest.length)}
                </button>
              }
            />
          )}
        </dl>
      </div>
      {slot ? (
        <div className="border-t border-border/60 pt-4">
          <InsightThreads
            key={`${slot.day}:${slot.hour}`}
            title={`${text.weekday((slot.day + 1) % 7, "long")}, ${text.hourOfDay(slot.hour)}`}
            items={insightThreadsFor(
              data,
              "messages",
              data.range,
              (at) => mondayFirst(at) === slot.day && new Date(at).getHours() === slot.hour,
            )}
            format={(count) => gt`${{ count }} sent`}
            openThread={openThread}
            onClose={() => setSlot(null)}
          />
        </div>
      ) : null}
    </InsightSection>
  );
}

/** Two shares of one whole. */
function Split({
  left,
  right,
  share,
  note,
}: {
  readonly left: string;
  readonly right: string;
  readonly share: number;
  readonly note?: string | null;
}) {
  const text = useInsightFormat();
  return (
    <div className="space-y-2 text-xs">
      <div aria-hidden className="flex h-1.5 gap-0.5">
        {[share, 1 - share].map((part, index) =>
          part > 0 ? (
            <div
              key={index === 0 ? "left" : "right"}
              className={cn("min-w-1 rounded-full", index === 0 ? "bg-primary" : "bg-primary/30")}
              style={{ flex: `${part} 1 0` }}
            />
          ) : null,
        )}
      </div>
      <div className="flex justify-between gap-3 text-muted-foreground">
        <span>
          {left} <span className="text-foreground tabular-nums">{text.percent(share)}</span>
        </span>
        <span>
          {right} <span className="text-foreground tabular-nums">{text.percent(1 - share)}</span>
          {note ? ` · ${note}` : null}
        </span>
      </div>
    </div>
  );
}

function WeekHeatmap({
  grid,
  selected,
  onSelect,
}: {
  readonly grid: readonly (readonly number[])[];
  readonly selected: { readonly day: number; readonly hour: number } | null;
  readonly onSelect: (day: number, hour: number) => void;
}) {
  const gt = useGT();
  const text = useInsightFormat();
  const roving = useRovingFocus(7 * 24, { x: 1, y: 24 });
  const max = Math.max(1, ...grid.flat());
  return (
    <div
      role="group"
      aria-label={gt`Messages by weekday and hour`}
      onKeyDown={roving.onKeyDown}
      className="grid grid-cols-[2rem_repeat(24,minmax(0,1fr))] gap-0.75"
    >
      {WEEK.flatMap((day) => [
        <span key={day} aria-hidden className="self-center text-2xs text-muted-foreground">
          {text.weekday((day + 1) % 7)}
        </span>,
        ...HOURS.map((hour) => {
          const count = grid[day]![hour]!;
          const label = gt`${{ weekday: text.weekday((day + 1) % 7, "long") }}, ${{ hour: text.hourOfDay(hour) }}: ${{ count }} sent`;
          return (
            <SharedTooltipTrigger
              key={`${day}:${hour}`}
              label={label}
              render={
                <button
                  type="button"
                  {...roving.mark(day * 24 + hour)}
                  aria-label={label}
                  aria-pressed={selected?.day === day && selected.hour === hour}
                  onClick={() => onSelect(day, hour)}
                  className={cn(heatClass(count, max), "h-5 rounded-sm")}
                />
              }
            />
          );
        }),
      ])}
      <span aria-hidden />
      {[0, 6, 12, 18].map((hour) => (
        <span key={hour} aria-hidden className="col-span-6 pt-0.5 text-2xs text-muted-foreground">
          {text.hourOfDay(hour)}
        </span>
      ))}
    </div>
  );
}
