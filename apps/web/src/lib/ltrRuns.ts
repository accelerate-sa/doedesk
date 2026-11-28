import { RTL_LETTER } from "~/textDirection";

export interface TextRange {
  readonly start: number;
  readonly end: number;
}

const DIGIT = "0-9\u0660-\u0669\u06F0-\u06F9";

/**
 * Values that are written left to right whatever surrounds them. After an Arabic letter the
 * bidi algorithm orders groups of digits right to left and leaves a sign or a hyphen between
 * them to the paragraph, so "+966 55 010 0142" is drawn "0142 010 55 966+".
 */
const VALUES: ReadonlyArray<RegExp> = [
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/gu,
  /(?:https?:\/\/|www\.)[^\s\u0590-\u08FF]+/gu,
  // An IBAN, as one word or in groups of four.
  new RegExp(
    `[A-Z]{2}[${DIGIT}]{2}(?:[ \u00A0]?[A-Z${DIGIT}]{4}){2,7}(?:[ \u00A0]?[A-Z${DIGIT}]{1,3})?`,
    "gu",
  ),
  // A phone number: it says so with its plus, its leading zero or its bracket.
  new RegExp(
    `(?<![A-Za-z${DIGIT}._/#:\\-])(?:\\+[ \u00A0]?|(?=[0\u0660\u06F0(]))\\(?[${DIGIT}]+\\)?(?:[ \u00A0.\\-\u2011\u2013]\\(?[${DIGIT}]+\\)?)+`,
    "gu",
  ),
  // A reference, a date or a time in one word: digits with letters or marks between them.
  new RegExp(`[A-Za-z${DIGIT}][A-Za-z${DIGIT}._/#:\\-\u2011\u2013]*[A-Za-z${DIGIT}]`, "gu"),
];

const HAS_DIGIT = new RegExp(`[${DIGIT}]`, "u");
const PLAIN_NUMBER = new RegExp(`^[${DIGIT}]+(?:[.,][${DIGIT}]+)*$`, "u");
const LATIN_WORD = /^[A-Za-z]+(?:[._-][A-Za-z]+)*$/u;
const COUNTED_DIGITS = new RegExp(`[${DIGIT}]`, "gu");
/** Fewer digits than this is a list of small numbers ("3 4 5"), which reads in the text's order. */
const PHONE_DIGITS = 7;

const needsIsolation = (value: string, pattern: number): boolean => {
  if (pattern < 2) return true;
  if (!HAS_DIGIT.test(value)) return false;
  if (pattern === 3) return (value.match(COUNTED_DIGITS)?.length ?? 0) >= PHONE_DIGITS;
  // The algorithm already keeps a bare number and a Latin word in order.
  return !PLAIN_NUMBER.test(value) && !LATIN_WORD.test(value);
};

/**
 * The stretches of `text` to draw left to right and keep on one line: phone numbers, IBANs,
 * e-mail and web addresses, references and dates. None in a text with no right-to-left letter
 * unless `rightToLeft` says its paragraph runs that way: there is then nothing to reorder them.
 */
export const ltrRunsIn = (text: string, rightToLeft = false): ReadonlyArray<TextRange> => {
  if (!rightToLeft && !RTL_LETTER.test(text)) return [];
  const taken: Array<TextRange> = [];
  VALUES.forEach((pattern, index) => {
    for (const match of text.matchAll(pattern)) {
      const value = match[0].replace(/[.,:;]+$/u, "");
      const start = match.index;
      const end = start + value.length;
      if (value === "" || !needsIsolation(value, index)) continue;
      if (taken.every((other) => end <= other.start || start >= other.end)) {
        taken.push({ start, end });
      }
    }
  });
  return taken.toSorted((left, right) => left.start - right.start);
};

/** Values longer than this may wrap: a line cannot be made to hold them. */
export const LTR_RUN_NOWRAP_LENGTH = 48;

/**
 * Cuts `pieces`, each a stretch of one text, where a left-to-right value starts and ends, and
 * says which value each cut belongs to, so the cuts of one value can be drawn together.
 */
export const cutAtLtrRuns = <Piece extends TextRange>(
  pieces: ReadonlyArray<Piece>,
  runs: ReadonlyArray<TextRange>,
): ReadonlyArray<{ readonly piece: Piece; readonly run: TextRange | null }> => {
  if (runs.length === 0) return pieces.map((piece) => ({ piece, run: null }));
  const cuts: Array<{ readonly piece: Piece; readonly run: TextRange | null }> = [];
  let next = 0;
  for (const piece of pieces) {
    let cursor = piece.start;
    while (cursor < piece.end) {
      while (next < runs.length && (runs[next] as TextRange).end <= cursor) next += 1;
      const run = runs[next];
      if (run === undefined || run.start >= piece.end) {
        cuts.push({ piece: { ...piece, start: cursor, end: piece.end }, run: null });
        break;
      }
      if (run.start > cursor) {
        cuts.push({ piece: { ...piece, start: cursor, end: run.start }, run: null });
        cursor = run.start;
      }
      const end = Math.min(run.end, piece.end);
      cuts.push({ piece: { ...piece, start: cursor, end }, run });
      cursor = end;
    }
  }
  return cuts;
};

/** Cuts next to each other that belong to one value, as one group. */
export const groupByLtrRun = <Cut extends { readonly run: TextRange | null }>(
  cuts: ReadonlyArray<Cut>,
): ReadonlyArray<{ readonly run: TextRange | null; readonly cuts: ReadonlyArray<Cut> }> => {
  const groups: Array<{ run: TextRange | null; cuts: Array<Cut> }> = [];
  for (const cut of cuts) {
    const last = groups.at(-1);
    if (cut.run !== null && last !== undefined && last.run === cut.run) last.cuts.push(cut);
    else groups.push({ run: cut.run, cuts: [cut] });
  }
  return groups;
};
