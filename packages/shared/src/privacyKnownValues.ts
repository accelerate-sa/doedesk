/**
 * Finds the values the privacy gateway replaces, where they stand in a text a client shows. It
 * follows `valueMatch.ts` in `@t3tools/privacy-gateway` rule for rule, which is what
 * `Vault.findKnown` searches with, and a test in `apps/server` holds the two together: a change
 * to one that the other lacks fails there.
 */

/** A stand-in and every spelling of the value it replaces. */
export interface KnownValue {
  readonly token: string;
  readonly surfaces: ReadonlyArray<string>;
  /** True for a value the person asked to be hidden wherever it stands: found in any case. */
  readonly pinned?: boolean | undefined;
}

export interface KnownValueSpan {
  readonly start: number;
  readonly end: number;
  readonly token: string;
}

export interface KnownValueMatcher {
  readonly find: (text: string) => ReadonlyArray<KnownValueSpan>;
}

/** A stand-in: `DOE_PERSON_FBJD2`. */
const PLACEHOLDER = /DOE_[A-Z][A-Z0-9]{1,13}_[A-HJ-NP-Z2-9]{5}/g;

/** The kind a stand-in names, such as `PERSON` for `DOE_PERSON_FBJD2`. */
export const standInKind = (token: string): string => {
  const body = token.startsWith("[") ? token.slice(1, -1) : token.slice("DOE_".length);
  const kind = body.slice(0, body.lastIndexOf("_"));
  if (/^DAY(?:PLUS|MINUS)[0-9]{1,6}$/u.test(kind)) return "DAY";
  if (/^AGE[0-9]{2,3}TO[0-9]{2,3}$/u.test(kind)) return "BAND";
  return kind;
};

interface MatchValue {
  readonly surface: string;
  readonly id: string;
  readonly anyCase?: boolean | undefined;
}

interface ValueMatch {
  readonly start: number;
  readonly end: number;
  readonly id: string;
}

interface ValueMatcher {
  readonly find: (
    text: string,
    exact?: boolean,
    free?: (start: number, end: number) => boolean,
  ) => ReadonlyArray<ValueMatch>;
}

/** Shorter values match too much ordinary text to be found wherever they appear. */
const MIN_SURFACE_LENGTH = 3;
/**
 * An Arabic letter word attached in front of a value: و ف ب ل ك, or و/ف before ب/ل/ك. The letter
 * stays in the text, outside what is replaced.
 */
const ATTACHED_PREFIX = "(?:[وف]?[بلك]|[وف])(?=\\p{Script=Arabic})";
/** ل before a value that starts with ال is written «لل»: the value's own ا is not there. */
const ELIDING_PREFIX = "[وف]?ل";
/** One-word values this short are often the tail of an ordinary word ("فعلي" is not ف + علي). */
const MIN_PREFIXED_WORD_LENGTH = 4;
/** A one-word value this short is not found with ى for ي or ه for ة: «على» is not «علي». */
const MIN_LOOSE_WORD_LENGTH = 5;

const ARABIC_MARK = /[ً-ْٰـ]/u;
const ARABIC_MARKS = /[ً-ْٰـ]/gu;
const ALEF_FORMS = /[أإآٱ]/gu;
const FINAL_FORMS = /[ىة]/gu;
/** What is written another way in the folded text, one character for one: offsets stay. */
const FOLDED_LETTER = /[أإآٱىة\t\u00A0]/u;
const FOLDED_LETTERS = /[أإآٱىة\t\u00A0]/gu;
const SPACES = /[^\S\r\n]+/gu;

const foldLetter = (letter: string): string =>
  letter === "ى" ? "ي" : letter === "ة" ? "ه" : letter === "\t" || letter === "\u00A0" ? " " : "ا";

/** Lower case, never changing how long the text is: offsets into it stay offsets into the text. */
const lowered = (text: string): string => {
  const lower = text.toLowerCase();
  if (lower.length === text.length) return lower;
  return text.replace(/\p{Lu}/gu, (letter) => {
    const small = letter.toLowerCase();
    return small.length === letter.length ? small : letter;
  });
};

interface Folded {
  readonly text: string;
  /** Where a place in the folded text is in the text it was made from. */
  readonly at: (index: number) => number;
}

const same = (index: number): number => index;

const fold = (text: string): Folded => {
  const lower = lowered(text);
  if (!ARABIC_MARK.test(lower)) {
    return {
      text: FOLDED_LETTER.test(lower) ? lower.replace(FOLDED_LETTERS, foldLetter) : lower,
      at: same,
    };
  }
  const places: Array<number> = [];
  let folded = "";
  let from = 0;
  for (let index = 0; index < lower.length; index += 1) {
    const code = lower.charCodeAt(index);
    const mark = (code >= 0x064b && code <= 0x0652) || code === 0x0670 || code === 0x0640;
    if (!mark) {
      places.push(index);
      continue;
    }
    folded += lower.slice(from, index);
    from = index + 1;
  }
  folded += lower.slice(from);
  places.push(lower.length);
  return {
    text: FOLDED_LETTER.test(folded) ? folded.replace(FOLDED_LETTERS, foldLetter) : folded,
    at: (index) => places[index] ?? lower.length,
  };
};

const oneSpace = (text: string): string => text.replace(SPACES, " ").trim();

/**
 * Two spellings with one of these keys differ in nothing a reader would call a difference. As
 * long as the spelling it is made from, like the folded text it is compared with.
 */
const plainKey = (surface: string): string =>
  surface
    .replace(ARABIC_MARKS, "")
    .replace(ALEF_FORMS, "ا")
    .replace(/[\t\u00A0]/gu, " ");
/** In lower case, with ى as ي and ة as ه: the widest two spellings are still taken for one value. */
const looseKey = (surface: string): string =>
  lowered(plainKey(surface)).replace(FINAL_FORMS, foldLetter);

const severalWords = (key: string): boolean => key.includes(" ");
const takesPrefix = (key: string): boolean =>
  severalWords(key) || key.length >= MIN_PREFIXED_WORD_LENGTH;
const takesLooseLetters = (key: string): boolean =>
  severalWords(key) || key.length >= MIN_LOOSE_WORD_LENGTH;

/**
 * What tells one value from another where a person decides about a value and not a place. It
 * joins only what a search here takes for one value: «على» and «علي» stay two, and so do "will"
 * and "Will", unless the value is one the person asked for in any case (`anyCase`).
 */
export const valueKey = (surface: string, anyCase = false): string => {
  const plain = oneSpace(plainKey(surface));
  const lower = lowered(plain);
  const key = takesLooseLetters(lower) ? lower.replace(FINAL_FORMS, foldLetter) : lower;
  // One word in small letters is not the name written with a capital.
  return anyCase || severalWords(key) || !/^\p{Ll}/u.test(plain) ? key : `=${key}`;
};

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const joins = (letter: string | undefined): boolean =>
  letter !== undefined && /[\p{L}\p{N}]/u.test(letter);

interface Spelling extends MatchValue {
  readonly plain: string;
  readonly cased: string;
  /** `plain` with ى as ي and ة as ه, in the case it was written in. */
  readonly loose: string;
}

const spellingFor = (value: MatchValue): Spelling => {
  const plain = plainKey(value.surface);
  return {
    ...value,
    plain,
    cased: lowered(plain),
    loose: plain.replace(FINAL_FORMS, foldLetter),
  };
};

/**
 * The spelling of `spellings` that `written` is, or nothing where it is too far from all of
 * them. An exact one first, then one that differs in marks, then in case, then in ى and ة.
 */
const spellingOf = (
  spellings: ReadonlyArray<Spelling>,
  written: string,
  key: string,
  /** Only a given spelling counts: the text is not prose, or the word is part of an identifier. */
  strict: boolean,
): Spelling | undefined => {
  const exact = spellings.find((spelling) => spelling.surface === written);
  if (exact !== undefined || strict) return exact;
  const plain = plainKey(written);
  const marked = spellings.find((spelling) => spelling.plain === plain);
  if (marked !== undefined) return marked;
  // Another case is the same value where the person asked for the value in any case, where it
  // has several words, and where it is written as a name is: "DUNECREST", not "will" for "Will".
  const capitalised = /^\p{Lu}/u.test(written);
  const inCase = (spelling: Spelling): boolean =>
    spelling.anyCase === true || severalWords(key) || capitalised;
  const cased = lowered(plain);
  const otherCase = spellings.find((spelling) => spelling.cased === cased && inCase(spelling));
  if (otherCase !== undefined) return otherCase;
  if (!takesLooseLetters(key)) return undefined;
  const loose = plain.replace(FINAL_FORMS, foldLetter);
  return spellings.find(
    (spelling) => spelling.cased !== cased && (spelling.loose === loose || inCase(spelling)),
  );
};

/**
 * A matcher for these values, or nothing when none of them can be searched for. Where two
 * values share a spelling, the later one in the list is found.
 */
const makeValueMatcher = (values: Iterable<MatchValue>): ValueMatcher | undefined => {
  const byKey = new Map<string, Array<Spelling>>();
  for (const value of values) {
    if (value.surface.trim().length < MIN_SURFACE_LENGTH) continue;
    const key = looseKey(value.surface);
    if (!key) continue;
    const spelling = spellingFor(value);
    const spellings = byKey.get(key);
    if (spellings === undefined) byKey.set(key, [spelling]);
    // The later one first: it is the one found where both fit.
    else spellings.unshift(spelling);
  }
  if (byKey.size === 0) return undefined;
  // Longest first, so a full name wins over the first name it contains.
  const keys = [...byKey.keys()].sort((left, right) => right.length - left.length);
  const elided = keys.filter((key) => key.startsWith("ال") && takesPrefix(key));
  // Keys are plain text: an alternation of literals is searched fast, however many there are.
  const whole = `(${ATTACHED_PREFIX})?(${keys.map(escapeRegExp).join("|")})`;
  const afterLam =
    elided.length === 0
      ? ""
      : `|(${ELIDING_PREFIX})(${elided.map((key) => escapeRegExp(key.slice(1))).join("|")})`;
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${whole}${afterLam})(?![\\p{L}\\p{N}])`, "gu");
  /** Keys by their first letter, longest first: what else can start where a match was refused. */
  const byFirst = new Map<string, Array<string>>();
  for (const key of keys) {
    const first = key[0] ?? "";
    const sharing = byFirst.get(first);
    if (sharing === undefined) byFirst.set(first, [key]);
    else sharing.push(key);
  }
  return {
    find: (text, exact = false, free) => {
      if (text.length < MIN_SURFACE_LENGTH) return [];
      const folded = fold(text);
      const found: Array<ValueMatch> = [];
      /** The value `key` is at this place, or nothing where the spelling there is not it. */
      const valueAt = (
        key: string,
        prefix: string,
        at: number,
        length: number,
        afterEliding: boolean,
      ): ValueMatch | undefined => {
        const spellings = byKey.get(key);
        if (spellings === undefined) return undefined;
        const start = folded.at(at);
        // A mark on the attached letter («وَعلي») sets it apart as a space would.
        const apart = prefix !== "" && start - folded.at(at - 1) > 1;
        if (prefix !== "" && !takesPrefix(key) && !apart) return undefined;
        const end = folded.at(at + length);
        if (free !== undefined && !free(start, end)) return undefined;
        const written = text.slice(start, end);
        // `SARA_LIMIT` is a name in code, not Sara in capitals.
        const inIdentifier = text[start - 1] === "_" || text[end] === "_";
        const spelling = spellingOf(
          spellings,
          afterEliding ? `ا${written}` : written,
          key,
          exact || inIdentifier,
        );
        return spelling === undefined ? undefined : { start, end, id: spelling.id };
      };
      pattern.lastIndex = 0;
      for (
        let match = pattern.exec(folded.text);
        match !== null;
        match = pattern.exec(folded.text)
      ) {
        const afterEliding = match[4] !== undefined;
        const prefix = (afterEliding ? match[3] : match[1]) ?? "";
        const body = (afterEliding ? match[4] : match[2]) ?? "";
        const at = match.index + prefix.length;
        let value = valueAt(
          afterEliding ? `ا${body}` : body,
          prefix,
          at,
          body.length,
          afterEliding,
        );
        let length = body.length;
        if (value === undefined && !afterEliding) {
          // The longest value that fits is not the one written here ("Dunecrest holdings_v2"
          // for "Dunecrest Holdings"): a shorter one that starts here still is.
          for (const key of byFirst.get(body[0] ?? "") ?? []) {
            if (key.length >= body.length || !folded.text.startsWith(key, at)) continue;
            if (joins(folded.text[at + key.length])) continue;
            value = valueAt(key, prefix, at, key.length, false);
            if (value === undefined) continue;
            length = key.length;
            break;
          }
        }
        if (value === undefined) {
          // Nothing starts here: a value may still start inside what was looked at.
          pattern.lastIndex = match.index + 1;
          continue;
        }
        found.push(value);
        pattern.lastIndex = at + length;
      }
      return found;
    },
  };
};

/**
 * A matcher for these values, or null when none of them can be searched for. Where two values
 * share a spelling, the later one in the list is found.
 */
export const makeKnownValueMatcher = (
  values: ReadonlyArray<KnownValue>,
): KnownValueMatcher | null => {
  const matcher = makeValueMatcher(
    values.flatMap((value) =>
      value.surfaces.map((surface) => ({
        surface,
        id: value.token,
        anyCase: value.pinned === true,
      })),
    ),
  );
  if (matcher === undefined) return null;
  const scan = (segment: string, offset: number, found: Array<KnownValueSpan>) => {
    for (const match of matcher.find(segment)) {
      found.push({ start: offset + match.start, end: offset + match.end, token: match.id });
    }
  };
  return {
    find: (text) => {
      const found: Array<KnownValueSpan> = [];
      let cursor = 0;
      // A stand-in written out in the text is not searched: it is not the person's value.
      for (const match of text.matchAll(PLACEHOLDER)) {
        scan(text.slice(cursor, match.index), cursor, found);
        cursor = match.index + match[0].length;
      }
      scan(text.slice(cursor), cursor, found);
      return found;
    },
  };
};
