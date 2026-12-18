import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";

import JSZip from "jszip";
import { describe, expect, it } from "vite-plus/test";

import { PagePdfBuilder } from "../deidentify/pdfPages.ts";
import { contextWith, docxOf, paragraph } from "../deidentify/testkit.ts";
import { type Detector, DetectorUnavailableError } from "../detect.ts";
import { Pseudonymizer } from "../pseudonymizer.ts";
import { paintPage, plantedReader, pngOf, shows } from "../redaction/testkit.ts";
import { Vault } from "../vault.ts";
import { makeMaskingCore } from "../core.ts";
import {
  claudeCopySession,
  claudeHomeInCopy,
  copyNote,
  CopyPlaceError,
  isInsideCopy,
  maskForCopy,
} from "./confinement.ts";
import { makeCopyDisplay } from "./display.ts";
import { newCopyPlace, NOTICE_FILE, readManifest, syncCopy, writeManifest } from "./copy.ts";
import { applySegments, restoreEdit, segmentsBetween } from "./merge.ts";
import { NAME, PHONE, STAND_IN, world } from "./testkit.ts";
import {
  ensurePrivateWindowsCopyRoot,
  windowsCopyName,
  windowsFileSystem,
} from "./windowsFiles.ts";
import { heldChanges, resolveHeld } from "./writeBack.ts";

describe("the de-identified copy", () => {
  it("holds every file de-identified, under de-identified names, and never the history", async () => {
    using w = world();
    w.put("notes.txt", `Client: ${NAME}\nPhone: ${PHONE}\n`);
    w.put(`${NAME}/${NAME} contract.txt`, `Signed by ${NAME}.\n`);
    w.put("Marta_Kowalczyk_letter.md", "Dear client,\n");
    w.put("src/index.ts", `export const owner = "${NAME}";\n`);
    w.put(".git/config", `[user]\n\tname = ${NAME}\n`);
    w.put("node_modules/pkg/index.js", "module.exports = 1;\n");

    const report = await w.sync();

    const everything = w
      .tree()
      .map((path) => `${path}\n${w.inCopy(path)}`)
      .join("\n");
    expect(everything).not.toContain("Marta");
    expect(everything).not.toContain("Kowalczyk");
    expect(everything).not.toContain(PHONE);
    expect(report.mirrored).toBe(4);
    expect(w.tree().some((path) => path.startsWith(".git") || path.includes("node_modules"))).toBe(
      false,
    );
    const person = w.vault.entries().find((entry) => entry.kind === "PERSON")?.token ?? "";
    expect(w.tree()).toContain(`${person}/${person} contract.txt`);
    expect(w.inCopy("src/index.ts")).toBe(`export const owner = "${person}";\n`);
    // The note names no folder that was left out: only that this is not the whole folder.
    expect(w.inCopy(NOTICE_FILE)).not.toContain(".git");
    expect(report.withheld.map((entry) => entry.copy).toSorted()).toEqual([".git", "node_modules"]);
  });

  it("leaves out a file it cannot de-identify, and says it exists", async () => {
    using w = world();
    w.put("report.bin", Buffer.from([0, 1, 2, ...Buffer.from(NAME)]));
    w.put(`${NAME}.doc`, Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0]));
    w.put("ok.txt", "nothing here\n");

    const report = await w.sync();

    const person = w.vault.entries().find((entry) => entry.kind === "PERSON")?.token ?? "";
    expect(w.tree()).toEqual(["ok.txt"]);
    expect(report.withheld).toEqual([
      { copy: `${person}.doc`, reason: "unsupported" },
      { copy: "report.bin", reason: "unsupported" },
    ]);
    expect(report.withheld.map((entry) => entry.copy).join()).not.toContain("Kowalczyk");
    expect(w.inCopy(NOTICE_FILE)).toContain(`\`${person}.doc\`: this kind of file cannot`);
  });

  it("makes no copy when names cannot be checked, and withholds a file whose text cannot", async () => {
    const vault = new Vault();
    let fail: "names" | "files" | "nothing" = "names";
    const detector: Detector = {
      detect: (texts) =>
        fail === "names" || (fail === "files" && texts.some((text) => text.includes("Client")))
          ? Promise.reject(new DetectorUnavailableError("Detection is offline."))
          : Promise.resolve(texts.map(() => [])),
    };
    using w = world();
    const options = {
      ...w.options,
      context: { pseudonymizer: new Pseudonymizer(vault, detector) },
    };
    w.put("notes.txt", `Client: ${NAME}\n`);
    w.put("plain.txt", "hello\n");

    await expect(syncCopy(options)).rejects.toThrow(
      /they were not added\. Detection is offline\./u,
    );
    expect(NodeFS.existsSync(NodePath.join(w.copy, "notes.txt"))).toBe(false);

    fail = "files";
    const report = await syncCopy(options);
    expect(report.withheld).toEqual([{ copy: "notes.txt", reason: "unavailable" }]);
    expect(w.tree()).toEqual(["plain.txt"]);

    // Detection is back: the file is tried again without the real one having changed.
    fail = "nothing";
    expect((await syncCopy(options)).withheld).toEqual([]);
    expect(w.tree()).toEqual(["notes.txt", "plain.txt"]);
  });

  it("mirrors a link that stays in the folder and leaves out one that leads away", async () => {
    using w = world();
    const outside = NodePath.join(w.root, "outside.txt");
    NodeFS.writeFileSync(outside, `Secret of ${NAME}\n`);
    w.put("notes.txt", `Client: ${NAME}\n`);
    NodeFS.symlinkSync(outside, NodePath.join(w.real, "away.txt"));
    NodeFS.symlinkSync("notes.txt", NodePath.join(w.real, "alias.txt"));

    const report = await w.sync();

    expect(report.withheld).toEqual([{ copy: "away.txt", reason: "linkOutside" }]);
    expect(w.inCopy("alias.txt")).toBe(w.inCopy("notes.txt"));
    expect(NodeFS.realpathSync(NodePath.join(w.copy, "alias.txt"))).toBe(
      NodePath.join(w.copy, "notes.txt"),
    );
    expect(NodeFS.existsSync(NodePath.join(w.copy, "away.txt"))).toBe(false);
  });

  it("de-identifies an Office file with the Studio's own handler", async () => {
    using w = world();
    w.put("offer.docx", await docxOf(paragraph(`Offer for ${NAME}`)));

    await w.sync();

    const copied = NodeFS.readFileSync(NodePath.join(w.copy, "offer.docx"));
    expect(copied.subarray(0, 2).toString()).toBe("PK");
    expect(copied.includes(Buffer.from("Kowalczyk"))).toBe(false);
  });

  it("replaces an older automatic copy even when the source hash has not changed", async () => {
    const phone = { text: "0551234567", x: 80, y: 80, width: 108, height: 22 };
    const reader = plantedReader(600, [phone]);
    using w = world("masked", [], { reader });
    w.put("page.png", await pngOf(paintPage(600, 300, [phone])));
    await w.sync();
    expect(reader.calls()).toBe(1);
    const manifest = readManifest(w.options.stateDir);
    if (!manifest) throw new Error("Expected a copy manifest.");
    writeManifest(w.options.stateDir, {
      ...manifest,
      entries: manifest.entries.map((entry) => ({ ...entry, scan: undefined })),
    });
    expect((await w.sync()).deidentified).toBe(1);
    expect((await w.sync()).deidentified).toBe(0);
    expect(await shows(w.bytesInCopy("page.png"), 600, phone)).toBe("hidden");
  });

  it("leaves sealed files out without naming them, and bounds what it looks at", async () => {
    using w = world();
    w.put("sealed.txt", `Client: ${NAME}\n`);
    for (const name of ["a.txt", "b.txt", "c.txt", "d.txt"]) w.put(name, "x\n");

    const report = await syncCopy({
      ...w.options,
      isSealed: (path) => path === "sealed.txt",
      limits: { maxEntries: 2 },
    });

    expect(report.sealed).toBe(1);
    expect(w.tree()).toEqual(["a.txt", "b.txt"]);
    expect(w.inCopy(NOTICE_FILE)).not.toContain("sealed");
    expect(report.withheld.map((entry) => entry.reason)).toEqual(["beyondLimits", "beyondLimits"]);
  });

  it("follows the real folder, de-identifying again only what changed", async () => {
    using w = world();
    w.put("keep.txt", `Client: ${NAME}\n`);
    w.put("change.txt", "first\n");
    w.put("leave.txt", "going\n");
    expect((await w.sync()).deidentified).toBe(3);

    w.put("change.txt", `second, for ${NAME}\n`);
    w.put("new.txt", "arrived\n");
    NodeFS.rmSync(NodePath.join(w.real, "leave.txt"));
    const report = await w.sync();

    expect(report.deidentified).toBe(2);
    expect(w.tree()).toEqual(["change.txt", "keep.txt", "new.txt"]);
    expect(w.inCopy("change.txt")).toMatch(/^second, for DOE_PERSON_[A-Z2-9]{5}\n$/u);
  });

  it("starts over when the chat's mode changes: a redacted copy holds no stand-in", async () => {
    using w = world("masked");
    w.put(`${NAME}.txt`, `Client: ${NAME}\n`);
    await w.sync();
    expect(w.tree().join()).toMatch(STAND_IN);

    await syncCopy({ ...w.options, mode: "redacted" });

    // In a name the label is written without its brackets, which a shell would read as a pattern.
    expect(w.tree()).toEqual(["REDACTED.txt"]);
    expect(w.inCopy("REDACTED.txt")).toBe("Client: [REDACTED]\n");
  });
});

describe("a copy that holds only what the person added", () => {
  it("copies the chosen files and folders, and neither reads nor names anything else", async () => {
    const read: Array<string> = [];
    const detector: Detector = {
      detect: (texts) => {
        read.push(...texts);
        return Promise.resolve(
          texts.map((text) =>
            text.includes(NAME)
              ? [
                  {
                    start: text.indexOf(NAME),
                    end: text.indexOf(NAME) + NAME.length,
                    kind: "PERSON" as const,
                  },
                ]
              : [],
          ),
        );
      },
    };
    using w = world();
    const options = {
      ...w.options,
      context: { pseudonymizer: new Pseudonymizer(w.vault, detector) },
      selection: [`cases/${NAME}/notes.txt`, "templates"],
    };
    w.put(`cases/${NAME}/notes.txt`, `Client: ${NAME}\n`);
    w.put(`cases/${NAME}/private.txt`, "never added\n");
    w.put("cases/Other Client/notes.txt", "never added either\n");
    w.put("templates/letter.md", "Dear client,\n");
    w.put("templates/old/first.md", "Draft\n");
    w.put("unrelated.txt", "not chosen\n");

    const progress: Array<string> = [];
    const report = await syncCopy({
      ...options,
      onProgress: ({ done, total }) => progress.push(`${done}/${total}`),
    });

    const person = w.vault.entries().find((entry) => entry.kind === "PERSON")?.token ?? "";
    expect(w.tree()).toEqual([
      `cases/${person}/notes.txt`,
      "templates/letter.md",
      "templates/old/first.md",
    ]);
    expect(report).toMatchObject({ mirrored: 3, deidentified: 3, withheld: [] });
    expect(progress.at(0)).toBe("0/3");
    expect(progress.at(-1)).toBe("3/3");
    // Detection saw nothing of the files that were not added, and the note names none of them.
    expect(read.join("\n")).not.toMatch(/never added|not chosen|Other Client|private|unrelated/u);
    const note = w.inCopy(NOTICE_FILE);
    expect(note).toContain("It is not their whole folder");
    expect(note).not.toMatch(/private|unrelated|Other|Kowalczyk/u);

    // A path that climbs out of the folder, or into its history, adds nothing.
    await syncCopy({ ...options, selection: ["../outside.txt", ".git/config", "templates"] });
    expect(w.tree()).toEqual(["templates/letter.md", "templates/old/first.md"]);
  });

  it("does not remember a cancelled read as a permanently unreadable file", async () => {
    using w = world();
    w.put("plain.txt", `Client: ${NAME}\n`);
    const stop = new AbortController();
    const report = await syncCopy({
      ...w.options,
      reviewed: () => {
        stop.abort();
        return Promise.reject(new Error("Read stopped"));
      },
      signal: stop.signal,
    });
    expect(report).toMatchObject({ stopped: true, mirrored: 0 });
    expect(await syncCopy(w.options)).toMatchObject({ stopped: false, mirrored: 1 });
    expect(w.inCopy("plain.txt")).not.toContain(NAME);
  });

  it("takes the person's reviewed copy of a file in place of its own, and stops when asked", async () => {
    using w = world();
    w.put("reviewed.txt", `Client: ${NAME}\n`);
    w.put("plain.txt", `Client: ${NAME}\n`);
    const stop = new AbortController();
    const report = await syncCopy({
      ...w.options,
      limits: { concurrency: 1 },
      reviewed: ({ real }) => {
        // The person kept the name in this file: their choice stands in the copy.
        stop.abort();
        return Promise.resolve(
          real === "reviewed.txt" ? Buffer.from(`Client: ${NAME} (kept)\n`) : undefined,
        );
      },
      signal: stop.signal,
    });

    // `plain.txt` comes first and is made; the stop is seen before `reviewed.txt` is started.
    expect(report).toMatchObject({ stopped: true, mirrored: 1 });
    const again = await syncCopy({
      ...w.options,
      reviewed: ({ real }) =>
        Promise.resolve(
          real === "reviewed.txt" ? Buffer.from(`Client: ${NAME} (kept)\n`) : undefined,
        ),
    });
    expect(again).toMatchObject({ stopped: false, mirrored: 2, reviewed: 1, deidentified: 1 });
    expect(w.inCopy("reviewed.txt")).toBe(`Client: ${NAME} (kept)\n`);
    expect(w.inCopy("plain.txt")).not.toContain(NAME);
  });

  it("puts an attached file in the copy de-identified, and holds an edit of it", async () => {
    using w = world();
    const kept = NodePath.join(w.root, "store", "3f2a.bin");
    NodeFS.mkdirSync(NodePath.dirname(kept));
    NodeFS.writeFileSync(kept, `Letter for ${NAME}\n`);
    const attached = [{ id: "3f2a", name: `${NAME} letter.txt`, path: kept }];

    await syncCopy({ ...w.options, selection: [], attached });

    const person = w.vault.entries().find((entry) => entry.kind === "PERSON")?.token ?? "";
    expect(w.tree()).toEqual([`attached/${person} letter.txt`]);
    expect(w.inCopy(`attached/${person} letter.txt`)).toBe(`Letter for ${person}\n`);

    NodeFS.appendFileSync(NodePath.join(w.copy, "attached", `${person} letter.txt`), "PS\n");
    NodeFS.writeFileSync(NodePath.join(w.copy, "attached", "reply.txt"), `Dear ${person},\n`);
    const report = await w.back();

    // The attachment is no file of the folder: nothing is changed. What the agent wrote beside
    // it is the person's new file.
    expect(report.held).toMatchObject([{ reason: "attached", kind: "edited", appliable: false }]);
    expect(report.applied).toEqual([{ kind: "created", real: "reply.txt" }]);
    expect(w.inReal("reply.txt")).toBe(`Dear ${NAME},\n`);
    expect(NodeFS.readFileSync(kept, "utf8")).toBe(`Letter for ${NAME}\n`);
  });
});

describe("writing back", () => {
  it("carries an edit to the real file and leaves every other value as it was written", async () => {
    using w = world("masked", [NAME, "marta kowalczyk"]);
    // The second spelling is the same person to the vault: an unmask alone would rewrite it.
    w.put("notes.txt", `Client: ${NAME}\nAlso: marta kowalczyk\nPhone: ${PHONE}\n`);
    await w.sync();
    const phone = w.inCopy("notes.txt").match(/DOE_PHONE_[A-Z2-9]{5}/u)?.[0] ?? "";
    expect(phone).not.toBe("");

    NodeFS.writeFileSync(
      NodePath.join(w.copy, "notes.txt"),
      w.inCopy("notes.txt").replace(`Phone: ${phone}`, "Phone: +48 000 000 000"),
    );
    const report = await w.back();

    expect(report).toEqual({ applied: [{ kind: "edited", real: "notes.txt" }], held: [] });
    expect(w.inReal("notes.txt")).toBe(
      `Client: ${NAME}\nAlso: marta kowalczyk\nPhone: +48 000 000 000\n`,
    );
    // Handed back: the next sync has nothing to do and nothing to hold.
    expect(await w.sync()).toMatchObject({ deidentified: 0, conflicts: [] });
    expect(await w.back()).toEqual({ applied: [], held: [] });
  });

  it("writes a new file with real values, under its real name, in a folder the agent made", async () => {
    using w = world();
    w.put(`${NAME}/notes.txt`, `Client: ${NAME}\nPhone: ${PHONE}\n`);
    await w.sync();
    const [person = ""] = w.copyOf(NAME).match(STAND_IN) ?? [];
    const phone = w.inCopy(`${person}/notes.txt`).match(/DOE_PHONE_[A-Z2-9]{5}/u)?.[0] ?? "";

    NodeFS.mkdirSync(NodePath.join(w.copy, person, "out"));
    NodeFS.writeFileSync(
      NodePath.join(w.copy, person, "out", `summary for ${person}.txt`),
      `${person}\n${phone}\n`,
    );
    const report = await w.back();

    expect(report.held).toEqual([]);
    expect(w.inReal(`${NAME}/out/summary for ${NAME}.txt`)).toBe(`${NAME}\n${PHONE}\n`);
    // The new file is the copy's own now: a sync neither doubles nor removes it.
    await w.sync();
    expect(w.tree()).toEqual([`${person}/notes.txt`, `${person}/out/summary for ${person}.txt`]);
  });

  it("deletes and renames in the real folder what the agent deleted and renamed", async () => {
    using w = world();
    w.put("old.txt", `Client: ${NAME}\n`);
    w.put("gone.txt", "bye\n");
    await w.sync();

    NodeFS.renameSync(NodePath.join(w.copy, "old.txt"), NodePath.join(w.copy, "new.txt"));
    NodeFS.rmSync(NodePath.join(w.copy, "gone.txt"));
    const report = await w.back();

    expect(report.held).toEqual([]);
    expect(report.applied).toEqual([
      { kind: "renamed", real: "new.txt", from: "old.txt" },
      { kind: "deleted", real: "gone.txt" },
    ]);
    expect(NodeFS.readdirSync(w.real)).toEqual(["new.txt"]);
    expect(w.inReal("new.txt")).toBe(`Client: ${NAME}\n`);
  });

  it("holds an edit when the real file changed underneath, and loses neither version", async () => {
    using w = world();
    w.put("notes.txt", "one\n");
    w.put("removed.txt", "kept by the person\n");
    await w.sync();

    w.put("notes.txt", "the person's edit\n");
    w.put("removed.txt", "the person's later edit\n");
    NodeFS.writeFileSync(NodePath.join(w.copy, "notes.txt"), "the agent's edit\n");
    NodeFS.rmSync(NodePath.join(w.copy, "removed.txt"));
    expect((await w.sync()).conflicts.toSorted()).toEqual(["notes.txt", "removed.txt"]);
    const report = await w.back();

    expect(report.applied).toEqual([]);
    expect(report.held.map((held) => held.copy)).toEqual(["notes.txt", "removed.txt"]);
    expect(w.inReal("notes.txt")).toBe("the person's edit\n");
    expect(w.inReal("removed.txt")).toBe("the person's later edit\n");
    expect(w.inCopy("notes.txt")).toBe("the agent's edit\n");
  });

  it("keeps redacted values through an edit beside them, and holds one that moves them", async () => {
    using w = world("redacted");
    w.put("notes.txt", `Client: ${NAME}\nPhone: ${PHONE}\nStatus: open\n`);
    w.put("moved.txt", `Client: ${NAME}\n`);
    await w.sync();
    expect(w.inCopy("notes.txt")).toBe("Client: [REDACTED]\nPhone: [REDACTED]\nStatus: open\n");
    expect(w.vault.size).toBe(0);

    NodeFS.writeFileSync(
      NodePath.join(w.copy, "notes.txt"),
      "Client: [REDACTED] (priority)\nPhone: [REDACTED]\nStatus: closed\n",
    );
    NodeFS.writeFileSync(
      NodePath.join(w.copy, "moved.txt"),
      "Client: [REDACTED]\nAgain: [REDACTED]\n",
    );
    const report = await w.back();

    expect(w.inReal("notes.txt")).toBe(
      `Client: ${NAME} (priority)\nPhone: ${PHONE}\nStatus: closed\n`,
    );
    expect(report.applied).toEqual([{ kind: "edited", real: "notes.txt" }]);
    expect(report.held).toMatchObject([
      { copy: "moved.txt", real: "moved.txt", reason: "movedRedaction", appliable: false },
    ]);
    expect(w.inReal("moved.txt")).toBe(`Client: ${NAME}\n`);
  });

  it("holds a new picture, and takes an Office file that was only written again for unchanged", async () => {
    using w = world();
    w.put("offer.docx", await docxOf(paragraph(`Offer for ${NAME}`)));
    await w.sync();
    const before = NodeFS.readFileSync(NodePath.join(w.real, "offer.docx"));

    // The same parts in another archive: what a tool does that opens and saves a file.
    NodeFS.appendFileSync(NodePath.join(w.copy, "offer.docx"), "x");
    NodeFS.writeFileSync(NodePath.join(w.copy, "chart.png"), Buffer.from([0x89, 0x50, 0, 1]));
    const report = await w.back();

    expect(report.applied).toEqual([]);
    expect(report.held).toMatchObject([{ copy: "chart.png", reason: "document", appliable: true }]);
    expect(NodeFS.readFileSync(NodePath.join(w.real, "offer.docx")).equals(before)).toBe(true);
    expect(NodeFS.existsSync(NodePath.join(w.real, "chart.png"))).toBe(false);
    // Nothing is found again the next time.
    expect((await w.back()).held).toHaveLength(1);
  });

  it("lists what it held, and settles each as the person says", async () => {
    using w = world();
    w.put("notes.txt", "one\n");
    w.put("other.txt", "two\n");
    await w.sync();
    w.put("notes.txt", "the person's edit\n");
    w.put("other.txt", "the person's other edit\n");
    NodeFS.writeFileSync(NodePath.join(w.copy, "notes.txt"), "the agent's edit\n");
    NodeFS.writeFileSync(NodePath.join(w.copy, "other.txt"), "the agent's other edit\n");
    const options = {
      realRoot: w.real,
      copyRoot: w.copy,
      stateDir: w.options.stateDir,
      vault: w.vault,
    };

    const held = (await w.back()).held;
    expect(heldChanges(w.options.stateDir)).toEqual(held);
    expect(held).toMatchObject([
      { copy: "notes.txt", reason: "changedUnderneath", appliable: true },
      { copy: "other.txt", reason: "changedUnderneath", appliable: true },
    ]);
    // The same change has the same id the next time it is found.
    expect((await w.back()).held.map((change) => change.id)).toEqual(
      held.map((change) => change.id),
    );

    // The person takes the agent's version of one file, and their own of the other.
    const applied = await resolveHeld(options, [held[0]?.id ?? ""], "apply");
    expect(applied.applied).toEqual([{ kind: "edited", real: "notes.txt" }]);
    expect(w.inReal("notes.txt")).toBe("the agent's edit\n");
    const discarded = await resolveHeld(options, [held[1]?.id ?? ""], "discard");
    expect(discarded.held).toEqual([]);
    expect(w.inReal("other.txt")).toBe("the person's other edit\n");
    await w.sync();
    expect(w.inCopy("other.txt")).toBe("the person's other edit\n");
    expect(await w.back()).toEqual({ applied: [], held: [] });
  });

  it("carries a new Word file over with its stand-ins turned back, and holds one it cannot", async () => {
    using w = world();
    w.put("notes.txt", `Client: ${NAME}\n`);
    await w.sync();
    const person = w.vault.entries().find((entry) => entry.kind === "PERSON")?.token ?? "";

    NodeFS.writeFileSync(
      NodePath.join(w.copy, "letter.docx"),
      await docxOf(paragraph(`Dear ${person} &amp; family`)),
    );
    // A stand-in the markup splits in two reads as one and is found nowhere in the XML.
    NodeFS.writeFileSync(
      NodePath.join(w.copy, "split.docx"),
      await docxOf(paragraph(person.slice(0, 8), person.slice(8))),
    );
    const report = await w.back();

    expect(report.applied).toEqual([{ kind: "created", real: "letter.docx" }]);
    const zip = await JSZip.loadAsync(NodeFS.readFileSync(NodePath.join(w.real, "letter.docx")));
    const text = (await zip.file("word/document.xml")?.async("string")) ?? "";
    expect(text).toContain(`Dear ${NAME} &amp; family`);
    expect(text).not.toContain(person);
    expect(report.held).toMatchObject([{ copy: "split.docx", reason: "standInLeft" }]);
    expect(NodeFS.existsSync(NodePath.join(w.real, "split.docx"))).toBe(false);
  });

  it("does not delete the real folder's files when the copy has been emptied", async () => {
    using w = world();
    for (let index = 0; index < 30; index += 1) w.put(`file-${index}.txt`, "x\n");
    await w.sync();

    for (const name of NodeFS.readdirSync(w.copy)) NodeFS.rmSync(NodePath.join(w.copy, name));
    const report = await w.back();

    expect(report.applied).toEqual([]);
    expect(report.held).toHaveLength(30);
    expect(NodeFS.readdirSync(w.real)).toHaveLength(30);
    NodeFS.rmSync(w.copy, { recursive: true });
    await expect(w.back()).rejects.toThrow(/nothing was carried to the real folder/u);
  });
});

describe("restoring an edit", () => {
  it("finds what a copy replaced and puts back exactly the text it was made from", () => {
    const real = "a  Marta\tKowalczyk\r\nb é 🙂 x\rlast";
    const copy = "a  DOE_PERSON_ABCDE\r\nb é 🙂 x\rlast";
    const segments = segmentsBetween(real, copy) ?? [];
    expect(applySegments(real, segments)).toBe(copy);
    expect(restoreEdit(real, segments, copy, String)).toEqual({ ok: true, text: real });
    expect(restoreEdit(real, segments, `new\n${copy}!`, String)).toEqual({
      ok: true,
      text: `new\n${real}!`,
    });
  });

  it("restores a stand-in the agent wrote in a new place from the vault", () => {
    const real = "Client: Marta Kowalczyk\n";
    const segments = segmentsBetween(real, "Client: DOE_PERSON_ABCDE\n") ?? [];
    const unmask = (text: string) => text.replaceAll("DOE_PERSON_ABCDE", "Marta Kowalczyk");
    expect(
      restoreEdit(real, segments, "Client: DOE_PERSON_ABCDE\nCc: DOE_PERSON_ABCDE\n", unmask),
    ).toEqual({ ok: true, text: "Client: Marta Kowalczyk\nCc: Marta Kowalczyk\n" });
  });
});

describe("confinement", () => {
  it("places a path where the file system resolves it", () => {
    using w = world();
    NodeFS.mkdirSync(w.copy);
    NodeFS.writeFileSync(NodePath.join(w.real, "secret.txt"), "x");
    NodeFS.symlinkSync(NodePath.join(w.real, "secret.txt"), NodePath.join(w.copy, "link.txt"));
    NodeFS.symlinkSync(w.real, NodePath.join(w.copy, "folder-link"));

    const inside = (path: string) => isInsideCopy(w.copy, path);
    expect(
      ["notes.txt", "./a/b.txt", NodePath.join(w.copy, "new", "file.txt")].map(inside),
    ).toEqual([true, true, true]);
    expect(
      [
        NodePath.join(w.real, "secret.txt"),
        "../real/secret.txt",
        "a/../../real/secret.txt",
        "link.txt",
        "folder-link/secret.txt",
        "folder-link/not-yet.txt",
        "~/.ssh/id_rsa",
        "/",
        `${w.copy}-sibling/x`,
      ].map(inside),
    ).toEqual([false, false, false, false, false, false, false, false, false]);
  });

  it("names the person's folder in no setting, and refuses one it could not close", () => {
    const place = {
      work: "/Users/Shared/DoeDesk/1a2b3c4d/work",
      temp: "/Users/Shared/DoeDesk/1a2b3c4d/t",
    };
    const real = "/Users/someone/Clients/Marta Kowalczyk";
    const contained = { home: "/Users/Shared/DoeDesk/1a2b3c4d/h/.claude" };
    const core = makeMaskingCore({ pseudonymizer: contextWith().pseudonymizer });
    const claude = claudeCopySession(core, { ...place, real }, { platform: "darwin", contained });
    expect(JSON.stringify([claude.settings, claude.environment])).not.toContain("Marta");
    for (const elsewhere of [
      "/opt/clients/Marta Kowalczyk",
      "/data/cases",
      `${place.work}/inner`,
    ]) {
      expect(() =>
        claudeCopySession(core, { ...place, real: elsewhere }, { platform: "darwin", contained }),
      ).toThrow(CopyPlaceError);
    }
  });

  it("runs Claude Code with its own sandbox off inside the app's, and adds no network limit", () => {
    const place = {
      work: "/Users/Shared/DoeDesk/1a2b3c4d/work",
      temp: "/Users/Shared/DoeDesk/1a2b3c4d/t",
      real: "/Users/someone/Clients/case",
    };
    const home = "/Users/Shared/DoeDesk/1a2b3c4d/h/.claude";
    const core = makeMaskingCore({ pseudonymizer: contextWith().pseudonymizer });
    for (const platform of ["darwin", "linux"]) {
      const claude = claudeCopySession(core, place, { platform, contained: { home } });
      expect(claude.settings).toEqual({ sandbox: { enabled: false } });
      expect(claude.disallowedTools).toEqual([]);
      expect(claude.environment).toMatchObject({
        CLAUDE_CONFIG_DIR: home,
        CLAUDE_CODE_TMPDIR: place.temp,
      });
    }
    expect(claudeHomeInCopy(place, "darwin")).toBe(home);
    expect(claudeHomeInCopy({ work: "C:\\DoeDesk-1a2b\\c1\\work" }, "win32")).toBe(
      "C:\\DoeDesk-1a2b\\c1\\h\\.claude",
    );
  });

  it("refuses a file tool that reaches outside and an unnamed MCP server, and leaves commands to the sandbox", async () => {
    using w = world();
    NodeFS.mkdirSync(w.copy);
    const temp = NodePath.join(w.root, "t");
    const core = makeMaskingCore({ pseudonymizer: w.options.context.pseudonymizer });
    const place = { work: w.copy, temp, real: w.real };
    const decide = async (platform: string, tool_name: string, tool_input: unknown) => {
      const session = claudeCopySession(core, place, {
        platform,
        allowedMcpServers: ["office"],
        contained: { home: NodePath.join(w.root, "h", ".claude") },
      });
      const answer = await session.hooks.PreToolUse[0]?.hooks[0]?.({
        hook_event_name: "PreToolUse",
        tool_name,
        tool_input,
      });
      const decision = answer?.hookSpecificOutput as { permissionDecision?: string } | undefined;
      return decision?.permissionDecision ?? "runs";
    };

    expect(await decide("darwin", "Read", { file_path: "notes.txt" })).toBe("runs");
    expect(await decide("darwin", "Read", { file_path: NodePath.join(temp, "task.output") })).toBe(
      "runs",
    );
    expect(await decide("darwin", "Read", { file_path: NodePath.join(w.real, "x") })).toBe("deny");
    expect(await decide("darwin", "Write", { file_path: "../real/x", content: "" })).toBe("deny");
    expect(await decide("darwin", "Bash", { command: "ls" })).toBe("runs");
    // Its own sandbox is off: the whole program is in the app's, which the flag cannot leave.
    expect(await decide("linux", "Bash", { command: "ls", dangerouslyDisableSandbox: true })).toBe(
      "runs",
    );
    expect(await decide("win32", "Bash", { command: "dir" })).toBe("deny");
    expect(await decide("win32", "PowerShell", { command: "dir" })).toBe("runs");
    expect(await decide("darwin", "mcp__other__read", {})).toBe("deny");
    expect(await decide("darwin", "mcp__office__lookup", {})).toBe("runs");
  });
});

describe("what the agent is told about its folder", () => {
  it("says of the network and the shell what is true on each system", () => {
    for (const mode of ["masked", "redacted"] as const) {
      expect(copyNote(mode, false)).not.toContain("network");
      const windows = copyNote(mode, true);
      // A command in a Windows container reaches the internet: the note does not say otherwise.
      expect(windows).not.toContain("network");
      expect(windows).toContain("PowerShell tool: Bash is not available");
      expect(windows.replace(/Nothing outside[^]*$/u, "")).toBe(
        copyNote(mode, false).replace(/Nothing outside[^]*$/u, ""),
      );
    }
  });
});

describe("a Claude Code session in a Windows container", () => {
  it("keeps PowerShell, refuses Bash with the way round it, and keeps its record in the chat's home", async () => {
    using w = world();
    NodeFS.mkdirSync(w.copy);
    const core = makeMaskingCore({ pseudonymizer: w.options.context.pseudonymizer });
    const place = { work: w.copy, temp: NodePath.join(w.root, "t"), real: w.real };
    const home = NodePath.join(w.root, "h", ".claude");
    const session = claudeCopySession(core, place, { platform: "win32", contained: { home } });
    const decide = async (tool_name: string, tool_input: unknown) => {
      const answer = await session.hooks.PreToolUse[0]?.hooks[0]?.({
        hook_event_name: "PreToolUse",
        tool_name,
        tool_input,
      });
      return answer?.hookSpecificOutput as
        | { permissionDecision?: string; permissionDecisionReason?: string }
        | undefined;
    };
    expect(await decide("PowerShell", { command: "Get-ChildItem" })).toBeUndefined();
    const bash = await decide("Bash", { command: "ls" });
    expect(bash?.permissionDecision).toBe("deny");
    expect(bash?.permissionDecisionReason).toContain("PowerShell");
    expect(
      (await decide("Read", { file_path: NodePath.join(w.real, "x") }))?.permissionDecision,
    ).toBe("deny");
    // Claude Code takes PowerShell away with Bash: neither is named here.
    expect(session.disallowedTools).toEqual([]);
    expect(session.settings.sandbox.enabled).toBe(false);
    expect(session.environment).toMatchObject({ CLAUDE_CONFIG_DIR: home });
    // Only on Windows does Claude Code's own read block stay: there it was proven with PowerShell.
    expect(session.settings).toMatchObject({
      permissions: { blockReadsOutsideWorkingDirectories: true },
    });
  });
});

describe("what the person reads of a chat in a copy", () => {
  it("gives back the values and the paths of the person's own folder", async () => {
    using w = world("masked");
    w.put(`${NAME}/notes.txt`, `Client: ${NAME}\n`);
    w.put("plain.txt", "x\n");
    await w.sync();
    const person = w.vault.entries().find((entry) => entry.kind === "PERSON")?.token ?? "";
    const display = makeCopyDisplay({
      vault: w.vault,
      work: w.copy,
      real: w.real,
      manifest: readManifest(w.options.stateDir),
      restoreStandIns: true,
    });

    // The person's paths are given back as their system writes them, however the tool wrote its own.
    expect(display.text(`Read ${w.copy}/${person}/notes.txt and ${w.copy}/plain.txt`)).toBe(
      `Read ${NodePath.join(w.real, NAME, "notes.txt")} and ${NodePath.join(w.real, "plain.txt")}`,
    );
    expect(display.deep({ path: `${person}/notes.txt`, lines: [`Dear ${person},`] })).toEqual({
      path: `${NAME}/notes.txt`,
      lines: [`Dear ${NAME},`],
    });
    expect(display.standIns(`${person} and ${person} and DOE_PERSON_ZZZZZ`)).toEqual([person]);
  });

  it("knows the stand-ins of a PDF by the reply that writes them, as its manifest holds none", async () => {
    // A PDF's copy is pictures of its pages with the stand-in painted on: no text records it.
    const words = ["Contract", "of", "Marta", "Kowalczyk"].map((text, index) => ({
      text,
      x: 60 + index * 150,
      y: 80,
      width: 130,
      height: 22,
    }));
    const pdfOf = async () => {
      const builder = new PagePdfBuilder();
      await builder.addPage(paintPage(1000, 600, words), 1000, 600);
      return builder.finish();
    };
    for (const mode of ["masked", "redacted"] as const) {
      using w = world(mode, [NAME], { reader: plantedReader(1000, words) });
      w.put("contract.pdf", await pdfOf());
      await w.sync();
      const manifest = readManifest(w.options.stateDir);
      const entry = manifest?.entries.find((candidate) => candidate.real === "contract.pdf");
      expect(entry).toMatchObject({ kind: "file", copy: "contract.pdf" });
      expect(entry?.withheld).toBeUndefined();
      expect(entry?.segments).toBeUndefined();
      const display = makeCopyDisplay({
        vault: w.vault,
        work: w.copy,
        real: w.real,
        manifest,
        restoreStandIns: mode === "masked",
      });
      if (mode === "redacted") {
        // Nothing is turned back in a redacted chat, so no stand-in is one the person reads.
        expect(w.vault.entries()).toEqual([]);
        expect(display.standIns(`The contract is with ${STAND_IN}.`)).toEqual([]);
        continue;
      }
      const [person] = w.vault.entries();
      expect(person).toMatchObject({ kind: "PERSON", value: NAME, surfaces: [NAME] });
      const reply = `The contract in **contract.pdf** is with \`${person?.token}\`.`;
      expect(display.standIns(reply)).toEqual([person?.token]);
      expect(display.text(reply)).toBe(`The contract in **contract.pdf** is with \`${NAME}\`.`);
    }
  });

  it("gives back a Windows path however the copy's was written", () => {
    using w = world("masked");
    const display = makeCopyDisplay({
      vault: w.vault,
      work: "C:\\DoeDesk-1a2b3c4d\\9f8e7d6c\\work",
      real: "D:\\Clients\\Case 12",
      manifest: {
        ...(readManifest(w.options.stateDir) ?? { entries: [] }),
        entries: [{ real: "Sara/notes.txt", copy: "DOE_PERSON_AAAAA/notes.txt" }],
      } as never,
      restoreStandIns: false,
    });
    expect(display.text("In C:\\DoeDesk-1a2b3c4d\\9f8e7d6c\\work\\plain.txt")).toBe(
      "In D:\\Clients\\Case 12\\plain.txt",
    );
    expect(display.text("cwd C:\\DoeDesk-1a2b3c4d\\9f8e7d6c\\work")).toBe(
      "cwd D:\\Clients\\Case 12",
    );
    // A link the agent wrote, and the same path inside JSON.
    expect(display.text("[x](/C:/DoeDesk-1a2b3c4d/9f8e7d6c/work/sub/plain.txt:4)")).toBe(
      "[x](/D:/Clients/Case 12/sub/plain.txt:4)",
    );
    expect(display.text('{"p":"C:\\\\DoeDesk-1a2b3c4d\\\\9f8e7d6c\\\\work\\\\plain.txt"}')).toBe(
      '{"p":"D:\\\\Clients\\\\Case 12\\\\plain.txt"}',
    );
    expect(display.text("c:\\doedesk-1a2b3c4d\\9f8e7d6c\\work\\DOE_PERSON_AAAAA\\notes.txt")).toBe(
      "D:\\Clients\\Case 12\\Sara\\notes.txt",
    );
    // Another chat's copy is not this one's.
    expect(display.text("C:\\DoeDesk-1a2b3c4d\\00000000\\work\\x")).toBe(
      "C:\\DoeDesk-1a2b3c4d\\00000000\\work\\x",
    );
  });

  it("turns a redacted name back by the copy's own table, and leaves a made-up stand-in", async () => {
    using w = world("redacted");
    w.put(`${NAME}.txt`, "x\n");
    await w.sync();
    const display = makeCopyDisplay({
      vault: w.vault,
      work: w.copy,
      real: w.real,
      manifest: readManifest(w.options.stateDir),
      restoreStandIns: false,
    });
    expect(display.text(`Edited ${w.copy}/REDACTED.txt (REDACTED.txt), DOE_PERSON_ABCDE`)).toBe(
      `Edited ${NodePath.join(w.real, `${NAME}.txt`)} (${NAME}.txt), DOE_PERSON_ABCDE`,
    );
  });

  it("masks what the person types for the chat's mode, and refuses what it cannot check", async () => {
    const { pseudonymizer } = contextWith([NAME]);
    const masked = await maskForCopy(pseudonymizer, "masked", `Write to ${NAME}.`);
    expect(masked.text).toMatch(/^Write to DOE_PERSON_[A-Z2-9]{5}\.$/u);
    expect(masked.standIns).toHaveLength(1);
    expect((await maskForCopy(pseudonymizer, "redacted", `Write to ${NAME}.`)).text).toBe(
      "Write to [REDACTED].",
    );
    const offline = new Pseudonymizer(new Vault(), {
      detect: () => Promise.reject(new DetectorUnavailableError("Detection is offline.")),
    });
    await expect(maskForCopy(offline, "masked", "hello")).rejects.toThrow(
      /nothing left this device\. Detection is offline\./u,
    );
  });
});

describe("Windows file handling", () => {
  it.each([
    ["CON.txt", "_CON.txt"],
    ["NUL", "_NUL"],
    ["com¹.log", "_com¹.log"],
    ["مستند  ", "_مستند"],
    ["مستند.", "_مستند"],
    ["مستند.docx", "مستند.docx"],
    ["report.txt:stream", "_report.txt_stream"],
  ])("turns the name %s into %s", (name, expected) => {
    expect(windowsCopyName(name)).toBe(expected);
  });

  it("brings CRLF text back with its stand-in restored", async () => {
    using w = world();
    w.put("مستند.txt", `For ${NAME}\r\nFirst line\r\n`);
    await w.sync();
    const masked = w.inCopy(w.copyOf("مستند.txt"));
    expect(masked).not.toContain(NAME);
    expect(masked.match(/\r\n/gu)).toHaveLength(2);
    NodeFS.writeFileSync(
      NodePath.join(w.copy, w.copyOf("مستند.txt")),
      masked.replace("First", "Second"),
    );
    expect((await w.back()).held).toEqual([]);
    expect(w.inReal("مستند.txt")).toBe(`For ${NAME}\r\nSecond line\r\n`);
  });

  // Only Windows creates and enforces a DACL here.
  it.skipIf(!windowsFileSystem)(
    "creates a private copy root and refuses a pre-existing inherited ACL",
    () => {
      using w = world();
      const root = NodePath.join(w.root, "private");
      expect(NodeFS.statSync(newCopyPlace(root).work).isDirectory()).toBe(true);
      expect(NodeFS.statSync(newCopyPlace(root).work).isDirectory()).toBe(true);
      expect(() => newCopyPlace(w.real)).toThrow(/only your Windows account/u);
      expect(NodeFS.readdirSync(w.real)).toEqual([]);
    },
  );

  const builtLauncher = ["x86_64-pc-windows-msvc", "x86_64-pc-windows-gnu"]
    .map((target) =>
      NodePath.resolve(
        import.meta.dirname,
        "../../../../native/confine/target",
        target,
        "release",
        "doedesk-confine.exe",
      ),
    )
    .find((path) => NodeFS.existsSync(path));

  it.skipIf(!windowsFileSystem || builtLauncher === undefined)(
    "creates a private copy root with the launcher and refuses a pre-existing inherited ACL",
    () => {
      using w = world();
      // Its own check refuses a short name: Windows names the folder by its long one.
      const root = NodePath.join(NodeFS.realpathSync.native(w.root), "private");
      expect(NodeFS.statSync(newCopyPlace(root, undefined, builtLauncher).work).isDirectory()).toBe(
        true,
      );
      expect(NodeFS.statSync(newCopyPlace(root, undefined, builtLauncher).work).isDirectory()).toBe(
        true,
      );
      const real = NodeFS.realpathSync.native(w.real);
      expect(() => newCopyPlace(real, undefined, builtLauncher)).toThrow(
        /only your Windows account/u,
      );
      expect(NodeFS.readdirSync(w.real)).toEqual([]);
    },
  );

  it.skipIf(windowsFileSystem)("asks the launcher, not PowerShell, when there is one", () => {
    using w = world();
    const asked = NodePath.join(w.root, "asked");
    const launcher = NodePath.join(w.root, "launcher");
    NodeFS.writeFileSync(launcher, `#!/bin/sh\nprintf '%s\\n' "$@" > '${asked}'\n`, {
      mode: 0o700,
    });
    ensurePrivateWindowsCopyRoot("C:\\DoeDesk-0a1b2c3d", launcher);
    expect(NodeFS.readFileSync(asked, "utf8")).toBe("ensure-root\nC:\\DoeDesk-0a1b2c3d\n");
    NodeFS.writeFileSync(launcher, "#!/bin/sh\nexit 125\n", { mode: 0o700 });
    expect(() => ensurePrivateWindowsCopyRoot("C:\\DoeDesk-0a1b2c3d", launcher)).toThrow(
      /only your Windows account/u,
    );
  });

  // The lookup must run against a case-insensitive Windows volume.
  it.skipIf(!windowsFileSystem)("copies one long Arabic path for multiple casings", async () => {
    using w = world();
    const folder = `ملفات-${"directory/".repeat(25)}`;
    const path = `${folder}Record.txt`;
    w.put(path, `For ${NAME}`);
    expect(NodePath.join(w.real, path).length).toBeGreaterThan(260);
    await syncCopy({ ...w.options, selection: [path, path.toUpperCase()] });
    expect(w.tree()).toEqual([path]);
    expect(w.inCopy(path)).not.toContain(NAME);
  });

  // Read-only attributes and exclusive share modes are Windows filesystem behavior.
  it.skipIf(!windowsFileSystem)(
    "holds edits while the original is read-only or exclusively open",
    async () => {
      using w = world();
      w.put("تقرير.txt", `For ${NAME}\r\n`);
      await w.sync();
      const real = NodePath.join(w.real, "تقرير.txt");
      const copy = NodePath.join(w.copy, w.copyOf("تقرير.txt"));
      const restored = `Edited for ${NAME}\r\n`;
      const edit = w.inCopy(w.copyOf("تقرير.txt")).replace("For", "Edited for");
      NodeFS.writeFileSync(copy, edit);
      NodeFS.chmodSync(real, 0o444);
      try {
        const report = await w.back();
        expect(report.applied).toEqual([]);
        expect(report.held).toMatchObject([{ kind: "edited", reason: "unwritable" }]);
        expect(w.inReal("تقرير.txt")).toBe(`For ${NAME}\r\n`);
        expect(NodeFS.statSync(real).mode & 0o200).toBe(0);
      } finally {
        NodeFS.chmodSync(real, 0o644);
      }
      const source = `
      $ErrorActionPreference = 'Stop'
      $file = [IO.File]::Open($env:TEST_LOCK_FILE, 'Open', 'ReadWrite', 'None')
      try {
        [Console]::WriteLine('locked')
        [void][Console]::ReadLine()
      } finally { $file.Dispose() }
    `;
      const lock = NodeChildProcess.spawn(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-EncodedCommand",
          Buffer.from(source, "utf16le").toString("base64"),
        ],
        {
          env: { ...process.env, TEST_LOCK_FILE: real },
          stdio: ["pipe", "pipe", "inherit"],
        },
      );
      const closed = new Promise<void>((resolve, reject) => {
        lock.once("close", () => resolve());
        lock.once("error", reject);
      });
      const lines = NodeReadline.createInterface({ input: lock.stdout });
      try {
        const started = new Promise<string>((resolve) => lines.once("line", resolve));
        expect(await Promise.race([started, closed])).toBe("locked");
        expect((await w.back()).held).toMatchObject([{ kind: "edited", reason: "unwritable" }]);
        expect(NodeFS.readdirSync(w.real)).toEqual(["تقرير.txt"]);
        expect(NodeFS.readFileSync(copy, "utf8")).toBe(edit);
      } finally {
        lines.close();
        lock.stdin.end();
        await closed;
      }
      expect((await w.back()).applied).toEqual([{ kind: "edited", real: "تقرير.txt" }]);
      expect(w.inReal("تقرير.txt")).toBe(restored);
    },
  );
});
