import type JSZip from "jszip";

import type { EntityKind } from "../../placeholders.ts";
import {
  openPackage,
  partsMatching,
  readPart,
  readTextPart,
  type TextGrammar,
  type TextPart,
  writePackage,
} from "./ooxml.ts";

/**
 * Which parts of an Office file hold text, and how each is read. The rule the rest stands on:
 * every XML part of the package is read, and so is every package inside it. A part this file
 * knows is read by its own grammar; one it does not know is read as every stretch of text
 * between two tags. What cannot be read at all (an embedded binary) is named in a warning.
 */

/** What a part is to a person, for saying where an item was found. */
export type PartRole =
  | "body"
  | "header"
  | "footer"
  | "footnotes"
  | "endnotes"
  | "comments"
  | "slide"
  | "notes"
  | "master"
  | "layout"
  | "chart"
  | "diagram"
  | "workbook"
  | "properties"
  | "sheet"
  | "other";

export interface PartKind {
  readonly pattern: RegExp;
  readonly role: PartRole;
  readonly grammar: TextGrammar;
  /**
   * True for a part that holds a second copy of what another part shows: the workbook a chart
   * was drawn from, a diagram's data beside its drawing. A value hidden where it is shown is
   * hidden here too, and is listed once.
   */
  readonly echo?: boolean;
  /**
   * True for a part that keeps one value in several places of its own: a chart writes its
   * categories down once for every series. The value is listed once and hidden in all of them.
   */
  readonly once?: boolean;
}

export interface PackageKind {
  /** In order: the first that matches a part's name reads it. */
  readonly texts: ReadonlyArray<PartKind>;
  /** The role and grammar of a part no entry of `texts` names. */
  readonly role: PartRole;
}

const NONE: ReadonlySet<string> = new Set();
const set = (...names: ReadonlyArray<string>): ReadonlySet<string> => new Set(names);
const attributesOf = (
  entries: Readonly<Record<string, ReadonlyArray<string> | "all">>,
): ReadonlyMap<string, ReadonlySet<string> | "all"> =>
  new Map(
    Object.entries(entries).map(([tag, names]) => [tag, names === "all" ? names : new Set(names)]),
  );
const wholeOf = (entries: Readonly<Record<string, EntityKind>>): ReadonlyMap<string, EntityKind> =>
  new Map(Object.entries(entries));

const plain = (grammar: Partial<TextGrammar> & Pick<TextGrammar, "text">): TextGrammar => ({
  paragraph: "",
  tab: NONE,
  settings: NONE,
  lineBreak: NONE,
  row: "",
  cell: "",
  ...grammar,
});

/** A drawing's name and its description: where a picture's file name and path are kept. */
const DRAWN = ["descr", "title", "name"] as const;

/** Every stretch of text between two tags: for a part whose elements are not known here. */
export const ALL_TEXT: TextGrammar = plain({ text: "all" });

export const WORD_GRAMMAR: TextGrammar = {
  text: set("w:t", "w:delText", "w:instrText"),
  paragraph: "w:p",
  tab: set("w:tab"),
  settings: set("w:tabs"),
  lineBreak: set("w:br", "w:cr"),
  row: "w:tr",
  cell: "w:tc",
  attributes: attributesOf({
    "*": ["w:author", "w:initials"],
    "wp:docPr": DRAWN,
    "pic:cNvPr": DRAWN,
    "wps:cNvPr": DRAWN,
    "v:shape": ["alt", "title"],
    "v:imagedata": ["o:title"],
    // A watermark's words.
    "v:textpath": ["string"],
    "w:fldSimple": ["w:instr"],
    "w:bookmarkStart": ["w:name"],
    "w:alias": ["w:val"],
    "w:tag": ["w:val"],
    "w:default": ["w:val"],
    "w:statusText": ["w:val"],
    "w:helpText": ["w:val"],
    "w:listEntry": ["w:val"],
    "w:hyperlink": ["w:tooltip"],
    "w:docVar": ["w:name", "w:val"],
    "w15:person": ["w15:author"],
    "w15:presenceInfo": ["w15:userId"],
  }),
  whole: wholeOf({ "*@w:author": "PERSON", "*@w15:author": "PERSON" }),
};

export const SLIDE_GRAMMAR: TextGrammar = {
  text: set("a:t"),
  paragraph: "a:p",
  tab: NONE,
  settings: NONE,
  lineBreak: set("a:br"),
  row: "a:tr",
  cell: "a:tc",
  attributes: attributesOf({
    "p:cNvPr": DRAWN,
    "dsp:cNvPr": DRAWN,
    "xdr:cNvPr": DRAWN,
    "cdr:cNvPr": DRAWN,
    "a:hlinkClick": ["tooltip"],
    "a:hlinkHover": ["tooltip"],
    "dgm:prSet": ["phldrT"],
  }),
};

/** A chart: its titles, and the names and values it keeps of the cells it was drawn from. */
export const CHART_GRAMMAR: TextGrammar = {
  text: set("a:t", "c:v", "c:f"),
  paragraph: "a:p",
  lines: set("c:v", "c:f", "c:pt", "c:tx"),
  tab: NONE,
  settings: NONE,
  lineBreak: set("a:br"),
  row: "",
  cell: "",
};

const PEOPLE = wholeOf({
  "dc:creator": "PERSON",
  "cp:lastModifiedBy": "PERSON",
  Manager: "PERSON",
  Company: "ORG",
});

const CORE = set(
  "dc:title",
  "dc:subject",
  "dc:description",
  "dc:creator",
  "dc:identifier",
  "cp:keywords",
  "cp:category",
  "cp:contentStatus",
  "cp:lastModifiedBy",
);

const PROPERTIES: ReadonlyArray<PartKind> = [
  {
    pattern: /^docProps\/core\.xml$/u,
    role: "properties",
    grammar: plain({ text: CORE, lines: CORE, whole: PEOPLE }),
  },
  {
    pattern: /^docProps\/app\.xml$/u,
    role: "properties",
    grammar: plain({
      text: set("Company", "Manager", "Template", "HyperlinkBase", "vt:lpstr"),
      lines: set("Company", "Manager", "Template", "HyperlinkBase", "vt:lpstr"),
      whole: PEOPLE,
    }),
  },
  // Data a person or a program put beside the document: any of it may name someone.
  {
    pattern: /^customXml\/item\d*\.xml$/u,
    role: "other",
    grammar: plain({ text: "all", attributes: attributesOf({ "*": "all" }) }),
  },
];

/** Links that lead out of the file. One that is hidden is blanked whole: a link is not half an address. */
const RELATIONS: PartKind = {
  pattern: /\.rels$/u,
  role: "other",
  grammar: plain({
    text: NONE,
    attributes: attributesOf({ Relationship: ["Target"] }),
    where: (_tag, attributes) => /\bTargetMode\s*=\s*["']External["']/u.test(attributes),
    fit: () => "about:blank",
  }),
};

const DIAGRAMS = (folder: string): ReadonlyArray<PartKind> => [
  {
    pattern: new RegExp(`^${folder}/diagrams/drawing\\d*\\.xml$`, "u"),
    role: "diagram",
    grammar: SLIDE_GRAMMAR,
  },
  {
    pattern: new RegExp(`^${folder}/diagrams/data\\d*\\.xml$`, "u"),
    role: "diagram",
    grammar: SLIDE_GRAMMAR,
    echo: true,
  },
];

const CHARTS = (folder: string): ReadonlyArray<PartKind> => [
  {
    pattern: new RegExp(`^${folder}/charts/chart\\d*\\.xml$`, "u"),
    role: "chart",
    grammar: CHART_GRAMMAR,
    once: true,
  },
  // Shapes drawn over a chart.
  {
    pattern: new RegExp(`^${folder}/drawings/drawing\\d*\\.xml$`, "u"),
    role: "chart",
    grammar: SLIDE_GRAMMAR,
  },
];

export const WORD_PARTS: PackageKind = {
  role: "other",
  texts: [
    { pattern: /^word\/document\.xml$/u, role: "body", grammar: WORD_GRAMMAR },
    { pattern: /^word\/header\d*\.xml$/u, role: "header", grammar: WORD_GRAMMAR },
    { pattern: /^word\/footer\d*\.xml$/u, role: "footer", grammar: WORD_GRAMMAR },
    { pattern: /^word\/footnotes\.xml$/u, role: "footnotes", grammar: WORD_GRAMMAR },
    { pattern: /^word\/endnotes\.xml$/u, role: "endnotes", grammar: WORD_GRAMMAR },
    { pattern: /^word\/comments\.xml$/u, role: "comments", grammar: WORD_GRAMMAR },
    // Building blocks and AutoText kept with the document, and who its people are.
    { pattern: /^word\/glossary\/document\.xml$/u, role: "other", grammar: WORD_GRAMMAR },
    { pattern: /^word\/(?:people|settings)\.xml$/u, role: "other", grammar: WORD_GRAMMAR },
    {
      pattern: /^word\/(?:styles|numbering)\.xml$/u,
      role: "other",
      grammar: plain({
        text: NONE,
        attributes: attributesOf({ "w:name": ["w:val"], "w:lvlText": ["w:val"] }),
      }),
    },
    ...CHARTS("word"),
    ...DIAGRAMS("word"),
    ...PROPERTIES,
    RELATIONS,
  ],
};

const PEOPLE_OF_COMMENTS = plain({
  text: NONE,
  attributes: attributesOf({
    "p:cmAuthor": ["name", "initials"],
    "p188:author": ["name", "initials", "userId"],
  }),
  whole: wholeOf({ "*@name": "PERSON", "*@userId": "PERSON" }),
});

export const DECK_PARTS: PackageKind = {
  role: "other",
  texts: [
    { pattern: /^ppt\/slides\/slide\d+\.xml$/u, role: "slide", grammar: SLIDE_GRAMMAR },
    { pattern: /^ppt\/notesSlides\/notesSlide\d+\.xml$/u, role: "notes", grammar: SLIDE_GRAMMAR },
    {
      pattern: /^ppt\/slideMasters\/slideMaster\d+\.xml$/u,
      role: "master",
      grammar: SLIDE_GRAMMAR,
    },
    {
      pattern: /^ppt\/slideLayouts\/slideLayout\d+\.xml$/u,
      role: "layout",
      grammar: SLIDE_GRAMMAR,
    },
    {
      pattern: /^ppt\/(?:notesMasters|handoutMasters)\/[^/]+\.xml$/u,
      role: "master",
      grammar: SLIDE_GRAMMAR,
    },
    {
      pattern: /^ppt\/comments\/[^/]+\.xml$/u,
      role: "comments",
      grammar: { ...SLIDE_GRAMMAR, text: set("a:t", "p:text"), lines: set("p:text") },
    },
    {
      pattern: /^ppt\/(?:commentAuthors|authors)\.xml$/u,
      role: "comments",
      grammar: PEOPLE_OF_COMMENTS,
    },
    {
      pattern: /^ppt\/tags\/[^/]+\.xml$/u,
      role: "other",
      grammar: plain({ text: NONE, attributes: attributesOf({ "p:tag": ["val"] }) }),
    },
    ...CHARTS("ppt"),
    ...DIAGRAMS("ppt"),
    ...PROPERTIES,
    RELATIONS,
  ],
};

const SHEET_NAME_FORBIDDEN = /[[\]:*?/\\]/gu;

/** A sheet's name as a workbook takes one: none of `[]:*?/\`, at most 31 characters. */
export const fitSheetName = (name: string): string =>
  name.replace(SHEET_NAME_FORBIDDEN, "").trim().slice(0, 31) || "Sheet";

const HEADERS = [
  "oddHeader",
  "oddFooter",
  "evenHeader",
  "evenFooter",
  "firstHeader",
  "firstFooter",
] as const;

const SHEET_SIDE = {
  attributes: attributesOf({
    hyperlink: ["display", "tooltip", "location"],
    dataValidation: ["prompt", "error", "promptTitle", "errorTitle"],
    cfRule: ["text"],
  }),
} as const;

/** A grammar of a workbook's own parts: their elements are known with a prefix or without. */
const sheetPlain = (grammar: Partial<TextGrammar> & Pick<TextGrammar, "text">): TextGrammar =>
  plain({ ...grammar, local: true });

/** What a sheet holds beside its cells' values: formulas, page headers, rules, link texts. */
const SHEET_EXTRAS: TextGrammar = sheetPlain({
  text: set("f", "formula", "formula1", "formula2", ...HEADERS),
  lines: set("f", "formula", "formula1", "formula2", ...HEADERS),
  ...SHEET_SIDE,
});

/** A whole sheet as text: for a workbook inside another file, which is not shown as a grid. */
const SHEET_WHOLE: TextGrammar = sheetPlain({
  text: set("v", "t", "f", "formula", "formula1", "formula2", ...HEADERS),
  lines: set("v", "is", "f", "formula", "formula1", "formula2", ...HEADERS),
  settings: set("rPh"),
  // A cell of this type holds the number of a shared string, which is read where it is kept.
  skip: (tag, attributes) => tag === "c" && /(?:^|\s)t\s*=\s*["']s["']/u.test(attributes),
  ...SHEET_SIDE,
});

const named = (...tags: ReadonlyArray<string>) =>
  sheetPlain({
    text: NONE,
    attributes: attributesOf(
      Object.fromEntries(tags.map((tag) => [tag, ["name", "caption", "displayName", "comment"]])),
    ),
  });

const WORKBOOK_SIDE = (sheets: TextGrammar, strings: boolean): ReadonlyArray<PartKind> => [
  { pattern: /^xl\/worksheets\/[^/]+\.xml$/u, role: "sheet", grammar: sheets },
  ...(strings
    ? [
        {
          pattern: /^xl\/sharedStrings\.xml$/u,
          role: "workbook" as const,
          grammar: sheetPlain({ text: set("t"), paragraph: "si", settings: set("rPh") }),
        },
      ]
    : []),
  {
    pattern: /^xl\/workbook\.xml$/u,
    role: "workbook",
    grammar: sheetPlain({
      text: set("definedName"),
      lines: set("definedName"),
      attributes: attributesOf({
        sheet: ["name"],
        definedName: ["name", "comment", "description"],
        fileSharing: ["userName"],
      }),
      whole: wholeOf({ "fileSharing@userName": "PERSON" }),
    }),
  },
  {
    pattern: /^xl\/comments\d*\.xml$/u,
    role: "comments",
    grammar: sheetPlain({
      text: set("t", "author"),
      paragraph: "comment",
      lines: set("author"),
      settings: set("rPh"),
      whole: wholeOf({ author: "PERSON" }),
    }),
  },
  {
    pattern: /^xl\/threadedComments\/[^/]+\.xml$/u,
    role: "comments",
    grammar: sheetPlain({ text: set("text"), lines: set("text") }),
  },
  {
    pattern: /^xl\/persons\/[^/]+\.xml$/u,
    role: "comments",
    grammar: sheetPlain({
      text: NONE,
      attributes: attributesOf({ person: ["displayName", "userId"] }),
      whole: wholeOf({ "person@displayName": "PERSON", "person@userId": "PERSON" }),
    }),
  },
  {
    pattern: /^xl\/tables\/[^/]+\.xml$/u,
    role: "workbook",
    grammar: {
      ...named("table", "tableColumn"),
      text: set("calculatedColumnFormula", "totalsRowFormula"),
      lines: set("calculatedColumnFormula", "totalsRowFormula"),
    },
  },
  {
    pattern: /^xl\/pivotCache\/[^/]+\.xml$/u,
    role: "workbook",
    grammar: sheetPlain({
      text: NONE,
      attributes: attributesOf({
        s: ["v"],
        cacheField: ["name", "caption"],
        worksheetSource: ["sheet", "name"],
      }),
    }),
  },
  {
    pattern: /^xl\/pivotTables\/[^/]+\.xml$/u,
    role: "workbook",
    grammar: named("pivotTableDefinition", "pivotField", "dataField", "pageField"),
  },
  {
    pattern: /^xl\/connections\.xml$/u,
    role: "workbook",
    grammar: sheetPlain({
      text: NONE,
      attributes: attributesOf({
        connection: ["name", "description", "odcFile", "sourceFile"],
        dbPr: ["connection", "command"],
        webPr: ["url"],
        textPr: ["sourceFile"],
      }),
    }),
  },
  {
    pattern: /^xl\/externalLinks\/[^/]+\.xml$/u,
    role: "workbook",
    grammar: sheetPlain({
      text: "all",
      attributes: attributesOf({ sheetName: ["val"], definedName: ["name", "refersTo"] }),
    }),
  },
  { pattern: /^xl\/drawings\/[^/]+\.xml$/u, role: "sheet", grammar: SLIDE_GRAMMAR },
  { pattern: /^xl\/charts\/chart\d*\.xml$/u, role: "chart", grammar: CHART_GRAMMAR, once: true },
  ...DIAGRAMS("xl"),
  ...PROPERTIES,
  RELATIONS,
];

/** A workbook that is shown as a grid: its cells are read there, and the rest of it here. */
export const WORKBOOK_PARTS: PackageKind = {
  role: "workbook",
  texts: WORKBOOK_SIDE(SHEET_EXTRAS, false),
};

/** A workbook inside another file: every part of it is text. */
const INNER_WORKBOOK: PackageKind = {
  role: "workbook",
  texts: WORKBOOK_SIDE(SHEET_WHOLE, true).map((kind) => ({
    ...kind,
    role: "workbook" as const,
    echo: true,
  })),
};

const INNER: Readonly<Record<string, PackageKind>> = {
  xlsx: INNER_WORKBOOK,
  xlsm: INNER_WORKBOOK,
  docx: WORD_PARTS,
  docm: WORD_PARTS,
  pptx: DECK_PARTS,
  pptm: DECK_PARTS,
};

/** How far a package inside a package inside a package is followed. */
const DEPTH = 3;
const XML_PART = /\.(?:xml|vml)$/iu;
const NO_TEXT = /^\[Content_Types\]\.xml$|^docProps\/custom\.xml$/u;
/** What cannot be read and may say something: an embedded file of another kind, a macro. */
const OPAQUE = /(?:^|\/)embeddings\/|\.bin$|\.(?:doc|xls|ppt|pdf|rtf|odt|ods|odp)$/iu;

/** The name a part inside an embedded package goes by: `outer!inner`. */
const SEPARATOR = "!";

export interface PartText extends TextPart {
  readonly role: PartRole;
  readonly echo: boolean;
  readonly once: boolean;
}

interface Level {
  readonly zip: JSZip;
  readonly prefix: string;
  /** The embedded file this package is, in the package that holds it. */
  readonly held?: { readonly level: Level; readonly name: string };
  changed: boolean;
}

const kindOf = (
  kind: PackageKind,
  name: string,
): Pick<PartText, "role" | "grammar" | "echo" | "once"> => {
  const known = kind.texts.find((entry) => entry.pattern.test(name));
  return known === undefined
    ? { role: kind.role, grammar: ALL_TEXT, echo: false, once: false }
    : {
        role: known.role,
        grammar: known.grammar,
        echo: known.echo === true,
        once: known.once === true,
      };
};

/**
 * The text of a whole Office file: each of its parts, and each part of each package inside it,
 * read once. A part is rewritten by its name, and `close` puts the inner packages back.
 */
export class PackageTexts {
  readonly parts: ReadonlyArray<PartText>;
  /** What could not be read, by name. */
  readonly unread: ReadonlyArray<string>;
  readonly #levels: ReadonlyArray<Level>;

  private constructor(
    parts: ReadonlyArray<PartText>,
    unread: ReadonlyArray<string>,
    levels: ReadonlyArray<Level>,
  ) {
    this.parts = parts;
    this.unread = unread;
    this.#levels = levels;
  }

  /** `only` reads one part and the packages on the way to it, and nothing else. */
  static async open(zip: JSZip, kind: PackageKind, only?: string): Promise<PackageTexts> {
    const parts: Array<PartText> = [];
    const unread: Array<string> = [];
    const levels: Array<Level> = [];
    const walk = async (level: Level, here: PackageKind, depth: number): Promise<void> => {
      levels.push(level);
      for (const name of partsMatching(level.zip, /./u)) {
        const full = level.prefix + name;
        if (only !== undefined && only !== full && !only.startsWith(full + SEPARATOR)) continue;
        const inner = INNER[name.slice(name.lastIndexOf(".") + 1).toLowerCase()];
        if (inner !== undefined && /(?:^|\/)embeddings\//u.test(name)) {
          const opened =
            depth >= DEPTH
              ? undefined
              : await level.zip
                  .file(name)
                  ?.async("nodebuffer")
                  .then((bytes) => openPackage(bytes, "file"))
                  .catch(() => undefined);
          if (opened === undefined) unread.push(full);
          else {
            await walk(
              { zip: opened, prefix: full + SEPARATOR, held: { level, name }, changed: false },
              inner,
              depth + 1,
            );
          }
          continue;
        }
        if (XML_PART.test(name) || name.endsWith(".rels")) {
          if (NO_TEXT.test(name)) continue;
          const { role, grammar, echo, once } = kindOf(here, name);
          const xml = (await readPart(level.zip, name)) ?? "";
          let read = readTextPart(full, xml, grammar);
          // A part written with other names for its elements is still read: as all of its text.
          // A workbook's own parts are known by any prefix, and need no second reading.
          const second = grammar !== ALL_TEXT && grammar.local !== true && !name.endsWith(".rels");
          if (read.runs.length === 0 && second) {
            read = readTextPart(full, xml, ALL_TEXT);
          }
          if (read.runs.length > 0 || only === full)
            parts.push({ ...read, role, echo: echo || level.held !== undefined, once });
          continue;
        }
        // A picture inside an embedded file is not opened here; nor is any file of another kind.
        if (OPAQUE.test(name) || (level.held !== undefined && /\/media\//u.test(name))) {
          unread.push(full);
        }
      }
    };
    await walk({ zip, prefix: "", changed: false }, kind, 1);
    // What a person reads first comes first: the body and the slides, then what stands beside
    // them, then what is inside the files embedded in this one.
    const rank = (part: PartText): number => {
      if (part.name.includes(SEPARATOR)) return kind.texts.length + 1;
      const at = kind.texts.findIndex((entry) => entry.pattern.test(part.name));
      return at === -1 ? kind.texts.length : at;
    };
    const ranked = new Map(parts.map((part) => [part, rank(part)]));
    parts.sort((left, right) => (ranked.get(left) as number) - (ranked.get(right) as number));
    return new PackageTexts(parts, unread, levels);
  }

  part(name: string): PartText | undefined {
    return this.parts.find((part) => part.name === name);
  }

  write(name: string, xml: string): void {
    const level = this.#levels.findLast((entry) => name.startsWith(entry.prefix));
    if (level === undefined) return;
    level.zip.file(name.slice(level.prefix.length), xml);
    for (let up: Level | undefined = level; up !== undefined; up = up.held?.level) {
      up.changed = true;
    }
  }

  /** Writes each embedded package that changed back into the package that holds it. */
  async close(): Promise<void> {
    for (const level of this.#levels.toReversed()) {
      if (level.held === undefined || !level.changed) continue;
      level.held.level.zip.file(level.held.name, await writePackage(level.zip));
    }
  }
}
