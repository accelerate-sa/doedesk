import type {
  ChatPrivacyMode,
  OrchestrationV2ThreadProjection,
  PrivacyStatus,
  PrivacyTurnRecord,
  RunId,
  ServerProviderConfinement,
} from "@t3tools/contracts";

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
   * values are sent as redaction labels and nothing is put back.
   */
  | { readonly kind: "masked"; readonly sealed: number; readonly redacted: boolean }
  /** `chat`: the person chose to send this chat as written. */
  | { readonly kind: "notMasked"; readonly reason: "off" | "direct" | "chat" }
  /**
   * Nothing is handed to the AI. `notConfinable`: this AI tool cannot be kept inside a
   * de-identified copy on the computer the chat runs on, so a Masked or Redacted message is not
   * sent: the person picks a tool that can, or sends this chat Unmasked.
   */
  | {
      readonly kind: "notSending";
      readonly reason: "notSetUp" | "terms" | "stopped" | "notConfinable";
    };

export interface ChatMaskingInput {
  /** The privacy status of the computer the chat runs on. Null when it is not known here. */
  readonly status: PrivacyStatus | null;
  /** The driver kind of the provider the chat uses now. */
  readonly driver: string;
  /** The chat's privacy records, oldest first. */
  readonly turns: ReadonlyArray<ThreadRunPrivacy>;
  /** Sealed documents in the chat's folder. */
  readonly sealed: number;
  /** The chat's own mode, or for a chat not sent yet the one it would start in. Unset: masked. */
  readonly mode?: ChatPrivacyMode | undefined;
  /**
   * The server's answer for the chat's provider (`ServerProvider.confinement`): whether its
   * program can be kept inside a de-identified copy there. Unset: not known here, and not said.
   */
  readonly confinement?: ServerProviderConfinement | undefined;
}

/**
 * The state of one chat. With no status (a chat on another computer), only the chat's own last
 * record speaks; with neither, nothing is said.
 */
export const chatMaskingState = (input: ChatMaskingInput): ChatMaskingState | null => {
  const last = input.turns.at(-1)?.privacy;
  const { status } = input;
  if (status === null) {
    // The person's choice for the chat is known everywhere, and outranks an older turn.
    if (input.mode === "unmasked") return { kind: "notMasked", reason: "chat" };
    if (last?.state === "masked") {
      return { kind: "masked", sealed: 0, redacted: last.removed === true };
    }
    if (last?.state === "unmasked") return { kind: "notMasked", reason: last.reason };
    return null;
  }
  if (status.mode === "off") return { kind: "notMasked", reason: "off" };
  if (status.directProviders?.includes(input.driver) === true) {
    return { kind: "notMasked", reason: "direct" };
  }
  if (status.mode === "unconfigured") return { kind: "notSending", reason: "notSetUp" };
  if (!status.active) return { kind: "notSending", reason: "stopped" };
  if (status.acceptance?.blocked === true) return { kind: "notSending", reason: "terms" };
  const mode = input.mode ?? "masked";
  if (mode === "unmasked") return { kind: "notMasked", reason: "chat" };
  // The server decides which tools it can confine; a client only shows it.
  if (input.confinement?.confinable === false) {
    return { kind: "notSending", reason: "notConfinable" };
  }
  return { kind: "masked", sealed: input.sealed, redacted: mode === "redacted" };
};

/**
 * What the control beside the message box can do. `choose`: the person picks. `fixed`: a setting
 * outside the chat sends it as written. `readOnly`: it runs on another computer. `unavailable`:
 * nothing is sent; the chat's status says why. Every AI tool's chat can be sent Unmasked; one
 * whose tool cannot be confined here is refused when sent Masked or Redacted, and says so.
 */
export type ChatModeControl =
  | { readonly kind: "choose"; readonly mode: ChatPrivacyMode }
  | { readonly kind: "fixed"; readonly mode: "unmasked"; readonly reason: "off" | "direct" }
  | { readonly kind: "readOnly"; readonly mode: ChatPrivacyMode }
  | { readonly kind: "unavailable" };

/** The mode a control stands for: the one in force, or masked where it has none to offer. */
export const controlledMode = (control: ChatModeControl): ChatPrivacyMode =>
  control.kind === "unavailable" ? "masked" : control.mode;

export const chatModeControl = (
  input: Pick<ChatMaskingInput, "status" | "driver" | "mode">,
): ChatModeControl => {
  const { status } = input;
  if (status === null) return { kind: "readOnly", mode: input.mode ?? "masked" };
  if (status.mode === "off") return { kind: "fixed", mode: "unmasked", reason: "off" };
  if (status.directProviders?.includes(input.driver) === true) {
    return { kind: "fixed", mode: "unmasked", reason: "direct" };
  }
  if (status.mode === "unconfigured" || !status.active || status.acceptance?.blocked === true) {
    return { kind: "unavailable" };
  }
  return { kind: "choose", mode: input.mode ?? "masked" };
};

/** The one fact a turn's line leads with. */
export type TurnPrivacyHeadline =
  | { readonly kind: "replaced"; readonly count: number }
  /** The chat was redacted: this many values were sent as redaction labels. */
  | { readonly kind: "redacted"; readonly count: number }
  | { readonly kind: "nothingFound" }
  | { readonly kind: "notSent"; readonly count: number }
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

export const turnPrivacyHeadline = (record: PrivacyTurnRecord): TurnPrivacyHeadline => {
  if (record.state === "unmasked") return { kind: "unmasked" };
  const count = replacedValueCount(record);
  if (count > 0) return { kind: wasRedacted(record) ? "redacted" : "replaced", count };
  // A message that could not be checked was not handed over.
  if (record.refused > 0) return { kind: "notSent", count: record.refused };
  return { kind: "nothingFound" };
};
