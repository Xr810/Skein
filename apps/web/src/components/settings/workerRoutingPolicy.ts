import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import * as Schema from "effect/Schema";
import { getLocalStorageItem, useLocalStorage } from "~/hooks/useLocalStorage";
import { readPrimaryEnvironmentId } from "~/state/environments";
const schema = Schema.Struct({
  mode: Schema.Literals(["off", "suggest", "auto"]),
  strategy: Schema.Literals(["auto", "quality", "economy", "speed"]),
  taskTypes: Schema.Array(Schema.String),
});
export type Policy = typeof schema.Type;
export const defaults: Policy = {
  mode: "off",
  strategy: "auto",
  taskTypes: ["code", "ui", "review", "research", "test", "plan", "other"],
};
const policiesSchema = Schema.Record(Schema.String, schema);
export function usePolicies() {
  return useLocalStorage("skein:routing:v1", {}, policiesSchema);
}
export function identity(p: EnvironmentProject) {
  return { environment: p.environmentId, project: p.id, cwd: p.workspaceRoot };
}

export function routingEnabled(project: EnvironmentProject | null) {
  if (!project || project.environmentId !== readPrimaryEnvironmentId()) return false;
  try {
    const policy = getLocalStorageItem("skein:routing:v1", policiesSchema)?.[
      JSON.stringify(identity(project))
    ];
    return !!policy && policy.mode !== "off";
  } catch {
    return false;
  }
}
