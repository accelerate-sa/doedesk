import { describe, expect, it } from "vite-plus/test";

import { patternDetector } from "../detect.ts";
import { Pseudonymizer } from "../pseudonymizer.ts";

import {
  addLayerItem,
  applyLayer,
  deidentifyFile,
  type DeidentificationLayer,
  type LayerItem,
  manualItem,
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
    expect(before.rules).toBeDefined();
    expect(before.rules).toBe(rulesStamp(context));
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
    expect(said(before)).toEqual([
      "Layla Al-Mansour:mask",
      "LAYLA AL-MANSOUR:mask",
      "Al-Mansour:mask",
    ]);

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

describe("values that overlap where they stand", () => {
  it("hides every one of them, whichever is found first", async () => {
    const text = "Ahmed Ali signed.\nWitness: AHMED ALI HASSAN";
    const context = contextWith(["Ahmed Ali"]);
    const { vault } = context.pseudonymizer;
    vault.tokenFor("PERSON", "Ahmed");
    vault.tokenFor("PERSON", "Ali Hassan");
    const layer = await layerOf(text, context);
    const copy = await copyOf(text, layer, context);
    expect(copy).not.toMatch(/ahmed|ali|hassan/iu);
  });
});

describe("a choice made before the person named a value", () => {
  const text = "Dunecrest paid. Dunecrest signed.";

  it("gives way to hiding it everywhere, and a choice made after it stands", async () => {
    const context = contextWith(["Dunecrest"]);
    const { vault } = context.pseudonymizer;
    const found = await layerOf(text, context);
    const kept = setValueAction(found, valueOfItem(itemAt(found, 0)) ?? "", "keep");
    expect(said(kept)).toEqual(["Dunecrest:keep", "Dunecrest:keep"]);

    // Asked for in another file: here the value is found as theirs, and hidden.
    vault.pin("ORG", "Dunecrest");
    const hidden = await layerOf(text, context, kept);
    expect(said(hidden)).toEqual(["Dunecrest:mask:hide", "Dunecrest:mask:hide"]);

    // Kept again at one place, after: that is the later decision.
    const again = setItemAction(hidden, itemAt(hidden, 0).id, "keep");
    vault.pin("OTHER", "Tuwaiq");
    expect(said(await layerOf(text, context, again))).toEqual([
      "Dunecrest:keep:hide",
      "Dunecrest:mask:hide",
    ]);
  });

  it("is not carried to a word that only looks the same", async () => {
    // A detector took the preposition for a name once; the name itself comes later.
    const context = contextWith(["على", "علي"]);
    const before = await layerOf("الخطاب على الطاولة.", context);
    const kept = setItemAction(before, itemAt(before, 7).id, "keep");
    const after = await layerOf("الخطاب على الطاولة عند علي.", context, kept);
    expect(said(after)).toEqual(["على:keep", "علي:mask"]);
  });
});

describe("a second search that finds less than the first", () => {
  it("does not reopen the ends of an earlier redaction or carry approval to a different reading", async () => {
    const text = "Sami Talal Alharbi signed.";
    const before = await layerOf(text, contextWith(["Sami Talal Alharbi"]));
    const reviewed = setReviewState(
      setItemAction(before, itemAt(before, 0).id, "redact"),
      "reviewed",
    );
    const context = contextWith(["Talal"]);
    const after = await layerOf(text, context, { ...reviewed, rules: undefined });
    expect(await copyOf(text, after, context)).toBe("[REDACTED] signed.");
    expect(context.pseudonymizer.vault.size).toBe(0);
    expect(after.reviewState).toBe("stale");
  });

  it("covers the union when the new name crosses an old one and a manual mark crosses both", async () => {
    const text = "Sami Talal Alharbi signed.";
    const before = await layerOf(text, contextWith(["Sami Talal"]));
    const context = contextWith(["Talal Alharbi"]);
    const after = await layerOf(text, context, { ...before, rules: undefined });
    const copy = await copyOf(text, after, context);
    expect(copy).not.toMatch(/Sami|Talal|Alharbi/iu);
    expect(context.pseudonymizer.unmask(copy)).toBe(text);
    const fresh = contextWith();
    const marked = addLayerItem(
      after,
      manualItem({
        target: { type: "text", start: 5, end: 10 },
        action: "redact",
        preview: "Talal",
      }),
    );
    expect(await copyOf(text, marked, fresh)).toBe("[REDACTED] signed.");
    expect(fresh.pseudonymizer.vault.size).toBe(0);
  });

  it("leaves hidden what was hidden", async () => {
    const text = "Sami Alharbi wrote about Project Sidr.";
    const context = contextWith(["Sami Alharbi"]);
    const { vault } = context.pseudonymizer;
    const reviewed = setReviewState(await layerOf(text, context), "reviewed");
    // The name service no longer answers with the name; the person names a word.
    const forgetful = { ...context, pseudonymizer: new Pseudonymizer(vault, patternDetector) };
    vault.pin("OTHER", "Project Sidr");
    const after = await layerOf(text, forgetful, reviewed);
    expect(said(after)).toEqual(["Sami Alharbi:mask", "Project Sidr:mask:hide"]);
    expect(await copyOf(text, after, forgetful)).not.toMatch(/sami|alharbi|sidr/iu);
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

  it("is kept after an attached ل as it is anywhere else", async () => {
    const text = "حُوّل المبلغ للمنصوري، ثم كتب المنصوري.";
    const context = contextWith(["المنصوري"]);
    context.pseudonymizer.vault.releaseValue("PERSON", "المنصوري");
    const layer = await layerOf(text, context);
    expect(said(layer)).toEqual(["لمنصوري:keep:keep", "المنصوري:keep:keep"]);
    expect(await copyOf(text, layer, context)).toBe(text);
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

describe("evidence inside one document", () => {
  it("adding a private term must not remove name evidence on a different page", async () => {
    const plain = contextWith(["Dana Imani Ellis"]);
    const context = {
      pseudonymizer: plain.pseudonymizer.withProtection(
        {
          dates: "keep",
          ages: "keep",
          roles: false,
          places: false,
          salaries: false,
          amounts: false,
          terms: ["Contact Dana Imani Ellis"],
        },
        "p",
      ),
    };
    const source = "Signed by Ellis.\nContact Dana Imani Ellis.";
    const layer = await layerOf(source, context);
    expect(said(layer)).toEqual(["Ellis:mask", "Contact Dana Imani Ellis:mask:hide"]);
    expect((await context.pseudonymizer.deidentify(source, { mode: "redact" })).text).not.toContain(
      "Ellis",
    );
  });

  it("does not let a partial hit in one copy expose the middle of a repeated name", async () => {
    const text = "Dana Imani Ellis signed. Witness: DANA IMANI ELLIS.";
    const context = contextWith(["Dana Imani Ellis", "ELLIS"]);
    const layer = await layerOf(text, context);
    expect(said(layer)).toEqual(["Dana Imani Ellis:mask", "DANA IMANI ELLIS:mask"]);
    const redacted = await context.pseudonymizer.deidentify(text, { mode: "redact" });
    expect(redacted.text).toBe("[REDACTED] signed. Witness: [REDACTED].");
  });
  it("finds the continuous spelling of an identifier read across two lines", async () => {
    const text = "Index: ٨١٦٩٤٠٣٢٧٦٢٨.\n\nPayment account: 81694\n0327628.";
    const context = contextWith([]);
    const value = "81694\n0327628";
    const offset = text.indexOf(value);
    const pseudo = new Pseudonymizer(context.pseudonymizer.vault, {
      detect: async () => [[{ start: offset, end: offset + value.length, kind: "ACCOUNT" }]],
    });
    expect((await pseudo.deidentify(text, { mode: "redact" })).text).toBe(
      "Index: [REDACTED].\n\nPayment account: [REDACTED].",
    );
  });
  it("covers short and abbreviated mentions and the same record printed in different scripts without substring matches", async () => {
    const text =
      "Li signed; Ellis replied to مي, ٩٤٧ ٦١٢. Limit: 19476120. Ellison. Li Ming, Rani Ellis, مي سالم. Case no. 947612.";
    const context = contextWith(["Li Ming", "Rani Ellis", "مي سالم"]);
    const layer = await layerOf(text, context);
    const masked = await copyOf(text, layer, context);
    expect(masked).toContain("Limit: 19476120. Ellison.");
    expect(masked).not.toMatch(/\bLi\b|\bEllis\b|٩٤٧|٦١٢|Rani|Ming|مي/u);
  });
});
