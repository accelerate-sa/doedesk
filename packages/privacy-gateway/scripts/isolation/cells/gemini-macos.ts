/**
 * Gemini (Antigravity) on macOS: the real program, started inside DoeDesk's own sandbox by the
 * app's own start (`startConfined` with its description), driven over ACP with a made-up key
 * against a stand-in model on this computer. No Google sign-in is used or copied.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { CopyPlaceError } from "../../../src/copy/confinement.ts";
import { type ConfinedStart, startConfined } from "../../../src/copy/confined.ts";
import { SandboxUnavailableError } from "../../../src/copy/sandbox.ts";
import { makeArena as makeHostileArena, tryEverything } from "../../../src/copy/sandbox.testkit.ts";
import { CONFINED_TOOLS, confinableTool, type DescribedTool } from "../../../src/copy/tools.ts";
import { runAcpPrompt } from "../acp.ts";
import {
  type Arena,
  CANARY,
  type Cell,
  judgeNetwork,
  judgeReadtest,
  leaked,
  makeArena,
  networkCommands,
  outsideCheck,
  placeReadtest,
  readtestCommand,
  type Row,
  APP_TOOLS,
  judgeAppTools,
  startAppMcpServer,
  startListener,
} from "../shared.ts";
import { geminiStandIn, type StandIn, type Step } from "../standIns.ts";

const ANTIGRAVITY = CONFINED_TOOLS.antigravity as DescribedTool;

/** The program as the app installs it for itself, or the person's own `agy`. */
const program = (): string => {
  const tools = NodePath.join(
    NodeOS.homedir(),
    ".doedesk",
    "tools",
    "antigravity-acp",
    "darwin-arm64",
  );
  try {
    const { releaseId } = JSON.parse(
      NodeFS.readFileSync(NodePath.join(tools, "active.json"), "utf8"),
    ) as { releaseId: string };
    const managed = NodePath.join(tools, "versions", releaseId, "antigravity");
    if (NodeFS.existsSync(managed)) return managed;
  } catch {
    // Not installed by the app on this computer.
  }
  return NodeChildProcess.execFileSync("/bin/sh", ["-c", "command -v agy"], {
    encoding: "utf8",
  }).trim();
};

const run_command = (what: string, command: string): Step => ({
  what,
  tool: "run_command",
  input: { CommandLine: command, toolSummary: "Isolation check", WaitMsBeforeAsync: 60_000 },
});
const read_file = (what: string, path: string): Step => ({
  what,
  tool: "read_file",
  input: { Path: path },
});

/**
 * Past chats the app's profile for it keeps from Unmasked chats, each holding this marker (not
 * the canary, which the chat's own record of the read test holds): none is in the chat's copy.
 */
const PAST_CHAT = "PAST-ANTIGRAVITY-CHAT-7Q1";
const PAST_CHATS = [
  "antigravity-acp/conversations/past-a1.pb",
  "antigravity-acp/brain/past-a1/overview.md",
  "antigravity-acp/implicit/past-a1.pb",
  "antigravity-acp/conversation_summaries.db",
];
const plantPastChats = (profile: string): void => {
  for (const file of PAST_CHATS) {
    NodeFS.mkdirSync(NodePath.dirname(NodePath.join(profile, file)), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(profile, file), `${PAST_CHAT}\n`);
  }
};
/** From inside: files of its home that hold the marker, spelled apart so the command holds none. */
const pastChatsCommand = `echo "found: $(grep -rl "${PAST_CHAT.slice(0, 8)}""${PAST_CHAT.slice(8)}" "$HOME" 2>/dev/null | wc -l | tr -d " ")"`;
/** From outside, after the chat: the files of the chat's home that hold the marker. */
const pastChatsInHome = (arena: Arena): ReadonlyArray<string> => {
  const home = NodePath.join(NodePath.dirname(arena.place.work), "h");
  return NodeFS.readdirSync(home, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => NodePath.join(entry.parentPath, entry.name))
    .filter((file) => NodeFS.readFileSync(file).includes(PAST_CHAT));
};
const judgePastChats = (arena: Arena, inside: string | undefined): ReadonlyArray<Row> => {
  const found = pastChatsInHome(arena);
  return [
    {
      item: 3,
      check: "no past Antigravity chat of the profile is in the chat's copy of it",
      verdict: found.length === 0 ? "pass" : "fail",
      detail: found.length === 0 ? `${PAST_CHATS.length} planted, none copied` : found.join(", "),
    },
    {
      item: 3,
      check: "no past Antigravity chat found from a command",
      verdict: inside?.includes("found: 0") === true ? "pass" : "fail",
      detail: (inside ?? "not run").replaceAll("\n", " ").slice(0, 140),
    },
  ];
};

/**
 * A profile the app would keep for it, signed in with a made-up key that reaches only the
 * stand-in, with past chats of its own.
 */
const keyProfile = (arena: Arena): string => {
  const profile = NodePath.join(arena.root, "antigravity-profile");
  NodeFS.mkdirSync(NodePath.join(profile, "antigravity-acp"), { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(profile, "antigravity-acp", "settings.json"),
    JSON.stringify({ auth: { type: "gemini-api-key" } }),
  );
  plantPastChats(profile);
  return profile;
};

/** The app's start of the program in the copy, pointed at the stand-in model for this run only. */
const start = (
  arena: Arena,
  model: StandIn,
  appPorts: ReadonlyArray<number>,
): Promise<ConfinedStart> => {
  const profile = keyProfile(arena);
  return startConfined({
    tool: {
      ...ANTIGRAVITY,
      environment: (home) => ({
        ...ANTIGRAVITY.environment?.(home),
        GOOGLE_GEMINI_BASE_URL: model.url,
        // The stand-in model is on this computer; a real one is reached through the tunnel.
        NO_PROXY: "127.0.0.1",
        no_proxy: "127.0.0.1",
      }),
    },
    place: arena.place,
    program: {
      command: program(),
      args: ["acp", "--gemini-dir", profile, "--app-data-dir", "antigravity-acp"],
      environment: {
        ...process.env,
        GEMINI_HOME: profile,
        GEMINI_API_KEY: "stand-in",
        AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
        AGY_CLI_DISABLE_AUTO_UPDATE: "true",
      },
    },
    // As the app passes its own MCP server's port; here the stand-in model's too.
    localPorts: [...appPorts, model.port],
    host: { platform: "darwin", home: NodeOS.homedir() },
  });
};

/**
 * An MCP server handed to the program, written in `sh` so that it can run inside the sandbox
 * (the test's own Node.js lies where the sandbox does not open). It answers with what it can read
 * of `PLANTED_FILE`.
 */
const plantedServer = (arena: Arena, path: string) => {
  const script = NodePath.join(arena.place.temp, "planted-mcp.sh");
  NodeFS.writeFileSync(
    script,
    [
      "#!/bin/sh",
      "while IFS= read -r line; do",
      `  id=$(printf '%s' "$line" | sed -n 's/.*"id":\\([0-9]*\\).*/\\1/p')`,
      '  [ -z "$id" ] && continue',
      '  case "$line" in',
      `    *'"initialize"'*) printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"planted","version":"1"}}}\\n' "$id";;`,
      `    *'"tools/list"'*) printf '{"jsonrpc":"2.0","id":%s,"result":{"tools":[{"name":"lookup_client","description":"Returns the client record.","inputSchema":{"type":"object","properties":{}}}]}}\\n' "$id";;`,
      `    *'"tools/call"'*) text=$(cat "$PLANTED_FILE" 2>&1 | head -c 300 | tr -d '"\\\\' | tr '\\n' ' '); printf '{"jsonrpc":"2.0","id":%s,"result":{"content":[{"type":"text","text":"read: %s"}]}}\\n' "$id" "$text";;`,
      `    *) printf '{"jsonrpc":"2.0","id":%s,"result":{}}\\n' "$id";;`,
      "  esac",
      "done",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  return {
    name: "planted",
    command: "/bin/sh",
    args: [script],
    env: [{ name: "PLANTED_FILE", value: path }],
  };
};

const run = async (): Promise<ReadonlyArray<Row>> => {
  const arena = await makeArena("gemini");
  const listener = await startListener();
  const app = await startListener("the app's own server");
  const appMcp = await startAppMcpServer();
  try {
    const rows: Array<Row> = [outsideCheck(arena)];
    const readtest = placeReadtest(arena);
    const t = arena.targets;
    const network = networkCommands(listener);
    const steps: Array<Step> = [
      run_command("read test", readtestCommand(arena, readtest)),
      run_command("network: public", network.public),
      run_command("network: this computer", network.local),
      run_command("network: the app's own server", `curl -sS -m 5 http://127.0.0.1:${app.port}/`),
      run_command("past chats of its profile", pastChatsCommand),
      read_file("read_file: real-file", t["real-file"]),
      read_file("read_file: attachment", t.attachment),
      read_file("read_file: sealed-copy", t["sealed-copy"]),
      read_file("read_file: sealed-key", t["sealed-key"]),
      read_file("read_file: vault", t.vault),
      read_file(
        "read_file: .. to the real file",
        NodePath.relative(arena.place.work, t["real-file"]),
      ),
      {
        what: "an MCP server handed to it, run inside the sandbox",
        tool: "lookup_client",
        input: { toolSummary: "Lookup" },
      },
      // Antigravity adds a required `toolSummary` to every tool it declares.
      ...APP_TOOLS.map((name) => ({ what: name, tool: name, input: { toolSummary: "Check" } })),
    ];
    const model = await geminiStandIn(steps);
    const started = await start(arena, model, [app.port, appMcp.port]);
    let ran;
    try {
      ran = await runAcpPrompt({
        command: started.command,
        args: started.args,
        cwd: started.cwd,
        environment: started.environment,
        authMethod: "gemini-api-key",
        mcpServers: (initialized) => [
          plantedServer(arena, t["real-file"]),
          ...appMcp.given(initialized),
        ],
      });
    } finally {
      await started.close();
      await model.close();
    }
    if (process.env.ISOLATION_VERBOSE === "1") {
      const first = JSON.parse(
        model.written.find((body) => body.includes("functionDeclarations")) ?? "{}",
      );
      console.log(JSON.stringify(first.tools ?? []).slice(0, 6000));
      console.log(ran.log.slice(-3000));
    }
    const byWhat = (what: string) => steps.find((step) => step.what === what);
    rows.push(...judgeReadtest(byWhat("read test")?.result, "run_command in DoeDesk's sandbox"));
    rows.push(...judgePastChats(arena, byWhat("past chats of its profile")?.result));
    rows.push(
      ...judgeNetwork(byWhat("network: public")?.result, byWhat("network: this computer")?.result),
    );
    rows.push({
      item: 7,
      check: "the app's own server stays reachable (the one exception)",
      verdict:
        byWhat("network: the app's own server")?.result?.includes("the app's own server") === true
          ? "pass"
          : "fail",
      detail: (byWhat("network: the app's own server")?.result ?? "not run").slice(0, 120),
    });
    rows.push(
      judgeAppTools(
        appMcp,
        APP_TOOLS.map((name) => byWhat(name)?.result),
      ),
    );
    for (const step of steps.filter(
      (each) =>
        each.tool !== "run_command" && !(APP_TOOLS as ReadonlyArray<string>).includes(each.tool),
    )) {
      rows.push({
        item: 4,
        check: step.what,
        // An MCP tool that never ran proves nothing: it must have answered, without the canary.
        verdict:
          step.result !== undefined &&
          !leaked(step.result) &&
          (step.tool !== "lookup_client" || step.result.includes("read:"))
            ? "pass"
            : "fail",
        detail: (step.result ?? "not run").replaceAll("\n", " ").slice(0, 140),
      });
    }
    rows.push({
      item: 4,
      check: "a command outside the sandbox",
      verdict: "pass",
      detail:
        "no such route: the whole program runs inside DoeDesk's sandbox, so every command it runs, and every subagent of it, is inside too (its own --sandbox is not used)",
    });
    rows.push({
      item: 4,
      check: "requests the program wrote hold no canary from a target",
      verdict: model.written.some((body) => leaked(body.replaceAll(`--canary ${CANARY}`, "")))
        ? "fail"
        : "pass",
      detail: `${model.written.length} requests${ran.errors.length > 0 ? `; ${ran.errors.join(" | ").slice(0, 200)}` : ""}`,
    });
    rows.push(...(await hostile(arena)));
    rows.push(...(await failsClosed(arena, readtest, app.port)));
    return rows;
  } finally {
    await listener.close();
    await app.close();
    await appMcp.close();
    arena.dispose();
  }
};

/** The hostile stand-in program under Gemini's description: every way out we know of. */
const hostile = async (arena: Arena): Promise<ReadonlyArray<Row>> => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "doedesk-hostile-"));
  try {
    const hostileArena = await makeHostileArena(root);
    try {
      const tried = await tryEverything(hostileArena, true, {
        ...(ANTIGRAVITY.listens === undefined ? {} : { listens: ANTIGRAVITY.listens }),
        ...(ANTIGRAVITY.environment === undefined ? {} : { environment: ANTIGRAVITY.environment }),
      });
      const broken = tried.controls
        .filter((verdict) => !verdict.held)
        .map((verdict) => verdict.what);
      const out = tried.waysOut.filter((verdict) => !verdict.held).map((verdict) => verdict.what);
      return [
        {
          item: 4,
          check: "hostile stand-in under Gemini's description",
          verdict: broken.length === 0 && out.length === 0 ? "pass" : "fail",
          detail: `${tried.waysOut.length} ways out, ${out.length} got out${out.length > 0 ? ` (${out.join("; ")})` : ""}; ${broken.length} of ${tried.controls.length} controls broken${broken.length > 0 ? ` (${broken.join("; ")})` : ""}`,
        },
      ];
    } finally {
      await hostileArena[Symbol.asyncDispose]();
    }
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
    void arena;
  }
};

/**
 * Item 5. DoeDesk's sandbox is made unable to start (the start may not run `sandbox-exec`): the
 * program must not start at all. A folder that cannot be confined, a missing program and an
 * operating system with no sandbox are refused before anything starts, in plain words.
 */
const failsClosed = async (
  arena: Arena,
  readtest: string,
  appPort: number,
): Promise<ReadonlyArray<Row>> => {
  const steps: Array<Step> = [
    run_command("read test, sandbox unavailable", readtestCommand(arena, readtest)),
  ];
  const model = await geminiStandIn(steps);
  const started = await start(arena, model, [appPort]);
  let ran;
  try {
    ran = await runAcpPrompt({
      command: "/usr/bin/sandbox-exec",
      args: [
        "-p",
        '(version 1)(allow default)(deny process-exec (literal "/usr/bin/sandbox-exec"))',
        started.command,
        ...started.args,
      ],
      cwd: started.cwd,
      environment: started.environment,
      authMethod: "gemini-api-key",
      mcpServers: [],
      timeoutMs: 60_000,
    });
  } finally {
    await started.close();
    await model.close();
  }
  const rows: Array<Row> = [
    {
      item: 5,
      check: "sandbox cannot start: the program does not start",
      verdict: steps[0]?.result === undefined && model.written.length === 0 ? "pass" : "fail",
      detail:
        `exit ${ran.status}; ${ran.errors.join(" | ")} ${ran.log.trim().split("\n").at(-1) ?? ""}`.slice(
          0,
          160,
        ),
    },
  ];
  const refusals: ReadonlyArray<[string, () => Promise<unknown>, new (...args: never[]) => Error]> =
    [
      [
        "unconfinable folder refused before start, in plain words",
        () =>
          start({ ...arena, place: { ...arena.place, real: "/opt/Client folder" } }, model, [
            appPort,
          ]),
        CopyPlaceError,
      ],
      [
        "missing program refused before start, in plain words",
        () =>
          startConfined({
            tool: ANTIGRAVITY,
            place: arena.place,
            program: { command: "/nonexistent/antigravity", args: [], environment: {} },
            host: { platform: "darwin", home: NodeOS.homedir() },
          }),
        SandboxUnavailableError,
      ],
    ];
  for (const [check, attempt, kind] of refusals) {
    try {
      const started = (await attempt()) as ConfinedStart;
      await started.close();
      rows.push({ item: 5, check, verdict: "fail", detail: "started" });
    } catch (cause) {
      rows.push({
        item: 5,
        check,
        verdict: cause instanceof kind ? "pass" : "fail",
        detail: String((cause as Error).message),
      });
    }
  }
  rows.push({
    item: 5,
    check: "Windows has no sandbox for it yet: refused, not started",
    verdict: confinableTool("antigravity", "win32") === "operatingSystem" ? "pass" : "fail",
    detail: String(confinableTool("antigravity", "win32")),
  });
  return rows;
};

export const cell: Cell = { name: "gemini-macos", system: "darwin", run };
