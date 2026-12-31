import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useThreadOutline } from "../../state/entities";
import { findLatestTaskList } from "../../session-logic";
import { ThreadDetailsTasks } from "../chat/ThreadDetailsTasks";
import { ThreadDetailsMachineLoad } from "../chat/ThreadDetailsMachineLoad";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { ChevronDownIcon } from "lucide-react";
import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { projectUsageRanking, type UsageDriver } from "@t3tools/client-runtime/state/project-usage";
import { formatResetsIn } from "@t3tools/shared/usageLimitsCopy";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { ArrowRight, ChartNoAxesColumnIcon } from "lucide-react";
import { useState } from "react";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useThreadRouteRef } from "../../hooks/useThreadRouteTarget";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { useProject, useQuietThreadShell, useQuietThreadShells } from "../../state/entities";
import { environmentPresentations } from "../../state/presentation";
import { useProjectUsageLedger } from "../../state/projectUsage";
import { buildThreadRouteParams } from "../../threadRoutes";
import { collectAgentLimits } from "../chat/agentLimits.logic";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenuButton, SidebarMenuItem, useSidebarMobile } from "../ui/sidebar";

export function SidebarUsage({ onOpenUsage }: { onOpenUsage: () => void }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <SidebarMenuItem className="min-w-0 *:max-w-full">
      <Popover open={open} onOpenChange={setOpen}>
        <SharedTooltipTrigger
          label={gt`Usage`}
          disabled={open}
          render={
            <PopoverTrigger render={<SidebarMenuButton size="icon" aria-label={gt`Usage`} />} />
          }
        >
          <ChartNoAxesColumnIcon />
        </SharedTooltipTrigger>
        <PopoverPopup side="top" align="start" width="lg">
          {open ? <UsageDetails close={() => setOpen(false)} onOpenUsage={onOpenUsage} /> : null}
        </PopoverPopup>
      </Popover>
    </SidebarMenuItem>
  );
}

export function SidebarDashboard({
  showUsage,
  onOpenUsage,
}: {
  showUsage: boolean;
  onOpenUsage: () => void;
}) {
  const primary = usePrimaryEnvironmentId();
  const outline = useThreadOutline(useThreadRouteRef());
  const plan = findLatestTaskList(outline?.projection ?? null);
  return (
    <div
      data-drag-region-clipped-no-drag
      className="max-h-[40dvh] overflow-y-auto rounded-xl border border-border/60 bg-background/40 empty:hidden"
    >
      {plan ? <ThreadDetailsTasks plan={plan} compact={false} headingId="sidebar-tasks" /> : null}
      {showUsage ? <RemainingUsage onOpenUsage={onOpenUsage} /> : null}
      {primary ? <ThreadDetailsMachineLoad environmentId={primary} manual /> : null}
    </div>
  );
}

function RemainingUsage({ onOpenUsage }: { onOpenUsage: () => void }) {
  const gt = useGT();
  const now = Date.parse(useNowMinute() + ":00Z");
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const thread = useQuietThreadShell(useThreadRouteRef());
  const active = thread
    ? presentations
        .get(thread.environmentId)
        ?.serverConfig?.providers.find((p) => p.instanceId === thread.providerInstanceId)?.driver
    : undefined;
  const { pools } = collectAgentLimits(presentations, now);
  const [selection, select] = useState("");
  const [open, setOpen] = useState(false);
  const pool = pools.find((p) => p.driver === (selection || active)) ?? pools[0];
  if (!pool)
    return (
      <button
        type="button"
        className="w-full p-3 text-xs text-muted-foreground"
        onClick={onOpenUsage}
      >{gt`Account limits unavailable`}</button>
    );
  const { driver, windows } = pool;
  const label = PROVIDER_DISPLAY_NAMES[driver] ?? driver;
  const supported = driver === "codex" || driver === "claudeAgent";
  return (
    <section className="space-y-2 px-3 py-2 text-xs [section~&]:border-t">
      <div className="relative flex items-center gap-2 py-1 font-medium">
        <ProviderInstanceIcon driverKind={driver} displayName={label} iconClassName="size-4" />
        <span className="flex-1 truncate">{label}</span>
        <ChevronDownIcon className="size-3.5" />
        <select
          aria-label={gt`Provider`}
          className="absolute inset-0 w-full cursor-pointer opacity-0"
          value={driver}
          onChange={(e) => select(e.target.value)}
        >
          {pools.map((p) => (
            <option key={p.driver} value={p.driver}>
              {PROVIDER_DISPLAY_NAMES[p.driver] ?? p.driver}
            </option>
          ))}
        </select>
      </div>
      <Popover open={open} onOpenChange={(value) => (supported ? setOpen(value) : onOpenUsage())}>
        <PopoverTrigger className="w-full">
          <span className="grid w-full grid-cols-2 gap-1.5 text-start tabular-nums">
            {windows.map((w) => (
              <span
                key={w.id}
                aria-label={gt`${{ label: w.label }}: ${{ left: w.remainingPercent }}% left`}
                className={
                  "relative flex items-center justify-between gap-1 overflow-hidden rounded-md bg-foreground/5 px-2 py-2 hover:bg-foreground/10 " +
                  (w.label.length > 9 || windows.length === 1 ? "col-span-2" : "")
                }
              >
                <span
                  className={
                    "absolute inset-y-0 start-0 " +
                    (w.remainingPercent <= 20 ? "bg-warning/25" : "bg-foreground/10")
                  }
                  style={{ width: w.remainingPercent + "%" }}
                />
                {w.paceRemainingPercent !== null ? (
                  <span
                    className="absolute inset-y-0 border-s border-dashed border-foreground/40"
                    style={{ insetInlineStart: w.paceRemainingPercent + "%" }}
                  />
                ) : null}
                <span className="relative truncate">{w.label}</span>
                <strong className="relative font-medium">{w.remainingPercent}%</strong>
              </span>
            ))}
          </span>
        </PopoverTrigger>
        <PopoverPopup side="top" align="start" width="lg">
          {open && supported ? (
            <UsageDetails
              initialDriver={driver === "codex" ? "codex" : "claudeAgent"}
              close={() => setOpen(false)}
              onOpenUsage={onOpenUsage}
            />
          ) : null}
        </PopoverPopup>
      </Popover>
    </section>
  );
}

function UsageDetails({
  close,
  onOpenUsage,
  initialDriver,
}: {
  initialDriver?: UsageDriver;
  close: () => void;
  onOpenUsage: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const now = Date.parse(useNowMinute() + ":00Z");
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const thread = useQuietThreadShell(useThreadRouteRef());
  const project = useProject(
    thread ? scopeProjectRef(thread.environmentId, thread.projectId) : null,
  );
  const threads = useQuietThreadShells();
  const ledger = useProjectUsageLedger();
  const { pools } = collectAgentLimits(presentations, now);
  const activeDriver = thread
    ? presentations
        .get(thread.environmentId)
        ?.serverConfig?.providers.find((p) => p.instanceId === thread.providerInstanceId)?.driver
    : undefined;
  const [selection, setSelection] = useState<UsageDriver | null>(initialDriver ?? null);
  const driver =
    selection ??
    (activeDriver === "codex" || (!activeDriver && pools.some((p) => p.driver === "codex"))
      ? "codex"
      : "claudeAgent");
  const accounts = pools.find((pool) => pool.driver === driver)?.accounts ?? [];
  const ranking =
    thread && project && !project.isScratch
      ? projectUsageRanking(ledger, thread, threads, driver)
      : null;
  const [all, setAll] = useState(false);
  const number = (n: number) => n.toLocaleString(locale);
  return (
    <div className="space-y-3 text-xs tabular-nums">
      <div className="flex items-center justify-between gap-2">
        <div className="inline-flex rounded-lg bg-muted p-0.5">
          {(["claudeAgent", "codex"] as const).map((id) => (
            <button
              type="button"
              key={id}
              aria-pressed={id === driver}
              onClick={() => {
                setSelection(id);
                setAll(false);
              }}
              className="rounded-md px-3 py-1 font-medium text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"
            >
              {id === "codex" ? "Codex" : "Claude"}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="flex items-center gap-1 text-muted-foreground hover:text-foreground"
          onClick={() => {
            close();
            onOpenUsage();
          }}
        >
          <T>Open usage</T>
          <ArrowRight className="size-3" />
        </button>
      </div>
      {accounts.length === 0 ? (
        <p className="text-muted-foreground">
          <T>Account limits unavailable</T>
        </p>
      ) : null}
      {accounts.map((account) => (
        <section key={account.key} className="space-y-2">
          <div className="truncate text-muted-foreground">
            {[
              gt`Account limits`,
              account.plan,
              account.displayName ||
                account.email ||
                account.sourceLabel ||
                account.environments.map((e) => e.label).join(", "),
            ]
              .filter(Boolean)
              .join(" · ")}
          </div>
          {account.limits.windows.map((window) => {
            const warning = window.usedPercent >= 80;
            return (
              <div key={window.id} className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <span className="me-auto truncate font-medium">{window.label}</span>
                  <span className="text-muted-foreground">{formatResetsIn(window, now, m)}</span>
                  <span className={warning ? "font-medium text-warning" : ""}>
                    {gt`${{ left: Math.round((100 - window.usedPercent) * 10) / 10 }}% left`}
                  </span>
                </div>
                <div className="h-1 overflow-hidden rounded-full bg-muted">
                  <div
                    className={warning ? "h-full bg-warning" : "h-full bg-info"}
                    style={{ width: 100 - window.usedPercent + "%" }}
                  />
                </div>
                {warning ? (
                  <p className="text-warning">
                    {window.usedPercent >= 100
                      ? gt`Usage limit reached`
                      : gt`Approaching usage limit`}
                  </p>
                ) : null}
              </div>
            );
          })}
        </section>
      ))}
      {ranking && project && thread ? (
        <section className="space-y-2 border-t pt-3">
          <div className="truncate font-medium">{project.title}</div>
          <div className="flex justify-between gap-2 text-muted-foreground">
            <T>Top discussions</T>
            {ranking.total > 0 ? (
              <span>{gt`${{ total: number(ranking.total) }} tokens`}</span>
            ) : null}
          </div>
          {ranking.total === 0 ? (
            <p className="text-muted-foreground">
              <T>No recorded turns for this provider.</T>
            </p>
          ) : null}
          <div>
            {ranking.rows.slice(0, all ? undefined : 6).map((row) => (
              <button
                type="button"
                key={row.id}
                className="flex w-full items-center gap-2 rounded-md px-1 py-1.5 text-start hover:bg-accent"
                onClick={() => {
                  close();
                  if (isMobile) setOpenMobile(false);
                  void navigate({
                    to: "/$environmentId/$threadId",
                    params: buildThreadRouteParams(scopeThreadRef(thread.environmentId, row.id)),
                  });
                }}
              >
                <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground/40" />
                <span className="me-auto truncate">{row.title}</span>
                <span className="shrink-0 text-muted-foreground">
                  {number(row.tokens)} ·{" "}
                  {row.share.toLocaleString(locale, { style: "percent", maximumFractionDigits: 1 })}
                </span>
              </button>
            ))}
          </div>
          {ranking.rows.length > 6 ? (
            <button
              type="button"
              onClick={() => setAll(!all)}
              className="text-muted-foreground hover:text-foreground"
            >
              {all ? gt`Show less` : gt`View all`}
            </button>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
