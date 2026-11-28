import type {
  DeidentifyOfficeBorder,
  DeidentifyOfficeEdges,
  DeidentifyOfficeFill,
  DeidentifyOfficeOutline,
  DeidentifyOfficeTextStyle,
} from "@t3tools/contracts";
import type { CSSProperties } from "react";

/**
 * How a file's own measures become a page's. Every length is written as a multiple of `--u`,
 * the CSS pixels one point takes on this page, so a page or slide drawn smaller keeps every
 * proportion: text, margins and tables shrink together and nothing reflows.
 */

/** A length in points, at the page's scale. */
export const u = (points: number): string => `calc(var(--u) * ${Math.round(points * 100) / 100})`;

/** CSS pixels to a point where a page is shown at its real size. */
export const FULL_SCALE = 96 / 72;

const SERIF =
  /times|georgia|garamond|cambria|palatino|book antiqua|bookman|century|constantia|didot|baskerville|minion|serif|traditional arabic|amiri|naskh|simplified arabic|sakkal|scheherazade/iu;
const MONO = /courier|consolas|mono|menlo|lucida console|fixedsys/iu;

/**
 * The font a file names, then a font of the same class. Nothing is downloaded: where the file's
 * font is not on this computer, the page is set in the computer's own serif, sans or mono.
 */
export const fontFamilyOf = (name: string | undefined): string | undefined => {
  if (name === undefined) return undefined;
  const safe = name.replace(/["'\\;{}<>]/gu, "").trim();
  if (safe === "") return undefined;
  const fallback = MONO.test(safe)
    ? "ui-monospace, monospace"
    : SERIF.test(safe) && !/sans/iu.test(safe)
      ? 'Georgia, "Times New Roman", serif'
      : 'system-ui, "Helvetica Neue", Arial, sans-serif';
  return `"${safe}", ${fallback}`;
};

const COLOR = /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/u;

/** A colour from the file, if it is one: nothing else is ever put into a style. */
export const colorOf = (value: string | undefined): string | undefined =>
  value !== undefined && COLOR.test(value) ? value : undefined;

export const textStyleCss = (style: DeidentifyOfficeTextStyle | undefined): CSSProperties => {
  if (style === undefined) return {};
  const lines = [
    style.underline === true ? "underline" : "",
    style.strike === true ? "line-through" : "",
  ]
    .filter((line) => line !== "")
    .join(" ");
  return {
    fontFamily: fontFamilyOf(style.font),
    fontSize:
      style.size === undefined
        ? undefined
        : u(style.position === undefined ? style.size : style.size * 0.66),
    fontWeight: style.bold === true ? 700 : undefined,
    fontStyle: style.italic === true ? "italic" : undefined,
    textDecorationLine: lines === "" ? undefined : lines,
    color: colorOf(style.color),
    backgroundColor: colorOf(style.highlight),
    verticalAlign: style.position,
    textTransform: style.caps === true ? "uppercase" : undefined,
  };
};

export const borderCss = (border: DeidentifyOfficeBorder | undefined): string | undefined =>
  border === undefined
    ? undefined
    : `${u(Math.max(border.width, 0.5))} ${border.style ?? "solid"} ${colorOf(border.color) ?? "#000000"}`;

export const edgesCss = (edges: DeidentifyOfficeEdges | undefined): CSSProperties =>
  edges === undefined
    ? {}
    : {
        borderTop: borderCss(edges.top),
        borderBottom: borderCss(edges.bottom),
        borderInlineStart: borderCss(edges.start),
        borderInlineEnd: borderCss(edges.end),
      };

/** A shape's or a slide's fill. A picture fill is given the address its picture was fetched to. */
export const fillCss = (
  fill: DeidentifyOfficeFill | null | undefined,
  picture: string | null = null,
): CSSProperties => {
  if (fill === null || fill === undefined) return {};
  if (fill.type === "solid") return { backgroundColor: colorOf(fill.color) };
  if (fill.type === "gradient") {
    const stops = fill.stops.flatMap((stop) => {
      const color = colorOf(stop.color);
      return color === undefined ? [] : [`${color} ${Math.round(stop.at * 100)}%`];
    });
    return stops.length < 2
      ? {}
      : {
          backgroundImage: `linear-gradient(${Math.round(fill.angle + 90)}deg, ${stops.join(", ")})`,
        };
  }
  return picture === null
    ? { backgroundColor: "#e5e5e5" }
    : {
        backgroundImage: `url("${picture}")`,
        backgroundSize: "cover",
        backgroundPosition: "center",
      };
};

/** The page that shows a stretch of a part's text, or the slide. Undefined when none does. */
export const placeOfText = (
  outline: DeidentifyOfficeOutline,
  part: string,
  start: number,
): number | undefined => {
  if (outline.type === "slides") {
    const index = outline.slides.findIndex((slide) => slide.part === part || slide.notes === part);
    return index === -1 ? undefined : index;
  }
  const index = outline.pages.findIndex((page) =>
    page.places.some((place) => place.part === part && start >= place.start && start < place.end),
  );
  return index === -1 ? undefined : index;
};

/** How many pages are asked for at once: a screen or two of a long document. */
export const PAGES_AT_ONCE = 4;

/** Round numbers that span the values: where an axis is ruled. */
export const ticksFor = (low: number, high: number): ReadonlyArray<number> => {
  const from = Math.min(0, low);
  // A chart of nothing but zeros is still ruled: from nought to one.
  const to = Math.max(0, high) === from ? from + 1 : Math.max(0, high);
  const rough = (to - from) / 5;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = ([1, 2, 2.5, 5, 10].find((each) => each * power >= rough) ?? 10) * power;
  const first = Math.floor(from / step);
  const ticks: Array<number> = [];
  for (let count = first; count * step < to + step * 0.999; count += 1) {
    ticks.push(Number((count * step).toPrecision(12)));
  }
  return ticks;
};
