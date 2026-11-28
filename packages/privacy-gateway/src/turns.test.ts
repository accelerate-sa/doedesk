import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { standInsByKind, TurnLedger } from "./turns.ts";

describe("TurnLedger", () => {
  it("adds up what was done for a chat until its turn is taken, and keeps chats apart", () => {
    const ledger = new TurnLedger();
    ledger.add("copy:one", { replaced: ["DOE_PERSON_AAAAA"], withheld: 2 });
    ledger.add("copy:one", { replaced: ["DOE_PERSON_AAAAA", "DOE_PHONE_BBBBB"], withheld: 1 });
    ledger.add("copy:two", { refused: 1, removed: true });

    expect(ledger.take("copy:one")).toEqual({
      refused: 0,
      replaced: ["DOE_PERSON_AAAAA", "DOE_PHONE_BBBBB"],
      // The most files left out at one time, not a sum: the copy is brought up to date each turn.
      withheld: 2,
      removed: false,
    });
    expect(ledger.take("copy:one")).toBeUndefined();
    expect(ledger.take("copy:two")).toEqual({
      refused: 1,
      replaced: [],
      withheld: 0,
      removed: true,
    });
  });

  it("drops the chat nobody asked about longest", () => {
    const ledger = new TurnLedger(undefined, { open: 2 });
    ledger.add("a", { refused: 1 });
    ledger.add("b", { refused: 1 });
    ledger.add("c", { refused: 1 });
    expect(ledger.take("a")).toBeUndefined();
    expect(ledger.take("c")?.refused).toBe(1);
  });

  it("keeps a turn's stand-ins across a restart, and no value", () => {
    const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "turns-"));
    const file = NodePath.join(directory, "turns.json");
    try {
      const ledger = new TurnLedger(file);
      ledger.keep("run-1", ["DOE_PERSON_AAAAA"]);
      ledger.flush();
      expect(new TurnLedger(file).kept("run-1")).toEqual(["DOE_PERSON_AAAAA"]);
      expect(NodeFS.readFileSync(file, "utf8")).toBe('{"run-1":["DOE_PERSON_AAAAA"]}');
    } finally {
      NodeFS.rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("standInsByKind", () => {
  it("counts stand-ins by kind, most first", () => {
    expect(standInsByKind(["DOE_PHONE_AAAAA", "DOE_PERSON_BBBBB", "DOE_PERSON_CCCCC"])).toEqual([
      { kind: "PERSON", count: 2 },
      { kind: "PHONE", count: 1 },
    ]);
  });
});
