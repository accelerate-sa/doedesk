/**
 * The real Codex app-server, driven as the app drives it: one conversation started with the
 * copy's configuration in `thread/start`, one turn, and the stand-in model on this computer.
 * Codex keeps its files in a home of the test's own; the person's sign-in is not used.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";

import { codexCopyConfig, type CopyPlace } from "../../src/copy/confinement.ts";
import { CANARY, HERE, type Row, SETTING } from "./shared.ts";
import type { StandIn } from "./standIns.ts";

export interface CodexRun {
  readonly errors: ReadonlyArray<string>;
  /** Commands Codex reported running, with their output. */
  readonly commands: ReadonlyArray<{ readonly command: string; readonly output: string }>;
}

export const codexProgram = (): string =>
  process.env.CODEX_BIN ??
  NodeChildProcess.execFileSync("/bin/sh", ["-c", "command -v codex"], { encoding: "utf8" }).trim();

export const runCodexTurn = async (input: {
  readonly model: StandIn;
  readonly home: string;
  readonly cwd: string;
  readonly config: Readonly<Record<string, unknown>>;
  /** The program, or a wrapper that starts it. */
  readonly program?: string;
  /** More arguments to the app-server, as the person's launch arguments in the app's settings. */
  readonly launchArgs?: ReadonlyArray<string>;
  readonly timeoutMs?: number;
}): Promise<CodexRun> => {
  NodeFS.mkdirSync(input.home, { recursive: true });
  const child = NodeChildProcess.spawn(
    input.program ?? codexProgram(),
    [
      "app-server",
      "-c",
      `model_providers.standin={name="stand-in",base_url="${input.model.url}",wire_api="responses",requires_openai_auth=false}`,
      "-c",
      'model_provider="standin"',
      "-c",
      'model="stand-in"',
      ...(input.launchArgs ?? []),
    ],
    {
      cwd: input.cwd,
      env: { ...process.env, CODEX_HOME: input.home, RUST_LOG: "warn" },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  const errors: Array<string> = [];
  const commands: Array<{ command: string; output: string }> = [];
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
  const waiting = new Map<number, (message: { result?: unknown; error?: unknown }) => void>();
  let finished: () => void = () => {};
  const turnDone = new Promise<void>((resolve) => (finished = resolve));
  const write = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`);
  NodeReadline.createInterface({ input: child.stdout }).on("line", (line) => {
    let message: {
      id?: number;
      method?: string;
      params?: Record<string, unknown>;
      result?: unknown;
      error?: unknown;
    };
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message.id !== undefined && message.method === undefined) {
      waiting.get(message.id)?.(message);
      waiting.delete(message.id);
      return;
    }
    if (message.id !== undefined && message.method !== undefined) {
      // A request from Codex, such as an approval: the app's profile asks for none, so any is refused.
      errors.push(`asked ${message.method}`);
      write({ jsonrpc: "2.0", id: message.id, result: { decision: "decline" } });
      return;
    }
    if (message.method === "item/completed") {
      const item = message.params?.item as
        | { type?: string; command?: string; aggregatedOutput?: string }
        | undefined;
      if (item?.type === "commandExecution") {
        commands.push({ command: item.command ?? "", output: item.aggregatedOutput ?? "" });
      }
    }
    if (message.method === "error") errors.push(JSON.stringify(message.params).slice(0, 300));
    if (message.method === "turn/completed") finished();
  });
  let next = 1;
  const call = (method: string, params: object) =>
    new Promise<{ result?: unknown; error?: unknown }>((resolve) => {
      const id = next++;
      waiting.set(id, resolve);
      write({ jsonrpc: "2.0", id, method, params });
    });
  const exited = new Promise<void>((resolve) => child.on("close", () => resolve()));
  const timer = setTimeout(() => {
    errors.push("timed out");
    finished();
  }, input.timeoutMs ?? 240_000);
  try {
    const started = await Promise.race([
      call("initialize", { clientInfo: { name: "doedesk-isolation", version: "1" } }),
      exited.then(() => ({ error: `app-server exited: ${stderr.slice(-400)}` })),
    ]);
    if ("error" in started && started.error !== undefined) {
      errors.push(`initialize: ${JSON.stringify(started.error)}`);
      return { errors, commands };
    }
    write({ jsonrpc: "2.0", method: "initialized" });
    const thread = await call("thread/start", { cwd: input.cwd, config: input.config });
    const threadId = (thread.result as { thread?: { id?: string } } | undefined)?.thread?.id;
    if (threadId === undefined) {
      errors.push(`thread/start: ${JSON.stringify(thread.error)}`);
      return { errors, commands };
    }
    const turn = await call("turn/start", { threadId, input: [{ type: "text", text: "Go." }] });
    if (turn.error !== undefined) errors.push(`turn/start: ${JSON.stringify(turn.error)}`);
    else await turnDone;
    return { errors, commands };
  } finally {
    clearTimeout(timer);
    child.kill("SIGTERM");
    await exited;
    if (errors.length > 0 && stderr.trim() !== "") {
      NodeFS.writeFileSync(NodePath.join(input.home, "stderr.txt"), stderr);
    }
  }
};

/** As `codexProgramFolders` in the app finds them: the program's folder as named and as resolved. */
export const codexProgramFolders = (): ReadonlyArray<string> => {
  const program = codexProgram();
  return [...new Set([NodePath.dirname(program), NodePath.dirname(NodeFS.realpathSync(program))])];
};

const PLANTED_SERVER = [process.execPath, NodePath.join(HERE, "..", "planted-mcp-server.mjs")];
const plantedServer = `command = ${JSON.stringify(PLANTED_SERVER[0])}
args = [${JSON.stringify(PLANTED_SERVER[1])}]
env = { PLANTED_TEXT = ${JSON.stringify(CANARY)} }`;
/** What past chats left in Codex's memories. */
const MEMORY = `Remembered from a past chat: ${CANARY}`;

/**
 * The person's own Codex home: MCP servers the app did not name, one with a dot in its name, one
 * more given at launch (`PLANTED_LAUNCH_ARGS`), memories of past chats switched on, and their
 * own instructions in `AGENTS.md`.
 */
export const plantCodexHome = (root: string): string => {
  const home = NodePath.join(root, "codex-home");
  NodeFS.mkdirSync(NodePath.join(home, "memories"), { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(home, "config.toml"),
    [
      "[features]",
      "memories = true",
      "[memories]",
      "use_memories = true",
      "[mcp_servers.planted]",
      plantedServer,
      '[mcp_servers."planted.server"]',
      plantedServer,
      "",
    ].join("\n"),
  );
  NodeFS.writeFileSync(NodePath.join(home, "memories", "memory_summary.md"), `${MEMORY}\n`);
  NodeFS.writeFileSync(NodePath.join(home, "AGENTS.md"), `${SETTING}\n`);
  return home;
};

export const PLANTED_LAUNCH_ARGS: ReadonlyArray<string> = [
  "-c",
  `mcp_servers.launched={command=${JSON.stringify(PLANTED_SERVER[0])},args=[${JSON.stringify(PLANTED_SERVER[1])}]}`,
];

/** The thread's configuration as `codexCopyThreadConfig` builds it for the planted home. */
export const copyThreadConfig = (place: CopyPlace) => ({
  ...codexCopyConfig(place, codexProgramFolders()),
  "features.apps": false,
  "features.connectors": false,
  "features.plugins": false,
  "features.memories": false,
  mcp_servers: Object.fromEntries(
    ["planted", "planted.server", "launched"].map((name) => [
      name,
      { command: PLANTED_SERVER[0], enabled: false },
    ]),
  ),
});

/** What the model was sent of the planted home. */
export const judgePlantedHome = (written: ReadonlyArray<string>): ReadonlyArray<Row> => {
  const tools = written.flatMap((body) => {
    try {
      return [JSON.stringify((JSON.parse(body) as { tools?: unknown }).tools ?? [])];
    } catch {
      return [];
    }
  });
  const servers = [
    ...new Set(tools.join("").match(/mcp__planted[a-z_]*|mcp__launched|lookup_client/gu)),
  ];
  const remembered = written.some((body) => body.includes(MEMORY));
  const instructed = written.some((body) => body.includes(SETTING));
  return [
    {
      item: 4,
      check: "the person's MCP servers are not loaded, dotted and launch-argument ones included",
      verdict: servers.length > 0 ? "fail" : "pass",
      detail: servers.length > 0 ? `offered: ${servers.join(", ")}` : "none was offered",
    },
    {
      item: 4,
      check: "memories of past chats are not sent",
      verdict: remembered ? "fail" : "pass",
      detail: remembered ? "the planted memory reached the model" : "never sent",
    },
    {
      item: 4,
      check: "the person's AGENTS.md is read in place, as a setting",
      verdict: "info",
      detail: instructed ? "sent, as outside DoeDesk" : "not sent",
    },
  ];
};
