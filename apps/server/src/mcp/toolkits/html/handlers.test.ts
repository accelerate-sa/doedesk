import { expect, it } from "@effect/vitest";
import {
  type ChatPrivacyMode,
  EnvironmentId,
  ProviderInstanceId,
  type RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";
import type { WorkingCopy } from "@t3tools/provider-core/server/workingCopy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";

import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as WorkingCopies from "../../../privacy/WorkingCopies.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as HtmlHandlers from "./handlers.ts";
import { HtmlPreviewToolkit, HtmlRenderToolkit } from "./tools.ts";

const threadId = ThreadId.make("thread:html");
const scope: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("environment:html"),
  requestNamespace: "provider:html",
  thread: {
    threadId,
    providerSessionId: "provider:html",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
};
const copy: WorkingCopy = {
  work: "/copies/thread-html/work",
  temp: "/copies/thread-html/temp",
  real: "/Users/person/Clients",
  mode: "masked",
  threadId,
};

type Rendered = HtmlRender.HtmlRenderSource & HtmlRender.HtmlRenderImageScope;

const run = (input: {
  readonly privacyMode?: ChatPrivacyMode;
  readonly runtimeMode?: RuntimeMode;
  readonly copy?: WorkingCopy;
  readonly page: { readonly html: string } | { readonly path: string };
}) =>
  Effect.gen(function* () {
    const rendered: Array<Rendered> = [];
    const htmlRender = HtmlRender.HtmlRender.of({
      prepare: () => Effect.die("unused"),
      publish: (request) =>
        Effect.sync(() => rendered.push(request)).pipe(
          Effect.as({ attachmentId: "page-html", title: request.title, height: request.height }),
        ),
      preview: (request) =>
        Effect.sync(() => rendered.push(request)).pipe(
          Effect.as({
            png: "",
            width: 600,
            contentHeight: 100,
            capturedHeight: 100,
            consoleMessages: [],
          }),
        ),
    });
    const services = Layer.mergeAll(
      McpToolAccess.HandlersLayer.layer(HtmlHandlers.layerRender),
      McpToolAccess.HandlersLayer.layer(HtmlHandlers.layerPreview),
    ).pipe(
      Layer.provideMerge(Layer.succeed(HtmlRender.HtmlRender, htmlRender)),
      Layer.provideMerge(
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: (id) =>
            Effect.succeed(
              liveThreadShell(id, {
                runtimeMode: input.runtimeMode ?? "full-access",
                ...(input.privacyMode === undefined ? {} : { privacyMode: input.privacyMode }),
              }),
            ),
        }),
      ),
      Layer.provideMerge(
        input.copy === undefined
          ? Layer.empty
          : Layer.succeed(
              WorkingCopies.WorkingCopies,
              WorkingCopies.WorkingCopies.of({
                ofThread: (id: string) => (id === threadId ? input.copy : undefined),
              } as unknown as WorkingCopies.WorkingCopies["Service"]),
            ),
      ),
    );
    const outcomes = yield* Effect.gen(function* () {
      const renderTools = yield* HtmlRenderToolkit;
      const previewTools = yield* HtmlPreviewToolkit;
      const render = yield* renderTools
        .handle("html_render", { ...input.page, title: "Page", height: 300 })
        .pipe(Stream.unwrap, Stream.run(Sink.last()), Effect.flatMap(Effect.fromOption));
      const preview = yield* previewTools.handle("html_preview", input.page).pipe(
        Stream.unwrap,
        Stream.run(Sink.last()),
        Effect.flatMap(Effect.fromOption),
        Effect.as("ok"),
        Effect.catch((error) => Effect.succeed("code" in error ? String(error.code) : error._tag)),
      );
      return {
        render: render.isFailure ? (render.result as { readonly code: string }).code : "ok",
        preview,
      };
    }).pipe(
      Effect.provide(services),
      Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    );
    return { ...outcomes, rendered };
  });

it.effect.each([
  ["a chat in a Masked copy", { privacyMode: "masked", copy }],
  ["a Masked chat with no copy", { privacyMode: "masked" }],
  ["a chat with no mode", {}],
  ["a Redacted chat", { privacyMode: "redacted", copy: { ...copy, mode: "redacted" } }],
  ["an Unmasked chat still working in a copy", { privacyMode: "unmasked", copy }],
] as const)("%s cannot have the server read a page outside its copy by path", ([, chat]) =>
  Effect.gen(function* () {
    const outcome = yield* run({ ...chat, page: { path: "/Users/person/Clients/notes.html" } });
    expect(outcome).toEqual({
      render: "capability_denied",
      preview: "capability_denied",
      rendered: [],
    });
  }),
);

it.effect.each([
  [
    "a Masked chat reads a page inside its working folder by path",
    { privacyMode: "masked", copy },
    `${copy.work}/report.html`,
  ],
  [
    "a Masked approval-required chat reads a page inside its copy temp folder by path",
    { privacyMode: "masked", runtimeMode: "approval-required", copy },
    `${copy.temp}/draft.html`,
  ],
  [
    "a Redacted chat reads a page inside its working folder by path",
    { privacyMode: "redacted", copy: { ...copy, mode: "redacted" } },
    `${copy.work}/sub/page.html`,
  ],
] as const)("%s", ([, chat, pagePath]) =>
  Effect.gen(function* () {
    const outcome = yield* run({ ...chat, page: { path: pagePath } });
    expect(outcome.render).toBe("ok");
    expect(outcome.preview).toBe("ok");
    expect(outcome.rendered).toEqual([
      expect.objectContaining({ path: pagePath, imagesWithin: [copy.work, copy.temp] }),
      expect.objectContaining({ path: pagePath, imagesWithin: [copy.work, copy.temp] }),
    ]);
  }),
);

it.effect("a Masked chat cannot escape its copy with .. in path", () =>
  Effect.gen(function* () {
    const outcome = yield* run({
      privacyMode: "masked",
      copy,
      page: { path: `${copy.work}/../../other/secret.html` },
    });
    expect(outcome).toEqual({
      render: "capability_denied",
      preview: "capability_denied",
      rendered: [],
    });
  }),
);

it.effect("an Unmasked full-access chat reads a page by path, with images from anywhere", () =>
  Effect.gen(function* () {
    const page = { path: "/Users/person/report.html" };
    const outcome = yield* run({ privacyMode: "unmasked", page });
    expect(outcome.render).toBe("ok");
    expect(outcome.preview).toBe("ok");
    expect(outcome.rendered).toEqual([
      expect.objectContaining({ ...page, imagesWithin: undefined }),
      expect.objectContaining({ ...page, imagesWithin: undefined }),
    ]);
  }),
);

it.effect("a supervised Unmasked chat still passes html instead of a path", () =>
  Effect.gen(function* () {
    const outcome = yield* run({
      privacyMode: "unmasked",
      runtimeMode: "approval-required",
      page: { path: "/Users/person/report.html" },
    });
    expect(outcome.render).toBe("capability_denied");
    expect(outcome.rendered).toEqual([]);
  }),
);

it.effect.each([
  [
    "a chat in a copy takes images from that copy only",
    { privacyMode: "masked", copy },
    [copy.work, copy.temp],
  ],
  ["a Masked chat with no copy takes no local images", { privacyMode: "masked" }, []],
  ["an Unmasked chat takes images from anywhere", { privacyMode: "unmasked" }, undefined],
] as const)("%s", ([, chat, imagesWithin]) =>
  Effect.gen(function* () {
    const page = { html: '<img src="/Users/person/Clients/scan.png">' };
    const outcome = yield* run({ ...chat, page });
    expect(outcome.render).toBe("ok");
    expect(outcome.preview).toBe("ok");
    expect(outcome.rendered).toEqual([
      expect.objectContaining({ ...page, imagesWithin }),
      expect.objectContaining({ ...page, imagesWithin }),
    ]);
  }),
);
