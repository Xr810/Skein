import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  filterInsights,
  insightRange,
  localDay,
  projectKey,
  type InsightThread,
  type InsightPeriod,
} from "@t3tools/client-runtime/insights";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { insightData } from "@t3tools/client-runtime/insight-stats";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT, useLocale } from "gt-react";
import { ChevronLeftIcon, ChevronRightIcon, GiftIcon, SlidersHorizontalIcon } from "lucide-react";
import { useRef, useState } from "react";
import { cn } from "../../lib/utils";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useInsightHistory } from "../../state/useInsightHistory";
import { useWrappedUnopened } from "../../state/wrappedNotice";
import { buildThreadRouteParams } from "../../threadRoutes";
import { AppRouteModal, AppRouteModalClose } from "../AppRouteModal";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuCheckboxItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { RefreshIcon } from "../ui/refresh-icon";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { InsightCalendar } from "./InsightActivity";
import { InsightReview } from "./InsightReview";
import { InsightStats } from "./InsightStats";
import { InsightUsage } from "./InsightUsage";
import { INSIGHT_COLORS, useInsightFormat } from "./insightUi";

/** The Monday that starts the week `weeks` before the one holding `at`. */
function weekStart(at: number, weeks: number) {
  const date = new Date(at);
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() - ((date.getDay() + 6) % 7) - weeks * 7,
  ).getTime();
}

const preferences = Schema.Struct({
  period: Schema.Literals(["today", "week", "month", "year", "seven", "thirty", "all", "custom"]),
  from: Schema.String,
  to: Schema.String,
  project: Schema.String,
  provider: Schema.String,
  model: Schema.String,
  devices: Schema.Array(EnvironmentId),
});
const defaults: typeof preferences.Type = {
  period: "month",
  from: "",
  to: "",
  project: "",
  provider: "",
  model: "",
  devices: [],
};

function Choice({
  label,
  value,
  choices,
  change,
}: {
  label: string;
  value: string;
  choices: ReadonlyMap<string, string>;
  change: (value: string) => void;
}) {
  return (
    <Select
      value={value}
      onValueChange={(next) => {
        if (next !== null) change(next);
      }}
    >
      <SelectTrigger variant="ghost" size="compact" aria-label={label}>
        <SelectValue>
          <span className="block max-w-28 sm:max-w-44 truncate">{choices.get(value) ?? label}</span>
        </SelectValue>
      </SelectTrigger>
      <SelectPopup matchTriggerWidth={false}>
        {Array.from(choices, ([key, text]) => (
          <SelectItem value={key} key={key}>
            {text}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

export function InsightsPage() {
  const gt = useGT();
  const locale = useLocale();
  const text = useInsightFormat();
  const navigate = useNavigate();
  const [now, setNow] = useState(Date.now);
  const unopened = useWrappedUnopened();
  const usageRefresh = useRef<null | (() => void)>(null);
  const [pref, save] = useLocalStorage("skein:insights:filters:v1", defaults, preferences);
  const [offset, setOffset] = useState(0);
  const [expanded, setExpanded] = useState(() =>
    Boolean(pref.model || pref.provider || pref.project || pref.devices.length),
  );
  const today = localDay(now);
  const selection = { ...pref, offset };
  const range = insightRange(selection, now);
  const selected = pref.devices.length ? new Set(pref.devices) : null;
  // The calendar shows up to a year and only moves for a period that falls outside it.
  const calendarEnd = range && range.start < weekStart(now, 52) ? range.end : now;
  const calendarStart = weekStart(calendarEnd, 52);
  const { sources, refresh, clear } = useInsightHistory(
    Math.min(range?.previousStart ?? now, calendarStart),
    calendarEnd,
    selected,
  );
  const visible = sources.filter((s) => !selected || selected.has(s.environmentId));
  const loading = visible.some((s) => s.status === "loading");
  const incomplete = visible.some((s) => s.status !== "ready");
  const threads = visible.flatMap((s) => s.threads);
  const oldest = threads.reduce((min, t) => Math.min(min, t.created), now);
  const dates = insightRange(selection, now, oldest);
  const periods: Record<InsightPeriod, string> = {
    today: gt`Today`,
    week: gt`This week`,
    seven: gt`Last 7 days`,
    month: gt`This month`,
    thirty: gt`Last 30 days`,
    year: gt`This year`,
    all: gt`All history`,
    custom: gt`Custom range`,
  };
  const formatter = new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
  const status = {
    ready: gt`Up to date`,
    offline: gt`Offline`,
    loading: gt`Loading…`,
    failed: gt`Could not load history`,
    denied: gt`Access denied`,
    partial: gt`Incomplete history`,
  };
  const projects = new Map([["", gt`All projects`]]);
  const providers = new Map([["", gt`All providers`]]);
  const models = new Map([["", gt`All models`]]);
  for (const source of visible)
    for (const t of source.threads) {
      projects.set(
        projectKey(t),
        sources.length > 1 ? t.project + " · " + source.label : t.project,
      );
      for (const rows of [t.messages, t.runs])
        for (const row of rows) {
          if (row.provider) providers.set(row.provider, row.provider);
          if (row.model && (!pref.provider || pref.provider === row.provider))
            models.set(row.model, row.model);
        }
    }
  const openThread = (t: InsightThread) =>
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(t.environmentId, t.threadId)),
    });
  const current = dates ? filterInsights(threads, dates.start, dates.end, pref) : [];
  const calendarThreads = filterInsights(threads, calendarStart, calendarEnd, pref);
  const firstMessage = calendarThreads.reduce(
    (min, t) => t.messages.reduce((at, message) => Math.min(at, message.at), min),
    calendarEnd,
  );
  // A short history gets fewer, larger days instead of a mostly empty year.
  const calendar = insightData(
    calendarThreads,
    {
      start: Math.max(
        calendarStart,
        Math.min(weekStart(firstMessage, 0), weekStart(calendarEnd, 25)),
      ),
      end: calendarEnd,
    },
    calendarEnd,
  );
  const comparison = dates
    ? filterInsights(threads, dates.previousStart, dates.previousEnd, pref)
    : [];
  const props = dates
    ? {
        ...dates,
        threads: current,
        previous: incomplete ? [] : comparison,
        incomplete,
        openThread,
      }
    : null;
  const periodOptions = new Map(Object.entries(periods));
  periodOptions.set("month:-1", gt`Last month`);
  if (offset && dates)
    periodOptions.set(
      pref.period + ":" + offset,
      pref.period === "month" || pref.period === "year"
        ? new Intl.DateTimeFormat(locale, {
            year: "numeric",
            ...(pref.period === "month" ? { month: "short" } : {}),
          }).format(dates.start)
        : formatter.formatRange(dates.start, dates.end - 1),
    );
  const choosePeriod = (value: string) => {
    if (value === "month:-1") {
      setOffset(-1);
      save({ ...pref, period: "month" });
      return;
    }
    const period = Object.keys(periods).find((p): p is InsightPeriod => p === value);
    if (!period) return;
    setOffset(0);
    save({ ...pref, period, from: pref.from || today.slice(0, 8) + "01", to: pref.to || today });
  };
  const changeDevices = (devices: readonly EnvironmentId[]) =>
    save({ ...pref, devices, project: "", provider: "", model: "" });
  const dateLabel = dates
    ? text.dates(dates.start, Math.max(dates.start, dates.end - 1))
    : gt`Choose a valid date range ending today or earlier.`;
  const reported = visible.filter(
    (s) => expanded || (s.status !== "ready" && s.status !== "loading"),
  );
  const filterMissing =
    !loading &&
    Boolean(
      (pref.project && !projects.has(pref.project)) ||
      (pref.model && !models.has(pref.model)) ||
      (pref.provider && !providers.has(pref.provider)),
    );
  const notices = visible.length === 0 || reported.length > 0 || filterMissing;
  return (
    <AppRouteModal label={gt`Insights`}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex min-h-12 shrink-0 items-center gap-1 border-b ps-4 pe-2">
          <h1 className="me-auto shrink-0 text-sm font-medium max-sm:sr-only">
            <T>Insights</T>
          </h1>
          <div className="me-auto sm:hidden" />
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={gt`Previous period`}
            disabled={!dates || dates.start <= 0 || pref.period === "all"}
            onClick={() => setOffset(offset - 1)}
          >
            <ChevronLeftIcon />
          </Button>
          <Choice
            label={gt`Period`}
            value={offset ? pref.period + ":" + offset : pref.period}
            choices={periodOptions}
            change={choosePeriod}
          />
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={gt`Next period`}
            disabled={offset >= 0}
            onClick={() => setOffset(offset + 1)}
          >
            <ChevronRightIcon />
          </Button>
          <Button
            variant={expanded ? "secondary" : "ghost"}
            size="icon-sm"
            aria-label={gt`Filters`}
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            <SlidersHorizontalIcon />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={gt`Refresh insights`}
            onClick={() => {
              setNow(Date.now());
              usageRefresh.current?.();
              refresh();
            }}
          >
            <RefreshIcon size="sm" refreshing={loading} />
          </Button>
          <AppRouteModalClose />
        </header>
        {expanded || notices || pref.period === "custom" ? (
          <div className="max-h-2/5 shrink-0 overflow-y-auto scrollbar-gutter-both border-b border-border/60">
            <div className="mx-auto max-w-5xl space-y-2 px-4 py-2 sm:px-6">
              {expanded && dates && (pref.period === "month" || pref.period === "year") ? (
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <label htmlFor="insight-month">
                    <T>Jump to month</T>
                  </label>
                  <div>
                    <Input
                      id="insight-month"
                      size="sm"
                      nativeInput
                      type="month"
                      min="1970-02"
                      max={today.slice(0, 7)}
                      value={localDay(dates.start).slice(0, 7)}
                      onChange={(event) => {
                        const [year, month] = event.target.value.split("-").map(Number);
                        const currentDate = new Date(now);
                        if (
                          !year ||
                          !month ||
                          year < 1970 ||
                          event.target.value > today.slice(0, 7)
                        )
                          return;
                        setOffset(
                          (year - currentDate.getFullYear()) * 12 +
                            month -
                            1 -
                            currentDate.getMonth(),
                        );
                        save({ ...pref, period: "month" });
                      }}
                    />
                  </div>
                </div>
              ) : null}
              {pref.period === "custom" ? (
                <div className="flex flex-wrap gap-2">
                  {(["from", "to"] as const).map((field) => (
                    <div key={field}>
                      <Input
                        nativeInput
                        size="sm"
                        type="date"
                        min="1970-01-02"
                        max={today}
                        aria-label={field === "from" ? gt`Start date` : gt`End date`}
                        value={
                          dates && offset
                            ? localDay(field === "from" ? dates.start : dates.end - 1)
                            : pref[field]
                        }
                        onChange={(event) => {
                          setOffset(0);
                          save({
                            ...pref,
                            ...(dates && offset
                              ? { from: localDay(dates.start), to: localDay(dates.end - 1) }
                              : {}),
                            [field]: event.target.value,
                          });
                        }}
                      />
                    </div>
                  ))}
                </div>
              ) : null}
              {expanded ? (
                <div className="flex flex-wrap items-center gap-1">
                  <Menu>
                    <MenuTrigger render={<Button variant="ghost" size="compact" />}>
                      <span className="max-w-44 truncate">
                        {!selected
                          ? gt`All devices`
                          : visible.map((s) => s.label).join(", ") || gt`Select devices`}
                      </span>
                    </MenuTrigger>
                    <MenuPopup>
                      <MenuCheckboxItem
                        checked={!selected}
                        onCheckedChange={() => changeDevices([])}
                      >
                        <T>All devices</T>
                      </MenuCheckboxItem>
                      {sources.map((s) => (
                        <MenuCheckboxItem
                          key={s.environmentId}
                          closeOnClick={false}
                          checked={!selected || selected.has(s.environmentId)}
                          onCheckedChange={(checked) => {
                            const next = new Set(
                              selected ?? sources.map((row) => row.environmentId),
                            );
                            if (checked) next.add(s.environmentId);
                            else if (next.size === 1) return;
                            else next.delete(s.environmentId);
                            changeDevices(next.size === sources.length ? [] : [...next]);
                          }}
                        >
                          {s.label} · {status[s.status]}
                        </MenuCheckboxItem>
                      ))}
                    </MenuPopup>
                  </Menu>
                  <Choice
                    label={gt`Project`}
                    choices={projects}
                    value={pref.project}
                    change={(project) => save({ ...pref, project })}
                  />
                  <Choice
                    label={gt`Provider`}
                    choices={providers}
                    value={pref.provider}
                    change={(provider) => save({ ...pref, provider, model: "" })}
                  />
                  <Choice
                    label={gt`Model`}
                    choices={models}
                    value={pref.model}
                    change={(model) => save({ ...pref, model })}
                  />
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => {
                      save(defaults);
                      setOffset(0);
                    }}
                  >
                    <T>Reset filters</T>
                  </Button>
                </div>
              ) : null}
              {notices ? (
                <div role="status" className="text-xs text-muted-foreground">
                  {visible.length === 0 ? <T>Select a connected device to see activity.</T> : null}
                  {reported.map((s) => (
                    <p key={s.environmentId}>
                      {s.label} · {status[s.status]}{" "}
                      {s.updatedAt ? new Date(s.updatedAt).toLocaleString(locale) : null}
                    </p>
                  ))}
                  {filterMissing ? (
                    <p>
                      <T>
                        A saved filter is unavailable for this period. Reset filters to see all
                        activity.
                      </T>
                    </p>
                  ) : null}
                  {threads.some((t) => t.imported) ? (
                    <p>
                      <T>Includes imported conversation history.</T>
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
        <ScrollArea className="min-h-0 flex-1" observeContent>
          <div className={cn("mx-auto max-w-5xl space-y-4 px-4 pt-5 pb-8 sm:px-6", INSIGHT_COLORS)}>
            {visible.length > 0 ? (
              <InsightCalendar data={calendar} loading={loading} openThread={openThread} />
            ) : null}
            <div className="flex flex-wrap items-baseline gap-x-3 px-1 pt-4">
              <h2 className="text-lg font-semibold tracking-tight">
                {periodOptions.get(offset ? pref.period + ":" + offset : pref.period)}
              </h2>
              <span className="text-xs text-muted-foreground">{dateLabel}</span>
            </div>
            {props && visible.length > 0 ? (
              <>
                <InsightReview {...props} />
                {current.length ? (
                  <InsightStats {...props} />
                ) : incomplete ? null : (
                  <p className="py-6 text-center text-sm text-muted-foreground">
                    <T>No activity found for this selection.</T>
                  </p>
                )}
                {pref.period === "all" && loading ? null : (
                  <InsightUsage
                    key={JSON.stringify([props.previousStart, props.start, props.end])}
                    refreshRef={usageRefresh}
                    {...props}
                    filter={pref}
                    selected={selected}
                  />
                )}
              </>
            ) : null}
            <footer className="flex flex-wrap items-center justify-between gap-2 pt-2">
              <Button variant="ghost" size="sm" onClick={() => void navigate({ to: "/wrapped" })}>
                <GiftIcon />
                <T>Wrapped 2026</T>
                {unopened ? <span aria-hidden className="size-2 rounded-full bg-primary" /> : null}
              </Button>
              <Button variant="ghost" size="xs" onClick={clear}>
                <T>Clear activity cache</T>
              </Button>
            </footer>
          </div>
        </ScrollArea>
      </div>
    </AppRouteModal>
  );
}
