import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useProject, useThreadWorkspace } from "~/state/entities";
import { useSettingsProjectGroups } from "../settings/useSettingsProjectGroups";
import { ProjectPlanning } from "./ProjectPlanning";

export function ProjectPreferences({ threadRef }: { threadRef: ScopedThreadRef }) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="border-t pt-2 text-xs"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium">
        <T>Models and agent roles</T>
      </summary>
      {open ? (
        <div className="mt-3 space-y-3">
          <ProjectModelDefault threadRef={threadRef} />
          <p className="text-muted-foreground">
            <T>Role and model preferences apply to task plan drafts on this device.</T>
          </p>
          <ProjectPlanning threadRef={threadRef} preferencesOnly />
        </div>
      ) : null}
    </details>
  );
}

function ProjectModelDefault({ threadRef }: { threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const { environmentId } = threadRef;
  const workspace = useThreadWorkspace(threadRef);
  const project = useProject(workspace ? { environmentId, projectId: workspace.projectId } : null);
  const settings = useEnvironmentSettings(environmentId);
  const groups = useSettingsProjectGroups();
  if (!project) return null;
  const group = groups.find((g) =>
    g.memberProjects.some(
      (member) => member.environmentId === environmentId && member.id === project.id,
    ),
  );
  const member = group?.memberProjects.find(
    (candidate) => candidate.environmentId === environmentId && candidate.id === project.id,
  );
  const model = resolveProjectSettings(settings, project.id, project).settings
    .defaultModelSelection;
  return (
    <div className="flex items-center justify-between gap-2">
      <div className="min-w-0">
        <p className="text-muted-foreground">
          <T>Default model for new threads</T>
        </p>
        <p className="font-medium wrap-anywhere">
          {model ? model.instanceId + " · " + model.model : gt`Automatic`}
        </p>
      </div>
      {group && member ? (
        <Link
          className="shrink-0 text-info hover:underline"
          to="/settings/projects"
          search={{
            project: group.projectKey,
            machine: environmentId,
            checkout: member.physicalProjectKey,
          }}
          hash="project-defaults"
        >
          <T>Project settings</T>
        </Link>
      ) : null}
    </div>
  );
}
