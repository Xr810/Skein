import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { percentOf } from "@t3tools/client-runtime/host-storage";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  HostPressureLevel,
  HostResourcesSnapshot,
} from "@t3tools/contracts/resourceTelemetry";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useGT, plural, part } from "gt-react";
import { RefreshCwIcon } from "lucide-react";
import { type ReactNode, use, useState, useSyncExternalStore } from "react";

import { formatBytes } from "../../lib/formatBytes";
import { cn } from "../../lib/utils";
import { environmentHostPressureAtom, environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { HiddenThreadContext } from "./backgroundThread";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import type { UsageTone } from "./ThreadDetailsUsage";

const IDLE_HOST_RESOURCES_ATOM = Atom.make(
  AsyncResult.initial<HostResourcesSnapshot, never>(),
).pipe(Atom.withLabel("thread-details:machine-load:idle"));

function subscribeDocumentVisibility(onStoreChange: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  document.addEventListener("visibilitychange", onStoreChange);
  return () => document.removeEventListener("visibilitychange", onStoreChange);
}

function readDocumentVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

const readServerDocumentVisible = () => true;

function loadTone(utilization: number | null, pressure: HostPressureLevel | undefined): UsageTone {
  if (pressure === "severe" || (utilization !== null && utilization >= 0.9)) return "error";
  if (pressure === "elevated" || (utilization !== null && utilization >= 0.8)) return "warning";
  return null;
}

function MachineLoadRow({
  label,
  fill,
  tone,
  value,
  tooltip,
  action,
}: {
  readonly label: string;
  readonly fill: number | null;
  readonly tone: UsageTone;
  readonly value: string;
  readonly tooltip: ReactNode;
  readonly action?: ReactNode;
}) {
  const gt = useGT();
  return (
    <div className="grid min-w-0 grid-cols-[fit-content(45%)_auto_minmax(0,1fr)] items-center gap-x-1">
      <Tooltip>
        <TooltipTrigger
          render={
            <div
              role="img"
              tabIndex={0}
              aria-label={gt`${{ label }}: ${{ value }}`}
              className="relative col-span-full row-start-1 grid min-h-8 grid-cols-subgrid items-center overflow-hidden rounded-md bg-foreground/5 px-2 py-1 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring forced-colors:outline"
            />
          }
        >
          {fill !== null ? (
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
              style={{ width: `${fill}%` }}
            />
          ) : null}
          <span className="relative wrap-anywhere text-foreground/80">{label}</span>
          <span
            className={cn(
              "relative col-start-3 text-end font-medium text-balance wrap-anywhere tabular-nums",
              tone === "error"
                ? "text-error-foreground"
                : tone === "warning"
                  ? "text-warning-foreground"
                  : fill === null && "text-muted-foreground",
            )}
          >
            {value}
          </span>
        </TooltipTrigger>
        <TooltipPopup side="left" sideOffset={16}>
          <div className="flex flex-col gap-0.5">{tooltip}</div>
        </TooltipPopup>
      </Tooltip>
      {action ? (
        <div className="relative col-start-2 row-start-1 opacity-0 group-hover/load:opacity-100 group-focus-within/load:opacity-100 pointer-coarse:opacity-100">
          {action}
        </div>
      ) : null}
    </div>
  );
}

/** CPU and memory on the machine the thread runs on. */
export function ThreadDetailsMachineLoad({
  environmentId,
  manual = false,
}: {
  manual?: boolean;
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const hiddenThread = use(HiddenThreadContext);
  const documentVisible = useSyncExternalStore(
    subscribeDocumentVisibility,
    readDocumentVisible,
    readServerDocumentVisible,
  );
  const pollingActive = !hiddenThread && documentVisible;
  const resources = serverEnvironment.hostResources({ environmentId, input: {} });
  const refresh = useAtomRefresh(resources);
  const result = useAtomValue(
    pollingActive
      ? manual
        ? resources
        : serverEnvironment.liveHostResources({ environmentId, input: {} })
      : IDLE_HOST_RESOURCES_ATOM,
  );
  const pressure = useAtomValue(environmentHostPressureAtom, (pressures) =>
    pressures.get(environmentId),
  );
  const connected = useAtomValue(
    environmentPresentations.presentationsAtom,
    (presentations) => presentations.get(environmentId)?.connection.phase === "connected",
  );
  // A reconnecting query keeps its last sample, also briefly after it reconnects. Live gauges
  // stay hidden until a sample newer than the one held when the connection dropped arrives.
  const sample = result._tag === "Success" ? result.value : null;
  const [staleSample, setStaleSample] = useState<typeof sample>(null);
  if (!connected && sample !== null && sample !== staleSample) setStaleSample(sample);
  if (!connected) return null;
  const reload = manual ? (
    <Button variant="ghost-muted" size="icon-xs" aria-label={gt`Refresh`} onClick={refresh}>
      <RefreshCwIcon aria-hidden />
    </Button>
  ) : null;
  if (sample === null || sample === staleSample) {
    return reload && (result._tag === "Failure" || sample !== null) ? (
      <div className="flex justify-end px-2">{reload}</div>
    ) : null;
  }
  const snapshot = sample;
  const usedMemory = snapshot.totalMemoryBytes - snapshot.availableMemoryBytes;
  const cpuPercent = snapshot.cpuUtilization === null ? null : percentOf(snapshot.cpuUtilization);
  const memoryUtilization =
    snapshot.totalMemoryBytes > 0 ? usedMemory / snapshot.totalMemoryBytes : null;
  return (
    <ThreadDetailsSection
      headingId="thread-details-machine-load-heading"
      title={gt`Machine load`}
      showHeading={false}
    >
      <div className="group/load flex flex-col gap-2 px-1.5 py-1 text-xs">
        <MachineLoadRow
          label={gt({ context: "machine load row label" })`CPU`}
          action={reload}
          fill={cpuPercent}
          tone={loadTone(snapshot.cpuUtilization, pressure?.cpu)}
          value={cpuPercent === null ? gt`Unavailable` : `${cpuPercent}%`}
          tooltip={
            <span className="text-foreground">
              {pressure?.cpu === undefined || pressure.cpu === "none"
                ? gt`${plural(
                    { count: snapshot.cpuCount },
                    {
                      one: part`${{ count: snapshot.cpuCount }} CPU`,
                      other: part`${{ count: snapshot.cpuCount }} CPUs`,
                    },
                  )}`
                : gt`Some tasks are waiting for a free CPU.`}
            </span>
          }
        />
        <MachineLoadRow
          label={gt({ context: "machine load row label" })`Memory`}
          fill={memoryUtilization === null ? null : percentOf(memoryUtilization)}
          tone={loadTone(memoryUtilization, pressure?.memory)}
          value={`${formatBytes(usedMemory)} / ${formatBytes(snapshot.totalMemoryBytes)}`}
          tooltip={
            <span className="text-foreground">
              {pressure?.memory === undefined || pressure.memory === "none"
                ? gt`${{ available: formatBytes(snapshot.availableMemoryBytes) }} available`
                : gt`Agents keep waiting while the system frees up memory.`}
            </span>
          }
        />
      </div>
    </ThreadDetailsSection>
  );
}
