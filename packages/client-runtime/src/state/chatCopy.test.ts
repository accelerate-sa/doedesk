import type {
  DeidentifyItem,
  ServerProvider,
  ThreadId,
  WorkingCopyStatus,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  appliableChanges,
  chatFileNote,
  chatFilesOf,
  confinableProviders,
  filesGivenCount,
  givenPathsOf,
  isGivenPath,
  isPrecautionaryCategory,
  matchesFoundCategory,
  confinementInChat,
  confinementRefusalOf,
  firstMessageIsEmptyHanded,
  foundCategoryLabel,
  foundCategorySummaries,
  foundGroupCategory,
  foundItemCategory,
  foundValueGroups,
  foundValueLabel,
  heldActionLabel,
  heldChangesOf,
  heldPreviewLines,
  heldReasonSentence,
  hiddenValueCount,
  messageGivesFiles,
  newlyGivenOf,
  notConfinableSentence,
  reviewStopOf,
  reviewStopPolicy,
  reviewStopRows,
  reviewStopWaiting,
  settledChangesOf,
  settledSentence,
  settledSince,
  settleRequest,
  toolConfinementOf,
} from "./chatCopy.ts";

const THREAD = "thread-1" as ThreadId;

const status = (fields: Partial<WorkingCopyStatus> = {}): WorkingCopyStatus => ({
  threadId: THREAD,
  active: true,
  mode: "masked",
  items: [],
  attached: 0,
  withheld: [],
  held: [],
  approval: false,
  progress: null,
  ...fields,
});

const held = (fields: Record<string, unknown> = {}) =>
  ({
    id: "h1",
    kind: "edited",
    path: "notes/claim.md",
    from: null,
    reason: "changedUnderneath",
    appliable: true,
    savable: false,
    ...fields,
  }) as WorkingCopyStatus["held"][number];

const provider = (fields: Record<string, unknown> = {}) =>
  ({
    instanceId: "p1",
    driver: "opencode",
    enabled: true,
    installed: true,
    ...fields,
  }) as never as ServerProvider;

describe("chatFilesOf", () => {
  it("lists what the person gave the chat, each with where it stands", () => {
    const files = chatFilesOf(
      status({
        items: [
          { path: "", kind: "folder", files: 40, withheld: 2 },
          { path: "contracts", kind: "folder", files: 12, withheld: 1 },
          { path: "notes/claim.md", kind: "file", files: 1, withheld: 0 },
          { path: "scan.heic", kind: "file", files: 0, withheld: 1 },
          { path: "gone.docx", kind: "missing", files: 0, withheld: 0 },
        ],
        attached: 2,
        withheld: [
          { path: "scan.heic", reason: "unsupported" },
          { path: "contracts/big.pdf", reason: "tooLarge" },
        ],
      }),
    );
    expect(files.rows.map((row) => [row.path, row.kind, row.state])).toEqual([
      ["", "wholeFolder", "ready"],
      ["contracts", "folder", "ready"],
      ["notes/claim.md", "file", "ready"],
      ["scan.heic", "file", "leftOut"],
      ["gone.docx", "file", "missing"],
    ]);
    expect(files.rows[3]?.reason).toBe("unsupported");
    // A file shown as its own row is not listed a second time among those left out.
    expect(files.leftOut).toEqual([{ path: "contracts/big.pdf", reason: "tooLarge" }]);
    expect(files.empty).toBe(false);
    expect(chatFileNote(files.rows[1]!)).toBe("12 files, 1 left out");
    expect(chatFileNote(files.rows[2]!)).toBeNull();
    expect(chatFileNote(files.rows[3]!)).toBe(
      "Left out: this kind of file cannot be de-identified",
    );
  });

  it("says a folder is being prepared until its first file is ready", () => {
    const files = chatFilesOf(
      status({
        items: [
          { path: "archive", kind: "folder", files: 0, withheld: 0 },
          { path: "done", kind: "folder", files: 3, withheld: 0 },
        ],
        progress: { done: 3, total: 900 },
      }),
    );
    expect(files.rows.map((row) => row.state)).toEqual(["preparing", "ready"]);
    expect(files.progress).toEqual({ done: 3, total: 900 });
  });

  it("is empty when nothing was added, named or attached", () => {
    expect(chatFilesOf(status()).empty).toBe(true);
    expect(chatFilesOf(status({ attached: 1 })).empty).toBe(false);
  });

  it("names the attached files, and counts each once", () => {
    const attachedFiles = [
      { id: "a1", name: "claim.pdf", reviewed: true },
      { id: "a2", name: "scan.heic", reviewed: false, withheld: "unsupported" as const },
    ];
    const files = chatFilesOf(
      status({
        items: [{ path: "notes", kind: "folder", files: 3, withheld: 0 }],
        attached: 1,
        attachedFiles,
      }),
    );
    expect(files.attachedFiles).toEqual(attachedFiles);
    expect(files.attached).toBe(1);
    expect(filesGivenCount(files)).toBe(4);
  });

  it("has no named attached files from a server that sends only the count", () => {
    const files = chatFilesOf(status({ attached: 2 }));
    expect(files.attachedFiles).toEqual([]);
    expect(filesGivenCount(files)).toBe(2);
  });

  it("is not empty when the only attached file was left out", () => {
    const files = chatFilesOf(
      status({
        attachedFiles: [{ id: "a1", name: "scan.heic", reviewed: false, withheld: "unsupported" }],
      }),
    );
    expect(files.empty).toBe(false);
    expect(filesGivenCount(files)).toBe(0);
  });
});

describe("heldChangesOf", () => {
  it("offers for each change what the server lets the person do", () => {
    const [both, discardOnly, keepBoth] = heldChangesOf(
      status({
        held: [
          held(),
          held({ id: "h2", reason: "document", appliable: false }),
          held({ id: "h3", reason: "removedValues", appliable: false, savable: true }),
        ],
      }),
    );
    expect(both?.actions).toEqual(["apply", "discard"]);
    expect(discardOnly?.actions).toEqual(["discard"]);
    expect(keepBoth?.actions).toEqual(["discard", "saveAsNew"]);
    expect(appliableChanges([both!, discardOnly!, keepBoth!]).map((change) => change.id)).toEqual([
      "h1",
    ]);
  });

  it("words each reason, and a reason it does not know in general words", () => {
    const [changed, taken, unknown] = heldChangesOf(
      status({
        held: [
          held(),
          held({ id: "h2", reason: "nameTaken" }),
          held({ id: "h3", reason: "somethingNew" }),
        ],
      }),
    );
    expect(heldReasonSentence(changed!)).toContain(
      "This file was changed in your folder after your AI got its copy",
    );
    expect(heldReasonSentence(unknown!)).toBe(
      "This change was not made to your files. You decide what happens to it.",
    );
    // Where the person's own file changed, throwing the AI's version away is keeping theirs.
    expect(heldActionLabel("discard", changed!)).toBe("Keep my version");
    expect(heldActionLabel("discard", taken!)).toBe("Discard the AI's version");
    // Applying over a file the AI never saw replaces it: the button says so.
    expect(heldActionLabel("apply", taken!)).toBe("Replace my file with the AI's");
    expect(heldActionLabel("apply", changed!)).toBe("Use the AI's version");
  });
});

describe("heldPreviewLines", () => {
  it("shows what changes with two lines either side, and leaves the rest out", () => {
    expect(
      heldPreviewLines({
        before: "Dear Sara,\nclause 1\nclause 2\nclause 3\nclause 4\nclause 5\nRegards",
        after: "Dear Sara,\nclause 1\nclause 2\nclause 3 (amended)\nclause 4\nclause 5\nRegards",
      }),
    ).toEqual([
      { kind: "same", text: "clause 1" },
      { kind: "same", text: "clause 2" },
      { kind: "removed", text: "clause 3" },
      { kind: "added", text: "clause 3 (amended)" },
      { kind: "same", text: "clause 4" },
      { kind: "same", text: "clause 5" },
    ]);
  });

  it("marks two changes far apart with a gap between them", () => {
    const body = Array.from({ length: 12 }, (_unused, index) => `line ${index}`);
    const after = body.map((line, index) => (index === 1 || index === 10 ? `${line}!` : line));
    expect(
      heldPreviewLines({ before: body.join("\n"), after: after.join("\n") })?.map(
        (line) => line.kind,
      ),
    ).toEqual([
      "same",
      "removed",
      "added",
      "same",
      "same",
      "gap",
      "same",
      "same",
      "removed",
      "added",
      "same",
    ]);
  });

  it("shows a new file whole, a deleted one struck out, and nothing where there is no text", () => {
    expect(heldPreviewLines({ before: null, after: "a new file" })).toEqual([
      { kind: "added", text: "a new file" },
    ]);
    expect(heldPreviewLines({ before: "gone", after: null })).toEqual([
      { kind: "removed", text: "gone" },
    ]);
    // The line break that ends a file is not shown as an empty last line.
    expect(heldPreviewLines({ before: "a\nb\n", after: "a\nc\n" })).toEqual([
      { kind: "same", text: "a" },
      { kind: "removed", text: "b" },
      { kind: "added", text: "c" },
    ]);
    // A Word file, or a change that leaves the text as it was.
    expect(heldPreviewLines({ before: null, after: null })).toBeNull();
    expect(heldPreviewLines({ before: "same", after: "same" })).toBeNull();
  });
});

describe("settling", () => {
  it("asks the server for each way a change can be settled", () => {
    expect(settleRequest(THREAD, ["h1", "h2"], "apply")).toEqual({
      threadId: THREAD,
      action: "resolve",
      ids: ["h1", "h2"],
      resolution: "apply",
    });
    expect(settleRequest(THREAD, ["h1"], "saveAsNew")).toMatchObject({ resolution: "saveAsNew" });
  });

  it("says what was done, by name where the change has a file", () => {
    expect(settledSentence({ outcome: "applied" }, "claim.md")).toBe(
      "claim.md: your AI's version is now in your folder.",
    );
    expect(settledSentence({ outcome: "discarded" }, null)).toBe(
      "Your AI's change was discarded. Your folder is unchanged.",
    );
    expect(settledSentence({ outcome: "savedAsNew" }, "claim.md")).toBe(
      "claim.md: your AI's version was saved as a new file beside yours.",
    );
  });
});

describe("toolConfinementOf", () => {
  it("reads the server's answer, and takes its silence about a tool as no", () => {
    expect(toolConfinementOf(undefined)).toEqual({ kind: "unknown" });
    expect(toolConfinementOf(provider())).toEqual({ kind: "notConfinable", reason: "notSaid" });
    expect(toolConfinementOf(provider({ confinement: { confinable: true } }))).toEqual({
      kind: "confinable",
    });
    expect(
      toolConfinementOf(provider({ confinement: { confinable: false, reason: "notProven" } })),
    ).toEqual({ kind: "notConfinable", reason: "notProven" });
  });

  it("says why in one sentence for each reason, and plainly for one it does not know", () => {
    const sentence = (reason: string) =>
      notConfinableSentence({ kind: "notConfinable", reason }, "OpenCode");
    expect(sentence("operatingSystem")).toBe(
      "OpenCode cannot be used in a Masked or Redacted chat on the operating system of the computer this chat runs on.",
    );
    expect(sentence("sandboxMissing")).toContain("is missing a program DoeDesk needs for it");
    expect(sentence("sandboxBlocked")).toContain("does not allow the protection");
    // The server's refusal of a turn, and a reason a newer server adds, read the same.
    expect(sentence("refused")).toBe(
      "OpenCode cannot be used in a Masked or Redacted chat on the computer this chat runs on.",
    );
    expect(sentence("somethingNew")).toBe(sentence("refused"));
  });

  it("offers only the tools the server says can be de-identified", () => {
    const able = provider({ instanceId: "a", confinement: { confinable: true } });
    const unable = provider({ instanceId: "b", confinement: { confinable: false } });
    const silent = provider({ instanceId: "c" });
    const off = provider({ instanceId: "d", enabled: false, confinement: { confinable: true } });
    expect(confinableProviders([able, unable, silent, off])).toEqual([able]);
  });
});

describe("a turn the server refused", () => {
  const run = (id: string, ordinal: number, providerInstanceId: string) =>
    ({ id, ordinal, providerInstanceId }) as never;
  const refusal = (runId: string, code: string | null) =>
    ({ type: "error", runId, failure: { code, message: "refused" } }) as never;

  it("is the latest turn's failure with the code for a tool that cannot be de-identified", () => {
    const runs = [run("r1", 1, "opencode-1"), run("r2", 2, "pi-1")];
    // The code carries the server's reason after it, or none.
    expect(
      confinementRefusalOf({
        runs,
        turnItems: [refusal("r2", "doedesk_tool_not_confinable:operatingSystem")],
      }),
    ).toEqual({ providerInstanceId: "pi-1", reason: "operatingSystem" });
    expect(
      confinementRefusalOf({ runs, turnItems: [refusal("r2", "doedesk_tool_not_confinable")] }),
    ).toEqual({ providerInstanceId: "pi-1", reason: "refused" });
    // An earlier turn's refusal says nothing once another turn has run.
    expect(
      confinementRefusalOf({ runs, turnItems: [refusal("r1", "doedesk_tool_not_confinable")] }),
    ).toBeNull();
    expect(
      confinementRefusalOf({ runs, turnItems: [refusal("r2", "doedesk_not_sent")] }),
    ).toBeNull();
    expect(confinementRefusalOf({ runs: [], turnItems: [] })).toBeNull();
  });

  it("stands for the tool until the person chooses another", () => {
    const refused = { providerInstanceId: "pi-1", reason: "sandboxMissing" };
    expect(confinementInChat({ kind: "confinable" }, refused, "pi-1")).toEqual({
      kind: "notConfinable",
      reason: "sandboxMissing",
    });
    expect(confinementInChat({ kind: "confinable" }, refused, "claude-1")).toEqual({
      kind: "confinable",
    });
    // What the server says of the tool itself is the fuller answer.
    expect(
      confinementInChat({ kind: "notConfinable", reason: "notProven" }, refused, "pi-1"),
    ).toEqual({ kind: "notConfinable", reason: "notProven" });
    expect(confinementInChat({ kind: "confinable" }, null, "pi-1")).toEqual({ kind: "confinable" });
  });
});

describe("firstMessageIsEmptyHanded", () => {
  const base = {
    mode: "masked" as const,
    firstMessage: true,
    folderHasFiles: true,
    prompt: "summarise the settlement",
    attachments: 0,
    chatHasFiles: false,
    acknowledged: false,
  };
  it.each([
    ["a first message with nothing given", {}, true],
    ["a redacted chat", { mode: "redacted" as const }, true],
    // Unmasked works in the real folder: the AI sees every file.
    ["an unmasked chat", { mode: "unmasked" as const }, false],
    ["a later message", { firstMessage: false }, false],
    ["an empty folder", { folderHasFiles: false }, false],
    ["a file attached", { attachments: 1 }, false],
    ["a file named in the message", { prompt: "summarise @settlement.docx" }, false],
    ["a folder named in the message", { prompt: 'read @"client files/" first' }, false],
    ["files added from the list", { chatHasFiles: true }, false],
    ["already told, sending anyway", { acknowledged: true }, false],
    ["nothing typed", { prompt: "  " }, false],
    // An address is not a file: it has no space before the at sign.
    ["an email address in the text", { prompt: "write to sara@example.com" }, true],
  ])("%s", (_name, change, expected) => {
    expect(firstMessageIsEmptyHanded({ ...base, ...change })).toBe(expected);
  });

  it("counts a mention at the very end of the message", () => {
    expect(messageGivesFiles({ prompt: "see @notes.md", attachments: 0 })).toBe(true);
  });
});

describe("a chat that has not been sent", () => {
  it("lists what was chosen for it, the whole folder as one item, and says when it is checked", () => {
    const files = chatFilesOf(
      status({
        active: false,
        mode: null,
        draft: true,
        items: [
          { path: "", kind: "folder", files: 0, withheld: 0 },
          { path: "notes/claim.md", kind: "file", files: 0, withheld: 0 },
        ],
      }),
    );
    expect(files.draft).toBe(true);
    expect(files.empty).toBe(false);
    expect(files.rows.map((row) => [row.path, row.kind, row.state])).toEqual([
      ["", "wholeFolder", "chosen"],
      ["notes/claim.md", "file", "chosen"],
    ]);
    expect(chatFileNote(files.rows[1]!)).toBe(
      "Checked for personal details when you send your message",
    );
  });

  it("says how many files of what was given the person reviewed themselves", () => {
    const files = chatFilesOf(
      status({
        items: [
          { path: "contracts", kind: "folder", files: 200, withheld: 0, reviewed: 12 },
          { path: "notes/claim.md", kind: "file", files: 1, withheld: 0, reviewed: 1 },
          { path: "letters", kind: "folder", files: 3, withheld: 1 },
        ],
      }),
    );
    expect(files.rows.map((row) => chatFileNote(row))).toEqual([
      "200 files · 12 of 200 reviewed by you",
      "Reviewed by you",
      "3 files, 1 left out",
    ]);
    // The count is of files the AI has, a folder counting for what it holds.
    expect(filesGivenCount(files)).toBe(204);
  });
});

describe("the server's record of settled changes", () => {
  const record = status({
    settled: [
      {
        id: "s2",
        kind: "created",
        path: "scan.pdf",
        from: null,
        reason: "document",
        resolution: "saveAsNew",
        savedAs: "scan (from your AI).pdf",
        at: "2026-11-28T20:05:00.000Z",
      },
      {
        id: "s1",
        kind: "edited",
        path: "notes/claim.md",
        from: null,
        reason: "approval",
        resolution: "discard",
        savedAs: null,
        at: "2026-11-28T20:00:00.000Z",
      },
    ],
  });

  it("reads what was done with each change, and where a saved version went", () => {
    expect(settledChangesOf(record).map((change) => [change.id, change.outcome])).toEqual([
      ["s2", "savedAsNew"],
      ["s1", "discarded"],
    ]);
    expect(settledChangesOf(status())).toEqual([]);
    expect(
      settledSentence({ outcome: "savedAsNew", savedName: "scan (from your AI).pdf" }, "scan.pdf"),
    ).toBe("scan.pdf: your AI's version was saved beside yours as scan (from your AI).pdf.");
  });

  it("announces only what was settled after the person was last told", () => {
    const all = settledChangesOf(record);
    expect(settledSince(all, "2026-11-28T20:00:00.000Z").map((change) => change.id)).toEqual([
      "s2",
    ]);
    expect(settledSince(all, "2026-11-28T20:05:00.000Z")).toEqual([]);
  });
});

describe("the stop before new files are given", () => {
  it("reads the folder's two settings as one choice, and writes it back", () => {
    expect(reviewStopOf(null)).toBe("ask");
    for (const stop of ["ask", "strict", "off"] as const) {
      expect(reviewStopOf(reviewStopPolicy(stop))).toBe(stop);
    }
    // A folder that requires the review is strict whatever its other setting says.
    expect(reviewStopOf({ requireReviewBeforeAi: true, alwaysReviewBeforeSend: false })).toBe(
      "strict",
    );
  });

  const given = status({
    items: [
      { path: "contracts", kind: "folder", files: 12, withheld: 0 },
      { path: "notes/claim.md", kind: "file", files: 1, withheld: 0 },
    ],
  });

  it("counts as new only what the chat has not been given before", () => {
    // Files the chat holds, and files inside a folder it holds, do not come back.
    expect(
      newlyGivenOf({
        status: given,
        prompt: "compare [claim.md](notes/claim.md) with [lease.docx](contracts/lease.docx)",
        addedSinceSend: [],
      }),
    ).toEqual([]);
    expect(
      newlyGivenOf({
        status: given,
        prompt: "now read [final.txt](letters/final.txt) and [annex.docx](contracts/annex.docx)",
        addedSinceSend: [],
      }),
    ).toEqual([{ path: "letters/final.txt", kind: "unknown" }]);
    // What was added from the list since the last message is given by the next one.
    expect(newlyGivenOf({ status: given, prompt: "go on", addedSinceSend: ["contracts"] })).toEqual(
      [{ path: "contracts", kind: "folder" }],
    );
  });

  it("knows what a sent chat holds, a folder standing for everything inside it", () => {
    const holds = givenPathsOf(given);
    expect(holds).toEqual(["contracts", "notes/claim.md"]);
    expect(isGivenPath(holds, "contracts/lease.docx")).toBe(true);
    expect(isGivenPath(holds, "notes/claim.md")).toBe(true);
    expect(isGivenPath(holds, "letters/final.txt")).toBe(false);
    // The whole folder holds every file; a chat not yet sent holds nothing.
    expect(
      isGivenPath(
        givenPathsOf(status({ items: [{ path: "", kind: "folder", files: 3, withheld: 0 }] })),
        "any/file.txt",
      ),
    ).toBe(true);
    expect(givenPathsOf(status({ draft: true, items: given.items }))).toEqual([]);
  });

  it("gives everything chosen for a chat that has not been sent, and the whole folder as one", () => {
    const draft = status({
      active: false,
      mode: null,
      draft: true,
      items: [
        { path: "notes/claim.md", kind: "file", files: 0, withheld: 0 },
        { path: "gone.docx", kind: "missing", files: 0, withheld: 0 },
      ],
    });
    expect(
      newlyGivenOf({
        status: draft,
        prompt: "read [claim.md](notes/claim.md)",
        addedSinceSend: [],
      }),
    ).toEqual([{ path: "notes/claim.md", kind: "file" }]);
    // The whole folder, chosen or named in the message, stands for everything inside it.
    expect(
      newlyGivenOf({
        status: {
          ...draft,
          items: [...draft.items, { path: "", kind: "folder", files: 0, withheld: 0 }],
        },
        prompt: "read it all",
        addedSinceSend: [],
      }),
    ).toEqual([{ path: "", kind: "folder" }]);
    expect(
      newlyGivenOf({
        status: null,
        prompt: "read @./ and [claim.md](notes/claim.md)",
        addedSinceSend: [],
      }),
    ).toEqual([{ path: "", kind: "folder" }]);
  });
});

describe("what the stop before sending lists", () => {
  const listing = [
    { path: "letter.txt", status: "unreviewed" },
    { path: "notes/claim.md", status: "reviewed" },
    { path: "notes/draft.md", status: "notScanned" },
    { path: "notes/photo.heic", status: "skipped" },
    { path: "contracts/lease.docx", status: "stale" },
  ] as const;

  it("lists single files by path and sums a folder up, once the folder is listed", () => {
    // Before the computer has listed the folder, a named path is taken for a file.
    expect(reviewStopRows([{ path: "notes", kind: "unknown" }], null)).toEqual({
      single: ["notes"],
      folders: [],
    });
    expect(
      reviewStopRows(
        [
          { path: "letter.txt", kind: "file" },
          { path: "notes", kind: "unknown" },
        ],
        listing,
      ),
    ).toEqual({
      single: ["letter.txt"],
      folders: [{ id: "folder:notes", kind: "folder", path: "notes", files: 3, reviewed: 1 }],
    });
    expect(reviewStopRows([{ path: "", kind: "folder" }], listing).folders).toEqual([
      { id: "folder:", kind: "wholeFolder", path: null, files: 5, reviewed: 1 },
    ]);
  });

  it("sums more single files than fit into one line", () => {
    const many = Array.from({ length: 9 }, (_, index) => ({
      path: `file-${index}.txt`,
      kind: "file" as const,
    }));
    expect(
      reviewStopRows(many, [
        { path: "file-0.txt", status: "reviewed" },
        { path: "file-1.txt", status: "unreviewed" },
      ]),
    ).toEqual({
      single: [],
      folders: [{ id: "files", kind: "files", path: null, files: 9, reviewed: 1 }],
    });
  });

  it("walks the files that still wait for a look, and none the computer leaves out", () => {
    expect(
      reviewStopWaiting(
        [
          { path: "notes", kind: "folder" },
          { path: "letter.txt", kind: "file" },
        ],
        listing,
      ),
    ).toEqual(["letter.txt", "notes/draft.md"]);
    expect(reviewStopWaiting([{ path: "", kind: "folder" }], listing)).toEqual([
      "letter.txt",
      "notes/draft.md",
      "contracts/lease.docx",
    ]);
  });

  it("names a found value by its kind, and a mark with no words by what it is", () => {
    const item = { source: "auto", kind: "PERSON", label: "PERSON" } as const;
    expect(foundValueLabel(item)).toBe("Name");
    expect(foundValueLabel({ ...item, kind: "PASSPORT", label: "Passport" })).toBe("Passport");
    expect(foundValueLabel({ ...item, source: "manual" })).toBe("Marked by hand");
    expect(foundValueLabel({ ...item, origin: "unreadable" })).toBe("Unread writing");
    expect(foundValueLabel({ ...item, origin: "code", label: "QR code with a link" })).toBe(
      "QR code with a link",
    );
    expect(hiddenValueCount([{ action: "mask" }, { action: "keep" }, { action: "redact" }])).toBe(
      2,
    );
  });
});

describe("the categories found values are filed under", () => {
  let nextId = 0;
  const found = (fields: Partial<DeidentifyItem> = {}) =>
    ({
      id: `i${nextId++}`,
      source: "auto",
      action: "mask",
      kind: "PERSON",
      label: "PERSON",
      ...fields,
    }) as DeidentifyItem;

  it("files an item by its kind, unless it is a hand mark, a code, or unread", () => {
    expect(foundItemCategory(found())).toBe("PERSON");
    expect(foundItemCategory(found({ origin: "value", kind: "IBAN" }))).toBe("IBAN");
    expect(foundItemCategory(found({ kind: "PASSPORT" }))).toBe("PASSPORT");
    expect(foundItemCategory(found({ origin: "unreadable", kind: "OTHER" }))).toBe("unreadable");
    expect(foundItemCategory(found({ origin: "ink", kind: "OTHER" }))).toBe("unreadable");
    expect(foundItemCategory(found({ origin: "code", kind: "URL" }))).toBe("code");
  });

  it("files a hand mark as one whatever it covers", () => {
    expect(foundItemCategory(found({ source: "manual" }))).toBe("manual");
    expect(foundItemCategory(found({ source: "manual", origin: "unreadable" }))).toBe("manual");
    expect(foundItemCategory(found({ source: "manual", origin: "ink" }))).toBe("manual");
    expect(foundItemCategory(found({ source: "manual", origin: "code" }))).toBe("manual");
  });

  it("files a group by its first item, and an empty one as Other", () => {
    expect(foundGroupCategory({ items: [found({ kind: "ORG" }), found()] })).toBe("ORG");
    expect(foundGroupCategory({ items: [found({ origin: "ink" })] })).toBe("unreadable");
    expect(foundGroupCategory({ items: [] })).toBe("OTHER");
  });

  it("calls only what could not be read precautionary", () => {
    expect(isPrecautionaryCategory("unreadable")).toBe(true);
    expect(["code", "manual", "PERSON", "OTHER"].some(isPrecautionaryCategory)).toBe(false);
  });

  it("labels a category, and says an unknown one as it is", () => {
    expect(foundCategoryLabel("unreadable")).toBe("Unread");
    expect(foundCategoryLabel("code")).toBe("QR & barcodes");
    expect(foundCategoryLabel("manual")).toBe("Marked by hand");
    expect(foundCategoryLabel("PERSON")).toBe("Name");
    expect(foundCategoryLabel("ORG")).toBe("Organisation");
    expect(foundCategoryLabel("PASSPORT")).toBe("PASSPORT");
    const resolve = ((message: string) => `<${message}>`) as never;
    expect(foundCategoryLabel("PERSON", resolve)).toMatch(/^<.+>$/);
    expect(foundCategoryLabel("PASSPORT", resolve)).toBe("PASSPORT");
  });

  it("counts each category's values, mentions, and how many are hidden", () => {
    const groups = foundValueGroups([
      found({ value: "sara" }),
      found({ value: "sara", action: "keep" }),
      found({ value: "omar", action: "redact" }),
      found({ kind: "EMAIL", value: "a@b.sa", action: "keep" }),
    ]);
    expect(foundCategorySummaries(groups)).toEqual([
      { category: "PERSON", groups: 2, items: 3, hidden: 2 },
      { category: "EMAIL", groups: 1, items: 1, hidden: 0 },
    ]);
    expect(foundCategorySummaries([])).toEqual([]);
  });

  it("lists kinds by how many values they have, then codes, hand marks, and the unread", () => {
    const groups = foundValueGroups([
      found({ origin: "unreadable", kind: "OTHER" }),
      found({ source: "manual", kind: "OTHER" }),
      found({ origin: "code", kind: "URL" }),
      found({ kind: "PHONE", value: "0500" }),
      found({ kind: "ORG", value: "acme" }),
      found({ kind: "PERSON", value: "sara" }),
      found({ kind: "PERSON", value: "omar" }),
      found({ origin: "ink", kind: "OTHER" }),
    ]);
    const summaries = foundCategorySummaries(groups);
    expect(summaries.map((summary) => summary.category)).toEqual([
      "PERSON",
      "PHONE",
      "ORG",
      "code",
      "manual",
      "unreadable",
    ]);
    expect(summaries.at(-1)).toEqual({ category: "unreadable", groups: 2, items: 2, hidden: 2 });
  });

  it("shows every item with no filter, and only its own category with one", () => {
    const ink = found({ origin: "ink", kind: "OTHER" });
    expect(matchesFoundCategory(ink, null)).toBe(true);
    expect(matchesFoundCategory(ink, "unreadable")).toBe(true);
    expect(matchesFoundCategory(ink, "OTHER")).toBe(false);
    expect(matchesFoundCategory(found(), "PERSON")).toBe(true);
    expect(matchesFoundCategory(found({ source: "manual" }), "PERSON")).toBe(false);
    expect(matchesFoundCategory(found({ source: "manual" }), "manual")).toBe(true);
  });
});
