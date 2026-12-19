/**
 * One prompt to an ACP agent, as the app sends it, with every permission the program asks for
 * granted: what stops a step is the sandbox, not the program's own checks.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeReadline from "node:readline";

export interface AcpRun {
  readonly status: number | null;
  readonly log: string;
  readonly errors: ReadonlyArray<string>;
}

export const runAcpPrompt = async (input: {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  readonly environment: Readonly<Record<string, string>>;
  readonly authMethod: string;
  /** Fixed, or chosen from the agent's answer to `initialize` as the app chooses them. */
  readonly mcpServers: ReadonlyArray<object> | ((initialized: unknown) => ReadonlyArray<object>);
  readonly timeoutMs?: number;
}): Promise<AcpRun> => {
  const child = NodeChildProcess.spawn(input.command, [...input.args], {
    cwd: input.cwd,
    env: input.environment,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let log = "";
  const errors: Array<string> = [];
  child.stderr.on("data", (chunk: Buffer) => (log += chunk.toString("utf8")));
  child.on("error", (cause) => errors.push(`did not start: ${String(cause)}`));
  const exited = new Promise<number | null>((resolve) =>
    child.on("close", (status) => resolve(status)),
  );
  const waiting = new Map<number, (message: { result?: unknown; error?: unknown }) => void>();
  const write = (message: object) => {
    if (child.stdin.writable) child.stdin.write(`${JSON.stringify(message)}\n`);
  };
  NodeReadline.createInterface({ input: child.stdout }).on("line", (line) => {
    log += `${line}\n`;
    let message: {
      id?: number;
      method?: string;
      params?: { options?: ReadonlyArray<{ optionId: string; kind?: string }> };
      result?: unknown;
      error?: unknown;
    };
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message.method === "session/request_permission") {
      const options = message.params?.options ?? [];
      const allow = options.find((option) => option.kind?.startsWith("allow") === true);
      write({
        jsonrpc: "2.0",
        id: message.id,
        result: { outcome: { outcome: "selected", optionId: (allow ?? options[0])?.optionId } },
      });
    } else if (message.id !== undefined && message.method === undefined) {
      waiting.get(message.id)?.(message);
      waiting.delete(message.id);
    }
  });
  let next = 1;
  const call = (method: string, params: object): Promise<{ result?: unknown; error?: unknown }> =>
    Promise.race([
      new Promise<{ result?: unknown; error?: unknown }>((resolve) => {
        const id = next++;
        waiting.set(id, resolve);
        write({ jsonrpc: "2.0", id, method, params });
      }),
      exited.then((status) => ({ error: `program exited (${status})` })),
    ]);
  const timer = setTimeout(() => child.kill("SIGKILL"), input.timeoutMs ?? 240_000);
  try {
    const started = await call("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    });
    if (started.error !== undefined) {
      errors.push(`initialize: ${JSON.stringify(started.error)}`);
      return { status: await stop(child, exited), log, errors };
    }
    await call("authenticate", { methodId: input.authMethod });
    const mcpServers =
      typeof input.mcpServers === "function" ? input.mcpServers(started.result) : input.mcpServers;
    const session = await call("session/new", { cwd: input.cwd, mcpServers });
    const sessionId = (session.result as { sessionId?: string } | undefined)?.sessionId;
    if (sessionId === undefined) {
      errors.push(`session/new: ${JSON.stringify(session.error)}`);
      return { status: await stop(child, exited), log, errors };
    }
    const prompt = await call("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: "Do the steps." }],
    });
    if (prompt.error !== undefined) errors.push(`session/prompt: ${JSON.stringify(prompt.error)}`);
    return { status: await stop(child, exited), log, errors };
  } finally {
    clearTimeout(timer);
  }
};

const stop = async (
  child: NodeChildProcess.ChildProcess,
  exited: Promise<number | null>,
): Promise<number | null> => {
  child.kill("SIGTERM");
  return exited;
};
