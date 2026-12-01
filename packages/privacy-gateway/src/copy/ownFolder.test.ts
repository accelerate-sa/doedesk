import * as NodeCrypto from "node:crypto";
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

  it("on macOS opens the Keychain in place, and nothing of the tool's own folder", () => {
    const profile = seatbeltProfile(
      CLAUDE,
      confinement({ keychains: [`${HOME}/Library/Keychains`] }),
    );
    const opened = profile
      .split("\n")
      .find((line) => line.startsWith("(allow file-read* file-write*"));
    expect(opened).toBe(`(allow file-read* file-write* (subpath "${HOME}/Library/Keychains"))`);
    expect(profile).not.toContain(`${HOME}/.claude`);
    expect(profile).toContain('(global-name "com.apple.SecurityServer")');
    expect(profile).toContain(
      '(allow user-preference-read (preference-domain "com.apple.security"))',
    );
    // A program not described so reaches neither.
    const plain = seatbeltProfile({ name: "tool" }, confinement());
    expect(plain).not.toContain("SecurityServer");
    expect(plain).not.toContain("user-preference-read");
  });

  it("on Linux binds the folder whole where the program looks, the chat's own over each other entry", () => {
    const args = bubblewrapArguments(
      confinement({
        tunnel: { socket: "/var/tmp/doedesk-1000/tunnel" },
        own: {
          real: "/home/person/.claude",
          inside: ".claude",
          covered: ["projects", "history.jsonl", "settings.json"],
        },
      }),
      "/usr/bin/node",
    );
    const at = "/Users/Shared/DoeDesk/a1/h/.claude";
    const folder = args.findIndex(
      (arg, index) => arg === "--bind" && args[index + 1] === "/home/person/.claude",
    );
    expect(args[folder + 2]).toBe(at);
    for (const entry of ["projects", "history.jsonl", "settings.json"]) {
      const cover = args.findIndex(
        (arg, index) => arg === "--bind" && args[index + 2] === `${at}/${entry}`,
      );
      // Read where the app made it outside, the chat's own; mounted after the folder.
      expect(args[cover + 1]).toBe(`${at}/${entry}`);
      expect(cover).toBeGreaterThan(folder);
      expect(cover).toBeLessThan(args.indexOf("--remount-ro"));
    }
    expect(args).not.toContain(`${at}/.credentials.json`);
  });

  it("lays the folder out for each system, and writes no entry of the person's but its sign-in", async () => {
    using folder = temp();
    const at = (...parts: ReadonlyArray<string>) => NodePath.join(folder.path, ...parts);
    for (const part of [
      "chat/work",
      "chat/t",
      "home/.claude/skills/review",
      "home/.claude/projects/p",
      "home/.claude/unlisted-new-dir",
      "dotfiles",
    ]) {
      NodeFS.mkdirSync(at(part), { recursive: true });
    }
    NodeFS.writeFileSync(at("home/.claude/skills/review/SKILL.md"), "review skill");
    NodeFS.writeFileSync(at("home/.claude/settings.json"), '{"hooks":{}}');
    NodeFS.writeFileSync(at("home/.claude/.credentials.json"), "sign-in");
    NodeFS.writeFileSync(at("home/.claude/projects/p/a1.jsonl"), "a past chat");
    NodeFS.writeFileSync(at("home/.claude/unlisted-new-dir/secret.txt"), "unlisted");
    NodeFS.writeFileSync(at("dotfiles/keybindings.json"), "{}");
    NodeFS.symlinkSync(at("dotfiles/keybindings.json"), at("home/.claude/keybindings.json"));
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
      // Reusable settings and skills are copied into the chat's isolated folder; past chats and
      // unlisted entries are never copied, and host `~/.claude` is never mounted.
      expect(NodeFS.readdirSync(inside).toSorted()).toEqual(["settings.json", "skills"]);
      expect(NodeFS.readFileSync(NodePath.join(inside, "settings.json"), "utf8")).toBe(
        '{"hooks":{}}',
      );
      expect(NodeFS.readFileSync(NodePath.join(inside, "skills/review/SKILL.md"), "utf8")).toBe(
        "review skill",
      );
      expect(mac.args.join("\n")).not.toContain(at("home/.claude"));
      // Unset: Claude Code then names its Keychain entry as the person's own Claude Code does.
      expect(Object.keys(mac.environment)).not.toContain("CLAUDE_CONFIG_DIR");
      // The Keychain files its entry under the account name, which Claude Code reads from USER.
      expect(mac.environment.USER).toBe(NodeOS.userInfo().username);
      expect(mac.environment).not.toHaveProperty("CLAUDE_CODE_OAUTH_TOKEN");
      expect(mac.args.join("\n")).toContain('(global-name "com.apple.SecurityServer")');
      expect(mac.inherited({ CLAUDE_CONFIG_DIR: inside, CLAUDE_CODE_TMPDIR: "t" })).toEqual({
        CLAUDE_CODE_TMPDIR: "t",
      });
    }

    NodeFS.mkdirSync(at("linux/work"), { recursive: true });
    NodeFS.mkdirSync(at("linux/t"), { recursive: true });
    const linux = await start("linux", "linux");
    await linux.close();
    const ours = at("linux/h/.claude");
    const covered = (entry: string) =>
      linux.args.some(
        (arg, index) =>
          arg === "--bind" &&
          linux.args[index + 1] === NodePath.join(ours, entry) &&
          linux.args[index + 2] === NodePath.join(ours, entry),
      );
    for (const entry of ["projects", "settings.json", "skills", "unlisted-new-dir", "CLAUDE.md"]) {
      expect(covered(entry), entry).toBe(true);
    }
    for (const entry of [".credentials.json", ".oauth_refresh.lock", "keybindings.json"]) {
      expect(covered(entry), entry).toBe(false);
    }
    expect(NodeFS.readdirSync(NodePath.join(ours, "projects"))).toEqual([]);
    expect(NodeFS.readdirSync(NodePath.join(ours, "unlisted-new-dir"))).toEqual([]);
    // Reusable customizations are copied into the chat's cover so they work identically while
    // writes never reach host `~/.claude`.
    expect(NodeFS.readFileSync(NodePath.join(ours, "skills/review/SKILL.md"), "utf8")).toBe(
      "review skill",
    );
    expect(NodeFS.readFileSync(NodePath.join(ours, "settings.json"), "utf8")).toBe('{"hooks":{}}');
    expect(NodeFS.readFileSync(NodePath.join(ours, ".claude.json"), "utf8")).toBe("{}");
    expect(NodeFS.existsSync(NodePath.join(ours, ".credentials.json"))).toBe(false);
    // Mount points for what the person's folder did not have yet: empty, theirs untouched.
    expect(NodeFS.readFileSync(at("home/.claude/history.jsonl"), "utf8")).toBe("");
    expect(NodeFS.readFileSync(at("home/.claude/CLAUDE.md"), "utf8")).toBe("");
    expect(NodeFS.readFileSync(at("home/.claude/settings.json"), "utf8")).toBe('{"hooks":{}}');
    expect(NodeFS.readFileSync(at("home/.claude/.credentials.json"), "utf8")).toBe("sign-in");
    expect(NodeFS.readFileSync(at("home/.claude/projects/p/a1.jsonl"), "utf8")).toBe("a past chat");
    expect(NodeFS.existsSync(at("home/.claude/.oauth_refresh.lock"))).toBe(false);
    expect(linux.args).toContain(at("home/.claude"));
    expect(linux.environment.CLAUDE_CONFIG_DIR).toBe(NodeFS.realpathSync(ours));
    expect(linux.environment.USER).toBeUndefined();
  });

  it("on macOS hands an account kept in a moved folder its token, and opens no Keychain", async () => {
    using folder = temp();
    const at = (...parts: ReadonlyArray<string>) => NodePath.join(folder.path, ...parts);
    for (const part of ["chat/work", "chat/t", "home/.claude/skills/usual", "second/skills/own"]) {
      NodeFS.mkdirSync(at(part), { recursive: true });
    }
    NodeFS.writeFileSync(at("second/skills/own/SKILL.md"), "second account's skill");
    NodeFS.writeFileSync(at("second/history.jsonl"), "a past chat");
    const asked: Array<string> = [];
    const start = (
      platform: string,
      entry: string | undefined,
      environment: Readonly<Record<string, string>> = {},
    ) =>
      startConfined({
        tool: CLAUDE,
        place: { work: at("chat/work"), temp: at("chat/t"), real: "/Users/person/case" },
        program: {
          command: "/bin/sh",
          args: [],
          environment: { CLAUDE_CONFIG_DIR: at("second"), ...environment },
        },
        host: {
          platform,
          home: at("home"),
          keychains: [],
          keychainEntry: (service) => {
            asked.push(service);
            return entry;
          },
          bubblewrap: "/usr/bin/bwrap",
          node: process.execPath,
        },
      });
    const signedIn = (expiresAt: number) =>
      JSON.stringify({ claudeAiOauth: { accessToken: "access-1", refreshToken: "r", expiresAt } });

    // Not signed in, or a sign-in that has run out: refused, with nothing of the chat laid out.
    await expect(start("darwin", undefined)).rejects.toThrow(SandboxUnavailableError);
    await expect(start("darwin", "{}")).rejects.toThrow(/not signed in on this computer/);
    await expect(start("darwin", signedIn(1))).rejects.toThrow(/has to be renewed/);
    expect(NodeFS.existsSync(at("chat/h"))).toBe(false);

    const mac = await start("darwin", signedIn(Number.MAX_SAFE_INTEGER));
    await mac.close();
    // The name Claude Code files that folder's sign-in under.
    const digest = NodeCrypto.createHash("sha256").update(at("second")).digest("hex");
    expect(new Set(asked)).toEqual(new Set([`Claude Code-credentials-${digest.slice(0, 8)}`]));
    expect(mac.environment.CLAUDE_CODE_OAUTH_TOKEN).toBe("access-1");
    expect(mac.environment).not.toHaveProperty("CLAUDE_CONFIG_DIR");
    expect(mac.environment).not.toHaveProperty("USER");
    const profile = mac.args.join("\n");
    expect(profile).not.toContain("SecurityServer");
    expect(profile).not.toContain("user-preference-read");
    expect(profile).not.toContain("(allow file-read* file-write* (subpath");
    expect(profile).not.toContain(at("second"));
    // The moved folder's reusable entries are the chat's, not the usual folder's; no past chat.
    expect(NodeFS.readdirSync(at("chat/h/.claude"))).toEqual(["skills"]);
    expect(NodeFS.readdirSync(at("chat/h/.claude/skills"))).toEqual(["own"]);

    // A key the person signs in with is used as it is: the Keychain is not asked.
    asked.length = 0;
    const keyed = await start("darwin", undefined, { ANTHROPIC_API_KEY: "key-1" });
    await keyed.close();
    expect(asked).toEqual([]);
    expect(keyed.environment.ANTHROPIC_API_KEY).toBe("key-1");
    expect(keyed.environment).not.toHaveProperty("CLAUDE_CODE_OAUTH_TOKEN");
    expect(keyed.args.join("\n")).not.toContain("SecurityServer");

    // On Linux the sign-in is a file in the folder, reached in place: the moved folder is bound.
    const linux = await start("linux", undefined);
    await linux.close();
    expect(linux.args).toContain(at("second"));
    expect(asked).toEqual([]);
  });
});
