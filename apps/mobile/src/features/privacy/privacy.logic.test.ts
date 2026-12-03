import type {
  PrivacySealedListing,
  PrivacySealedProvenanceSpan,
  PrivacyStatus,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import {
  highlightValueInQuote,
  newChatPrivacyMode,
  sealedFolderOf,
  sealingHoldOf,
  segmentOutputWithProvenance,
  sharedFileName,
  startingChatMode,
  termsAcceptanceBlocks,
  termsAcceptanceDue,
  turnBadgeText,
  valuesByKind,
  vaultLists,
} from "./privacy.logic";

const status = (fields: Partial<PrivacyStatus> = {}): PrivacyStatus => ({
  mode: "cloud",
  active: true,
  accountLabel: "a@example.com",
  endpoint: null,
  vaultSize: 0,
  problem: null,
  profileAnswered: true,
  ...fields,
});

const sealedListing: PrivacySealedListing = {
  documents: [
    {
      handle: "DOC_1",
      name: "contract.pdf",
      mediaType: "application/pdf",
      characters: 10,
      lines: 1,
      addedAt: "2026-12-01T10:00:00.000Z",
    },
  ],
  outputs: [],
  clear: { mostOnOneDocument: 0, perDocument: 20 },
};

it("starts a new chat in the mode used last, but never Unmasked beside sealed files", () => {
  expect(startingChatMode(null, false)).toBe("masked");
  expect(startingChatMode(status({ lastChatMode: "redacted" }), false)).toBe("redacted");
  expect(startingChatMode(status({ lastChatMode: "unmasked" }), false)).toBe("unmasked");
  expect(startingChatMode(status({ lastChatMode: "unmasked" }), true)).toBe("masked");

  // Masked is the computer's own default, so it is left unsaid.
  expect(
    newChatPrivacyMode({ status: status(), chosen: null, sealedFolder: false }),
  ).toBeUndefined();
  expect(
    newChatPrivacyMode({
      status: status({ lastChatMode: "redacted" }),
      chosen: null,
      sealedFolder: false,
    }),
  ).toBe("redacted");
  // The person's choice for the draft outranks the mode they used last.
  expect(
    newChatPrivacyMode({
      status: status({ lastChatMode: "unmasked" }),
      chosen: "masked",
      sealedFolder: false,
    }),
  ).toBeUndefined();
  // Unmasked is never asked for in a folder with sealed files, chosen or remembered.
  expect(
    newChatPrivacyMode({ status: status(), chosen: "unmasked", sealedFolder: true }),
  ).toBeUndefined();
  // While the computer has not answered, its own server decides.
  expect(newChatPrivacyMode({ status: null, chosen: null, sealedFolder: false })).toBeUndefined();
});

it("counts a folder as sealed only on a computer that holds sealed files", () => {
  expect(sealedFolderOf(status(), sealedListing)).toBe(false);
  expect(sealedFolderOf(status({ sealedDocuments: 1 }), sealedListing)).toBe(true);
  expect(sealedFolderOf(status({ sealedFolders: 1 }), { ...sealedListing, documents: [] })).toBe(
    false,
  );
  expect(sealedFolderOf(status({ sealedDocuments: 1 }), null)).toBe(false);
});

it("asks for the Terms only of a signed-in account that uses DoeDesk Cloud", () => {
  const outstanding = {
    outstanding: true,
    blocked: false,
    termsVersion: "2",
    privacyVersion: "2",
    acceptedAt: "2026-10-01T00:00:00.000Z",
  };
  expect(termsAcceptanceDue(status({ acceptance: outstanding }))).toBe(true);
  expect(termsAcceptanceBlocks(status({ acceptance: outstanding }))).toBe(false);
  expect(termsAcceptanceBlocks(status({ acceptance: { ...outstanding, blocked: true } }))).toBe(
    true,
  );
  // An own detection service needs no account, and so no acceptance.
  expect(
    termsAcceptanceDue(
      status({ mode: "selfHosted", acceptance: { ...outstanding, blocked: true } }),
    ),
  ).toBe(false);
  const ownServices = {
    ocr: { provider: "own", ready: true },
    detect: { provider: "own", ready: true },
    worker: { provider: "own", ready: true },
  };
  expect(termsAcceptanceDue(status({ acceptance: outstanding, providers: ownServices }))).toBe(
    false,
  );
  expect(termsAcceptanceBlocks(null)).toBe(false);
});

it("names a turn's badge by what was done for it", () => {
  expect(turnBadgeText({ kind: "replaced", count: 4 })).toBe("De-identified · 4");
  expect(turnBadgeText({ kind: "redacted", count: 2 })).toBe("Redacted · 2");
  expect(turnBadgeText({ kind: "nothingFound" })).toBe("Checked");
  expect(turnBadgeText({ kind: "notSent", count: 1 })).toBe("Held · 1");
  expect(turnBadgeText({ kind: "copy", redacted: false })).toBe("Masked");
  expect(turnBadgeText({ kind: "copy", redacted: true })).toBe("Redacted");
  expect(turnBadgeText({ kind: "unmasked" })).toBe("Unmasked");
});

it("lists a turn's values under their kinds, a kind the counts leave out included", () => {
  const values = [
    { token: "DOE_ORG_1", kind: "ORG", value: "Acme", sealed: false },
    { token: "DOE_PERSON_1", kind: "PERSON", value: "Layla", sealed: false },
    { token: "DOE_CASE_1", kind: "CASE", value: "44/2026", sealed: true },
  ];
  expect(
    valuesByKind([{ kind: "PERSON" }, { kind: "ORG" }, { kind: "EMAIL" }], values).map((group) => [
      group.kind,
      group.values.map((value) => value.token),
    ]),
  ).toEqual([
    ["PERSON", ["DOE_PERSON_1"]],
    ["ORG", ["DOE_ORG_1"]],
    ["CASE", ["DOE_CASE_1"]],
  ]);
});

const span = (fields: Partial<PrivacySealedProvenanceSpan>): PrivacySealedProvenanceSpan => ({
  start: 0,
  end: 0,
  written: "",
  kind: "document",
  handle: "DOC_1",
  documentName: "contract.pdf",
  field: "fee",
  ...fields,
});

it("marks a finished file's values only where the text is the value it claims", () => {
  const text = "Fee: 4,500 SAR, due 1 March.";
  const segments = segmentOutputWithProvenance(text, [
    span({ start: 20, end: 27, written: "1 March" }),
    span({ start: 5, end: 14, written: "4,500 SAR" }),
    // A stale span would highlight the wrong words, so it is dropped.
    span({ start: 0, end: 3, written: "Tax" }),
    // So is one that runs into a value already marked, and one past the end.
    span({ start: 8, end: 14, written: "00 SAR" }),
    span({ start: 25, end: 40, written: "ch." }),
  ]);
  expect(segments.map((segment) => [segment.kind, segment.text])).toEqual([
    ["text", "Fee: "],
    ["span", "4,500 SAR"],
    ["text", ", due "],
    ["span", "1 March"],
    ["text", "."],
  ]);
  expect(segments.flatMap((segment) => (segment.kind === "span" ? [segment.index] : []))).toEqual([
    0, 1,
  ]);
});

it("finds a value in its source quote, ignoring case where the lengths allow", () => {
  expect(highlightValueInQuote("The fee is 4,500 SAR in total.", "4,500 SAR")).toEqual({
    before: "The fee is ",
    match: "4,500 SAR",
    after: " in total.",
  });
  expect(highlightValueInQuote("Signed by LAYLA HASSAN.", "Layla Hassan")?.match).toBe(
    "LAYLA HASSAN",
  );
  expect(highlightValueInQuote("Signed by someone.", "Layla")).toBeNull();
  expect(highlightValueInQuote("anything", "")).toBeNull();
});

it("keeps a shared file's name inside the phone's own cache folder", () => {
  expect(sharedFileName("reports/q3/summary.md")).toBe("summary.md");
  expect(sharedFileName("..\\..\\secrets.txt")).toBe("secrets.txt");
  expect(sharedFileName("../.env")).toBe("env");
  expect(sharedFileName("/")).toBe("file.txt");
});

it("splits a computer's vault into the lists a person manages", () => {
  const entry = (token: string, fields: object = {}) => ({
    token,
    kind: "PERSON",
    value: token.toLowerCase(),
    ...fields,
  });
  const lists = vaultLists({
    entries: [entry("A"), entry("B", { pinned: true }), entry("C", { removable: false })],
    unmasked: [entry("D")],
  });
  expect(lists.alwaysHidden.map((value) => value.token)).toEqual(["B"]);
  expect(lists.neverHidden.map((value) => value.token)).toEqual(["D"]);
  expect(lists.hidden.map((value) => value.token)).toEqual(["A", "C"]);
  // An older computer says nothing of what is never hidden.
  expect(vaultLists({ entries: [] }).neverHidden).toEqual([]);
});

it("finds the turn of a folder that waits for a file to be sealed", () => {
  const waiting = status({
    sealingBeforeTurn: [{ project: "project-2", folder: "signed", files: 3 }],
  });
  expect(sealingHoldOf(waiting, "project-2")).toEqual({ folder: "signed", files: 3 });
  expect(sealingHoldOf(waiting, "project-1")).toBeNull();
  expect(sealingHoldOf(waiting, null)).toBeNull();
  expect(sealingHoldOf(null, "project-2")).toBeNull();
});
