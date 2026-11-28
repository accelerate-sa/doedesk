import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import * as CheckpointCapture from "../orchestration-v2/CheckpointCaptureService.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as WorkingCopies from "./WorkingCopies.ts";

/**
 * Removes a chat's copy when the chat is deleted, and at start for one deleted while nothing
 * listened. A change the person applies after its turn ended is put into that turn's checkpoint,
 * so the diff shows it and undo takes it back.
 */
export const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const checkpointCapture = yield* CheckpointCapture.CheckpointCaptureServiceV2;
  const copies = yield* WorkingCopies.WorkingCopies;

  const start = Effect.fn("WorkingCopyCleanup.start")(function* () {
    yield* forkParked(copies.settleStopped);
    yield* forkParked(
      copies
        .sweep((threadId) =>
          projections.findThread(threadId).pipe(
            Effect.map((thread) => thread !== null && thread.deletedAt === null),
            // A chat that cannot be looked up is kept: nothing is removed on a failed read.
            Effect.orElseSucceed(() => true),
          ),
        )
        .pipe(
          Effect.tap((removed) =>
            removed.length === 0
              ? Effect.void
              : Effect.logInfo("Removed the de-identified copies of deleted chats", {
                  chats: removed.length,
                }),
          ),
        ),
    );
    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
        event.type === "thread.deleted" ? copies.discard(event.threadId) : Effect.void,
      ),
    );
    yield* forkParked(
      copies.nextCarriedLater.pipe(
        Effect.flatMap((threadId) =>
          checkpointCapture.recapture({ threadId }).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("A change applied after its turn is not in the turn's checkpoint", {
                threadId,
                cause,
              }),
            ),
          ),
        ),
        Effect.forever,
      ),
    );
  });
  return { start };
});
