import "~/index.css";

import type {
  DeidentifyFileRef,
  DeidentifyInspection,
  DeidentifyItem,
  DeidentifyLayer,
  DeidentifyLayerChange,
  DeidentifyOfficeLayoutPiece,
  DeidentifyOfficeLayoutWant,
  DeidentifyOfficeOutline,
  DeidentifyOfficePart,
  DeidentifyPreview,
  DeidentifyWorkspaceFile,
} from "@t3tools/contracts";
import { chatFilesOf } from "@t3tools/client-runtime/state/chat-copy";
import { GENERAL_PROTECTION, ThreadId, type WorkingCopyStatus } from "@t3tools/contracts";
import { makeKnownValueMatcher, valueKey } from "@t3tools/shared/privacyKnownValues";
import { getTranslationsSnapshot, GTProvider } from "gt-react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { initializeI18n } from "~/i18n/initializeI18n";
import type { DeidentifyClient } from "~/privacy/deidentifyClient";

import { act, render } from "../../../test/render";
import { DeidentifyStudioDialog } from "./DeidentifyStudioDialog";
import { PreSendDeidentificationHost } from "./PreSendDeidentificationHost";
import type { PreSendController, PreSendEntry } from "./usePreSendDeidentification";
import arabicContract from "./office/fixtures/contract-ar.json";
import contract from "./office/fixtures/contract.json";
import deck from "./office/fixtures/deck.json";
import report from "./office/fixtures/report.json";
import { WorkspaceDeidentifyDrawer } from "./WorkspaceDeidentifyDrawer";

const IBAN = "SA0380000000608010167519";
const LETTER = `Pay ${IBAN} today. Huda signed it, and Huda sent it.`;

const PICTURE =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='400' height='300'%3E%3Crect width='400' height='300' fill='white'/%3E%3C/svg%3E";

const found = (id: string, preview: string, target: DeidentifyItem["target"]): DeidentifyItem => ({
  id,
  source: "auto",
  action: "mask",
  kind: "IBAN",
  label: "IBAN",
  preview,
  target,
});

type LayoutPiece = Omit<DeidentifyOfficeLayoutPiece, "ok">;

interface FakeFile {
  readonly family: DeidentifyLayer["family"];
  readonly preview: DeidentifyPreview;
  readonly items: ReadonlyArray<DeidentifyItem>;
  /** A Word or PowerPoint file's layout, piece by piece as the server would send it. */
  readonly layout?: (want: DeidentifyOfficeLayoutWant) => LayoutPiece | undefined;
  /** Whether unread graphics are covered: set for a file that has pictures to cover. */
  readonly coverUnreadMarks?: boolean;
  readonly unchecked?: boolean;
  readonly uncheckedReason?: string;
}

/**
 * What the server sends the studio for a fixture file: the gateway's own tests keep these files
 * equal to what its reader makes of the real documents (`officeLayout.test.ts`).
 */
interface OfficeFixture {
  readonly parts: ReadonlyArray<{
    readonly name: string;
    readonly role: DeidentifyOfficePart["role"];
    readonly text: string;
  }>;
  /** The slide that shows a part that is not one, counted from 0. */
  readonly shownOn: Readonly<Record<string, number>>;
  readonly media: ReadonlyArray<{
    readonly part: string;
    readonly width?: number;
    readonly height?: number;
  }>;
  readonly outline: DeidentifyOfficeOutline;
  readonly pieces: ReadonlyArray<{
    readonly want: DeidentifyOfficeLayoutWant;
    readonly piece: LayoutPiece;
  }>;
}

/** A Word or PowerPoint fixture as a file of the fake server, with values found where they stand. */
const officeFile = (
  family: "docx" | "pptx",
  source: unknown,
  marks: ReadonlyArray<readonly [id: string, part: string, words: string]>,
): FakeFile => {
  const fixture = source as OfficeFixture;
  const { outline } = fixture;
  // A slide and its notes go by the slide's place; a master or a chart by the slide that shows it.
  const numberOf = (name: string): number => {
    if (outline.type !== "slides") return 1;
    const own = outline.slides.findIndex((slide) => slide.part === name || slide.notes === name);
    return (own === -1 ? (fixture.shownOn[name] ?? 0) : own) + 1;
  };
  return {
    family,
    preview: {
      type: "office",
      outline,
      parts: fixture.parts.map((part) => ({ ...part, number: numberOf(part.name) })),
      media: fixture.media.map((media) => ({
        part: media.part,
        name: media.part.slice(media.part.lastIndexOf("/") + 1),
        size:
          media.width === undefined || media.height === undefined
            ? null
            : { width: media.width, height: media.height },
        urls: {
          original: `/picture?part=${media.part}&view=original`,
          deidentified: `/picture?part=${media.part}&view=deidentified`,
        },
      })),
    },
    items: marks.map(([id, part, words]) => {
      const start = fixture.parts.find((entry) => entry.name === part)?.text.indexOf(words) ?? -1;
      if (start === -1) throw new Error(`${part} does not say ${words}`);
      return found(id, words, { type: "xml", part, start, end: start + words.length });
    }),
    layout: (want) => {
      if (want.type === "part") {
        return fixture.pieces.find(
          (entry) => entry.want.type === "part" && entry.want.part === want.part,
        )?.piece;
      }
      const all = fixture.pieces.find((entry) => entry.want.type === "pages")?.piece;
      return all === undefined || all.content.type !== "pages"
        ? undefined
        : {
            ...all,
            content: {
              type: "pages",
              pages: all.content.pages.slice(want.from, want.from + want.count),
            },
          };
    },
  };
};

const BODY = "word/document.xml";
const SCHEDULE_IBAN = "SA0080000000608010167519";

const CONTRACT_FILE = officeFile("docx", contract, [
  ["cell", BODY, SCHEDULE_IBAN],
  ["head", "word/header1.xml", "Najd Harbor Logistics Co."],
  ["note", "word/footnotes.xml", "Tariq Bensalem"],
  ["name", BODY, "Huda Al-Qahtani"],
]);

const ARABIC_CONTRACT_FILE = officeFile("docx", arabicContract, [
  ["cell", BODY, SCHEDULE_IBAN],
  ["head", "word/header1.xml", "شركة ميناء نجد للخدمات اللوجستية"],
]);

const DECK_FILE = officeFile("pptx", deck, [
  ["box", "ppt/slides/slide2.xml", SCHEDULE_IBAN],
  ["said", "ppt/notesSlides/notesSlide1.xml", "1098765432"],
  ["row", "ppt/slides/slide3.xml", "Mariam Haddad"],
  ["arabic", "ppt/slides/slide5.xml", SCHEDULE_IBAN],
]);

const MASTER = "ppt/slideMasters/slideMaster1.xml";
const DECK_CHART = "ppt/charts/chart1.xml";
const DIAGRAM = "ppt/diagrams/drawing1.xml";
const CHART_DATA = "ppt/embeddings/Microsoft_Excel_Sheet1.xlsx!xl/sharedStrings.xml";

/** The deck with what was found beside its slides: in the master, a chart, a diagram, the file. */
const DECK_BESIDE_FILE = officeFile("pptx", deck, [
  ["print", MASTER, "Huda Al-Qahtani"],
  ["printArabic", MASTER, "شركة ميناء نجد للخدمات اللوجستية"],
  ["series", DECK_CHART, "Tariq Bensalem"],
  ["lead", DECK_CHART, "Mariam Haddad"],
  ["leadArabic", "ppt/charts/chart2.xml", "طارق بن سالم"],
  ["box", DIAGRAM, "Mariam Haddad"],
  ["described", "ppt/slides/slide6.xml", "Mariam Haddad"],
  ["data", "ppt/diagrams/data1.xml", "Tariq Bensalem"],
  ["author", "docProps/core.xml", "Huda Al-Qahtani"],
  ["source", CHART_DATA, "Jubail port"],
]);

const REPORT_FILE = officeFile("docx", report, [
  ["owner", "word/charts/chart1.xml", "Tariq Bensalem"],
  ["signer", "word/diagrams/drawing1.xml", "Huda Al-Qahtani"],
]);

/** A document of many pages, each a line of its own: what a long contract costs to open. */
const longDocument = (pages: number): FakeFile => {
  const lines = Array.from({ length: pages }, (_, index) => `Clause on page ${index + 1}.`);
  const text = `${lines.join("\n")}\n`;
  const starts = lines.map(
    (_, index) => lines.slice(0, index).join("\n").length + (index > 0 ? 1 : 0),
  );
  const last = starts.at(-1) ?? 0;
  return {
    family: "docx",
    preview: {
      type: "office",
      parts: [{ name: BODY, role: "body", number: 1, text }],
      media: [],
      outline: {
        type: "pages",
        loose: [],
        pages: lines.map((_, index) => ({
          width: 595,
          height: 842,
          places: [
            { part: BODY, start: starts[index] ?? 0, end: starts[index + 1] ?? text.length },
          ],
        })),
      },
    },
    items: [found("far", "Clause", { type: "xml", part: BODY, start: last, end: last + 6 })],
    layout: (want) =>
      want.type !== "pages"
        ? undefined
        : {
            styles: [{ size: 11 }],
            content: {
              type: "pages",
              pages: lines.slice(want.from, want.from + want.count).map((line, offset) => {
                const index = want.from + offset;
                const start = starts[index] ?? 0;
                return {
                  index,
                  part: BODY,
                  width: 595,
                  height: 842,
                  margin: { top: 72, end: 72, bottom: 72, start: 72, header: 36, footer: 36 },
                  header: null,
                  footer: null,
                  notes: [],
                  blocks: [
                    {
                      type: "paragraph",
                      style: 0,
                      inlines: [{ type: "text", start, end: start + line.length, style: 0 }],
                    },
                  ],
                };
              }),
            },
          },
  };
};

const TEXT_FILE: FakeFile = {
  family: "text",
  preview: { type: "text", text: LETTER },
  items: [found("iban", IBAN, { type: "text", start: 4, end: 4 + IBAN.length })],
};

const IMAGE_FILE: FakeFile = {
  family: "image",
  preview: {
    type: "pages",
    pages: [
      {
        index: 0,
        width: 400,
        height: 300,
        urls: { original: "/picture?view=original", deidentified: "/picture?view=deidentified" },
      },
    ],
  },
  items: [
    found("code", "https://example.test/verify", {
      type: "region",
      page: 0,
      polygon: [
        { x: 0.7, y: 0.7 },
        { x: 0.9, y: 0.7 },
        { x: 0.9, y: 0.9 },
        { x: 0.7, y: 0.9 },
      ],
    }),
  ],
};

const SHEET_FILE: FakeFile = {
  family: "csv",
  preview: {
    type: "sheets",
    sheets: [
      {
        name: "csv",
        columnCount: 2,
        rowCount: 3,
        rows: [
          { index: 0, cells: ["Name", "IBAN"] },
          { index: 1, cells: ["Huda", IBAN] },
          { index: 2, cells: ["Sara", IBAN] },
        ],
      },
    ],
  },
  items: [],
};

/** A payroll workbook as the server sends it: a merged title, a filled header, dates, two sheets. */
const WORKBOOK_FILE: FakeFile = {
  family: "xlsx",
  preview: {
    type: "sheets",
    sheets: [
      {
        name: "March 2026",
        columnCount: 3,
        rowCount: 3,
        rows: [
          { index: 0, cells: ["Payroll for March 2026", "", ""], styles: [1, 0, 0] },
          { index: 1, cells: ["Employee", "Paid on", "IBAN"], styles: [2, 2, 2] },
          {
            index: 2,
            cells: ["Huda Al-Qahtani", "46082", IBAN],
            styles: [0, 0, 0],
            shown: [null, "1 Mar 2026", null],
          },
        ],
        look: {
          rtl: false,
          widths: [28, 14, 30],
          merges: [{ row: 0, column: 0, rows: 1, columns: 3 }],
          styles: [
            {},
            { bold: true, align: "center" },
            { bold: true, color: "#ffffff", fill: "#1f3864" },
          ],
        },
      },
      {
        name: "الرواتب",
        columnCount: 2,
        rowCount: 2,
        rows: [
          { index: 0, cells: ["الموظف", "الآيبان"] },
          { index: 1, cells: ["هدى القحطاني", IBAN] },
        ],
        look: { rtl: true, widths: [], merges: [], styles: [{}] },
      },
    ],
  },
  items: [],
};

const SHEET_CHART = "xl/charts/chart1.xml";
const SHEET_CHART_TEXT =
  "Net pay for March\nNet pay\nHuda Al-Qahtani\nMariam Haddad\n38500\n21750\n";
const SHEET_COMMENT_TEXT = "Mariam Haddad\nConfirm this IBAN with Tariq Bensalem before paying.\n";
const stretchOf = (text: string, words: string): [number, number] => {
  const start = text.indexOf(words);
  return [start, start + words.length];
};

/** The same workbook with what it holds beside its cells: a doughnut of pay, and a comment. */
const WORKBOOK_BESIDE_FILE: FakeFile = {
  family: "xlsx",
  preview: {
    type: "sheets",
    parts: [
      { name: SHEET_CHART, role: "chart", number: 1, text: SHEET_CHART_TEXT },
      { name: "xl/comments1.xml", role: "comments", number: 1, text: SHEET_COMMENT_TEXT },
      { name: "xl/workbook.xml", role: "workbook", number: 1, text: "March 2026\nالرواتب\n" },
    ],
    sheets:
      WORKBOOK_FILE.preview.type !== "sheets"
        ? []
        : WORKBOOK_FILE.preview.sheets.map((sheet, index) =>
            index > 0
              ? sheet
              : {
                  ...sheet,
                  charts: [
                    {
                      part: SHEET_CHART,
                      name: "doughnutChart",
                      kind: "pie" as const,
                      hole: 0.55,
                      title: [stretchOf(SHEET_CHART_TEXT, "Net pay for March")],
                      categoryTitle: [],
                      valueTitle: [],
                      legend: "right" as const,
                      categories: [
                        stretchOf(SHEET_CHART_TEXT, "Huda Al-Qahtani"),
                        stretchOf(SHEET_CHART_TEXT, "Mariam Haddad"),
                      ],
                      series: [
                        {
                          name: stretchOf(SHEET_CHART_TEXT, "Net pay"),
                          color: "#1f3864",
                          colors: ["#1f3864", "#f2b233"],
                          values: [38500, 21750],
                          labels: [
                            stretchOf(SHEET_CHART_TEXT, "38500"),
                            stretchOf(SHEET_CHART_TEXT, "21750"),
                          ],
                        },
                      ],
                    },
                  ],
                },
          ),
  },
  items: [
    found("slice", "Mariam Haddad", {
      type: "xml",
      part: SHEET_CHART,
      start: stretchOf(SHEET_CHART_TEXT, "Mariam Haddad")[0],
      end: stretchOf(SHEET_CHART_TEXT, "Mariam Haddad")[1],
    }),
    found("asked", "Tariq Bensalem", {
      type: "xml",
      part: "xl/comments1.xml",
      start: stretchOf(SHEET_COMMENT_TEXT, "Tariq Bensalem")[0],
      end: stretchOf(SHEET_COMMENT_TEXT, "Tariq Bensalem")[1],
    }),
  ],
};

const keyOf = (file: DeidentifyFileRef): string =>
  file.kind === "workspace"
    ? file.path
    : file.kind === "attachment"
      ? file.attachmentId
      : file.stagedId;

/** A server in memory: it keeps a layer for each file and changes it the way the real one does. */
const fakeClient = (files: Readonly<Record<string, FakeFile>>) => {
  const layers = new Map<string, DeidentifyLayer>();
  const pictures: Array<string> = [];
  const asked: Array<DeidentifyOfficeLayoutWant> = [];
  const rescans: Array<string> = [];
  let made = 0;
  /** The text of the file a change is being made to, where it is a text file. */
  let written = LETTER;
  /** The words the person said are never hidden, as the folder's list and the computer's. */
  const neverHidden = { folder: [] as Array<string>, computer: [] as Array<string> };
  // As the server says it: items that mention one value share its `value`.
  const valued = (item: DeidentifyItem): DeidentifyItem =>
    item.preview === undefined || item.value !== undefined
      ? item
      : { ...item, value: valueKey(item.preview) };
  /** Every layer as the lists decide it: a word on one is kept, and says so. */
  const listsChanged = () => {
    const listKey = (words: string) => valueKey(words, true);
    const kept = new Set([...neverHidden.folder, ...neverHidden.computer].map(listKey));
    for (const [key, layer] of layers) {
      layers.set(key, {
        ...layer,
        revision: String(Number(layer.revision) + 1),
        items: layer.items.map((item): DeidentifyItem => {
          const listed = item.preview !== undefined && kept.has(listKey(item.preview));
          if (listed) return { ...item, action: "keep", rule: "keep" };
          if (item.rule !== "keep") return item;
          const { rule: _rule, ...plain } = item;
          return { ...plain, action: layer.defaultMode };
        }),
      });
    }
  };
  const layerOf = (key: string): DeidentifyLayer => {
    const file = files[key];
    if (file === undefined) throw new Error(`No such file: ${key}`);
    const existing = layers.get(key);
    if (existing !== undefined) return existing;
    const layer: DeidentifyLayer = {
      family: file.family,
      defaultMode: "mask",
      reviewState: "unreviewed",
      items: file.items.map(valued),
      unchecked: file.unchecked === true,
      ...(file.uncheckedReason === undefined ? {} : { uncheckedReason: file.uncheckedReason }),
      ...(file.coverUnreadMarks === undefined ? {} : { coverUnreadMarks: file.coverUnreadMarks }),
      fileRevision: key,
      revision: "0",
    };
    layers.set(key, layer);
    return layer;
  };
  const changed = (layer: DeidentifyLayer, change: DeidentifyLayerChange): DeidentifyLayer => {
    switch (change.type) {
      case "setDefaultMode":
        return {
          ...layer,
          defaultMode: change.mode,
          items: layer.items.map((item) =>
            item.source === "auto" && item.action !== "keep"
              ? { ...item, action: change.mode }
              : item,
          ),
        };
      case "setItemAction":
        return {
          ...layer,
          items: layer.items.map((item) =>
            item.id === change.id ? { ...item, action: change.action } : item,
          ),
        };
      case "setValueAction":
        return {
          ...layer,
          items: layer.items.map((item) =>
            item.value === change.value ? { ...item, action: change.action } : item,
          ),
        };
      case "hideValue": {
        // Found in the letter's text wherever it stands, in any case, as the server finds it.
        const value = valueKey(change.phrase, true);
        const matcher = makeKnownValueMatcher([
          { token: "words", surfaces: [change.phrase], pinned: true },
        ]);
        const taken = layer.items.flatMap((item) =>
          item.target.type === "text" ? [item.target] : [],
        );
        const found = (layer.family === "text" ? (matcher?.find(written) ?? []) : [])
          .filter((span) =>
            taken.every((other) => span.end <= other.start || span.start >= other.end),
          )
          .map((span): DeidentifyItem => {
            made += 1;
            return {
              id: `hidden-${made}`,
              source: "auto",
              action: change.action,
              kind: "OTHER",
              label: "Other",
              preview: written.slice(span.start, span.end),
              value,
              rule: "hide",
              target: { type: "text", start: span.start, end: span.end },
            };
          });
        return {
          ...layer,
          items: [
            ...layer.items.map((item) =>
              item.preview !== undefined && valueKey(item.preview, true) === value
                ? { ...item, value, action: change.action }
                : item,
            ),
            ...found,
          ],
        };
      }
      case "addItem": {
        made += 1;
        const preview =
          change.target.type === "text"
            ? written.slice(change.target.start, change.target.end)
            : undefined;
        return {
          ...layer,
          items: [
            ...layer.items,
            {
              id: `made-${made}`,
              source: "manual",
              action: change.action,
              kind: "OTHER",
              label: "Marked by hand",
              ...(preview === undefined ? {} : { preview, value: valueKey(preview) }),
              target: change.target,
            },
          ],
        };
      }
      case "moveItem":
        return {
          ...layer,
          items: layer.items.map((item) =>
            item.id === change.id ? { ...item, target: change.target } : item,
          ),
        };
      case "removeItem":
        return { ...layer, items: layer.items.filter((item) => item.id !== change.id) };
      case "setReviewState":
        return { ...layer, reviewState: change.state };
      case "setCoverUnreadMarks":
        return { ...layer, coverUnreadMarks: change.on };
    }
  };
  const listing = (): ReadonlyArray<DeidentifyWorkspaceFile> =>
    Object.entries(files).map(([path, file]) => {
      const layer = layers.get(path);
      return {
        path,
        family: file.family,
        status: layer?.reviewState ?? "notScanned",
        itemCount: layer?.items.filter((item) => item.action !== "keep").length ?? 0,
        defaultMode: layer?.defaultMode ?? null,
      };
    });
  const policy = {
    defaultMode: "mask",
    requireReviewBeforeAi: false,
    alwaysReviewBeforeSend: false,
  } as const;
  const client: DeidentifyClient = {
    inspect: async (file, options): Promise<DeidentifyInspection> => {
      const key = keyOf(file);
      if (options?.rescan === true) rescans.push(key);
      return {
        ok: true,
        name: key.slice(key.lastIndexOf("/") + 1),
        canReveal: true,
        layer: layerOf(key),
        preview: (files[key] as FakeFile).preview,
      };
    },
    update: async (file, changes) => {
      const key = keyOf(file);
      const before = layerOf(key);
      const shown = files[key]?.preview;
      written = shown?.type === "text" ? shown.text : LETTER;
      const layer = {
        ...changes.reduce(changed, before),
        revision: String(Number(before.revision) + 1),
      };
      layers.set(key, layer);
      return { ok: true, layer };
    },
    layout: async (file, want) => {
      asked.push(want);
      const piece = files[keyOf(file)]?.layout?.(want);
      return piece === undefined ? { ok: false, reason: "invalid" } : { ok: true, ...piece };
    },
    picture: async (url) => {
      pictures.push(url);
      return PICTURE;
    },
    download: async () => true,
    reveal: async () => true,
    stage: async () => ({ ok: false, reason: "unsupported" }),
    workspace: async () => ({ ok: true, policy, files: listing(), truncated: false }),
    scan: async (_projectId, paths) => {
      for (const path of paths ?? Object.keys(files)) layerOf(path);
      return { ok: true, policy, files: listing(), truncated: false };
    },
    policy: async () => policy,
    rules: async ({ change }) => {
      if (change !== undefined) {
        const value = valueKey(change.phrase, true);
        if (change.type === "neverHide" && /^[A-Z]{2}\d{10,}$/u.test(change.phrase)) {
          return { ok: false, reason: "fixedFormat" };
        }
        neverHidden.folder = neverHidden.folder.filter((words) => valueKey(words, true) !== value);
        if (change.type === "neverHide") neverHidden.folder.push(change.phrase);
        listsChanged();
      }
      return { ok: true, neverHide: neverHidden.folder };
    },
    everywhere: async (action, words) => {
      const value = valueKey(words, true);
      neverHidden.computer = neverHidden.computer.filter(
        (entry) => valueKey(entry, true) !== value,
      );
      if (action === "neverHide") neverHidden.computer.push(words);
      listsChanged();
      return { ok: true };
    },
  };
  return { client, layers, pictures, asked, rescans, neverHidden };
};

const workspaceFile = (path: string): DeidentifyFileRef => ({
  kind: "workspace",
  projectId: "project",
  path,
});

const openStudio = async (
  path: string,
  files: Readonly<Record<string, FakeFile>>,
  // A window as wide as a desktop's: the list of items stays beside the file.
  window: readonly [width: number, height: number] = [1280, 800],
  wrap: (ui: ReactNode) => ReactNode = (ui) => ui,
) => {
  await page.viewport(...window);
  const fake = fakeClient(files);
  const screen = await render(
    wrap(
      <DeidentifyStudioDialog
        client={fake.client}
        file={workspaceFile(path)}
        onOpenChange={() => undefined}
        open
      />,
    ),
  );
  return { ...fake, screen };
};

const INTERFACES = [
  { language: "en", dir: "ltr" },
  { language: "ar", dir: "rtl" },
] as const;

/** The app in one of its languages: its words, and the direction its pages run in. */
const inInterface = async ({ language, dir }: (typeof INTERFACES)[number]) => {
  initializeI18n();
  const translations = language === "en" ? null : await getTranslationsSnapshot(language);
  document.documentElement.dir = dir;
  return {
    wrap: (ui: ReactNode): ReactNode =>
      translations === null ? (
        ui
      ) : (
        <GTProvider locale={language} translations={translations}>
          {ui}
        </GTProvider>
      ),
    [Symbol.dispose]: () => document.documentElement.removeAttribute("dir"),
  };
};

/** Where `words` are drawn inside `within`, however many elements their letters are in. */
const drawnAt = (within: Element, words: string): DOMRect => {
  const walker = document.createTreeWalker(within, NodeFilter.SHOW_TEXT);
  const nodes: Array<{ readonly node: Text; readonly from: number }> = [];
  let text = "";
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    nodes.push({ node: node as Text, from: text.length });
    text += node.textContent ?? "";
  }
  const start = text.indexOf(words);
  if (start === -1) throw new Error(`"${words}" is not drawn in "${text}"`);
  const holder = (offset: number, endOfWords: boolean) => {
    const found = nodes.findLast((entry) =>
      endOfWords ? entry.from < offset : entry.from <= offset,
    );
    if (found === undefined) throw new Error("no text is drawn");
    return [found.node, offset - found.from] as const;
  };
  const range = document.createRange();
  range.setStart(...holder(start, false));
  range.setEnd(...holder(start + words.length, true));
  return range.getBoundingClientRect();
};

const PHONE = "+966 55 010 0142";
const MOBILE = "+966 50 123 4567";
const REFERENCE = "INV-2026/014";
const MANAGER = "خالد العتيبي";
const DEPUTY = "سعد الحربي";

/**
 * An Arabic letter as a Word file holds it: the parties' names, then lines that each hold a
 * phone number and a reference, every line a word longer so that one of them reaches the
 * margin inside the number. The number is written in two runs, as Word writes what was edited.
 */
const arabicLetter = (): FakeFile => {
  const lines = [
    `ويمثلها مديرها العام ${MANAGER} ونائبه ${DEPUTY}، ووقّع عنها ${MANAGER}.`,
    ...Array.from(
      { length: 14 },
      (_, index) =>
        `${"البند ".repeat(index + 4)}للتواصل هاتف ${PHONE} والمرجع ${REFERENCE} داخل المملكة.`,
    ),
    `الجوال: ${MOBILE}`,
  ];
  const text = `${lines.join("\n")}\n`;
  const starts = lines.map(
    (_, index) => lines.slice(0, index).join("\n").length + (index > 0 ? 1 : 0),
  );
  const person = (id: string, words: string, from = 0): DeidentifyItem => {
    const start = text.indexOf(words, from);
    return {
      id,
      source: "auto",
      action: "mask",
      kind: "PERSON",
      label: "Name",
      preview: words,
      target: { type: "xml", part: BODY, start, end: start + words.length },
    };
  };
  return {
    family: "docx",
    preview: {
      type: "office",
      parts: [{ name: BODY, role: "body", number: 1, text }],
      media: [],
      outline: {
        type: "pages",
        loose: [],
        pages: [{ width: 595, height: 842, places: [{ part: BODY, start: 0, end: text.length }] }],
      },
    },
    items: [
      person("manager", MANAGER),
      person("deputy", DEPUTY),
      person("signed", MANAGER, text.indexOf(DEPUTY)),
      // As a detector finds a number: its digits, without the plus in front of them.
      {
        id: "mobile",
        source: "auto",
        action: "redact",
        kind: "PHONE",
        label: "Phone",
        preview: MOBILE.slice(1),
        target: {
          type: "xml",
          part: BODY,
          start: text.indexOf(MOBILE) + 1,
          end: text.indexOf(MOBILE) + MOBILE.length,
        },
      },
    ],
    layout: (want) =>
      want.type !== "pages"
        ? undefined
        : {
            styles: [{ size: 11 }],
            content: {
              type: "pages",
              pages: [
                {
                  index: 0,
                  part: BODY,
                  width: 595,
                  height: 842,
                  margin: { top: 72, end: 72, bottom: 72, start: 72, header: 36, footer: 36 },
                  header: null,
                  footer: null,
                  notes: [],
                  blocks: lines.map((line, index) => {
                    const start = starts[index] ?? 0;
                    const end = start + line.length;
                    const phone = line.indexOf(PHONE);
                    const cut = phone === -1 ? end : start + phone + 7;
                    return {
                      type: "paragraph" as const,
                      style: 0,
                      rtl: true,
                      inlines: [
                        { type: "text" as const, start, end: cut, style: 0 },
                        ...(cut < end
                          ? [{ type: "text" as const, start: cut, end, style: 0 }]
                          : []),
                      ],
                    };
                  }),
                },
              ],
            },
          },
  };
};

const ARABIC_NAMED = "اتفاقية تسوية.docx";

/** A drag across the page, in shares of its width and height. */
const drag = async (
  target: Element,
  from: { x: number; y: number },
  to: { x: number; y: number },
) => {
  const bounds = target.getBoundingClientRect();
  const at = (point: { x: number; y: number }) => ({
    bubbles: true,
    button: 0,
    pointerId: 1,
    clientX: bounds.left + bounds.width * point.x,
    clientY: bounds.top + bounds.height * point.y,
  });
  await act(() => target.dispatchEvent(new PointerEvent("pointerdown", at(from))));
  await act(() => target.dispatchEvent(new PointerEvent("pointermove", at(to))));
  await act(() => target.dispatchEvent(new PointerEvent("pointerup", at(to))));
};

describe("de-identification studio", () => {
  it("draws a box on a picture and switches it between mask, redact and keep", async () => {
    const { screen, layers } = await openStudio("scan.png", { "scan.png": IMAGE_FILE });
    await using _screen = screen;
    const sheet = page.getByTestId("deidentify-page");
    await expect.element(sheet).toBeVisible();
    await expect
      .element(sheet.getByRole("button", { name: "IBAN" }))
      .toHaveAttribute("data-action", "mask");

    await drag(sheet.element(), { x: 0.1, y: 0.1 }, { x: 0.4, y: 0.3 });
    // By how its name starts: a redacted box says so after its name.
    const box = sheet.getByRole("button", { name: /^Marked by hand/ });
    await expect.element(box).toHaveAttribute("data-action", "mask");
    const target = layers.get("scan.png")?.items.find((item) => item.source === "manual")?.target;
    expect(target?.type).toBe("region");
    if (target?.type !== "region") return;
    expect(target.polygon[0]?.x).toBeCloseTo(0.1, 2);
    expect(target.polygon[2]?.y).toBeCloseTo(0.3, 2);

    // The box just drawn is the chosen one: its actions are already open.
    const actions = page.getByTestId("deidentify-box-actions");
    await actions.getByRole("button", { name: "Redact" }).click();
    await expect.element(box).toHaveAttribute("data-action", "redact");
    await actions.getByRole("button", { name: "Keep" }).click();
    await expect.element(box).toHaveAttribute("data-action", "keep");

    // A drawn box can be dragged somewhere else.
    await drag(box.element(), { x: 0.5, y: 0.5 }, { x: 2, y: 2 });
    await expect
      .poll(() => {
        const moved = layers
          .get("scan.png")
          ?.items.find((item) => item.source === "manual")?.target;
        return moved?.type === "region" ? moved.polygon[0]?.x : undefined;
      })
      .toBeGreaterThan(0.3);

    await userEvent.keyboard("{Delete}");
    await expect.element(box).not.toBeInTheDocument();
    expect(layers.get("scan.png")?.items.map((item) => item.id)).toEqual(["code"]);
  });

  it("downloads the copy only once a redaction just made has reached the server", async () => {
    const fake = fakeClient({ "scan.png": IMAGE_FILE });
    let answer = () => {};
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const exported: Array<ReadonlyArray<string>> = [];
    const client: DeidentifyClient = {
      ...fake.client,
      update: async (file, changes) => {
        await held;
        return fake.client.update(file, changes);
      },
      download: async () => {
        exported.push(fake.layers.get("scan.png")?.items.map((item) => item.action) ?? []);
        return true;
      },
    };
    await page.viewport(1280, 800);
    await using _screen = await render(
      <DeidentifyStudioDialog
        client={client}
        file={workspaceFile("scan.png")}
        onOpenChange={() => undefined}
        open
      />,
    );
    const sheet = page.getByTestId("deidentify-page");
    const box = sheet.getByRole("button", { name: /^IBAN/ });
    await box.click();
    await page
      .getByTestId("deidentify-box-actions")
      .getByRole("button", { name: "Redact" })
      .click();
    await expect.element(box).toHaveAttribute("data-action", "redact");

    const download = page.getByRole("button", { name: "Download de-identified copy" });
    await download.click();
    await expect.element(download).toBeDisabled();
    expect(exported).toEqual([]);

    answer();
    await expect.poll(() => exported).toEqual([["redact"]]);
    await expect.element(download).toBeEnabled();
  });

  it("masks, redacts and clears a whole column from its header", async () => {
    const { screen, layers } = await openStudio("people.csv", { "people.csv": SHEET_FILE });
    await using _screen = screen;
    const header = page.getByRole("button", { name: "Column IBAN" });
    await header.click();
    const actions = page.getByTestId("deidentify-cells-actions");
    await actions.getByRole("button", { name: "Mask column" }).click();
    await expect.element(header).toHaveAttribute("data-action", "mask");
    expect(layers.get("people.csv")?.items[0]?.target).toMatchObject({
      type: "cells",
      scope: "column",
      startColumn: 1,
      startRow: 1,
      endRow: null,
    });
    // The header's own row is left alone; every row under it is tinted.
    await expect
      .element(page.getByRole("cell", { name: "IBAN", exact: true }))
      .not.toHaveAttribute("data-action");
    expect(document.querySelector('[data-cell="2:1"]')?.getAttribute("data-action")).toBe("mask");

    await actions.getByRole("button", { name: "Redact column" }).click();
    await expect.element(header).toHaveAttribute("data-action", "redact");
    expect(layers.get("people.csv")?.items).toHaveLength(1);

    await page.getByRole("button", { name: "Clear column" }).click();
    await expect.element(header).not.toHaveAttribute("data-action");
    expect(layers.get("people.csv")?.items).toHaveLength(0);
  });

  it("shows a workbook as it is dressed, and marks its cells by what they hold", async () => {
    const { screen, layers } = await openStudio("payroll.xlsx", { "payroll.xlsx": WORKBOOK_FILE });
    await using _screen = screen;
    const cellAt = (place: string) =>
      document.querySelector<HTMLTableCellElement>(`[data-cell="${place}"]`);
    await expect.poll(() => cellAt("0:0")).not.toBeNull();
    // The title runs over the columns it is merged across; the cells under it are not drawn.
    expect(cellAt("0:0")?.colSpan).toBe(3);
    expect(cellAt("0:1")).toBeNull();
    expect(cellAt("0:0")?.getBoundingClientRect().width).toBeCloseTo(
      (cellAt("2:0")?.getBoundingClientRect().width ?? 0) +
        (cellAt("2:1")?.getBoundingClientRect().width ?? 0) +
        (cellAt("2:2")?.getBoundingClientRect().width ?? 0),
      0,
    );
    expect(getComputedStyle(cellAt("1:0") as Element).backgroundColor).toBe("rgb(31, 56, 100)");
    // A date reads as the sheet writes it. The mark is on the cell, which holds the number.
    expect(cellAt("2:1")?.textContent).toBe("1 Mar 2026");
    await userEvent.click(cellAt("2:1") as Element);
    await page
      .getByTestId("deidentify-cells-actions")
      .getByRole("button", { name: "Mask cells" })
      .click();
    await expect
      .poll(() => layers.get("payroll.xlsx")?.items[0]?.target)
      .toMatchObject({ type: "cells", startRow: 2, startColumn: 1, endRow: 2, endColumn: 1 });

    // A sheet that runs right to left has its first column at the right.
    await page.getByRole("group", { name: "Sheets" }).getByText("الرواتب").click();
    await expect.poll(() => cellAt("1:0")?.textContent).toBe("هدى القحطاني");
    const first = cellAt("1:0")?.getBoundingClientRect();
    const second = cellAt("1:1")?.getBoundingClientRect();
    expect(first?.left).toBeGreaterThan(second?.left ?? Infinity);
  });

  it("marks words selected with the mouse, once or wherever they stand", async () => {
    const { screen, layers } = await openStudio("letter.txt", { "letter.txt": TEXT_FILE });
    await using _screen = screen;
    const text = page.getByText("today. Huda signed it", { exact: false });
    await expect.element(text).toBeVisible();
    const node = text.element().firstChild as Text;
    const start = (node.textContent ?? "").indexOf("Huda");
    await act(() => {
      window.getSelection()?.setBaseAndExtent(node, start, node, start + 4);
      node.parentElement?.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });

    // Only here: one mark, made by hand, where the words were selected.
    await page
      .getByTestId("deidentify-selection-actions")
      .getByRole("button", { name: "Only here" })
      .click();
    const byHand = () => layers.get("letter.txt")?.items.filter((item) => item.source === "manual");
    await expect.poll(() => byHand()?.map((item) => item.preview)).toEqual(["Huda"]);
    await page.getByRole("button", { name: "Delete" }).first().click();
    await expect.poll(() => byHand()).toEqual([]);

    // Mask: the words are hidden wherever they stand in the file.
    await act(() => {
      window.getSelection()?.setBaseAndExtent(node, start, node, start + 4);
      node.parentElement?.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    await page
      .getByTestId("deidentify-selection-actions")
      .getByRole("button", { name: "Mask", exact: true })
      .click();
    await expect
      .poll(() =>
        layers
          .get("letter.txt")
          ?.items.filter((item) => item.rule === "hide")
          .map((item) => `${item.preview}:${item.action}`),
      )
      .toEqual(["Huda:mask", "Huda:mask"]);
    const row = () => document.querySelector('[data-slot=deidentify-value][data-rule="hide"]');
    await expect.poll(() => row()?.getAttribute("data-places")).toBe("2");

    // What was found is switched from the stretch itself.
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "IBAN", exact: true })
      .first()
      .click();
    await page
      .getByTestId("deidentify-span-actions")
      .getByRole("button", { name: "Redact" })
      .click();
    await expect.poll(() => layers.get("letter.txt")?.items[0]?.action).toBe("redact");
  });

  it("shows the copy in place of the file, and the file again", async () => {
    const { screen, pictures } = await openStudio("letter.txt", {
      "letter.txt": TEXT_FILE,
      "scan.png": IMAGE_FILE,
    });
    await using _screen = screen;
    await expect.element(page.getByText(IBAN, { exact: true }).first()).toBeVisible();
    await page.getByRole("group", { name: "Mode" }).getByRole("button", { name: "Redact" }).click();
    await page.getByRole("button", { name: "De-identified" }).click();
    const letter = page.getByRole("dialog").getByText("Pay", { exact: false }).first();
    await expect.poll(() => letter.element().parentElement?.textContent).toContain("[REDACTED]");
    expect(letter.element().parentElement?.textContent).not.toContain(IBAN);
    await page.getByRole("button", { name: "Original" }).click();
    await expect.poll(() => letter.element().parentElement?.textContent).toContain(IBAN);

    await screen.rerender(
      <DeidentifyStudioDialog
        client={fakeClient({ "scan.png": IMAGE_FILE }).client}
        file={workspaceFile("scan.png")}
        onOpenChange={() => undefined}
        open
      />,
    );
    await expect.element(page.getByTestId("deidentify-page")).toBeVisible();
    expect(pictures).toEqual([]);
  });

  it("goes through a folder's files one after another", async () => {
    await page.viewport(1280, 800);
    const fake = fakeClient({
      "letter.txt": TEXT_FILE,
      "people.csv": SHEET_FILE,
      "scan.png": IMAGE_FILE,
    });
    await using _screen = await render(
      <WorkspaceDeidentifyDrawer
        client={fake.client}
        onOpenChange={() => undefined}
        open
        projectId="project"
      />,
    );
    await page.getByRole("button", { name: "Scan all" }).click();
    await expect
      .poll(() => document.querySelector('[data-path="scan.png"]')?.getAttribute("data-status"))
      .toBe("unreviewed");

    await page.getByRole("button", { name: /letter\.txt/ }).click();
    const studio = page.getByRole("dialog", { name: "letter.txt" });
    await expect.element(studio).toBeVisible();
    await expect.element(studio.getByText("1 / 3")).toBeVisible();
    await expect.element(studio.getByRole("button", { name: "Previous file" })).toBeDisabled();

    await studio.getByRole("button", { name: "Mark reviewed" }).click();
    // Marking a file reviewed moves on to the next one.
    const next = page.getByRole("dialog", { name: "people.csv" });
    await expect.element(next.getByText("2 / 3")).toBeVisible();
    expect(fake.layers.get("letter.txt")?.reviewState).toBe("reviewed");

    await userEvent.keyboard("]");
    const last = page.getByRole("dialog", { name: "scan.png" });
    await expect.element(last.getByText("3 / 3")).toBeVisible();
    await expect.element(last.getByRole("button", { name: "Next file" })).toBeDisabled();
    await userEvent.keyboard("[[");
    await expect.element(page.getByRole("dialog", { name: "people.csv" })).toBeVisible();
  });
});

describe("reviewing the files of a chat that is under way", () => {
  const MID_CHAT_NOTE =
    "Changes apply to your AI's copy on your next message. Earlier messages keep what was already sent.";
  const note = () => document.querySelector('[data-slot="deidentify-mid-chat-note"]');
  const chatOf = (fields: Partial<WorkingCopyStatus>) => ({
    mode: "redact" as const,
    files: chatFilesOf({
      threadId: ThreadId.make("thread-1"),
      active: true,
      mode: "redacted",
      items: [],
      attached: 0,
      withheld: [],
      held: [],
      approval: false,
      progress: null,
      ...fields,
    }),
  });
  const listed = () =>
    [...document.querySelectorAll<HTMLElement>("[data-review-files-list] > li")].map(
      (row) => row.dataset.attachedFile ?? row.querySelector("button")?.dataset.path,
    );

  it("says when a change reaches the AI, only for a file already in a chat's copy", async () => {
    await page.viewport(1280, 800);
    const fake = fakeClient({ "letter.txt": TEXT_FILE });
    await using screen = await render(
      <DeidentifyStudioDialog
        client={fake.client}
        file={workspaceFile("letter.txt")}
        onOpenChange={() => undefined}
        open
      />,
    );
    await expect.element(page.getByRole("dialog", { name: "letter.txt" })).toBeVisible();
    expect(note()).toBeNull();

    await screen.rerender(
      <DeidentifyStudioDialog
        chatMode="mask"
        client={fake.client}
        file={workspaceFile("letter.txt")}
        inChatCopy
        onOpenChange={() => undefined}
        open
      />,
    );
    await expect.element(page.getByText(MID_CHAT_NOTE)).toBeVisible();
    // One line under the bar, above the file.
    const bar = document.querySelector("[data-studio-file]")?.closest("header");
    expect(note()?.previousElementSibling).toBe(bar);
  });

  it("keeps folder choices editable until the computer confirms them, even on a narrow screen", async () => {
    await page.viewport(390, 740);
    const fake = fakeClient({ "letter.txt": TEXT_FILE });
    const writes: Array<Parameters<DeidentifyClient["policy"]>[0]> = [];
    const client: DeidentifyClient = {
      ...fake.client,
      policy: async (input) => {
        writes.push(input);
        const old = await fake.client.policy(input);
        return old !== null && writes.length > 1
          ? { ...old, protection: input.policy?.protection }
          : old;
      },
    };
    await using _screen = await render(
      <WorkspaceDeidentifyDrawer
        client={client}
        projectId="folder"
        open
        onOpenChange={() => undefined}
      />,
    );
    const edit = page.getByRole("button", { name: "Change protection" });
    await edit.click();
    const dialog = page.getByRole("dialog", { name: "Folder protection" });
    const save = dialog.getByRole("button", { name: "Save protection" });
    await dialog.getByRole("radio", { name: /Custom/ }).click();
    await dialog.getByRole("radio", { name: "Show days apart" }).click();
    await dialog.getByRole("radio", { name: "Show age ranges" }).click();
    await dialog.getByRole("switch", { name: "All monetary amounts, including pay" }).click();
    await expect.element(dialog.getByRole("switch", { name: "Salaries and pay" })).toBeDisabled();
    const words = dialog.getByRole("textbox", { name: /Always hide/ });
    await words.fill("xy");
    await expect.element(save).toBeDisabled();
    await words.fill("  الصفقة الأولى\nProject Green\nProject Green");
    await save.click();
    await expect.element(dialog.getByText(/did not confirm/)).toBeVisible();
    const panel = document.querySelector("[data-folder-protection-editor]");
    expect(panel?.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
    expect(panel?.getBoundingClientRect().height).toBeLessThanOrEqual(window.innerHeight);
    await save.click();
    await expect.element(edit).toBeVisible();
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual({
      projectId: "folder",
      policy: {
        protection: {
          ...GENERAL_PROTECTION,
          ages: "bands",
          dates: "relative",
          amounts: true,
          terms: ["الصفقة الأولى", "Project Green"],
        },
      },
    });
    await edit.click();
    await expect.element(words).toHaveValue("الصفقة الأولى\nProject Green");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    expect(writes).toHaveLength(2);
  });

  it("starts at the chat's own files, attached ones first, and opens one in the chat's mode", async () => {
    await page.viewport(1280, 800);
    const fake = fakeClient({
      "letter.txt": TEXT_FILE,
      "people.csv": SHEET_FILE,
      "scan.png": IMAGE_FILE,
      "att-lease": TEXT_FILE,
    });
    await using _screen = await render(
      <WorkspaceDeidentifyDrawer
        chat={chatOf({
          items: [{ path: "people.csv", kind: "file", files: 1, withheld: 0 }],
          attached: 1,
          attachedFiles: [
            { id: "att-lease", name: "lease.txt", reviewed: false },
            { id: "att-scan", name: "scan.heic", reviewed: false, withheld: "unsupported" },
          ],
        })}
        client={{
          ...fake.client,
          // The folder as the computer lists it: an attachment is not one of its files.
          workspace: async (projectId) => {
            const all = await fake.client.workspace(projectId);
            return all.ok
              ? { ...all, files: all.files.filter((file) => file.path !== "att-lease") }
              : all;
          },
        }}
        onOpenChange={() => undefined}
        open
        projectId="project"
      />,
    );
    const filters = page.getByRole("group", { name: "Filter" });
    await expect
      .element(filters.getByRole("button", { name: "This chat" }))
      .toHaveAttribute("aria-pressed", "true");
    // What was attached, then the one file of the folder this chat was given.
    await expect.poll(listed).toEqual(["att-lease", "att-scan", "people.csv"]);
    await expect.element(page.getByText("Attached", { exact: true })).toBeVisible();
    await expect
      .element(page.getByText("Left out: this kind of file cannot be de-identified"))
      .toBeVisible();
    // A file the studio cannot read is listed, not offered.
    expect(document.querySelector('[data-attached-file="att-scan"] button')).toBeNull();

    await page.getByRole("button", { name: /lease\.txt/ }).click();
    const studio = page.getByRole("dialog", { name: "att-lease" });
    await expect.element(studio).toBeVisible();
    await expect.element(studio.getByText(MID_CHAT_NOTE)).toBeVisible();
    // The chat is Redacted: the file follows it, and the choice is the chat's.
    await expect
      .element(studio.getByRole("group", { name: "Mode" }))
      .toHaveAttribute("data-disabled");
    await expect.element(studio.getByText("1 / 2")).toBeVisible();
    await userEvent.keyboard("]");
    const next = page.getByRole("dialog", { name: "people.csv" });
    await expect.element(next.getByText("2 / 2")).toBeVisible();
    await expect.element(next.getByText(MID_CHAT_NOTE)).toBeVisible();
    await userEvent.keyboard("{Escape}");

    // The folder's other files are a tab away, and open as they did before.
    await filters.getByRole("button", { name: "All" }).click();
    await expect.poll(listed).toEqual(["letter.txt", "people.csv", "scan.png"]);
    await page.getByRole("button", { name: /letter\.txt/ }).click();
    await expect.element(page.getByRole("dialog", { name: "letter.txt" })).toBeVisible();
    expect(note()).toBeNull();
  });

  it("lists what was attached to a chat with no folder, and the folder's files when no chat has any", async () => {
    await page.viewport(1280, 800);
    const fake = fakeClient({ "letter.txt": TEXT_FILE, "att-lease": TEXT_FILE });
    await using screen = await render(
      <WorkspaceDeidentifyDrawer
        chat={chatOf({
          attached: 1,
          attachedFiles: [{ id: "att-lease", name: "lease.txt", reviewed: true }],
        })}
        client={fake.client}
        onOpenChange={() => undefined}
        open
        projectId={null}
      />,
    );
    await expect.poll(listed).toEqual(["att-lease"]);
    await expect.element(page.getByText("Attached · Reviewed")).toBeVisible();
    // No folder: nothing to scan, to sort, or to set a rule for.
    expect(page.getByRole("button", { name: "Scan all" }).query()).toBeNull();
    expect(page.getByRole("group", { name: "Filter" }).query()).toBeNull();
    expect(document.querySelector("[data-review-stop-choice]")).toBeNull();
    await page.getByRole("button", { name: /lease\.txt/ }).click();
    await expect.element(page.getByRole("dialog", { name: "att-lease" })).toBeVisible();
    await userEvent.keyboard("{Escape}");

    // A chat that was given nothing has no tab of its own: the folder's list is as it was.
    await screen.rerender(
      <WorkspaceDeidentifyDrawer
        chat={chatOf({})}
        client={fake.client}
        onOpenChange={() => undefined}
        open
        projectId="project"
      />,
    );
    const filters = page.getByRole("group", { name: "Filter" });
    await expect
      .element(filters.getByRole("button", { name: "Needs review" }))
      .toHaveAttribute("aria-pressed", "true");
    expect(filters.getByRole("button", { name: "This chat" }).query()).toBeNull();
  });
});

// Made-up people and places, each written more than once and in more than one way.
const NOTE =
  "Sami Alharbi wrote from Riyadh. SAMI ALHARBI signed in Riyadh. Alharbi asked about Project Sidr; project sidr is late.";
const at = (words: string, nth = 0): DeidentifyItem["target"] => {
  let start = -1;
  for (let seen = 0; seen <= nth; seen += 1) start = NOTE.indexOf(words, start + 1);
  return { type: "text", start, end: start + words.length };
};
const NOTE_FILE: FakeFile = {
  family: "text",
  preview: { type: "text", text: NOTE },
  items: [
    { ...found("name-1", "Sami Alharbi", at("Sami Alharbi")), kind: "PERSON", label: "Name" },
    { ...found("city-1", "Riyadh", at("Riyadh")), kind: "LOCATION", label: "Place" },
    { ...found("name-2", "SAMI ALHARBI", at("SAMI ALHARBI")), kind: "PERSON", label: "Name" },
    { ...found("city-2", "Riyadh", at("Riyadh", 1)), kind: "LOCATION", label: "Place" },
  ],
};

describe("deciding by value in the studio", () => {
  const openNote = async () => {
    const opened = await openStudio("note.txt", { "note.txt": NOTE_FILE });
    const rail = page.getByRole("complementary", { name: "Items" });
    const rowOf = (id: string) =>
      rail
        .element()
        .querySelector<HTMLElement>(`[data-slot=deidentify-value][data-item-id="${id}"]`);
    const actions = () =>
      opened.layers.get("note.txt")?.items.map((item) => `${item.id}:${item.action}`);
    return { ...opened, rail, rowOf, actions };
  };

  it("lists a value once with its places, and decides them with one choice or one by one", async () => {
    const { screen, rail, rowOf, actions } = await openNote();
    await using _screen = screen;
    await expect.poll(() => rowOf("name-1")?.getAttribute("data-places")).toBe("2");
    expect(rowOf("name-2")).toBeNull();
    expect(rowOf("name-1")?.textContent).toContain("2 places");
    expect(rail.element().querySelectorAll("[data-slot=deidentify-value]")).toHaveLength(2);

    // One choice for the value: every place it stands at, in whatever case.
    await userEvent.click(
      (rowOf("name-1") as HTMLElement).querySelector('[aria-label="Keep"]') as HTMLElement,
    );
    await expect
      .poll(actions)
      .toEqual(["name-1:keep", "city-1:mask", "name-2:keep", "city-2:mask"]);
    // No notice: the choice was made on the value itself.
    expect(document.querySelector("[data-testid=deidentify-notice]")).toBeNull();

    // Opened, each place can be decided on its own, and the value says its places differ.
    await userEvent.click(
      (rowOf("name-1") as HTMLElement).querySelector('[aria-label="Show places"]') as HTMLElement,
    );
    const second = rail.element().querySelector<HTMLElement>('[data-place-of="name-2"]');
    await userEvent.click(second?.querySelector('[aria-label="Redact"]') as HTMLElement);
    await expect
      .poll(actions)
      .toEqual(["name-1:keep", "city-1:mask", "name-2:redact", "city-2:mask"]);
    await expect.poll(() => rowOf("name-1")?.getAttribute("data-action")).toBe("mixed");
  });

  it("makes a choice at one mark for every mention, and takes it back to the one place", async () => {
    const { screen, actions } = await openNote();
    await using _screen = screen;
    const mark = () => document.querySelector<HTMLElement>('mark[data-item-id="city-2"]');
    await expect.poll(mark).not.toBeNull();
    await act(() => mark()?.click());
    await page
      .getByTestId("deidentify-span-actions")
      .getByRole("button", { name: "Redact" })
      .click();
    await expect
      .poll(actions)
      .toEqual(["name-1:mask", "city-1:redact", "name-2:mask", "city-2:redact"]);
    const notice = page.getByTestId("deidentify-notice");
    const said = (testId: string) => document.querySelector(`[data-testid=${testId}]`)?.textContent;
    await expect
      .poll(() => said("deidentify-notice"))
      .toContain("Changed at all 2 places of “Riyadh”.");

    await notice.getByRole("button", { name: "Only here" }).click();
    await expect
      .poll(actions)
      .toEqual(["name-1:mask", "city-1:mask", "name-2:mask", "city-2:redact"]);
    await expect.poll(() => document.querySelector("[data-testid=deidentify-notice]")).toBeNull();
  });

  it("hides words nothing found from the find box, and offers a name's part that stands alone", async () => {
    const { screen, layers, rail } = await openNote();
    await using _screen = screen;
    const hidden = () =>
      layers
        .get("note.txt")
        ?.items.filter((item) => item.rule === "hide")
        .map((item) => item.preview);
    const box = rail.getByRole("searchbox", { name: "Find and hide" });
    await box.fill("Project Sidr");
    // Counted before anything is hidden, in whatever case the file writes it.
    await expect
      .poll(() => document.querySelector("[data-slot=deidentify-find-count]")?.textContent)
      .toContain("2 places in this file.");
    await rail.getByRole("button", { name: "Mask all" }).click();
    await expect.poll(hidden).toEqual(["Project Sidr", "project sidr"]);
    await expect
      .poll(() => document.querySelector("[data-testid=deidentify-notice]")?.textContent)
      .toContain("“Project Sidr” is hidden at 2 places here");
    await expect.element(box).toHaveValue("");

    // The family name written alone is offered, and hidden only when asked.
    const offered = rail.getByRole("button", { name: "Hide Alharbi too, 1 place" });
    await expect.element(offered).toBeVisible();
    await offered.click();
    await expect.poll(hidden).toEqual(["Project Sidr", "project sidr", "Alharbi"]);
    await expect
      .poll(() => rail.getByRole("button", { name: /^Hide Alharbi too/u }).query())
      .toBeNull();

    // Too few letters name too much: nothing is offered to hide.
    await box.fill("Sa");
    await expect.element(rail.getByRole("button", { name: "Mask all" })).toBeDisabled();
  });

  it("asks before words are never hidden, shows what the list keeps, and hides them again", async () => {
    const { screen, rail, rowOf, actions, neverHidden } = await openNote();
    await using _screen = screen;
    await expect.poll(() => rowOf("city-1")).not.toBeNull();
    // Kept in this file first: only then is a list offered.
    expect(rail.getByRole("button", { name: "Never hide these words…" }).query()).toBeNull();
    await userEvent.click(
      (rowOf("city-1") as HTMLElement).querySelector('[aria-label="Keep"]') as HTMLElement,
    );
    await rail.getByRole("button", { name: "Never hide these words…" }).click();
    const asked = page.getByTestId("deidentify-never-hide");
    const question = () =>
      document.querySelector("[data-testid=deidentify-never-hide]")?.textContent;
    await expect.poll(question).toContain("Riyadh");
    expect(question()).toContain("sent to your AI as written");
    await asked.getByRole("button", { name: "In this folder" }).click();
    await expect.poll(() => neverHidden.folder).toEqual(["Riyadh"]);
    expect(neverHidden.computer).toEqual([]);

    // The list decides it now, and the file says so where the value is listed.
    await expect.poll(() => rowOf("city-1")?.getAttribute("data-rule")).toBe("keep");
    expect(rowOf("city-1")?.textContent).toContain("Sent as written: on your list.");
    expect(rail.element().textContent).toContain("Never hidden, by your list");

    await rail.getByRole("button", { name: "Hide again" }).click();
    await expect.poll(() => neverHidden.folder).toEqual([]);
    await expect
      .poll(actions)
      .toEqual(["name-1:mask", "city-1:mask", "name-2:mask", "city-2:mask"]);
  });

  it("refuses to stop hiding a detail of a fixed form, and says why", async () => {
    const { screen } = await openStudio("letter.txt", { "letter.txt": TEXT_FILE });
    await using _screen = screen;
    const rail = page.getByRole("complementary", { name: "Items" });
    await rail.getByRole("button", { name: "Keep" }).click();
    await rail.getByRole("button", { name: "Never hide these words…" }).click();
    const asked = page.getByTestId("deidentify-never-hide");
    await asked.getByRole("button", { name: "In this folder" }).click();
    await expect
      .poll(
        () =>
          document.querySelector("[data-testid=deidentify-never-hide] [role=alert]")?.textContent,
      )
      .toContain("always hidden");
    // Nothing changed: the detail is on no list.
    await asked.getByRole("button", { name: "Cancel" }).click();
    expect(rail.element().textContent).not.toContain("Never hidden, by your list");
  });
});

describe("Word and PowerPoint files in the studio", () => {
  const actions = () => page.getByTestId("deidentify-span-actions");
  const markOf = (id: string, within: ParentNode = document) =>
    within.querySelector<HTMLElement>(`[data-item-id="${id}"]`);
  const boundsOf = (selector: string, within: ParentNode = document) => {
    const element = within.querySelector(selector);
    if (element === null) throw new Error(`nothing matches ${selector}`);
    return element.getBoundingClientRect();
  };

  it("shows a contract as its pages, and switches a mark in a table cell and in the letterhead", async () => {
    const { screen, layers } = await openStudio("agreement.docx", {
      "agreement.docx": CONTRACT_FILE,
    });
    await using _screen = screen;
    const pages = () => [...document.querySelectorAll("[data-slot=deidentify-office-page]")];
    await expect.poll(() => pages().length).toBe(2);
    await expect.poll(() => markOf("head")).not.toBeNull();

    // A page of the file: A4 upright, the letterhead over the text, the footer at its foot.
    const sheet = pages()[0] as Element;
    const paper = sheet.getBoundingClientRect();
    expect(paper.width / paper.height).toBeCloseTo(595.3 / 841.9, 1);
    const head = boundsOf("[data-office-region=header]", sheet);
    const body = boundsOf("[data-office-region=body]", sheet);
    const foot = boundsOf("[data-office-region=footer]", sheet);
    expect(head.bottom).toBeLessThanOrEqual(body.top + 1);
    expect(foot.bottom).toBeCloseTo(paper.bottom, 0);
    const title = page.getByText("SERVICE AGREEMENT").element().getBoundingClientRect();
    expect((title.left + title.right) / 2).toBeCloseTo((paper.left + paper.right) / 2, -1);
    // The footnote stands at the foot of the page that refers to it, the comment beside it.
    expect(boundsOf("[data-office-region=footnotes]", sheet).top).toBeGreaterThan(body.bottom - 1);
    expect(boundsOf("[data-office-region=comments]").left).toBeGreaterThanOrEqual(paper.right);

    // The value found in the schedule is marked inside its cell, and switched from there.
    const cell = markOf("cell") as HTMLElement;
    expect(cell.closest("td")).not.toBeNull();
    expect(cell.textContent).toBe(SCHEDULE_IBAN);
    await cell.click();
    await actions().getByRole("button", { name: "Redact" }).click();
    await expect.poll(() => markOf("cell")?.getAttribute("data-action")).toBe("redact");
    expect(layers.get("agreement.docx")?.items[0]?.action).toBe("redact");

    // The letterhead is one part drawn on every page: its mark is switched on all of them.
    expect(markOf("head", sheet)?.closest("[data-office-region=header]")).not.toBeNull();
    await (markOf("head", sheet) as HTMLElement).click();
    await actions().getByRole("button", { name: "Keep" }).click();
    await expect
      .poll(() => pages().map((each) => markOf("head", each)?.getAttribute("data-action")))
      .toEqual(["keep", "keep"]);

    // Words selected on the page are marked where they stand in the file.
    const clause = page.getByText("The study covers the ports", { exact: false });
    const node = clause.element().firstChild as Text;
    const start = (node.textContent ?? "").indexOf("Jubail");
    await act(() => {
      window.getSelection()?.setBaseAndExtent(node, start, node, start + 6);
      node.parentElement?.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    await page
      .getByTestId("deidentify-selection-actions")
      .getByRole("button", { name: "Only here" })
      .click();
    const written = (contract as unknown as OfficeFixture).parts.find((part) => part.name === BODY);
    const at = written?.text.indexOf("Jubail") ?? -1;
    await expect
      .poll(
        () => layers.get("agreement.docx")?.items.find((item) => item.source === "manual")?.target,
      )
      .toEqual({ type: "xml", part: BODY, start: at, end: at + 6 });

    // As the copy: what stands in each value's place, in the cell and at the foot of the page.
    await page.getByRole("button", { name: "De-identified" }).click();
    await expect
      .poll(() => sheet.querySelector("td [data-stand-in=redact]")?.textContent)
      .toBe("[REDACTED]");
    expect(
      sheet.querySelector("[data-office-region=footnotes] [data-stand-in=mask]"),
    ).not.toBeNull();
    // A kept value reads as it is written.
    expect(sheet.querySelector("[data-office-region=header]")?.textContent).toContain(
      "Najd Harbor Logistics Co.",
    );
    expect(sheet.textContent).not.toContain(SCHEDULE_IBAN);
  });

  it("keeps a right-to-left contract right to left, and its marks where they are", async () => {
    const { screen } = await openStudio("agreement-ar.docx", {
      "agreement-ar.docx": ARABIC_CONTRACT_FILE,
    });
    await using _screen = screen;
    await expect.poll(() => markOf("head")).not.toBeNull();
    const sheet = document.querySelector("[data-slot=deidentify-office-page]") as Element;
    const paper = sheet.getBoundingClientRect();

    // The table is mirrored: its first column stands at the right, its text starts at the right.
    const table = sheet.querySelector("[data-slot=deidentify-office-table]") as HTMLTableElement;
    expect(table.dir).toBe("rtl");
    const [first, , last] = [...table.rows[0]!.cells].map((cell) => cell.getBoundingClientRect());
    expect(first!.left).toBeGreaterThan(last!.left);
    const heading = page.getByText("نطاق الخدمات").element();
    expect(heading.closest("p")?.dir).toBe("rtl");
    expect(heading.getBoundingClientRect().right).toBeCloseTo(
      paper.right - (72 * paper.width) / 595.3,
      -1,
    );

    const cell = markOf("cell") as HTMLElement;
    expect(cell.closest("td")).toBe(table.rows[1]!.cells[2]);
    await cell.click();
    await actions().getByRole("button", { name: "Redact" }).click();
    await expect.poll(() => markOf("cell")?.getAttribute("data-action")).toBe("redact");

    const head = markOf("head") as HTMLElement;
    expect(head.textContent).toBe("شركة ميناء نجد للخدمات اللوجستية");
    await head.click();
    await actions().getByRole("button", { name: "Keep" }).click();
    await expect.poll(() => markOf("head")?.getAttribute("data-action")).toBe("keep");
  });

  it("shows a deck slide by slide, and switches a mark in a text box, a table and the notes", async () => {
    const { screen, asked, layers } = await openStudio("board.pptx", { "board.pptx": DECK_FILE });
    await using _screen = screen;
    const stage = () =>
      document.querySelector(
        "[data-slot=deidentify-office-surface] [data-slot=deidentify-office-slide]",
      );
    await expect.poll(() => stage()?.getAttribute("data-part")).toBe("ppt/slides/slide1.xml");
    const slide = (stage() as Element).getBoundingClientRect();
    expect(slide.width / slide.height).toBeCloseTo(16 / 9, 2);
    // The title stands where its layout puts it: across the middle, centred.
    const title = page.getByText("Board Update: Q1 2026").last().element().getBoundingClientRect();
    expect((title.left + title.right) / 2).toBeCloseTo((slide.left + slide.right) / 2, -1);
    expect(title.top).toBeGreaterThan(slide.top + slide.height * 0.3);
    expect(title.bottom).toBeLessThan(slide.top + slide.height * 0.55);

    // The strip moves between slides, and says how much each still hides.
    const strip = page.getByRole("navigation", { name: "Slides" });
    await expect
      .element(strip.getByRole("button", { name: "Slide 2" }))
      .toHaveAttribute("data-hidden", "2");
    await strip.getByRole("button", { name: "Slide 2" }).click();
    await expect.poll(() => stage()?.getAttribute("data-part")).toBe("ppt/slides/slide2.xml");
    const shown = stage() as Element;
    await expect.poll(() => markOf("box", shown)).not.toBeNull();
    const here = shown.getBoundingClientRect();

    // The text box is where the file puts it: right of the bullets, under the picture.
    const box = (markOf("box", shown) as HTMLElement).getBoundingClientRect();
    const bullets = page.getByText("leads the coastal route study", { exact: false }).last();
    expect(box.left).toBeGreaterThan(bullets.element().getBoundingClientRect().right - 40);
    expect(box.left).toBeGreaterThan(here.left + here.width * 0.55);
    const photo = boundsOf('[data-media="ppt/media/quay.png"]', shown);
    expect(photo.width / photo.height).toBeCloseTo(360 / 225, 1);
    expect(box.top).toBeGreaterThan(photo.bottom);
    // What the master draws on every slide is shown on this one.
    expect(shown.textContent).toContain("Prepared by Huda Al-Qahtani · Confidential");

    await (markOf("box", shown) as HTMLElement).click();
    await actions().getByRole("button", { name: "Redact" }).click();
    await expect.poll(() => markOf("box", shown)?.getAttribute("data-action")).toBe("redact");

    // The speaker's notes are under the slide, and marked the same way.
    const notes = page.getByRole("region", { name: "Speaker notes" });
    await expect.element(notes).toBeVisible();
    expect(notes.element().getBoundingClientRect().top).toBeGreaterThanOrEqual(here.bottom);
    const said = markOf("said", notes.element()) as HTMLElement;
    await said.click();
    await actions().getByRole("button", { name: "Keep" }).click();
    await expect.poll(() => markOf("said")?.getAttribute("data-action")).toBe("keep");
    expect(layers.get("board.pptx")?.items.map((item) => item.action)).toEqual([
      "redact",
      "keep",
      "mask",
      // The same name on another slide: a choice is made for the value, wherever it stands.
      "redact",
    ]);

    // An item chosen from the list brings its slide up: here, a name in a table's cell.
    await page
      .getByRole("complementary", { name: "Items" })
      .getByRole("button", { name: /Mariam Haddad$/u })
      .click();
    await expect.poll(() => stage()?.getAttribute("data-part")).toBe("ppt/slides/slide3.xml");
    await expect.poll(() => markOf("row", stage() as Element)?.closest("td")).not.toBeNull();
    // A chart is drawn in its own frame, from what the file keeps of it.
    await strip.getByRole("button", { name: "Slide 4" }).click();
    await expect.poll(() => stage()?.querySelector("[data-office-chart=bar]")).not.toBeNull();

    // A slide in Arabic reads from the right, and its text box is marked like any other.
    await strip.getByRole("button", { name: "Slide 5" }).click();
    await expect.poll(() => stage()?.getAttribute("data-part")).toBe("ppt/slides/slide5.xml");
    const arabic = stage() as Element;
    await expect.poll(() => markOf("arabic", arabic)).not.toBeNull();
    const line = page.getByText("يقود طارق بن سالم", { exact: false }).last().element();
    expect(line.closest("p")?.dir).toBe("rtl");
    expect(line.getBoundingClientRect().right).toBeGreaterThan(here.left + here.width * 0.8);
    await (markOf("arabic", arabic) as HTMLElement).click();
    await actions().getByRole("button", { name: "Redact" }).click();
    await expect.poll(() => markOf("arabic", arabic)?.getAttribute("data-action")).toBe("redact");

    // Each slide was asked for once, however often it was drawn large or small.
    const parts = asked.flatMap((want) => (want.type === "part" ? [want.part] : []));
    expect(new Set(parts).size).toBe(parts.length);
  });

  it("draws every slide of a deck at one size, with notes under it or with none", async () => {
    // Wide and short: the slide is as tall as the room allows, and notes take a share of that.
    const { screen } = await openStudio("board.pptx", { "board.pptx": DECK_FILE }, [1440, 720]);
    await using _screen = screen;
    const stage = () =>
      document.querySelector(
        "[data-slot=deidentify-office-surface] [data-slot=deidentify-office-slide]",
      );
    const strip = page.getByRole("navigation", { name: "Slides" });
    const widthOf = async (number: number) => {
      await strip.getByRole("button", { name: `Slide ${number}` }).click();
      await expect
        .poll(() => stage()?.getAttribute("data-part"))
        .toBe(`ppt/slides/slide${number}.xml`);
      return Math.round((stage() as Element).getBoundingClientRect().width);
    };
    // The second slide has speaker's notes; the first and the third have none.
    const second = await widthOf(2);
    expect(second).toBeGreaterThan(300);
    expect(await widthOf(1)).toBe(second);
    expect(await widthOf(3)).toBe(second);
  });

  it("marks a master's small print, a chart's words and a diagram's on the slide, and switches them", async () => {
    const { screen, layers } = await openStudio("board.pptx", {
      "board.pptx": DECK_BESIDE_FILE,
    });
    await using _screen = screen;
    const stage = () =>
      document.querySelector<HTMLElement>(
        "[data-slot=deidentify-office-surface] [data-slot=deidentify-office-slide]",
      );
    const strip = page.getByRole("navigation", { name: "Slides" });
    const actionOf = (id: string) =>
      layers.get("board.pptx")?.items.find((item) => item.id === id)?.action;
    await strip.getByRole("button", { name: "Slide 4" }).click();
    await expect.poll(() => stage()?.getAttribute("data-part")).toBe("ppt/slides/slide4.xml");
    const slide = (stage() as HTMLElement).getBoundingClientRect();

    // The chart is drawn from the file's own values: two series of three bars, on the theme's
    // colour and the file's own.
    const chart = () => stage()?.querySelector<HTMLElement>("[data-office-chart=bar]") ?? null;
    await expect.poll(chart).not.toBeNull();
    const bars = [...(chart() as HTMLElement).querySelectorAll("rect")];
    expect(bars.map((bar) => bar.getAttribute("fill"))).toEqual([
      ...Array.from({ length: 3 }, () => "#1f3864"),
      ...Array.from({ length: 3 }, () => "#f2b233"),
    ]);
    const frame = (chart() as HTMLElement).getBoundingClientRect();
    expect(frame.width / frame.height).toBeCloseTo(552 / 324, 1);
    const plot = bars.map((bar) => bar.getBoundingClientRect());
    const foot = Math.max(...plot.map((bar) => bar.bottom));
    // The tallest bar is the largest value, and every bar stands on the same line.
    expect(Math.min(...plot.map((bar) => bar.top))).toBe(plot[0]?.top);
    expect(plot.every((bar) => Math.abs(bar.bottom - foot) < 1)).toBe(true);

    // A category under its bars and a series in the legend are the chart's own text: each is
    // marked where it is drawn, and switched there.
    const lead = markOf("lead", chart() as HTMLElement) as HTMLElement;
    expect(lead.textContent).toBe("Mariam Haddad");
    expect(lead.getBoundingClientRect().top).toBeGreaterThan(foot - 1);
    const series = markOf("series", chart() as HTMLElement) as HTMLElement;
    expect(series.getBoundingClientRect().top).toBeGreaterThan(lead.getBoundingClientRect().bottom);
    await series.click();
    await actions().getByRole("button", { name: "Redact" }).click();
    await expect
      .poll(() => markOf("series", chart() as HTMLElement)?.dataset.action)
      .toBe("redact");
    await lead.click();
    await actions().getByRole("button", { name: "Keep" }).click();
    await expect.poll(() => actionOf("lead")).toBe("keep");
    expect(actionOf("series")).toBe("redact");
    // Words selected on the chart are marked in the chart's part.
    const label = [...(chart() as HTMLElement).querySelectorAll("[data-offset]")].find(
      (stretch) => stretch.textContent === "Jubail port",
    )?.firstChild as Text;
    await act(() => {
      window.getSelection()?.setBaseAndExtent(label, 0, label, 6);
      label.parentElement?.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    await page
      .getByTestId("deidentify-selection-actions")
      .getByRole("button", { name: "Only here" })
      .click();
    const chartText =
      (deck as unknown as OfficeFixture).parts.find((part) => part.name === DECK_CHART)?.text ?? "";
    await expect
      .poll(() => layers.get("board.pptx")?.items.find((item) => item.source === "manual")?.target)
      .toEqual({
        type: "xml",
        part: DECK_CHART,
        start: chartText.indexOf("Jubail"),
        end: chartText.indexOf("Jubail") + 6,
      });

    // The master's small print is at the foot of the slide, in the master's own part.
    const print = markOf("print", stage() as HTMLElement) as HTMLElement;
    expect(print.closest(`[data-part="${MASTER}"]`)).not.toBeNull();
    expect(print.getBoundingClientRect().top).toBeGreaterThan(slide.top + slide.height * 0.85);
    await print.click();
    await actions().getByRole("button", { name: "Redact" }).click();
    await expect.poll(() => actionOf("print")).toBe("redact");
    // It is one item, shown once in the list, and the same mark on every slide of the master.
    const rail = page.getByRole("complementary", { name: "Items" });
    expect(rail.element().querySelectorAll('[data-item-id="print"]')).toHaveLength(1);
    await strip.getByRole("button", { name: "Slide 2" }).click();
    await expect.poll(() => stage()?.getAttribute("data-part")).toBe("ppt/slides/slide2.xml");
    await expect.poll(() => markOf("print", stage() as HTMLElement)?.dataset.action).toBe("redact");
    // The small pictures of the slides draw their pictures too.
    await expect
      .poll(() => strip.element().querySelector('[data-media="ppt/media/quay.png"] img'))
      .not.toBeNull();

    // An item of a chart, chosen from the list, brings up the slide the chart is on; as the
    // copy, the chart shows what stands in the value's place.
    await rail
      .getByRole("button", { name: /Tariq Bensalem$/u })
      .first()
      .click();
    await expect.poll(() => stage()?.getAttribute("data-part")).toBe("ppt/slides/slide4.xml");
    await page.getByRole("button", { name: "De-identified" }).click();
    await expect
      .poll(() => chart()?.querySelector("[data-stand-in=redact]")?.textContent)
      .toBe("[REDACTED]");
    expect(chart()?.textContent).toContain("Mariam Haddad");
    expect(chart()?.textContent).not.toContain("Tariq Bensalem");
    await page.getByRole("button", { name: "Original" }).click();

    // What is found where no slide shows it (the workbook under the chart, who the file says
    // wrote it) is listed after the slide, by what it is.
    const beside = (part: string) =>
      document.querySelector<HTMLElement>(`section[data-part="${part}"]`);
    await expect
      .poll(() => beside("docProps/core.xml")?.textContent)
      .toContain("Document properties");
    expect(beside(CHART_DATA)?.textContent).toContain("Workbook data");
    await (markOf("author", beside("docProps/core.xml") as HTMLElement) as HTMLElement).click();
    await page.getByTestId("deidentify-span-actions").getByRole("button", { name: "Keep" }).click();
    await expect.poll(() => actionOf("author")).toBe("keep");

    // A diagram is drawn as its shapes, each with its own words; how a shape is described is
    // drawn nowhere, and is listed under the slide.
    await strip.getByRole("button", { name: "Slide 6" }).click();
    await expect.poll(() => stage()?.getAttribute("data-part")).toBe("ppt/slides/slide6.xml");
    const box = markOf("box", stage() as HTMLElement) as HTMLElement;
    const shape = box.closest<HTMLElement>(`[data-part="${DIAGRAM}"]`);
    expect(shape).not.toBeNull();
    const boxes = [...(stage() as HTMLElement).querySelectorAll(`[data-part="${DIAGRAM}"]`)];
    expect(boxes).toHaveLength(3);
    expect(boxes.indexOf(shape as HTMLElement)).toBe(1);
    await box.click();
    await actions().getByRole("button", { name: "Redact" }).click();
    await expect.poll(() => actionOf("box")).toBe("redact");
    const under = (stage() as HTMLElement).getBoundingClientRect().bottom;
    const described = markOf("described") as HTMLElement;
    expect(described.closest("[data-quiet=copy]")).not.toBeNull();
    expect(described.getBoundingClientRect().top).toBeGreaterThanOrEqual(under);
    // So is what the diagram's data says a second time: found there, it is marked there.
    const data = markOf("data") as HTMLElement;
    expect(data.closest('[data-office-undrawn="ppt/diagrams/data1.xml"]')).not.toBeNull();
    expect(data.getBoundingClientRect().top).toBeGreaterThanOrEqual(under);
    await data.click();
    await actions().getByRole("button", { name: "Keep" }).click();
    await expect.poll(() => actionOf("data")).toBe("keep");
  });

  it("marks a master's Arabic small print and a chart that runs from the right, in an app that reads right to left", async () => {
    // The app itself in a right-to-left language, as it is for a person who reads Arabic.
    document.documentElement.dir = "rtl";
    using _direction = { [Symbol.dispose]: () => document.documentElement.removeAttribute("dir") };
    const { screen, layers } = await openStudio("board.pptx", {
      "board.pptx": DECK_BESIDE_FILE,
    });
    await using _screen = screen;
    const stage = () =>
      document.querySelector<HTMLElement>(
        "[data-slot=deidentify-office-surface] [data-slot=deidentify-office-slide]",
      );
    const actionOf = (id: string) =>
      layers.get("board.pptx")?.items.find((item) => item.id === id)?.action;
    await page
      .getByRole("navigation", { name: "Slides" })
      .getByRole("button", { name: "Slide 5" })
      .click();
    await expect.poll(() => stage()?.getAttribute("data-part")).toBe("ppt/slides/slide5.xml");
    const slide = (stage() as HTMLElement).getBoundingClientRect();

    // The master's Arabic small print reads from the right, at the slide's far edge.
    const print = markOf("printArabic", stage() as HTMLElement) as HTMLElement;
    expect(print.closest("p")?.dir).toBe("rtl");
    expect(print.closest(`[data-part="${MASTER}"]`)).not.toBeNull();
    expect(print.getBoundingClientRect().right).toBeGreaterThan(slide.left + slide.width * 0.9);
    await print.click();
    await actions().getByRole("button", { name: "Redact" }).click();
    await expect.poll(() => actionOf("printArabic")).toBe("redact");
    // The choice opens beside the mark, inside the window.
    const choice = actions().element().getBoundingClientRect();
    expect(choice.left).toBeGreaterThanOrEqual(0);
    expect(choice.right).toBeLessThanOrEqual(window.innerWidth);

    // The chart's first category stands at the right, as the file has it, and is marked there.
    const chart = stage()?.querySelector<HTMLElement>("[data-office-chart=bar]") as HTMLElement;
    const lead = markOf("leadArabic", chart) as HTMLElement;
    const second = page.getByText("هدى القحطاني").last().element().getBoundingClientRect();
    expect(lead.getBoundingClientRect().left).toBeGreaterThan(second.right);
    const [first, last] = [...chart.querySelectorAll("rect")].map((bar) =>
      bar.getBoundingClientRect(),
    );
    expect(first!.left).toBeGreaterThan(last!.right);
    // The value axis is ruled at the right of the plot.
    const ruled = [...chart.querySelectorAll("text")].map((tick) => tick.getBoundingClientRect());
    expect(Math.min(...ruled.map((tick) => tick.left))).toBeGreaterThan(first!.right);
    await lead.click();
    await actions().getByRole("button", { name: "Keep" }).click();
    await expect.poll(() => actionOf("leadArabic")).toBe("keep");
    await expect.poll(() => markOf("leadArabic", chart)?.dataset.action).toBe("keep");
  });

  it("draws a report's chart and diagram on the page, and a workbook's chart under its sheet", async () => {
    const opened = await openStudio("report.docx", { "report.docx": REPORT_FILE });
    {
      await using _screen = opened.screen;
      const sheet = () => document.querySelector<HTMLElement>("[data-slot=deidentify-office-page]");
      await expect.poll(() => sheet()?.querySelector("[data-office-chart=bar]")).not.toBeNull();
      const chart = sheet()?.querySelector<HTMLElement>("[data-office-chart=bar]") as HTMLElement;
      // The chart stands in the text where the file anchors it, inside the page's margins.
      const paper = (sheet() as HTMLElement).getBoundingClientRect();
      const frame = chart.getBoundingClientRect();
      expect(frame.left).toBeGreaterThan(paper.left);
      expect(frame.right).toBeLessThan(paper.right);
      expect(frame.top).toBeGreaterThan(
        page.getByText("Fees by milestone").element().getBoundingClientRect().bottom - 1,
      );
      const owner = markOf("owner", chart) as HTMLElement;
      await owner.click();
      await actions().getByRole("button", { name: "Redact" }).click();
      await expect.poll(() => markOf("owner", chart)?.dataset.action).toBe("redact");
      // A diagram is its words in a frame, each marked in the diagram's own part.
      const signer = markOf("signer", sheet() as HTMLElement) as HTMLElement;
      expect(signer.closest('[data-part="word/diagrams/drawing1.xml"]')).not.toBeNull();
      await signer.click();
      await actions().getByRole("button", { name: "Keep" }).click();
      await expect
        .poll(() => opened.layers.get("report.docx")?.items.map((item) => item.action))
        .toEqual(["redact", "keep"]);
    }

    const { screen, layers } = await openStudio("payroll.xlsx", {
      "payroll.xlsx": WORKBOOK_BESIDE_FILE,
    });
    await using _screen = screen;
    const chart = () => document.querySelector<HTMLElement>("[data-office-chart=pie]");
    await expect.poll(chart).not.toBeNull();
    // A doughnut of two slices in the file's colours, under the grid of the sheet it is on.
    const slices = [...(chart() as HTMLElement).querySelectorAll("path")];
    expect(slices.map((slice) => slice.getAttribute("fill"))).toEqual(["#1f3864", "#f2b233"]);
    const grid = (document.querySelector("table") as HTMLElement).getBoundingClientRect();
    expect((chart() as HTMLElement).getBoundingClientRect().top).toBeGreaterThanOrEqual(
      grid.bottom,
    );
    const slice = markOf("slice", chart() as HTMLElement) as HTMLElement;
    await slice.click();
    await actions().getByRole("button", { name: "Redact" }).click();
    await expect.poll(() => markOf("slice", chart() as HTMLElement)?.dataset.action).toBe("redact");
    // A comment is no cell's value: it is listed under the sheet, and marked like a page.
    const comment = document.querySelector<HTMLElement>('section[data-part="xl/comments1.xml"]');
    expect(comment?.textContent).toContain("Comments");
    // A part nothing was found in is not listed.
    expect(document.querySelector('section[data-part="xl/workbook.xml"]')).toBeNull();
    await (markOf("asked", comment as HTMLElement) as HTMLElement).click();
    await actions().getByRole("button", { name: "Keep" }).click();
    await expect
      .poll(() => layers.get("payroll.xlsx")?.items.map((item) => item.action))
      .toEqual(["redact", "keep"]);
    // The chart belongs to its sheet: another sheet does not show it.
    await page.getByRole("group", { name: "Sheets" }).getByText("الرواتب").click();
    await expect.poll(chart).toBeNull();
  });

  it("draws only the pages near the screen of a long document", async () => {
    const { screen, asked } = await openStudio("long.docx", { "long.docx": longDocument(200) });
    await using _screen = screen;
    const drawn = () => document.querySelectorAll("[data-slot=deidentify-office-page]").length;
    await expect.poll(drawn).toBeGreaterThan(0);
    // Two hundred pages have their places in the column, and a handful are drawn.
    expect(document.querySelectorAll("[data-page]")).toHaveLength(200);
    expect(drawn()).toBeLessThan(8);
    const first = asked.flatMap((want) => (want.type === "pages" ? [want.from] : []));
    expect(Math.max(...first)).toBeLessThan(12);

    // An item on the last page, chosen from the list, brings that page up and shows its mark.
    await page
      .getByRole("complementary", { name: "Items" })
      .getByRole("button", { name: /Clause$/u })
      .click();
    await expect.poll(() => document.querySelector('[data-item-id="far"]')).not.toBeNull();
    await expect
      .poll(() => document.querySelector('[data-page="199"] [data-item-id="far"]'))
      .not.toBeNull();
    const pages = asked.flatMap((want) => (want.type === "pages" ? [want.from] : []));
    expect(pages).toContain(196);
    // What was passed on the way was never fetched, and the first pages were taken down again.
    expect(new Set(pages).size).toBeLessThan(10);
    await expect.poll(drawn).toBeLessThan(8);
    expect(document.querySelector('[data-page="0"] [data-slot=deidentify-office-page]')).toBeNull();
  });
});

const regionAt = (x: number, y: number): DeidentifyItem["target"] => ({
  type: "region",
  page: 0,
  polygon: [
    { x, y },
    { x: x + 0.12, y },
    { x: x + 0.12, y: y + 0.06 },
    { x, y: y + 0.06 },
  ],
});

const unreadAt = (id: string, origin: "unreadable" | "ink", x: number, y: number) => {
  const { preview: _preview, ...item } = found(id, "", regionAt(x, y));
  return { ...item, kind: "OTHER", label: "Unread writing", origin };
};

/** A scanned form: three values that were read, and three places nothing could read. */
const FORM_FILE: FakeFile = {
  family: "image",
  preview: IMAGE_FILE.preview,
  items: [
    unreadAt("blot-1", "unreadable", 0.1, 0.1),
    { ...found("person", "Huda Al-Qahtani", regionAt(0.1, 0.3)), kind: "PERSON", label: "Name" },
    unreadAt("blot-2", "unreadable", 0.4, 0.1),
    { ...found("firm", "Najd Harbor Logistics", regionAt(0.4, 0.3)), kind: "ORG", label: "Org" },
    { ...found("port", "Jubail Port Co.", regionAt(0.7, 0.3)), kind: "ORG", label: "Org" },
    unreadAt("scrawl", "ink", 0.7, 0.1),
  ],
};

const openForm = async (wrap?: (ui: ReactNode) => ReactNode) => {
  const opened = await openStudio("form.png", { "form.png": FORM_FILE }, undefined, wrap);
  // By its role alone: its name is in the interface's language.
  const rail = page.getByRole("complementary");
  await expect.element(rail).toBeVisible();
  const within = <E extends HTMLElement>(selector: string) =>
    rail.element().querySelector<E>(selector);
  const chip = (category: string) =>
    within<HTMLElement>(`[data-slot=deidentify-category-filters] [data-category="${category}"]`);
  const listed = () =>
    [...rail.element().querySelectorAll("[data-slot=deidentify-value]")].map((row) =>
      row.getAttribute("data-item-id"),
    );
  const box = (id: string) =>
    document.querySelector<HTMLElement>(`[data-testid=deidentify-page] [data-item-id="${id}"]`);
  const choose = (id: string) =>
    act(() => {
      const target = box(id) as HTMLElement;
      const at = target.getBoundingClientRect();
      const point = {
        bubbles: true,
        button: 0,
        pointerId: 1,
        clientX: at.left + 2,
        clientY: at.top + 2,
      };
      target.dispatchEvent(new PointerEvent("pointerdown", point));
      target.dispatchEvent(new PointerEvent("pointerup", point));
    });
  const actions = () =>
    opened.layers.get("form.png")?.items.map((item) => `${item.id}:${item.action}`);
  const press = (element: Element | null | undefined) => userEvent.click(element as HTMLElement);
  await expect.poll(() => chip("all")).not.toBeNull();
  return { ...opened, rail, within, chip, listed, box, choose, actions, press };
};

describe("narrowing the studio's list to one kind of value", () => {
  it("counts each kind on its chip, shows that kind alone, and every kind again", async () => {
    const { screen, chip, listed, press, within } = await openForm();
    await using _screen = screen;
    expect(chip("all")?.textContent).toBe("All6");
    expect(chip("ORG")?.textContent).toBe("Organisation2");
    expect(chip("PERSON")?.textContent).toBe("Name1");
    expect(chip("unreadable")?.textContent).toBe("Unread3");
    expect(chip("all")?.getAttribute("aria-pressed")).toBe("true");

    await press(chip("ORG"));
    await expect.poll(listed).toEqual(["firm", "port"]);
    expect(chip("ORG")?.getAttribute("aria-pressed")).toBe("true");
    expect(chip("all")?.getAttribute("aria-pressed")).toBe("false");
    expect(within("[data-slot=deidentify-unread]")).toBeNull();

    // One value of a kind is decided on its own row: nothing is offered for all of it.
    await press(chip("PERSON"));
    await expect.poll(listed).toEqual(["person"]);
    expect(within("[data-slot=deidentify-category-bulk]")).toBeNull();

    // The chosen chip, pressed again, shows every kind.
    await press(chip("PERSON"));
    await expect.poll(listed).toEqual(["person", "firm", "port"]);
    expect(chip("all")?.getAttribute("aria-pressed")).toBe("true");
  });

  it("offers no chips for a file with one kind of value", async () => {
    const { screen } = await openStudio("letter.txt", { "letter.txt": TEXT_FILE });
    await using _screen = screen;
    const rail = page.getByRole("complementary", { name: "Items" });
    await expect
      .poll(() => rail.element().querySelector("[data-slot=deidentify-value]"))
      .not.toBeNull();
    expect(rail.element().querySelector("[data-slot=deidentify-category-filters]")).toBeNull();
  });

  it("lists what was read above what could not be, which opens when asked or chosen on the page", async () => {
    const { screen, listed, press, within, choose } = await openForm();
    await using _screen = screen;
    const section = () => within("[data-slot=deidentify-unread]");
    const toggle = () => section()?.querySelector<HTMLElement>("button[aria-expanded]");
    await expect.poll(listed).toEqual(["person", "firm", "port"]);
    expect(section()?.getAttribute("data-open")).toBe("false");
    expect(toggle()?.textContent).toBe("Unread3");
    // Nothing is decided for all of them from a closed section.
    expect(section()?.querySelector("[data-slot=deidentify-category-bulk]")).toBeNull();

    await press(toggle());
    await expect.poll(listed).toEqual(["person", "firm", "port", "blot-1", "blot-2", "scrawl"]);
    expect(section()?.querySelector("[data-slot=deidentify-category-bulk]")).not.toBeNull();
    await press(toggle());
    await expect.poll(listed).toEqual(["person", "firm", "port"]);

    // A place nothing could read, chosen on the page, is shown in the list.
    await choose("blot-2");
    await expect.poll(() => section()?.getAttribute("data-open")).toBe("true");
    expect(
      within('[data-slot=deidentify-value][data-item-id="blot-2"] [aria-current=true]'),
    ).not.toBeNull();
    // Closed with it still chosen, the section stays closed.
    await press(toggle());
    await expect.poll(() => section()?.getAttribute("data-open")).toBe("false");
  });

  it("opens the unread places of a file in which nothing else was found", async () => {
    const { screen } = await openStudio("scan.png", {
      "scan.png": { ...FORM_FILE, items: FORM_FILE.items.filter((item) => item.origin) },
    });
    await using _screen = screen;
    const rail = page.getByRole("complementary", { name: "Items" });
    await expect
      .poll(() =>
        rail.element().querySelector("[data-slot=deidentify-unread]")?.getAttribute("data-open"),
      )
      .toBe("true");
    expect(rail.element().querySelectorAll("[data-slot=deidentify-value]")).toHaveLength(3);
    // One kind, but one that is hidden as a precaution: it can still be told apart.
    expect(
      rail
        .element()
        .querySelector("[data-slot=deidentify-category-filters] [data-category=unreadable]"),
    ).not.toBeNull();
  });

  it("decides every value of a kind at once, in this file, and takes it back", async () => {
    const { screen, chip, press, within, actions, layers } = await openForm();
    await using _screen = screen;
    const said = () => document.querySelector("[data-testid=deidentify-notice]")?.textContent;
    const all = (name: string) =>
      within(`[data-slot=deidentify-category-bulk] [aria-label="${name}"]`);

    await press(chip("unreadable"));
    await expect.poll(() => within("[data-slot=deidentify-category-bulk]")).not.toBeNull();
    expect(within("[data-slot=deidentify-category-bulk]")?.parentElement?.textContent).toContain(
      "All 3 in Unread",
    );
    const before = layers.get("form.png")?.revision;
    await press(all("Keep all"));
    await expect
      .poll(actions)
      .toEqual([
        "blot-1:keep",
        "person:mask",
        "blot-2:keep",
        "firm:mask",
        "port:mask",
        "scrawl:keep",
      ]);
    // One change to the file for all three.
    expect(Number(layers.get("form.png")?.revision)).toBe(Number(before) + 1);
    await expect.poll(said).toContain("Kept 3 items in Unread.");
    await page.getByTestId("deidentify-notice").getByRole("button", { name: "Undo" }).click();
    await expect.poll(actions).toEqual(FORM_FILE.items.map((item) => `${item.id}:mask`));
    await expect.poll(said).toBeUndefined();

    // Values that were not treated alike go back each to what it was.
    await press(chip("ORG"));
    await press(within('[data-slot=deidentify-value][data-item-id="firm"] [aria-label="Redact"]'));
    await expect.poll(() => actions()?.[3]).toBe("firm:redact");
    await press(all("Keep all"));
    await expect.poll(() => actions()?.slice(3, 5)).toEqual(["firm:keep", "port:keep"]);
    await expect.poll(said).toContain("Kept 2 items in Organisation.");
    await press(all("Redact all"));
    await expect.poll(said).toContain("Redacted 2 items in Organisation.");
    await page.getByTestId("deidentify-notice").getByRole("button", { name: "Undo" }).click();
    await expect.poll(() => actions()?.slice(3, 5)).toEqual(["firm:keep", "port:keep"]);
    // No other kind was touched.
    expect(actions()?.[1]).toBe("person:mask");
  });

  it("lets the boxes of other kinds step back on the page, and none once every kind is shown", async () => {
    const { screen, chip, press, box, choose } = await openForm();
    await using _screen = screen;
    const dimmed = () =>
      FORM_FILE.items
        .filter((item) => box(item.id)?.getAttribute("data-dimmed") === "true")
        .map((item) => item.id);
    await expect.poll(() => box("person")).not.toBeNull();
    expect(dimmed()).toEqual([]);

    await press(chip("ORG"));
    await expect.poll(dimmed).toEqual(["blot-1", "person", "blot-2", "scrawl"]);
    expect(Number(getComputedStyle(box("person") as HTMLElement).opacity)).toBeLessThan(0.5);
    expect(getComputedStyle(box("firm") as HTMLElement).opacity).toBe("1");

    // A box of another kind can still be chosen, and is then in full sight.
    await choose("person");
    await expect.poll(dimmed).toEqual(["blot-1", "blot-2", "scrawl"]);
    expect(box("person")?.getAttribute("data-selected")).toBe("true");

    await press(chip("all"));
    await expect.poll(dimmed).toEqual([]);
  });

  it("lets the marks of other kinds step back in a text", async () => {
    const { screen } = await openStudio("note.txt", { "note.txt": NOTE_FILE });
    await using _screen = screen;
    const rail = page.getByRole("complementary", { name: "Items" });
    const mark = (id: string) => document.querySelector<HTMLElement>(`mark[data-item-id="${id}"]`);
    const chip = (category: string) =>
      rail
        .element()
        .querySelector<HTMLElement>(
          `[data-slot=deidentify-category-filters] [data-category="${category}"]`,
        );
    await expect.poll(() => chip("LOCATION")).not.toBeNull();
    expect(mark("name-1")?.hasAttribute("data-dimmed")).toBe(false);

    await userEvent.click(chip("LOCATION") as HTMLElement);
    await expect.poll(() => mark("name-1")?.getAttribute("data-dimmed")).toBe("true");
    expect(mark("name-2")?.getAttribute("data-dimmed")).toBe("true");
    expect(mark("city-1")?.hasAttribute("data-dimmed")).toBe(false);
    expect(mark("city-2")?.hasAttribute("data-dimmed")).toBe(false);

    await userEvent.click(chip("all") as HTMLElement);
    await expect.poll(() => mark("name-1")?.hasAttribute("data-dimmed")).toBe(false);
  });
});

/** A scanned PDF of twelve pages, with one value found on the fifth. */
const SCANNED_PAGES = 12;
const LATE_IBAN = "SA4420000001234567891234";
const SCANNED_FILE: FakeFile = {
  family: "pdf",
  coverUnreadMarks: false,
  preview: {
    type: "pages",
    pages: Array.from({ length: SCANNED_PAGES }, (_, index) => ({
      index,
      width: 400,
      height: 300,
      urls: {
        original: `/page/${index}?view=original`,
        deidentified: `/page/${index}?view=deidentified`,
      },
    })),
  },
  items: [
    found("late", LATE_IBAN, {
      type: "region",
      page: 4,
      polygon: [
        { x: 0.4, y: 0.7 },
        { x: 0.7, y: 0.7 },
        { x: 0.7, y: 0.76 },
        { x: 0.4, y: 0.76 },
      ],
    }),
  ],
};

describe("a document of many pages in the studio", () => {
  const openScan = async () => {
    const opened = await openStudio("scan.pdf", { "scan.pdf": SCANNED_FILE });
    const column = page.getByTestId("deidentify-pages");
    await expect.element(column).toBeVisible();
    const viewport = column.element() as HTMLElement;
    const sheets = () => [
      ...document.querySelectorAll<HTMLElement>("[data-testid=deidentify-page]"),
    ];
    const counter = () =>
      document.querySelector("[data-testid=deidentify-page-counter]")?.textContent;
    const atBottom = () => viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - 1;
    return { ...opened, viewport, sheets, counter, atBottom };
  };

  it("shows every page in one column, fetches those near the screen, and follows the page in sight", async () => {
    const { screen, viewport, sheets, counter, atBottom } = await openScan();
    await using _screen = screen;
    await expect.poll(() => sheets().length).toBe(SCANNED_PAGES);
    expect(sheets().map((sheet) => sheet.getAttribute("data-page-index"))).toEqual(
      Array.from({ length: SCANNED_PAGES }, (_, index) => String(index)),
    );
    // Each page holds its place before its picture comes: the column is as long as the document.
    expect(viewport.scrollHeight).toBeGreaterThan(viewport.clientHeight * 4);
    const drawn = () => sheets().map((sheet) => sheet.querySelector("img") !== null);
    await expect.poll(() => drawn()[0]).toBe(true);
    // A page far down the column is not fetched until it comes near.
    expect(drawn().at(-1)).toBe(false);
    expect(counter()).toBe("1 / 12");

    // The keys scroll the pages at once, without a click first.
    await expect.poll(() => document.activeElement).toBe(viewport);
    await userEvent.keyboard("{End}");
    await expect.poll(atBottom).toBe(true);
    await expect.poll(counter).toBe("12 / 12");
    await expect.poll(() => drawn().at(-1)).toBe(true);
    await expect
      .element(page.getByRole("button", { name: "Page 12", exact: true }))
      .toHaveAttribute("aria-current", "page");
    await userEvent.keyboard("{Home}");
    await expect.poll(() => viewport.scrollTop).toBe(0);
    await expect.poll(counter).toBe("1 / 12");
    for (const key of ["{PageDown}", "{ArrowDown}", " "]) {
      await userEvent.keyboard(key);
      await expect.poll(() => viewport.scrollTop).toBeGreaterThan(0);
      await userEvent.keyboard("{Home}");
      await expect.poll(() => viewport.scrollTop).toBe(0);
    }

    // A page of the column, or the studio around it, scrolls the pages too.
    for (const focused of [sheets()[0], document.querySelector<HTMLElement>("[role=dialog]")]) {
      await act(() => focused?.focus());
      expect(document.activeElement).toBe(focused);
      await userEvent.keyboard("{PageDown}");
      await expect.poll(() => viewport.scrollTop).toBeGreaterThan(0);
      await userEvent.keyboard("{End}");
      await expect.poll(atBottom).toBe(true);
      await userEvent.keyboard("{Home}");
      await expect.poll(() => viewport.scrollTop).toBe(0);
    }
  });

  it("goes to a page from the strip, and to a box chosen in the list", async () => {
    const { screen, viewport, sheets, counter } = await openScan();
    await using _screen = screen;
    await expect.poll(() => sheets().length).toBe(SCANNED_PAGES);

    await page.getByRole("button", { name: "Page 4", exact: true }).click();
    await expect.poll(counter).toBe("4 / 12");
    // The page comes to the top of the column, below its margin.
    await expect
      .poll(() =>
        Math.round(
          (sheets()[3] as HTMLElement).getBoundingClientRect().top -
            viewport.getBoundingClientRect().top,
        ),
      )
      .toBe(16);
    expect(counter()).toBe("4 / 12");
    // The keys scroll on from the page chosen.
    expect(document.activeElement).toBe(viewport);
    // Zooming keeps the same page in sight.
    await page.getByRole("button", { name: "Zoom in" }).click();
    await page.getByRole("button", { name: "Zoom in" }).click();
    await expect.poll(counter).toBe("4 / 12");
    await page.getByRole("button", { name: "Fit to width" }).click();
    await expect.poll(counter).toBe("4 / 12");

    await act(() => viewport.focus());
    await userEvent.keyboard("{Home}");
    await expect.poll(counter).toBe("1 / 12");
    const row = document.querySelector<HTMLElement>(
      '[data-slot=deidentify-value][data-item-id="late"] button',
    );
    await userEvent.click(row as HTMLElement);
    const box = () =>
      document.querySelector<HTMLElement>('[data-testid=deidentify-page] [data-item-id="late"]');
    await expect.poll(() => box()?.getAttribute("data-selected")).toBe("true");
    await expect
      .poll(() => {
        const seen = viewport.getBoundingClientRect();
        const at = (box() as HTMLElement).getBoundingClientRect();
        return at.top >= seen.top && at.bottom <= seen.bottom;
      })
      .toBe(true);
    await expect.poll(counter).toBe("5 / 12");
    expect(box()?.closest("[data-page-index]")?.getAttribute("data-page-index")).toBe("4");
  });

  it("covers a file's unread graphics when asked, and stops", async () => {
    const { screen, layers } = await openScan();
    await using _screen = screen;
    const toggle = page.getByRole("switch", { name: "Cover unreadable graphics" });
    await expect.element(toggle).toHaveAttribute("aria-checked", "false");
    await expect
      .element(page.getByText("Also hide photos and non-text graphics in this file."))
      .toBeVisible();
    await toggle.click();
    await expect.element(toggle).toHaveAttribute("aria-checked", "true");
    await expect.poll(() => layers.get("scan.pdf")?.coverUnreadMarks).toBe(true);
    await expect.element(toggle).toBeEnabled();
    await toggle.click();
    await expect.element(toggle).toHaveAttribute("aria-checked", "false");
    await expect.poll(() => layers.get("scan.pdf")?.coverUnreadMarks).toBe(false);
  });

  it("offers no such switch for a file with nothing to cover", async () => {
    const { screen } = await openStudio("letter.txt", { "letter.txt": TEXT_FILE });
    await using _screen = screen;
    await expect.element(page.getByRole("complementary")).toBeVisible();
    expect(document.querySelector("[data-slot=deidentify-cover-unread]")).toBeNull();
  });
});

const boxAt = (x: number, y: number, width: number, height: number): DeidentifyItem["target"] => ({
  type: "region",
  page: 0,
  polygon: [
    { x, y },
    { x: x + width, y },
    { x: x + width, y: y + height },
    { x, y: y + height },
  ],
});

describe("boxes inside boxes", () => {
  /** Presses the page where a person would, on whatever is drawn on top there. */
  const pressAt = async (x: number, y: number) => {
    const sheet = document.querySelector("[data-testid=deidentify-page]") as HTMLElement;
    const bounds = sheet.getBoundingClientRect();
    const point = {
      bubbles: true,
      button: 0,
      pointerId: 1,
      clientX: bounds.left + bounds.width * x,
      clientY: bounds.top + bounds.height * y,
    };
    const hit = document.elementFromPoint(point.clientX, point.clientY) as HTMLElement;
    await act(() => {
      hit.dispatchEvent(new PointerEvent("pointerdown", point));
      hit.dispatchEvent(new PointerEvent("pointerup", point));
    });
  };
  const box = (id: string) =>
    document.querySelector<HTMLElement>(`[data-testid=deidentify-page] [data-item-id="${id}"]`);
  const chosen = () =>
    document
      .querySelector("[data-testid=deidentify-page] [data-item-id][data-selected=true]")
      ?.getAttribute("data-item-id");

  it("chooses the inner box where it is, and the outer one around it, whichever came first", async () => {
    const { screen } = await openStudio("nested.png", {
      "nested.png": {
        family: "image",
        preview: IMAGE_FILE.preview,
        items: [
          { ...found("inner", "Huda", boxAt(0.3, 0.3, 0.1, 0.05)), kind: "PERSON", label: "Name" },
          // Found after the value it surrounds, as a mark nothing could read is.
          { ...unreadAt("outer", "ink", 0, 0), target: boxAt(0.1, 0.1, 0.6, 0.6) },
        ],
      },
    });
    await using _screen = screen;
    await expect.poll(() => box("outer")).not.toBeNull();

    await pressAt(0.35, 0.325);
    await expect.poll(chosen).toBe("inner");
    await pressAt(0.15, 0.6);
    await expect.poll(chosen).toBe("outer");
    // The outer box, chosen, still lets the one inside it be chosen.
    await pressAt(0.35, 0.325);
    await expect.poll(chosen).toBe("inner");
  });

  it("chooses a found box inside a box drawn around it", async () => {
    const { screen } = await openStudio("nested.png", {
      "nested.png": {
        family: "image",
        preview: IMAGE_FILE.preview,
        items: [
          { ...found("inner", "Huda", boxAt(0.3, 0.3, 0.1, 0.05)), kind: "PERSON", label: "Name" },
        ],
      },
    });
    await using _screen = screen;
    await expect.poll(() => box("inner")).not.toBeNull();
    const sheet = document.querySelector("[data-testid=deidentify-page]") as HTMLElement;
    await drag(sheet, { x: 0.2, y: 0.2 }, { x: 0.6, y: 0.6 });
    const drawn = () =>
      document.querySelector<HTMLElement>("[data-testid=deidentify-page] [data-source=manual]");
    // The box just drawn is chosen, and stays behind the one inside it.
    await expect.poll(() => drawn()?.getAttribute("data-selected")).toBe("true");
    const id = drawn()?.getAttribute("data-item-id");

    await pressAt(0.35, 0.325);
    await expect.poll(chosen).toBe("inner");
    await pressAt(0.25, 0.55);
    await expect.poll(chosen).toBe(id);
    await pressAt(0.35, 0.325);
    await expect.poll(chosen).toBe("inner");
  });

  it("leaves no stray draft box after a quick click on the page", async () => {
    const { screen } = await openStudio("quick-click.png", {
      "quick-click.png": IMAGE_FILE,
    });
    await using _screen = screen;
    await expect.poll(() => document.querySelector("[data-testid=deidentify-page]")).not.toBeNull();
    const sheet = document.querySelector("[data-testid=deidentify-page]") as HTMLElement;
    const rect = sheet.getBoundingClientRect();
    const x = rect.left + rect.width * 0.5;
    const y = rect.top + rect.height * 0.5;
    await act(async () => {
      sheet.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: x, clientY: y }),
      );
      sheet.dispatchEvent(
        new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: x, clientY: y }),
      );
    });
    expect(document.querySelector("[data-testid=deidentify-draft]")).toBeNull();
  });
});

describe.each(INTERFACES)("right-to-left content in the $language interface", (shown) => {
  const arabic = shown.language === "ar";

  it("keeps a phone number and a reference in an Arabic line in order and on one line", async () => {
    using app = await inInterface(shown);
    const { screen } = await openStudio(
      ARABIC_NAMED,
      { [ARABIC_NAMED]: arabicLetter() },
      undefined,
      app.wrap,
    );
    await using _screen = screen;
    const lines = () =>
      [...document.querySelectorAll("[data-slot=deidentify-office-page] p")].filter((line) =>
        line.textContent?.includes(PHONE),
      );
    await expect.poll(() => lines().length).toBe(14);
    for (const line of lines()) {
      // Left to right as it is dialled, the country code first, and never cut by the margin.
      const number = drawnAt(line, PHONE);
      const code = drawnAt(line, "+966");
      const last = drawnAt(line, "0142");
      expect(code.left).toBeLessThan(last.left);
      expect(code.left).toBeCloseTo(number.left, 0);
      expect(last.right).toBeCloseTo(number.right, 0);
      expect(number.height).toBeLessThan(code.height * 1.5);
      const reference = drawnAt(line, REFERENCE);
      expect(drawnAt(line, "INV-").left).toBeLessThan(drawnAt(line, "/014").left);
      expect(reference.height).toBeLessThan(code.height * 1.5);
    }
    // The line itself still runs from the right: the number stands left of the words before it.
    const first = lines()[0] as Element;
    expect(drawnAt(first, PHONE).right).toBeLessThan(drawnAt(first, "هاتف").left);
  });

  it("keeps a few letters of the file's name, and its status dot clear of the view switch, on a phone", async () => {
    using app = await inInterface(shown);
    const { screen } = await openStudio(
      "letter.txt",
      { "letter.txt": TEXT_FILE },
      [390, 780],
      app.wrap,
    );
    await using _screen = screen;
    const file = () => document.querySelector<HTMLElement>("[data-studio-file]");
    await expect.poll(() => file()?.querySelector("[role=img]")).not.toBeNull();
    const name = file()?.querySelector(".file-name")?.getBoundingClientRect();
    const dot = file()?.querySelector("[role=img]")?.getBoundingClientRect();
    const view = page
      .getByRole("group", { name: arabic ? "العرض" : "View" })
      .element()
      .getBoundingClientRect();
    if (name === undefined || dot === undefined) throw new Error("the header is not drawn");
    // The name is not squeezed away: a few letters of it stay on screen.
    expect(name.width).toBeGreaterThanOrEqual(24);
    // The dot does not touch the switch: the switch is beside it with a gap, or on a line below.
    const beside = view.top < dot.bottom && view.bottom > dot.top;
    const gap = Math.max(view.left - dot.right, dot.left - view.right);
    expect(beside ? gap : 4).toBeGreaterThanOrEqual(4);
  });

  it("shows a whole IBAN in a narrow column, and its whole stand-in", async () => {
    using app = await inInterface(shown);
    const iban = (id: string, row: number): DeidentifyItem => ({
      id,
      source: "auto",
      action: "mask",
      kind: "IBAN",
      label: "IBAN",
      preview: IBAN,
      target: {
        type: "cells",
        sheet: "الرواتب",
        scope: "cell",
        startRow: row,
        endRow: row,
        startColumn: 1,
        endColumn: 1,
      },
    });
    const narrow: FakeFile = {
      family: "xlsx",
      preview: {
        type: "sheets",
        sheets: [
          {
            name: "الرواتب",
            columnCount: 2,
            rowCount: 3,
            rows: [
              { index: 0, cells: ["الموظف", "الآيبان"] },
              { index: 1, cells: ["هدى القحطاني", IBAN] },
              { index: 2, cells: ["سارة العتيبي", IBAN] },
            ],
            // As the sheet states them: the IBAN column is narrower than an IBAN.
            look: { rtl: true, widths: [18, 9], merges: [], styles: [{}] },
          },
        ],
      },
      items: [iban("first", 1), iban("second", 2)],
    };
    const { screen } = await openStudio(
      "رواتب.xlsx",
      { "رواتب.xlsx": narrow },
      undefined,
      app.wrap,
    );
    await using _screen = screen;
    const cell = () => document.querySelector<HTMLTableCellElement>('[data-cell="1:1"]');
    await expect.poll(() => cell()?.textContent).toBe(IBAN);
    // Nothing of the value is cut, and it starts at "SA".
    const original = cell() as HTMLTableCellElement;
    // Were a value too long for any column, it would lose its end, not its start.
    expect(getComputedStyle(original).direction).toBe("ltr");
    expect(original.scrollWidth).toBeLessThanOrEqual(original.clientWidth);
    const within = original.getBoundingClientRect();
    const start = drawnAt(original, "SA03");
    expect(start.left).toBeGreaterThanOrEqual(within.left);
    expect(drawnAt(original, "7519").right).toBeLessThanOrEqual(within.right);
    expect(start.left).toBeLessThan(drawnAt(original, "7519").left);

    await page.getByRole("button", { name: arabic ? "نسخة الإرسال" : "De-identified" }).click();
    await expect.poll(() => cell()?.querySelector("[data-stand-in=mask]")).not.toBeNull();
    const shownCell = cell() as HTMLTableCellElement;
    const chip = (
      shownCell.querySelector("[data-stand-in=mask]") as Element
    ).getBoundingClientRect();
    const edges = shownCell.getBoundingClientRect();
    expect(chip.left).toBeGreaterThanOrEqual(edges.left);
    expect(chip.right).toBeLessThanOrEqual(edges.right);
  });

  describe.each([
    { layout: "wide", window: [1280, 800] },
    { layout: "phone-width", window: [390, 800] },
  ] as const)("a redacted value on the $layout layout", ({ window }) => {
    const redact = arabic ? "طمس" : "Redact";
    const marker = arabic ? "[مطموس]" : "[REDACTED]";
    const alphaOf = (colour: string): number => {
      const parts = colour.match(/[\d.]+/g) ?? [];
      return colour.startsWith("rgba") || parts.length > 3 ? Number(parts[3] ?? 1) : 1;
    };

    /** Chooses `value`, redacts it from the bar under it, and says how it is drawn then. */
    const redactFromBar = async (
      value: () => HTMLElement | null,
      bar: string,
      choose: (element: HTMLElement) => void = (element) => element.click(),
      worded: boolean | "where they fit" = true,
    ) => {
      await expect.poll(value).not.toBeNull();
      await document.fonts.ready;
      // The list of items opens beside the file a moment after it: the page is measured once
      // it has stopped being fitted to its room.
      let last = -1;
      await expect
        .poll(() => {
          const width = (value() as HTMLElement).getBoundingClientRect().width;
          const still = width === last;
          last = width;
          return still;
        })
        .toBe(true);
      const before = (value() as HTMLElement).getBoundingClientRect();
      const written = (value() as HTMLElement).textContent ?? "";
      await act(() => choose(value() as HTMLElement));
      const actions = page.getByTestId(bar);
      await expect.element(actions).toBeVisible();
      // Each button says what it does in a word beside its icon, wherever the bar has the room.
      const words = [...actions.element().querySelectorAll("[data-slot=deidentify-action-word]")];
      expect(words.length).toBeGreaterThanOrEqual(2);
      for (const word of words) {
        if (worded !== "where they fit") {
          expect(getComputedStyle(word).display === "none").toBe(!worded);
        }
        expect(word.textContent).not.toBe("");
      }
      // The bar is inside the window, and none of it is cut off: both its ends can be pressed.
      actions.element().scrollIntoView({ block: "nearest" });
      const bounds = actions.element().getBoundingClientRect();
      expect(bounds.left).toBeGreaterThanOrEqual(0);
      expect(bounds.right).toBeLessThanOrEqual(innerWidth);
      const middle = bounds.top + bounds.height / 2;
      for (const x of [bounds.left + 6, bounds.right - 6]) {
        expect(actions.element().contains(document.elementFromPoint(x, middle))).toBe(true);
      }
      await actions.getByRole("button", { name: redact, exact: false }).first().click();
      await expect.poll(() => value()?.hasAttribute("data-covered")).toBe(true);
      const covered = value() as HTMLElement;
      const after = covered.getBoundingClientRect();
      // The bar takes the room the letters took: nothing on the line moves.
      expect(after.width).toBeCloseTo(before.width, 0);
      expect(after.height).toBeCloseTo(before.height, 0);
      return { covered, written };
    };

    /** A covered stretch of text: a solid bar, its letters laid out but not drawn. */
    const expectCoveredText = (covered: HTMLElement, written: string) => {
      const look = getComputedStyle(covered);
      expect(alphaOf(look.color)).toBe(0);
      expect(alphaOf(look.backgroundColor)).toBe(1);
      // Still the chosen one, so the bar's value is plain to see.
      const chosen = covered.closest("[data-selected=true],[aria-selected=true]");
      expect(chosen).not.toBeNull();
      // A screen reader says a redacted value of its kind, and none of its letters.
      const named = covered.closest("[aria-label]") ?? covered.querySelector("[aria-label]");
      const name = named?.getAttribute("aria-label") ?? "";
      expect(name).toContain(marker);
      if (written.length > 3) expect(name).not.toContain(written);
    };

    it("is covered in a plain text", async () => {
      using app = await inInterface(shown);
      const { screen } = await openStudio(
        "letter.txt",
        { "letter.txt": TEXT_FILE },
        window,
        app.wrap,
      );
      await using _screen = screen;
      const { covered, written } = await redactFromBar(
        () => document.querySelector<HTMLElement>("[role=dialog] mark[data-item-id]"),
        "deidentify-span-actions",
      );
      expectCoveredText(covered, written);
      // Keyboard focus on it shows what is under the bar, without changing it.
      covered.focus({ focusVisible: true } as FocusOptions);
      await expect.poll(() => alphaOf(getComputedStyle(covered).color)).toBe(1);
      expect(covered.getAttribute("data-action")).toBe("redact");
    });

    it("is covered on a Word page", async () => {
      using app = await inInterface(shown);
      const { screen } = await openStudio(
        "agreement.docx",
        { "agreement.docx": CONTRACT_FILE },
        window,
        app.wrap,
      );
      await using _screen = screen;
      const { covered, written } = await redactFromBar(
        () =>
          document.querySelector<HTMLElement>(
            "[data-slot=deidentify-office-page] mark[data-item-id]",
          ),
        "deidentify-span-actions",
      );
      expectCoveredText(covered, written);
    });

    it("is covered on a slide", async () => {
      using app = await inInterface(shown);
      const { screen } = await openStudio(
        "board.pptx",
        { "board.pptx": DECK_FILE },
        window,
        app.wrap,
      );
      await using _screen = screen;
      // The second slide is the one with a value in a text box.
      await expect.poll(() => document.querySelector("button[data-hidden='2']")).not.toBeNull();
      await act(() => document.querySelector<HTMLElement>("button[data-hidden='2']")?.click());
      const { covered, written } = await redactFromBar(
        () =>
          document.querySelector<HTMLElement>(
            "[data-slot=deidentify-office-surface] [data-slot=deidentify-office-slide] mark[data-item-id]",
          ),
        "deidentify-span-actions",
        undefined,
        // Beside its strip of slides a phone-width slide has room for short words only: the
        // Arabic ones fit, the English ones give way to the icons.
        window[0] > 400 ? true : "where they fit",
      );
      expectCoveredText(covered, written);
    });

    it("is covered in a sheet's cell", async () => {
      using app = await inInterface(shown);
      const { screen } = await openStudio(
        "people.csv",
        { "people.csv": SHEET_FILE },
        window,
        app.wrap,
      );
      await using _screen = screen;
      const { covered, written } = await redactFromBar(
        () => document.querySelector<HTMLElement>('[data-cell="1:1"]'),
        "deidentify-cells-actions",
      );
      expect(written).toBe(IBAN);
      expectCoveredText(covered, written);
    });

    it("is covered on a picture, as a value in text is", async () => {
      using app = await inInterface(shown);
      const { screen } = await openStudio("scan.png", { "scan.png": IMAGE_FILE }, window, app.wrap);
      await using _screen = screen;
      const { covered } = await redactFromBar(
        () =>
          document.querySelector<HTMLElement>(
            "[data-testid=deidentify-page] [data-item-id][data-source=auto]",
          ),
        "deidentify-box-actions",
        (box) => {
          const at = box.getBoundingClientRect();
          const point = {
            bubbles: true,
            button: 0,
            pointerId: 1,
            clientX: at.left + 2,
            clientY: at.top + 2,
          };
          box.dispatchEvent(new PointerEvent("pointerdown", point));
          box.dispatchEvent(new PointerEvent("pointerup", point));
        },
      );
      // A solid box while it is the chosen one too, with the same name a covered value has.
      expect(covered.getAttribute("data-selected")).toBe("true");
      expect(alphaOf(getComputedStyle(covered).backgroundColor)).toBe(1);
      expect(covered.getAttribute("aria-label")).toContain(marker);
    });
  });

  it("keeps the bar's icons, named, where a window is too narrow for its words", async () => {
    using app = await inInterface(shown);
    const { screen } = await openStudio(
      "letter.txt",
      { "letter.txt": TEXT_FILE },
      [340, 700],
      app.wrap,
    );
    await using _screen = screen;
    const value = () => document.querySelector<HTMLElement>("[role=dialog] mark[data-item-id]");
    await expect.poll(value).not.toBeNull();
    await act(() => value()?.click());
    const actions = page.getByTestId("deidentify-span-actions");
    await expect.element(actions).toBeVisible();
    for (const word of actions.element().querySelectorAll("[data-slot=deidentify-action-word]")) {
      expect(getComputedStyle(word).display).toBe("none");
    }
    await expect
      .element(actions.getByRole("button", { name: arabic ? "طمس" : "Redact", exact: true }))
      .toBeVisible();
    expect(actions.element().getBoundingClientRect().right).toBeLessThanOrEqual(innerWidth);
  });

  it("keeps a number's plus in front of it, where the number alone is marked", async () => {
    using app = await inInterface(shown);
    const { screen } = await openStudio(
      ARABIC_NAMED,
      { [ARABIC_NAMED]: arabicLetter() },
      undefined,
      app.wrap,
    );
    await using _screen = screen;
    const line = () =>
      [...document.querySelectorAll("[data-slot=deidentify-office-page] p")].find((entry) =>
        entry.textContent?.includes("الجوال"),
      );
    await expect.poll(line).toBeDefined();
    const drawn = line() as Element;
    // "الجوال: +966 50 123 4567": the plus on the left of the code, the label on the right.
    const plus = drawnAt(drawn, "+");
    expect(plus.right).toBeLessThanOrEqual(drawnAt(drawn, "966").left + 1);
    expect(drawnAt(drawn, "966").left).toBeLessThan(drawnAt(drawn, "4567").left);
    expect(drawnAt(drawn, "4567").right).toBeLessThan(drawnAt(drawn, "الجوال").left);
  });

  it("tells two people apart where the copy is shown, and one person from themselves never", async () => {
    using app = await inInterface(shown);
    const { screen } = await openStudio(
      ARABIC_NAMED,
      { [ARABIC_NAMED]: arabicLetter() },
      undefined,
      app.wrap,
    );
    await using _screen = screen;
    await page.getByRole("button", { name: arabic ? "نسخة الإرسال" : "De-identified" }).click();
    const standIns = () =>
      [...document.querySelectorAll("[data-slot=deidentify-office-page] [data-stand-in=mask]")].map(
        (standIn) => standIn.textContent,
      );
    await expect
      .poll(standIns)
      .toEqual(arabic ? ["اسم 1", "اسم 2", "اسم 1"] : ["Name 1", "Name 2", "Name 1"]);
    // Each reads as one label: its number after its word, in the label's own direction.
    const [label] = document.querySelectorAll("[data-stand-in=mask]");
    const word = drawnAt(label as Element, arabic ? "اسم" : "Name");
    const number = drawnAt(label as Element, "1");
    if (arabic) expect(number.right).toBeLessThanOrEqual(word.left + 1);
    else expect(number.left).toBeGreaterThanOrEqual(word.right - 1);
  });

  it("draws an Arabic file's name with its type after it, in the studio and before sending", async () => {
    using app = await inInterface(shown);
    const typeFollows = (name: Element) => {
      const words = drawnAt(name, "اتفاقية تسوية");
      const type = drawnAt(name, "docx");
      const dot = drawnAt(name, ".");
      // After the name on the side the interface ends, never in front of it, and the type's
      // dot between the two: "docx." at the far side reads as a type that ends in a dot.
      if (arabic) {
        expect(type.right).toBeLessThanOrEqual(dot.left + 1);
        expect(dot.right).toBeLessThanOrEqual(words.left + 1);
      } else {
        expect(dot.left).toBeGreaterThanOrEqual(words.right - 1);
        expect(type.left).toBeGreaterThanOrEqual(dot.right - 1);
      }
      // The name's own words read from the right.
      expect(drawnAt(name, "اتفاقية").left).toBeGreaterThan(drawnAt(name, "تسوية").left);
    };
    {
      const { screen } = await openStudio(
        ARABIC_NAMED,
        { [ARABIC_NAMED]: arabicLetter() },
        undefined,
        app.wrap,
      );
      await using _screen = screen;
      await expect.poll(() => document.querySelector("[role=dialog] .file-name")).not.toBeNull();
      typeFollows(document.querySelector("[role=dialog] .file-name") as Element);
    }

    const entry = (name: string, itemCount: number): PreSendEntry => ({
      id: name,
      name,
      status: "ready",
      itemCount,
      listKept: 0,
      openStudio: () => undefined,
    });
    const controller: PreSendController = {
      deidentify: fakeClient({}).client,
      entries: [],
      entryOf: () => undefined,
      guardSend: () => true,
      stop: {
        kind: "ask",
        files: [entry(ARABIC_NAMED, 6), entry("statement.pdf", 1)],
        folders: [],
        allReviewed: false,
        elsewhere: false,
        checking: false,
      },
      sendHeld: () => undefined,
      releaseHeld: () => undefined,
      reviewWaiting: () => undefined,
      studio: null,
      folderReview: null,
    };
    await using _list = await render(
      app.wrap(<PreSendDeidentificationHost chatMode="mask" controller={controller} />),
    );
    const rows = page.getByRole("list").getByRole("listitem");
    await expect.element(rows.first()).toBeVisible();
    typeFollows(rows.first().element().querySelector(".file-name") as Element);
    // The count says what it counts, to the eye and to a screen reader.
    await expect
      .element(
        rows
          .first()
          .getByRole("img", { name: arabic ? "فيه 6 معلومات شخصية" : "6 personal details found" }),
      )
      .toHaveTextContent(arabic ? "6 معلومات شخصية" : "6 found");
    await expect
      .element(
        rows.nth(1).getByRole("img", {
          name: arabic ? "فيه معلومة شخصية واحدة" : "1 personal detail found",
        }),
      )
      .toHaveTextContent(arabic ? "معلومة شخصية" : "1 found");
  });

  it("marks an unread box with a question mark, and names it in full", async () => {
    using app = await inInterface(shown);
    const { screen, box } = await openForm(app.wrap);
    await using _screen = screen;
    await expect.poll(() => box("blot-1")).not.toBeNull();
    const badge = (id: string) =>
      box(id)?.querySelector<HTMLElement>("[data-slot=deidentify-box-badge]");
    for (const id of ["blot-1", "scrawl"]) {
      expect(badge(id)?.textContent).toBe("?");
      expect(badge(id)?.getAttribute("dir")).toBe("auto");
      // The whole name is the box's, for a screen reader and a pointer over it.
      expect(box(id)?.getAttribute("aria-label")?.length).toBeGreaterThan(3);
    }
    if (shown.language === "en") {
      expect(box("blot-1")?.getAttribute("aria-label")).toBe("Unread writing");
    }
    // A stand-in runs the way its own letters do: Arabic is cut at its end, not its start.
    const named = badge("person") as HTMLElement;
    expect(named.getAttribute("dir")).toBe("auto");
    expect(getComputedStyle(named).direction).toBe(
      /\p{Script=Arabic}/u.test(named.textContent ?? "") ? "rtl" : "ltr",
    );
  });

  it("shows a warning banner with a retry button when PDF pages could not be read", async () => {
    using app = await inInterface(shown);
    const { client, rescans } = fakeClient({
      "scan.pdf": {
        family: "pdf",
        unchecked: true,
        uncheckedReason: "The reading service answered 504.",
        items: [
          {
            id: "unread-0",
            source: "auto",
            action: "mask",
            kind: "OTHER",
            label: "Picture that was not read",
            origin: "unreadable",
            target: {
              type: "region",
              page: 0,
              polygon: [
                { x: 0, y: 0 },
                { x: 1, y: 0 },
                { x: 1, y: 1 },
                { x: 0, y: 1 },
              ],
            },
          },
        ],
        preview: {
          type: "pages",
          pages: [
            {
              index: 0,
              width: 800,
              height: 600,
              urls: { original: "/p/0/orig", deidentified: "/p/0/deid" },
            },
          ],
        },
      },
    });
    const ref = workspaceFile("scan.pdf");
    await using _screen = await render(
      app.wrap(<DeidentifyStudioDialog client={client} file={ref} onOpenChange={() => {}} open />),
    );
    const banner = page.getByRole("alert");
    await expect.element(banner).toBeVisible();
    expect(banner.element().textContent).toContain("The reading service answered 504.");
    await banner.getByRole("button").click();
    await expect.poll(() => rescans).toEqual(["scan.pdf"]);
  });
});
