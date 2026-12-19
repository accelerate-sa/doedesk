export type TextDirection = "ltr" | "rtl";

// Hebrew through Arabic Extended-A, their presentation forms, and the
// supplementary right-to-left blocks.
export const RTL_LETTER =
  /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;
export const LETTER = /\p{L}/u;
const SENTENCE_END = /(?<=[.!?؟．！？])(?<!\b(?:e[.．]g|i[.．]e)[.．])[\s\u200B]+|\n+/i;
// A slash between right-to-left letters joins words; any other slash is part of a path.
const WORD_SEPARATOR = new RegExp(
  `${/[\s\u200B\u2013\u2014]+/.source}|(?<=${RTL_LETTER.source})/(?=${RTL_LETTER.source})`,
  "u",
);

function majority(
  units: Iterable<TextDirection | undefined>,
  tieDirection?: () => TextDirection | undefined,
): TextDirection | undefined {
  let rtl = 0;
  let ltr = 0;
  let first: TextDirection | undefined;
  for (const direction of units) {
    if (!direction) continue;
    first ??= direction;
    if (direction === "rtl") rtl += 1;
    else ltr += 1;
  }
  if (rtl === ltr) return tieDirection ? tieDirection() : first;
  return rtl > ltr ? "rtl" : "ltr";
}

/**
 * Wraps text that must read left to right (key chords, paths, ids) in a Unicode isolate, so
 * right-to-left text around it cannot reorder its neutral glyphs: "⌘P" would show as "P⌘".
 */
export function isolateLeftToRight(text: string): string {
  return `\u2066${text}\u2069`;
}

const KEY = String.raw`(?:[⌘⌥⇧⌃]|\b(?:Ctrl|Alt|Shift|Cmd|Option|Enter|Return|Tab|Esc|Space)\b)`;
const LEFT_TO_RIGHT_RUN = new RegExp(
  [
    // A key chord: "⌘ + Enter", "Ctrl+Shift+N".
    String.raw`${KEY}(?:\s*\+\s*(?:${KEY}|\b[A-Z0-9]\b))+`,
    String.raw`\bhttps?:\/\/[^\s«»"]+`,
    // A path from home or the root: "~/", "~/.codex", "/usr/local/bin/t3".
    String.raw`~\/[^\s«»"]*|(?<![\p{L}\p{N}/])\/[^\s«»"/][^\s«»"]*`,
  ].join("|"),
  "gu",
);
const TRAILING_PUNCTUATION = /[.,;:!?)\]،؛؟]+$/u;

/**
 * Isolates the left-to-right runs inside translated prose (key chords, paths, addresses), so in
 * a right-to-left sentence "⌘ + Enter" is not drawn "Enter + ⌘" nor "~/" as "/~". The sentence's
 * own punctuation after a run stays outside it.
 */
export function isolateLeftToRightRuns(text: string): string {
  return text.replace(LEFT_TO_RIGHT_RUN, (run) => {
    const tail = TRAILING_PUNCTUATION.exec(run)?.[0] ?? "";
    const body = run.slice(0, run.length - tail.length);
    return body === "" ? run : `${isolateLeftToRight(body)}${tail}`;
  });
}

export function hasRightToLeftLetter(text: string): boolean {
  return RTL_LETTER.test(text);
}

/**
 * `dir` for a field whose value reads left to right (an address, a key, a model id) under a
 * placeholder that may be translated: an empty field keeps the page's direction for a
 * right-to-left placeholder, which `dir="ltr"` (or `"auto"`, which ignores placeholders) would
 * draw backwards. `autoFieldDirection` is for values that may be in either script.
 */
export function leftToRightFieldDirection(
  value: string,
  placeholder: string | undefined,
): "ltr" | undefined {
  return value === "" && placeholder !== undefined && hasRightToLeftLetter(placeholder)
    ? undefined
    : "ltr";
}

export function autoFieldDirection(
  value: string,
  placeholder: string | undefined,
): "auto" | undefined {
  return value === "" && placeholder !== undefined && hasRightToLeftLetter(placeholder)
    ? undefined
    : "auto";
}

function wordDirection(word: string): TextDirection | undefined {
  const letter = LETTER.exec(word)?.[0];
  if (!letter) return undefined;
  return RTL_LETTER.test(letter) ? "rtl" : "ltr";
}

/**
 * `dir="auto"` misreads Arabic prose that opens with an English term.
 * Each sentence follows its main language by word count, and the text follows most of its
 * sentences, so one long English sentence cannot outvote the Arabic ones around it.
 * Sentence ties use the whole-text word majority, then the first word.
 */
export function textDirection(text: string): TextDirection | undefined {
  if (!RTL_LETTER.test(text)) return LETTER.test(text) ? "ltr" : undefined;
  return majority(
    text
      .split(SENTENCE_END)
      .map((sentence) => majority(sentence.split(WORD_SEPARATOR).map(wordDirection))),
    () => majority(text.split(WORD_SEPARATOR).map(wordDirection)),
  );
}

/** Closes a `textDirectionIsolate` mark. */
export const POP_DIRECTIONAL_ISOLATE = "\u2069";

/**
 * Opens a Unicode bidi isolate for `text`, for native text that cannot use `<bdi>`, so a value
 * placed after a label keeps the order it has on its own. Close it with `POP_DIRECTIONAL_ISOLATE`.
 */
export function textDirectionIsolate(text: string): string {
  const direction = textDirection(text);
  return direction === "rtl" ? "\u2067" : direction === "ltr" ? "\u2066" : "\u2068";
}

const MARKDOWN_CODE_OR_URL =
  /(`{3,}|~{3,})[\s\S]*?(?:\1|$)|(`{1,2})(?!`)[\s\S]*?(?<!`)\2(?!`)|<https?:\/\/[^\s<>]+>|https?:\/\/\S+/gi;

export function markdownProseDirection(markdown: string): TextDirection | undefined {
  return textDirection(markdown.replace(MARKDOWN_CODE_OR_URL, " "));
}
