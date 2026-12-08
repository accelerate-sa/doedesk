import { describe, expect, it } from "vite-plus/test";
import {
  currentPdfPage,
  pdfFindIncludes,
  pdfFindMatchRuns,
  pdfPageDistance,
  pdfPageOffsets,
  pdfPageScrollTop,
  samePdfScrollFrame,
  visiblePdfPages,
} from "./pdfLayout";

describe("mixed-height page layout", () => {
  // A short banner page, a letter page, then a page half as tall as it is wide.
  const ratios = [140 / 612, 792 / 612, 306 / 612];
  const width = 612;
  const offsets = pdfPageOffsets(ratios, width);

  it("stacks pages with a gap before, between, and after them", () => {
    expect(offsets).toEqual([16, 172, 980, 1302]);
  });

  it("jumps to each page so that page becomes current", () => {
    for (const index of [0, 1, 2])
      expect(currentPdfPage(offsets, 3, pdfPageScrollTop(offsets, index))).toBe(index);
    expect(pdfPageScrollTop(offsets, 7)).toBe(0);
  });

  it("mounts pages within a viewport above and two below", () => {
    const indexes = (scrollTop: number, height: number) =>
      visiblePdfPages(ratios, offsets, scrollTop, height).map((page) => page.index);
    expect(indexes(0, 100)).toEqual([0, 1]);
    expect(indexes(1100, 100)).toEqual([2]);
    expect(indexes(1100, 900)).toEqual([1, 2]);
    // Page 2 starts 180px (1.8 viewports) below the visible bottom of 800.
    expect(indexes(700, 100)).toEqual([1, 2]);
    expect(visiblePdfPages(ratios, offsets, 0, 100)[0]).toEqual({ index: 0, ratio: ratios[0] });
  });

  it("tells a scroll that changes the pages on screen from one that only moves them", () => {
    const same = (from: number, to: number) => samePdfScrollFrame(ratios, offsets, 100, from, to);
    expect(same(0, 50)).toBe(true);
    expect(same(200, 250)).toBe(true);
    // Page 2 becomes the current page.
    expect(same(0, 155)).toBe(false);
    // Still on page 2, but page 1 leaves the mounted window and page 3 enters it.
    expect(same(200, 700)).toBe(false);
  });

  it("measures how far a page is from the screen, and zero while any of it shows", () => {
    const distance = (index: number, scrollTop: number) =>
      pdfPageDistance(offsets, index, scrollTop, 100);
    expect(distance(1, 0)).toBe(72);
    expect(distance(1, 100)).toBe(0);
    expect(distance(2, 0)).toBe(880);
    // Page 1 ends at 156, above a viewport that starts at 300.
    expect(distance(0, 300)).toBe(144);
  });
});

describe("pdfFindMatchRuns", () => {
  it("highlights every run a match spans when a word is split across spans", () => {
    expect(pdfFindMatchRuns(["Quarter", "ly outlook", " for Q3"], "quarterly OUTLOOK")).toEqual([
      true,
      true,
      false,
    ]);
  });

  it("finds the same pages the highlights do", () => {
    const page = "Q3 quarterly\noutlook ahead, the quar-\nterly report";
    expect(pdfFindIncludes(page, "Quarterly  OUTLOOK")).toBe(true);
    expect(pdfFindIncludes(page, "quarterly report")).toBe(true);
    expect(pdfFindIncludes(page, "bud-get")).toBe(false);
    expect(pdfFindIncludes(page, " ")).toBe(false);

    expect(pdfFindIncludes("ΟΣ", "οσ")).toBe(true);
    expect(pdfFindMatchRuns(["Ο", "Σ"], "ΟΣ")).toEqual([true, true]);
  });
});
