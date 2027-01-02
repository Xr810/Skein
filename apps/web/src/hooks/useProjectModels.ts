import { useAtomValue } from "@effect/atom-react";
import { projectModelCatalog, type ProjectModel } from "@t3tools/client-runtime/project-models";
import { resolveProvidersForCwd } from "@t3tools/client-runtime/providerSkills";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isManagedDriverAllowed } from "@t3tools/contracts/managedPolicy";

import { getAppModelOptionsForInstance } from "../modelSelection";
import { isProviderInstancePickerReady, providerInstanceEntriesFor } from "../providerInstances";
import {
  useProject,
  useQuietThreadShells,
  useQuietThreadShellSelector,
  useThreadWorkspace,
} from "../state/entities";
import { useEnvironmentConnectedWithConfig } from "../state/environments";
import { serverEnvironment } from "../state/server";
import { useEnvironmentScope } from "../state/session";
import { useNowMinute } from "./useNowMinute";
import { useEnvironmentSettings } from "./useSettings";

export {
  recommendProjectModel,
  summarizeProjectFeedback,
  type ProjectBenchmark,
  type ProjectFeedback,
  type ProjectModel,
  type ProjectModelReason,
} from "@t3tools/client-runtime/project-models";

export function useProjectModels(
  threadRef: ScopedThreadRef,
  fallbackProject?: ProjectId,
): readonly ProjectModel[] {
  const { environmentId } = threadRef;
  const workspace = useThreadWorkspace(threadRef);
  const mode = useQuietThreadShellSelector(threadRef, (shell) => shell?.runtimeMode);
  const projectId = workspace?.projectId ?? fallbackProject;
  const project = useProject(projectId ? { environmentId, projectId } : null);
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const connected = useEnvironmentConnectedWithConfig(environmentId);
  const authorized = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const settings = useEnvironmentSettings(environmentId);
  const threads = useQuietThreadShells();
  const minute = useNowMinute();
  if (!connected || !authorized || !config || !project) return [];
  const scoped = resolveProvidersForCwd(
    config.providers,
    workspace?.worktreePath ?? project.workspaceRoot,
  );
  const entries = providerInstanceEntriesFor(scoped, settings, project.id)
    .filter(
      (entry) =>
        entry.installed &&
        (!mode ||
          !entry.snapshot.supportedRuntimeModes?.length ||
          entry.snapshot.supportedRuntimeModes.includes(mode)) &&
        isProviderInstancePickerReady(entry) &&
        entry.snapshot.auth.status !== "unauthenticated" &&
        isManagedDriverAllowed(config.managedPolicy, entry.driverKind),
    )
    .map((entry) => ({
      snapshot: entry.snapshot,
      displayName: entry.displayName,
      options: getAppModelOptionsForInstance(settings, entry).filter(
        (option) =>
          !option.isUnavailable &&
          !entry.snapshot.subProviders?.some(
            (sub) => sub.name === option.subProvider && sub.unavailableReason,
          ),
      ),
    }));
  return projectModelCatalog(
    environmentId,
    entries,
    config.usageLimitSources ?? [],
    threads,
    Date.parse(minute + ":00Z"),
  );
}
