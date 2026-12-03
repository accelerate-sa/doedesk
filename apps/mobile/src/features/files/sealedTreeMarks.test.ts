import type { PrivacySealedDocument, PrivacySealedListing } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { sealedTreeMarks } from "./sealedTreeMarks";

const document = (origin: string | undefined): PrivacySealedDocument => ({
  handle: "DOC_1",
  name: "contract.pdf",
  mediaType: "application/pdf",
  characters: 10,
  lines: 1,
  addedAt: "2026-12-01T10:00:00.000Z",
  ...(origin === undefined ? {} : { origin }),
});

const listing = (input: {
  readonly origins?: ReadonlyArray<string | undefined>;
  readonly folders?: ReadonlyArray<string>;
}): PrivacySealedListing => ({
  documents: (input.origins ?? []).map(document),
  outputs: [],
  folders: (input.folders ?? []).map((path) => ({ path, sealedAt: "", left: [] })),
  clear: { mostOnOneDocument: 0, perDocument: 0 },
});

describe("sealedTreeMarks", () => {
  it("marks every folder above a sealed file, and never a file", () => {
    const marks = sealedTreeMarks(
      listing({
        origins: [
          "/work/case/clients/hr/contract.pdf",
          "/work/case/clients/hr/letters/offer.docx",
          "/work/case/clients/notes.txt",
        ],
      }),
      "/work/case/",
    );
    expect([...marks]).toEqual([
      ["clients", { count: 3, folder: false }],
      ["clients/hr", { count: 2, folder: false }],
      ["clients/hr/letters", { count: 1, folder: false }],
    ]);
  });

  it("marks a sealed folder that holds nothing yet", () => {
    const marks = sealedTreeMarks(listing({ folders: ["/work/case/inbox/"] }), "/work/case");
    expect(marks.get("inbox")).toEqual({ count: 0, folder: true });
  });

  it("reads a Windows computer's paths", () => {
    const marks = sealedTreeMarks(
      listing({ origins: ["C:\\work\\case\\hr\\contract.pdf"], folders: ["C:\\work\\case\\hr"] }),
      "C:\\work\\case",
    );
    expect([...marks]).toEqual([["hr", { count: 1, folder: true }]]);
  });

  it("leaves out what lies outside the tree, was sealed from a copy, or is at its root", () => {
    const marks = sealedTreeMarks(
      listing({
        origins: ["/work/other/a.pdf", "/work/case-archive/b.pdf", undefined, "/work/case/c.pdf"],
        folders: ["/work/other/inbox", "/work/case"],
      }),
      "/work/case",
    );
    expect(marks.size).toBe(0);
    expect(sealedTreeMarks(null, "/work/case").size).toBe(0);
    expect(sealedTreeMarks(listing({ origins: ["/work/case/hr/a.pdf"] }), null).size).toBe(0);
  });
});
