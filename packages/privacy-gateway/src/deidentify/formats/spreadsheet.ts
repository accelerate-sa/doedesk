import { kindOfHeader } from "../../labelDetector.ts";
import type { DeidentificationMode } from "../../pseudonymizer.ts";
import type { CellsTarget, ItemTarget, LayerItem } from "../layer.ts";
import { readChart } from "./chartLayout.ts";
import { readTheme } from "./drawingml.ts";
import {
  applyToParts,
  decidesProperties,
  detectInParts,
  namedInParts,
  OFFICE_SCAN_REVISION,
} from "./office.ts";
import type { OfficeChart } from "./officeLayout.ts";
import {
  CHART_GRAMMAR,
  fitSheetName,
  PackageTexts,
  type PartText,
  WORKBOOK_PARTS,
} from "./officeParts.ts";
import {
  decodeXml,
  encodeXml,
  openPackage,
  partsMatching,
  readPart,
  scrubLinks,
  scrubProperties,
  writePackage,
} from "./ooxml.ts";
import { readSheetLooks, type SheetLook } from "./spreadsheetLook.ts";
import { openPart, readRelations } from "./xmlTree.ts";
import {
  type DeidentifyContext,
  type Detection,
  extensionOf,
  findInTexts,
  type FormatHandler,
  foundItem,
  nearestOccurrence,
  replacementFor,
  rewriteSpans,
  spanEdits,
  UnreadableDocumentError,
} from "./shared.ts";

/**
 * Spreadsheets: .csv and .xlsx. Each cell is searched with its row and its column's header in
 * view, and a person may also mark whole columns, rows or ranges. What a workbook holds beside
 * its cells (charts, text boxes, comments, the names of its sheets, formulas) is searched as
 * text. The copy keeps every sheet, with nothing of a hidden value left in the file.
 */

/** One sheet as text: a row's cells from its first column to its last filled one. */
export interface SheetModel {
  readonly name: string;
  readonly rows: ReadonlyArray<{ readonly index: number; readonly cells: ReadonlyArray<string> }>;
}

/** The name the single sheet of a .csv file goes by in a target. */
export const CSV_SHEET = "csv";

interface Csv {
  readonly bom: boolean;
  readonly delimiter: string;
  readonly newline: string;
  readonly endsWithNewline: boolean;
  readonly rows: ReadonlyArray<ReadonlyArray<string>>;
}

const delimiterOf = (text: string): string => {
  const firstLine = text.slice(0, Math.max(0, text.search(/\r?\n/u)) || text.length);
  const count = (character: string) => firstLine.split(character).length - 1;
  return [",", ";", "\t"].reduce((best, next) => (count(next) > count(best) ? next : best));
};

const parseCsv = (raw: string): Csv => {
  const bom = raw.startsWith("﻿");
  const text = bom ? raw.slice(1) : raw;
  const delimiter = delimiterOf(text);
  const rows: Array<Array<string>> = [];
  let row: Array<string> = [];
  let cell = "";
  let quoted = false;
  let index = 0;
  while (index < text.length) {
    const character = text[index] as string;
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') {
        cell += '"';
        index += 2;
      } else if (character === '"') {
        quoted = false;
        index += 1;
      } else {
        cell += character;
        index += 1;
      }
    } else if (character === '"' && cell === "") {
      quoted = true;
      index += 1;
    } else if (character === delimiter) {
      row.push(cell);
      cell = "";
      index += 1;
    } else if (character === "\n" || character === "\r") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      index += character === "\r" && text[index + 1] === "\n" ? 2 : 1;
    } else {
      cell += character;
      index += 1;
    }
  }
  const endsWithNewline = /[\r\n]$/u.test(text);
  if (!endsWithNewline && text.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return { bom, delimiter, newline: text.includes("\r\n") ? "\r\n" : "\n", endsWithNewline, rows };
};

const writeCsv = (csv: Csv, rows: ReadonlyArray<ReadonlyArray<string>>): string => {
  const needsQuotes = new RegExp(
    `["\\r\\n${csv.delimiter === "\t" ? "\\t" : csv.delimiter}]|^\\s|\\s$`,
    "u",
  );
  const body = rows
    .map((row) =>
      row
        .map((cell) => (needsQuotes.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell))
        .join(csv.delimiter),
    )
    .join(csv.newline);
  return (csv.bom ? "﻿" : "") + body + (csv.endsWithNewline ? csv.newline : "");
};

/** A sheet as lines of tab-separated cells, with where each cell stands in that text. */
const asText = (sheet: SheetModel) => {
  const cells: Array<{
    readonly row: number;
    readonly column: number;
    readonly start: number;
    readonly text: string;
  }> = [];
  let text = "";
  for (const row of sheet.rows) {
    if (text.length > 0) text += "\n";
    row.cells.forEach((cell, column) => {
      if (column > 0) text += "\t";
      // A tab or a line break inside a cell would read as the edge of one.
      const flat = cell.replace(/[\t\r\n]/gu, " ");
      cells.push({ row: row.index, column, start: text.length, text: cell });
      text += flat;
    });
  }
  return { text, cells };
};

const cellTarget = (
  sheet: string,
  row: number,
  column: number,
  span?: { readonly start: number; readonly end: number },
): CellsTarget => ({
  type: "cells",
  sheet,
  scope: "cell",
  startRow: row,
  endRow: row,
  startColumn: column,
  endColumn: column,
  ...span,
});

const keyOf = (row: number, column: number): string => `${row}:${column}`;

const detectSheets = async (
  sheets: ReadonlyArray<SheetModel>,
  context: DeidentifyContext,
  mode: DeidentificationMode,
  /** What the workbook holds beside its cells: searched with them, so a name found in one is found in the other. */
  beside: ReadonlyArray<PartText> = [],
): Promise<ReadonlyArray<LayerItem>> => {
  const read = sheets.map(asText);
  // The cells under a header that names what they hold are taken whole, whatever they look like.
  const headed = sheets.map((sheet) => {
    const whole = new Map<string, LayerItem>();
    const [header, ...body] = sheet.rows;
    header?.cells.forEach((title, column) => {
      const kind = kindOfHeader(title);
      if (kind === undefined) return;
      for (const row of body) {
        const value = row.cells[column] ?? "";
        if (value.trim() === "") continue;
        whole.set(
          keyOf(row.index, column),
          foundItem(cellTarget(sheet.name, row.index, column), kind, value, mode),
        );
      }
    });
    return whole;
  });
  // A name the workbook holds whole is marked wherever else it stands. A number is not: the
  // postcode under its header is an amount in another column.
  const names = [
    ...headed.flatMap((whole) =>
      [...whole.values()].flatMap((item) => {
        const surface = item.preview?.trim() ?? "";
        return /\p{L}/u.test(surface) ? [{ surface, kind: item.kind }] : [];
      }),
    ),
    ...namedInParts(beside),
  ];
  const found = await findInTexts(
    context,
    [...read.map((sheet) => sheet.text), ...beside.map((part) => part.text)],
    names,
  );
  const items: Array<LayerItem> = [...detectInParts(beside, found.slice(sheets.length), mode)];
  sheets.forEach((sheet, sheetIndex) => {
    const { cells } = read[sheetIndex] as ReturnType<typeof asText>;
    const whole = headed[sheetIndex] as ReadonlyMap<string, LayerItem>;
    let cursor = 0;
    for (const span of found[sheetIndex] ?? []) {
      while (
        cursor + 1 < cells.length &&
        (cells[cursor + 1] as (typeof cells)[number]).start <= span.start
      ) {
        cursor += 1;
      }
      const cell = cells[cursor];
      if (cell === undefined || whole.has(keyOf(cell.row, cell.column))) continue;
      const start = span.start - cell.start;
      const end = Math.min(span.end - cell.start, cell.text.length);
      if (start < 0 || end <= start) continue;
      const all = start === 0 && end === cell.text.length;
      items.push(
        foundItem(
          cellTarget(sheet.name, cell.row, cell.column, all ? undefined : { start, end }),
          span.kind,
          cell.text.slice(start, end),
          mode,
        ),
      );
    }
    items.push(...whole.values());
  });
  return items;
};

const covers = (target: CellsTarget, row: number, column: number): boolean =>
  row >= target.startRow &&
  row <= (target.endRow ?? Infinity) &&
  column >= target.startColumn &&
  column <= (target.endColumn ?? Infinity);

/**
 * The new text of every cell that changes, by sheet and place. A rule over whole cells decides
 * each of its cells outright, a person's rule before a found one and their later rule before
 * their earlier; a kept cell is left alone whatever was found inside it.
 */
const planCells = (
  sheets: ReadonlyArray<SheetModel>,
  items: ReadonlyArray<LayerItem>,
  context: DeidentifyContext,
  replacements: Map<string, string>,
): ReadonlyMap<string, ReadonlyMap<string, string>> => {
  const plan = new Map<string, Map<string, string>>();
  for (const sheet of sheets) {
    const here = items.flatMap((item) =>
      item.target.type === "cells" && item.target.sheet === sheet.name
        ? [{ item, target: item.target }]
        : [],
    );
    if (here.length === 0) continue;
    const whole = here
      .filter(({ target }) => target.start === undefined || target.end === undefined)
      .toSorted(
        (left, right) =>
          Number(left.item.source === "manual") - Number(right.item.source === "manual"),
      );
    const partial = here.filter(
      ({ target }) => target.start !== undefined && target.end !== undefined,
    );
    const redactions = partial.filter(({ item }) => item.action === "redact");
    const changed = new Map<string, string>();
    for (const row of sheet.rows) {
      row.cells.forEach((text, column) => {
        if (text.trim() === "") return;
        const rule = whole.findLast(({ target }) => covers(target, row.index, column));
        if (rule !== undefined) {
          const strict =
            rule.item.action === "mask" &&
            redactions.some(({ target }) => covers(target, row.index, column));
          const replacement = replacementFor(
            strict ? { ...rule.item, action: "redact" } : rule.item,
            text,
            context,
          );
          if (replacement === undefined) return;
          changed.set(keyOf(row.index, column), replacement);
          // One rule over many cells writes a stand-in for each: only a single cell's is the item's.
          if (rule.item.action === "redact" || rule.target.scope === "cell") {
            replacements.set(rule.item.id, replacement);
          }
          return;
        }
        const spans = partial.flatMap(({ item, target }) =>
          covers(target, row.index, column)
            ? [{ ...item, span: { start: target.start as number, end: target.end as number } }]
            : [],
        );
        if (spans.length === 0) return;
        const rewritten = rewriteSpans(text, spanEdits(text, spans, context, replacements));
        if (rewritten !== text) changed.set(keyOf(row.index, column), rewritten);
      });
    }
    if (changed.size > 0) plan.set(sheet.name, changed);
  }
  return plan;
};

/** A person's rule marks places; it stays while its sheet is still in the file. */
const reanchorCells = (
  sheets: ReadonlyArray<SheetModel>,
  items: ReadonlyArray<LayerItem>,
): ReadonlyMap<string, ItemTarget> => {
  const names = new Set(sheets.map((sheet) => sheet.name));
  return new Map<string, ItemTarget>(
    items.flatMap((item) =>
      item.target.type === "cells" && names.has(item.target.sheet) ? [[item.id, item.target]] : [],
    ),
  );
};

const csvSheets = (csv: Csv): ReadonlyArray<SheetModel> => [
  { name: CSV_SHEET, rows: csv.rows.map((cells, index) => ({ index, cells })) },
];

const columnIndex = (letters: string): number => {
  let index = 0;
  for (const letter of letters.toUpperCase()) index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
};

const attribute = (attributes: string, name: string): string | undefined =>
  new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`, "u").exec(attributes)?.[1];

/** The text of a string item: its runs joined, phonetic guides left out. */
const stringItemText = (inner: string): string =>
  [
    ...inner
      .replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/gu, "")
      .matchAll(/<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/gu),
  ]
    .map((match) => decodeXml(match[1] ?? ""))
    .join("");

const STRING_ITEM = /<((?:\w+:)?si)\b[^>]*?(?:\/>|>([\s\S]*?)<\/\1>)/gu;
const ROW = /<((?:\w+:)?row)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/gu;
const CELL = /<((?:\w+:)?)c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1c>)/gu;

interface XlsxCell {
  readonly row: number;
  readonly column: number;
  readonly text: string;
  /** Where the whole cell element is in its sheet's XML. */
  readonly start: number;
  readonly end: number;
  readonly prefix: string;
  readonly attributes: string;
  readonly formula: boolean;
}

interface XlsxSheet {
  readonly name: string;
  readonly part: string;
  readonly xml: string;
  readonly cells: ReadonlyArray<XlsxCell>;
}

const readSheetCells = (xml: string, strings: ReadonlyArray<string>): ReadonlyArray<XlsxCell> => {
  const cells: Array<XlsxCell> = [];
  let rowIndex = -1;
  for (const row of xml.matchAll(ROW)) {
    const numbered = Number(attribute(row[2] ?? "", "r"));
    rowIndex = Number.isInteger(numbered) && numbered > 0 ? numbered - 1 : rowIndex + 1;
    const inner = row[3];
    if (inner === undefined) continue;
    const innerStart = row.index + row[0].indexOf(">") + 1;
    let column = -1;
    for (const cell of inner.matchAll(CELL)) {
      const attributes = cell[2] ?? "";
      const reference = /^([A-Za-z]+)/u.exec(attribute(attributes, "r") ?? "")?.[1];
      column = reference === undefined ? column + 1 : columnIndex(reference);
      const body = cell[3] ?? "";
      const type = attribute(attributes, "t");
      const value = decodeXml(/<(?:\w+:)?v\b[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/u.exec(body)?.[1] ?? "");
      const text =
        type === "s"
          ? (strings[Number(value)] ?? "")
          : type === "inlineStr"
            ? stringItemText(body)
            : value;
      cells.push({
        row: rowIndex,
        column,
        text,
        start: innerStart + cell.index,
        end: innerStart + cell.index + cell[0].length,
        prefix: cell[1] ?? "",
        attributes,
        formula: /<(?:\w+:)?f\b/u.test(body),
      });
    }
  }
  return cells;
};

const resolveTarget = (target: string): string =>
  target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//u, "")}`;

interface Workbook {
  readonly zip: Awaited<ReturnType<typeof openPackage>>;
  readonly sheets: ReadonlyArray<XlsxSheet>;
  readonly stringsPart: string | undefined;
  readonly stringsXml: string | undefined;
}

const readWorkbook = async (bytes: Buffer): Promise<Workbook> =>
  readWorkbookIn(await openPackage(bytes, "spreadsheet"));

const readWorkbookIn = async (zip: Workbook["zip"]): Promise<Workbook> => {
  const workbook = await readPart(zip, "xl/workbook.xml");
  const relations = (await readPart(zip, "xl/_rels/workbook.xml.rels")) ?? "";
  if (workbook === undefined) {
    throw new UnreadableDocumentError("The file is not a spreadsheet DoeDesk can open.");
  }
  const targets = new Map<string, { readonly target: string; readonly type: string }>();
  for (const relation of relations.matchAll(/<Relationship\b([^>]*)>/gu)) {
    const attributes = relation[1] ?? "";
    const id = attribute(attributes, "Id");
    const target = attribute(attributes, "Target");
    if (id !== undefined && target !== undefined) {
      targets.set(id, {
        target: resolveTarget(decodeXml(target)),
        type: attribute(attributes, "Type") ?? "",
      });
    }
  }
  const stringsPart =
    [...targets.values()].find((relation) => relation.type.endsWith("/sharedStrings"))?.target ??
    (zip.file("xl/sharedStrings.xml") === null ? undefined : "xl/sharedStrings.xml");
  const stringsXml = stringsPart === undefined ? undefined : await readPart(zip, stringsPart);
  const strings = [...(stringsXml ?? "").matchAll(STRING_ITEM)].map((item) =>
    stringItemText(item[2] ?? ""),
  );
  const sheets: Array<XlsxSheet> = [];
  for (const sheet of workbook.matchAll(/<(?:\w+:)?sheet\b([^>]*?)\/?>/gu)) {
    const attributes = sheet[1] ?? "";
    const name = decodeXml(attribute(attributes, "name") ?? "");
    const part = targets.get(attribute(attributes, "r:id") ?? "")?.target;
    const xml = part === undefined ? undefined : await readPart(zip, part);
    // A chart sheet has no cells: it is not a worksheet part and is left as it is.
    if (part === undefined || xml === undefined || !/<(?:\w+:)?sheetData\b/u.test(xml)) continue;
    sheets.push({ name, part, xml, cells: readSheetCells(xml, strings) });
  }
  return { zip, sheets, stringsPart, stringsXml };
};

const modelOf = (sheet: XlsxSheet): SheetModel => {
  const rows = new Map<number, Array<string>>();
  for (const cell of sheet.cells) {
    const row = rows.get(cell.row) ?? [];
    while (row.length <= cell.column) row.push("");
    row[cell.column] = cell.text;
    rows.set(cell.row, row);
  }
  return {
    name: sheet.name,
    rows: [...rows]
      .toSorted(([left], [right]) => left - right)
      .map(([index, cells]) => ({ index, cells })),
  };
};

/** What of a workbook is still not opened: a person is told it is there. */
const UNSCANNED: ReadonlyArray<readonly [string, RegExp]> = [["pictures", /^xl\/media\//u]];

const xlsxMediaType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/**
 * `plan` is by the names the sheets had when it was made: a sheet whose name was hidden since is
 * found by its part.
 */
const applyToWorkbook = async (
  workbook: Workbook,
  plan: ReadonlyMap<string, ReadonlyMap<string, string>>,
  namedBefore: ReadonlyMap<string, string>,
): Promise<void> => {
  const { zip } = workbook;
  let formulasRemoved = false;
  const rewritten = new Map<string, string>();
  for (const sheet of workbook.sheets) {
    const changed = plan.get(namedBefore.get(sheet.part) ?? sheet.name);
    let xml = sheet.xml;
    // From the last cell to the first, so the places of the cells before stay true.
    for (const cell of sheet.cells.toReversed()) {
      const text = changed?.get(keyOf(cell.row, cell.column));
      if (text === undefined) continue;
      if (cell.formula) formulasRemoved = true;
      const p = cell.prefix;
      // Written into the cell itself, with the cell's place and style kept: the shared table of
      // strings is not edited, so no other cell changes with this one.
      const kept = ["r", "s"]
        .flatMap((name) => {
          const value = attribute(cell.attributes, name);
          return value === undefined ? [] : [` ${name}="${value}"`];
        })
        .join("");
      xml =
        xml.slice(0, cell.start) +
        `<${p}c${kept} t="inlineStr"><${p}is><${p}t xml:space="preserve">${encodeXml(text)}</${p}t></${p}is></${p}c>` +
        xml.slice(cell.end);
    }
    rewritten.set(sheet.part, xml);
    if (xml !== sheet.xml) zip.file(sheet.part, xml);
  }
  // A shared string no cell points at any more is the old value of a rewritten cell: blanked
  // where it stands, so every other string keeps its number.
  if (workbook.stringsPart !== undefined && workbook.stringsXml !== undefined) {
    const used = new Set<number>();
    for (const xml of rewritten.values()) {
      for (const cell of xml.matchAll(CELL)) {
        if (attribute(cell[2] ?? "", "t") !== "s") continue;
        const value = /<(?:\w+:)?v\b[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/u.exec(cell[3] ?? "")?.[1];
        if (value !== undefined) used.add(Number(value));
      }
    }
    let index = -1;
    zip.file(
      workbook.stringsPart,
      workbook.stringsXml.replace(STRING_ITEM, (whole, tag: string) => {
        index += 1;
        const prefix = tag.slice(0, tag.length - 2);
        return used.has(index) ? whole : `<${tag}><${prefix}t></${prefix}t></${tag}>`;
      }),
    );
  }
  // The order formulas were worked out in names cells that hold none now: the program that
  // opens the file writes it again, and refuses a list that is wrong.
  if (formulasRemoved && zip.file("xl/calcChain.xml") !== null) {
    zip.remove("xl/calcChain.xml");
    for (const [name, pattern] of [
      ["[Content_Types].xml", /<Override\b[^>]*calcChain\.xml[^>]*>/gu],
      ["xl/_rels/workbook.xml.rels", /<Relationship\b[^>]*calcChain\.xml[^>]*>/gu],
    ] as const) {
      const xml = await readPart(zip, name);
      if (xml !== undefined) zip.file(name, xml.replace(pattern, ""));
    }
  }
};

const SHEET = /<((?:\w+:)?sheet)\b([^>]*?)(\/?)>/gu;

const sheetNamesIn = (workbook: string): ReadonlyArray<string> =>
  [...workbook.matchAll(SHEET)].map((sheet) => decodeXml(attribute(sheet[2] ?? "", "name") ?? ""));

const escapeForPattern = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/**
 * After a sheet's name was hidden: no two sheets share the name written, and every formula,
 * chart and named range that pointed at the sheet by its old name points at it by the new one.
 */
const renameSheets = async (zip: Workbook["zip"], before: ReadonlyArray<string>): Promise<void> => {
  const workbook = await readPart(zip, "xl/workbook.xml");
  if (workbook === undefined) return;
  const taken = new Set<string>();
  const renamed: Array<readonly [was: string, name: string, written: string]> = [];
  let index = -1;
  const rewritten = workbook.replace(SHEET, (whole, _tag: string, attributes: string) => {
    index += 1;
    const was = before[index] ?? "";
    const written = decodeXml(attribute(attributes, "name") ?? "");
    let name = written === was ? was : fitSheetName(written);
    for (let count = 2; taken.has(name.toLowerCase()); count += 1) {
      name = `${fitSheetName(written).slice(0, 28)} ${count}`;
    }
    taken.add(name.toLowerCase());
    if (name === was) return whole;
    renamed.push([was, name, written]);
    return whole.replace(/(\sname\s*=\s*")[^"]*(")/u, `$1${encodeXml(name)}$2`);
  });
  if (renamed.length === 0) return;
  zip.file("xl/workbook.xml", rewritten);
  const quoted = (name: string) => `'${name.replaceAll("'", "''")}'!`;
  for (const part of partsMatching(zip, /^xl\/.*\.xml$/u)) {
    const xml = await readPart(zip, part);
    if (xml === undefined || !xml.includes("!")) continue;
    let next = xml;
    for (const [was, name, written] of renamed) {
      const to = encodeXml(quoted(name));
      // A formula that named the sheet had the same words replaced in it: it is brought to the
      // name the sheet was given, which leaves out what a sheet's name cannot hold.
      for (const old of new Set([was, written])) {
        const from = quoted(old);
        for (const form of new Set([from, encodeXml(from), from.replaceAll("'", "&apos;")])) {
          next = next.replaceAll(form, to);
        }
      }
      // A name with no space in it is also written bare: `Staff!A1`.
      if (/^[\p{L}_][\p{L}\p{N}_.]*$/u.test(was)) {
        next = next.replace(
          new RegExp(`(^|[^\\p{L}\\p{N}_.'])${escapeForPattern(encodeXml(was))}!`, "gu"),
          (_whole, lead: string) => `${lead}${to}`,
        );
      }
    }
    if (next !== xml) zip.file(part, next);
  }
};

/**
 * A printer's settings, as its driver wrote them: a binary that names the printer and often the
 * computer. A workbook opens the same without it.
 */
const dropPrinterSettings = async (zip: Workbook["zip"]): Promise<void> => {
  for (const relations of partsMatching(
    zip,
    /^xl\/(?:work|chart|dialog)sheets\/_rels\/[^/]+\.rels$/u,
  )) {
    const xml = await readPart(zip, relations);
    if (xml === undefined || !xml.includes("printerSettings")) continue;
    const ids: Array<string> = [];
    const kept = xml.replace(
      /<Relationship\b[^>]*printerSettings[^>]*?(?:\/>|>\s*<\/Relationship>)/gu,
      (whole) => {
        const id = attribute(whole.slice("<Relationship".length), "Id");
        if (id !== undefined) ids.push(id);
        return "";
      },
    );
    zip.file(relations, kept);
    const sheet = relations.replace("_rels/", "").replace(/\.rels$/u, "");
    const sheetXml = await readPart(zip, sheet);
    if (sheetXml === undefined) continue;
    zip.file(
      sheet,
      ids.reduce(
        (current, id) =>
          current.replace(
            new RegExp(
              `(<(?:\\w+:)?pageSetup\\b[^>]*?)\\s+r:id\\s*=\\s*"${escapeForPattern(id)}"`,
              "u",
            ),
            "$1",
          ),
        sheetXml,
      ),
    );
  }
  for (const name of partsMatching(zip, /^xl\/printerSettings\//u)) zip.remove(name);
};

const isCsv = (path: string): boolean => extensionOf(path) === ".csv";

/** The sheets of a .csv or .xlsx file as text, for whoever shows them to a person. */
export const readSpreadsheet = async (file: {
  readonly path: string;
  readonly bytes: Buffer;
}): Promise<ReadonlyArray<SheetModel>> =>
  isCsv(file.path)
    ? csvSheets(parseCsv(file.bytes.toString("utf8")))
    : (await readWorkbook(file.bytes)).sheets.map(modelOf);

/** How each sheet of an .xlsx file looks, by its name. A .csv file has no look of its own. */
export const readSpreadsheetLooks = async (file: {
  readonly path: string;
  readonly bytes: Buffer;
}): Promise<ReadonlyMap<string, SheetLook>> => {
  if (isCsv(file.path)) return new Map();
  const workbook = await readWorkbook(file.bytes);
  return readSheetLooks(workbook.zip, workbook.sheets);
};

/**
 * The charts drawn on each sheet of an .xlsx file, by the sheet's name. A chart that cannot be
 * read is left out: its text is still listed with the rest of what stands beside the cells.
 */
export const readSpreadsheetCharts = async (file: {
  readonly path: string;
  readonly bytes: Buffer;
}): Promise<ReadonlyMap<string, ReadonlyArray<OfficeChart>>> => {
  const charts = new Map<string, ReadonlyArray<OfficeChart>>();
  if (isCsv(file.path)) return charts;
  const { zip, sheets } = await readWorkbook(file.bytes);
  const palette = {
    theme: readTheme(await readPart(zip, "xl/theme/theme1.xml")),
    map: new Map<string, string>(),
  };
  const linked = async (part: string, type: string) =>
    [...(await readRelations(zip, part)).values()].flatMap((relation) =>
      relation.type === type && !relation.external ? [relation.target] : [],
    );
  for (const sheet of sheets) {
    const drawn: Array<OfficeChart> = [];
    for (const drawing of await linked(sheet.part, "drawing")) {
      for (const target of await linked(drawing, "chart")) {
        const part = await openPart(zip, target, CHART_GRAMMAR);
        const chart = part === undefined ? undefined : readChart(part, palette);
        if (chart !== undefined) drawn.push(chart);
      }
    }
    if (drawn.length > 0) charts.set(sheet.name, drawn);
  }
  return charts;
};

const detectIn = async (
  sheets: ReadonlyArray<SheetModel>,
  context: DeidentifyContext,
  mode: DeidentificationMode,
  warnings: ReadonlyArray<string> = [],
): Promise<Detection> => ({ items: await detectSheets(sheets, context, mode), warnings });

export const csvHandler: FormatHandler = {
  family: "csv",
  extensions: [".csv"],
  detect: (file, context, mode) =>
    detectIn(csvSheets(parseCsv(file.bytes.toString("utf8"))), context, mode),
  apply: async (file, items, context) => {
    const csv = parseCsv(file.bytes.toString("utf8"));
    const replacements = new Map<string, string>();
    const changed = planCells(csvSheets(csv), items, context, replacements).get(CSV_SHEET);
    const rows = csv.rows.map((cells, row) =>
      cells.map((cell, column) => changed?.get(keyOf(row, column)) ?? cell),
    );
    return { bytes: Buffer.from(writeCsv(csv, rows), "utf8"), mediaType: "text/csv", replacements };
  },
  reanchor: async (file, items) =>
    reanchorCells(csvSheets(parseCsv(file.bytes.toString("utf8"))), items),
};

export const xlsxHandler: FormatHandler = {
  family: "xlsx",
  extensions: [".xlsx"],
  revision: OFFICE_SCAN_REVISION,
  detect: async (file, context, mode) => {
    const workbook = await readWorkbook(file.bytes);
    const texts = await PackageTexts.open(workbook.zip, WORKBOOK_PARTS);
    const unscanned = [
      ...UNSCANNED.flatMap(([name, pattern]) =>
        partsMatching(workbook.zip, pattern).length > 0 ? [name] : [],
      ),
      ...texts.unread,
    ];
    return {
      items: await detectSheets(workbook.sheets.map(modelOf), context, mode, texts.parts),
      warnings: unscanned.length === 0 ? [] : [`unscanned-parts: ${unscanned.join(", ")}`],
    };
  },
  apply: async (file, items, context) => {
    const original = await readWorkbook(file.bytes);
    const replacements = new Map<string, string>();
    const plan = planCells(original.sheets.map(modelOf), items, context, replacements);
    const { zip } = original;
    // What stands beside the cells first: a cell is found again by its place, whatever changed
    // around it, and a sheet by its part, whatever it is called now.
    const texts = await PackageTexts.open(zip, WORKBOOK_PARTS);
    const namesBefore = sheetNamesIn((await readPart(zip, "xl/workbook.xml")) ?? "");
    applyToParts(texts, items, context, replacements);
    await texts.close();
    await renameSheets(zip, namesBefore);
    await applyToWorkbook(
      await readWorkbookIn(zip),
      plan,
      new Map(original.sheets.map((sheet) => [sheet.part, sheet.name])),
    );
    await dropPrinterSettings(zip);
    await scrubProperties(zip, decidesProperties(items));
    const previews = (hidden: boolean) =>
      items.flatMap((item) =>
        item.preview !== undefined && (item.action !== "keep") === hidden ? [item.preview] : [],
      );
    await scrubLinks(zip, previews(true), previews(false));
    return { bytes: await writePackage(zip), mediaType: xlsxMediaType, replacements };
  },
  reanchor: async (file, items) => {
    const workbook = await readWorkbook(file.bytes);
    const anchors = new Map(reanchorCells(workbook.sheets.map(modelOf), items));
    const texts = await PackageTexts.open(workbook.zip, WORKBOOK_PARTS);
    for (const item of items) {
      if (item.target.type !== "xml") continue;
      const { part, start } = item.target;
      const found = nearestOccurrence(texts.part(part)?.text ?? "", item.preview, start);
      if (found !== undefined) anchors.set(item.id, { type: "xml", part, ...found });
    }
    return anchors;
  },
};
