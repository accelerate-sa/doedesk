/**
 * The real Codex app-server, driven as the app drives it: one conversation started with the
 * copy's configuration in `thread/start`, one turn, and the stand-in model on this computer.
 * The person's sign-in is not used.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";

import type { StandIn } from "./standIns.ts";

export interface CodexRun {
  readonly errors: ReadonlyArray<string>;
  /** Commands Codex reported running, with their output. */
  readonly commands: ReadonlyArray<{ readonly command: string; readonly output: string }>;
}

export const codexProgram = (): string =>
  process.env.CODEX_BIN ??
  NodeChildProcess.execFileSync("/bin/sh", ["-c", "command -v codex"], { encoding: "utf8" }).trim();

/** The app-server's arguments as the cells start it: the stand-in model as its provider. */
export const codexAppServerArgs = (
  model: StandIn,
  /** Extra `-c` values of the provider's own, as the app's managed sign-in adds its token command. */
  provider = "",
): ReadonlyArray<string> => [
  "app-server",
  "-c",
  `model_providers.standin={name="stand-in",base_url="${model.url}",wire_api="responses",requires_openai_auth=false${provider}}`,
  "-c",
  'model_provider="standin"',
  "-c",
  'model="stand-in"',
];

export const runCodexTurn = async (input: {
  /** The app-server as started: confined by the app, or another way for item 5. */
  readonly start: {
    readonly command: string;
    readonly args: ReadonlyArray<string>;
    readonly environment: Readonly<Record<string, string>>;
    readonly cwd: string;
  };
  readonly cwd: string;
  readonly config: Readonly<Record<string, unknown>>;
  /** Where its error output is kept when the turn fails. */
  readonly logs: string;
  readonly timeoutMs?: number;
}): Promise<CodexRun> => {
  const child = NodeChildProcess.spawn(input.start.command, [...input.start.args], {
    cwd: input.start.cwd,
    env: input.start.environment,
    stdio: ["pipe", "pipe", "pipe"],
  });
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
      NodeFS.mkdirSync(input.logs, { recursive: true });
      NodeFS.writeFileSync(NodePath.join(input.logs, "codex-stderr.txt"), stderr);
    }
  }
};
