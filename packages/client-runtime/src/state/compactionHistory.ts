import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadHistoryPage } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { RemoteEnvironmentAuthorization } from "../authorization/service.ts";
import { EnvironmentSupervisor } from "../connection/supervisor.ts";
import { ManagedRelayDpopSigner } from "../relay/managedRelay.ts";
import type { ThreadStructureTurnItem, ThreadStructureVisibleTurnItem } from "./models.ts";
import { fetchEnvironmentThreadHistoryPage } from "./threadHistoryHttp.ts";

type Compaction = Extract<ThreadStructureTurnItem, { type: "compaction" }>;

export function completedCompactions(rows: ReadonlyArray<ThreadStructureVisibleTurnItem>) {
  return rows.flatMap(({ item }) =>
    item.type === "compaction" && item.status === "completed" ? [item] : [],
  );
}

export function mergeCompactions(older: readonly Compaction[], visible: readonly Compaction[]) {
  const items = new Map(older.map((item) => [item.id, item]));
  for (const item of visible) items.set(item.id, item);
  const time = (item: Compaction) => DateTime.toEpochMillis(item.completedAt ?? item.updatedAt);
  return [...items.values()].sort((a, b) => time(b) - time(a) || b.ordinal - a.ordinal);
}

class CompactionHistoryError extends Schema.TaggedError<CompactionHistoryError>()(
  "CompactionHistoryError",
  { message: Schema.String },
) {}

export const readCompactionPages = Effect.fn("CompactionHistory.pages")(function* <E, R>(
  start: string,
  read: (cursor: string) => Effect.Effect<OrchestrationV2ThreadHistoryPage, E, R>,
) {
  const seen = new Set<string>();
  const items: Compaction[] = [];
  let cursor: string | null = start;
  while (cursor !== null && !seen.has(cursor)) {
    seen.add(cursor);
    const page: OrchestrationV2ThreadHistoryPage = yield* read(cursor);
    if (page.detached) break;
    items.push(...completedCompactions(page.items));
    if (!page.hasMoreHistory) return mergeCompactions(items, []);
    cursor = page.nextCursor;
  }
  return yield* new CompactionHistoryError({ message: "Incomplete compaction history" });
});

export const readCompactionHistory = Effect.fn("CompactionHistory.read")(function* (input: {
  readonly threadId: ThreadId;
  readonly cursor: string;
}) {
  const supervisor = yield* EnvironmentSupervisor;
  const signer = yield* Effect.serviceOption(ManagedRelayDpopSigner);
  const remoteAuthorization = yield* Effect.serviceOption(RemoteEnvironmentAuthorization);
  return yield* readCompactionPages(input.cursor, (cursor) =>
    Effect.gen(function* () {
      const prepared = yield* SubscriptionRef.get(supervisor.prepared);
      if (Option.isNone(prepared))
        return yield* new CompactionHistoryError({ message: "Environment unavailable" });
      return yield* fetchEnvironmentThreadHistoryPage({
        threadId: input.threadId,
        cursor,
        prepared: prepared.value,
        signer,
        remoteAuthorization,
      });
    }),
  );
});
