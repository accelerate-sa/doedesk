import { PLACEHOLDER_SOURCE } from "../placeholders.ts";
import { REDACTED_LABEL } from "../pseudonymizer.ts";

/**
 * How an edit made in the copy of a text file reaches the file itself. What the agent left alone
 * goes back as the file has it, character for character; only what the agent wrote is restored
 * from the vault. So a redacted value, which no vault holds, survives an edit made beside it.
 */

/** A stretch of the real text and what stands for it in the copy. Holds no real value. */
export interface Segment {
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
}

const REDACTED_SOURCE = REDACTED_LABEL.replace(/[[\]]/gu, "\\$&");
const TOKEN = new RegExp(
  `${PLACEHOLDER_SOURCE}|${REDACTED_SOURCE}|\\r?\\n|\\r|[^\\S\\r\\n]+|[\\p{L}\\p{N}_]+|[^\\s\\p{L}\\p{N}_]`,
  "gu",
);
const STAND_IN = new RegExp(`^(?:${PLACEHOLDER_SOURCE})$`, "u");

interface Token {
  readonly text: string;
  readonly start: number;
}

const tokensOf = (text: string): ReadonlyArray<Token> =>
  [...text.matchAll(TOKEN)].map((match) => ({ text: match[0], start: match.index }));

/** More differences than this between two texts are not followed token by token. */
const MAX_DIFFERENCES = 4000;

type Kept = { readonly left: number; readonly right: number; readonly length: number };

/**
 * The runs two token lists share, in order (Myers). Undefined when they differ in more places
 * than is worth following: the caller then treats the whole middle as rewritten.
 */
export const commonRuns = (
  left: ReadonlyArray<string>,
  right: ReadonlyArray<string>,
): ReadonlyArray<Kept> | undefined => {
  let head = 0;
  while (head < left.length && head < right.length && left[head] === right[head]) head += 1;
  let tail = 0;
  while (
    tail < left.length - head &&
    tail < right.length - head &&
    left[left.length - 1 - tail] === right[right.length - 1 - tail]
  ) {
    tail += 1;
  }
  const a = left.slice(head, left.length - tail);
  const b = right.slice(head, right.length - tail);
  const runs: Array<Kept> = [];
  if (head > 0) runs.push({ left: 0, right: 0, length: head });
  const middle = a.length === 0 || b.length === 0 ? [] : myers(a, b);
  if (middle === undefined) return undefined;
  for (const run of middle) {
    runs.push({ left: run.left + head, right: run.right + head, length: run.length });
  }
  if (tail > 0) {
    runs.push({ left: left.length - tail, right: right.length - tail, length: tail });
  }
  return runs;
};

const myers = (
  a: ReadonlyArray<string>,
  b: ReadonlyArray<string>,
): ReadonlyArray<Kept> | undefined => {
  const limit = Math.min(a.length + b.length, MAX_DIFFERENCES);
  const offset = limit + 1;
  let frontier = new Int32Array(2 * limit + 3);
  const history: Array<Int32Array> = [];
  for (let distance = 0; distance <= limit; distance += 1) {
    history.push(frontier);
    const next = frontier.slice();
    for (let diagonal = -distance; diagonal <= distance; diagonal += 2) {
      const down =
        diagonal === -distance ||
        (diagonal !== distance &&
          (frontier[offset + diagonal - 1] ?? 0) < (frontier[offset + diagonal + 1] ?? 0));
      let x = down
        ? (frontier[offset + diagonal + 1] ?? 0)
        : (frontier[offset + diagonal - 1] ?? 0) + 1;
      let y = x - diagonal;
      while (x < a.length && y < b.length && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      next[offset + diagonal] = x;
      if (x >= a.length && y >= b.length) {
        history.push(next);
        return walkBack(history, a.length, b.length, offset);
      }
    }
    frontier = next;
  }
  return undefined;
};

const walkBack = (
  history: ReadonlyArray<Int32Array>,
  endX: number,
  endY: number,
  offset: number,
): ReadonlyArray<Kept> => {
  const runs: Array<Kept> = [];
  let x = endX;
  let y = endY;
  for (let distance = history.length - 2; distance >= 0; distance -= 1) {
    const before = history[distance];
    if (before === undefined) break;
    const diagonal = x - y;
    const down =
      diagonal === -distance ||
      (diagonal !== distance &&
        (before[offset + diagonal - 1] ?? 0) < (before[offset + diagonal + 1] ?? 0));
    const previousDiagonal = down ? diagonal + 1 : diagonal - 1;
    const previousX = distance === 0 ? 0 : (before[offset + previousDiagonal] ?? 0);
    const previousY = distance === 0 ? 0 : previousX - previousDiagonal;
    const startX = distance === 0 ? 0 : down ? previousX : previousX + 1;
    const startY = startX - diagonal;
    if (x > startX) runs.push({ left: startX, right: startY, length: x - startX });
    x = previousX;
    y = previousY;
  }
  return runs.toReversed();
};

/** The copy's text: the real text with every segment's replacement written in. */
export const applySegments = (real: string, segments: ReadonlyArray<Segment>): string => {
  let written = "";
  let cursor = 0;
  for (const segment of segments) {
    written += real.slice(cursor, segment.start) + segment.replacement;
    cursor = segment.end;
  }
  return written + real.slice(cursor);
};

/**
 * Where a copy differs from the text it was made from. Undefined when the two are too far apart
 * to say: such a file is mirrored, and an edit of it is held for the person.
 */
export const segmentsBetween = (real: string, copy: string): ReadonlyArray<Segment> | undefined => {
  if (real === copy) return [];
  const realTokens = tokensOf(real);
  const copyTokens = tokensOf(copy);
  const runs = commonRuns(
    realTokens.map((token) => token.text),
    copyTokens.map((token) => token.text),
  );
  if (runs === undefined) return undefined;
  const segments: Array<Segment> = [];
  let realAt = 0;
  let copyAt = 0;
  const startIn = (tokens: ReadonlyArray<Token>, index: number, text: string): number =>
    tokens[index]?.start ?? text.length;
  for (const run of [...runs, { left: realTokens.length, right: copyTokens.length, length: 0 }]) {
    if (run.left > realAt || run.right > copyAt) {
      segments.push({
        start: startIn(realTokens, realAt, real),
        end: startIn(realTokens, run.left, real),
        replacement: copy.slice(
          startIn(copyTokens, copyAt, copy),
          startIn(copyTokens, run.right, copy),
        ),
      });
    }
    realAt = run.left + run.length;
    copyAt = run.right + run.length;
  }
  return applySegments(real, segments) === copy ? segments : undefined;
};

export type Restored =
  | { readonly ok: true; readonly text: string }
  /** The edit cannot be carried to the file. The sentence is written for the person. */
  | { readonly ok: false; readonly reason: string };

const MOVED_REDACTION =
  "The edit writes a redacted value in a new place. A redacted value is not kept anywhere, so it cannot be put back there.";

/** What the agent wrote, with the stand-ins in it turned back. */
const restoreWritten = (written: string, unmask: (text: string) => string): Restored =>
  written.includes(REDACTED_LABEL)
    ? { ok: false, reason: MOVED_REDACTION }
    : { ok: true, text: unmask(written) };

/**
 * The real text after the agent's edit. `real` is the file as the copy was made from it,
 * `segments` what the copy replaced in it, `edited` the copy's text now.
 */
export const restoreEdit = (
  real: string,
  segments: ReadonlyArray<Segment>,
  edited: string,
  unmask: (text: string) => string,
): Restored => {
  const baseline = applySegments(real, segments);
  if (baseline === edited) return { ok: true, text: real };
  const before = tokensOf(baseline);
  const after = tokensOf(edited);
  const runs = commonRuns(
    before.map((token) => token.text),
    after.map((token) => token.text),
  );
  // Too far apart to follow: everything is the agent's writing now.
  if (runs === undefined) return restoreWritten(edited, unmask);

  // Where each character of the baseline came from: a place in the real text, or a segment.
  const pieces: Array<{
    readonly from: number;
    readonly to: number;
    readonly realStart: number;
    readonly segment?: Segment;
  }> = [];
  let baselineAt = 0;
  let realAt = 0;
  for (const segment of segments) {
    const kept = segment.start - realAt;
    if (kept > 0) pieces.push({ from: baselineAt, to: baselineAt + kept, realStart: realAt });
    baselineAt += kept;
    pieces.push({
      from: baselineAt,
      to: baselineAt + segment.replacement.length,
      realStart: segment.start,
      segment,
    });
    baselineAt += segment.replacement.length;
    realAt = segment.end;
  }
  pieces.push({ from: baselineAt, to: baseline.length, realStart: realAt });

  /** The real text behind a stretch of the baseline the agent kept. */
  const realBehind = (from: number, to: number): string | undefined => {
    let text = "";
    for (const piece of pieces) {
      if (piece.to <= from || piece.from >= to) continue;
      if (piece.segment === undefined) {
        const start = Math.max(from, piece.from);
        const end = Math.min(to, piece.to);
        text += real.slice(
          piece.realStart + start - piece.from,
          piece.realStart + end - piece.from,
        );
      } else {
        // A replacement the agent kept only a part of says nothing of which part of the value.
        if (piece.from < from || piece.to > to) return undefined;
        text += real.slice(piece.segment.start, piece.segment.end);
      }
    }
    return text;
  };

  let text = "";
  let editedAt = 0;
  const endOf = (tokens: ReadonlyArray<Token>, index: number, whole: string): number =>
    tokens[index]?.start ?? whole.length;
  for (const run of [...runs, { left: before.length, right: after.length, length: 0 }]) {
    const writtenTo = endOf(after, run.right, edited);
    if (writtenTo > editedAt) {
      const written = restoreWritten(edited.slice(editedAt, writtenTo), unmask);
      if (!written.ok) return written;
      text += written.text;
    }
    if (run.length === 0) continue;
    const from = endOf(before, run.left, baseline);
    const to = endOf(before, run.left + run.length, baseline);
    const behind = realBehind(from, to);
    if (behind === undefined) {
      // Kept in part: fall back to what the vault holds for the stand-ins in it.
      const written = restoreWritten(baseline.slice(from, to), unmask);
      if (!written.ok) return written;
      text += written.text;
    } else {
      text += behind;
    }
    editedAt = endOf(after, run.right + run.length, edited);
  }
  return { ok: true, text };
};

/** True when a text still holds a stand-in: it was not, or could not be, turned back. */
export const holdsStandIn = (text: string): boolean =>
  tokensOf(text).some((token) => STAND_IN.test(token.text));
