import { useEffect } from "react";
import { create } from "zustand";
import type { EnvironmentThreadOutline } from "@t3tools/client-runtime/state/models";
import { recordProjectUsage, type UsageLedger } from "@t3tools/client-runtime/state/project-usage";

export const useProjectUsageLedger = create<UsageLedger>(() => new Map());

export function useRecordProjectUsage(outline: EnvironmentThreadOutline | null) {
  const environmentId = outline?.environmentId;
  const thread = outline?.projection.thread;
  const providerThreads = outline?.projection.providerThreads;
  const providerTurns = outline?.projection.providerTurns;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep completed counters after the open thread's detail subscription ends.
  useEffect(() => {
    if (!environmentId || !thread || !providerThreads || !providerTurns) return;
    useProjectUsageLedger.setState(
      (ledger) =>
        recordProjectUsage(ledger, environmentId, { thread, providerThreads, providerTurns }),
      true,
    );
  }, [environmentId, thread, providerThreads, providerTurns]);
}
