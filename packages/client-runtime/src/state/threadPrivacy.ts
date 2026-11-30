import {
  type ChatPrivacyMode,
  type OrchestrationV2ThreadProjection,
  type PrivacyStatus,
  type PrivacyTurnRecord,
  PROVIDER_FAILURE_UNMASKED_SEALED_CODE,
  type RunId,
  UNMASKED_SEALED_REFUSAL,
} from "@t3tools/contracts";
import { msg } from "gt-i18n";

import type { ToolConfinement } from "./chatCopy.ts";

/** Why Unmasked cannot be chosen in a folder that has sealed files or sealed folders. */
export const UNMASKED_SEALED_TEXT = msg(
  "Unmasked mode is unavailable while this folder has sealed files, because it lets your AI access your computer freely. Use Masked or Redacted, or unseal them first.",
);

/** The one step offered when a file is sealed from an Unmasked chat. */
export const SEAL_SWITCH_TEXT = msg(
  "Sealing this file requires Masked mode so your AI cannot reach it. Seal it and switch this chat to Masked?",
);

/**
 * Whether a folder's chats are kept to Masked and Redacted: it has a sealed file or a sealed
 * folder, and an Unmasked chat's agent is not confined, so it could reach their stored copies.
 */
export const folderHasSealed = (
  listing: {
    readonly documents: ReadonlyArray<unknown>;
    readonly folders?: ReadonlyArray<unknown>;
  } | null,
): boolean =>
  listing !== null && (listing.documents.length > 0 || (listing.folders?.length ?? 0) > 0);

/** Whether a computer holds any sealed file or sealed folder: only then is a folder's listing read. */
export const holdsSealed = (status: PrivacyStatus | null): boolean =>
  status !== null && ((status.sealedDocuments ?? 0) > 0 || (status.sealedFolders ?? 0) > 0);

/**
 * Whether the server refused a turn or a change of mode because the chat's folder has sealed
 * files: by the turn's failure code, or by the sentence a refused command carries.
 */
export const isUnmaskedSealedRefusal = (failure: {
  readonly code?: string | null | undefined;
  readonly message?: string | null | undefined;
}): boolean =>
  failure.code === PROVIDER_FAILURE_UNMASKED_SEALED_CODE ||
  failure.message === UNMASKED_SEALED_REFUSAL;

/**
 * Whether a command the server refused, such as a change to Unmasked, was refused because the
 * chat's folder has sealed files. Reads the refusal and the errors it was wrapped in.
 */
export const refusedForSealedFiles = (failure: unknown): boolean => {
  let current = failure;
  for (let depth = 0; depth < 4 && typeof current === "object" && current !== null; depth++) {
    const { message, cause } = current as { readonly message?: unknown; readonly cause?: unknown };
    if (typeof message === "string" && isUnmaskedSealedRefusal({ message })) return true;
    current = cause;
  }
  return typeof current === "string" && isUnmaskedSealedRefusal({ message: current });
};

/** Whether the latest turn of a chat was refused for being Unmasked beside sealed files. */
export const unmaskedSealedRefusalOf = (
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "turnItems">,
): boolean => {
  const latest = projection.runs.reduce<OrchestrationV2ThreadProjection["runs"][number] | null>(
    (last, run) => (last === null || run.ordinal > last.ordinal ? run : last),
    null,
  );
  return (
    latest !== null &&
    projection.turnItems.some(
      (item) =>
        item.type === "error" && item.runId === latest.id && isUnmaskedSealedRefusal(item.failure),
    )
  );
};

/** A run and what was done for its privacy. */
export interface ThreadRunPrivacy {
  readonly runId: RunId;
  readonly privacy: PrivacyTurnRecord;
}

const NONE: ReadonlyArray<ThreadRunPrivacy> = Object.freeze([]);

/** The runs that carry a privacy record, oldest first. */
export const threadRunPrivacy = (
  runs: OrchestrationV2ThreadProjection["runs"],
): ReadonlyArray<ThreadRunPrivacy> => {
  const recorded = runs.filter((run) => run.privacy !== undefined);
  if (recorded.length === 0) return NONE;
  return [...recorded]
    .sort((left, right) => left.ordinal - right.ordinal)
    .flatMap((run) => (run.privacy === undefined ? [] : [{ runId: run.id, privacy: run.privacy }]));
};

/** What can be said about one chat's protection, from what is known and nothing more. */
export type ChatMaskingState =
  /**
   * `sealed`: sealed documents in the chat's folder. `redacted`: the chat is in redacted mode, so
   * values are removed and nothing is put back.
   */
  | { readonly kind: "masked"; readonly sealed: number; readonly redacted: boolean }
  /** `off`: de-identification is off on that computer. `chat`: the person chose it for this chat. */
  | { readonly kind: "notMasked"; readonly reason: "off" | "chat" }
  /**
   * `cannotConfine`: the chosen AI tool cannot be de-identified on that computer. `sealed`: the
   * chat is Unmasked and its folder has sealed files, where only Masked and Redacted are sent.
   */
  | {
      readonly kind: "notSending";
      readonly reason: "notSetUp" | "terms" | "stopped" | "cannotConfine" | "sealed";
    };

export interface ChatMaskingInput {
  /** The privacy status of the computer the chat runs on. Null when it is not known here. */
  readonly status: PrivacyStatus | null;
  /** Whether that computer can de-identify the AI tool the chat uses now. */
  readonly confinement: ToolConfinement;
  /** The chat's privacy records, oldest first. */
  readonly turns: ReadonlyArray<ThreadRunPrivacy>;
  /** Sealed documents in the chat's folder. */
  readonly sealed: number;
  /** The chat's own mode, or for a chat not sent yet the one it would start in. Unset: masked. */
  readonly mode?: ChatPrivacyMode | undefined;
  /** The chat's folder has sealed files or sealed folders (`folderHasSealed`). */
  readonly sealedFolder?: boolean | undefined;
}

/**
 * The state of one chat. With no status (a chat on another computer) the chat's own mode and its
 * last record speak: whether de-identification is on there is known only from a turn.
 */
export const chatMaskingState = (input: ChatMaskingInput): ChatMaskingState | null => {
  const last = input.turns.at(-1)?.privacy;
  const { status } = input;
  const mode = input.mode ?? "masked";
  const cannotConfine = input.confinement.kind === "notConfinable";
  if (status === null) {
    // The person's choice for the chat is known everywhere, and outranks an older turn.
    if (mode === "unmasked") return { kind: "notMasked", reason: "chat" };
    // Whether de-identification is on there is not known here, so only its own refusal says.
    if (input.confinement.kind === "notConfinable" && input.confinement.reason === "refused") {
      return { kind: "notSending", reason: "cannotConfine" };
    }
    if (last?.state === "masked") {
      return { kind: "masked", sealed: 0, redacted: mode === "redacted" };
    }
    if (last?.state === "unmasked" && last.reason !== "chat") {
      return { kind: "notMasked", reason: "off" };
    }
    return null;
  }
  if (status.mode === "off") return { kind: "notMasked", reason: "off" };
  if (status.mode === "unconfigured") return { kind: "notSending", reason: "notSetUp" };
  if (!status.active) return { kind: "notSending", reason: "stopped" };
  if (status.acceptance?.blocked === true) return { kind: "notSending", reason: "terms" };
  if (mode === "unmasked" && input.sealedFolder === true) {
    return { kind: "notSending", reason: "sealed" };
  }
  if (mode === "unmasked") return { kind: "notMasked", reason: "chat" };
  if (cannotConfine) return { kind: "notSending", reason: "cannotConfine" };
  return { kind: "masked", sealed: input.sealed, redacted: mode === "redacted" };
};

/**
 * What the control beside the message box can do. `choose`: the person picks; with
 * `deidentifies` false the chosen AI tool cannot be de-identified on that computer, so only
 * Unmasked is sent; with `sealed` the folder has sealed files, so Unmasked cannot be chosen. `fixed`: de-identification is off outside the chat. `readOnly`: it runs on
 * another computer. `unavailable`: nothing is sent; the chat's status says why.
 */
export type ChatModeControl =
  | {
      readonly kind: "choose";
      readonly mode: ChatPrivacyMode;
      readonly deidentifies: boolean;
      readonly sealed: boolean;
    }
  | { readonly kind: "fixed"; readonly mode: "unmasked"; readonly reason: "off" }
  | { readonly kind: "readOnly"; readonly mode: ChatPrivacyMode }
  | { readonly kind: "unavailable" };

/** The mode a control stands for: the one in force, or masked where it has none to offer. */
export const controlledMode = (control: ChatModeControl): ChatPrivacyMode =>
  control.kind === "unavailable" ? "masked" : control.mode;

export const chatModeControl = (
  input: Pick<ChatMaskingInput, "status" | "confinement" | "mode" | "sealedFolder">,
): ChatModeControl => {
  const { status } = input;
  if (status === null) return { kind: "readOnly", mode: input.mode ?? "masked" };
  if (status.mode === "off") return { kind: "fixed", mode: "unmasked", reason: "off" };
  if (status.mode === "unconfigured" || !status.active || status.acceptance?.blocked === true) {
    return { kind: "unavailable" };
  }
  return {
    kind: "choose",
    mode: input.mode ?? "masked",
    deidentifies: input.confinement.kind !== "notConfinable",
    sealed: input.sealedFolder === true,
  };
};

/**
 * Whether a message of this chat is held back here because the chat is Unmasked in a folder
 * that has sealed files. The server refuses it too; this says so before anything is sent.
 */
export const sendHeldBySealing = (
  input: Pick<ChatMaskingInput, "mode" | "sealedFolder">,
): boolean => input.mode === "unmasked" && input.sealedFolder === true;

/**
 * Whether a message of this chat is held back here because its AI tool cannot be de-identified.
 * Held where that is known: the chat is Masked or Redacted and de-identification is on. On
 * another computer, whose settings are not known here, only once it has refused a turn itself;
 * until then the message goes and that computer decides.
 */
export const sendHeldByConfinement = (
  input: Pick<ChatMaskingInput, "status" | "confinement" | "mode">,
): boolean => {
  if (input.confinement.kind !== "notConfinable" || (input.mode ?? "masked") === "unmasked") {
    return false;
  }
  return input.status === null
    ? input.confinement.reason === "refused"
    : input.status.mode !== "off";
};

/** The one fact a turn's line leads with. */
export type TurnPrivacyHeadline =
  | { readonly kind: "replaced"; readonly count: number }
  /** The chat was redacted: this many values were removed. */
  | { readonly kind: "redacted"; readonly count: number }
  | { readonly kind: "nothingFound" }
  /** Messages that could not be checked, and so were not handed to the AI. */
  | { readonly kind: "notSent"; readonly count: number }
  /**
   * The AI worked in a de-identified copy. No count: the turn's number covers the message and
   * the copy's text files only, not Word, Excel, PowerPoint or PDF files, nor removed values.
   */
  | { readonly kind: "copy"; readonly redacted: boolean }
  | { readonly kind: "unmasked" };

/** Distinct values replaced in what the AI was given during the turn. */
export const replacedValueCount = (record: PrivacyTurnRecord): number =>
  record.state === "masked" ? record.replaced.reduce((total, kind) => total + kind.count, 0) : 0;

const wasRedacted = (record: PrivacyTurnRecord): boolean =>
  record.state === "masked" && record.removed === true;

/**
 * The turns whose replaced values are marked in the chat: those recorded with a replacement, and
 * only after the last turn sent without masking. That turn resent the earlier messages as
 * written, so a mark on them would no longer be true. A redacted turn sent no stand-in to show.
 */
export const markedRunIds = (turns: ReadonlyArray<ThreadRunPrivacy>): ReadonlyArray<RunId> => {
  const lastUnmasked = turns.findLastIndex((turn) => turn.privacy.state === "unmasked");
  return turns
    .slice(lastUnmasked + 1)
    .filter((turn) => replacedValueCount(turn.privacy) > 0 && !wasRedacted(turn.privacy))
    .map((turn) => turn.runId);
};

/** Null for a turn the app has nothing to say about. */
export const turnPrivacyHeadline = (record: PrivacyTurnRecord): TurnPrivacyHeadline | null => {
  if (record.state === "unmasked") return { kind: "unmasked" };
  if (record.state !== "masked") return null;
  if (record.copy !== undefined) return { kind: "copy", redacted: wasRedacted(record) };
  const count = replacedValueCount(record);
  if (count > 0) return { kind: wasRedacted(record) ? "redacted" : "replaced", count };
  // A message that could not be checked was not handed over.
  if (record.refused > 0) return { kind: "notSent", count: record.refused };
  return { kind: "nothingFound" };
};
