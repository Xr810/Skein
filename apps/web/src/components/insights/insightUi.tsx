import { insightThreadKey, type InsightThreadCount } from "@t3tools/client-runtime/insight-stats";
import type { InsightProps } from "@t3tools/client-runtime/insights";
import { formatModelSlugName } from "@t3tools/shared/model";
import { formatCount, formatPercent } from "@t3tools/shared/usageFormat";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { InfoIcon } from "lucide-react";
import { useState, type KeyboardEvent, type ReactNode } from "react";

import { usePrimarySettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { resolveHour12 } from "~/timestampFormat";
import { Button, InlineButton } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";

/** Validated categorical order. A color stays with its row when the sort changes. */
export const INSIGHT_COLORS =
  "[--viz-1:#257de0] [--viz-2:#f47230] [--viz-3:#00b894] [--viz-4:#f2a600] [--viz-5:#ee7fac] [--viz-6:#008a17] [--viz-7:#6a4ce2] dark:[--viz-1:#338ced] dark:[--viz-2:#e76624] dark:[--viz-3:#00a888] dark:[--viz-4:#d28e05] dark:[--viz-5:#e24d8b] dark:[--viz-6:#0aac23] dark:[--viz-7:#9887ef]";
export const COLOR_COUNT = 7;
export const insightColor = (rank: number) =>
  rank < COLOR_COUNT ? `var(--viz-${rank + 1})` : "var(--contrast-icon-muted)";

export function useInsightFormat() {
  const locale = useLocale();
  const m = useMessages();
  const gt = useGT();
  const hour12 = usePrimarySettings((settings) => resolveHour12(settings.timestampFormat));
  const date = (at: number, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, options).format(at);
  return {
    count: (value: number) => formatCount(value, locale),
    decimal: (value: number) =>
      new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value),
    percent: (share: number) => formatPercent(share, 0, locale),
    duration: (ms: number) => formatDuration(ms, m),
    day: (at: number) => date(at, { month: "short", day: "numeric" }),
    longDay: (at: number) =>
      date(at, { weekday: "short", year: "numeric", month: "short", day: "numeric" }),
    month: (at: number) => date(at, { month: "short" }),
    /** Both ends, with the year only where it is needed. */
    dates: (from: number, to: number) => {
      const year = new Date(from).getFullYear();
      const plain = year === new Date(to).getFullYear() && year === new Date().getFullYear();
      const options: Intl.DateTimeFormatOptions = {
        month: "short",
        day: "numeric",
        ...(plain ? {} : { year: "numeric" }),
      };
      const [first, last] = [date(from, options), date(to, options)];
      return first === last ? first : `${first} – ${last}`;
    },
    longMonth: (at: number) => date(at, { year: "numeric", month: "short" }),
    time: (at: number) => date(at, { hour: "numeric", minute: "2-digit", hour12 }),
    hourOfDay: (hour: number) =>
      date(new Date(2024, 0, 1, hour).getTime(), { hour: "2-digit", minute: "2-digit", hour12 }),
    /** 0 is Sunday. */
    weekday: (day: number, width: "short" | "long" = "short") =>
      date(new Date(2024, 0, 7 + day).getTime(), { weekday: width }),
    model: (model: string) => (model === "" ? gt`Unknown` : formatModelSlugName(model)),
    project: (name: string) => (name === "" ? gt`Ungrouped` : name),
  };
}

export function InsightSection({
  title,
  info,
  aside,
  children,
}: {
  readonly title: string;
  /** How the figures are counted. */
  readonly info?: ReactNode;
  readonly aside?: ReactNode;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  return (
    <section
      aria-label={title}
      className="@container min-w-0 space-y-5 rounded-xl border border-border/60 bg-card p-4 sm:p-5"
    >
      <div className="flex min-h-7 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex items-center gap-1.5">
          <h2 className="text-sm font-medium text-foreground">{title}</h2>
          {info ? (
            <Popover>
              <PopoverTrigger
                openOnHover
                render={<InlineButton tone="muted" />}
                aria-label={gt`How this is counted`}
              >
                <InfoIcon className="size-3.5" aria-hidden />
              </PopoverTrigger>
              <PopoverPopup side="top" tooltipStyle>
                <div className="max-w-72 leading-relaxed text-pretty">{info}</div>
              </PopoverPopup>
            </Popover>
          ) : null}
        </div>
        {aside}
      </div>
      {children}
    </section>
  );
}

export function InsightFacts({ children }: { readonly children: ReactNode }) {
  return <dl className="grid gap-x-10 @lg:grid-cols-2">{children}</dl>;
}

export function InsightFact({
  label,
  value,
  note,
}: {
  readonly label: string;
  readonly value: ReactNode;
  readonly note?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-4 py-1.5 text-sm">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right text-foreground tabular-nums">
        {note ? <span className="me-2 text-xs text-muted-foreground">{note}</span> : null}
        {value}
      </dd>
    </div>
  );
}

/** A large figure that leads its card. */
export function InsightFigure({
  label,
  value,
  note,
}: {
  readonly label: string;
  readonly value: ReactNode;
  readonly note?: ReactNode;
}) {
  return (
    <div className="min-w-0">
      <dt className="truncate text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 truncate text-2xl font-semibold tracking-tight text-foreground">
        {value}
      </dd>
      {note ? <dd className="mt-0.5 truncate text-xs text-muted-foreground">{note}</dd> : null}
    </div>
  );
}

export function InsightNote({ children }: { readonly children: ReactNode }) {
  return <p className="text-xs leading-relaxed text-pretty text-muted-foreground">{children}</p>;
}

const SHORT_LIST = 5;

export function InsightThreads({
  title,
  items,
  format,
  openThread,
  onClose,
}: {
  readonly title?: string;
  readonly items: readonly InsightThreadCount[];
  readonly format: (count: number) => string;
  readonly openThread: InsightProps["openThread"];
  readonly onClose?: () => void;
}) {
  const gt = useGT();
  const text = useInsightFormat();
  const [all, setAll] = useState(false);
  return (
    <div>
      {title === undefined ? null : (
        <div className="flex items-center justify-between gap-3 pb-1">
          <h3 aria-live="polite" className="text-sm font-medium text-foreground">
            {title}
          </h3>
          {onClose ? (
            <Button size="xs" variant="ghost-muted" onClick={onClose}>
              <T>Close</T>
            </Button>
          ) : null}
        </div>
      )}
      {items.length === 0 ? (
        <p className="py-2 text-sm text-muted-foreground">
          <T>No chats here.</T>
        </p>
      ) : (
        <ul className="-mx-2">
          {(all ? items : items.slice(0, SHORT_LIST)).map(({ thread, count }) => (
            <li key={insightThreadKey(thread)}>
              <button
                type="button"
                className="flex w-full min-w-0 cursor-pointer items-baseline gap-3 rounded-md px-2 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                onClick={() => openThread(thread)}
              >
                <span dir="auto" className="min-w-0 flex-1 truncate text-foreground">
                  {thread.title || gt`Untitled chat`}
                </span>
                <span
                  dir="auto"
                  className="max-w-[30%] shrink-0 truncate text-xs text-muted-foreground"
                >
                  {text.project(thread.project)}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {format(count)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {items.length > SHORT_LIST ? (
        <Button size="xs" variant="ghost-muted" onClick={() => setAll(!all)}>
          {all ? gt`Show fewer` : gt`Show all ${{ count: items.length }}`}
        </Button>
      ) : null}
    </div>
  );
}

/** One tab stop for many marks; arrow keys move between them. */
export function useRovingFocus(count: number, steps: { readonly x: number; readonly y: number }) {
  const [focused, setFocused] = useState(count - 1);
  const current = Math.max(0, Math.min(focused, count - 1));
  return {
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      const target = {
        ArrowLeft: current - steps.x,
        ArrowRight: current + steps.x,
        ArrowUp: current - steps.y,
        ArrowDown: current + steps.y,
        Home: 0,
        End: count - 1,
      }[event.key];
      if (target === undefined) return;
      event.preventDefault();
      event.currentTarget.querySelector<HTMLElement>(`[data-mark="${target}"]`)?.focus();
    },
    mark: (index: number) => ({
      "data-mark": index,
      tabIndex: index === current ? 0 : -1,
      onFocus: () => setFocused(index),
    }),
  };
}

const LEVELS = [
  "bg-foreground/5",
  "bg-primary/25",
  "bg-primary/50",
  "bg-primary/75",
  "bg-primary",
] as const;
export const WEEK = [0, 1, 2, 3, 4, 5, 6] as const;
export const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
export const heatClass = (count: number, max: number) =>
  cn(
    "cursor-pointer outline-none hover:ring-1 hover:ring-foreground/50 hover:ring-inset focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-pressed:ring-2 aria-pressed:ring-foreground/70 aria-pressed:ring-inset",
    LEVELS[count === 0 ? 0 : Math.ceil((count / max) * 4)],
  );

export function HeatLegend() {
  return (
    <div aria-hidden className="flex items-center gap-1 text-2xs text-muted-foreground">
      <span className="me-1">
        <T>Less</T>
      </span>
      {LEVELS.map((level) => (
        <span key={level} className={cn("size-2.5 rounded-xs", level)} />
      ))}
      <span className="ms-1">
        <T>More</T>
      </span>
    </div>
  );
}
