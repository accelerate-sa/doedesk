import { assert, it } from "@effect/vitest";
import {
  type ChatPrivacyMode,
  CommandId,
  MessageId,
  type OrchestrationV2Actor,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";

const instanceId = ProviderInstanceId.make("codex");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed to create a thread"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "thread-privacy-mode" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);

const create = (input: {
  readonly id: string;
  readonly createdBy: OrchestrationV2Actor;
  readonly asks?: ChatPrivacyMode;
  readonly askedFrom?: ThreadId;
}) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make(input.id);
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${input.id}`),
      threadId,
      projectId: ProjectId.make("project:thread-privacy-mode"),
      title: input.id,
      modelSelection: { instanceId, model: "gpt-5" },
      runtimeMode: "approval-required",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: input.createdBy,
      creationSource: input.createdBy === "user" ? "web" : "mcp",
      ...(input.asks === undefined ? {} : { privacyMode: input.asks }),
      ...(input.askedFrom === undefined
        ? {}
        : {
            initialMessage: {
              messageId: MessageId.make(`message:${input.id}`),
              text: "Carry on.",
              attachments: [],
              senderThreadId: input.askedFrom,
            },
          }),
    });
    return { threadId, mode: (yield* projections.getThread(threadId)).privacyMode };
  });

it.layer(layerTest)("a chat's privacy mode", (it) => {
  it.effect("is the person's to choose, and an agent's chat is never less protected", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;

      const unmasked = yield* create({
        id: "person-unmasked",
        createdBy: "user",
        asks: "unmasked",
      });
      assert.equal(unmasked.mode, "unmasked");
      const masked = yield* create({ id: "person-masked", createdBy: "user" });
      assert.equal(masked.mode, undefined);

      // An agent cannot ask for a mode: with no thread behind it the chat is masked, as a
      // scheduled task's is, and behind a masked chat it stays masked whatever it asks.
      const alone = yield* create({ id: "agent-alone", createdBy: "agent", asks: "unmasked" });
      assert.equal(alone.mode, undefined);
      const scheduled = yield* create({ id: "scheduled", createdBy: "system", asks: "unmasked" });
      assert.equal(scheduled.mode, undefined);
      const fromMasked = yield* create({
        id: "agent-from-masked",
        createdBy: "agent",
        asks: "unmasked",
        askedFrom: masked.threadId,
      });
      assert.equal(fromMasked.mode, undefined);
      // It takes its parent's mode and nothing lower: a redacted parent gives a redacted chat.
      const fromUnmasked = yield* create({
        id: "agent-from-unmasked",
        createdBy: "agent",
        askedFrom: unmasked.threadId,
      });
      assert.equal(fromUnmasked.mode, "unmasked");

      // Every mode can be left: the person switches the chat, and switches it back.
      for (const privacyMode of ["redacted", "masked"] as const) {
        yield* orchestrator.dispatch({
          type: "thread.privacy-mode.set",
          commandId: CommandId.make(`set:${privacyMode}`),
          threadId: unmasked.threadId,
          privacyMode,
        });
        assert.equal(
          (yield* projections.getThreadShell(unmasked.threadId))?.privacyMode,
          privacyMode,
        );
      }
      const redactedParent = yield* create({
        id: "person-redacted",
        createdBy: "user",
        asks: "redacted",
      });
      const fromRedacted = yield* create({
        id: "agent-from-redacted",
        createdBy: "agent",
        asks: "unmasked",
        askedFrom: redactedParent.threadId,
      });
      assert.equal(fromRedacted.mode, "redacted");
    }),
  );
});
