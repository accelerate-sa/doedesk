import {
  type PrivacyStatus,
  type PrivacyTurnRecord,
  PROVIDER_FAILURE_UNMASKED_SEALED_CODE,
  type RunId,
  UNMASKED_SEALED_REFUSAL,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { ToolConfinement } from "./chatCopy.ts";
import {
  chatMaskingState,
  chatModeControl,
  folderHasSealed,
  isUnmaskedSealedRefusal,
  markedRunIds,
  refusedForSealedFiles,
  sendHeldByConfinement,
  sendHeldBySealing,
  threadRunPrivacy,
  turnPrivacyHeadline,
  type ThreadRunPrivacy,
} from "./threadPrivacy.ts";

const status = (fields: Partial<PrivacyStatus> = {}): PrivacyStatus => ({
  mode: "cloud",
  active: true,
  accountLabel: null,
  endpoint: null,
  vaultSize: 0,
  problem: null,
  profileAnswered: true,
  ...fields,
});

type MaskedRecord = Extract<PrivacyTurnRecord, { state: "masked" }>;

// Cast, so the fixture outlives the record's request counts, which the server is dropping.
const masked = (fields: Partial<MaskedRecord> = {}) =>
  ({
    state: "masked",
    replaced: [
      { kind: "PERSON", count: 2 },
      { kind: "IBAN", count: 1 },
    ],
    refused: 0,
    withheld: 0,
    ...fields,
  }) as unknown as MaskedRecord;

const turns = (...records: ReadonlyArray<PrivacyTurnRecord>): ReadonlyArray<ThreadRunPrivacy> =>
  records.map((privacy, index) => ({ runId: `run-${index}` as RunId, privacy }));

const CONFINABLE: ToolConfinement = { kind: "confinable" };
const NOT_CONFINABLE: ToolConfinement = { kind: "notConfinable", reason: "notProven" };
const REFUSED: ToolConfinement = { kind: "notConfinable", reason: "refused" };
const blockedTerms = {
  outstanding: true,
  blocked: true,
  termsVersion: null,
  privacyVersion: null,
  acceptedAt: null,
};

describe("chatMaskingState", () => {
  it.each([
    [
      "de-identification on",
      status(),
      CONFINABLE,
      turns(),
      { kind: "masked", sealed: 2, redacted: false },
    ],
    [
      "no tool chosen yet",
      status(),
      { kind: "unknown" },
      turns(),
      { kind: "masked", sealed: 2, redacted: false },
    ],
    [
      "de-identification turned off",
      status({ mode: "off", active: false }),
      CONFINABLE,
      turns(masked()),
      { kind: "notMasked", reason: "off" },
    ],
    [
      "turned back on after an unmasked turn",
      status(),
      CONFINABLE,
      turns({ state: "unmasked", reason: "off" }),
      { kind: "masked", sealed: 2, redacted: false },
    ],
    [
      "not set up yet",
      status({ mode: "unconfigured" }),
      CONFINABLE,
      turns(),
      { kind: "notSending", reason: "notSetUp" },
    ],
    [
      "de-identification is not running",
      status({ active: false, problem: "Detection could not start" }),
      CONFINABLE,
      turns(),
      { kind: "notSending", reason: "stopped" },
    ],
    [
      "DoeDesk Cloud refuses until the Terms are accepted",
      status({ acceptance: blockedTerms }),
      CONFINABLE,
      turns(),
      { kind: "notSending", reason: "terms" },
    ],
    [
      "a tool that cannot be de-identified on this computer",
      status(),
      NOT_CONFINABLE,
      turns(masked()),
      { kind: "notSending", reason: "cannotConfine" },
    ],
    [
      "such a tool while de-identification is off: sent as written, as everything is",
      status({ mode: "off", active: false }),
      NOT_CONFINABLE,
      turns(),
      { kind: "notMasked", reason: "off" },
    ],
  ] as const)("%s", (_name, privacyStatus, confinement, records, expected) => {
    expect(
      chatMaskingState({ status: privacyStatus, confinement, turns: records, sealed: 2 }),
    ).toEqual(expected);
  });

  it("follows the chat's own mode, whichever tool it uses", () => {
    const of = (
      mode: "redacted" | "unmasked",
      confinement: ToolConfinement = CONFINABLE,
      privacyStatus: PrivacyStatus | null = status(),
    ) =>
      chatMaskingState({
        status: privacyStatus,
        confinement,
        turns: turns(masked()),
        sealed: 0,
        mode,
      });
    expect(of("unmasked")).toEqual({ kind: "notMasked", reason: "chat" });
    expect(of("redacted")).toEqual({ kind: "masked", sealed: 0, redacted: true });
    // Unmasked needs no confinement: the tool runs in the real folder.
    expect(of("unmasked", NOT_CONFINABLE)).toEqual({ kind: "notMasked", reason: "chat" });
    expect(of("redacted", NOT_CONFINABLE)).toEqual({ kind: "notSending", reason: "cannotConfine" });
    // On another computer the chat's mode is still known, and outranks an older masked turn.
    expect(of("unmasked", CONFINABLE, null)).toEqual({ kind: "notMasked", reason: "chat" });
    expect(of("redacted", CONFINABLE, null)).toEqual({ kind: "masked", sealed: 0, redacted: true });
    // Whether de-identification is on there is not known here: only its own refusal says so.
    expect(of("redacted", NOT_CONFINABLE, null)).toEqual({
      kind: "masked",
      sealed: 0,
      redacted: true,
    });
    expect(of("redacted", REFUSED, null)).toEqual({ kind: "notSending", reason: "cannotConfine" });
  });

  it("says only what the chat's own last turn shows when it runs on another computer", () => {
    const remote = (records: ReadonlyArray<ThreadRunPrivacy>) =>
      chatMaskingState({ status: null, confinement: CONFINABLE, turns: records, sealed: 2 });
    expect(remote(turns())).toBeNull();
    expect(remote(turns(masked()))).toEqual({ kind: "masked", sealed: 0, redacted: false });
    // De-identification was off there when the last turn ran.
    expect(remote(turns(masked(), { state: "unmasked", reason: "off" }))).toEqual({
      kind: "notMasked",
      reason: "off",
    });
    // The chat was unmasked then and is masked now: the next turn has not said yet.
    expect(remote(turns({ state: "unmasked", reason: "chat" }))).toBeNull();
  });
});

describe("chatModeControl", () => {
  it.each([
    [
      "offers the three modes",
      status(),
      CONFINABLE,
      "redacted",
      { kind: "choose", mode: "redacted", deidentifies: true, sealed: false },
    ],
    [
      "starts masked",
      status(),
      CONFINABLE,
      undefined,
      { kind: "choose", mode: "masked", deidentifies: true, sealed: false },
    ],
    [
      "offers them for a tool it cannot de-identify, and says so",
      status(),
      NOT_CONFINABLE,
      "masked",
      { kind: "choose", mode: "masked", deidentifies: false, sealed: false },
    ],
    [
      "shows Unmasked while de-identification is off, and offers nothing else",
      status({ mode: "off", active: false }),
      CONFINABLE,
      "masked",
      { kind: "fixed", mode: "unmasked", reason: "off" },
    ],
    [
      "offers nothing before set-up",
      status({ mode: "unconfigured" }),
      CONFINABLE,
      "unmasked",
      { kind: "unavailable" },
    ],
    [
      "offers nothing while de-identification is not running",
      status({ active: false }),
      CONFINABLE,
      "unmasked",
      { kind: "unavailable" },
    ],
    [
      "offers nothing while the Terms are outstanding",
      status({ acceptance: blockedTerms }),
      CONFINABLE,
      "unmasked",
      { kind: "unavailable" },
    ],
  ] as const)("%s", (_name, privacyStatus, confinement, mode, expected) => {
    expect(chatModeControl({ status: privacyStatus, confinement, mode })).toEqual(expected);
  });

  it("only shows the mode of a chat on another computer", () => {
    expect(chatModeControl({ status: null, confinement: CONFINABLE, mode: "unmasked" })).toEqual({
      kind: "readOnly",
      mode: "unmasked",
    });
  });
});

describe("a folder with sealed files", () => {
  const none = { documents: [], folders: [] };
  it("is one with a sealed file or a sealed folder", () => {
    expect(folderHasSealed(null)).toBe(false);
    expect(folderHasSealed(none)).toBe(false);
    expect(folderHasSealed({ ...none, documents: [{}] })).toBe(true);
    expect(folderHasSealed({ ...none, folders: [{}] })).toBe(true);
  });

  it("offers no Unmasked, holds an Unmasked chat's message, and says why", () => {
    const sealedFolder = true;
    expect(chatModeControl({ status: status(), confinement: CONFINABLE, sealedFolder })).toEqual({
      kind: "choose",
      mode: "masked",
      deidentifies: true,
      sealed: true,
    });
    expect(sendHeldBySealing({ mode: "unmasked", sealedFolder })).toBe(true);
    expect(sendHeldBySealing({ mode: "masked", sealedFolder })).toBe(false);
    expect(sendHeldBySealing({ mode: "unmasked", sealedFolder: false })).toBe(false);
    const state = (mode: "masked" | "unmasked") =>
      chatMaskingState({
        status: status(),
        confinement: CONFINABLE,
        turns: [],
        sealed: 1,
        mode,
        sealedFolder,
      });
    expect(state("unmasked")).toEqual({ kind: "notSending", reason: "sealed" });
    expect(state("masked")).toEqual({ kind: "masked", sealed: 1, redacted: false });
  });

  it("knows the server's refusal by its code or by its sentence", () => {
    expect(isUnmaskedSealedRefusal({ code: PROVIDER_FAILURE_UNMASKED_SEALED_CODE })).toBe(true);
    expect(isUnmaskedSealedRefusal({ message: UNMASKED_SEALED_REFUSAL })).toBe(true);
    expect(isUnmaskedSealedRefusal({ code: "doedesk_not_sent", message: "other" })).toBe(false);
  });

  it("knows a refused change to Unmasked by the sentence under whatever wrapped it", () => {
    expect(refusedForSealedFiles(new Error(UNMASKED_SEALED_REFUSAL))).toBe(true);
    expect(
      refusedForSealedFiles({
        _tag: "DispatchError",
        message: "x",
        cause: UNMASKED_SEALED_REFUSAL,
      }),
    ).toBe(true);
    expect(refusedForSealedFiles({ message: "x", cause: new Error(UNMASKED_SEALED_REFUSAL) })).toBe(
      true,
    );
    expect(refusedForSealedFiles(new Error("Thread busy"))).toBe(false);
    expect(refusedForSealedFiles(undefined)).toBe(false);
  });
});

describe("sendHeldByConfinement", () => {
  it("holds a Masked or Redacted message to a tool that cannot be de-identified", () => {
    const held = (
      mode: "masked" | "redacted" | "unmasked" | undefined,
      confinement: ToolConfinement,
      privacyStatus: PrivacyStatus | null = status(),
    ) => sendHeldByConfinement({ status: privacyStatus, confinement, mode });
    expect(held(undefined, NOT_CONFINABLE)).toBe(true);
    expect(held("redacted", NOT_CONFINABLE)).toBe(true);
    // On another computer its settings are not known here: it decides, and once it has refused
    // a turn of the chat the next one is held here too.
    expect(held("masked", NOT_CONFINABLE, null)).toBe(false);
    expect(held("masked", REFUSED, null)).toBe(true);
    expect(held("unmasked", REFUSED, null)).toBe(false);
    expect(held("unmasked", NOT_CONFINABLE)).toBe(false);
    expect(held("masked", CONFINABLE)).toBe(false);
    expect(held("masked", { kind: "unknown" })).toBe(false);
    expect(held("masked", NOT_CONFINABLE, status({ mode: "off", active: false }))).toBe(false);
  });
});

describe("turnPrivacyHeadline", () => {
  it.each([
    [masked(), { kind: "replaced", count: 3 }],
    [masked({ replaced: [] }), { kind: "nothingFound" }],
    // A turn in a de-identified copy leads with that, not with a count: the count leaves out
    // what was replaced in Word, Excel, PowerPoint and PDF files.
    [
      masked({ replaced: [], copy: { files: 2, carried: 1, held: 0 } }),
      { kind: "copy", redacted: false },
    ],
    [masked({ copy: { files: 2, carried: 0, held: 1 } }), { kind: "copy", redacted: false }],
    [
      masked({ removed: true, copy: { files: 2, carried: 0, held: 0 } }),
      { kind: "copy", redacted: true },
    ],
    [masked({ removed: true }), { kind: "redacted", count: 3 }],
    // A message that could not be checked was not handed to the AI.
    [masked({ replaced: [], refused: 2 }), { kind: "notSent", count: 2 }],
    [{ state: "unmasked", reason: "off" }, { kind: "unmasked" }],
    [{ state: "unmasked", reason: "chat" }, { kind: "unmasked" }],
  ] as const)("%j", (record, expected) => {
    expect(turnPrivacyHeadline(record)).toEqual(expected);
  });
});

describe("markedRunIds", () => {
  it("marks turns with a replacement, and none from before a turn sent without masking", () => {
    const nothingFound = masked({ replaced: [] });
    const unmasked: PrivacyTurnRecord = { state: "unmasked", reason: "off" };
    expect(markedRunIds(turns(masked(), nothingFound, nothingFound, masked()))).toEqual([
      "run-0",
      "run-3",
    ]);
    // The unmasked turn resent the first two as written.
    expect(markedRunIds(turns(masked(), masked(), unmasked, masked()))).toEqual(["run-3"]);
    expect(markedRunIds(turns(masked(), unmasked))).toEqual([]);
    // A chat switched to unmasked resent everything too; a redacted turn sent no stand-in.
    expect(
      markedRunIds(
        turns(masked(), { state: "unmasked", reason: "chat" }, masked({ removed: true }), masked()),
      ),
    ).toEqual(["run-3"]);
  });
});

describe("threadRunPrivacy", () => {
  it("lists recorded runs oldest first and skips the rest", () => {
    const run = (id: string, ordinal: number, privacy?: PrivacyTurnRecord) =>
      ({ id, ordinal, ...(privacy === undefined ? {} : { privacy }) }) as never;
    expect(
      threadRunPrivacy([
        run("run-3", 3, { state: "unmasked", reason: "chat" }),
        run("run-2", 2),
        run("run-1", 1, { state: "unmasked", reason: "off" }),
      ]),
    ).toEqual([
      { runId: "run-1", privacy: { state: "unmasked", reason: "off" } },
      { runId: "run-3", privacy: { state: "unmasked", reason: "chat" } },
    ]);
  });
});
