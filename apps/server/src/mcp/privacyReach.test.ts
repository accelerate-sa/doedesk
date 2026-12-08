import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  type ChatPrivacyMode,
  ChatImageAttachment,
  EnvironmentId,
  type OrchestrationV2ThreadShell,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import type { WorkingCopy } from "@t3tools/provider-core/server/workingCopy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer } from "effect/ai";

import * as AssetSigner from "../assets/AssetSigner.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ProviderAdapters from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadSearch from "../orchestration-v2/ThreadSearch.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as PeerLinkRequests from "../peer/PeerLinkRequests.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as ThreadHandoff from "../peer/handoff/ThreadHandoff.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as WorkingCopies from "../privacy/WorkingCopies.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import { idleThreadProjection, liveThreadShell } from "./McpToolAccess.testkit.ts";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";

const shellOf = (id: string, privacyMode?: ChatPrivacyMode) =>
  liveThreadShell(ThreadId.make(id), privacyMode === undefined ? {} : { privacyMode });

const shells: ReadonlyArray<OrchestrationV2ThreadShell> = [
  shellOf("caller-masked", "masked"),
  shellOf("caller-redacted", "redacted"),
  shellOf("caller-unmasked", "unmasked"),
  shellOf("caller-unset"),
  shellOf("target-unmasked", "unmasked"),
  shellOf("target-masked", "masked"),
  shellOf("target-redacted", "redacted"),
];
const shellById = new Map(shells.map((shell) => [shell.id, shell]));

const threadCaller = (id: string): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment:privacy-reach"),
  requestNamespace: `provider:${id}`,
  thread: {
    threadId: ThreadId.make(id),
    providerSessionId: `provider:${id}`,
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(["orchestration", "issues", "pull-requests"]),
  issuedAt: 0,
});
const outsideClient: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("environment:privacy-reach"),
  requestNamespace: "client:privacy-reach",
  thread: undefined,
  client: { sessionId: "privacy-reach", label: "Claude Code", access: "full-access" },
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
};

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "privacy-reach", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "privacy-reach", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const attachment = ChatImageAttachment.make({
  type: "image",
  id: "owned-image",
  name: "original.png",
  mimeType: "image/png",
  sizeBytes: 12,
});

/** Every send reaches the store and stops there, so a test sees whether the privacy check let it through. */
const sentTo: Array<ThreadId> = [];
const dispatched: Array<string> = [];
const delegatedRemotely: Array<string> = [];

const layerThreads = Layer.mock(ThreadManagement.ThreadManagementService)({
  getThreadShell: (id) => Effect.succeed(shellById.get(id) ?? null),
  getThreadRecords: (id) => Effect.succeed(idleThreadProjection(shellById.get(id)!)),
  getProjectThreadRecords: ({ threadId }) =>
    Effect.succeed({
      ...idleThreadProjection(shellById.get(threadId)!),
      messages: [{ attachments: [attachment] }],
    } as never),
  listActiveShellIndex: () => Effect.succeed([]),
  getRunCount: () => Effect.succeed(0),
  getMessagesById: () => Effect.succeed(new Map()),
  getTimelinePage: () =>
    Effect.succeed({ items: [], totalItems: 0, hasMore: false, hasEarlier: false }),
  listProjectThreads: () => Effect.succeed(shells),
  getShellSnapshot: (options) =>
    Effect.succeed({
      threads: (options?.threadIds ?? []).flatMap((id: ThreadId) => shellById.get(id) ?? []),
    } as never),
  sendToThread: (input) =>
    Effect.sync(() => sentTo.push(input.threadId)).pipe(
      Effect.andThen(
        Effect.fail(
          new ThreadManagement.ThreadManagementWorktreeRestoreError({
            threadId: input.threadId,
            cause: new Error("Stopped by the test."),
          }),
        ),
      ),
    ),
  dispatch: (command) =>
    Effect.sync(() => dispatched.push(command.type)).pipe(
      Effect.as({ sequence: 1, storedEvents: [] }),
    ),
});

const searchedIds = shells.map((shell) => shell.id);
const layerSearch = Layer.mock(ThreadSearch.ThreadSearch)({
  searchThreads: () =>
    Effect.succeed({
      matches: searchedIds.map((threadId) => ({
        threadId,
        projectId: ProjectId.make("project:mcp-test"),
        title: `Notes in ${threadId}`,
        source: "title" as const,
        snippet: "",
        messageCreatedAt: null,
      })),
    }),
});

const layerOrchestratorToolkit = McpHttpServer.layerOrchestratorToolkit.pipe(
  Layer.provide(Layer.mock(ThreadLaunchService.ThreadLaunchService)({})),
  Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
);

const layerTools = (copies?: Partial<WorkingCopies.WorkingCopies["Service"]>) =>
  Layer.mergeAll(
    layerOrchestratorToolkit,
    McpHttpServer.layerThreadToolkit,
    McpHttpServer.layerAttachmentToolkit,
  ).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(layerThreads),
    Layer.provide(layerSearch),
    Layer.provide(ServerSettings.layerTest()),
    Layer.provide(
      Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
    ),
    Layer.provide(Layer.mock(ProviderAdapters.ProviderAdapterRegistryV2)({})),
    Layer.provide(
      Layer.mock(ScheduledTaskService.ScheduledTaskService)({
        list: () => Effect.succeed({ tasks: [] }),
      }),
    ),
    Layer.provide(Layer.mock(ProjectService.ProjectService)({})),
    Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})),
    Layer.provide(Layer.mock(PeerForwarding.PeerForwarding)({})),
    Layer.provide(Layer.mock(PeerLinkRequests.PeerLinkRequests)({})),
    Layer.provide(Layer.mock(PeerLinks.PeerLinks)({})),
    Layer.provide(
      Layer.mock(ThreadHandoff.ThreadHandoff)({
        propose: () => Effect.die("A private chat must not ask to move to another machine."),
      }),
    ),
    Layer.provide(
      Layer.mock(RemoteDelegation.RemoteDelegation)({
        delegate: (scope) =>
          Effect.sync(() => delegatedRemotely.push(scope.thread.threadId)).pipe(
            Effect.andThen(
              Effect.die("A private chat's task must not reach a linked environment."),
            ),
          ),
      }),
    ),
    Layer.provide(AssetSigner.layer.pipe(Layer.provideMerge(ServerSecretStore.layer))),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-privacy-reach-" })),
    Layer.provide(
      DocumentText.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
    Layer.provide(NodeCrypto.layer),
    Layer.provide(
      copies === undefined
        ? Layer.empty
        : Layer.succeed(
            WorkingCopies.WorkingCopies,
            WorkingCopies.WorkingCopies.of(copies as WorkingCopies.WorkingCopies["Service"]),
          ),
    ),
  );

const call = (
  scope: McpInvocationContext.McpInvocationScope,
  name: string,
  args: Record<string, unknown>,
) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) => server.callTool({ name, arguments: args })),
    Effect.map((result) => {
      const text = result.content[0];
      const failure =
        result.isError === true && text?.type === "text"
          ? (JSON.parse(text.text) as { readonly code?: string })
          : undefined;
      return { code: failure?.code ?? "ok", structured: result.structuredContent };
    }),
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    Effect.provideService(McpSchema.McpServerClient, mcpClient),
  );

// Each tool that names a thread, with the arguments that point it at `target`.
const targeted: ReadonlyArray<readonly [string, (target: string) => Record<string, unknown>]> = [
  ["t3_thread_read", (target) => ({ threadId: target })],
  ["t3_thread_wait", (target) => ({ threadId: target, timeoutMs: 1 })],
  ["t3_thread_send", (target) => ({ threadId: target, message: "Hello." })],
  ["t3_thread_interrupt", (target) => ({ threadId: target })],
  ["t3_thread_organize", (target) => ({ threadId: target, action: "pin" })],
  ["t3_thread_configure", (target) => ({ threadId: target })],
  ["t3_queue", (target) => ({ threadId: target, action: "list" })],
  ["t3_pending_request", (target) => ({ threadId: target, action: "list" })],
  ["t3_thread_transfer", (target) => ({ threadId: target, action: "status" })],
  ["t3_thread_transfer", (target) => ({ threadId: target, action: "fork" })],
  [
    "t3_thread_send_attachments",
    (target) => ({ threadId: target, message: "See the file.", attachments: [attachment] }),
  ],
];

const refusals: ReadonlyArray<readonly [string, string]> = [
  ["caller-masked", "target-unmasked"],
  ["caller-unset", "target-unmasked"],
  ["caller-redacted", "target-unmasked"],
  ["caller-redacted", "target-masked"],
];

it.effect.each(
  targeted.flatMap(([tool, args]) =>
    refusals.map(([caller, target]) => [tool, caller, target, args] as const),
  ),
)("%s from %s refuses %s", ([tool, caller, target, args]) =>
  Effect.gen(function* () {
    sentTo.length = 0;
    dispatched.length = 0;
    const { code } = yield* call(threadCaller(caller), tool, args(target));
    expect(code).toBe("capability_denied");
    expect(sentTo).toEqual([]);
    expect(dispatched).toEqual([]);
  }).pipe(Effect.provide(layerTools())),
);

const allowed: ReadonlyArray<readonly [McpInvocationContext.McpInvocationScope, string]> = [
  [threadCaller("caller-masked"), "target-masked"],
  [threadCaller("caller-masked"), "target-redacted"],
  [threadCaller("caller-unset"), "target-masked"],
  [threadCaller("caller-redacted"), "target-redacted"],
  [threadCaller("caller-unmasked"), "target-unmasked"],
  [threadCaller("caller-unmasked"), "target-masked"],
  [threadCaller("caller-unmasked"), "target-redacted"],
  [outsideClient, "target-unmasked"],
];

it.effect.each(
  ["t3_thread_read", "t3_thread_send", "t3_thread_organize", "t3_thread_send_attachments"].flatMap(
    (tool) => allowed.map(([scope, target]) => [tool, scope, target] as const),
  ),
)("%s from %o reaches %s as before", ([tool, scope, target]) =>
  Effect.gen(function* () {
    sentTo.length = 0;
    dispatched.length = 0;
    const args = targeted.find(([name]) => name === tool)![1](target);
    const { code } = yield* call(scope, tool, args);
    expect(code).not.toBe("capability_denied");
    if (tool === "t3_thread_send" || tool === "t3_thread_send_attachments") {
      expect(sentTo).toEqual([target]);
    }
    if (tool === "t3_thread_organize") expect(dispatched).toEqual(["thread.pin"]);
  }).pipe(Effect.provide(layerTools())),
);

it.effect("merging a Masked chat back into an Unmasked one is refused", () =>
  Effect.gen(function* () {
    dispatched.length = 0;
    const { code } = yield* call(threadCaller("caller-masked"), "t3_thread_transfer", {
      action: "merge_back",
      targetThreadId: "target-unmasked",
    });
    expect(code).toBe("capability_denied");
    expect(dispatched).toEqual([]);
  }).pipe(Effect.provide(layerTools())),
);

const listed = (structured: unknown) =>
  (structured as { readonly threads: ReadonlyArray<{ readonly threadId: string }> }).threads
    .map((thread) => thread.threadId)
    .toSorted();
const matched = (structured: unknown) =>
  (structured as { readonly matches: ReadonlyArray<{ readonly threadId: string }> }).matches
    .map((match) => match.threadId)
    .toSorted();

it.effect.each([
  [
    "caller-masked",
    ["caller-masked", "caller-redacted", "caller-unset", "target-masked", "target-redacted"],
  ],
  ["caller-redacted", ["caller-redacted", "target-redacted"]],
  ["caller-unmasked", searchedIds.toSorted()],
] as const)("list and search from %s show only threads it may reach", ([caller, expected]) =>
  Effect.gen(function* () {
    const list = yield* call(threadCaller(caller), "t3_thread_list", {});
    expect(list.code).toBe("ok");
    expect(listed(list.structured)).toEqual(expected);
    const search = yield* call(threadCaller(caller), "t3_thread_search", { query: "notes" });
    expect(search.code).toBe("ok");
    expect(matched(search.structured)).toEqual(expected);
  }).pipe(Effect.provide(layerTools())),
);

it.effect("an outside client still lists and searches every thread", () =>
  Effect.gen(function* () {
    const list = yield* call(outsideClient, "t3_thread_list", {
      projectId: "project:mcp-test",
      allProjects: true,
    });
    expect(listed(list.structured)).toEqual(searchedIds.toSorted());
    const search = yield* call(outsideClient, "t3_thread_search", { query: "notes" });
    expect(matched(search.structured)).toEqual(searchedIds.toSorted());
  }).pipe(Effect.provide(layerTools())),
);

it.effect("a chat working in a copy is held to the copy's mode, whatever its record says", () =>
  Effect.gen(function* () {
    const { code } = yield* call(threadCaller("caller-unmasked"), "t3_thread_read", {
      threadId: "target-unmasked",
    });
    expect(code).toBe("capability_denied");
    const intoCopy = yield* call(threadCaller("caller-masked"), "t3_thread_read", {
      threadId: "target-masked",
    });
    expect(intoCopy.code).toBe("ok");
  }).pipe(
    Effect.provide(
      layerTools({
        forTool: (_threadId, value) => value,
        maskDeep: (_threadId, value) => Effect.succeed(value),
        ofThread: (threadId): WorkingCopy | undefined =>
          threadId === "caller-unmasked"
            ? { work: "/copy/work", temp: "/copy/temp", real: "/real", mode: "masked", threadId }
            : undefined,
      }),
    ),
  ),
);

it.effect("a private chat's task never goes to a linked environment", () =>
  Effect.gen(function* () {
    delegatedRemotely.length = 0;
    for (const caller of ["caller-masked", "caller-redacted", "caller-unset"]) {
      const { code } = yield* call(threadCaller(caller), "delegate_task", {
        task: "Review the change.",
        target: { environmentId: "environment:linked-box" },
      });
      expect(code).toBe("capability_denied");
    }
    expect(delegatedRemotely).toEqual([]);
  }).pipe(Effect.provide(layerTools())),
);

it.effect("a Redacted chat cannot start an empty thread, which would start masked", () =>
  Effect.gen(function* () {
    const { code } = yield* call(threadCaller("caller-redacted"), "create_threads", {
      threads: [{ title: "Empty" }],
    });
    expect(code).toBe("invalid_request");
  }).pipe(Effect.provide(layerTools())),
);

it.effect("a private chat never asks to move to another machine", () =>
  Effect.gen(function* () {
    for (const caller of ["caller-masked", "caller-redacted", "caller-unset"]) {
      const { code } = yield* call(threadCaller(caller), "t3_thread_handoff", {});
      expect(code).toBe("capability_denied");
    }
  }).pipe(Effect.provide(layerTools())),
);

const scheduleDependencies = Layer.mergeAll(
  NodeCrypto.layer,
  NodeServices.layer,
  Sqlite.layerMemory,
  ServerSettings.layerTest(),
  ManagedPolicy.layerTest(),
  Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
    namedProjectsRoot: "/projects",
    isScratchProject: () => Effect.succeed(false),
  }),
  Layer.mock(ProjectService.ProjectService)({
    getById: (projectId) =>
      Effect.succeedSome({
        id: projectId,
        title: "Privacy reach",
        workspaceRoot: "/repo",
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-10-18T00:00:00.000Z",
        updatedAt: "2026-10-18T00:00:00.000Z",
        deletedAt: null,
      }),
  }),
  Layer.mock(ProviderRegistry.ProviderRegistry)({}),
  Layer.mock(ProviderAdapters.ProviderAdapterRegistryV2)({}),
  layerThreads,
  Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
  Layer.mock(GitVcsDriver.GitVcsDriver)({}),
  Layer.mock(SecretRequests.SecretRequests)({}),
  Layer.mock(RemoteDelegation.RemoteDelegation)({}),
  Layer.mock(Scheduler.Scheduler)({ register: () => Effect.void }),
);
const layerSchedules = OrchestratorMcpService.layer.pipe(
  Layer.provideMerge(ScheduledTaskService.layer),
  Layer.provideMerge(scheduleDependencies),
);

const scheduleIn = (threadId: string | null) =>
  ScheduledTaskService.ScheduledTaskService.pipe(
    Effect.flatMap((schedules) =>
      schedules.upsert({
        title: `Runs in ${threadId ?? "a new thread"}`,
        prompt: "Review",
        projectId: ProjectId.make("project:mcp-test"),
        threadId: threadId === null ? null : ThreadId.make(threadId),
        threadMode: threadId === null ? "new_thread" : "continue",
        schedule: { type: "interval", everyMs: 60_000 },
        enabled: true,
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
        runtimeMode: "full-access",
        interactionMode: "default",
      }),
    ),
    Effect.map(({ task }) => task),
  );

it.effect(
  "scheduled tasks that run in a less private chat stay out of a private chat's reach",
  () =>
    Effect.gen(function* () {
      const intoUnmasked = yield* scheduleIn("target-unmasked");
      const intoMasked = yield* scheduleIn("target-masked");
      const intoNew = yield* scheduleIn(null);
      const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
      const titles = (scope: McpInvocationContext.McpInvocationScope) =>
        mcp
          .listScheduledTasks(scope, {})
          .pipe(Effect.map(({ tasks }) => tasks.map((task) => task.title).toSorted()));

      expect(yield* titles(threadCaller("caller-masked"))).toEqual(
        [intoMasked.title, intoNew.title].toSorted(),
      );
      expect(yield* titles(threadCaller("caller-redacted"))).toEqual([]);
      expect(yield* titles(threadCaller("caller-unmasked"))).toEqual(
        [intoUnmasked.title, intoMasked.title, intoNew.title].toSorted(),
      );

      const edit = yield* mcp
        .updateScheduledTask(threadCaller("caller-masked"), {
          scheduledTaskId: intoUnmasked.id,
          prompt: "Steer the Unmasked chat.",
        })
        .pipe(Effect.flip);
      expect(edit.code).toBe("task_not_found");
      const removal = yield* mcp
        .deleteScheduledTask(threadCaller("caller-masked"), { scheduledTaskId: intoUnmasked.id })
        .pipe(Effect.flip);
      expect(removal.code).toBe("task_not_found");

      const unbound = yield* mcp
        .scheduleTask(threadCaller("caller-redacted"), {
          prompt: "Later.",
          schedule: { type: "interval", everyMs: 60_000 },
          bindToCurrentThread: false,
        })
        .pipe(Effect.flip);
      expect(unbound.code).toBe("invalid_request");
    }).pipe(Effect.provide(layerSchedules)),
);
