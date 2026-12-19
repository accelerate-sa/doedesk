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
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { setSealedProjectCheck } from "../privacy/agentWorkspaces.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";

const instanceId = ProviderInstanceId.make("codex");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed to create a thread"),
} as ProviderAdapter.ProviderAdapter["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "thread-privacy-mode" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
).pipe(Layer.provideMerge(Digest.layerWebCrypto));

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

  it.effect("is never Unmasked in a folder with sealed files, until the last one is unsealed", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const before = yield* create({
        id: "unmasked-before-seal",
        createdBy: "user",
        asks: "unmasked",
      });
      let sealed = true;
      setSealedProjectCheck((project) => sealed && project === "project:thread-privacy-mode");

      // A new chat starts masked whatever the person used last, and so does an agent's chat
      // asked for by a chat that was Unmasked before the file was sealed.
      const fresh = yield* create({ id: "sealed-new", createdBy: "user", asks: "unmasked" });
      assert.equal(fresh.mode, undefined);
      const child = yield* create({
        id: "sealed-agent-child",
        createdBy: "agent",
        askedFrom: before.threadId,
      });
      assert.equal(child.mode, undefined);
      const redacted = yield* create({
        id: "sealed-redacted",
        createdBy: "user",
        asks: "redacted",
      });
      assert.equal(redacted.mode, "redacted");

      const setMode = (id: string, privacyMode: ChatPrivacyMode) =>
        orchestrator
          .dispatch({
            type: "thread.privacy-mode.set",
            commandId: CommandId.make(`set:${id}`),
            threadId: fresh.threadId,
            privacyMode,
          })
          .pipe(Effect.exit);
      const refused = yield* setMode("sealed-unmasked", "unmasked");
      assert.isTrue(Exit.isFailure(refused));
      assert.include(
        String(Exit.isFailure(refused) ? refused.cause : ""),
        "OrchestratorUnmaskedSealedError",
      );
      assert.equal((yield* projections.getThreadShell(fresh.threadId))?.privacyMode, undefined);
      // The chat that was Unmasked before can be switched to a mode that is allowed.
      yield* orchestrator.dispatch({
        type: "thread.privacy-mode.set",
        commandId: CommandId.make("set:before-masked"),
        threadId: before.threadId,
        privacyMode: "masked",
      });
      assert.equal((yield* projections.getThreadShell(before.threadId))?.privacyMode, "masked");

      // The last sealed file is unsealed: Unmasked is offered there again.
      sealed = false;
      assert.isTrue(Exit.isSuccess(yield* setMode("unsealed-unmasked", "unmasked")));
      assert.equal((yield* projections.getThreadShell(fresh.threadId))?.privacyMode, "unmasked");
    }).pipe(Effect.ensuring(Effect.sync(() => setSealedProjectCheck(() => false)))),
  );
});
