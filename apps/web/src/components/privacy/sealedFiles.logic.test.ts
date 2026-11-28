import type { PrivacySealedListing, PrivacyStatus } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  fileNameOf,
  folderSealing,
  groupSealedListing,
  readByReadingServiceFirst,
  sealableImage,
  sealedDocumentAt,
  sealedFolderAt,
  sealedFolderHolding,
  sealedFolderToUnseal,
  sealingOffered,
  sealReaderHost,
  sealedFileNamesOf,
  sealedHandlesIn,
} from "./sealedFiles.logic";
import {
  accountRegionExplained,
  answerRouteLabel,
  managedWorkerNote,
  readFirstSentence,
  sealConfirmedWith,
  sealedReaderSentences,
  sealReader,
  sealReaderKey,
  whereSealedFilesAreRead,
} from "./sealReader";

const worker = (change: Partial<NonNullable<PrivacyStatus["worker"]>>) =>
  ({
    active: true,
    worker: {
      kind: "off",
      address: null,
      model: null,
      driver: null,
      reasoningEffort: null,
      available: false,
      servedFrom: null,
      ...change,
    },
  }) as PrivacyStatus;

describe("who reads a sealed file", () => {
  it("is nobody until the person's own server is connected, then that server's host", () => {
    expect(sealReaderHost({ active: true } as PrivacyStatus)).toBeNull();
    expect(sealReaderHost(worker({}))).toBeNull();
    expect(sealReaderHost(worker({ kind: "custom", address: "http://localhost:11434/v1" }))).toBe(
      "localhost:11434",
    );
    // A key at a hosted service is named by its host: the file goes there.
    expect(
      sealReaderHost(worker({ kind: "custom", address: "https://api.example.com/openai/v1" })),
    ).toBe("api.example.com");
  });

  it("is the reading service first for a PDF or an image, and only images it takes are sealed", () => {
    expect(["scan.PDF", "id.png", "photo.jpeg", "page.tif"].map(readByReadingServiceFirst)).toEqual(
      [true, true, true, true],
    );
    expect(["lease.docx", "notes.txt"].map(readByReadingServiceFirst)).toEqual([false, false]);
    expect(["id.png", "photo.JPG", "page.webp"].map(sealableImage)).toEqual([true, true, true]);
    // The reading service takes neither, so sealing either would only fail.
    expect(["live.heic", "clip.gif", "scan.pdf"].map(sealableImage)).toEqual([false, false, false]);
  });

  it("is offered only while masking runs", () => {
    expect(sealingOffered(null)).toBe(false);
    expect(sealingOffered({ active: false } as PrivacyStatus)).toBe(false);
    expect(sealingOffered({ active: true } as PrivacyStatus)).toBe(true);
  });

  it("is done here for a folder on this computer, and on the other computer for a folder there", () => {
    const folder = {
      environmentId: "this-computer",
      primaryEnvironmentId: "this-computer",
      projectId: "p",
      status: { active: true } as PrivacyStatus,
    };
    expect(folderSealing(folder)).toBe("here");
    expect(folderSealing({ ...folder, environmentId: "office-computer" })).toBe("elsewhere");
    expect(folderSealing({ ...folder, status: { active: false } as PrivacyStatus })).toBe("none");
    expect(folderSealing({ ...folder, projectId: null })).toBe("none");
    expect(folderSealing({ ...folder, environmentId: null })).toBe("none");
  });
});

describe("the sealed file behind a path", () => {
  const listing = {
    documents: [
      { handle: "DOC_1", name: "lease.txt", origin: "/work/case/lease.txt" },
      { handle: "DOC_2", name: "upload.pdf" },
      { handle: "DOC_3", name: "id.png", origin: "C:\\work\\case\\id.png" },
    ],
  } as unknown as PrivacySealedListing;

  it("is found by the place it was moved out of, whatever the slashes", () => {
    expect(sealedDocumentAt(listing, "/work/case/lease.txt")?.handle).toBe("DOC_1");
    expect(sealedDocumentAt(listing, "C:/work/case/id.png")?.handle).toBe("DOC_3");
    expect(sealedDocumentAt(listing, "/work/case/other.txt")).toBeUndefined();
    expect(sealedDocumentAt(listing, null)).toBeUndefined();
    expect(sealedDocumentAt(null, "/work/case/lease.txt")).toBeUndefined();
  });

  it("names a file by the last part of its path", () => {
    expect(fileNameOf("/work/case/lease.txt")).toBe("lease.txt");
    expect(fileNameOf("C:\\work\\case\\id.png")).toBe("id.png");
    expect(fileNameOf("lease.txt")).toBe("lease.txt");
  });
});

describe("a sealed folder in the list", () => {
  const listing = {
    documents: [
      { handle: "DOC_1", name: "lease.txt", origin: "/work/case/contracts/lease.txt" },
      { handle: "DOC_2", name: "annex.md", origin: "/work/case/contracts/2024/annex.md" },
      { handle: "DOC_3", name: "notes.txt", origin: "/work/case/notes.txt" },
      { handle: "DOC_4", name: "upload.pdf" },
      { handle: "DOC_5", name: "old.txt", origin: "/work/case/contracts-old/old.txt" },
    ],
    folders: [
      {
        path: "/work/case/contracts",
        sealedAt: "2026-11-24T09:00:00.000Z",
        left: [{ path: "/work/case/contracts/signing.mp4", message: "Cannot be sealed." }],
      },
    ],
  } as unknown as PrivacySealedListing;

  it("is one row holding its files, apart from the files sealed one by one", () => {
    const grouped = groupSealedListing(listing);
    expect(
      grouped.folders.map((group) => [
        group.name,
        group.documents.map(({ document, path }) => [document.handle, path]),
        group.left,
      ]),
    ).toEqual([
      [
        "contracts",
        [
          ["DOC_1", "lease.txt"],
          ["DOC_2", "2024/annex.md"],
        ],
        [{ path: "signing.mp4", message: "Cannot be sealed." }],
      ],
    ]);
    // A folder whose name only starts the same is not part of it.
    expect(grouped.loose.map((document) => document.handle)).toEqual(["DOC_3", "DOC_4", "DOC_5"]);
    // A listing from a server that knows no sealed folders lists every file on its own.
    expect(groupSealedListing({ ...listing, folders: undefined } as never).loose).toHaveLength(5);
  });

  it("is found at its own path and for any path inside it", () => {
    expect(sealedFolderAt(listing, "/work/case/contracts/")?.path).toBe("/work/case/contracts");
    expect(sealedFolderAt(listing, "/work/case/contracts/2024")).toBeUndefined();
    expect(sealedFolderHolding(listing, "/work/case/contracts/2024/annex.md")?.path).toBe(
      "/work/case/contracts",
    );
    expect(sealedFolderHolding(listing, "/work/case/contracts")).toBeUndefined();
    expect(sealedFolderHolding(listing, "/work/case/contracts-old/old.txt")).toBeUndefined();
    expect(sealedFolderToUnseal(listing, "/work/case/contracts/lease.txt")).toEqual({
      name: "contracts",
      path: "/work/case/contracts",
      files: 2,
    });
    expect(sealedFolderToUnseal(listing, "/work/case/notes.txt")).toBeUndefined();
  });
});

describe("who the confirmation says will read the files", () => {
  const ownServer = worker({ kind: "custom", address: "http://localhost:11434/v1" });
  const hosted = (region: "sa" | "eu" | "global" | null, available = true) => ({
    ...worker({ kind: "cloud", address: "https://api.doedesk.com/v1/worker", region, available }),
    mode: "cloud" as const,
  });

  it("names the person's own server, and who reads a PDF or an image first", () => {
    const reader = sealReader(ownServer);
    expect(reader).toEqual({ kind: "ownServer", host: "localhost:11434" });
    expect(sealReader(worker({}))).toBeNull();
    expect(sealReader(null)).toBeNull();
    if (reader === null) return;
    expect(whereSealedFilesAreRead(reader)).toBe(
      "Sealed files are read by your own server at localhost:11434.",
    );
    // Their own reading service reads a PDF first; DoeDesk Cloud does when they are signed in for masking.
    expect(readFirstSentence({ ...ownServer, mode: "selfHosted" }, { kind: "file" }, 1)).toMatch(
      /your reading service reads its text first/,
    );
    expect(readFirstSentence({ ...ownServer, mode: "cloud" }, { kind: "file" }, 1)).toMatch(
      /DoeDesk Cloud reads its text first/,
    );
    expect(readFirstSentence(ownServer, { kind: "file" }, 0)).toBeNull();
    // One readable file among several is not "1 of them".
    expect(readFirstSentence(hosted("eu"), { kind: "files", count: 1 }, 1)).toMatch(
      /^That one file is a PDF or an image/,
    );
    expect(readFirstSentence(hosted("eu"), { kind: "folder", count: 5 }, 1)).toMatch(
      /^One of them is a PDF or an image/,
    );
    expect(readFirstSentence(hosted("eu"), { kind: "files", count: 12 }, 3)).toMatch(
      /^3 of them are PDFs or images, so DoeDesk Cloud reads their text first/,
    );
  });

  it("is DoeDesk Cloud's worker in the account's region for a signed-in account", () => {
    expect(sealReader(hosted("eu"))).toEqual({ kind: "hosted", region: "eu", operator: null });
    // The relay's address is never taken for the person's own server.
    expect(sealReaderHost(hosted("eu"))).toBeNull();
    const where = (status: PrivacyStatus) => {
      const reader = sealReader(status);
      return reader === null ? null : whereSealedFilesAreRead(reader);
    };
    expect(where(hosted("sa"))).toBe(
      "Sealed files are read through DoeDesk Cloud in Saudi Arabia by deep.sa, in Saudi Arabia according to deep.sa.",
    );
    expect(where(hosted("global"))).toMatch(/by OpenRouter's global endpoint\.$/);
    // A region DoeDesk Cloud has not named yet is not guessed.
    expect(where(hosted(null))).toMatch(/by the worker model for your account's region\.$/);
  });

  it("asks again before sealing when the reader is another kind, host, region or operator", () => {
    const confirmedWith = (status: PrivacyStatus) => {
      const reader = sealReader(status);
      return reader === null ? [] : [sealReaderKey(reader)];
    };
    const moved = {
      ...hosted("sa"),
      hostedWorker: { host: "Another Host", location: "Saudi Arabia, according to Another Host" },
    };
    const readers = [
      ownServer,
      worker({ kind: "custom", address: "https://api.example.com/v1" }),
      hosted("sa"),
      hosted("global"),
      hosted(null),
      moved,
    ];
    for (const confirmed of readers) {
      const sealConfirmed = { readers: confirmedWith(confirmed), neutralLabel: false };
      expect(readers.filter((now) => sealConfirmedWith({ ...now, sealConfirmed }))).toEqual([
        confirmed,
      ]);
    }
    // Nobody connected is nobody confirmed, whatever was recorded.
    expect(sealConfirmedWith(worker({}))).toBe(false);
    expect(sealConfirmedWith(ownServer)).toBe(false);
    expect(sealConfirmedWith(null)).toBe(false);
  });

  it("says what DoeDesk Cloud reports when the region's operator is not the one its sentences name", () => {
    const moved = {
      ...hosted("sa"),
      accountRegion: "sa" as const,
      hostedWorker: { host: "Another Host", location: "Saudi Arabia, according to Another Host" },
    };
    expect(sealReader(moved)).toEqual({
      kind: "hosted",
      region: "sa",
      operator: { host: "Another Host", location: "Saudi Arabia, according to Another Host" },
    });
    for (const sentence of [sealedReaderSentences(moved)[0], accountRegionExplained(moved, "sa")]) {
      expect(sentence).toContain("Another Host (Saudi Arabia, according to Another Host)");
      expect(sentence).not.toContain("deep.sa");
    }
    // The operator the sentences were written for is said in the app's own words.
    const same = { ...moved, hostedWorker: { host: "deep.sa", location: "anything" } };
    expect(sealedReaderSentences(same)[0]).toMatch(/by deep\.sa, in Saudi Arabia/);
  });

  it("says beside a chat who reads, that a region that is down is not replaced, and busy as a state", () => {
    expect(sealedReaderSentences(hosted("eu"))).toEqual([
      "Sealed files are read through DoeDesk Cloud in Saudi Arabia by the worker model for the European Union region.",
    ]);
    expect(sealedReaderSentences(hosted("sa", false))).toEqual([
      "Sealed files are read through DoeDesk Cloud in Saudi Arabia by deep.sa, in Saudi Arabia according to deep.sa.",
      "The worker in this region is not answering. DoeDesk does not route sealed files to another region.",
    ]);
    const busy = hosted("eu");
    expect(
      sealedReaderSentences({ ...busy, worker: { ...busy.worker!, busy: { waiting: 4 } } })[1],
    ).toBe(
      "The worker in this region is busy, with 4 waiting. DoeDesk does not route sealed files to another region.",
    );
    expect(sealedReaderSentences(ownServer)).toEqual([
      "Sealed files are read by your own server at localhost:11434.",
    ]);
    expect(sealedReaderSentences(worker({}))).toEqual([
      "No worker is connected, so your AI cannot ask about sealed files.",
    ]);
    // An account that lost DoeDesk Cloud's worker is told its files are still sealed, and where they go: nowhere.
    expect(sealedReaderSentences(worker({ notIncluded: true }))).toEqual([
      "DoeDesk Cloud's worker is not included in this account. Your sealed files stay sealed and encrypted on this computer, and nothing is sent anywhere else. Connect your own server to ask about them again.",
    ]);
    // A region where DoeDesk Cloud offers no worker yet: nobody is named as the reader, here or
    // in another region, and it is said as a state, not as a fault.
    const none = { ...hosted("eu", false), hostedWorkerEntitled: true, hostedWorkerOffered: false };
    expect(sealReader(none)).toBeNull();
    expect(sealedReaderSentences(none)).toEqual([
      "DoeDesk Cloud's worker is not available in your region yet. Your sealed files stay sealed and encrypted on this computer, and nothing is sent to another region. Connect your own server to ask about them.",
    ]);
    expect(managedWorkerNote(none)).toMatch(
      /^DoeDesk Cloud's worker is not available in your region yet\./,
    );
    expect(accountRegionExplained(none, "eu")).toMatch(
      /^DoeDesk Cloud's worker for sealed files is not available in the European Union region yet\./,
    );
    // The record names the worker that gave each answer.
    expect(answerRouteLabel("eu")).toBe("Answered by DoeDesk Cloud's worker, European Union");
    expect(answerRouteLabel("custom:localhost:11434")).toBe(
      "Answered by your own server at localhost:11434",
    );
  });
});

describe("a sealed file's handle in what a person reads", () => {
  it("is found where it stands as a word, and nowhere inside another", () => {
    const text = "Compare DOC_1 with (DOC_12), not MYDOC_3, DOC_4x or report.DOC_5; then DOC_6.";
    expect(sealedHandlesIn(text).map((mention) => mention.handle)).toEqual([
      "DOC_1",
      "DOC_12",
      "DOC_6",
    ]);
    expect(
      sealedHandlesIn("قارن DOC_2 مع العقد").map((mention) => [mention.start, mention.end]),
    ).toEqual([[5, 10]]);
  });

  it("is named by the file's own name, where the file has one", () => {
    const document = (handle: string, name: string) => ({
      handle,
      name,
      mediaType: "application/pdf",
      characters: 10,
      lines: 1,
      addedAt: "2026-11-28T09:00:00.000Z",
    });
    const names = sealedFileNamesOf({
      documents: [document("DOC_1", "lease.pdf"), document("DOC_2", "")],
      outputs: [],
      clear: { mostOnOneDocument: 0, perDocument: 40 },
    });
    expect([...names]).toEqual([["DOC_1", "lease.pdf"]]);
    expect(sealedFileNamesOf(null).size).toBe(0);
  });
});
