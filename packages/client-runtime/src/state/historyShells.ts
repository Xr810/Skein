import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { ORCHESTRATION_V2_WS_METHODS as methods } from "@t3tools/contracts/orchestrationV2";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { isAuthorizationFailure, request, subscribe } from "../rpc/client.ts";
import { sessionDeniesScope } from "./session.ts";

export const historyAccessDenied = (cause: Cause.Cause<unknown>) =>
  isAuthorizationFailure(cause) ||
  sessionDeniesScope(AsyncResult.failure(cause), AuthOrchestrationReadScope);

export function recoverHistoryRead<A, E, R>(read: Effect.Effect<A, E, R>) {
  return read.pipe(
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterruptsOnly(cause) && !historyAccessDenied(cause),
      () => Effect.succeed(null),
    ),
  );
}

export const readHistoryShells = () =>
  Effect.all(
    {
      active: recoverHistoryRead(
        subscribe(methods.subscribeShell, { compactShell: true, compactIds: true }).pipe(
          Stream.filter((item) => item.kind === "snapshot"),
          Stream.runHead,
          Effect.map((item) => Option.getOrNull(item)?.snapshot ?? null),
          Effect.timeout("30 seconds"),
        ),
      ),
      archived: recoverHistoryRead(
        request(methods.getArchivedShellSnapshot, { compactShell: true, compactIds: true }).pipe(
          Effect.timeout("30 seconds"),
        ),
      ),
    },
    { concurrency: 2 },
  );
