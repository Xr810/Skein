import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import {
  CHATGPT_USAGE_URL,
  collectHttpQuotaSources,
  displayLimitWindows,
  type LimitAccount,
  type LimitPool,
  type LimitPoolMember,
  type LimitPoolWindow,
  type LimitPresentations,
  paceRemainingPercent,
  remainingPercent,
  usageLimitDisplayPercent,
  type ResetCreditChoice,
} from "@t3tools/shared/usageLimits";
import {
  collectExternalUsageLinks,
  collectLimitNotices,
  cursorUsageWindowDetails,
  formatDuration,
  formatResetsIn,
  limitsNotice,
  resetCreditChoices,
} from "@t3tools/shared/usageLimitsCopy";
import { T, useGT, useMessages, plural, part } from "gt-react";
import type { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { AlertTriangleIcon, ExternalLinkIcon, InfoIcon, TicketIcon } from "lucide-react";
import {
  createContext,
  type ReactNode,
  type RefObject,
  use,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { ensureLocalApi } from "../../localApi";
import { useClientSettings, usePrimarySettings } from "../../hooks/useSettings";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import {
  deriveProviderInstanceEntries,
  resolveProviderInstanceInitials,
  sortProviderInstanceEntries,
} from "../../providerInstances";
import { useEnvironmentScope } from "../../state/session";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import {
  agentPlanLabel,
  collectAgentLimits,
  limitRemainingTone,
  type LimitRemainingTone,
  memberAccountLabel,
  type MissingAgentLimits,
  packTwoColumns,
  weeklyForecast,
  weeklyForecastText,
} from "../chat/agentLimits.logic";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { providerClients } from "../settings/providerDriverMeta";
import { RedactedSensitiveText } from "../settings/RedactedSensitiveText";
import { Button } from "../ui/button";
import { OpenAI } from "../Icons";
import { Alert, AlertTitle } from "../ui/alert";
import { Popover, PopoverCreateHandle, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { UsageAccessDialog } from "./UsageAccessDialog";
import { ResetCreditDialog, ResetCredits, useResetCredit } from "./UsageLimits";

export function accountInitials(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  return `${local[0] ?? ""}${domain[0] ?? ""}`.toUpperCase() || "?";
}

function accountHue(email: string): number {
  let hash = 0;
  for (let index = 0; index < email.length; index += 1) {
    hash = (hash * 31 + email.charCodeAt(index)) | 0;
  }
  return Math.abs(hash) % 360;
}

export function AccountChip({ email }: { readonly email: string }) {
  const hue = accountHue(email);
  const gt = useGT();
  return (
    <span
      role="img"
      aria-label={gt`Account ${{ initials: accountInitials(email) }}`}
      className="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-3xs leading-none font-semibold"
      style={{ backgroundColor: `oklch(0.85 0.08 ${hue})`, color: `oklch(0.35 0.1 ${hue})` }}
    >
      {accountInitials(email)}
    </span>
  );
}

/** The model picker's initials for the instance that names this account. */
function pickerInitials(account: LimitAccount, presentations: LimitPresentations) {
  if (!account.namedBy) return undefined;
  const { environmentId, instanceId } = account.namedBy;
  const entries = sortProviderInstanceEntries(
    deriveProviderInstanceEntries(presentations.get(environmentId)?.serverConfig?.providers ?? []),
  );
  const entry = entries.find((candidate) => candidate.instanceId === instanceId);
  return entry && resolveProviderInstanceInitials(entry, entries);
}

function toneTextClass(tone: LimitRemainingTone): string {
  if (tone === "error") return "text-error-foreground";
  if (tone === "warning") return "text-warning-foreground";
  return "text-foreground";
}

function toneBarClass(tone: LimitRemainingTone): string {
  if (tone === "error") return "bg-error";
  if (tone === "warning") return "bg-warning";
  return "bg-foreground/65";
}

function formatResetLine(
  window: ServerProviderUsageWindow,
  now: number,
  timestampFormat: TimestampFormat,
  gt: ReturnType<typeof useGT>,
  m: ReturnType<typeof useMessages>,
): string | null {
  const resetsAt = window.resetsAt;
  const resetAt = resetsAt ? Date.parse(resetsAt) : Number.NaN;
  if (resetsAt && resetAt > now) {
    const duration = formatDuration(resetAt - now, m);
    const time = formatUpcomingTimestamp(resetsAt, timestampFormat, now, undefined, m);
    return gt`Resets in ${{ duration }} · ${{ time }}`;
  }
  return formatResetsIn(window, now, m);
}

function AccountAvatar({
  account,
  badgeText,
  className,
}: {
  readonly account: LimitAccount;
  readonly badgeText: string | undefined;
  readonly className?: string;
}) {
  if (account.redeem) {
    return (
      <ProviderInstanceIcon
        driverKind={account.driver}
        displayName={
          account.displayName ??
          providerClients.get(account.driver)?.label ??
          String(account.driver)
        }
        accentColor={account.accentColor}
        showBadge={Boolean(account.displayName)}
        badgeText={badgeText}
        indicatorBackground="var(--popover)"
        className={cn("size-5", className)}
        iconClassName="size-4 text-foreground/80"
      />
    );
  }
  return account.email ? <AccountChip email={account.email} /> : null;
}

function MemberAccountName({
  account,
  className,
}: {
  readonly account: LimitAccount;
  readonly className?: string;
}) {
  const driverLabel =
    providerClients.get(account.driver)?.label ??
    PROVIDER_DISPLAY_NAMES[account.driver] ??
    String(account.driver);
  const { primary, location } = memberAccountLabel(account, driverLabel);
  if (primary === null && account.email) {
    return (
      <span className={cn("inline-flex min-w-0 items-center gap-1.5", className)}>
        <AccountChip email={account.email} />
        {location ? <span className="truncate">{location}</span> : null}
      </span>
    );
  }
  return (
    <span className={cn("inline-flex min-w-0 items-baseline gap-1.5", className)}>
      <span className="truncate">{primary ?? driverLabel}</span>
      {location ? <span className="truncate text-muted-foreground/75">{location}</span> : null}
    </span>
  );
}

function Row({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-foreground tabular-nums">{children}</dd>
    </div>
  );
}

function SegmentPopover({
  account,
  badgeText,
  window,
  reset,
  now,
  redeem,
  onRedeem,
  description,
}: {
  readonly account: LimitAccount;
  readonly badgeText: string | undefined;
  readonly window: LimitPoolMember["window"];
  readonly reset: LimitPoolWindow["resets"][number] | undefined;
  readonly now: number;
  readonly redeem: ReturnType<typeof useResetCredit> | null;
  readonly onRedeem: (choice: ResetCreditChoice) => void;
  readonly description?: string | undefined;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const gt = useGT();
  const m = useMessages();
  const remaining = remainingPercent(window);
  const displayed = usageLimitDisplayPercent(remaining, showUsed);
  const timeLeft = paceRemainingPercent(window, now);
  const resetsIn = formatResetsIn(window, now, m, "in");
  const where =
    account.environments.length > 0
      ? account.environments.map((environment) => environment.label).join(", ")
      : account.sourceLabel;
  const choices =
    redeem && account.redeem && account.limits.resetCredits?.availableCount
      ? resetCreditChoices(account.limits.resetCredits, account.redeem.input, now, true, m)
      : [];
  return (
    <div className="flex w-72 max-w-[calc(100vw-3rem)] flex-col gap-2.5 text-xs">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="flex items-center gap-2 text-sm font-medium text-foreground">
          <AccountAvatar account={account} badgeText={badgeText} />
          <span dir="auto" className="truncate">
            {account.displayName ?? providerClients.get(account.driver)?.label ?? account.driver}
          </span>
        </span>
        {account.email ? (
          <RedactedSensitiveText
            value={account.email}
            ariaLabel={gt`Toggle account email visibility`}
            revealTooltip={gt`Click to reveal email`}
            hideTooltip={gt`Click to hide email`}
            className="w-fit"
          />
        ) : null}
        {description ? <p className="pt-1 text-muted-foreground">{description}</p> : null}
      </div>
      <dl className="flex flex-col gap-1 border-t border-border/60 pt-2.5">
        {account.plan ? (
          <Row label={gt({ context: "subscription plan" })`Plan`}>{account.plan}</Row>
        ) : null}
        {where ? (
          <Row
            label={
              account.environments.length > 0
                ? gt`Signed in`
                : gt({ context: "signed in through a source" })`Via`
            }
          >
            {where}
          </Row>
        ) : null}
      </dl>
      <dl className="flex flex-col gap-1 border-t border-border/60 pt-2.5">
        <Row
          label={
            showUsed
              ? gt({ context: "consumed usage" })`Used`
              : gt({ context: "remaining usage" })`Left`
          }
        >
          {displayed}%
        </Row>
        {window.resetsAt ? (
          <Row label={gt({ context: "when the usage window resets" })`Resets`}>
            {formatUpcomingTimestamp(window.resetsAt, timestampFormat, now, undefined, m)}
            {resetsIn ? ` · ${resetsIn}` : ""}
          </Row>
        ) : null}
        {timeLeft !== null ? (
          <Row label={gt`Even pace`}>
            {showUsed
              ? gt`${{ elapsed: usageLimitDisplayPercent(timeLeft, true) }}% used by now`
              : gt`${{ timeLeft }}% left by now`}
          </Row>
        ) : null}
        {reset && reset.restoresPercent > 0 ? (
          <Row label={gt({ context: "a reset credit restores part of the pool" })`Restores`}>
            {gt`+${{ percent: reset.restoresPercent }}% of pool`}
          </Row>
        ) : null}
      </dl>
      {choices.length > 0 && redeem ? (
        <div className="flex flex-col gap-1.5 border-t border-border/60 pt-2.5 text-muted-foreground">
          {choices.map((choice) => (
            <span key={choice.key} className="flex items-center gap-3">
              <span className="tabular-nums">{choice.summary}</span>
              {choice.availableCount > 0 ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={redeem.busyKey !== null || !redeem.canManageProviders}
                  className="ms-auto"
                  onClick={() => onRedeem(choice)}
                >
                  {redeem.busyKey === choice.key ? gt`Using…` : choice.actionLabel}
                </Button>
              ) : null}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Every interactive limit block on the page shares one popover so inspecting
 * another window moves it instead of stacking popovers.
 */
type SegmentPayload = Omit<Parameters<typeof SegmentPopover>[0], "now" | "onRedeem" | "badgeText">;
const SegmentPopoverContext = createContext<ReturnType<
  typeof PopoverCreateHandle<SegmentPayload>
> | null>(null);

function ActiveSegmentPopover({
  handle,
  actions,
  payload,
  pools,
  presentations,
  now,
}: {
  readonly handle: ReturnType<typeof PopoverCreateHandle<SegmentPayload>>;
  readonly actions: RefObject<PopoverPrimitive.Root.Actions | null>;
  readonly payload: SegmentPayload;
  readonly pools: readonly LimitPool[];
  readonly presentations: LimitPresentations;
  readonly now: number;
}) {
  const available = pools.some((pool) =>
    displayLimitWindows(pool).some((window) =>
      window.members.some(
        (member) =>
          member.account.key === payload.account.key &&
          member.window.id === payload.window.id &&
          member.window.kind === payload.window.kind &&
          Boolean(member.account.redeem) === Boolean(payload.redeem),
      ),
    ),
  );
  // The trigger is gone, so the popup has nothing to anchor to: an exit transition would
  // slide it to the viewport origin. Unmount it outright, which also clears Base UI's
  // active-trigger bookkeeping so the trigger can open again when it comes back.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the popover handle and unmounts the Base UI popup before paint when its trigger is gone
  useLayoutEffect(() => {
    if (available) return;
    handle.close();
    actions.current?.unmount();
  }, [available, handle, actions]);
  return (
    <PopoverPopup side="top" sideOffset={6}>
      <SegmentPopover
        {...payload}
        badgeText={pickerInitials(payload.account, presentations)}
        now={now}
        onRedeem={(choice) => {
          handle.close();
          payload.redeem?.confirm(choice);
        }}
      />
    </PopoverPopup>
  );
}

function WindowMeterBlock({
  label,
  remaining,
  displayed,
  showUsed,
  resetLine,
  forecast,
}: {
  readonly label: string;
  readonly remaining: number;
  readonly displayed: number;
  readonly showUsed: boolean;
  readonly resetLine: string | null;
  readonly forecast: ReturnType<typeof weeklyForecast>;
}) {
  const gt = useGT();
  const tone = limitRemainingTone(remaining);
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 truncate text-xs font-medium text-foreground">{label}</span>
        <span className={cn("shrink-0 text-xs font-semibold tabular-nums", toneTextClass(tone))}>
          {showUsed ? gt`${{ used: displayed }}% used` : gt`${{ remaining: displayed }}% left`}
        </span>
      </div>
      <div
        aria-hidden
        className="h-1 w-full overflow-hidden rounded-full bg-foreground/12 forced-colors:outline"
      >
        <div
          className={cn(
            "h-full rounded-full transition-[width] duration-200 forced-colors:bg-[Highlight]",
            toneBarClass(tone),
          )}
          style={{ width: `${displayed}%` }}
        />
      </div>
      {resetLine ? (
        <span className="font-mono text-2xs/3.5 text-muted-foreground first-letter:uppercase">
          {resetLine}
        </span>
      ) : null}
      {forecast ? (
        <span
          className={cn(
            "text-2xs/4",
            forecast.kind === "lasts"
              ? "text-muted-foreground"
              : "font-medium text-error-foreground",
          )}
        >
          {weeklyForecastText(forecast)}
        </span>
      ) : null}
    </div>
  );
}

function RedeemableTrigger({
  account,
  window,
  reset,
  description,
  children,
}: {
  readonly account: LimitAccount;
  readonly window: LimitPoolMember["window"];
  readonly reset: LimitPoolWindow["resets"][number] | undefined;
  readonly description?: string | undefined;
  readonly children: (payload: SegmentPayload) => ReactNode;
}) {
  return account.redeem ? (
    <RedeemableTriggerWithCredits
      account={account}
      redeemAt={account.redeem}
      window={window}
      reset={reset}
      description={description}
    >
      {children}
    </RedeemableTriggerWithCredits>
  ) : (
    children({ account, window, reset, redeem: null, description })
  );
}

function RedeemableTriggerWithCredits({
  account,
  redeemAt,
  window,
  reset,
  description,
  children,
}: {
  readonly account: LimitAccount;
  readonly redeemAt: NonNullable<LimitAccount["redeem"]>;
  readonly window: LimitPoolMember["window"];
  readonly reset: LimitPoolWindow["resets"][number] | undefined;
  readonly description?: string | undefined;
  readonly children: (payload: SegmentPayload) => ReactNode;
}) {
  const redeem = useResetCredit(redeemAt.environmentId);
  const gt = useGT();
  return (
    <>
      {children({ account, window, reset, redeem, description })}
      <ResetCreditDialog
        open={redeem.confirming}
        onOpenChange={redeem.setConfirming}
        choice={redeem.choice}
        onConfirm={() => void redeem.redeem()}
        disabled={!redeem.canManageProviders}
      />
      {redeem.busyKey !== null || redeem.status ? (
        <span role="status" className="text-xs text-muted-foreground">
          <MemberAccountName account={account} className="font-medium text-foreground" />{" "}
          {redeem.busyKey !== null ? gt`Using reset credit…` : redeem.status}
        </span>
      ) : null}
    </>
  );
}

function MemberBreakdownRow({
  account,
  window,
  reset,
  now,
  description,
}: {
  readonly account: LimitAccount;
  readonly window: LimitPoolMember["window"];
  readonly reset: LimitPoolWindow["resets"][number] | undefined;
  readonly now: number;
  readonly description?: string | undefined;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const popover = use(SegmentPopoverContext) ?? undefined;
  const gt = useGT();
  const m = useMessages();
  const remaining = remainingPercent(window);
  const displayed = usageLimitDisplayPercent(remaining, showUsed);
  const tone = limitRemainingTone(remaining);
  const resetsIn = formatResetsIn(window, now, m, "refill");
  const credits = account.limits.resetCredits?.availableCount ?? 0;
  return (
    <RedeemableTrigger account={account} window={window} reset={reset} description={description}>
      {(payload) => (
        <PopoverTrigger
          handle={popover}
          payload={payload}
          openOnHover
          delay={250}
          render={
            <button
              type="button"
              className="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-xs outline-none transition-colors hover:bg-foreground/[0.04] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-[popup-open]:bg-foreground/[0.04]"
            />
          }
        >
          <MemberAccountName account={account} className="min-w-0 text-muted-foreground" />
          <span className={cn("shrink-0 font-medium tabular-nums", toneTextClass(tone))}>
            {displayed}%
          </span>
          <span className="ms-auto flex shrink-0 items-center gap-1.5 font-mono text-2xs text-muted-foreground tabular-nums">
            {resetsIn ?? ""}
            {credits ? (
              <>
                {resetsIn ? <span aria-hidden>·</span> : null}
                <span
                  aria-hidden
                  className="inline-flex items-center gap-0.5 font-sans font-medium text-foreground"
                >
                  <TicketIcon className="size-3" aria-hidden />
                  {credits}
                </span>
                <span className="sr-only">
                  {gt`${plural(
                    { count: credits },
                    {
                      one: part`${{ count: credits }} reset credit banked`,
                      other: part`${{ count: credits }} reset credits banked`,
                    },
                  )}`}
                </span>
              </>
            ) : null}
          </span>
        </PopoverTrigger>
      )}
    </RedeemableTrigger>
  );
}

function PoolWindowBlock({
  pool,
  now,
  label,
  description,
}: {
  readonly pool: LimitPoolWindow;
  readonly now: number;
  readonly label?: string | null | undefined;
  readonly description?: string | undefined;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const popover = use(SegmentPopoverContext) ?? undefined;
  const gt = useGT();
  const m = useMessages();
  const remaining = pool.remainingPercent;
  const displayed = usageLimitDisplayPercent(remaining, showUsed);
  const windowLabel = label ?? pool.label;
  const singleMember =
    pool.columns.length === 1 && pool.members.length === 1 ? pool.members[0] : undefined;
  const nextRefill = pool.resets.find((reset) => reset.at > now && reset.restoresPercent > 0);
  const resetsByAccount = new Map(pool.resets.map((reset) => [reset.member.account.key, reset]));
  const nextRefillResetAt = nextRefill?.member.window.resetsAt;
  const resetLine = singleMember
    ? formatResetLine(singleMember.window, now, timestampFormat, gt, m)
    : nextRefill && nextRefillResetAt
      ? gt`+${{ percent: nextRefill.restoresPercent }}% in ${{
          duration: formatDuration(nextRefill.at - now, m),
        }} · ${{
          time: formatUpcomingTimestamp(nextRefillResetAt, timestampFormat, now, undefined, m),
        }}`
      : null;
  const forecast = singleMember ? weeklyForecast(singleMember.window, now) : null;

  if (singleMember) {
    return (
      <RedeemableTrigger
        account={singleMember.account}
        window={singleMember.window}
        reset={resetsByAccount.get(singleMember.account.key)}
        description={description}
      >
        {(payload) => (
          <PopoverTrigger
            handle={popover}
            payload={payload}
            openOnHover
            delay={300}
            render={
              <button
                type="button"
                className="-mx-1.5 flex w-[calc(100%+0.75rem)] cursor-pointer flex-col rounded-lg px-1.5 py-1 text-start outline-none transition-colors hover:bg-foreground/[0.04] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-[popup-open]:bg-foreground/[0.04]"
              />
            }
          >
            <WindowMeterBlock
              label={windowLabel}
              remaining={remaining}
              displayed={displayed}
              showUsed={showUsed}
              resetLine={resetLine}
              forecast={forecast}
            />
          </PopoverTrigger>
        )}
      </RedeemableTrigger>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <WindowMeterBlock
        label={windowLabel}
        remaining={remaining}
        displayed={displayed}
        showUsed={showUsed}
        resetLine={resetLine}
        forecast={null}
      />
      <div className="-mx-1.5 flex flex-col gap-0.5">
        {pool.columns.map((column) =>
          column.window ? (
            <MemberBreakdownRow
              key={column.account.key}
              account={column.account}
              window={column.window}
              reset={resetsByAccount.get(column.account.key)}
              now={now}
              description={description}
            />
          ) : pool.kind === "monthly" && column.account.limits.zeroSpendCap ? (
            <div
              key={column.account.key}
              className="flex items-center justify-between gap-2 px-1.5 py-1 text-xs text-muted-foreground"
            >
              <MemberAccountName account={column.account} className="min-w-0" />
              <span className="shrink-0">{gt`$0 cap`}</span>
            </div>
          ) : null,
        )}
      </div>
    </div>
  );
}

type ExternalUsageLink = ReturnType<typeof collectExternalUsageLinks>[number];

function ExternalUsageMessage({ link }: { readonly link: ExternalUsageLink }) {
  return link.url === CHATGPT_USAGE_URL ? (
    <T>
      T3 Code cannot show limits for ChatGPT connections. View your usage in ChatGPT, or use a Codex
      CLI subscription login to see limits here.
    </T>
  ) : (
    (link.message ?? null)
  );
}

function ManageUsageButton({ link }: { readonly link: ExternalUsageLink }) {
  const gt = useGT();
  return (
    <Button
      variant="ghost-muted"
      size="xs"
      onClick={() => void ensureLocalApi().shell.openExternal(link.url)}
    >
      {gt`Manage usage`}
      <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
    </Button>
  );
}

/** A provider that already has a card keeps its external usage note behind an info button. */
function ExternalUsageInfo({ link }: { readonly link: ExternalUsageLink }) {
  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        render={<Button size="icon-micro" variant="ghost-muted" aria-label={link.label} />}
      >
        <InfoIcon className="size-3.5" />
      </PopoverTrigger>
      <PopoverPopup
        side="bottom"
        align="start"
        width="md"
        padding="compact"
        aria-label={link.label}
      >
        <div className="flex flex-col items-start gap-1.5 text-xs">
          <p className="text-foreground">
            <ExternalUsageMessage link={link} />
          </p>
          <p className="break-words text-muted-foreground">{link.accounts.join(", ")}</p>
          <span className="-ms-2">
            <ManageUsageButton link={link} />
          </span>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function AgentLimitCard({
  pool,
  now,
  links,
}: {
  readonly pool: LimitPool;
  readonly now: number;
  readonly links: readonly ExternalUsageLink[];
}) {
  const gt = useGT();
  const m = useMessages();
  const label =
    providerClients.get(pool.driver)?.label ??
    PROVIDER_DISPLAY_NAMES[pool.driver] ??
    String(pool.driver);
  const windows = displayLimitWindows(pool);
  const plan = agentPlanLabel(pool.accounts);
  const accountCount = pool.accounts.length;
  const headerMeta =
    accountCount > 1
      ? [
          gt`${plural(
            { count: accountCount },
            {
              one: part`${{ count: accountCount }} account`,
              other: part`${{ count: accountCount }} accounts`,
            },
          )}`,
          plan,
        ]
          .filter(Boolean)
          .join(" · ")
      : plan;
  const singleAccount = pool.accounts.length === 1 ? pool.accounts[0] : undefined;
  const inlineCredits =
    singleAccount?.redeem && singleAccount.limits.resetCredits?.availableCount
      ? {
          environmentId: singleAccount.redeem.environmentId,
          input: singleAccount.redeem.input,
          credits: singleAccount.limits.resetCredits,
        }
      : null;

  return (
    <section
      data-usage-limit-card={pool.driver}
      className="flex min-w-0 flex-col gap-4 rounded-xl border border-border bg-sidebar p-4.5"
    >
      <header className="flex min-w-0 items-center gap-2.5">
        <ProviderInstanceIcon
          driverKind={pool.driver}
          displayName={label}
          indicatorBackground="var(--sidebar)"
          className="size-5 shrink-0"
          iconClassName="size-4 text-foreground/85"
        />
        <h3 className="min-w-0 truncate text-sm font-semibold text-foreground">{label}</h3>
        {links.map((link) => (
          <ExternalUsageInfo key={`${link.driver}:${link.url}`} link={link} />
        ))}
        {headerMeta ? (
          <span className="ms-auto max-w-[50%] shrink-0 truncate text-xs text-muted-foreground">
            {headerMeta}
          </span>
        ) : null}
      </header>
      <div className="flex flex-col gap-3.5">
        {windows.map((window) => {
          const details =
            pool.driver === "cursor" ? cursorUsageWindowDetails(window.id, pool, m) : undefined;
          return (
            <PoolWindowBlock
              key={`${window.kind}:${window.id}`}
              pool={window}
              now={now}
              label={details?.label}
              description={details?.description}
            />
          );
        })}
      </div>
      {inlineCredits ? (
        <div className="border-t border-border/60 pt-3">
          <ResetCredits
            environmentId={inlineCredits.environmentId}
            input={inlineCredits.input}
            credits={inlineCredits.credits}
            now={now}
          />
        </div>
      ) : null}
    </section>
  );
}

function UnavailableAgentCard({
  missing,
  links,
}: {
  readonly missing: MissingAgentLimits;
  readonly links: readonly ExternalUsageLink[];
}) {
  const { environmentId, provider } = missing;
  const gt = useGT();
  const m = useMessages();
  const [accessOpen, setAccessOpen] = useState(false);
  const canAnswer = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const label =
    providerClients.get(provider.driver)?.label ??
    PROVIDER_DISPLAY_NAMES[provider.driver] ??
    String(provider.driver);
  const plan = provider.auth.label?.trim() || null;
  const notice = provider.usageLimits ? limitsNotice(provider.usageLimits, m) : null;

  return (
    <>
      <section
        data-usage-limit-card={provider.driver}
        data-usage-limit-unavailable="true"
        className="flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-sidebar p-4.5"
      >
        <header className="flex min-w-0 items-center gap-2.5">
          <ProviderInstanceIcon
            driverKind={provider.driver}
            displayName={label}
            indicatorBackground="var(--sidebar)"
            className="size-5 shrink-0 opacity-75"
            iconClassName="size-4 text-muted-foreground"
          />
          <h3 className="min-w-0 truncate text-sm font-semibold text-foreground">{label}</h3>
          {links.map((link) => (
            <ExternalUsageInfo key={`${link.driver}:${link.url}`} link={link} />
          ))}
          {plan ? (
            <span className="ms-auto max-w-[50%] shrink-0 truncate text-xs text-muted-foreground">
              {plan}
            </span>
          ) : null}
        </header>
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-xs font-medium text-muted-foreground">{gt`Unavailable`}</span>
            {notice ? <span className="text-xs text-muted-foreground/80">{notice}</span> : null}
          </div>
          {provider.usageLimits?.needsUsageAccess && canAnswer ? (
            <Button size="xs" variant="outline" onClick={() => setAccessOpen(true)}>
              {gt({ context: "allow reading an agent's usage limits" })`Set up`}
            </Button>
          ) : null}
        </div>
      </section>
      {accessOpen ? (
        <UsageAccessDialog
          prompts={[
            {
              environmentId,
              environmentLabel: "",
              instanceId: provider.instanceId,
              driver: provider.driver,
            },
          ]}
          onOpenChange={setAccessOpen}
        />
      ) : null}
    </>
  );
}

// Two 400px minimum columns + 14px gap.
const TWO_COLUMN_MIN_WIDTH = 814;

function useTwoColumnLayout() {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [twoColumns, setTwoColumns] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the card container DOM width before paint and updates through ResizeObserver
  useLayoutEffect(() => {
    if (!container) return;
    const measure = () =>
      setTwoColumns(container.getBoundingClientRect().width >= TWO_COLUMN_MIN_WIDTH);
    measure();
    return observeResize(container, measure);
  }, [container]);
  return [setContainer, twoColumns] as const;
}

function estimatePoolCardWeight(pool: LimitPool): number {
  const windows = displayLimitWindows(pool);
  const singleAccount = pool.accounts.length === 1 ? pool.accounts[0] : undefined;
  const hasInlineCredits = Boolean(
    singleAccount?.redeem && singleAccount.limits.resetCredits?.availableCount,
  );
  let weight = 5;
  for (const window of windows) {
    weight += 6;
    if (window.columns.length > 1) {
      weight += window.columns.length * 3;
    } else if (window.kind === "weekly") {
      weight += 2;
    }
  }
  if (hasInlineCredits) weight += 4;
  return weight;
}

export function UsageLimitsPooled({
  presentations,
  now,
}: {
  readonly presentations: LimitPresentations;
  readonly now: number;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const gt = useGT();
  const m = useMessages();
  const [segmentPopover] = useState(() => PopoverCreateHandle<SegmentPayload>());
  const segmentPopoverActions = useRef<PopoverPrimitive.Root.Actions | null>(null);
  const [setCardsContainer, twoColumns] = useTwoColumnLayout();
  const { pools, missing } = collectAgentLimits(presentations, now);
  const quotaSources = collectHttpQuotaSources(presentations);
  const missingDrivers = new Set(missing.map((entry) => entry.provider.driver));
  const noticePresentations: LimitPresentations =
    missingDrivers.size === 0
      ? presentations
      : new Map(
          [...presentations].map(([id, presentation]) => [
            id,
            presentation.serverConfig === null
              ? presentation
              : {
                  ...presentation,
                  serverConfig: {
                    ...presentation.serverConfig,
                    providers: presentation.serverConfig.providers.filter(
                      (provider) => !missingDrivers.has(provider.driver),
                    ),
                  },
                },
          ]),
        );
  const notices = collectLimitNotices(noticePresentations, m);
  const externalLinks = collectExternalUsageLinks(presentations, m);
  const cardDrivers = new Set([
    ...pools.map((pool) => pool.driver),
    ...missing.map((entry) => entry.provider.driver),
  ]);
  const unplacedLinks = externalLinks.filter((link) => !cardDrivers.has(link.driver));
  const cards: ReadonlyArray<{
    readonly key: string;
    readonly weight: number;
    readonly node: ReactNode;
  }> = [
    ...pools.map((pool) => ({
      key: `pool:${pool.driver}`,
      weight: estimatePoolCardWeight(pool),
      node: (
        <AgentLimitCard
          key={pool.driver}
          pool={pool}
          now={now}
          links={externalLinks.filter((link) => link.driver === pool.driver)}
        />
      ),
    })),
    ...missing.map((entry) => ({
      key: `missing:${entry.provider.driver}`,
      weight: 9,
      node: (
        <UnavailableAgentCard
          key={entry.provider.driver}
          missing={entry}
          links={externalLinks.filter((link) => link.driver === entry.provider.driver)}
        />
      ),
    })),
    ...quotaSources.map((source) => ({
      key: `quota:${source.key}`,
      weight:
        5 +
        (source.quotaAccounts ?? []).reduce(
          (sum, account) => sum + 2 + account.windows.length * 6,
          0,
        ),
      node: (
        <section
          key={source.key}
          className="flex min-w-0 flex-col gap-4 rounded-xl border border-border bg-sidebar p-4.5"
        >
          <header className="flex min-w-0 items-center gap-2.5">
            <h3 className="min-w-0 truncate text-sm font-semibold text-foreground">
              {source.label}
            </h3>
          </header>
          <div className="flex flex-col gap-3.5">
            {source.quotaAccounts?.map((account) => (
              <div key={account.id} className="flex flex-col gap-3">
                <span className="text-xs font-medium text-muted-foreground">{account.label}</span>
                {account.windows.map((window) => {
                  const remaining = remainingPercent(window);
                  const displayed = usageLimitDisplayPercent(remaining, showUsed);
                  return (
                    <WindowMeterBlock
                      key={window.id}
                      label={window.label}
                      remaining={remaining}
                      displayed={displayed}
                      showUsed={showUsed}
                      resetLine={formatResetLine(window, now, timestampFormat, gt, m)}
                      forecast={weeklyForecast(window, now)}
                    />
                  );
                })}
              </div>
            ))}
          </div>
        </section>
      ),
    })),
  ];
  const hasCards = cards.length > 0;
  const [leftCards, rightCards] = twoColumns
    ? packTwoColumns(cards, (card) => card.weight)
    : [cards, []];

  return (
    <div className="mx-auto flex w-full max-w-[960px] flex-col gap-5">
      <h2 className="text-lg font-semibold tracking-tight text-foreground">
        <T>Usage limits</T>
      </h2>
      {!hasCards && notices.length === 0 && externalLinks.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          <T>No provider on the selected environments reports subscription limits.</T>
        </p>
      ) : null}
      {hasCards ? (
        <SegmentPopoverContext value={segmentPopover}>
          <div
            ref={setCardsContainer}
            data-usage-limits-columns={twoColumns ? "2" : "1"}
            className={
              twoColumns ? "grid grid-cols-2 items-start gap-3.5" : "flex flex-col gap-3.5"
            }
          >
            {twoColumns ? (
              <>
                <div data-usage-limits-column="0" className="flex min-w-0 flex-col gap-3.5">
                  {leftCards.map((entry) => entry.node)}
                </div>
                <div data-usage-limits-column="1" className="flex min-w-0 flex-col gap-3.5">
                  {rightCards.map((entry) => entry.node)}
                </div>
              </>
            ) : (
              cards.map((entry) => entry.node)
            )}
          </div>
        </SegmentPopoverContext>
      ) : null}
      <Popover handle={segmentPopover} actionsRef={segmentPopoverActions}>
        {({ payload }) =>
          payload ? (
            <ActiveSegmentPopover
              handle={segmentPopover}
              actions={segmentPopoverActions}
              payload={payload}
              pools={pools}
              presentations={presentations}
              now={now}
            />
          ) : null
        }
      </Popover>
      {unplacedLinks.map((link) => (
        <section
          key={`${link.driver}:${link.url}`}
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-sidebar p-4.5"
        >
          <div className="flex min-w-0 flex-1 items-center gap-3">
            {link.url === CHATGPT_USAGE_URL ? (
              <OpenAI className="size-5 shrink-0" aria-hidden="true" />
            ) : null}
            <div className="min-w-0 space-y-1">
              <h3 className="text-sm font-semibold text-foreground">{link.label}</h3>
              <p className="text-xs break-words text-muted-foreground">
                {link.accounts.join(", ")}
              </p>
              <p className="max-w-xl text-xs text-muted-foreground empty:hidden">
                <ExternalUsageMessage link={link} />
              </p>
            </div>
          </div>
          <ManageUsageButton link={link} />
        </section>
      ))}
      <LimitNotices notices={notices} />
    </div>
  );
}

function LimitNotices({ notices }: { readonly notices: readonly string[] }) {
  if (notices.length === 0) return null;
  return (
    <Alert variant="warning" controlAlignment="first-line">
      <AlertTriangleIcon />
      {notices.map((notice) => (
        <AlertTitle key={notice} className="break-words">
          {notice}
        </AlertTitle>
      ))}
    </Alert>
  );
}
