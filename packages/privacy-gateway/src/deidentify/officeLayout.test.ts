import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import type {
  OfficeBlock,
  OfficeInline,
  OfficeLayout,
  OfficeLayoutPiece,
  OfficeLayoutWant,
  OfficeParagraph,
  OfficeTextStyle,
} from "./formats/officeLayout.ts";
import { formatNumber } from "./formats/spreadsheetLook.ts";
import {
  deidentifyFile,
  exportDeidentified,
  readSpreadsheet,
  readSpreadsheetLooks,
} from "./index.ts";
import {
  arabicContractDocx,
  boardDeckPptx,
  boardReportDocx,
  contractDocx,
  DECK_FOOTER,
  FIXTURE_NAMES,
  FIXTURE_PEOPLE,
  longContractDocx,
  longDeckPptx,
  payrollXlsx,
} from "./officeFixtures.ts";
import { openOfficeLayout, readOfficeDocument } from "./preview.ts";
import { contextWith, docxOf, paragraph, partsOf, pptxOf, table } from "./testkit.ts";

// Every person, company, number and address in this file is made up.

const context = contextWith(FIXTURE_NAMES);

const mustPiece = async (
  layout: OfficeLayout,
  want: OfficeLayoutWant,
): Promise<OfficeLayoutPiece> => {
  const piece = await layout.piece(want);
  if (piece === undefined) throw new Error(`no such piece: ${JSON.stringify(want)}`);
  return piece;
};

const paragraphsIn = (blocks: ReadonlyArray<OfficeBlock>): ReadonlyArray<OfficeParagraph> =>
  blocks.flatMap((block) =>
    block.type === "paragraph"
      ? [block]
      : block.type === "box"
        ? paragraphsIn(block.blocks)
        : block.rows.flatMap((row) => row.cells.flatMap((cell) => paragraphsIn(cell.blocks))),
  );

type TextInline = Extract<OfficeInline, { type: "text" }>;

const textsIn = (blocks: ReadonlyArray<OfficeBlock>): ReadonlyArray<TextInline> =>
  paragraphsIn(blocks).flatMap((block) =>
    block.inlines.flatMap((inline) => (inline.type === "text" ? [inline] : [])),
  );

/** A reader of one piece: what its text says, and how a stretch of it is styled. */
const readerOf = (piece: { readonly styles: ReadonlyArray<OfficeTextStyle> }, text: string) => {
  const wordsOf = (block: OfficeParagraph): string =>
    block.inlines
      .map((inline) =>
        inline.type === "text"
          ? inline.quiet === undefined
            ? text.slice(inline.start, inline.end)
            : ""
          : inline.type === "static"
            ? inline.text
            : inline.type === "tab"
              ? "\t"
              : "",
      )
      .join("");
  return {
    wordsOf,
    styleOf: (index: number): OfficeTextStyle => piece.styles[index] as OfficeTextStyle,
    /** The paragraph that says `words`, and the stretch of it that does. */
    find: (blocks: ReadonlyArray<OfficeBlock>, words: string) => {
      const at = text.indexOf(words);
      for (const block of paragraphsIn(blocks)) {
        const inline = block.inlines.find(
          (entry): entry is TextInline =>
            entry.type === "text" && at >= entry.start && at + words.length <= entry.end,
        );
        if (inline !== undefined)
          return { block, inline, style: piece.styles[inline.style] as OfficeTextStyle };
      }
      throw new Error(`nothing on the page says ${words}`);
    },
  };
};

/**
 * True when the stretches drawn from a part cover every character of every run of its text,
 * once: nothing a mark could stand on is left off the page, and nothing is drawn twice.
 */
const expectEveryCharacterDrawn = (
  text: string,
  inlines: ReadonlyArray<TextInline>,
  separators = /^[\n\t ]*$/u,
) => {
  const ordered = inlines.toSorted((left, right) => left.start - right.start);
  let cursor = 0;
  for (const inline of ordered) {
    expect(inline.start, `drawn twice at ${inline.start}`).toBeGreaterThanOrEqual(cursor);
    // Between two stretches stand only the line breaks and tabs the reader puts there.
    expect(text.slice(cursor, inline.start)).toMatch(separators);
    cursor = inline.end;
  }
  expect(text.slice(cursor)).toMatch(separators);
};

/** What the studio is sent for a file, for the app's own tests to draw: see `fixtureFor`. */
const studioFixture = async (name: string, bytes: Buffer) => {
  const file = { path: name, bytes };
  const document = await readOfficeDocument(file, context);
  const layout = await openOfficeLayout(file);
  const wants: Array<OfficeLayoutWant> =
    layout.outline.type === "pages"
      ? [
          { type: "pages", from: 0, count: 4 },
          ...[
            ...new Set(
              layout.outline.pages.flatMap((page) => page.places.map((place) => place.part)),
            ),
          ]
            .filter((part) => /header|footer/u.test(part))
            .map((part) => ({ type: "part" as const, part })),
        ]
      : layout.outline.slides.map((slide) => ({ type: "part" as const, part: slide.part }));
  const pieces = [];
  for (const want of wants) pieces.push({ want, piece: await mustPiece(layout, want) });
  return JSON.parse(
    JSON.stringify({
      name,
      parts: document.parts,
      media: document.media,
      outline: layout.outline,
      shownOn: Object.fromEntries(layout.shownOn),
      pieces,
    }),
  ) as unknown;
};

const WEB_FIXTURES = NodePath.resolve(
  import.meta.dirname,
  "../../../../apps/web/src/components/deidentify/office/fixtures",
);

describe("Word documents as pages", () => {
  it("lays a contract out as its pages, with every character where a mark can stand on it", async () => {
    const file = { path: "contracts/service-agreement.docx", bytes: await contractDocx() };
    const { parts } = await readOfficeDocument(file, context);
    const textOf = (name: string) => parts.find((part) => part.name === name)?.text ?? "";
    const layout = await openOfficeLayout(file);
    const { outline } = layout;
    if (outline.type !== "pages") throw new Error("a document has pages");

    // Two A4 pages, cut where the file says so, each naming the letterhead and the footer.
    expect(outline.pages.map((page) => [Math.round(page.width), Math.round(page.height)])).toEqual([
      [595, 842],
      [595, 842],
    ]);
    // What no page shows is listed after the last: here, what the file says of itself.
    expect(outline.loose.toSorted()).toEqual([
      "docProps/core.xml",
      "word/numbering.xml",
      "word/styles.xml",
    ]);
    const piece = await mustPiece(layout, { type: "pages", from: 0, count: 8 });
    if (piece.content.type !== "pages") throw new Error("pages were asked for");
    const [first, second] = piece.content.pages;
    if (first === undefined || second === undefined) throw new Error("two pages");
    expect(first.header).toBe("word/header1.xml");
    expect(first.footer).toBe("word/footer1.xml");
    expect(first.margin).toMatchObject({ top: 85.05, start: 72, end: 72, bottom: 72 });
    const body = textOf("word/document.xml");
    const read = readerOf(piece, body);
    expect(read.wordsOf(paragraphsIn(second.blocks)[0] as OfficeParagraph)).toBe("Signatures");
    expect(outline.pages[1]?.places[0]).toEqual({
      part: "word/document.xml",
      start: body.indexOf("Signatures"),
      end: body.length,
    });

    // Styles: the title from its style, a name in bold in the middle of a justified paragraph.
    const title = read.find(first.blocks, "SERVICE AGREEMENT");
    expect(title.block.align).toBe("center");
    expect(title.style).toEqual({ font: "Cambria", size: 20, bold: true, color: "#1f3864" });
    const signer = read.find(first.blocks, FIXTURE_PEOPLE.signer);
    expect(signer.block.align).toBe("justify");
    expect(signer.style).toEqual({ font: "Calibri", size: 11, bold: true });
    expect(body.slice(signer.inline.start, signer.inline.end)).toBe(FIXTURE_PEOPLE.signer);
    expect(read.find(first.blocks, "Late payment carries no interest.").style.italic).toBe(true);

    // Lists count for themselves, and hang by what their level says.
    const markers = paragraphsIn(first.blocks).flatMap((block) =>
      block.marker === undefined
        ? []
        : [[block.marker.text, block.indent?.start, block.indent?.first]],
    );
    expect(markers).toEqual([
      ["1.", 36, -18],
      ["(a)", 72, -18],
      ["(b)", 72, -18],
      ["2.", 36, -18],
      ["•", 36, -18],
      ["•", 36, -18],
    ]);

    // The schedule: a shaded header in white bold, banded rows, cells merged down and across.
    const table = first.blocks.find((block) => block.type === "table");
    if (table?.type !== "table") throw new Error("the schedule is a table");
    expect(table.columns).toEqual([160, 95, 196.3]);
    const [header, signing, delivery, , , vat] = table.rows;
    expect(header?.cells.map((cell) => cell.fill)).toEqual(["#1f3864", "#1f3864", "#1f3864"]);
    expect(read.find(table.rows[0]?.cells[0]?.blocks ?? [], "Milestone").style).toMatchObject({
      bold: true,
      color: "#ffffff",
    });
    expect(header?.cells[0]?.borders?.top).toEqual({ width: 0.5, color: "#8ea9db" });
    expect(signing?.cells[0]?.fill).toBe("#d9e2f3");
    expect(signing?.cells[2]?.rowSpan).toBe(2);
    expect(delivery?.cells).toHaveLength(2);
    expect(vat?.cells).toHaveLength(1);
    expect(vat?.cells[0]).toMatchObject({ span: 3, fill: "#f2f2f2" });
    expect(read.find(table.rows[1]?.cells[1]?.blocks ?? [], "45,000.00").block.align).toBe("end");

    // What is in the file and not on Word's page: deleted text is drawn struck out, a field's
    // code and a text box's second copy only where something in them is marked.
    const texts = textsIn(first.blocks);
    const deleted = texts.find((inline) => inline.deleted === true);
    expect(body.slice(deleted?.start, deleted?.end)).toContain(FIXTURE_PEOPLE.analyst);
    const box = first.blocks.find((block) => block.type === "box");
    if (box?.type !== "box") throw new Error("the text box is a box");
    expect(box).toMatchObject({ width: 180, fill: "#fff2cc", border: { color: "#bf9000" } });
    expect(read.wordsOf(paragraphsIn(box.blocks)[0] as OfficeParagraph)).toContain("Confidential");
    const copies = texts.filter((inline) => inline.quiet === "copy");
    expect(copies.map((inline) => body.slice(inline.start, inline.end))).toEqual([
      `Confidential: prepared for ${FIXTURE_PEOPLE.contractor} only`,
    ]);

    // The footnote and the comment stand on the page that refers to them.
    expect(first.notes.map((note) => [note.kind, note.part, note.mark])).toEqual([
      ["footnote", "word/footnotes.xml", "1"],
      ["comment", "word/comments.xml", "1"],
    ]);
    expect(second.notes).toEqual([]);
    const referring = read.find(first.blocks, FIXTURE_PEOPLE.nationalId).block;
    expect(referring.inlines).toContainEqual({
      type: "static",
      text: "1",
      style: expect.any(Number),
    });

    // The signature is a picture of the file, at the size the file gives it.
    const pictures = paragraphsIn(second.blocks).flatMap((block) =>
      block.inlines.filter((inline) => inline.type === "picture"),
    );
    expect(pictures).toEqual([
      { type: "picture", media: "word/media/signature.png", width: 150, height: 50 },
    ]);

    // The letterhead: the logo, the company's name, and the reference pushed to the far edge.
    const head = await mustPiece(layout, { type: "part", part: "word/header1.xml" });
    if (head.content.type !== "blocks") throw new Error("a header is blocks");
    const letterhead = head.content.blocks[0] as OfficeParagraph;
    expect(letterhead).toMatchObject({
      spread: true,
      borders: { bottom: { width: 1.5, color: "#1f3864" } },
    });
    expect(letterhead.inlines[0]).toEqual({
      type: "picture",
      media: "word/media/logo.png",
      width: 34,
      height: 34,
    });
    const foot = await mustPiece(layout, { type: "part", part: "word/footer1.xml" });
    if (foot.content.type !== "blocks") throw new Error("a footer is blocks");
    const footText = textOf("word/footer1.xml");
    expect(textsIn(foot.content.blocks).find((inline) => inline.quiet === "code")).toBeDefined();
    expect(readerOf(foot, footText).wordsOf(foot.content.blocks[0] as OfficeParagraph)).toBe(
      `${FIXTURE_PEOPLE.company} · King Fahd Road, Riyadh · ${FIXTURE_PEOPLE.email}\t\tPage 1`,
    );

    // Every character an item could name is drawn once, in every part.
    expectEveryCharacterDrawn(body, [...textsIn(first.blocks), ...textsIn(second.blocks)]);
    expectEveryCharacterDrawn(textOf("word/header1.xml"), textsIn(head.content.blocks));
    expectEveryCharacterDrawn(footText, textsIn(foot.content.blocks));
    for (const note of first.notes) {
      expectEveryCharacterDrawn(textOf(note.part), textsIn(note.blocks));
    }
  });

  it("keeps a right-to-left document right to left", async () => {
    const file = { path: "contracts/agreement-ar.docx", bytes: await arabicContractDocx() };
    const body = (await readOfficeDocument(file, context)).parts.find(
      (part) => part.name === "word/document.xml",
    )?.text as string;
    const layout = await openOfficeLayout(file);
    const piece = await mustPiece(layout, { type: "pages", from: 0, count: 1 });
    if (piece.content.type !== "pages") throw new Error("pages were asked for");
    const blocks = piece.content.pages[0]?.blocks ?? [];
    const read = readerOf(piece, body);
    const paragraphs = paragraphsIn(blocks);
    expect(paragraphs.every((block) => block.rtl === true)).toBe(true);
    const table = blocks.find((block) => block.type === "table");
    expect(table).toMatchObject({ type: "table", rtl: true });
    // Arabic takes the theme's font for its script, not the Latin one.
    expect(read.find(blocks, FIXTURE_PEOPLE.signerArabic).style).toEqual({
      font: "Arial",
      size: 11,
      bold: true,
    });
    expect(read.find(blocks, "عقد تقديم خدمات").style.font).toBe("Times New Roman");
    expect(paragraphs.find((block) => block.marker !== undefined)?.marker?.text).toBe("1.");
    expectEveryCharacterDrawn(body, textsIn(blocks));
  });

  it("sends a long document a few pages at a time", async () => {
    // Word wrote down where it broke each page: those places are the pages.
    const written = await openOfficeLayout({
      path: "long.docx",
      bytes: await longContractDocx(200),
    });
    if (written.outline.type !== "pages") throw new Error("a document has pages");
    expect(written.outline.pages).toHaveLength(200);
    const some = await mustPiece(written, { type: "pages", from: 120, count: 4 });
    if (some.content.type !== "pages") throw new Error("pages were asked for");
    expect(some.content.pages.map((page) => page.index)).toEqual([120, 121, 122, 123]);
    // The outline is a few numbers a page, and four pages are a small part of the whole.
    const whole = await mustPiece(written, { type: "pages", from: 0, count: 200 });
    expect(JSON.stringify(written.outline).length).toBeLessThan(200 * 220);
    expect(JSON.stringify(some).length).toBeLessThan(JSON.stringify(whole).length / 20);

    // A file that says nothing of its pages is broken by how tall its text stands.
    const plain = await docxOf(
      Array.from({ length: 150 }, (_, index) =>
        paragraph(`Clause ${index + 1} of the agreement.`),
      ).join(""),
    );
    const estimated = await openOfficeLayout({ path: "plain.docx", bytes: plain });
    if (estimated.outline.type !== "pages") throw new Error("a document has pages");
    expect(estimated.outline.pages.length).toBeGreaterThan(2);
    expect(estimated.outline.pages.length).toBeLessThan(8);
    const text = (await readOfficeDocument({ path: "plain.docx", bytes: plain }, context)).parts[0]
      ?.text as string;
    const all = await mustPiece(estimated, { type: "pages", from: 0, count: 50 });
    if (all.content.type !== "pages") throw new Error("pages were asked for");
    expectEveryCharacterDrawn(
      text,
      all.content.pages.flatMap((page) => textsIn(page.blocks)),
    );
    // Each page says which stretch of the text it shows, end to end.
    const places = estimated.outline.pages.map((page) => page.places[0]);
    expect(places[0]?.start).toBe(0);
    expect(places.at(-1)?.end).toBe(text.length);
    places.forEach((place, index) =>
      expect(place?.end).toBe(places[index + 1]?.start ?? text.length),
    );

    // A table too long for a page is cut between its rows, and each page knows which rows it shows.
    const rows = Array.from({ length: 140 }, (_, index) => [
      `Row ${index + 1}`,
      `Invoice ${index + 1}`,
    ]);
    const ledger = await docxOf(paragraph("Ledger") + table(rows));
    const cut = await openOfficeLayout({ path: "ledger.docx", bytes: ledger });
    if (cut.outline.type !== "pages") throw new Error("a document has pages");
    expect(cut.outline.pages.length).toBeGreaterThan(2);
    const ledgerText = (await readOfficeDocument({ path: "ledger.docx", bytes: ledger }, context))
      .parts[0]?.text as string;
    const pieces = await mustPiece(cut, { type: "pages", from: 0, count: 50 });
    if (pieces.content.type !== "pages") throw new Error("pages were asked for");
    expectEveryCharacterDrawn(
      ledgerText,
      pieces.content.pages.flatMap((page) => textsIn(page.blocks)),
    );
    pieces.content.pages.forEach((page, index) => {
      const first = textsIn(page.blocks)[0];
      expect(cut.outline.type === "pages" ? cut.outline.pages[index]?.places[0]?.start : -1).toBe(
        index === 0 ? 0 : first?.start,
      );
    });
  });

  it("reading the layout changes nothing of the copy that is written", async () => {
    const file = { path: "contracts/service-agreement.docx", bytes: await contractDocx() };
    // A package is stamped with the time it is written: its parts are what must not differ.
    const copy = async () => {
      const layer = await deidentifyFile(file, context, { projectId: "p1" });
      return partsOf((await exportDeidentified(file, layer, context)).bytes);
    };
    const before = await copy();
    await openOfficeLayout(file);
    expect(await copy()).toEqual(before);
    expect(before.get("word/document.xml")).not.toContain(FIXTURE_PEOPLE.contractor);
  });
});

describe("PowerPoint files as slides", () => {
  it("places every shape of a deck, with what it takes from its layout and its master", async () => {
    const file = { path: "decks/board-update.pptx", bytes: await boardDeckPptx() };
    const { parts } = await readOfficeDocument(file, context);
    const textOf = (name: string) => parts.find((part) => part.name === name)?.text ?? "";
    const layout = await openOfficeLayout(file);
    const { outline } = layout;
    if (outline.type !== "slides") throw new Error("a deck has slides");
    expect({ width: outline.width, height: outline.height }).toEqual({ width: 960, height: 540 });
    expect(outline.slides.map((slide) => slide.notes)).toEqual([
      null,
      "ppt/notesSlides/notesSlide1.xml",
      null,
      "ppt/notesSlides/notesSlide2.xml",
      null,
      null,
    ]);
    // A chart, a diagram and the master are on their slides; the workbook under a chart and
    // what the file says of itself are on none.
    expect(outline.loose.filter((name) => !name.includes("!"))).toEqual([
      "docProps/core.xml",
      "docProps/app.xml",
    ]);
    const slideAt = async (index: number) => {
      const part = outline.slides[index]?.part as string;
      const piece = await mustPiece(layout, { type: "part", part });
      if (piece.content.type !== "slide") throw new Error("a slide was asked for");
      const { slide } = piece.content;
      const text = textOf(part);
      // The slide's own shapes: what its master draws counts into the master's text.
      const blocks = slide.shapes.flatMap((shape) =>
        shape.part === undefined
          ? [...(shape.text?.blocks ?? []), ...(shape.table === undefined ? [] : [shape.table])]
          : [],
      );
      expectEveryCharacterDrawn(text, [...textsIn(blocks), ...textsIn(slide.unseen)]);
      // What no shape draws is what a shape is called and described as, shown where marked.
      expect(textsIn(slide.unseen).every((inline) => inline.quiet === "copy")).toBe(true);
      expect(textsIn(slide.unseen).map((inline) => text.slice(inline.start, inline.end))).toEqual(
        expect.arrayContaining(index === 3 ? ["Chart", "Callout"] : []),
      );
      return { piece, slide, text, read: readerOf(piece, text) };
    };

    // The title slide: the layout's gradient and places, its white centred title, no master art.
    const title = await slideAt(0);
    expect(title.slide.background).toEqual({
      type: "gradient",
      angle: 45,
      stops: [
        { at: 0, color: "#1f3864" },
        { at: 1, color: "#2f6f9f" },
      ],
    });
    expect(title.slide.shapes).toHaveLength(2);
    expect(title.slide.shapes[0]).toMatchObject({ x: 120, y: 150, width: 720 });
    expect(title.slide.shapes[0]?.text?.anchor).toBe("bottom");
    const heading = title.read.find(
      title.slide.shapes[0]?.text?.blocks ?? [],
      "Board Update: Q1 2026",
    );
    expect(heading.block.align).toBe("center");
    expect(heading.style).toEqual({ font: "Cambria", size: 48, bold: true, color: "#ffffff" });

    // A content slide: the master's band, logo and small print, then the slide's own shapes.
    const people = await slideAt(1);
    const [band, logo, print, printArabic, heading2, bullets, photo, account] = people.slide.shapes;
    expect(people.slide.background).toEqual({ type: "solid", color: "#ffffff" });
    expect(band).toMatchObject({
      x: 0,
      y: 0,
      width: 960,
      height: 18,
      fill: { type: "solid", color: "#1f3864" },
    });
    expect(logo?.picture).toEqual({ media: "ppt/media/logo.png" });
    // Small print of the master is the master's own text: it is drawn on every slide that
    // stands on the master, and marked there as one stretch of one part.
    const masterPart = "ppt/slideMasters/slideMaster1.xml";
    expect([band?.part, logo?.part, print?.part, heading2?.part]).toEqual([
      masterPart,
      masterPart,
      masterPart,
      undefined,
    ]);
    const small = print?.text?.blocks[0]?.inlines[0];
    if (small?.type !== "text") throw new Error("the small print can be marked");
    expect(textOf(masterPart).slice(small.start, small.end)).toBe(DECK_FOOTER);
    expect(printArabic?.text?.blocks[0]).toMatchObject({ rtl: true, align: "right" });
    expect(people.slide.drawnFrom).toEqual(["ppt/slideLayouts/slideLayout2.xml", masterPart]);
    // The title has no place of its own: it stands where the master puts titles.
    expect(heading2).toMatchObject({ x: 48, y: 36, width: 792, height: 90 });
    expect(people.read.find(heading2?.text?.blocks ?? [], "People and accounts").style).toEqual({
      font: "Cambria",
      size: 36,
      bold: true,
      color: "#1f3864",
    });
    expect(bullets).toMatchObject({ x: 48, y: 138, width: 480, height: 252 });
    expect(
      bullets?.text?.blocks.map((block) => [
        block.marker?.text,
        block.indent?.start,
        people.piece.styles[block.style]?.size,
      ]),
    ).toEqual([
      ["•", 27, 24],
      ["•", 58.5, 20],
      ["•", 27, 24],
      ["•", 58.5, 20],
    ]);
    expect(photo).toMatchObject({
      x: 552,
      y: 138,
      width: 360,
      height: 225,
      picture: { media: "ppt/media/quay.png" },
    });
    expect(account).toMatchObject({
      fill: { type: "solid", color: "#fff2cc" },
      line: { width: 1, color: "#bf9000" },
    });
    const iban = people.read.find(account?.text?.blocks ?? [], FIXTURE_PEOPLE.iban);
    expect(people.text.slice(iban.inline.start, iban.inline.end)).toBe(FIXTURE_PEOPLE.iban);
    // The notes are a part of their own, read under the slide.
    const notes = textOf("ppt/notesSlides/notesSlide1.xml");
    expect(people.slide.notes?.part).toBe("ppt/notesSlides/notesSlide1.xml");
    expectEveryCharacterDrawn(notes, textsIn(people.slide.notes?.blocks ?? []));

    // A table: its frame, its columns, a header in the theme's colour, cells merged across.
    const payroll = await slideAt(2);
    const table = payroll.slide.shapes.find((shape) => shape.table !== undefined);
    expect(table).toMatchObject({ x: 48, y: 150, width: 864, height: 180 });
    expect(table?.table?.columns).toEqual([288, 216, 360]);
    expect(table?.table?.rows[0]?.cells.map((cell) => cell.fill)).toEqual([
      "#1f3864",
      "#1f3864",
      "#1f3864",
    ]);
    expect(
      payroll.read.find(table?.table?.rows[0]?.cells[0]?.blocks ?? [], "Employee").style,
    ).toMatchObject({
      bold: true,
      color: "#ffffff",
    });
    expect(table?.table?.rows[4]?.cells.map((cell) => cell.span)).toEqual([2, undefined]);

    // A chart is drawn in its frame from its own part; a styled shape takes the theme's colours.
    const revenue = await slideAt(3);
    expect(revenue.slide.shapes.find((shape) => shape.chart !== undefined)).toMatchObject({
      x: 48,
      y: 138,
      width: 552,
      height: 324,
      chart: { part: "ppt/charts/chart1.xml", kind: "bar" },
    });
    const callout = revenue.slide.shapes.find((shape) => shape.geometry === "roundRect");
    expect(callout).toMatchObject({
      fill: { type: "solid", color: "#1f3864" },
      text: { anchor: "middle" },
    });
    expect(
      revenue.read.find(callout?.text?.blocks ?? [], "Up 18% on last year").style,
    ).toMatchObject({
      size: 20,
      color: "#ffffff",
    });

    // A slide in Arabic reads right to left, in the theme's font for its script.
    const arabic = await slideAt(4);
    const said = arabic.slide.shapes
      .flatMap((shape) => (shape.part === undefined ? (shape.text?.blocks ?? []) : []))
      .filter((block) => block.inlines.some((inline) => inline.type === "text"));
    expect(said.every((block) => block.rtl === true && block.align === "right")).toBe(true);
    expect(arabic.read.find(said, FIXTURE_PEOPLE.contractorArabic).style.font).toBe("Arial");
  });

  it("reads a slide only when it is asked for, and still shows a deck that says little of itself", async () => {
    const long = await openOfficeLayout({ path: "long.pptx", bytes: await longDeckPptx(60) });
    if (long.outline.type !== "slides") throw new Error("a deck has slides");
    expect(long.outline.slides).toHaveLength(60);
    expect(JSON.stringify(long.outline).length).toBeLessThan(60 * 90);
    expect(await long.piece({ type: "part", part: "ppt/slides/slide99.xml" })).toBeUndefined();

    // No presentation list, no layout, no place for any shape: every word is still on a slide.
    const bytes = await pptxOf(
      [[["Plan for ", FIXTURE_PEOPLE.contractor]], [["Second"]]],
      [[["Say hello"]]],
    );
    const bare = await openOfficeLayout({ path: "bare.pptx", bytes });
    if (bare.outline.type !== "slides") throw new Error("a deck has slides");
    expect(bare.outline.slides.map((slide) => slide.part)).toEqual([
      "ppt/slides/slide1.xml",
      "ppt/slides/slide2.xml",
    ]);
    // Notes nothing links to a slide are listed on their own, and so can still be reviewed.
    expect(bare.outline.loose).toEqual(["ppt/notesSlides/notesSlide1.xml", "docProps/core.xml"]);
    const piece = await mustPiece(bare, { type: "part", part: "ppt/slides/slide1.xml" });
    if (piece.content.type !== "slide") throw new Error("a slide was asked for");
    const [shape] = piece.content.slide.shapes;
    expect(shape?.width).toBeGreaterThan(800);
    expectEveryCharacterDrawn(
      `Plan for ${FIXTURE_PEOPLE.contractor}\n`,
      textsIn(shape?.text?.blocks ?? []),
    );
  });

  it("shows a slide it cannot lay out as its text, so it can still be reviewed", async () => {
    // Groups nested thousands deep: more than any reader should follow to the bottom.
    const depth = 9000;
    const nested =
      '<?xml version="1.0"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
      'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree>' +
      "<p:grpSp>".repeat(depth) +
      `<p:sp><p:txBody><a:bodyPr/><a:p><a:r><a:t>Paid to ${FIXTURE_PEOPLE.contractor}</a:t></a:r></a:p>` +
      `<a:p><a:r><a:t>${FIXTURE_PEOPLE.iban}</a:t></a:r></a:p></p:txBody></p:sp>` +
      "</p:grpSp>".repeat(depth) +
      "</p:spTree></p:cSld></p:sld>";
    const bytes = await pptxOf([[["Plain"]]], [], { "ppt/slides/slide1.xml": nested });
    const file = { path: "deep.pptx", bytes };
    const text = (await readOfficeDocument(file, context)).parts[0]?.text as string;
    const layout = await openOfficeLayout(file);
    const piece = await mustPiece(layout, { type: "part", part: "ppt/slides/slide1.xml" });
    if (piece.content.type !== "slide") throw new Error("a slide was asked for");
    const blocks = piece.content.slide.shapes.flatMap((shape) => shape.text?.blocks ?? []);
    expect(blocks.map((block) => readerOf(piece, text).wordsOf(block))).toEqual([
      `Paid to ${FIXTURE_PEOPLE.contractor}`,
      FIXTURE_PEOPLE.iban,
    ]);
    expectEveryCharacterDrawn(text, textsIn(blocks));
  });
});

describe("workbooks as they look", () => {
  it("carries a sheet's fills, widths, merged cells, direction and number formats beside its values", async () => {
    const file = { path: "payroll/march.xlsx", bytes: await payrollXlsx() };
    const sheets = await readSpreadsheet(file);
    const looks = await readSpreadsheetLooks(file);
    const march = looks.get("March 2026");
    const arabic = looks.get("الرواتب");
    if (march === undefined || arabic === undefined) throw new Error("two sheets");
    expect(march.rtl).toBe(false);
    expect(arabic.rtl).toBe(true);
    expect(march.widths).toEqual([28, 16, 14, 16, 30]);
    expect(march.merges).toEqual([
      { row: 0, column: 0, rows: 1, columns: 5 },
      { row: 5, column: 0, rows: 1, columns: 3 },
    ]);
    const styleAt = (row: number, column: number) =>
      march.styles[march.rows.get(row)?.styles[column] ?? 0];
    expect(styleAt(1, 0)).toEqual({ bold: true, color: "#ffffff", fill: "#1f3864" });
    expect(styleAt(0, 0)).toEqual({ bold: true, color: "#1f3864", align: "center" });
    expect(styleAt(5, 3)).toEqual({ bold: true, fill: "#d9e2f3" });
    expect(styleAt(2, 0)).toEqual({});
    // A date and an amount are shown as the sheet writes them; the values stay the cells' own.
    expect(march.rows.get(2)?.shown).toEqual([null, null, "1 Mar 2026", "SAR 38,500.00"]);
    expect(sheets[0]?.rows[2]?.cells.slice(2, 4)).toEqual(["46082", "38500"]);
    // A .csv file has no look.
    expect(
      (await readSpreadsheetLooks({ path: "a.csv", bytes: Buffer.from("a,b\n1,2\n") })).size,
    ).toBe(0);
  });

  it.each([
    [0.185, "0.0%", "18.5%"],
    [1234.5, "#,##0.00", "1,234.50"],
    [-1234.5, "#,##0", "-1,235"],
    [45000, "[$SAR] #,##0.00;[Red]-[$SAR] #,##0.00", "SAR 45,000.00"],
    [46082.75, "yyyy-mm-dd hh:mm", "2026-03-01 18:00"],
    [46082, "General", undefined],
    [12, "@", undefined],
  ])("writes %s as %s", (value, code, shown) => {
    expect(formatNumber(value, code)).toBe(shown);
  });
});

describe("what the app's tests draw", () => {
  it.each([
    ["contract.json", "contracts/service-agreement.docx", contractDocx],
    ["contract-ar.json", "contracts/agreement-ar.docx", arabicContractDocx],
    ["deck.json", "decks/board-update.pptx", boardDeckPptx],
    ["report.json", "reports/board-report.docx", boardReportDocx],
  ] as const)("%s is what this reader makes of the fixture today", async (name, path, build) => {
    const made = await studioFixture(path, await build());
    const kept = NodePath.join(WEB_FIXTURES, name);
    // Run with UPDATE_OFFICE_FIXTURES=1 after a change to what the reader sends.
    if (process.env.UPDATE_OFFICE_FIXTURES === "1") {
      NodeFS.mkdirSync(WEB_FIXTURES, { recursive: true });
      NodeFS.writeFileSync(kept, `${JSON.stringify(made)}\n`);
    }
    expect(made).toEqual(JSON.parse(NodeFS.readFileSync(kept, "utf8")));
  });
});
