import type JSZip from "jszip";

import { findFixedFormats, isVerificationUrl } from "../../fixedFormats.ts";
import type { EntityKind } from "../../placeholders.ts";
import { type SpanEdit, UnreadableDocumentError } from "./shared.ts";

/**
 * What the Office formats share: a .docx, .pptx or .xlsx is a ZIP of XML parts. The parts are
 * edited as text, in place: only the characters that change are rewritten, so everything this
 * file does not understand (styles, layout, namespaces, extensions) comes out byte for byte as
 * it went in.
 */

type Zip = JSZip;

let library: Promise<typeof JSZip> | undefined;
const loadZipLibrary = (): Promise<typeof JSZip> => {
  library ??= import("jszip").then((module) => module.default);
  return library;
};

export const openPackage = async (bytes: Buffer, what: string): Promise<Zip> => {
  try {
    const zip = await (await loadZipLibrary()).loadAsync(bytes);
    if (zip.file("[Content_Types].xml") === null) throw new Error("not an Office file");
    return zip;
  } catch (cause) {
    throw new UnreadableDocumentError(`The file is not a ${what} DoeDesk can open.`, { cause });
  }
};

export const readPart = async (zip: Zip, name: string): Promise<string | undefined> =>
  zip.file(name)?.async("string");

export const writePackage = (zip: Zip): Promise<Buffer> =>
  zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
  });

/** The names of the package's parts that match, in the order a person counts them (2 before 10). */
export const partsMatching = (zip: Zip, pattern: RegExp): ReadonlyArray<string> =>
  Object.keys(zip.files)
    .filter((name) => zip.files[name]?.dir !== true && pattern.test(name))
    .toSorted((left, right) => left.localeCompare(right, "en", { numeric: true }));

const ENTITIES: Readonly<Record<string, string>> = {
  lt: "<",
  gt: ">",
  amp: "&",
  quot: '"',
  apos: "'",
};

export const decodeXml = (text: string): string =>
  text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-z]+);/gu, (whole, name: string) => {
    if (name.startsWith("#x")) return String.fromCodePoint(Number.parseInt(name.slice(2), 16));
    if (name.startsWith("#")) return String.fromCodePoint(Number.parseInt(name.slice(1), 10));
    return ENTITIES[name] ?? whole;
  });

export const encodeXml = (text: string): string =>
  text.replace(/[&<>"]/gu, (character) =>
    character === "&"
      ? "&amp;"
      : character === "<"
        ? "&lt;"
        : character === ">"
          ? "&gt;"
          : "&quot;",
  );

/** The element names that make up the text of one family of parts. */
export interface TextGrammar {
  /**
   * Elements whose content is text a person reads (`w:t`, `a:t`). `all` reads every stretch of
   * text between two tags: for a part whose elements are not known here.
   */
  readonly text: ReadonlySet<string> | "all";
  readonly paragraph: string;
  /** Other elements that end a line: a chart's point, one of a workbook's strings. */
  readonly lines?: ReadonlySet<string>;
  readonly tab: ReadonlySet<string>;
  /** Elements that hold settings spelled with the same names as content (`w:tabs`). */
  readonly settings: ReadonlySet<string>;
  readonly lineBreak: ReadonlySet<string>;
  readonly row: string;
  readonly cell: string;
  /**
   * Attributes that hold text a person wrote, by the element they are on (`*` for any): a
   * picture's description, a comment's author. Each is a line of its own.
   */
  readonly attributes?: ReadonlyMap<string, ReadonlySet<string> | "all">;
  /** Elements passed over whole for what their opening tag says: a cell that only points at a string. */
  readonly skip?: (tag: string, attributes: string) => boolean;
  /** Attributes are read only from an element this says yes to: a link that leads out of the file. */
  readonly where?: (tag: string, attributes: string) => boolean;
  /**
   * Elements and attributes (`tag`, or `tag@attribute` with `*` for any tag) whose whole text
   * is one value of a kind, whether or not a detector knows it: who wrote the file, for whom.
   */
  readonly whole?: ReadonlyMap<string, EntityKind>;
  /**
   * True where elements are known by their names without a prefix: a workbook is written with
   * `<sheet>` by Excel and with `<x:sheet>` by other programs, and is the same workbook.
   */
  readonly local?: boolean;
  /** What is written for a stretch that changed, where the file takes only some words there. */
  readonly fit?: (written: string, run: Run) => string;
}

export interface Run {
  /** Where the element's opening tag ends: just before its `>`. */
  readonly openEnd: number;
  readonly preserves: boolean;
  readonly contentStart: number;
  readonly contentEnd: number;
  readonly text: string;
  /** Where the run's text starts in the part's text as read. */
  readonly at: number;
  /** The element the text is in, or the one whose attribute it is. */
  readonly tag: string;
  /** How the text is stored, where it is not the content of an element of `text`. */
  readonly kind?: "attribute" | "raw" | "cdata";
  /** The attribute's name, and the quote its value is written in. */
  readonly attribute?: string;
  readonly quote?: string;
  /** The kind of value the run's whole text is, for a run that is one value. */
  readonly whole?: EntityKind;
}

/** One XML part read as the text a person sees, with where each stretch of it is in the XML. */
export interface TextPart {
  readonly name: string;
  readonly xml: string;
  /**
   * The part's text in the order it is read, which is the order it is stored in: paragraphs a
   * line each, and a table's row one line with a tab between its cells.
   */
  readonly text: string;
  readonly runs: ReadonlyArray<Run>;
  readonly grammar: TextGrammar;
}

const TAG =
  /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<(\/?)([A-Za-z_][\w:.-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/gu;
const ATTRIBUTE = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu;

export const readTextPart = (name: string, xml: string, grammar: TextGrammar): TextPart => {
  const runs: Array<Run> = [];
  let text = "";
  let cells = 0;
  let settings = 0;
  /** Where the last separator put in by this function is, while it is the text's last character. */
  let tail = -1;
  // One separator between two stretches, and the widest wins: the space after a cell's last
  // paragraph becomes the cell's tab, and the tab after a row's last cell the row's line break.
  // Replaced, never trimmed: every run keeps the place it was given.
  const separate = (separator: string) => {
    if (tail >= 0 && tail === text.length - 1) text = text.slice(0, tail) + separator;
    else text += separator;
    tail = text.length - 1;
  };
  const all = grammar.text === "all";
  const isText = (tag: string) => grammar.text !== "all" && grammar.text.has(tag);
  const wholeOf = (tag: string, attribute?: string): { whole: EntityKind } | undefined => {
    const kind =
      attribute === undefined
        ? grammar.whole?.get(tag)
        : (grammar.whole?.get(`${tag}@${attribute}`) ?? grammar.whole?.get(`*@${attribute}`));
    return kind === undefined ? undefined : { whole: kind };
  };
  /** A stretch that stands on a line of its own: an attribute, text between two tags. */
  const line = (run: Omit<Run, "at" | "openEnd" | "preserves">) => {
    if (text !== "") separate("\n");
    runs.push({ ...run, openEnd: run.contentStart, preserves: true, at: text.length });
    text += run.text;
    separate("\n");
  };
  /** The element the text between two tags is in. */
  const open: Array<string> = [];
  let cursor = 0;
  const between = (end: number) => {
    if (!all || settings > 0 || end <= cursor) return;
    const raw = xml.slice(cursor, end);
    if (raw.trim() === "" || raw.includes("<")) return;
    line({
      contentStart: cursor,
      contentEnd: end,
      text: decodeXml(raw),
      tag: open.at(-1) ?? "",
      kind: "raw",
      ...wholeOf(open.at(-1) ?? ""),
    });
  };
  TAG.lastIndex = 0;
  for (let match = TAG.exec(xml); match !== null; match = TAG.exec(xml)) {
    const [whole, closing, written = "", attributes = "", selfClosing] = match;
    // The name the grammar knows the element by; the name as written closes it.
    const tag = grammar.local === true ? written.slice(written.indexOf(":") + 1) : written;
    between(match.index);
    cursor = match.index + whole.length;
    if (written === "") {
      if (all && settings === 0 && whole.startsWith("<![CDATA[") && whole.length > 12) {
        const contentStart = match.index + 9;
        const contentEnd = cursor - 3;
        const content = xml.slice(contentStart, contentEnd);
        if (content.trim() !== "") {
          line({ contentStart, contentEnd, text: content, tag: open.at(-1) ?? "", kind: "cdata" });
        }
      }
      continue;
    }
    if (grammar.settings.has(tag)) {
      if (selfClosing !== "/") settings += closing === "/" ? -1 : 1;
      continue;
    }
    if (settings > 0) continue;
    if (closing === "/") {
      if (all) open.pop();
      if (tag === grammar.paragraph || grammar.lines?.has(tag) === true) {
        separate(cells > 0 ? " " : "\n");
      } else if (tag === grammar.cell) {
        cells = Math.max(0, cells - 1);
        separate(cells > 0 ? " " : "\t");
      } else if (tag === grammar.row && cells === 0) separate("\n");
      continue;
    }
    if (selfClosing !== "/" && grammar.skip?.(tag, attributes) === true) {
      const end = xml.indexOf(`</${written}>`, cursor);
      if (end === -1) break;
      cursor = end + written.length + 3;
      TAG.lastIndex = cursor;
      continue;
    }
    const named = grammar.attributes?.get(tag) ?? grammar.attributes?.get("*");
    if (
      named !== undefined &&
      attributes !== "" &&
      (grammar.where === undefined || grammar.where(tag, attributes))
    ) {
      const from = match.index + 1 + written.length;
      for (const found of attributes.matchAll(ATTRIBUTE)) {
        const attribute = found[1] as string;
        const value = found[2] ?? found[3] ?? "";
        if (value.trim() === "") continue;
        if (named === "all" ? attribute.startsWith("xmlns") : !named.has(attribute)) continue;
        const contentStart = from + found.index + found[0].length - value.length - 1;
        line({
          contentStart,
          contentEnd: contentStart + value.length,
          text: decodeXml(value),
          tag,
          kind: "attribute",
          attribute,
          quote: found[2] === undefined ? "'" : '"',
          ...wholeOf(tag, attribute),
        });
      }
    }
    if (all && selfClosing !== "/") open.push(tag);
    if (tag === grammar.cell && selfClosing !== "/") cells += 1;
    else if (grammar.tab.has(tag)) text += "\t";
    else if (grammar.lineBreak.has(tag)) text += cells > 0 ? " " : "\n";
    if (!isText(tag) || selfClosing === "/") continue;
    const contentStart = match.index + whole.length;
    const contentEnd = xml.indexOf(`</${written}>`, contentStart);
    if (contentEnd === -1) break;
    const content = decodeXml(xml.slice(contentStart, contentEnd));
    runs.push({
      openEnd: contentStart - 1,
      preserves: /xml:space\s*=\s*["']preserve["']/u.test(attributes),
      contentStart,
      contentEnd,
      text: content,
      at: text.length,
      tag,
      ...wholeOf(tag),
    });
    text += content;
    cursor = contentEnd + written.length + 3;
    TAG.lastIndex = cursor;
    if (grammar.lines?.has(tag) === true) separate("\n");
  }
  between(xml.length);
  return { name, xml, text, runs, grammar };
};

/**
 * The part's XML with stretches of its text replaced. A stretch that runs over several runs (a
 * name typed in two fonts) is written into the first of them and taken out of the rest.
 */
export const rewriteTextPart = (part: TextPart, edits: ReadonlyArray<SpanEdit>): string => {
  if (edits.length === 0) return part.xml;
  const touches = (run: Run, edit: SpanEdit): boolean =>
    edit.start < run.at + run.text.length && edit.end > run.at;
  // The run each stretch is written into: the first it touches, wherever in a gap it starts.
  const writtenIn = new Map(
    edits.map((edit) => [edit, part.runs.find((run) => touches(run, edit))]),
  );
  let xml = part.xml;
  // From the last run to the first, so the places of the runs before stay true.
  for (const run of part.runs.toReversed()) {
    const from = run.at;
    const to = run.at + run.text.length;
    const here = edits.filter((edit) => touches(run, edit));
    if (here.length === 0) continue;
    let rewritten = "";
    let cursor = from;
    for (const edit of here) {
      rewritten += run.text.slice(cursor - from, Math.max(edit.start, from) - from);
      if (writtenIn.get(edit) === run) rewritten += edit.replacement;
      cursor = Math.min(edit.end, to);
    }
    rewritten += run.text.slice(cursor - from);
    if (part.grammar.fit !== undefined) rewritten = part.grammar.fit(rewritten, run);
    if (run.kind !== undefined) {
      const written =
        run.kind === "cdata"
          ? rewritten.replaceAll("]]>", "]]]]><![CDATA[>")
          : run.kind === "attribute" && run.quote === "'"
            ? encodeXml(rewritten).replaceAll("'", "&apos;")
            : encodeXml(rewritten);
      xml = xml.slice(0, run.contentStart) + written + xml.slice(run.contentEnd);
      continue;
    }
    const spaced = !run.preserves && rewritten !== rewritten.trim();
    xml =
      xml.slice(0, run.openEnd) +
      (spaced ? ' xml:space="preserve"' : "") +
      ">" +
      encodeXml(rewritten) +
      xml.slice(run.contentEnd);
  }
  return xml;
};

const blankElements = (xml: string, names: ReadonlyArray<string>): string =>
  names.reduce(
    (current, name) =>
      current.replace(new RegExp(`(<${name}(?:\\s[^>]*)?>)[^<]*(</${name}>)`, "gu"), "$1$2"),
    xml,
  );

/**
 * What an Office program writes into a file unasked. A picture of the first page is taken out:
 * it shows the words the copy has replaced. Who wrote the file is listed and decided with the
 * rest of its text; for a layer made before that was so (`decided` false), it is blanked.
 */
export const scrubProperties = async (zip: Zip, decided: boolean): Promise<void> => {
  if (!decided) {
    const core = await readPart(zip, "docProps/core.xml");
    if (core !== undefined) {
      zip.file("docProps/core.xml", blankElements(core, ["dc:creator", "cp:lastModifiedBy"]));
    }
    const app = await readPart(zip, "docProps/app.xml");
    if (app !== undefined) {
      zip.file("docProps/app.xml", blankElements(app, ["Company", "Manager"]));
    }
  }
  // Properties a person or a system added: any of them may name someone.
  if (zip.file("docProps/custom.xml") !== null) {
    zip.file(
      "docProps/custom.xml",
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
        '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties"/>',
    );
  }
  const thumbnails = partsMatching(zip, /^docProps\/thumbnail\.[^/]+$/iu);
  for (const name of thumbnails) zip.remove(name);
  const relations = thumbnails.length === 0 ? undefined : await readPart(zip, "_rels/.rels");
  if (relations !== undefined) {
    zip.file(
      "_rels/.rels",
      relations.replace(
        /<Relationship\b[^>]*docProps\/thumbnail\.[^>]*?(?:\/>|>\s*<\/Relationship>)/giu,
        "",
      ),
    );
  }
};

const EXTERNAL_TARGET =
  /<Relationship\b(?=[^>]*\bTargetMode\s*=\s*"External")[^>]*?\bTarget\s*=\s*"([^"]*)"[^>]*>/gu;

/**
 * Links out of the document whose address is itself what was hidden: a verification link, an
 * address with an identifier in it, or one holding a hidden value. The text of a link can be
 * replaced and its address still lead to the original; the address is blanked here.
 */
export const scrubLinks = async (
  zip: Zip,
  hidden: ReadonlyArray<string>,
  kept: ReadonlyArray<string>,
): Promise<void> => {
  for (const name of partsMatching(zip, /\.rels$/u)) {
    const xml = await readPart(zip, name);
    if (xml === undefined || !xml.includes("External")) continue;
    const rewritten = xml.replace(EXTERNAL_TARGET, (whole, target: string) => {
      const address = decodeXml(target);
      // A link a person chose to keep in the text keeps its address.
      if (kept.some((value) => value.includes(address))) return whole;
      const names =
        isVerificationUrl(address) ||
        findFixedFormats(address).length > 0 ||
        hidden.some((value) => value.length >= 4 && address.includes(value));
      return names ? whole.replace(`"${target}"`, '"about:blank"') : whole;
    });
    if (rewritten !== xml) zip.file(name, rewritten);
  }
};

/** True when every tag that opens in the XML closes, in order: what a reader needs to open it. */
export const isWellFormed = (xml: string): boolean => {
  const open: Array<string> = [];
  TAG.lastIndex = 0;
  let cursor = 0;
  for (let match = TAG.exec(xml); match !== null; match = TAG.exec(xml)) {
    if (xml.slice(cursor, match.index).includes("<")) return false;
    cursor = match.index + match[0].length;
    const [, closing, tag = "", , selfClosing] = match;
    if (tag === "" || selfClosing === "/") continue;
    if (closing !== "/") open.push(tag);
    else if (open.pop() !== tag) return false;
  }
  return open.length === 0 && !xml.slice(cursor).includes("<");
};
