import { describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  type ChatPrivacyMode,
  EnvironmentId,
  PreviewTabId,
  ProviderInstanceId,
  ThreadId,
  type PreviewAutomationRequest,
} from "@t3tools/contracts";
import {
  BROWSER_NOTES,
  type Detector,
  DetectorUnavailableError,
  makeBrowserDeidentifier,
  patternDetector,
  Pseudonymizer,
  Vault,
} from "@t3tools/privacy-gateway";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../../config.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as PrivacyGateway from "../../../privacy/PrivacyGateway.ts";
import * as ProviderInstanceRegistry from "../../../provider/ProviderInstanceRegistry.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as PreviewAutomationBroker from "../../PreviewAutomationBroker.ts";
import { layerSnapshot, layerStandard } from "./handlers.ts";
import { PreviewSnapshotToolkit, PreviewStandardToolkit } from "./tools.ts";

const tabId = PreviewTabId.make("tab-1");
const PAGE = "http://localhost:7780/admin/customer/index/";
const EMAIL = "emma.lopez@example.com";
const STAND_IN = /DOE_EMAIL_[A-Z2-9]{5}/;

const status = { available: true, visible: false, tabId, url: PAGE, title: EMAIL, loading: false };
const snapshot = {
  url: `${PAGE}?email=${EMAIL}`,
  title: "Customers",
  loading: false,
  visibleText: `Customers\n${EMAIL}`,
  accessibilityTree: `- link "${EMAIL}" [ref=t3-1-e4] [box=0,0,10,10]`,
  consoleEntries: [],
  networkEntries: [],
  actionTimeline: [],
  screenshot: { mimeType: "image/png" as const, data: "AAAA", width: 10, height: 10 },
};

/**
 * One chat of the given mode, with a browser host that answers each operation from `answers`.
 * The detector is the app's own local one, so an email is found and nothing leaves the test.
 */
const chat = <A, E, R>(
  mode: ChatPrivacyMode,
  body: (requests: ReadonlyArray<PreviewAutomationRequest>) => Effect.Effect<A, E, R>,
  options: {
    readonly failing?: boolean;
    readonly answers?: Partial<Record<string, unknown>>;
    readonly failure?: { readonly _tag: string; readonly message: string };
  } = {},
) => {
  const detector: Detector =
    options.failing === true
      ? {
          detect: () =>
            Promise.reject(new DetectorUnavailableError("The detection service is unreachable.")),
        }
      : patternDetector;
  const tools = makeBrowserDeidentifier({
    pseudonymizer: new Pseudonymizer(new Vault(), detector),
  });
  const requests: Array<PreviewAutomationRequest> = [];
  return Effect.gen(function* () {
    const scope = yield* McpInvocationContext.McpInvocationContext;
    const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
    const connected = yield* Deferred.make<void>();
    const events = yield* broker.connect({
      clientId: "server-browser",
      environmentId: scope.environmentId,
    });
    yield* Stream.runForEach(events, (event) => {
      if (event.type === "connected") return Deferred.succeed(connected, undefined);
      requests.push(event.request);
      const { operation } = event.request;
      const failed = options.failure !== undefined && operation !== "status";
      return broker.respond({
        clientId: "server-browser",
        connectionId: event.connectionId,
        requestId: event.request.requestId,
        ok: !failed,
        ...(failed
          ? { error: options.failure }
          : {
              result:
                options.answers?.[operation] ??
                (operation === "snapshot" ? snapshot : operation === "status" ? status : {}),
            }),
      });
    }).pipe(Effect.forkScoped);
    yield* Deferred.await(connected);
    return yield* body(requests);
  }).pipe(
    Effect.provideService(McpInvocationContext.McpInvocationContext, {
      environmentId: EnvironmentId.make("environment-1"),
      requestNamespace: "provider-session-1",
      thread: {
        threadId: ThreadId.make("thread-1"),
        providerSessionId: "provider-session-1",
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
      client: undefined,
      capabilities: new Set(["preview"] as const),
      issuedAt: 1,
    }),
    Effect.provide(
      Layer.mergeAll(
        McpToolAccess.HandlersLayer.layer(layerStandard),
        McpToolAccess.HandlersLayer.layer(layerSnapshot),
        PreviewAutomationBroker.layer,
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadShell: (threadId) =>
            Effect.succeed({ ...liveThreadShell(threadId), privacyMode: mode }),
        }),
        Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
          getInstance: () => Effect.undefined,
        }),
        Layer.mock(PrivacyGateway.PrivacyGateway)({
          // What the controller answers with privacy on: nothing for an unmasked chat.
          browserFor: (_provider, chatMode) =>
            Effect.succeed(
              chatMode === "unmasked" || chatMode === undefined
                ? undefined
                : { mode: chatMode, tools },
            ),
        }),
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-preview-privacy-" }),
      ).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
    ),
    Effect.scoped,
  );
};

const call = Effect.fn("test.call")(function* (
  name: keyof typeof PreviewStandardToolkit.tools,
  input: unknown,
) {
  const toolkit = yield* PreviewStandardToolkit;
  const results = yield* toolkit
    .handle(name, input as never)
    .pipe(Stream.unwrap, Stream.runCollect, Effect.result);
  return results._tag === "Success"
    ? { ok: true as const, result: results.success.at(-1)?.result as Record<string, unknown> }
    : { ok: false as const, failure: results.failure as { readonly message: string } };
});

const takeSnapshot = Effect.fn("test.snapshot")(function* (input: unknown = {}) {
  const toolkit = yield* PreviewSnapshotToolkit;
  const results = yield* toolkit
    .handle("preview_snapshot", input as never)
    .pipe(Stream.unwrap, Stream.runCollect);
  return results.at(-1)?.result as typeof snapshot & { privacy?: string };
});

const sentTo = (requests: ReadonlyArray<PreviewAutomationRequest>, operation: string) =>
  requests.find((request) => request.operation === operation)?.input;

describe("preview tools in a masked chat", () => {
  it.effect("de-identifies what the agent reads and puts the value back in what it types", () =>
    chat("masked", (requests) =>
      Effect.gen(function* () {
        const page = yield* takeSnapshot();
        expect(JSON.stringify(page)).not.toContain(EMAIL);
        expect(page.accessibilityTree).toMatch(STAND_IN);
        expect(page.accessibilityTree).toContain("[ref=t3-1-e4] [box=0,0,10,10]");
        expect(page.privacy).toBe(BROWSER_NOTES.masked);
        // Pixels nobody asked for are not handed over, and none are without a reader.
        expect(page.screenshot).toEqual({ width: 10, height: 10 });

        const standIn = STAND_IN.exec(page.accessibilityTree)?.[0] ?? "";
        const typed = yield* call("preview_act", {
          action: "type",
          locator: "aria-ref=t3-1-e4",
          text: standIn,
        });
        expect(typed.ok).toBe(true);
        expect(sentTo(requests, "type")).toEqual({ locator: "aria-ref=t3-1-e4", text: EMAIL });

        // The status the tool reads back holds the same value: it comes back as its stand-in.
        const shown = yield* call("preview_status", {});
        expect(shown.result?.title).toBe(standIn);
      }),
    ),
  );

  it.effect("withholds a screenshot it cannot check, with the rest of the snapshot", () =>
    chat("masked", () =>
      Effect.gen(function* () {
        const page = yield* takeSnapshot({ includeImage: true });
        expect(page.screenshot).toEqual({ width: 10, height: 10 });
        expect(page.privacy).toContain("The screenshot was withheld");
        expect(page.visibleText).toMatch(STAND_IN);
      }),
    ),
  );

  it.effect("checks what a script returned, keys included, and a failure's own words", () =>
    chat(
      "masked",
      () =>
        Effect.gen(function* () {
          const evaluated = yield* call("preview_evaluate", { expression: "rows()" });
          expect(JSON.stringify(evaluated.result)).not.toContain(EMAIL);
          expect(JSON.stringify(evaluated.result)).toMatch(STAND_IN);
        }),
      { answers: { evaluate: { id: EMAIL, [EMAIL]: "owner" } } },
    ),
  );

  it.effect("de-identifies the browser's own message when an action fails", () =>
    chat(
      "masked",
      () =>
        Effect.gen(function* () {
          const clicked = yield* call("preview_act", { action: "click", locator: "text=Save" });
          expect(clicked.ok).toBe(false);
          if (clicked.ok) return;
          expect(clicked.failure.message).toContain("locator resolved to");
          expect(clicked.failure.message).not.toContain(EMAIL);
          expect(clicked.failure.message).toMatch(STAND_IN);
        }),
      {
        failure: {
          _tag: "PreviewAutomationExecutionError",
          message: `locator resolved to <a>${EMAIL}</a>`,
        },
      },
    ),
  );

  it.effect("refuses a recording, which cannot be checked", () =>
    chat("masked", (requests) =>
      Effect.gen(function* () {
        const started = yield* call("preview_recording_start", {});
        expect(started.ok).toBe(false);
        if (!started.ok) expect(started.failure.message).toBe(BROWSER_NOTES.recording);
        expect(requests).toEqual([]);
      }),
    ),
  );

  it.effect("gives a note in place of a result that cannot be checked", () =>
    chat(
      "masked",
      () =>
        Effect.gen(function* () {
          const shown = yield* call("preview_status", {});
          expect(shown.ok).toBe(false);
          if (shown.ok) return;
          expect(shown.failure.message).toContain("DoeDesk withheld this browser result");
          expect(shown.failure.message).not.toContain(EMAIL);

          const clicked = yield* call("preview_act", { action: "click", locator: "text=Save" });
          expect(clicked.ok).toBe(false);
          if (!clicked.ok)
            expect(clicked.failure.message).toContain("The click itself was carried out");
        }),
      { failing: true, answers: { click: { note: `Saved ${EMAIL} Lopez` } } },
    ),
  );
});

describe("preview tools in a redacted chat", () => {
  it.effect("removes values, keeps refs, and types nothing it was never shown", () =>
    chat("redacted", (requests) =>
      Effect.gen(function* () {
        const page = yield* takeSnapshot();
        expect(JSON.stringify(page)).not.toContain(EMAIL);
        expect(JSON.stringify(page)).not.toMatch(STAND_IN);
        expect(page.accessibilityTree).toBe('- link "[REDACTED]" [ref=t3-1-e4] [box=0,0,10,10]');
        expect(page.privacy).toBe(BROWSER_NOTES.redacted);

        const typed = yield* call("preview_act", {
          action: "type",
          locator: "aria-ref=t3-1-e4",
          text: "[REDACTED]",
        });
        expect(typed.ok).toBe(false);
        if (!typed.ok) expect(typed.failure.message).toBe(BROWSER_NOTES.redactedInput);
        expect(sentTo(requests, "type")).toBeUndefined();

        const clicked = yield* call("preview_act", {
          action: "click",
          locator: "aria-ref=t3-1-e4",
        });
        expect(clicked.ok).toBe(true);
        expect(sentTo(requests, "click")).toEqual({ locator: "aria-ref=t3-1-e4" });
      }),
    ),
  );
});

describe("preview tools in an unmasked chat", () => {
  it.effect("answer as written", () =>
    chat(
      "unmasked",
      (requests) =>
        Effect.gen(function* () {
          const page = yield* takeSnapshot();
          expect(page.accessibilityTree).toBe(snapshot.accessibilityTree);
          expect(page.url).toBe(snapshot.url);
          expect(page.privacy).toBeUndefined();

          const typed = yield* call("preview_act", {
            action: "type",
            text: "[REDACTED] DOE_EMAIL_AAAAA",
          });
          expect(typed.ok).toBe(true);
          expect(sentTo(requests, "type")).toEqual({ text: "[REDACTED] DOE_EMAIL_AAAAA" });
          const started = yield* call("preview_recording_start", {});
          expect(started.ok).toBe(true);
        }),
      { answers: { recordingStart: { tabId, recording: true, startedAt: null } } },
    ),
  );
});
