import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { forkParked } from "../serverActivation.ts";
import * as WorkingCopies from "./WorkingCopies.ts";

/**
 * Removes a chat's de-identified copy when the chat is deleted, alone or with its project. The
 * copy holds stand-ins and the chat's state holds what the person added; neither outlives it.
 */
export const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const copies = yield* WorkingCopies.WorkingCopies;

  const start = Effect.fn("WorkingCopyCleanup.start")(function* () {
    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
        event.type === "thread.deleted" ? copies.discard(event.threadId) : Effect.void,
      ),
    );
  });
  return { start };
});
