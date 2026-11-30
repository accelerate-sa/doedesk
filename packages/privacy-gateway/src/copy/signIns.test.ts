import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { startConfined } from "./confined.ts";
import { SandboxUnavailableError } from "./sandbox.ts";
import { claudeKeychainService, claudeSignIn, codexTokenCommand } from "./signIns.ts";
import { startTokenRelay, TOKEN_CLIENT } from "./tokenRelay.ts";
import { CONFINED_TOOLS } from "./tools.ts";

const temp = (): { readonly path: string } & Disposable => {
  const path = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "sign-in-")));
  return { path, [Symbol.dispose]: () => NodeFS.rmSync(path, { recursive: true, force: true }) };
};

const now = Date.UTC(2026, 10, 30, 12);
const stored = (expiresAt: number) =>
  JSON.stringify({
    claudeAiOauth: {
      accessToken: "access",
      refreshToken: "renews",
      refreshTokenExpiresAt: expiresAt + 1,
      expiresAt,
      scopes: ["user:inference"],
      subscriptionType: "max",
    },
  });

/** What goes into the program's settings folder: the access token, never what renews it. */
const credentials = (expiresAt: number) => ({
  files: {
    ".claude/.credentials.json": JSON.stringify({
      claudeAiOauth: {
        accessToken: "access",
        expiresAt,
        scopes: ["user:inference"],
        subscriptionType: "max",
      },
    }),
  },
  expiresAt,
});

describe("Claude Code's sign-in, handed to a confined program", () => {
  it("names its Keychain item as Claude Code does, by the settings folder when one is named", () => {
    expect(claudeKeychainService(undefined)).toBe("Claude Code-credentials");
    const folder = "/Users/person/.claude-work";
    const hash = NodeCrypto.createHash("sha256").update(folder).digest("hex").slice(0, 8);
    expect(claudeKeychainService(folder)).toBe(`Claude Code-credentials-${hash}`);
  });

  it("on macOS reads the Keychain and hands over the access token alone, as a file", () => {
    using home = temp();
    const asked: Array<string> = [];
    const handed = claudeSignIn({
      home: home.path,
      inside: "/Users/Shared/DoeDesk/a1/h",
      environment: {},
      managed: false,
      platform: "darwin",
      keychain: (service) => (asked.push(service), stored(now + 3_600_000)),
    });
    expect(asked).toEqual(["Claude Code-credentials"]);
    expect(handed).toEqual(credentials(now + 3_600_000));
    expect(JSON.stringify(handed)).not.toContain("renews");
  });

  it("on Linux reads the settings folder's file, and never the Keychain", () => {
    using home = temp();
    NodeFS.mkdirSync(NodePath.join(home.path, ".claude"));
    NodeFS.writeFileSync(
      NodePath.join(home.path, ".claude", ".credentials.json"),
      stored(now + 3_600_000),
    );
    const handed = claudeSignIn({
      home: home.path,
      inside: "/var/tmp/doedesk-1000/a1/h",
      environment: {},
      managed: false,
      platform: "linux",
      keychain: () => {
        throw new Error("asked the Keychain");
      },
    });
    expect(handed).toEqual(credentials(now + 3_600_000));
  });

  it("refuses in plain words when there is none, and hands one that ran out to be renewed", () => {
    using home = temp();
    const ask = (item: string | undefined) => () =>
      claudeSignIn({
        home: home.path,
        inside: "/x",
        environment: {},
        managed: false,
        platform: "darwin",
        keychain: () => item,
      });
    expect(ask(undefined)).toThrow(SandboxUnavailableError);
    expect(ask(undefined)).toThrow(/not signed in on this computer/u);
    // Whether it lasts is `keepSignIn`'s to judge, after the tool's own program renewed it.
    expect(ask(stored(now - 30_000))()).toEqual(credentials(now - 30_000));
    // A key of the person's own is the program's sign-in: nothing is read.
    expect(
      claudeSignIn({
        home: home.path,
        inside: "/x",
        environment: { ANTHROPIC_API_KEY: "key" },
        managed: false,
        platform: "darwin",
        keychain: () => {
          throw new Error("asked the Keychain");
        },
      }),
    ).toEqual({});
  });
});

/** A stand-in for the app's token service: answers one request with one token. */
const tokenService = async (folder: string, token: string) => {
  const socket = NodePath.join(folder, "broker.sock");
  const requests: Array<string> = [];
  const server = NodeNet.createServer((caller) =>
    caller.once("data", (chunk: Buffer) => {
      requests.push(chunk.toString("utf8").trim());
      caller.end(`${JSON.stringify({ token })}\n`);
    }),
  );
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  return { socket, requests, close: () => server.close() };
};

const MANAGED = (broker: string) =>
  `model_providers.openai_token_sharing={name="OpenAI Token Sharing",auth={command="/opt/DoeDesk/DoeDesk",args=["/opt/DoeDesk/resources/server.asar/bin.mjs","__managed-chatgpt-token","${broker}","codex","env-1","${"a".repeat(64)}"],timeout_ms=80000,refresh_interval_ms=0}}`;

describe("DoeDesk's ChatGPT sign-in, for Codex in a sandbox", () => {
  it("points Codex's token command at the relay inside, which asks the token service outside", async () => {
    using folder = temp();
    const service = await tokenService(folder.path, "fresh-token");
    const relay = NodePath.join(folder.path, "relay.sock");
    const stop = await startTokenRelay(
      relay,
      service.socket,
      JSON.stringify({ version: 1, instanceId: "codex", environmentId: "env-1", profileKey: "a" }),
    );
    try {
      // The caller inside the Linux sandbox, run as a program of its own.
      const printed = await new Promise<string>((resolve, reject) =>
        NodeChildProcess.execFile(process.execPath, ["-e", TOKEN_CLIENT, relay], (error, stdout) =>
          error === null ? resolve(stdout) : reject(error),
        ),
      );
      expect(printed).toBe("fresh-token");
      expect(JSON.parse(service.requests[0] ?? "{}")).toMatchObject({ version: 1 });
    } finally {
      stop();
      service.close();
    }
    expect(NodeFS.existsSync(relay)).toBe(false);
  });

  it("starts Codex with the relay as its token command and no sign-in file", async () => {
    using folder = temp();
    const at = (...parts: ReadonlyArray<string>) => NodePath.join(folder.path, ...parts);
    for (const part of ["chat/work", "chat/t", "home"])
      NodeFS.mkdirSync(at(part), { recursive: true });
    const service = await tokenService(folder.path, "fresh-token");
    const started = await startConfined({
      tool: CONFINED_TOOLS.codex!,
      place: { work: at("chat/work"), temp: at("chat/t"), real: "/Users/person/case" },
      program: {
        command: "/bin/sh",
        args: ["app-server", "-c", MANAGED(service.socket)],
        environment: {},
      },
      host: { platform: "darwin", home: at("home") },
    });
    try {
      const config = started.args.find((arg) => arg.includes("auth={")) ?? "";
      expect(config).toContain(`auth={command="/usr/bin/curl"`);
      expect(config).not.toContain("__managed-chatgpt-token");
      expect(config).not.toContain(service.socket);
      // The Seatbelt profile opens the relay's socket and no other.
      const relay = NodeFS.realpathSync(at("chat")) + "/s/token";
      expect(config).toContain(relay);
      expect(started.args[1]).toContain(`(remote unix-socket (path-literal "${relay}"))`);
      expect(
        NodeFS.existsSync(NodePath.join(started.environment.CODEX_HOME ?? "", "auth.json")),
      ).toBe(false);
    } finally {
      await started.close();
      service.close();
    }
  });

  it("hands over the person's own Codex sign-in without the token that renews it", async () => {
    using folder = temp();
    const at = (...parts: ReadonlyArray<string>) => NodePath.join(folder.path, ...parts);
    for (const part of ["chat/work", "chat/t", "home/.codex"]) {
      NodeFS.mkdirSync(at(part), { recursive: true });
    }
    // 2100-01-01: never near its end, whenever the test runs.
    const exp = 4_102_444_800;
    const jwt = `x.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.y`;
    NodeFS.writeFileSync(
      at("home/.codex/auth.json"),
      JSON.stringify({
        auth_mode: "chatgpt",
        tokens: { access_token: jwt, refresh_token: "renews" },
      }),
    );
    const started = await startConfined({
      tool: CONFINED_TOOLS.codex!,
      place: { work: at("chat/work"), temp: at("chat/t"), real: "/Users/person/case" },
      program: { command: "/bin/sh", args: ["app-server"], environment: { OPENAI_BASE_URL: "x" } },
      host: { platform: "darwin", home: at("home") },
    });
    await started.close();
    const handed = NodeFS.readFileSync(
      NodePath.join(started.environment.CODEX_HOME ?? "", "auth.json"),
      "utf8",
    );
    expect(handed).toContain(jwt);
    expect(handed).not.toContain("renews");
    expect(JSON.parse(handed).tokens.refresh_token).toBe("");
    expect(started.environment.CODEX_HOME?.startsWith(NodeFS.realpathSync(at("chat/h")))).toBe(
      true,
    );
    // The app's own server is called directly, never through the tunnel that refuses it.
    expect(started.environment.NO_PROXY).toBe("127.0.0.1,localhost,::1");
    // Variables the SDK or the app add later reach the program only by its description.
    expect(started.inherited({ OPENAI_API_KEY: "k", AWS_SECRET_ACCESS_KEY: "s" })).toEqual({
      OPENAI_API_KEY: "k",
    });
  });

  it("finds no token command in arguments that hold none", () => {
    expect(
      codexTokenCommand(["app-server"], { command: "/usr/bin/curl", args: [] }),
    ).toBeUndefined();
  });
});
