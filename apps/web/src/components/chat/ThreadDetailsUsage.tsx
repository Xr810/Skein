import { useAtomValue } from "@effect/atom-react";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ServerProviderUsageWindow,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  type LimitPace,
  type LimitPoolMember,
  type LimitPoolWindow,
  paceOf,
  paceRemainingPercent,
  remainingPercent,
  usageLimitDisplayPercent,
} from "@t3tools/shared/usageLimits";
import { formatDuration, formatResetsIn, limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { Link } from "@tanstack/react-router";
import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";
import { msg, part, plural, useGT, useMessages } from "gt-react";
import { ArrowUpRightIcon, ChevronDownIcon, TrendingUpIcon } from "lucide-react";
import { useRef, useState, type ReactNode, type RefObject } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useClientSettings } from "../../hooks/useSettings";
import { useNowMinute } from "../../hooks/useNowMinute";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { environmentPresentations } from "../../state/presentation";
import { environmentThreadShells } from "../../state/threads";
import { useEnvironmentScope } from "../../state/session";
import { resolveProvidersForCwd } from "@t3tools/client-runtime/providerSkills";
import { cn } from "../../lib/utils";
import { providerClients } from "../settings/providerDriverMeta";
import { Button } from "../ui/button";
import { ProjectUsageButton } from "../usage/ProjectUsageButton";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { UsageAccessDialog } from "../usage/UsageAccessDialog";
import { AccountChip, accountInitials } from "../usage/UsageLimitsPooled";
import { readUsagePagePreferences, saveUsagePagePreferences } from "../usage/usagePagePreferences";
import {
  agentRank,
  collectOtherAgentLimits,
  weeklyForecast,
  weeklyForecastText,
} from "./agentLimits.logic";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { THREAD_DETAILS_PANEL_CHEVRON_CLASS } from "./threadDetailsPanelStyles";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import {
  collapsedUsagePeriod,
  nextPoolReset,
  poolSources,
  poolResetCredits,
  orderedUsageWindows,
  resolveThreadDetailsLimits,
  resolveThreadHttpQuotas,
} from "./ThreadDetailsUsage.logic";

const LegacyCollapsedLimitGroups = Schema.Array(Schema.String);
const isLegacyCollapsed = Schema.is(LegacyCollapsedLimitGroups);
const CollapsedLimitGroups = Schema.Union([
  LegacyCollapsedLimitGroups,
  Schema.Record(Schema.String, Schema.Boolean),
]);

const PACE_LABEL: Record<LimitPace, string> = {
  ahead: msg("Ahead of pace"),
  on: msg("On pace"),
  under: msg("Under pace"),
};

export interface ThreadDetailsUsageInput {
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly model: string | null;
  readonly sources: UsageLimitSourceSnapshots;
}

export type UsageTone = "error" | "warning" | null;

function limitTone(left: number, ahead: boolean): UsageTone {
  if (left <= 10) return "error";
  if (left <= 20 || ahead) return "warning";
  return null;
}

function openUsageLimits() {
  saveUsagePagePreferences({ ...readUsagePagePreferences(), metric: "limits" });
}

export function ThreadDetailsUsage({
  projectId,
  environmentId,
  providerInstanceId,
  model,
  sources,
  cwd,
}: ThreadDetailsUsageInput & {
  readonly projectId: ProjectId;
  readonly environmentId: EnvironmentId;
  readonly cwd: string | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const providers = resolveProvidersForCwd(
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS,
    cwd,
  );
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const limitsRef = useRef<HTMLDivElement>(null);
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const resolved = resolveThreadDetailsLimits(providerInstanceId, model, providers, sources, now);
  const quotas = resolveThreadHttpQuotas(providerInstanceId, sources);

  const provider = providers.find((entry) => entry.instanceId === providerInstanceId);
  const limits = resolved?.kind === "instance" ? resolved.limits : undefined;
  const notice = limits && limitsNotice(limits, m);
  const windows =
    resolved?.kind === "pool" ? resolved.windows : notice ? [] : (limits?.windows ?? []);
  const ownRows = [
    ...windows.map((window) => ({
      key: `${window.kind}:${window.id}`,
      window,
      accountLabel: undefined,
      driver: "members" in window ? window.members[0]?.account.driver : provider?.driver,
    })),
    ...quotas.map((quota) => ({ ...quota, driver: provider?.driver })),
  ];
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const others = collectOtherAgentLimits(
    presentations,
    new Set([provider, ...ownRows].flatMap((entry) => (entry?.driver ? [entry.driver] : []))),
    now,
  );
  const rows = [
    ...ownRows,
    ...others.windows.map(({ driver, window }) => ({
      key: `${window.kind}:${window.id}`,
      window,
      accountLabel: undefined,
      driver,
    })),
  ].sort((left, right) => agentRank(left.driver) - agentRank(right.driver));
  const groups = Object.entries(
    Arr.groupBy(rows, ({ driver, accountLabel }) => JSON.stringify([driver, accountLabel])),
  ).map(([key, group]) => {
    const ordered = orderedUsageWindows(group, now);
    const first = ordered[0]!;
    const primary = limitReading(first.window, now, showUsed);
    const credits = primary.pool
      ? poolResetCredits(group.flatMap(({ window }) => ("members" in window ? [window] : [])))
      : first.accountLabel === undefined &&
          limits?.resetCredits &&
          limits.resetCredits.availableCount >= 1
        ? [{ key, label: null, credits: limits.resetCredits.availableCount }]
        : [];
    return { key, first, primary, ordered, credits };
  });
  const [saved, setCollapsed] = useLocalStorage(
    `t3code:thread-details:collapsed-limits:${JSON.stringify([environmentId, providerInstanceId])}`,
    {},
    CollapsedLimitGroups,
  );
  function collapsedGroups(value: typeof saved) {
    if (!isLegacyCollapsed(value)) return value;
    // The old array implicitly marked every other visible group as open.
    return Object.fromEntries([
      ...groups.map(({ key }) => [key, false] as const),
      ...value.map((key) => [key, true] as const),
    ]);
  }
  const collapsed = collapsedGroups(saved);
  const [showAll, setShowAll] = useState(false);
  const threads = useAtomValue(
    environmentThreadShells.threadShellsForProjectRefsAtom([
      scopeProjectRef(environmentId, projectId),
    ]),
  );
  // A quota-blocked worker can stay in "starting" without ever opening a provider turn.
  const activeIds = new Set(
    threads
      .filter((thread) => thread.runtime?.status === "running")
      .map((thread) => thread.providerInstanceId),
  );
  const activeDrivers = new Set(
    providers.filter((entry) => activeIds.has(entry.instanceId)).map((entry) => entry.driver),
  );
  const includeOwn =
    activeDrivers.size === 0 || (provider !== undefined && activeDrivers.has(provider.driver));
  if (includeOwn) {
    if (provider) activeDrivers.add(provider.driver);
    for (const row of ownRows) if (row.driver) activeDrivers.add(row.driver);
  }
  const projectGroups = groups.filter(
    ({ first }) => !first.driver || activeDrivers.has(first.driver),
  );
  const projectMissing = others.missing.filter(({ provider }) =>
    activeDrivers.has(provider.driver),
  );
  const ownNotice = limits?.needsUsageAccess || (notice && quotas.length === 0);
  const hasOther =
    projectGroups.length < groups.length ||
    projectMissing.length < others.missing.length ||
    (!includeOwn && Boolean(ownNotice));
  const expandedProviders = showAll && hasOther;
  const visibleGroups = expandedProviders ? groups : projectGroups;
  const visibleMissing = expandedProviders ? others.missing : projectMissing;
  const showOwnNotice = (expandedProviders || includeOwn) && ownNotice;
  if (!resolved && rows.length === 0 && others.missing.length === 0) return null;

  return (
    <ThreadDetailsSection
      headingId="thread-details-usage-heading"
      title={gt`Usage limits`}
      showHeading={groups.length > 0 || hasOther}
      actions={
        hasOther ? (
          <Button
            variant="ghost-muted"
            size="micro"
            aria-expanded={expandedProviders}
            aria-label={expandedProviders ? gt`Show less` : gt`Show all`}
            onClick={() => setShowAll(!expandedProviders)}
          >
            <ChevronDownIcon
              aria-hidden
              className={cn("size-3 transition-transform", !expandedProviders && "-rotate-90")}
            />
          </Button>
        ) : null
      }
      heading={
        <Link to="/usage" className="flex items-center gap-1 rounded-sm hover:text-foreground">
          {gt`Usage limits`}
          <ArrowUpRightIcon aria-hidden className="size-3" />
        </Link>
      }
      data-thread-details-usage-panel
      data-thread-details-compact-rows={
        limits?.needsUsageAccess || rows.length === 0 ? true : undefined
      }
    >
      <div
        ref={limitsRef}
        className="grid grid-cols-[auto_minmax(3rem,1fr)_auto] gap-x-3 gap-y-2 px-1.5 py-1 text-xs"
      >
        {!showOwnNotice && visibleGroups.length === 0 && visibleMissing.length === 0 ? (
          <span className="col-span-3 px-2.5 text-muted-foreground">{gt`Unavailable`}</span>
        ) : null}
        {!showOwnNotice ? null : limits?.needsUsageAccess && providerInstanceId !== null ? (
          <UsageAccessRow
            environmentId={environmentId}
            instanceId={providerInstanceId}
            providers={providers}
          />
        ) : notice && quotas.length === 0 ? (
          <UsageRow
            label={gt({ context: "usage limits row label" })`Limits`}
            fill={null}
            tone={null}
            value={gt`Unavailable`}
            description={[notice]}
            tooltip={<span className="text-foreground">{notice}</span>}
            opensUsage
          />
        ) : null}
        {visibleGroups.map(({ key, first, primary, ordered, credits }) => {
          const { driver, accountLabel } = first;
          const { pool } = primary;
          const providerName =
            (driver === provider?.driver && !pool && provider?.displayName?.trim()) ||
            (driver ? (providerClients.get(driver)?.label ?? driver) : gt`Usage limits`);
          const label =
            driver === "cursor" && providerName === "Grok Build" ? "Grok" : providerName;
          const period = collapsedUsagePeriod(driver, first.window);
          const compactLabel =
            period === "monthly"
              ? gt`Monthly`
              : period === "weekly"
                ? gt`Weekly`
                : period === "session"
                  ? gt`Session`
                  : primary.window.label;
          const count = pool?.columns.length ?? 1;
          const multiple = ordered.length > 1 || count > 1;
          const expanded = collapsed[key] === false;
          const props = { anchor: limitsRef, now, showUsed, accountLabel };
          return (
            <Collapsible
              key={key}
              open={expanded}
              onOpenChange={(open) =>
                setCollapsed((current) => ({ ...collapsedGroups(current), [key]: !open }))
              }
              className={cn(
                "col-span-3 min-w-0",
                expanded && !multiple && credits.length === 0 && "not-last:-mb-1.5",
              )}
            >
              <CollapsibleTrigger className="group/limits relative flex w-full items-center rounded-md text-start outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                <LimitBar
                  caption={compactLabel}
                  reading={primary}
                  headingOnly={expanded && multiple}
                >
                  {driver ? (
                    <ProviderInstanceIcon
                      driverKind={driver}
                      displayName={label}
                      iconClassName="size-4"
                    />
                  ) : null}
                  <span className="truncate" dir="auto">
                    {label}
                  </span>
                  {accountLabel ? (
                    <span className="truncate" dir="auto">
                      {accountLabel}
                    </span>
                  ) : null}
                </LimitBar>
                <span className="absolute end-2">
                  <ChevronDownIcon
                    aria-hidden
                    className={cn(
                      THREAD_DETAILS_PANEL_CHEVRON_CLASS,
                      "size-3.5 -rotate-90 transition-transform group-aria-expanded/limits:rotate-0 motion-reduce:transition-none rtl:group-aria-[expanded=false]/limits:rotate-90",
                    )}
                  />
                </span>
              </CollapsibleTrigger>
              <CollapsiblePanel>
                <div className="flex flex-col gap-1 py-0.5">
                  {count > 1 ? (
                    <span className="px-2 text-muted-foreground">
                      {m(
                        msg`${plural(
                          { count },
                          {
                            one: part`${{ count }} account`,
                            other: part`${{ count }} accounts`,
                          },
                        )}`,
                      )}
                    </span>
                  ) : null}
                  <LimitRow
                    {...props}
                    reading={primary}
                    summaryCaption={multiple ? undefined : compactLabel}
                  />
                  {ordered.flatMap((row) => {
                    const { key } = row;
                    const reading =
                      row === first ? primary : limitReading(row.window, now, showUsed);
                    if (!reading.weeklyMembers) {
                      return row === first
                        ? []
                        : [<LimitRow key={key} {...props} reading={reading} />];
                    }
                    return reading.weeklyMembers.map((member) => (
                      <LimitRow
                        key={JSON.stringify([key, member.account.key])}
                        {...props}
                        member={member}
                        reading={limitReading(member.window, now, showUsed)}
                      />
                    ));
                  })}
                  {credits.map(({ key, label, credits }) => (
                    <span
                      key={key}
                      className="flex items-center gap-1.5 px-2 text-xs text-muted-foreground tabular-nums"
                    >
                      {label?.includes("@") ? (
                        <AccountChip email={label} />
                      ) : label ? (
                        <bdi className="truncate">{label}</bdi>
                      ) : null}
                      <span className="shrink-0">{gt`${plural(
                        { count: credits },
                        {
                          one: part`${{ count: credits }} reset credit banked`,
                          other: part`${{ count: credits }} reset credits banked`,
                        },
                      )}`}</span>
                    </span>
                  ))}
                </div>
              </CollapsiblePanel>
            </Collapsible>
          );
        })}
        {visibleMissing.map(({ environmentId: missingEnvironmentId, provider: missing }) => {
          const label =
            providerClients.get(missing.driver)?.label ??
            PROVIDER_DISPLAY_NAMES[missing.driver] ??
            missing.driver;
          const missingNotice = missing.usageLimits && limitsNotice(missing.usageLimits, m);
          return missing.usageLimits?.needsUsageAccess ? (
            <UsageAccessRow
              key={missing.driver}
              label={label}
              environmentId={missingEnvironmentId}
              instanceId={missing.instanceId}
              providers={[missing]}
            />
          ) : (
            <UsageRow
              key={missing.driver}
              label={label}
              fill={null}
              tone={null}
              value={gt`Unavailable`}
              description={missingNotice ? [missingNotice] : []}
              tooltip={<span className="text-foreground">{missingNotice}</span>}
              opensUsage
            />
          );
        })}
      </div>
      <ProjectUsageButton projectRef={scopeProjectRef(environmentId, projectId)} />
    </ThreadDetailsSection>
  );
}

/** Limits that need T3 to read the agent's sign-in, which the user has not allowed yet. */
function UsageAccessRow({
  label,
  environmentId,
  instanceId,
  providers,
}: {
  /** The agent's name, when the row is not about the thread's own agent. */
  readonly label?: string;
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly providers: readonly ServerProvider[];
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const canAnswer = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const provider = providers.find((entry) => entry.instanceId === instanceId);
  if (provider === undefined) return null;
  return (
    <>
      <div className="col-span-3 grid h-6 grid-cols-subgrid items-center px-2.5">
        <span className="text-muted-foreground">
          {label ?? gt({ context: "usage limits row label" })`Limits`}
        </span>
        <span className="col-span-2 text-end">
          {canAnswer ? (
            <Button size="micro" variant="outline" onClick={() => setOpen(true)}>
              {gt({ context: "allow reading an agent's usage limits" })`Set up`}
            </Button>
          ) : (
            <span className="text-muted-foreground">{gt`Unavailable`}</span>
          )}
        </span>
      </div>
      {open ? (
        <UsageAccessDialog
          prompts={[
            {
              environmentId,
              environmentLabel: "",
              instanceId,
              driver: provider.driver,
            },
          ]}
          onOpenChange={setOpen}
        />
      ) : null}
    </>
  );
}

function limitReading(
  window: ServerProviderUsageWindow | LimitPoolWindow,
  now: number,
  showUsed: boolean,
) {
  const pool = "members" in window ? window : null;
  const weeklyMembers =
    pool?.kind === "weekly" && pool.columns.length > 1
      ? pool.columns.filter((column) => column.window !== null)
      : null;
  let left = pool ? pool.remainingPercent : remainingPercent(window);
  if (weeklyMembers) {
    // The Usage page weights some plans by capacity. Here each reporting account counts once.
    const used = weeklyMembers.reduce((sum, member) => sum + member.window.usedPercent, 0);
    left = Math.round(100 - used / weeklyMembers.length);
  }
  const displayed = usageLimitDisplayPercent(left, showUsed);
  const pace = pool ? pool.pace : paceOf(window, now);
  const timeLeft = pool ? pool.paceRemainingPercent : paceRemainingPercent(window, now);
  const next = pool && nextPoolReset(pool, now);
  // A pooled limit can be ahead on average but refill before it runs out.
  const untilReset = pool ? next && paceRemainingPercent(next.member.window, now) : timeLeft;
  const ahead =
    pace === "ahead" && left > 0 && untilReset !== null && left < untilReset && untilReset < 100;
  const tone = limitTone(left, ahead);
  return { window, pool, weeklyMembers, left, displayed, pace, timeLeft, next, ahead, tone };
}

function limitValueColor(tone: UsageTone) {
  return tone === "error"
    ? "text-error-foreground"
    : tone === "warning"
      ? "text-warning-foreground"
      : "text-foreground";
}

function LimitBar({
  caption,
  reading,
  headingOnly,
  children,
}: {
  readonly reading: ReturnType<typeof limitReading>;
  readonly caption: string;
  readonly headingOnly: boolean;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const { left, tone, timeLeft, ahead } = reading;
  if (headingOnly) {
    return (
      <span className="flex min-h-8 min-w-0 items-center gap-1.5 ps-2 pe-7 text-xs font-medium">
        {children}
      </span>
    );
  }
  return (
    <span className="relative flex min-h-8 w-full items-center justify-between gap-1.5 overflow-hidden rounded-md bg-foreground/5 ps-2 pe-7 py-1 text-xs font-medium forced-colors:outline">
      <span
        aria-hidden
        className={cn(
          "absolute inset-y-0 start-0 forced-colors:bg-[Highlight]",
          tone === "error"
            ? "bg-error/25"
            : tone === "warning"
              ? "bg-warning/25"
              : "bg-foreground/10",
        )}
        style={{ width: `${left}%` }}
      />
      {timeLeft !== null ? (
        <span
          aria-hidden
          className="absolute inset-y-0 border-s border-dashed border-foreground/40"
          style={{ insetInlineStart: `${timeLeft}%` }}
        />
      ) : null}
      <span className="relative flex min-w-0 items-center gap-1.5 text-foreground/80">
        {children}
        <span className="truncate">{caption}</span>
      </span>
      <span
        className={cn(
          "relative inline-flex shrink-0 items-center gap-0.5 font-medium tabular-nums",
          limitValueColor(tone),
        )}
      >
        {ahead ? <TrendingUpIcon className="size-3" aria-hidden /> : null}
        {left}%<span className="sr-only">{gt({ context: "remaining usage" })`Left`}</span>
      </span>
    </span>
  );
}

function LimitRow({
  summaryCaption,
  anchor,
  reading,
  member,
  now,
  accountLabel,
  showUsed,
}: {
  readonly summaryCaption?: string | undefined;
  readonly anchor: RefObject<HTMLDivElement | null>;
  readonly reading: ReturnType<typeof limitReading>;
  readonly member?: LimitPoolMember;
  readonly now: number;
  readonly accountLabel: string | undefined;
  readonly showUsed: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { window, pool, left, displayed, pace, timeLeft, next } = reading;
  const summaryOnly = summaryCaption !== undefined;
  const label = summaryCaption ?? window.label;
  const accounts = pool?.members.length ?? 1;
  const from = member ? poolSources({ members: [member] }) : pool && poolSources(pool);
  const name = member?.account.displayName ?? member?.account.email;
  const chip = name?.includes("@") ? name : null;
  const identity = chip ? gt`Account ${{ initials: accountInitials(chip) }}` : name;
  const sourceLabels = from
    ? [...from.hubs, ...(from.signedIn ? [gt`Signed-in accounts`] : [])]
    : [];
  const ownWindow = member?.window ?? ("members" in window ? window.members[0]?.window : window);
  const single = accounts === 1 && ownWindow ? ownWindow : null;
  const resetAt = single?.resetsAt ? Date.parse(single.resetsAt) : Number.NaN;
  const resetLine = single
    ? resetAt > now
      ? gt`Resets in ${{ duration: formatDuration(resetAt - now, m) }}`
      : formatResetsIn(single, now, m)
    : next
      ? gt`+${{ percent: next.restoresPercent }}% in ${{ duration: formatDuration(next.at - now, m) }}`
      : null;
  const timing = [
    pace && timeLeft !== null
      ? `${m(PACE_LABEL[pace])} · ${gt`${{ timeLeft }}% of the window left`}`
      : null,
    resetLine,
    sourceLabels.length > 0 ? gt`From ${{ sources: sourceLabels.join(", ") }}` : null,
  ].filter((detail) => detail !== null);
  const account = identity || accountLabel;
  const details = account ? [account, ...timing] : timing;
  const title = showUsed
    ? accounts > 1
      ? gt`${{ label }}: ${{ used: displayed }}% used across ${{ accounts }} accounts`
      : gt`${{ label }}: ${{ used: displayed }}% used`
    : accounts > 1
      ? gt`${{ label }}: ${{ left }}% left across ${{ accounts }} accounts`
      : gt`${{ label }}: ${{ left }}% left`;
  const ariaValue = showUsed ? gt`${{ used: displayed }}% used` : gt`${{ left }}% left`;
  const forecast = single && weeklyForecast(single, now);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Link
            to="/usage"
            onClick={openUsageLimits}
            // A description is only read on focus, so NVDA browse mode would skip these details.
            aria-label={[
              accounts > 1 ? title : gt`${{ label }}: ${{ value: ariaValue }}`,
              ...(showUsed ? [gt`${{ left }}% left`] : []),
              ...timing,
              ...(account ? [account] : []),
            ].join(". ")}
            className="block rounded-md py-1 outline-none hover:bg-black/[0.035] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:bg-black/[0.035] dark:hover:bg-white/[0.06] dark:data-popup-open:bg-white/[0.06]"
          />
        }
      >
        {/* One wrapper: themes style this link's direct children as the stock row. */}
        <span className="flex flex-col gap-1">
          {!summaryOnly ? (
            <>
              <span className="flex items-center gap-1.5 px-2 text-xs font-medium">
                {chip ? (
                  <AccountChip email={chip} />
                ) : name ? (
                  <bdi className="truncate text-muted-foreground">{name}</bdi>
                ) : null}
                <span className="min-w-0 flex-1 truncate">{label}</span>
                <span className={cn("shrink-0 tabular-nums", limitValueColor(reading.tone))}>
                  {left}%
                </span>
              </span>
              <span
                aria-hidden
                className="relative mx-2 h-1 overflow-hidden rounded-full bg-foreground/10"
              >
                <span
                  className={cn(
                    "absolute inset-y-0 start-0 rounded-full",
                    reading.tone === "error"
                      ? "bg-error"
                      : reading.tone === "warning"
                        ? "bg-warning"
                        : "bg-foreground/50",
                  )}
                  style={{ width: `${left}%` }}
                />
                {timeLeft !== null ? (
                  <span
                    className="absolute inset-y-0 border-s border-background"
                    style={{ insetInlineStart: `${timeLeft}%` }}
                  />
                ) : null}
              </span>
            </>
          ) : null}
          {resetLine || summaryOnly ? (
            <span className="px-2 text-2xs leading-4 text-muted-foreground tabular-nums">
              {resetLine ?? gt`Open usage`}
            </span>
          ) : null}
        </span>
      </TooltipTrigger>
      <TooltipPopup anchor={anchor} side="left" sideOffset={16} describesTrigger={false}>
        <div className="flex flex-col gap-0.5 text-muted-foreground">
          <span className="text-foreground">{title}</span>
          {details.map((detail) => (
            <span key={detail}>{detail}</span>
          ))}
          {forecast ? <span>{weeklyForecastText(forecast)}</span> : null}
          <span>{gt`Open usage`}</span>
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

const rowColors = {
  error: { bar: "bg-error", value: "text-error-foreground" },
  warning: { bar: "bg-warning", value: "text-warning-foreground" },
};

/** One label, hairline, and value row; the whole row opens the details tooltip. With `opensUsage` it links to the usage page. */
function UsageRow({
  label,
  fill,
  tone,
  value,
  ariaValue = value,
  description = [],
  tooltip,
  opensUsage = false,
}: {
  readonly label: string;
  /** Bar fill from 0 to 100. Null hides the bar. */
  readonly fill: number | null;
  readonly tone: UsageTone;
  readonly value: string;
  readonly ariaValue?: string;
  /** Tooltip details a screen reader reads after the value, as part of the row's name. */
  readonly description?: readonly string[];
  readonly tooltip: ReactNode;
  readonly opensUsage?: boolean;
}) {
  const gt = useGT();
  const colors = tone === null ? null : rowColors[tone];
  // A description is only read on focus, so NVDA browse mode would skip these details.
  const rowProps = {
    "aria-label": [gt`${{ label }}: ${{ value: ariaValue }}`, ...description].join(". "),
    className: cn(
      "col-span-3 grid h-6 grid-cols-subgrid items-center rounded-lg px-2.5 outline-none hover:bg-black/[0.035] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:bg-black/[0.035] dark:hover:bg-white/[0.08] dark:data-popup-open:bg-white/[0.08]",
      opensUsage
        ? "group cursor-pointer active:bg-black/[0.06] dark:active:bg-white/[0.12]"
        : "cursor-default",
    ),
  };
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          opensUsage ? (
            <Link to="/usage" onClick={openUsageLimits} {...rowProps} />
          ) : (
            // Without a role, NVDA browse mode ignores the label and reads the visible text.
            <div role="img" tabIndex={0} {...rowProps} />
          )
        }
      >
        <span className="max-w-28 truncate text-muted-foreground group-hover:text-foreground">
          {label}
        </span>
        {fill !== null ? (
          <span className="relative h-[3px] rounded-full bg-muted-foreground/30 dark:bg-muted-foreground/20 forced-colors:outline">
            {fill > 0 ? (
              <span
                className={cn(
                  "absolute inset-y-0 left-0 rounded-full",
                  "forced-colors:bg-[Highlight]",
                  colors?.bar ?? "bg-foreground/80",
                )}
                style={{ width: `max(${fill}%, 6px)` }}
              />
            ) : null}
          </span>
        ) : null}
        <span
          className={cn(
            // Text-only rows span the bar column so they never widen the shared value column.
            "text-end font-medium whitespace-nowrap tabular-nums",
            fill === null && "col-span-2",
            colors?.value ?? (fill === null ? "text-muted-foreground" : "text-foreground/80"),
          )}
        >
          {value}
        </span>
      </TooltipTrigger>
      {/* Rows sit 8px inside the card; clear its edge instead of overlapping it. */}
      <TooltipPopup side="left" sideOffset={16} describesTrigger={description.length === 0}>
        <div className="flex flex-col gap-0.5">
          {tooltip}
          {opensUsage ? <span className="text-muted-foreground">{gt`Open usage`}</span> : null}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}
