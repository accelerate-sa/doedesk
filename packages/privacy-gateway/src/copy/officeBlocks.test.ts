import JSZip from "jszip";
import { describe, expect, it } from "vite-plus/test";

import { readSpreadsheet } from "../deidentify/formats/spreadsheet.ts";
import { readOfficeTexts } from "../deidentify/preview.ts";
import {
  docxOf,
  paragraph,
  partsOf,
  pptxOf,
  table,
  wordPart,
  xlsxOf,
} from "../deidentify/testkit.ts";
import { NAME, world } from "./testkit.ts";
import { previewHeld, SAVED_BESIDE } from "./writeBack.ts";

/** An account number the fixed patterns find: the one the person redacts. */
const IBAN = "SA0380000000608010167519";
const OTHER_IBAN = "GB82WEST12345698765432";

const personOf = (w: ReturnType<typeof world>): string =>
  w.vault.entries().find((entry) => entry.kind === "PERSON")?.token ?? "";

/** The archive with some of its parts written again, as an agent's script does it. */
const rewritten = async (
  bytes: Buffer,
  parts: Readonly<Record<string, (before: string) => string>>,
): Promise<Buffer> => {
  const zip = await JSZip.loadAsync(bytes);
  for (const [name, change] of Object.entries(parts)) {
    zip.file(name, change((await zip.file(name)?.async("string")) ?? ""));
  }
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
};

const partOf = async (bytes: Buffer, name: string): Promise<string> =>
  String((await partsOf(bytes)).get(name) ?? "");

/** The text of a part as the product reads it. */
const textOf = async (path: string, bytes: Buffer, part: string): Promise<string> =>
  (await readOfficeTexts({ path, bytes })).find((candidate) => candidate.name === part)?.text ?? "";

const paragraphsOf = (xml: string): ReadonlyArray<string> =>
  [...xml.matchAll(/<w:p>[\s\S]*?<\/w:p>/gu)].map((match) => match[0]);

const PAYMENT = `1. Payment is made to IBAN ${IBAN} in the name of ${NAME}.`;
const LAW = "2. This agreement is governed by the law of the Kingdom.";
const TERM = `3. The term is one year, renewable by ${NAME}.`;
const TRACKED =
  '<w:p><w:commentRangeStart w:id="1"/><w:ins w:id="7" w:author="Reviewer"><w:r><w:t>4. Inserted under review.</w:t></w:r></w:ins><w:commentRangeEnd w:id="1"/></w:p>';
const COMMENTS = wordPart(
  "comments",
  '<w:comment w:id="1" w:author="Reviewer"><w:p><w:r><w:t>Check clause 4.</w:t></w:r></w:p></w:comment>',
);
/** How the tracked paragraph reads: who made the change is a line of its own. */
const REVIEWED = "Reviewer\n4. Inserted under review.\n";
const SECTION = '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>';

/** A masked chat in which the person redacted one account number, and its contract. */
const contract = async (
  body = `${paragraph(PAYMENT)}${paragraph(LAW)}${paragraph(TERM)}${TRACKED}${SECTION}`,
  extra: Readonly<Record<string, string>> = { "word/comments.xml": COMMENTS },
) => {
  const w = world("masked", [NAME], { redacted: [IBAN, OTHER_IBAN] });
  const original = await docxOf(body, extra);
  w.put("contract.docx", original);
  await w.sync();
  const person = personOf(w);
  const copy = w.bytesInCopy("contract.docx");
  const edit = async (part: string, change: (xml: string) => string) => {
    w.edit("contract.docx", await rewritten(w.bytesInCopy("contract.docx"), { [part]: change }));
    return w.back();
  };
  const body$ = () => textOf("contract.docx", w.bytesInReal("contract.docx"), "word/document.xml");
  return { w, original, person, copy, edit, body: body$ };
};

describe("a Word file with one value removed", () => {
  it("carries an edit of another paragraph into the person's own file, the removed value intact", async () => {
    const { w, original, person, copy, edit, body } = await contract();
    using _ = w;
    const handed = await textOf("contract.docx", copy, "word/document.xml");
    expect(handed).toContain(`IBAN [REDACTED] in the name of ${person}.`);
    expect(handed).not.toContain(IBAN);

    // The agent's program also writes the part's first line its own way, which is no change.
    const report = await edit("word/document.xml", (xml) =>
      xml
        .replace(/^<\?xml[^?]*\?>\s*/u, "<?xml version='1.0' encoding='UTF-8' standalone='yes'?>\n")
        .replace("The term is one year", "The term is two years"),
    );

    expect(report).toEqual({ applied: [{ kind: "edited", real: "contract.docx" }], held: [] });
    expect(await body()).toBe(
      `${PAYMENT}\n${LAW}\n3. The term is two years, renewable by ${NAME}.\n${REVIEWED}`,
    );
    // Every paragraph but the third is the person's own, byte for byte: the account number,
    // the tracked change and the comment's marks among them. So is what stands around them.
    const before = await partOf(original, "word/document.xml");
    const after = await partOf(w.bytesInReal("contract.docx"), "word/document.xml");
    expect(after).toBe(before.replace("The term is one year", "The term is two years"));
    expect(after).toContain(TRACKED);
    expect(after).toContain(SECTION);
    expect(await partOf(w.bytesInReal("contract.docx"), "word/comments.xml")).toBe(COMMENTS);

    // The next turn starts from the two files as they are: a second edit carries too.
    await w.sync();
    expect(
      (await edit("word/document.xml", (xml) => xml.replace("of the Kingdom", "of Bahrain"))).held,
    ).toEqual([]);
    expect(await body()).toContain(
      `${PAYMENT}\n2. This agreement is governed by the law of Bahrain.`,
    );
  });

  it("holds an edit of the paragraph that had the value removed, and says which", async () => {
    const { w, original, edit } = await contract();
    using _ = w;

    const { applied, held } = await edit("word/document.xml", (xml) =>
      xml.replace("Payment is made", "Payment is made at once"),
    );

    expect(applied).toEqual([]);
    expect(held).toMatchObject([
      {
        real: "contract.docx",
        reason: "removedValues",
        appliable: false,
        savable: true,
        where: PAYMENT,
      },
    ]);
    expect(w.bytesInReal("contract.docx").equals(original)).toBe(true);
    // The person is shown what their AI wrote, and may keep it beside their own file.
    expect((await previewHeld(w.backOptions, held[0]?.id ?? ""))?.after).toContain(
      `Payment is made at once to IBAN [REDACTED] in the name of ${NAME}.`,
    );
    await w.settle([held[0]?.id ?? ""], "saveAsNew");
    expect(w.bytesInReal(`contract (${SAVED_BESIDE}).docx`).length).toBeGreaterThan(0);
    expect(w.bytesInReal("contract.docx").equals(original)).toBe(true);
  });

  it("carries a paragraph the agent added and one it took out, in their places", async () => {
    const { w, person, edit, body } = await contract();
    using _ = w;
    const added = paragraph(`1a. ${person} confirms the account in writing.`);

    const report = await edit("word/document.xml", (xml) => {
      const [payment = "", law = ""] = paragraphsOf(xml);
      return xml.replace(payment, `${payment}${added}`).replace(law, "");
    });

    expect(report.held).toEqual([]);
    expect(await body()).toBe(
      `${PAYMENT}\n1a. ${NAME} confirms the account in writing.\n${TERM}\n${REVIEWED}`,
    );
  });

  it("carries an edit of a table cell beside the cell that had the value removed", async () => {
    const { w, edit, body } = await contract(
      table([
        ["Account", IBAN],
        ["Holder", NAME],
      ]),
    );
    using _ = w;

    const report = await edit("word/document.xml", (xml) =>
      xml.replace(">Account<", ">Account number<"),
    );

    expect(report.held).toEqual([]);
    expect(await body()).toBe(`Account number\t${IBAN}\nHolder\t${NAME}\n`);
  });

  it("carries an edit of a header", async () => {
    const header = wordPart("hdr", `${paragraph("Draft")}${paragraph(`Account ${IBAN}`)}`);
    const { w, edit } = await contract(paragraph(LAW), { "word/header1.xml": header });
    using _ = w;

    const report = await edit("word/header1.xml", (xml) => xml.replace("Draft", "Final"));

    expect(report.held).toEqual([]);
    expect(await partOf(w.bytesInReal("contract.docx"), "word/header1.xml")).toBe(
      header.replace("Draft", "Final"),
    );
  });

  it("holds when the agent's file is written anew throughout, or two removed lines cannot be told apart", async () => {
    // A program that writes every paragraph its own way leaves none as it was handed over.
    const whole = await contract();
    using _ = whole.w;
    const restructured = await whole.edit("word/document.xml", (xml) =>
      xml
        .replaceAll("<w:p>", '<w:p w:rsidR="00AA11BB">')
        .replace("The term is one year", "The term is two years"),
    );
    expect(restructured.applied).toEqual([]);
    expect(restructured.held).toMatchObject([
      { reason: "removedValues", savable: true, where: PAYMENT },
    ]);
    expect(whole.w.bytesInReal("contract.docx").equals(whole.original)).toBe(true);

    // Two lines that read the same in the copy and held two different numbers: one is gone
    // from the agent's file, and nothing says which.
    const twins = await contract(
      `${paragraph(`Account ${IBAN}`)}${paragraph(`Account ${OTHER_IBAN}`)}${paragraph(LAW)}`,
      {},
    );
    using __ = twins.w;
    const dropped = await twins.edit("word/document.xml", (xml) =>
      xml.replace(paragraphsOf(xml)[0] ?? "", ""),
    );
    expect(dropped.applied).toEqual([]);
    expect(dropped.held).toMatchObject([{ reason: "removedValues", savable: true }]);
    expect(twins.w.bytesInReal("contract.docx").equals(twins.original)).toBe(true);
  });

  it("holds the mark of a removed value written into a paragraph that had none", async () => {
    const { w, original, edit } = await contract();
    using _ = w;

    const { held } = await edit("word/document.xml", (xml) =>
      xml.replace("of the Kingdom.", "of the Kingdom. Account [REDACTED]."),
    );

    expect(held).toMatchObject([{ reason: "movedRedaction", savable: true }]);
    expect(w.bytesInReal("contract.docx").equals(original)).toBe(true);
  });
});

describe("a redacted chat", () => {
  it("carries an edit of a paragraph that held no personal value, and holds one that did", async () => {
    using w = world("redacted");
    const original = await docxOf(`${paragraph(PAYMENT)}${paragraph(LAW)}${paragraph(TERM)}`);
    w.put("contract.docx", original);
    await w.sync();
    const edit = async (change: (xml: string) => string) => {
      w.edit(
        "contract.docx",
        await rewritten(w.bytesInCopy("contract.docx"), { "word/document.xml": change }),
      );
      return w.back();
    };

    expect((await edit((xml) => xml.replace("of the Kingdom", "of Bahrain"))).held).toEqual([]);
    expect(await textOf("contract.docx", w.bytesInReal("contract.docx"), "word/document.xml")).toBe(
      `${PAYMENT}\n2. This agreement is governed by the law of Bahrain.\n${TERM}\n`,
    );

    const carried = w.bytesInReal("contract.docx");
    await w.sync();
    const { applied, held } = await edit((xml) => xml.replace("one year", "two years"));
    expect(applied).toEqual([]);
    expect(held).toMatchObject([{ reason: "removedValues", where: TERM }]);
    expect(w.bytesInReal("contract.docx").equals(carried)).toBe(true);
  });
});

describe("a workbook and a deck with one value removed", () => {
  it("carries a changed cell and a new one, and holds a change of the cell that had the value", async () => {
    using w = world("masked", [NAME], { redacted: [IBAN] });
    const original = await xlsxOf({
      Payments: [
        ["Client", "Account", "Amount"],
        [NAME, IBAN, 1000],
        ["Monthly", "on the first", 5],
      ],
    });
    w.put("payments.xlsx", original);
    await w.sync();
    const person = personOf(w);
    const cells = async (bytes: Buffer) =>
      (await readSpreadsheet({ path: "payments.xlsx", bytes }))[0]?.rows.map((row) => row.cells);
    expect(await cells(w.bytesInCopy("payments.xlsx"))).toEqual([
      ["Client", "Account", "Amount"],
      [person, "[REDACTED]", "1000"],
      ["Monthly", "on the first", "5"],
    ]);
    const edit = async (change: (xml: string) => string) => {
      w.edit(
        "payments.xlsx",
        await rewritten(w.bytesInCopy("payments.xlsx"), { "xl/worksheets/sheet1.xml": change }),
      );
      return w.back();
    };

    const report = await edit((xml) =>
      xml.replace(
        "<v>1000</v></c></row>",
        `<v>1200</v></c><c r="D2" t="inlineStr"><is><t>Raised for ${person}</t></is></c></row>`,
      ),
    );

    expect(report).toEqual({ applied: [{ kind: "edited", real: "payments.xlsx" }], held: [] });
    expect(await cells(w.bytesInReal("payments.xlsx"))).toEqual([
      ["Client", "Account", "Amount"],
      [NAME, IBAN, "1200", `Raised for ${NAME}`],
      ["Monthly", "on the first", "5"],
    ]);
    // The cells the agent left alone point into the person's own table of strings again.
    const sheet = await partOf(w.bytesInReal("payments.xlsx"), "xl/worksheets/sheet1.xml");
    expect(sheet).not.toContain("REDACTED");
    expect(await partOf(w.bytesInReal("payments.xlsx"), "xl/sharedStrings.xml")).toBe(
      await partOf(original, "xl/sharedStrings.xml"),
    );
    expect((await partsOf(w.bytesInReal("payments.xlsx"))).has("xl/calcChain.xml")).toBe(false);

    const carried = w.bytesInReal("payments.xlsx");
    await w.sync();
    const { applied, held } = await edit((xml) =>
      xml.replace("[REDACTED]</t>", "[REDACTED] (checked)</t>"),
    );
    expect(applied).toEqual([]);
    expect(held).toMatchObject([
      { real: "payments.xlsx", reason: "removedValues", savable: true, where: `B2: ${IBAN}` },
    ]);
    expect(w.bytesInReal("payments.xlsx").equals(carried)).toBe(true);
  });

  it("judges a workbook whole when the agent's program numbered its strings anew", async () => {
    using w = world();
    w.put(
      "staff.xlsx",
      await xlsxOf({
        Staff: [
          ["Client", "Amount"],
          [NAME, 1000],
          ["Total", 1000],
        ],
      }),
    );
    await w.sync();
    // The copy blanked the name's string and wrote the stand-in into the cell. The agent's
    // program drops the blank and numbers the rest again: no cell points where it did.
    w.edit(
      "staff.xlsx",
      await rewritten(w.bytesInCopy("staff.xlsx"), {
        "xl/sharedStrings.xml": (xml) => xml.replace("<si><t></t></si>", ""),
        "xl/worksheets/sheet1.xml": (xml) =>
          xml
            .replace('t="s"><v>3</v>', 't="s"><v>2</v>')
            .replace("<v>1000</v></c></row></sheetData>", "<v>1100</v></c></row></sheetData>"),
      }),
    );

    expect((await w.back()).held).toEqual([]);
    const [sheet] = await readSpreadsheet({
      path: "staff.xlsx",
      bytes: w.bytesInReal("staff.xlsx"),
    });
    expect(sheet?.rows.map((row) => row.cells)).toEqual([
      ["Client", "Amount"],
      [NAME, "1000"],
      ["Total", "1100"],
    ]);
  });

  it("carries an edit of one paragraph of a slide, and holds one of the paragraph that had the value", async () => {
    using w = world("masked", [NAME], { redacted: [IBAN] });
    const original = await pptxOf([
      [[`Prepared for ${NAME}`], [`Account ${IBAN}`], ["Revenue grew"]],
    ]);
    w.put("deck.pptx", original);
    await w.sync();
    const slide = async (bytes: Buffer) => textOf("deck.pptx", bytes, "ppt/slides/slide1.xml");
    expect(await slide(w.bytesInCopy("deck.pptx"))).toContain("Account [REDACTED]");
    const edit = async (change: (xml: string) => string) => {
      w.edit(
        "deck.pptx",
        await rewritten(w.bytesInCopy("deck.pptx"), { "ppt/slides/slide1.xml": change }),
      );
      return w.back();
    };

    expect(
      (await edit((xml) => xml.replace("Revenue grew", "Revenue grew by a fifth"))).held,
    ).toEqual([]);
    expect(await slide(w.bytesInReal("deck.pptx"))).toBe(
      `Prepared for ${NAME}\nAccount ${IBAN}\nRevenue grew by a fifth\n`,
    );
    expect(await partOf(w.bytesInReal("deck.pptx"), "ppt/slides/slide1.xml")).toBe(
      (await partOf(original, "ppt/slides/slide1.xml")).replace(
        "Revenue grew",
        "Revenue grew by a fifth",
      ),
    );

    const carried = w.bytesInReal("deck.pptx");
    await w.sync();
    const { applied, held } = await edit((xml) => xml.replace("Account ", "Bank account "));
    expect(applied).toEqual([]);
    expect(held).toMatchObject([{ reason: "removedValues", where: `Account ${IBAN}` }]);
    expect(w.bytesInReal("deck.pptx").equals(carried)).toBe(true);
  });
});
