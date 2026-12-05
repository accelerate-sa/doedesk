import type { DeidentifyItem, DeidentifyLayer } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  applyChangeLocally,
  type Box,
  boxBetween,
  boxOfPolygon,
  columnLetter,
  columnTargetOf,
  groupItems,
  hideEverywhere,
  isLocalItem,
  manualMarksOn,
  markAt,
  matchesFilter,
  moveBox,
  otherFormsOf,
  placesOf,
  polygonOfBox,
  resizeBox,
  segmentsOf,
  sheetMarksOf,
  sortBoxesForStacking,
  spansIn,
  stretchesAt,
  valueGroups,
  widenToValues,
} from "./deidentifyModel";

const item = (
  id: string,
  target: DeidentifyItem["target"],
  over: Partial<DeidentifyItem> = {},
): DeidentifyItem => ({
  id,
  source: "auto",
  action: "mask",
  kind: "IBAN",
  label: "IBAN",
  target,
  ...over,
});

const layerOf = (items: ReadonlyArray<DeidentifyItem>): DeidentifyLayer => ({
  family: "text",
  defaultMode: "mask",
  reviewState: "unreviewed",
  items,
  unchecked: false,
  fileRevision: "f",
  revision: "r",
});

describe("boxes", () => {
  it("keeps a box on the page however it is drawn, moved or resized", () => {
    const box = boxBetween({ x: 0.6, y: 0.5 }, { x: -0.2, y: 0.1 });
    expect(box).toEqual({ x: 0, y: 0.1, width: 0.6, height: 0.4 });
    expect(boxOfPolygon(polygonOfBox(box))).toEqual(box);
    expect(moveBox(box, 0.9, -0.9)).toMatchObject({ x: 0.4, y: 0 });
    // The opposite corner stays put, also when the dragged one crosses it.
    expect(resizeBox(box, "nw", { x: 0.8, y: 0.3 })).toEqual({
      x: 0.6,
      y: 0.3,
      width: expect.closeTo(0.2),
      height: expect.closeTo(0.2),
    });
  });

  it("draws a box inside another above it, whichever came first", () => {
    const inner = { id: "inner", box: { x: 0.3, y: 0.3, width: 0.1, height: 0.05 } };
    const outer = { id: "outer", box: { x: 0.1, y: 0.1, width: 0.6, height: 0.5 } };
    const middle = { id: "middle", box: { x: 0.2, y: 0.2, width: 0.3, height: 0.2 } };
    const order = (entries: ReadonlyArray<{ id: string; box: Box }>) =>
      sortBoxesForStacking(entries).map((entry) => entry.id);
    expect(order([inner, middle, outer])).toEqual(["outer", "middle", "inner"]);
    expect(order([outer, inner, middle])).toEqual(["outer", "middle", "inner"]);
    // Boxes of one size keep the order they came in.
    const twin = { id: "twin", box: { ...inner.box, x: 0.5 } };
    expect(order([inner, twin])).toEqual(["inner", "twin"]);
    expect(order([twin, inner])).toEqual(["twin", "inner"]);
  });
});

describe("marked text", () => {
  it("lets a person's own mark stand before a found one it overlaps", () => {
    const found = item("found", { type: "text", start: 2, end: 10 });
    const own = item("own", { type: "text", start: 8, end: 12 }, { source: "manual" });
    const after = item("after", { type: "text", start: 14, end: 16 });
    const outside = item("outside", { type: "text", start: 18, end: 40 });
    const spans = spansIn([found, own, after, outside], 20, (entry) =>
      entry.target.type === "text" ? entry.target : undefined,
    );
    expect(spans.map((span) => span.item.id)).toEqual(["own", "after"]);
    expect(segmentsOf(20, spans).map((segment) => [segment.start, segment.end])).toEqual([
      [0, 8],
      [8, 12],
      [12, 14],
      [14, 16],
      [16, 20],
    ]);
  });
});

describe("values", () => {
  const at = (start: number, end: number): DeidentifyItem["target"] => ({
    type: "text",
    start,
    end,
  });
  // Made-up names: one written twice, one place name written once.
  const items = [
    item("a", at(0, 12), { kind: "PERSON", preview: "Sami Alharbi", value: "sami alharbi" }),
    item("b", at(20, 26), { kind: "LOCATION", preview: "Riyadh", value: "riyadh" }),
    item("c", at(30, 42), { kind: "PERSON", preview: "SAMI ALHARBI", value: "sami alharbi" }),
    item("box", { type: "region", page: 0, polygon: [] }),
  ];

  it("groups the mentions of one value, and says where they are not treated alike", () => {
    const groups = valueGroups(items);
    expect(groups.map((group) => [group.items.map((each) => each.id), group.action])).toEqual([
      [["a", "c"], "mask"],
      [["b"], "mask"],
      [["box"], "mask"],
    ]);
    const mixed = valueGroups(
      items.map((each) => (each.id === "c" ? { ...each, action: "keep" } : each)),
    );
    expect(mixed[0]?.action).toBeNull();
    const listed = valueGroups(
      items.map((each) => (each.id === "b" ? { ...each, action: "keep", rule: "keep" } : each)),
    );
    expect(listed.map((group) => group.rule)).toEqual([undefined, "keep", undefined]);
  });

  it("makes a choice at one mention for the value, and remembers the others as they were", () => {
    const layer = layerOf(items);
    const { changes, widened } = widenToValues(layer, [
      { type: "setItemAction", id: "a", action: "redact" },
      { type: "setItemAction", id: "b", action: "keep" },
      { type: "setReviewState", state: "reviewed" },
    ]);
    expect(changes).toEqual([
      { type: "setValueAction", value: "sami alharbi", action: "redact" },
      { type: "setItemAction", id: "b", action: "keep" },
      { type: "setReviewState", state: "reviewed" },
    ]);
    expect(widened).toEqual([
      {
        id: "a",
        action: "redact",
        preview: "Sami Alharbi",
        places: 2,
        others: [{ id: "c", action: "mask" }],
      },
    ]);
    const applied = changes.reduce(applyChangeLocally, layer);
    expect(applied.items.map((each) => each.action)).toEqual(["redact", "keep", "redact", "mask"]);
    // Nothing is widened where every mention already has the action.
    expect(
      widenToValues(applied, [{ type: "setItemAction", id: "c", action: "redact" }]).widened,
    ).toEqual([]);
  });

  it("hides selected words everywhere only where they are whole words on one line", () => {
    const text = "Project Sidr closes.\nSidra is a name";
    expect(hideEverywhere(text, { start: 0, end: 12 }, "mask")).toEqual({
      type: "hideValue",
      phrase: "Project Sidr",
      action: "mask",
    });
    // Part of a word, across a line, too short, or kept: marked at the place only.
    expect(hideEverywhere(text, { start: 21, end: 25 }, "mask")).toBeNull();
    expect(hideEverywhere(text, { start: 8, end: 26 }, "mask")).toBeNull();
    expect(hideEverywhere(text, { start: 27, end: 29 }, "redact")).toBeNull();
    expect(hideEverywhere(text, { start: 0, end: 12 }, "keep")).toBeNull();
  });

  it("counts where words stand in any case, and offers a hidden name's parts that stand alone", () => {
    const texts = [
      "Sami Alharbi wrote from Riyadh. SAMI ALHARBI signed. Alharbi called, and alharbi again.",
    ];
    expect(placesOf(texts, "sami alharbi")).toBe(2);
    expect(placesOf(texts, "Riyadh Bank")).toBe(0);
    // Inside the full name the part is already hidden; in lower case it is not taken for it.
    expect(otherFormsOf(items, texts)).toEqual([{ words: "Alharbi", places: 1, action: "mask" }]);
    // A kept name offers nothing, and neither does a name of one word.
    expect(
      otherFormsOf(
        items.map((each) => ({ ...each, action: "keep" as const })),
        texts,
      ),
    ).toEqual([]);
  });
});

describe("sheets", () => {
  it("names columns as a spreadsheet does", () => {
    expect([0, 25, 26, 701, 702].map(columnLetter)).toEqual(["A", "Z", "AA", "ZZ", "AAA"]);
  });

  it("decides a cell by its own mark, then its row's, then its column's", () => {
    const column = item("column", columnTargetOf("s", 1), { source: "manual", action: "redact" });
    const row = item(
      "row",
      {
        type: "cells",
        sheet: "s",
        scope: "row",
        startRow: 2,
        endRow: 2,
        startColumn: 0,
        endColumn: null,
      },
      { source: "manual", action: "keep" },
    );
    const cell = item("cell", {
      type: "cells",
      sheet: "s",
      scope: "cell",
      startRow: 3,
      endRow: 3,
      startColumn: 1,
      endColumn: 1,
    });
    const inside = item("inside", {
      type: "cells",
      sheet: "s",
      scope: "cell",
      startRow: 1,
      endRow: 1,
      startColumn: 0,
      endColumn: 0,
      start: 2,
      end: 6,
    });
    const elsewhere = item("elsewhere", columnTargetOf("other", 1));
    const items = [column, row, cell, inside, elsewhere];
    const marks = sheetMarksOf(items, "s", { rows: 5, columns: 3 });

    // A column's mark leaves the header it was made from alone.
    expect(markAt(marks, 0, 1)).toBeUndefined();
    expect(markAt(marks, 1, 1)?.id).toBe("column");
    expect(markAt(marks, 2, 1)?.id).toBe("row");
    expect(markAt(marks, 3, 1)?.id).toBe("cell");
    expect(markAt(marks, 1, 0)).toBeUndefined();
    expect(stretchesAt(marks, 1, 0).map((entry) => entry.id)).toEqual(["inside"]);
    expect(manualMarksOn(items, columnTargetOf("s", 1)).map((entry) => entry.id)).toEqual([
      "column",
    ]);
  });
});

describe("a layer ahead of the server", () => {
  it("shows a change at once, and a new mark under a name of its own", () => {
    const found = item("found", { type: "text", start: 0, end: 4 });
    const own = item("own", { type: "text", start: 5, end: 9 }, { source: "manual" });
    const layer = layerOf([found, own]);

    const kept = applyChangeLocally(layer, { type: "setItemAction", id: "found", action: "keep" });
    expect(kept.items[0]?.action).toBe("keep");
    // What was found is never deleted, only kept.
    expect(applyChangeLocally(layer, { type: "removeItem", id: "found" }).items).toHaveLength(2);
    expect(applyChangeLocally(layer, { type: "removeItem", id: "own" }).items).toEqual([found]);

    const added = applyChangeLocally(layer, {
      type: "addItem",
      action: "redact",
      target: { type: "text", start: 10, end: 12 },
    });
    const made = added.items[2];
    expect(made).toMatchObject({ source: "manual", action: "redact" });
    expect(made !== undefined && isLocalItem(made)).toBe(true);
    expect(isLocalItem(own)).toBe(false);
  });

  it("turns covering unread graphics on and off at once, and leaves the items to the server", () => {
    const found = item("found", { type: "text", start: 0, end: 4 });
    const layer = layerOf([found]);
    const on = applyChangeLocally(layer, { type: "setCoverUnreadMarks", on: true });
    expect(on.coverUnreadMarks).toBe(true);
    expect(on.items).toEqual([found]);
    expect(
      applyChangeLocally(on, { type: "setCoverUnreadMarks", on: false }).coverUnreadMarks,
    ).toBe(false);
  });
});

describe("lists", () => {
  it("groups items by page in the document's order and filters files by status", () => {
    const region = (page: number) => ({ type: "region" as const, page, polygon: [] });
    const groups = groupItems(
      [item("b", region(2)), item("a", region(0)), item("c", region(2))],
      3,
    );
    expect(groups.map((group) => [group.key, group.items.map((entry) => entry.id)])).toEqual([
      ["page:0", ["a"]],
      ["page:2", ["b", "c"]],
    ]);
    // A picture is one place: its items need no heading.
    expect(groupItems([item("a", region(0))], 1).map((group) => group.place.type)).toEqual([
      "file",
    ]);

    expect(
      (["notScanned", "unreviewed", "stale", "reviewed", "skipped"] as const).map((status) => [
        matchesFilter(status, "needsReview"),
        matchesFilter(status, "changed"),
        matchesFilter(status, "reviewed"),
      ]),
    ).toEqual([
      [true, false, false],
      [true, false, false],
      [true, true, false],
      [false, false, true],
      [false, false, true],
    ]);
  });
});
