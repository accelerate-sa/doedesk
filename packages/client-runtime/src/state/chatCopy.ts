import type {
  ChatPrivacyMode,
  DeidentifyItem,
  DeidentifyProtection,
  DeidentifyWorkspaceFile,
  OrchestrationV2ThreadProjection,
  ServerProvider,
  ThreadId,
  WorkingCopyAttachedFile,
  WorkingCopyHeldChange,
  WorkingCopyHeldPreview,
  WorkingCopyHeldReason,
  WorkingCopySettledChange,
  WorkingCopyStatus,
  WorkingCopyUpdateRequest,
  WorkingCopyWithheldReason,
} from "@t3tools/contracts";
import { providerNotConfinableReason } from "@t3tools/contracts";
import { collectComposerInlineTokens } from "@t3tools/shared/composerInlineTokens";
import { valueKey } from "@t3tools/shared/privacyKnownValues";
import { mFallback, msg, part, plural } from "gt-i18n";
import type { M, Msg } from "gt-i18n";

/**
 * What the screens show of a chat's de-identified copy: the files the AI has, the changes that
 * wait for the person, and whether the chosen AI tool can be de-identified on the computer the
 * chat runs on. Web and phone read the server's answers through this file only.
 */

export type { WorkingCopyAttachedFile };

export const checkSentence = (
  { phase, busy }: Pick<NonNullable<WorkingCopyStatus["check"]>, "phase" | "busy">,
  resolve: M = mFallback,
): string => {
  if (phase === "checking") return resolve(msg`Checking for private information…`);
  if (phase === "longer") return resolve(msg`This check is taking a little longer than usual.`);
  return busy
    ? resolve(msg`DoeDesk Cloud is busy. We’ll keep trying automatically.`)
    : resolve(msg`Still checking. You can keep writing while you wait.`);
};

export const KEEP_WAITING = msg`Keep waiting`;
export const TRY_LATER = msg`Try later`;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null;

/** Where a file the person gave the chat stands. */
export type ChatFileState =
  | "ready"
  | "preparing"
  | "leftOut"
  | "missing"
  /** Chosen for a chat that has not been sent: nothing of it is read until the first message. */
  | "chosen";

/** One thing the person gave the chat: a file, a folder with all it holds, or the whole folder. */
export interface ChatFileRow {
  /** The path in the person's folder. Empty for the whole folder. */
  readonly path: string;
  readonly kind: "file" | "folder" | "wholeFolder";
  readonly state: ChatFileState;
  /** For a folder: the files of it the AI has, and those it was not given. */
  readonly files: number;
  readonly leftOut: number;
  /** Of `files`, those the person reviewed themselves in the Studio. */
  readonly reviewed: number;
  /** For a file that was left out: why. */
  readonly reason: WorkingCopyWithheldReason | null;
}

export interface ChatFiles {
  /** False while the chat works in the person's own folder: it is unmasked. */
  readonly active: boolean;
  /** The chat has not been sent: the rows are what the person chose for its first message. */
  readonly draft: boolean;
  readonly rows: ReadonlyArray<ChatFileRow>;
  /** Files attached to messages of this chat that the AI has. */
  readonly attached: number;
  /** The attached files by id and name, those left out too. Empty from a server that sends only the count. */
  readonly attachedFiles: ReadonlyArray<WorkingCopyAttachedFile>;
  /** Files inside the folders given that the AI does not have, each with its reason. */
  readonly leftOut: ReadonlyArray<{
    readonly path: string;
    readonly reason: WorkingCopyWithheldReason;
  }>;
  /** Set while files are being de-identified. */
  readonly progress: { readonly done: number; readonly total: number } | null;
  /** The person has given this chat nothing. */
  readonly empty: boolean;
}

const isWholeFolder = (path: string): boolean => path === "" || path === ".";

export const chatFilesOf = (status: WorkingCopyStatus): ChatFiles => {
  const preparing = status.progress !== null;
  const reasonOf = new Map(status.withheld.map((file) => [file.path, file.reason]));
  const rows = status.items.map((item): ChatFileRow => {
    const whole = isWholeFolder(item.path);
    const kind = whole ? "wholeFolder" : item.kind === "folder" ? "folder" : "file";
    const reason = kind === "file" ? (reasonOf.get(item.path) ?? null) : null;
    const state: ChatFileState =
      item.kind === "missing"
        ? "missing"
        : status.draft === true
          ? "chosen"
          : item.files === 0 && item.withheld === 0 && preparing
            ? "preparing"
            : kind === "file" && item.files === 0 && item.withheld > 0
              ? "leftOut"
              : "ready";
    return {
      path: whole ? "" : item.path,
      kind,
      state,
      files: item.files,
      leftOut: item.withheld,
      reviewed: item.reviewed ?? 0,
      reason,
    };
  });
  const attachedFiles = status.attachedFiles ?? [];
  const shownAsRow = new Set(rows.filter((row) => row.state === "leftOut").map((row) => row.path));
  return {
    active: status.active,
    draft: status.draft === true,
    rows,
    attached: status.attached,
    attachedFiles,
    leftOut: status.withheld.filter((file) => !shownAsRow.has(file.path)),
    progress: status.progress,
    empty: status.items.length === 0 && status.attached === 0 && attachedFiles.length === 0,
  };
};

/**
 * How many files the AI has in this chat: each folder counts for the files of it that were
 * given, and what is only chosen for a chat not yet sent counts once, its files not yet read.
 */
export const filesGivenCount = (files: ChatFiles): number =>
  files.rows.reduce((count, row) => count + (row.state === "chosen" ? 1 : row.files), 0) +
  files.attached;

/** Why a file the person added is not given to the AI, in a few words. */
export const LEFT_OUT_REASONS: Readonly<Record<WorkingCopyWithheldReason, string>> = {
  unsupported: msg("this kind of file cannot be de-identified"),
  tooLarge: msg("too large to de-identify"),
  encrypted: msg("it is protected with a password"),
  unchecked: msg("a part of it could not be checked"),
  unavailable: msg("the check for personal details was not available"),
  unreadable: msg("it could not be opened"),
  linkOutside: msg("it is a link to a place outside the folder"),
  neverMirrored: msg("version history and dependency folders are not copied"),
  beyondLimits: msg("the folder is larger than what is copied"),
};

/** How many of the files given were reviewed by the person, as "12 of 200 reviewed by you". */
export const reviewedOfSentence = (
  reviewed: number,
  files: number,
  resolve: M = mFallback,
): string => resolve(msg`${{ reviewed }} of ${{ files }} reviewed by you`);

/** What a row of the list says under the file's name. Null when the name alone says it. */
export const chatFileNote = (row: ChatFileRow, resolve: M = mFallback): string | null => {
  switch (row.state) {
    case "missing":
      return resolve(msg("No longer in the folder"));
    case "preparing":
      return resolve(msg("Being prepared"));
    case "chosen":
      return resolve(msg("Checked for personal details when you send your message"));
    case "leftOut":
      return row.reason === null
        ? resolve(msg("Left out"))
        : resolve(msg`Left out: ${{ reason: resolve(LEFT_OUT_REASONS[row.reason]) }}`);
    case "ready": {
      if (row.kind === "file") {
        return row.reviewed > 0 ? resolve(msg("Reviewed by you")) : null;
      }
      const { files, leftOut } = row;
      const count =
        leftOut > 0
          ? resolve(
              msg`${plural({ files }, { one: part`${{ files }} file`, other: part`${{ files }} files` })}, ${{ leftOut }} left out`,
            )
          : resolve(
              msg`${plural({ files }, { one: part`${{ files }} file`, other: part`${{ files }} files` })}`,
            );
      return row.reviewed > 0
        ? `${count} · ${reviewedOfSentence(row.reviewed, row.files, resolve)}`
        : count;
    }
  }
};

const NOT_CONFINABLE_REFUSAL_TEXT = msg(
  "The AI tool this chat uses cannot be used in a Masked or Redacted chat on the computer this chat runs on. Choose another AI tool, or send this chat Unmasked.",
);

/** Why the list of files could not be changed, in a sentence the person can act on. */
const COPY_REFUSALS: Readonly<Record<string, string>> = {
  // The tool cannot be de-identified there: the state the chat also shows before sending.
  toolNotConfinable: NOT_CONFINABLE_REFUSAL_TEXT,
  inactive: msg(
    "This chat is Unmasked: your AI works in your own folder, so there is no list of files to change.",
  ),
  notConfinable: msg(
    "This folder is outside your home folder, where your AI cannot be kept to the files you give it. Move it under your home folder, or send this chat Unmasked.",
  ),
  notReady: msg(
    "De-identification is not set up yet, so files cannot be checked for personal details. Open Settings, then Privacy.",
  ),
  unavailable: msg(
    "The files could not be checked for personal details, so nothing was given to your AI. Try again in a moment.",
  ),
  busy: msg("Your AI is working in this chat right now. Try again when it has finished."),
  heldChanges: msg(
    "Changes your AI made in this chat are still waiting for you. Apply or discard them first, then change the privacy mode.",
  ),
  heldChangesFolder: msg(
    "Changes your AI made in this chat are still waiting for you. Apply or discard them first, then move this chat to another folder.",
  ),
  settled: msg("This change is not waiting any more."),
  failed: msg("The files could not be prepared for your AI."),
};

/** What to say when a change to a chat's files, or to a waiting change, was refused. */
export const copyRefusalSentence = (failure: unknown, resolve: M = mFallback): string => {
  const reason =
    isRecord(failure) && failure._tag === "WorkingCopyError" && typeof failure.reason === "string"
      ? failure.reason
      : "failed";
  return resolve(COPY_REFUSALS[reason] ?? COPY_REFUSALS.failed!);
};

/** What the person may do with a change that waits for them. */
export type HeldAction = "apply" | "discard" | "saveAsNew";

export interface HeldChange {
  readonly id: string;
  /** The file in the person's folder, where the change has one. For a rename, its new path. */
  readonly path: string | null;
  /** For a rename, the path the file has in the person's folder now. */
  readonly from: string | null;
  readonly kind: WorkingCopyHeldChange["kind"];
  readonly reason: WorkingCopyHeldReason;
  /**
   * The person's own text at the one place that could not be carried, where one place is the
   * reason. It holds real values, as the preview does.
   */
  readonly where: string | null;
  readonly actions: ReadonlyArray<HeldAction>;
}

const heldChangeOf = (change: WorkingCopyHeldChange): HeldChange => ({
  id: change.id,
  path: change.path,
  from: change.from,
  kind: change.kind,
  reason: change.reason,
  where: change.where ?? null,
  actions: [
    ...(change.appliable ? (["apply"] as const) : []),
    "discard",
    ...(change.savable ? (["saveAsNew"] as const) : []),
  ],
});

export const heldChangesOf = (status: WorkingCopyStatus): ReadonlyArray<HeldChange> =>
  status.held.map(heldChangeOf);

/** The changes one "apply all" carries out: every one the server lets the person apply. */
export const appliableChanges = (held: ReadonlyArray<HeldChange>): ReadonlyArray<HeldChange> =>
  held.filter((change) => change.actions.includes("apply"));

export interface HeldPreviewLine {
  readonly kind: "same" | "added" | "removed" | "gap";
  readonly text: string;
}

const MAX_PREVIEW_LINES = 400;
const PREVIEW_CONTEXT = 2;
/** Above this many line pairs the two texts are not compared: the new text is shown whole. */
const MAX_COMPARED = 400_000;

/** A text's lines. The line break that ends a file is not one more, empty line. */
const lines = (text: string): Array<string> => {
  const all = text.replace(/\r\n?/gu, "\n").split("\n");
  return all.length > 1 && all.at(-1) === "" ? all.slice(0, -1) : all;
};

/** The lines of two texts as kept, added and removed, by their longest common run of lines. */
const compareLines = (before: string, after: string): Array<HeldPreviewLine> => {
  const left = lines(before);
  const right = lines(after);
  if (left.length * right.length > MAX_COMPARED) {
    return right.map((text) => ({ kind: "added", text }));
  }
  const width = right.length + 1;
  const table = new Uint32Array((left.length + 1) * width);
  for (let i = left.length - 1; i >= 0; i -= 1) {
    for (let j = right.length - 1; j >= 0; j -= 1) {
      table[i * width + j] =
        left[i] === right[j]
          ? (table[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
    }
  }
  const result: Array<HeldPreviewLine> = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      result.push({ kind: "same", text: left[i] ?? "" });
      i += 1;
      j += 1;
    } else if ((table[(i + 1) * width + j] ?? 0) >= (table[i * width + j + 1] ?? 0)) {
      result.push({ kind: "removed", text: left[i] ?? "" });
      i += 1;
    } else {
      result.push({ kind: "added", text: right[j] ?? "" });
      j += 1;
    }
  }
  for (; i < left.length; i += 1) result.push({ kind: "removed", text: left[i] ?? "" });
  for (; j < right.length; j += 1) result.push({ kind: "added", text: right[j] ?? "" });
  return result;
};

/** Unchanged stretches shrink to a few lines either side of a change, and the whole to a screen. */
const trimPreview = (all: ReadonlyArray<HeldPreviewLine>): ReadonlyArray<HeldPreviewLine> => {
  const near = new Uint8Array(all.length);
  all.forEach((line, index) => {
    if (line.kind === "same") return;
    const from = Math.max(0, index - PREVIEW_CONTEXT);
    const to = Math.min(all.length - 1, index + PREVIEW_CONTEXT);
    for (let at = from; at <= to; at += 1) near[at] = 1;
  });
  const kept: Array<HeldPreviewLine> = [];
  all.forEach((line, index) => {
    if (near[index] === 1) kept.push(line);
    else if (kept.length > 0 && kept.at(-1)?.kind !== "gap") kept.push({ kind: "gap", text: "" });
  });
  while (kept.at(-1)?.kind === "gap") kept.pop();
  return kept.length > MAX_PREVIEW_LINES
    ? [...kept.slice(0, MAX_PREVIEW_LINES), { kind: "gap", text: "" }]
    : kept;
};

/**
 * What a waiting change does to the file's text, line by line, with the person's real values.
 * Null when there is nothing to show as text: the file is not text, or the two are the same.
 */
export const heldPreviewLines = (
  preview: Pick<WorkingCopyHeldPreview, "before" | "after">,
): ReadonlyArray<HeldPreviewLine> | null => {
  const { before, after } = preview;
  if (before === null && after === null) return null;
  const shown =
    before === null
      ? lines(after ?? "").map((text): HeldPreviewLine => ({ kind: "added", text }))
      : after === null
        ? lines(before).map((text): HeldPreviewLine => ({ kind: "removed", text }))
        : compareLines(before, after);
  const trimmed = trimPreview(shown);
  return trimmed.length === 0 ? null : trimmed;
};

/** What became of a change the person settled, on whichever device they settled it. */
export interface SettledChange {
  readonly id: string;
  readonly path: string | null;
  readonly outcome: "applied" | "discarded" | "savedAsNew";
  /** For a version saved as a new file: where it is in the person's folder. */
  readonly savedAs: string | null;
  /** When it was settled, as an ISO time. */
  readonly at: string;
}

const settledChangeOf = (change: WorkingCopySettledChange): SettledChange => ({
  id: change.id,
  path: change.path,
  outcome:
    change.resolution === "apply"
      ? "applied"
      : change.resolution === "discard"
        ? "discarded"
        : "savedAsNew",
  savedAs: change.savedAs,
  at: change.at,
});

/** The server's record of the changes the person settled in this chat, newest first. */
export const settledChangesOf = (
  status: Pick<WorkingCopyStatus, "settled">,
): ReadonlyArray<SettledChange> => (status.settled ?? []).map(settledChangeOf);

/** The settled changes the person has not been told of here: those after `since`, an ISO time. */
export const settledSince = (
  settled: ReadonlyArray<SettledChange>,
  since: string,
): ReadonlyArray<SettledChange> => {
  const from = Date.parse(since);
  return settled.filter((change) => Date.parse(change.at) > from);
};

/** The request that settles these changes one way. */
export const settleRequest = (
  threadId: ThreadId,
  ids: ReadonlyArray<string>,
  action: HeldAction,
): WorkingCopyUpdateRequest => ({ threadId, action: "resolve", ids: [...ids], resolution: action });

/**
 * What the server did with the changes it was asked to settle: those it no longer holds were
 * carried out; those it holds again were not, as when the person's file changed since.
 */
export const settledAndStillWaiting = (
  changes: ReadonlyArray<HeldChange>,
  after: Pick<WorkingCopyStatus, "held">,
): {
  readonly done: ReadonlyArray<HeldChange>;
  readonly stillWaiting: ReadonlyArray<HeldChange>;
} => {
  const waiting = new Set(after.held.map((change) => change.id));
  return {
    done: changes.filter((change) => !waiting.has(change.id)),
    stillWaiting: changes.filter((change) => waiting.has(change.id)),
  };
};

/** Said when the person asked for a change and the server held it again instead. */
export const notMadeSentence = (count: number, resolve: M = mFallback): string =>
  resolve(
    msg`${plural(
      { count },
      {
        one: part`${{ count }} change was not made: something changed in your folder since. It is still waiting, and now says why.`,
        other: part`${{ count }} changes were not made: something changed in your folder since. They are still waiting, and now say why.`,
      },
    )}`,
  );

/** Why a change waits for the person, and what they can do about it. */
const HELD_REASONS: Readonly<Record<WorkingCopyHeldReason, string>> = {
  approval: msg(
    "Your AI wants to make this change. Nothing in your folder changes until you approve it.",
  ),
  interrupted: msg(
    "Your AI's turn stopped before this change reached your folder. Look at it, then apply or discard it.",
  ),
  changedUnderneath: msg(
    "This file was changed in your folder after your AI got its copy. Your version is in your folder and the AI's is waiting: keep yours, use the AI's, or save the AI's as a new file beside yours.",
  ),
  removedUnderneath: msg(
    "This file was deleted, moved or renamed in your folder after your AI got its copy. You can put the AI's version back in its old place, or discard it.",
  ),
  replacedUnderneath: msg(
    "A folder or a link now stands where this file was in your folder. You can save the AI's version as a new file beside it, or discard it.",
  ),
  nameTaken: msg(
    "Your folder already has a file with this name, which your AI was not given. You can save the AI's file under a new name beside it, replace your file with it, or discard it.",
  ),
  openElsewhere: msg(
    "This file is open in Word, Excel or PowerPoint. Close it there, then apply the change.",
  ),
  unwritable: msg(
    "The change could not be written to your folder: the file or folder is read-only, in use, or its drive cannot be reached. Nothing was changed. Try again, or save the AI's version as a new file.",
  ),
  document: msg(
    "Your AI made or edited a PDF or a picture. DoeDesk cannot put the real values back into such a file: it shows stand-ins and covered areas where your AI could not see them. Nothing of yours was changed; you can keep the AI's file as a new file in your folder.",
  ),
  coveredPicture: msg(
    "Your AI changed a picture in this file that DoeDesk had covered parts of before showing it. What was under the cover cannot be put back into the AI's picture, so your file is unchanged. You can save the AI's version as a new file beside it.",
  ),
  removedValues: msg(
    "Your AI rewrote a part of this file from which DoeDesk had removed values, not replaced them with stand-ins. Removed values are kept nowhere, so they cannot be put back into the AI's version, and your file is unchanged. You can save the AI's version as a new file beside it; it shows [REDACTED] where the values were.",
  ),
  standInLeft: msg(
    "The AI's file holds a stand-in that DoeDesk has no value for, so it was not put in your folder. You can put it there as it is and correct it yourself.",
  ),
  name: msg(
    "The file's name holds a stand-in or a removed value that cannot be turned back, so it was not put in your folder.",
  ),
  notFollowed: msg(
    "Your AI's copy of this file could not be lined up with your file, so its edit was not carried over.",
  ),
  movedRedaction: msg(
    "The edit writes a removed value in a new place. A removed value is kept nowhere, so it cannot be put there.",
  ),
  linkOut: msg(
    "Your AI made a link that leads outside its working folder. It was not carried over.",
  ),
  outsideFolder: msg(
    "This change would be written through a link that leads outside your folder, so it was not made.",
  ),
  manyDeleted: msg(
    "Your AI removed most of the files it was given. They were not deleted from your folder.",
  ),
  attached: msg(
    "Your AI edited its copy of a file you attached. The attachment is not a file in your folder, so nothing was changed.",
  ),
};

/** The sentence under a waiting change. A reason from a newer server is said in general words. */
export const heldReasonSentence = (
  change: Pick<HeldChange, "reason">,
  resolve: M = mFallback,
): string =>
  resolve(
    HELD_REASONS[change.reason] ??
      msg("This change was not made to your files. You decide what happens to it."),
  );

export const HELD_KIND_LABELS: Readonly<Record<HeldChange["kind"], string | Msg>> = {
  edited: msg({ context: "label on a file: the AI changed it" })`Edited`,
  created: msg({ context: "label on a file: the AI made it" })`New file`,
  deleted: msg({ context: "label on a file: the AI removed it" })`Deleted`,
  renamed: msg({ context: "label on a file: the AI gave it another name" })`Renamed`,
  link: msg({ context: "label on a file: the AI made a link to another file" })`Link`,
};

/**
 * The button for an action, worded for what it does to the person's own file: where theirs
 * changed, discarding is keeping it; where the name is taken, applying replaces their file.
 */
export const heldActionLabel = (
  action: HeldAction,
  change: Pick<HeldChange, "reason">,
  resolve: M = mFallback,
): string => {
  switch (action) {
    case "apply":
      return change.reason === "nameTaken"
        ? resolve(msg("Replace my file with the AI's"))
        : resolve(msg("Use the AI's version"));
    case "saveAsNew":
      return resolve(msg("Save as a new file"));
    case "discard":
      return change.reason === "changedUnderneath"
        ? resolve(msg("Keep my version"))
        : resolve(msg("Discard the AI's version"));
  }
};

/** What the chat says once a change is settled. */
export const settledSentence = (
  settled: Pick<SettledChange, "outcome"> & { readonly savedName?: string | null },
  name: string | null,
  resolve: M = mFallback,
): string => {
  switch (settled.outcome) {
    case "applied":
      return name === null
        ? resolve(msg("Your AI's change was made to your folder."))
        : resolve(msg`${{ name }}: your AI's version is now in your folder.`);
    case "discarded":
      return name === null
        ? resolve(msg("Your AI's change was discarded. Your folder is unchanged."))
        : resolve(msg`${{ name }}: your AI's version was discarded. Your file is unchanged.`);
    case "savedAsNew":
      if (name !== null && settled.savedName != null) {
        return resolve(
          msg`${{ name }}: your AI's version was saved beside yours as ${{ savedName: settled.savedName }}.`,
        );
      }
      return name === null
        ? resolve(msg("Your AI's version was saved as a new file beside yours."))
        : resolve(msg`${{ name }}: your AI's version was saved as a new file beside yours.`);
  }
};

/** Said before a chat is deleted while changes of its AI still wait: they go with it. */
export const deleteDiscardsWaitingSentence = (count: number, resolve: M = mFallback): string =>
  resolve(
    msg`${plural(
      { count },
      {
        one: part`${{ count }} change your AI made is still waiting for you. Deleting discards it; your folder stays as it is. Delete anyway?`,
        other: part`${{ count }} changes your AI made are still waiting for you. Deleting discards them; your folder stays as it is. Delete anyway?`,
      },
    )}`,
  );

/** Whether the computer a chat runs on can de-identify an AI tool. */
export type ToolConfinement =
  | { readonly kind: "confinable" }
  /** `reason`: the server's reason, or `refused` when it refused a turn of the chat for it. */
  | { readonly kind: "notConfinable"; readonly reason: string }
  /** No tool is chosen yet, so there is nothing to say. */
  | { readonly kind: "unknown" };

const UNKNOWN_CONFINEMENT: ToolConfinement = { kind: "unknown" };
const CONFINABLE: ToolConfinement = { kind: "confinable" };

/** What the server says of a tool. A tool it says nothing about is not offered de-identified. */
export const toolConfinementOf = (provider: ServerProvider | undefined): ToolConfinement => {
  if (provider === undefined) return UNKNOWN_CONFINEMENT;
  const { confinement } = provider;
  if (confinement?.confinable === true) return CONFINABLE;
  return { kind: "notConfinable", reason: confinement?.reason ?? "notSaid" };
};

/** The server refused the chat's latest turn: its tool cannot be de-identified there. */
export interface ConfinementRefusal {
  readonly providerInstanceId: string;
  /** The server's reason for it, or `refused` when it gave none. */
  readonly reason: string;
}

/** True for a turn's failure that is the server's refusal of a tool it cannot de-identify. */
export const isNotConfinableFailure = (code: string | null | undefined): boolean =>
  providerNotConfinableReason(code) !== undefined;

/** The refusal of a chat's latest turn, or null when that turn was not refused for this. */
export const confinementRefusalOf = (
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "turnItems">,
): ConfinementRefusal | null => {
  const latest = projection.runs.reduce<OrchestrationV2ThreadProjection["runs"][number] | null>(
    (last, run) => (last === null || run.ordinal > last.ordinal ? run : last),
    null,
  );
  if (latest === null) return null;
  for (const item of projection.turnItems) {
    if (item.type !== "error" || item.runId !== latest.id) continue;
    const reason = providerNotConfinableReason(item.failure.code);
    if (reason !== undefined) {
      return { providerInstanceId: latest.providerInstanceId, reason: reason || "refused" };
    }
  }
  return null;
};

/**
 * What is known about the tool a chat would use next: what the server says of the tool, and its
 * refusal of the chat's last turn with the same tool, which is the same state met at send time.
 */
export const confinementInChat = (
  ofTool: ToolConfinement,
  refusal: ConfinementRefusal | null,
  providerInstanceId: string | null | undefined,
): ToolConfinement =>
  ofTool.kind !== "notConfinable" &&
  refusal !== null &&
  refusal.providerInstanceId === providerInstanceId
    ? { kind: "notConfinable", reason: refusal.reason }
    : ofTool;

/** Why a tool gets no Masked or Redacted chat, for each reason the server gives. */
const NOT_CONFINABLE_REASONS: Readonly<Record<string, (tool: string) => string | Msg>> = {
  noDescription: (tool) =>
    msg`${{ tool }} cannot be used in a Masked or Redacted chat yet: DoeDesk cannot keep it to the files you give a chat.`,
  notProven: (tool) =>
    msg`${{ tool }} cannot be used in a Masked or Redacted chat yet: it has not been tested on the kind of computer this chat runs on.`,
  operatingSystem: (tool) =>
    msg`${{ tool }} cannot be used in a Masked or Redacted chat on the operating system of the computer this chat runs on.`,
  sandboxMissing: (tool) =>
    msg`${{ tool }} cannot be used in a Masked or Redacted chat: the computer this chat runs on is missing a program DoeDesk needs for it.`,
  sandboxBlocked: (tool) =>
    msg`${{ tool }} cannot be used in a Masked or Redacted chat: the computer this chat runs on does not allow the protection that keeps it inside the copy of your files. On Ubuntu, an administrator can allow it.`,
  signInUnreachable: (tool) =>
    msg`${{ tool }} cannot be used in a Masked or Redacted chat: its sign-in cannot be reached from one. Sign in to ${{ tool }} again in Settings, under AI accounts, then send again.`,
};

/** One plain sentence saying why a Masked or Redacted message to this tool is not sent. */
export const notConfinableSentence = (
  confinement: Extract<ToolConfinement, { kind: "notConfinable" }>,
  tool: string,
  resolve: M = mFallback,
): string => {
  const known = NOT_CONFINABLE_REASONS[confinement.reason];
  return resolve(
    known === undefined
      ? msg`${{ tool }} cannot be used in a Masked or Redacted chat on the computer this chat runs on.`
      : known(tool),
  );
};

/** The tools this computer can de-identify, for "choose another AI tool". */
export const confinableProviders = (
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<ServerProvider> =>
  providers.filter(
    (provider) =>
      provider.enabled && provider.installed && toolConfinementOf(provider).kind === "confinable",
  );

/** True when a message about to be sent names a file or folder, or carries one. */
export const messageGivesFiles = (input: {
  readonly prompt: string;
  readonly attachments: number;
}): boolean =>
  input.attachments > 0 ||
  // A mention is read up to the next space, as the server reads it.
  collectComposerInlineTokens(`${input.prompt} `).some((token) => token.type === "mention");

/**
 * Whether to say, before a first message goes, that the AI has been given no file. Only where
 * the AI would otherwise answer that it sees nothing: a de-identified chat in a folder that has
 * files, with nothing attached, named or added, and the person not yet told.
 */
export const firstMessageIsEmptyHanded = (input: {
  /** The chat's mode as it will be sent. */
  readonly mode: ChatPrivacyMode;
  /** No message of this chat has been sent yet. */
  readonly firstMessage: boolean;
  readonly folderHasFiles: boolean;
  readonly prompt: string;
  readonly attachments: number;
  /** The chat's copy already holds something the person added. */
  readonly chatHasFiles: boolean;
  /** The person was told in this chat and chose to send. */
  readonly acknowledged: boolean;
}): boolean =>
  input.mode !== "unmasked" &&
  input.firstMessage &&
  input.folderHasFiles &&
  !input.chatHasFiles &&
  !input.acknowledged &&
  input.prompt.trim() !== "" &&
  !messageGivesFiles(input);

/** Whether a message that gives the AI new files stops for the person before it is sent. */
export type ReviewStop =
  /** Stops once and shows what will be given: the person reviews it or sends. The default. */
  | "ask"
  /** Nothing of the folder reaches the AI until the person has reviewed it. */
  | "strict"
  | "off";

/** The folder's two settings read as the one choice the person makes. Unknown is the default. */
export const reviewStopOf = (
  policy: {
    readonly requireReviewBeforeAi: boolean;
    readonly alwaysReviewBeforeSend: boolean;
  } | null,
): ReviewStop =>
  policy === null
    ? "ask"
    : policy.requireReviewBeforeAi
      ? "strict"
      : policy.alwaysReviewBeforeSend
        ? "ask"
        : "off";

export const reviewStopPolicy = (
  stop: ReviewStop,
): { readonly requireReviewBeforeAi: boolean; readonly alwaysReviewBeforeSend: boolean } => ({
  requireReviewBeforeAi: stop === "strict",
  alwaysReviewBeforeSend: stop !== "off",
});

/** Something a message would give the AI that this chat has not given it before. */
export interface NewlyGiven {
  /** The path in the person's folder. Empty for the whole folder. */
  readonly path: string;
  /** `unknown`: named in the message, where only the server knows a file from a folder. */
  readonly kind: "file" | "folder" | "unknown";
}

/** As many files as the stop lists one by one. More, or a folder, is summed up in a line. */
const REVIEW_STOP_MAX_ROWS = 8;

const folderPath = (path: string): string => {
  const trimmed = path.replace(/^(?:\.\/)+/u, "").replace(/\/+$/u, "");
  return trimmed === "." ? "" : trimmed;
};

const covers = (folder: string, path: string): boolean =>
  folder === "" || folder === path || path.startsWith(`${folder}/`);

/**
 * The paths a sent chat already holds, a folder standing for all inside it and the empty path
 * for the whole folder. A chat not yet sent holds nothing: what is chosen for it is all new.
 */
export const givenPathsOf = (
  status: Pick<WorkingCopyStatus, "items" | "draft"> | null,
): ReadonlyArray<string> =>
  status === null || status.draft === true
    ? []
    : status.items.flatMap((item) => (item.kind === "missing" ? [] : [folderPath(item.path)]));

/** Whether a file lies in what the chat holds. */
export const isGivenPath = (given: ReadonlyArray<string>, path: string): boolean =>
  given.some((folder) => covers(folder, path));

/**
 * What sending this message would newly give the AI from the person's folder: what was chosen
 * for a chat not yet sent, what was added to the chat since its last message, and what the
 * message names that the chat does not hold already. Files given before do not come back.
 */
export const newlyGivenOf = (input: {
  readonly status: Pick<WorkingCopyStatus, "items" | "draft"> | null;
  readonly prompt: string;
  /** Paths added to a sent chat from the list of files, since its last message. */
  readonly addedSinceSend: ReadonlyArray<string>;
}): ReadonlyArray<NewlyGiven> => {
  const items = (input.status?.items ?? []).map((item) => ({
    path: folderPath(item.path),
    kind: item.kind,
  }));
  const added = new Set(input.addedSinceSend.map(folderPath));
  const chosen = items.flatMap((item): ReadonlyArray<NewlyGiven> =>
    item.kind !== "missing" && (input.status?.draft === true || added.has(item.path))
      ? [{ path: item.path, kind: item.path === "" ? "folder" : item.kind }]
      : [],
  );
  const named = collectComposerInlineTokens(`${input.prompt} `).flatMap(
    (token): ReadonlyArray<NewlyGiven> => {
      if (token.type !== "mention") return [];
      const path = folderPath(token.value);
      return items.some((item) => covers(item.path, path))
        ? []
        : [{ path, kind: path === "" ? "folder" : "unknown" }];
    },
  );
  const all = [...chosen, ...named];
  return all.filter(
    (entry, index) =>
      all.findIndex((other) => other.path === entry.path) === index &&
      !all.some(
        (other) =>
          other.path !== entry.path &&
          other.kind !== "file" &&
          covers(other.path, entry.path) &&
          (other.kind === "folder" || other.path === ""),
      ),
  );
};

/** A folder, or more single files than are listed one by one, summed up in a line. */
export interface ReviewStopFolderRow {
  readonly id: string;
  readonly kind: "wholeFolder" | "folder" | "files";
  /** The folder's path from the person's folder. Null for the whole folder and for a sum of files. */
  readonly path: string | null;
  /** Null until the folder's files have been counted. */
  readonly files: number | null;
  /** Of them, those the person has reviewed. */
  readonly reviewed: number | null;
}

type ListedFile = Pick<DeidentifyWorkspaceFile, "path" | "status">;

/**
 * What a held message gives, as the stop lists it: single files by path, and folders summed up.
 * `listing` is the folder's files as the computer lists them, or null before it has answered;
 * only it can tell a named folder from a named file.
 */
export const reviewStopRows = (
  items: ReadonlyArray<NewlyGiven>,
  listing: ReadonlyArray<ListedFile> | null,
): {
  readonly single: ReadonlyArray<string>;
  readonly folders: ReadonlyArray<ReviewStopFolderRow>;
} => {
  const single: Array<string> = [];
  const folders: Array<ReviewStopFolderRow> = [];
  for (const item of items) {
    const isFolder =
      item.path === "" ||
      item.kind === "folder" ||
      (item.kind === "unknown" &&
        listing !== null &&
        !listing.some((file) => file.path === item.path) &&
        listing.some((file) => covers(item.path, file.path)));
    if (!isFolder) {
      single.push(item.path);
      continue;
    }
    const inside = listing?.filter((file) => covers(item.path, file.path)) ?? null;
    folders.push({
      id: `folder:${item.path}`,
      kind: item.path === "" ? "wholeFolder" : "folder",
      path: item.path === "" ? null : item.path,
      files: inside?.length ?? null,
      reviewed: inside?.filter((file) => file.status === "reviewed").length ?? null,
    });
  }
  if (single.length <= REVIEW_STOP_MAX_ROWS) return { single, folders };
  return {
    single: [],
    folders: [
      ...folders,
      {
        id: "files",
        kind: "files",
        path: null,
        files: single.length,
        reviewed:
          listing === null
            ? null
            : listing.filter((file) => file.status === "reviewed" && single.includes(file.path))
                .length,
      },
    ],
  };
};

/**
 * The files a held message gives that still wait for the person's look, in the folder's order:
 * each single file, and each file inside a folder that is given. A file the computer leaves out
 * of the review is not among them.
 */
export const reviewStopWaiting = (
  items: ReadonlyArray<NewlyGiven>,
  listing: ReadonlyArray<ListedFile>,
): ReadonlyArray<string> =>
  listing
    .filter(
      (file) =>
        file.status !== "reviewed" &&
        file.status !== "skipped" &&
        items.some((item) => covers(item.path, file.path)),
    )
    .map((file) => file.path);

/** What each kind of stand-in is called. A kind this build does not know is shown as Other. */
const KIND_LABELS: Readonly<Record<string, string | Msg>> = {
  PERSON: msg({ context: "kind of masked value: names of people" })`People`,
  ORG: msg({ context: "kind of masked value" })`Organizations`,
  LOCATION: msg({ context: "kind of masked value: cities, districts, countries" })`Places`,
  ADDRESS: msg({ context: "kind of masked value: street addresses" })`Addresses`,
  PHONE: msg({ context: "kind of masked value" })`Phone numbers`,
  EMAIL: msg({ context: "kind of masked value" })`Email addresses`,
  ID: msg("Identifiers"),
  IBAN: msg({ context: "kind of masked value: bank account numbers in IBAN form" })`IBANs`,
  ACCOUNT: msg({ context: "kind of masked value" })`Account numbers`,
  DATE: msg("Dates of birth"),
  EVENT: msg("Event dates"),
  DAY: msg("Relative days"),
  AGE: msg("Ages"),
  BAND: msg("Age ranges"),
  ROLE: msg("Roles"),
  PLACE: msg("Places"),
  PAY: msg("Pay"),
  MONEY: msg("Monetary amounts"),
  TERM: msg("Private terms"),
  URL: msg({ context: "kind of masked value: web addresses" })`Links`,
  AMOUNT: msg({ context: "kind of masked value: sums of money, measurements" })`Amounts`,
  PARCEL: msg({ context: "kind of masked value: land parcel numbers" })`Parcel numbers`,
  DEED: msg({ context: "kind of masked value: title deed numbers" })`Deed numbers`,
  CASE: msg("Record references"),
  OTHER: msg({ context: "kind of masked value: none of the named kinds" })`Other`,
};

/** The label of a kind of stand-in, as a message to resolve where it is shown. */
export const standInKindLabel = (kind: string): string | Msg =>
  KIND_LABELS[kind] ?? KIND_LABELS.OTHER!;

/** What a found value is, in the app's language. The server's own label is English. */
export const FOUND_KIND_LABELS: Readonly<Record<string, string | Msg>> = {
  PERSON: msg({ context: "a person's name" })`Name`,
  ORG: msg("Organisation"),
  LOCATION: msg("Place"),
  ADDRESS: msg("Address"),
  PHONE: msg("Phone number"),
  EMAIL: msg("Email address"),
  ID: msg("Identifier"),
  IBAN: msg("IBAN"),
  ACCOUNT: msg("Account number"),
  DATE: msg("Date of birth"),
  EVENT: msg("Event date"),
  DAY: msg("Relative day"),
  AGE: msg("Age"),
  BAND: msg("Age range"),
  ROLE: msg("Role"),
  PLACE: msg("Place"),
  PAY: msg("Pay"),
  MONEY: msg("Monetary amount"),
  TERM: msg("Private term"),
  URL: msg({ context: "a web address" })`Link`,
  AMOUNT: msg({ context: "an amount of money" })`Amount`,
  PARCEL: msg({ context: "a parcel of land" })`Parcel`,
  DEED: msg({ context: "a title deed" })`Deed`,
  CASE: msg("Record reference"),
  OTHER: msg({ context: "a personal detail of no named kind" })`Other`,
};

const MARKED_BY_HAND = msg("Marked by hand");
const UNREAD_WRITING = msg("Unread writing");
const UNREAD_MARKS = msg("Unread marks");

/**
 * What a found value is called where the file itself is not shown, as on a phone: its kind, or
 * what the mark covers when there are no words to name.
 */
export const foundValueLabel = (
  item: Pick<DeidentifyItem, "source" | "origin" | "kind" | "label">,
  resolve: M = mFallback,
): string => {
  if (item.source === "manual") return resolve(MARKED_BY_HAND);
  if (item.origin === "unreadable") return resolve(UNREAD_WRITING);
  if (item.origin === "ink") return resolve(UNREAD_MARKS);
  // What a code holds only the server knows, and says in English in `label`.
  if (item.origin === "code") return item.label;
  const known = FOUND_KIND_LABELS[item.kind];
  return known === undefined ? item.label : resolve(known);
};

/** The mentions of one value in a file: what a person decides about together. */
export interface FoundValueGroup {
  readonly key: string;
  /** What the items share, where one choice can decide them all. */
  readonly value: string | undefined;
  readonly items: ReadonlyArray<DeidentifyItem>;
  /**
   * The value as it is written whole. After an attached ل an Arabic value stands without its ا
   * («لمنصوري» in «للمنصوري»): that mention is not what the value is called.
   */
  readonly words: string | undefined;
  /** The action every mention has, or null where they differ. */
  readonly action: DeidentifyItem["action"] | null;
  /**
   * `keep`: sent as written because the person's list says the value is never hidden. `hide`:
   * on their list of what is hidden wherever it stands.
   */
  readonly rule: "hide" | "keep" | undefined;
}

/** Found values by the value they mention, in the order the file first holds each one. */
export const foundValueGroups = (
  items: ReadonlyArray<DeidentifyItem>,
): ReadonlyArray<FoundValueGroup> => {
  const groups = new Map<string, Array<DeidentifyItem>>();
  for (const item of items) {
    const key = item.value === undefined ? `item:${item.id}` : `value:${item.value}`;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [item]);
    else group.push(item);
  }
  return [...groups].map(([key, group]) => {
    const [first] = group;
    const action = first?.action ?? null;
    const whole = group.find(
      (item) => item.preview !== undefined && valueKey(item.preview) === item.value,
    );
    return {
      key,
      value: first?.value,
      items: group,
      words: (whole ?? first)?.preview,
      action: group.every((item) => item.action === action) ? action : null,
      rule: group.every((item) => item.rule === "keep" && item.action === "keep")
        ? "keep"
        : group.some((item) => item.rule === "hide")
          ? "hide"
          : undefined,
    };
  });
};

/** How many of a file's found values the copy hides: all but those the person keeps. */
export const hiddenValueCount = (items: ReadonlyArray<Pick<DeidentifyItem, "action">>): number =>
  items.filter((item) => item.action !== "keep").length;

/**
 * What a found value is filed under where a person filters or groups them: its kind, or what it
 * is when it has none. Unread writing and unread marks share `unreadable`.
 */
export type FoundCategory = "unreadable" | "code" | "manual" | (string & {});

type Categorised = Pick<DeidentifyItem, "source" | "origin" | "kind">;

export const foundItemCategory = (item: Categorised): FoundCategory => {
  if (item.source === "manual") return "manual";
  if (item.origin === "unreadable" || item.origin === "ink") return "unreadable";
  if (item.origin === "code") return "code";
  return item.kind;
};

export const foundGroupCategory = (group: Pick<FoundValueGroup, "items">): FoundCategory => {
  const [first] = group.items;
  return first === undefined ? "OTHER" : foundItemCategory(first);
};

/** Hidden because it could not be read, not because a personal detail was found in it. */
export const isPrecautionaryCategory = (category: FoundCategory): boolean =>
  category === "unreadable";

const FOUND_CATEGORY_LABELS: Readonly<Record<string, string | Msg>> = {
  ...FOUND_KIND_LABELS,
  unreadable: msg({
    context: "filter label for writing or marks that could not be read",
  })`Unread`,
  code: msg("QR & barcodes"),
  manual: MARKED_BY_HAND,
};

export const foundCategoryLabel = (category: FoundCategory, resolve: M = mFallback): string => {
  const known = FOUND_CATEGORY_LABELS[category];
  return known === undefined ? category : resolve(known);
};

export interface FoundCategorySummary {
  readonly category: FoundCategory;
  /** Number of value groups (rows) in this category. */
  readonly groups: number;
  /** Total individual occurrences/items across those groups. */
  readonly items: number;
  /** Number of individual items currently hidden (action !== "keep"). */
  readonly hidden: number;
}

const TRAILING_CATEGORIES: ReadonlyArray<FoundCategory> = ["code", "manual", "unreadable"];

/**
 * The categories a file's found values fall in: kinds first, the most values first, then codes,
 * marks made by hand, and what could not be read.
 */
export const foundCategorySummaries = (
  groups: ReadonlyArray<FoundValueGroup>,
): ReadonlyArray<FoundCategorySummary> => {
  const summaries = new Map<FoundCategory, FoundCategorySummary>();
  for (const group of groups) {
    const category = foundGroupCategory(group);
    const summary = summaries.get(category);
    summaries.set(category, {
      category,
      groups: (summary?.groups ?? 0) + 1,
      items: (summary?.items ?? 0) + group.items.length,
      hidden: (summary?.hidden ?? 0) + hiddenValueCount(group.items),
    });
  }
  const kinds = [...summaries.values()]
    .filter((summary) => !TRAILING_CATEGORIES.includes(summary.category))
    .sort((a, b) => b.groups - a.groups);
  const trailing = TRAILING_CATEGORIES.flatMap((category) => summaries.get(category) ?? []);
  return [...kinds, ...trailing];
};

/** Whether an item shows under a chosen category; `null` is no filter. */
export const matchesFoundCategory = (item: Categorised, category: FoundCategory | null): boolean =>
  category === null || foundItemCategory(item) === category;

/** What sending a chat unmasked means, asked where the app cannot know it was read before. */
export const UNMASKED_CONSENT = msg(
  "This chat will be sent as written: names and other personal details in your messages and files reach the AI company, and your AI can reach your whole computer, DoeDesk's data folder included.",
);

/** Where the permission mode is chosen: what it means in a chat that works on a copy. */
export const COPY_PERMISSION_NOTE = msg(
  "In a Masked or Redacted chat your AI's commands run on the de-identified copy and need no approval. With Ask first, its changes to your files wait until you approve them.",
);

export const PROTECTION_NAMES = {
  general: msg("General"),
  extra: msg("Enhanced"),
  custom: msg("Custom"),
} as const;
export const PROTECTION_DETAILS = {
  general: msg(
    "Hide names, contact details, birth dates, account numbers and private record references. Keep ordinary dates and amounts useful.",
  ),
  extra: msg(
    "Also hide event dates, ages, job titles, places and pay. Leave other amounts visible.",
  ),
  custom: msg("Keep the general protections. Choose what else to hide or show less precisely."),
} as const;
export const PROTECTION_FIELDS = [
  { key: "roles", label: msg("Job titles and roles") },
  { key: "places", label: msg("Cities and other places") },
  { key: "salaries", label: msg("Salaries and pay") },
  { key: "amounts", label: msg("All monetary amounts, including pay") },
] as const;
export const DATE_CHOICES = [
  { value: "keep", label: msg("Keep dates") },
  { value: "hide", label: msg("Hide dates") },
  { value: "relative", label: msg("Show days apart") },
] as const;
export const AGE_CHOICES = [
  { value: "keep", label: msg("Keep ages") },
  { value: "hide", label: msg("Hide ages") },
  { value: "bands", label: msg("Show age ranges") },
] as const;
export const protectionTerms = (value: string): ReadonlyArray<string> | null => {
  const terms = [
    ...new Set(
      value
        .split(/\r?\n/u)
        .map((term) => term.trim())
        .filter(Boolean),
    ),
  ];
  return terms.length <= 100 && terms.every((term) => /^\S[^\r\n]{1,198}\S$/u.test(term))
    ? terms
    : null;
};

export const sameProtection = (
  saved: DeidentifyProtection | undefined,
  requested: DeidentifyProtection,
): boolean =>
  saved !== undefined &&
  saved.dates === requested.dates &&
  saved.ages === requested.ages &&
  PROTECTION_FIELDS.every(({ key }) => saved[key] === requested[key]) &&
  saved.terms.length === requested.terms.length &&
  saved.terms.every((word, i) => word === requested.terms[i]);
