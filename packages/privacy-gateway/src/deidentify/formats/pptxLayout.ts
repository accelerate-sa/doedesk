import type JSZip from "jszip";

import { readChart } from "./chartLayout.ts";
import {
  type ColorMap,
  colorIn,
  EMPTY_THEME,
  pointsOf,
  fillIn,
  lineIn,
  mediaOf,
  type Palette,
  readColorMap,
  readTheme,
  type Theme,
} from "./drawingml.ts";
import {
  compact,
  formatCount,
  hasRtlLetters,
  type OfficeAlign,
  type OfficeBorder,
  type OfficeCell,
  type OfficeFill,
  type OfficeInline,
  type OfficeLayout,
  type OfficeParagraph,
  type OfficeShape,
  type OfficeSlide,
  type OfficeTable,
  shadeColor,
  StyleTable,
} from "./officeLayout.ts";
import { CHART_GRAMMAR, type PartRole } from "./officeParts.ts";
import { partsMatching, readPart } from "./ooxml.ts";
import { pptxFormat } from "./pptx.ts";
import {
  attr,
  child,
  childrenOf,
  descend,
  findAll,
  findFirst,
  numberAttr,
  openPart,
  readRelations,
  type ReadPart,
  type Relation,
  textOf,
  type XmlNode,
} from "./xmlTree.ts";

/**
 * A PowerPoint file as slides: each shape where it is and as large as it is, with what it takes
 * from its layout and its master. A slide is read when it is asked for, never the whole deck.
 */

const SLIDE = /^ppt\/slides\/slide\d+\.xml$/u;
const NOTES = /^ppt\/notesSlides\/notesSlide\d+\.xml$/u;

interface RunLook {
  font?: string;
  fontComplex?: string;
  size?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  color?: string;
  position?: "super" | "sub" | undefined;
  caps?: boolean;
}

type Bullet =
  | { readonly type: "none" }
  | { readonly type: "char"; readonly char: string }
  | { readonly type: "count"; readonly format: string; readonly start: number };

interface ParaLook {
  marginStart?: number;
  first?: number;
  align?: OfficeAlign;
  rtl?: boolean;
  line?: number;
  lineExact?: number | undefined;
  before?: number;
  after?: number;
  bullet?: Bullet;
  run: RunLook;
}

type Levels = ReadonlyArray<ParaLook | undefined>;

/** A layout or a master: what a slide takes from it, and the text it puts on every slide. */
type Sheet = ReadPart;

/** Where the shapes of a tree come from, and whose text theirs is. */
interface ShapeSource {
  readonly xml: string;
  readonly part?: ReadPart | undefined;
  readonly relations: ReadonlyMap<string, Relation>;
  /** A layout's or master's tree: its placeholders are patterns, not something to show. */
  readonly inherited?: boolean;
  /** The part the shapes' text counts into, where that is not the slide's own. */
  readonly foreign?: string;
}

/** The same tree with a diagram's own names for a shape's elements read as a slide's. */
const asSlideShapes = (node: XmlNode): XmlNode => ({
  ...node,
  tag: node.tag.startsWith("dsp:") ? `p:${node.tag.slice(4)}` : node.tag,
  children: node.children.map(asSlideShapes),
});

interface Frame {
  readonly scaleX: number;
  readonly scaleY: number;
  readonly moveX: number;
  readonly moveY: number;
}

const WHOLE: Frame = { scaleX: 1, scaleY: 1, moveX: 0, moveY: 0 };

const flagOf = (node: XmlNode | undefined, name: string): boolean | undefined => {
  const value = attr(node, name);
  return value === undefined ? undefined : value === "1" || value === "true";
};

const mergeLook = (base: ParaLook | undefined, over: ParaLook | undefined): ParaLook => ({
  ...base,
  ...over,
  run: { ...base?.run, ...over?.run },
});

const mergeLevels = (...lists: ReadonlyArray<Levels | undefined>): Levels =>
  Array.from({ length: 9 }, (_, level) =>
    lists.reduce<ParaLook | undefined>(
      (look, list) => (list?.[level] === undefined ? look : mergeLook(look, list[level])),
      undefined,
    ),
  );

const GEOMETRY: Readonly<Record<string, NonNullable<OfficeShape["geometry"]>>> = {
  ellipse: "ellipse",
  roundRect: "roundRect",
  round1Rect: "roundRect",
  round2SameRect: "roundRect",
  flowChartAlternateProcess: "roundRect",
  flowChartTerminator: "roundRect",
  line: "line",
  straightConnector1: "line",
  bentConnector2: "line",
  bentConnector3: "line",
  curvedConnector3: "line",
  triangle: "triangle",
  diamond: "diamond",
  flowChartDecision: "diamond",
};

class DeckReader {
  readonly zip: JSZip;
  readonly #sheets = new Map<string, Promise<Sheet | undefined>>();
  readonly #themes = new Map<string, Promise<Theme>>();
  defaults: XmlNode | undefined;

  constructor(zip: JSZip) {
    this.zip = zip;
  }

  sheet(name: string | undefined): Promise<Sheet | undefined> {
    if (name === undefined) return Promise.resolve(undefined);
    let sheet = this.#sheets.get(name);
    if (sheet === undefined) {
      sheet = openPart(this.zip, name, pptxFormat.grammar);
      this.#sheets.set(name, sheet);
    }
    return sheet;
  }

  theme(name: string | undefined): Promise<Theme> {
    if (name === undefined) return Promise.resolve(EMPTY_THEME);
    let theme = this.#themes.get(name);
    if (theme === undefined) {
      theme = readPart(this.zip, name).then(readTheme);
      this.#themes.set(name, theme);
    }
    return theme;
  }
}

const relationOf = (sheet: { relations: ReadonlyMap<string, Relation> }, type: string) =>
  [...sheet.relations.values()].find((relation) => relation.type === type)?.target;

/** Reads one slide, with the layout and master it stands on already in hand. */
class SlideReader {
  readonly styles = new StyleTable();
  /** Where the text that was drawn starts, by its part. */
  readonly seen = new Map<string, Set<number>>();
  /** The charts and diagram drawings the slide and what it stands on refer to, by part. */
  readonly linked = new Map<string, ReadPart>();
  /** The drawing a diagram's data is shown as, by the data's part. */
  readonly drawings = new Map<string, string>();
  readonly palette: Palette;
  readonly theme: Theme;
  readonly #defaults: Levels;
  readonly #master: Sheet | undefined;
  readonly #layout: Sheet | undefined;
  #stacked = 0;
  readonly size: { readonly width: number; readonly height: number };

  constructor(input: {
    theme: Theme;
    map: ColorMap;
    defaults: XmlNode | undefined;
    master: Sheet | undefined;
    layout: Sheet | undefined;
    size: { readonly width: number; readonly height: number };
  }) {
    this.theme = input.theme;
    this.palette = { theme: input.theme, map: input.map };
    this.#master = input.master;
    this.#layout = input.layout;
    this.size = input.size;
    this.#defaults = this.levels(input.defaults);
  }

  #font(name: string | undefined): string | undefined {
    if (name === undefined || name === "") return undefined;
    if (!name.startsWith("+")) return name;
    const { fonts } = this.theme;
    if (name.startsWith("+mj")) return name.endsWith("cs") ? fonts.majorComplex : fonts.major;
    return name.endsWith("cs") ? fonts.minorComplex : fonts.minor;
  }

  runLook(node: XmlNode | undefined): RunLook {
    if (node === undefined) return {};
    const size = numberAttr(node, "sz");
    const baseline = numberAttr(node, "baseline");
    const underline = attr(node, "u");
    const strike = attr(node, "strike");
    return compact({
      size: size === undefined ? undefined : size / 100,
      bold: flagOf(node, "b"),
      italic: flagOf(node, "i"),
      underline: underline === undefined ? undefined : underline !== "none",
      strike: strike === undefined ? undefined : strike !== "noStrike",
      position:
        baseline === undefined || baseline === 0
          ? undefined
          : baseline > 0
            ? ("super" as const)
            : ("sub" as const),
      caps: attr(node, "cap") === undefined ? undefined : attr(node, "cap") === "all",
      color: colorIn(child(node, "a:solidFill"), this.palette),
      font: this.#font(attr(child(node, "a:latin"), "typeface")),
      fontComplex: this.#font(attr(child(node, "a:cs"), "typeface")),
    });
  }

  paraLook(node: XmlNode | undefined): ParaLook {
    if (node === undefined) return { run: {} };
    const spacing = (tag: string): { points?: number; share?: number } => {
      const within = child(node, tag);
      const points = numberAttr(child(within, "a:spcPts"), "val");
      const share = numberAttr(child(within, "a:spcPct"), "val");
      return compact({
        points: points === undefined ? undefined : points / 100,
        share: share === undefined ? undefined : share / 100000,
      });
    };
    const align = attr(node, "algn");
    const line = spacing("a:lnSpc");
    const before = spacing("a:spcBef");
    const after = spacing("a:spcAft");
    const counted = child(node, "a:buAutoNum");
    const bullet: Bullet | undefined =
      child(node, "a:buNone") !== undefined
        ? { type: "none" }
        : child(node, "a:buChar") !== undefined
          ? { type: "char", char: attr(child(node, "a:buChar"), "char") ?? "•" }
          : counted !== undefined
            ? {
                type: "count",
                format: attr(counted, "type") ?? "arabicPeriod",
                start: numberAttr(counted, "startAt") ?? 1,
              }
            : undefined;
    const marginStart = numberAttr(node, "marL");
    const first = numberAttr(node, "indent");
    return compact({
      marginStart: marginStart === undefined ? undefined : pointsOf(marginStart),
      first: first === undefined ? undefined : pointsOf(first),
      align:
        align === undefined
          ? undefined
          : align === "ctr"
            ? ("center" as const)
            : align === "r"
              ? ("right" as const)
              : align === "just" || align === "dist"
                ? ("justify" as const)
                : ("left" as const),
      rtl: flagOf(node, "rtl"),
      line: line.share,
      lineExact: line.points,
      before: before.points,
      after: after.points,
      bullet,
      run: this.runLook(child(node, "a:defRPr")),
    });
  }

  levels(node: XmlNode | undefined): Levels {
    return Array.from({ length: 9 }, (_, level) => {
      const found = child(node, `a:lvl${level + 1}pPr`);
      return found === undefined ? undefined : this.paraLook(found);
    });
  }

  /** The placeholder of a layout or master that a slide's placeholder stands for. */
  #placeholder(sheet: Sheet | undefined, type: string, index: string | undefined) {
    const shapes = findAll(sheet?.root, new Set(["p:sp", "p:pic"]));
    const holders = shapes.flatMap((shape) => {
      const holder = findFirst(child(shape, "p:nvSpPr") ?? child(shape, "p:nvPicPr"), "p:ph");
      return holder === undefined
        ? []
        : [{ shape, type: attr(holder, "type") ?? "body", index: attr(holder, "idx") }];
    });
    const alike = (kind: string) =>
      kind === "ctrTitle" ? "title" : kind === "subTitle" || kind === "obj" ? "body" : kind;
    return (
      (index === undefined ? undefined : holders.find((holder) => holder.index === index)) ??
      holders.find((holder) => holder.type === type) ??
      holders.find((holder) => alike(holder.type) === alike(type))
    )?.shape;
  }

  /** The text styles a shape starts from, before its own paragraphs speak. */
  #baseLevels(
    holder: XmlNode | undefined,
    layoutShape: XmlNode | undefined,
    masterShape: XmlNode | undefined,
  ): Levels {
    const styles = descend(this.#master?.root, "p:sldMaster", "p:txStyles");
    const other = this.levels(child(styles, "p:otherStyle"));
    if (holder === undefined) return mergeLevels(this.#defaults, other);
    const type = attr(holder, "type") ?? "body";
    const kind =
      type === "title" || type === "ctrTitle"
        ? "p:titleStyle"
        : type === "dt" || type === "ftr" || type === "sldNum"
          ? "p:otherStyle"
          : "p:bodyStyle";
    return mergeLevels(
      this.#defaults,
      this.levels(child(styles, kind)),
      this.levels(descend(masterShape, "p:txBody", "a:lstStyle")),
      this.levels(descend(layoutShape, "p:txBody", "a:lstStyle")),
    );
  }

  style(look: RunLook, text: string, scale: number): number {
    const complex = hasRtlLetters(text);
    return this.styles.of(
      compact({
        font: complex ? (look.fontComplex ?? look.font) : look.font,
        size: Math.round((look.size ?? 18) * scale * 100) / 100,
        bold: look.bold === true ? true : undefined,
        italic: look.italic === true ? true : undefined,
        underline: look.underline === true ? true : undefined,
        strike: look.strike === true ? true : undefined,
        color: look.color,
        position: look.position,
        caps: look.caps === true ? true : undefined,
      }),
    );
  }

  /** The paragraphs of a text body. `part` is given when its text can be marked. */
  paragraphs(
    body: XmlNode | undefined,
    source: { readonly xml: string; readonly part?: ReadPart | undefined },
    base: Levels,
    options: {
      readonly ink?: string | undefined;
      readonly quiet?: boolean;
      readonly over?: RunLook;
    } = {},
  ): Array<OfficeParagraph> {
    const bodyPr = child(body, "a:bodyPr");
    const fit = child(bodyPr, "a:normAutofit");
    const scale = (numberAttr(fit, "fontScale") ?? 100000) / 100000;
    const tighter = 1 - (numberAttr(fit, "lnSpcReduction") ?? 0) / 100000;
    const own = this.levels(child(body, "a:lstStyle"));
    const counts: Array<number> = [];
    const paragraphs: Array<OfficeParagraph> = [];
    for (const node of childrenOf(body, "a:p")) {
      const pPr = child(node, "a:pPr");
      const level = Math.max(0, Math.min(8, numberAttr(pPr, "lvl") ?? 0));
      // A shape's style names its ink over the deck's defaults, and under what the shape says.
      const inked =
        options.ink === undefined
          ? base[level]
          : mergeLook(base[level], { run: { color: options.ink } });
      const look = mergeLook(mergeLook(inked, own[level]), this.paraLook(pPr));
      const ink = this.palette.theme.colors.get(this.palette.map.get("tx1") ?? "dk1");
      const ground: RunLook = {
        ...(ink === undefined ? {} : { color: ink }),
        ...look.run,
        ...options.over,
      };
      const inlines: Array<OfficeInline> = [];
      let words = "";
      for (const element of node.children) {
        if (element.tag === "a:br") {
          inlines.push({ type: "break" });
          continue;
        }
        if (element.tag !== "a:r" && element.tag !== "a:fld") continue;
        const text = child(element, "a:t");
        if (text === undefined) continue;
        const run = { ...ground, ...this.runLook(child(element, "a:rPr")) };
        const place = source.part?.textAt.get(text.contentStart);
        if (source.part !== undefined && place !== undefined) {
          if (place.length === 0) continue;
          const stretch = source.part.text.slice(place.at, place.at + place.length);
          let seen = this.seen.get(source.part.name);
          if (seen === undefined) this.seen.set(source.part.name, (seen = new Set()));
          seen.add(place.at);
          words += stretch;
          inlines.push(
            compact({
              type: "text" as const,
              start: place.at,
              end: place.at + place.length,
              style: this.style(run, stretch, scale),
              quiet: options.quiet === true ? ("copy" as const) : undefined,
            }),
          );
        } else if (source.part === undefined) {
          const stretch = textOf(source.xml, text);
          if (stretch === "") continue;
          words += stretch;
          inlines.push({ type: "static", text: stretch, style: this.style(run, stretch, scale) });
        }
      }
      const mark = { ...ground, ...this.runLook(child(node, "a:endParaRPr")) };
      let marker: OfficeParagraph["marker"];
      const bullet = look.bullet;
      if (bullet !== undefined && bullet.type !== "none" && words.trim() !== "") {
        if (bullet.type === "char") marker = { text: "•", style: this.style(ground, "", scale) };
        else {
          counts[level] = (counts[level] ?? bullet.start - 1) + 1;
          counts.length = level + 1;
          const count = formatCount(counts[level] as number, bullet.format);
          const text = bullet.format.endsWith("ParenBoth")
            ? `(${count})`
            : bullet.format.endsWith("ParenR")
              ? `${count})`
              : bullet.format.endsWith("Plain")
                ? count
                : `${count}.`;
          marker = { text, style: this.style(ground, "", scale) };
        }
      } else if (bullet === undefined || bullet.type === "none") counts.length = level;
      const start = look.marginStart ?? 0;
      // Without a bullet there is nothing to hang: the first line starts with the rest.
      const first = marker === undefined ? Math.max(0, look.first ?? 0) : (look.first ?? 0);
      paragraphs.push(
        compact({
          type: "paragraph" as const,
          align:
            look.align === "left" && look.rtl !== true
              ? undefined
              : (look.align ?? (look.rtl === true ? ("right" as const) : undefined)),
          rtl: look.rtl === true ? true : undefined,
          indent: start !== 0 || first !== 0 ? { start, end: 0, first } : undefined,
          before: look.before === undefined || look.before === 0 ? undefined : look.before * scale,
          after: look.after === undefined || look.after === 0 ? undefined : look.after * scale,
          line: look.lineExact === undefined ? (look.line ?? 1) * tighter : undefined,
          lineExact: look.lineExact,
          marker,
          style: this.style(mark, words, scale),
          inlines,
        }),
      );
    }
    return paragraphs;
  }

  #box(xfrm: XmlNode | undefined, frame: Frame) {
    const off = child(xfrm, "a:off");
    const ext = child(xfrm, "a:ext");
    if (xfrm === undefined || off === undefined || ext === undefined) return undefined;
    const rotation = (numberAttr(xfrm, "rot") ?? 0) / 60000;
    return compact({
      x: pointsOf(frame.moveX + frame.scaleX * (numberAttr(off, "x") ?? 0)),
      y: pointsOf(frame.moveY + frame.scaleY * (numberAttr(off, "y") ?? 0)),
      width: pointsOf(frame.scaleX * (numberAttr(ext, "cx") ?? 0)),
      height: pointsOf(frame.scaleY * (numberAttr(ext, "cy") ?? 0)),
      rotation: rotation === 0 ? undefined : rotation,
      flipH: flagOf(xfrm, "flipH") === true ? true : undefined,
      flipV: flagOf(xfrm, "flipV") === true ? true : undefined,
    });
  }

  /** A place for a shape that names none, under the ones before it. */
  #stack(lines: number) {
    const height = Math.max(40, lines * 28 + 16);
    const box = {
      x: this.size.width * 0.06,
      y: this.size.height * 0.08 + this.#stacked,
      width: this.size.width * 0.88,
      height,
    };
    this.#stacked += height + 8;
    return box;
  }

  table(node: XmlNode, source: ShapeSource): OfficeTable {
    const tblPr = child(node, "a:tblPr");
    const styled = child(tblPr, "a:tableStyleId") !== undefined;
    const accent = this.theme.colors.get("accent1") ?? "#4472c4";
    const columns = childrenOf(child(node, "a:tblGrid"), "a:gridCol").map((column) =>
      pointsOf(numberAttr(column, "w") ?? 0),
    );
    const base = mergeLevels(
      this.#defaults,
      this.levels(descend(this.#master?.root, "p:sldMaster", "p:txStyles", "p:otherStyle")),
    );
    const rowNodes = childrenOf(node, "a:tr");
    const rows = rowNodes.map((row, rowIndex) => {
      const firstRows = flagOf(tblPr, "firstRow") === true ? 1 : 0;
      const header = styled && firstRows === 1 && rowIndex === 0;
      const banded = styled && flagOf(tblPr, "bandRow") === true && !header;
      const cells: Array<OfficeCell> = [];
      for (const cell of childrenOf(row, "a:tc")) {
        const merged = flagOf(cell, "hMerge") === true || flagOf(cell, "vMerge") === true;
        const tcPr = child(cell, "a:tcPr");
        const blocks = this.paragraphs(
          child(cell, "a:txBody"),
          source,
          base,
          header ? { over: { color: "#ffffff", bold: true } } : {},
        );
        if (merged) {
          // Text in a merged-away cell is still in the file: it joins the cell before it.
          const before = cells.at(-1);
          if (before !== undefined && blocks.some((block) => block.inlines.length > 0)) {
            (before.blocks as Array<OfficeParagraph>).push(...blocks);
          }
          continue;
        }
        const fill = fillIn(tcPr, this.palette, source.relations);
        const edge = (tag: string): OfficeBorder | undefined => {
          const line = lineIn(child(tcPr, tag), this.palette);
          if (line === null) return undefined;
          return (
            line ?? (styled ? { width: 1, color: "#ffffff" } : { width: 0.75, color: "#a6a6a6" })
          );
        };
        const inset = (name: string, fallback: number) =>
          pointsOf(numberAttr(tcPr, name) ?? fallback * 12700);
        const anchor = attr(tcPr, "anchor");
        const span = numberAttr(cell, "gridSpan") ?? 1;
        const rowSpan = numberAttr(cell, "rowSpan") ?? 1;
        cells.push(
          compact({
            span: span > 1 ? span : undefined,
            rowSpan: rowSpan > 1 ? rowSpan : undefined,
            fill:
              fill?.type === "solid"
                ? fill.color
                : fill === null
                  ? undefined
                  : header
                    ? accent
                    : banded
                      ? // The look most decks' tables have: two tints of the theme's first accent.
                        shadeColor(accent, (rowIndex - firstRows) % 2 === 0 ? 0.6 : 0.8)
                      : undefined,
            borders: compact({
              top: edge("a:lnT"),
              bottom: edge("a:lnB"),
              start: edge("a:lnL"),
              end: edge("a:lnR"),
            }),
            valign:
              anchor === "ctr"
                ? ("middle" as const)
                : anchor === "b"
                  ? ("bottom" as const)
                  : undefined,
            padding: [
              inset("marT", 3.6),
              inset("marR", 7.2),
              inset("marB", 3.6),
              inset("marL", 7.2),
            ] as [number, number, number, number],
            blocks,
          }),
        );
      }
      return { height: pointsOf(numberAttr(row, "h") ?? 0), cells };
    });
    return compact({
      type: "table" as const,
      rtl: flagOf(tblPr, "rtl") === true ? true : undefined,
      columns,
      rows,
    });
  }

  /**
   * The shapes of one tree, back to front, each with the text of the part it is in. A layout's
   * or master's shapes are drawn as they are, and only those that are not placeholders: a
   * placeholder there is a pattern for a slide's own, not something to show.
   */
  shapes(tree: XmlNode | undefined, source: ShapeSource, frame: Frame = WHOLE): Array<OfficeShape> {
    const shapes: Array<OfficeShape> = [];
    const inherited = source.inherited === true;
    const whose = source.foreign === undefined ? {} : { part: source.foreign };
    for (const node of tree?.children ?? []) {
      if (node.tag === "mc:AlternateContent") {
        const chosen = this.shapes(child(node, "mc:Choice"), source, frame);
        const usable = chosen.filter((shape) => shape.picture?.label === undefined);
        const fallback =
          usable.length > 0 ? [] : this.shapes(child(node, "mc:Fallback"), source, frame);
        shapes.push(...(fallback.length > 0 ? fallback : chosen));
        continue;
      }
      if (node.tag === "p:grpSp") {
        const xfrm = descend(node, "p:grpSpPr", "a:xfrm");
        const off = child(xfrm, "a:off");
        const ext = child(xfrm, "a:ext");
        const inner = child(xfrm, "a:chOff");
        const innerExt = child(xfrm, "a:chExt");
        const ratio = (outer: string, own: string) => {
          const from = numberAttr(innerExt, own) ?? 0;
          return from === 0 ? 1 : (numberAttr(ext, outer) ?? from) / from;
        };
        const kx = ratio("cx", "cx");
        const ky = ratio("cy", "cy");
        shapes.push(
          ...this.shapes(node, source, {
            scaleX: frame.scaleX * kx,
            scaleY: frame.scaleY * ky,
            moveX:
              frame.moveX +
              frame.scaleX * ((numberAttr(off, "x") ?? 0) - (numberAttr(inner, "x") ?? 0) * kx),
            moveY:
              frame.moveY +
              frame.scaleY * ((numberAttr(off, "y") ?? 0) - (numberAttr(inner, "y") ?? 0) * ky),
          }),
        );
        continue;
      }
      if (node.tag === "p:graphicFrame") {
        const box = this.#box(child(node, "p:xfrm"), frame);
        const data = descend(node, "a:graphic", "a:graphicData");
        const table = child(data, "a:tbl");
        if (table !== undefined) {
          const read = this.table(table, source);
          const width = read.columns.reduce((sum, column) => sum + column, 0);
          shapes.push({
            ...whose,
            ...(box ?? this.#stack(read.rows.length)),
            ...(box === undefined ? {} : { width: box.width || width }),
            table: read,
          });
          continue;
        }
        const linkedTo = (node: XmlNode | undefined, name: string) =>
          source.relations.get(attr(node, name) ?? "")?.target;
        const chartPart = this.linked.get(linkedTo(findFirst(data, "c:chart"), "r:id") ?? "");
        const chart = chartPart === undefined ? undefined : readChart(chartPart, this.palette);
        if (chart !== undefined) {
          shapes.push({ ...(box ?? this.#stack(8)), chart });
          continue;
        }
        // A diagram is drawn from the shapes the file keeps of how it last looked.
        const drawing = this.linked.get(
          this.drawings.get(linkedTo(findFirst(data, "dgm:relIds"), "r:dm") ?? "") ?? "",
        );
        const xfrm = child(node, "p:xfrm");
        const drawn =
          drawing === undefined
            ? []
            : this.shapes(
                asSlideShapes(descend(drawing.root, "dsp:drawing", "dsp:spTree") ?? drawing.root),
                {
                  xml: drawing.xml,
                  part: drawing,
                  relations: drawing.relations,
                  foreign: drawing.name,
                },
                {
                  ...frame,
                  moveX: frame.moveX + frame.scaleX * (numberAttr(child(xfrm, "a:off"), "x") ?? 0),
                  moveY: frame.moveY + frame.scaleY * (numberAttr(child(xfrm, "a:off"), "y") ?? 0),
                },
              );
        if (drawn.length > 0) {
          shapes.push(...drawn);
          continue;
        }
        const picture = findFirst(data, "p:pic");
        const media =
          picture === undefined ? null : mediaOf(findFirst(picture, "a:blip"), source.relations);
        const label =
          findFirst(data, "c:chart") !== undefined
            ? ("chart" as const)
            : findFirst(data, "dgm:relIds") !== undefined
              ? ("diagram" as const)
              : ("object" as const);
        shapes.push({
          ...(box ?? this.#stack(6)),
          picture: media === null ? { media: null, label } : { media },
        });
        continue;
      }
      if (node.tag !== "p:sp" && node.tag !== "p:pic" && node.tag !== "p:cxnSp") continue;
      const holder = findFirst(
        child(node, "p:nvSpPr") ?? child(node, "p:nvPicPr") ?? child(node, "p:nvCxnSpPr"),
        "p:ph",
      );
      if (inherited && holder !== undefined) continue;
      const type = attr(holder, "type") ?? "body";
      const layoutShape =
        holder === undefined
          ? undefined
          : this.#placeholder(this.#layout, type, attr(holder, "idx"));
      const masterShape =
        holder === undefined ? undefined : this.#placeholder(this.#master, type, undefined);
      const looks = [node, layoutShape, masterShape].map((shape) => child(shape, "p:spPr"));
      const first = <Value>(
        read: (look: XmlNode | undefined) => Value | undefined,
      ): Value | undefined => {
        for (const look of looks) {
          const value = read(look);
          if (value !== undefined) return value;
        }
        return undefined;
      };
      const styled = child(node, "p:style");
      const refColor = (tag: string) => {
        const ref = child(styled, tag);
        return ref === undefined || attr(ref, "idx") === "0"
          ? undefined
          : colorIn(ref, this.palette);
      };
      const fill =
        first((look) => fillIn(look, this.palette, source.relations)) ??
        (refColor("a:fillRef") === undefined
          ? undefined
          : ({ type: "solid", color: refColor("a:fillRef") as string } satisfies OfficeFill));
      const line =
        first((look) => lineIn(child(look, "a:ln"), this.palette)) ??
        (refColor("a:lnRef") === undefined
          ? undefined
          : { width: 1, color: refColor("a:lnRef") as string });
      const body = child(node, "p:txBody");
      const bodies = [body, child(layoutShape, "p:txBody"), child(masterShape, "p:txBody")].map(
        (entry) => child(entry, "a:bodyPr"),
      );
      const stated = (name: string) =>
        bodies.map((entry) => attr(entry, name)).find((value) => value !== undefined);
      const blocks =
        body === undefined
          ? []
          : this.paragraphs(body, source, this.#baseLevels(holder, layoutShape, masterShape), {
              ink: colorIn(child(styled, "a:fontRef"), this.palette),
            });
      const hasText = blocks.some((block) => block.inlines.length > 0);
      const geometryName =
        attr(
          first((look) => child(look, "a:prstGeom")),
          "prst",
        ) ?? (node.tag === "p:cxnSp" ? "line" : "rect");
      const picture =
        node.tag === "p:pic"
          ? mediaOf(findFirst(child(node, "p:blipFill"), "a:blip"), source.relations)
          : undefined;
      // An empty placeholder shows nothing in a slide show, and nothing here.
      if (
        !hasText &&
        picture === undefined &&
        (holder !== undefined || (fill == null && line == null))
      )
        continue;
      const box =
        first((look) => this.#box(child(look, "a:xfrm"), frame)) ?? this.#stack(blocks.length);
      const inset = (name: string, fallback: number) => {
        const value = stated(name);
        return value === undefined ? fallback : pointsOf(Number(value));
      };
      const anchor = stated("anchor");
      const geometry = GEOMETRY[geometryName];
      shapes.push(
        compact({
          ...whose,
          ...box,
          geometry,
          fill: fill ?? undefined,
          line: line ?? (geometry === "line" ? { width: 1, color: "#000000" } : undefined),
          text: hasText
            ? {
                anchor:
                  anchor === "ctr"
                    ? ("middle" as const)
                    : anchor === "b"
                      ? ("bottom" as const)
                      : ("top" as const),
                insets: [
                  inset("lIns", 7.2),
                  inset("tIns", 3.6),
                  inset("rIns", 7.2),
                  inset("bIns", 3.6),
                ] as [number, number, number, number],
                wrap: stated("wrap") !== "none",
                blocks,
              }
            : undefined,
          picture: picture === undefined ? undefined : { media: picture },
        }),
      );
    }
    return shapes;
  }

  background(
    sheets: ReadonlyArray<{ root: XmlNode; relations: ReadonlyMap<string, Relation> } | undefined>,
  ): OfficeFill | null {
    for (const sheet of sheets) {
      const stated = findFirst(sheet?.root, "p:bg");
      if (sheet === undefined || stated === undefined) continue;
      const fill = fillIn(child(stated, "p:bgPr"), this.palette, sheet.relations);
      if (fill !== undefined && fill !== null) return fill;
      const color = colorIn(child(stated, "p:bgRef"), this.palette);
      if (color !== undefined) return { type: "solid", color };
    }
    return null;
  }

  /** Text of a part that nothing drew: it is kept as text that shows where it is marked. */
  unseen(part: ReadPart): Array<OfficeParagraph> {
    const inlines: Array<OfficeInline> = [];
    const seen = this.seen.get(part.name);
    for (const place of part.textAt.values()) {
      if (place.length === 0 || seen?.has(place.at) === true) continue;
      inlines.push({
        type: "text",
        start: place.at,
        end: place.at + place.length,
        style: this.styles.of({ size: 12 }),
        quiet: "copy",
      });
    }
    return inlines.length === 0
      ? []
      : [{ type: "paragraph", style: this.styles.of({ size: 12 }), inlines }];
  }
}

const LINKED: Readonly<Record<string, "chart" | "data" | "drawing">> = {
  chart: "chart",
  diagramData: "data",
  diagramDrawing: "drawing",
};

/** The charts and diagram parts a part refers to. */
const linkedFrom = (part: { readonly relations: ReadonlyMap<string, Relation> } | undefined) =>
  [...(part?.relations.values() ?? [])].flatMap((relation) => {
    const kind = relation.external ? undefined : LINKED[relation.type];
    return kind === undefined ? [] : [{ kind, target: relation.target }];
  });

/** `texts` names every part of the file that holds text, with what each is. */
export const openPptxLayout = async (
  zip: JSZip,
  texts: ReadonlyArray<{ readonly name: string; readonly role: PartRole }> = [],
): Promise<OfficeLayout> => {
  const deck = new DeckReader(zip);
  const presentation = await deck.sheet("ppt/presentation.xml");
  const top = child(presentation?.root, "p:presentation");
  const sized = child(top, "p:sldSz");
  const size = {
    width: pointsOf(numberAttr(sized, "cx") ?? 12192000),
    height: pointsOf(numberAttr(sized, "cy") ?? 6858000),
  };
  const listed = childrenOf(child(top, "p:sldIdLst"), "p:sldId").flatMap((entry) => {
    const target = presentation?.relations.get(attr(entry, "r:id") ?? "")?.target;
    return target !== undefined && zip.file(target) !== null ? [target] : [];
  });
  // A slide the presentation does not list is still in the file: it follows the listed ones.
  const order = [...listed, ...partsMatching(zip, SLIDE).filter((name) => !listed.includes(name))];
  const slides = await Promise.all(
    order.map(async (part) => {
      const notes = relationOf({ relations: await readRelations(zip, part) }, "notesSlide");
      return { part, notes: notes !== undefined && zip.file(notes) !== null ? notes : null };
    }),
  );
  const linked = new Set(slides.map((slide) => slide.notes));

  // Which slide shows each part that is not one: what brings an item found there into view.
  const drawnOn = new Map<string, number>();
  const fallback = new Map<string, number>();
  for (const [index, slide] of slides.entries()) {
    const relations = { relations: await readRelations(zip, slide.part) };
    const layout = relationOf(relations, "slideLayout");
    const layoutRelations =
      layout === undefined ? undefined : { relations: await readRelations(zip, layout) };
    const master =
      layoutRelations === undefined ? undefined : relationOf(layoutRelations, "slideMaster");
    const from = [
      ...linkedFrom(relations),
      ...linkedFrom(layoutRelations),
      ...(master === undefined ? [] : linkedFrom({ relations: await readRelations(zip, master) })),
    ].map((entry) => entry.target);
    // A slide or a layout may leave the master's shapes out: the master is then shown elsewhere.
    const hides = async (name: string | undefined) =>
      name !== undefined &&
      /<p:sld(?:Layout)?\b[^>]*\bshowMasterSp\s*=\s*"(?:0|false)"/u.test(
        (await readPart(zip, name)) ?? "",
      );
    const bare = (await hides(slide.part)) || (await hides(layout));
    for (const name of [layout, bare ? undefined : master, ...from]) {
      if (name !== undefined && !drawnOn.has(name)) drawnOn.set(name, index);
    }
    if (master !== undefined && !fallback.has(master)) fallback.set(master, index);
  }
  for (const [name, index] of fallback) if (!drawnOn.has(name)) drawnOn.set(name, index);
  const shownOn = new Map(drawnOn);
  const held = await Promise.all(
    [...drawnOn].map(async ([name, index]) => ({
      index,
      // What a chart was drawn from, and what is drawn over it, is found on the chart's slide.
      names: [...(await readRelations(zip, name)).values()].map((relation) => relation.target),
    })),
  );
  for (const { name } of texts) {
    const holder = held.find(({ names }) =>
      names.some((target) => target !== "" && (name === target || name.startsWith(`${target}!`))),
    );
    if (holder !== undefined && !shownOn.has(name) && !SLIDE.test(name)) {
      shownOn.set(name, holder.index);
    }
  }

  const read = async (entry: { part: string; notes: string | null }) => {
    const part = await openPart(zip, entry.part, pptxFormat.grammar);
    if (part === undefined) return undefined;
    const layout = await deck.sheet(relationOf(part, "slideLayout"));
    const master = await deck.sheet(
      layout === undefined ? undefined : relationOf(layout, "slideMaster"),
    );
    const theme = await deck.theme(master === undefined ? undefined : relationOf(master, "theme"));
    const override =
      findFirst(findFirst(part.root, "p:clrMapOvr"), "a:overrideClrMapping") ??
      findFirst(findFirst(layout?.root, "p:clrMapOvr"), "a:overrideClrMapping");
    const reader = new SlideReader({
      theme,
      map: readColorMap(override ?? findFirst(master?.root, "p:clrMap")),
      defaults: child(top, "p:defaultTextStyle"),
      master,
      layout,
      size,
    });
    const drawnFrom: Array<string> = [];
    for (const sheet of [layout, master]) if (sheet !== undefined) drawnFrom.push(sheet.name);
    for (const { kind, target } of [part, layout, master].flatMap(linkedFrom)) {
      if (reader.linked.has(target) || drawnFrom.includes(target)) continue;
      const opened = await openPart(
        zip,
        target,
        kind === "chart" ? CHART_GRAMMAR : pptxFormat.grammar,
      );
      if (opened === undefined) continue;
      drawnFrom.push(target);
      if (kind !== "data") reader.linked.set(target, opened);
      else {
        // The data names the drawing that shows it, by the id the slide knows the drawing by.
        const id = /<dsp:dataModelExt\b[^>]*\brelId\s*=\s*"([^"]*)"/u.exec(opened.xml)?.[1];
        for (const holder of [part, layout, master]) {
          const drawing = holder?.relations.get(id ?? "");
          if (drawing?.type === "diagramDrawing") reader.drawings.set(target, drawing.target);
        }
      }
    }
    const slideRoot = child(part.root, "p:sld");
    const treeOf = (root: XmlNode | undefined) => descend(root, "p:cSld", "p:spTree");
    const sheetSource = (sheet: Sheet): ShapeSource => ({
      xml: sheet.xml,
      part: sheet,
      relations: sheet.relations,
      inherited: true,
      foreign: sheet.name,
    });
    const withMaster = flagOf(slideRoot, "showMasterSp") !== false;
    const layoutRoot = child(layout?.root, "p:sldLayout");
    const shapes = [
      ...(withMaster && master !== undefined && flagOf(layoutRoot, "showMasterSp") !== false
        ? reader.shapes(treeOf(child(master.root, "p:sldMaster")), sheetSource(master))
        : []),
      ...(withMaster && layout !== undefined
        ? reader.shapes(treeOf(layoutRoot), sheetSource(layout))
        : []),
      ...reader.shapes(treeOf(slideRoot), { xml: part.xml, part, relations: part.relations }),
    ];
    const unseen = reader.unseen(part);
    let notes: OfficeSlide["notes"] = null;
    const notesPart =
      entry.notes === null ? undefined : await openPart(zip, entry.notes, pptxFormat.grammar);
    if (notesPart !== undefined) {
      const said = new SlideReader({
        theme,
        map: reader.palette.map,
        defaults: undefined,
        master: undefined,
        layout: undefined,
        size,
      });
      const offset = reader.styles.list.length;
      const blocks: Array<OfficeParagraph> = [];
      for (const shape of findAll(notesPart.root, new Set(["p:sp"]))) {
        const holder = findFirst(child(shape, "p:nvSpPr"), "p:ph");
        if (attr(holder, "type") !== "body") continue;
        blocks.push(
          ...said.paragraphs(
            child(shape, "p:txBody"),
            { xml: notesPart.xml, part: notesPart },
            [],
            {
              over: { size: 12 },
            },
          ),
        );
      }
      blocks.push(...said.unseen(notesPart));
      // The notes are read with a table of their own: its numbers follow the slide's.
      for (const style of said.styles.list) reader.styles.list.push(style);
      const moved = (block: OfficeParagraph): OfficeParagraph => ({
        ...block,
        style: block.style + offset,
        ...(block.marker === undefined
          ? {}
          : { marker: { ...block.marker, style: block.marker.style + offset } }),
        inlines: block.inlines.map((inline) =>
          inline.type === "text" || inline.type === "static"
            ? { ...inline, style: inline.style + offset }
            : inline,
        ),
      });
      notes = { part: notesPart.name, blocks: blocks.map(moved) };
    }
    const slide: OfficeSlide = {
      part: entry.part,
      background: reader.background([
        { root: part.root, relations: part.relations },
        layout,
        master,
      ]),
      shapes,
      unseen,
      drawnFrom,
      notes,
    };
    return { styles: reader.styles.list, content: { type: "slide" as const, slide } };
  };

  /**
   * A slide that cannot be laid out is still reviewed: every stretch of its text, a paragraph a
   * line, on a slide that is otherwise bare.
   */
  const plain = async (entry: { part: string; notes: string | null }) => {
    const styles = new StyleTable();
    const style = styles.of({ size: 18 });
    const linesOf = async (name: string): Promise<Array<OfficeParagraph>> => {
      const part = await openPart(zip, name, pptxFormat.grammar);
      const lines: Array<OfficeParagraph> = [];
      let end = 0;
      for (const place of [...(part?.textAt.values() ?? [])].toSorted((a, b) => a.at - b.at)) {
        if (place.length === 0) continue;
        const inline = {
          type: "text" as const,
          start: place.at,
          end: place.at + place.length,
          style,
        };
        const last = lines.at(-1);
        if (last !== undefined && !(part?.text.slice(end, place.at) ?? "").includes("\n")) {
          (last.inlines as Array<OfficeInline>).push(inline);
        } else lines.push({ type: "paragraph", style, inlines: [inline] });
        end = inline.end;
      }
      return lines;
    };
    const blocks = await linesOf(entry.part);
    const slide: OfficeSlide = {
      part: entry.part,
      background: null,
      shapes:
        blocks.length === 0
          ? []
          : [
              {
                x: size.width * 0.06,
                y: size.height * 0.08,
                width: size.width * 0.88,
                height: size.height * 0.84,
                text: { anchor: "top", insets: [0, 0, 0, 0], wrap: true, blocks },
              },
            ],
      unseen: [],
      drawnFrom: [],
      notes:
        entry.notes === null ? null : { part: entry.notes, blocks: await linesOf(entry.notes) },
    };
    return { styles: styles.list, content: { type: "slide" as const, slide } };
  };

  return {
    outline: {
      type: "slides",
      ...size,
      slides,
      // Text no slide shows: notes that belong to none, the workbook under a chart, comments.
      loose: [
        ...new Set([
          ...partsMatching(zip, NOTES),
          ...texts.map((part) => part.name).filter((name) => !SLIDE.test(name)),
        ]),
      ].filter((name) => !linked.has(name) && !drawnOn.has(name)),
    },
    shownOn,
    piece: async (want) => {
      const entry =
        want.type === "part" ? slides.find((slide) => slide.part === want.part) : undefined;
      return entry === undefined ? undefined : read(entry).catch(() => plain(entry));
    },
  };
};
