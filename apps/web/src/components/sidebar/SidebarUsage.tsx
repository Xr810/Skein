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
  const activeDriver = thread
    ? presentations
        .get(thread.environmentId)
        ?.serverConfig?.providers.find((p) => p.instanceId === thread.providerInstanceId)?.driver
    : undefined;
  const [selection, setSelection] = useState<UsageDriver | null>(null);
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
                    {(window.usedPercent / 100).toLocaleString(locale, {
                      style: "percent",
                      maximumFractionDigits: 1,
                    })}
                  </span>
                </div>
                <div className="h-1 overflow-hidden rounded-full bg-muted">
                  <div
                    className={warning ? "h-full bg-warning" : "h-full bg-info"}
                    style={{ width: window.usedPercent + "%" }}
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
          <p className="text-muted-foreground">
            <T>
              Partial history. Only complete turn reports loaded in this window since the last
              refresh are counted.
            </T>
          </p>
        </section>
      ) : null}
    </div>
  );
}
