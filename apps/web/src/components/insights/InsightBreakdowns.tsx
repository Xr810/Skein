import {
  insightModels,
  insightProjectKey,
  insightProjects,
  insightSeries,
  insightUnits,
  type InsightData,
  type InsightModel,
  type InsightThreadCount,
} from "@t3tools/client-runtime/insight-stats";
import type { InsightProps } from "@t3tools/client-runtime/insights";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { msg, T, useGT, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { useEnvironments } from "~/state/environments";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  COLOR_COUNT,
  insightColor,
  InsightFact,
  InsightFacts,
  InsightSection,
  InsightThreads,
  useInsightFormat,
} from "./insightUi";

interface BreakdownRow {
  readonly key: string;
  readonly label: string;
  readonly hint?: ReactNode;
  readonly color: string;
  readonly value: number;
  readonly note?: string | null;
}
const SHORT_LIST = 5;

function Breakdown({
  rows: all,
  format,
  detail,
}: {
  readonly rows: readonly BreakdownRow[];
  readonly format: (value: number) => string;
  readonly detail: (key: string) => ReactNode;
}) {
  const gt = useGT();
  const text = useInsightFormat();
  const [open, setOpen] = useState<string | null>(null);
  const [expandedList, setExpandedList] = useState(false);
  const counted = all.filter(({ value }) => value > 0);
  const rows = counted.length > 0 ? counted : all;
  const total = rows.reduce((sum, { value }) => sum + value, 0);
  const share = (value: number) => (total === 0 ? 0 : value / total);
  const named = counted.slice(0, COLOR_COUNT);
  const other = total - named.reduce((sum, { value }) => sum + value, 0);
  const segments = [
    ...named,
    ...(other > 0
      ? [{ key: "", label: gt`Other`, color: insightColor(COLOR_COUNT), value: other }]
      : []),
  ];
  return (
    <div className="space-y-4">
      {segments.length > 1 ? (
        <div aria-hidden className="flex h-2 gap-0.5">
          {segments.map(({ key, label, color, value }) => (
            <SharedTooltipTrigger
              key={key}
              label={`${label} · ${format(value)} · ${text.percent(share(value))}`}
              render={
                <div
                  className="h-full min-w-1 rounded-xs first:rounded-l-full last:rounded-r-full"
                  style={{ flex: `${share(value) * 100} 1 0`, backgroundColor: color }}
                />
              }
            />
          ))}
        </div>
      ) : null}
      <ul>
        {(expandedList ? rows : rows.slice(0, SHORT_LIST)).map((row) => {
          const expanded = open === row.key;
          return (
            <li key={row.key}>
              <button
                type="button"
                aria-expanded={expanded}
                onClick={() => setOpen(expanded ? null : row.key)}
                className="-mx-2 flex w-[calc(100%+1rem)] min-w-0 cursor-pointer items-center gap-2.5 rounded-md px-2 py-2 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              >
                {segments.length > 1 ? (
                  <span
                    aria-hidden
                    className="size-2.5 shrink-0 rounded-xs"
                    style={{ backgroundColor: row.color }}
                  />
                ) : null}
                <span dir="auto" className="min-w-0 truncate text-foreground">
                  {row.label}
                </span>
                {row.hint ? (
                  <span className="min-w-0 truncate text-xs text-muted-foreground">{row.hint}</span>
                ) : null}
                <span className="ms-auto flex shrink-0 items-center gap-3 tabular-nums">
                  {row.note ? (
                    <span className="text-xs text-muted-foreground @max-sm:hidden">{row.note}</span>
                  ) : null}
                  <span className="text-muted-foreground">{format(row.value)}</span>
                  <span className="w-10 text-right text-foreground">
                    {text.percent(share(row.value))}
                  </span>
                  <ChevronRightIcon
                    aria-hidden
                    className={cn(
                      "size-3.5 text-icon-muted transition-transform",
                      expanded && "rotate-90",
                    )}
                  />
                </span>
              </button>
              {expanded ? (
                <div className="space-y-4 pt-1 pb-4 @lg:ps-5">{detail(row.key)}</div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {rows.length > SHORT_LIST ? (
        <Button size="xs" variant="ghost-muted" onClick={() => setExpandedList(!expandedList)}>
          {expandedList ? gt`Show fewer` : gt`Show all ${{ count: rows.length }}`}
        </Button>
      ) : null}
    </div>
  );
}

/** Messages over the period for one row, on the same dates as the trend above. */
function Sparkline({ data, color }: { readonly data: InsightData; readonly color: string }) {
  const gt = useGT();
  const text = useInsightFormat();
  const series = insightSeries(data, "messages", insightUnits(data).initial);
  const peak = Math.max(0, ...series.map(({ value }) => value));
  if (series.length < 2 || peak === 0) return null;
  const points = series.map(
    ({ value }, index) => `${(index / (series.length - 1)) * 100},${100 - (value / peak) * 100}`,
  );
  return (
    <div className="space-y-1.5 pt-1">
      <svg
        role="img"
        aria-label={gt`Messages over time, peak ${{ count: peak }}`}
        className="h-10 w-full overflow-visible"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
      >
        <polyline
          points={points.join(" ")}
          fill="none"
          stroke={color}
          strokeWidth={1.5}
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <div aria-hidden className="flex justify-between text-2xs text-muted-foreground">
        <span>{text.day(series[0]!.start)}</span>
        <span>{text.day(series.at(-1)!.start)}</span>
      </div>
    </div>
  );
}

function EnvironmentLabel({ id }: { readonly id: EnvironmentId }) {
  const { environments } = useEnvironments();
  return environments.find(({ environmentId }) => environmentId === id)?.label ?? id;
}

function MessageThreads({
  items,
  openThread,
}: {
  readonly items: readonly InsightThreadCount[];
  readonly openThread: InsightProps["openThread"];
}) {
  const gt = useGT();
  return items.length === 0 ? null : (
    <InsightThreads
      items={items}
      format={(count) => gt`${{ count }} sent`}
      openThread={openThread}
    />
  );
}

export function InsightProjects({
  data,
  openThread,
}: {
  readonly data: InsightData;
  readonly openThread: InsightProps["openThread"];
}) {
  const gt = useGT();
  const text = useInsightFormat();
  const projects = insightProjects(data);
  if (projects.length === 0) return null;
  const rows = projects.map((project, rank): BreakdownRow => {
    const color = insightColor(rank);
    return {
      key: project.key,
      label: text.project(project.name),
      hint: project.sharedName ? <EnvironmentLabel id={project.environmentId} /> : null,
      color,
      value: project.messages,
    };
  });
  const detail = (key: string) => {
    const rank = projects.findIndex((project) => project.key === key);
    const project = projects[rank];
    return project === undefined ? null : (
      <>
        <Sparkline
          color={insightColor(rank)}
          data={{
            ...data,
            messages: data.messages.filter(
              ({ thread }) => insightProjectKey(thread) === project.key,
            ),
          }}
        />
        <InsightFacts>
          <InsightFact label={gt`Active chats`} value={text.count(project.threads.length)} />
          <InsightFact label={gt`Active days`} value={text.count(project.activeDays)} />
          <InsightFact
            label={gt`Main model`}
            value={project.model === null ? gt`No data` : text.model(project.model)}
          />
          <InsightFact label={gt`Agent time`} value={text.duration(project.runtime)} />
          <InsightFact label={gt`Delegated tasks`} value={text.count(project.tasks)} />
        </InsightFacts>
        <MessageThreads items={project.threads} openThread={openThread} />
      </>
    );
  };
  return (
    <InsightSection
      title={gt`Projects`}
      aside={
        <span className="text-xs text-muted-foreground">
          <T>By messages you sent</T>
        </span>
      }
    >
      <Breakdown rows={rows} format={text.count} detail={detail} />
    </InsightSection>
  );
}

const SORTS = {
  messages: msg("Messages"),
  runs: msg("Runs"),
  runtime: msg("Agent time"),
} satisfies Partial<Record<keyof InsightModel, string>>;
type Sort = keyof typeof SORTS;
const SORT_ORDER = Object.keys(SORTS) as Sort[];

export function InsightModels({
  data,
  before,
  openThread,
}: {
  readonly data: InsightData;
  readonly before: InsightData | null;
  readonly openThread: InsightProps["openThread"];
}) {
  const gt = useGT();
  const m = useMessages();
  const text = useInsightFormat();
  const [by, setBy] = useState<"model" | "provider">("model");
  const [sort, setSort] = useState<Sort>("messages");
  const models = insightModels(data, by);
  if (models.length === 0) return null;
  const earlier =
    before === null || before.messages.length === 0
      ? null
      : new Map(insightModels(before, by).map(({ key, share }) => [key, share]));
  const provider = (driver: string) =>
    driver === ""
      ? gt`Unknown`
      : (PROVIDER_DISPLAY_NAMES[ProviderDriverKind.make(driver)] ?? driver);
  const points = (model: InsightModel) => {
    if (earlier === null || sort !== "messages") return null;
    const change = Math.round((model.share - (earlier.get(model.key) ?? 0)) * 100);
    if (change === 0) return null;
    return change > 0 ? gt`Up ${{ points: change }} pts` : gt`Down ${{ points: -change }} pts`;
  };
  const rows = models
    .map((model, rank): BreakdownRow => {
      const color = insightColor(rank);
      return {
        key: model.key,
        label: by === "provider" ? provider(model.provider) : text.model(model.model),
        hint: by === "provider" ? null : provider(model.provider),
        color,
        value: model[sort],
        note: points(model),
      };
    })
    .toSorted((left, right) => right.value - left.value);
  const detail = (key: string) => {
    const rank = models.findIndex((model) => model.key === key);
    const model = models[rank];
    return model === undefined ? null : (
      <>
        <Sparkline
          color={insightColor(rank)}
          data={{
            ...data,
            messages: data.messages.filter(
              ({ item }) =>
                item.provider === model.provider &&
                (by === "provider" || item.model === model.model),
            ),
          }}
        />
        <InsightFacts>
          <InsightFact label={gt`Messages`} value={text.count(model.messages)} />
          <InsightFact label={gt`Active chats`} value={text.count(model.threads.length)} />
          <InsightFact
            label={gt`Main agent runs`}
            value={text.count(model.runs - model.childRuns)}
          />
          <InsightFact label={gt`Subagent runs`} value={text.count(model.childRuns)} />
          <InsightFact label={gt`Agent time`} value={text.duration(model.runtime)} />
          {model.project === null ? null : (
            <InsightFact label={gt`Most used in`} value={text.project(model.project)} />
          )}
          {model.efforts.length === 0 ? null : (
            <InsightFact
              label={gt`Reasoning`}
              value={model.efforts
                .slice(0, 3)
                .map(([effort, count]) => `${effort} ${text.count(count)}`)
                .join(" · ")}
            />
          )}
        </InsightFacts>
        <MessageThreads items={model.threads} openThread={openThread} />
      </>
    );
  };
  return (
    <InsightSection
      title={gt`Models`}
      info={
        earlier !== null && sort === "messages" ? (
          <T>Points compare each share of messages with the previous period.</T>
        ) : null
      }
      aside={
        <div className="flex flex-wrap items-center gap-1">
          <Select
            value={sort}
            onValueChange={(next) => {
              if (next) setSort(next);
            }}
          >
            <SelectTrigger aria-label={gt`Sort by`} size="compact" variant="ghost">
              <SelectValue>{m(SORTS[sort])}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {SORT_ORDER.map((option) => (
                <SelectItem key={option} value={option}>
                  {m(SORTS[option])}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          <ToggleGroup
            aria-label={gt`Group models by`}
            value={[by]}
            onValueChange={(next) => {
              if (next[0] === "model" || next[0] === "provider") setBy(next[0]);
            }}
          >
            <Toggle value="model">
              <T>Model</T>
            </Toggle>
            <Toggle value="provider">
              <T>Provider</T>
            </Toggle>
          </ToggleGroup>
        </div>
      }
    >
      <Breakdown
        key={by}
        rows={rows}
        format={sort === "runtime" ? text.duration : text.count}
        detail={detail}
      />
    </InsightSection>
  );
}
