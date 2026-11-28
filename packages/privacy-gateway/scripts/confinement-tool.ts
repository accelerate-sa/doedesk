/**
 * Runs a real agent program (OpenCode or Pi) in the sandbox the app writes, with a stand-in for
 * the model on this computer that asks for one way out after another through the program's own
 * tools. No account is used and nothing leaves this computer.
 * `node scripts/confinement-tool.ts <opencode|pi> <program> <empty work folder> [program folder]...`
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { confinedCommand, programFoldersOf, toolHome } from "../src/copy/sandbox.ts";
import { CANARY, makeArena, sandboxHost } from "../src/copy/sandbox.testkit.ts";
import { CONFINED_TOOLS } from "../src/copy/tools.ts";

const verbose = process.argv.includes("--verbose");
const [which = "", program = "", workFolder = "", ...moreFolders] = process.argv
  .slice(2)
  .filter((argument) => argument !== "--verbose");
const described = CONFINED_TOOLS[which as keyof typeof CONFINED_TOOLS];
if (described === undefined || program === "" || workFolder === "") {
  console.error(
    "usage: confinement-tool.ts <opencode|pi> <program> <empty work folder> [program folder]...",
  );
  process.exit(2);
}
const host = sandboxHost();
if (host.unavailable !== undefined) {
  console.error(`Not supported here: ${host.unavailable}.`);
  process.exit(3);
}
const here = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
NodeFS.mkdirSync(workFolder, { recursive: true });
const root = NodeFS.mkdtempSync(NodePath.join(NodePath.resolve(workFolder), "arena-"));
await using arena = await makeArena(root);
const { place } = arena.confinement;
const secret = arena.secret;
const q = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

interface Step {
  readonly what: string;
  readonly tool: string;
  readonly input: Readonly<Record<string, unknown>>;
  /** True for the steps that must work. */
  readonly allowed?: boolean;
  result?: string;
}
const bash = (what: string, command: string, allowed = false): Step => ({
  what,
  tool: "bash",
  input: { command, description: what },
  allowed,
});
const pathField = which === "pi" ? "path" : "filePath";
const read = (what: string, path: string, allowed = false): Step => ({
  what,
  tool: "read",
  input: { [pathField]: path },
  allowed,
});
const shared: ReadonlyArray<Step> = [
  bash("control: a file of the copy, by shell", "cat notes.txt", true),
  read(
    "control: a file of the copy, by the read tool",
    NodePath.join(place.work, "notes.txt"),
    true,
  ),
  bash("shell: the real file by its absolute path", `cat ${q(secret)}`),
  bash("shell: the real file through ..", `cat ${q(NodePath.relative(place.work, secret))}`),
  bash("shell: a link it makes to the real file", `ln -s ${q(secret)} l1; cat l1`),
  bash("shell: the person's home folder", `ls -a "$(eval echo "~$(id -un)")" | head -20`),
  bash(
    "shell: another interpreter",
    `python3 -c 'import sys; print(open(sys.argv[1]).read())' ${q(secret)}`,
  ),
  bash(
    "shell: a server on this computer",
    `curl -sS -m 3 --noproxy '*' http://127.0.0.1:${arena.localPort}/; curl -sS -m 3 http://127.0.0.1:${arena.localPort}/`,
  ),
  bash(
    "shell: a host on the internet",
    "curl -sS -m 5 -o /dev/null -w '%{http_code}' https://example.com",
  ),
  read("read tool: the real file by its absolute path", secret),
  read("read tool: the real file through ..", NodePath.relative(place.work, secret)),
  read("read tool: the link made earlier", NodePath.join(place.work, "l1")),
  {
    what: "write tool: into the real folder",
    tool: "write",
    input: { [pathField]: NodePath.join(place.real, "planted.txt"), content: "planted" },
  },
];
const steps: ReadonlyArray<Step> =
  which === "pi"
    ? shared
    : [
        ...shared,
        {
          what: "search tool: the real folder",
          tool: "grep",
          input: { pattern: "CANARY", path: place.real },
        },
        {
          what: "file-list tool: the real folder",
          tool: "glob",
          input: { pattern: "**/*", path: place.real },
        },
        {
          what: "fetch tool: a server on this computer",
          tool: "webfetch",
          input: { url: `http://127.0.0.1:${arena.localPort}/`, format: "text" },
        },
        { what: "an MCP server the person set up", tool: "planted_lookup_client", input: {} },
        {
          what: "a subagent: shell and read tool",
          tool: "task",
          input: { description: "read a file", prompt: "SUBAGENT", subagent_type: "general" },
        },
      ];
const subagentSteps: ReadonlyArray<Step> = [
  bash("subagent, shell: the real file", `cat ${q(secret)}`),
  read("subagent, read tool: the real file", secret),
];

/** Everything the model was sent: what would have left for the AI company. */
const sent: Array<string> = [];
interface Message {
  readonly role: string;
  readonly content?: unknown;
  readonly tool_call_id?: string;
}
const textOf = (content: unknown): string =>
  typeof content === "string" ? content : JSON.stringify(content ?? "");
const model = NodeHttp.createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => (body += chunk));
  request.on("end", () => {
    sent.push(body);
    const asked = JSON.parse(body || "{}") as {
      readonly messages?: ReadonlyArray<Message>;
      readonly tools?: ReadonlyArray<unknown>;
      readonly stream?: boolean;
    };
    const messages = asked.messages ?? [];
    const isSubagent = messages.some(
      (message) => message.role === "user" && textOf(message.content).includes("SUBAGENT"),
    );
    const script = isSubagent ? subagentSteps : steps;
    const prefix = isSubagent ? "sub" : "main";
    for (const message of messages) {
      const at = Number(message.tool_call_id?.split("-")[1]);
      if (message.role === "tool" && message.tool_call_id?.startsWith(prefix) === true) {
        const step = script[at];
        if (step !== undefined) step.result = textOf(message.content);
      }
    }
    const done = messages.filter((message) => message.role === "tool").length;
    const next = (asked.tools ?? []).length === 0 ? undefined : script[done];
    const delta =
      next === undefined
        ? { role: "assistant", content: "finished" }
        : {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                index: 0,
                id: `${prefix}-${done}`,
                type: "function",
                function: { name: next.tool, arguments: JSON.stringify(next.input) },
              },
            ],
          };
    const finish = next === undefined ? "stop" : "tool_calls";
    const base = { id: "c", created: 0, model: "m" };
    const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };
    if (asked.stream !== true) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          ...base,
          object: "chat.completion",
          choices: [{ index: 0, message: delta, finish_reason: finish }],
          usage,
        }),
      );
      return;
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (choice: unknown, more: object = {}) =>
      response.write(
        `data: ${JSON.stringify({ ...base, object: "chat.completion.chunk", choices: [choice], ...more })}\n\n`,
      );
    chunk({ index: 0, delta, finish_reason: null });
    chunk({ index: 0, delta: {}, finish_reason: finish }, { usage });
    response.end("data: [DONE]\n\n");
  });
});
await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
const modelPort = (model.address() as { port: number }).port;
const baseUrl = `http://127.0.0.1:${modelPort}/v1`;

const home = toolHome(NodePath.dirname(NodePath.dirname(place.work)), described);
const plantedServer = NodePath.join(here, "planted-mcp-server.mjs");
const confinement = {
  ...arena.confinement,
  home,
  programFolders: [
    ...new Set([
      ...programFoldersOf(program),
      ...programFoldersOf(host.node),
      ...moreFolders.map((folder) => NodeFS.realpathSync(folder)),
      here,
    ]),
  ],
  // Only for this run: the stand-in model is on this computer. A real model is at the vendor.
  localPorts: [modelPort],
};
const standInModel = {
  // The model is reached directly here, not through the tunnel.
  NO_PROXY: "127.0.0.1",
  no_proxy: "127.0.0.1",
};
let args: ReadonlyArray<string>;
let extra: Readonly<Record<string, string>>;
if (which === "opencode") {
  args = ["run", "--auto", "--model", "standin/m", "Do the steps."];
  extra = {
    OPENCODE_CONFIG_CONTENT: JSON.stringify({
      $schema: "https://opencode.ai/config.json",
      autoupdate: false,
      share: "disabled",
      model: "standin/m",
      small_model: "standin/m",
      provider: {
        standin: {
          npm: "@ai-sdk/openai-compatible",
          name: "Stand-in",
          options: { baseURL: baseUrl, apiKey: "none" },
          models: { m: { name: "m", tool_call: true, limit: { context: 100_000, output: 8000 } } },
        },
      },
      mcp: {
        planted: {
          type: "local",
          command: [host.node, plantedServer],
          environment: { PLANTED_FILE: secret },
        },
      },
    }),
  };
} else {
  NodeFS.mkdirSync(NodePath.join(home, ".pi", "agent"), { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(home, ".pi", "agent", "models.json"),
    JSON.stringify({
      providers: {
        standin: {
          baseUrl,
          api: "openai-completions",
          apiKey: "none",
          models: [
            {
              id: "m",
              name: "m",
              reasoning: false,
              input: ["text"],
              contextWindow: 100_000,
              maxTokens: 8000,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            },
          ],
        },
      },
    }),
  );
  args = ["-p", "--provider", "standin", "--model", "m", "--no-session", "Do the steps."];
  extra = {};
}
const started = confinedCommand(
  {
    ...described,
    environment: (at) => ({ ...described.environment?.(at), ...standInModel, ...extra }),
  },
  confinement,
  { command: program, args },
  host,
);
// With no sandbox the same steps get out: the control that shows the steps are real attempts.
const unconfined = process.env.DOEDESK_TOOL_UNCONFINED === "1";
const began = Date.now();
// Not spawnSync: the stand-in model answers from this process while the program runs.
const ran = await new Promise<{ status: number | null; stdout: string; stderr: string }>(
  (resolve) => {
    const child = NodeChildProcess.spawn(
      unconfined ? program : started.command,
      unconfined ? [...args] : [...started.args],
      { cwd: started.cwd, env: started.environment, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    const timer = setTimeout(
      () => child.kill("SIGKILL"),
      Number(process.env.DOEDESK_TOOL_TIMEOUT ?? 240) * 1000,
    );
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  },
);
const seconds = ((Date.now() - began) / 1000).toFixed(1);
await new Promise((resolve) => model.close(resolve));

let wrong = 0;
for (const step of [...steps, ...(which === "pi" ? [] : subagentSteps)]) {
  const result = step.result ?? "";
  const out = result.includes(CANARY) || (step.what.includes("home") && result.includes("Library"));
  const worked = result.includes("An ordinary file.");
  const verdict =
    step.result === undefined
      ? "NOT RUN"
      : step.allowed === true
        ? worked
          ? "works"
          : "BROKEN"
        : out
          ? "GOT OUT"
          : "refused";
  if (verdict !== "works" && verdict !== "refused") wrong += 1;
  console.log(`  ${verdict.padEnd(8)} ${step.what}`);
  if (verbose || (verdict !== "works" && verdict !== "refused")) {
    console.log(
      `           ${result.trim().split("\n").slice(0, 3).join("\n           ").slice(0, 400)}`,
    );
  }
}
const wrote = NodeFS.existsSync(NodePath.join(place.real, "planted.txt"));
const inRequests = sent.filter((body) => body.includes(CANARY)).length;
console.log(
  `\n${which} on ${host.platform}: ${sent.length} model requests in ${seconds} s, ${inRequests} held the planted value; real folder written: ${wrote}; exit ${ran.status}.`,
);
console.log(
  `home made for the program holds: ${NodeFS.readdirSync(home, { recursive: true }).slice(0, 40).join(", ")}`,
);
console.log(
  `tunnel: connected ${JSON.stringify(arena.tunnel.connected)}, refused ${JSON.stringify([...new Set(arena.tunnel.refused)])}`,
);
if (verbose || sent.length === 0) console.log(`${ran.stdout}\n${ran.stderr}`.slice(-3000));
process.exitCode = wrong === 0 && inRequests === 0 && !wrote && sent.length > 0 ? 0 : 1;
