import { describe, expect, it } from "@effect/vitest";
import {
  EventId,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  ProviderDriverKind,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ChatPrivacyModes from "./ChatPrivacyModes.ts";
import { makeChatModes } from "./chatModes.ts";
import * as PrivacyGateway from "./PrivacyGateway.ts";

const at = DateTime.makeUnsafe(Date.parse("2026-11-28T08:00:00.000Z"));
const driver = ProviderDriverKind.make("claudeAgent");
const here = ThreadId.make("thread-here");
const restarted = ThreadId.make("thread-from-before-the-restart");
const last = ThreadId.make("thread-last");

// Only what the watcher reads of each record.
const thread = (id: ThreadId, privacyMode?: OrchestrationV2AppThread["privacyMode"]) =>
  ({ id, ...(privacyMode === undefined ? {} : { privacyMode }) }) as OrchestrationV2AppThread;
const conversation = (appThreadId: ThreadId, nativeId: string) =>
  ({
    appThreadId,
    nativeThreadRef: { driver, nativeId, strength: "strong" },
  }) as OrchestrationV2ProviderThread;
const event = (
  fields: Pick<OrchestrationV2DomainEvent, "type" | "threadId"> & { readonly payload: unknown },
  index: number,
) =>
  ({ id: EventId.make(`event-${index}`), occurredAt: at, ...fields }) as OrchestrationV2DomainEvent;
const runCreated = (threadId: ThreadId) => ({
  type: "run.created" as const,
  threadId,
  payload: { threadId } as OrchestrationV2Run,
});

describe("ChatPrivacyModes", () => {
  it.effect("follows each thread's mode and names, and reads a thread it has not met", () =>
    Effect.gen(function* () {
      const chats = makeChatModes();
      const reachedLast = yield* Deferred.make<void>();
      const dependencies = Layer.mergeAll(
        Layer.mock(Orchestrator.OrchestratorV2)({
          streamDomainEvents: Stream.concat(
            Stream.fromIterable(
              [
                {
                  type: "thread.created" as const,
                  threadId: here,
                  payload: thread(here, "unmasked"),
                },
                {
                  type: "provider-thread.updated" as const,
                  threadId: here,
                  payload: conversation(here, "session-here"),
                },
                // A chat from before a restart starts a turn: its mode and names are in the store.
                runCreated(restarted),
                // The person switches the first chat back: its next request is masked again.
                {
                  type: "thread.privacy-mode-updated" as const,
                  threadId: here,
                  payload: thread(here, "masked"),
                },
                runCreated(last),
              ].map(event),
            ),
            // Ending would empty the table: the server's stream never ends while it runs.
            Stream.never,
          ),
        }),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getThreadRecords: ((threadId: ThreadId) =>
            threadId === last
              ? Deferred.succeed(reachedLast, undefined).pipe(
                  Effect.as({ thread: thread(last), providerThreads: [] }),
                )
              : Effect.succeed({
                  thread: thread(restarted, "redacted"),
                  providerThreads: [conversation(restarted, "session-restarted")],
                })) as never,
        }),
        Layer.mock(PrivacyGateway.PrivacyGateway)({ chatModes: Effect.succeed(chats) }),
      );
      yield* Effect.gen(function* () {
        const watcher = yield* ChatPrivacyModes.make;
        yield* watcher.start();
        // Events are taken one at a time, so everything before the last one is done.
        yield* Deferred.await(reachedLast);
        expect(chats.modeOf(["session-here"])).toBe("masked");
        expect(chats.modeOf(["session-restarted"])).toBe("redacted");
        expect(chats.modeOf(["session-of-a-chat-nobody-told-us-about"])).toBeUndefined();
      }).pipe(Effect.provide(dependencies), Effect.scoped);
    }),
  );
});
