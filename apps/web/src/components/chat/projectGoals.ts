import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Schema from "effect/Schema";
import { readLocalStorageValue, writeLocalStorageValue } from "~/hooks/useLocalStorage";

export function projectGoalsKey(ref: ScopedThreadRef, cwd: string) {
  return `skein.projectMemory.v1.${JSON.stringify([ref.environmentId, ref.threadId, cwd])}.goals`;
}

export function saveProjectGoals(ref: ScopedThreadRef, cwd: string, goals: string) {
  const key = projectGoalsKey(ref, cwd);
  writeLocalStorageValue(key, goals, "", Schema.String);
  return readLocalStorageValue(key, "", Schema.String) === goals;
}
