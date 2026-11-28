import type { DeidentifyOfficeOutline } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { colorOf, fillCss, fontFamilyOf, placeOfText, textStyleCss, ticksFor } from "./officeStyle";

describe("a file's fonts and colours on a page", () => {
  it("names the file's font, then one of its class that this computer has", () => {
    expect(fontFamilyOf("Cambria")).toBe('"Cambria", Georgia, "Times New Roman", serif');
    expect(fontFamilyOf("Calibri")).toMatch(/^"Calibri", system-ui.*sans-serif$/u);
    expect(fontFamilyOf("Courier New")).toBe('"Courier New", ui-monospace, monospace');
    expect(fontFamilyOf("Traditional Arabic")).toMatch(/serif$/u);
    expect(fontFamilyOf("Lucida Sans")).toMatch(/sans-serif$/u);
    expect(fontFamilyOf(undefined)).toBeUndefined();
  });

  it("puts nothing of a file into a style but a font's name and a colour", () => {
    // A name cannot close its quotes and start a declaration of its own.
    expect(fontFamilyOf('Arial"; background: url(https://example.com/x)')).toBe(
      '"Arial background: url(https://example.com/x)", system-ui, "Helvetica Neue", Arial, sans-serif',
    );
    expect(colorOf("#1f3864")).toBe("#1f3864");
    expect(colorOf("#1f386480")).toBe("#1f386480");
    expect(colorOf("url(https://example.com/x)")).toBeUndefined();
    expect(colorOf("red")).toBeUndefined();
    expect(textStyleCss({ color: "expression(1)", size: 12 })).toMatchObject({
      color: undefined,
      fontSize: "calc(var(--u) * 12)",
    });
    expect(fillCss({ type: "solid", color: "url(x)" })).toEqual({ backgroundColor: undefined });
    expect(
      fillCss({
        type: "gradient",
        angle: 45,
        stops: [
          { at: 0, color: "#1f3864" },
          { at: 1, color: "#2f6f9f" },
        ],
      }),
    ).toEqual({ backgroundImage: "linear-gradient(135deg, #1f3864 0%, #2f6f9f 100%)" });
    // A picture fill shows only a picture this app fetched itself.
    expect(fillCss({ type: "picture", media: "ppt/media/a.png" })).toEqual({
      backgroundColor: "#e5e5e5",
    });
  });
});

describe("where an item is shown", () => {
  const pages: DeidentifyOfficeOutline = {
    type: "pages",
    loose: [],
    pages: [
      {
        width: 595,
        height: 842,
        places: [
          { part: "word/document.xml", start: 0, end: 900 },
          { part: "word/header1.xml", start: 0, end: 40 },
        ],
      },
      {
        width: 595,
        height: 842,
        places: [
          { part: "word/document.xml", start: 900, end: 1500 },
          { part: "word/header1.xml", start: 0, end: 40 },
          { part: "word/footnotes.xml", start: 0, end: 80 },
        ],
      },
    ],
  };

  it("finds the page that shows a stretch of a part's text", () => {
    expect(placeOfText(pages, "word/document.xml", 899)).toBe(0);
    expect(placeOfText(pages, "word/document.xml", 900)).toBe(1);
    // A header is on every page: the first one that shows it is the one brought up.
    expect(placeOfText(pages, "word/header1.xml", 5)).toBe(0);
    expect(placeOfText(pages, "word/footnotes.xml", 10)).toBe(1);
    expect(placeOfText(pages, "word/footer9.xml", 0)).toBeUndefined();
  });

  it("finds the slide a part belongs to, the slide itself or its notes", () => {
    const slides: DeidentifyOfficeOutline = {
      type: "slides",
      width: 960,
      height: 540,
      loose: [],
      slides: [
        { part: "ppt/slides/slide7.xml", notes: null },
        { part: "ppt/slides/slide2.xml", notes: "ppt/notesSlides/notesSlide1.xml" },
      ],
    };
    expect(placeOfText(slides, "ppt/slides/slide2.xml", 0)).toBe(1);
    expect(placeOfText(slides, "ppt/notesSlides/notesSlide1.xml", 12)).toBe(1);
    expect(placeOfText(slides, "ppt/notesSlides/notesSlide9.xml", 0)).toBeUndefined();
  });
});

describe("where a chart's axis is ruled", () => {
  it.each([
    [0, 41.2, [0, 10, 20, 30, 40, 50]],
    [0, 45000, [0, 10000, 20000, 30000, 40000, 50000]],
    [-12, 30, [-20, -10, 0, 10, 20, 30]],
    [3, 7, [0, 2, 4, 6, 8]],
    [0, 0, [0, 0.2, 0.4, 0.6, 0.8, 1]],
    [0, 100, [0, 20, 40, 60, 80, 100]],
  ])("from %s to %s", (low, high, ticks) => {
    expect(ticksFor(low, high)).toEqual(ticks);
  });
});
