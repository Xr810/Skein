import {
  insightDays,
  insightHabits,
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
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  HOURS,
  WEEK,
  heatClass,
  HeatLegend,
  InsightFact,
  InsightFacts,
  InsightNote,
  InsightSection,
  InsightThreads,
  useInsightFormat,
  useRovingFocus,
} from "./insightUi";

const mondayFirst = (at: number) => (new Date(at).getDay() + 6) % 7;
const yearOf = (at: number) => new Date(at).getFullYear();
type Selection =
  | { readonly kind: "day"; readonly start: number }
  | { readonly kind: "slot"; readonly day: number; readonly hour: number };

export function InsightActivity({
  data,
  openThread,
}: {
  readonly data: InsightData;
  readonly openThread: InsightProps["openThread"];
}) {
  const gt = useGT();
  const text = useInsightFormat();
  const [selection, setSelection] = useState<Selection | null>(null);
  const [chosenYear, setChosenYear] = useState<number | null>(null);
  const days = insightDays(data);
  const years = [...new Set(days.map(({ start }) => yearOf(start)))];
  const byYear = days.length > 371;
  const year = chosenYear !== null && years.includes(chosenYear) ? chosenYear : years.at(-1);
  const shown = byYear ? days.filter(({ start }) => yearOf(start) === year) : days;
  const habits = insightHabits(data);
  const share = (value: number | null) => (value === null ? gt`No data` : text.percent(value));
  const rest = (value: number | null) => share(value === null ? null : 1 - value);
  const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;

  const picked = (() => {
    if (selection?.kind === "slot") {
      return {
        title: `${text.weekday((selection.day + 1) % 7, "long")}, ${text.hourOfDay(selection.hour)}`,
        items: insightThreadsFor(
          data,
          "messages",
          data.range,
          (at) => mondayFirst(at) === selection.day && new Date(at).getHours() === selection.hour,
        ),
      };
    }
    const day = days.find(({ start }) => start === selection?.start);
    if (day === undefined) return null;
    const end = new Date(day.start).setHours(24, 0, 0, 0);
    return {
      title: text.longDay(day.start),
      items: insightThreadsFor(data, "messages", { start: day.start, end }),
    };
  })();

  return (
    <InsightSection title={gt`When you work`} aside={<HeatLegend />}>
      {days.length > 1 ? (
        <div className="space-y-3">
          {byYear ? (
            <ToggleGroup
              aria-label={gt`Year`}
              value={[String(year)]}
              onValueChange={(next) => {
                if (next[0]) setChosenYear(Number(next[0]));
              }}
            >
              {years.map((option) => (
                <Toggle key={option} value={String(option)}>
                  {option}
                </Toggle>
              ))}
            </ToggleGroup>
          ) : null}
          <DayHeatmap
            key={shown[0]?.start}
            days={shown}
            selected={selection?.kind === "day" ? selection.start : null}
            onSelect={(start) => setSelection({ kind: "day", start })}
          />
        </div>
      ) : null}
      <WeekHeatmap
        grid={insightWeekHours(data)}
        selected={selection?.kind === "slot" ? selection : null}
        onSelect={(day, hour) => setSelection({ kind: "slot", day, hour })}
      />
      {picked ? (
        <InsightThreads
          key={picked.title}
          title={picked.title}
          items={picked.items}
          format={(count) => gt`${{ count }} sent`}
          openThread={openThread}
          onClose={() => setSelection(null)}
        />
      ) : null}
      <InsightFacts>
        <InsightFact label={gt`Weekdays`} value={rest(habits.weekend)} />
        <InsightFact label={gt`Weekends`} value={share(habits.weekend)} />
        <InsightFact label={gt`Daytime`} value={rest(habits.night)} />
        <InsightFact
          label={gt`Night`}
          value={share(habits.night)}
          note={habits.lateNight ? gt`${{ share: text.percent(habits.lateNight) }} late` : null}
        />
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
      </InsightFacts>
      {habits.longest === null ? null : (
        <div className="flex min-w-0 items-baseline gap-3 text-sm">
          <span className="shrink-0 text-muted-foreground">
            <T>Longest chat span</T>
          </span>
          <button
            type="button"
            dir="auto"
            className="ms-auto min-w-0 cursor-pointer truncate rounded-sm outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            onClick={() => openThread(habits.longest!.thread)}
          >
            {habits.longest.thread.title || gt`Untitled chat`}
          </button>
          <span className="shrink-0 tabular-nums">{text.duration(habits.longest.length)}</span>
        </div>
      )}
      <InsightNote>
        {gt`Shares are of the messages you sent, in ${{ zone }} time. Night is ${{ nightStart: text.hourOfDay(18) }} to ${{ nightEnd: text.hourOfDay(6) }}, and late is ${{ lateStart: text.hourOfDay(0) }} to ${{ lateEnd: text.hourOfDay(5) }}. For the earliest and latest times, a day starts at ${{ lateEnd: text.hourOfDay(5) }}. A chat's span runs from your first message to your last.`}
      </InsightNote>
    </InsightSection>
  );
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
  const offset = days[0] ? mondayFirst(days[0].start) : 0;
  const weeks = Math.ceil((offset + days.length) / 7);
  // A month reads as a calendar page, and longer ranges as one column per week.
  const page = weeks <= 6;
  const roving = useRovingFocus(days.length, page ? { x: 1, y: 7 } : { x: 7, y: 1 });
  const max = Math.max(1, ...days.map(({ count }) => count));
  const cells = days.map((day, index) => {
    const place = offset + index;
    const week = Math.floor(place / 7);
    const weekday = place % 7;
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
              page
                ? "h-9 rounded-md text-xs text-foreground tabular-nums"
                : "aspect-square w-full rounded-xs",
            )}
            style={
              page
                ? { gridRow: week + 2, gridColumn: weekday + 1 }
                : { gridRow: weekday + 2, gridColumn: week + 2 }
            }
          >
            {page ? new Date(day.start).getDate() : null}
          </button>
        }
      />
    );
  });
  if (page) {
    return (
      <div
        role="group"
        aria-label={gt`Messages by day`}
        onKeyDown={roving.onKeyDown}
        className="grid grid-cols-7 gap-1"
      >
        {WEEK.map((day) => (
          <span key={day} aria-hidden className="pb-1 text-center text-2xs text-muted-foreground">
            {text.weekday((day + 1) % 7)}
          </span>
        ))}
        {cells}
      </div>
    );
  }
  const months = days.flatMap(({ start }, index) => {
    const date = new Date(start).getDate();
    return date === 1 || (index === 0 && date <= 15)
      ? [{ start, column: Math.floor((offset + index) / 7) + 2 }]
      : [];
  });
  return (
    <div className="overflow-x-auto p-0.5 pb-2">
      <div
        role="group"
        aria-label={gt`Messages by day`}
        onKeyDown={roving.onKeyDown}
        className="grid gap-0.5"
        style={{
          gridTemplateColumns: `2rem repeat(${weeks}, minmax(0.625rem, 1.5rem))`,
          minWidth: `${weeks * 0.75 + 2}rem`,
        }}
      >
        {months.map(({ start, column }) => (
          <span
            key={start}
            aria-hidden
            className="w-0 pb-1 text-2xs whitespace-nowrap text-muted-foreground"
            style={{ gridRow: 1, gridColumn: column }}
          >
            {text.month(start)}
          </span>
        ))}
        {[0, 2, 4].map((day) => (
          <span
            key={day}
            aria-hidden
            className="h-0 self-start text-2xs text-muted-foreground"
            style={{ gridRow: day + 2, gridColumn: 1 }}
          >
            {text.weekday(day + 1)}
          </span>
        ))}
        {cells}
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
    <div className="space-y-2">
      <h3 className="text-xs text-muted-foreground">
        <T>By weekday and hour</T>
      </h3>
      <div
        role="group"
        aria-label={gt`Messages by weekday and hour`}
        onKeyDown={roving.onKeyDown}
        className="grid grid-cols-[2rem_repeat(24,minmax(0,1fr))] gap-0.5"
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
                    className={cn(heatClass(count, max), "h-5 rounded-xs")}
                  />
                }
              />
            );
          }),
        ])}
        <span aria-hidden />
        {[0, 6, 12, 18].map((hour) => (
          <span key={hour} aria-hidden className="col-span-6 pt-1 text-2xs text-muted-foreground">
            {text.hourOfDay(hour)}
          </span>
        ))}
      </div>
    </div>
  );
}
