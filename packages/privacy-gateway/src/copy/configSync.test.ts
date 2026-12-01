import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { MAX_CARRIED_FILE } from "./carry.ts";
import {
  advanceSnapshot,
  applyConfigChanges,
  codexMacLinuxWritableCustomizations,
  diffCarriedEntries,
  ensureCodexCustomizations,
  restoreInPlace,
  snapshotCarriedEntries,
  sweepCarriedConfig,
  trackCarriedConfig,
  trackedCarriedConfig,
  untrackCarriedConfig,
} from "./configSync.ts";
import { windowsFileSystem } from "./windowsFiles.ts";

const made: Array<string> = [];
const folder = (): string => {
  const path = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "config-")));
  made.push(path);
  return path;
};
afterEach(() => {
  for (const path of made.splice(0)) NodeFS.rmSync(path, { recursive: true, force: true });
});

const put = (root: string, path: string, text: string, mode?: number): void => {
  const file = NodePath.join(root, ...path.split("/"));
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
  NodeFS.writeFileSync(file, text);
  if (mode !== undefined) NodeFS.chmodSync(file, mode);
};
const read = (root: string, path: string): string =>
  NodeFS.readFileSync(NodePath.join(root, ...path.split("/")), "utf8");

const ENTRIES = ["CLAUDE.md", "settings.json", "skills"];
const restore = (text: string): string => text.replaceAll("DOE_PERSON_AB2CD", "Sara Haddad");

describe("a chat's reusable settings", () => {
  it("finds what was added, changed and deleted under the named entries alone", () => {
    const inside = folder();
    put(inside, "CLAUDE.md", "be brief\n");
    put(inside, "skills/a/SKILL.md", "a\n");
    put(inside, "skills/b/SKILL.md", "b\n");
    put(inside, "projects/chat.jsonl", "a past chat\n");
    const snapshot = snapshotCarriedEntries(inside, ENTRIES);
    expect(Object.keys(snapshot).toSorted()).toEqual([
      "CLAUDE.md",
      "skills/a/SKILL.md",
      "skills/b/SKILL.md",
    ]);

    put(inside, "CLAUDE.md", "be thorough\n");
    put(inside, "skills/c/SKILL.md", "c\n");
    put(inside, "settings.json", "{}");
    put(inside, "projects/chat.jsonl", "more\n");
    put(inside, "history.jsonl", "a past prompt\n");
    NodeFS.rmSync(NodePath.join(inside, "skills", "b"), { recursive: true });

    const changes = diffCarriedEntries(snapshot, inside, ENTRIES);
    expect(changes.map((change) => [change.kind, change.path])).toEqual([
      ["modified", "CLAUDE.md"],
      ["added", "settings.json"],
      ["deleted", "skills/b/SKILL.md"],
      ["added", "skills/c/SKILL.md"],
    ]);
    expect(diffCarriedEntries(advanceSnapshot(snapshot, changes), inside, ENTRIES)).toEqual([]);
  });

  it("never reads a sign-in, whatever list names it", () => {
    const inside = folder();
    put(inside, "antigravity-acp/antigravity-oauth-token", "token");
    put(inside, "skills/auth.json", "{}");
    put(inside, ".credentials.json", "{}");
    const entries = ["antigravity-acp", "skills", ".credentials.json"];
    expect(snapshotCarriedEntries(inside, entries)).toEqual({});
    expect(diffCarriedEntries({}, inside, entries)).toEqual([]);
  });

  it.skipIf(windowsFileSystem)(
    "skips a link made inside the sandbox, and a file too large for a setting",
    () => {
      const inside = folder();
      const secret = folder();
      put(secret, "tax.txt", "a real file\n");
      put(inside, "skills/a/SKILL.md", "a\n");
      const snapshot = snapshotCarriedEntries(inside, ENTRIES);

      NodeFS.symlinkSync(NodePath.join(secret, "tax.txt"), NodePath.join(inside, "skills", "leak"));
      NodeFS.symlinkSync(secret, NodePath.join(inside, "skills", "folder"));
      NodeFS.rmSync(NodePath.join(inside, "skills", "a", "SKILL.md"));
      NodeFS.symlinkSync(
        NodePath.join(secret, "tax.txt"),
        NodePath.join(inside, "skills", "a", "SKILL.md"),
      );
      NodeFS.symlinkSync(NodePath.join(secret, "tax.txt"), NodePath.join(inside, "CLAUDE.md"));
      NodeFS.writeFileSync(
        NodePath.join(inside, "skills", "big.bin"),
        Buffer.alloc(MAX_CARRIED_FILE + 1),
      );

      expect(diffCarriedEntries(snapshot, inside, ENTRIES)).toEqual([]);
    },
  );

  it("writes changes to the person's folder with their values put back", () => {
    const inside = folder();
    const host = folder();
    put(host, "CLAUDE.md", "be brief\n");
    put(host, "skills/old/SKILL.md", "old\n");
    put(inside, "CLAUDE.md", "be brief\n");
    put(inside, "skills/old/SKILL.md", "old\n");
    const snapshot = snapshotCarriedEntries(inside, ENTRIES);

    put(inside, "CLAUDE.md", "Write to DOE_PERSON_AB2CD.\n");
    put(inside, "skills/new/run.sh", "#!/bin/sh\n", 0o700);
    put(inside, "skills/new/icon.bin", "\u0000DOE_PERSON_AB2CD");
    NodeFS.rmSync(NodePath.join(inside, "skills", "old", "SKILL.md"));

    const changes = diffCarriedEntries(snapshot, inside, ENTRIES);
    const applied = applyConfigChanges({ hostRoot: host, changes, restore });

    expect(applied).toEqual(changes);
    expect(read(host, "CLAUDE.md")).toBe("Write to Sara Haddad.\n");
    expect(read(host, "skills/new/icon.bin")).toBe("\u0000DOE_PERSON_AB2CD");
    expect(NodeFS.existsSync(NodePath.join(host, "skills", "old", "SKILL.md"))).toBe(false);
    if (!windowsFileSystem) {
      expect(NodeFS.statSync(NodePath.join(host, "skills", "new", "run.sh")).mode & 0o100).toBe(
        0o100,
      );
    }
    expect(NodeFS.readdirSync(host).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it.skipIf(windowsFileSystem)(
    "writes through a link the person keeps, and leaves the link a link",
    () => {
      const inside = folder();
      const profile = folder();
      const own = folder();
      put(own, "GEMINI.md", "old\n");
      put(own, "config/skills/a/SKILL.md", "a\n");
      NodeFS.mkdirSync(NodePath.join(profile, "config"));
      NodeFS.symlinkSync(NodePath.join(own, "GEMINI.md"), NodePath.join(profile, "GEMINI.md"));
      NodeFS.symlinkSync(
        NodePath.join(own, "config", "skills"),
        NodePath.join(profile, "config", "skills"),
      );
      const entries = ["GEMINI.md", "config/skills"];
      put(inside, "GEMINI.md", "old\n");
      put(inside, "config/skills/a/SKILL.md", "a\n");
      const snapshot = snapshotCarriedEntries(inside, entries);

      put(inside, "GEMINI.md", "new\n");
      put(inside, "config/skills/b/deep/SKILL.md", "b\n");
      const changes = diffCarriedEntries(snapshot, inside, entries);
      expect(applyConfigChanges({ hostRoot: profile, changes, restore })).toEqual(changes);

      expect(NodeFS.lstatSync(NodePath.join(profile, "GEMINI.md")).isSymbolicLink()).toBe(true);
      expect(NodeFS.lstatSync(NodePath.join(profile, "config", "skills")).isSymbolicLink()).toBe(
        true,
      );
      expect(read(own, "GEMINI.md")).toBe("new\n");
      expect(read(own, "config/skills/b/deep/SKILL.md")).toBe("b\n");
    },
  );

  it.skipIf(windowsFileSystem)("writes nothing through a link to nothing or onto a folder", () => {
    const inside = folder();
    const host = folder();
    const elsewhere = folder();
    NodeFS.symlinkSync(NodePath.join(elsewhere, "made.md"), NodePath.join(host, "CLAUDE.md"));
    NodeFS.mkdirSync(NodePath.join(host, "settings.json"));
    put(inside, "CLAUDE.md", "new\n");
    put(inside, "settings.json", "{}");

    const changes = diffCarriedEntries({}, inside, ENTRIES);
    expect(applyConfigChanges({ hostRoot: host, changes, restore })).toEqual([]);
    expect(NodeFS.readdirSync(elsewhere)).toEqual([]);
    expect(NodeFS.statSync(NodePath.join(host, "settings.json")).isDirectory()).toBe(true);
  });

  it("refuses a path that leaves the folder", () => {
    const inside = folder();
    const host = folder();
    put(inside, "x", "x\n");
    const source = NodePath.join(inside, "x");
    const applied = applyConfigChanges({
      hostRoot: NodePath.join(host, "sub"),
      changes: [
        { path: "../escaped.md", kind: "added", source },
        { path: "skills/../../escaped.md", kind: "added", source },
        { path: "auth.json", kind: "added", source },
      ],
      restore,
    });
    expect(applied).toEqual([]);
    expect(NodeFS.readdirSync(host)).toEqual([]);
  });
});

describe("what a program was started with", () => {
  it("is kept from its first start, and forgotten with the copy", () => {
    const inside = folder();
    const host = folder();
    const work = NodePath.join(folder(), "w");
    put(inside, "CLAUDE.md", "be brief\n");
    const config = { hostRoot: host, insideRoot: inside, entries: ENTRIES };
    const first = trackCarriedConfig(work, config);
    put(inside, "CLAUDE.md", "changed in between\n");
    expect(trackCarriedConfig(work, config)).toBe(first);
    expect(trackedCarriedConfig(work)?.snapshot).toEqual(first.snapshot);
    // Another folder of the person's is another start.
    expect(trackCarriedConfig(work, { ...config, hostRoot: folder() })).not.toBe(first);

    sweepCarriedConfig(new Set([work]));
    expect(trackedCarriedConfig(work)).toBeDefined();
    sweepCarriedConfig(new Set());
    expect(trackedCarriedConfig(work)).toBeUndefined();
    trackCarriedConfig(work, config);
    untrackCarriedConfig(work);
    expect(trackedCarriedConfig(work)).toBeUndefined();
  });
});

describe("Codex's own folder on macOS and Linux", () => {
  it("opens instructions, skills and prompts for writing, and nothing else", () => {
    const home = folder();
    for (const closed of ["auth.json", "history.jsonl", "config.toml"]) put(home, closed, "");
    NodeFS.mkdirSync(NodePath.join(home, "memories"));
    NodeFS.mkdirSync(NodePath.join(home, "sessions"));
    expect(codexMacLinuxWritableCustomizations(home)).toEqual({});

    ensureCodexCustomizations(home);
    expect(codexMacLinuxWritableCustomizations(home)).toEqual({
      [NodePath.join(home, "AGENTS.md")]: "write",
      [NodePath.join(home, "skills")]: "write",
      [NodePath.join(home, "prompts")]: "write",
    });
    expect(read(home, "AGENTS.md")).toBe("");
  });

  it("makes nothing where Codex has no folder", () => {
    const missing = NodePath.join(folder(), "none");
    ensureCodexCustomizations(missing);
    expect(NodeFS.existsSync(missing)).toBe(false);
  });

  it("puts the person's values back in the files Codex wrote there", () => {
    const home = folder();
    put(home, "AGENTS.md", "be brief\n");
    put(home, "skills/a/SKILL.md", "For DOE_PERSON_AB2CD, kept from before.\n");
    put(home, "history.jsonl", "DOE_PERSON_AB2CD\n");
    const entries = ["AGENTS.md", "skills", "prompts"];
    const snapshot = snapshotCarriedEntries(home, entries, { linkedEntries: true });

    put(home, "AGENTS.md", "Write to DOE_PERSON_AB2CD.\n");
    put(home, "history.jsonl", "DOE_PERSON_AB2CD again\n");
    const done = restoreInPlace({ root: home, entries, snapshot, restore });

    expect(done.restored).toBe(1);
    expect(read(home, "AGENTS.md")).toBe("Write to Sara Haddad.\n");
    expect(read(home, "skills/a/SKILL.md")).toBe("For DOE_PERSON_AB2CD, kept from before.\n");
    expect(read(home, "history.jsonl")).toBe("DOE_PERSON_AB2CD again\n");
    expect(diffCarriedEntries(done.snapshot, home, entries, { linkedEntries: true })).toEqual([]);
  });
});
