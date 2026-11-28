import type {
  ChatPrivacyMode,
  OrchestrationV2ThreadProjection,
  PrivacyStatus,
  PrivacyTurnRecord,
  RunId,
} from "@t3tools/contracts";

/** A run and what the privacy gateway did for it. */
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

/**
 * Drivers whose requests were measured going through the gateway rewritten, and the one whose
 * model hosts the gateway refuses. See docs/operations/provider-connections.md. Every other
 * driver counts as masked only once a turn of the chat shows a rewritten request.
 */
const MEASURED_DRIVERS: ReadonlySet<string> = new Set(["claudeAgent", "codex"]);
const BLOCKED_DRIVERS: ReadonlySet<string> = new Set(["cursor"]);
/**
 * Drivers whose every model request names its chat, so the gateway can send one chat redacted or
 * as written and still mask the next (`sessionsNamedIn` in the privacy gateway). A request of any
 * other driver names no chat and is masked whatever the chat's mode says.
 */
const CHAT_NAMING_DRIVERS: ReadonlySet<string> = new Set(["claudeAgent", "codex"]);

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
   * `unmeasured`: this AI tool was never checked with the gateway and no turn here shows a
   * rewritten request. `unseen`: the last finished turn went by without one.
   */
  | { readonly kind: "unconfirmed"; readonly reason: "unmeasured" | "unseen" }
  | {
      readonly kind: "notSending";
      readonly reason: "notSetUp" | "terms" | "stopped" | "blocked";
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
}

/** The mode the gateway carries out for this chat's driver: one it cannot tell apart is masked. */
const carriedOutMode = (input: Pick<ChatMaskingInput, "driver" | "mode">): ChatPrivacyMode =>
  CHAT_NAMING_DRIVERS.has(input.driver) ? (input.mode ?? "masked") : "masked";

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
    if (last?.state === "masked" && last.rewritten > 0) {
      return { kind: "masked", sealed: 0, redacted: last.removed === true };
    }
    if (last?.state === "unmasked") return { kind: "notMasked", reason: last.reason };
    if (last?.state === "unseen") return { kind: "unconfirmed", reason: "unseen" };
    return null;
  }
  if (status.mode === "off") return { kind: "notMasked", reason: "off" };
  if (status.directProviders?.includes(input.driver) === true) {
    return { kind: "notMasked", reason: "direct" };
  }
  if (status.mode === "unconfigured") return { kind: "notSending", reason: "notSetUp" };
  if (!status.active) return { kind: "notSending", reason: "stopped" };
  if (status.acceptance?.blocked === true) return { kind: "notSending", reason: "terms" };
  if (BLOCKED_DRIVERS.has(input.driver)) return { kind: "notSending", reason: "blocked" };
  const mode = carriedOutMode(input);
  if (mode === "unmasked") return { kind: "notMasked", reason: "chat" };
  const masked = { kind: "masked", sealed: input.sealed, redacted: mode === "redacted" } as const;
  // The chat's own last turn outranks what was measured for the tool in general.
  if (last?.state === "masked" && last.rewritten > 0) return masked;
  if (last?.state === "unseen") return { kind: "unconfirmed", reason: "unseen" };
  return MEASURED_DRIVERS.has(input.driver)
    ? masked
    : { kind: "unconfirmed", reason: "unmeasured" };
};

/**
 * What the control beside the message box can do. `choose`: the person picks. `fixed`: a setting
 * outside the chat sends it as written. `readOnly`: it runs on another computer. `unavailable`:
 * nothing is sent, or this AI tool's chats cannot be told apart; the chat's status says why.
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
  if (
    status.mode === "unconfigured" ||
    !status.active ||
    status.acceptance?.blocked === true ||
    !CHAT_NAMING_DRIVERS.has(input.driver)
  ) {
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
  | { readonly kind: "unmasked" }
  | { readonly kind: "unseen" };

/** Distinct values the gateway replaced in what was sent during the turn. */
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
  if (record.state === "unseen") return { kind: "unseen" };
  const count = replacedValueCount(record);
  if (count > 0) return { kind: wasRedacted(record) ? "redacted" : "replaced", count };
  // Nothing went out rewritten: what there is to say is that requests were held back.
  if (record.rewritten === 0) return { kind: "notSent", count: record.refused };
  return { kind: "nothingFound" };
};
