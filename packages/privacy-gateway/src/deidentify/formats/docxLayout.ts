import type JSZip from "jszip";

import { readChart } from "./chartLayout.ts";
import { docxFormat } from "./docx.ts";
import {
  fillIn,
  lineIn,
  mediaOf,
  type Palette,
  pointsOf,
  readTheme,
  type Theme,
} from "./drawingml.ts";
import {
  bulletGlyph,
  compact,
  formatCount,
  hasRtlLetters,
  hexColor,
  type OfficeAlign,
  type OfficeBlock,
  type OfficeBorder,
  type OfficeBox,
  type OfficeCell,
  type OfficeEdges,
  type OfficeInline,
  type OfficeLayout,
  type OfficeNote,
  type OfficePage,
  type OfficeParagraph,
  type OfficePlace,
  type OfficeTable,
  type OfficeTextStyle,
  shadeColor,
  StyleTable,
  plainLines,
} from "./officeLayout.ts";
import { CHART_GRAMMAR, SLIDE_GRAMMAR } from "./officeParts.ts";
import { partsMatching, readPart } from "./ooxml.ts";
import {
  attr,
  child,
  childrenOf,
  descend,
  findAll,
  findFirst,
  numberAttr,
  openPart,
  parseXml,
  type ReadPart,
  type XmlNode,
} from "./xmlTree.ts";

/**
 * A Word document as pages. A page break the file states is kept, and so is every place Word
 * itself last broke a page (it writes them down); the rest is broken by an estimate of how tall
 * the text stands, which is close and not Word's own.
 */

const BODY = "word/document.xml";

interface RunProps {
  font?: string;
  fontComplex?: string;
  size?: number;
  sizeComplex?: number;
  bold?: boolean;
  boldComplex?: boolean;
  italic?: boolean;
  italicComplex?: boolean;
  underline?: boolean;
  strike?: boolean;
  color?: string;
  highlight?: string;
  position?: "super" | "sub" | undefined;
  caps?: boolean;
  rtl?: boolean;
  hidden?: boolean;
}

interface ParaProps {
  align?: OfficeAlign;
  rtl?: boolean;
  start?: number;
  end?: number;
  first?: number;
  before?: number;
  after?: number;
  line?: number;
  lineExact?: number | undefined;
  numId?: string;
  level?: number;
  fill?: string | undefined;
  borders?: OfficeEdges;
  pageBreakBefore?: boolean;
  spread?: boolean;
}

/** `null` is a border the file says is not there: it stands over one a style would draw. */
type Edge = OfficeBorder | null | undefined;
interface Edges {
  top?: Edge;
  bottom?: Edge;
  start?: Edge;
  end?: Edge;
  insideH?: Edge;
  insideV?: Edge;
}

interface CellLook {
  fill?: string | undefined;
  borders?: Edges;
  run?: RunProps;
}

interface TableStyle {
  para: ParaProps;
  borders: Edges;
  padding: [number, number, number, number];
  cell: CellLook;
  when: Map<string, CellLook>;
}

const HIGHLIGHTS: Readonly<Record<string, string>> = {
  yellow: "#ffff00",
  green: "#00ff00",
  cyan: "#00ffff",
  magenta: "#ff00ff",
  blue: "#0000ff",
  red: "#ff0000",
  darkBlue: "#000080",
  darkCyan: "#008080",
  darkGreen: "#008000",
  darkMagenta: "#800080",
  darkRed: "#800000",
  darkYellow: "#808000",
  darkGray: "#808080",
  lightGray: "#c0c0c0",
  black: "#000000",
  white: "#ffffff",
};

const THEME_COLORS: Readonly<Record<string, string>> = {
  dark1: "dk1",
  text1: "dk1",
  light1: "lt1",
  background1: "lt1",
  dark2: "dk2",
  text2: "dk2",
  light2: "lt2",
  background2: "lt2",
  hyperlink: "hlink",
  followedHyperlink: "folHlink",
};

const isOn = (node: XmlNode): boolean => {
  const value = attr(node, "w:val");
  return !(value === "0" || value === "false" || value === "off" || value === "none");
};

const twips = (node: XmlNode | undefined, name: string): number | undefined => {
  const value = numberAttr(node, name);
  // Twentieths of a point.
  return value === undefined ? undefined : value / 20;
};

/** A measure such as VML writes in a style: `468pt`, `6.5in`, `120px`. */
const lengthOf = (value: string | undefined): number | undefined => {
  const match = /^\s*(-?[\d.]+)\s*(pt|in|cm|mm|px)?\s*$/u.exec(value ?? "");
  if (match === null) return undefined;
  const amount = Number(match[1]);
  const scale = { pt: 1, in: 72, cm: 28.3465, mm: 2.83465, px: 0.75 }[match[2] ?? "pt"] ?? 1;
  return Number.isFinite(amount) ? amount * scale : undefined;
};

class Styles {
  readonly theme: Theme;
  readonly runDefaults: RunProps;
  readonly paraDefaults: ParaProps;
  readonly defaultParagraph: string | undefined;
  readonly defaultTable: string | undefined;
  readonly #nodes = new Map<string, XmlNode>();
  readonly #paragraphs = new Map<string, { para: ParaProps; run: RunProps }>();
  readonly #characters = new Map<string, RunProps>();
  readonly #tables = new Map<string, TableStyle>();

  constructor(xml: string | undefined, theme: Theme) {
    this.theme = theme;
    const root = xml === undefined ? undefined : child(parseXml(xml), "w:styles");
    for (const style of childrenOf(root, "w:style")) {
      const id = attr(style, "w:styleId");
      if (id !== undefined) this.#nodes.set(id, style);
    }
    const defaults = child(root, "w:docDefaults");
    // What Word itself assumes of a document that says nothing: Times New Roman at 10 points.
    this.runDefaults = {
      font: "Times New Roman",
      size: 10,
      ...this.runProps(descend(defaults, "w:rPrDefault", "w:rPr")),
    };
    this.paraDefaults = this.paraProps(descend(defaults, "w:pPrDefault", "w:pPr"));
    const isDefault = (type: string) =>
      [...this.#nodes].find(
        ([, style]) => attr(style, "w:type") === type && attr(style, "w:default") === "1",
      )?.[0];
    this.defaultParagraph = isDefault("paragraph");
    this.defaultTable = isDefault("table");
  }

  color(node: XmlNode | undefined, name = "w:val"): string | undefined {
    const themed = attr(node, name === "w:val" ? "w:themeColor" : "w:themeFill");
    if (themed !== undefined) {
      const base = this.theme.colors.get(THEME_COLORS[themed] ?? themed);
      if (base !== undefined) {
        const tint = attr(node, name === "w:val" ? "w:themeTint" : "w:themeFillTint");
        const shade = attr(node, name === "w:val" ? "w:themeShade" : "w:themeFillShade");
        if (tint !== undefined) return shadeColor(base, 1 - Number.parseInt(tint, 16) / 255);
        if (shade !== undefined) return shadeColor(base, -(1 - Number.parseInt(shade, 16) / 255));
        return base;
      }
    }
    return hexColor(attr(node, name));
  }

  #themeFont(name: string | undefined): string | undefined {
    if (name === undefined) return undefined;
    const { fonts } = this.theme;
    if (name.startsWith("major")) return name.endsWith("Bidi") ? fonts.majorComplex : fonts.major;
    return name.endsWith("Bidi") ? fonts.minorComplex : fonts.minor;
  }

  runProps(rPr: XmlNode | undefined): RunProps {
    const props: RunProps = {};
    for (const node of rPr?.children ?? []) {
      switch (node.tag) {
        case "w:rFonts": {
          const font =
            this.#themeFont(attr(node, "w:asciiTheme")) ??
            attr(node, "w:ascii") ??
            attr(node, "w:hAnsi");
          const complex = this.#themeFont(attr(node, "w:cstheme")) ?? attr(node, "w:cs");
          if (font !== undefined) props.font = font;
          if (complex !== undefined) props.fontComplex = complex;
          break;
        }
        case "w:sz":
          props.size = (numberAttr(node, "w:val") ?? 20) / 2;
          break;
        case "w:szCs":
          props.sizeComplex = (numberAttr(node, "w:val") ?? 20) / 2;
          break;
        case "w:b":
          props.bold = isOn(node);
          break;
        case "w:bCs":
          props.boldComplex = isOn(node);
          break;
        case "w:i":
          props.italic = isOn(node);
          break;
        case "w:iCs":
          props.italicComplex = isOn(node);
          break;
        case "w:u":
          props.underline = isOn(node);
          break;
        case "w:strike":
        case "w:dstrike":
          props.strike = isOn(node);
          break;
        case "w:color": {
          const color = this.color(node);
          // `auto` is the page's own ink: it takes back a colour a style gave.
          if (color !== undefined) props.color = color;
          else if (attr(node, "w:val") === "auto") delete props.color;
          break;
        }
        case "w:highlight": {
          const color = HIGHLIGHTS[attr(node, "w:val") ?? ""];
          if (color !== undefined) props.highlight = color;
          break;
        }
        case "w:shd": {
          const color = this.color(node, "w:fill");
          if (color !== undefined) props.highlight = color;
          break;
        }
        case "w:vertAlign": {
          const value = attr(node, "w:val");
          props.position =
            value === "superscript" ? "super" : value === "subscript" ? "sub" : undefined;
          break;
        }
        case "w:caps":
          props.caps = isOn(node);
          break;
        case "w:rtl":
        case "w:cs":
          props.rtl = isOn(node);
          break;
        case "w:vanish":
          props.hidden = isOn(node);
          break;
        default:
      }
    }
    return props;
  }

  border(node: XmlNode | undefined): Edge {
    if (node === undefined) return undefined;
    const kind = attr(node, "w:val") ?? "single";
    if (kind === "nil" || kind === "none") return null;
    return {
      width: Math.max(0.25, (numberAttr(node, "w:sz") ?? 4) / 8),
      color: this.color(node, "w:color") ?? hexColor(attr(node, "w:color")) ?? "#000000",
      ...(kind === "double"
        ? { style: "double" as const }
        : kind.startsWith("dash")
          ? { style: "dashed" as const }
          : kind.startsWith("dot")
            ? { style: "dotted" as const }
            : {}),
    };
  }

  edges(node: XmlNode | undefined): Edges {
    const edges: Edges = {};
    const read = (key: keyof Edges, ...tags: ReadonlyArray<string>) => {
      for (const tag of tags) {
        const edge = this.border(child(node, tag));
        if (edge !== undefined) edges[key] = edge;
      }
    };
    read("top", "w:top");
    read("bottom", "w:bottom");
    read("start", "w:left", "w:start");
    read("end", "w:right", "w:end");
    read("insideH", "w:insideH");
    read("insideV", "w:insideV");
    return edges;
  }

  paraProps(pPr: XmlNode | undefined): ParaProps {
    const props: ParaProps = {};
    for (const node of pPr?.children ?? []) {
      switch (node.tag) {
        case "w:jc": {
          const value = attr(node, "w:val");
          props.align =
            value === "center"
              ? "center"
              : value === "right" || value === "end"
                ? "end"
                : value === "both" || value === "distribute"
                  ? "justify"
                  : "start";
          break;
        }
        case "w:bidi":
          props.rtl = isOn(node);
          break;
        case "w:ind": {
          const start = twips(node, "w:start") ?? twips(node, "w:left");
          const end = twips(node, "w:end") ?? twips(node, "w:right");
          const hanging = twips(node, "w:hanging");
          const first = hanging === undefined ? twips(node, "w:firstLine") : -hanging;
          if (start !== undefined) props.start = start;
          if (end !== undefined) props.end = end;
          if (first !== undefined) props.first = first;
          break;
        }
        case "w:spacing": {
          const before = twips(node, "w:before");
          const after = twips(node, "w:after");
          const line = numberAttr(node, "w:line");
          if (before !== undefined) props.before = before;
          if (after !== undefined) props.after = after;
          if (line !== undefined) {
            const rule = attr(node, "w:lineRule") ?? "auto";
            if (rule === "auto") {
              props.line = line / 240;
              props.lineExact = undefined;
            } else props.lineExact = line / 20;
          }
          break;
        }
        case "w:numPr": {
          const numId = attr(child(node, "w:numId"), "w:val");
          const level = numberAttr(child(node, "w:ilvl"), "w:val");
          if (numId !== undefined) props.numId = numId;
          if (level !== undefined) props.level = level;
          break;
        }
        case "w:shd":
          props.fill = this.color(node, "w:fill");
          break;
        case "w:pBdr": {
          const { top, bottom, start, end } = this.edges(node);
          props.borders = {
            ...(top ? { top } : {}),
            ...(bottom ? { bottom } : {}),
            ...(start ? { start } : {}),
            ...(end ? { end } : {}),
          };
          break;
        }
        case "w:pageBreakBefore":
          props.pageBreakBefore = isOn(node);
          break;
        case "w:tabs":
          props.spread = childrenOf(node, "w:tab").some((tab) =>
            ["center", "right", "end"].includes(attr(tab, "w:val") ?? ""),
          );
          break;
        default:
      }
    }
    return props;
  }

  /** The styles a style is based on, from the furthest to itself. */
  #chain(id: string | undefined): ReadonlyArray<XmlNode> {
    const chain: Array<XmlNode> = [];
    const seen = new Set<string>();
    let next = id;
    while (next !== undefined && !seen.has(next)) {
      seen.add(next);
      const node = this.#nodes.get(next);
      if (node === undefined) break;
      chain.unshift(node);
      next = attr(child(node, "w:basedOn"), "w:val");
    }
    return chain;
  }

  /** A paragraph style: what it and the styles it is based on add to the defaults. */
  paragraph(id: string | undefined): { para: ParaProps; run: RunProps } {
    const key = id ?? "";
    const known = this.#paragraphs.get(key);
    if (known !== undefined) return known;
    const resolved = { para: {} as ParaProps, run: {} as RunProps };
    for (const node of this.#chain(id)) {
      Object.assign(resolved.para, this.paraProps(child(node, "w:pPr")));
      Object.assign(resolved.run, this.runProps(child(node, "w:rPr")));
    }
    this.#paragraphs.set(key, resolved);
    return resolved;
  }

  character(id: string | undefined): RunProps {
    if (id === undefined) return {};
    const known = this.#characters.get(id);
    if (known !== undefined) return known;
    const resolved: RunProps = {};
    for (const node of this.#chain(id)) {
      Object.assign(resolved, this.runProps(child(node, "w:rPr")));
    }
    this.#characters.set(id, resolved);
    return resolved;
  }

  cellLook(tcPr: XmlNode | undefined, rPr?: XmlNode): CellLook {
    const fill = this.color(child(tcPr, "w:shd"), "w:fill");
    const borders = child(tcPr, "w:tcBorders");
    return {
      ...(fill === undefined ? {} : { fill }),
      ...(borders === undefined ? {} : { borders: this.edges(borders) }),
      ...(rPr === undefined ? {} : { run: this.runProps(rPr) }),
    };
  }

  padding(node: XmlNode | undefined, base: [number, number, number, number]) {
    const side = (index: number, ...tags: ReadonlyArray<string>) => {
      for (const tag of tags) {
        const width = twips(child(node, tag), "w:w");
        if (width !== undefined) base[index] = width;
      }
    };
    side(0, "w:top");
    side(1, "w:right", "w:end");
    side(2, "w:bottom");
    side(3, "w:left", "w:start");
    return base;
  }

  table(id: string | undefined): TableStyle {
    const key = id ?? "";
    const known = this.#tables.get(key);
    if (known !== undefined) return known;
    const style: TableStyle = {
      para: {},
      borders: {},
      padding: [0, 5.4, 0, 5.4],
      cell: {},
      when: new Map(),
    };
    for (const node of this.#chain(id)) {
      const tblPr = child(node, "w:tblPr");
      Object.assign(style.para, this.paraProps(child(node, "w:pPr")));
      Object.assign(style.borders, this.edges(child(tblPr, "w:tblBorders")));
      this.padding(child(tblPr, "w:tblCellMar"), style.padding);
      Object.assign(style.cell, this.cellLook(child(node, "w:tcPr")));
      for (const part of childrenOf(node, "w:tblStylePr")) {
        const type = attr(part, "w:type") ?? "";
        style.when.set(type, {
          ...style.when.get(type),
          ...this.cellLook(child(part, "w:tcPr"), child(part, "w:rPr")),
        });
      }
    }
    this.#tables.set(key, style);
    return style;
  }
}

interface ListLevel {
  readonly start: number;
  readonly format: string;
  readonly text: string;
  readonly para: ParaProps;
  readonly run: RunProps;
}

class Numbering {
  readonly #levels = new Map<string, ReadonlyArray<ListLevel>>();
  readonly #abstractOf = new Map<string, string>();
  readonly #starts = new Map<string, Map<number, number>>();
  readonly #counts = new Map<string, Array<number>>();

  constructor(xml: string | undefined, styles: Styles) {
    const root = xml === undefined ? undefined : child(parseXml(xml), "w:numbering");
    for (const abstract of childrenOf(root, "w:abstractNum")) {
      const levels: Array<ListLevel> = [];
      for (const level of childrenOf(abstract, "w:lvl")) {
        levels[numberAttr(level, "w:ilvl") ?? levels.length] = {
          start: numberAttr(child(level, "w:start"), "w:val") ?? 1,
          format: attr(child(level, "w:numFmt"), "w:val") ?? "decimal",
          text: attr(child(level, "w:lvlText"), "w:val") ?? "",
          para: styles.paraProps(child(level, "w:pPr")),
          run: styles.runProps(child(level, "w:rPr")),
        };
      }
      this.#levels.set(attr(abstract, "w:abstractNumId") ?? "", levels);
    }
    for (const num of childrenOf(root, "w:num")) {
      const id = attr(num, "w:numId") ?? "";
      this.#abstractOf.set(id, attr(child(num, "w:abstractNumId"), "w:val") ?? "");
      const starts = new Map<number, number>();
      for (const override of childrenOf(num, "w:lvlOverride")) {
        const start = numberAttr(child(override, "w:startOverride"), "w:val");
        if (start !== undefined) starts.set(numberAttr(override, "w:ilvl") ?? 0, start);
      }
      this.#starts.set(id, starts);
    }
  }

  /** Counts one more paragraph of a list, and says what stands before it. */
  next(numId: string, level: number): { text: string; level: ListLevel } | undefined {
    const levels = this.#levels.get(this.#abstractOf.get(numId) ?? "");
    const here = levels?.[level];
    if (levels === undefined || here === undefined) return undefined;
    // Lists that share a definition count together unless one starts over.
    const starts = this.#starts.get(numId);
    const key =
      starts !== undefined && starts.size > 0
        ? `num:${numId}`
        : `abstract:${this.#abstractOf.get(numId)}`;
    const counts = this.#counts.get(key) ?? [];
    this.#counts.set(key, counts);
    counts[level] = (counts[level] ?? (starts?.get(level) ?? here.start) - 1) + 1;
    counts.length = level + 1;
    if (here.format === "bullet") {
      return { text: bulletGlyph(here.text, here.run.font), level: here };
    }
    const text = here.text.replace(/%(\d)/gu, (_, digit: string) => {
      const at = Number(digit) - 1;
      const other = levels[at];
      return formatCount(counts[at] ?? other?.start ?? 1, other?.format ?? "decimal");
    });
    return { text, level: here };
  }
}

interface Section {
  width: number;
  height: number;
  margin: OfficePage["margin"];
  header: { default?: string; first?: string };
  footer: { default?: string; first?: string };
  titlePage: boolean;
  continuous: boolean;
}

interface NoteRef {
  readonly kind: OfficeNote["kind"];
  readonly id: string;
}

/** One block of the flow, with what pagination needs to know of it. */
interface Flow {
  block: OfficeBlock;
  breakBefore: boolean;
  height: number;
  /** A table's rows, each with its height and whether Word last broke a page before it. */
  rows?: ReadonlyArray<{
    readonly height: number;
    readonly breakBefore: boolean;
    readonly start: number | undefined;
  }>;
  start: number | undefined;
  refs: ReadonlyArray<NoteRef>;
  section?: XmlNode;
}

interface Walk {
  readonly part: ReadPart;
  readonly width: number;
  /** What the table a paragraph stands in says of its paragraphs and runs. */
  readonly tablePara?: ParaProps | undefined;
  readonly tableRun?: RunProps | undefined;
}

const TEXT_TAGS = new Set(["w:t", "w:delText", "w:instrText"]);
const DRAWN = new Set([
  "pic:pic",
  "w:txbxContent",
  "c:chart",
  "dgm:relIds",
  "v:imagedata",
  "o:OLEObject",
]);
const OPAQUE = new Set(["w:txbxContent"]);

class DocumentReader {
  readonly styles: Styles;
  readonly numbering: Numbering;
  readonly table = new StyleTable();
  readonly palette: Palette;
  hinted = false;
  /** Where every stretch of text that was drawn starts, by part. */
  readonly seen = new Map<string, Set<number>>();
  /** The charts and diagram drawings the document refers to, by part. */
  linked: ReadonlyMap<string, ReadPart> = new Map();
  /** The drawing a diagram's data is shown as, by the data's part. */
  drawings: ReadonlyMap<string, string> = new Map();
  #marks = { footnote: 0, endnote: 0, comment: 0 };
  readonly marks = new Map<string, string>();

  constructor(styles: Styles, numbering: Numbering) {
    this.styles = styles;
    this.numbering = numbering;
    this.palette = { theme: styles.theme, map: new Map() };
  }

  markOf(ref: NoteRef): string {
    const key = `${ref.kind}:${ref.id}`;
    const known = this.marks.get(key);
    if (known !== undefined) return known;
    this.#marks[ref.kind] += 1;
    const count = this.#marks[ref.kind];
    const mark = ref.kind === "endnote" ? formatCount(count, "lowerRoman") : String(count);
    this.marks.set(key, mark);
    return mark;
  }

  style(props: RunProps, text: string, extra: Partial<OfficeTextStyle> = {}): number {
    const complex = props.rtl === true || hasRtlLetters(text);
    const pick = <Value>(plain: Value | undefined, other: Value | undefined) =>
      complex ? (other ?? plain) : plain;
    return this.table.of(
      compact({
        font: pick(props.font, props.fontComplex),
        size: pick(props.size, props.sizeComplex),
        bold: pick(props.bold, props.boldComplex) === true ? true : undefined,
        italic: pick(props.italic, props.italicComplex) === true ? true : undefined,
        underline: props.underline === true ? true : undefined,
        strike: props.strike === true ? true : undefined,
        color: props.color,
        highlight: props.highlight,
        position: props.position,
        caps: props.caps === true ? true : undefined,
        ...extra,
      }),
    );
  }

  blocks(nodes: ReadonlyArray<XmlNode>, walk: Walk): Array<Flow> {
    const flows: Array<Flow> = [];
    for (const node of nodes) {
      if (node.tag === "w:p") flows.push(...this.paragraph(node, walk));
      else if (node.tag === "w:tbl") flows.push(this.tableOf(node, walk));
      else if (node.tag === "mc:AlternateContent") {
        flows.push(...this.blocks(child(node, "mc:Choice")?.children ?? [], walk));
      } else if (
        node.tag !== "w:sectPr" &&
        node.tag !== "w:tcPr" &&
        node.tag !== "w:tblPr" &&
        node.children.length > 0
      ) {
        // A wrapper this file does not know (a content control, custom XML): its blocks stand.
        flows.push(...this.blocks(node.children, walk));
      }
    }
    return flows;
  }

  paragraph(node: XmlNode, walk: Walk): Array<Flow> {
    const { styles } = this;
    const pPr = child(node, "w:pPr");
    const style = styles.paragraph(
      attr(child(pPr, "w:pStyle"), "w:val") ?? styles.defaultParagraph,
    );
    const direct = styles.paraProps(pPr);
    let para: ParaProps = { ...styles.paraDefaults, ...walk.tablePara, ...style.para };
    const baseRun: RunProps = { ...styles.runDefaults, ...walk.tableRun, ...style.run };
    const numId = direct.numId ?? para.numId;
    let marker: { text: string; run: RunProps } | undefined;
    if (numId !== undefined && numId !== "0") {
      const counted = this.numbering.next(numId, direct.level ?? para.level ?? 0);
      if (counted !== undefined) {
        para = { ...para, ...counted.level.para };
        const { font: _symbolFont, ...levelRun } = counted.level.run;
        marker = {
          text: counted.text,
          run: {
            ...baseRun,
            ...(counted.level.format === "bullet" ? levelRun : counted.level.run),
          },
        };
      }
    }
    para = { ...para, ...direct };
    const markRun = { ...baseRun, ...styles.runProps(child(pPr, "w:rPr")) };
    const size = markRun.size ?? 10;
    const available = Math.max(72, walk.width - (para.start ?? 0) - (para.end ?? 0));

    const flows: Array<Flow> = [];
    const boxes: Array<Flow> = [];
    let piece = {
      inlines: [] as Array<OfficeInline>,
      ink: 0,
      breaks: 0,
      tall: 0,
      tabs: false,
      start: undefined as number | undefined,
      refs: [] as Array<NoteRef>,
      breakBefore: para.pageBreakBefore === true,
      continued: false,
    };
    const flush = (last: boolean) => {
      const lineHeight = para.lineExact ?? size * 1.2 * (para.line ?? 1);
      const lines = 1 + piece.breaks + Math.floor(piece.ink / available);
      const before = piece.continued ? 0 : (para.before ?? 0);
      const after = last ? (para.after ?? 0) : 0;
      const first = piece.continued ? 0 : (para.first ?? 0);
      const block: OfficeParagraph = compact({
        type: "paragraph" as const,
        align: para.align === "start" ? undefined : para.align,
        rtl: para.rtl === true ? true : undefined,
        indent:
          (para.start ?? 0) !== 0 || (para.end ?? 0) !== 0 || first !== 0
            ? { start: para.start ?? 0, end: para.end ?? 0, first }
            : undefined,
        before: before === 0 ? undefined : before,
        after: after === 0 ? undefined : after,
        line: para.lineExact === undefined && para.line !== undefined ? para.line : undefined,
        lineExact: para.lineExact,
        marker:
          marker === undefined || piece.continued
            ? undefined
            : { text: marker.text, style: this.style(marker.run, marker.text) },
        fill: para.fill,
        borders:
          para.borders === undefined || Object.keys(para.borders).length === 0
            ? undefined
            : para.borders,
        spread: para.spread === true && piece.tabs ? true : undefined,
        style: this.style(markRun, ""),
        inlines: piece.inlines,
      });
      flows.push({
        block,
        breakBefore: piece.breakBefore,
        height: lines * lineHeight + piece.tall + before + after,
        start: piece.start,
        refs: piece.refs,
      });
    };
    const breakPage = () => {
      // A break before anything is drawn moves the whole paragraph; one inside it cuts it in two.
      if (piece.inlines.length === 0) {
        piece.breakBefore = true;
        return;
      }
      flush(false);
      piece = {
        ...piece,
        inlines: [],
        ink: 0,
        breaks: 0,
        tall: 0,
        tabs: false,
        start: undefined,
        refs: [],
        breakBefore: true,
        continued: true,
      };
    };

    const text = (
      element: XmlNode,
      props: RunProps,
      extra: { quiet?: "code" | "copy" | "hidden"; deleted?: boolean } = {},
    ) => {
      const place = walk.part.textAt.get(element.contentStart);
      if (place === undefined || place.length === 0) return;
      const words = walk.part.text.slice(place.at, place.at + place.length);
      let seen = this.seen.get(walk.part.name);
      if (seen === undefined) this.seen.set(walk.part.name, (seen = new Set()));
      seen.add(place.at);
      const quiet = extra.quiet ?? (props.hidden === true ? "hidden" : undefined);
      piece.inlines.push(
        compact({
          type: "text" as const,
          start: place.at,
          end: place.at + place.length,
          style: this.style(props, words),
          quiet,
          deleted: extra.deleted === true ? true : undefined,
        }),
      );
      piece.start ??= place.at;
      if (quiet === undefined) {
        const wide = props.bold === true || props.caps === true ? 0.58 : 0.5;
        piece.ink += words.length * (props.size ?? 10) * wide;
      }
    };
    const fixed = (words: string, props: RunProps, extra: Partial<OfficeTextStyle> = {}) => {
      if (words === "") return;
      piece.inlines.push({ type: "static", text: words, style: this.style(props, words, extra) });
    };
    const copies = (within: XmlNode | undefined, props: RunProps) => {
      for (const element of findAll(within, TEXT_TAGS)) text(element, props, { quiet: "copy" });
    };

    const drawing = (within: XmlNode) => {
      const extent = findFirst(within, "wp:extent");
      const shape = findFirst(within, "v:shape") ?? findFirst(within, "v:rect");
      const sizeIn = (rule: string) =>
        lengthOf(
          new RegExp(`(?:^|;)\\s*${rule}\\s*:\\s*([^;]+)`, "u").exec(
            attr(shape, "style") ?? "",
          )?.[1],
        );
      const frame = {
        width: pointsOf(numberAttr(extent, "cx") ?? 0) || sizeIn("width") || 144,
        height: pointsOf(numberAttr(extent, "cy") ?? 0) || sizeIn("height") || 96,
      };
      const drawn = findAll(within, DRAWN, OPAQUE);
      const pictures = drawn.filter(
        (entry) => entry.tag === "pic:pic" || entry.tag === "v:imagedata",
      );
      const picture = (
        media: string | null,
        sized: { width: number; height: number },
        label?: "chart" | "diagram" | "object",
      ) => {
        piece.inlines.push(compact({ type: "picture" as const, media, ...sized, label }));
        if (sized.height > size * 2) piece.tall += sized.height;
      };
      for (const entry of drawn) {
        if (entry.tag === "pic:pic") {
          const own = descend(entry, "pic:spPr", "a:xfrm", "a:ext");
          const sized =
            pictures.length > 1 && own !== undefined
              ? {
                  width: pointsOf(numberAttr(own, "cx") ?? 0),
                  height: pointsOf(numberAttr(own, "cy") ?? 0),
                }
              : frame;
          picture(mediaOf(findFirst(entry, "a:blip"), walk.part.relations), sized);
        } else if (entry.tag === "v:imagedata") {
          const relation = walk.part.relations.get(attr(entry, "r:id") ?? "");
          picture(relation === undefined || relation.external ? null : relation.target, frame);
        } else if (entry.tag === "c:chart") {
          const part = this.linked.get(
            walk.part.relations.get(attr(entry, "r:id") ?? "")?.target ?? "",
          );
          const chart = part === undefined ? undefined : readChart(part, this.palette);
          if (chart === undefined) picture(null, frame, "chart");
          else {
            piece.inlines.push({ type: "chart", ...frame, chart });
            if (frame.height > size * 2) piece.tall += frame.height;
          }
        } else if (entry.tag === "dgm:relIds") {
          const shown = this.linked.get(
            this.drawings.get(walk.part.relations.get(attr(entry, "r:dm") ?? "")?.target ?? "") ??
              "",
          );
          // A diagram is set as the words on it, in a frame of its width.
          const lines = shown === undefined ? [] : plainLines(shown, this.table.of({ size: 11 }));
          if (shown === undefined || lines.length === 0) picture(null, frame, "diagram");
          else {
            this.seen.set(shown.name, new Set([...shown.textAt.values()].map((place) => place.at)));
            boxes.push({
              block: {
                type: "box",
                part: shown.name,
                width: frame.width,
                border: { width: 0.75, color: "#bfbfbf" },
                blocks: lines,
              },
              breakBefore: false,
              height: lines.length * 16 + 8,
              start: undefined,
              refs: [],
            });
          }
        } else if (entry.tag === "o:OLEObject") {
          if (pictures.length === 0) picture(null, frame, "object");
        } else {
          const look = findFirst(within, "wps:spPr");
          const fill = fillIn(look, this.palette, walk.part.relations);
          const line = lineIn(child(look, "a:ln"), this.palette);
          const inner = this.blocks(entry.children, { ...walk, width: frame.width });
          const box: OfficeBox = compact({
            type: "box" as const,
            width: frame.width,
            fill: fill?.type === "solid" ? fill.color : undefined,
            border: line === null ? undefined : (line ?? { width: 0.75, color: "#7f7f7f" }),
            blocks: inner.map((flow) => flow.block),
          });
          boxes.push({
            block: box,
            breakBefore: false,
            height: inner.reduce((sum, flow) => sum + flow.height, 8),
            start: inner.find((flow) => flow.start !== undefined)?.start,
            refs: inner.flatMap((flow) => flow.refs),
          });
        }
      }
    };

    const runChildren = (nodes: ReadonlyArray<XmlNode>, props: RunProps, deleted: boolean) => {
      for (const element of nodes) {
        switch (element.tag) {
          case "w:rPr":
            break;
          case "w:t":
            text(element, props, { deleted });
            break;
          case "w:delText":
            text(element, props, { deleted: true });
            break;
          case "w:instrText":
            text(element, props, { quiet: "code" });
            break;
          case "w:tab":
          case "w:ptab":
            piece.inlines.push({ type: "tab" });
            piece.tabs = true;
            piece.ink += 36;
            break;
          case "w:br": {
            const kind = attr(element, "w:type");
            if (kind === "page" || kind === "column") breakPage();
            else {
              piece.inlines.push({ type: "break" });
              piece.breaks += 1;
            }
            break;
          }
          case "w:cr":
            piece.inlines.push({ type: "break" });
            piece.breaks += 1;
            break;
          case "w:lastRenderedPageBreak":
            this.hinted = true;
            breakPage();
            break;
          case "w:drawing":
          case "w:pict":
          case "w:object":
            drawing(element);
            break;
          case "mc:AlternateContent":
            runChildren(child(element, "mc:Choice")?.children ?? [], props, deleted);
            copies(child(element, "mc:Fallback"), props);
            break;
          case "w:footnoteReference":
          case "w:endnoteReference":
          case "w:commentReference": {
            const ref: NoteRef = {
              kind:
                element.tag === "w:footnoteReference"
                  ? "footnote"
                  : element.tag === "w:endnoteReference"
                    ? "endnote"
                    : "comment",
              id: attr(element, "w:id") ?? "",
            };
            piece.refs.push(ref);
            const mark = this.markOf(ref);
            fixed(ref.kind === "comment" ? `[${mark}]` : mark, props, { position: "super" });
            break;
          }
          case "w:sym": {
            const code = Number.parseInt(attr(element, "w:char") ?? "", 16);
            if (Number.isFinite(code)) {
              fixed(bulletGlyph(String.fromCodePoint(code), attr(element, "w:font")), props);
            }
            break;
          }
          case "w:noBreakHyphen":
            fixed("‑", props);
            break;
          default:
            // Whatever else a run holds, its text is in the part and is not left off the page.
            for (const found of findAll(element, TEXT_TAGS)) text(found, props, { deleted });
        }
      }
    };

    const inline = (nodes: ReadonlyArray<XmlNode>, deleted: boolean) => {
      for (const element of nodes) {
        if (element.tag === "w:pPr") continue;
        if (element.tag === "w:r") {
          const rPr = child(element, "w:rPr");
          const props = {
            ...baseRun,
            ...styles.character(attr(child(rPr, "w:rStyle"), "w:val")),
            ...styles.runProps(rPr),
          };
          runChildren(element.children, props, deleted);
        } else if (element.tag === "mc:AlternateContent") {
          inline(child(element, "mc:Choice")?.children ?? [], deleted);
          copies(child(element, "mc:Fallback"), baseRun);
        } else if (element.tag === "w:del" || element.tag === "w:moveFrom") {
          inline(element.children, true);
        } else if (TEXT_TAGS.has(element.tag)) text(element, baseRun, { deleted });
        else inline(element.children, deleted);
      }
    };

    inline(node.children, false);
    flush(true);
    // A text box is set after the paragraph it is anchored in.
    flows.push(...boxes);
    const section = child(pPr, "w:sectPr");
    if (section !== undefined) (flows.at(-1) as Flow).section = section;
    return flows;
  }

  tableOf(node: XmlNode, walk: Walk): Flow {
    const { styles } = this;
    const tblPr = child(node, "w:tblPr");
    const style = styles.table(attr(child(tblPr, "w:tblStyle"), "w:val") ?? styles.defaultTable);
    const borders: Edges = { ...style.borders, ...styles.edges(child(tblPr, "w:tblBorders")) };
    const padding = styles.padding(child(tblPr, "w:tblCellMar"), [...style.padding]);
    const look = child(tblPr, "w:tblLook");
    const bits = Number.parseInt(attr(look, "w:val") ?? "", 16);
    const flag = (name: string, bit: number, fallback: boolean): boolean => {
      const stated = attr(look, name);
      if (stated !== undefined) return stated === "1" || stated === "true";
      return Number.isFinite(bits) ? (bits & bit) !== 0 : fallback;
    };
    const wants = {
      firstRow: flag("w:firstRow", 0x20, look !== undefined),
      lastRow: flag("w:lastRow", 0x40, false),
      firstCol: flag("w:firstColumn", 0x80, false),
      bands: !flag("w:noHBand", 0x200, false),
    };
    const rowNodes = findAll(node, new Set(["w:tr"]), new Set(["w:tc"]));
    const cellsOf = (row: XmlNode) => findAll(row, new Set(["w:tc"]), new Set(["w:tc"]));
    const grid = childrenOf(child(node, "w:tblGrid"), "w:gridCol").map(
      (column) => twips(column, "w:w") ?? 0,
    );
    const widest = rowNodes.reduce(
      (most, row) =>
        Math.max(
          most,
          cellsOf(row).reduce(
            (sum, cell) => sum + (numberAttr(descend(cell, "w:tcPr", "w:gridSpan"), "w:val") ?? 1),
            0,
          ),
        ),
      1,
    );
    const columns =
      grid.length > 0 && grid.every((width) => width > 0)
        ? grid
        : Array.from({ length: widest }, () => walk.width / widest);

    const rows: Array<{ height?: number; cells: Array<OfficeCell> }> = [];
    const measured: Array<{ height: number; breakBefore: boolean; start: number | undefined }> = [];
    const open = new Map<number, { cell: { rowSpan?: number; blocks: Array<OfficeBlock> } }>();
    const refs: Array<NoteRef> = [];
    let start: number | undefined;

    rowNodes.forEach((rowNode, rowIndex) => {
      const trPr = child(rowNode, "w:trPr");
      const stated = twips(child(trPr, "w:trHeight"), "w:val");
      const banded = wants.bands && (rowIndex - (wants.firstRow ? 1 : 0)) % 2 === 0;
      const cells: Array<OfficeCell> = [];
      let column = numberAttr(child(trPr, "w:gridBefore"), "w:val") ?? 0;
      let tallest = 0;
      let broke = false;
      let rowStart: number | undefined;
      const cellNodes = cellsOf(rowNode);
      cellNodes.forEach((cellNode, cellIndex) => {
        const tcPr = child(cellNode, "w:tcPr");
        const span = numberAttr(child(tcPr, "w:gridSpan"), "w:val") ?? 1;
        const at = column;
        column += span;
        const conditions = [
          banded && !(wants.firstRow && rowIndex === 0) ? "band1Horz" : "",
          wants.firstCol && at === 0 ? "firstCol" : "",
          wants.lastRow && rowIndex === rowNodes.length - 1 ? "lastRow" : "",
          wants.firstRow && rowIndex === 0 ? "firstRow" : "",
        ];
        const looks = [style.cell, ...conditions.map((name) => style.when.get(name) ?? {})];
        const own = styles.cellLook(tcPr);
        const fill = [...looks, own].reduce<string | undefined>(
          (value, next) => next.fill ?? value,
          undefined,
        );
        const tableRun: RunProps = { ...walk.tableRun };
        for (const look of looks) Object.assign(tableRun, look.run);
        const edge = (side: "top" | "bottom" | "start" | "end"): OfficeBorder | undefined => {
          const outer =
            side === "top"
              ? rowIndex === 0
              : side === "bottom"
                ? rowIndex === rowNodes.length - 1
                : side === "start"
                  ? at === 0
                  : cellIndex === cellNodes.length - 1;
          const inner = side === "top" || side === "bottom" ? "insideH" : "insideV";
          let value: Edge = outer ? borders[side] : borders[inner];
          for (const next of [...looks, own]) {
            const stated = next.borders?.[side] ?? (outer ? undefined : next.borders?.[inner]);
            if (stated !== undefined) value = stated;
          }
          return value ?? undefined;
        };
        const width = columns.slice(at, at + span).reduce((sum, value) => sum + value, 0);
        const inner = this.blocks(cellNode.children, {
          part: walk.part,
          width: Math.max(36, width - padding[1] - padding[3]),
          tablePara: { ...walk.tablePara, ...style.para },
          tableRun,
        });
        rowStart ??= inner.find((flow) => flow.start !== undefined)?.start;
        start ??= rowStart;
        refs.push(...inner.flatMap((flow) => flow.refs));
        broke ||= inner.some((flow) => flow.breakBefore);
        tallest = Math.max(
          tallest,
          inner.reduce((sum, flow) => sum + flow.height, padding[0] + padding[2]),
        );
        const blocks = inner.map((flow) => flow.block);
        const merge = child(tcPr, "w:vMerge");
        if (merge !== undefined && attr(merge, "w:val") !== "restart") {
          const above = open.get(at);
          if (above !== undefined) {
            above.cell.rowSpan = (above.cell.rowSpan ?? 1) + 1;
            // Text in a merged-away cell is still in the file: it joins the cell that shows.
            if (inner.some((flow) => flow.start !== undefined)) above.cell.blocks.push(...blocks);
            return;
          }
        }
        const valign = attr(child(tcPr, "w:vAlign"), "w:val");
        const ownPadding = styles.padding(child(tcPr, "w:tcMar"), [...padding]);
        const top = edge("top");
        const bottom = edge("bottom");
        const startEdge = edge("start");
        const endEdge = edge("end");
        const cell = compact({
          span: span > 1 ? span : undefined,
          rowSpan: undefined as number | undefined,
          fill,
          borders:
            top || bottom || startEdge || endEdge
              ? compact({ top, bottom, start: startEdge, end: endEdge })
              : undefined,
          valign:
            valign === "center"
              ? ("middle" as const)
              : valign === "bottom"
                ? ("bottom" as const)
                : undefined,
          padding: ownPadding as [number, number, number, number],
          blocks,
        });
        if (merge !== undefined) open.set(at, { cell });
        else open.delete(at);
        cells.push(cell);
      });
      rows.push(compact({ height: stated, cells }));
      measured.push({
        height: Math.max(tallest, stated ?? 0),
        breakBefore: broke && rowIndex > 0,
        start: rowStart,
      });
    });

    const align = attr(child(tblPr, "w:jc"), "w:val");
    const block: OfficeTable = compact({
      type: "table" as const,
      rtl:
        child(tblPr, "w:bidiVisual") !== undefined && isOn(child(tblPr, "w:bidiVisual") as XmlNode)
          ? true
          : undefined,
      align:
        align === "center"
          ? ("center" as const)
          : align === "right" || align === "end"
            ? ("end" as const)
            : undefined,
      indent: twips(child(tblPr, "w:tblInd"), "w:w") || undefined,
      columns,
      rows,
    });
    return {
      block,
      breakBefore: false,
      height: measured.reduce((sum, row) => sum + row.height, 0),
      rows: measured,
      start,
      refs,
    };
  }
}

const sectionOf = (
  node: XmlNode | undefined,
  relations: ReadPart["relations"],
  before: Section | undefined,
): Section => {
  const size = child(node, "w:pgSz");
  const margin = child(node, "w:pgMar");
  const named = (tag: string, fallback: Section["header"] | undefined) => {
    const found: Section["header"] = {};
    for (const reference of childrenOf(node, tag)) {
      const target = relations.get(attr(reference, "r:id") ?? "")?.target;
      const type = attr(reference, "w:type") ?? "default";
      if (target !== undefined && (type === "default" || type === "first")) found[type] = target;
    }
    // A section that names no header of its own carries on with the one before it.
    return Object.keys(found).length > 0 ? found : { ...fallback };
  };
  return {
    width: twips(size, "w:w") ?? 612,
    height: twips(size, "w:h") ?? 792,
    margin: {
      top: Math.abs(twips(margin, "w:top") ?? 72),
      end: twips(margin, "w:right") ?? 72,
      bottom: Math.abs(twips(margin, "w:bottom") ?? 72),
      start: twips(margin, "w:left") ?? 72,
      header: twips(margin, "w:header") ?? 36,
      footer: twips(margin, "w:footer") ?? 36,
    },
    header: named("w:headerReference", before?.header),
    footer: named("w:footerReference", before?.footer),
    titlePage: child(node, "w:titlePg") !== undefined,
    continuous: attr(child(node, "w:type"), "w:val") === "continuous",
  };
};

const NOTE_PARTS = {
  footnote: { part: "word/footnotes.xml", root: "w:footnotes", tag: "w:footnote" },
  endnote: { part: "word/endnotes.xml", root: "w:endnotes", tag: "w:endnote" },
  comment: { part: "word/comments.xml", root: "w:comments", tag: "w:comment" },
} as const;

/** `texts` names every part of the file that holds text. */
export const openDocxLayout = async (
  zip: JSZip,
  texts: ReadonlyArray<{ readonly name: string }> = [],
): Promise<OfficeLayout> => {
  const linking = new Map<string, Promise<void>>();
  const linked = new Map<string, ReadPart>();
  const drawings = new Map<string, string>();
  /** Reads the charts and diagrams a part refers to, before the part itself is laid out. */
  const link = async (part: ReadPart): Promise<void> => {
    for (const relation of part.relations.values()) {
      const kind = relation.external
        ? undefined
        : relation.type === "chart" || relation.type === "diagramDrawing"
          ? "drawn"
          : relation.type === "diagramData"
            ? "data"
            : undefined;
      if (kind === undefined) continue;
      let loading = linking.get(relation.target);
      if (loading === undefined) {
        loading = openPart(
          zip,
          relation.target,
          relation.type === "chart" ? CHART_GRAMMAR : SLIDE_GRAMMAR,
        ).then((opened) => {
          if (opened === undefined) return;
          if (kind === "drawn") linked.set(relation.target, opened);
          else {
            const id = /<dsp:dataModelExt\b[^>]*\brelId\s*=\s*"([^"]*)"/u.exec(opened.xml)?.[1];
            const drawing = part.relations.get(id ?? "");
            if (drawing?.type === "diagramDrawing") drawings.set(relation.target, drawing.target);
          }
        });
        linking.set(relation.target, loading);
      }
      await loading;
    }
  };
  const open = async (name: string) => {
    const part = await openPart(zip, name, docxFormat.grammar);
    if (part !== undefined) await link(part);
    return part;
  };
  const body = await open(BODY);
  if (body === undefined) throw new Error("The document has no body.");
  const themeName = [...body.relations.values()].find((relation) => relation.type === "theme");
  const theme = readTheme(await readPart(zip, themeName?.target ?? "word/theme/theme1.xml"));
  const styles = new Styles(await readPart(zip, "word/styles.xml"), theme);
  const reader = new DocumentReader(
    styles,
    new Numbering(await readPart(zip, "word/numbering.xml"), styles),
  );

  reader.linked = linked;
  reader.drawings = drawings;

  const root = descend(body.root, "w:document", "w:body");
  const closing = sectionOf(child(root, "w:sectPr"), body.relations, undefined);
  const flows = reader.blocks(root?.children ?? [], {
    part: body,
    width: closing.width - closing.margin.start - closing.margin.end,
  });
  const sections: Array<Section> = [];
  for (const flow of flows) {
    if (flow.section !== undefined)
      sections.push(sectionOf(flow.section, body.relations, sections.at(-1)));
  }
  sections.push(sectionOf(child(root, "w:sectPr"), body.relations, sections.at(-1)));

  interface Draft {
    section: Section;
    firstOfSection: boolean;
    blocks: Array<OfficeBlock>;
    refs: Array<NoteRef>;
    start: number | undefined;
    filled: number;
  }
  const drafts: Array<Draft> = [];
  let sectionIndex = 0;
  let current: Draft | undefined;
  const turn = (firstOfSection = false): Draft => {
    current = {
      section: sections[sectionIndex] as Section,
      firstOfSection,
      blocks: [],
      refs: [],
      start: undefined,
      filled: 0,
    };
    drafts.push(current);
    return current;
  };
  turn(true);
  // Where Word wrote its own page breaks down they are the truth, and the estimate only steps
  // in for a stretch far too long to be one page.
  const slack = reader.hinted ? 1.6 : 1;
  let startSection = false;
  for (const flow of flows) {
    let page = current as Draft;
    const room =
      (page.section.height - page.section.margin.top - page.section.margin.bottom) * slack;
    if (startSection) {
      page = turn(true);
      startSection = false;
    } else if (page.blocks.length > 0 && (flow.breakBefore || page.filled + flow.height > room)) {
      // A table that does not fit is cut between its rows below; anything else moves whole.
      if (flow.rows === undefined || flow.breakBefore) page = turn();
    }
    // A table says where each of its rows starts, as each row finds its page below.
    if (flow.rows === undefined) page.start ??= flow.start;
    page.refs.push(...flow.refs);
    if (flow.rows !== undefined && flow.block.type === "table") {
      const table = flow.block;
      let from = 0;
      const cut = (to: number) => {
        if (to > from) page.blocks.push({ ...table, rows: table.rows.slice(from, to) });
        from = to;
      };
      flow.rows.forEach((row, index) => {
        const pageRoom =
          (page.section.height - page.section.margin.top - page.section.margin.bottom) * slack;
        if (index > from && (row.breakBefore || page.filled + row.height > pageRoom)) {
          cut(index);
          page = turn();
        } else if (
          index === from &&
          page.blocks.length > 0 &&
          page.filled + row.height > pageRoom
        ) {
          page = turn();
        }
        // A page a table runs onto starts at the first of the table's text it shows.
        page.start ??= row.start;
        page.filled += row.height;
      });
      cut(table.rows.length);
    } else {
      page.blocks.push(flow.block);
      page.filled += flow.height;
    }
    if (flow.section !== undefined) {
      sectionIndex = Math.min(sectionIndex + 1, sections.length - 1);
      if ((sections[sectionIndex] as Section).continuous)
        (current as Draft).section = sections[sectionIndex] as Section;
      else startSection = true;
    }
  }

  // Text of a part that nothing drew (a picture's description, a comment's author) is kept at
  // the part's end: it shows where it is marked.
  const missedIn = (part: ReadPart): ReadonlyArray<OfficeBlock> => {
    const drawn = reader.seen.get(part.name);
    const missed = [...part.textAt.values()].filter(
      (place) => place.length > 0 && drawn?.has(place.at) !== true,
    );
    if (missed.length === 0) return [];
    const plain = reader.table.of({ size: 10 });
    return [
      {
        type: "paragraph",
        style: plain,
        inlines: missed.map((place) => ({
          type: "text",
          start: place.at,
          end: place.at + place.length,
          style: plain,
          quiet: "copy",
        })),
      },
    ];
  };
  (current as Draft).blocks.push(...missedIn(body));

  // Footnotes, endnotes and comments: each on the page that refers to it.
  const noteParts = new Map<OfficeNote["kind"], ReadPart>();
  const notes = new Map<string, { note: OfficeNote; place: OfficePlace }>();
  for (const kind of ["footnote", "endnote", "comment"] as const) {
    const spec = NOTE_PARTS[kind];
    const part = await open(spec.part);
    if (part === undefined) continue;
    noteParts.set(kind, part);
    for (const node of childrenOf(child(part.root, spec.root), spec.tag)) {
      const type = attr(node, "w:type");
      if (type !== undefined && type !== "normal") continue;
      const id = attr(node, "w:id") ?? "";
      const inner = reader.blocks(node.children, { part, width: closing.width - 144 });
      const start = inner.find((flow) => flow.start !== undefined)?.start;
      if (start === undefined) continue;
      notes.set(`${kind}:${id}`, {
        note: { part: part.name, kind, mark: "", blocks: inner.map((flow) => flow.block) },
        place: { part: part.name, start, end: part.text.length },
      });
    }
  }
  for (const part of noteParts.values()) {
    const last = [...notes.values()].findLast((found) => found.place.part === part.name);
    if (last !== undefined) (last.note.blocks as Array<OfficeBlock>).push(...missedIn(part));
    // The stretch a note's place covers runs to the next note, so no character between is lost.
    const here = [...notes.values()].filter((found) => found.place.part === part.name);
    here.sort((left, right) => left.place.start - right.place.start);
    here.forEach((found, index) => {
      const next = here[index + 1];
      (found as { place: OfficePlace }).place = {
        ...found.place,
        start: index === 0 ? 0 : found.place.start,
        end: next === undefined ? part.text.length : next.place.start,
      };
    });
  }

  const placed = new Set<string>();
  const pageNotes = drafts.map((draft) =>
    draft.refs.flatMap((ref) => {
      const key = `${ref.kind}:${ref.id}`;
      const found = notes.get(key);
      if (found === undefined || placed.has(key) || ref.kind === "endnote") return [];
      placed.add(key);
      return [{ ...found, note: { ...found.note, mark: reader.markOf(ref) } }];
    }),
  );
  // Endnotes stand at the document's end, and so does any note nothing refers to.
  const lastNotes = pageNotes.at(-1) as Array<{ note: OfficeNote; place: OfficePlace }>;
  for (const [key, found] of notes) {
    if (placed.has(key)) continue;
    const [kind, id = ""] = key.split(":") as [OfficeNote["kind"], string?];
    const referred = reader.marks.has(key);
    lastNotes.push({
      ...found,
      note: { ...found.note, mark: referred ? reader.markOf({ kind, id }) : "" },
    });
  }
  const partBlocks = new Map<string, Promise<ReadonlyArray<OfficeBlock> | undefined>>();
  const lengths = new Map<string, number>();
  const blocksOf = (name: string) => {
    let blocks = partBlocks.get(name);
    if (blocks === undefined) {
      blocks = open(name).then((part) => {
        const top =
          part === undefined ? undefined : (child(part.root, "w:hdr") ?? child(part.root, "w:ftr"));
        if (part === undefined || top === undefined) return undefined;
        lengths.set(name, part.text.length);
        const blocks = reader
          .blocks(top.children, {
            part,
            width: closing.width - closing.margin.start - closing.margin.end,
          })
          .map((flow) => flow.block);
        return [...blocks, ...missedIn(part)];
      });
      partBlocks.set(name, blocks);
    }
    return blocks;
  };

  const pages: Array<OfficePage> = drafts.map((draft, index) => {
    const { section } = draft;
    const first = section.titlePage && draft.firstOfSection;
    return {
      index,
      part: BODY,
      width: section.width,
      height: section.height,
      margin: section.margin,
      header: (first ? section.header.first : section.header.default) ?? null,
      footer: (first ? section.footer.first : section.footer.default) ?? null,
      blocks: draft.blocks,
      notes: (pageNotes[index] ?? []).map((found) => found.note),
    };
  });
  const edges = new Set(
    pages.flatMap((page) => [page.header, page.footer]).filter((name) => name !== null),
  );
  await Promise.all([...edges].map(blocksOf));

  // Where each page's stretch of the body starts. A page with no text of its own (a picture, an
  // empty table) shows none: its stretch is empty, and the pages around it keep theirs.
  const starts: Array<number> = [];
  for (let index = drafts.length - 1; index >= 0; index -= 1) {
    starts[index] =
      index === 0 ? 0 : (drafts[index]?.start ?? starts[index + 1] ?? body.text.length);
  }
  for (let index = 1; index < starts.length; index += 1) {
    starts[index] = Math.max(starts[index] as number, starts[index - 1] as number);
  }
  /** The charts and diagrams a page shows: parts of their own, found with the page. */
  const drawnIn = (blocks: ReadonlyArray<OfficeBlock>): ReadonlyArray<string> =>
    blocks.flatMap((block) =>
      block.type === "paragraph"
        ? block.inlines.flatMap((inline) => (inline.type === "chart" ? [inline.chart.part] : []))
        : block.type === "box"
          ? [...(block.part === undefined ? [] : [block.part]), ...drawnIn(block.blocks)]
          : block.rows.flatMap((row) => row.cells.flatMap((cell) => drawnIn(cell.blocks))),
    );
  const drawnOn = pages.map((page) => [...new Set(drawnIn(page.blocks))]);
  const shown = new Set<string>([
    BODY,
    ...edges,
    ...[...noteParts.values()].map((part) => part.name),
    ...drawnOn.flat(),
  ]);
  return {
    outline: {
      type: "pages",
      pages: pages.map((page, index) => ({
        width: page.width,
        height: page.height,
        places: [
          {
            part: BODY,
            start: starts[index] as number,
            end: starts[index + 1] ?? body.text.length,
          },
          ...[page.header, page.footer].flatMap((name) =>
            name === null ? [] : [{ part: name, start: 0, end: lengths.get(name) ?? 0 }],
          ),
          ...(pageNotes[index] ?? []).map((found) => found.place),
          ...(drawnOn[index] ?? []).map((part) => ({
            part,
            start: 0,
            end: reader.linked.get(part)?.text.length ?? 0,
          })),
        ],
      })),
      loose: [
        ...new Set([
          ...partsMatching(zip, docxFormat.textParts),
          ...texts.map((part) => part.name),
        ]),
      ].filter((name) => !shown.has(name)),
    },
    shownOn: new Map(),
    piece: async (want) => {
      if (want.type === "pages") {
        const from = Math.max(0, Math.trunc(want.from));
        return {
          styles: reader.table.list,
          content: { type: "pages", pages: pages.slice(from, from + Math.max(0, want.count)) },
        };
      }
      const blocks = edges.has(want.part) ? await blocksOf(want.part) : undefined;
      return blocks === undefined
        ? undefined
        : { styles: reader.table.list, content: { type: "blocks", part: want.part, blocks } };
    },
  };
};
