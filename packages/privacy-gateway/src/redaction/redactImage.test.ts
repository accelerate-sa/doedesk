import sharp from "sharp";
import { describe, expect, it } from "vite-plus/test";

import { combineDetectors, DetectorUnavailableError, patternDetector } from "../detect.ts";
import { placeholderPattern } from "../placeholders.ts";
import { Pseudonymizer } from "../pseudonymizer.ts";
import { Vault } from "../vault.ts";
import { makeImageRedactor, type RedactionResult, UNREADABLE_LABEL } from "./redactImage.ts";
import {
  codePixels,
  darkShare,
  layoutAnswer,
  listDetector,
  makePseudonymizer,
  paintPage,
  type Planted,
  plantedReader,
  pngOf,
  shows,
  stampOn,
} from "./testkit.ts";

const WIDTH = 1000;
const HEIGHT = 600;

/** A line of words, each a block 22 pixels high, starting at `x`. */
const line = (y: number, texts: ReadonlyArray<string>, x = 60, extra: Partial<Planted> = {}) => {
  const words: Array<Planted> = [];
  let cursor = x;
  for (const text of texts) {
    const width = Math.max(14, text.length * 12);
    words.push({ text, x: cursor, y, width, height: 22, ...extra });
    cursor += width + 10;
  }
  return words;
};

const redacted = (result: RedactionResult) => {
  if (result.kind !== "redacted") throw new Error(`withheld: ${result.reason}`);
  return result;
};

const tokensIn = (text: string): ReadonlyArray<string> => text.match(placeholderPattern()) ?? [];

describe("what is covered", () => {
  it("covers a name and a phone number and leaves the rest of the page as it was", async () => {
    const words = [
      ...line(80, ["Contract", "of", "Khalid", "Al-Otaibi", "ends", "in", "March"]),
      ...line(140, ["Call", "0551234567", "after", "noon"]),
    ];
    const pseudonymizer = makePseudonymizer(["Khalid Al-Otaibi"]);
    const reader = plantedReader(WIDTH, words);
    const result = redacted(
      await makeImageRedactor({ reader, pseudonymizer }).redact(
        await pngOf(paintPage(WIDTH, HEIGHT, words)),
      ),
    );
    for (const word of words) {
      const sensitive = ["Khalid", "Al-Otaibi", "0551234567"].includes(word.text);
      expect(await shows(result.image.bytes, WIDTH, word), word.text).toBe(
        sensitive ? "hidden" : "shown",
      );
    }
    expect(result.stats.rounds).toBe(1);
    expect(reader.calls()).toBe(2);
    expect(result.maskedText).toMatch(
      /^Contract of DOE_PERSON_\w{5} ends in March\nCall DOE_PHONE_\w{5} after noon$/,
    );
  });

  it("puts on a box the stand-in the same value has in text", async () => {
    const words = line(80, ["Owner", "Khalid", "Al-Otaibi", "phone", "0551234567"]);
    const pseudonymizer = makePseudonymizer(["Khalid Al-Otaibi"]);
    const result = redacted(
      await makeImageRedactor({ reader: plantedReader(WIDTH, words), pseudonymizer }).redact(
        await pngOf(paintPage(WIDTH, HEIGHT, words)),
      ),
    );
    const inText = await pseudonymizer.mask([
      { text: "Khalid Al-Otaibi called from 0551234567.", mode: "detect" },
    ]);
    expect(tokensIn(result.maskedText)).toEqual(tokensIn(inText.texts[0] ?? ""));
    // The picture's own words never reach the legend or the text beside it.
    for (const said of [result.legend, result.maskedText]) {
      expect(said).not.toContain("Khalid");
      expect(said).not.toContain("0551234567");
    }
  });

  it("gives every part of a value that wraps onto the next line the same stand-in", async () => {
    const words = [
      ...line(80, ["Pay", "to", "Khalid"], 700),
      ...line(120, ["Al-Otaibi", "this", "week"]),
    ];
    const pseudonymizer = makePseudonymizer(["Khalid Al-Otaibi"]);
    const result = redacted(
      await makeImageRedactor({ reader: plantedReader(WIDTH, words), pseudonymizer }).redact(
        await pngOf(paintPage(WIDTH, HEIGHT, words)),
      ),
    );
    expect(pseudonymizer.vault.entries().map((entry) => entry.value)).toEqual(["Khalid Al-Otaibi"]);
    const token = pseudonymizer.vault.entries()[0]?.token ?? "";
    expect(result.maskedText).toBe(`Pay to ${token}\nthis week`);
    expect(result.stats.valueBoxes).toBe(2);
    expect(result.stats.tokens).toBe(1);
  });

  it("ends a value with its line where the line stops short, and gives the rest no stand-in", async () => {
    const words = [
      ...line(80, ["Dr.", "Salma", "Yaqub"]),
      ...line(120, ["Consultant,", "Orthopaedic", "Surgery"]),
      ...line(200, ["+966", "55", "010", "0142"]),
      ...line(240, ["14", "November", "2026"]),
    ];
    const pseudonymizer = makePseudonymizer();
    const result = redacted(
      await makeImageRedactor({ reader: plantedReader(WIDTH, words), pseudonymizer }).redact(
        await pngOf(paintPage(WIDTH, HEIGHT, words)),
      ),
    );
    expect(result.maskedText).toMatch(
      /^Dr\. DOE_PERSON_\w{5}\nConsultant, Orthopaedic Surgery\nDOE_PHONE_\w{5}\n14 November 2026$/,
    );
    expect(pseudonymizer.vault.entries().map((entry) => entry.value)).toEqual([
      "Salma Yaqub",
      "+966 55 010 0142",
    ]);
  });

  it("finds an account the reader returned last group first on an Arabic page", async () => {
    // As measured from the reader: numbers reversed, then the Latin words in their own order.
    const words = line(80, [
      "الحساب",
      "23",
      "5191",
      "0167",
      "0801",
      "0006",
      "8000",
      "IBAN:",
      "SA78",
      "لدى",
    ]);
    const pseudonymizer = makePseudonymizer();
    const result = redacted(
      await makeImageRedactor({ reader: plantedReader(WIDTH, words), pseudonymizer }).redact(
        await pngOf(paintPage(WIDTH, HEIGHT, words)),
      ),
    );
    for (const word of words) {
      const part = /^[0-9]+$|^SA78$/.test(word.text);
      expect(await shows(result.image.bytes, WIDTH, word), word.text).toBe(
        part ? "hidden" : "shown",
      );
    }
    // The stand-in is the one the account has when written in order in a text file.
    const inText = await pseudonymizer.mask([
      { text: "IBAN SA78 8000 0006 0801 0167 5191 23", mode: "detect" },
    ]);
    // One stand-in on both boxes: the reader put "IBAN:" between the number and its first group.
    expect([...new Set(tokensIn(result.maskedText))]).toEqual(tokensIn(inText.texts[0] ?? ""));
  });

  it.each([
    {
      phone: ["966", "50", "772", "1946"],
      head: ["1447", "0991", "0002", "4500", "SA84"],
      tail: ["7300", "15"],
      expected: "SA84 4500 0002 0991 1447 7300 15",
    },
    {
      phone: ["1946", "772", "50", "966"],
      head: ["0991", "0002", "4500", "SA08"],
      tail: ["7300", "1447"],
      expected: "SA08 4500 0002 0991 1447 7300",
    },
  ])(
    "restores a wrapped IBAN once ($expected) and restores phone groups in order",
    async ({ head, tail, phone, expected }) => {
      const words = [
        ...line(80, ["حساب", ...head]),
        ...line(120, tail),
        ...line(160, ["هاتف", "+", ...phone]),
      ];
      const pseudonymizer = new Pseudonymizer(
        new Vault(),
        combineDetectors([
          patternDetector,
          listDetector(["+ 966 50 772 1946", "+ 1946 772 50 966"], "PHONE"),
        ]),
      );
      const result = redacted(
        await makeImageRedactor({ reader: plantedReader(WIDTH, words), pseudonymizer }).redact(
          await pngOf(paintPage(WIDTH, HEIGHT, words)),
        ),
      );
      expect(pseudonymizer.vault.unmask(result.maskedText)).toBe(
        `حساب ${expected}\nهاتف + 966 50 772 1946`,
      );
      for (const word of words.filter((word) => /[0-9]/.test(word.text))) {
        expect(await shows(result.image.bytes, WIDTH, word)).toBe("hidden");
      }
    },
  );

  it.each([
    { head: ["1447", "0991", "0002", "4500", "SA85"], tail: ["7300", "15"] },
    { head: ["0991", "0002", "4500", "SA09"], tail: ["1447", "7300"] },
    { head: ["1447", "0991", "0002", "4500", "IBAN:", "SA84"], tail: ["7300", "15."] },
  ])("hides a wrapped account even with a typo or label: $head", async ({ head, tail }) => {
    const words = [...line(80, ["حساب", ...head]), ...line(120, [...tail, "لدى", "البنك"])];
    const pseudonymizer = makePseudonymizer();
    const result = redacted(
      await makeImageRedactor({ reader: plantedReader(WIDTH, words), pseudonymizer }).redact(
        await pngOf(paintPage(WIDTH, HEIGHT, words)),
      ),
    );
    expect(tokensIn(result.maskedText)).toHaveLength(1);
    expect(result.maskedText).toContain("لدى البنك");
    const account = [...head]
      .reverse()
      .filter((word) => word !== "IBAN:")
      .concat(tail);
    expect(pseudonymizer.vault.unmask(result.maskedText)).toContain(account.join(" "));
    for (const word of words.filter((word) => /[0-9]/.test(word.text))) {
      expect(result.maskedText.replace(placeholderPattern(), "")).not.toContain(word.text);
      expect(await shows(result.image.bytes, WIDTH, word)).toBe("hidden");
    }
  });

  it("does not extend a complete mistyped IBAN even if the next number makes the checksum pass", async () => {
    const separate = { text: "86", x: 60, y: 180, width: 24, height: 22 };
    const words = [...line(80, ["حساب", "7300", "1447", "0991", "0002", "4500", "SA10"]), separate];
    const pseudonymizer = makePseudonymizer();
    const result = redacted(
      await makeImageRedactor({ reader: plantedReader(WIDTH, words), pseudonymizer }).redact(
        await pngOf(paintPage(WIDTH, HEIGHT, words)),
      ),
    );
    expect(pseudonymizer.vault.unmask(result.maskedText)).toBe(
      "حساب SA10 4500 0002 0991 1447 7300\n86",
    );
    expect(await shows(result.image.bytes, WIDTH, separate)).toBe("shown");
  });

  it("retains separate occurrences of the same number on consecutive lines", async () => {
    const words = [80, 120].flatMap((y) => line(y, ["0551234567"]));
    const pseudonymizer = makePseudonymizer();
    const result = redacted(
      await makeImageRedactor({ reader: plantedReader(WIDTH, words), pseudonymizer }).redact(
        await pngOf(paintPage(WIDTH, HEIGHT, words)),
      ),
    );
    expect(pseudonymizer.vault.unmask(result.maskedText)).toBe("0551234567\n0551234567");
  });

  it("covers a phone number whose plus the reader left behind it", async () => {
    const words = line(80, ["للتواصل", "6543", "987", "55", "966+", "اليوم"]);
    const pseudonymizer = makePseudonymizer();
    const result = redacted(
      await makeImageRedactor({
        reader: plantedReader(WIDTH, words),
        pseudonymizer,
      }).redact(await pngOf(paintPage(WIDTH, HEIGHT, words))),
    );
    expect(pseudonymizer.vault.unmask(result.maskedText)).toBe("للتواصل +966 55 987 6543 اليوم");
    for (const word of words) {
      const part = /[0-9]/.test(word.text);
      expect(await shows(result.image.bytes, WIDTH, word), word.text).toBe(
        part ? "hidden" : "shown",
      );
    }
  });

  it("covers a letter-spaced name whole, however unevenly the reader cut it", async () => {
    const pieces = ["K", "h", "a", "lid", "Al", "-", "O", "t", "a", "i", "b", "i"];
    const words: Array<Planted> = [
      { text: "that", x: 60, y: 80, width: 48, height: 22 },
      ...pieces.map((text, index) => ({
        text,
        x: 130 + index * 34 + (index >= 4 ? 30 : 0),
        y: 80,
        width: 14 + (text.length - 1) * 10,
        height: 22,
      })),
      { text: "works", x: 640, y: 80, width: 60, height: 22 },
    ];
    const result = redacted(
      await makeImageRedactor({
        reader: plantedReader(WIDTH, words),
        pseudonymizer: makePseudonymizer(["Khalid Al-Otaibi", "Khalid"]),
      }).redact(await pngOf(paintPage(WIDTH, HEIGHT, words))),
    );
    for (const word of words) {
      const kept = word.text === "that" || word.text === "works";
      expect(await shows(result.image.bytes, WIDTH, word), word.text).toBe(
        kept ? "shown" : "hidden",
      );
    }
  });

  it("covers the digits of a number written one under another", async () => {
    const digits = [..."1087654321"];
    const words: Array<Planted> = [
      ...digits.map((text, index) => ({ text, x: 80, y: 60 + index * 40, width: 16, height: 24 })),
      { text: "Batch", x: 300, y: 80, width: 70, height: 24 },
    ];
    const result = redacted(
      await makeImageRedactor({
        reader: plantedReader(WIDTH, words),
        pseudonymizer: makePseudonymizer(),
      }).redact(await pngOf(paintPage(WIDTH, HEIGHT, words))),
    );
    for (const word of words) {
      expect(await shows(result.image.bytes, WIDTH, word), word.text).toBe(
        word.text === "Batch" ? "shown" : "hidden",
      );
    }
    expect(result.maskedText).toMatch(/^DOE_ID_\w{5}\nBatch$/);
  });

  it("joins a name hyphenated across two lines", async () => {
    const words = [
      ...line(80, ["Reviewed", "by", "Noura", "Al-Qah-"], 600),
      ...line(120, ["tani", "today"]),
    ];
    const result = redacted(
      await makeImageRedactor({
        reader: plantedReader(WIDTH, words),
        pseudonymizer: makePseudonymizer(["Noura Al-Qahtani"]),
      }).redact(await pngOf(paintPage(WIDTH, HEIGHT, words))),
    );
    for (const word of words) {
      const part = ["Noura", "Al-Qah-", "tani"].includes(word.text);
      expect(await shows(result.image.bytes, WIDTH, word), word.text).toBe(
        part ? "hidden" : "shown",
      );
    }
  });

  it("covers a value the vault already knows, however the picture spaces it", async () => {
    const words = [
      ...line(80, ["Ref", "0551", "234", "567"]),
      ...line(120, ["0551", "234", "567", "and", "Sara", "Nasser", "agreed"]),
    ];
    const pseudonymizer = new Pseudonymizer(new Vault(), {
      detect: (texts) => Promise.resolve(texts.map(() => [])),
    });
    const phone = pseudonymizer.vault.tokenFor("PHONE", "0551234567");
    const person = pseudonymizer.vault.tokenFor("PERSON", "Sara Nasser");
    const result = redacted(
      await makeImageRedactor({ reader: plantedReader(WIDTH, words), pseudonymizer }).redact(
        await pngOf(paintPage(WIDTH, HEIGHT, words)),
      ),
    );
    expect(result.maskedText).toBe(`Ref ${phone}\n${phone} and ${person} agreed`);
  });

  it("does not grow a complete identifier across a column boundary into the date and total", async () => {
    const words = [
      ...line(80, ["ID", "1092524973"]),
      ...line(80, ["١٤٤٦/٠٩/٠٩"], 430),
      ...line(80, ["75", "SAR"], 720),
    ];
    const result = redacted(
      await makeImageRedactor({
        reader: plantedReader(WIDTH, words),
        pseudonymizer: makePseudonymizer(),
      }).redact(await pngOf(paintPage(WIDTH, HEIGHT, words))),
    );
    for (const word of words) {
      expect(await shows(result.image.bytes, WIDTH, word), word.text).toBe(
        word.text === "1092524973" ? "hidden" : "shown",
      );
    }
  });

  it("covers the piece of a number the detector left off, and a sign beside it", async () => {
    const words = line(80, ["Card", "(", "4421", "9000", "1177", "3382", ")", "expires", "soon"]);
    const pseudonymizer = new Pseudonymizer(new Vault(), {
      detect: (texts) =>
        Promise.resolve(
          texts.map((text) => {
            const start = text.indexOf("9000 1177");
            return start === -1 ? [] : [{ start, end: start + 9, kind: "ACCOUNT" as const }];
          }),
        ),
    });
    const result = redacted(
      await makeImageRedactor({ reader: plantedReader(WIDTH, words), pseudonymizer }).redact(
        await pngOf(paintPage(WIDTH, HEIGHT, words)),
      ),
    );
    expect(result.maskedText).toMatch(/^Card DOE_ACCOUNT_\w{5} expires soon$/);
  });
});

describe("what cannot be read is covered", () => {
  it("covers a word the reader is unsure of, without a stand-in", async () => {
    const words = [
      ...line(80, ["Signed", "by"]),
      ...line(80, ["Kha1id"], 200, { confidence: 0.31 }),
      ...line(80, ["yesterday"], 320),
    ];
    const pseudonymizer = makePseudonymizer();
    const result = redacted(
      await makeImageRedactor({ reader: plantedReader(WIDTH, words), pseudonymizer }).redact(
        await pngOf(paintPage(WIDTH, HEIGHT, words)),
      ),
    );
    expect(result.maskedText).toBe(`Signed by ${UNREADABLE_LABEL} yesterday`);
    expect(result.stats.unreadableBoxes).toBe(1);
    expect(pseudonymizer.vault.size).toBe(0);
    expect(result.legend).toContain("could not read reliably");
    expect(await shows(result.image.bytes, WIDTH, words[2] as Planted)).toBe("hidden");
  });

  it("covers print below the height the reader can be trusted at, whatever it says", async () => {
    const small: Array<Planted> = [
      { text: "Falsal", x: 60, y: 80, width: 40, height: 11 },
      { text: "Al-Harbl", x: 106, y: 80, width: 52, height: 11 },
    ];
    const words = [...small, ...line(140, ["Terms", "apply"])];
    const result = redacted(
      await makeImageRedactor({
        reader: plantedReader(WIDTH, words),
        pseudonymizer: makePseudonymizer(),
      }).redact(await pngOf(paintPage(WIDTH, HEIGHT, words))),
    );
    for (const word of small) expect(await shows(result.image.bytes, WIDTH, word)).toBe("hidden");
    expect(result.maskedText).toBe(`${UNREADABLE_LABEL}\nTerms apply`);
  });

  /** The page's text with its boxes, with a detector that finds nothing: only reading decides. */
  const readAs = async (words: ReadonlyArray<Planted>) => {
    const pseudonymizer = new Pseudonymizer(new Vault(), {
      detect: (texts) => Promise.resolve(texts.map(() => [])),
    });
    const result = redacted(
      await makeImageRedactor({ reader: plantedReader(WIDTH, words), pseudonymizer }).redact(
        await pngOf(paintPage(WIDTH, HEIGHT, words)),
      ),
    );
    return { text: result.maskedText, boxes: result.stats.unreadableBoxes, result };
  };
  const word = (text: string, x: number, extra: Partial<Planted> = {}): Planted => ({
    text,
    x,
    y: 80,
    width: Math.max(14, text.length * 12),
    height: 22,
    ...extra,
  });

  it("reads digits lower than the limit on a line of readable print", async () => {
    const words = [
      word("صدر", 60),
      word("القرار", 120),
      word("بتاريخ", 220),
      word("2026/07/10", 320, { height: 12 }),
    ];
    expect(await readAs(words)).toMatchObject({ text: "صدر القرار بتاريخ 2026/07/10", boxes: 0 });
  });

  it("still covers a low word on a line that is fine print but for one tall word", async () => {
    const words = [
      word("Falsal", 60, { width: 40, height: 11 }),
      word("Al-Harbl", 106, { width: 52, height: 11 }),
      word("signing", 164, { width: 46, height: 14 }),
    ];
    const { text, result } = await readAs(words);
    expect(text).toBe(`${UNREADABLE_LABEL} signing`);
    for (const small of words.slice(0, 2)) {
      expect(await shows(result.image.bytes, WIDTH, small)).toBe("hidden");
    }
  });

  it("still covers a word far lower than its line", async () => {
    const words = [word("Terms", 60), word("apply", 140), word("x7", 220, { height: 8 })];
    expect((await readAs(words)).text).toBe(`Terms apply ${UNREADABLE_LABEL}`);
  });

  it("leaves a sign standing alone open, however low or unsure", async () => {
    const words = [
      word("الرسم", 60),
      word("-", 130, { width: 10, height: 3, confidence: 0.3 }),
      word("المادة", 160),
      word("،", 240, { width: 6, height: 5 }),
      word("الثانية", 260),
    ];
    expect(await readAs(words)).toMatchObject({ text: "الرسم - المادة ، الثانية", boxes: 0 });
  });

  it("covers a long unsure stretch the reader gave as signs alone", async () => {
    const words = [word("Signed", 60), word("~~", 160, { width: 180, confidence: 0.2 })];
    expect((await readAs(words)).text).toBe(`Signed ${UNREADABLE_LABEL}`);
  });

  it("reads printed Arabic the reader scores in the middle, with a sign attached or not", async () => {
    const words = [
      word("الرسم-", 60, { confidence: 0.45 }),
      word("الرسم-وبالاطلاع", 150, { confidence: 0.55 }),
      word("بتاريخ", 350, { confidence: 0.583 }),
    ];
    expect(await readAs(words)).toMatchObject({ text: "الرسم- الرسم-وبالاطلاع بتاريخ", boxes: 0 });
  });

  it("covers Arabic the reader is unsure of, handwritten Arabic, and Latin in the middle", async () => {
    const unsure = await readAs([word("السيد", 60), word("العُتَيْبِي", 140, { confidence: 0.15 })]);
    expect(unsure.text).toBe(`السيد ${UNREADABLE_LABEL}`);
    const written = await readAs([
      word("السيد", 60),
      word("العتيبي", 140, { confidence: 0.5, handwritten: true }),
    ]);
    expect(written.text).toBe(`السيد ${UNREADABLE_LABEL}`);
    const latin = await readAs([word("Signed", 60), word("Kha1id", 160, { confidence: 0.31 })]);
    expect(latin.text).toBe(`Signed ${UNREADABLE_LABEL}`);
    // Arabic letters with a digit or a Latin letter among them get no lower limit.
    const mixed = await readAs([word("السيد", 60), word("عقد7", 140, { confidence: 0.5 })]);
    expect(mixed.text).toBe(`السيد ${UNREADABLE_LABEL}`);
  });

  it("reads a whole date or time the reader scores in the middle", async () => {
    for (const date of ["2026/07/10م،", "1446/05/12هـ", "10-07-2026", "١٦:٣٠.", "(09:15:00)"]) {
      const words = [word("بتاريخ", 60), word(date, 160, { confidence: 0.4 })];
      expect(await readAs(words), date).toMatchObject({ text: `بتاريخ ${date}`, boxes: 0 });
    }
  });

  it("reads punctuated Arabic words and era-marked dates on crisp printed lines, while still failing closed on noisy lines", async () => {
    const crisp = [
      word("قبول", 60, { confidence: 0.99 }),
      word("الاعتراض؛", 140, { confidence: 0.14 }),
      word("بتاريخ", 260, { confidence: 0.98 }),
      word("2026/01/01م،", 350, { confidence: 0.11 }),
      word("بمساحة", 500, { confidence: 0.97 }),
      word("5291.9م2،", 590, { confidence: 0.2 }),
    ];
    expect(await readAs(crisp)).toMatchObject({
      text: "قبول الاعتراض؛ بتاريخ 2026/01/01م، بمساحة 5291.9م2،",
      boxes: 0,
    });
    // A noisy line still fails closed even with trailing punctuation.
    const noisy = [
      word("قبول", 60, { confidence: 0.65 }),
      word("الاعتراض؛", 140, { confidence: 0.14 }),
      word("بتاريخ", 260, { confidence: 0.7 }),
      word("اليوم", 350, { confidence: 0.7 }),
    ];
    expect((await readAs(noisy)).text).toBe(`قبول ${UNREADABLE_LABEL} بتاريخ اليوم`);
  });

  it("scales minWordHeight to the reader's resolution when the local raster is downscaled", async () => {
    // 12 px at 150 DPI equals 24 px at 300 DPI (readable); 5 px at 150 DPI equals 10 px at 300 DPI (too small).
    const readable = word("1448-03-09", 60, { width: 80, height: 12, confidence: 0.99 });
    const tiny = word("1234", 60, { y: 150, width: 30, height: 5, confidence: 0.99 });
    const redactor = makeImageRedactor({
      reader: plantedReader(WIDTH, [readable, tiny]),
      pseudonymizer: makePseudonymizer(),
      policy: { verify: false },
    });
    const raster = { width: WIDTH, height: HEIGHT, data: Buffer.alloc(WIDTH * HEIGHT * 3, 255) };
    const page = {
      width: WIDTH,
      height: HEIGHT,
      readerHeight: HEIGHT * 2,
      words: [readable, tiny].map((item, index) => ({
        index,
        text: item.text,
        quad: [
          { x: item.x, y: item.y },
          { x: item.x + item.width, y: item.y },
          { x: item.x + item.width, y: item.y + item.height },
          { x: item.x, y: item.y + item.height },
        ],
        frame: {
          center: { x: item.x + item.width / 2, y: item.y + item.height / 2 },
          along: { x: 1, y: 0 },
          across: { x: 0, y: 1 },
          width: item.width,
          height: item.height,
        },
        confidence: item.confidence ?? 0.99,
        line: index,
        handwritten: false,
      })),
      lines: [[0], [1]],
    };
    const result = redacted(
      await redactor.redactPrepared!(raster, { page, text: "1448-03-09\n1234" }),
    );
    expect(result.maskedText).toBe(`1448-03-09\n${UNREADABLE_LABEL}`);
    expect(result.stats.unreadableBoxes).toBe(1);
  });

  it.each([0, 3])(
    "protects adjacent words with %i extra pixels on the finished box",
    async (wordMargin) => {
      const words = [
        word("Name", 60, { width: 55, height: 18 }),
        word("Khalid", 118, { width: 62, height: 18 }),
        word("signed", 183, { width: 62, height: 18 }),
      ];
      const result = redacted(
        await makeImageRedactor({
          reader: plantedReader(WIDTH, words),
          pseudonymizer: makePseudonymizer(["Khalid"]),
          policy: { verify: false, wordMargin },
        }).redact(await pngOf(paintPage(WIDTH, HEIGHT, words))),
      );
      const region = result.regions.find((item) => item.source === "value");
      expect(region).toBeDefined();
      const xs = (region?.polygon ?? []).map((point) => point.x);
      expect(Math.min(...xs)).toBeGreaterThanOrEqual(115);
      expect(Math.max(...xs)).toBeLessThanOrEqual(183);
      const ys = (region?.polygon ?? []).map((point) => point.y);
      expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(18 + 2 * (0.25 * 18 + 2 + wordMargin));
    },
  );

  it("covers an unsure number that is no date, and a date the reader is far from sure of", async () => {
    const covered: ReadonlyArray<readonly [string, number]> = [
      ["1023456789", 0.45],
      ["0551234567", 0.45],
      ["2026/07/10", 0.3],
      ["2026/13/10", 0.45],
      ["2026/07-10", 0.45],
      ["12/34", 0.45],
      ["055-123-4567", 0.45],
      ["25:99", 0.45],
      ["SA78/07/10", 0.45],
    ];
    for (const [text, confidence] of covered) {
      const words = [word("Ref", 60), word(text, 160, { confidence })];
      // Covered as unread, or as the value the local rules know it for: never left open.
      expect((await readAs(words)).text, text).toMatch(/^Ref (\[UNREADABLE\]|DOE_[A-Z]+_\w{5})$/);
    }
  });

  it("does not spread an unread word onto the numbers and signs beside it", async () => {
    const words = [
      word("Paid", 60),
      word("450", 130),
      word("7O0", 180, { confidence: 0.2 }),
      word("-", 230, { width: 10, height: 3 }),
      word("300", 260),
      word("riyals", 320),
    ];
    expect(await readAs(words)).toMatchObject({
      text: `Paid 450 ${UNREADABLE_LABEL} - 300 riyals`,
      boxes: 1,
    });
  });

  it("covers a row of letter-sized marks the reader returned no word for", async () => {
    const read = line(80, ["Invoice", "for", "services"]);
    const unread: Array<Planted> = Array.from({ length: 9 }, (_, index) => ({
      text: "",
      x: 80 + index * 22,
      y: 300,
      width: 12,
      height: 18,
    }));
    const page = paintPage(WIDTH, HEIGHT, [...read, ...unread]);
    const result = redacted(
      await makeImageRedactor({
        reader: plantedReader(WIDTH, read),
        pseudonymizer: makePseudonymizer(),
        policy: { coverUnreadInk: true },
      }).redact(await pngOf(page)),
    );
    expect(result.stats.unreadInkBoxes).toBe(1);
    for (const mark of unread) expect(await shows(result.image.bytes, WIDTH, mark)).toBe("hidden");
    for (const word of read) expect(await shows(result.image.bytes, WIDTH, word)).toBe("shown");
  });

  it("leaves marks the reader returned no word for open unless asked to cover them", async () => {
    const read = line(80, ["Invoice", "for", "Khalid", "Al-Otaibi"]);
    const unread: Array<Planted> = Array.from({ length: 9 }, (_, index) => ({
      text: "",
      x: 80 + index * 22,
      y: 300,
      width: 12,
      height: 18,
    }));
    const page = paintPage(WIDTH, HEIGHT, [...read, ...unread]);
    const result = redacted(
      await makeImageRedactor({
        reader: plantedReader(WIDTH, read),
        pseudonymizer: makePseudonymizer(["Khalid Al-Otaibi"]),
      }).redact(await pngOf(page)),
    );
    expect(result.stats.unreadInkBoxes).toBe(0);
    expect(result.regions.filter((region) => region.source === "ink")).toEqual([]);
    for (const mark of unread) expect(await shows(result.image.bytes, WIDTH, mark)).toBe("shown");
    // Values in the writing are still covered.
    for (const word of read) {
      const sensitive = ["Khalid", "Al-Otaibi"].includes(word.text);
      expect(await shows(result.image.bytes, WIDTH, word), word.text).toBe(
        sensitive ? "hidden" : "shown",
      );
    }
  });
});

describe("the re-read of what would be sent", () => {
  it("covers what the first reading missed and the re-read found", async () => {
    const words = [
      ...line(80, ["Customer", "record"]),
      // One solid mark: nothing about its shape says writing, so only the re-read can find it.
      { text: "0551234567", x: 60, y: 200, width: 130, height: 22, late: true, solid: true },
    ];
    const reader = plantedReader(WIDTH, words);
    const result = redacted(
      await makeImageRedactor({ reader, pseudonymizer: makePseudonymizer() }).redact(
        await pngOf(paintPage(WIDTH, HEIGHT, words)),
      ),
    );
    expect(result.stats.rounds).toBe(2);
    expect(reader.calls()).toBe(3);
    expect(await shows(result.image.bytes, WIDTH, words[2] as Planted)).toBe("hidden");
    // The picture that was read last is, byte for byte, the picture that is sent.
    expect(reader.seen.at(-1)?.equals(result.image.bytes)).toBe(true);
  });

  it("withholds the image when a value is still legible after the second attempt", async () => {
    const words = line(80, ["Customer", "record"]);
    // A reader that keeps finding a phone number somewhere new in whatever it is shown.
    const reader = plantedReader(WIDTH, words, {
      alter: (_answer, call) =>
        call === 1
          ? undefined
          : layoutAnswer(WIDTH, HEIGHT, [
              ...words,
              { text: "0551234567", x: 60, y: 150 + call * 60, width: 130, height: 22 },
            ]),
    });
    const result = await makeImageRedactor({ reader, pseudonymizer: makePseudonymizer() }).redact(
      await pngOf(paintPage(WIDTH, HEIGHT, words)),
    );
    expect(result).toEqual({
      kind: "withheld",
      reason:
        "After redaction, personal data could still be read in the image, so it was not sent.",
      // The text of the first reading, for the caller to mask and send in the image's place.
      readText: "Customer record",
    });
    expect(reader.calls()).toBe(3);
  });

  it("covers a name the detector finds only on the re-read, without a third reading", async () => {
    const words = line(80, ["Bill", "to", "Sultan", "Mutairi", "mobile", "0551234567"]);
    // A detector that knows the name only once the number beside it is gone from the text.
    const pseudonymizer = new Pseudonymizer(
      new Vault(),
      combineDetectors([
        patternDetector,
        {
          detect: (texts) =>
            Promise.resolve(
              texts.map((text) => {
                const start = text.indexOf("Mutairi");
                return start === -1 || text.includes("0551234567")
                  ? []
                  : [{ start, end: start + 7, kind: "PERSON" as const }];
              }),
            ),
        },
      ]),
    );
    const reader = plantedReader(WIDTH, words);
    const result = redacted(
      await makeImageRedactor({ reader, pseudonymizer }).redact(
        await pngOf(paintPage(WIDTH, HEIGHT, words)),
      ),
    );
    expect(await shows(result.image.bytes, WIDTH, words[3] as Planted)).toBe("hidden");
    expect(await shows(result.image.bytes, WIDTH, words[2] as Planted)).toBe("shown");
    expect(result.maskedText).toMatch(/^Bill to Sultan DOE_PERSON_\w{5} mobile DOE_PHONE_\w{5}$/);
    // What is sent is the picture that was read, with one more box: black cannot reveal anything.
    expect(reader.calls()).toBe(2);
    expect(await shows(reader.seen[1] as Buffer, WIDTH, words[3] as Planted)).toBe("shown");
  });

  it("does not take a word it already judged for news because it reads worse beside a box", async () => {
    const words = line(80, ["Employee", "0551234567", "attended"]);
    const reader = plantedReader(WIDTH, words, {
      alter: (answer, call) => {
        if (call === 1) return undefined;
        for (const read of answer.layout.pages[0]?.words ?? []) {
          if (read.text === "attended") read.confidence = 0.2;
        }
        return answer;
      },
    });
    const result = redacted(
      await makeImageRedactor({ reader, pseudonymizer: makePseudonymizer() }).redact(
        await pngOf(paintPage(WIDTH, HEIGHT, words)),
      ),
    );
    expect(result.stats.rounds).toBe(1);
    expect(await shows(result.image.bytes, WIDTH, words[2] as Planted)).toBe("shown");
  });
});

type Answer = ReturnType<typeof layoutAnswer>;
/** The first page of a reader's answer, and one of its words, loosely typed to be damaged. */
const page = (answer: Answer) => answer.layout.pages[0] as unknown as Record<string, unknown>;
const word = (answer: Answer, index: number) =>
  (page(answer).words as Array<Record<string, unknown>>)[index] as Record<string, unknown>;

describe("an image is withheld, never sent as it came", () => {
  const words = line(80, ["Owner", "0551234567"]);
  const withheld = async (
    reader: Parameters<typeof makeImageRedactor>[0]["reader"],
    pseudonymizer = makePseudonymizer(),
    bytes?: Buffer,
  ) => {
    const result = await makeImageRedactor({ reader, pseudonymizer }).redact(
      bytes ?? (await pngOf(paintPage(WIDTH, HEIGHT, words))),
    );
    expect(result.kind).toBe("withheld");
    return result.kind === "withheld" ? result.reason : "";
  };

  it("when the reading service is down", async () => {
    expect(
      await withheld({
        readLayout: () => Promise.reject(new Error("The reading service answered 502.")),
      }),
    ).toBe("The reading service answered 502.");
  });

  it("when the reading service does not answer in time", async () => {
    expect(
      await withheld({
        readLayout: () =>
          Promise.reject(new DOMException("The operation timed out.", "TimeoutError")),
      }),
    ).toBe("The reading service took too long.");
  });

  it("when the reading service returns text without word positions", async () => {
    expect(
      await withheld({
        readLayout: () =>
          Promise.resolve({ text: "Owner 0551234567", pages: 1, layout: undefined }),
      }),
    ).toBe("The reading service gave no word positions.");
  });

  it.each([
    ["a word without a polygon", (answer: Answer) => delete word(answer, 0).polygon],
    [
      "a polygon that is not eight numbers",
      (answer: Answer) => (word(answer, 0).polygon = [1, 2, 3, 4]),
    ],
    ["a position outside the text", (answer: Answer) => (word(answer, 1).offset = 400)],
    [
      "a word that is not what the text says there",
      (answer: Answer) => (word(answer, 0).text = "Other"),
    ],
    [
      "text that no word accounts for",
      (answer: Answer) => (page(answer).words as Array<unknown>).pop(),
    ],
    ["a picture of another size", (answer: Answer) => (page(answer).width = 640)],
    ["a page measured in inches", (answer: Answer) => (page(answer).unit = "inch")],
    ["two pages", (answer: Answer) => answer.layout.pages.push(page(answer) as never)],
    ["no pages", (answer: Answer) => answer.layout.pages.splice(0)],
  ])("when the reading service returns %s", async (_name, damage) => {
    const reader = plantedReader(WIDTH, words, {
      alter: (answer) => {
        damage(answer);
        return answer;
      },
    });
    await withheld(reader);
    expect(reader.calls()).toBe(1);
  });

  it("when the detection service is down", async () => {
    const pseudonymizer = new Pseudonymizer(new Vault(), {
      detect: () =>
        Promise.reject(new DetectorUnavailableError("The detection service could not be reached.")),
    });
    expect(await withheld(plantedReader(WIDTH, words), pseudonymizer)).toBe(
      "The detection service could not be reached.",
    );
  });

  it.each([
    ["empty", Buffer.alloc(0)],
    ["text that calls itself an image", Buffer.from("Khalid Al-Otaibi 1087654321\n".repeat(20))],
    [
      "an SVG drawing",
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><text>Khalid</text></svg>'),
    ],
    ["a PDF", Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n")],
    ["random bytes", Buffer.from(Array.from({ length: 4000 }, (_, index) => (index * 7919) % 251))],
  ])("when the file is %s, without asking the reader", async (_name, bytes) => {
    const reader = plantedReader(WIDTH, words);
    await withheld(reader, makePseudonymizer(), bytes);
    expect(reader.calls()).toBe(0);
  });

  it("when the file is cut off part way", async () => {
    const whole = await pngOf(paintPage(WIDTH, HEIGHT, words));
    const reader = plantedReader(WIDTH, words);
    expect(await withheld(reader, makePseudonymizer(), whole.subarray(0, whole.length / 2))).toBe(
      "The image is damaged or could not be opened.",
    );
    expect(reader.calls()).toBe(0);
  });

  it("and is tried again the next time, because the cause may have passed", async () => {
    let down = true;
    const inner = plantedReader(WIDTH, words);
    const redactor = makeImageRedactor({
      pseudonymizer: makePseudonymizer(),
      reader: {
        readLayout: (bytes, mediaType) =>
          down ? Promise.reject(new Error("down")) : inner.readLayout(bytes, mediaType),
      },
    });
    const bytes = await pngOf(paintPage(WIDTH, HEIGHT, words));
    expect((await redactor.redact(bytes)).kind).toBe("withheld");
    down = false;
    expect((await redactor.redact(bytes)).kind).toBe("redacted");
  });
});

describe("what is sent", () => {
  it("is flat pixels: no alpha, one frame, no metadata", async () => {
    const words = line(80, ["Owner", "0551234567"]);
    const page = paintPage(WIDTH, HEIGHT, words);
    const source = await sharp(page.data, { raw: { width: WIDTH, height: HEIGHT, channels: 3 } })
      .ensureAlpha(0.5)
      .withExif({ IFD0: { ImageDescription: "PLANTED-SECRET-0551234567", Artist: "Khalid" } })
      .png()
      .toBuffer();
    expect(source.includes("PLANTED-SECRET")).toBe(true);
    const result = redacted(
      await makeImageRedactor({
        reader: plantedReader(WIDTH, words),
        pseudonymizer: makePseudonymizer(),
      }).redact(source),
    );
    const metadata = await sharp(result.image.bytes).metadata();
    expect(metadata).toMatchObject({ format: "png", channels: 3, hasAlpha: false });
    expect(metadata.exif).toBeUndefined();
    expect(metadata.icc).toBeUndefined();
    expect(metadata.xmp).toBeUndefined();
    expect(metadata.pages ?? 1).toBe(1);
    expect(result.image.bytes.includes("PLANTED-SECRET")).toBe(false);
    // Every chunk of the file is one a plain picture needs.
    const chunks: Array<string> = [];
    for (let offset = 8; offset < result.image.bytes.length;) {
      chunks.push(result.image.bytes.toString("latin1", offset + 4, offset + 8));
      offset += 12 + result.image.bytes.readUInt32BE(offset);
    }
    // pHYs is the pixel density the encoder always writes: 72 to the inch, from no file.
    expect([...new Set(chunks)].toSorted()).toEqual(["IDAT", "IEND", "IHDR", "pHYs"]);
  });

  it("keeps a box on its value when a large picture is scaled down twice", async () => {
    const big = 5200;
    const words: Array<Planted> = [
      { text: "Owner", x: 300, y: 600, width: 500, height: 120, solid: true },
      { text: "0551234567", x: 1400, y: 600, width: 1100, height: 120, solid: true },
      { text: "Riyadh", x: 4100, y: 3300, width: 700, height: 120, solid: true },
      { text: "1087654321", x: 2300, y: 3300, width: 1100, height: 120, solid: true },
    ];
    const reader = plantedReader(big, words);
    const result = redacted(
      await makeImageRedactor({ reader, pseudonymizer: makePseudonymizer() }).redact(
        await pngOf(paintPage(big, 3900, words)),
      ),
    );
    // Read at no more than 4000 pixels, sent at no more than 1568 and 1.15 megapixels.
    expect((await sharp(reader.seen[0]).metadata()).width).toBe(4000);
    expect(Math.max(result.width, result.height)).toBeLessThanOrEqual(1568);
    expect(result.width * result.height).toBeLessThanOrEqual(1_150_000);
    for (const word of words) {
      const sensitive = /^\d+$/.test(word.text);
      expect(await shows(result.image.bytes, big, word), word.text).toBe(
        sensitive ? "hidden" : "shown",
      );
    }
  });

  it("sets a picture smaller than the reader accepts on a white canvas", async () => {
    const words: Array<Planted> = [{ text: "0551234567", x: 2, y: 4, width: 36, height: 16 }];
    // The reader sees the 50-pixel canvas, so it measures the word against that width.
    const reader = plantedReader(50, words);
    const result = redacted(
      await makeImageRedactor({ reader, pseudonymizer: makePseudonymizer() }).redact(
        await pngOf(paintPage(40, 28, words)),
      ),
    );
    expect([result.width, result.height]).toEqual([50, 50]);
    expect((await sharp(reader.seen[0]).metadata()).width).toBe(50);
    // Covered as the phone number it is, not as unread marks.
    expect(result.stats).toMatchObject({ valueBoxes: 1, unreadInkBoxes: 0 });
    expect(result.maskedText).toMatch(/^DOE_PHONE_\w{5}$/);
    expect(await shows(result.image.bytes, 50, words[0] as Planted)).toBe("hidden");
  });

  it("sends only the first frame of a picture with several, and says so", async () => {
    const first = line(80, ["Owner", "0551234567"]);
    const second = line(80, ["Guarantor", "1087654321"]);
    const frames = await Promise.all(
      [first, second].map((words) => pngOf(paintPage(WIDTH, HEIGHT, words))),
    );
    const gif = await sharp(frames, { join: { animated: true } })
      .gif()
      .toBuffer();
    expect((await sharp(gif).metadata()).pages).toBe(2);
    const reader = plantedReader(WIDTH, first);
    const result = redacted(
      await makeImageRedactor({ reader, pseudonymizer: makePseudonymizer() }).redact(gif),
    );
    expect(result.legend).toContain("Only the first of 2 frames or pages was sent.");
    expect((await sharp(result.image.bytes).metadata()).pages ?? 1).toBe(1);
  });

  it("does not share in-flight redactions of identical pages with different document evidence", async () => {
    const words = line(80, ["Yesterday", "Sara", "Nasser", "replied"]);
    const bytes = await pngOf(paintPage(WIDTH, HEIGHT, words));
    const redactor = makeImageRedactor({
      reader: plantedReader(WIDTH, words),
      pseudonymizer: makePseudonymizer(),
    });
    const [plain, protectedCopy] = await Promise.all([
      redactor.redact(bytes, [], "redact"),
      redactor.redact(bytes, [], "redact", [{ kind: "PERSON", surface: "Sara Nasser" }]),
    ]);
    expect(redacted(plain).maskedText).toContain("Sara Nasser");
    expect(redacted(protectedCopy).maskedText).not.toContain("Nasser");
    expect(await shows(redacted(protectedCopy).image.bytes, WIDTH, words[1] as Planted)).toBe(
      "hidden",
    );
  });

  it("does not test the digits in tool images against sealed records", async () => {
    const words = line(80, ["Meter", "ZX", "6875", "4126", "today"]);
    const vault = new Vault();
    vault.sealedTokenFor("ID", "ZX68754126", true);
    const result = redacted(
      await makeImageRedactor({
        reader: plantedReader(WIDTH, words),
        pseudonymizer: new Pseudonymizer(vault, { detect: async (texts) => texts.map(() => []) }),
      }).redact(await pngOf(paintPage(WIDTH, HEIGHT, words))),
    );
    expect(result.maskedText).toBe("Meter ZX 6875 4126 today");
    expect(result.regions).toHaveLength(0);
  });

  it("is the same bytes on every turn, read once, until the vault learns a value in it", async () => {
    const words = line(80, ["Owner", "0551234567", "met", "Sara", "Nasser"]);
    const pseudonymizer = makePseudonymizer();
    const reader = plantedReader(WIDTH, words);
    const redactor = makeImageRedactor({ reader, pseudonymizer });
    const bytes = await pngOf(paintPage(WIDTH, HEIGHT, words));
    const first = redacted(await redactor.redact(bytes));
    const again = redacted(await redactor.redact(bytes));
    expect(again.image.bytes.equals(first.image.bytes)).toBe(true);
    expect(reader.calls()).toBe(2);

    // A later message names someone who is also in the picture.
    pseudonymizer.vault.tokenFor("PERSON", "Sara Nasser");
    const after = redacted(await redactor.redact(bytes));
    expect(after.image.bytes.equals(first.image.bytes)).toBe(false);
    expect(await shows(after.image.bytes, WIDTH, words[3] as Planted)).toBe("hidden");
    expect(after.maskedText).not.toContain("Sara");
  });
});

describe("labels", () => {
  it("numbers a box too small for its stand-in and says in words what the number stands for", async () => {
    const words = line(80, ["Call", "0551234567", "or", "0509876543"]).map((word) =>
      /^\d/.test(word.text) ? { ...word, width: 60 } : word,
    );
    const pseudonymizer = makePseudonymizer();
    const result = redacted(
      await makeImageRedactor({ reader: plantedReader(WIDTH, words), pseudonymizer }).redact(
        await pngOf(paintPage(WIDTH, HEIGHT, words)),
      ),
    );
    const [first, second] = pseudonymizer.vault.entries().map((entry) => entry.token);
    expect(result.legend).toContain(`Numbered boxes: 1 = ${first}; 2 = ${second}.`);
  });

  it("lists the stand-in of a box too small even for a number", async () => {
    const words: Array<Planted> = [
      { text: "0551234567", x: 60, y: 80, width: 5, height: 14 },
      ...line(80, ["is", "the", "number"], 100),
    ];
    const pseudonymizer = makePseudonymizer();
    const result = redacted(
      await makeImageRedactor({
        reader: plantedReader(WIDTH, words),
        pseudonymizer,
        policy: { maxGrowth: 0, padAlong: 0, padAlongPixels: 0, padAcross: 0, padAcrossPixels: 0 },
      }).redact(await pngOf(paintPage(WIDTH, HEIGHT, words))),
    );
    expect(result.legend).toContain(
      `Boxes too small to label hide: ${pseudonymizer.vault.entries()[0]?.token}.`,
    );
    expect(result.legend).not.toContain("Numbered boxes");
  });

  it("gives every stand-in written on a box as text too, for a reader that misreads a letter", async () => {
    const words = line(80, ["Owner", "0551234567"]).map((entry) =>
      /^\d/.test(entry.text) ? { ...entry, width: 260, height: 30 } : entry,
    );
    const pseudonymizer = makePseudonymizer();
    const result = redacted(
      await makeImageRedactor({ reader: plantedReader(WIDTH, words), pseudonymizer }).redact(
        await pngOf(paintPage(WIDTH, HEIGHT, words)),
      ),
    );
    expect(result.legend).toContain(
      `Stand-ins written on boxes: ${pseudonymizer.vault.entries()[0]?.token}.`,
    );
    expect(result.legend).not.toContain("Numbered boxes");
  });

  it("writes nothing on a picture that needs no box", async () => {
    const words = line(80, ["Quarterly", "report", "attached"]);
    const result = redacted(
      await makeImageRedactor({
        reader: plantedReader(WIDTH, words),
        pseudonymizer: makePseudonymizer(),
      }).redact(await pngOf(paintPage(WIDTH, HEIGHT, words))),
    );
    expect(result.legend).toBe("");
    expect(result.stats.coveredShare).toBe(0);
  });
});

describe("redacting instead of masking", () => {
  it("covers the same words, says [REDACTED], and writes nothing to the vault", async () => {
    const words = [
      ...line(80, ["Contract", "of", "Khalid", "Al-Otaibi", "ends", "in", "March"]),
      ...line(140, ["Call", "0551234567", "after", "noon"]),
    ];
    const pseudonymizer = makePseudonymizer(["Khalid Al-Otaibi"]);
    const result = redacted(
      await makeImageRedactor({ reader: plantedReader(WIDTH, words), pseudonymizer }).redact(
        await pngOf(paintPage(WIDTH, HEIGHT, words)),
        [],
        "redact",
      ),
    );
    for (const word of words) {
      const sensitive = ["Khalid", "Al-Otaibi", "0551234567"].includes(word.text);
      expect(await shows(result.image.bytes, WIDTH, word), word.text).toBe(
        sensitive ? "hidden" : "shown",
      );
    }
    expect(result.maskedText).toBe(
      "Contract of [REDACTED] ends in March\nCall [REDACTED] after noon",
    );
    expect(result.maskedText.match(placeholderPattern())).toBeNull();
    expect(result.legend).toContain("[REDACTED]");
    expect(result.legend.match(placeholderPattern())).toBeNull();
    expect(result.stats).toMatchObject({ valueBoxes: 2, tokens: 0 });
    expect(pseudonymizer.vault.entries()).toEqual([]);
    expect(pseudonymizer.vault.spellingCount).toBe(0);
    // Each box still says what it hides, for this computer alone.
    expect(
      result.regions.map((region) => [region.source, region.kind, region.surface, region.token]),
    ).toEqual([
      ["value", "PERSON", "Khalid Al-Otaibi", undefined],
      ["value", "PHONE", "0551234567", undefined],
    ]);
  });

  it("keeps a masked and a redacted copy of one picture apart", async () => {
    const words = line(80, ["Khalid", "Al-Otaibi", "signed"]);
    const pseudonymizer = makePseudonymizer(["Khalid Al-Otaibi"]);
    const redactor = makeImageRedactor({ reader: plantedReader(WIDTH, words), pseudonymizer });
    const bytes = await pngOf(paintPage(WIDTH, HEIGHT, words));
    const gone = redacted(await redactor.redact(bytes, [], "redact"));
    expect(pseudonymizer.vault.entries()).toEqual([]);
    const masked = redacted(await redactor.redact(bytes));
    expect(masked.maskedText).toMatch(/^DOE_PERSON_\w{5} signed$/);
    expect(gone.maskedText).toBe("[REDACTED] signed");
  });
});

describe("QR codes and barcodes", () => {
  const VERIFY = "https://alah.li/7Xk2PqR";
  const at = { x: 620, y: 260 };

  const pageWith = async (payload: string, words: ReadonlyArray<Planted>) => {
    const page = paintPage(WIDTH, HEIGHT, words);
    const code = await codePixels(payload);
    stampOn(page, code, at.x, at.y);
    // The symbol itself, inside the quiet zone the stamp carries around it.
    const symbol = { x: at.x + 20, y: at.y + 20, width: code.width - 40, height: code.height - 40 };
    return { bytes: await pngOf(page), symbol };
  };

  it("covers a code that opens the document, with the stand-in of what it held", async () => {
    const words = line(80, ["Scan", "the", "code", "below"]);
    const { bytes, symbol } = await pageWith(VERIFY, words);
    const pseudonymizer = makePseudonymizer();
    const result = redacted(
      await makeImageRedactor({ reader: plantedReader(WIDTH, words), pseudonymizer }).redact(bytes),
    );
    expect(await darkShare(result.image.bytes, symbol)).toBeGreaterThan(0.85);
    for (const word of words) expect(await shows(result.image.bytes, WIDTH, word)).toBe("shown");
    expect(result.stats).toMatchObject({ codeBoxes: 1, unreadInkBoxes: 0 });
    expect(result.legend).toContain("QR code");
    const [entry] = pseudonymizer.vault.entries();
    expect(entry).toMatchObject({ kind: "URL", value: VERIFY });
    expect(result.regions).toEqual([
      expect.objectContaining({
        source: "code",
        kind: "URL",
        covered: true,
        token: entry?.token,
        surface: VERIFY,
        code: expect.objectContaining({
          format: "QRCode",
          inspection: expect.objectContaining({ findings: ["verification-link"] }),
        }),
      }),
    ]);
    // What the code held is never said beside the picture.
    expect(result.legend).not.toContain("7Xk2PqR");
  });

  it("redacts a code to a plain box that holds nothing, and keeps no trace of its payload", async () => {
    const { bytes, symbol } = await pageWith(VERIFY, []);
    const pseudonymizer = makePseudonymizer();
    const result = redacted(
      await makeImageRedactor({ reader: plantedReader(WIDTH, []), pseudonymizer }).redact(
        bytes,
        [],
        "redact",
      ),
    );
    expect(await darkShare(result.image.bytes, symbol)).toBeGreaterThan(0.85);
    expect(pseudonymizer.vault.entries()).toEqual([]);
  });

  it("leaves a code that names nobody open, reports it, and covers it when every code is to be", async () => {
    const { bytes, symbol } = await pageWith("https://www.example.com/", []);
    const pseudonymizer = makePseudonymizer();
    const open = redacted(
      await makeImageRedactor({ reader: plantedReader(WIDTH, []), pseudonymizer }).redact(bytes),
    );
    // Still a code: half dark, half light, and not taken for marks nobody could read.
    expect(await darkShare(open.image.bytes, symbol)).toBeLessThan(0.7);
    expect(open.stats).toMatchObject({ codeBoxes: 0, unreadInkBoxes: 0 });
    expect(open.regions).toEqual([
      expect.objectContaining({
        source: "code",
        covered: false,
        surface: "https://www.example.com/",
      }),
    ]);
    expect(pseudonymizer.vault.entries()).toEqual([]);

    const all = redacted(
      await makeImageRedactor({
        reader: plantedReader(WIDTH, []),
        pseudonymizer,
        policy: { codes: "all" },
      }).redact(bytes),
    );
    expect(await darkShare(all.image.bytes, symbol)).toBeGreaterThan(0.85);
  });

  it("redacts a number found once where the page prints it again in groups", async () => {
    const NUMBER = "DCL44710098223";
    const grouped = line(200, ["DCL", "4471", "0098", "223"]);
    const words = [
      ...line(80, ["Tracking", NUMBER]),
      ...line(140, ["Declared", "value", "4471", "SAR"]),
      ...grouped,
    ];
    const pseudonymizer = new Pseudonymizer(
      new Vault(),
      combineDetectors([patternDetector, listDetector([NUMBER], "ID")]),
    );
    const result = redacted(
      await makeImageRedactor({ reader: plantedReader(WIDTH, words), pseudonymizer }).redact(
        await pngOf(paintPage(WIDTH, HEIGHT, words)),
        [],
        "redact",
      ),
    );
    for (const word of words) {
      const sensitive = word.text === NUMBER || grouped.includes(word);
      expect(await shows(result.image.bytes, WIDTH, word), word.text).toBe(
        sensitive ? "hidden" : "shown",
      );
    }
    expect(pseudonymizer.vault.entries()).toEqual([]);
  });

  it.each(["mask", "redact"] as const)(
    "covers the number a barcode holds where it is printed in groups under the bars (%s)",
    async (mode) => {
      // A shipping label: the tracking number in the bars, the same number in digits beneath
      // them, and an amount that shares four of its digits.
      const TRACKING = "DCL44710098223";
      const printed = line(420, ["DCL", "4471", "0098", "223"]);
      const rest = [
        ...line(80, ["Ship", "to", "Riyadh"]),
        ...line(140, ["Declared", "value", "4471", "SAR"]),
      ];
      const words = [...rest, ...printed];
      const page = paintPage(WIDTH, HEIGHT, words);
      const bars = await codePixels(TRACKING, "Code128", 2);
      stampOn(page, bars, 60, 220);
      // The detection service knows a tracking number when it is written whole, as the bars hold it.
      const pseudonymizer = new Pseudonymizer(
        new Vault(),
        combineDetectors([patternDetector, listDetector([TRACKING], "ID")]),
      );
      const result = redacted(
        await makeImageRedactor({ reader: plantedReader(WIDTH, words), pseudonymizer }).redact(
          await pngOf(page),
          [],
          mode,
        ),
      );
      expect(result.stats).toMatchObject({ codeBoxes: 1 });
      for (const word of printed) {
        expect(await shows(result.image.bytes, WIDTH, word), word.text).toBe("hidden");
      }
      for (const word of rest) {
        expect(await shows(result.image.bytes, WIDTH, word), word.text).toBe("shown");
      }
      // One value, one stand-in: the printed number is the number in the bars.
      expect(pseudonymizer.vault.entries()).toEqual(
        mode === "mask" ? [expect.objectContaining({ kind: "ID", value: TRACKING })] : [],
      );
      expect(result.maskedText).not.toContain("0098");
      expect(result.maskedText).toContain("Declared value 4471 SAR");
    },
  );
});

describe("a form's rows", () => {
  it("covers the value beside a label the reader gave as a line of its own", async () => {
    // Three cells of one row, far apart: label, value, the label again in Arabic.
    const words: Array<Planted> = [
      ...line(80, ["Full", "Name"], 60),
      ...line(80, ["esrablishment", "alwaha"], 380),
      ...line(80, ["اسم", "الشخص"], 800),
      ...line(160, ["Bank", "Name"], 60),
      ...line(160, ["Example", "Bank"], 380),
    ];
    // Each cell comes back as its own line, as a reader gives a table.
    const cells = [
      words.slice(0, 2),
      words.slice(2, 4),
      words.slice(4, 6),
      words.slice(6, 8),
      words.slice(8),
    ];
    const reader = plantedReader(WIDTH, words, {
      alter: (answer) => {
        const page = answer.layout.pages[0];
        if (page === undefined) return answer;
        const lines = cells.flatMap((cell) => {
          const members = page.words.filter((word) =>
            cell.some((planted) => planted.text === word.text),
          );
          const first = members[0];
          const last = members.at(-1);
          if (first === undefined || last === undefined) return [];
          return [
            {
              polygon: first.polygon,
              offset: first.offset as number,
              length: (last.offset as number) + (last.length as number) - (first.offset as number),
            },
          ];
        });
        return { ...answer, layout: { ...answer.layout, pages: [{ ...page, lines }] } };
      },
    });
    const pseudonymizer = makePseudonymizer();
    const result = redacted(
      await makeImageRedactor({ reader, pseudonymizer }).redact(
        await pngOf(paintPage(WIDTH, HEIGHT, words)),
      ),
    );
    for (const word of words) {
      const sensitive = ["esrablishment", "alwaha"].includes(word.text);
      expect(await shows(result.image.bytes, WIDTH, word), word.text).toBe(
        sensitive ? "hidden" : "shown",
      );
    }
    expect(pseudonymizer.vault.entries().map((entry) => [entry.kind, entry.value])).toEqual([
      ["PERSON", "esrablishment alwaha"],
    ]);
  });
});
