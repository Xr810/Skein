import type { ProjectUsage } from "@t3tools/client-runtime/state/project-usage";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { formatCount, formatPercent, formatTokens } from "@t3tools/shared/usageFormat";
import { msg, part, plural, T, useGT, useLocale, useMessages } from "gt-react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useRef, useState } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { INSIGHT_COLORS, insightColor, InsightNote } from "../insights/insightUi";
import {
  ANCHORED_COPY_TOAST_TIMEOUT_MS,
  showAnchoredCopyErrorToast,
} from "../ui/anchoredCopyToast";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { UsageShareBar, type ShareSegment } from "./UsageShareBar";

const SHORT_LIST = 5;
const additionalUsage = msg("Additional usage");

function tokenSegments(usage: ProjectUsage): readonly ShareSegment[] {
  return [
    {
      label: msg({ context: "input tokens" })`Input`,
      value: usage.input,
      color: insightColor(0),
    },
    {
      label: msg({ context: "output tokens" })`Output`,
      value: usage.output,
      color: insightColor(1),
    },
    { label: msg("Cache write"), value: usage.cacheWrite, color: insightColor(2) },
    { label: msg("Cache read"), value: usage.cacheRead, color: insightColor(3) },
    ...(usage.additional > 0
      ? [{ label: additionalUsage, value: usage.additional, color: insightColor(4) }]
      : []),
  ];
}

export function ProjectUsageDetails({
  usage,
  onOpenThread,
}: {
  readonly usage: ProjectUsage;
  readonly onOpenThread: (id: ThreadId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const [expanded, setExpanded] = useState(false);
  const count = (value: number) => formatCount(value, locale);
  const segments = tokenSegments(usage);
  const figures = [
    { label: gt`Completed threads`, value: count(usage.completed) },
    { label: gt`Turns counted`, value: count(usage.turns) },
    { label: gt`Files changed`, value: count(usage.files) },
  ];
  const summary = [
    ...figures,
    { label: gt`Tokens`, value: count(usage.total) },
    ...segments.map((segment) => ({ label: m(segment.label), value: count(segment.value) })),
  ]
    .map(({ label, value }) => `${label}: ${value}`)
    .join("\n");

  return (
    <div className={cn("@container flex min-w-0 flex-col gap-8", INSIGHT_COLORS)}>
      <section className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-sm font-medium text-foreground">
            <T>Activity</T>
          </h3>
          <CopySummaryButton summary={summary} />
        </div>
        <dl className="flex flex-wrap gap-x-10 gap-y-4">
          {figures.map(({ label, value }) => (
            <div key={label} className="flex flex-col-reverse justify-end gap-1">
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="text-3xl font-medium tracking-tight text-foreground">{value}</dd>
            </div>
          ))}
        </dl>
      </section>

      {usage.total > 0 ? (
        <UsageShareBar
          label={gt`Tokens`}
          segments={segments}
          format={count}
          aside={<span className="text-sm text-foreground tabular-nums">{count(usage.total)}</span>}
        />
      ) : (
        <section className="flex flex-col gap-2.5">
          <h3 className="text-sm font-medium text-foreground">
            <T>Tokens</T>
          </h3>
          <InsightNote>
            <T>No token data yet.</T>
          </InsightNote>
        </section>
      )}

      {usage.rows.length > 0 ? (
        <section className="flex flex-col items-start gap-3">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-end text-xs whitespace-nowrap text-muted-foreground">
                <th scope="col" className="w-full py-2 text-start font-normal">
                  <T>Thread</T>
                </th>
                <th scope="col" className="hidden py-2 ps-6 text-start font-normal @lg:table-cell">
                  <T>Activity</T>
                </th>
                <th scope="col" className="py-2 ps-6 text-end font-normal">
                  <T>Tokens</T>
                </th>
                <th scope="col" className="py-2 ps-6 text-end font-normal">
                  <T context="column heading, percentage share">Share</T>
                </th>
              </tr>
            </thead>
            <tbody>
              {(expanded ? usage.rows : usage.rows.slice(0, SHORT_LIST)).map((row) => (
                <ThreadRow
                  key={row.id}
                  row={row}
                  projectTotal={usage.total}
                  onOpenThread={onOpenThread}
                />
              ))}
            </tbody>
          </table>
          {usage.rows.length > SHORT_LIST ? (
            <Button
              size="xs"
              variant="ghost-muted"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded
                ? gt`Show fewer`
                : gt`Show ${{ count: usage.rows.length - SHORT_LIST }} more`}
            </Button>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

function ThreadRow({
  row,
  projectTotal,
  onOpenThread,
}: {
  readonly row: ProjectUsage["rows"][number];
  readonly projectTotal: number;
  readonly onOpenThread: (id: ThreadId) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const title = row.title || gt`Untitled thread`;
  const m = useMessages();
  const activity = [
    row.files > 0
      ? gt`${plural({ count: row.files }, { one: part`${{ count: row.files }} file`, other: part`${{ count: row.files }} files` })}`
      : null,
    gt`${plural({ count: row.turns }, { one: part`${{ count: row.turns }} turn`, other: part`${{ count: row.turns }} turns` })}`,
  ]
    .filter((item) => item !== null)
    .join(" · ");

  return (
    <tr className="border-b border-border/50 whitespace-nowrap tabular-nums">
      {/* max-w-0 lets a long title truncate instead of widening the table. */}
      <td className="w-full max-w-0 py-3 text-start">
        <div className="flex min-w-0 items-baseline gap-2">
          {row.archived ? (
            <>
              <SharedTooltipTrigger
                label={title}
                render={
                  <span dir={textDirection(title)} className="min-w-0 truncate text-foreground" />
                }
              >
                {title}
              </SharedTooltipTrigger>
              <span className="shrink-0 text-xs text-muted-foreground">
                <T>Archived</T>
              </span>
            </>
          ) : (
            <SharedTooltipTrigger
              label={title}
              render={
                <button
                  type="button"
                  dir={textDirection(title)}
                  onClick={() => onOpenThread(row.id)}
                  className="min-w-0 cursor-pointer truncate rounded-xs text-start text-foreground underline decoration-foreground/30 underline-offset-3 outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                />
              }
            >
              {title}
            </SharedTooltipTrigger>
          )}
        </div>
        <div className="mt-0.5 truncate text-xs text-muted-foreground @lg:hidden">{activity}</div>
      </td>
      <td className="hidden py-3 ps-6 text-start text-muted-foreground @lg:table-cell">
        {activity}
      </td>
      {row.total === null ? (
        <td className="py-3 ps-6 text-end text-muted-foreground">
          <T>No data</T>
        </td>
      ) : (
        <td className="py-3 ps-6 text-end text-foreground">
          <SharedTooltipTrigger
            label={
              row.additional > 0 ? (
                <>
                  {formatCount(row.total, locale)}
                  <br />
                  {m(additionalUsage)} · {formatCount(row.additional, locale)}
                </>
              ) : (
                formatCount(row.total, locale)
              )
            }
            render={<span />}
          >
            {formatTokens(row.total, locale)}
          </SharedTooltipTrigger>
        </td>
      )}
      <td className="py-3 ps-6 text-end text-foreground">
        {row.total === null || projectTotal <= 0 ? (
          <span className="text-muted-foreground">–</span>
        ) : (
          formatPercent(row.total / projectTotal, 0, locale)
        )}
      </td>
    </tr>
  );
}

function CopySummaryButton({ summary }: { readonly summary: string }) {
  const gt = useGT();
  const m = useMessages();
  const ref = useRef<HTMLButtonElement>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: (error) => showAnchoredCopyErrorToast(ref, error, m),
    timeout: ANCHORED_COPY_TOAST_TIMEOUT_MS,
  });
  const label = isCopied ? gt`Copied` : gt`Copy summary`;
  return (
    <SharedTooltipTrigger
      label={label}
      render={
        <Button
          ref={ref}
          size="icon-xs"
          variant="ghost-muted"
          aria-label={label}
          onClick={() => copyToClipboard(summary, undefined)}
        />
      }
    >
      {isCopied ? <CheckIcon className="text-success" /> : <CopyIcon />}
    </SharedTooltipTrigger>
  );
}
