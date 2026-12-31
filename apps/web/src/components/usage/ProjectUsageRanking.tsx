import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { projectUsageRanking } from "@t3tools/client-runtime/state/project-usage";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { useProject, useQuietThreadShell, useQuietThreadShells } from "../../state/entities";
import { useProjectUsageLedger } from "../../state/projectUsage";
import { buildThreadRouteParams } from "../../threadRoutes";

export function ProjectUsageRanking({ threadRef }: { threadRef: ScopedThreadRef | null }) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const navigate = useNavigate();
  const thread = useQuietThreadShell(threadRef);
  const project = useProject(
    thread ? scopeProjectRef(thread.environmentId, thread.projectId) : null,
  );
  const threads = useQuietThreadShells();
  const ledger = useProjectUsageLedger();
  const [all, setAll] = useState(false);
  if (!thread || !project || project.isScratch) return null;

  const ranking = projectUsageRanking(ledger, thread, threads);
  const number = (n: number) => n.toLocaleString(locale);
  return (
    <section className="mt-6 space-y-2 border-t pt-4 text-xs tabular-nums">
      <div className="truncate font-medium">{project.title}</div>
      <div className="flex justify-between gap-2 text-muted-foreground">
        <span>
          <T>Top discussions</T> · Claude + Codex
        </span>
        {ranking.total > 0 ? <span>{gt`${{ total: number(ranking.total) }} tokens`}</span> : null}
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
  );
}
