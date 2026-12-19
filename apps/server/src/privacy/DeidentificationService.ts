// oxlint-disable effecttsgo/node-builtin-import -- The document worker uses native paths, streams and cryptographic identifiers.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  DEIDENTIFY_ROUTE_PREFIX,
  type DeidentifyFailureReason,
  DeidentifyFailureReason as DeidentifyFailureReasonSchema,
  type DeidentifyFileRef,
  type DeidentifyFileStatus,
  type DeidentifyInspection,
  type DeidentifyInspectRequest,
  type DeidentifyLayer,
  type DeidentifyLayerChange,
  type DeidentifyOfficeLayoutPiece,
  type DeidentifyOfficeLayoutRequest,
  type DeidentifyPolicy,
  type DeidentifyPolicyRequest,
  DeidentifyMode,
  DeidentifyProtection,
  type DeidentifyPreview,
  type DeidentifyRulesRequest,
  type DeidentifyRulesResult,
  type DeidentifyScanRequest,
  type DeidentifyTarget,
  type DeidentifyUpdateRequest,
  type DeidentifyWorkspaceFile,
  ProjectId,
} from "@t3tools/contracts";
import {
  addLayerItem,
  type DeidentificationAction,
  type DeidentificationLayer,
  type DeidentifyContext,
  deidentifyFile,
  DetectorUnavailableError,
  exportDeidentified,
  formatOf,
  hashOfFile,
  type ItemTarget,
  type LayerItem,
  LayerStore,
  manualItem,
  neverHideRefusal,
  type NormalizedPoint,
  type OfficeLayout,
  isLayerReadAsNow,
  isProtectionCurrent,
  protectionStamp,
  openOfficeLayout,
  previewPageSizes,
  previewPicture,
  type PreviewPicture,
  type PreviewPlace,
  PreviewPlaceError,
  readOfficeDocument,
  readOfficeTexts,
  readSpreadsheetCharts,
  readSpreadsheet,
  readSpreadsheetLooks,
  removeLayerItem,
  rulesStamp,
  setDefaultMode,
  setItemAction,
  setReviewState,
  setValueAction,
  type SourceFile,
  UnsupportedFormatError,
  valueKey,
  valueOfItem,
  withProcessingCheck,
  throwIfCheckStopped,
} from "@t3tools/privacy-gateway";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { parseAttachmentUuid, resolveAttachmentPathById } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ExternalLauncher from "../process/externalLauncher.ts";
import * as PrivacyGateway from "./PrivacyGateway.ts";

/**
 * De-identification of files for this server: a project's own files, and files attached to a
 * chat. The file on disk is never written to. What was found and what a person decided is kept
 * as a layer under the server's state, and a copy is made from the file and its layer on demand.
 */

const MAX_FILE_BYTES = 200 * 1024 * 1024;
/** A long sheet is shown by its first rows: the whole of it is still searched and rewritten. */
const SHEET_PREVIEW_ROWS = 2000;
/** Pages sent in one answer: a long document is read a screen or two at a time. */
const LAYOUT_PAGES_AT_ONCE = 8;
/** Layouts kept ready: the file in front of a person, and the ones they just left. */
const LAYOUTS_KEPT = 3;
const WORKSPACE_FILE_LIMIT = 2000;
const WORKSPACE_DEPTH_LIMIT = 12;
/** Each file may ask the reading service about every page: a few at a time is enough. */
const SCAN_CONCURRENCY = 3;
const STAGED_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const STAGED_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z0-9]{1,10}$/u;
/** Folders no document a person reviews lives in. A folder whose name starts with a dot is one. */
const SKIPPED_FOLDERS: ReadonlySet<string> = new Set(["node_modules", "dist", "build", "target"]);

const ATTACHMENT_NAMESPACE = "@attachment";
const ATTACHED_KEY_PREFIX = ":attached/";
const SAFE_EXTENSION = /^\.[a-z0-9]{1,10}$/u;
const STAGED_NAMESPACE = "@staged";

// A person at the screen is stopped once before new files are given, unless the folder says
// not to. The stop is the client's: a turn started without one simply proceeds.
const DEFAULT_POLICY: DeidentifyPolicy = {
  defaultMode: "mask",
  requireReviewBeforeAi: false,
  alwaysReviewBeforeSend: true,
};

const FAILURE_MESSAGES: Readonly<Record<DeidentifyFailureReason, string>> = {
  unsupported: "This kind of file cannot be de-identified.",
  missing: "The file is not where it was.",
  tooLarge: "The file is too large to de-identify.",
  unreadable: "The file could not be opened.",
  unavailable: "Checking for personal data is not available right now.",
  invalid: "The request does not fit the file.",
};

export class DeidentificationError extends Schema.TaggedError<DeidentificationError>()(
  "DeidentificationError",
  {
    reason: DeidentifyFailureReasonSchema,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return FAILURE_MESSAGES[this.reason];
  }
}

const refuse = (reason: DeidentifyFailureReason, cause?: unknown): DeidentificationError =>
  new DeidentificationError({ reason, ...(cause === undefined ? {} : { cause }) });

const isRefusal = Schema.is(DeidentificationError);

const failureOf = (cause: unknown): DeidentificationError => {
  if (isRefusal(cause)) return cause;
  if (cause instanceof UnsupportedFormatError) return refuse("unsupported", cause);
  if (cause instanceof DetectorUnavailableError) return refuse("unavailable", cause);
  if (cause instanceof PreviewPlaceError) return refuse("invalid", cause);
  return refuse("unreadable", cause);
};

/** A de-identified copy of a file a person has reviewed, ready to stand in for the file. */
export interface ReviewedCopy {
  readonly bytes: Buffer;
  readonly mediaType: string;
  readonly fileName: string;
  /** How many items were masked, redacted and kept. A redacted value is in no vault. */
  readonly counts: Readonly<Record<DeidentificationAction, number>>;
  /** The values the person chose to redact in this file. They stay on this computer. */
  readonly redacted: ReadonlyArray<string>;
}

/** What the service needs from the rest of the server. Tests give their own. */
export class DeidentificationSources extends Context.Service<
  DeidentificationSources,
  {
    readonly stateDir: string;
    readonly attachmentsDir: string;
    /** The gateway's detector, vault and reader. Undefined while the gateway is not running. */
    readonly context: Effect.Effect<DeidentifyContext | undefined>;
    readonly projectRoot: (projectId: string) => Effect.Effect<string | undefined>;
    /** Shows a file in the computer's file manager. False when that could not be done. */
    readonly reveal: (path: string) => Effect.Effect<boolean>;
  }
>()("t3/privacy/DeidentificationService/DeidentificationSources") {}

export class DeidentificationService extends Context.Service<
  DeidentificationService,
  {
    /** Finds what is in a file, or brings its layer up to the file as it is now. */
    readonly inspect: (
      input: DeidentifyInspectRequest,
    ) => Effect.Effect<DeidentifyInspection, DeidentificationError>;
    /** `inspect` without the file's content as it is drawn: what was found, by name. */
    readonly found: (
      input: DeidentifyInspectRequest,
    ) => Effect.Effect<
      { readonly name: string; readonly layer: DeidentifyLayer },
      DeidentificationError
    >;
    readonly updateLayer: (
      input: DeidentifyUpdateRequest,
    ) => Effect.Effect<DeidentifyLayer, DeidentificationError>;
    /**
     * A piece of how a Word or PowerPoint file is laid out: some of its pages, a header or
     * footer, one slide. The file is only read, and nothing is searched.
     */
    readonly officeLayout: (
      input: DeidentifyOfficeLayoutRequest,
    ) => Effect.Effect<DeidentifyOfficeLayoutPiece, DeidentificationError>;
    /** One page or picture, as it is or as the copy would show it. The file is only read. */
    readonly preview: (input: {
      readonly file: DeidentifyFileRef;
      readonly place: PreviewPlace;
      readonly view: "original" | "deidentified";
    }) => Effect.Effect<PreviewPicture, DeidentificationError>;
    /** The de-identified copy, for the person to save. The file it is made from is not touched. */
    readonly exportCopy: (
      file: DeidentifyFileRef,
    ) => Effect.Effect<ReviewedCopy, DeidentificationError>;
    readonly reveal: (file: DeidentifyFileRef) => Effect.Effect<boolean, DeidentificationError>;
    /** Keeps bytes sent ahead of a message so they can be reviewed. Answers with their id. */
    readonly stage: (name: string, bytes: Buffer) => Effect.Effect<string, DeidentificationError>;
    readonly workspace: (
      projectId: string,
    ) => Effect.Effect<WorkspaceListing, DeidentificationError>;
    readonly scanWorkspace: (
      input: DeidentifyScanRequest,
    ) => Effect.Effect<WorkspaceListing, DeidentificationError>;
    readonly policy: (input: DeidentifyPolicyRequest) => Effect.Effect<DeidentifyPolicy>;
    /**
     * The words never hidden in one folder: read, added to, or taken from. Words are added only
     * where they may be sent as written (`neverHideRefusal`).
     */
    readonly rules: (input: DeidentifyRulesRequest) => Effect.Effect<DeidentifyRulesResult>;
    /** The words never hidden in a folder, for what is de-identified outside this service. */
    readonly neverHidden: (projectId: string) => Effect.Effect<ReadonlyArray<string>>;
    /** Where a file stands, without looking into it. */
    readonly status: (
      file: DeidentifyFileRef,
    ) => Effect.Effect<DeidentifyFileStatus, DeidentificationError>;
    /**
     * The copy to send in a file's place, for a turn or a tool that reads the file: masked values
     * as stand-ins the vault can turn back, redacted values gone. None unless a person reviewed
     * the file as it is now.
     */
    /**
     * `alsoRedact`: true for a value redacted elsewhere in the chat the copy is for. Where this
     * file's review masks such a value, the copy has it redacted; the review itself is not changed.
     */
    readonly reviewedCopy: (
      file: DeidentifyFileRef,
      options?: { readonly alsoRedact?: ((value: string) => boolean) | undefined },
    ) => Effect.Effect<Option.Option<ReviewedCopy>, DeidentificationError>;
    /**
     * The copy a chat's agent is given of a file a person has opened here, whatever its review
     * state: their choice for each value, and what they marked themselves, carried out in the
     * file as it is now. None for a file with no layer, and for one with a part that could not
     * be checked and that nobody has reviewed as it is now.
     */
    readonly copyForChat: (
      file: DeidentifyFileRef,
      options?: {
        readonly alsoRedact?: ((value: string) => boolean) | undefined;
        /**
         * The hash of the bytes the chat was about to copy. A chat in a worktree holds its own
         * version of the file: when it is not the project folder's, there is no copy from here.
         */
        readonly fileHash?: string | undefined;
      },
    ) => Effect.Effect<Option.Option<ReviewedCopy>, DeidentificationError>;
    /**
     * A stamp of the folder rules, including for unopened files. Once opened, a file's own
     * decisions also count. It changes whenever their decisions do, and starts with the
     * review state (`reviewed:`, `unreviewed:`, `stale:`). An attached file named by id is asked
     * for as `:attached/<id>`, and also has the folder's stamp before it is opened.
     */
    readonly decisions: (
      projectId: string,
      attachedIds?: ReadonlyArray<string>,
    ) => Effect.Effect<(path: string) => string | undefined>;
    /**
     * Keeps a sent attachment as it was uploaded, where only this service reads it, so the person
     * can review it again after it was sent. What the chat stores under the attachment's id may
     * be a de-identified copy. The review made before sending goes with it. Never fails a send.
     */
    readonly retainClaimedOriginal: (input: {
      readonly pendingId: string;
      readonly finalId: string;
      readonly originalPath: string;
      readonly name: string;
    }) => Effect.Effect<void>;
    /** Removes what `retainClaimedOriginal` kept of an attachment, and its review. */
    readonly removeClaimedOriginal: (attachmentId: string) => Effect.Effect<void>;
  }
>()("t3/privacy/DeidentificationService") {}

export interface WorkspaceListing {
  readonly policy: DeidentifyPolicy;
  readonly files: ReadonlyArray<DeidentifyWorkspaceFile>;
  readonly truncated: boolean;
}

interface Located {
  /** What the layer is kept under: a project, or the name for attachments. */
  readonly namespace: string;
  /** The file's name within the namespace. Its ending says what kind of file it is. */
  readonly layerPath: string;
  readonly absolutePath: string;
  /** The name a person knows the file by. */
  readonly name: string;
  readonly canReveal: boolean;
}

const toPosix = (path: string): string => path.replaceAll("\\", "/");

const insideRoot = (root: string, candidate: string): boolean =>
  candidate === root || candidate.startsWith(`${root}${NodePath.sep}`);

/** The file a path names inside a folder, or nothing when the path leads out of it. */
const withinFolder = (root: string, relativePath: string): string | undefined => {
  if (relativePath === "" || relativePath.includes("\0") || NodePath.isAbsolute(relativePath)) {
    return undefined;
  }
  const folder = NodePath.resolve(root);
  const candidate = NodePath.resolve(folder, relativePath);
  if (!insideRoot(folder, candidate) || candidate === folder) return undefined;
  try {
    // A link may sit inside the folder and point out of it: the place it leads to decides.
    const realFolder = NodeFS.realpathSync(folder);
    const realCandidate = NodeFS.realpathSync(candidate);
    return insideRoot(realFolder, realCandidate) ? candidate : undefined;
  } catch {
    return undefined;
  }
};

const clampShare = (value: number): number =>
  Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;

const cleanPolygon = (
  polygon: ReadonlyArray<NormalizedPoint>,
): ReadonlyArray<NormalizedPoint> | undefined =>
  polygon.length >= 3 && polygon.length <= 64
    ? polygon.map((point) => ({ x: clampShare(point.x), y: clampShare(point.y) }))
    : undefined;

const wholeNumber = (value: number): boolean => Number.isInteger(value) && value >= 0;

/** The target as it is kept, or nothing when it does not fit a file of this family. */
const cleanTarget = (
  target: DeidentifyTarget,
  family: DeidentificationLayer["family"],
): ItemTarget | undefined => {
  switch (target.type) {
    case "text":
      return family === "text" && wholeNumber(target.start) && target.end > target.start
        ? { type: "text", start: target.start, end: target.end }
        : undefined;
    case "region": {
      const polygon = cleanPolygon(target.polygon);
      const fits = family === "pdf" || (family === "image" && target.page === 0);
      return fits && wholeNumber(target.page) && polygon !== undefined
        ? { type: "region", page: target.page, polygon }
        : undefined;
    }
    case "cells": {
      const bounded =
        wholeNumber(target.startRow) &&
        wholeNumber(target.startColumn) &&
        (target.endRow === null || target.endRow >= target.startRow) &&
        (target.endColumn === null || target.endColumn >= target.startColumn);
      if ((family !== "csv" && family !== "xlsx") || !bounded) return undefined;
      return {
        type: "cells",
        sheet: target.sheet,
        scope: target.scope,
        startRow: target.startRow,
        endRow: target.endRow,
        startColumn: target.startColumn,
        endColumn: target.endColumn,
        ...(target.start === undefined || target.end === undefined
          ? {}
          : { start: target.start, end: target.end }),
      };
    }
    case "xml":
      return (family === "docx" || family === "pptx" || family === "xlsx") &&
        wholeNumber(target.start) &&
        target.end > target.start
        ? { type: "xml", part: target.part, start: target.start, end: target.end }
        : undefined;
    case "media": {
      const polygon = cleanPolygon(target.polygon);
      return (family === "docx" || family === "pptx") && polygon !== undefined
        ? { type: "media", part: target.part, polygon }
        : undefined;
    }
  }
};

const revisionOf = (layer: DeidentificationLayer): string =>
  NodeCrypto.createHash("sha256")
    .update(`${layer.fileHash}\u0000${layer.updatedAt}\u0000${layer.items.length}`)
    .digest("hex")
    .slice(0, 16);

const VISUAL_FAMILIES: ReadonlySet<DeidentificationLayer["family"]> = new Set([
  "pdf",
  "image",
  "docx",
  "pptx",
]);

const uncheckedReasonOf = (warnings: ReadonlyArray<string>): string | undefined => {
  for (const warning of warnings) {
    if (warning.startsWith("unread-picture: ")) {
      const reason = warning.slice("unread-picture: ".length).trim();
      if (reason.length > 0) return reason.slice(0, 300);
    }
  }
  return undefined;
};

const wireLayer = (layer: DeidentificationLayer, context?: DeidentifyContext): DeidentifyLayer => {
  const uncheckedReason = uncheckedReasonOf(layer.warnings);
  return {
    family: layer.family,
    defaultMode: layer.defaultMode,
    reviewState: layer.reviewState,
    items: layer.items.map((item) => ({
      id: item.id,
      source: item.source,
      action: item.action,
      kind: item.kind,
      label: item.label,
      ...(item.preview === undefined ? {} : { preview: item.preview }),
      ...(item.replacement === undefined ? {} : { replacement: item.replacement }),
      ...(item.origin === undefined ? {} : { origin: item.origin }),
      ...(item.code === undefined ? {} : { code: item.code }),
      ...(valueOfItem(item) === undefined ? {} : { value: valueOfItem(item) }),
      ...(item.rule === undefined ? {} : { rule: item.rule }),
      target: item.target,
    })),
    unchecked: layer.warnings.length > 0,
    ...(uncheckedReason === undefined ? {} : { uncheckedReason }),
    ...(VISUAL_FAMILIES.has(layer.family)
      ? { coverUnreadMarks: layer.coverUnreadMarks ?? context?.policy?.coverUnreadInk === true }
      : {}),
    fileRevision: layer.fileHash.slice(0, 16),
    revision: revisionOf(layer),
  };
};

/** The number a part goes by where there are several of its kind: the second header, slide 4. */
const numberOfPart = (name: string): number => Number(/(\d+)\.xml$/u.exec(name)?.[1] ?? "") || 1;

const pictureUrls = (
  file: DeidentifyFileRef,
  place: PreviewPlace,
): { readonly original: string; readonly deidentified: string } => {
  const query = new URLSearchParams({ file: JSON.stringify(file) });
  if (place.type === "page") query.set("page", String(place.page));
  else query.set("part", place.part);
  const base = `${DEIDENTIFY_ROUTE_PREFIX}/preview?${query.toString()}`;
  return { original: `${base}&view=original`, deidentified: `${base}&view=deidentified` };
};

/** Runs `tasks` a few at a time. One that fails leaves the others running. */
const settleEach = async <Item>(
  items: ReadonlyArray<Item>,
  limit: number,
  task: (item: Item) => Promise<unknown>,
): Promise<void> => {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const item = items[next] as Item;
      next += 1;
      await task(item).catch(() => undefined);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
};

const make = Effect.gen(function* () {
  const sources = yield* DeidentificationSources;
  const privacyDirectory = NodePath.join(sources.stateDir, "privacy");
  const store = new LayerStore(NodePath.join(privacyDirectory, "layers"));
  const stagedDirectory = NodePath.join(privacyDirectory, "staged");
  const policiesPath = NodePath.join(privacyDirectory, "deidentify-policies.json");
  // Sent attachments as they were uploaded. Outside the attachments folder, so nothing that
  // serves or shares an attachment by its id can reach one.
  const originalsDirectory = NodePath.join(privacyDirectory, "originals");

  /** The kept originals, each attachment id with its file's name. Read from disk once. */
  let originalNames: Map<string, string> | undefined;
  const originals = (): Map<string, string> => {
    if (originalNames !== undefined) return originalNames;
    const names = new Map<string, string>();
    try {
      for (const name of NodeFS.readdirSync(originalsDirectory)) {
        const extension = NodePath.extname(name);
        names.set(extension === "" ? name : name.slice(0, -extension.length), name);
      }
    } catch {
      // Nothing was kept yet.
    }
    originalNames = names;
    return names;
  };

  /** One change at a time for each layer: two requests never write over each other. */
  const queues = new Map<string, Promise<unknown>>();
  const oneAtATime = <Result>(located: Located, work: () => Promise<Result>): Promise<Result> => {
    const key = `${located.namespace}\u0000${located.layerPath}`;
    const run = (queues.get(key) ?? Promise.resolve()).then(work, work);
    const settled = run.catch(() => undefined);
    queues.set(key, settled);
    void settled.then(() => {
      if (queues.get(key) === settled) queues.delete(key);
    });
    return run;
  };

  /** A folder's policy as it is kept, with the words that are never hidden there. */
  const StoredPolicy = Schema.Struct({
    defaultMode: Schema.optional(DeidentifyMode),
    requireReviewBeforeAi: Schema.optional(Schema.Boolean),
    alwaysReviewBeforeSend: Schema.optional(Schema.Boolean),
    protection: Schema.optional(DeidentifyProtection),
    neverHide: Schema.optional(Schema.Array(Schema.String)),
  });
  type StoredPolicy = typeof StoredPolicy.Type;
  const isPolicies = Schema.is(Schema.Record(Schema.String, StoredPolicy));

  const readPolicies = (): Record<string, StoredPolicy> => {
    try {
      const stored: unknown = JSON.parse(NodeFS.readFileSync(policiesPath, "utf8"));
      if (!isPolicies(stored)) throw new Error("Invalid folder privacy settings.");
      return stored;
    } catch (cause) {
      if (typeof cause === "object" && cause !== null && "code" in cause && cause.code === "ENOENT")
        return {};
    }
    // Fail closed without exposing the private phrases in a JSON parse error.
    throw new Error("Folder privacy settings could not be read.");
  };

  const neverHiddenIn = (projectId: string | undefined): ReadonlyArray<string> => {
    if (projectId === undefined) return [];
    return readPolicies()[projectId]?.neverHide ?? [];
  };

  const policyOf = (projectId: string): DeidentifyPolicy => {
    const stored = readPolicies()[projectId] ?? {};
    return {
      ...(stored.protection === undefined ? {} : { protection: stored.protection }),
      defaultMode: stored.defaultMode === "redact" ? "redact" : DEFAULT_POLICY.defaultMode,
      requireReviewBeforeAi: stored.requireReviewBeforeAi === true,
      alwaysReviewBeforeSend:
        stored.alwaysReviewBeforeSend ?? DEFAULT_POLICY.alwaysReviewBeforeSend,
    };
  };

  const writePolicy = (projectId: string, policy: StoredPolicy): void => {
    NodeFS.mkdirSync(privacyDirectory, { recursive: true, mode: 0o700 });
    const draft = `${policiesPath}.${process.pid}.tmp`;
    const stored = readPolicies();
    // What is not being changed stays: the policy and the folder's words are kept together.
    const next = { ...stored, [projectId]: { ...stored[projectId], ...policy } };
    NodeFS.writeFileSync(draft, JSON.stringify(next), { mode: 0o600 });
    NodeFS.renameSync(draft, policiesPath);
  };

  const locate = (
    file: DeidentifyFileRef,
    projectRoot: string | undefined,
  ): Located | DeidentificationError => {
    switch (file.kind) {
      case "workspace": {
        if (projectRoot === undefined) return refuse("missing");
        const absolutePath = withinFolder(projectRoot, file.path);
        if (absolutePath === undefined) return refuse("missing");
        return {
          namespace: file.projectId,
          layerPath: toPosix(NodePath.relative(NodePath.resolve(projectRoot), absolutePath)),
          absolutePath,
          name: NodePath.basename(absolutePath),
          canReveal: true,
        };
      }
      case "attachment": {
        // A sent attachment is reviewed as it was uploaded: the chat's stored file may be a
        // de-identified copy. The layer goes by the kept file's name, whatever name is given now.
        const original = originals().get(file.attachmentId);
        if (original !== undefined) {
          return {
            namespace: ATTACHMENT_NAMESPACE,
            layerPath: original,
            absolutePath: NodePath.join(originalsDirectory, original),
            name: NodePath.basename(file.name ?? original),
            canReveal: false,
          };
        }
        const absolutePath = resolveAttachmentPathById({
          attachmentsDir: sources.attachmentsDir,
          attachmentId: file.attachmentId,
        });
        if (absolutePath === null) return refuse("missing");
        const name = file.name === undefined ? NodePath.basename(absolutePath) : file.name;
        // The name a person gave decides the kind of file: it is stored under its id.
        const extension = NodePath.extname(name) || NodePath.extname(absolutePath);
        return {
          namespace: ATTACHMENT_NAMESPACE,
          layerPath: `${file.attachmentId}${extension.toLowerCase()}`,
          absolutePath,
          name: NodePath.basename(name),
          canReveal: false,
        };
      }
      case "staged": {
        if (!STAGED_ID.test(file.stagedId)) return refuse("missing");
        return {
          namespace: STAGED_NAMESPACE,
          layerPath: file.stagedId,
          absolutePath: NodePath.join(stagedDirectory, file.stagedId),
          name: NodePath.basename(file.name ?? file.stagedId),
          canReveal: false,
        };
      }
    }
  };

  const readSource = (located: Located): SourceFile => {
    if (formatOf(located.layerPath) === undefined) throw refuse("unsupported");
    let stat: NodeFS.Stats;
    try {
      stat = NodeFS.statSync(located.absolutePath);
    } catch (cause) {
      throw refuse("missing", cause);
    }
    if (!stat.isFile()) throw refuse("missing");
    if (stat.size > MAX_FILE_BYTES) throw refuse("tooLarge");
    try {
      return {
        path: located.layerPath,
        bytes: NodeFS.readFileSync(located.absolutePath),
        mtimeMs: stat.mtimeMs,
      };
    } catch (cause) {
      throw refuse("missing", cause);
    }
  };

  /**
   * The layer of a file as the file is now. A file that is as it was is not searched again; one
   * that changed is, and a layer that had been reviewed comes back `stale`.
   */
  const currentLayer = async (
    located: Located,
    source: SourceFile,
    context: DeidentifyContext & { readonly protectionProject?: string | undefined },
    options: { readonly rescan?: boolean | undefined } = {},
  ): Promise<DeidentificationLayer> => {
    const stored = store.read(located.namespace, located.layerPath);
    // Looking again is the same work as after a change: the hash on record is set aside.
    const existing =
      stored !== undefined && options.rescan === true ? { ...stored, fileHash: "" } : stored;
    const layer = await deidentifyFile(source, context, {
      projectId: located.namespace,
      existing,
      ...(existing === undefined
        ? { defaultMode: policyOf(context.protectionProject ?? located.namespace).defaultMode }
        : {}),
    });
    const settled =
      options.rescan === true && layer.reviewState === "stale"
        ? setReviewState(layer, "unreviewed")
        : layer;
    const scoped =
      (located.namespace === ATTACHMENT_NAMESPACE || located.namespace === STAGED_NAMESPACE) &&
      context.protectionProject !== undefined &&
      settled.protectionProject !== context.protectionProject
        ? { ...settled, protectionProject: context.protectionProject }
        : settled;
    throwIfCheckStopped();
    if (scoped !== stored) store.write(scoped);
    return scoped;
  };

  /** A file's layout is read once and asked for page by page: it is kept by what the file holds. */
  const layouts = new Map<string, Promise<OfficeLayout>>();
  const layoutOf = (source: SourceFile): Promise<OfficeLayout> => {
    const key = `${NodePath.extname(source.path).toLowerCase()}:${hashOfFile(source.bytes)}`;
    const kept = layouts.get(key);
    layouts.delete(key);
    const layout = kept ?? openOfficeLayout(source);
    layouts.set(key, layout);
    if (kept === undefined) {
      void layout.catch(() => layouts.delete(key));
      for (const oldest of [...layouts.keys()].slice(0, -LAYOUTS_KEPT)) layouts.delete(oldest);
    }
    return layout;
  };

  const previewOf = async (
    file: DeidentifyFileRef,
    source: SourceFile,
    layer: DeidentificationLayer,
    context: DeidentifyContext,
  ): Promise<DeidentifyPreview> => {
    switch (layer.family) {
      case "text":
        return { type: "text", text: source.bytes.toString("utf8") };
      case "image":
      case "pdf": {
        const sizes = await previewPageSizes(source, context);
        return {
          type: "pages",
          pages: sizes.map((size, index) => ({
            index,
            width: size.width,
            height: size.height,
            urls: pictureUrls(file, { type: "page", page: index }),
          })),
        };
      }
      case "csv":
      case "xlsx": {
        const sheets = await readSpreadsheet(source);
        const workbook = layer.family === "xlsx";
        // A chart that cannot be read is still listed as its text, with the rest beside the cells.
        const charts = workbook
          ? await readSpreadsheetCharts(source).catch(() => new Map<string, never>())
          : new Map<string, never>();
        const beside = workbook ? await readOfficeTexts(source) : [];
        // A chart is found on the sheet that shows it.
        const sheetOf = new Map<string, number>();
        sheets.forEach((sheet, index) => {
          for (const chart of charts.get(sheet.name) ?? []) sheetOf.set(chart.part, index + 1);
        });
        // How the cells look is for the eye only: a workbook whose styles cannot be read is
        // still shown, as the plain grid it would be without them.
        const looks = await readSpreadsheetLooks(source).catch(() => new Map<string, never>());
        return {
          type: "sheets",
          ...(beside.length === 0
            ? {}
            : {
                parts: beside.map((part) => ({
                  name: part.name,
                  role: part.role,
                  number: sheetOf.get(part.name) ?? numberOfPart(part.name),
                  text: part.text,
                })),
              }),
          sheets: sheets.map((sheet) => {
            const look = looks.get(sheet.name);
            return {
              name: sheet.name,
              columnCount: sheet.rows.reduce((most, row) => Math.max(most, row.cells.length), 0),
              rows: sheet.rows.slice(0, SHEET_PREVIEW_ROWS).map((row) => {
                const dressed = look?.rows.get(row.index);
                return dressed === undefined
                  ? row
                  : { ...row, styles: dressed.styles, shown: dressed.shown };
              }),
              rowCount: sheet.rows.length,
              ...(charts.has(sheet.name) ? { charts: charts.get(sheet.name) } : {}),
              ...(look === undefined
                ? {}
                : {
                    look: {
                      rtl: look.rtl,
                      widths: look.widths,
                      merges: look.merges,
                      styles: look.styles,
                    },
                  }),
            };
          }),
        };
      }
      case "docx":
      case "pptx": {
        const document = await readOfficeDocument(source, context);
        // A file whose layout cannot be read is still reviewed, as its text.
        const layout = await layoutOf(source).catch(() => undefined);
        const outline = layout?.outline;
        // Slides are numbered as they are shown, which the names of their parts need not follow.
        const shownAs = new Map<string, number>();
        if (outline?.type === "slides") {
          outline.slides.forEach((slide, index) => {
            shownAs.set(slide.part, index + 1);
            if (slide.notes !== null) shownAs.set(slide.notes, index + 1);
          });
        }
        return {
          type: "office",
          ...(outline === undefined ? {} : { outline }),
          parts: document.parts.map((part) => {
            // What is not a slide goes by the slide that shows it: a master, a chart, its workbook.
            const shownOn = layout?.shownOn.get(part.name);
            return {
              name: part.name,
              role: part.role,
              number:
                shownAs.get(part.name) ??
                (shownOn === undefined ? numberOfPart(part.name) : shownOn + 1),
              text: part.text,
            };
          }),
          media: document.media.map((media) => ({
            part: media.part,
            name: NodePath.basename(media.part),
            size:
              media.width === undefined || media.height === undefined
                ? null
                : { width: media.width, height: media.height },
            urls: pictureUrls(file, { type: "media", part: media.part }),
          })),
        };
      }
    }
  };

  /** The words a person's item marks, so the item can be found again after the file changes. */
  const wordsAt = async (source: SourceFile, target: ItemTarget): Promise<string | undefined> => {
    if (target.type === "text") {
      return source.bytes.toString("utf8").slice(target.start, target.end);
    }
    if (target.type === "xml") {
      const [part] = await readOfficeTexts(source, target.part);
      return part?.text.slice(target.start, target.end);
    }
    return undefined;
  };

  const applyChange = async (
    layer: DeidentificationLayer,
    change: DeidentifyLayerChange,
    source: SourceFile,
    fileChanged: boolean,
    context: DeidentifyContext,
    /** The folder the file belongs to, where it has one. */
    folder: string | undefined,
  ): Promise<DeidentificationLayer> => {
    switch (change.type) {
      case "setDefaultMode":
        return setDefaultMode(layer, change.mode);
      case "setItemAction":
        return setItemAction(layer, change.id, change.action);
      case "setValueAction":
        return setValueAction(layer, change.value, change.action);
      case "hideValue": {
        const phrase = change.phrase.trim();
        if (phrase.length < 3 || /[\r\n]/u.test(phrase)) throw refuse("invalid");
        // Words the person names are one value in any case.
        const value = valueKey(phrase, true);
        const { vault } = context.pseudonymizer;
        // What the words are: what the file already takes them for, or a name they are part of.
        const partOf = (item: LayerItem) =>
          item.preview !== undefined && valueKey(item.preview).split(" ").includes(value);
        const kind =
          layer.items.find((item) => valueOfItem(item) === value)?.kind ??
          layer.items.find(partOf)?.kind ??
          "OTHER";
        // The person's own: found in every file and message from now on, in any case.
        vault.pin(kind, phrase);
        vault.flush();
        // The later decision stands: the words leave this folder's list of what is never hidden.
        const words = neverHiddenIn(folder);
        const others = words.filter((word) => valueKey(word, true) !== value);
        if (folder !== undefined && others.length !== words.length) {
          writePolicy(folder, { neverHide: others });
        }
        const hiding =
          others.length === words.length
            ? context
            : {
                ...context,
                neverMask: (context.neverMask ?? []).filter(
                  (word) => valueKey(word, true) !== value,
                ),
              };
        // Looked for in this file at once, where no detector need have found it.
        const found = await deidentifyFile(source, hiding, {
          projectId: layer.projectId,
          existing: layer,
        });
        return setValueAction(found, value, change.action);
      }
      case "addItem": {
        const target = cleanTarget(change.target, layer.family);
        if (target === undefined) throw refuse("invalid");
        const preview = await wordsAt(source, target);
        if (preview !== undefined && preview.trim() === "") throw refuse("invalid");
        return addLayerItem(layer, manualItem({ target, action: change.action, preview }));
      }
      case "moveItem": {
        const item = layer.items.find((candidate) => candidate.id === change.id);
        const target = cleanTarget(change.target, layer.family);
        if (item === undefined || item.source !== "manual" || target === undefined) {
          throw refuse("invalid");
        }
        const moved: LayerItem = { ...item, target, replacement: undefined };
        return addLayerItem(layer, moved);
      }
      case "removeItem": {
        const item = layer.items.find((candidate) => candidate.id === change.id);
        // What was found stays on the list, where a person can keep it: only their own goes.
        return item?.source === "manual" ? removeLayerItem(layer, change.id) : layer;
      }
      case "setCoverUnreadMarks":
        return deidentifyFile(source, context, {
          projectId: layer.projectId,
          existing: { ...layer, coverUnreadMarks: change.on },
          refresh: true,
        });
      case "setReviewState":
        // A file that changed under the review is not approved by a click made before it did.
        return fileChanged && change.state === "reviewed"
          ? layer
          : setReviewState(layer, change.state);
    }
  };

  const statusOf = (
    located: Located,
    stamp: string | undefined,
    layer = store.read(located.namespace, located.layerPath),
  ): DeidentifyFileStatus => {
    if (layer === undefined) return "notScanned";
    let stat: NodeFS.Stats;
    try {
      stat = NodeFS.statSync(located.absolutePath);
    } catch {
      return "notScanned";
    }
    // A layer from before its kind of file was read as it is now has to be looked at again.
    if (!isLayerReadAsNow(layer) || !isProtectionCurrent(layer, stamp)) {
      return layer.reviewState === "unreviewed" ? "unreviewed" : "stale";
    }
    if (stat.mtimeMs === layer.fileMtimeMs) return layer.reviewState;
    let hash: string;
    try {
      hash = hashOfFile(NodeFS.readFileSync(located.absolutePath));
    } catch {
      return "notScanned";
    }
    if (hash === layer.fileHash) {
      // Saved again with nothing changed: remembered, so the file is not read on every listing.
      store.write({ ...layer, fileMtimeMs: stat.mtimeMs });
      return layer.reviewState;
    }
    return layer.reviewState === "unreviewed" ? "unreviewed" : "stale";
  };

  const listWorkspace = (
    projectId: string,
    root: string,
    stamp: string | undefined,
  ): { readonly files: ReadonlyArray<DeidentifyWorkspaceFile>; readonly truncated: boolean } => {
    const folder = NodePath.resolve(root);
    const files: Array<DeidentifyWorkspaceFile> = [];
    let truncated = false;
    const walk = (directory: string, depth: number): void => {
      if (truncated) return;
      let entries: ReadonlyArray<NodeFS.Dirent>;
      try {
        entries = NodeFS.readdirSync(directory, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries.toSorted((left, right) => left.name.localeCompare(right.name))) {
        if (entry.name.startsWith(".")) continue;
        const absolutePath = NodePath.join(directory, entry.name);
        if (entry.isDirectory()) {
          if (depth < WORKSPACE_DEPTH_LIMIT && !SKIPPED_FOLDERS.has(entry.name)) {
            walk(absolutePath, depth + 1);
          }
          continue;
        }
        const handler = entry.isFile() ? formatOf(entry.name) : undefined;
        if (handler === undefined) continue;
        if (files.length >= WORKSPACE_FILE_LIMIT) {
          truncated = true;
          return;
        }
        const layerPath = toPosix(NodePath.relative(folder, absolutePath));
        const layer = store.read(projectId, layerPath);
        files.push({
          path: layerPath,
          family: handler.family,
          status: statusOf(
            {
              namespace: projectId,
              layerPath,
              absolutePath,
              name: entry.name,
              canReveal: true,
            },
            stamp,
            layer,
          ),
          itemCount: layer?.items.filter((item) => item.action !== "keep").length ?? 0,
          listKept:
            layer?.items.filter((item) => item.rule === "keep" && item.action === "keep").length ??
            0,
          defaultMode: layer?.defaultMode ?? null,
        });
      }
    };
    walk(folder, 0);
    return { files, truncated };
  };

  const sweepStaged = (now: number): void => {
    let names: ReadonlyArray<string>;
    try {
      names = NodeFS.readdirSync(stagedDirectory);
    } catch {
      return;
    }
    const oldest = now - STAGED_MAX_AGE_MS;
    for (const name of names) {
      const path = NodePath.join(stagedDirectory, name);
      try {
        if (NodeFS.statSync(path).mtimeMs < oldest) {
          NodeFS.rmSync(path, { force: true });
          store.remove(STAGED_NAMESPACE, name);
        }
      } catch {
        // Gone already, or not ours to remove.
      }
    }
  };

  const attempt = <Result>(work: () => Promise<Result>) =>
    Effect.tryPromise({ try: (signal) => withProcessingCheck({ signal }, work), catch: failureOf });

  const located = Effect.fnUntraced(function* (file: DeidentifyFileRef) {
    const root = file.kind === "workspace" ? yield* sources.projectRoot(file.projectId) : undefined;
    const found = locate(file, root);
    return isRefusal(found) ? yield* found : found;
  });

  const folderOf = (file: DeidentifyFileRef, place?: Located): string | undefined =>
    file.projectId ??
    (place === undefined
      ? undefined
      : store.read(place.namespace, place.layerPath)?.protectionProject);

  /** The gateway's context with the words never hidden in a folder: its files keep them. */
  const contextNow = Effect.fnUntraced(function* (projectId?: string, attached = false) {
    const context = yield* sources.context;
    if (context === undefined) return yield* refuse("unavailable");
    // A word that has since become a value of a sealed file is no longer sent as written.
    const { vault } = context.pseudonymizer;
    const words = neverHiddenIn(attached ? undefined : projectId).filter(
      (word) => !vault.isSealedValue(word),
    );
    const choice = projectId === undefined ? undefined : policyOf(projectId).protection;
    const services = yield* Effect.context<never>();
    const onOcrFailure: DeidentifyContext["onOcrFailure"] = (event) => {
      context.onOcrFailure?.(event);
      Effect.runSyncWith(services)(Effect.logWarning("privacy OCR read failed", event));
    };
    return {
      ...context,
      ...(choice === undefined || projectId === undefined
        ? {}
        : { pseudonymizer: context.pseudonymizer.withProtection(choice, projectId) }),
      ...(projectId === undefined ? {} : { protectionProject: projectId }),
      ...(words.length === 0 ? {} : { neverMask: [...(context.neverMask ?? []), ...words] }),
      onOcrFailure,
    };
  });

  const inspect: DeidentificationService["Service"]["inspect"] = Effect.fn(
    "DeidentificationService.inspect",
  )(function* (input) {
    const place = yield* located(input.file);
    const context = yield* contextNow(folderOf(input.file, place), input.file.kind !== "workspace");
    return yield* attempt(() =>
      oneAtATime(place, async () => {
        const source = readSource(place);
        const layer = await currentLayer(place, source, context, { rescan: input.rescan });
        return {
          ok: true as const,
          name: place.name,
          canReveal: place.canReveal,
          layer: wireLayer(layer, context),
          preview: await previewOf(input.file, source, layer, context),
        };
      }),
    );
  });

  const found: DeidentificationService["Service"]["found"] = Effect.fn(
    "DeidentificationService.found",
  )(function* (input) {
    const place = yield* located(input.file);
    const context = yield* contextNow(folderOf(input.file, place), input.file.kind !== "workspace");
    return yield* attempt(() =>
      oneAtATime(place, async () => {
        const layer = await currentLayer(place, readSource(place), context, {
          rescan: input.rescan,
        });
        return { name: place.name, layer: wireLayer(layer, context) };
      }),
    );
  });

  const updateLayer: DeidentificationService["Service"]["updateLayer"] = Effect.fn(
    "DeidentificationService.updateLayer",
  )(function* (input) {
    const place = yield* located(input.file);
    const context = yield* contextNow(folderOf(input.file, place), input.file.kind !== "workspace");
    return yield* attempt(() =>
      oneAtATime(place, async () => {
        const source = readSource(place);
        const before = store.read(place.namespace, place.layerPath);
        let layer = await currentLayer(place, source, context);
        const fileChanged =
          before !== undefined &&
          (before.fileHash !== layer.fileHash ||
            !isLayerReadAsNow(before) ||
            !isProtectionCurrent(before, context.pseudonymizer.protectionStamp));
        for (const change of input.changes) {
          layer = await applyChange(
            layer,
            change,
            source,
            fileChanged,
            context,
            folderOf(input.file),
          );
        }
        store.write(layer);
        return wireLayer(layer, context);
      }),
    );
  });

  const officeLayout: DeidentificationService["Service"]["officeLayout"] = Effect.fn(
    "DeidentificationService.officeLayout",
  )(function* (input) {
    const place = yield* located(input.file);
    return yield* attempt(async () => {
      const layout = await layoutOf(readSource(place));
      const piece = await layout.piece(
        input.want.type === "pages"
          ? { ...input.want, count: Math.min(input.want.count, LAYOUT_PAGES_AT_ONCE) }
          : input.want,
      );
      if (piece === undefined) throw refuse("invalid");
      return { ok: true as const, ...piece };
    });
  });

  const preview: DeidentificationService["Service"]["preview"] = Effect.fn(
    "DeidentificationService.preview",
  )(function* (input) {
    const place = yield* located(input.file);
    const context = yield* contextNow(folderOf(input.file, place), input.file.kind !== "workspace");
    return yield* attempt(async () => {
      const source = readSource(place);
      if (input.view === "original") return previewPicture(source, input.place, context);
      const layer = store.read(place.namespace, place.layerPath);
      // A picture of the copy is only true of the file the layer was made from.
      if (
        layer === undefined ||
        layer.fileHash !== hashOfFile(source.bytes) ||
        !isLayerReadAsNow(layer)
      ) {
        throw refuse("invalid");
      }
      return previewPicture(source, input.place, context, layer.items);
    });
  });

  const redactedIn = (layer: DeidentificationLayer): ReadonlyArray<string> => [
    ...new Set(
      layer.items.flatMap((item) =>
        item.action === "redact" && item.preview !== undefined ? [item.preview] : [],
      ),
    ),
  ];

  const copyOf = async (
    place: Located,
    layer: DeidentificationLayer,
    source: SourceFile,
    context: DeidentifyContext,
  ): Promise<ReviewedCopy> => {
    // Named after the file as a person knows it: an attachment is stored under its id.
    const exported = await exportDeidentified({ ...source, path: place.name }, layer, context);
    store.write(exported.layer);
    return {
      bytes: exported.bytes,
      mediaType: exported.mediaType,
      fileName: exported.fileName,
      counts: exported.counts,
      redacted: redactedIn(layer),
    };
  };

  const exportCopy: DeidentificationService["Service"]["exportCopy"] = Effect.fn(
    "DeidentificationService.exportCopy",
  )(function* (file) {
    const place = yield* located(file);
    const context = yield* contextNow(folderOf(file, place), file.kind !== "workspace");
    return yield* attempt(() =>
      oneAtATime(place, async () => {
        const source = readSource(place);
        return copyOf(place, await currentLayer(place, source, context), source, context);
      }),
    );
  });

  const reviewedCopy: DeidentificationService["Service"]["reviewedCopy"] = Effect.fn(
    "DeidentificationService.reviewedCopy",
  )(function* (file, options) {
    const place = yield* located(file);
    const context = yield* contextNow(folderOf(file, place), file.kind !== "workspace");
    return yield* attempt(() =>
      oneAtATime(place, async () => {
        const stored = store.read(place.namespace, place.layerPath);
        if (stored === undefined || stored.reviewState !== "reviewed" || !isLayerReadAsNow(stored))
          return Option.none();
        const source = readSource(place);
        if (hashOfFile(source.bytes) !== stored.fileHash) return Option.none();
        // Brought up to the person's lists where they changed since: a word they hid after the
        // review is hidden here. A stale review must not stand in for a failed check.
        const layer =
          stored.rules === rulesStamp(context)
            ? stored
            : await currentLayer(place, source, context);
        if (layer.reviewState !== "reviewed") return Option.none();
        const alsoRedact = options?.alsoRedact;
        const moved =
          alsoRedact === undefined
            ? []
            : layer.items.filter(
                (item) =>
                  item.action === "mask" && item.preview !== undefined && alsoRedact(item.preview),
              );
        if (moved.length === 0) return Option.some(await copyOf(place, layer, source, context));
        // Made for one chat and not kept: the person's review of this file stays as they left it.
        const exported = await exportDeidentified(
          { ...source, path: place.name },
          {
            ...layer,
            items: layer.items.map((item) =>
              moved.includes(item) ? { ...item, action: "redact" as const } : item,
            ),
          },
          context,
        );
        return Option.some({
          bytes: exported.bytes,
          mediaType: exported.mediaType,
          fileName: exported.fileName,
          counts: exported.counts,
          redacted: redactedIn(layer),
        });
      }),
    );
  });

  const copyForChat: DeidentificationService["Service"]["copyForChat"] = Effect.fn(
    "DeidentificationService.copyForChat",
  )(function* (file, options) {
    // A file this service has no place for has no layer: it is made as any file nobody opened.
    const found = yield* Effect.option(located(file));
    if (Option.isNone(found)) return Option.none();
    const place = found.value;
    if (store.read(place.namespace, place.layerPath) === undefined) return Option.none();
    // From here the person has made choices about this file: a failure is a failure, never a
    // copy made without them.
    const context = yield* contextNow(folderOf(file, place), file.kind !== "workspace");
    return yield* attempt(() =>
      oneAtATime(place, async () => {
        if (store.read(place.namespace, place.layerPath) === undefined) return Option.none();
        const source = readSource(place);
        if (options?.fileHash !== undefined && hashOfFile(source.bytes) !== options.fileHash) {
          return Option.none();
        }
        const layer = await currentLayer(place, source, context);
        if (layer.reviewState !== "reviewed" && layer.warnings.length > 0) return Option.none();
        const alsoRedact = options?.alsoRedact;
        // Made for one chat and not kept: the person's layer stays as they left it.
        const forChat =
          alsoRedact === undefined
            ? layer
            : {
                ...layer,
                items: layer.items.map((item) =>
                  item.action === "mask" && item.preview !== undefined && alsoRedact(item.preview)
                    ? { ...item, action: "redact" as const }
                    : item,
                ),
              };
        const exported = await exportDeidentified(
          { ...source, path: place.name },
          forChat,
          context,
        );
        return Option.some({
          bytes: exported.bytes,
          mediaType: exported.mediaType,
          fileName: exported.fileName,
          counts: exported.counts,
          redacted: redactedIn(layer),
        });
      }),
    );
  });

  const decisions: DeidentificationService["Service"]["decisions"] = Effect.fn(
    "DeidentificationService.decisions",
  )(function* (projectId, attachedIds) {
    const root = yield* sources.projectRoot(projectId);
    // The person's lists are decisions about every file, opened here or not: when they change,
    // each file a chat was given is made again.
    const context = yield* Effect.option(contextNow(projectId));
    const lists = Option.isSome(context) ? rulesStamp(context.value) : undefined;
    const stampOf = (layer: DeidentificationLayer): string => {
      const scan = isLayerReadAsNow(layer) ? `s${layer.scan ?? 1}` : "rescan";
      const ink = layer.coverUnreadMarks === undefined ? "" : `:ink=${layer.coverUnreadMarks}`;
      const state =
        layer.reviewState === "reviewed" &&
        Option.isSome(context) &&
        !isProtectionCurrent(layer, context.value.pseudonymizer.protectionStamp)
          ? "stale"
          : layer.reviewState;
      const decided = `${state}:${layer.updatedAt}:${scan}${ink}`;
      return lists === undefined ? decided : `${decided}:${lists}`;
    };
    const attached = new Set(attachedIds ?? []);
    return (path: string) => {
      if (path.startsWith(ATTACHED_KEY_PREFIX)) {
        const attachmentId = path.slice(ATTACHED_KEY_PREFIX.length);
        if (!attached.has(attachmentId)) return undefined;
        // Only a file kept as it was uploaded is made again from a review: any other is made
        // from what the chat stores, as a file nobody opened.
        const original = originals().get(attachmentId);
        const layer =
          original === undefined ? undefined : store.read(ATTACHMENT_NAMESPACE, original);
        return layer === undefined
          ? lists === undefined
            ? undefined
            : "lists:" + lists
          : stampOf(layer);
      }
      const place = locate({ kind: "workspace", projectId, path }, root);
      if (isRefusal(place)) return undefined;
      const layer = store.read(place.namespace, place.layerPath);
      if (layer === undefined) return lists === undefined ? undefined : `lists:${lists}`;
      return stampOf(layer);
    };
  });

  const retainClaimedOriginal: DeidentificationService["Service"]["retainClaimedOriginal"] =
    Effect.fn("DeidentificationService.retainClaimedOriginal")(function* (input) {
      const failure = yield* Effect.sync(() => {
        try {
          // The same ending the pending upload's review is kept under.
          const extension = (
            NodePath.extname(input.name) || NodePath.extname(input.originalPath)
          ).toLowerCase();
          if (parseAttachmentUuid(input.finalId) === null || !SAFE_EXTENSION.test(extension)) {
            return undefined;
          }
          const name = `${input.finalId}${extension}`;
          // A file of a kind that is never reviewed, or too large to be, needs no second copy.
          if (formatOf(name) === undefined) return undefined;
          if (NodeFS.statSync(input.originalPath).size > MAX_FILE_BYTES) return undefined;
          NodeFS.mkdirSync(originalsDirectory, { recursive: true, mode: 0o700 });
          const target = NodePath.join(originalsDirectory, name);
          const draft = `${target}.${process.pid}.tmp`;
          try {
            NodeFS.copyFileSync(input.originalPath, draft);
            NodeFS.chmodSync(draft, 0o600);
            NodeFS.renameSync(draft, target);
          } catch (cause) {
            NodeFS.rmSync(draft, { force: true });
            throw cause;
          }
          originals().set(input.finalId, name);
          const reviewed = store.read(ATTACHMENT_NAMESPACE, `${input.pendingId}${extension}`);
          if (reviewed !== undefined) store.write({ ...reviewed, filePath: name });
          return undefined;
        } catch (cause) {
          return { cause };
        }
      });
      if (failure !== undefined) {
        yield* Effect.logWarning("An attachment could not be kept for review after sending.", {
          attachmentId: input.finalId,
          cause: failure.cause,
        });
      }
    });

  const removeClaimedOriginal: DeidentificationService["Service"]["removeClaimedOriginal"] =
    Effect.fn("DeidentificationService.removeClaimedOriginal")(function* (attachmentId) {
      yield* Effect.sync(() => {
        const name = originals().get(attachmentId);
        if (name === undefined) return;
        try {
          NodeFS.rmSync(NodePath.join(originalsDirectory, name), { force: true });
          store.remove(ATTACHMENT_NAMESPACE, name);
          originals().delete(attachmentId);
        } catch {
          // Still there: removed the next time the attachment is cleaned up.
        }
      });
    });

  const status: DeidentificationService["Service"]["status"] = Effect.fn(
    "DeidentificationService.status",
  )(function* (file) {
    const place = yield* located(file);
    const projectId = folderOf(file, place);
    return yield* attempt(async () =>
      statusOf(
        place,
        projectId === undefined
          ? undefined
          : protectionStamp(policyOf(projectId).protection, projectId),
      ),
    );
  });

  const reveal: DeidentificationService["Service"]["reveal"] = Effect.fn(
    "DeidentificationService.reveal",
  )(function* (file) {
    const place = yield* located(file);
    return place.canReveal ? yield* sources.reveal(place.absolutePath) : false;
  });

  const stage: DeidentificationService["Service"]["stage"] = Effect.fn(
    "DeidentificationService.stage",
  )(function* (name, bytes) {
    if (bytes.length === 0) return yield* refuse("unreadable");
    if (bytes.length > MAX_FILE_BYTES) return yield* refuse("tooLarge");
    const extension = NodePath.extname(name).toLowerCase();
    if (formatOf(name) === undefined) return yield* refuse("unsupported");
    const now = yield* Clock.currentTimeMillis;
    return yield* attempt(async () => {
      sweepStaged(now);
      const stagedId = `${NodeCrypto.randomUUID()}${extension}`;
      NodeFS.mkdirSync(stagedDirectory, { recursive: true, mode: 0o700 });
      NodeFS.writeFileSync(NodePath.join(stagedDirectory, stagedId), bytes, { mode: 0o600 });
      return stagedId;
    });
  });

  const rootOf = Effect.fnUntraced(function* (projectId: string) {
    const root = yield* sources.projectRoot(projectId);
    return root === undefined ? yield* refuse("missing") : root;
  });

  const workspace: DeidentificationService["Service"]["workspace"] = Effect.fn(
    "DeidentificationService.workspace",
  )(function* (projectId) {
    const root = yield* rootOf(projectId);
    return yield* attempt(async () => {
      const policy = policyOf(projectId);
      return {
        policy,
        ...listWorkspace(projectId, root, protectionStamp(policy.protection, projectId)),
      };
    });
  });

  const scanWorkspace: DeidentificationService["Service"]["scanWorkspace"] = Effect.fn(
    "DeidentificationService.scanWorkspace",
  )(function* (input) {
    const root = yield* rootOf(input.projectId);
    const context = yield* contextNow(input.projectId);
    return yield* attempt(async () => {
      const paths =
        input.paths ??
        listWorkspace(input.projectId, root, context.pseudonymizer.protectionStamp)
          .files.filter((file) => file.status === "notScanned" || file.status === "stale")
          .map((file) => file.path);
      await settleEach(paths, SCAN_CONCURRENCY, async (path) => {
        const place = locate({ kind: "workspace", projectId: input.projectId, path }, root);
        if (isRefusal(place)) return;
        await oneAtATime(place, async () => {
          await currentLayer(place, readSource(place), context);
        });
      });
      const policy = policyOf(input.projectId);
      return {
        policy,
        ...listWorkspace(
          input.projectId,
          root,
          protectionStamp(policy.protection, input.projectId),
        ),
      };
    });
  });

  const policy: DeidentificationService["Service"]["policy"] = Effect.fn(
    "DeidentificationService.policy",
  )(function* (input) {
    return yield* Effect.sync(() => {
      const current = policyOf(input.projectId);
      if (input.policy === undefined) return current;
      const next: DeidentifyPolicy = {
        ...current,
        ...(input.policy.protection === undefined ? {} : { protection: input.policy.protection }),
        defaultMode: input.policy.defaultMode ?? current.defaultMode,
        requireReviewBeforeAi: input.policy.requireReviewBeforeAi ?? current.requireReviewBeforeAi,
        alwaysReviewBeforeSend:
          input.policy.alwaysReviewBeforeSend ?? current.alwaysReviewBeforeSend,
      };
      writePolicy(input.projectId, next);
      return next;
    });
  });

  const rules: DeidentificationService["Service"]["rules"] = Effect.fn(
    "DeidentificationService.rules",
  )(function* (input) {
    const { projectId, change } = input;
    if ((yield* sources.projectRoot(projectId)) === undefined) {
      return { ok: false as const, reason: "missing" as const };
    }
    if (change === undefined) return { ok: true as const, neverHide: neverHiddenIn(projectId) };
    const context = yield* sources.context;
    if (context === undefined) return { ok: false as const, reason: "unavailable" as const };
    const phrase = change.phrase.trim();
    const value = valueKey(phrase, true);
    if (change.type === "neverHide") {
      const reason = yield* Effect.promise(() =>
        neverHideRefusal(context.pseudonymizer.vault, phrase),
      );
      if (reason !== undefined) return { ok: false as const, reason };
    }
    // Read after the check, and written in the same step: a change made meanwhile is kept.
    return yield* Effect.sync(() => {
      const others = neverHiddenIn(projectId).filter((word) => valueKey(word, true) !== value);
      const neverHide = change.type === "neverHide" ? [...others, phrase] : others;
      writePolicy(projectId, { neverHide });
      return { ok: true as const, neverHide };
    });
  });

  const neverHidden: DeidentificationService["Service"]["neverHidden"] = Effect.fn(
    "DeidentificationService.neverHidden",
  )(function* (projectId) {
    const context = yield* sources.context;
    const sealed = (word: string) => context?.pseudonymizer.vault.isSealedValue(word) === true;
    return yield* Effect.sync(() => neverHiddenIn(projectId).filter((word) => !sealed(word)));
  });

  return DeidentificationService.of({
    rules,
    neverHidden,
    inspect,
    found,
    updateLayer,
    officeLayout,
    preview,
    exportCopy,
    reveal,
    stage,
    workspace,
    scanWorkspace,
    policy,
    status,
    reviewedCopy,
    copyForChat,
    decisions,
    retainClaimedOriginal,
    removeClaimedOriginal,
  });
});

/** The service over the sources it is given: what tests build on. */
export const layerWithSources = Layer.effect(DeidentificationService, make);

const layerSources = Layer.effect(
  DeidentificationSources,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const privacy = yield* PrivacyGateway.PrivacyGateway;
    const projects = yield* ProjectStore.ProjectStoreV2;
    const launcher = yield* ExternalLauncher.ExternalLauncher;
    return DeidentificationSources.of({
      stateDir: config.stateDir,
      attachmentsDir: config.attachmentsDir,
      context: privacy.deidentifyContext,
      projectRoot: Effect.fn("DeidentificationSources.projectRoot")(function* (projectId: string) {
        const found = yield* projects
          .get(ProjectId.make(projectId))
          .pipe(Effect.orElseSucceed(() => Option.none()));
        return Option.isSome(found) ? found.value.workspaceRoot : undefined;
      }),
      reveal: Effect.fn("DeidentificationSources.reveal")(function* (path: string) {
        return yield* launcher
          .launchEditor({ cwd: path, editor: "file-manager", reveal: true })
          .pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          );
      }),
    });
  }),
);

export const layer = layerWithSources.pipe(Layer.provide(layerSources));
