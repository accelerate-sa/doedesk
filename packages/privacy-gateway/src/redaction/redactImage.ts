import * as NodeCrypto from "node:crypto";

import { combineDetectors, type DetectedEntity, patternDetector } from "../detect.ts";
import { toLatinDigits } from "../calendar.ts";
import { mentionsIn, occurrenceFinder } from "../occurrences.ts";
import { type EntityKind, isProfileKind, placeholderPattern } from "../placeholders.ts";
import { type DeidentificationMode, type Pseudonymizer, REDACTED_LABEL } from "../pseudonymizer.ts";
import { normalizeForVault } from "../vault.ts";
import {
  type CodeInspection,
  type DetectedCode,
  detectCodes,
  searchCodeTexts,
} from "./barcodes.ts";
import {
  convexHull,
  type Coverage,
  coveredShare,
  expandQuad,
  fillConvex,
  frameOf,
  insideConvex,
  makeCoverage,
  type Point,
  shareOutsideBoxes,
} from "./geometry.ts";
import { growToGaps, inkOf, type UnreadInkOptions, unreadInkRegions } from "./ink.ts";
import { drawLabel, fitLabel, type LabelPlacement } from "./label.ts";
import { LayoutUnusableError, parseLayout } from "./layout.ts";
import {
  copyRaster,
  decodeImage,
  type EncodedImage,
  encodeRaster,
  padRaster,
  paintCoverage,
  type Raster,
  resizeRaster,
  UnreadableImageError,
} from "./raster.ts";
import {
  compactOf,
  compactText,
  detectionTexts,
  differentCells,
  type MappedText,
  pageLines,
  type PageWords,
  pageWords,
  spacedRuns,
  spreadOverRuns,
  tableRows,
  type Word,
  wordsIn,
  wrappedIbans,
} from "./words.ts";

/** Reads an image and says where each word is. See `layout.ts` for the contract. */
export interface LayoutReader {
  readonly readLayout: (
    bytes: Buffer,
    mediaType: string,
  ) => Promise<{ readonly text: string; readonly pages: number; readonly layout: unknown }>;
  /**
   * False for image-only layout providers (Reducto, AWS Textract), which need page PNGs.
   * True or omitted for PDF-capable providers, which receive native PDFs directly.
   */
  readonly supportsPdfLayout?: boolean | undefined;
}

/**
 * The rules of redaction. Every number here was set from the measured corpus; see
 * docs/operations/image-redaction.md for the measurements behind each.
 */
export interface RedactionPolicy {
  /** The longest edge of the image the reader is given. Larger images are scaled down first. */
  readonly maxReadEdge: number;
  /** The reader refuses images smaller than this on either side; smaller ones are padded. */
  readonly minReadEdge: number;
  /** The longest edge and the pixel count of the image that is sent. */
  readonly maxOutputEdge: number;
  readonly maxOutputPixels: number;
  /**
   * A word the reader is less sure of than this is covered whatever it says. The reader's text
   * for it cannot be trusted, so neither can the detector's verdict on that text.
   */
  readonly minConfidence: number;
  /** The same, for words the reader takes for handwriting. */
  readonly minHandwritingConfidence: number;
  /**
   * The same, for a printed word of Arabic letters alone, with no digit and no letter of another
   * script. The reader scores crisp Arabic print lower than Latin, lower still with a hyphen or
   * a comma attached (0.40 to 0.59 measured), and a word it has misread far lower (0.15).
   */
  readonly minArabicConfidence: number;
  /**
   * The same, for a printed word that is a whole calendar date or clock time and nothing else.
   * The reader scores a date with its era letter attached ("2026/07/10م،") near 0.4.
   */
  readonly minDateConfidence: number;
  /**
   * Writing lower than this many pixels in the picture the reader saw is covered whatever it
   * says: the reader's own documentation puts its limit near here, and below it the reader
   * returns confident misreadings ("Falsal Al-Harbl") that no detector knows for a name.
   */
  readonly minWordHeight: number;
  /**
   * A word lower than `minWordHeight` is still read where the line it stands on is print of a
   * readable size and the word is at least this share of `minWordHeight` high: digits and
   * letters without a stroke above or below are lower than the words beside them.
   */
  readonly minShortWordShare: number;
  /**
   * How many times a small picture may be enlarged for the reader. 1: not at all. Measured at 2,
   * the reader read 8 px print no better and 10 px print with less confidence, and took twice
   * as long.
   */
  readonly maxReadEnlargement: number;
  readonly maxReadPixels: number;
  /**
   * Padding of a box beyond the reader's own outline of the word: a share of the line's height
   * plus a fixed number of pixels, along the text and across it. Across is the larger: marks
   * above and below the letters are what a reader's outline cuts. Along the text a wide pad
   * covers the neighbouring word's first letter, which helps nobody.
   */
  readonly padAlong: number;
  readonly padAcross: number;
  readonly padAlongPixels: number;
  readonly padAcrossPixels: number;
  /** How far a box may grow along its text to reach clear paper, as a share of the line's height. */
  readonly maxGrowth: number;
  /** Extra margin around a file's word boxes, after growing to gaps. */
  readonly wordMargin?: number | undefined;
  /** The smallest and largest label size, in output pixels per dot of the 5 by 7 face. */
  readonly minLabelScale: number;
  readonly maxLabelScale: number;
  /** A box turned further than this from level gets an upright number instead of its token. */
  readonly maxLabelAngle: number;
  /** Times the image may be redacted before it is given up on. Each is followed by a re-read. */
  readonly maxRounds: number;
  /** Above this size as PNG the image is sent as JPEG. */
  readonly maxPngBytes: number;
  /** Covers text-like marks the reader returned no word for. */
  readonly coverUnreadInk: boolean;
  /**
   * When false and `verify` is false, skip painting boxes and encoding a PNG output image
   * (detection-only passes that consume `regions` and `maskedText` and discard `image`).
   */
  readonly renderOutput?: boolean | undefined;
  readonly ink: UnreadInkOptions;
  /**
   * Which QR codes and barcodes are covered. `identifying`: those whose payload names someone
   * or leads to a record of them (see `barcodes.ts`). `all`: every code that decodes. `off`:
   * codes are not looked for.
   */
  readonly codes: "identifying" | "all" | "off";
  /**
   * Reads the painted picture again and covers what is still legible. On for protected
   * browser screenshots. File detection produces a layer, not the final painted bytes.
   */
  readonly verify: boolean;
}

export const DEFAULT_REDACTION_POLICY: RedactionPolicy = {
  maxReadEdge: 4000,
  minReadEdge: 50,
  maxOutputEdge: 1568,
  maxOutputPixels: 1_150_000,
  minConfidence: 0.6,
  minHandwritingConfidence: 0.6,
  minArabicConfidence: 0.4,
  minDateConfidence: 0.35,
  minWordHeight: 14,
  minShortWordShare: 0.65,
  maxReadEnlargement: 1,
  maxReadPixels: 12_000_000,
  padAlong: 0.06,
  padAcross: 0.25,
  padAlongPixels: 1,
  padAcrossPixels: 2,
  maxGrowth: 0.8,
  minLabelScale: 2,
  maxLabelScale: 4,
  maxLabelAngle: 30,
  maxRounds: 2,
  maxPngBytes: 3_500_000,
  coverUnreadInk: false,
  ink: { minCluster: 4 },
  codes: "identifying",
  verify: true,
};

/** The label of a box over text that could not be read. Never derived from the text. */
export const UNREADABLE_LABEL = "[UNREADABLE]";
const UNREADABLE_MARK = "?";

export interface RedactionStats {
  /** Words the reader found in the image. */
  readonly words: number;
  /** Boxes over detected or known values. */
  readonly valueBoxes: number;
  /** Boxes over words the reader was unsure of. */
  readonly unreadableBoxes: number;
  /** Boxes over text-like marks the reader returned no word for. */
  readonly unreadInkBoxes: number;
  /** Boxes over QR codes and barcodes. */
  readonly codeBoxes: number;
  /** Distinct stand-ins on the image. */
  readonly tokens: number;
  /** Times the image was redacted: 1 when the first re-read was clean. */
  readonly rounds: number;
  /** Calls to the reading service, cached ones included. */
  readonly reads: number;
  /** Share of the image that is covered. */
  readonly coveredShare: number;
  readonly milliseconds: number;
}

/**
 * One thing found in an image: a value, a stretch that could not be read, a QR code. Where it
 * is and what it is, for a caller that lets a person choose what happens to each.
 */
export interface RedactedRegion {
  readonly source: "value" | "unreadable" | "ink" | "code";
  /** Its outline in the pixels of the image that was returned. */
  readonly polygon: ReadonlyArray<Point>;
  readonly kind: EntityKind;
  /** False only for a code that decoded and was left open: it holds nothing personal. */
  readonly covered: boolean;
  /** The stand-in on the box, when the value was masked. */
  readonly token?: string | undefined;
  /** The value as it was read. A real value: for this computer only, never for a request. */
  readonly surface?: string | undefined;
  readonly code?: { readonly format: string; readonly inspection: CodeInspection } | undefined;
}

export type RedactionResult =
  | {
      readonly kind: "redacted";
      readonly image: EncodedImage;
      readonly width: number;
      readonly height: number;
      /** What the model is told about the boxes. Empty when there is nothing to say. */
      readonly legend: string;
      /** The image's text with every covered word replaced by what its box says. */
      readonly maskedText: string;
      /** Review only. Original values inside a larger box, never for a request. */
      readonly contained?: ReadonlyArray<KnownValue>;
      /** Local review only. Reconcile with other pages without retaining the raster. */
      readonly reviewWith?: ReturnType<typeof reviewWords>;
      readonly stats: RedactionStats;
      /** The pixels that were painted, for measurement. */
      readonly coverage: Coverage;
      /** Everything that was found, covered or not, in the returned image's pixels. */
      readonly regions: ReadonlyArray<RedactedRegion>;
    }
  | {
      readonly kind: "withheld";
      /** Written for the user and safe to send: it never quotes the image. */
      readonly reason: string;
      /**
       * The image's text as the reader gave it, when it was read before redaction failed. It is
       * unmasked: the caller masks it as it masks any text, and must never send it as it is.
       */
      readonly readText?: string | undefined;
    };

export interface ImageRedactor {
  /**
   * `mode` is `mask` unless said otherwise. In `redact` every box says `[REDACTED]`, no
   * stand-in is made, and nothing is written to the vault.
   */
  readonly redact: (
    bytes: Buffer,
    neverMask?: ReadonlyArray<string>,
    mode?: DeidentificationMode,
    /** Values of the file the picture is part of: covered wherever they stand in it. */
    known?: ReadonlyArray<KnownValue>,
  ) => Promise<RedactionResult>;
  /**
   * The same as `redact`, for a picture already decoded and read as part of its document (a
   * page of a PDF read in one request). The words are placed in the picture's own pixels.
   */
  readonly redactPrepared?: (
    raster: Raster,
    read: { readonly page: PageWords; readonly text: string },
    neverMask?: ReadonlyArray<string>,
    mode?: DeidentificationMode,
    known?: ReadonlyArray<KnownValue>,
    precomputedCodes?: ReadonlyArray<DetectedCode>,
  ) => Promise<RedactionResult>;
}

/** A value found elsewhere in the same file: another page, the text around a picture. */
export interface KnownValue {
  readonly kind: EntityKind;
  readonly surface: string;
}

export interface ImageRedactorOptions {
  readonly reader: LayoutReader;
  readonly pseudonymizer: Pseudonymizer;
  readonly policy?: Partial<RedactionPolicy> | undefined;
  /** Told about every image that was redacted or withheld, with the bytes it came from. */
  readonly onResult?: ((original: Buffer, result: RedactionResult) => void) | undefined;
  /**
   * Measurement only: told what each re-read found still legible. The words are real values, so
   * nothing in the app passes this.
   */
  readonly onRound?: ((round: RedactionRound) => void) | undefined;
}

export interface RedactionRound {
  readonly round: number;
  readonly image: EncodedImage;
  readonly found: ReadonlyArray<{
    readonly text: string;
    readonly confidence: number;
    readonly covered: number;
    readonly mark: string;
  }>;
}

/** A value that is hidden: what it is and how it was read. */
interface ValueMark {
  readonly kind: EntityKind;
  readonly surface: string;
}

/**
 * What a box hides: a value with its token, a value that is redacted for good (told from
 * another by `redacted`, which is never shown), or text that could not be read.
 */
type Mark =
  | (ValueMark & { readonly token: string })
  | (ValueMark & { readonly redacted: string })
  | { readonly unreadable: true };

interface Box {
  readonly mark: Mark;
  readonly hull: ReadonlyArray<Point>;
  /** The direction the covered text runs in. */
  readonly along: Point;
  readonly source: RedactedRegion["source"];
  readonly code?: DetectedCode | undefined;
}

const sameMark = (left: Mark | undefined, right: Mark | undefined): boolean => {
  if (left === undefined || right === undefined) return false;
  if ("token" in left) return "token" in right && left.token === right.token;
  if ("redacted" in left) return "redacted" in right && left.redacted === right.redacted;
  return "unreadable" in right;
};

const isValue = (mark: Mark): mark is Exclude<Mark, { readonly unreadable: true }> =>
  !("unreadable" in mark);

/** What tells one mark from another: its stand-in, or the value it redacts. Never shown. */
const identityOf = (mark: Mark): string =>
  "token" in mark ? mark.token : "redacted" in mark ? `!${mark.redacted}` : "?";

/** What a box says to whoever reads the image. */
const shownAs = (mark: Mark): string =>
  "token" in mark ? mark.token : "redacted" in mark ? REDACTED_LABEL : UNREADABLE_LABEL;

const hasLetterOrDigit = (text: string): boolean => /[\p{L}\p{N}]/u.test(text);

/** Arabic letters, with marks and signs or without: no digit, no letter of another script. */
const isArabicWord = (text: string): boolean =>
  /\p{L}/u.test(text) &&
  !/\p{N}/u.test(text) &&
  !/[^\P{L}\p{Script_Extensions=Arabic}]/u.test(text);

const SIGNS = String.raw`[\s،,.؛;:()[\]{}«»"'\u200e\u200f]*`;
const ERA = String.raw`(?:م|ه\u0640?)?`;
const DATE = new RegExp(
  String.raw`^${SIGNS}(?:(?<y1>\d{4})(?<s1>[/-])(?<m1>\d{1,2})\k<s1>(?<d1>\d{1,2})|` +
    String.raw`(?<d2>\d{1,2})(?<s2>[/-])(?<m2>\d{1,2})\k<s2>(?<y2>\d{4}))${ERA}${SIGNS}$`,
);
const TIME = new RegExp(
  String.raw`^${SIGNS}(?<h>\d{1,2}):(?<min>\d{2})(?::(?<sec>\d{2}))?${SIGNS}$`,
);

/**
 * True for a word that is one calendar date or one clock time and nothing else: its separators
 * written out, a four-digit year, a month and a day that exist. A national ID, a phone number
 * or an account has no such shape, and a number that only resembles a date is not one here.
 */
const isDateOrTime = (text: string): boolean => {
  const ascii = toLatinDigits(text);
  const within = (value: string | undefined, low: number, high: number): boolean =>
    value !== undefined && Number(value) >= low && Number(value) <= high;
  const date = DATE.exec(ascii)?.groups;
  if (date !== undefined) {
    return (
      within(date.y1 ?? date.y2, 1300, 2100) &&
      within(date.m1 ?? date.m2, 1, 12) &&
      within(date.d1 ?? date.d2, 1, 31)
    );
  }
  const time = TIME.exec(ascii)?.groups;
  return (
    time !== undefined &&
    within(time.h, 0, 23) &&
    within(time.min, 0, 59) &&
    (time.sec === undefined || within(time.sec, 0, 59))
  );
};

/** Arabic punctuation, hyphen, tatweel, or tanween attached to a word, which depresses OCR scores on crisp print. */
const ARABIC_SCORE_DEPRESSOR = /[،؛:,.\-ـ]|\u064B|\u064C|\u064D/u;
/** Arabic era letter or punctuation attached to a calendar date ("2026/01/01م،", "1446/05/12هـ"). */
const DATE_SCORE_DEPRESSOR = /[،؛:,]|(?:م|ه\u0640?)/u;
/** Square-metre area measurement ("5291.9م2،", "م2،"), whose superscript digit depresses OCR scores. */
const ARABIC_AREA_MEASUREMENT = /^(?:[0-9٠-٩۰-۹]+(?:[.,٫٬][0-9٠-٩۰-۹]+)?\s*)?م[2²][،؛,.:]?$/u;
const CRISP_LINE_PUNCTUATED_FLOOR = 0.08;
const CRISP_LINE_MIN_WORDS = 4;
const CRISP_LINE_MIN_CONFIDENCE = 0.9;

/** The middle height of a line's words, the taller of the two middle ones. */
const typicalHeight = (heights: ReadonlyArray<number>): number | undefined =>
  heights.toSorted((left, right) => left - right)[Math.floor(heights.length / 2)];

const MIN_COMPACT_LENGTH = 8;
const formDetector = combineDetectors([patternDetector]);
/** A re-read word this much inside words already judged tells nothing new. */
const JUDGED_SHARE = 0.7;

/** Why an image was not sent. The words are the user's; no cause is ever quoted from the file. */
const reasonOf = (cause: unknown): string => {
  if (cause instanceof UnreadableImageError || cause instanceof LayoutUnusableError) {
    return cause.message;
  }
  if (cause instanceof Error && cause.name === "DetectorUnavailableError") return cause.message;
  if (cause instanceof Error && cause.name === "TimeoutError") {
    return "The reading service took too long.";
  }
  return cause instanceof Error && cause.message.length > 0 && cause.message.length < 200
    ? cause.message
    : "The image could not be read.";
};

// Long enough, and with a run of digits: a short number would match every amount on the page.
const longSerial = (compact: string): boolean =>
  compact.length >= MIN_COMPACT_LENGTH && /\d{4}/.test(compact);
const markSerials = (
  texts: ReadonlyArray<MappedText>,
  entries: ReadonlyMap<string, () => Mark>,
  marks: Map<number, Mark>,
): void => {
  if (entries.size === 0) return;
  for (const mapped of texts) {
    const compact = compactText(mapped);
    for (const [value, mark] of entries) {
      let from = compact.text.indexOf(value);
      while (from !== -1) {
        // The token is shared, but only the words in this occurrence share a mark.
        let occurrence: Mark | undefined;
        for (const word of wordsIn(compact, from, from + value.length)) {
          if (!marks.has(word)) marks.set(word, (occurrence ??= { ...mark() }));
        }
        from = compact.text.indexOf(value, from + 1);
      }
    }
  }
};

/** Index document evidence once. A stand-in in already rewritten text would interrupt a
 * longer name or number, so search the original OCR views and add only uncovered words. */
export const documentMatches = (values: ReadonlyArray<KnownValue>) => {
  const find = occurrenceFinder(values);
  const serials = new Map<string, () => Mark>();
  for (const { surface, kind } of values) {
    if (isProfileKind(kind) && kind !== "TERM") continue;
    const compact = compactOf(surface);
    if (!longSerial(compact) || serials.has(compact)) continue;
    const mark = { kind, surface, redacted: kind + ":" + normalizeForVault(surface) };
    serials.set(compact, () => mark);
  }
  return (page: PageWords) => {
    const texts = detectionTexts(page);
    const marks = new Map<number, Mark>();
    for (const mapped of texts) {
      for (const span of find(mapped.text)) {
        const surface = mapped.text.slice(span.start, span.end);
        const mark = {
          kind: span.kind,
          surface,
          redacted: span.kind + ":" + normalizeForVault(surface),
        };
        for (const index of wordsIn(mapped, span.start, span.end)) {
          if (!marks.has(index)) marks.set(index, mark);
        }
      }
    }
    markSerials(texts, serials, marks);
    spreadOverRuns(
      spacedRuns(page, (word) => word.text),
      marks,
      isValue,
    );
    return marks;
  };
};

const reviewWords =
  (
    page: PageWords,
    covered: ReadonlySet<number>,
    codes: ReadonlyArray<ReadonlyArray<Point>>,
    width: number,
    height: number,
    policy: RedactionPolicy,
  ) =>
  (find: ReturnType<typeof documentMatches>) => {
    const marks = find(page);
    for (const index of covered) marks.delete(index);
    unmarkCodes(page, marks, codes);
    if (!marks.size) return undefined;
    // Only render a second time where it buys a new box. The original boxes and
    // code decisions are never replaced or removed by the cross-page pass.
    return async (image: Raster): Promise<ReadonlyArray<RedactedRegion>> => {
      const padded = padRaster(image, policy.minReadEdge, policy.minReadEdge);
      const ink = inkOf(await resizeRaster(padded, width, height));
      return Redaction.boxes(
        policy,
        page,
        marks,
        width / page.width,
        height / page.height,
        1,
        ink,
      ).map((box) => {
        if (!isValue(box.mark)) throw new Error("Invalid document match.");
        return {
          source: "value",
          polygon: box.hull,
          kind: box.mark.kind,
          covered: true,
          surface: box.mark.surface,
        };
      });
    };
  };

class Redaction {
  readonly #options: ImageRedactorOptions;
  readonly #policy: RedactionPolicy;
  readonly #neverMask: ReadonlyArray<string>;
  readonly #mode: DeidentificationMode;
  readonly #known: ReadonlyArray<KnownValue>;
  /** What the picture's covered codes hold: a number is often printed again under its bars. */
  codeValues: ReadonlyArray<KnownValue> = [];
  readonly contained: Array<KnownValue> = [];
  reads = 0;
  /** The text of the first reading: the image's own text, before any box. */
  firstText: string | undefined;

  constructor(
    options: ImageRedactorOptions,
    policy: RedactionPolicy,
    neverMask: ReadonlyArray<string>,
    mode: DeidentificationMode,
    known: ReadonlyArray<KnownValue> = [],
  ) {
    this.#options = options;
    this.#policy = policy;
    this.#neverMask = neverMask;
    this.#mode = mode;
    this.#known = known;
  }

  /**
   * The mark for a value. Masked, it carries the value's stand-in, made here if the vault has
   * none. Redacted, no stand-in is made or looked up: the vault is not written to.
   */
  valueMark(kind: EntityKind, surface: string, token?: string): Mark {
    if (this.#mode === "redact") {
      return { redacted: `${kind}:${normalizeForVault(surface)}`, kind, surface };
    }
    return {
      token: token ?? this.#options.pseudonymizer.tokenFor(kind, surface),
      kind,
      surface,
    };
  }

  /** The codes of a picture, each with what detection finds in its text. */
  searchCodes(codes: ReadonlyArray<DetectedCode>): Promise<ReadonlyArray<DetectedCode>> {
    return searchCodeTexts(codes, (texts) =>
      this.#options.pseudonymizer.find(texts, this.#neverMask),
    );
  }

  /** Reads a picture, given as the bytes it would be sent as and its size in pixels. */
  async read(image: EncodedImage, width: number, height: number): Promise<PageWords> {
    this.reads += 1;
    const answer = await this.#options.reader.readLayout(image.bytes, image.mediaType);
    if (typeof answer.text !== "string") {
      throw new LayoutUnusableError("The reading service gave no text.");
    }
    this.firstText ??= answer.text;
    const page = pageWords({
      text: answer.text,
      pages: answer.pages,
      layout: parseLayout(answer.text, answer.layout),
    });
    // Positions are only meaningful in the picture that was sent for reading.
    if (Math.abs(page.width - width) > 1 || Math.abs(page.height - height) > 1) {
      throw new LayoutUnusableError("The reading service measured a different picture.");
    }
    return page;
  }

  /**
   * The words of a page that must be covered, each with what its box will say. `textOf` gives
   * the text a word counts as: on a re-read, the part of a word that is not one of our labels.
   */
  async marks(
    page: PageWords,
    visible: (word: Word) => boolean,
    textOf: (word: Word) => string,
    /** On a re-read, where a previously covered value interrupts the text. */
    painted?: Coverage,
  ): Promise<Map<number, Mark>> {
    const policy = this.#policy;
    const { pseudonymizer } = this.#options;
    const seen: PageWords = {
      ...page,
      lines: page.lines
        .map((line) => line.filter((index) => visible(page.words[index] as Word)))
        .filter((line) => line.length > 0),
    };
    const marks = new Map<number, Mark>();
    const views = detectionTexts(seen, textOf);
    const texts = painted ? views.map((view) => separateBoxes(view, page, painted)) : views;
    const read = texts.map((mapped) => mapped.text);
    const overruns = await this.#overruns(seen, texts, painted !== undefined);
    // Only the flattened view invented this join. The original reading may independently
    // identify the same digits across a wrap; a page-wide exemption would expose both.
    const ignore = (view: number, span: DetectedEntity) =>
      view === 1 && overruns.has(span.start + ":" + span.end);
    const located: ReadonlyArray<ReadonlyArray<DetectedEntity & { readonly token?: string }>> =
      this.#mode === "redact"
        ? await pseudonymizer.find(read, this.#neverMask, undefined, { ignore })
        : await pseudonymizer.locate(read, this.#neverMask, { ignore });
    // The same words are often found more than once: whole in a rewritten line and in pieces in
    // the page as read, or the other way round. A word shows the stand-in of the value written
    // across the wrap as one IBAN, then in a known format, then of the longest, then of
    // the rewritten line. A leading plus can already anchor a correctly ordered phone.
    const candidates: Array<{
      words: ReadonlyArray<number>;
      kind: EntityKind;
      token: string | undefined;
      surface: string;
      rewritten: boolean;
      wrappedIban: boolean;
    }> = [];
    const consider = (
      mapped: MappedText,
      spans: (typeof located)[number],
      rewritten: boolean,
      wrappedIban = false,
    ) => {
      for (const span of spans) {
        if (span.contained) {
          for (const value of mentionsIn(mapped.text, span.contained)) this.contained.push(value);
        }
        candidates.push({
          words: wordsIn(mapped, span.start, span.end),
          kind: span.kind,
          token: span.token,
          surface: mapped.text.slice(span.start, span.end),
          rewritten,
          wrappedIban:
            wrappedIban &&
            span.kind === "IBAN" &&
            span.start === 0 &&
            span.end === mapped.text.length,
        });
      }
    };
    texts.forEach((mapped, index) => consider(mapped, located[index] ?? [], index > 1));
    if (!painted) {
      const accounts = wrappedIbans(seen);
      if (accounts.length > 0) {
        const found = await pseudonymizer.find(
          accounts.map((value) => value.text),
          this.#neverMask,
          {
            detect: async (texts) =>
              texts.map((text) => [{ start: 0, end: text.length, kind: "IBAN" }]),
          },
        );
        accounts.forEach((value, index) => consider(value, found[index] ?? [], true, true));
      }
    }
    // The page as rows of a form, for the local rules alone: a label names the value in the
    // cell beside it. Found without a stand-in; one is made only for a value that is covered.
    const rows = painted ? undefined : tableRows(seen, textOf);
    if (rows !== undefined && rows.text.trim().length > 0) {
      const [inRows = []] = await pseudonymizer.find([rows.text], this.#neverMask, formDetector);
      consider(rows, inRows, true);
    }
    // A value is hidden everywhere or it is not hidden: what was found once on the page, and
    // what the rest of its file holds, wherever else it stands here.
    const values = [...this.#known, ...this.codeValues, ...this.contained, ...candidates];
    const repeatedIn = occurrenceFinder(values);
    texts.forEach((mapped, index) => {
      const taken = new Map((located[index] ?? []).map((span) => [span.start, span.end]));
      consider(
        mapped,
        repeatedIn(mapped.text).filter((s) => taken.get(s.start) !== s.end),
        index > 1,
      );
    });
    const formats = await patternDetector.detect(candidates.map((candidate) => candidate.surface));
    const wellFormed = candidates.map((candidate, index) =>
      (formats[index] ?? []).some(
        (found) => found.start === 0 && found.end === candidate.surface.length,
      ),
    );
    // A detached plus stays in front even when the digits are backwards. Only trust
    // that reading if the number after the plus matches a phone format on its own.
    const anchored = candidates.map(
      ({ kind, surface, rewritten }, index) =>
        !rewritten &&
        kind === "PHONE" &&
        surface.startsWith("+") &&
        (wellFormed[index] ||
          (formats[index] ?? []).some(
            (span) =>
              span.kind === "PHONE" &&
              span.end === surface.length &&
              surface.slice(0, span.start).trim() === "+",
          )),
    );
    const order = candidates
      .map((_, index) => index)
      .toSorted(
        (left, right) =>
          Number(candidates[right]?.wrappedIban) - Number(candidates[left]?.wrappedIban) ||
          Number(wellFormed[right]) - Number(wellFormed[left]) ||
          (candidates[right]?.words.length ?? 0) - (candidates[left]?.words.length ?? 0) ||
          Number(anchored[right]) - Number(anchored[left]) ||
          Number(candidates[right]?.rewritten) - Number(candidates[left]?.rewritten) ||
          left - right,
      );
    for (const index of order) {
      const candidate = candidates[index];
      if (candidate === undefined) continue;
      const open = candidate.words.filter((word) => !marks.has(word));
      if (open.length === 0) continue;
      const mark = this.valueMark(candidate.kind, candidate.surface, candidate.token);
      for (const word of open) marks.set(word, mark);
    }
    // Identifiers the vault knows, and this picture's own, however the image spaces or groups
    // them. Redacting writes nothing to the vault, so the picture's values are given here.
    this.#knownCompact(texts, marks, values);
    // Native PDFs may be rendered locally at 150 DPI while OCR read the PDF at 300 DPI; measure
    // word heights in the reader's own pixels so minWordHeight stays calibrated to what OCR saw.
    const heightToReader =
      page.readerHeight !== undefined && page.height > 0
        ? Math.max(1, page.readerHeight / page.height)
        : 1;
    for (const line of seen.lines) {
      const lineWords = line
        .map((index) => page.words[index] as Word)
        .filter((word) => hasLetterOrDigit(textOf(word)));
      // The line's own size, by the middle of its words and not its tallest: one tall word on a
      // line of fine print does not make the line readable.
      const typical = typicalHeight(lineWords.map((word) => word.frame.height * heightToReader));
      const readableLine = typical !== undefined && typical >= policy.minWordHeight;
      const lineConfidence = typicalHeight(lineWords.map((word) => word.confidence));
      const crispPrintedLine =
        readableLine &&
        lineWords.length >= CRISP_LINE_MIN_WORDS &&
        lineConfidence !== undefined &&
        lineConfidence >= CRISP_LINE_MIN_CONFIDENCE;
      for (const index of line) {
        if (marks.has(index)) continue;
        const word = page.words[index] as Word;
        const text = textOf(word);
        const wordHeight = word.frame.height * heightToReader;
        if (!hasLetterOrDigit(text)) {
          // A sign alone holds nothing, and is low by nature. A long unsure stretch read as
          // signs is something else the reader gave up on: a scrawl, a filled-in dotted line.
          const reach = 2 * Math.max(wordHeight, typical ?? policy.minWordHeight);
          const lone = !word.handwritten && word.frame.width * heightToReader <= reach;
          if (!lone && word.confidence < policy.minConfidence) {
            marks.set(index, { unreadable: true });
          }
          continue;
        }
        const tooSmall =
          wordHeight < policy.minWordHeight &&
          !(readableLine && wordHeight >= policy.minWordHeight * policy.minShortWordShare);
        let floor = word.handwritten
          ? policy.minHandwritingConfidence
          : isDateOrTime(text)
            ? Math.min(policy.minConfidence, policy.minDateConfidence)
            : isArabicWord(text)
              ? Math.min(policy.minConfidence, policy.minArabicConfidence)
              : policy.minConfidence;
        if (
          !word.handwritten &&
          !tooSmall &&
          crispPrintedLine &&
          ((isDateOrTime(text) && DATE_SCORE_DEPRESSOR.test(text)) ||
            (isArabicWord(text) && ARABIC_SCORE_DEPRESSOR.test(text)) ||
            ARABIC_AREA_MEASUREMENT.test(text))
        ) {
          floor = Math.min(floor, CRISP_LINE_PUNCTUATED_FLOOR);
        }
        if (word.confidence < floor || tooSmall) marks.set(index, { unreadable: true });
      }
    }
    spreadOverRuns(spacedRuns(seen, textOf), marks, isValue);
    // A piece with digits in it right beside a covered number is the rest of that number: the
    // "SA78" a detector left off an account it otherwise found, the last group of a card. Only a
    // value spreads: a word that could not be read says nothing of the number beside it.
    const hasDigit = (index: number | undefined): boolean =>
      index !== undefined && /\p{Nd}/u.test(textOf(page.words[index] as Word));
    const extend = (index: number, beside: number) => {
      if (marks.has(index)) return;
      const mark = marks.get(beside);
      if (!mark || !isValue(mark) || !hasDigit(beside) || !hasDigit(index)) return;
      const here = page.words[index] as Word;
      const there = page.words[beside] as Word;
      if (differentCells(here, there)) return;
      if (
        isDateOrTime(textOf(here)) &&
        ["PHONE", "ID", "ACCOUNT", "IBAN"].includes(mark.kind) &&
        compactOf(mark.surface).length >= 7
      )
        return;
      marks.set(index, mark);
    };
    for (const line of seen.lines) {
      // Sweep both ways. A seed on the right must not cost a scan of the line per digit.
      for (let i = 1; i < line.length; i++) extend(line[i] as number, line[i - 1] as number);
      for (let i = line.length - 2; i >= 0; i--) extend(line[i] as number, line[i + 1] as number);
    }
    // A sign standing alone beside a covered value belongs to it: the plus the reader set apart
    // from a phone number, a bracket, a dash between two covered parts.
    for (const line of seen.lines) {
      line.forEach((index, position) => {
        if (marks.has(index) || hasLetterOrDigit(textOf(page.words[index] as Word))) return;
        const neighbour = [line[position + 1], line[position - 1]]
          .map((beside) => marks.get(beside ?? -1))
          .find((mark) => mark !== undefined && isValue(mark));
        if (neighbour !== undefined) marks.set(index, neighbour);
      });
    }
    return marks;
  }

  /**
   * Values of the page run together (`texts[1]`) that are a line's own value grown into the
   * line under it: no values. A line that stops short was ended, and the local rules reading
   * past its end found the words under it ("+966 55 010 0142" above "14 November"). A full line
   * wraps, and its value stays whole. On a re-read the line's value is boxed; the rest is none.
   */
  async #overruns(
    page: PageWords,
    texts: ReadonlyArray<MappedText>,
    reread: boolean,
  ): Promise<ReadonlySet<string>> {
    const [byLine, flat] = texts;
    if (byLine === undefined || flat === undefined) return new Set();
    const [onLines = [], runTogether = []] = await patternDetector.detect([byLine.text, flat.text]);
    const onALine = onLines.map((span) => ({
      kind: span.kind,
      words: wordsIn(byLine, span.start, span.end),
    }));
    return new Set(
      runTogether.flatMap((span) => {
        const words = wordsIn(flat, span.start, span.end);
        const ended = words.some((word, position) => {
          const next = page.words[words[position + 1] ?? -1];
          const here = page.words[word];
          return (
            here !== undefined &&
            next !== undefined &&
            next.line !== here.line &&
            endedWithRoom(page, here.line, next)
          );
        });
        const heldByALine = onALine.some(
          (value) =>
            value.kind === span.kind &&
            value.words.length > 0 &&
            value.words.length < words.length &&
            value.words.every((word) => words.includes(word)),
        );
        const opens = page.lines.findIndex((line) => line[0] === words[0]);
        const before = page.words[page.lines[opens - 1]?.at(-1) ?? -1];
        const first = page.words[words[0] ?? -1];
        const afterAnEndedLine =
          before !== undefined && first !== undefined && endedWithRoom(page, before.line, first);
        return (ended && (heldByALine || reread)) || (reread && afterAnEndedLine)
          ? [span.start + ":" + span.end]
          : [];
      }),
    );
  }

  #knownCompact(
    texts: ReadonlyArray<MappedText>,
    marks: Map<number, Mark>,
    values: ReadonlyArray<KnownValue>,
  ): void {
    // A stand-in is made for a value only where it is found: a mark is not made before then.
    const once = (make: () => Mark): (() => Mark) => {
      let made: Mark | undefined;
      return () => (made ??= make());
    };
    const entries = new Map<string, () => Mark>();
    for (const entry of this.#options.pseudonymizer.vault.entries()) {
      if (entry.sealed) continue;
      for (const surface of entry.surfaces) {
        const compact = compactOf(surface);
        if (longSerial(compact) && !entries.has(compact)) {
          entries.set(
            compact,
            once(() => this.valueMark(entry.kind, entry.value, entry.token)),
          );
        }
      }
    }
    for (const value of values) {
      if (isProfileKind(value.kind) && value.kind !== "TERM") continue;
      const compact = compactOf(value.surface);
      if (longSerial(compact) && !entries.has(compact)) {
        entries.set(
          compact,
          once(() => this.valueMark(value.kind, value.surface)),
        );
      }
    }
    markSerials(texts, entries, marks);
  }

  /** One box for each run of marked words that stand together on a line with the same mark. */
  static boxes(
    policy: RedactionPolicy,
    page: PageWords,
    marks: ReadonlyMap<number, Mark>,
    scaleX: number,
    scaleY: number,
    widen: number,
    /** The picture's marks, to grow each box to the gaps around its text. */
    ink?: Coverage,
  ): ReadonlyArray<Box> {
    const boxes: Array<Box> = [];
    const scaled = (word: Word) =>
      word.quad.map((point) => ({ x: point.x * scaleX, y: point.y * scaleY }));
    for (const line of page.lines) {
      const tallest = Math.max(
        ...line.map((index) => frameOf(scaled(page.words[index] as Word)).height),
      );
      const unmarkedQuads = line
        .filter((index) => !marks.has(index))
        .map((index) => scaled(page.words[index] as Word));
      let run: Array<Word> = [];
      const flush = () => {
        const first = run[0];
        if (first === undefined) return;
        const along = frameOf(scaled(first)).along;
        const project = (quad: ReadonlyArray<Point>) => {
          let low = Infinity;
          let high = -Infinity;
          for (const point of quad) {
            const a = point.x * along.x + point.y * along.y;
            if (a < low) low = a;
            if (a > high) high = a;
          }
          return { low, high };
        };
        const runQuads = run.map((word) => scaled(word));
        let runLow = Infinity;
        let runHigh = -Infinity;
        for (const quad of runQuads) {
          const span = project(quad);
          if (span.low < runLow) runLow = span.low;
          if (span.high > runHigh) runHigh = span.high;
        }
        // On the initial pass (widen === 1), never let padding or gap-growth cross into an
        // adjacent unmarked word on the same line.
        let negNeighbour = -Infinity;
        let posNeighbour = Infinity;
        if (widen <= 1) {
          for (const other of unmarkedQuads) {
            const span = project(other);
            if (span.high <= runLow + 1 && span.high > negNeighbour) negNeighbour = span.high;
            if (span.low >= runHigh - 1 && span.low < posNeighbour) posNeighbour = span.low;
          }
        }
        const points = runQuads.flatMap((quad) => {
          const frame = frameOf(quad);
          // The reader boxes a word by its own letters. Its neighbours on the line may reach
          // higher or lower (a diacritic, a descender), and so may it where the reader cut
          // close, so the box is at least as tall as the line's tallest word.
          const reference = Math.max(frame.height, tallest);
          const wantedAlong = (policy.padAlong * reference + policy.padAlongPixels) * widen;
          const span = project(quad);
          const maxAlong =
            widen <= 1
              ? Math.min(
                  wantedAlong,
                  Math.max(0, span.low - negNeighbour - 1),
                  Math.max(0, posNeighbour - span.high - 1),
                )
              : wantedAlong;
          return expandQuad(
            quad,
            frame,
            maxAlong,
            (reference - frame.height) / 2 +
              (policy.padAcross * reference + policy.padAcrossPixels) * widen,
          );
        });
        const hull = convexHull(points);
        const hullSpan = project(hull);
        const maxGrow = policy.maxGrowth * tallest;
        const forwardLimit =
          widen <= 1 ? Math.min(maxGrow, Math.max(0, posNeighbour - hullSpan.high - 1)) : maxGrow;
        const backwardLimit =
          widen <= 1 ? Math.min(maxGrow, Math.max(0, hullSpan.low - negNeighbour - 1)) : maxGrow;
        const mark = marks.get(first.index) as Mark;
        const grown =
          ink === undefined
            ? hull
            : convexHull(growToGaps(hull, along, ink, forwardLimit, backwardLimit));
        // Grow the finished box, not the seed: a larger seed can skip an ink edge and
        // shrink a box. Leave adjacent words intact, even on rotated lines.
        const margin = policy.wordMargin ?? 0;
        const extend = ({ x, y }: Point, dx: number, dy: number): Point => {
          const start = x * along.x + y * along.y;
          const move = dx * along.x + dy * along.y;
          const allowed = Math.max(
            Math.min(0, negNeighbour - start),
            Math.min(move, Math.max(0, posNeighbour - start)),
          );
          return { x: x + dx + (allowed - move) * along.x, y: y + dy + (allowed - move) * along.y };
        };
        boxes.push({
          mark,
          hull: !margin
            ? grown
            : convexHull(
                grown.flatMap((p) => [
                  p,
                  extend(p, -margin, -margin),
                  extend(p, -margin, margin),
                  extend(p, margin, -margin),
                  extend(p, margin, margin),
                ]),
              ),
          along,
          source: isValue(mark) ? "value" : "unreadable",
        });
        run = [];
      };
      for (const index of line) {
        const mark = marks.get(index);
        const previous = run.at(-1);
        if (mark === undefined) {
          flush();
          continue;
        }
        if (previous !== undefined && !sameMark(marks.get(previous.index), mark)) flush();
        run.push(page.words[index] as Word);
      }
      flush();
    }
    return boxes;
  }
}

/** Where a line of the page stands, by the words on it. */
const lineExtent = (page: PageWords, line: number) => {
  const members = page.words.filter((word) => word.line === line);
  const xs = members.flatMap((word) => word.quad.map((point) => point.x));
  const left = Math.min(...xs);
  const right = Math.max(...xs);
  return {
    left,
    right,
    middle: (left + right) / 2,
    height: Math.max(...members.map((word) => word.frame.height)),
  };
};

/**
 * True when a line stops short: `next`, the first word of the line after it, would have fitted
 * on it. How wide a line may be is read off the lines set like it, those that share its left
 * edge, its right edge or its middle; a line with none beside it is taken to be full.
 */
const endedWithRoom = (page: PageWords, line: number, next: Word): boolean => {
  const own = lineExtent(page, line);
  let widest = own.right - own.left;
  for (const other of new Set(page.words.map((word) => word.line))) {
    const extent = lineExtent(page, other);
    const aligned =
      Math.abs(extent.left - own.left) <= own.height ||
      Math.abs(extent.right - own.right) <= own.height ||
      Math.abs(extent.middle - own.middle) <= own.height;
    if (aligned) widest = Math.max(widest, extent.right - extent.left);
  }
  const xs = next.quad.map((point) => point.x);
  const needed = Math.max(...xs) - Math.min(...xs) + 0.25 * own.height;
  return own.right - own.left + needed <= widest;
};

/** Numbers for the tokens that could not be written out in their box, in order of appearance. */
class Legend {
  readonly #numbers = new Map<string, number>();
  readonly #unlabelled = new Set<string>();
  readonly #written = new Set<string>();
  unreadable = 0;
  redacted = 0;
  codes = 0;
  boxes = 0;

  /** A stand-in that was written out in full on a box. */
  written(token: string): void {
    this.#written.add(token);
  }

  has(token: string): boolean {
    return this.#numbers.has(token);
  }

  numberFor(token: string): number {
    const existing = this.#numbers.get(token);
    if (existing !== undefined) return existing;
    const next = this.#numbers.size + 1;
    this.#numbers.set(token, next);
    return next;
  }

  /** Forgets the newest number, reserved for a box it then did not fit in. */
  drop(token: string): void {
    this.#numbers.delete(token);
  }

  unlabelled(token: string): void {
    this.#unlabelled.add(token);
  }

  text(frames: number): string {
    const lines: Array<string> = [];
    if (this.boxes > 0) {
      lines.push(
        "Image redacted by DoeDesk before it was sent. Each black box hides personal data and " +
          "shows the stand-in for it; a value that wraps onto another line shows the same " +
          "stand-in on each part. Refer to a hidden value by its stand-in, exactly as written.",
      );
    }
    // Every label is also given here as text: letters drawn in dots are sometimes misread.
    if (this.#written.size > 0) {
      lines.push(`Stand-ins written on boxes: ${[...this.#written].join(", ")}.`);
    }
    const numbered = [...this.#numbers].map(([token, number]) => `${number} = ${token}`);
    if (numbered.length > 0) lines.push(`Numbered boxes: ${numbered.join("; ")}.`);
    if (this.#unlabelled.size > 0) {
      lines.push(`Boxes too small to label hide: ${[...this.#unlabelled].join(", ")}.`);
    }
    if (this.redacted > 0) {
      lines.push(
        `Boxes marked ${REDACTED_LABEL}, and plain black boxes, hide personal data that was ` +
          "removed for good. It has no stand-in and cannot be given back.",
      );
    }
    if (this.codes > 0) {
      lines.push(
        "A box over a QR code or barcode hides what the code held: personal data, or a link " +
          "that opens the document.",
      );
    }
    if (this.unreadable > 0) {
      lines.push(
        `Boxes marked ${UNREADABLE_MARK} or ${UNREADABLE_LABEL} hide text or marks DoeDesk ` +
          "could not read reliably. They are hidden as a precaution and have no stand-in.",
      );
    }
    if (frames > 1) lines.push(`Only the first of ${frames} frames or pages was sent.`);
    return lines.length === 0 ? "" : `[${lines.join("\n")}]`;
  }
}

const upright = (along: Point): Point => (along.x < 0 ? { x: -along.x, y: -along.y } : along);

const angleOf = (along: Point): number => Math.abs((Math.atan2(along.y, along.x) * 180) / Math.PI);

const boundsOf = (points: ReadonlyArray<Point>) => ({
  left: Math.min(...points.map((point) => point.x)),
  right: Math.max(...points.map((point) => point.x)),
  top: Math.min(...points.map((point) => point.y)),
  bottom: Math.max(...points.map((point) => point.y)),
});

/** True when two words, each given by its corners, lie over each other. */
const overlapping = (a: ReadonlyArray<Point>, b: ReadonlyArray<Point>): boolean => {
  const left = boundsOf(a);
  const right = boundsOf(b);
  const width = Math.min(left.right, right.right) - Math.max(left.left, right.left);
  const height = Math.min(left.bottom, right.bottom) - Math.max(left.top, right.top);
  if (width <= 0 || height <= 0) return false;
  const smaller = Math.min(
    (left.right - left.left) * (left.bottom - left.top),
    (right.right - right.left) * (right.bottom - right.top),
  );
  return width * height >= 0.2 * Math.max(1, smaller);
};

/** What the vault and the detector say of a page, as one string: equal strings, equal boxes. */
const signatureOf = (marks: ReadonlyMap<number, Mark>): string =>
  [...marks]
    .toSorted(([left], [right]) => left - right)
    .map(([word, mark]) => `${word}:${identityOf(mark)}`)
    .join(",");

const centreOf = (quad: ReadonlyArray<Point>): Point => ({
  x: quad.reduce((sum, point) => sum + point.x, 0) / Math.max(1, quad.length),
  y: quad.reduce((sum, point) => sum + point.y, 0) / Math.max(1, quad.length),
});

/** Removing a word in a box must not move the next column under its label.
 * Break that clause without shifting any of the reader's UTF-16 positions. */
const separateBoxes = (view: MappedText, page: PageWords, painted: Coverage): MappedText => {
  let out = "";
  let cursor = 0;
  for (let i = 1; i < view.spans.length; i++) {
    const before = view.spans[i - 1];
    const here = view.spans[i];
    if (!before || !here || before.end >= here.start) continue;
    const left = page.words[before.word];
    const right = page.words[here.word];
    if (!left || !right || !differentCells(left, right)) continue;
    const a = centreOf(left.quad);
    const b = centreOf(right.quad);
    if (
      left.line !== right.line &&
      Math.abs(a.y - b.y) > Math.min(left.frame.height, right.frame.height)
    )
      continue;
    const steps = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 2);
    for (let step = 1; step < steps; step++) {
      const x = Math.floor(a.x + ((b.x - a.x) * step) / steps);
      const y = Math.floor(a.y + ((b.y - a.y) * step) / steps);
      if (x < 0 || x >= painted.width || painted.data[y * painted.width + x] !== 1) continue;
      out += view.text.slice(cursor, before.end) + ";";
      cursor = before.end + 1;
      break;
    }
  }
  return cursor === 0 ? view : { ...view, text: out + view.text.slice(cursor) };
};

/**
 * Drops the marks of "words" that lie in a decoded code. A reader takes a code's modules for
 * small unsure writing; the code's own box, or its being left open, is what decides there.
 */
const unmarkCodes = (
  page: PageWords,
  marks: Map<number, Mark>,
  codes: ReadonlyArray<ReadonlyArray<Point>>,
): void => {
  if (codes.length === 0) return;
  for (const index of Array.from(marks.keys())) {
    const centre = centreOf((page.words[index] as Word).quad);
    if (codes.some((hull) => insideConvex(hull, centre))) marks.delete(index);
  }
};

const scaledPoints = (
  points: ReadonlyArray<Point>,
  scaleX: number,
  scaleY: number,
): ReadonlyArray<Point> => points.map((point) => ({ x: point.x * scaleX, y: point.y * scaleY }));

/** A box to paint on a picture, its corners given as shares of the picture's width and height. */
export interface PaintRegion {
  readonly polygon: ReadonlyArray<Point>;
  /** What the box says: a stand-in, or `[REDACTED]`. Left out, or too long to fit: plain black. */
  readonly label?: string | undefined;
}

/**
 * Paints solid black boxes on a copy of a picture, each with its label where it fits. For a
 * caller that has decided, region by region, what is hidden: nothing is read and nothing is
 * looked for here.
 */
export const paintRegions = (
  raster: Raster,
  regions: ReadonlyArray<PaintRegion>,
  policy: Pick<RedactionPolicy, "minLabelScale" | "maxLabelScale"> = DEFAULT_REDACTION_POLICY,
): { readonly raster: Raster; readonly coverage: Coverage } => {
  const painted = copyRaster(raster);
  const coverage = makeCoverage(raster.width, raster.height);
  const hulls = regions.map((region) =>
    convexHull(scaledPoints(region.polygon, raster.width, raster.height)),
  );
  for (const hull of hulls) fillConvex(coverage, hull);
  paintCoverage(painted, coverage);
  regions.forEach((region, index) => {
    if (region.label === undefined) return;
    // A page is larger than a picture sent to a model: the label may grow with its box.
    const placement = fitLabel(
      hulls[index] ?? [],
      { x: 1, y: 0 },
      region.label,
      policy.minLabelScale,
      Math.max(policy.maxLabelScale, raster.height / 500),
    );
    if (placement !== undefined) drawLabel(painted, coverage, placement);
  });
  return { raster: painted, coverage };
};

interface Kept {
  readonly page: PageWords;
  /** The picture's text as the reader gave it. */
  readonly text: string | undefined;
  /** Where the page's decoded codes are, in the pixels the reader saw. */
  readonly codes: ReadonlyArray<ReadonlyArray<Point>>;
  /** What the covered codes hold, looked for in the page's words. */
  readonly codeValues: ReadonlyArray<KnownValue>;
  readonly signature: string;
  readonly result: RedactionResult;
}

export const makeImageRedactor = (options: ImageRedactorOptions): ImageRedactor => {
  const policy: RedactionPolicy = { ...DEFAULT_REDACTION_POLICY, ...options.policy };

  const fit = (box: Box, direction: Point, text: string) =>
    fitLabel(box.hull, direction, text, policy.minLabelScale, policy.maxLabelScale);

  const label = (box: Box, legend: Legend): LabelPlacement | undefined => {
    legend.boxes += 1;
    const along = upright(box.along);
    const level = angleOf(along) <= policy.maxLabelAngle;
    const direction = level ? along : { x: 1, y: 0 };
    if (box.source === "code") legend.codes += 1;
    if ("unreadable" in box.mark) {
      legend.unreadable += 1;
      return (
        (level ? fit(box, direction, UNREADABLE_LABEL) : undefined) ??
        fit(box, direction, UNREADABLE_MARK)
      );
    }
    if ("redacted" in box.mark) {
      legend.redacted += 1;
      // Too small for the word, it is a plain black box: the legend says what those are.
      return level ? fit(box, direction, REDACTED_LABEL) : undefined;
    }
    const { token } = box.mark;
    const whole = level ? fit(box, direction, token) : undefined;
    if (whole !== undefined) {
      legend.written(token);
      return whole;
    }
    const known = legend.has(token);
    const numbered = fit(box, direction, String(legend.numberFor(token)));
    if (numbered === undefined) {
      if (!known) legend.drop(token);
      legend.unlabelled(token);
    }
    return numbered;
  };

  const run = async (
    bytes: Buffer,
    work: Redaction,
    /** The picture's first reading, when it was read before: it is not read again. */
    read?: Pick<Kept, "page" | "text">,
  ): Promise<{ readonly kept?: Kept; readonly result: RedactionResult }> => {
    try {
      return await attempt(await decodeImage(bytes), work, read);
    } catch (cause) {
      // Whatever went wrong, the image is not sent. If it was read first, its text is passed on.
      return { result: { kind: "withheld", reason: reasonOf(cause), readText: work.firstText } };
    }
  };

  const attempt = async (
    decoded: { readonly raster: Raster; readonly frames: number },
    work: Redaction,
    read?: Pick<Kept, "page" | "text">,
    precomputedCodes?: ReadonlyArray<DetectedCode>,
  ): Promise<{ readonly kept?: Kept; readonly result: RedactionResult }> => {
    const started = performance.now();
    // The reader refuses very small pictures, so a small one sits on a white canvas throughout.
    const original = padRaster(decoded.raster, policy.minReadEdge, policy.minReadEdge);

    work.firstText ??= read?.text;
    let page: PageWords;
    if (read?.page !== undefined) {
      page = read.page;
    } else {
      // The picture the reader sees: the whole image, enlarged when it is small enough to be, and
      // scaled down only when it is very large.
      const readScale = Math.min(
        policy.maxReadEnlargement,
        policy.maxReadEdge / Math.max(original.width, original.height),
        Math.sqrt(policy.maxReadPixels / (original.width * original.height)),
      );
      const readRaster = await resizeRaster(
        original,
        Math.max(policy.minReadEdge, Math.round(original.width * readScale)),
        Math.max(policy.minReadEdge, Math.round(original.height * readScale)),
      );
      page = await work.read(
        await encodeRaster(readRaster, 8_000_000),
        readRaster.width,
        readRaster.height,
      );
    }

    // The picture the model gets. Positions found in the first are scaled into the second.
    const outScale = Math.min(
      1,
      policy.maxOutputEdge / Math.max(original.width, original.height),
      Math.sqrt(policy.maxOutputPixels / (original.width * original.height)),
    );
    const clean = await resizeRaster(
      original,
      Math.max(policy.minReadEdge, Math.floor(original.width * outScale)),
      Math.max(policy.minReadEdge, Math.floor(original.height * outScale)),
    );
    const scaleX = clean.width / page.width;
    const scaleY = clean.height / page.height;

    // Codes are decoded from the picture as it came: a code scaled down may no longer decode.
    const rawCodes =
      policy.codes === "off"
        ? []
        : precomputedCodes !== undefined && original === decoded.raster
          ? precomputedCodes
          : await detectCodes(original);
    const codes = rawCodes.length === 0 ? [] : await work.searchCodes(rawCodes);
    const toClean = (code: DetectedCode): ReadonlyArray<Point> =>
      convexHull(
        scaledPoints(code.polygon, clean.width / original.width, clean.height / original.height),
      );
    const codeHulls = codes.map(toClean);
    const isCovered = (code: DetectedCode): boolean =>
      policy.codes === "all" || code.inspection.identifying;
    const codeBoxes = codes.flatMap((code, index): ReadonlyArray<Box> =>
      isCovered(code)
        ? [
            {
              mark: work.valueMark(code.inspection.kind, code.text),
              hull: codeHulls[index] ?? [],
              along: { x: 1, y: 0 },
              source: "code",
              code,
            },
          ]
        : [],
    );

    work.codeValues = codes
      .filter(isCovered)
      .map((code) => ({ kind: code.inspection.kind, surface: code.text }));
    const marks = await work.marks(
      page,
      () => true,
      (word) => word.text,
    );
    const codesAsRead = codes.map((code) =>
      convexHull(
        scaledPoints(code.polygon, page.width / original.width, page.height / original.height),
      ),
    );
    unmarkCodes(page, marks, codesAsRead);
    const signature = signatureOf(marks);

    const ink = policy.coverUnreadInk || marks.size > 0 ? inkOf(clean) : undefined;
    let inkBoxes: ReadonlyArray<Box> = [];
    if (policy.coverUnreadInk && ink !== undefined) {
      const accounted = makeCoverage(clean.width, clean.height);
      const everyWord = new Map(
        page.words.map((word) => [word.index, { unreadable: true } as Mark]),
      );
      for (const box of Redaction.boxes(
        { ...policy, wordMargin: 0 },
        page,
        everyWord,
        scaleX,
        scaleY,
        1,
      )) {
        fillConvex(accounted, box.hull);
      }
      // A code that decoded is accounted for: covered by its own box, or known to be harmless.
      for (const hull of codeHulls) fillConvex(accounted, hull);
      inkBoxes = unreadInkRegions(clean, ink, accounted, policy.ink).map((hull): Box => ({
        mark: { unreadable: true },
        hull,
        along: { x: 1, y: 0 },
        source: "ink",
      }));
    }

    /** Boxes found by a re-read, in the picture that is sent. */
    const lateBoxes: Array<Box> = [];
    let widen = 1;
    /** The picture about to be drawn is one already read, with boxes added: it needs no reading. */
    let settled = !policy.verify;
    const skipRender = policy.renderOutput === false && !policy.verify;
    for (let round = 1; ; round += 1) {
      const wordBoxes = Redaction.boxes(policy, page, marks, scaleX, scaleY, widen, ink);
      const boxes = [...wordBoxes, ...codeBoxes, ...inkBoxes, ...lateBoxes];
      let coverage: Coverage;
      let raster: Raster;
      let legend: Legend;
      let image: EncodedImage;
      if (skipRender) {
        coverage = { width: 0, height: 0, data: new Uint8Array(0) };
        raster = clean;
        legend = new Legend();
        image = { bytes: Buffer.alloc(0), mediaType: "image/png" };
      } else {
        coverage = makeCoverage(clean.width, clean.height);
        for (const box of boxes) fillConvex(coverage, box.hull);
        raster = copyRaster(clean);
        paintCoverage(raster, coverage);
        legend = new Legend();
        for (const box of boxes) {
          const placement = label(box, legend);
          if (placement !== undefined) drawLabel(raster, coverage, placement);
        }
        image = await encodeRaster(raster, policy.maxPngBytes);
      }

      // Read exactly what would be sent. Nothing that should be hidden may be legible in it.
      let found = new Map<number, Mark>();
      let check: PageWords | undefined;
      let fresh = 0;
      if (!settled) {
        const reread = await work.read(image, raster.width, raster.height);
        check = reread;
        const shares = new Map<number, number>();
        const shareOf = (word: Word) => {
          let share = shares.get(word.index);
          if (share === undefined) {
            share = coveredShare(coverage, convexHull(word.quad));
            shares.set(word.index, share);
          }
          return share;
        };
        // A word that lies in a box is one of our labels. A word partly in a box is a label run
        // together with something beside it: the label is taken off and the rest is judged.
        const withoutLabels = (text: string): string =>
          text
            .replace(placeholderPattern(), " ")
            .replaceAll(UNREADABLE_LABEL, " ")
            .replace(/[[\]_?]/g, " ")
            .trim();
        const textOf = (word: Word): string =>
          shareOf(word) > 0.1 ? withoutLabels(word.text) : word.text;
        const visible = (word: Word): boolean =>
          shareOf(word) < 0.9 && /[\p{L}\p{N}]/u.test(textOf(word));
        found = await work.marks(reread, visible, textOf, coverage);
        unmarkCodes(reread, found, codeHulls);
        // Words the first reading read with confidence and the detector passed were judged then.
        // Beside a box and at the sent size they come back unsure or misspelt: that is not
        // news, and is dropped. A value the detector now finds in one of them is a second
        // opinion: it is covered, but it shows nothing the first reading did not account for.
        const judged = makeCoverage(clean.width, clean.height);
        for (const earlier of page.words) {
          if (marks.has(earlier.index)) continue;
          const quad = earlier.quad.map((point) => ({ x: point.x * scaleX, y: point.y * scaleY }));
          fillConvex(judged, convexHull(expandQuad(quad, frameOf(quad), 2, 2)));
        }
        for (const [index, mark] of Array.from(found)) {
          const word = reread.words[index] as Word;
          if (shareOutsideBoxes(convexHull(word.quad), coverage, judged) < JUDGED_SHARE) {
            fresh += 1;
          } else if ("unreadable" in mark) {
            found.delete(index);
          }
        }
        options.onRound?.({
          round,
          image,
          found: [...found].map(([index, mark]) => {
            const word = reread.words[index] as Word;
            return {
              text: word.text,
              confidence: word.confidence,
              covered: shareOf(word),
              mark: "unreadable" in mark ? "unreadable" : shownAs(mark),
            };
          }),
        });
      }

      if (found.size === 0) {
        const emitted = new Set<Mark>();
        const maskedText = options.pseudonymizer.vault.maskKnown(
          pageLines(page, (line) => {
            const parts: Array<string> = [];
            let previous: Mark | undefined;
            for (const word of line) {
              const mark = marks.get(word.index);
              if (mark === undefined) parts.push(word.text);
              // One span may cross lines or straddle an IBAN label. Separate mentions
              // can have the same token, but each has its own mark.
              else if (!sameMark(previous, mark) && !emitted.has(mark)) {
                parts.push(shownAs(mark));
                if ("token" in mark) emitted.add(mark);
              }
              previous = mark;
            }
            return parts.join(" ");
          }),
        );
        let covered = 0;
        for (const value of coverage.data) covered += value;
        const tokens = new Set(
          boxes.flatMap((box) => ("token" in box.mark ? [box.mark.token] : [])),
        );
        const result: RedactionResult = {
          kind: "redacted",
          image,
          width: raster.width,
          height: raster.height,
          legend: legend.text(decoded.frames),
          maskedText,
          ...(policy.renderOutput === false
            ? {
                reviewWith: reviewWords(
                  page,
                  new Set(marks.keys()),
                  codesAsRead,
                  raster.width,
                  raster.height,
                  policy,
                ),
              }
            : {}),
          ...(policy.renderOutput === false && work.contained.length > 0
            ? { contained: work.contained }
            : {}),
          coverage,
          regions: [
            ...boxes.map((box): RedactedRegion => ({
              source: box.source,
              polygon: box.hull,
              kind: isValue(box.mark) ? box.mark.kind : "OTHER",
              covered: true,
              ...("token" in box.mark ? { token: box.mark.token } : {}),
              ...(isValue(box.mark) ? { surface: box.mark.surface } : {}),
              ...(box.code === undefined
                ? {}
                : { code: { format: box.code.format, inspection: box.code.inspection } }),
            })),
            ...codes.flatMap((code, index): ReadonlyArray<RedactedRegion> =>
              isCovered(code)
                ? []
                : [
                    {
                      source: "code",
                      polygon: codeHulls[index] ?? [],
                      kind: code.inspection.kind,
                      covered: false,
                      surface: code.text,
                      code: { format: code.format, inspection: code.inspection },
                    },
                  ],
            ),
          ],
          stats: {
            words: page.words.length,
            valueBoxes: boxes.filter((box) => box.source === "value").length,
            unreadableBoxes: boxes.filter((box) => box.source === "unreadable").length,
            unreadInkBoxes: inkBoxes.length,
            codeBoxes: codeBoxes.length,
            tokens: tokens.size,
            rounds: round,
            reads: work.reads,
            coveredShare: covered / Math.max(1, coverage.data.length),
            milliseconds: Math.round(performance.now() - started),
          },
        };
        return {
          kept: {
            page,
            text: work.firstText,
            codes: codesAsRead,
            codeValues: work.codeValues,
            signature,
            result,
          },
          result,
        };
      }
      if (fresh > 0 && round >= policy.maxRounds) {
        return {
          result: {
            kind: "withheld",
            reason:
              "After redaction, personal data could still be read in the image, so it was not sent.",
            readText: work.firstText,
          },
        };
      }
      // Cover what the re-read found where it found it, and mark the first reading's words that
      // lie there so the text says the same as the picture.
      const reread = check as PageWords;
      for (const [index, mark] of found) {
        const late = reread.words[index] as Word;
        for (const word of page.words) {
          const quad = word.quad.map((point) => ({ x: point.x * scaleX, y: point.y * scaleY }));
          if (!marks.has(word.index) && overlapping(quad, late.quad)) marks.set(word.index, mark);
        }
      }
      lateBoxes.push(...Redaction.boxes(policy, reread, found, 1, 1, fresh > 0 ? 1.6 : 1, ink));
      if (fresh > 0) {
        // Something showed that the first reading did not account for: a value cut too close
        // or missed. Every box is widened and the result is read again.
        widen = 1.6;
      } else {
        // Only second opinions: the next picture is this one, already read, with boxes added.
        // Black added to a picture cannot make anything in it legible, so it is not read again.
        settled = true;
      }
    }
  };

  // The same picture is in every turn of a conversation. Its result is kept, with the words the
  // reader found in it, and returned for as long as the detector and the vault mark the same
  // words: each turn then sends the same bytes, and nothing is read or drawn again.
  const kept = new Map<string, Kept>();
  const pending = new Map<string, Promise<RedactionResult>>();
  const MAX_KEPT = 100;

  return {
    redact: async (bytes, neverMask = [], mode = "mask", known = []) => {
      const key = `${NodeCrypto.createHash("sha256").update(bytes).digest("base64")}:${mode}:${neverMask.join("\u0000")}`;
      // Identical page pixels in different documents may have different names to cover.
      // The saved reading can be shared, but an unfinished marking cannot.
      const task =
        known.length === 0
          ? key
          : key +
            ":" +
            NodeCrypto.createHash("sha256")
              .update(JSON.stringify(known.map(({ surface, kind }) => [kind, surface])))
              .digest("hex");
      const running = pending.get(task);
      if (running !== undefined) return running;
      const promise = (async (): Promise<RedactionResult> => {
        try {
          const before = kept.get(key);
          const work = new Redaction(options, policy, neverMask, mode, known);
          if (before !== undefined) {
            // A value learned since the last turn may be in this picture, unrecognised then.
            work.codeValues = before.codeValues;
            const marks = await work.marks(
              before.page,
              () => true,
              (word) => word.text,
            );
            unmarkCodes(before.page, marks, before.codes);
            if (signatureOf(marks) === before.signature) return before.result;
          }
          const fresh = await run(bytes, work, before);
          // A picture that was withheld is tried again next time: the cause may have passed.
          kept.delete(key);
          if (fresh.kept !== undefined) kept.set(key, fresh.kept);
          while (kept.size > MAX_KEPT) {
            const oldest = kept.keys().next().value;
            if (oldest === undefined) break;
            kept.delete(oldest);
          }
          options.onResult?.(bytes, fresh.result);
          return fresh.result;
        } catch (cause) {
          const result: RedactionResult = { kind: "withheld", reason: reasonOf(cause) };
          options.onResult?.(bytes, result);
          return result;
        }
      })();
      pending.set(task, promise);
      try {
        return await promise;
      } finally {
        pending.delete(task);
      }
    },
    redactPrepared: async (
      raster,
      read,
      neverMask = [],
      mode = "mask",
      known = [],
      precomputedCodes,
    ) => {
      const work = new Redaction(options, policy, neverMask, mode, known);
      // A small page is set on the reader's canvas, white added right and below: the words
      // stand where they were, on a page as large as the canvas.
      const padded = padRaster(raster, policy.minReadEdge, policy.minReadEdge);
      const page =
        padded === raster
          ? read.page
          : { ...read.page, width: padded.width, height: padded.height };
      try {
        return (await attempt({ raster, frames: 1 }, work, { ...read, page }, precomputedCodes))
          .result;
      } catch (cause) {
        return { kind: "withheld", reason: reasonOf(cause), readText: work.firstText };
      }
    },
  };
};
