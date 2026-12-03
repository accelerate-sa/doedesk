import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import JSZip from "jszip";
import { describe, expect, it } from "vite-plus/test";

import { readSpreadsheet } from "../deidentify/formats/spreadsheet.ts";
import { readOfficeTexts } from "../deidentify/preview.ts";
import { docxOf, paragraph, partsOf, pptxOf, xlsxOf } from "../deidentify/testkit.ts";
import { paintPage, plantedReader, pngOf } from "../redaction/testkit.ts";
import { baselinePath, newCopyPlace, readManifest, sweepCopyPlaces } from "./copy.ts";
import { mergeOfficeEdit } from "./office.ts";
import { NAME, PHONE, world } from "./testkit.ts";
import { windowsFileSystem } from "./windowsFiles.ts";
import { heldChanges, previewHeld, recoverWriteBack, SAVED_BESIDE } from "./writeBack.ts";

const personOf = (w: ReturnType<typeof world>): string =>
  w.vault.entries().find((entry) => entry.kind === "PERSON")?.token ?? "";

/** The archive with some of its parts written again, as an agent's script does it. */
const rewritten = async (
  bytes: Buffer,
  parts: Readonly<Record<string, ((before: string) => string) | Buffer | null>>,
): Promise<Buffer> => {
  const zip = await JSZip.loadAsync(bytes);
  for (const [name, change] of Object.entries(parts)) {
    if (change === null) zip.remove(name);
    else if (Buffer.isBuffer(change)) zip.file(name, change);
    else zip.file(name, change((await zip.file(name)?.async("string")) ?? ""));
  }
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
};

const bodyOf = async (path: string, bytes: Buffer): Promise<string> =>
  (await readOfficeTexts({ path, bytes }))
    .filter((part) => part.role === "body" || part.role === "slide")
    .map((part) => part.text)
    .join("\n");

const reasons = (held: ReadonlyArray<{ readonly copy: string; readonly reason: string }>) =>
  Object.fromEntries(held.map((change) => [change.copy, change.reason]));

describe("changes that wait for approval", () => {
  it("touches nothing until the person approves, file by file or all at once", async () => {
    using w = world();
    w.put("edit.txt", `Client: ${NAME}\nStatus: open\n`);
    w.put("delete.txt", "bye\n");
    w.put("rename.txt", "kept\n");
    await w.sync();
    const person = personOf(w);
    w.edit("edit.txt", `Client: ${person}\nStatus: closed\n`);
    w.edit("new.txt", `For ${person}\n`);
    NodeFS.rmSync(NodePath.join(w.copy, "delete.txt"));
    NodeFS.renameSync(NodePath.join(w.copy, "rename.txt"), NodePath.join(w.copy, "renamed.txt"));

    const report = await w.back("approval");

    expect(report.applied).toEqual([]);
    expect(report.held.map((change) => [change.kind, change.real, change.reason])).toEqual([
      ["edited", "edit.txt", "approval"],
      ["created", "new.txt", "approval"],
      ["renamed", "renamed.txt", "approval"],
      ["deleted", "delete.txt", "approval"],
    ]);
    expect(report.held.every((change) => change.appliable)).toBe(true);
    expect(report.held.find((change) => change.kind === "renamed")?.from).toBe("rename.txt");
    expect(NodeFS.readdirSync(w.real).toSorted()).toEqual(["delete.txt", "edit.txt", "rename.txt"]);
    expect(w.inReal("edit.txt")).toBe(`Client: ${NAME}\nStatus: open\n`);

    // What the person is shown has their own values in it, and no stand-in.
    const [edit, made, , removed] = report.held;
    expect(await previewHeld(w.backOptions, edit?.id ?? "")).toEqual({
      before: `Client: ${NAME}\nStatus: open\n`,
      after: `Client: ${NAME}\nStatus: closed\n`,
      truncated: false,
    });
    expect(await previewHeld(w.backOptions, made?.id ?? "")).toEqual({
      before: null,
      after: `For ${NAME}\n`,
      truncated: false,
    });
    expect(await previewHeld(w.backOptions, removed?.id ?? "")).toMatchObject({
      before: "bye\n",
      after: null,
    });
    // Looking changed nothing.
    expect(heldChanges(w.options.stateDir)).toEqual(report.held);

    const one = await w.settle([edit?.id ?? ""], "apply");
    expect(one.applied).toEqual([{ kind: "edited", real: "edit.txt" }]);
    expect(w.inReal("edit.txt")).toBe(`Client: ${NAME}\nStatus: closed\n`);
    expect(one.held.map((change) => change.reason)).toEqual(["approval", "approval", "approval"]);
    expect(NodeFS.existsSync(NodePath.join(w.real, "new.txt"))).toBe(false);

    const rest = await w.settle(
      one.held.map((change) => change.id),
      "apply",
    );
    expect(rest.held).toEqual([]);
    expect(NodeFS.readdirSync(w.real).toSorted()).toEqual(["edit.txt", "new.txt", "renamed.txt"]);
    expect(w.inReal("new.txt")).toBe(`For ${NAME}\n`);
  });

  it("goes on waiting through later turns, whatever their mode, until it is settled", async () => {
    using w = world();
    w.put("first.txt", "one\n");
    w.put("second.txt", "two\n");
    await w.sync();
    w.edit("first.txt", "one, edited\n");
    const [waiting] = (await w.back("approval")).held;

    // The next turn runs in a mode that carries its work at once, and edits both files.
    await w.sync();
    w.edit("first.txt", "one, edited twice\n");
    w.edit("second.txt", "two, edited\n");
    const next = await w.back();

    expect(next.applied).toEqual([{ kind: "edited", real: "second.txt" }]);
    expect(next.held).toEqual([waiting]);
    expect(w.inReal("first.txt")).toBe("one\n");

    // Discarded: the person's own file is the agent's copy again.
    expect((await w.settle([waiting?.id ?? ""], "discard")).held).toEqual([]);
    await w.sync();
    expect(w.inCopy("first.txt")).toBe("one\n");
    expect(await w.back()).toEqual({ applied: [], held: [] });
  });

  it("holds what a turn that was stopped left behind, for the person to look at", async () => {
    using w = world();
    w.put("notes.txt", "one\n");
    await w.sync();
    w.edit("notes.txt", "two\n");

    const report = await w.back("interrupted");

    expect(report.held).toMatchObject([{ reason: "interrupted", appliable: true, savable: true }]);
    expect(w.inReal("notes.txt")).toBe("one\n");
  });
});

describe("a real file that is not what the agent was given", () => {
  it("is kept when it changed, and the person chooses between the two versions", async () => {
    using w = world();
    for (const name of ["keep.txt", "take.txt", "both.txt"]) w.put(name, `Client: ${NAME}\n`);
    await w.sync();
    const person = personOf(w);
    for (const name of ["keep.txt", "take.txt", "both.txt"]) {
      w.put(name, `Client: ${NAME}\nThe person's line\n`);
      w.edit(name, `Client: ${person}\nThe agent's line\n`);
    }

    const { applied, held } = await w.back();

    expect(applied).toEqual([]);
    expect(held.map((change) => change.reason)).toEqual(Array(3).fill("changedUnderneath"));
    expect(held.every((change) => change.appliable && change.savable)).toBe(true);
    const id = (name: string) => held.find((change) => change.real === name)?.id ?? "";

    await w.settle([id("keep.txt")], "discard");
    await w.settle([id("take.txt")], "apply");
    const saved = await w.settle([id("both.txt")], "saveAsNew");

    expect(w.inReal("keep.txt")).toBe(`Client: ${NAME}\nThe person's line\n`);
    expect(w.inReal("take.txt")).toBe(`Client: ${NAME}\nThe agent's line\n`);
    expect(w.inReal("both.txt")).toBe(`Client: ${NAME}\nThe person's line\n`);
    expect(saved.applied).toEqual([{ kind: "created", real: `both (${SAVED_BESIDE}).txt` }]);
    expect(w.inReal(`both (${SAVED_BESIDE}).txt`)).toBe(`Client: ${NAME}\nThe agent's line\n`);
    expect(saved.held).toEqual([]);
    // The copy follows the person's folder again, and nothing is found a second time.
    await w.sync();
    expect(w.inCopy("both.txt")).toBe(`Client: ${person}\nThe person's line\n`);
    expect(await w.back()).toEqual({ applied: [], held: [] });
  });

  it("is not written where the file was deleted, renamed or replaced by a folder", async () => {
    using w = world();
    for (const name of ["deleted.txt", "renamed.txt", "folder.txt"]) w.put(name, "one\n");
    await w.sync();
    NodeFS.rmSync(NodePath.join(w.real, "deleted.txt"));
    NodeFS.renameSync(NodePath.join(w.real, "renamed.txt"), NodePath.join(w.real, "moved.txt"));
    NodeFS.rmSync(NodePath.join(w.real, "folder.txt"));
    NodeFS.mkdirSync(NodePath.join(w.real, "folder.txt"));
    for (const name of ["deleted.txt", "renamed.txt", "folder.txt"]) w.edit(name, "the agent's\n");

    const { applied, held } = await w.back();

    expect(applied).toEqual([]);
    expect(reasons(held)).toEqual({
      "deleted.txt": "removedUnderneath",
      "renamed.txt": "removedUnderneath",
      "folder.txt": "replacedUnderneath",
    });
    expect(NodeFS.readdirSync(w.real).toSorted()).toEqual(["folder.txt", "moved.txt"]);
    const id = (name: string) => held.find((change) => change.real === name)?.id ?? "";

    // The person has the agent's version put back where the file was, and saved beside the folder.
    await w.settle([id("deleted.txt")], "apply");
    await w.settle([id("folder.txt")], "saveAsNew");
    expect(w.inReal("deleted.txt")).toBe("the agent's\n");
    expect(w.inReal(`folder (${SAVED_BESIDE}).txt`)).toBe("the agent's\n");
    expect(NodeFS.statSync(NodePath.join(w.real, "folder.txt")).isDirectory()).toBe(true);
    expect(w.inReal("moved.txt")).toBe("one\n");
  });

  it("is not replaced by a new file of the same name, on a disk that tells case or does not", async () => {
    using w = world();
    w.put("given.txt", "given\n");
    w.put("notes.txt", "the person's notes\n");
    w.put("Summary.txt", "the person's summary\n");
    // The agent is given one file, and knows nothing of the others.
    await w.sync();
    NodeFS.rmSync(NodePath.join(w.copy, "notes.txt"));
    NodeFS.rmSync(NodePath.join(w.copy, "Summary.txt"));
    const options = { ...w.options, selection: ["given.txt"] };
    const { syncCopy } = await import("./copy.ts");
    NodeFS.rmSync(w.options.stateDir, { recursive: true });
    NodeFS.rmSync(w.copy, { recursive: true });
    await syncCopy(options);
    w.edit("notes.txt", "the agent's notes\n");
    w.edit("summary.txt", "the agent's summary\n");
    const insensitive = NodeFS.existsSync(NodePath.join(w.real, "SUMMARY.TXT"));

    const { held } = await w.back();

    expect(w.inReal("notes.txt")).toBe("the person's notes\n");
    expect(w.inReal("Summary.txt")).toBe("the person's summary\n");
    expect(held.find((change) => change.copy === "notes.txt")).toMatchObject({
      reason: "nameTaken",
      kind: "created",
      appliable: true,
      savable: true,
    });
    // Where `Summary` and `summary` are one name, the second is the person's file too.
    expect(held.some((change) => change.copy === "summary.txt")).toBe(insensitive);
    if (!insensitive) expect(w.inReal("summary.txt")).toBe("the agent's summary\n");

    const saved = await w.settle(
      held.map((change) => change.id),
      "saveAsNew",
    );
    expect(saved.held).toEqual([]);
    expect(w.inReal(`notes (${SAVED_BESIDE}).txt`)).toBe("the agent's notes\n");
    expect(w.inReal("notes.txt")).toBe("the person's notes\n");
  });

  it("follows a rename that only changes case, and one onto a file the agent took away", async () => {
    using w = world();
    w.put("report.txt", "report\n");
    w.put("draft.txt", "draft\n");
    w.put("final.txt", "the person's final\n");
    await w.sync();
    NodeFS.renameSync(NodePath.join(w.copy, "report.txt"), NodePath.join(w.copy, "Report.txt"));
    NodeFS.rmSync(NodePath.join(w.copy, "final.txt"));
    NodeFS.renameSync(NodePath.join(w.copy, "draft.txt"), NodePath.join(w.copy, "final.txt"));

    const { applied, held } = await w.back();

    expect(applied).toContainEqual({ kind: "renamed", real: "Report.txt", from: "report.txt" });
    expect(NodeFS.readdirSync(w.real)).toContain("Report.txt");
    // `final.txt` in the copy holds what `draft.txt` held: an edit of the person's `final.txt`.
    expect(w.inReal("final.txt")).toBe("draft\n");
    expect(held).toEqual([]);
    expect(NodeFS.existsSync(NodePath.join(w.real, "draft.txt"))).toBe(false);
  });

  it("holds a rename onto a file the agent was not given, and puts the name back on discard", async () => {
    using w = world();
    w.put("draft.txt", "draft\n");
    w.put("final.txt", "the person's final\n");
    await w.sync();
    NodeFS.rmSync(w.options.stateDir, { recursive: true });
    NodeFS.rmSync(w.copy, { recursive: true });
    const { syncCopy } = await import("./copy.ts");
    await syncCopy({ ...w.options, selection: ["draft.txt"] });
    NodeFS.renameSync(NodePath.join(w.copy, "draft.txt"), NodePath.join(w.copy, "final.txt"));

    const { applied, held } = await w.back();

    expect(applied).toEqual([]);
    expect(held).toMatchObject([
      {
        kind: "renamed",
        real: "final.txt",
        from: "draft.txt",
        reason: "nameTaken",
        appliable: false,
      },
    ]);
    expect(w.inReal("final.txt")).toBe("the person's final\n");
    expect(w.inReal("draft.txt")).toBe("draft\n");

    await w.settle([held[0]?.id ?? ""], "discard");
    expect(w.tree()).toEqual(["draft.txt"]);
  });

  it("carries an edit and a rename of a file whose own name held a personal name", async () => {
    using w = world();
    w.put(`${NAME} statement.txt`, `Client: ${NAME}\n`);
    w.put(`${NAME} letter.txt`, "Dear client\n");
    await w.sync();
    const person = personOf(w);
    expect(w.tree()).toEqual([`${person} letter.txt`, `${person} statement.txt`]);
    w.edit(`${person} statement.txt`, `Client: ${person}\nPhone: ${PHONE}\n`);
    NodeFS.renameSync(
      NodePath.join(w.copy, `${person} letter.txt`),
      NodePath.join(w.copy, `Letter to ${person}.txt`),
    );

    const { applied, held } = await w.back();

    expect(held).toEqual([]);
    expect(applied).toEqual([
      { kind: "edited", real: `${NAME} statement.txt` },
      { kind: "renamed", real: `Letter to ${NAME}.txt`, from: `${NAME} letter.txt` },
    ]);
    expect(w.inReal(`${NAME} statement.txt`)).toBe(`Client: ${NAME}\nPhone: ${PHONE}\n`);
    expect(NodeFS.readdirSync(w.real).toSorted()).toEqual([
      `Letter to ${NAME}.txt`,
      `${NAME} statement.txt`,
    ]);
  });

  it("follows no link out of either folder", async () => {
    using w = world();
    const outside = NodePath.join(w.root, "outside");
    NodeFS.mkdirSync(outside);
    NodeFS.writeFileSync(NodePath.join(outside, "secret.txt"), "outside the folder\n");
    w.put("linked.txt", "one\n");
    w.put("swapped.txt", "one\n");
    w.put("out/keep.txt", "one\n");
    await w.sync();
    // The agent puts a link where a file was; the person's file becomes a link; and a folder of
    // theirs becomes a link to a place outside.
    NodeFS.rmSync(NodePath.join(w.copy, "linked.txt"));
    NodeFS.symlinkSync(NodePath.join(outside, "secret.txt"), NodePath.join(w.copy, "linked.txt"));
    NodeFS.rmSync(NodePath.join(w.real, "swapped.txt"));
    NodeFS.symlinkSync(NodePath.join(outside, "secret.txt"), NodePath.join(w.real, "swapped.txt"));
    w.edit("swapped.txt", "the agent's\n");
    NodeFS.rmSync(NodePath.join(w.real, "out"), { recursive: true });
    NodeFS.symlinkSync(outside, NodePath.join(w.real, "out"));
    w.edit("out/new.txt", "the agent's new file\n");
    w.edit("out/keep.txt", "the agent's edit\n");

    const { applied, held } = await w.back();

    expect(applied).toEqual([]);
    expect(reasons(held)).toEqual({
      "linked.txt": "linkOut",
      "swapped.txt": "replacedUnderneath",
      "out/new.txt": "outsideFolder",
      "out/keep.txt": "outsideFolder",
    });
    expect(NodeFS.readdirSync(outside)).toEqual(["secret.txt"]);
    expect(NodeFS.readFileSync(NodePath.join(outside, "secret.txt"), "utf8")).toBe(
      "outside the folder\n",
    );
    expect(w.inReal("linked.txt")).toBe("one\n");
  });

  it("waits while a file is open in Office, read-only, or its folder cannot be reached", async () => {
    using w = world();
    w.put("open.docx", await docxOf(paragraph("Clause one")));
    w.put("locked.txt", "one\n");
    w.put("closed/inside.txt", "one\n");
    await w.sync();
    w.edit(
      "open.docx",
      await rewritten(w.bytesInCopy("open.docx"), {
        "word/document.xml": (xml) => xml.replace("Clause one", "Clause one, tightened"),
      }),
    );
    w.edit("locked.txt", "two\n");
    // Windows has no read-only folder: only an access list closes one there.
    const closedFolder = !windowsFileSystem;
    if (closedFolder) w.edit("closed/new.txt", "new\n");
    // Word leaves a small file beside one it has open.
    w.put("~$open.docx", "lock");
    NodeFS.chmodSync(NodePath.join(w.real, "locked.txt"), 0o444);
    NodeFS.chmodSync(NodePath.join(w.real, "closed"), 0o555);

    const { applied, held } = await w.back();

    expect(applied).toEqual([]);
    expect(reasons(held)).toEqual({
      "open.docx": "openElsewhere",
      "locked.txt": "unwritable",
      ...(closedFolder ? { "closed/new.txt": "unwritable" } : {}),
    });
    expect(held.every((change) => change.appliable)).toBe(true);
    expect(w.inReal("locked.txt")).toBe("one\n");
    // Nothing half-written is left beside the files.
    expect(NodeFS.readdirSync(NodePath.join(w.real, "closed"))).toEqual(["inside.txt"]);

    // The file is closed, the others made writable, and the person applies.
    NodeFS.rmSync(NodePath.join(w.real, "~$open.docx"));
    NodeFS.chmodSync(NodePath.join(w.real, "locked.txt"), 0o644);
    NodeFS.chmodSync(NodePath.join(w.real, "closed"), 0o755);
    const settled = await w.settle(
      held.map((change) => change.id),
      "apply",
    );
    expect(settled.held).toEqual([]);
    expect(w.inReal("locked.txt")).toBe("two\n");
    if (closedFolder) expect(w.inReal("closed/new.txt")).toBe("new\n");
    expect(await bodyOf("open.docx", w.bytesInReal("open.docx"))).toContain("tightened");
  });

  // On Windows a program may hold a file open for itself alone, and then no other can read it:
  // `copy.test.ts` opens one so for real. A file nobody may read stands in for it here.
  it.skipIf(windowsFileSystem || NodeOS.userInfo().uid === 0)(
    "waits on a file that cannot be read, and carries the rest",
    async () => {
      using w = world();
      for (const name of ["edit.txt", "delete.txt", "rename.txt", "free.txt"]) w.put(name, "one\n");
      w.put("rename.txt", "to be renamed\n");
      await w.sync();
      w.edit("edit.txt", "two\n");
      w.edit("free.txt", "two\n");
      NodeFS.rmSync(NodePath.join(w.copy, "delete.txt"));
      NodeFS.renameSync(NodePath.join(w.copy, "rename.txt"), NodePath.join(w.copy, "renamed.txt"));
      const inUse = ["edit.txt", "delete.txt", "rename.txt"];
      for (const name of inUse) NodeFS.chmodSync(NodePath.join(w.real, name), 0o000);

      const { applied, held } = await w.back();

      expect(applied).toEqual([{ kind: "edited", real: "free.txt" }]);
      expect(held.map(({ kind, reason, appliable }) => ({ kind, reason, appliable }))).toEqual([
        { kind: "edited", reason: "unwritable", appliable: true },
        { kind: "renamed", reason: "unwritable", appliable: true },
        { kind: "deleted", reason: "unwritable", appliable: true },
      ]);
      expect(NodeFS.readdirSync(w.real).toSorted()).toEqual([
        "delete.txt",
        "edit.txt",
        "free.txt",
        "rename.txt",
      ]);

      // The other program closes them, and the person applies.
      for (const name of inUse) NodeFS.chmodSync(NodePath.join(w.real, name), 0o644);
      const settled = await w.settle(
        held.map((change) => change.id),
        "apply",
      );
      expect(settled.held).toEqual([]);
      expect(NodeFS.readdirSync(w.real).toSorted()).toEqual([
        "edit.txt",
        "free.txt",
        "renamed.txt",
      ]);
      expect(w.inReal("edit.txt")).toBe("two\n");
      expect(w.inReal("renamed.txt")).toBe("to be renamed\n");
    },
  );

  it("holds everything while the folder is away, and loses nothing when it is back", async () => {
    using w = world();
    w.put("notes.txt", "one\n");
    await w.sync();
    w.edit("notes.txt", "two\n");
    w.edit("new.txt", "new\n");
    // A network drive that dropped: the folder is not there.
    const away = NodePath.join(w.root, "away");
    NodeFS.renameSync(w.real, away);

    const { applied, held } = await w.back();

    expect(applied).toEqual([]);
    expect(held.map((change) => change.reason)).toEqual(["unwritable", "unwritable"]);
    expect(NodeFS.existsSync(w.real)).toBe(false);

    NodeFS.renameSync(away, w.real);
    const again = await w.back();
    expect(again.held).toEqual([]);
    expect(w.inReal("notes.txt")).toBe("two\n");
    expect(w.inReal("new.txt")).toBe("new\n");
  });

  it("holds the second of two chats that changed the same file", async () => {
    using first = world();
    first.put("contract.txt", `Party: ${NAME}\nTerm: one year\n`);
    const second = world("masked", [NAME], { root: first.root });
    await first.sync();
    await second.sync();
    first.edit("contract.txt", first.inCopy("contract.txt").replace("one year", "two years"));
    second.edit("contract.txt", second.inCopy("contract.txt").replace("Party", "Client"));

    expect((await first.back()).applied).toEqual([{ kind: "edited", real: "contract.txt" }]);
    const { applied, held } = await second.back();

    expect(applied).toEqual([]);
    expect(held).toMatchObject([{ real: "contract.txt", reason: "changedUnderneath" }]);
    expect(first.inReal("contract.txt")).toBe(`Party: ${NAME}\nTerm: two years\n`);
    // The second chat's version is kept until the person decides, and can be saved beside.
    const saved = await second.settle([held[0]?.id ?? ""], "saveAsNew");
    expect(first.inReal(saved.applied[0]?.real ?? "")).toBe(`Client: ${NAME}\nTerm: one year\n`);
    // The first chat sees the new file as one it was not given, and its own copy is as it was.
    await first.sync();
    expect(await first.back()).toEqual({ applied: [], held: [] });
  });
});

describe("an Office file the agent edited", () => {
  const STYLES =
    '<?xml version="1.0"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:styleId="Clause"/></w:styles>';
  const COMMENTS = (author: string) =>
    `<?xml version="1.0"?><w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="1" w:author="${author}"><w:p><w:r><w:t>Check with ${author}</w:t></w:r></w:p></w:comment></w:comments>`;
  const TRACKED =
    '<w:p><w:ins w:id="7" w:author="Reviewer"><w:r><w:t>inserted under review</w:t></w:r></w:ins></w:p>';

  it("carries a Word edit with every stand-in turned back, and keeps what it did not touch", async () => {
    const picture = await pngOf(paintPage(60, 20, []));
    using w = world("masked", [NAME], { reader: plantedReader(60, []) });
    const original = await docxOf(
      // The name is typed in two runs, as Word splits a word it marked.
      `${paragraph("Between ", "Marta ", "Kowalczyk and the firm.")}${paragraph("Clause 3: the term is one year, which may be extended.")}${TRACKED}`,
      {
        "word/styles.xml": STYLES,
        "word/comments.xml": COMMENTS(NAME),
        "word/media/image1.png": picture,
      },
    );
    w.put("contract.docx", original);
    await w.sync();
    const person = personOf(w);
    const copy = w.bytesInCopy("contract.docx");
    expect(await bodyOf("contract.docx", copy)).toContain(`Between ${person} and the firm.`);
    expect(
      NodeFS.existsSync(
        baselinePath(
          w.options.stateDir,
          readManifest(w.options.stateDir)?.entries.find((entry) => entry.real === "contract.docx")
            ?.copyHash ?? "",
        ),
      ),
    ).toBe(true);

    // The agent tightens clause 3 and names the person in it, in the body only.
    w.edit(
      "contract.docx",
      await rewritten(copy, {
        "word/document.xml": (xml) =>
          xml.replace(
            "Clause 3: the term is one year, which may be extended.",
            `Clause 3: the term is one year. ${person} may extend it.`,
          ),
      }),
    );
    const report = await w.back();

    expect(report).toEqual({ applied: [{ kind: "edited", real: "contract.docx" }], held: [] });
    const written = w.bytesInReal("contract.docx");
    const body = await bodyOf("contract.docx", written);
    expect(body).toContain(`Between ${NAME} and the firm.`);
    expect(body).toContain(`Clause 3: the term is one year. ${NAME} may extend it.`);
    expect(body).toContain("inserted under review");
    expect(body).not.toContain("DOE_");
    const before = await partsOf(original);
    const after = await partsOf(written);
    // Styles, comments, properties and the picture are the person's own, byte for byte.
    for (const name of ["word/styles.xml", "word/comments.xml", "docProps/core.xml"]) {
      expect(after.get(name)).toBe(before.get(name));
    }
    expect((after.get("word/media/image1.png") as Buffer).equals(picture)).toBe(true);
    expect(String(after.get("word/document.xml"))).toContain(
      '<w:ins w:id="7" w:author="Reviewer">',
    );

    // Carried: the next turn starts from the two files as they are, and edits again.
    expect(await w.sync()).toMatchObject({ deidentified: 0, conflicts: [] });
    w.edit(
      "contract.docx",
      await rewritten(w.bytesInCopy("contract.docx"), {
        "word/document.xml": (xml) => xml.replace("one year", "two years"),
      }),
    );
    expect((await w.back()).held).toEqual([]);
    const second = await bodyOf("contract.docx", w.bytesInReal("contract.docx"));
    expect(second).toContain(`Clause 3: the term is two years. ${NAME} may extend it.`);
    expect(second).toContain(`Between ${NAME} and the firm.`);
  });

  it("carries a PowerPoint and an Excel edit the same way", async () => {
    const picture = await pngOf(paintPage(60, 20, []));
    using w = world("masked", [NAME], { reader: plantedReader(60, []) });
    w.put(
      "deck.pptx",
      await pptxOf([[[`Prepared for ${NAME}`], ["Revenue grew"]]], [[["Speaker notes"]]], {
        "ppt/media/image1.png": picture,
      }),
    );
    w.put(
      "payroll.xlsx",
      await xlsxOf({
        Staff: [
          ["Name", "Salary"],
          [NAME, 4200],
          ["Total", { formula: "SUM(B2:B2)", value: "4200" }],
        ],
      }),
    );
    await w.sync();
    const person = personOf(w);
    expect(await bodyOf("deck.pptx", w.bytesInCopy("deck.pptx"))).toContain(
      `Prepared for ${person}`,
    );

    w.edit(
      "deck.pptx",
      await rewritten(w.bytesInCopy("deck.pptx"), {
        "ppt/slides/slide1.xml": (xml) => xml.replace("Revenue grew", "Revenue grew by a fifth"),
      }),
    );
    // The agent raises the salary, and writes a note with the person's stand-in in a new cell.
    w.edit(
      "payroll.xlsx",
      await rewritten(w.bytesInCopy("payroll.xlsx"), {
        "xl/worksheets/sheet1.xml": (xml) =>
          xml.replace(
            "<v>4200</v></c></row>",
            '<v>4500</v></c><c r="C2" t="inlineStr"><is><t>Raise for ' +
              person +
              "</t></is></c></row>",
          ),
      }),
    );
    const report = await w.back();

    expect(report.held).toEqual([]);
    expect(report.applied.map((change) => change.real).toSorted()).toEqual([
      "deck.pptx",
      "payroll.xlsx",
    ]);
    const deck = w.bytesInReal("deck.pptx");
    expect(await bodyOf("deck.pptx", deck)).toBe(`Prepared for ${NAME}\nRevenue grew by a fifth\n`);
    expect(((await partsOf(deck)).get("ppt/media/image1.png") as Buffer).equals(picture)).toBe(
      true,
    );
    const [sheet] = await readSpreadsheet({
      path: "payroll.xlsx",
      bytes: w.bytesInReal("payroll.xlsx"),
    });
    expect(sheet?.rows.map((row) => row.cells)).toEqual([
      ["Name", "Salary"],
      [NAME, "4500", `Raise for ${NAME}`],
      ["Total", "4200"],
    ]);
  });

  it("holds an edit of a part that had values removed, and carries one that did not", async () => {
    using w = world("redacted");
    w.put(
      "contract.docx",
      await docxOf(paragraph(`Between ${NAME} and the firm.`), {
        "word/header1.xml":
          '<?xml version="1.0"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>Draft</w:t></w:r></w:p></w:hdr>',
      }),
    );
    await w.sync();
    const copy = w.bytesInCopy("contract.docx");
    expect(await bodyOf("contract.docx", copy)).toContain("Between [REDACTED] and the firm.");

    // The header holds nothing that was removed: an edit of it is carried, the name untouched.
    w.edit(
      "contract.docx",
      await rewritten(copy, { "word/header1.xml": (xml) => xml.replace("Draft", "Final") }),
    );
    expect(await w.back()).toEqual({
      applied: [{ kind: "edited", real: "contract.docx" }],
      held: [],
    });
    const carried = w.bytesInReal("contract.docx");
    expect(await bodyOf("contract.docx", carried)).toContain(`Between ${NAME} and the firm.`);
    expect(String((await partsOf(carried)).get("word/header1.xml"))).toContain("Final");

    // The body had the name removed: the agent's version of it cannot be given the name back.
    w.edit(
      "contract.docx",
      await rewritten(w.bytesInCopy("contract.docx"), {
        "word/document.xml": (xml) => xml.replace("the firm", "the company"),
      }),
    );
    const { applied, held } = await w.back();
    expect(applied).toEqual([]);
    expect(held).toMatchObject([
      { real: "contract.docx", reason: "removedValues", appliable: false, savable: true },
    ]);
    expect(w.bytesInReal("contract.docx").equals(carried)).toBe(true);
    // The person is shown what the agent wrote, and may keep it beside their own.
    expect((await previewHeld(w.backOptions, held[0]?.id ?? ""))?.after).toContain(
      "Between [REDACTED] and the company.",
    );
    const saved = await w.settle([held[0]?.id ?? ""], "saveAsNew");
    expect(saved.applied).toEqual([{ kind: "created", real: `contract (${SAVED_BESIDE}).docx` }]);
    expect(await bodyOf("contract.docx", w.bytesInReal("contract.docx"))).toContain(NAME);
  });

  it("keeps a picture the agent left alone as it was, and holds one it changed after it was covered", async () => {
    const words = [{ text: NAME, x: 4, y: 4, width: 40, height: 10, solid: true }];
    const picture = await pngOf(paintPage(60, 20, words));
    using w = world("masked", [NAME], { reader: plantedReader(60, words) });
    w.put(
      "letter.docx",
      await docxOf(paragraph("A letter with a scan."), { "word/media/image1.png": picture }),
    );
    await w.sync();
    const copy = w.bytesInCopy("letter.docx");
    const covered = (await partsOf(copy)).get("word/media/image1.png") as Buffer;
    expect(covered.equals(picture)).toBe(false);

    w.edit(
      "letter.docx",
      await rewritten(copy, {
        "word/document.xml": (xml) => xml.replace("A letter", "A short letter"),
      }),
    );
    expect((await w.back()).held).toEqual([]);
    const written = await partsOf(w.bytesInReal("letter.docx"));
    // The person's file has its own picture, with the name in it, and the agent's words.
    expect((written.get("word/media/image1.png") as Buffer).equals(picture)).toBe(true);
    expect(String(written.get("word/document.xml"))).toContain("A short letter");

    w.edit(
      "letter.docx",
      await rewritten(w.bytesInCopy("letter.docx"), {
        "word/media/image1.png": await pngOf(paintPage(60, 20, [])),
      }),
    );
    expect((await w.back()).held).toMatchObject([
      { real: "letter.docx", reason: "coveredPicture", savable: true, appliable: false },
    ]);
    expect(
      ((await partsOf(w.bytesInReal("letter.docx"))).get("word/media/image1.png") as Buffer).equals(
        picture,
      ),
    ).toBe(true);
  });

  it("refuses a stand-in nobody knows and the mark of a removed value in a new place", async () => {
    using w = world();
    const real = await docxOf(paragraph(`Signed by ${NAME}.`));
    w.put("a.docx", real);
    await w.sync();
    const baseline = w.bytesInCopy("a.docx");
    const merge = (change: (xml: string) => string) =>
      rewritten(baseline, { "word/document.xml": change }).then((edited) =>
        mergeOfficeEdit({
          path: "a.docx",
          real,
          baseline,
          edited,
          vault: w.vault,
          restoreStandIns: true,
        }),
      );

    expect(await merge((xml) => xml.replace("Signed", "Signed for DOE_PERSON_ZZZZZ"))).toEqual({
      ok: false,
      reason: "standInLeft",
    });
    expect(await merge((xml) => xml.replace("Signed", "Signed [REDACTED]"))).toEqual({
      ok: false,
      reason: "movedRedaction",
    });
    expect(
      await mergeOfficeEdit({
        path: "a.docx",
        real,
        baseline,
        edited: Buffer.from("not an archive"),
        vault: w.vault,
        restoreStandIns: true,
      }),
    ).toEqual({ ok: false, reason: "notFollowed" });
  });

  it("holds an edited picture, and lets the person keep it as a new file", async () => {
    using w = world("masked", [NAME], { reader: plantedReader(60, []) });
    const picture = await pngOf(paintPage(60, 20, []));
    w.put("scan.png", picture);
    await w.sync();
    expect(w.tree()).toEqual(["scan.png"]);
    const edited = await pngOf(paintPage(60, 20, [{ text: "x", x: 2, y: 2, width: 8, height: 8 }]));
    w.edit("scan.png", edited);

    const { applied, held } = await w.back();

    expect(applied).toEqual([]);
    expect(held).toMatchObject([
      { real: "scan.png", reason: "document", appliable: false, savable: true },
    ]);
    expect(w.bytesInReal("scan.png").equals(picture)).toBe(true);
    await w.settle([held[0]?.id ?? ""], "saveAsNew");
    expect(w.bytesInReal(`scan (${SAVED_BESIDE}).png`).equals(edited)).toBe(true);
    expect(w.bytesInReal("scan.png").equals(picture)).toBe(true);
  });
});

describe("a write-back that was stopped", () => {
  it("records what reached the folder, and carries the rest the next time", async () => {
    using w = world();
    w.put("done.txt", `Client: ${NAME}\n`);
    w.put("pending.txt", "one\n");
    await w.sync();
    const person = personOf(w);
    w.edit("done.txt", `Client: ${person}\nStatus: closed\n`);
    w.edit("pending.txt", "two\n");
    const manifest = NodeFS.readFileSync(NodePath.join(w.options.stateDir, "manifest.json"));
    await w.back();
    // The server stopped after the first file was in place: the second never left its
    // temporary name, and the record of both was never written.
    NodeFS.writeFileSync(NodePath.join(w.options.stateDir, "manifest.json"), manifest);
    NodeFS.writeFileSync(NodePath.join(w.real, "pending.txt"), "one\n");
    NodeFS.writeFileSync(NodePath.join(w.real, ".doedesk-abc.tmp"), "tw");
    const { hashOfFile } = await import("../deidentify/layer.ts");
    NodeFS.writeFileSync(
      NodePath.join(w.options.stateDir, "journal.jsonl"),
      [
        {
          kind: "edited",
          real: "done.txt",
          copy: "done.txt",
          copyHash: hashOfFile(w.bytesInCopy("done.txt")),
          temp: ".doedesk-000.tmp",
          hash: hashOfFile(w.bytesInReal("done.txt")),
        },
        {
          kind: "edited",
          real: "pending.txt",
          copy: "pending.txt",
          copyHash: hashOfFile(w.bytesInCopy("pending.txt")),
          temp: ".doedesk-abc.tmp",
          hash: hashOfFile(Buffer.from("two\n")),
        },
      ]
        .map((intent) => JSON.stringify(intent))
        .join("\n") + '\n{"kind":"edi',
    );

    expect(recoverWriteBack(w.backOptions)).toEqual([{ kind: "edited", real: "done.txt" }]);

    expect(NodeFS.readdirSync(w.real).toSorted()).toEqual(["done.txt", "pending.txt"]);
    // The first is not taken for a file the person changed; the second is carried now.
    expect(await w.back()).toEqual({
      applied: [{ kind: "edited", real: "pending.txt" }],
      held: [],
    });
    expect(w.inReal("done.txt")).toBe(`Client: ${NAME}\nStatus: closed\n`);
    expect(w.inReal("pending.txt")).toBe("two\n");
    expect(NodeFS.existsSync(NodePath.join(w.options.stateDir, "journal.jsonl"))).toBe(false);
  });

  it("does not take a copy that was emptied for the agent's deletions", async () => {
    using w = world();
    w.put("a.txt", "a\n");
    w.put("b.txt", "b\n");
    await w.sync();
    // A person tidying the disk removed what the copy held, its note with it.
    for (const name of NodeFS.readdirSync(w.copy)) NodeFS.rmSync(NodePath.join(w.copy, name));

    const { applied, held } = await w.back();

    expect(applied).toEqual([]);
    expect(held.map((change) => change.reason)).toEqual(["manyDeleted", "manyDeleted"]);
    expect(NodeFS.readdirSync(w.real).toSorted()).toEqual(["a.txt", "b.txt"]);
    // And a copy whose folder is gone is made again by the next sync, with nothing held.
    NodeFS.rmSync(w.copy, { recursive: true });
    await w.sync();
    expect(w.tree()).toEqual(["a.txt", "b.txt"]);
    expect(await w.back()).toEqual({ applied: [], held: [] });
  });

  it("sweeps only the copy folders its own server made and no chat uses", () => {
    using w = world();
    const root = NodePath.join(w.root, "places");
    const used = newCopyPlace(root, "mine");
    const orphan = newCopyPlace(root, "mine");
    const other = newCopyPlace(root, "another server");
    const unmarked = newCopyPlace(root);

    const removed = sweepCopyPlaces(root, "mine", new Set([used.work]));

    expect(removed).toEqual([NodePath.dirname(orphan.work)]);
    for (const kept of [used, other, unmarked]) expect(NodeFS.existsSync(kept.work)).toBe(true);
    expect(NodeFS.existsSync(orphan.work)).toBe(false);
  });
});

describe("the copy between turns", () => {
  it("follows an undo of the turn: the person's folder as it was, and the copy after it", async () => {
    using w = world();
    w.put("notes.txt", `Client: ${NAME}\n`);
    await w.sync();
    const person = personOf(w);
    w.edit("notes.txt", `Client: ${person}\nStatus: closed\n`);
    w.edit("summary.txt", `About ${person}\n`);
    await w.back();
    expect(w.inReal("summary.txt")).toBe(`About ${NAME}\n`);

    // Undo puts the folder back as the checkpoint before the turn had it.
    w.put("notes.txt", `Client: ${NAME}\n`);
    NodeFS.rmSync(NodePath.join(w.real, "summary.txt"));
    const report = await w.sync();

    expect(report.conflicts).toEqual([]);
    expect(w.tree()).toEqual(["notes.txt"]);
    expect(w.inCopy("notes.txt")).toBe(`Client: ${person}\n`);
    expect(await w.back()).toEqual({ applied: [], held: [] });
  });

  it("leaves out a file that opens only with a password, and what is past the size it copies", async () => {
    using w = world();
    w.put("locked.docx", Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]));
    w.put("a.txt", "a".repeat(600));
    w.put("b.txt", "b".repeat(600));
    const { syncCopy } = await import("./copy.ts");

    const report = await syncCopy({
      ...w.options,
      limits: { maxTotalBytes: 1000, concurrency: 1 },
    });

    expect(Object.fromEntries(report.withheld.map((entry) => [entry.copy, entry.reason]))).toEqual({
      "b.txt": "beyondLimits",
      "locked.docx": "encrypted",
    });
    expect(w.tree()).toEqual(["a.txt"]);
  });
});

describe("the folders an AI tool keeps for itself in the copy", () => {
  it("are never carried to the person's folder, nor shown as a change waiting", async () => {
    using w = world();
    w.put("letter.txt", "Status: open\n");
    await w.sync();
    w.edit("letter.txt", "Status: closed\n");
    w.edit(".claude/settings.local.json", "{}\n");
    w.edit(".codex/history.jsonl", "{}\n");

    const held = await w.back("approval");
    expect(held.held.map((change) => change.real)).toEqual(["letter.txt"]);

    const applied = await w.back();
    expect(NodeFS.existsSync(NodePath.join(w.real, ".claude"))).toBe(false);
    expect(NodeFS.existsSync(NodePath.join(w.real, ".codex"))).toBe(false);
    expect([...applied.applied, ...applied.held].map((change) => change.real)).not.toContain(
      ".claude/settings.local.json",
    );
  });
});
