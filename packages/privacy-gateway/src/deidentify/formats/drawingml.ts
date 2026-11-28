import {
  hexColor,
  lightenColor,
  type OfficeBorder,
  type OfficeFill,
  shadeColor,
  withAlpha,
} from "./officeLayout.ts";
import {
  attr,
  child,
  findFirst,
  numberAttr,
  parseXml,
  type Relation,
  type XmlNode,
} from "./xmlTree.ts";

/** What Word and PowerPoint share of DrawingML: a theme's colours and fonts, fills and lines. */

/** English Metric Units as points, to a hundredth: 12,700 of them make a point. */
export const pointsOf = (emu: number): number => Math.round(emu / 127) / 100;

export interface Theme {
  /** By scheme name: `dk1`, `lt1`, `accent1`, `hlink`. */
  readonly colors: ReadonlyMap<string, string>;
  readonly fonts: {
    readonly major?: string;
    readonly minor?: string;
    readonly majorComplex?: string;
    readonly minorComplex?: string;
  };
}

export const EMPTY_THEME: Theme = { colors: new Map(), fonts: {} };

const fontsOf = (node: XmlNode | undefined): { latin?: string; complex?: string } => {
  const latin = attr(child(node, "a:latin"), "typeface");
  const complex =
    attr(child(node, "a:cs"), "typeface") ||
    attr(
      node?.children.find((font) => font.tag === "a:font" && attr(font, "script") === "Arab"),
      "typeface",
    );
  return {
    ...(latin === undefined || latin === "" ? {} : { latin }),
    ...(complex === undefined || complex === "" ? {} : { complex }),
  };
};

export const readTheme = (xml: string | undefined): Theme => {
  if (xml === undefined) return EMPTY_THEME;
  const root = parseXml(xml);
  const colors = new Map<string, string>();
  for (const entry of findFirst(root, "a:clrScheme")?.children ?? []) {
    const color =
      hexColor(attr(child(entry, "a:srgbClr"), "val")) ??
      hexColor(attr(child(entry, "a:sysClr"), "lastClr"));
    if (color !== undefined) colors.set(entry.tag.replace(/^a:/u, ""), color);
  }
  const scheme = findFirst(root, "a:fontScheme");
  const major = fontsOf(child(scheme, "a:majorFont"));
  const minor = fontsOf(child(scheme, "a:minorFont"));
  return {
    colors,
    fonts: {
      ...(major.latin === undefined ? {} : { major: major.latin }),
      ...(minor.latin === undefined ? {} : { minor: minor.latin }),
      ...(major.complex === undefined ? {} : { majorComplex: major.complex }),
      ...(minor.complex === undefined ? {} : { minorComplex: minor.complex }),
    },
  };
};

const PRESET_COLORS: Readonly<Record<string, string>> = {
  black: "#000000",
  white: "#ffffff",
  red: "#ff0000",
  green: "#008000",
  blue: "#0000ff",
  yellow: "#ffff00",
  gray: "#808080",
  grey: "#808080",
  orange: "#ffa500",
  purple: "#800080",
  navy: "#000080",
  teal: "#008080",
  silver: "#c0c0c0",
  maroon: "#800000",
};

/** How a master names the theme's colours: `tx1` is `dk1` unless its map says otherwise. */
export type ColorMap = ReadonlyMap<string, string>;

const DEFAULT_MAP: ColorMap = new Map([
  ["bg1", "lt1"],
  ["tx1", "dk1"],
  ["bg2", "lt2"],
  ["tx2", "dk2"],
]);

export const readColorMap = (node: XmlNode | undefined): ColorMap => {
  if (node === undefined) return DEFAULT_MAP;
  const names = ["bg1", "tx1", "bg2", "tx2", "accent1", "accent2", "accent3", "accent4"];
  return new Map(
    names.flatMap((name) => {
      const mapped = attr(node, name);
      return mapped === undefined ? [] : [[name, mapped] as const];
    }),
  );
};

export interface Palette {
  readonly theme: Theme;
  readonly map: ColorMap;
  /** What `phClr` stands for: the colour a style reference was given. */
  readonly placeholder?: string | undefined;
}

/** The colour an element holds as one of `a:srgbClr`, `a:schemeClr`, `a:sysClr`, `a:prstClr`. */
export const colorIn = (node: XmlNode | undefined, palette: Palette): string | undefined => {
  for (const entry of node?.children ?? []) {
    let color: string | undefined;
    if (entry.tag === "a:srgbClr") color = hexColor(attr(entry, "val"));
    else if (entry.tag === "a:sysClr") {
      color =
        hexColor(attr(entry, "lastClr")) ??
        (attr(entry, "val") === "window" ? "#ffffff" : "#000000");
    } else if (entry.tag === "a:prstClr") color = PRESET_COLORS[attr(entry, "val") ?? ""];
    else if (entry.tag === "a:schemeClr") {
      const name = attr(entry, "val") ?? "";
      color =
        name === "phClr"
          ? palette.placeholder
          : palette.theme.colors.get(palette.map.get(name) ?? name);
    }
    if (color === undefined) continue;
    let alpha = 1;
    for (const change of entry.children) {
      const share = (numberAttr(change, "val") ?? 100000) / 100000;
      if (change.tag === "a:lumMod") color = lightenColor(color, share, 0);
      else if (change.tag === "a:lumOff") color = lightenColor(color, 1, share);
      else if (change.tag === "a:tint") color = shadeColor(color, 1 - share);
      else if (change.tag === "a:shade") color = shadeColor(color, -(1 - share));
      else if (change.tag === "a:alpha") alpha = share;
    }
    return withAlpha(color, alpha);
  }
  return undefined;
};

/**
 * The fill an element holds. `null` says "no fill" outright; `undefined` says the element does
 * not decide, and what it inherits stands.
 */
export const fillIn = (
  node: XmlNode | undefined,
  palette: Palette,
  relations: ReadonlyMap<string, Relation>,
): OfficeFill | null | undefined => {
  if (node === undefined) return undefined;
  if (child(node, "a:noFill") !== undefined) return null;
  const solid = child(node, "a:solidFill");
  if (solid !== undefined) {
    const color = colorIn(solid, palette);
    return color === undefined ? undefined : { type: "solid", color };
  }
  const gradient = child(node, "a:gradFill");
  if (gradient !== undefined) {
    const stops = (child(gradient, "a:gsLst")?.children ?? []).flatMap((stop) => {
      const color = colorIn(stop, palette);
      return color === undefined ? [] : [{ at: (numberAttr(stop, "pos") ?? 0) / 100000, color }];
    });
    if (stops.length === 0) return undefined;
    if (stops.length === 1) return { type: "solid", color: (stops[0] as { color: string }).color };
    return {
      type: "gradient",
      angle: (numberAttr(child(gradient, "a:lin"), "ang") ?? 5400000) / 60000,
      stops: stops.toSorted((left, right) => left.at - right.at),
    };
  }
  const picture = child(node, "a:blipFill") ?? child(node, "p:blipFill");
  if (picture !== undefined) {
    const media = mediaOf(child(picture, "a:blip"), relations);
    return media === null ? undefined : { type: "picture", media };
  }
  return undefined;
};

/** The embedded picture a `a:blip` shows. A picture linked from outside the file is never fetched. */
export const mediaOf = (
  blip: XmlNode | undefined,
  relations: ReadonlyMap<string, Relation>,
): string | null => {
  const relation = relations.get(attr(blip, "r:embed") ?? "");
  return relation === undefined || relation.external || relation.target === ""
    ? null
    : relation.target;
};

/** The outline an `a:ln` draws. `null` for one that says "no line". */
export const lineIn = (
  line: XmlNode | undefined,
  palette: Palette,
): OfficeBorder | null | undefined => {
  if (line === undefined) return undefined;
  if (child(line, "a:noFill") !== undefined) return null;
  const color = colorIn(child(line, "a:solidFill"), palette);
  const width = numberAttr(line, "w");
  if (color === undefined && width === undefined) return undefined;
  const dash = attr(child(line, "a:prstDash"), "val");
  return {
    width: Math.max(0.25, pointsOf(width ?? 9525)),
    color: color ?? "#000000",
    ...(dash === undefined || dash === "solid"
      ? {}
      : { style: dash.includes("ot") ? ("dotted" as const) : ("dashed" as const) }),
  };
};
