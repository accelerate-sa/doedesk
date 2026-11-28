/**
 * What the model sees in place of a value: `DOE_PERSON_FBJD2`. Letters, digits and `_` only, so
 * it means itself as a `grep` pattern, unquoted in a shell, in a file name and in YAML. Written
 * `[PERSON_FBJD2]` before 28 November 2026: both shapes are read, only this one is written.
 */
export const ENTITY_KINDS = [
  "PERSON",
  "ORG",
  "LOCATION",
  "ADDRESS",
  "PHONE",
  "EMAIL",
  "ID",
  "IBAN",
  "ACCOUNT",
  "DATE",
  "URL",
  // A number that is confidential in itself: an amount, a measurement, a computed result.
  "AMOUNT",
  // Identifiers of a thing, not a person, that still point to its owner when combined.
  "PARCEL",
  "DEED",
  "CASE",
  "OTHER",
] as const;

export type EntityKind = (typeof ENTITY_KINDS)[number];

/** No I, O, 0 or 1, so a code read aloud or retyped is unambiguous. */
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 5;
const CODE_CLASS = "[A-HJ-NP-Z2-9]";
const KIND_ALTERNATION = ENTITY_KINDS.join("|");

/** What every stand-in written now starts with. */
export const STAND_IN_PREFIX = "DOE_";

const BODY_SOURCE = `(?:${KIND_ALTERNATION})_${CODE_CLASS}{${CODE_LENGTH}}`;

/** Either shape, as one group, so it can stand inside a longer pattern. */
export const PLACEHOLDER_SOURCE = `(?:${STAND_IN_PREFIX}${BODY_SOURCE}|\\[${BODY_SOURCE}\\])`;

export const placeholderPattern = (): RegExp => new RegExp(PLACEHOLDER_SOURCE, "g");

/** False for a text that holds no stand-in of either shape, without running the pattern. */
export const mayHoldPlaceholder = (text: string): boolean =>
  text.includes(STAND_IN_PREFIX) || text.includes("[");

const LONGEST_KIND = Math.max(...ENTITY_KINDS.map((kind) => kind.length));
/** One short of a whole stand-in: the longest text that can still be the start of one. */
const LONGEST_PARTIAL = STAND_IN_PREFIX.length + LONGEST_KIND + 1 + CODE_LENGTH - 1;
const CODE_SO_FAR = new RegExp(`^${CODE_CLASS}{0,${CODE_LENGTH - 1}}$`);

/** True when `body` is the start of `KIND_CODE` and not yet all of it. */
const startsBody = (body: string): boolean => {
  const underscore = body.indexOf("_");
  if (underscore === -1) return ENTITY_KINDS.some((kind) => kind.startsWith(body));
  return (
    (ENTITY_KINDS as ReadonlyArray<string>).includes(body.slice(0, underscore)) &&
    CODE_SO_FAR.test(body.slice(underscore + 1))
  );
};

/**
 * True when `text` could still grow into a placeholder: it starts one and has not been closed.
 * Streamed output is held back while this is true so a split placeholder is restored whole.
 */
export const isPartialPlaceholder = (text: string): boolean => {
  if (text === "") return false;
  if (text.startsWith("[")) {
    const body = text.slice(1);
    // The whole body with its bracket still to come.
    return startsBody(body) || new RegExp(`^${BODY_SOURCE}$`).test(body);
  }
  if (text.length < STAND_IN_PREFIX.length) return STAND_IN_PREFIX.startsWith(text);
  return text.startsWith(STAND_IN_PREFIX) && startsBody(text.slice(STAND_IN_PREFIX.length));
};

/**
 * Where the end of `text` may be the start of a stand-in that the next piece completes, or -1.
 * The earliest such place: what follows it is held back whole.
 */
export const partialPlaceholderStart = (text: string): number => {
  const whole = new RegExp(PLACEHOLDER_SOURCE, "y");
  let index = Math.max(0, text.length - LONGEST_PARTIAL - 1);
  // A whole stand-in that reaches into the window is stepped over: its code may end in `D`.
  const before = text.lastIndexOf(STAND_IN_PREFIX, index);
  if (before !== -1) {
    whole.lastIndex = before;
    if (whole.test(text) && whole.lastIndex > index) index = whole.lastIndex;
  }
  while (index < text.length) {
    const code = text.charCodeAt(index);
    // Only `[` and `D` start one.
    if (code === 0x5b || code === 0x44) {
      whole.lastIndex = index;
      if (whole.test(text)) {
        index = whole.lastIndex;
        continue;
      }
      if (isPartialPlaceholder(text.slice(index))) return index;
    }
    index += 1;
  }
  return -1;
};

export const makePlaceholder = (kind: EntityKind, randomBytes: Uint8Array): string => {
  let code = "";
  for (let index = 0; index < CODE_LENGTH; index += 1) {
    code += CODE_ALPHABET[(randomBytes[index] ?? 0) % CODE_ALPHABET.length];
  }
  return `${STAND_IN_PREFIX}${kind}_${code}`;
};

export const isEntityKind = (value: unknown): value is EntityKind =>
  typeof value === "string" && (ENTITY_KINDS as ReadonlyArray<string>).includes(value);

/** The kind a stand-in of either shape names: `PERSON` for `DOE_PERSON_FBJD2`. */
export const kindOfPlaceholder = (token: string): EntityKind => {
  const body = token.startsWith("[") ? token.slice(1, -1) : token.slice(STAND_IN_PREFIX.length);
  const kind = body.slice(0, body.lastIndexOf("_"));
  return isEntityKind(kind) ? kind : "OTHER";
};
