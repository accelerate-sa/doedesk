import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { neutralCopyRoot, removeUnusedCopyRoot } from "./copy.ts";
import { SandboxUnavailableError } from "./sandbox.ts";
import {
  claudeHomeInContainer,
  inheritedByWindowsContainer,
  WINDOWS_CONTAINER_TOOLS,
  windowsContainerPolicy,
  windowsToolFolders,
} from "./windowsContainer.ts";

const HOME = "C:\\Users\\Sara";
const place = {
  work: "C:\\DoeDesk-1a2b3c4d\\9f8e7d6c\\work",
  temp: "C:\\DoeDesk-1a2b3c4d\\9f8e7d6c\\t",
  real: "D:\\Clients\\Case 12",
};
const claude = WINDOWS_CONTAINER_TOOLS.claudeAgent!;
const environment = {
  SystemRoot: "C:\\WINDOWS",
  USERPROFILE: HOME,
  USERNAME: "Sara",
  OneDrive: `${HOME}\\OneDrive - Firm`,
  APPDATA: `${HOME}\\AppData\\Roaming`,
  PATH: `${HOME}\\.local\\bin;C:\\Program Files\\Git\\cmd`,
  ProgramFiles: "C:\\Program Files",
};

describe("what the launcher is told for a chat on Windows", () => {
  const policy = windowsContainerPolicy({
    tool: claude,
    place,
    home: HOME,
    environment,
    mcp: {
      pipe: "doedesk-mcp-0011",
      endpoint: "http://127.0.0.1:3773/mcp",
      headers: { Authorization: "Bearer key" },
    },
  });

  it("grants the copy, its temp folder, a home of the chat's own and the program files, and nothing else", () => {
    expect(policy.write).toEqual([place.work, place.temp, "C:\\DoeDesk-1a2b3c4d\\9f8e7d6c\\h"]);
    expect(policy.read).toEqual(["C:\\DoeDesk-1a2b3c4d\\tools"]);
    // The folders on the way to the copy are seen, not opened; the drive itself is not named.
    expect(policy.visible).toEqual(["C:\\DoeDesk-1a2b3c4d", "C:\\DoeDesk-1a2b3c4d\\9f8e7d6c"]);
    expect(policy.closed).toEqual([HOME, place.real]);
    expect(policy.cwd).toBe(place.work);
    expect(policy.lessPrivileged).toBe(true);
    expect(policy.container).toBe("doedesk.chat.9f8e7d6c");
  });

  it("holds the internet and no capability for the local network or the person's libraries", () => {
    expect(policy.capabilities).toEqual([
      "internetClient",
      "registryRead",
      "lpacCom",
      "lpacInstrumentation",
    ]);
  });

  it("names the person's home, their account and their own programs nowhere in the environment", () => {
    const written = JSON.stringify(policy.environment);
    expect(written).not.toContain("Sara");
    expect(written).not.toContain("OneDrive");
    expect(written).not.toContain("Git");
    expect(policy.environment.USERPROFILE).toBe("C:\\DoeDesk-1a2b3c4d\\9f8e7d6c\\h");
    expect(policy.environment.TEMP).toBe(place.temp);
    expect(policy.environment.PATH).toBe(
      "C:\\WINDOWS\\System32;C:\\WINDOWS;C:\\WINDOWS\\System32\\Wbem;C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0",
    );
    expect(policy.environment.CLAUDE_CONFIG_DIR).toBe(claudeHomeInContainer(place));
  });

  it("answers for the app's MCP server on a pipe, with the key outside the program's reach", () => {
    expect(policy.pipes).toEqual([
      {
        name: "doedesk-mcp-0011",
        endpoint: "http://127.0.0.1:3773/mcp",
        headers: { Authorization: "Bearer key" },
      },
    ]);
    expect(JSON.stringify(policy.environment)).not.toContain("Bearer");
    expect(windowsContainerPolicy({ tool: claude, place, home: HOME, environment }).pipes).toEqual(
      [],
    );
  });

  it("hands through the program's own variables and none that names a place of the person's", () => {
    expect(
      inheritedByWindowsContainer("claudeAgent", {
        CLAUDE_CODE_ENTRYPOINT: "sdk-ts",
        ANTHROPIC_API_KEY: "key",
        T3CODE_THREAD_ID: "thread",
        USERPROFILE: HOME,
        OneDrive: environment.OneDrive,
        PATH: environment.PATH,
        unset: undefined,
      }),
    ).toEqual({
      CLAUDE_CODE_ENTRYPOINT: "sdk-ts",
      ANTHROPIC_API_KEY: "key",
      T3CODE_THREAD_ID: "thread",
    });
    expect(inheritedByWindowsContainer("codex", { CLAUDE_CODE_ENTRYPOINT: "sdk-ts" })).toEqual({});
    expect(
      inheritedByWindowsContainer("codex", { CODEX_API_KEY: "key", CODEX_HOME: `${HOME}\\.codex` }),
    ).toEqual({ CODEX_API_KEY: "key" });
  });
});

describe("programs installed for the whole computer on Windows", () => {
  const host = {
    ...environment,
    "ProgramFiles(x86)": "C:\\Program Files (x86)",
    LOCALAPPDATA: `${HOME}\\AppData\\Local`,
    PATH: [
      `${HOME}\\AppData\\Local\\Programs\\Python\\Python310\\`,
      "C:\\Program Files\\nodejs\\",
      '"C:\\Program Files\\Git\\cmd"',
      "C:\\Program Files\\Git\\mingw64\\bin",
      "C:\\Program Files\\Git\\usr\\bin",
      "C:\\Program Files\\Git\\bin",
      "C:\\Program Files\\MSYS Tools\\bash",
      "c:\\program files\\NODEJS",
      "C:\\Program Files (x86)\\Pandoc",
      "C:\\Program Files\\Removed Tool",
      "C:\\Program Files",
      "C:\\Program Files\\..\\Users\\Sara\\bin",
      `${HOME}\\AppData\\Roaming\\npm`,
      `${HOME}\\.bun\\bin`,
      "C:\\ffmpeg\\bin",
      "D:\\Clients\\Case 12\\tools",
      "relative\\bin",
      "",
    ].join(";"),
  };
  const missing = new Set(["c:\\program files\\removed tool"]);
  const exists = (path: string): boolean =>
    !missing.has(path.toLowerCase()) &&
    (!path.endsWith("msys-2.0.dll") || path.includes("MSYS Tools"));
  const folders = windowsToolFolders({ environment: host, home: HOME, place }, exists);

  it("takes from the person's path only folders under Program Files that exist", () => {
    expect(folders).toEqual([
      "C:\\Program Files\\nodejs",
      "C:\\Program Files\\Git\\cmd",
      "C:\\Program Files\\Git\\mingw64\\bin",
      "C:\\Program Files (x86)\\Pandoc",
    ]);
  });

  it("takes none when the person's own folder lies under Program Files", () => {
    expect(
      windowsToolFolders(
        { environment: host, home: HOME, place: { real: "C:\\Program Files\\nodejs\\case" } },
        exists,
      ),
    ).not.toContain("C:\\Program Files\\nodejs");
  });

  it("puts them on the path after Windows' own, and writes no grant for them", () => {
    const policy = windowsContainerPolicy({
      tool: claude,
      place,
      home: HOME,
      environment: host,
      toolFolders: folders,
    });
    expect(policy.environment.PATH).toBe(
      [
        "C:\\WINDOWS\\System32",
        "C:\\WINDOWS",
        "C:\\WINDOWS\\System32\\Wbem",
        "C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0",
        ...folders,
      ].join(";"),
    );
    expect(JSON.stringify(policy.environment)).not.toContain("Sara");
    // The person's account cannot change Program Files' permissions: a grant there would fail,
    // and the launcher starts nothing after a grant that fails.
    expect(policy.read).toEqual(["C:\\DoeDesk-1a2b3c4d\\tools"]);
    expect(policy.write).toEqual([place.work, place.temp, "C:\\DoeDesk-1a2b3c4d\\9f8e7d6c\\h"]);
  });
});

describe("Claude Code's sign-in for a container", () => {
  const signedIn = (stored: unknown) => {
    const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "sign-in-"));
    NodeFS.mkdirSync(NodePath.join(home, ".claude"));
    if (stored !== undefined) {
      NodeFS.writeFileSync(
        NodePath.join(home, ".claude", ".credentials.json"),
        JSON.stringify(stored),
      );
    }
    return {
      home,
      [Symbol.dispose]: () => NodeFS.rmSync(home, { recursive: true, force: true }),
    };
  };
  const inside = NodePath.join(NodeOS.tmpdir(), "chat", "h");
  const now = 1_800_000_000_000;

  it("hands over the access token and never the token that renews it", () => {
    using person = signedIn({
      claudeAiOauth: { accessToken: "access", refreshToken: "renew", expiresAt: now + 3_600_000 },
    });
    const variables = claude.signIn({
      home: person.home,
      inside,
      environment: {},
      now,
      managed: false,
    });
    expect(variables).toEqual({ environment: { CLAUDE_CODE_OAUTH_TOKEN: "access" } });
    expect(JSON.stringify(variables)).not.toContain("renew");
  });

  it("looks in the person's settings folder, not the one the container is given", () => {
    using person = signedIn({
      claudeAiOauth: { accessToken: "access", expiresAt: now + 3_600_000 },
    });
    const environment = { CLAUDE_CONFIG_DIR: NodePath.join(inside, ".claude") };
    expect(claude.signIn({ home: person.home, inside, environment, now, managed: false })).toEqual({
      environment: { CLAUDE_CODE_OAUTH_TOKEN: "access" },
    });
  });

  it("leaves a key the person set themselves as it is", () => {
    using person = signedIn(undefined);
    const environment = { ANTHROPIC_API_KEY: "key" };
    expect(claude.signIn({ home: person.home, inside, environment, now, managed: false })).toEqual(
      {},
    );
  });

  it("starts nothing without a sign-in, or with one that has run out", () => {
    using nobody = signedIn(undefined);
    expect(() =>
      claude.signIn({ home: nobody.home, inside, environment: {}, now, managed: false }),
    ).toThrow(SandboxUnavailableError);
    using late = signedIn({ claudeAiOauth: { accessToken: "access", expiresAt: now - 1 } });
    expect(() =>
      claude.signIn({ home: late.home, inside, environment: {}, now, managed: false }),
    ).toThrow(/renewed/u);
  });
});

describe("Codex in a container", () => {
  const codex = WINDOWS_CONTAINER_TOOLS.codex!;
  const now = 1_800_000_000_000;
  const jwt = (exp: number) =>
    `x.${Buffer.from(JSON.stringify({ exp: Math.trunc(exp / 1000) })).toString("base64url")}.y`;
  const signedIn = (stored: unknown) => {
    const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "codex-sign-in-"));
    NodeFS.mkdirSync(NodePath.join(home, ".codex"));
    if (stored !== undefined) {
      NodeFS.writeFileSync(NodePath.join(home, ".codex", "auth.json"), JSON.stringify(stored));
    }
    return {
      home,
      [Symbol.dispose]: () => NodeFS.rmSync(home, { recursive: true, force: true }),
    };
  };
  const inside = NodePath.join(NodeOS.tmpdir(), "chat", "h");

  it("gets a copy of the sign-in without the token that renews it", () => {
    const access = jwt(now + 10 * 86_400_000);
    using person = signedIn({
      auth_mode: "chatgpt",
      OPENAI_API_KEY: null,
      tokens: { id_token: "id", access_token: access, refresh_token: "renew", account_id: "a" },
      last_refresh: "2026-11-30T04:15:53Z",
    });
    const handed = codex.signIn({
      home: person.home,
      inside,
      environment: {},
      now,
      managed: false,
    });
    const written = String(handed.files?.[".codex/auth.json"]);
    expect(written).not.toContain("renew");
    expect(JSON.parse(written)).toEqual({
      auth_mode: "chatgpt",
      OPENAI_API_KEY: null,
      tokens: { id_token: "id", access_token: access, refresh_token: "", account_id: "a" },
      last_refresh: "2026-11-30T04:15:53Z",
    });
    expect(handed.environment).toBeUndefined();
  });

  it("reads the person's Codex home where they moved it, never the container's", () => {
    using person = signedIn({ tokens: { access_token: jwt(now + 86_400_000) } });
    const moved = { CODEX_HOME: NodePath.join(person.home, ".codex") };
    expect(
      codex.signIn({ home: "C:\\nowhere", inside, environment: moved, now, managed: false }).files,
    ).toBeDefined();
    const ownHome = { CODEX_HOME: NodePath.join(inside, ".codex") };
    expect(
      codex.signIn({ home: person.home, inside, environment: ownHome, now, managed: false }).files,
    ).toBeDefined();
  });

  it("passes a key as it is, and starts nothing without a sign-in or with one about to run out", () => {
    using keyed = signedIn({ OPENAI_API_KEY: "sk-key" });
    expect(
      codex.signIn({ home: keyed.home, inside, environment: {}, now, managed: false }).files,
    ).toEqual({
      ".codex/auth.json": JSON.stringify({ OPENAI_API_KEY: "sk-key" }),
    });
    expect(
      codex.signIn({
        home: keyed.home,
        inside,
        environment: { CODEX_API_KEY: "k" },
        now,
        managed: false,
      }),
    ).toEqual({});
    using nobody = signedIn(undefined);
    expect(() =>
      codex.signIn({ home: nobody.home, inside, environment: {}, now, managed: false }),
    ).toThrow(/not signed in/u);
    using late = signedIn({ tokens: { access_token: jwt(now + 60_000), refresh_token: "r" } });
    expect(() =>
      codex.signIn({ home: late.home, inside, environment: {}, now, managed: false }),
    ).toThrow(/renewed/u);
  });

  it("asks DoeDesk for each token through the launcher when signed in with ChatGPT in DoeDesk", () => {
    const sharing = `model_providers.openai_token_sharing={name="OpenAI Token Sharing",base_url="https://api.openai.com/v1",wire_api="responses",requires_openai_auth=false,auth={command="C:\\\\Program Files\\\\DoeDesk\\\\DoeDesk.exe",args=["C:\\\\Program Files\\\\DoeDesk\\\\resources\\\\server.asar\\\\bin.mjs","__managed-chatgpt-token","\\\\\\\\.\\\\pipe\\\\t3-token-0b1c","codex","env-1","${"a".repeat(64)}"],timeout_ms=80000,refresh_interval_ms=0}}`;
    const args = ["app-server", "-c", 'model_provider="openai_token_sharing"', "-c", sharing];
    const relay = {
      command: "C:\\DoeDesk-1\\tools\\confine-1\\doedesk-confine.exe",
      args: ["token", "doedesk-token-ab"],
    };
    const managed = codex.tokenCommand?.(args, relay);
    expect(managed?.broker).toBe("\\\\.\\pipe\\t3-token-0b1c");
    expect(JSON.parse(managed?.request ?? "")).toEqual({
      version: 1,
      instanceId: "codex",
      environmentId: "env-1",
      profileKey: "a".repeat(64),
    });
    const rewritten = managed?.args.join(" ") ?? "";
    expect(rewritten).toContain(
      'auth={command="C:\\\\DoeDesk-1\\\\tools\\\\confine-1\\\\doedesk-confine.exe",args=["token","doedesk-token-ab"],timeout_ms=80000',
    );
    expect(rewritten).not.toContain("DoeDesk.exe");
    expect(rewritten).not.toContain("t3-token");
    expect(codex.tokenCommand?.(["app-server", "-c", 'model="x"'], relay)).toBeUndefined();
    // No sign-in is copied where DoeDesk hands out the tokens.
    expect(
      codex.signIn({ home: "C:\\nowhere", inside, environment: {}, now, managed: true }),
    ).toEqual({});
  });

  it("is given its home, its certificates and the names helper, and its helper programs", () => {
    const policy = windowsContainerPolicy({
      tool: codex,
      place,
      home: HOME,
      environment,
      names: "C:\\DoeDesk-1a2b3c4d\\tools\\names-1-2\\doedesk_confine_names.dll",
    });
    expect(policy.environment.CODEX_HOME).toBe("C:\\DoeDesk-1a2b3c4d\\9f8e7d6c\\h\\.codex");
    expect(policy.environment.CODEX_CA_CERTIFICATE).toBe(
      "C:\\DoeDesk-1a2b3c4d\\9f8e7d6c\\h\\roots.pem",
    );
    expect(policy.names).toContain("doedesk_confine_names.dll");
    expect(windowsContainerPolicy({ tool: claude, place, home: HOME, environment }).names).toBe(
      undefined,
    );
    expect(codex.programFiles?.("C:\\Users\\Sara\\.doedesk\\tools\\codex.exe")).toEqual({
      base: "C:\\Users\\Sara\\.doedesk\\tools",
      files: ["codex.exe"],
    });
  });
});

describe("Antigravity in a container", () => {
  const antigravity = WINDOWS_CONTAINER_TOOLS.antigravity!;
  const inside = "C:\\DoeDesk-1a2b3c4d\\9f8e7d6c\\h";

  it("is pointed at a profile in its own home, never the app's", () => {
    expect(
      antigravity.args?.(
        [
          "acp",
          "--gemini-dir",
          `${HOME}\\.doedesk\\userdata\\providers\\antigravity\\a1`,
          "--app-data-dir",
          "antigravity-acp",
        ],
        inside,
      ),
    ).toEqual(["acp", "--gemini-dir", `${inside}\\.gemini`, "--app-data-dir", "antigravity-acp"]);
    expect(antigravity.environment(inside)).toEqual({ GEMINI_HOME: `${inside}\\.gemini` });
  });

  it("copies reusable customizations for Claude, Codex, and Antigravity without past chats", () => {
    const profile = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "agy-profile-"));
    const claudeHome = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "claude-win-"));
    const codexHome = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "codex-win-"));
    try {
      // Antigravity: skills + GEMINI.md copied; past conversations stay out.
      NodeFS.mkdirSync(NodePath.join(profile, "antigravity-acp", "conversations"), {
        recursive: true,
      });
      NodeFS.mkdirSync(NodePath.join(profile, "config", "skills", "pdf"), { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(profile, "antigravity-acp", "antigravity-oauth-token"),
        "t",
      );
      NodeFS.writeFileSync(NodePath.join(profile, "antigravity-acp", "settings.json"), "{}");
      NodeFS.writeFileSync(NodePath.join(profile, "GEMINI.md"), "rules");
      NodeFS.writeFileSync(NodePath.join(profile, "config", "skills", "pdf", "SKILL.md"), "pdf");
      NodeFS.writeFileSync(NodePath.join(profile, "antigravity-acp", "conversations", "x.pb"), "c");
      const agy = antigravity.signIn({
        home: HOME,
        inside,
        environment: { GEMINI_HOME: profile },
        now: 0,
        managed: false,
      });
      expect(Object.keys(agy.files ?? {}).toSorted()).toEqual([
        ".gemini/GEMINI.md",
        ".gemini/antigravity-acp/antigravity-oauth-token",
        ".gemini/antigravity-acp/settings.json",
        ".gemini/config/skills/pdf/SKILL.md",
      ]);

      // Claude: settings + skills copied; past projects stay out.
      NodeFS.mkdirSync(NodePath.join(claudeHome, ".claude", "skills", "review"), {
        recursive: true,
      });
      NodeFS.mkdirSync(NodePath.join(claudeHome, ".claude", "projects", "p"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(claudeHome, ".claude", "settings.json"), "{}");
      NodeFS.writeFileSync(
        NodePath.join(claudeHome, ".claude", "skills", "review", "SKILL.md"),
        "review",
      );
      NodeFS.writeFileSync(NodePath.join(claudeHome, ".claude", "projects", "p", "a.jsonl"), "p");
      const claudeHanded = WINDOWS_CONTAINER_TOOLS.claudeAgent!.signIn({
        home: claudeHome,
        inside,
        environment: { ANTHROPIC_API_KEY: "k" },
        now: 0,
        managed: false,
      });
      expect(Object.keys(claudeHanded.files ?? {}).toSorted()).toEqual([
        ".claude/settings.json",
        ".claude/skills/review/SKILL.md",
      ]);

      // Codex: AGENTS.md + skills copied; memories/history stay out.
      NodeFS.mkdirSync(NodePath.join(codexHome, ".codex", "skills", "lint"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(codexHome, ".codex", "AGENTS.md"), "instructions");
      NodeFS.writeFileSync(NodePath.join(codexHome, ".codex", "skills", "lint", "SKILL.md"), "s");
      NodeFS.writeFileSync(NodePath.join(codexHome, ".codex", "history.jsonl"), "secret");
      const codexHanded = WINDOWS_CONTAINER_TOOLS.codex!.signIn({
        home: codexHome,
        inside,
        environment: {},
        now: 0,
        managed: true,
      });
      expect(Object.keys(codexHanded.files ?? {}).toSorted()).toEqual([
        ".codex/AGENTS.md",
        ".codex/skills/lint/SKILL.md",
      ]);
    } finally {
      NodeFS.rmSync(profile, { recursive: true, force: true });
      NodeFS.rmSync(claudeHome, { recursive: true, force: true });
      NodeFS.rmSync(codexHome, { recursive: true, force: true });
    }
  });
});

describe("the copy root when the last chat is gone", () => {
  it("is removed on Windows with the program files in it, and kept while a chat has a place", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "root-"));
    NodeFS.mkdirSync(NodePath.join(root, "tools", "program-1"), { recursive: true });
    NodeFS.mkdirSync(NodePath.join(root, "9f8e7d6c", "work"), { recursive: true });
    removeUnusedCopyRoot(root, true);
    expect(NodeFS.existsSync(NodePath.join(root, "9f8e7d6c", "work"))).toBe(true);
    NodeFS.rmSync(NodePath.join(root, "9f8e7d6c"), { recursive: true });
    // Elsewhere the root is shared by every DoeDesk on the computer.
    removeUnusedCopyRoot(root, false);
    expect(NodeFS.existsSync(root)).toBe(true);
    removeUnusedCopyRoot(root, true);
    expect(NodeFS.existsSync(root)).toBe(false);
    removeUnusedCopyRoot(root, true);
  });
});

describe("where copies are made on Windows", () => {
  it("is a folder at the top of the drive that names nobody, one for each account", () => {
    const sara = neutralCopyRoot("win32", {
      SystemDrive: "C:",
      USERDOMAIN: "FIRM",
      USERNAME: "Sara",
    });
    expect(sara).toMatch(/^C:\\DoeDesk-[0-9a-f]{8}$/u);
    expect(sara.toLowerCase()).not.toContain("sara");
    expect(
      neutralCopyRoot("win32", { SystemDrive: "C:", USERDOMAIN: "firm", USERNAME: "SARA" }),
    ).toBe(sara);
    expect(
      neutralCopyRoot("win32", { SystemDrive: "C:", USERDOMAIN: "FIRM", USERNAME: "Omar" }),
    ).not.toBe(sara);
  });
});
