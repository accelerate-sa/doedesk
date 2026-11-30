import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { SandboxUnavailableError } from "./sandbox.ts";
import {
  CLAUDE_RENEWAL,
  CODEX_RENEWAL,
  keepSignIn,
  type SignInClock,
  type SignInRenewal,
} from "./signInKeeper.ts";
import { claudeSignIn, codexSignIn } from "./signIns.ts";

const MINUTE = 60_000;
const start = Date.UTC(2026, 10, 30, 12);

/** A clock that moves only when told to, and runs what is due on the way. */
const testClock = () => {
  let now = start;
  const timers = new Set<{ at: number; run: () => Promise<void> }>();
  const clock: SignInClock = {
    now: () => now,
    setTimeout: (run, delay) => {
      const timer = { at: now + delay, run };
      timers.add(timer);
      return timer;
    },
    clearTimeout: (timer) => timers.delete(timer as { at: number; run: () => Promise<void> }),
  };
  const advance = async (by: number) => {
    const until = now + by;
    for (;;) {
      const due = [...timers].filter((timer) => timer.at <= until).sort((a, b) => a.at - b.at)[0];
      if (due === undefined) break;
      timers.delete(due);
      now = due.at;
      await due.run();
    }
    now = until;
  };
  return { clock, advance, pending: () => [...timers].map((timer) => timer.at - now) };
};

const temp = (): { readonly path: string } & Disposable => {
  const path = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "keep-")));
  return { path, [Symbol.dispose]: () => NodeFS.rmSync(path, { recursive: true, force: true }) };
};

/** The person's own Claude Code sign-in, as its Keychain item holds it. */
const claudeStore = (initial: { token: string; expiresAt: number }) => {
  let item = initial;
  return {
    set: (next: { token: string; expiresAt: number }) => (item = next),
    keychain: () =>
      JSON.stringify({
        claudeAiOauth: {
          accessToken: item.token,
          refreshToken: "renews",
          expiresAt: item.expiresAt,
        },
      }),
  };
};

const keepClaude = (input: {
  readonly store: ReturnType<typeof claudeStore>;
  readonly clock: SignInClock;
  readonly renew: SignInRenewal["renew"];
  readonly written: Array<string>;
}) =>
  keepSignIn({
    handOver: claudeSignIn,
    renewal: { ...CLAUDE_RENEWAL, renew: input.renew },
    request: {
      home: "/Users/person",
      inside: "/Users/Shared/DoeDesk/a1/h",
      environment: {},
      managed: false,
      platform: "darwin",
      keychain: input.store.keychain,
    },
    program: { command: "claude", environment: {}, inside: "/Users/Shared/DoeDesk/a1/h" },
    write: (file, contents) => {
      expect(file).toBe(".claude/.credentials.json");
      input.written.push(JSON.parse(String(contents)).claudeAiOauth.accessToken);
    },
    clock: input.clock,
  });

describe("a confined program's sign-in, kept for as long as its chat runs", () => {
  it("hands over a lasting sign-in without renewing it, and looks again shortly before its end", async () => {
    const { clock, pending } = testClock();
    const store = claudeStore({ token: "a", expiresAt: start + 8 * 60 * MINUTE });
    const written: Array<string> = [];
    let renewals = 0;
    const kept = await keepClaude({ store, clock, renew: async () => void renewals++, written });
    expect(written).toEqual(["a"]);
    expect(renewals).toBe(0);
    // Inside the five minutes in which Claude Code itself would renew.
    expect(pending()).toEqual([8 * 60 * MINUTE - 5 * MINUTE + 30_000]);
    kept.stop();
    expect(pending()).toEqual([]);
  });

  it("has the tool's own program renew a sign-in about to run out before the chat starts", async () => {
    const { clock } = testClock();
    const store = claudeStore({ token: "old", expiresAt: start + 2 * MINUTE });
    const written: Array<string> = [];
    const renewed: Array<string> = [];
    const kept = await keepClaude({
      store,
      clock,
      renew: async (program) => {
        renewed.push(program.command);
        store.set({ token: "new", expiresAt: start + 8 * 60 * MINUTE });
      },
      written,
    });
    expect(renewed).toEqual(["claude"]);
    expect(written).toEqual(["new"]);
    kept.stop();
  });

  it("refuses in plain words, and hands nothing over, when renewing fails", async () => {
    const { clock } = testClock();
    const store = claudeStore({ token: "old", expiresAt: start - 3 * 60 * MINUTE });
    const written: Array<string> = [];
    const failing = keepClaude({
      store,
      clock,
      renew: async () => {
        throw new Error("signed out");
      },
      written,
    });
    await expect(failing).rejects.toThrow(SandboxUnavailableError);
    await expect(failing).rejects.toThrow(
      "Claude Code's sign-in has to be renewed before a Masked or Redacted chat can use it. Open Claude Code once, then try again.",
    );
    expect(written).toEqual([]);
  });

  it("at the start of a turn hands in what the person's own tool renewed since, once", async () => {
    const { clock, advance } = testClock();
    const store = claudeStore({ token: "a", expiresAt: start + 8 * 60 * MINUTE });
    const written: Array<string> = [];
    const kept = await keepClaude({ store, clock, renew: async () => {}, written });
    await advance(60 * MINUTE);
    await kept.ensure();
    expect(written).toEqual(["a"]);
    store.set({ token: "b", expiresAt: start + 9 * 60 * MINUTE });
    await kept.ensure();
    await kept.ensure();
    expect(written).toEqual(["a", "b"]);
    kept.stop();
  });

  it("after hours idle renews at the next turn, and the chat goes on in the same program", async () => {
    const { clock, advance } = testClock();
    const store = claudeStore({ token: "a", expiresAt: start + 8 * 60 * MINUTE });
    const written: Array<string> = [];
    let renewals = 0;
    const kept = await keepClaude({
      store,
      clock,
      // Offline while the computer slept: the timer's renewal did nothing.
      renew: async () => {
        renewals += 1;
        if (clock.now() > start + 10 * 60 * MINUTE) {
          store.set({ token: "c", expiresAt: clock.now() + 8 * 60 * MINUTE });
        }
      },
      written,
    });
    await advance(12 * 60 * MINUTE);
    expect(written).toEqual(["a"]);
    await kept.ensure();
    expect(written).toEqual(["a", "c"]);
    expect(renewals).toBeGreaterThan(1);
    kept.stop();
  });

  it("renews in the middle of a long turn, with no turn starting", async () => {
    const { clock, advance } = testClock();
    const store = claudeStore({ token: "a", expiresAt: start + 30 * MINUTE });
    const written: Array<string> = [];
    const kept = await keepClaude({
      store,
      clock,
      renew: async () => void store.set({ token: "b", expiresAt: clock.now() + 8 * 60 * MINUTE }),
      written,
    });
    await advance(26 * MINUTE);
    expect(written).toEqual(["a", "b"]);
    kept.stop();
  });

  it("tries again every minute while the handed one lasts, and then stops trying", async () => {
    const { clock, advance, pending } = testClock();
    const store = claudeStore({ token: "a", expiresAt: start + 30 * MINUTE });
    let renewals = 0;
    const kept = await keepClaude({
      store,
      clock,
      renew: async () => void renewals++,
      written: [],
    });
    await advance(60 * MINUTE);
    // From 25.5 minutes in, once a minute, until the handed one ran out.
    expect(renewals).toBe(6);
    expect(pending()).toEqual([]);
    await expect(kept.ensure()).rejects.toThrow(/has to be renewed/u);
    kept.stop();
  });

  it("starts one renewal however many turns ask at once", async () => {
    const { clock } = testClock();
    const store = claudeStore({ token: "a", expiresAt: start + 8 * 60 * MINUTE });
    let renewals = 0;
    const gate = Promise.withResolvers<void>();
    const kept = await keepClaude({
      store,
      clock,
      renew: async () => {
        renewals += 1;
        await gate.promise;
        store.set({ token: "b", expiresAt: start + 16 * 60 * MINUTE });
      },
      written: [],
    });
    store.set({ token: "a", expiresAt: start + MINUTE * 2 });
    const turns = Promise.all([kept.ensure(), kept.ensure(), kept.ensure()]);
    gate.resolve();
    await turns;
    expect(renewals).toBe(1);
    kept.stop();
  });

  it("hands Codex a fresh copy of its auth file, still without what renews it", async () => {
    using home = temp();
    const { clock } = testClock();
    const token = (exp: number) =>
      `x.${Buffer.from(JSON.stringify({ exp: Math.trunc(exp / 1000) })).toString("base64url")}.y`;
    const save = (exp: number) =>
      NodeFS.writeFileSync(
        NodePath.join(home.path, ".codex", "auth.json"),
        JSON.stringify({ tokens: { access_token: token(exp), refresh_token: "renews" } }),
      );
    NodeFS.mkdirSync(NodePath.join(home.path, ".codex"));
    save(start + 5 * MINUTE);
    const written: Array<string> = [];
    const kept = await keepSignIn({
      handOver: codexSignIn,
      renewal: { ...CODEX_RENEWAL, renew: async () => save(start + 10 * 24 * 60 * MINUTE) },
      request: {
        home: home.path,
        inside: "/chat/h",
        environment: {},
        managed: false,
        platform: "linux",
      },
      program: { command: "codex", environment: {}, inside: "/chat/h" },
      write: (_file, contents) => written.push(String(contents)),
      clock,
    });
    expect(written).toHaveLength(1);
    expect(written[0]).toContain(token(start + 10 * 24 * 60 * MINUTE));
    expect(written[0]).not.toContain("renews");
    kept.stop();
  });
});

describe("the tool's own program, renewing outside", () => {
  /** A stand-in program: records how it was started and what it was asked, and answers. */
  const standIn = (folder: string, answer: string) => {
    const script = NodePath.join(folder, "tool.mjs");
    NodeFS.writeFileSync(
      script,
      `#!/usr/bin/env node
import * as fs from "node:fs";
import * as readline from "node:readline";
const record = { args: process.argv.slice(2), claude: process.env.CLAUDE_CONFIG_DIR ?? null, codex: process.env.CODEX_HOME ?? null, asked: [] };
const save = () => fs.writeFileSync(${JSON.stringify(NodePath.join(folder, "record.json"))}, JSON.stringify(record));
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  record.asked.push(message);
  save();
  const reply = (${answer})(message);
  if (reply !== undefined) process.stdout.write(JSON.stringify(reply) + "\\n");
}).on("close", () => { record.ended = true; save(); process.exit(0); });
`,
      { mode: 0o755 },
    );
    return {
      script,
      record: () => JSON.parse(NodeFS.readFileSync(NodePath.join(folder, "record.json"), "utf8")),
    };
  };

  it("Claude Code: started with no prompt and no settings of the person's, ended once it answered", async () => {
    using folder = temp();
    const tool = standIn(
      folder.path,
      `(m) => m.type === "control_request" ? { type: "control_response", response: { subtype: "success", request_id: m.request_id } } : undefined`,
    );
    await CLAUDE_RENEWAL.renew({
      command: tool.script,
      environment: { PATH: process.env.PATH, CLAUDE_CONFIG_DIR: "/chat/h/.claude" },
      inside: "/chat/h",
    });
    const record = tool.record();
    expect(record.args).toContain("--no-session-persistence");
    expect(record.args).toContain("--strict-mcp-config");
    expect(record.args[record.args.indexOf("--setting-sources") + 1]).toBe("");
    // The person's own settings folder, never the one inside.
    expect(record.claude).toBeNull();
    expect(record.asked).toEqual([
      { type: "control_request", request_id: "renew", request: { subtype: "initialize" } },
    ]);
    expect(record.ended).toBe(true);
  });

  it("Codex: its app-server asked to renew, with no conversation started", async () => {
    using folder = temp();
    const tool = standIn(
      folder.path,
      `(m) => m.id === undefined ? undefined : { id: m.id, result: {} }`,
    );
    await CODEX_RENEWAL.renew({
      command: tool.script,
      environment: { PATH: process.env.PATH, CODEX_HOME: "/Users/person/codex-work" },
      inside: "/chat/h",
    });
    const record = tool.record();
    expect(record.args).toEqual(["app-server"]);
    expect(record.codex).toBe("/Users/person/codex-work");
    expect(record.asked.map((message: { method: string }) => message.method)).toEqual([
      "initialize",
      "initialized",
      "account/read",
    ]);
    expect(record.asked[2].params).toEqual({ refreshToken: true });
    expect(record.ended).toBe(true);
  });
});
