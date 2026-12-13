import { toLatinDigits } from "./calendar.ts";
import { type DetectedEntity, resolveOverlaps } from "./detect.ts";
import { isShortDial, numberContexts, readableNumber } from "./fixedFormats.ts";
import type { FoundSpan } from "./pseudonymizer.ts";
import { type EntityKind, isProfileKind } from "./placeholders.ts";
import { makeValueMatcher, MIN_SURFACE_LENGTH, type MatchValue } from "./valueMatch.ts";

interface Mention {
  readonly surface: string;
  readonly kind: EntityKind;
}
export const mentionsIn = (
  text: string,
  spans: ReadonlyArray<DetectedEntity>,
): ReadonlyArray<Mention> => {
  const values: Array<Mention> = [];
  const add = (span: DetectedEntity) => {
    values.push({ surface: text.slice(span.start, span.end), kind: span.kind });
  };
  for (const span of spans) {
    span.contained?.forEach(add);
    add(span);
  }
  return values;
};

type Position = Pick<DetectedEntity, "start" | "end">;
const AMBIGUOUS_PARTS =
  /^(?:bin|ibn|al|el|jr|sr|dr|mr|mrs|ms|may|june|april|march|will|bill|ben|van|de|la|da|آل|عبد|ابن|بن|بنت|أبو|أم|الله|عليه|على|من|الشيخ|السيد|الدكتور|المحامي)$/iu;

/** A file can have thousands of mentions. A match can retry a shorter form at the same
 * position, so the query must work in either direction. */
export const endBefore = (taken: ReadonlyArray<Position>) => {
  const spans = taken.toSorted((a, b) => a.start - b.start);
  const until: number[] = [];
  for (const span of spans) until.push(Math.max(span.end, until.at(-1) ?? 0));
  return (end: number) => {
    let lo = 0;
    let hi = spans.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((spans[mid]?.start ?? Infinity) < end) lo = mid + 1;
      else hi = mid;
    }
    return until[lo - 1] ?? 0;
  };
};

export const outside = (taken: ReadonlyArray<Position>) => {
  if (taken.length < 32)
    return (start: number, end: number) => taken.every((t) => end <= t.start || start >= t.end);
  const through = endBefore(taken);
  return (start: number, end: number) => through(end) <= start;
};

/** A mention of a first or family name is a value in its own right; it is not proof of identity. */
function* nameParts(full: string) {
  const words = full.trim().split(/\s+/u);
  if (words.length < 2 || words.length > 7) return;
  for (const word of [words[0], words.at(-1)]) {
    if (!word || AMBIGUOUS_PARTS.test(word)) continue;
    if (/^(?:\p{Lu}[\p{L}'’-]+|[ء-ي]{3,}|مي|عز|طي)$/u.test(word)) yield word;
  }
}

// The OCR reader can split a serial into groups in one view and join it in another.
// Never join separate rows or table cells, and retain exact original offsets.
const DIGIT_GAP = /(?<=[0-9])[ \u00a0\u2009\u200e\u200f\u061c‐‑–-]{1,5}(?=[0-9])/gu;
const LONG_NUMBER =
  /^(?=(?:\D*[0-9]){6})[A-Za-z0-9+-][A-Za-z0-9+./\- \u00a0\u2009\u200e\u200f\u061c‐‑–]*$/u;
const compact = (text: string) => {
  const offsets: number[] = [];
  let joined = "";
  let from = 0;
  for (const gap of text.matchAll(DIGIT_GAP)) {
    joined += text.slice(from, gap.index);
    for (let i = from; i < gap.index; i++) offsets.push(i);
    from = gap.index + gap[0].length;
  }
  if (from === 0) return { text, at: (index: number) => index };
  joined += text.slice(from);
  const shift = from - offsets.length;
  return { text: joined, at: (index: number) => offsets[index] ?? index + shift };
};

/** Document-only evidence, distinct from global known values and explicit allowlists. */
export const occurrenceFinder = (
  values: ReadonlyArray<Mention>,
  anyCase = false,
): ((text: string) => ReadonlyArray<DetectedEntity>) => {
  const mentions = new Map<string, EntityKind>();
  if (!anyCase) {
    for (const { kind, surface } of values) {
      if (kind === "PERSON") for (const part of nameParts(surface)) mentions.set(part, kind);
    }
  }
  for (const { surface, kind } of values) {
    // Never turn an age, salary, or relative day into a blanket rule for unrelated numbers.
    if (!anyCase && isProfileKind(kind) && kind !== "TERM") continue;
    if (surface.trim().length < MIN_SURFACE_LENGTH && (anyCase || kind !== "PERSON")) continue;
    mentions.set(anyCase ? surface : toLatinDigits(surface), kind);
  }
  const kinds: Array<EntityKind> = [];
  const numbers: Array<MatchValue> = [];
  const entries = [...mentions].map(([surface, kind]) => {
    const id = String(kinds.push(kind) - 1);
    // Only the known span may cross rows, never the search text. An account read
    // on two lines can also appear unbroken on another page.
    const unwrapped = surface.replace(/[\r\n\t\u200b-\u200d\ufeff]+/gu, "");
    if (!anyCase && LONG_NUMBER.test(unwrapped)) {
      numbers.push({ id, surface: unwrapped.replace(DIGIT_GAP, "") });
    }
    return { surface, id, anyCase };
  });
  const matcher = makeValueMatcher(entries, anyCase ? MIN_SURFACE_LENGTH : 2);
  if (!matcher) return () => [];
  const serials = makeValueMatcher(numbers);
  return (original) => {
    const text = anyCase ? original : toLatinDigits(original);
    const found: DetectedEntity[] = [];
    let context: ReturnType<typeof numberContexts> | undefined;
    for (const m of matcher.find(text)) {
      const kind = kinds[Number(m.id)];
      if (kind === "PHONE" && isShortDial(kind, text.slice(m.start, m.end))) {
        context ??= numberContexts(text);
        const cue = context(m.start, m.end);
        if (readableNumber(cue) || cue === "date" || cue === "event") continue;
      }
      if (kind) found.push({ kind, start: m.start, end: m.end });
    }
    if (serials) {
      const joined = compact(text);
      const exact = new Map(found.map((span) => [span.start, span.end]));
      for (const m of serials.find(joined.text)) {
        const start = joined.at(m.start);
        const end = joined.at(m.end - 1) + 1;
        const kind = kinds[Number(m.id)];
        if (!kind || exact.get(start) === end) continue;
        found.push({ kind, start, end });
      }
      if (found.length > exact.size) return resolveOverlaps(found);
    }
    return found;
  };
};

/** A partial hit on one page must not block a longer spelling found on another.
 * Local evidence still names the type at this occurrence, even for equal digits. */
export const completeMentions = (
  text: string,
  spans: ReadonlyArray<FoundSpan>,
  find: ReturnType<typeof occurrenceFinder>,
): ReadonlyArray<FoundSpan> => {
  const original = new Map(spans.map((span) => [span.start, span]));
  const also = find(text).filter((span) => {
    const hit = original.get(span.start);
    if (!hit || hit.kind === "DAY" || hit.kind === "BAND") return true;
    // Mention boundaries in the actual text decide whether a sentence's stop belongs to it.
    return span.end > hit.end && !/^[.،,;:؛]+$/u.test(text.slice(hit.end, span.end));
  });
  if (also.length === 0) return spans;
  return resolveOverlaps([...spans, ...also]).map((span): FoundSpan => {
    const hit = original.get(span.start);
    return hit === span ? hit : { ...span, known: false };
  });
};
