import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { startConfined } from "./confined.ts";
import {
  CLAUDE_FOLDER,
  CODEX_FOLDER,
  GEMINI_FOLDER,
  isRecord,
  unclassifiedEntries,
} from "./records.ts";
import {
  bubblewrapArguments,
  type Confinement,
  SandboxUnavailableError,
  seatbeltProfile,
} from "./sandbox.ts";
import { CONFINED_TOOLS } from "./tools.ts";

const temp = (): { readonly path: string } & Disposable => {
  const path = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "own-")));
  return { path, [Symbol.dispose]: () => NodeFS.rmSync(path, { recursive: true, force: true }) };
};

const CLAUDE = CONFINED_TOOLS.claudeAgent!;
const HOME = "/Users/person";
const confinement = (over: Partial<Confinement> = {}): Confinement => ({
  place: {
    work: "/Users/Shared/DoeDesk/a1/work",
    temp: "/Users/Shared/DoeDesk/a1/t",
    real: `${HOME}/Documents/case`,
  },
  home: "/Users/Shared/DoeDesk/a1/h",
  programFolders: [],
  tunnel: { port: 4100 },
  ...over,
});

describe("an AI tool's own folder, and its records of past chats", () => {
  it("names each tool's records, by name or by the start of one, and what is in them", () => {
    for (const name of ["projects", "projects/-Users-person-case/a1.jsonl", "history.jsonl"]) {
      expect(isRecord(CLAUDE_FOLDER, name)).toBe(true);
    }
    for (const name of ["settings.json", ".credentials.json", "skills", "projectsettings"]) {
      expect(isRecord(CLAUDE_FOLDER, name)).toBe(false);
    }
    expect(isRecord(CODEX_FOLDER, "memories_1.sqlite-wal")).toBe(true);
    expect(isRecord(CODEX_FOLDER, "config.toml")).toBe(false);
    expect(isRecord(GEMINI_FOLDER, "antigravity/conversations")).toBe(true);
    for (const folder of [CLAUDE_FOLDER, CODEX_FOLDER, GEMINI_FOLDER]) {
      for (const why of Object.values(folder.records)) expect(why.length).toBeGreaterThan(5);
    }
    // What a new version adds is open, and reported until it is classified.
    expect(
      unclassifiedEntries(CLAUDE_FOLDER, ["settings.json", "projects", "new-thing", "debug"]),
    ).toEqual(["new-thing"]);
  });

  it("on macOS opens the folder's other entries and the Keychain in place, and no record", () => {
    const profile = seatbeltProfile(
      CLAUDE,
      confinement({
        own: {
          real: `${HOME}/.claude`,
          inside: ".claude",
          open: ["settings.json", "skills", "new-thing"],
          records: [],
        },
        keychains: [`${HOME}/Library/Keychains`],
      }),
    );
    const opened = profile
      .split("\n")
      .find((line) => line.startsWith("(allow file-read* file-write*"));
    expect(opened).toContain(`(subpath "${HOME}/.claude/settings.json")`);
    expect(opened).toContain(`(subpath "${HOME}/.claude/new-thing")`);
    expect(opened).toContain(`(subpath "${HOME}/Library/Keychains")`);
    expect(profile).not.toContain(`${HOME}/.claude/projects`);
    expect(profile).not.toContain(`(subpath "${HOME}/.claude")`);
    expect(profile).toContain('(global-name "com.apple.SecurityServer")');
    expect(profile).toContain(
      '(allow user-preference-read (preference-domain "com.apple.security"))',
    );
    // A program not described so reaches neither.
    const plain = seatbeltProfile({ name: "tool" }, confinement());
    expect(plain).not.toContain("SecurityServer");
    expect(plain).not.toContain("user-preference-read");
  });

  it("on Linux binds the folder whole where the program looks, the chat's own over each record", () => {
    const args = bubblewrapArguments(
      confinement({
        tunnel: { socket: "/var/tmp/doedesk-1000/tunnel" },
        own: {
          real: "/home/person/.claude",
          inside: ".claude",
          open: [],
          records: ["projects", "history.jsonl"],
        },
      }),
      "/usr/bin/node",
    );
    const at = "/Users/Shared/DoeDesk/a1/h/.claude";
    const folder = args.findIndex(
      (arg, index) => arg === "--bind" && args[index + 1] === "/home/person/.claude",
    );
    expect(args[folder + 2]).toBe(at);
    for (const record of ["projects", "history.jsonl"]) {
      const cover = args.findIndex(
        (arg, index) => arg === "--bind" && args[index + 2] === `${at}/${record}`,
      );
      // Read where the app made it outside, the chat's own; mounted after the folder.
      expect(args[cover + 1]).toBe(`${at}/${record}`);
      expect(cover).toBeGreaterThan(folder);
      expect(cover).toBeLessThan(args.indexOf("--remount-ro"));
    }
  });

  it("lays the folder out for each system, and writes no record of the person's anywhere", async () => {
    using folder = temp();
    const at = (...parts: ReadonlyArray<string>) => NodePath.join(folder.path, ...parts);
    for (const part of ["chat/work", "chat/t", "home/.claude/skills", "home/.claude/projects/p"]) {
      NodeFS.mkdirSync(at(part), { recursive: true });
    }
    NodeFS.writeFileSync(at("home/.claude/settings.json"), "{}");
    NodeFS.writeFileSync(at("home/.claude/projects/p/a1.jsonl"), "a past chat");
    const start = (platform: string, chat: string) =>
      startConfined({
        tool: CLAUDE,
        place: { work: at(chat, "work"), temp: at(chat, "t"), real: "/Users/person/case" },
        program: {
          command: "/bin/sh",
          args: [],
          // As the app gives it: the chat's own settings folder named.
          environment: { CLAUDE_CONFIG_DIR: at(chat, "h", ".claude") },
        },
        host: {
          platform,
          home: at("home"),
          keychains: [],
          bubblewrap: "/usr/bin/bwrap",
          node: process.execPath,
        },
      });

    // The macOS layout writes the Keychain search list with macOS's own `security`.
    if (NodeFS.existsSync("/usr/bin/security")) {
      const mac = await start("darwin", "chat");
      await mac.close();
      const inside = at("chat/h/.claude");
      expect(NodeFS.readlinkSync(NodePath.join(inside, "settings.json"))).toBe(
        at("home/.claude/settings.json"),
      );
      expect(NodeFS.readlinkSync(NodePath.join(inside, "skills"))).toBe(at("home/.claude/skills"));
      expect(NodeFS.existsSync(NodePath.join(inside, "projects"))).toBe(false);
      // Unset: Claude Code then names its Keychain entry as the person's own Claude Code does.
      expect(Object.keys(mac.environment)).not.toContain("CLAUDE_CONFIG_DIR");
      // The Keychain files its entry under the account name, which Claude Code reads from USER.
      expect(mac.environment.USER).toBe(NodeOS.userInfo().username);
      expect(mac.inherited({ CLAUDE_CONFIG_DIR: inside, CLAUDE_CODE_TMPDIR: "t" })).toEqual({
        CLAUDE_CODE_TMPDIR: "t",
      });
    }

    NodeFS.mkdirSync(at("linux/work"), { recursive: true });
    NodeFS.mkdirSync(at("linux/t"), { recursive: true });
    const linux = await start("linux", "linux");
    await linux.close();
    const ours = at("linux/h/.claude");
    expect(NodeFS.statSync(NodePath.join(ours, "projects")).isDirectory()).toBe(true);
    expect(NodeFS.readdirSync(NodePath.join(ours, "projects"))).toEqual([]);
    expect(NodeFS.readFileSync(NodePath.join(ours, ".claude.json"), "utf8")).toBe("{}");
    expect(NodeFS.lstatSync(NodePath.join(ours, "settings.json"), { throwIfNoEntry: false })).toBe(
      undefined,
    );
    // Mount points for the records the person's folder did not have yet: empty, theirs untouched.
    expect(NodeFS.readFileSync(at("home/.claude/history.jsonl"), "utf8")).toBe("");
    expect(NodeFS.readFileSync(at("home/.claude/projects/p/a1.jsonl"), "utf8")).toBe("a past chat");
    expect(linux.args).toContain(at("home/.claude"));
    expect(linux.environment.CLAUDE_CONFIG_DIR).toBe(NodeFS.realpathSync(ours));
    expect(linux.environment.USER).toBeUndefined();
  });

  it("on macOS refuses an account kept in a moved folder, whose Keychain entry it would not find", async () => {
    using folder = temp();
    const at = (...parts: ReadonlyArray<string>) => NodePath.join(folder.path, ...parts);
    for (const part of ["chat/work", "chat/t", "home/.claude", "second/skills"]) {
      NodeFS.mkdirSync(at(part), { recursive: true });
    }
    const start = (platform: string) =>
      startConfined({
        tool: CLAUDE,
        place: { work: at("chat/work"), temp: at("chat/t"), real: "/Users/person/case" },
        program: {
          command: "/bin/sh",
          args: [],
          environment: { CLAUDE_CONFIG_DIR: at("second") },
        },
        host: {
          platform,
          home: at("home"),
          keychains: [],
          bubblewrap: "/usr/bin/bwrap",
          node: process.execPath,
        },
      });

    await expect(start("darwin")).rejects.toThrow(SandboxUnavailableError);
    await expect(start("darwin")).rejects.toThrow(/kept in another folder, so nothing was sent/);
    // Nothing of the chat was laid out, and the moved folder was not linked anywhere.
    expect(NodeFS.existsSync(at("chat/h"))).toBe(false);

    // On Linux the sign-in is a file in the folder, reached in place: the moved folder is bound.
    const linux = await start("linux");
    await linux.close();
    expect(linux.args).toContain(at("second"));
  });
});
