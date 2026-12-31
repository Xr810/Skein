import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { projectUsageRanking } from "@t3tools/client-runtime/state/project-usage";
import { collectLimitPools, displayLimitWindows } from "@t3tools/shared/usageLimits";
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
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { collapsedUsagePeriod } from "../chat/ThreadDetailsUsage.logic";
import { providerClients } from "../settings/providerDriverMeta";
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

function UsageDetails({ close, onOpenUsage }: { close: () => void; onOpenUsage: () => void }) {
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
  const accounts = pools.flatMap((pool) => pool.accounts);
  const ranking =
    thread && project && !project.isScratch ? projectUsageRanking(ledger, thread, threads) : null;
  const [all, setAll] = useState(false);
  const number = (n: number) => n.toLocaleString(locale);
  return (
    <div className="space-y-3 text-xs tabular-nums">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium">{gt`Account limits`}</span>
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
      {accounts.map((account) => {
        const { driver } = account;
        const name = driver === "cursor" ? "Grok" : (providerClients.get(driver)?.label ?? driver);
        const windows =
          driver === "cursor"
            ? collectLimitPools([account], now)
                .flatMap(displayLimitWindows)
                .flatMap((entry) => entry.members.map((member) => member.window))
            : account.limits.windows;
        const detail = [
          account.plan,
          account.displayName ||
            account.email ||
            account.sourceLabel ||
            account.environments.map((e) => e.label).join(", "),
        ]
          .filter(Boolean)
          .join(" · ");
        return (
          <section key={account.key} className="space-y-2 border-t pt-2.5">
            <div className="flex items-center gap-1.5">
              <ProviderInstanceIcon driverKind={driver} displayName={name} iconClassName="size-4" />
              <span className="shrink-0 font-medium">{name}</span>
              <span className="ms-auto truncate text-muted-foreground">{detail}</span>
            </div>
            {windows.map((window) => {
              const period = windows.length === 1 ? collapsedUsagePeriod(driver, window) : null;
              const caption =
                period === "monthly"
                  ? gt`Monthly`
                  : period === "weekly"
                    ? gt`Weekly`
                    : period === "session"
                      ? gt`Session`
                      : window.label;
              const warning = window.usedPercent >= 80;
              return (
                <div key={window.id} className="space-y-1.5">
                  <div className="flex items-center gap-2">
                    <span className="me-auto truncate font-medium">{caption}</span>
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
        );
      })}
      {ranking && project && thread ? (
        <section className="space-y-2 border-t pt-3">
          <div className="truncate font-medium">{project.title}</div>
          <div className="flex justify-between gap-2 text-muted-foreground">
            <span>
              <T>Top discussions</T> · Claude + Codex
            </span>
            {ranking.total > 0 ? (
              <span>{gt`${{ total: number(ranking.total) }} tokens`}</span>
            ) : null}
          </div>
          {ranking.total === 0 ? (
            <p className="text-muted-foreground">
              <T>No activity yet.</T>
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
