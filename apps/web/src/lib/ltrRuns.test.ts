import { describe, expect, it } from "vite-plus/test";

import { cutAtLtrRuns, groupByLtrRun, ltrRunsIn } from "./ltrRuns";

const valuesIn = (text: string, rightToLeft = false) =>
  ltrRunsIn(text, rightToLeft).map((run) => text.slice(run.start, run.end));

describe("ltrRunsIn", () => {
  it("finds the values right-to-left text would reorder", () => {
    expect(valuesIn("للتواصل: +966 55 010 0142، أو huda@example.sa.")).toEqual([
      "+966 55 010 0142",
      "huda@example.sa",
    ]);
    expect(valuesIn("الآيبان SA03 8000 0000 6080 1016 7519 باسم الشركة")).toEqual([
      "SA03 8000 0000 6080 1016 7519",
    ]);
    expect(valuesIn("رقم الهوية 1-0234-5678 بتاريخ 2026-11-28 فاتورة INV-2026/014")).toEqual([
      "1-0234-5678",
      "2026-11-28",
      "INV-2026/014",
    ]);
    expect(valuesIn("هاتف ٠٥٥ ٠١٠ ٠١٤٢")).toEqual(["٠٥٥ ٠١٠ ٠١٤٢"]);
  });

  it("leaves alone what already reads in order", () => {
    expect(valuesIn("المواد 3 4 5 من عام 2026 بمبلغ 1,500.00 عبر Microsoft Word")).toEqual([]);
    expect(valuesIn("Call +966 55 010 0142 today")).toEqual([]);
  });

  it("finds a number alone in a paragraph that runs right to left", () => {
    expect(valuesIn("+966 55 010 0142", true)).toEqual(["+966 55 010 0142"]);
  });
});

describe("cutAtLtrRuns", () => {
  it("keeps the cuts of one value together across the pieces that hold it", () => {
    const text = "هاتف +966 55 010 0142 هنا";
    const runs = ltrRunsIn(text);
    // Two stretches that meet inside the number, as two runs of a Word file do.
    const pieces = [
      { start: 0, end: 12, style: 1 },
      { start: 12, end: text.length, style: 2 },
    ];
    const groups = groupByLtrRun(cutAtLtrRuns(pieces, runs));
    expect(
      groups.map((group) => ({
        value: group.run !== null,
        texts: group.cuts.map((cut) => text.slice(cut.piece.start, cut.piece.end)),
        styles: group.cuts.map((cut) => cut.piece.style),
      })),
    ).toEqual([
      { value: false, texts: ["هاتف "], styles: [1] },
      { value: true, texts: ["+966 55", " 010 0142"], styles: [1, 2] },
      { value: false, texts: [" هنا"], styles: [2] },
    ]);
  });
});
