import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import * as WorkingCopies from "../../../privacy/WorkingCopies.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { loadCaller, privacyReach } from "../../threadAccess.ts";
import { HtmlPreviewToolkit, HtmlRenderToolkit, type HtmlToolkit } from "./tools.ts";

const INVALID_PAGE_ERRORS = new Set([
  "HtmlRenderFileError",
  "HtmlRenderFileTooLargeError",
  "HtmlRenderImagesNotFoundError",
  "HtmlRenderImageTooLargeError",
  "HtmlRenderPageTooLargeError",
  "HtmlRenderViewportHeightError",
]);

const CONFINED_IMAGES_NOTE = " In this chat only images inside its working folder can be shown.";

const toFailure =
  (confined: boolean) => (error: { readonly _tag: string; readonly message: string }) =>
    new OrchestratorMcpFailure({
      code: INVALID_PAGE_ERRORS.has(error._tag) ? "invalid_request" : "orchestration_error",
      message:
        confined && error._tag === "HtmlRenderImagesNotFoundError"
          ? `${error.message}${CONFINED_IMAGES_NOTE}`
          : error.message,
    });

const normalizeAbsolute = (
  raw: string,
): { readonly win: boolean; readonly parts: ReadonlyArray<string> } | null => {
  const win = /^[A-Za-z]:[\\/]/u.test(raw);
  if (!win && !raw.startsWith("/")) return null;
  const cleaned = win ? raw.toLowerCase().replaceAll("\\", "/") : raw;
  const parts: Array<string> = [];
  for (const segment of cleaned.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (parts.length > (win ? 1 : 0)) parts.pop();
    } else {
      parts.push(segment);
    }
  }
  return { win, parts };
};

const isPathWithinAny = (filePath: string, roots: ReadonlyArray<string>): boolean => {
  const target = normalizeAbsolute(filePath);
  if (target === null) return false;
  return roots.some((root) => {
    const base = normalizeAbsolute(root);
    return (
      base !== null &&
      base.win === target.win &&
      target.parts.length > base.parts.length &&
      base.parts.every((part, index) => target.parts[index] === part)
    );
  });
};

/**
 * The server reads the file for the caller, so only a thread that reads files without asking may
 * pass a path; a supervised thread passes the HTML its provider already let it read. A Masked or
 * Redacted chat works in a copy: it may pass inline HTML or a path inside its working copy, and
 * its local images come from that copy only.
 */
const pageSource = Effect.fn("HtmlToolkit.pageSource")(function* ({
  html,
  path,
}: {
  readonly html?: string | undefined;
  readonly path?: string | undefined;
}) {
  if ((html === undefined) === (path === undefined)) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "Pass exactly one of html or path.",
    });
  }
  const { caller, limits, scope } = yield* loadCaller();
  const copies = Option.getOrUndefined(yield* Effect.serviceOption(WorkingCopies.WorkingCopies));
  const copy = scope.thread === undefined ? undefined : copies?.ofThread(scope.thread.threadId);
  const { mode } = yield* privacyReach(caller);
  const imagesWithin =
    copy !== undefined ? [copy.work, copy.temp] : mode === "unmasked" ? undefined : [];
  if (html !== undefined) {
    return { source: { html } satisfies HtmlRender.HtmlRenderSource, imagesWithin };
  }
  if (imagesWithin !== undefined) {
    if (path !== undefined && isPathWithinAny(path, imagesWithin)) {
      return { source: { path } satisfies HtmlRender.HtmlRenderSource, imagesWithin };
    }
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message:
        imagesWithin.length === 0
          ? "Pass html instead of path: this chat has no working folder to read from."
          : "In a Masked or Redacted chat, path must be inside the chat's working folder (or pass html instead).",
    });
  }
  if (limits.runtimeMode !== "full-access" || path === undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Pass html instead of path: only full-access threads may pass a path.",
    });
  }
  return { source: { path } satisfies HtmlRender.HtmlRenderSource, imagesWithin };
});

const handlers = {
  // Local-file access limits this host browser to T3-launched agents.
  html_preview: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const htmlRender = yield* HtmlRender.HtmlRender;
      const { source, imagesWithin } = yield* pageSource(input);
      const { png, ...preview } = yield* htmlRender
        .preview({ ...source, imagesWithin, width: input.width, appearance: input.appearance })
        .pipe(Effect.mapError(toFailure(imagesWithin !== undefined)));
      return {
        ...preview,
        screenshot: {
          mimeType: "image/png" as const,
          data: png,
          width: preview.width,
          height: preview.capturedHeight,
        },
      };
    }),
  ),
  html_render: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "html_render");
      const htmlRender = yield* HtmlRender.HtmlRender;
      const { source, imagesWithin } = yield* pageSource(input);
      const reference = yield* htmlRender
        .publish({
          ...source,
          imagesWithin,
          threadId: thread.threadId,
          title: input.title,
          height: input.height,
        })
        .pipe(Effect.mapError(toFailure(imagesWithin !== undefined)));
      return {
        htmlRender: reference,
        message:
          "Shown to the reader above your reply. Don't mention or describe the page; reply with only what it doesn't already say.",
      };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof HtmlToolkit.tools>;

export const layerPreview = McpToolAccess.toLayer(HtmlPreviewToolkit, {
  html_preview: handlers.html_preview,
});

export const layerRender = McpToolAccess.toLayer(HtmlRenderToolkit, {
  html_render: handlers.html_render,
});
