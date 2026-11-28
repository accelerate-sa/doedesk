import type { OrchestrationV2DomainEvent, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as PrivacyGateway from "./PrivacyGateway.ts";

/** The thread whose mode or names an event may have changed, where it tells either. */
const threadOf = (event: OrchestrationV2DomainEvent): ThreadId | undefined =>
  event.type === "provider-thread.updated" || event.type === "run.created"
    ? event.threadId
    : undefined;

/**
 * Keeps the gateway's table of chats in step with the threads: a thread's mode when it is created
 * or changed, and its provider conversations as they are named. A thread first met after a
 * restart is read from the store. If this stops, the table is emptied, so every chat is masked.
 */
export const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const privacy = yield* PrivacyGateway.PrivacyGateway;
  const chats = yield* privacy.chatModes;

  const load = Effect.fn("ChatPrivacyModes.load")(function* (threadId: ThreadId) {
    const records = yield* projections.getThreadRecords(threadId, ["providerThreads"]);
    chats.name(
      threadId,
      records.providerThreads.flatMap((thread) =>
        thread.nativeThreadRef?.nativeId == null ? [] : [thread.nativeThreadRef.nativeId],
      ),
    );
    chats.setMode(threadId, records.thread.privacyMode ?? "masked");
  });

  const note = Effect.fn("ChatPrivacyModes.note")(function* (event: OrchestrationV2DomainEvent) {
    if (event.type === "thread.created" || event.type === "thread.privacy-mode-updated") {
      chats.setMode(event.payload.id, event.payload.privacyMode ?? "masked");
      return;
    }
    const threadId = threadOf(event);
    if (threadId === undefined) return;
    if (!chats.knows(threadId)) {
      yield* load(threadId);
      return;
    }
    if (event.type === "provider-thread.updated") {
      const nativeId = event.payload.nativeThreadRef?.nativeId;
      if (nativeId != null) chats.name(threadId, [nativeId]);
    }
  });

  const start = Effect.fn("ChatPrivacyModes.start")(function* () {
    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
        note(event).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("chat privacy mode not read", { threadId: event.threadId, cause }),
          ),
        ),
      ).pipe(Effect.ensuring(Effect.sync(() => chats.clear()))),
    );
  });
  return { start };
});
