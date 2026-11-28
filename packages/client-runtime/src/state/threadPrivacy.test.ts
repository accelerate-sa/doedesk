import type { PrivacyStatus, PrivacyTurnRecord, RunId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  chatMaskingState,
  chatModeControl,
  markedRunIds,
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
  directProviders: [],
  ...fields,
});

const masked = (fields: Partial<Extract<PrivacyTurnRecord, { state: "masked" }>> = {}) =>
  ({
    state: "masked",
    replaced: [
      { kind: "PERSON", count: 2 },
      { kind: "IBAN", count: 1 },
    ],
    rewritten: 3,
    refused: 0,
    redacted: 0,
    read: 0,
    withheld: 0,
    sealed: 0,
    attribution: "session",
    ...fields,
  }) satisfies PrivacyTurnRecord;

const turns = (...records: ReadonlyArray<PrivacyTurnRecord>): ReadonlyArray<ThreadRunPrivacy> =>
  records.map((privacy, index) => ({ runId: `run-${index}` as RunId, privacy }));

describe("chatMaskingState", () => {
  it.each([
    [
      "masking on, a measured tool",
      status(),
      "claudeAgent",
      turns(),
      { kind: "masked", sealed: 2, redacted: false },
    ],
    [
      "masking turned off",
      status({ mode: "off", active: false }),
      "claudeAgent",
      turns(masked()),
      { kind: "notMasked", reason: "off" },
    ],
    [
      "masking turned off for this tool only",
      status({ directProviders: ["codex"] }),
      "codex",
      turns(masked()),
      { kind: "notMasked", reason: "direct" },
    ],
    [
      "another tool is direct, this one is not",
      status({ directProviders: ["codex"] }),
      "claudeAgent",
      turns(),
      { kind: "masked", sealed: 2, redacted: false },
    ],
    [
      "masking turned back on after an unmasked turn",
      status(),
      "claudeAgent",
      turns({ state: "unmasked", reason: "off" }),
      { kind: "masked", sealed: 2, redacted: false },
    ],
    [
      "not set up yet: requests are refused",
      status({ mode: "unconfigured" }),
      "claudeAgent",
      turns(),
      { kind: "notSending", reason: "notSetUp" },
    ],
    [
      "the gateway did not start",
      status({ active: false, problem: "The privacy gateway could not start" }),
      "claudeAgent",
      turns(),
      { kind: "notSending", reason: "stopped" },
    ],
    [
      "DoeDesk Cloud refuses until the Terms are accepted",
      status({
        acceptance: {
          outstanding: true,
          blocked: true,
          termsVersion: null,
          privacyVersion: null,
          acceptedAt: null,
        },
      }),
      "claudeAgent",
      turns(),
      { kind: "notSending", reason: "terms" },
    ],
    [
      "a tool whose model hosts the gateway refuses",
      status(),
      "cursor",
      turns(),
      { kind: "notSending", reason: "blocked" },
    ],
    [
      "a tool nobody measured, before any turn",
      status(),
      "kiro",
      turns(),
      { kind: "unconfirmed", reason: "unmeasured" },
    ],
    [
      "a tool nobody measured, after a turn that was rewritten",
      status(),
      "kiro",
      turns(masked()),
      { kind: "masked", sealed: 2, redacted: false },
    ],
    [
      "a measured tool whose last turn the gateway did not see",
      status(),
      "claudeAgent",
      turns(masked(), { state: "unseen" }),
      { kind: "unconfirmed", reason: "unseen" },
    ],
    [
      "a turn where every request was refused proves nothing about masking",
      status(),
      "kiro",
      turns(masked({ rewritten: 0, refused: 2, replaced: [] })),
      { kind: "unconfirmed", reason: "unmeasured" },
    ],
  ] as const)("%s", (_name, privacyStatus, driver, records, expected) => {
    expect(chatMaskingState({ status: privacyStatus, driver, turns: records, sealed: 2 })).toEqual(
      expected,
    );
  });

  it("follows the chat's own mode where the gateway can tell the chat apart", () => {
    const of = (driver: string, mode: "redacted" | "unmasked", privacyStatus = status()) =>
      chatMaskingState({ status: privacyStatus, driver, turns: turns(masked()), sealed: 0, mode });
    expect(of("claudeAgent", "unmasked")).toEqual({ kind: "notMasked", reason: "chat" });
    expect(of("codex", "redacted")).toEqual({ kind: "masked", sealed: 0, redacted: true });
    // A tool whose requests name no chat is masked whatever the chat's mode says.
    expect(of("opencode", "unmasked")).toEqual({ kind: "masked", sealed: 0, redacted: false });
    // A setting outside the chat is said first: it is why the chat is sent as written.
    expect(of("claudeAgent", "redacted", status({ directProviders: ["claudeAgent"] }))).toEqual({
      kind: "notMasked",
      reason: "direct",
    });
    // On another computer the chat's mode is still known, and outranks an older masked turn.
    expect(
      chatMaskingState({
        status: null,
        driver: "claudeAgent",
        turns: turns(masked()),
        sealed: 0,
        mode: "unmasked",
      }),
    ).toEqual({ kind: "notMasked", reason: "chat" });
  });

  it("says only what the chat's own last turn shows when it runs on another computer", () => {
    const remote = (records: ReadonlyArray<ThreadRunPrivacy>) =>
      chatMaskingState({ status: null, driver: "claudeAgent", turns: records, sealed: 2 });
    expect(remote(turns())).toBeNull();
    expect(remote(turns(masked()))).toEqual({ kind: "masked", sealed: 0, redacted: false });
    expect(remote(turns(masked(), { state: "unmasked", reason: "direct" }))).toEqual({
      kind: "notMasked",
      reason: "direct",
    });
    expect(remote(turns({ state: "unseen" }))).toEqual({ kind: "unconfirmed", reason: "unseen" });
  });
});

describe("chatModeControl", () => {
  const blockedTerms = {
    outstanding: true,
    blocked: true,
    termsVersion: null,
    privacyVersion: null,
    acceptedAt: null,
  };
  it.each([
    [
      "offers the three modes",
      status(),
      "claudeAgent",
      "redacted",
      { kind: "choose", mode: "redacted" },
    ],
    ["starts masked", status(), "codex", undefined, { kind: "choose", mode: "masked" }],
    [
      "shows Unmasked while de-identification is off, and offers nothing else",
      status({ mode: "off", active: false }),
      "claudeAgent",
      "masked",
      { kind: "fixed", mode: "unmasked", reason: "off" },
    ],
    [
      "shows Unmasked for a tool set to direct in Settings",
      status({ directProviders: ["codex"] }),
      "codex",
      "redacted",
      { kind: "fixed", mode: "unmasked", reason: "direct" },
    ],
    [
      "offers nothing before set-up",
      status({ mode: "unconfigured" }),
      "claudeAgent",
      "unmasked",
      { kind: "unavailable" },
    ],
    [
      "offers nothing while the gateway is stopped",
      status({ active: false }),
      "claudeAgent",
      "unmasked",
      { kind: "unavailable" },
    ],
    [
      "offers nothing while the Terms are outstanding",
      status({ acceptance: blockedTerms }),
      "claudeAgent",
      "unmasked",
      { kind: "unavailable" },
    ],
    [
      "offers nothing for a tool it blocks",
      status(),
      "cursor",
      "unmasked",
      { kind: "unavailable" },
    ],
    [
      "offers nothing for a tool whose requests name no chat",
      status(),
      "opencode",
      "unmasked",
      { kind: "unavailable" },
    ],
  ] as const)("%s", (_name, privacyStatus, driver, mode, expected) => {
    expect(chatModeControl({ status: privacyStatus, driver, mode })).toEqual(expected);
  });

  it("only shows the mode of a chat on another computer", () => {
    expect(chatModeControl({ status: null, driver: "claudeAgent", mode: "unmasked" })).toEqual({
      kind: "readOnly",
      mode: "unmasked",
    });
  });
});

describe("turnPrivacyHeadline", () => {
  it.each([
    [masked(), { kind: "replaced", count: 3 }],
    [masked({ replaced: [] }), { kind: "nothingFound" }],
    [masked({ replaced: [], rewritten: 0, refused: 2 }), { kind: "notSent", count: 2 }],
    [masked({ removed: true }), { kind: "redacted", count: 3 }],
    [{ state: "unmasked", reason: "off" }, { kind: "unmasked" }],
    [{ state: "unmasked", reason: "chat" }, { kind: "unmasked" }],
    [{ state: "unseen" }, { kind: "unseen" }],
  ] as const)("%j", (record, expected) => {
    expect(turnPrivacyHeadline(record)).toEqual(expected);
  });
});

describe("markedRunIds", () => {
  it("marks turns with a replacement, and none from before a turn sent without masking", () => {
    const nothingFound = masked({ replaced: [] });
    const unmasked: PrivacyTurnRecord = { state: "unmasked", reason: "direct" };
    expect(markedRunIds(turns(masked(), nothingFound, { state: "unseen" }, masked()))).toEqual([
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
        run("run-3", 3, { state: "unseen" }),
        run("run-2", 2),
        run("run-1", 1, { state: "unmasked", reason: "off" }),
      ]),
    ).toEqual([
      { runId: "run-1", privacy: { state: "unmasked", reason: "off" } },
      { runId: "run-3", privacy: { state: "unseen" } },
    ]);
  });
});
