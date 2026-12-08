import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import {
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PREVIEW_RECORDING_STOP_TIMEOUT_MS,
  PreviewAutomationRecordingTransferError,
  PreviewAutomationRecordingDesktopUpdateRequiredError,
  PreviewAutomationRecordingArtifact,
  PreviewAutomationActInputs,
  OrchestratorMcpFailure,
  type ToolActivityIcon,
  type ThreadId,
  type PreviewAutomationOperation,
  type PreviewAutomationOpenInput,
  type PreviewAutomationRecordingStatus,
  type PreviewAutomationResizeResult,
  type PreviewAutomationSetColorSchemeResult,
  type PreviewAutomationSnapshot,
  type PreviewAutomationSnapshotMetadata,
  type PreviewAutomationStatus,
  type PreviewTabId,
} from "@t3tools/contracts";

import {
  parseAttachmentUuid,
  parseAttachmentFileExtension,
  PENDING_ATTACHMENT_THREAD_SEGMENT,
  toSafeThreadAttachmentSegment,
} from "../../../attachmentStore.ts";
import { resolveAttachmentRelativePath } from "../../../attachmentPaths.ts";
import * as ServerConfig from "../../../config.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as PreviewAutomationBroker from "../../PreviewAutomationBroker.ts";
import { BROWSER_NOTES } from "@t3tools/privacy-gateway";
import {
  guardFailure,
  guardInput,
  guardOf,
  guardResult,
  noteFor,
  type PreviewGuard,
  type PreviewGuardServices,
} from "./privacy.ts";
import { PreviewSnapshotToolkit, PreviewStandardToolkit, PreviewToolkit } from "./tools.ts";

/** Whether a preview the agent
 * said nothing about surfaces is the user's `browserAutoShowFloatingPreview`
 * preference, which is desktop-local and unreadable from here — filling in
 * `true` would silently override it for every `preview_open`.
 */
function normalizePreviewOpenInput(input: PreviewAutomationOpenInput): PreviewAutomationOpenInput {
  const open = input.open ?? input.show;
  return {
    ...input,
    ...(open === undefined ? {} : { open, show: open }),
    reuseExistingTab: input.reuseExistingTab ?? true,
  };
}

const invoke = Effect.fn("PreviewToolkit.invoke")(function* <A>(
  operation: PreviewAutomationOperation,
  input: unknown,
  timeoutMs?: number,
  tabId?: PreviewTabId,
): Effect.fn.Return<
  { result: A; toolIcon?: ToolActivityIcon; privacy?: string },
  import("@t3tools/contracts").PreviewAutomationError | OrchestratorMcpFailure,
  | McpInvocationContext.McpInvocationContext
  | PreviewAutomationBroker.PreviewAutomationBroker
  | PreviewGuardServices
> {
  const scope = yield* McpInvocationContext.requireThreadMcpCapability("preview");
  const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
  const guard = yield* guardOf(scope);
  let targetTabId = tabId;
  const statusOf = (statusTabId: PreviewTabId | undefined) =>
    broker
      .invoke<PreviewAutomationStatus>({
        scope,
        operation: "status",
        input: {},
        timeoutMs: 500,
        updateCurrentTab: false,
        ...(statusTabId === undefined ? {} : { tabId: statusTabId }),
      })
      .pipe(Effect.orElseSucceed(() => null));
  const operationInput =
    guard === undefined
      ? input
      : yield* guardInput(
          guard,
          operation,
          input,
          statusOf(tabId).pipe(Effect.map((page) => page?.url)),
        );
  const result = yield* broker
    .invoke<A>({
      onTargetTab: (resolvedTabId) => {
        targetTabId = resolvedTabId;
      },
      scope,
      operation,
      input: operationInput,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      ...(tabId === undefined ? {} : { tabId }),
    })
    .pipe(
      Effect.catch((failure) =>
        guard === undefined
          ? Effect.fail(failure)
          : guardFailure(guard, operation, failure).pipe(Effect.flatMap(Effect.fail)),
      ),
    );
  if (["status", "open", "navigate", "snapshot"].includes(operation)) {
    if (guard === undefined) return { result };
    const url =
      typeof result === "object" && result !== null
        ? (result as { url?: string | null }).url
        : undefined;
    const checked = yield* guardResult(guard, operation, result, url);
    const privacy = noteFor(guard, checked.replaced);
    return { result: checked.value, ...(privacy === undefined ? {} : { privacy }) };
  }
  const statusTabId =
    (operation !== "evaluate" && typeof result === "object" && result !== null
      ? (result as { tabId?: PreviewTabId }).tabId
      : undefined) ?? targetTabId;
  const page = yield* statusOf(statusTabId);
  const toolIcon =
    page?.url && /^https?:\/\//i.test(page.url) && page.url.length <= 4096
      ? { _tag: "website" as const, pageUrl: page.url }
      : undefined;
  if (guard === undefined) return { result, ...(toolIcon ? { toolIcon } : {}) };
  // What a script returned is shaped by the page: nothing in it is taken for an identifier.
  const checked = yield* guardResult(guard, operation, result, page?.url, operation === "evaluate");
  const address = yield* guardResult(guard, operation, toolIcon?.pageUrl ?? null, page?.url);
  const privacy = noteFor(guard, checked.replaced);
  return {
    result: checked.value,
    // The card's icon is found by the page's address: one that holds a value shows no icon.
    ...(toolIcon && address.value === toolIcon.pageUrl ? { toolIcon } : {}),
    ...(privacy === undefined ? {} : { privacy }),
  };
});

const invokeTargeted = <A extends object>(
  operation: PreviewAutomationOperation,
  input: {
    readonly tabId?: PreviewTabId | undefined;
    readonly [key: string]: unknown;
  },
  timeoutMs?: number,
) => {
  const { tabId, ...operationInput } = input;
  return invoke<A>(operation, operationInput, timeoutMs, tabId).pipe(
    Effect.map(({ result, toolIcon, privacy }) => ({
      ...result,
      ...(toolIcon ? { toolIcon } : {}),
      ...(privacy === undefined ? {} : { privacy }),
    })),
  );
};

/**
 * The screenshot of a de-identified snapshot: a box over each value, or no pixels and the reason.
 * The saved copy is the redacted one too, because the agent can open the file it is given.
 */
const guardScreenshot = Effect.fn("PreviewToolkit.guardScreenshot")(function* <
  S extends {
    readonly screenshot: {
      readonly width: number;
      readonly height: number;
      readonly data?: string;
    };
    readonly privacy?: string;
  },
>(guard: PreviewGuard, snapshot: S, wantsPixels: boolean) {
  const { fullScreenshot: _full, ...page } = snapshot as S & { readonly fullScreenshot?: unknown };
  const { width, height, data } = snapshot.screenshot;
  if (data === undefined || !wantsPixels) return { ...page, screenshot: { width, height } };
  const outcome = yield* Effect.promise(() =>
    guard.tools.image(Buffer.from(data, "base64"), guard.mode),
  );
  const notes = [snapshot.privacy ?? BROWSER_NOTES[guard.mode]];
  if (outcome.kind === "withheld") {
    return { ...page, screenshot: { width, height }, privacy: [...notes, outcome.note].join(" ") };
  }
  if (outcome.legend.trim().length > 0) notes.push(outcome.legend.trim());
  return {
    ...page,
    screenshot: {
      mimeType: "image/png" as const,
      data: outcome.png.toString("base64"),
      width: outcome.width,
      height: outcome.height,
    },
    privacy: notes.join(" "),
  };
});

const decodeActInput = Record.map(PreviewAutomationActInputs, (schema) =>
  Schema.decodeUnknownEffect(schema),
);

const UploadedRecordingArtifact = Schema.Struct({
  ...PreviewAutomationRecordingArtifact.fields,
  uploadedAttachmentId: Schema.optional(Schema.String),
});
const decodeUploadedRecordingArtifact = Schema.decodeUnknownEffect(UploadedRecordingArtifact);

export const claimPreviewRecording = Effect.fn("PreviewToolkit.claimRecording")(function* (
  threadId: ThreadId,
  response: unknown,
) {
  const artifact = yield* decodeUploadedRecordingArtifact(response).pipe(
    Effect.mapError(
      (cause) =>
        new PreviewAutomationRecordingTransferError({
          threadId,
          cause,
        }),
    ),
  );
  if (!artifact.uploadedAttachmentId) {
    return yield* new PreviewAutomationRecordingDesktopUpdateRequiredError({ threadId });
  }
  const config = yield* ServerConfig.ServerConfig;
  const uuid = parseAttachmentUuid(artifact.uploadedAttachmentId);
  const extension = parseAttachmentFileExtension(artifact.uploadedAttachmentId);
  const threadSegment = toSafeThreadAttachmentSegment(threadId);
  const pendingId = `${PENDING_ATTACHMENT_THREAD_SEGMENT}-${uuid}-${extension}`;
  if (!uuid || !extension || !threadSegment || artifact.uploadedAttachmentId !== pendingId) {
    return yield* new PreviewAutomationRecordingTransferError({
      threadId,
    });
  }
  const finalId = `${threadSegment}-${uuid}-${extension}`;
  const currentPath = resolveAttachmentRelativePath({
    attachmentsDir: config.attachmentsDir,
    relativePath: `${pendingId}.${extension}`,
  });
  const finalPath = resolveAttachmentRelativePath({
    attachmentsDir: config.attachmentsDir,
    relativePath: `${finalId}.${extension}`,
  });
  if (!currentPath || !finalPath) {
    return yield* new PreviewAutomationRecordingTransferError({ threadId });
  }
  const fileSystem = yield* FileSystem.FileSystem;
  const validateFile = (filePath: string) =>
    fileSystem.stat(filePath).pipe(
      Effect.filterOrFail(
        (stat) =>
          stat.type === "File" &&
          Number(stat.size) === artifact.sizeBytes &&
          artifact.sizeBytes > 0 &&
          artifact.sizeBytes <= PROVIDER_SEND_TURN_MAX_FILE_BYTES,
        () => new PreviewAutomationRecordingTransferError({ threadId }),
      ),
    );
  yield* Effect.gen(function* () {
    yield* validateFile(currentPath);
    yield* fileSystem.rename(currentPath, finalPath);
  }).pipe(
    Effect.catchIf(
      (cause) =>
        cause._tag !== "PreviewAutomationRecordingTransferError" &&
        cause.reason._tag === "NotFound",
      () => validateFile(finalPath),
    ),
    Effect.mapError((cause) => new PreviewAutomationRecordingTransferError({ threadId, cause })),
  );
  const { uploadedAttachmentId: _uploadedAttachmentId, ...recording } = artifact;
  return { ...recording, id: finalId, path: finalPath };
});

const handlers = {
  preview_dialog: McpToolAccess.actsAsCaller((input) =>
    invokeTargeted<PreviewAutomationStatus>("dialog", input),
  ),
  preview_status: McpToolAccess.readsAsCaller((input) =>
    invokeTargeted<PreviewAutomationStatus>("status", input ?? {}),
  ),
  // Models often pass a dev server as both `url` and `target`; the target knows the environment.
  preview_open: McpToolAccess.actsAsCaller(({ target, url, ...input }) =>
    Effect.gen(function* () {
      const opened = yield* invokeTargeted<PreviewAutomationStatus>(
        "open",
        normalizePreviewOpenInput(
          target === undefined && url !== undefined ? { ...input, url } : input,
        ),
      );
      if (target === undefined || opened.tabId === null) return opened;
      return yield* invokeTargeted<PreviewAutomationStatus>("navigate", {
        target,
        tabId: opened.tabId,
      });
    }),
  ),
  preview_navigate: McpToolAccess.actsAsCaller((input) =>
    invokeTargeted<PreviewAutomationStatus>("navigate", input, input.timeoutMs),
  ),
  preview_resize: McpToolAccess.actsAsCaller((input) =>
    invokeTargeted<PreviewAutomationResizeResult>("resize", input, input.timeoutMs),
  ),
  preview_set_appearance: McpToolAccess.actsAsCaller((input) =>
    invokeTargeted<PreviewAutomationSetColorSchemeResult>("setColorScheme", input),
  ),
  preview_snapshot: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { includeImage, save, ...operationInput } = input ?? {};
      const scope = yield* McpInvocationContext.requireThreadMcpCapability("preview");
      const guard = yield* guardOf(scope);
      const wantsPixels = includeImage === true || save === true;
      // The saved file is for people, so it keeps the resolution the agent's image is capped below.
      const snapshot = yield* invokeTargeted<
        (PreviewAutomationSnapshot | PreviewAutomationSnapshotMetadata) & { privacy?: string }
      >("snapshot", {
        ...operationInput,
        ...(save === true && guard === undefined ? { fullScreenshot: true } : {}),
        ...(wantsPixels ? {} : { pixelsRequired: false }),
      });
      return guard === undefined ? snapshot : yield* guardScreenshot(guard, snapshot, wantsPixels);
    }),
  ),
  preview_act: McpToolAccess.actsAsCaller(({ action, ...input }) =>
    // The flat schema offers modifiers to every action; decoding would silently drop them.
    (input.modifiers !== undefined && !("modifiers" in PreviewAutomationActInputs[action].fields)
      ? Effect.fail(
          new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `${action} does not take modifiers; only press does.`,
          }),
        )
      : decodeActInput[action](input).pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorMcpFailure({ code: "invalid_request", message: cause.message }),
          ),
        )
    ).pipe(
      Effect.flatMap((decoded) =>
        invokeTargeted<object>(
          action,
          decoded,
          "timeoutMs" in decoded ? decoded.timeoutMs : undefined,
        ),
      ),
    ),
  ),
  preview_evaluate: McpToolAccess.actsAsCaller(({ tabId, ...input }) =>
    invoke<unknown>("evaluate", input, undefined, tabId).pipe(
      Effect.map(({ result, toolIcon, privacy }) => ({
        value: result ?? null,
        ...(toolIcon ? { toolIcon } : {}),
        ...(privacy === undefined ? {} : { privacy }),
      })),
    ),
  ),
  preview_wait_for: McpToolAccess.readsAsCaller((input) =>
    invokeTargeted<object>("waitFor", input, input.timeoutMs),
  ),
  preview_recording_start: McpToolAccess.actsAsCaller((input) =>
    invokeTargeted<PreviewAutomationRecordingStatus>("recordingStart", input ?? {}).pipe(
      Effect.map((status) => ({ ...status, maxSizeBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES })),
    ),
  ),
  preview_recording_stop: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.requireThreadMcpCapability("preview");
      const { tabId, ...operationInput } = input;
      const response = yield* invoke<unknown>(
        "recordingStop",
        { ...operationInput, transferToEnvironment: true },
        PREVIEW_RECORDING_STOP_TIMEOUT_MS,
        tabId,
      );
      const artifact = yield* claimPreviewRecording(scope.thread.threadId, response.result);
      return { ...artifact, ...(response.toolIcon ? { toolIcon: response.toolIcon } : {}) };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof PreviewToolkit.tools>;

const { preview_snapshot, ...standardHandlers } = handlers;

export const layerStandard = McpToolAccess.toLayer(PreviewStandardToolkit, standardHandlers);

export const layerSnapshot = McpToolAccess.toLayer(PreviewSnapshotToolkit, {
  preview_snapshot,
});
