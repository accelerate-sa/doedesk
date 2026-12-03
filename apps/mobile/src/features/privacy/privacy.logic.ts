import {
  folderHasSealed,
  holdsSealed,
  type TurnPrivacyHeadline,
} from "@t3tools/client-runtime/state/thread-privacy";
import type {
  ChatPrivacyMode,
  PrivacyClearAnswer,
  PrivacySealedListing,
  PrivacySealedProvenanceSpan,
  PrivacySignInMethod,
  PrivacyStatus,
  PrivacyTurnRecord,
  PrivacyTurnValues,
  PrivacyVault,
  PrivacyVaultEntry,
} from "@t3tools/contracts";
import { msg } from "gt-react-native";

import { m, type MessageResolver } from "../../i18n/messages";

/** The three modes of a chat, in the order they are offered. */
export const CHAT_MODES: ReadonlyArray<ChatPrivacyMode> = ["masked", "redacted", "unmasked"];

export const CHAT_MODE_LABELS: Readonly<Record<ChatPrivacyMode, string>> = {
  masked: msg("Masked", {
    $context: "mode of a chat: personal details are replaced with stand-ins before sending",
  }),
  redacted: msg("Redacted", {
    $context: "mode of a chat: personal details are removed before sending",
  }),
  unmasked: msg("Unmasked", {
    $context: "mode of a chat: it is sent as written, personal details included",
  }),
};

export const CHAT_MODE_DESCRIPTIONS: Readonly<Record<ChatPrivacyMode, string>> = {
  masked: msg("Personal details are replaced with stand-ins and put back in the reply."),
  redacted: msg("Personal details are removed. Nothing is put back in the reply."),
  unmasked: msg(
    "Sent as written, personal details included. Your AI can reach your whole computer.",
  ),
};

/**
 * The mode a chat started now begins in: the one the person used last on that computer, but
 * never Unmasked in a folder that has sealed files. Masked while the computer has not said.
 */
export const startingChatMode = (
  status: PrivacyStatus | null,
  sealedFolder: boolean,
): ChatPrivacyMode => {
  const last = status?.lastChatMode ?? "masked";
  return last === "unmasked" && sealedFolder ? "masked" : last;
};

/**
 * The mode a new chat is created with. Left out for Masked, and while the computer's settings
 * are not known here: its server then starts the chat masked.
 */
export const newChatPrivacyMode = (input: {
  readonly status: PrivacyStatus | null;
  readonly chosen: ChatPrivacyMode | null;
  readonly sealedFolder: boolean;
}): ChatPrivacyMode | undefined => {
  if (input.status === null && input.chosen === null) return undefined;
  const mode = input.chosen ?? startingChatMode(input.status, input.sealedFolder);
  if (mode === "masked") return undefined;
  return mode === "unmasked" && input.sealedFolder ? undefined : mode;
};

/** Whether a folder's listing is worth asking for: only a computer that holds sealed files. */
export const sealedFolderOf = (
  status: PrivacyStatus | null,
  listing: PrivacySealedListing | null,
): boolean => holdsSealed(status) && folderHasSealed(listing);

const usesCloudService = (status: PrivacyStatus): boolean =>
  status.providers === undefined ||
  status.providers.ocr.provider === "doedeskCloud" ||
  status.providers.detect.provider === "doedeskCloud" ||
  status.providers.worker.provider === "doedeskCloud";

/** The signed-in account uses DoeDesk Cloud and has not accepted the Terms of Use required now. */
export const termsAcceptanceDue = (status: PrivacyStatus): boolean =>
  status.mode === "cloud" && status.acceptance?.outstanding === true && usesCloudService(status);

/** DoeDesk Cloud refuses the account's requests until it accepts: nothing is checked or sent. */
export const termsAcceptanceBlocks = (status: PrivacyStatus | null): boolean =>
  status !== null && termsAcceptanceDue(status) && status.acceptance?.blocked === true;

/** An account is created with a mobile number or an email address, and signs in the same way. */
export const methodOfAccount = (accountLabel: string | null): PrivacySignInMethod =>
  accountLabel?.includes("@") === true ? "email" : "phone";

/** The name of the file a copy of the account's data is saved as. */
export const accountExportFileName = (now: Date): string =>
  `doedesk-account-${now.toISOString().slice(0, 10)}.json`;

const KIND_LABELS: Readonly<Record<string, string>> = {
  PERSON: msg("People", { $context: "kind of masked value: names of people" }),
  ORG: msg("Organizations", { $context: "kind of masked value" }),
  LOCATION: msg("Places", { $context: "kind of masked value: cities, districts, countries" }),
  ADDRESS: msg("Addresses", { $context: "kind of masked value: street addresses" }),
  PHONE: msg("Phone numbers", { $context: "kind of masked value" }),
  EMAIL: msg("Email addresses", { $context: "kind of masked value" }),
  ID: msg("ID numbers", { $context: "kind of masked value: national ID, iqama, registration" }),
  IBAN: msg("IBANs", { $context: "kind of masked value: bank account numbers in IBAN form" }),
  ACCOUNT: msg("Account numbers", { $context: "kind of masked value" }),
  DATE: msg("Dates", { $context: "kind of masked value" }),
  URL: msg("Links", { $context: "kind of masked value: web addresses" }),
  AMOUNT: msg("Amounts", { $context: "kind of masked value: sums of money, measurements" }),
  PARCEL: msg("Parcel numbers", { $context: "kind of masked value: land parcel numbers" }),
  DEED: msg("Deed numbers", { $context: "kind of masked value: title deed numbers" }),
  CASE: msg("Case numbers", { $context: "kind of masked value: court or file numbers" }),
  OTHER: msg("Other", { $context: "kind of masked value: none of the named kinds" }),
};

/** The label of a kind of stand-in, as a message to resolve where it is shown. */
export const standInKindLabel = (kind: string): string => KIND_LABELS[kind] ?? KIND_LABELS.OTHER!;

type TurnValue = NonNullable<PrivacyTurnValues["values"]>[number];

/** A turn's values under their kinds, in the order the turn's counts list the kinds. */
export const valuesByKind = (
  kinds: ReadonlyArray<{ readonly kind: string }>,
  values: ReadonlyArray<TurnValue>,
): ReadonlyArray<{ readonly kind: string; readonly values: ReadonlyArray<TurnValue> }> => {
  // A value whose kind the counts do not list still belongs somewhere the person can see it.
  const order = [...kinds.map((entry) => entry.kind), ...values.map((value) => value.kind)];
  return [...new Set(order)]
    .map((kind) => ({ kind, values: values.filter((value) => value.kind === kind) }))
    .filter((group) => group.values.length > 0);
};

/** The badge under a reply: an outcome in a word or two, with the count where there is one. */
export const turnBadgeText = (
  headline: TurnPrivacyHeadline,
  resolve: MessageResolver = m,
): string => {
  switch (headline.kind) {
    case "replaced":
      return resolve(msg("De-identified · {count}", { count: headline.count }));
    case "redacted":
      return resolve(msg("Redacted · {count}", { count: headline.count }));
    case "nothingFound":
      return resolve(
        msg("Checked", {
          $context: "badge under a reply: it was checked and held no personal details",
        }),
      );
    case "notSent":
      return resolve(msg("Held · {count}", { count: headline.count }));
    case "copy":
      // The chat's own word, and no number: the turn's count leaves out Office and PDF files.
      return resolve(headline.redacted ? CHAT_MODE_LABELS.redacted : CHAT_MODE_LABELS.masked);
    case "unmasked":
      return resolve(CHAT_MODE_LABELS.unmasked);
  }
};

/** What the badge means, as one sentence: its name for a screen reader. */
export const turnHeadlineText = (
  headline: TurnPrivacyHeadline,
  resolve: MessageResolver = m,
): string => {
  switch (headline.kind) {
    case "replaced":
      return resolve(
        msg(
          "{count, plural, one {{count} value de-identified before your AI saw it} other {{count} values de-identified before your AI saw them}}",
          { count: headline.count },
        ),
      );
    case "redacted":
      return resolve(
        msg(
          "{count, plural, one {{count} value removed before your AI saw it} other {{count} values removed before your AI saw them}}",
          { count: headline.count },
        ),
      );
    case "nothingFound":
      return resolve(msg("Checked: nothing to de-identify"));
    case "notSent":
      return resolve(
        msg(
          "{count, plural, one {{count} request held: DoeDesk could not check it} other {{count} requests held: DoeDesk could not check them}}",
          { count: headline.count },
        ),
      );
    case "copy":
      return resolve(msg("Your AI worked on a de-identified copy"));
    case "unmasked":
      return resolve(msg("Sent as written, without de-identification"));
  }
};

/** Whether a badge reads as all well. One that does not is drawn to be noticed. */
export const turnHeadlineIsCalm = (headline: TurnPrivacyHeadline): boolean =>
  headline.kind === "replaced" ||
  headline.kind === "nothingFound" ||
  (headline.kind === "copy" && !headline.redacted);

/** How many sealed files a turn's agent asked about. */
export const sealedFilesAskedCount = (record: PrivacyTurnRecord): number =>
  record.sealedFiles?.askedCount ?? 0;

/** An answer that reached the AI as it is, in the person's language. */
export const describeClearAnswer = (
  answer: Pick<PrivacyClearAnswer, "kind" | "value">,
  resolve: MessageResolver = m,
): string => {
  switch (answer.kind) {
    case "yes":
      return resolve(msg("Yes", { $context: "the answer to a yes-or-no question" }));
    case "no":
      return resolve(msg("No", { $context: "the answer to a yes-or-no question" }));
    case "notStated":
      return resolve(msg("Not stated", { $context: "the document does not state the answer" }));
    case "unchecked":
      return resolve(
        msg("Could not be checked", {
          $context: "no answer passed the check against the document",
        }),
      );
    case "ran":
      return answer.value === null
        ? resolve(msg("Program ran; every result stayed sealed"))
        : resolve(msg("Program ran and showed: {shown}", { shown: answer.value }));
    case "failed":
      return resolve(
        msg("Program failed, and your AI was not told why: {reason}", {
          reason: answer.value ?? "",
        }),
      );
    case "value":
      return answer.value ?? "";
  }
};

export type OutputSegment =
  | { readonly kind: "text"; readonly start: number; readonly text: string }
  | {
      readonly kind: "span";
      readonly index: number;
      readonly text: string;
      readonly span: PrivacySealedProvenanceSpan;
    };

/**
 * Cuts a finished file's text at its verified values. A span is shown only where the text at its
 * offsets is the value it claims, so a stale or overlapping span is dropped rather than
 * highlighting the wrong words.
 */
export function segmentOutputWithProvenance(
  text: string,
  spans: ReadonlyArray<PrivacySealedProvenanceSpan>,
): OutputSegment[] {
  const sorted = spans
    .filter(
      (span) =>
        Number.isInteger(span.start) &&
        Number.isInteger(span.end) &&
        span.start >= 0 &&
        span.end > span.start &&
        span.end <= text.length &&
        text.slice(span.start, span.end) === span.written,
    )
    .sort((a, b) => a.start - b.start || b.end - a.end);
  const segments: OutputSegment[] = [];
  let cursor = 0;
  let index = 0;
  for (const span of sorted) {
    if (span.start < cursor) continue;
    if (span.start > cursor)
      segments.push({ kind: "text", start: cursor, text: text.slice(cursor, span.start) });
    segments.push({ kind: "span", index, text: span.written, span });
    index += 1;
    cursor = span.end;
  }
  if (cursor < text.length)
    segments.push({ kind: "text", start: cursor, text: text.slice(cursor) });
  return segments;
}

/** Where `written` stands in its source quote: exactly, or failing that ignoring case. */
export function highlightValueInQuote(
  quote: string,
  written: string,
): { before: string; match: string; after: string } | null {
  if (written.length === 0) return null;
  let at = quote.indexOf(written);
  if (at === -1) {
    const lowerQuote = quote.toLowerCase();
    const lowerWritten = written.toLowerCase();
    // Lowercasing can change a string's length (such as "İ"); offsets then no longer line up.
    if (lowerQuote.length !== quote.length || lowerWritten.length !== written.length) return null;
    at = lowerQuote.indexOf(lowerWritten);
  }
  if (at === -1) return null;
  return {
    before: quote.slice(0, at),
    match: quote.slice(at, at + written.length),
    after: quote.slice(at + written.length),
  };
}

const TEXT_TYPES: Readonly<Record<string, string>> = {
  md: "text/markdown",
  markdown: "text/markdown",
  csv: "text/csv",
  json: "application/json",
  html: "text/html",
  htm: "text/html",
};

/** The type a finished file is shared as, from its name. */
export const sealedOutputMimeType = (name: string): string =>
  TEXT_TYPES[name.split(".").at(-1)?.toLowerCase() ?? ""] ?? "text/plain";

/** A name safe to write in the phone's own cache: no folder of its own, nothing hidden. */
export const sharedFileName = (name: string): string => {
  const base = name.split(/[\\/]/u).at(-1)?.replace(/^\.+/u, "") ?? "";
  return base.length === 0 ? "file.txt" : base;
};

export interface VaultLists {
  /** Values the person asked to be hidden wherever they stand. */
  readonly alwaysHidden: ReadonlyArray<PrivacyVaultEntry>;
  /** Values the person stopped hiding: sent as written. */
  readonly neverHidden: ReadonlyArray<PrivacyVaultEntry>;
  /** Every other value the computer hides. */
  readonly hidden: ReadonlyArray<PrivacyVaultEntry>;
}

/** A computer's vault as the three lists a person manages. */
export const vaultLists = (vault: PrivacyVault): VaultLists => ({
  alwaysHidden: vault.entries.filter((entry) => entry.pinned === true),
  neverHidden: vault.unmasked ?? [],
  hidden: vault.entries.filter((entry) => entry.pinned !== true),
});

/** Why words may not be put on a never-hide list, for the person who asked. */
export const neverHideRefusalSentence = (
  reason: "tooShort" | "fixedFormat" | "sealed" | "unavailable" | "missing" | "forbidden",
  resolve: MessageResolver = m,
): string => {
  switch (reason) {
    case "tooShort":
      return resolve(
        msg("Enter at least three characters with a letter in them: less would match too much."),
      );
    case "fixedFormat":
      return resolve(
        msg(
          "An ID number, IBAN, phone number, email or the like is always hidden and cannot be put on this list.",
        ),
      );
    case "sealed":
      return resolve(msg("This is a value of a sealed file, which is always hidden."));
    case "forbidden":
      return resolve(msg("This device may not change this computer's settings."));
    case "missing":
      return resolve(msg("This folder is no longer on the computer."));
    case "unavailable":
      return resolve(msg("The computer could not change the list. Try again."));
  }
};

/** Who reads a sealed file's whole text for the computer, in one sentence. */
export const sealedReaderSentence = (
  status: PrivacyStatus | null,
  resolve: MessageResolver = m,
): string => {
  const worker = status?.worker;
  if (worker === undefined || worker.kind === "off" || worker.address === null) {
    return resolve(msg("No worker is connected, so your AI cannot ask about sealed files."));
  }
  return worker.kind === "custom"
    ? resolve(
        msg("Sealed files are read by your own server at {host}.", {
          // An address reads left to right inside an Arabic sentence.
          host: `\u2066${worker.address}\u2069`,
        }),
      )
    : resolve(
        msg(
          "Sealed files are read through DoeDesk Cloud in Saudi Arabia by the worker model for this account's region.",
        ),
      );
};

/**
 * The turn of a folder that has not started yet because a file is still arriving in one of its
 * sealed folders: the folder's name and how many files are waited for.
 */
export const sealingHoldOf = (
  status: PrivacyStatus | null,
  projectId: string | null,
): { readonly folder: string; readonly files: number } | null => {
  if (projectId === null) return null;
  const hold = status?.sealingBeforeTurn?.find((entry) => entry.project === projectId);
  return hold === undefined ? null : { folder: hold.folder, files: hold.files };
};

/** The largest file the phone sends to be sealed. A larger one is sealed on the computer. */
export const MAX_SEALED_FROM_PHONE_BYTES = 20 * 1024 * 1024;
