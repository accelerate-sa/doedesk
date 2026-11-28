/**
 * How a Word or PowerPoint file looks, for showing it to a person as pages and slides. Every
 * stretch of text is named by where it stands in its part's text as `readTextPart` reads it, the
 * same count an item's target uses, so a mark is drawn on exactly the characters a copy
 * replaces. Lengths are in points.
 */

export interface OfficeTextStyle {
  readonly font?: string;
  readonly size?: number;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly underline?: boolean;
  readonly strike?: boolean;
  /** `#rrggbb`, or `#rrggbbaa`. */
  readonly color?: string;
  readonly highlight?: string;
  readonly position?: "super" | "sub";
  readonly caps?: boolean;
}

export type OfficePictureLabel = "chart" | "diagram" | "object";

/** A stretch of a part's text: where it starts and where it ends. */
export type OfficeTextRef = readonly [start: number, end: number];

/**
 * A chart, from the values the file keeps of the cells it was drawn from. Every word on it is a
 * stretch of the chart part's text, so it is marked on the chart as it is anywhere else.
 */
export interface OfficeChart {
  /** The chart's part: what its stretches count into. */
  readonly part: string;
  /** The chart's kind as the file names it: `barChart`, `scatterChart`. */
  readonly name: string;
  /** How it is drawn: on axes, as a circle, or (`other`) as a box that says what it is. */
  readonly kind: "bar" | "pie" | "other";
  /** Bars that run across the page. */
  readonly horizontal?: boolean;
  readonly stacked?: "stacked" | "percent";
  /** A doughnut's hole, as a share of its radius. */
  readonly hole?: number;
  /** Categories run from the far edge: a chart of a right-to-left document. */
  readonly reversed?: boolean;
  readonly title: ReadonlyArray<OfficeTextRef>;
  readonly categoryTitle: ReadonlyArray<OfficeTextRef>;
  readonly valueTitle: ReadonlyArray<OfficeTextRef>;
  readonly legend?: "top" | "bottom" | "left" | "right";
  readonly categories: ReadonlyArray<OfficeTextRef | null>;
  readonly series: ReadonlyArray<{
    readonly name: OfficeTextRef | null;
    /** Drawn as a line over the bars, or as one of the lines of a line chart. */
    readonly line?: boolean;
    readonly color: string;
    /** A colour for each point: every slice of a pie, a bar the file colours on its own. */
    readonly colors?: ReadonlyArray<string>;
    readonly values: ReadonlyArray<number | null>;
    /** Each value as the file writes it, where the chart shows its values. */
    readonly labels?: ReadonlyArray<OfficeTextRef | null>;
  }>;
}

export type OfficeInline =
  | {
      readonly type: "text";
      readonly start: number;
      readonly end: number;
      readonly style: number;
      /**
       * Text the file holds and its program does not show: a field's code, a second copy kept
       * for older programs, hidden text. It is drawn only where something in it is marked.
       */
      readonly quiet?: "code" | "copy" | "hidden";
      /** Deleted with changes tracked: still in the file. */
      readonly deleted?: boolean;
    }
  /** Text that is not in this part: a list's number, what a slide takes from its layout. */
  | { readonly type: "static"; readonly text: string; readonly style: number }
  | { readonly type: "break" }
  | { readonly type: "tab" }
  | {
      readonly type: "picture";
      /** The embedded picture's part. Null for one that is drawn as a labelled box. */
      readonly media: string | null;
      readonly width: number;
      readonly height: number;
      readonly label?: OfficePictureLabel;
    }
  | {
      readonly type: "chart";
      readonly width: number;
      readonly height: number;
      readonly chart: OfficeChart;
    };

export interface OfficeBorder {
  readonly width: number;
  readonly color: string;
  readonly style?: "dashed" | "dotted" | "double";
}

/** The edges of a box. `start` is the left edge of left-to-right content. */
export interface OfficeEdges {
  readonly top?: OfficeBorder;
  readonly bottom?: OfficeBorder;
  readonly start?: OfficeBorder;
  readonly end?: OfficeBorder;
}

export type OfficeAlign = "start" | "center" | "end" | "justify" | "left" | "right";

export interface OfficeParagraph {
  readonly type: "paragraph";
  readonly align?: OfficeAlign;
  readonly rtl?: boolean;
  readonly indent?: { readonly start: number; readonly end: number; readonly first: number };
  readonly before?: number;
  readonly after?: number;
  /** Line height as a multiple of the text's size. */
  readonly line?: number;
  /** Line height in points, where the file fixes it. */
  readonly lineExact?: number;
  readonly marker?: { readonly text: string; readonly style: number };
  readonly fill?: string;
  readonly borders?: OfficeEdges;
  /** Tabs push what follows to the middle and the far edge: a letterhead's "name ... page". */
  readonly spread?: boolean;
  /** The style an empty paragraph is as tall as. */
  readonly style: number;
  readonly inlines: ReadonlyArray<OfficeInline>;
}

export interface OfficeCell {
  readonly span?: number;
  readonly rowSpan?: number;
  readonly fill?: string;
  readonly borders?: OfficeEdges;
  readonly valign?: "middle" | "bottom";
  /** Top, end, bottom, start. */
  readonly padding?: readonly [number, number, number, number];
  readonly blocks: ReadonlyArray<OfficeBlock>;
}

export interface OfficeTable {
  readonly type: "table";
  readonly rtl?: boolean;
  readonly align?: "center" | "end";
  readonly indent?: number;
  readonly columns: ReadonlyArray<number>;
  readonly rows: ReadonlyArray<{
    readonly height?: number;
    readonly cells: ReadonlyArray<OfficeCell>;
  }>;
}

/** A text box: text in a frame of its own, set in the flow where it is anchored. */
export interface OfficeBox {
  readonly type: "box";
  /** The part its text counts into, where that is not the part it is drawn in: a diagram's. */
  readonly part?: string;
  readonly width?: number;
  readonly fill?: string;
  readonly border?: OfficeBorder;
  readonly blocks: ReadonlyArray<OfficeBlock>;
}

export type OfficeBlock = OfficeParagraph | OfficeTable | OfficeBox;

/** Text of another part set on a page: a footnote, an endnote, a comment. */
export interface OfficeNote {
  readonly part: string;
  readonly kind: "footnote" | "endnote" | "comment";
  readonly mark: string;
  readonly blocks: ReadonlyArray<OfficeBlock>;
}

export interface OfficePage {
  readonly index: number;
  readonly part: string;
  readonly width: number;
  readonly height: number;
  readonly margin: {
    readonly top: number;
    readonly end: number;
    readonly bottom: number;
    readonly start: number;
    readonly header: number;
    readonly footer: number;
  };
  /** The parts drawn at the page's head and foot. Their blocks are asked for by name. */
  readonly header: string | null;
  readonly footer: string | null;
  readonly blocks: ReadonlyArray<OfficeBlock>;
  readonly notes: ReadonlyArray<OfficeNote>;
}

export type OfficeFill =
  | { readonly type: "solid"; readonly color: string }
  | {
      readonly type: "gradient";
      /** Degrees clockwise from left-to-right. */
      readonly angle: number;
      readonly stops: ReadonlyArray<{ readonly at: number; readonly color: string }>;
    }
  | { readonly type: "picture"; readonly media: string };

export interface OfficeShape {
  /** The part its text counts into, where that is not the slide's: its master, a diagram. */
  readonly part?: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly rotation?: number;
  readonly flipH?: boolean;
  readonly flipV?: boolean;
  readonly geometry?: "ellipse" | "roundRect" | "line" | "triangle" | "diamond";
  readonly fill?: OfficeFill;
  readonly line?: OfficeBorder;
  readonly text?: {
    readonly anchor: "top" | "middle" | "bottom";
    /** Start, top, end, bottom. */
    readonly insets: readonly [number, number, number, number];
    readonly wrap: boolean;
    readonly blocks: ReadonlyArray<OfficeParagraph>;
  };
  readonly picture?: {
    readonly media: string | null;
    readonly label?: OfficePictureLabel;
  };
  readonly table?: OfficeTable;
  readonly chart?: OfficeChart;
}

export interface OfficeSlide {
  readonly part: string;
  readonly background: OfficeFill | null;
  readonly shapes: ReadonlyArray<OfficeShape>;
  /** Text of the slide's part that no shape draws. It is shown under the slide where marked. */
  readonly unseen: ReadonlyArray<OfficeParagraph>;
  /**
   * The other parts the slide is drawn from: its layout and master, its charts and diagrams.
   * What is marked in one of them and drawn nowhere is shown under the slide.
   */
  readonly drawnFrom: ReadonlyArray<string>;
  readonly notes: {
    readonly part: string;
    readonly blocks: ReadonlyArray<OfficeParagraph>;
  } | null;
}

/** Where a stretch of a part's text is shown: what brings an item's page or slide up. */
export interface OfficePlace {
  readonly part: string;
  readonly start: number;
  readonly end: number;
}

/** A file's shape before any of it is drawn: how many pages or slides, and how large. */
export type OfficeOutline = (
  | {
      readonly type: "pages";
      readonly pages: ReadonlyArray<{
        readonly width: number;
        readonly height: number;
        readonly places: ReadonlyArray<OfficePlace>;
      }>;
    }
  | {
      readonly type: "slides";
      readonly width: number;
      readonly height: number;
      /** In the order they are shown. */
      readonly slides: ReadonlyArray<{ readonly part: string; readonly notes: string | null }>;
    }
) & {
  /** Parts with text that no page or slide shows. They are listed after the last one. */
  readonly loose: ReadonlyArray<string>;
};

export type OfficeLayoutContent =
  | { readonly type: "pages"; readonly pages: ReadonlyArray<OfficePage> }
  | {
      readonly type: "blocks";
      readonly part: string;
      readonly blocks: ReadonlyArray<OfficeBlock>;
    }
  | { readonly type: "slide"; readonly slide: OfficeSlide };

export interface OfficeLayoutPiece {
  /** The styles `style` numbers name, in this piece. */
  readonly styles: ReadonlyArray<OfficeTextStyle>;
  readonly content: OfficeLayoutContent;
}

export type OfficeLayoutWant =
  | { readonly type: "pages"; readonly from: number; readonly count: number }
  | { readonly type: "part"; readonly part: string };

/** An open file's layout: its outline at once, its pages and slides as they are asked for. */
export interface OfficeLayout {
  readonly outline: OfficeOutline;
  /** The slide that shows a part that is not a slide: a master, a chart. Counted from 0. */
  readonly shownOn: ReadonlyMap<string, number>;
  readonly piece: (want: OfficeLayoutWant) => Promise<OfficeLayoutPiece | undefined>;
}

/**
 * A part's text as plain lines, each stretch where a mark can stand on it: for text whose own
 * layout is not read. `skip` leaves out the stretches that start where it says.
 */
export const plainLines = (
  part: {
    readonly text: string;
    readonly textAt: ReadonlyMap<number, { readonly at: number; readonly length: number }>;
  },
  style: number,
  options: { readonly quiet?: "copy"; readonly skip?: ReadonlySet<number> | undefined } = {},
): Array<OfficeParagraph> => {
  const lines: Array<OfficeParagraph> = [];
  let end = 0;
  for (const place of [...part.textAt.values()].toSorted((left, right) => left.at - right.at)) {
    if (place.length === 0 || options.skip?.has(place.at) === true) continue;
    const inline: OfficeInline = {
      type: "text",
      start: place.at,
      end: place.at + place.length,
      style,
      ...(options.quiet === undefined ? {} : { quiet: options.quiet }),
    };
    const last = lines.at(-1);
    if (last !== undefined && !part.text.slice(end, place.at).includes("\n")) {
      (last.inlines as Array<OfficeInline>).push(inline);
    } else lines.push({ type: "paragraph", style, inlines: [inline] });
    end = place.at + place.length;
  }
  return lines;
};

/** Text styles told apart by what they say, so a piece names each one once. */
export class StyleTable {
  readonly #index = new Map<string, number>();
  readonly list: Array<OfficeTextStyle> = [];

  of(style: OfficeTextStyle): number {
    const key = JSON.stringify(style);
    const known = this.#index.get(key);
    if (known !== undefined) return known;
    this.list.push(style);
    this.#index.set(key, this.list.length - 1);
    return this.list.length - 1;
  }
}

const HEX = /^[0-9a-fA-F]{6}$/u;

/** A colour as the file writes it (`1F4E79`) as one a page can use, or nothing. */
export const hexColor = (value: string | undefined): string | undefined =>
  value !== undefined && HEX.test(value) ? `#${value.toLowerCase()}` : undefined;

const channels = (color: string): readonly [number, number, number] => [
  Number.parseInt(color.slice(1, 3), 16),
  Number.parseInt(color.slice(3, 5), 16),
  Number.parseInt(color.slice(5, 7), 16),
];

const hexOf = (values: ReadonlyArray<number>): string =>
  `#${values
    .map((value) =>
      Math.max(0, Math.min(255, Math.round(value)))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;

/** A colour moved toward white (`amount` above 0) or black (below), by a share of the way. */
export const shadeColor = (color: string, amount: number): string => {
  const toward = amount >= 0 ? 255 : 0;
  const share = Math.min(1, Math.abs(amount));
  return hexOf(channels(color).map((value) => value + (toward - value) * share));
};

/** A colour with its lightness scaled and shifted, as a theme's `lumMod` and `lumOff` do. */
export const lightenColor = (color: string, scale: number, shift: number): string => {
  const [red, green, blue] = channels(color).map((value) => value / 255) as [
    number,
    number,
    number,
  ];
  const most = Math.max(red, green, blue);
  const least = Math.min(red, green, blue);
  const lightness = (most + least) / 2;
  const spread = most - least;
  const saturation = spread === 0 ? 0 : spread / (1 - Math.abs(2 * lightness - 1));
  const hue =
    spread === 0
      ? 0
      : most === red
        ? ((green - blue) / spread) % 6
        : most === green
          ? (blue - red) / spread + 2
          : (red - green) / spread + 4;
  const next = Math.max(0, Math.min(1, lightness * scale + shift));
  const chroma = (1 - Math.abs(2 * next - 1)) * saturation;
  const second = chroma * (1 - Math.abs((hue % 2) - 1));
  const base = next - chroma / 2;
  const sector = ((Math.floor(hue) % 6) + 6) % 6;
  const [r, g, b] = (
    [
      [chroma, second, 0],
      [second, chroma, 0],
      [0, chroma, second],
      [0, second, chroma],
      [second, 0, chroma],
      [chroma, 0, second],
    ] as const
  )[sector] as readonly [number, number, number];
  return hexOf([(r + base) * 255, (g + base) * 255, (b + base) * 255]);
};

export const withAlpha = (color: string, alpha: number): string =>
  alpha >= 1
    ? color
    : `${color.slice(0, 7)}${Math.round(Math.max(0, alpha) * 255)
        .toString(16)
        .padStart(2, "0")}`;

const RTL_LETTERS = /[֐-ࣿיִ-﷿ﹰ-﻿]/u;

/** True for text in a script written right to left: it takes a file's complex-script font. */
export const hasRtlLetters = (text: string): boolean => RTL_LETTERS.test(text);

/** A number in the letters or numerals a list counts with. */
export const formatCount = (count: number, format: string): string => {
  const letters = (alphabet: string): string => {
    const size = alphabet.length;
    const letter = alphabet[(count - 1) % size] ?? "";
    return letter.repeat(Math.floor((count - 1) / size) + 1);
  };
  switch (format) {
    case "lowerLetter":
    case "alphaLcPeriod":
    case "alphaLcParenR":
    case "alphaLcParenBoth":
      return letters("abcdefghijklmnopqrstuvwxyz");
    case "upperLetter":
    case "alphaUcPeriod":
    case "alphaUcParenR":
    case "alphaUcParenBoth":
      return letters("ABCDEFGHIJKLMNOPQRSTUVWXYZ");
    case "lowerRoman":
    case "romanLcPeriod":
    case "romanLcParenR":
    case "romanLcParenBoth":
      return roman(count).toLowerCase();
    case "upperRoman":
    case "romanUcPeriod":
    case "romanUcParenR":
    case "romanUcParenBoth":
      return roman(count);
    case "arabicAbjad":
    case "arabicAlpha":
      return letters("أبجدهوزحطيكلمنسعفصقرشتثخذضظغ");
    case "hindiNumbers":
    case "arabicDbPeriod":
      return String(count).replace(/\d/gu, (digit) => "٠١٢٣٤٥٦٧٨٩"[Number(digit)] ?? digit);
    case "decimalZero":
      return String(count).padStart(2, "0");
    case "none":
      return "";
    default:
      return String(count);
  }
};

const roman = (count: number): string => {
  const steps: ReadonlyArray<readonly [number, string]> = [
    [1000, "M"],
    [900, "CM"],
    [500, "D"],
    [400, "CD"],
    [100, "C"],
    [90, "XC"],
    [50, "L"],
    [40, "XL"],
    [10, "X"],
    [9, "IX"],
    [5, "V"],
    [4, "IV"],
    [1, "I"],
  ];
  let left = Math.max(1, Math.min(3999, count));
  let written = "";
  for (const [value, letters] of steps) {
    while (left >= value) {
      written += letters;
      left -= value;
    }
  }
  return written;
};

/** A bullet stored as a symbol font's private character, as the mark it draws. */
export const bulletGlyph = (text: string, font: string | undefined): string => {
  const symbol = font !== undefined && /symbol|wingdings|webdings/iu.test(font);
  const code = text.codePointAt(0) ?? 0;
  if (!symbol && (code < 0xf000 || code > 0xf0ff)) return text;
  const low = code & 0xff;
  if (low === 0xa7) return "▪";
  if (low === 0x6f) return "o";
  if (low === 0xd8) return "➢";
  if (low === 0xfc) return "✓";
  if (low === 0x76) return "❖";
  return "•";
};

/** The same object without the keys that hold nothing, so a piece says only what it has to. */
export type Compact<Value> = {
  [Key in keyof Value as undefined extends Value[Key] ? never : Key]: Value[Key];
} & {
  [Key in keyof Value as undefined extends Value[Key] ? Key : never]?: Exclude<
    Value[Key],
    undefined
  >;
};

export const compact = <Value extends object>(value: Value): Compact<Value> =>
  Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  ) as Compact<Value>;
