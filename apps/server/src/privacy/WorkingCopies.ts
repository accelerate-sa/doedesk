// oxlint-disable effecttsgo/node-builtin-import -- The working copy and its confinement use native filesystem paths and synchronous checks.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  type ChatAttachment,
  type ChatPrivacyMode,
  type DeidentifyProtection,
  ProjectId,
  type RuntimeMode,
  ThreadId,
  WorkingCopyError,
  pastedSecretReferenceFiles,
  type WorkingCopyHeldChange,
  type WorkingCopyHeldPreview,
  type WorkingCopyHeldPreviewRequest,
  type WorkingCopySettledChange,
  type WorkingCopyStatus,
  type WorkingCopyUpdateRequest,
} from "@t3tools/contracts";
import {
  advanceSnapshot,
  applyConfigChanges,
  assertConfinable,
  type AppliedChange,
  type AttachedFile,
  attachedKey,
  type CarriedSnapshot,
  changedFile,
  type ConfigChange,
  type CopyDisplay,
  type CopyManifest,
  CopyMissingError,
  CopyPlaceError,
  CopyUnavailableError,
  type DeidentifyContext,
  diffCarriedEntries,
  heldChanges,
  makeCopyDisplay,
  makeMaskingCore,
  maskForCopy,
  MaskingRefusedError,
  neutralCopyRoot,
  newCopyPlace,
  NOTICE_FILE,
  noticeText,
  previewHeld,
  readManifest,
  recoverWriteBack,
  REDACTED_LABEL,
  removeCopy,
  resolveHeld,
  removeUnusedCopyRoot,
  restoredBytes,
  restoreInPlace,
  sweepCarriedConfig,
  sweepCopyPlaces,
  syncCopy,
  trackedCarriedConfig,
  untrackCarriedConfig,
  writeBack,
  withProcessingCheck,
} from "@t3tools/privacy-gateway";
import type { WorkingCopy } from "@t3tools/provider-core/server/workingCopy";
import { setWorkingCopyLookup } from "@t3tools/provider-core/server/workingCopy";
import { collectComposerInlineTokens } from "@t3tools/shared/composerInlineTokens";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import { resolveAttachmentPath } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as Deidentification from "./DeidentificationService.ts";
import * as PrivacyGateway from "./PrivacyGateway.ts";
import { windowsLauncher as resolveWindowsLauncher } from "./ToolConfinement.ts";

/** What the service needs from the rest of the server. Tests give their own. */
export class WorkingCopySources extends Context.Service<
  WorkingCopySources,
  {
    /** Where each chat's selection and manifest are kept: on this computer, beside the vault. */
    readonly stateDir: string;
    /** Where copies are made. Its path names no account, client or project. */
    readonly copyRoot: string;
    /** Windows: the app's launcher, which makes `copyRoot` private without PowerShell. */
    readonly windowsLauncher?: string | undefined;
    readonly attachmentsDir: string;
    /** How a chat of this provider, and of this instance of it, is carried now. */
    readonly masking: (
      driver: string,
      instanceId?: string,
    ) => Effect.Effect<PrivacyGateway.ChatMasking>;
    /** The detector, the vault and the reader. Undefined while privacy is not set up. */
    readonly context: Effect.Effect<DeidentifyContext | undefined>;
    /**
     * A file as the person decided in the Studio it goes to a chat, when they opened it there,
     * and the values they chose to redact in it. `alsoRedact`: true for a value this chat redacts.
     */
    readonly reviewed: (file: {
      readonly projectId: string;
      /** The path in the project's folder, or `attachedKey(id)` for an attached file. */
      readonly path: string;
      /** An attached file's own name. */
      readonly name?: string | undefined;
      /** The hash of the bytes about to be copied: a worktree's file may not be the project's. */
      readonly fileHash?: string | undefined;
      readonly alsoRedact: (value: string) => boolean;
    }) => Effect.Effect<
      { readonly bytes: Buffer; readonly redacted: ReadonlyArray<string> } | undefined,
      // The person made choices about the file and they could not be carried out: the file is
      // withheld, never made by detection alone.
      Deidentification.DeidentificationError
    >;
    /**
     * For a project's files, a stamp of what the person decided about each in the Studio, which
     * changes when their decisions do and starts with `reviewed:` for a confirmed review. The
     * attached files named by id are answered for too, each by `attachedKey(id)`.
     */
    readonly decisions?: (
      projectId: string,
      attachedIds?: ReadonlyArray<string>,
    ) => Effect.Effect<(path: string) => string | undefined>;
    /** The words the person said are never hidden in a folder: sent as written in its chats. */
    readonly protection?: (projectId: string) => Effect.Effect<DeidentifyProtection | undefined>;
    readonly neverHidden?: (projectId: string) => Effect.Effect<ReadonlyArray<string>>;
    /** The folder of a project, for a chat that has not been sent yet. */
    readonly projectRoot?: (projectId: string) => Effect.Effect<string | undefined>;
    /** Counts, for the turn's record, what was done for a chat. */
    readonly noteTurn: (
      threadId: string,
      part: {
        readonly replaced?: ReadonlyArray<string>;
        readonly refused?: number;
        readonly withheld?: number;
        readonly removed?: boolean;
      },
    ) => Effect.Effect<void>;
  }
>()("t3/privacy/WorkingCopies/WorkingCopySources") {}

/** What a turn in a copy came to, for its record. */
export interface CopyTurn {
  /** Files in the copy during the turn. */
  readonly files: number;
  /** Changes carried to the person's folder after it, and changes that were held. */
  readonly carried: number;
  readonly held: number;
}

export const CheckCurrent = Context.Reference<Effect.Effect<boolean | null> | null>(
  "doedesk/privacy/CheckCurrent",
  { defaultValue: () => null },
);

export const TurnCheck = Context.Reference<Parameters<typeof withProcessingCheck>[0] | null>(
  "doedesk/privacy/TurnCheck",
  { defaultValue: () => null },
);

const checking = Effect.gen(function* () {
  const check = yield* TurnCheck;
  return <T>(signal: AbortSignal, work: (signal: AbortSignal) => Promise<T>) => {
    if (check === null) return withProcessingCheck({ signal }, () => work(signal));
    const combined = AbortSignal.any([signal, check.signal]);
    return withProcessingCheck({ ...check, signal: combined }, () => work(combined));
  };
});

export class WorkingCopies extends Context.Service<
  WorkingCopies,
  {
    /**
     * The copy this chat's agent works in, made when there is none and made anew when the chat's
     * mode changed. Undefined when the chat works in the person's own folder: it is unmasked, or
     * masking is off. Fails, so that the turn is not sent, for a Masked or Redacted chat of a
     * provider whose program cannot be kept in a copy on this computer.
     */
    readonly placeFor: (input: {
      readonly threadId: ThreadId;
      readonly projectId: string;
      /** The person's folder the chat belongs to. Null for a chat that has none. */
      readonly real: string | null;
      readonly mode: ChatPrivacyMode;
      readonly driver: string;
      readonly instanceId?: string | undefined;
      /**
       * The permission mode the turn starts in. In `approval-required` what the agent does
       * waits for the person; in any other it is carried to their folder when the turn ends.
       */
      readonly runtimeMode?: RuntimeMode | undefined;
      /**
       * The chat this one was forked from. A fork goes on with its source's conversation, so its
       * first copy holds what the person had given the source. Never more than that.
       */
      readonly forkedFrom?: string | undefined;
    }) => Effect.Effect<WorkingCopy | undefined, WorkingCopyError>;
    /** The copy a chat works in now, without making one. */
    readonly ofThread: (threadId: string) => WorkingCopy | undefined;
    readonly noteCheck: (
      threadId: ThreadId,
      runId: string,
      check?: WorkingCopyStatus["check"],
    ) => void;
    /**
     * Before a message is handed to the agent: puts what it attaches and mentions into the copy,
     * brings the copy up to the person's folder, and returns the message as the agent is given
     * it. A chat with no copy gets its text back unchanged.
     */
    readonly prepareTurn: (input: {
      readonly threadId: ThreadId;
      readonly text: string;
      readonly attachments: ReadonlyArray<ChatAttachment>;
      /**
       * The chat whose agent sent the message, for a chat an agent started. Its helper is given
       * the files the person added to it, and no others: an agent cannot add a file by itself.
       */
      readonly fromThreadId?: string | undefined;
    }) => Effect.Effect<{ readonly text: string; readonly inCopy: boolean }, WorkingCopyError>;
    /** Any other text of the person's on its way to the agent, masked for the chat's mode. */
    readonly maskText: (
      threadId: ThreadId,
      text: string,
    ) => Effect.Effect<string, WorkingCopyError>;
    /**
     * What a tool of the app's own is run with: the agent wrote stand-ins, the tool runs on this
     * computer with the values. A sealed value's stand-in stays, as the sealed tools work by it.
     */
    readonly forTool: <T>(threadId: string, value: T) => T;
    /**
     * What a tool of the app's own returned, as the agent is given it: every string checked and
     * masked for the chat's mode. A chat with no copy gets the value back unchanged.
     */
    readonly maskDeep: <T>(threadId: ThreadId, value: T) => Effect.Effect<T, WorkingCopyError>;
    /** Turns what the agent reported into what the person reads. Undefined for a chat with no copy. */
    readonly display: (threadId: string) => CopyDisplay | undefined;
    /**
     * After a turn: carries what the agent did to the person's folder. Done once for a run,
     * whoever asks first; a later call for the same run answers the same.
     */
    readonly finishTurn: (threadId: ThreadId, runId: string) => Effect.Effect<CopyTurn | undefined>;
    readonly status: (threadId: ThreadId) => Effect.Effect<WorkingCopyStatus>;
    readonly update: (
      input: WorkingCopyUpdateRequest,
    ) => Effect.Effect<WorkingCopyStatus, WorkingCopyError>;
    /** One held change as text with the person's real values: their file now, and as it would be. */
    readonly heldPreview: (
      input: WorkingCopyHeldPreviewRequest,
    ) => Effect.Effect<WorkingCopyHeldPreview, WorkingCopyError>;
    /**
     * Removes the copies of chats that are gone: `exists` says whether a chat still is. Also
     * removes the copy folders this server made that no chat uses. Returns the chats removed.
     */
    readonly sweep: (
      exists: (threadId: ThreadId) => Effect.Effect<boolean>,
    ) => Effect.Effect<ReadonlyArray<string>>;
    /**
     * After a server start: shows the person what a turn that was running when the server
     * stopped left in its copy. Nothing of it is carried; each change waits for them.
     */
    readonly settleStopped: Effect.Effect<void>;
    /**
     * Waits for the next chat in which something reached the person's folder after its turn had
     * ended: a held change they applied, or a version they saved as a new file. Whoever takes
     * it takes the turn's checkpoint again.
     */
    readonly nextCarriedLater: Effect.Effect<ThreadId>;
    /** Removes a chat's copy and all that is kept about it. The person's folder is not touched. */
    readonly discard: (threadId: ThreadId) => Effect.Effect<void>;
    /**
     * Values the person redacted in a file they gave this chat. Redacting is a decision about
     * the value in the chat: from now on it is redacted in every file and message the chat's
     * agent is given, and never put back in what the person is shown of its replies.
     */
    readonly noteRedacted: (threadId: string, values: ReadonlyArray<string>) => void;
    /** Remembers the working folder a provider conversation of the chat was started in. */
    readonly noteConversation: (threadId: string, nativeId: string, cwd: string) => void;
    /**
     * True when this conversation was held in another working folder than `cwd`: the chat's mode
     * changed since. Its history holds what that folder held, so it is not resumed here.
     */
    readonly conversationMoved: (threadId: string, nativeId: string, cwd: string | null) => boolean;
    readonly changes: Stream.Stream<{ readonly threadId: ThreadId; readonly revision: number }>;
  }
>()("t3/privacy/WorkingCopies") {}

interface CopyState {
  readonly threadId: string;
  readonly projectId: string;
  readonly real: string;
  /** Null while the chat works in the person's own folder. */
  readonly mode: "masked" | "redacted" | null;
  readonly work: string | null;
  readonly temp: string | null;
  /** What the person added, as paths in their folder. Kept while the chat is unmasked too. */
  readonly selection: ReadonlyArray<string>;
  readonly attached: ReadonlyArray<AttachedFile>;
  /** The copy each provider conversation of this chat was started in, or `IN_REAL_FOLDER`. */
  readonly conversations: Readonly<Record<string, string>>;
  /** True when the chat's last turn started in the mode that asks before anything is changed. */
  readonly approval?: boolean;
  /** True from a turn's start until its work was carried or held. Still true after a crash. */
  readonly running?: boolean;
  /**
   * Set, as a time in milliseconds, for a chat the person chose files for and has not sent: it
   * has no copy yet. Cleared at its first turn.
   */
  readonly draftAt?: number;
}

/**
 * The agent program's reusable settings, skills and instructions in a chat: where the person
 * keeps them, the chat's copy of them, and what they held when last carried or settled.
 */
interface ConfigState {
  readonly hostRoot: string;
  /** The same as `hostRoot` for a program that writes them in the person's folder itself. */
  readonly insideRoot: string;
  readonly entries: ReadonlyArray<string>;
  readonly snapshot: CarriedSnapshot;
  /** Changes to them that wait for the person, as found when the last turn ended. */
  readonly pending: ReadonlyArray<{
    readonly id: string;
    readonly path: string;
    readonly kind: ConfigChange["kind"];
  }>;
}

/** A held change the person settled, kept for the other devices that show the chat. */
type Settled = WorkingCopySettledChange;

const STATE_FILE = "state.json";
/** The values the person redacted in the chat. Real values: kept like the vault, on this computer. */
const REDACTED_FILE = "redacted.json";
const WHOLE_STAND_IN = /^DOE_[A-Z][A-Z0-9]*_[A-HJ-NP-Z2-9]{5}$/u;
const STAND_IN = /DOE_[A-Z][A-Z0-9]*_[A-HJ-NP-Z2-9]{5}/gu;
/** Which server's copies these are, kept beside them: a sweep removes no other server's. */
const OWNER_FILE = "owner";
/** Recorded for a conversation that was started in the person's own folder. */
const IN_REAL_FOLDER = "";
const MAX_WITHHELD_LISTED = 50;
const MAX_FINISHED_RUNS = 256;
const MAX_CONVERSATIONS = 64;
const SETTLED_FILE = "settled.json";
const CONFIG_FILE = "config.json";
/** Starts the id of a held change to the agent program's own settings, which is no copy's file. */
const CONFIG_ID = "config:";
const MAX_CONFIG_PREVIEW = 200_000;

const configId = (path: string): string =>
  `${CONFIG_ID}${NodeCrypto.createHash("sha256").update(path).digest("hex").slice(0, 32)}`;

/** A settings file as the person is shown it: by its place in their home folder. */
const shownConfigPath = (hostRoot: string, path: string): string => {
  const file = NodePath.join(hostRoot, ...path.split("/"));
  const within = NodePath.relative(NodeOS.homedir(), file);
  return within.startsWith("..") || NodePath.isAbsolute(within)
    ? posix(file)
    : `~/${posix(within)}`;
};

const textOrNull = (bytes: Buffer | undefined): string | null => {
  if (bytes === undefined || bytes.includes(0)) return null;
  return bytes.toString("utf8");
};
const MAX_SETTLED = 50;
/** A chat never sent keeps what was chosen for it this long, and no longer. */
const DRAFT_KEPT_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_DRAFTS = 100;

const posix = (path: string): string => path.split(NodePath.sep).join("/");

/** A path the person named, as a path inside their folder, or undefined when it lies outside. */
const insideFolder = (real: string, path: string): string | undefined => {
  const relative = NodePath.relative(real, NodePath.resolve(real, path));
  if (relative.startsWith("..") || NodePath.isAbsolute(relative)) return undefined;
  return posix(relative);
};

const SENTENCE_PUNCTUATION = /[.,;:!?)\]}'"]$/u;

/**
 * The file or folder a mention names, as a path inside the person's folder, and where the
 * mention ends in the text. A typed mention runs to the next space, so one that ends a sentence
 * carries its punctuation ("@notes.md."): when no such file exists, the punctuation is the
 * sentence's. A quoted mention and one picked from the menu say exactly where they end.
 */
const mentionedPath = (
  real: string,
  token: { readonly value: string; readonly source: string; readonly end: number },
): { readonly inside: string; readonly end: number } | undefined => {
  const typed = token.source.startsWith("@") && !token.source.startsWith('@"');
  // The folder itself: `@.` or `@./`, and nothing a sentence's punctuation could be cut down to.
  const whole = /^\.\/?([.,;:!?)\]}'"]?)$/u.exec(token.value);
  if (whole !== null && (typed || whole[1] === "")) {
    return { inside: "", end: token.end - (whole[1]?.length ?? 0) };
  }
  for (let value = token.value; value !== ""; value = value.slice(0, -1)) {
    const inside = insideFolder(real, value);
    if (inside !== undefined && inside !== "" && NodeFS.existsSync(NodePath.join(real, inside))) {
      return { inside, end: token.end - (token.value.length - value.length) };
    }
    if (!typed || !SENTENCE_PUNCTUATION.test(value)) return undefined;
  }
  return undefined;
};

/** The stand-ins the copy's text files hold, each once: what was replaced in what the agent sees. */
const standInsOf = (manifest: CopyManifest | undefined, known: (token: string) => boolean) => {
  const found = new Set<string>();
  for (const entry of manifest?.entries ?? []) {
    for (const segment of entry.segments ?? []) {
      for (const token of segment.replacement.match(/DOE_[A-Z][A-Z0-9]*_[A-HJ-NP-Z2-9]{5}/gu) ??
        []) {
        if (known(token)) found.add(token);
      }
    }
  }
  return [...found];
};

/** Every stand-in the vault can turn back, written as a redaction label, in every string. */
const redactDeep = <T>(value: T, redacted: (token: string) => boolean): T => {
  if (typeof value === "string") {
    return value.replace(/DOE_[A-Z][A-Z0-9]*_[A-HJ-NP-Z2-9]{5}/gu, (token) =>
      redacted(token) ? REDACTED_LABEL : token,
    ) as T;
  }
  if (Array.isArray(value)) return value.map((child) => redactDeep(child, redacted)) as T;
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, redactDeep(child, redacted)]),
    ) as T;
  }
  return value;
};

const copyStateFolders = (stateDir: string) => {
  const folders = NodeFS.readdirSync(stateDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  // A thread id is not a path segment (e.g. mcp:… on Windows). Only reuse old
  // names seen verbatim on disk: held edits and redactions must follow the chat.
  const legacy = new Set(folders.filter((name) => !/^~[a-f0-9]{32}$/iu.test(name)));
  const nameOf = (threadId: string) =>
    legacy.has(threadId)
      ? threadId
      : "~" +
        NodeCrypto.createHash("sha256").update(threadId, "utf16le").digest("hex").slice(0, 32);
  const stored = folders.flatMap((name) => {
    try {
      const state = JSON.parse(
        NodeFS.readFileSync(NodePath.join(stateDir, name, STATE_FILE), "utf8"),
      ) as CopyState;
      return typeof state.threadId === "string" && nameOf(state.threadId) === name ? [state] : [];
    } catch {
      // Not a chat's folder, or unreadable: the chat starts with an empty copy.
      return [];
    }
  });
  return { stored, folderOf: (threadId: string) => NodePath.join(stateDir, nameOf(threadId)) };
};

const make = Effect.gen(function* () {
  const sources = yield* WorkingCopySources;
  const locks = yield* KeyedLock.make<string>();
  const changes = yield* PubSub.sliding<{ readonly threadId: ThreadId; readonly revision: number }>(
    64,
  );
  const carriedLater = yield* Queue.sliding<ThreadId>(64);
  const states = new Map<string, CopyState>();
  const byWork = new Map<string, CopyState>();
  const owner = (() => {
    const file = NodePath.join(sources.stateDir, OWNER_FILE);
    try {
      return NodeFS.readFileSync(file, "utf8");
    } catch {
      const made = NodeCrypto.randomBytes(16).toString("hex");
      NodeFS.mkdirSync(sources.stateDir, { recursive: true, mode: 0o700 });
      NodeFS.writeFileSync(file, made, { mode: 0o600 });
      return made;
    }
  })();
  const checks = new Map<string, NonNullable<WorkingCopyStatus["check"]>>();
  const progress = new Map<string, { readonly done: number; readonly total: number }>();
  const finished = new Map<string, CopyTurn | undefined>();
  const turnFiles = new Map<string, number>();
  let revision = 0;

  const { stored, folderOf } = copyStateFolders(sources.stateDir);
  const changed = (threadId: string): void => {
    revision += 1;
    PubSub.publishUnsafe(changes, { threadId: ThreadId.make(threadId), revision });
  };
  const copyOf = (state: CopyState | undefined): WorkingCopy | undefined =>
    state === undefined || state.mode === null || state.work === null || state.temp === null
      ? undefined
      : {
          work: state.work,
          temp: state.temp,
          real: state.real,
          mode: state.mode,
          threadId: state.threadId,
        };
  const keep = (state: CopyState): CopyState => {
    const before = states.get(state.threadId);
    if (before?.work != null) byWork.delete(before.work);
    states.set(state.threadId, state);
    if (state.work !== null && state.mode !== null) byWork.set(state.work, state);
    NodeFS.mkdirSync(folderOf(state.threadId), { recursive: true, mode: 0o700 });
    const file = NodePath.join(folderOf(state.threadId), STATE_FILE);
    NodeFS.writeFileSync(`${file}.tmp`, JSON.stringify(state), { mode: 0o600 });
    NodeFS.renameSync(`${file}.tmp`, file);
    return state;
  };

  /** Chats whose turn was running when the server last stopped: nobody looked at its work. */
  const stopped = new Set<string>();
  for (const state of stored) {
    states.set(state.threadId, state);
    if (state.work !== null && state.mode !== null) byWork.set(state.work, state);
    if (state.running === true) stopped.add(state.threadId);
  }
  setWorkingCopyLookup({
    byFolder: (cwd) => copyOf(byWork.get(cwd)),
    byThread: (threadId) => copyOf(states.get(threadId)),
  });

  const redactedByChat = new Map<string, Set<string>>();
  const redactedValuesOf = (threadId: string): Set<string> => {
    let values = redactedByChat.get(threadId);
    if (values === undefined) {
      values = new Set();
      try {
        const stored: unknown = JSON.parse(
          NodeFS.readFileSync(NodePath.join(folderOf(threadId), REDACTED_FILE), "utf8"),
        );
        if (Array.isArray(stored)) {
          for (const value of stored) if (typeof value === "string") values.add(value);
        }
      } catch {
        // Nothing redacted in this chat yet.
      }
      redactedByChat.set(threadId, values);
    }
    return values;
  };
  /** Adds to what is redacted in a chat. True when something was new. */
  const addRedacted = (threadId: string, found: ReadonlyArray<string>): boolean => {
    const values = redactedValuesOf(threadId);
    const before = values.size;
    for (const value of found) if (value !== "") values.add(value);
    if (values.size === before) return false;
    NodeFS.mkdirSync(folderOf(threadId), { recursive: true, mode: 0o700 });
    const file = NodePath.join(folderOf(threadId), REDACTED_FILE);
    NodeFS.writeFileSync(`${file}.tmp`, JSON.stringify([...values]), { mode: 0o600 });
    NodeFS.renameSync(`${file}.tmp`, file);
    return true;
  };
  /**
   * What is redacted in a chat, by value and by stand-in. A value spelled another way has the
   * same stand-in in the vault, so it is found by that too. Undefined: nothing is.
   */
  const redactionOf = (threadId: string, vault: DeidentifyContext["pseudonymizer"]["vault"]) => {
    const values = redactedValuesOf(threadId);
    if (values.size === 0) return undefined;
    const tokens = new Set(
      [...values]
        .map((value) => vault.maskKnown(value))
        .filter((text) => WHOLE_STAND_IN.test(text)),
    );
    const hasToken = (token: string): boolean => {
      const value = vault.resolve(token);
      return tokens.has(token) || (value !== undefined && values.has(value));
    };
    return {
      key: NodeCrypto.createHash("sha256")
        .update([...values].toSorted().join("\u0000"))
        .digest("hex")
        .slice(0, 16),
      has: (value: string): boolean => values.has(value) || tokens.has(vault.maskKnown(value)),
      hasToken,
      /** A text handed to the agent, with every stand-in of a redacted value as the label. */
      inText: (text: string): string =>
        text.replace(STAND_IN, (token) => (hasToken(token) ? REDACTED_LABEL : token)),
    };
  };

  const fail = (threadId: string, reason: WorkingCopyError["reason"], cause?: unknown) =>
    new WorkingCopyError({
      threadId: ThreadId.make(threadId),
      reason,
      ...(cause === undefined ? {} : { cause }),
    });

  const configs = new Map<string, ConfigState | null>();
  const storedConfig = (threadId: string): ConfigState | undefined => {
    const known = configs.get(threadId);
    if (known !== undefined) return known ?? undefined;
    let stored: ConfigState | null = null;
    try {
      stored = JSON.parse(
        NodeFS.readFileSync(NodePath.join(folderOf(threadId), CONFIG_FILE), "utf8"),
      ) as ConfigState;
    } catch {
      // Nothing kept for this chat's program yet.
    }
    configs.set(threadId, stored);
    return stored ?? undefined;
  };
  const keepConfig = (threadId: string, config: ConfigState): void => {
    configs.set(threadId, config);
    NodeFS.mkdirSync(folderOf(threadId), { recursive: true, mode: 0o700 });
    const file = NodePath.join(folderOf(threadId), CONFIG_FILE);
    NodeFS.writeFileSync(`${file}.tmp`, JSON.stringify(config), { mode: 0o600 });
    NodeFS.renameSync(`${file}.tmp`, file);
  };
  /**
   * What is kept goes on while the program is started from the same two folders: a start in
   * between took its own snapshot, which would count a change still waiting as already there.
   */
  const configOf = (state: CopyState): ConfigState | undefined => {
    const kept = storedConfig(state.threadId);
    const started = state.work === null ? undefined : trackedCarriedConfig(state.work);
    if (started === undefined) return kept;
    return kept !== undefined &&
      kept.hostRoot === started.hostRoot &&
      kept.insideRoot === started.insideRoot
      ? { ...kept, entries: started.entries }
      : { ...started, pending: [] };
  };
  const heldConfig = (threadId: string): ReadonlyArray<WorkingCopyHeldChange> => {
    const config = storedConfig(threadId);
    return (config?.pending ?? []).map((change) => ({
      id: change.id,
      kind: change.kind === "added" ? "created" : change.kind === "modified" ? "edited" : "deleted",
      path: shownConfigPath(config?.hostRoot ?? "", change.path),
      from: null,
      reason: "approval",
      appliable: true,
      savable: false,
    }));
  };
  /** A masked chat's stand-ins become the person's values in their own folder, as in write-back. */
  const restorerOf = (copy: WorkingCopy, context: DeidentifyContext) => {
    if (copy.mode !== "masked") return (text: string): string => text;
    const core = makeMaskingCore({ pseudonymizer: context.pseudonymizer });
    return (text: string): string => core.restore(text);
  };
  /**
   * After a turn: what the program changed of its own reusable settings, skills and instructions.
   * A chat that does not ask first carries it to the person's folder, as the program does by
   * itself outside DoeDesk. A chat that asks first holds each change beside the copy's.
   */
  const carryConfig = (
    state: CopyState,
    copy: WorkingCopy,
    context: DeidentifyContext,
  ): { readonly carried: number; readonly held: number } => {
    const config = configOf(state);
    if (config === undefined) return { carried: 0, held: 0 };
    const restore = restorerOf(copy, context);
    if (config.hostRoot === config.insideRoot) {
      const done = restoreInPlace({ root: config.hostRoot, ...config, restore });
      keepConfig(state.threadId, { ...config, snapshot: done.snapshot, pending: [] });
      return { carried: 0, held: 0 };
    }
    const found = diffCarriedEntries(config.snapshot, config.insideRoot, config.entries);
    if (state.approval === true) {
      keepConfig(state.threadId, {
        ...config,
        pending: found.map((change) => ({
          id: configId(change.path),
          path: change.path,
          kind: change.kind,
        })),
      });
      return { carried: 0, held: found.length };
    }
    const applied = applyConfigChanges({ hostRoot: config.hostRoot, changes: found, restore });
    keepConfig(state.threadId, {
      ...config,
      snapshot: advanceSnapshot(config.snapshot, applied),
      pending: [],
    });
    return { carried: applied.length, held: 0 };
  };
  /**
   * Settles held changes to the program's settings: written to the person's folder, or dropped.
   * A dropped change stays in the chat's own home and is not offered again.
   */
  const settleConfig = (
    state: CopyState,
    copy: WorkingCopy,
    context: DeidentifyContext,
    ids: ReadonlyArray<string>,
    apply: boolean,
  ): void => {
    const config = storedConfig(state.threadId);
    if (config === undefined) return;
    const wanted = new Set(
      config.pending.filter((change) => ids.includes(change.id)).map((change) => change.path),
    );
    if (wanted.size === 0) return;
    const found = diffCarriedEntries(config.snapshot, config.insideRoot, config.entries).filter(
      (change) => wanted.has(change.path),
    );
    const settled = apply
      ? applyConfigChanges({
          hostRoot: config.hostRoot,
          changes: found,
          restore: restorerOf(copy, context),
        })
      : found;
    // What could not be written keeps waiting; what is no longer a change has nothing to wait for.
    const failed = new Set(found.filter((change) => !settled.includes(change)).map((c) => c.path));
    keepConfig(state.threadId, {
      ...config,
      snapshot: advanceSnapshot(config.snapshot, settled),
      pending: config.pending.filter(
        (change) => !wanted.has(change.path) || failed.has(change.path),
      ),
    });
  };
  const configPreview = (
    state: CopyState,
    copy: WorkingCopy,
    context: DeidentifyContext,
    id: string,
  ): WorkingCopyHeldPreview | undefined => {
    const config = storedConfig(state.threadId);
    const pending = config?.pending.find((change) => change.id === id);
    if (config === undefined || pending === undefined) return undefined;
    const change = diffCarriedEntries(config.snapshot, config.insideRoot, config.entries).find(
      (found) => found.path === pending.path,
    );
    let theirs: Buffer | undefined;
    try {
      theirs = NodeFS.readFileSync(NodePath.join(config.hostRoot, ...pending.path.split("/")));
    } catch {
      // The person has no such file: the change makes it.
    }
    const agents = change === undefined ? undefined : changedFile(change)?.bytes;
    let truncated = false;
    const cut = (text: string | null): string | null => {
      if (text === null || text.length <= MAX_CONFIG_PREVIEW) return text;
      truncated = true;
      return text.slice(0, MAX_CONFIG_PREVIEW);
    };
    const before = cut(textOrNull(theirs));
    const after = cut(
      textOrNull(
        agents === undefined ? undefined : restoredBytes(agents, restorerOf(copy, context)),
      ),
    );
    return { before, after, truncated };
  };

  const removePlace = (state: CopyState): void => {
    if (state.work === null || state.temp === null) return;
    untrackCarriedConfig(state.work);
    configs.delete(state.threadId);
    removeCopy({
      work: state.work,
      temp: state.temp,
      stateDir: NodePath.join(folderOf(state.threadId), "none"),
    });
    // What is kept about a copy goes with it: its manifest, the Office files as they were
    // handed over, and the record of a write-back that was stopped.
    for (const name of ["manifest.json", "base", "journal.jsonl", CONFIG_FILE]) {
      NodeFS.rmSync(NodePath.join(folderOf(state.threadId), name), {
        recursive: true,
        force: true,
      });
    }
  };

  const writeBackOptions = (copy: WorkingCopy, context: DeidentifyContext) => ({
    realRoot: copy.real,
    copyRoot: copy.work,
    stateDir: folderOf(copy.threadId),
    vault: context.pseudonymizer.vault,
  });

  /** What reached the person's folder is the chat's own now, like a file the person added. */
  const absorb = (state: CopyState, applied: ReadonlyArray<AppliedChange>): CopyState => {
    const gone = new Set(
      applied.flatMap((change) =>
        change.kind === "deleted" ? [change.real] : change.from === undefined ? [] : [change.from],
      ),
    );
    const made = applied.flatMap((change) =>
      change.kind === "created" || change.kind === "renamed" ? [change.real] : [],
    );
    if (gone.size === 0 && made.length === 0) return state;
    return keep({
      ...state,
      selection: [...new Set([...state.selection.filter((path) => !gone.has(path)), ...made])],
    });
  };

  /**
   * After a stop in the middle of a turn or of a write-back: finishes the record of what did
   * reach the folder, and holds the rest for the person to look at. Called with the lock held.
   */
  const settleInterrupted = Effect.fn("WorkingCopies.settleInterrupted")(function* (
    state: CopyState,
    context: DeidentifyContext,
  ) {
    const copy = copyOf(state);
    if (copy === undefined) return state;
    const options = writeBackOptions(copy, context);
    const wasStopped = stopped.has(state.threadId);
    const recovered = yield* Effect.tryPromise({
      try: async () => {
        const carried = recoverWriteBack(options);
        if (wasStopped) await writeBack(options, "interrupted");
        return carried;
      },
      catch: (cause) => fail(state.threadId, "failed", cause),
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("An interrupted turn's work could not be looked at", {
          threadId: state.threadId,
          cause,
        }).pipe(Effect.as<ReadonlyArray<AppliedChange>>([])),
      ),
    );
    stopped.delete(state.threadId);
    if (recovered.length > 0) Queue.offerUnsafe(carriedLater, ThreadId.make(state.threadId));
    if (wasStopped) changed(state.threadId);
    return absorb(state, recovered);
  });

  const placeFor: WorkingCopies["Service"]["placeFor"] = Effect.fn("WorkingCopies.placeFor")(
    function* (input) {
      const masking =
        input.mode === "unmasked"
          ? ({ kind: "off" } as const)
          : yield* sources.masking(input.driver, input.instanceId);
      if (masking.kind === "unconfinable") {
        // Nothing is made and nothing is started: the turn is not sent in the real folder either.
        return yield* new WorkingCopyError({
          threadId: ThreadId.make(input.threadId),
          reason: "toolNotConfinable",
          confinement: masking.reason,
        });
      }
      const wanted = input.mode === "unmasked" || masking.kind === "off" ? null : input.mode;
      // A chat with no folder still has its messages masked and its agent confined: what the
      // agent writes lands in a folder of the chat's own, kept with its state.
      const real = input.real ?? NodePath.join(folderOf(input.threadId), "folder");
      return yield* locks.withLock(
        input.threadId,
        Effect.gen(function* () {
          const before = states.get(input.threadId);
          const approval = input.runtimeMode === "approval-required";
          // Another mode, or another folder of the person's, is another copy. What the agent did
          // in this one and the person has not settled would go with it: the turn does not start
          // until they have.
          if (
            before !== undefined &&
            before.mode !== null &&
            (before.mode !== wanted || before.real !== real) &&
            before.work !== null &&
            NodeFS.existsSync(before.work) &&
            heldChanges(folderOf(input.threadId)).length + heldConfig(input.threadId).length > 0
          ) {
            return yield* fail(
              input.threadId,
              before.mode !== wanted ? "heldChanges" : "heldChangesFolder",
            );
          }
          if (wanted === null) {
            // The chat works in the person's own folder now. What they added is remembered.
            if (before !== undefined && before.mode !== null) {
              removePlace(before);
              keep({ ...before, mode: null, work: null, temp: null });
              changed(input.threadId);
            }
            return undefined;
          }
          if (
            before !== undefined &&
            before.mode === wanted &&
            before.real === real &&
            before.work !== null &&
            NodeFS.existsSync(before.work)
          ) {
            return copyOf(before.approval === approval ? before : keep({ ...before, approval }));
          }
          // Another mode is another copy in another folder: nothing of a masked copy may stand in
          // a redacted one, and the agent's conversation in the old folder is not resumed here.
          if (before !== undefined) removePlace(before);
          const source =
            before === undefined && input.forkedFrom !== undefined
              ? states.get(input.forkedFrom)
              : undefined;
          const place = yield* Effect.try({
            try: () => {
              // Only the chat's own folder is made here: a person's folder is theirs to make.
              if (input.real === null) NodeFS.mkdirSync(real, { recursive: true });
              const made = newCopyPlace(sources.copyRoot, owner, sources.windowsLauncher);
              try {
                assertConfinable({ ...made, real });
              } catch (cause) {
                NodeFS.rmSync(NodePath.dirname(made.work), { recursive: true, force: true });
                throw cause;
              }
              // The agent never finds the folder without its note.
              NodeFS.writeFileSync(NodePath.join(made.work, NOTICE_FILE), noticeText(wanted, []), {
                mode: 0o600,
              });
              return made;
            },
            catch: (cause) =>
              fail(
                input.threadId,
                cause instanceof CopyPlaceError ? "notConfinable" : "failed",
                cause,
              ),
          });
          const state = keep({
            threadId: input.threadId,
            projectId: input.projectId,
            real,
            mode: wanted,
            work: place.work,
            temp: place.temp,
            // What was chosen before the chat was sent names files by their place in the
            // folder: it holds in the worktree the chat was then given, too.
            selection:
              before !== undefined && (before.real === real || before.draftAt !== undefined)
                ? before.selection
                : source?.real === real
                  ? source.selection
                  : [],
            attached: before?.attached ?? source?.attached ?? [],
            conversations: before?.conversations ?? {},
            approval,
          });
          changed(input.threadId);
          return copyOf(state);
        }),
      );
    },
  );

  /** The words the person said are never hidden in a folder: kept in its files and messages. */
  const neverHiddenIn = (projectId: string): Effect.Effect<ReadonlyArray<string>> =>
    sources.neverHidden === undefined ? Effect.succeed([]) : sources.neverHidden(projectId);

  const contextFor = Effect.fnUntraced(function* (state: CopyState | undefined, threadId: string) {
    const context = yield* sources.context;
    if (context === undefined) return yield* fail(threadId, "notReady");
    if (state === undefined) return context;
    const words = yield* neverHiddenIn(state.projectId);
    const choice =
      sources.protection === undefined ? undefined : yield* sources.protection(state.projectId);
    return {
      ...context,
      ...(choice === undefined
        ? {}
        : { pseudonymizer: context.pseudonymizer.withProtection(choice, state.projectId) }),
      ...(words.length === 0 ? {} : { neverMask: [...(context.neverMask ?? []), ...words] }),
    };
  });

  /** Brings a chat's copy up to its selection. Called with the chat's lock held. */
  const sync = Effect.fn("WorkingCopies.sync")(function* (given: CopyState) {
    let state = given;
    const copy = copyOf(state);
    if (copy === undefined) return undefined;
    const context = yield* contextFor(state, state.threadId);
    // A write-back that was stopped is finished first: the copy is compared with the folder as
    // the manifest says it was left.
    state = yield* settleInterrupted(state, context);
    const services = yield* Effect.context<never>();
    const decided =
      sources.decisions === undefined
        ? undefined
        : yield* sources.decisions(
            state.projectId,
            state.attached.map((file) => file.id),
          );
    const { vault } = context.pseudonymizer;
    const runCheck = yield* checking;
    const once = (signal: AbortSignal) => {
      const redaction = redactionOf(state.threadId, vault);
      const learned: Array<string> = [];
      const reviewedOf = (file: {
        readonly real: string;
        readonly name: string;
        readonly bytes: Buffer;
      }) =>
        Effect.runPromiseWith(services)(
          sources.reviewed({
            projectId: state.projectId,
            path: file.real,
            name: file.name,
            fileHash: NodeCrypto.createHash("sha256").update(file.bytes).digest("hex"),
            // In a redacted chat there is nothing to put back: every value the person chose
            // to hide, by stand-in or by label, is a label here.
            alsoRedact: (value) => copy.mode === "redacted" || redaction?.has(value) === true,
          }),
          { signal },
        ).then((reviewed) => {
          learned.push(...(reviewed?.redacted ?? []));
          return reviewed?.bytes;
        });
      return syncCopy({
        realRoot: state.real,
        copyRoot: copy.work,
        stateDir: folderOf(state.threadId),
        mode: copy.mode,
        context,
        selection: state.selection,
        attached: state.attached,
        reviewed: reviewedOf,
        ...(decided === undefined ? {} : { decided }),
        ...(copy.mode === "masked" && redaction !== undefined
          ? { redacted: { key: redaction.key, has: redaction.has } }
          : {}),
        onProgress: (now) => {
          if (now.total === 0) return;
          progress.set(state.threadId, now);
          changed(state.threadId);
        },
        signal,
      }).then((made) => ({ made, learned }));
    };
    const report = yield* Effect.tryPromise({
      try: (outer) =>
        runCheck(outer, async (signal) => {
          const first = await once(signal);
          // A file's review redacts a value another file of the chat was given with a stand-in:
          // the copy is made again, so that value is redacted wherever it stands.
          if (!addRedacted(state.threadId, first.learned)) return first.made;
          return (await once(signal)).made;
        }),
      catch: (cause) =>
        fail(
          state.threadId,
          cause instanceof CopyUnavailableError ? "unavailable" : "failed",
          cause,
        ),
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          progress.delete(state.threadId);
          changed(state.threadId);
        }),
      ),
    );
    turnFiles.set(state.threadId, report.mirrored);
    return { report, context, copy };
  });

  const prepareTurn: WorkingCopies["Service"]["prepareTurn"] = Effect.fn(
    "WorkingCopies.prepareTurn",
  )(function* (input) {
    return yield* locks.withLock(
      input.threadId,
      Effect.gen(function* () {
        const before = states.get(input.threadId);
        if (copyOf(before) === undefined || before === undefined) {
          return { text: input.text, inCopy: false };
        }
        if (pastedSecretReferenceFiles(input.text).length > 0) {
          return yield* fail(input.threadId, "fileNotAdded");
        }
        // Providers can hear voice notes directly. Only a transcript can be checked for identifiers.
        if (
          input.attachments.some(
            (file) =>
              /^audio\//i.test(file.mimeType) ||
              /\.(?:wav|mp3|m4a|ogg|webm|flac|opus|aac)$/i.test(file.name),
          )
        ) {
          return yield* new WorkingCopyError({
            threadId: ThreadId.make(input.threadId),
            reason: "fileNotAdded",
          });
        }
        // What the message names is added, like a file picked from the list.
        const mentions = collectComposerInlineTokens(`${input.text} `, {
          keepTrailingMentionPunctuation: true,
        }).flatMap((token) => {
          if (token.type !== "mention") return [];
          const named = mentionedPath(before.real, token);
          return named === undefined ? [] : [{ ...token, ...named }];
        });
        const attached = input.attachments.flatMap((attachment): ReadonlyArray<AttachedFile> => {
          const path = resolveAttachmentPath({
            attachmentsDir: sources.attachmentsDir,
            attachment,
          });
          return path === null ? [] : [{ id: attachment.id, name: attachment.name, path }];
        });
        const inherited =
          input.fromThreadId === undefined ? [] : (states.get(input.fromThreadId)?.selection ?? []);
        const state = keep({
          ...before,
          selection: [
            ...new Set([
              ...before.selection,
              ...inherited,
              ...mentions.map((token) => token.inside),
            ]),
          ],
          attached: [
            ...before.attached.filter((file) => !attached.some((added) => added.id === file.id)),
            ...attached,
          ],
        });
        const synced = yield* sync(state);
        if (synced === undefined) return { text: input.text, inCopy: false };
        if (synced.report.stopped) return yield* fail(input.threadId, "unavailable");
        const { context, copy, report } = synced;
        // From here the agent may change the copy: until its work is carried or held, a stop
        // leaves work nobody has looked at.
        const current = states.get(input.threadId);
        if (current !== undefined) keep({ ...current, running: true });
        const manifest = readManifest(folderOf(state.threadId));
        const copyPath = new Map(
          (manifest?.entries ?? []).map((entry) => [entry.real, entry] as const),
        );
        // A file given with this message that is not in the copy: the message is not sent. The
        // agent would otherwise answer about a file it never saw.
        const notAdded = [
          ...mentions.flatMap((token) => {
            const entry = copyPath.get(token.inside);
            return entry?.kind === "file" && entry.withheld !== undefined
              ? [{ name: token.inside, reason: entry.withheld }]
              : [];
          }),
          ...attached.flatMap((file) => {
            const entry = copyPath.get(attachedKey(file.id));
            return entry?.withheld === undefined
              ? []
              : [{ name: file.name, reason: entry.withheld }];
          }),
        ];
        if (notAdded.length > 0) {
          yield* sources.noteTurn(state.threadId, { refused: 1 });
          return yield* new WorkingCopyError({
            threadId: ThreadId.make(state.threadId),
            reason: "fileNotAdded",
            files: notAdded,
          });
        }
        // A named file is named to the agent as its copy is called.
        let text = input.text;
        for (const token of mentions.toSorted((left, right) => right.start - left.start)) {
          if (token.end > text.length) continue;
          // The folder itself is the folder the agent works in.
          const named = token.inside === "" ? "." : copyPath.get(token.inside)?.copy;
          if (named === undefined) continue;
          text = `${text.slice(0, token.start)}\`${named}\`${text.slice(token.end)}`;
        }
        const runCheck = yield* checking;
        const masked = yield* Effect.tryPromise({
          try: (signal) =>
            runCheck(signal, () =>
              maskForCopy(context.pseudonymizer, copy.mode, text, context.neverMask),
            ),
          catch: (cause) =>
            fail(
              state.threadId,
              cause instanceof MaskingRefusedError ? "unavailable" : "failed",
              cause,
            ),
        }).pipe(Effect.tapError(() => sources.noteTurn(state.threadId, { refused: 1 })));
        const handed =
          copy.mode === "masked"
            ? (redactionOf(state.threadId, context.pseudonymizer.vault)?.inText(masked.text) ??
              masked.text)
            : masked.text;
        const named = attached.flatMap((file) => {
          const entry = copyPath.get(attachedKey(file.id));
          return entry === undefined ? [] : [entry];
        });
        const here = named.filter((entry) => entry.withheld === undefined);
        const missing = named.filter((entry) => entry.withheld !== undefined);
        const notes = [
          ...(here.length === 0
            ? []
            : [
                `Files attached to this message are in this folder: ${here
                  .map((entry) => `\`${entry.copy}\``)
                  .join(", ")}.`,
              ]),
          ...(missing.length === 0
            ? []
            : [
                `Attached and not readable here, because they could not be de-identified: ${missing
                  .map((entry) => `\`${entry.copy}\``)
                  .join(", ")}. Tell the person so.`,
              ]),
        ];
        const { vault } = context.pseudonymizer;
        yield* sources.noteTurn(state.threadId, {
          replaced: [
            ...masked.standIns,
            ...standInsOf(manifest, (token) => vault.resolve(token) !== undefined),
          ],
          withheld: report.withheld.filter(
            (entry) => entry.reason !== "neverMirrored" && entry.reason !== "linkOutside",
          ).length,
          removed: copy.mode === "redacted",
        });
        return {
          text: notes.length === 0 ? handed : `${handed}\n\n${notes.join("\n")}`,
          inCopy: true,
        };
      }),
    );
  });

  const maskText: WorkingCopies["Service"]["maskText"] = Effect.fn("WorkingCopies.maskText")(
    function* (threadId, text) {
      const state = states.get(threadId);
      const copy = copyOf(state);
      if (copy === undefined || text === "") return text;
      if (pastedSecretReferenceFiles(text).length > 0) return yield* fail(threadId, "fileNotAdded");
      const context = yield* contextFor(state, threadId);
      const runCheck = yield* checking;
      const masked = yield* Effect.tryPromise({
        try: (signal) =>
          runCheck(signal, () =>
            maskForCopy(context.pseudonymizer, copy.mode, text, context.neverMask),
          ),
        catch: (cause) => fail(threadId, "unavailable", cause),
      });
      yield* sources.noteTurn(threadId, { replaced: masked.standIns });
      return copy.mode === "masked"
        ? (redactionOf(threadId, context.pseudonymizer.vault)?.inText(masked.text) ?? masked.text)
        : masked.text;
    },
  );

  const maskDeep = Effect.fn("WorkingCopies.maskDeep")(function* <T>(threadId: ThreadId, value: T) {
    const copy = copyOf(states.get(threadId));
    if (copy === undefined) return value;
    const context = yield* contextFor(states.get(threadId), threadId);
    const { vault } = context.pseudonymizer;
    const masked = yield* Effect.tryPromise({
      try: () =>
        makeMaskingCore({ pseudonymizer: context.pseudonymizer }).maskNew(value, {
          frontEnd: "De-identified copy",
          what: "tool result",
        }),
      catch: (cause) => fail(threadId, "unavailable", cause),
    });
    if (copy.mode === "masked") {
      const redaction = redactionOf(threadId, vault);
      return redaction === undefined ? masked : redactDeep(masked, redaction.hasToken);
    }
    return redactDeep(
      masked,
      (token) => vault.resolve(token) !== undefined && !vault.isSealed(token),
    );
  });

  // The vault is the gateway's own and outlives any one context, so the last one seen serves.
  let lastContext: DeidentifyContext | undefined;
  const display: WorkingCopies["Service"]["display"] = (threadId) => {
    const state = states.get(threadId);
    const copy = copyOf(state);
    if (copy === undefined || lastContext === undefined) return undefined;
    const redaction = redactionOf(threadId, lastContext.pseudonymizer.vault);
    return makeCopyDisplay({
      vault: lastContext.pseudonymizer.vault,
      work: copy.work,
      real: copy.real,
      manifest: readManifest(folderOf(threadId)),
      restoreStandIns: copy.mode === "masked",
      ...(redaction === undefined ? {} : { redacted: redaction.hasToken }),
    });
  };
  const rememberContext = sources.context.pipe(
    Effect.tap((context) =>
      Effect.sync(() => {
        if (context !== undefined) lastContext = context;
      }),
    ),
  );

  const finishTurn: WorkingCopies["Service"]["finishTurn"] = Effect.fn("WorkingCopies.finishTurn")(
    function* (threadId, runId) {
      return yield* locks.withLock(
        threadId,
        Effect.gen(function* () {
          const key = `${threadId}\u0000${runId}`;
          if (finished.has(key)) return finished.get(key);
          const state = states.get(threadId);
          const copy = copyOf(state);
          const context = yield* rememberContext;
          const done = (turn: CopyTurn | undefined): CopyTurn | undefined => {
            finished.set(key, turn);
            for (const oldest of finished.keys()) {
              if (finished.size <= MAX_FINISHED_RUNS) break;
              finished.delete(oldest);
            }
            return turn;
          };
          if (state === undefined || copy === undefined || context === undefined) {
            return done(undefined);
          }
          // In the mode that asks first, nothing reaches the folder here: every change waits.
          const report = yield* Effect.tryPromise({
            try: () =>
              writeBack(
                writeBackOptions(copy, context),
                state.approval === true ? "approval" : undefined,
              ),
            catch: (cause) => fail(threadId, "failed", cause),
          }).pipe(
            Effect.catch((error) =>
              Effect.logWarning("The agent's work was not carried to the real folder", {
                threadId,
                missing: error.cause instanceof CopyMissingError,
                cause: error,
              }).pipe(Effect.as(undefined)),
            ),
          );
          const config = yield* Effect.try({
            try: () => carryConfig(state, copy, context),
            catch: (cause) => fail(threadId, "failed", cause),
          }).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("The agent program's settings were not carried to its folder", {
                threadId,
                cause,
              }).pipe(Effect.as({ carried: 0, held: 0 })),
            ),
          );
          if (report === undefined) {
            if (config.held > 0) changed(threadId);
            return done(undefined);
          }
          const { running: _running, ...settled } = absorb(state, report.applied);
          if (state.running === true) keep(settled);
          changed(threadId);
          return done({
            files: turnFiles.get(threadId) ?? 0,
            carried: report.applied.length + config.carried,
            held: report.held.length + config.held,
          });
        }),
      );
    },
  );

  const settledOf = (threadId: string): ReadonlyArray<Settled> => {
    try {
      const stored: unknown = JSON.parse(
        NodeFS.readFileSync(NodePath.join(folderOf(threadId), SETTLED_FILE), "utf8"),
      );
      return Array.isArray(stored) ? (stored as ReadonlyArray<Settled>) : [];
    } catch {
      // Nothing settled in this chat yet.
      return [];
    }
  };

  /** Newest first, and no more than the last few: the record cannot grow with the chat. */
  const noteSettled = (threadId: string, settled: ReadonlyArray<Settled>): void => {
    NodeFS.writeFileSync(
      NodePath.join(folderOf(threadId), SETTLED_FILE),
      JSON.stringify([...settled.toReversed(), ...settledOf(threadId)].slice(0, MAX_SETTLED)),
      { mode: 0o600 },
    );
  };

  const statusOf = (threadId: ThreadId): WorkingCopyStatus => {
    const state = states.get(threadId);
    const copy = copyOf(state);
    const manifest = state === undefined ? undefined : readManifest(folderOf(threadId));
    const entries = manifest?.entries ?? [];
    const files = entries.filter((entry) => entry.kind === "file" && entry.attached !== true);
    const under = (path: string, real: string): boolean =>
      path === "" || real === path || real.startsWith(`${path}/`);
    const byCopy = new Map(entries.map((entry) => [entry.copy, entry.real]));
    const byReal = new Map(entries.map((entry) => [entry.real, entry]));
    return {
      threadId,
      active: copy !== undefined,
      mode: copy?.mode ?? null,
      items: (state?.selection ?? []).map((path) => {
        // What is never copied (version control, dependencies) is no file the person is owed.
        const own = files.filter(
          (entry) => under(path, entry.real) && entry.withheld !== "neverMirrored",
        );
        const stats =
          state === undefined
            ? undefined
            : NodeFS.statSync(NodePath.join(state.real, path), { throwIfNoEntry: false });
        const inCopy = own.filter((entry) => entry.withheld === undefined);
        return {
          path,
          kind: stats === undefined ? "missing" : stats.isDirectory() ? "folder" : "file",
          files: inCopy.length,
          withheld: own.length - inCopy.length,
          reviewed: inCopy.filter((entry) => entry.decided?.startsWith("reviewed:") === true)
            .length,
        };
      }),
      attached: entries.filter((entry) => entry.attached === true && entry.withheld === undefined)
        .length,
      attachedFiles: (state?.attached ?? []).flatMap((file) => {
        // A file the copy never took in is not one the AI has: it is not listed as attached.
        const entry = byReal.get(attachedKey(file.id));
        return entry === undefined
          ? []
          : [
              {
                id: file.id,
                name: file.name,
                reviewed: entry.decided?.startsWith("reviewed:") === true,
                ...(entry.withheld === undefined ? {} : { withheld: entry.withheld }),
              },
            ];
      }),
      withheld: entries
        .flatMap((entry) =>
          entry.withheld === undefined ||
          entry.withheld === "neverMirrored" ||
          entry.real.startsWith(":")
            ? []
            : [{ path: entry.real, reason: entry.withheld }],
        )
        .slice(0, MAX_WITHHELD_LISTED),
      held: [
        ...(state === undefined ? [] : heldChanges(folderOf(threadId))).map(
          (change): WorkingCopyHeldChange => ({
            id: change.id,
            kind: change.kind,
            path: change.real ?? byCopy.get(change.copy) ?? null,
            from: change.from ?? null,
            reason: change.reason,
            appliable: change.appliable,
            savable: change.savable,
            ...(change.where === undefined ? {} : { where: change.where }),
          }),
        ),
        ...(copy === undefined ? [] : heldConfig(threadId)),
      ],
      approval: copy !== undefined && state?.approval === true,
      ...(checks.has(threadId) ? { check: checks.get(threadId) } : {}),
      progress: progress.get(threadId) ?? null,
      settled: state === undefined ? [] : settledOf(threadId),
      draft: state?.draftAt !== undefined && copy === undefined,
    };
  };

  const update: WorkingCopies["Service"]["update"] = Effect.fn("WorkingCopies.update")(
    function* (input) {
      return yield* locks.withLock(
        input.threadId,
        Effect.gen(function* () {
          const before = states.get(input.threadId);
          const copy = copyOf(before);
          if (input.action === "resolve") {
            if (before === undefined || copy === undefined) {
              return yield* fail(input.threadId, "inactive");
            }
            const context = yield* sources.context;
            if (context === undefined) return yield* fail(input.threadId, "notReady");
            const waiting = statusOf(input.threadId).held.filter((change) =>
              input.ids.includes(change.id),
            );
            // A change to the program's own settings is no file of the copy: it is written to
            // the program's folder or dropped, and there is no saving it beside anything.
            const configIds = input.ids.filter((id) => id.startsWith(CONFIG_ID));
            if (configIds.length > 0 && input.resolution !== "saveAsNew") {
              yield* Effect.try({
                try: () =>
                  settleConfig(before, copy, context, configIds, input.resolution === "apply"),
                catch: (cause) => fail(input.threadId, "failed", cause),
              });
            }
            const copyIds = input.ids.filter((id) => !id.startsWith(CONFIG_ID));
            const report = yield* Effect.tryPromise({
              try: () => resolveHeld(writeBackOptions(copy, context), copyIds, input.resolution),
              catch: (cause) => fail(input.threadId, "failed", cause),
            });
            const state = absorb(before, report.applied);
            // A discarded version is replaced by the copy of the person's own file, and a file
            // saved beside it joins the copy like any file of the chat's.
            if (input.resolution !== "apply") yield* sync(state);
            if (report.applied.length > 0) Queue.offerUnsafe(carriedLater, input.threadId);
            // What was settled, for a device that only sees the change stop waiting.
            const still = new Set([
              ...heldChanges(folderOf(input.threadId)).map((change) => change.id),
              ...heldConfig(input.threadId).map((change) => change.id),
            ]);
            const gone = waiting.filter((change) => !still.has(change.id));
            if (gone.length > 0) {
              const at = DateTime.formatIso(yield* DateTime.now);
              // Each version saved as a new file is reported in the order the changes were held.
              const saved = input.resolution === "saveAsNew" ? report.applied : [];
              const settled = gone.map((change, index): Settled => ({
                id: change.id,
                kind: change.kind,
                path: change.path,
                from: change.from,
                reason: change.reason,
                resolution: input.resolution,
                savedAs: saved[index]?.real ?? null,
                at,
              }));
              noteSettled(input.threadId, settled);
            }
            changed(input.threadId);
            return statusOf(input.threadId);
          }
          let base = before;
          if (base === undefined) {
            // A chat that has not been sent yet: what is chosen for it is written down, and
            // nothing is read. Its first turn makes the copy from this.
            if (input.action === "remove") return statusOf(input.threadId);
            const root =
              input.projectId === undefined || sources.projectRoot === undefined
                ? undefined
                : yield* sources.projectRoot(input.projectId);
            if (input.projectId === undefined || root === undefined) {
              return yield* fail(input.threadId, "inactive");
            }
            const drafts = [...states.values()]
              .filter((state) => state.draftAt !== undefined && state.mode === null)
              .toSorted((left, right) => (left.draftAt ?? 0) - (right.draftAt ?? 0));
            for (const oldest of drafts.slice(0, Math.max(0, drafts.length - MAX_DRAFTS + 1))) {
              states.delete(oldest.threadId);
              NodeFS.rmSync(folderOf(oldest.threadId), { recursive: true, force: true });
            }
            base = {
              threadId: input.threadId,
              projectId: input.projectId,
              real: root,
              mode: null,
              work: null,
              temp: null,
              selection: [],
              attached: [],
              conversations: {},
              draftAt: yield* Clock.currentTimeMillis,
            };
          }
          const { real, selection } = base;
          const named = input.paths.flatMap((path) => {
            const inside = insideFolder(real, path);
            return inside === undefined ? [] : [inside];
          });
          const state = keep({
            ...base,
            selection:
              input.action === "add"
                ? [...new Set([...selection, ...named])]
                : selection.filter((path) => !named.includes(path)),
          });
          if (copy === undefined) changed(input.threadId);
          else yield* sync(state);
          return statusOf(input.threadId);
        }),
      );
    },
  );

  const heldPreview: WorkingCopies["Service"]["heldPreview"] = Effect.fn(
    "WorkingCopies.heldPreview",
  )(function* (input) {
    return yield* locks.withLock(
      input.threadId,
      Effect.gen(function* () {
        const state = states.get(input.threadId);
        const copy = copyOf(state);
        if (state === undefined || copy === undefined) {
          return yield* fail(input.threadId, "inactive");
        }
        const context = yield* rememberContext;
        if (context === undefined) return yield* fail(input.threadId, "notReady");
        if (input.id.startsWith(CONFIG_ID)) {
          const shown = yield* Effect.try({
            try: () => configPreview(state, copy, context, input.id),
            catch: (cause) => fail(input.threadId, "failed", cause),
          });
          return shown ?? (yield* fail(input.threadId, "settled"));
        }
        const preview = yield* Effect.tryPromise({
          try: () => previewHeld(writeBackOptions(copy, context), input.id),
          catch: (cause) => fail(input.threadId, "failed", cause),
        });
        return preview ?? (yield* fail(input.threadId, "settled"));
      }),
    );
  });

  const sweep: WorkingCopies["Service"]["sweep"] = Effect.fn("WorkingCopies.sweep")(
    function* (exists) {
      const removed: Array<string> = [];
      const now = yield* Clock.currentTimeMillis;
      const known = Array.from(states.keys());
      for (const threadId of known) {
        if (yield* exists(ThreadId.make(threadId))) continue;
        // A chat not sent yet is no chat to the server. What was chosen for it is kept for a
        // while, in case it is still being written, and then goes like any chat that is gone.
        const draftAt = states.get(threadId)?.draftAt;
        if (draftAt !== undefined && now - draftAt < DRAFT_KEPT_MS) continue;
        yield* discard(ThreadId.make(threadId));
        removed.push(threadId);
      }
      // Folders this server made that no chat uses any more: a copy made anew left one behind
      // when the server stopped in between.
      const inUse = new Set([...states.values()].flatMap((state) => state.work ?? []));
      yield* Effect.sync(() => {
        sweepCarriedConfig(inUse);
        sweepCopyPlaces(sources.copyRoot, owner, inUse);
        removeUnusedCopyRoot(sources.copyRoot);
      });
      return removed;
    },
  );

  const discard: WorkingCopies["Service"]["discard"] = Effect.fn("WorkingCopies.discard")(
    function* (threadId) {
      yield* locks.withLock(
        threadId,
        Effect.try({
          try: () => {
            const state = states.get(threadId);
            if (state !== undefined) removePlace(state);
            if (state?.work != null) byWork.delete(state.work);
            states.delete(threadId);
            configs.delete(threadId);
            redactedByChat.delete(threadId);
            NodeFS.rmSync(folderOf(threadId), { recursive: true, force: true });
            removeUnusedCopyRoot(sources.copyRoot);
          },
          catch: (cause) => fail(threadId, "failed", cause),
        }).pipe(
          // Windows refuses to remove a folder a program still stands in, and a deleted chat's
          // agent takes a moment to end. What still fails is removed at the next start's sweep.
          Effect.retry({ times: 15, schedule: Schedule.spaced("2 seconds") }),
          Effect.catch((cause) =>
            Effect.logWarning("A deleted chat's copy could not be removed yet", {
              threadId,
              cause,
            }),
          ),
        ),
      );
      changed(threadId);
    },
  );

  const settleStopped: WorkingCopies["Service"]["settleStopped"] = Effect.forEach(
    Array.from(stopped),
    (threadId) =>
      locks.withLock(
        threadId,
        Effect.gen(function* () {
          const state = states.get(threadId);
          const context = yield* rememberContext;
          if (state !== undefined && context !== undefined) {
            yield* settleInterrupted(state, context);
          }
        }),
      ),
    { discard: true },
  ).pipe(Effect.ignore, Effect.withSpan("WorkingCopies.settleStopped"));

  return WorkingCopies.of({
    placeFor,
    ofThread: (threadId) => copyOf(states.get(threadId)),
    noteCheck: (threadId, runId, check) => {
      if (check) checks.set(threadId, check);
      else if (checks.get(threadId)?.runId === runId) checks.delete(threadId);
      else return;
      changed(threadId);
    },
    prepareTurn: Effect.fn("WorkingCopies.prepareTurnWithContext")(function* (input) {
      yield* rememberContext;
      return yield* prepareTurn(input);
    }),
    maskText,
    forTool: (threadId, value) => {
      const copy = copyOf(states.get(threadId));
      if (copy === undefined || copy.mode !== "masked" || lastContext === undefined) return value;
      return makeMaskingCore({ pseudonymizer: lastContext.pseudonymizer }).restore(value);
    },
    maskDeep,
    display,
    finishTurn,
    status: Effect.fn("WorkingCopies.status")((threadId) => Effect.sync(() => statusOf(threadId))),
    update: Effect.fn("WorkingCopies.updateWithContext")(function* (input) {
      yield* rememberContext;
      return yield* update(input);
    }),
    heldPreview,
    sweep,
    settleStopped,
    nextCarriedLater: Queue.take(carriedLater),
    discard,
    noteRedacted: (threadId, values) => {
      if (addRedacted(threadId, values)) changed(threadId);
    },
    noteConversation: (threadId, nativeId, cwd) => {
      const state = states.get(threadId);
      // Only a chat that has had a copy keeps a record: any other never changes folder this way.
      if (state === undefined) return;
      const started = byWork.has(cwd) ? cwd : IN_REAL_FOLDER;
      if (state.conversations[nativeId] === started) return;
      const kept = Object.entries(state.conversations).slice(-(MAX_CONVERSATIONS - 1));
      keep({ ...state, conversations: { ...Object.fromEntries(kept), [nativeId]: started } });
    },
    conversationMoved: (threadId, nativeId, cwd) => {
      const state = states.get(threadId);
      const copy = copyOf(state);
      const started = state?.conversations[nativeId] ?? IN_REAL_FOLDER;
      // Between two folders of the person's own, such as a worktree, a conversation is resumed
      // as it always was. It is the step into or out of a copy that it does not survive.
      return started === IN_REAL_FOLDER ? copy !== undefined && cwd === copy.work : started !== cwd;
    },
    changes: Stream.fromPubSub(changes),
  });
});

export const layer = Layer.effect(WorkingCopies, make);

/**
 * A file as the person decided in the De-identification Studio it goes to a chat. It holds for a
 * file they reviewed, one they changed afterwards, and one they only opened and marked: a word
 * they chose to hide never reaches the AI because the file was saved again or not yet confirmed.
 */
const ATTACHED_PREFIX = attachedKey("");

export const reviewedBy =
  (
    deidentification: Deidentification.DeidentificationService["Service"],
  ): WorkingCopySources["Service"]["reviewed"] =>
  (file) =>
    (file.path.startsWith(ATTACHED_PREFIX)
      ? // Made from the file as it was attached, which this chat's stored one may no longer be:
        // no hash of the stored bytes is asked to match.
        deidentification.copyForChat(
          {
            kind: "attachment",
            projectId: file.projectId,
            attachmentId: file.path.slice(ATTACHED_PREFIX.length),
            ...(file.name === undefined ? {} : { name: file.name }),
          },
          { alsoRedact: file.alsoRedact },
        )
      : deidentification.copyForChat(
          { kind: "workspace", projectId: file.projectId, path: file.path },
          { alsoRedact: file.alsoRedact, fileHash: file.fileHash },
        )
    ).pipe(
      Effect.map(
        Option.match({
          onNone: () => undefined,
          onSome: (copy) => ({ bytes: copy.bytes, redacted: copy.redacted }),
        }),
      ),
    );

/** The sources as the running server has them. */
export const layerSources = Layer.effect(
  WorkingCopySources,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const privacy = yield* PrivacyGateway.PrivacyGateway;
    const deidentification = yield* Effect.serviceOption(Deidentification.DeidentificationService);
    const projects = yield* ProjectStore.ProjectStoreV2;
    const platform = yield* HostProcess.Platform;
    const environment = yield* HostProcess.Environment;
    return WorkingCopySources.of({
      stateDir: NodePath.join(config.stateDir, "privacy", "copies"),
      copyRoot: neutralCopyRoot(platform, environment),
      windowsLauncher: platform === "win32" ? yield* resolveWindowsLauncher : undefined,
      attachmentsDir: config.attachmentsDir,
      masking: privacy.maskingFor,
      context: privacy.deidentifyContext,
      reviewed: Option.match(deidentification, {
        onNone: () => () => Effect.undefined,
        onSome: reviewedBy,
      }),
      ...(Option.isSome(deidentification)
        ? {
            decisions: deidentification.value.decisions,
            neverHidden: deidentification.value.neverHidden,
            protection: (projectId: string) =>
              deidentification.value.policy({ projectId }).pipe(Effect.map((p) => p.protection)),
          }
        : {}),
      projectRoot: Effect.fn("WorkingCopySources.projectRoot")(function* (projectId: string) {
        const found = yield* projects
          .get(ProjectId.make(projectId))
          .pipe(Effect.orElseSucceed(() => Option.none()));
        return Option.isSome(found) ? found.value.workspaceRoot : undefined;
      }),
      noteTurn: privacy.noteCopyTurn,
    });
  }),
);
