import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { createEnvironmentProjectAtoms } from "@t3tools/client-runtime/state/projects";
import { createProjectEnvironmentAtoms } from "@t3tools/client-runtime/state/projects";
import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import {
  buildProjectGroups,
  memberIconFallbacks,
  sameProjects,
  type ProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import { WS_METHODS } from "@t3tools/contracts/rpc";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { environmentShell, environmentSnapshotAtom, expectsPrimaryEnvironment } from "./shell";
import { parseScopedProjectKey } from "@t3tools/client-runtime/environment";
import { AVAILABLE_CONNECTION_STATE } from "@t3tools/client-runtime/connection";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { primaryEnvironmentIdAtom } from "./primaryEnvironment";
import { serverEnvironment } from "./server";
import { startMainChat } from "./mainChat";
import type { AtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Stream from "effect/Stream";
import * as Predicate from "effect/Predicate";
import { findExistingAddProject } from "@t3tools/client-runtime/operations/projects";

export const environmentProjects = createEnvironmentProjectAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  snapshotAtom: environmentSnapshotAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
});

// Share one lookup across sidebar rows, thread chips and headers without rebuilding it on thread updates.
export const projectIconFallbacksByKeyAtom = Atom.family((settings: ProjectGroupingSettings) =>
  Atom.make((get): ReadonlyMap<string, ReadonlyArray<EnvironmentProject>> => {
    const groups = buildProjectGroups({
      projects: get(environmentProjects.projectsAtom),
      settings,
      preferredEnvironmentId: get(primaryEnvironmentIdAtom),
      groupScratchProjects: true,
    });
    const previous = Option.getOrNull(
      get.self<ReadonlyMap<string, ReadonlyArray<EnvironmentProject>>>(),
    );
    const byKey = new Map<string, ReadonlyArray<EnvironmentProject>>();
    let unchanged = previous !== null;
    for (const group of groups) {
      if (group.members.length < 2) continue;
      const members = group.members.map(({ project }) => project);
      for (const member of members) {
        const key = `${member.environmentId}:${member.id}`;
        const next = memberIconFallbacks(members, group.representative, member);
        const prior = previous?.get(key);
        const fallbacks = prior !== undefined && sameProjects(prior, next) ? prior : next;
        if (fallbacks !== prior) unchanged = false;
        byKey.set(key, fallbacks);
      }
    }
    return previous !== null && unchanged && byKey.size === previous.size ? previous : byKey;
  }).pipe(Atom.withLabel("web-project-icon-fallbacks")),
);

const EMPTY_ICON_FALLBACKS = [] as const;
const EMPTY_ICON_FALLBACKS_BY_KEY_ATOM = Atom.make<
  ReadonlyMap<string, ReadonlyArray<EnvironmentProject>>
>(new Map()).pipe(Atom.withLabel("web-project-icon-fallbacks:empty"));

export function useProjectIconFallbacks(
  project: EnvironmentProject | null,
  settings: ProjectGroupingSettings,
) {
  const key = project ? `${project.environmentId}:${project.id}` : null;
  const matches = useAtomValue(
    key === null ? EMPTY_ICON_FALLBACKS_BY_KEY_ATOM : projectIconFallbacksByKeyAtom(settings),
    (byKey) => (key === null ? undefined : byKey.get(key)),
  );
  return matches ?? EMPTY_ICON_FALLBACKS;
}

function withMainChat<W extends { readonly environmentId: EnvironmentId }, A, E>(
  command: AtomCommand<W, A, E>,
  projectId: (result: A, target: W) => ProjectId | null,
): AtomCommand<W, A, E> {
  return {
    ...command,
    run: (registry, target) => {
      const existing = registry.get(environmentProjects.projectRefsAtom);
      return command.run(registry, target).pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            const id = projectId(result, target);
            if (
              id !== null &&
              !existing.some(
                (ref) => ref.environmentId === target.environmentId && ref.projectId === id,
              )
            )
              void startMainChat(registry, { environmentId: target.environmentId, projectId: id });
          }),
        ),
      );
    },
  };
}

const commands = createProjectEnvironmentAtoms(connectionAtomRuntime, {
  projectAtom: environmentProjects.projectAtom,
});
const createWithMainChat = withMainChat(commands.create, (project, target) =>
  project.id === target.input.projectId ? project.id : null,
);

// A second window may reach the server before the first window's project reaches its shell.
const openFolder: typeof commands.create = {
  ...createWithMainChat,
  run: (registry, target) =>
    createWithMainChat.run(registry, target).pipe(
      Effect.catchIf(
        (error) =>
          Predicate.isTagged(error, "ProjectMutationError") &&
          "cause" in error &&
          error.cause instanceof Error &&
          error.cause.name === "ProjectConflictError",
        (error) =>
          AtomRegistry.toStream(registry, environmentProjects.projectsAtom).pipe(
            Stream.map((projects) =>
              findExistingAddProject({
                projects: projects.filter((p) => !p.archivedAt && !p.isScratch),
                environmentId: target.environmentId,
                path: target.input.workspaceRoot,
              }),
            ),
            Stream.filter(Predicate.isNotNull),
            Stream.runHead,
            Effect.timeoutOption("3 seconds"),
            Effect.map(Option.flatten),
            Effect.flatMap(
              Option.match({
                onSome: (project) => Effect.succeed({ ...project, deletedAt: null }),
                onNone: () => Effect.fail(error),
              }),
            ),
          ),
      ),
    ),
};
export const projectEnvironment = {
  ...commands,
  create: openFolder,
  createFromThread: withMainChat(commands.createFromThread, (project) => project.projectId),
  createNew: withMainChat(commands.createNew, (project) => project.projectId),
};
export const projectContentSearch = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:projects:search-contents",
  tag: WS_METHODS.projectsSearchContents,
  staleTimeMs: 5_000,
  idleTtlMs: 60_000,
});

export const defaultProjectFallbackReadyAtom = Atom.family((projectKey: string | null) =>
  Atom.make((get) => {
    const remembered = projectKey === null ? null : parseScopedProjectKey(projectKey);
    if (!remembered) return true;
    const catalog = get(environmentCatalog.catalogValueAtom);
    if (!catalog.isReady) return false;
    if (
      expectsPrimaryEnvironment() &&
      !Array.from(catalog.entries.values()).some(
        (entry) => entry.target._tag === "PrimaryConnectionTarget",
      )
    )
      return false;
    const entry = catalog.entries.get(remembered.environmentId);
    if (!entry?.enabled || entry.unsupportedReason !== undefined) return true;
    if (get(environmentShell.statusAtom(remembered.environmentId)) === "live") return true;
    const connection = AsyncResult.getOrElse(
      get(environmentCatalog.stateAtom(remembered.environmentId)),
      () => AVAILABLE_CONNECTION_STATE,
    );
    return (
      connection.phase === "offline" ||
      connection.phase === "blocked" ||
      (connection.phase === "backoff" && connection.attempt > 2)
    );
  }).pipe(Atom.withLabel(`web-default-project-fallback-ready:${projectKey}`)),
);
