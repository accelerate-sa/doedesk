import { readTheme } from "./drawingml.ts";
import { hexColor, shadeColor } from "./officeLayout.ts";
import { type openPackage, readPart } from "./ooxml.ts";
import {
  attr,
  child,
  childrenOf,
  findAll,
  findFirst,
  numberAttr,
  parseXml,
  type XmlNode,
} from "./xmlTree.ts";

/**
 * How a workbook's cells look, beside what they hold: the header's fill, bold, a column's width,
 * a number written as a date or an amount, merged cells, a sheet that runs right to left. It is
 * only for showing a sheet; what is searched and what is written stay the cells' own values.
 */

export interface SheetCellStyle {
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly color?: string;
  readonly fill?: string;
  readonly align?: "left" | "center" | "right";
}

export interface SheetLook {
  readonly rtl: boolean;
  /** A column's width in characters of the sheet's font, by its index. */
  readonly widths: ReadonlyArray<number | null>;
  readonly merges: ReadonlyArray<{
    readonly row: number;
    readonly column: number;
    readonly rows: number;
    readonly columns: number;
  }>;
  /** Number 0 is a plain cell. */
  readonly styles: ReadonlyArray<SheetCellStyle>;
  readonly rows: ReadonlyMap<
    number,
    {
      /** Each cell's style, by its number in `styles`. */
      readonly styles: ReadonlyArray<number>;
      /** A cell's value as its number format writes it, where that differs from the value. */
      readonly shown: ReadonlyArray<string | null>;
    }
  >;
}

const BUILT_IN: Readonly<Record<number, string>> = {
  1: "0",
  2: "0.00",
  3: "#,##0",
  4: "#,##0.00",
  9: "0%",
  10: "0.00%",
  14: "m/d/yyyy",
  15: "d-mmm-yy",
  16: "d-mmm",
  17: "mmm-yy",
  18: "h:mm AM/PM",
  19: "h:mm:ss AM/PM",
  20: "h:mm",
  21: "h:mm:ss",
  22: "m/d/yyyy h:mm",
  37: "#,##0",
  38: "#,##0",
  39: "#,##0.00",
  40: "#,##0.00",
  44: '"$"#,##0.00',
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const pad = (value: number): string => String(value).padStart(2, "0");

/** The part of a format that writes a positive number, without its conditions and colours. */
const positiveSection = (code: string): string =>
  (code.split(/;(?=(?:[^"]*"[^"]*")*[^"]*$)/u)[0] ?? "").replace(/\[(?!\$)[^\]]*\]/gu, "");

const bare = (section: string): string =>
  section
    .replace(/"[^"]*"/gu, "")
    .replace(/\[\$[^\]]*\]/gu, "")
    .replace(/\\./gu, "");

const DATE_TOKEN = /yyyy|yy|mmmm|mmm|mm|m|dd|d|hh|h|ss|s|AM\/PM|"[^"]*"|\\.|\[\$[^\]]*\]|./giu;

const writeDate = (serial: number, section: string): string => {
  // Day 0 is 30 December 1899: the count Excel keeps, its false leap day of 1900 included.
  const at = new Date(Date.UTC(1899, 11, 30) + Math.round(serial * 86400000));
  const tokens = section.match(DATE_TOKEN) ?? [];
  const half = tokens.some((token) => /^am\/pm$/iu.test(token));
  return tokens
    .map((token, index) => {
      const lower = token.toLowerCase();
      const hours = at.getUTCHours();
      switch (lower) {
        case "yyyy":
          return String(at.getUTCFullYear());
        case "yy":
          return pad(at.getUTCFullYear() % 100);
        case "mmmm":
        case "mmm":
          return MONTHS[at.getUTCMonth()] ?? "";
        case "mm":
        case "m": {
          // Minutes where an hour stands before it or seconds after it; a month otherwise.
          const around = [
            tokens.slice(0, index).findLast((other) => /^[a-z]/iu.test(other)),
            tokens.slice(index + 1).find((other) => /^[a-z]/iu.test(other)),
          ];
          const minutes = /^h/iu.test(around[0] ?? "") || /^s/iu.test(around[1] ?? "");
          const value = minutes ? at.getUTCMinutes() : at.getUTCMonth() + 1;
          return lower === "mm" ? pad(value) : String(value);
        }
        case "dd":
          return pad(at.getUTCDate());
        case "d":
          return String(at.getUTCDate());
        case "hh":
          return pad(half ? hours % 12 || 12 : hours);
        case "h":
          return String(half ? hours % 12 || 12 : hours);
        case "ss":
          return pad(at.getUTCSeconds());
        case "s":
          return String(at.getUTCSeconds());
        case "am/pm":
          return hours < 12 ? "AM" : "PM";
        default:
          if (token.startsWith('"')) return token.slice(1, -1);
          if (token.startsWith("\\")) return token.slice(1);
          return token.startsWith("[") ? "" : token;
      }
    })
    .join("");
};

/** A cell's number as its format writes it. Undefined where the format says nothing new. */
export const formatNumber = (value: number, code: string): string | undefined => {
  const section = positiveSection(code);
  const plain = bare(section);
  if (plain === "" || /general/iu.test(plain) || plain.includes("@")) return undefined;
  if (/[ymdhs]/iu.test(plain)) return value < 0 ? undefined : writeDate(value, section);
  if (!/[0#]/u.test(plain)) return undefined;
  const percent = plain.includes("%");
  const decimals = (/\.([0#]+)/u.exec(plain)?.[1] ?? "").length;
  const amount = Math.abs(percent ? value * 100 : value);
  const fixed = amount.toFixed(decimals);
  const [whole = "0", fraction] = fixed.split(".");
  const grouped = plain.includes(",") ? whole.replace(/\B(?=(\d{3})+(?!\d))/gu, ",") : whole;
  const digits = fraction === undefined ? grouped : `${grouped}.${fraction}`;
  // What is written around the digits: a currency's sign or letters, a unit in quotes.
  const literal = (text: string) =>
    [...text.matchAll(/"([^"]*)"|\[\$([^\]-]*)[^\]]*\]|\\(.)|([$€£¥]|\s+)/gu)]
      .map((match) => match[1] ?? match[2] ?? match[3] ?? match[4] ?? "")
      .join("");
  const first = section.search(/[0#]/u);
  const last = Math.max(section.lastIndexOf("0"), section.lastIndexOf("#"));
  const before = literal(section.slice(0, first));
  const after = literal(section.slice(last + 1));
  return `${value < 0 ? "-" : ""}${before}${digits}${percent ? "%" : ""}${after}`;
};

const THEME_ORDER = [
  "lt1",
  "dk1",
  "lt2",
  "dk2",
  "accent1",
  "accent2",
  "accent3",
  "accent4",
  "accent5",
  "accent6",
  "hlink",
  "folHlink",
];

const readStyles = (xml: string | undefined, themeXml: string | undefined) => {
  const root = xml === undefined ? undefined : child(parseXml(xml), "styleSheet");
  const theme = readTheme(themeXml);
  const colorOf = (node: XmlNode | undefined): string | undefined => {
    if (node === undefined) return undefined;
    const rgb = attr(node, "rgb");
    if (rgb !== undefined) return hexColor(rgb.slice(-6));
    const themed = numberAttr(node, "theme");
    const base = themed === undefined ? undefined : theme.colors.get(THEME_ORDER[themed] ?? "");
    if (base === undefined) return undefined;
    const tint = numberAttr(node, "tint");
    return tint === undefined ? base : shadeColor(base, tint);
  };
  const formats = new Map<number, string>(
    Object.entries(BUILT_IN).map(([id, code]) => [Number(id), code]),
  );
  for (const format of childrenOf(child(root, "numFmts"), "numFmt")) {
    const id = numberAttr(format, "numFmtId");
    const code = attr(format, "formatCode");
    if (id !== undefined && code !== undefined) formats.set(id, code);
  }
  const fonts = childrenOf(child(root, "fonts"), "font").map((font) => ({
    bold: child(font, "b") !== undefined && attr(child(font, "b"), "val") !== "0",
    italic: child(font, "i") !== undefined && attr(child(font, "i"), "val") !== "0",
    color: colorOf(child(font, "color")),
  }));
  const fills = childrenOf(child(root, "fills"), "fill").map((fill) => {
    const pattern = child(fill, "patternFill");
    return attr(pattern, "patternType") === "solid"
      ? colorOf(child(pattern, "fgColor"))
      : undefined;
  });
  return childrenOf(child(root, "cellXfs"), "xf").map((xf) => {
    const font = fonts[numberAttr(xf, "fontId") ?? 0];
    const fill = fills[numberAttr(xf, "fillId") ?? 0];
    const horizontal = attr(child(xf, "alignment"), "horizontal");
    const style: SheetCellStyle = {
      ...(font?.bold === true ? { bold: true } : {}),
      ...(font?.italic === true ? { italic: true } : {}),
      // Black ink is every cell's own: only a colour that was chosen is carried.
      ...(font?.color !== undefined && font.color !== "#000000" ? { color: font.color } : {}),
      ...(fill === undefined ? {} : { fill }),
      ...(horizontal === "center" || horizontal === "right" || horizontal === "left"
        ? { align: horizontal }
        : {}),
    };
    return { style, format: formats.get(numberAttr(xf, "numFmtId") ?? 0) };
  });
};

const columnIndexOf = (letters: string): number => {
  let index = 0;
  for (const letter of letters.toUpperCase()) index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
};

const placeOf = (reference: string): { row: number; column: number } | undefined => {
  const match = /^([A-Za-z]+)(\d+)$/u.exec(reference);
  return match === null
    ? undefined
    : { row: Number(match[2]) - 1, column: columnIndexOf(match[1] as string) };
};

export const readSheetLooks = async (
  zip: Awaited<ReturnType<typeof openPackage>>,
  sheets: ReadonlyArray<{
    readonly name: string;
    readonly xml: string;
    readonly cells: ReadonlyArray<{
      readonly row: number;
      readonly column: number;
      readonly text: string;
      readonly attributes: string;
    }>;
  }>,
): Promise<ReadonlyMap<string, SheetLook>> => {
  const formats = readStyles(
    await readPart(zip, "xl/styles.xml"),
    await readPart(zip, "xl/theme/theme1.xml"),
  );
  const looks = new Map<string, SheetLook>();
  for (const sheet of sheets) {
    const root = parseXml(sheet.xml);
    const styles: Array<SheetCellStyle> = [{}];
    const numbers = new Map<string, number>([["{}", 0]]);
    const rows = new Map<number, { styles: Array<number>; shown: Array<string | null> }>();
    for (const cell of sheet.cells) {
      const format = formats[Number(/(?:^|\s)s\s*=\s*"(\d+)"/u.exec(cell.attributes)?.[1] ?? "0")];
      if (format === undefined) continue;
      const key = JSON.stringify(format.style);
      let number = numbers.get(key);
      if (number === undefined) {
        number = styles.push(format.style) - 1;
        numbers.set(key, number);
      }
      const type = /(?:^|\s)t\s*=\s*"([^"]*)"/u.exec(cell.attributes)?.[1] ?? "n";
      const value = cell.text.trim() === "" ? Number.NaN : Number(cell.text);
      const shown =
        type === "n" && format.format !== undefined && Number.isFinite(value)
          ? formatNumber(value, format.format)
          : undefined;
      if (number === 0 && (shown === undefined || shown === cell.text)) continue;
      const row = rows.get(cell.row) ?? { styles: [], shown: [] };
      rows.set(cell.row, row);
      while (row.styles.length <= cell.column) {
        row.styles.push(0);
        row.shown.push(null);
      }
      row.styles[cell.column] = number;
      row.shown[cell.column] = shown === undefined || shown === cell.text ? null : shown;
    }
    const widths: Array<number | null> = [];
    for (const column of findAll(root, new Set(["col"]))) {
      const width = numberAttr(column, "width");
      const from = numberAttr(column, "min") ?? 1;
      // A width given to "every column to the end" is a default, not sixteen thousand columns.
      const to = Math.min(numberAttr(column, "max") ?? from, from + 255);
      if (width === undefined || attr(column, "hidden") === "1") continue;
      for (let index = from - 1; index < to; index += 1) {
        while (widths.length <= index) widths.push(null);
        widths[index] = width;
      }
    }
    const merges = findAll(root, new Set(["mergeCell"])).flatMap((merge) => {
      const [from, to] = (attr(merge, "ref") ?? "").split(":").map(placeOf);
      return from === undefined || to === undefined
        ? []
        : [
            {
              row: from.row,
              column: from.column,
              rows: to.row - from.row + 1,
              columns: to.column - from.column + 1,
            },
          ];
    });
    looks.set(sheet.name, {
      rtl: attr(findFirst(root, "sheetView"), "rightToLeft") === "1",
      widths,
      merges,
      styles,
      rows,
    });
  }
  return looks;
};
