import { describe, expect, it } from "vite-plus/test";

import {
  applyLayer,
  deidentifyFile,
  type DeidentificationLayer,
  type LayerItem,
  rulesStamp,
  setItemAction,
  setReviewState,
  setValueAction,
  valueOfItem,
} from "./index.ts";
import type { DeidentifyContext } from "./formats/shared.ts";
import { contextWith } from "./testkit.ts";

// Every name in this file is made up.
const fileOf = (text: string) => ({ path: "notes.txt", bytes: Buffer.from(text, "utf8") });

const layerOf = (
  text: string,
  context: DeidentifyContext,
  existing?: DeidentificationLayer,
): Promise<DeidentificationLayer> =>
  deidentifyFile(fileOf(text), context, { projectId: "p", existing });

const said = (layer: DeidentificationLayer): ReadonlyArray<string> =>
  layer.items
    .toSorted((left, right) =>
      left.target.type === "text" && right.target.type === "text"
        ? left.target.start - right.target.start
        : 0,
    )
    .map(
      (item) => `${item.preview}:${item.action}${item.rule === undefined ? "" : `:${item.rule}`}`,
    );

const copyOf = async (
  text: string,
  layer: DeidentificationLayer,
  context: DeidentifyContext,
): Promise<string> => (await applyLayer(fileOf(text), layer, context)).bytes.toString("utf8");

const itemAt = (layer: DeidentificationLayer, start: number): LayerItem => {
  const item = layer.items.find(
    (candidate) => candidate.target.type === "text" && candidate.target.start === start,
  );
  if (item === undefined) throw new Error(`no item at ${start}`);
  return item;
};

describe("a value found once in a file", () => {
  it("is hidden behind attached words and in capitals, as one value", async () => {
    const text = "وقّع المنصوري. حُوّل المبلغ للمنصوري والمنصوري.\nSami Alharbi, SAMI ALHARBI";
    const layer = await layerOf(text, contextWith(["المنصوري", "Sami Alharbi"]));
    expect(said(layer)).toEqual([
      "المنصوري:mask",
      "لمنصوري:mask",
      "المنصوري:mask",
      "Sami Alharbi:mask",
      "SAMI ALHARBI:mask",
    ]);
    expect(new Set(layer.items.map(valueOfItem)).size).toBe(2);
  });
});

describe("a value the person asked to be hidden wherever it stands", () => {
  const text = "Project Sidr closes in May. Sami Alharbi leads PROJECT SIDR; project sidr is late.";

  it("is found in a file that was checked before, and choices made at a place stay there", async () => {
    const context = contextWith(["Sami Alharbi"]);
    const before = await layerOf(text, context);
    expect(said(before)).toEqual(["Sami Alharbi:mask"]);
    expect(before.rules).toBeUndefined();
    const reviewed = setReviewState(before, "reviewed");

    context.pseudonymizer.vault.pin("OTHER", "Project Sidr");
    const after = await layerOf(text, context, reviewed);
    expect(said(after)).toEqual([
      "Project Sidr:mask:hide",
      "Sami Alharbi:mask",
      "PROJECT SIDR:mask:hide",
      "project sidr:mask:hide",
    ]);
    expect(after.rules).toBe(rulesStamp(context));
    // The lists are the person's own decisions: what they reviewed stays reviewed.
    expect(after.reviewState).toBe("reviewed");
    expect(await layerOf(text, context, after)).toBe(after);

    const copy = await copyOf(text, after, context);
    expect(copy).not.toMatch(/sidr/iu);
    expect(context.pseudonymizer.unmask(copy)).toBe(
      "Project Sidr closes in May. Sami Alharbi leads Project Sidr; Project Sidr is late.",
    );
  });

  it("leaves a mention the person kept at one place, and hides a new one", async () => {
    const context = contextWith([]);
    const { vault } = context.pseudonymizer;
    vault.pin("OTHER", "Sidr");
    const short = "Sidr one. Sidr two.";
    const first = await layerOf(short, context);
    const decided = setItemAction(first, itemAt(first, 0).id, "keep");
    // Another list change: the file is searched again.
    vault.pin("OTHER", "Tuwaiq");
    const again = await layerOf(short, context, decided);
    expect(said(again)).toEqual(["Sidr:keep:hide", "Sidr:mask:hide"]);
  });

  it("gives a new mention the choice made for every mention of its value", async () => {
    const context = contextWith(["Riyadh Bank"]);
    const { vault } = context.pseudonymizer;
    const before = await layerOf("Riyadh Bank and RIYADH BANK.", context);
    const value = valueOfItem(itemAt(before, 0)) ?? "";
    const kept = setValueAction(before, value, "keep");
    expect(said(kept)).toEqual(["Riyadh Bank:keep", "RIYADH BANK:keep"]);
    vault.pin("OTHER", "Tuwaiq");
    const later = await deidentifyFile(fileOf("Riyadh Bank, RIYADH BANK, riyadh bank."), context, {
      projectId: "p",
      existing: kept,
    });
    expect(said(later)).toEqual(["Riyadh Bank:keep", "RIYADH BANK:keep", "riyadh bank:keep"]);
  });
});

describe("an Arabic value after an attached ل", () => {
  it("takes the value's own stand-in, and comes back as it was written", async () => {
    const text = "حُوّل المبلغ للمنصوري، ثم كتب المنصوري إلى الشركة.";
    const context = contextWith(["المنصوري"]);
    const layer = await layerOf(text, context);
    expect(said(layer)).toEqual(["لمنصوري:mask", "المنصوري:mask"]);
    const copy = await copyOf(text, layer, context);
    const standIns = copy.match(/DOE_[A-Z]+_[A-Z0-9]+/gu) ?? [];
    expect(standIns).toHaveLength(2);
    expect(new Set(standIns).size).toBe(1);
    expect(context.pseudonymizer.vault.size).toBe(1);
    expect(context.pseudonymizer.unmask(copy)).toBe(text);
  });
});

describe("a part of a name the person hides on its own", () => {
  it("leaves the full name hidden whole, in whatever case it is written", async () => {
    const text = "Layla Al-Mansour signed. LAYLA AL-MANSOUR agreed. Al-Mansour's claim stands.";
    const context = contextWith(["Layla Al-Mansour"]);
    const before = await layerOf(text, context);
    expect(said(before)).toEqual(["Layla Al-Mansour:mask", "LAYLA AL-MANSOUR:mask"]);

    context.pseudonymizer.vault.pin("PERSON", "Al-Mansour");
    const after = await layerOf(text, context, before);
    expect(said(after)).toEqual([
      "Layla Al-Mansour:mask",
      "LAYLA AL-MANSOUR:mask",
      "Al-Mansour:mask:hide",
    ]);
    const copy = await copyOf(text, after, context);
    expect(copy).not.toMatch(/layla|mansour/iu);
  });
});

describe("a value the person said is never hidden", () => {
  const text = "Sami Alharbi wrote from Riyadh. Riyadh Bank is in RIYADH.";

  it("is kept in a file checked before, shown where it stands, and hidden again when they say so", async () => {
    const context = contextWith(["Sami Alharbi", "Riyadh", "Riyadh Bank"]);
    const { vault } = context.pseudonymizer;
    const before = await layerOf(text, context);
    expect(said(before)).toEqual([
      "Sami Alharbi:mask",
      "Riyadh:mask",
      "Riyadh Bank:mask",
      "RIYADH:mask",
    ]);

    const released = vault.releaseValue("LOCATION", "Riyadh");
    const after = await layerOf(text, context, before);
    // The longer name that holds the word stays hidden.
    expect(said(after)).toEqual([
      "Sami Alharbi:mask",
      "Riyadh:keep:keep",
      "Riyadh Bank:mask",
      "RIYADH:keep:keep",
    ]);
    const copy = await copyOf(text, after, context);
    expect(copy).toContain("from Riyadh.");
    expect(copy).toContain("in RIYADH.");
    expect(copy).not.toContain("Riyadh Bank");
    expect(copy).not.toContain("Sami");

    vault.restore(released?.token ?? "");
    const again = await layerOf(text, context, after);
    expect(said(again)).toEqual(said(before));
  });

  it("is kept in its folder by the folder's own list, and nowhere else", async () => {
    const plain = contextWith(["Sami Alharbi", "Riyadh"]);
    const inFolder = { ...plain, neverMask: ["Riyadh"] };
    const short = "Sami Alharbi wrote from Riyadh.";
    const here = await layerOf(short, inFolder);
    expect(said(here)).toEqual(["Sami Alharbi:mask", "Riyadh:keep:keep"]);
    expect(here.rules).toBe(rulesStamp(inFolder));
    // The same file under no list: searched again, and the word is hidden.
    const elsewhere = await layerOf(short, plain, here);
    expect(said(elsewhere)).toEqual(["Sami Alharbi:mask", "Riyadh:mask"]);
  });

  it("stays hidden in a file where the person chose to hide it", async () => {
    const context = contextWith(["Riyadh"]);
    const { vault } = context.pseudonymizer;
    const short = "From Riyadh.";
    const before = await layerOf(short, context);
    const hidden = setValueAction(before, valueOfItem(itemAt(before, 5)) ?? "", "redact");
    vault.releaseValue("LOCATION", "Riyadh");
    const after = await layerOf(short, context, hidden);
    expect(said(after)).toEqual(["Riyadh:redact:keep"]);
    expect(await copyOf(short, after, context)).toBe("From [REDACTED].");
  });
});
