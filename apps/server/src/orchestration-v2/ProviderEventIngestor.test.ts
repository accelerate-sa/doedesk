import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  NodeId,
  TurnItemId,
  type OrchestrationV2TurnItem,
  PlanId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  RunId,
  ThreadId,
  type OrchestrationV2PlanArtifact,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { sealedFoldersBeforeTurn, setSealedFolderChecks } from "../privacy/agentWorkspaces.ts";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";

const threadId = ThreadId.make("thread:ingest-plan");
const instanceId = ProviderInstanceId.make("acp");
const originRunId = RunId.make("run:ingest-plan:origin");
const laterRunId = RunId.make("run:ingest-plan:later");

const plan: OrchestrationV2PlanArtifact = {
  id: PlanId.make("plan:ingest-plan"),
  threadId,
  runId: originRunId,
  nodeId: NodeId.make("node:ingest-plan"),
  status: "active",
  kind: "todo_list",
  steps: [{ id: "1", text: "Count to three", status: "running" }],
};

const layer = (() => {
  const database = SqlitePersistence.layerMemory;
  const stores = Layer.merge(
    EventStore.layer,
    ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layer)),
  ).pipe(Layer.provide(database));
  const git = GitVcsDriver.layer.pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "ingest-plan-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  return ProviderEventIngestor.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        stores,
        EventSink.layer.pipe(Layer.provide(Layer.mergeAll(stores, database))),
        IdAllocator.layer,
        ThreadCommandExecutor.layer,
        ProviderInstanceRegistry.layerEmpty,
      ).pipe(Layer.provideMerge(git)),
    ),
  );
})();

const reportedBy = (runId: RunId) =>
  Effect.gen(function* () {
    const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
    const [event] = yield* ingestor.normalize({
      providerSessionId: ProviderSessionId.make("provider-session:ingest-plan"),
      providerInstanceId: instanceId,
      threadId,
      runId,
      event: { type: "plan.updated", driver: ProviderDriverKind.make("acp"), plan },
    });
    assert(event?.type === "plan.updated" && event.payload.kind === "todo_list");
    assert.equal(event.payload.runId, originRunId);
    return event.payload.reportedByRunId;
  });

const createThread = Effect.gen(function* () {
  const now = yield* DateTime.now;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const eventSink = yield* EventSink.EventSinkV2;
  yield* eventSink.write({
    events: [
      {
        id: yield* idAllocator.allocate.event({ threadId }),
        type: "thread.created",
        threadId,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: threadId,
          projectId: ProjectId.make("project:ingest-plan"),
          title: "Plan",
          providerInstanceId: instanceId,
          modelSelection: { instanceId, model: "test" },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          branchPullRequest: null,
          activeOrderKey: null,
          activeProviderThreadId: null,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
      },
    ],
  });
});

describe("ProviderEventIngestor plan updates", () => {
  it.effect("records the run that reported each todo list update", () =>
    Effect.gen(function* () {
      yield* createThread;
      assert.equal(yield* reportedBy(laterRunId), laterRunId);
      assert.equal(yield* reportedBy(originRunId), originRunId);
    }).pipe(Effect.provide(layer)),
  );
});

it.effect("sweeps the project's sealed folders when a command or a file change ends", () =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const CODEX_DRIVER = ProviderDriverKind.make("acp");
    const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    yield* createThread;
    const runId = RunId.make("run:provider-event-sealed-sweep");
    const providerSessionId = yield* idAllocator.allocate.providerSession({
      providerInstanceId: instanceId,
      threadId: threadId,
    });
    const swept: Array<string> = [];
    setSealedFolderChecks({
      beforeTurn: () => Promise.resolve({ ok: true, sealed: 0 }),
      sweepSoon: (project) => swept.push(project),
    });
    // The turn start is where a thread's project becomes known to the sweep.
    yield* Effect.promise(() => sealedFoldersBeforeTurn(threadId, "project-sealed"));
    const command = {
      id: TurnItemId.make("turn-item:provider-event-sealed-sweep"),
      threadId: threadId,
      runId,
      nodeId: NodeId.make("node:provider-event-sealed-sweep"),
      providerThreadId: idAllocator.derive.providerThread({
        driver: CODEX_DRIVER,
        nativeThreadId: "native-thread-sealed-sweep",
      }),
      providerTurnId: idAllocator.derive.providerTurn({
        driver: CODEX_DRIVER,
        nativeTurnId: "native-turn-sealed-sweep",
      }),
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "running",
      title: "Copy the export",
      startedAt: now,
      completedAt: null,
      updatedAt: now,
      type: "command_execution",
      input: "cp export.csv contracts/",
    } satisfies OrchestrationV2TurnItem;
    const ingest = (turnItem: OrchestrationV2TurnItem) =>
      ingestor.ingestNormalized({
        providerSessionId,
        providerInstanceId: instanceId,
        threadId: threadId,
        runId,
        event: { type: "turn_item.updated", driver: CODEX_DRIVER, turnItem },
      });

    yield* ingest(command);
    // Still running: what it writes is not whole yet.
    assert.deepEqual(swept, []);
    yield* ingest({ ...command, status: "completed", completedAt: now });
    assert.deepEqual(swept, ["project-sealed"]);
    // Reading and thinking write nothing.
    yield* ingest({
      ...command,
      id: TurnItemId.make("turn-item:provider-event-sealed-search"),
      status: "completed",
      completedAt: now,
      type: "file_search",
      pattern: "contracts",
    } as OrchestrationV2TurnItem);
    assert.deepEqual(swept, ["project-sealed"]);
  }).pipe(
    Effect.provide(layer),
    Effect.ensuring(
      Effect.sync(() =>
        setSealedFolderChecks({
          beforeTurn: () => Promise.resolve({ ok: true, sealed: 0 }),
          sweepSoon: () => undefined,
        }),
      ),
    ),
  ),
);
