import JSZip from "jszip";
import { describe, expect, it } from "vite-plus/test";

import { isWellFormed } from "./formats/ooxml.ts";
import {
  deidentifyFile,
  exportDeidentified,
  readSpreadsheet,
  readSpreadsheetCharts,
  setItemAction,
} from "./index.ts";
import type { DeidentificationLayer, LayerItem } from "./layer.ts";
import {
  arabicContractDocx,
  boardDeckPptx,
  boardReportDocx,
  contractDocx,
  DECK_FOOTER,
  FIXTURE_COMPANIES,
  FIXTURE_NAMES,
  FIXTURE_PEOPLE,
  payrollXlsx,
} from "./officeFixtures.ts";
import { openOfficeLayout, readOfficeTexts } from "./preview.ts";
import { contextWith, docxOf, paragraph, pptxOf } from "./testkit.ts";

// Every person, company, number and address in this file is made up.

const context = () => contextWith([...FIXTURE_NAMES, ...FIXTURE_COMPANIES]);

/** Every part of a package and of every package inside it, by name, as the bytes it holds. */
const everyPart = async (bytes: Buffer, prefix = ""): Promise<ReadonlyMap<string, Buffer>> => {
  const zip = await JSZip.loadAsync(bytes);
  const parts = new Map<string, Buffer>();
  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    const held = await entry.async("nodebuffer");
    parts.set(prefix + name, held);
    if (/\.(?:xlsx|docx|pptx)$/u.test(name)) {
      for (const [inner, content] of await everyPart(held, `${prefix}${name}!`)) {
        parts.set(inner, content);
      }
    }
  }
  return parts;
};

/** Where any of the values still stands in a file, however the part that holds it is written. */
const leftIn = async (bytes: Buffer, values: ReadonlyArray<string>): Promise<Array<string>> => {
  const left: Array<string> = [];
  for (const [name, held] of await everyPart(bytes)) {
    for (const value of values) {
      const escaped = value.replaceAll("&", "&amp;");
      const found = [
        Buffer.from(value, "utf8"),
        Buffer.from(escaped, "utf8"),
        Buffer.from(value, "utf16le"),
      ].some((needle) => held.includes(needle));
      if (found) left.push(`${name}: ${value}`);
    }
  }
  return left;
};

const SECRETS: ReadonlyArray<string> = Object.values(FIXTURE_PEOPLE);
/** The company as the list of names a test's detector is given finds it: without its last stop. */
const COMPANY = FIXTURE_PEOPLE.company.replace(/\.$/u, "");
const TOKEN = /^\[PERSON_\w+\]$/u;

const copyOf = async (path: string, bytes: Buffer, mode: "mask" | "redact") => {
  const file = { path, bytes };
  const layer = await deidentifyFile(file, context(), { projectId: "p", defaultMode: mode });
  const written = await exportDeidentified(file, layer, context());
  return { file, layer, written };
};

const itemOf = (layer: DeidentificationLayer, part: RegExp, preview: string): LayerItem => {
  const item = layer.items.find(
    (entry) =>
      entry.target.type === "xml" && part.test(entry.target.part) && entry.preview === preview,
  );
  if (item === undefined) throw new Error(`nothing in ${part} says ${preview}`);
  return item;
};

describe("nothing a file carries as text reaches its copy unsearched", () => {
  it.each([
    ["decks/board-update.pptx", boardDeckPptx],
    ["reports/board-report.docx", boardReportDocx],
    ["contracts/service-agreement.docx", contractDocx],
    ["contracts/agreement-ar.docx", arabicContractDocx],
    ["payroll/march.xlsx", payrollXlsx],
  ] as const)("%s: no part of the copy holds a name, masked or redacted", async (path, build) => {
    const bytes = await build();
    // The file as it is holds every one of them: the search below is not passing on nothing.
    expect((await leftIn(bytes, SECRETS)).length).toBeGreaterThan(3);
    for (const mode of ["mask", "redact"] as const) {
      const { written, layer } = await copyOf(path, bytes, mode);
      expect(await leftIn(written.bytes, SECRETS), mode).toEqual([]);
      // Nothing was left unread but the pictures, which this test gives no reader for.
      expect(layer.warnings.filter((warning) => warning !== "no-reader")).toEqual([]);
      // The copy is still a package every part of which opens.
      expect((await everyPart(written.bytes)).size).toBeGreaterThan(5);
    }
  });

  it("lists what a deck's master, chart, diagram and properties say, each where it is kept", async () => {
    const { layer, written, file } = await copyOf("board.pptx", await boardDeckPptx(), "mask");
    const people = FIXTURE_PEOPLE;
    // The small print of the master is one string, on every slide: one item.
    const master = /^ppt\/slideMasters\/slideMaster1\.xml$/u;
    expect(itemOf(layer, master, COMPANY).kind).toBe("PERSON");
    itemOf(layer, master, people.companyArabic);
    expect(
      layer.items.filter(
        (item) =>
          item.target.type === "xml" &&
          master.test(item.target.part) &&
          item.preview === people.signer,
      ),
    ).toHaveLength(1);
    // A chart's title, series and categories, as the chart keeps them.
    const chart = /^ppt\/charts\/chart1\.xml$/u;
    // A chart keeps its categories once for every series: the name is still one item.
    expect(
      layer.items.flatMap((item) =>
        item.target.type === "xml" && chart.test(item.target.part) ? [item.preview] : [],
      ),
    ).toEqual([people.signer, people.analyst, people.contractor]);
    // The workbook under the chart holds the same names: they are hidden with the chart's, and
    // not listed a second time.
    const under = /^ppt\/embeddings\/Microsoft_Excel_Sheet1\.xlsx!/u;
    expect(
      layer.items.filter((item) => item.target.type === "xml" && under.test(item.target.part)),
    ).toEqual([]);
    // A diagram is listed where it is drawn, and its data follows.
    itemOf(layer, /^ppt\/diagrams\/drawing1\.xml$/u, people.signer);
    expect(
      layer.items.filter(
        (item) => item.target.type === "xml" && /diagrams\/data1/u.test(item.target.part),
      ),
    ).toEqual([]);
    // What a shape is described as, and who the file says wrote it.
    itemOf(layer, /^ppt\/slides\/slide6\.xml$/u, people.analyst);
    const author = itemOf(layer, /^docProps\/core\.xml$/u, people.signer);
    expect(author).toMatchObject({ kind: "PERSON", action: "mask" });
    expect(itemOf(layer, /^docProps\/app\.xml$/u, people.company).kind).toBe("ORG");

    const parts = await everyPart(written.bytes);
    const text = (name: string) => parts.get(name)?.toString("utf8") ?? "";
    const token = written.layer.items.find((item) => item.id === author.id)?.replacement ?? "";
    expect(token).toMatch(TOKEN);
    expect(text("docProps/core.xml")).toContain(`<dc:creator>${token}</dc:creator>`);
    // The same stand-in wherever the name stood: the footer, the chart, its workbook, the diagram.
    expect(text("ppt/slideMasters/slideMaster1.xml")).toContain(`Prepared by ${token}`);
    expect(text("ppt/charts/chart1.xml")).toContain(`<c:v>${token}</c:v>`);
    expect(text("ppt/embeddings/Microsoft_Excel_Sheet1.xlsx!xl/sharedStrings.xml")).toContain(
      `<t>${token}</t>`,
    );
    expect(text("ppt/diagrams/data1.xml")).toContain(token);
    expect(text("ppt/diagrams/drawing1.xml")).toContain(token);
    // The chart's numbers are as they were.
    expect(text("ppt/charts/chart1.xml")).toContain("<c:v>41.2</c:v>");
    expect(text("ppt/embeddings/Microsoft_Excel_Sheet1.xlsx!xl/worksheets/sheet1.xml")).toContain(
      "<v>41.2</v>",
    );
    expect(text("ppt/charts/chart1.xml").split(`<c:v>${people.analyst}</c:v>`)).toHaveLength(1);
    expect(file.path).toBe("board.pptx");
  });

  it("keeps what a person chose to keep, in the one place they chose it", async () => {
    const bytes = await boardDeckPptx();
    const file = { path: "board.pptx", bytes };
    let layer = await deidentifyFile(file, context(), { projectId: "p" });
    const footer = itemOf(layer, /slideMaster1/u, COMPANY);
    const author = itemOf(layer, /^docProps\/core\.xml$/u, FIXTURE_PEOPLE.signer);
    layer = setItemAction(setItemAction(layer, footer.id, "keep"), author.id, "keep");
    const written = await exportDeidentified(file, layer, context());
    const parts = await everyPart(written.bytes);
    const master = parts.get("ppt/slideMasters/slideMaster1.xml")?.toString("utf8") ?? "";
    // The company stays in the footer, and the name beside it is still hidden.
    expect(master).toContain(`${FIXTURE_PEOPLE.company} · Prepared by [PERSON_`);
    expect(master).not.toContain(FIXTURE_PEOPLE.signer);
    expect(DECK_FOOTER).toContain(FIXTURE_PEOPLE.signer);
    expect(parts.get("docProps/core.xml")?.toString("utf8")).toContain(
      `<dc:creator>${FIXTURE_PEOPLE.signer}</dc:creator>`,
    );
  });

  it("draws a deck's chart from the file's own values, every word a stretch that can be marked", async () => {
    const file = { path: "board.pptx", bytes: await boardDeckPptx() };
    const texts = await readOfficeTexts(file);
    const layout = await openOfficeLayout(file);
    const piece = await layout.piece({ type: "part", part: "ppt/slides/slide4.xml" });
    if (piece?.content.type !== "slide") throw new Error("a slide was asked for");
    const { slide } = piece.content;
    const chart = slide.shapes.find((shape) => shape.chart !== undefined)?.chart;
    if (chart === undefined) throw new Error("the slide has a chart");
    const text = texts.find((part) => part.name === chart.part)?.text ?? "";
    const said = (ref: readonly [number, number] | null) =>
      ref === null ? null : text.slice(ref[0], ref[1]);
    expect(chart).toMatchObject({ part: "ppt/charts/chart1.xml", name: "barChart", kind: "bar" });
    expect(chart.title.map(said)).toEqual(["Revenue by account lead, SAR millions"]);
    expect(chart.categoryTitle.map(said)).toEqual(["Account lead"]);
    expect(chart.valueTitle.map(said)).toEqual(["SAR millions"]);
    expect(chart.legend).toBe("bottom");
    expect(chart.categories.map(said)).toEqual([
      FIXTURE_PEOPLE.analyst,
      "Jubail port",
      "Dammam port",
    ]);
    expect(chart.series.map((series) => [said(series.name), series.color, series.values])).toEqual([
      [FIXTURE_PEOPLE.signer, "#1f3864", [41.2, 28.5, 33.1]],
      [FIXTURE_PEOPLE.contractor, "#f2b233", [18.4, 36.9, 22.7]],
    ]);
    expect(chart.series[0]?.labels?.map(said)).toEqual(["41.2", "28.5", "33.1"]);
    expect(slide.drawnFrom).toEqual([
      "ppt/slideLayouts/slideLayout2.xml",
      "ppt/slideMasters/slideMaster1.xml",
      "ppt/charts/chart1.xml",
    ]);
    // The master's small print is the master's own text, drawn on the slide and marked there.
    const print = slide.shapes.find(
      (shape) => shape.part === "ppt/slideMasters/slideMaster1.xml" && shape.text !== undefined,
    );
    const master = texts.find((part) => part.name === print?.part)?.text ?? "";
    const inline = print?.text?.blocks[0]?.inlines[0];
    if (inline?.type !== "text") throw new Error("the small print can be marked");
    expect(master.slice(inline.start, inline.end)).toBe(DECK_FOOTER);
    // An item found in a part that is not a slide is found on the slide that shows it.
    expect(layout.shownOn.get("ppt/charts/chart1.xml")).toBe(3);
    expect(layout.shownOn.get("ppt/slideMasters/slideMaster1.xml")).toBe(1);
    expect(
      layout.shownOn.get("ppt/embeddings/Microsoft_Excel_Sheet1.xlsx!xl/sharedStrings.xml"),
    ).toBe(3);
    expect(layout.outline.loose).toContain(
      "ppt/embeddings/Microsoft_Excel_Sheet1.xlsx!xl/sharedStrings.xml",
    );
    expect(layout.outline.loose).not.toContain("ppt/charts/chart1.xml");

    // The Arabic slide's chart runs from the right; a diagram is its shapes, each with its words.
    const arabic = await layout.piece({ type: "part", part: "ppt/slides/slide5.xml" });
    if (arabic?.content.type !== "slide") throw new Error("a slide was asked for");
    expect(arabic.content.slide.shapes.find((shape) => shape.chart)?.chart?.reversed).toBe(true);
    const diagram = await layout.piece({ type: "part", part: "ppt/slides/slide6.xml" });
    if (diagram?.content.type !== "slide") throw new Error("a slide was asked for");
    const boxes = diagram.content.slide.shapes.filter(
      (shape) => shape.part === "ppt/diagrams/drawing1.xml",
    );
    expect(boxes.map((box) => [box.geometry, Math.round(box.x), Math.round(box.width)])).toEqual([
      ["roundRect", 48, 276],
      ["roundRect", 342, 276],
      ["roundRect", 636, 276],
    ]);
  });

  it("searches a layer made before these parts were read again, and never applies it as it was", async () => {
    const bytes = await boardDeckPptx();
    const file = { path: "board.pptx", bytes };
    const now = await deidentifyFile(file, context(), { projectId: "p" });
    // A layer as the reading before this one left it: reviewed, with nothing from the master.
    const old: DeidentificationLayer = {
      ...now,
      scan: undefined,
      reviewState: "reviewed",
      items: now.items.filter(
        (item) => item.target.type === "xml" && /slides\/slide/u.test(item.target.part),
      ),
    };
    await expect(exportDeidentified(file, old, context())).rejects.toThrow(/changed/u);
    const again = await deidentifyFile(file, context(), { projectId: "p", existing: old });
    expect(again.reviewState).toBe("stale");
    expect(again.scan).toBe(now.scan);
    expect(again.items.map((item) => item.id).toSorted()).toEqual(
      now.items.map((item) => item.id).toSorted(),
    );
    expect(await deidentifyFile(file, context(), { projectId: "p", existing: again })).toBe(again);
  });

  it("lists what a workbook holds beside its cells, and keeps it a workbook when a sheet's name is hidden", async () => {
    const people = FIXTURE_PEOPLE;
    const { layer, written } = await copyOf("payroll.xlsx", await payrollXlsx(), "mask");
    // A sheet named after a person, a comment and who wrote it, a text box and how it is
    // described, a chart, a link, a page footer, a formula and a named range.
    itemOf(layer, /^xl\/workbook\.xml$/u, people.contractor);
    itemOf(layer, /^xl\/workbook\.xml$/u, people.analyst);
    itemOf(layer, /^xl\/comments1\.xml$/u, people.contractor);
    expect(itemOf(layer, /^xl\/comments1\.xml$/u, people.analyst).kind).toBe("PERSON");
    itemOf(layer, /^xl\/drawings\/drawing1\.xml$/u, people.signer);
    itemOf(layer, /^xl\/charts\/chart1\.xml$/u, people.signer);
    itemOf(layer, /^xl\/worksheets\/sheet1\.xml$/u, people.contractor);
    itemOf(layer, /^xl\/worksheets\/_rels\/sheet1\.xml\.rels$/u, people.email);
    expect(layer.warnings).toEqual([]);

    const parts = await everyPart(written.bytes);
    const text = (name: string) => parts.get(name)?.toString("utf8") ?? "";
    const token =
      written.layer.items.find(
        (item) => item.preview === people.contractor && item.replacement !== undefined,
      )?.replacement ?? "";
    expect(token).toMatch(TOKEN);
    // The sheet is named by its stand-in, without the brackets a sheet's name cannot hold, and
    // everything that pointed at it by name still does.
    const sheetName = token.slice(1, -1);
    expect(text("xl/workbook.xml")).toContain(`<sheet name="${sheetName}" sheetId="3"`);
    expect(text("xl/workbook.xml")).toContain(`>'${sheetName}'!$B$2</definedName>`);
    expect(text("xl/worksheets/sheet1.xml")).toContain(`<f>'${sheetName}'!B2</f>`);
    // A link whose address was hidden leads nowhere; the cells are as the grid's own rules left them.
    expect(text("xl/worksheets/_rels/sheet1.xml.rels")).toContain('Target="about:blank"');
    expect(text("xl/charts/chart1.xml")).toContain("<c:v>38500</c:v>");
    for (const [name, content] of parts) {
      if (/\.(?:xml|rels|vml)$/u.test(name)) {
        expect(isWellFormed(content.toString("utf8")), name).toBe(true);
      }
    }
    // The sheets are still found by the names an item knows them by.
    const cells = await readSpreadsheet({ path: "payroll.xlsx", bytes: written.bytes });
    expect(cells.map((sheet) => sheet.name)).toEqual(["March 2026", "الرواتب", sheetName]);
    expect(cells[0]?.rows[2]?.cells[0]).toMatch(TOKEN);
    const charts = await readSpreadsheetCharts({
      path: "payroll.xlsx",
      bytes: await payrollXlsx(),
    });
    expect(charts.get("March 2026")?.map((chart) => [chart.kind, chart.series[0]?.values])).toEqual(
      [["bar", [38500, 21750, 45000]]],
    );
  });

  it("reads a part it does not know as all of its text, and names what it cannot read", async () => {
    const bytes = await pptxOf([[["Plain"]]], [], {
      "ppt/unknown/thing1.xml": `<x:thing xmlns:x="urn:x"><x:who>${FIXTURE_PEOPLE.contractor}</x:who><![CDATA[${FIXTURE_PEOPLE.iban}]]></x:thing>`,
      "customXml/item1.xml": `<form owner="${FIXTURE_PEOPLE.analyst}"><iban>${FIXTURE_PEOPLE.secondIban}</iban></form>`,
      "ppt/embeddings/oleObject1.bin": Buffer.from("opaque"),
      "docProps/thumbnail.jpeg": Buffer.from("a picture of the first slide"),
      "_rels/.rels":
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="t/officeDocument" Target="ppt/presentation.xml"/>' +
        '<Relationship Id="rId2" Type="t/thumbnail" Target="docProps/thumbnail.jpeg"/></Relationships>',
    });
    const { layer, written } = await copyOf("odd.pptx", bytes, "redact");
    expect(layer.warnings).toEqual(["unscanned-parts: ppt/embeddings/oleObject1.bin"]);
    expect(await leftIn(written.bytes, SECRETS)).toEqual([]);
    const parts = await everyPart(written.bytes);
    expect([...parts.keys()]).not.toContain("docProps/thumbnail.jpeg");
    expect(parts.get("_rels/.rels")?.toString("utf8")).not.toContain("thumbnail");
    expect(parts.get("ppt/unknown/thing1.xml")?.toString("utf8")).toBe(
      '<x:thing xmlns:x="urn:x"><x:who>[REDACTED]</x:who><![CDATA[[REDACTED]]]></x:thing>',
    );
  });

  it("reads a workbook under a chart whatever prefix its elements are written with", async () => {
    // As programs other than Excel write a workbook: every element under a prefix.
    const main = 'xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
    const inner = new JSZip();
    inner.file("[Content_Types].xml", "<Types/>");
    inner.file(
      "xl/workbook.xml",
      `<x:workbook ${main}><x:sheets><x:sheet name="${FIXTURE_PEOPLE.analyst}" sheetId="1"/></x:sheets></x:workbook>`,
    );
    inner.file(
      "xl/sharedStrings.xml",
      `<x:sst ${main}><x:si><x:t>${FIXTURE_PEOPLE.contractor}</x:t></x:si></x:sst>`,
    );
    inner.file(
      "xl/worksheets/sheet1.xml",
      `<x:worksheet ${main}><x:sheetData><x:row r="1"><x:c r="A1" t="s"><x:v>0</x:v></x:c><x:c r="B1"><x:v>${FIXTURE_PEOPLE.nationalId}</x:v></x:c></x:row></x:sheetData></x:worksheet>`,
    );
    const bytes = await pptxOf([[["Plain"]]], [], {
      "ppt/embeddings/Microsoft_Excel_Sheet1.xlsx": await inner.generateAsync({
        type: "nodebuffer",
      }),
    });
    const { layer, written } = await copyOf("chart.pptx", bytes, "redact");
    const under = "ppt/embeddings/Microsoft_Excel_Sheet1.xlsx!";
    expect(
      layer.items
        .flatMap((item) =>
          item.target.type === "xml" && item.target.part.startsWith(under)
            ? [`${item.target.part.slice(under.length)}: ${item.preview}`]
            : [],
        )
        .toSorted(),
    ).toEqual([
      `xl/sharedStrings.xml: ${FIXTURE_PEOPLE.contractor}`,
      `xl/workbook.xml: ${FIXTURE_PEOPLE.analyst}`,
      `xl/worksheets/sheet1.xml: ${FIXTURE_PEOPLE.nationalId}`,
    ]);
    expect(await leftIn(written.bytes, SECRETS)).toEqual([]);
    const parts = await everyPart(written.bytes);
    // The number of a shared string is not text: the cell still points at its string.
    expect(parts.get(`${under}xl/worksheets/sheet1.xml`)?.toString("utf8")).toContain(
      '<x:c r="A1" t="s"><x:v>0</x:v></x:c><x:c r="B1"><x:v>[REDACTED]</x:v></x:c>',
    );
  });

  it.each([
    ["decks/board-update.pptx", boardDeckPptx],
    ["reports/board-report.docx", boardReportDocx],
    ["payroll/march.xlsx", payrollXlsx],
  ] as const)(
    "%s: who the file says wrote it is marked wherever the name stands, with no detector told of it",
    async (path, build) => {
      const file = { path, bytes: await build() };
      // The properties name the signer, the analyst and the company; this detector knows no one.
      const known = [FIXTURE_PEOPLE.signer, FIXTURE_PEOPLE.analyst, FIXTURE_PEOPLE.company];
      const unaided = contextWith([]);
      const layer = await deidentifyFile(file, unaided, { projectId: "p" });
      const marked = (preview: string) =>
        layer.items.filter((item) => item.preview === preview && item.kind !== "URL");
      for (const name of known) {
        expect(marked(name).length, name).toBeGreaterThan(1);
        expect(new Set(marked(name).map((item) => item.kind)).size, name).toBe(1);
      }
      const written = await exportDeidentified(file, layer, unaided);
      expect(await leftIn(written.bytes, known)).toEqual([]);
    },
  );

  it("marks a deck author's name in the footer and in the chart's legend", async () => {
    const file = { path: "board.pptx", bytes: await boardDeckPptx() };
    const layer = await deidentifyFile(file, contextWith([]), { projectId: "p" });
    const { signer } = FIXTURE_PEOPLE;
    expect(itemOf(layer, /^docProps\/core\.xml$/u, signer).kind).toBe("PERSON");
    // One item where the master's footer says it, and one in the chart, as for a found name.
    expect(itemOf(layer, /^ppt\/slideMasters\/slideMaster1\.xml$/u, signer).kind).toBe("PERSON");
    expect(
      layer.items.filter(
        (item) =>
          item.target.type === "xml" &&
          /^ppt\/charts\/chart1\.xml$/u.test(item.target.part) &&
          item.preview === signer,
      ),
    ).toHaveLength(1);
  });

  it("lists a deck's comments and who made them", async () => {
    const P = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
    const bytes = await pptxOf([[["Plain"]]], [], {
      "ppt/commentAuthors.xml": `<p:cmAuthorLst ${P}><p:cmAuthor id="0" name="Salma Idrissi" initials="SI" lastIdx="1" clrIdx="0"/></p:cmAuthorLst>`,
      "ppt/comments/comment1.xml": `<p:cmLst ${P}><p:cm authorId="0" idx="1"><p:pos x="10" y="10"/><p:text>Ask ${FIXTURE_PEOPLE.contractor} about slide 2</p:text></p:cm></p:cmLst>`,
    });
    const { layer, written } = await copyOf("notes.pptx", bytes, "mask");
    // The name on the comments is hidden for where it stands; no detector was told of it.
    expect(itemOf(layer, /^ppt\/commentAuthors\.xml$/u, "Salma Idrissi").kind).toBe("PERSON");
    itemOf(layer, /^ppt\/comments\/comment1\.xml$/u, FIXTURE_PEOPLE.contractor);
    expect(await leftIn(written.bytes, ["Salma Idrissi", FIXTURE_PEOPLE.contractor])).toEqual([]);
    const texts = await readOfficeTexts({ path: "notes.pptx", bytes });
    expect(texts.find((part) => part.name === "ppt/comments/comment1.xml")?.role).toBe("comments");
  });

  it("hides who wrote a Word file wherever the file says it: comments, tracked changes, properties", async () => {
    const author = "Salma Idrissi";
    const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
    const bytes = await docxOf(
      paragraph("Agreed.") +
        `<w:p><w:ins w:id="1" w:author="${author}" w:date="2026-03-01T10:00:00Z"><w:r><w:t>Added later.</w:t></w:r></w:ins></w:p>` +
        `<w:p><w:fldSimple w:instr=" MERGEFIELD ${FIXTURE_PEOPLE.contractor} "><w:r><w:t>x</w:t></w:r></w:fldSimple></w:p>`,
      {
        "word/comments.xml": `<w:comments ${W}><w:comment w:id="0" w:author="${author}" w:initials="SI"><w:p><w:r><w:t>Check with legal.</w:t></w:r></w:p></w:comment></w:comments>`,
        "docProps/core.xml":
          '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">' +
          `<dc:creator>${author}</dc:creator><cp:lastModifiedBy>${author}</cp:lastModifiedBy></cp:coreProperties>`,
      },
    );
    // No detector was told this name: it is hidden for where it stands.
    const { layer, written } = await copyOf("notes.docx", bytes, "mask");
    const named = layer.items.filter((item) => item.preview === author);
    expect(named).toHaveLength(1);
    expect(named[0]).toMatchObject({ kind: "PERSON", action: "mask" });
    expect(await leftIn(written.bytes, [author, FIXTURE_PEOPLE.contractor])).toEqual([]);
    const parts = await everyPart(written.bytes);
    expect(parts.get("word/document.xml")?.toString("utf8")).toMatch(
      /w:author="\[PERSON_\w+\]" w:date="2026-03-01T10:00:00Z"/u,
    );
  });
});
