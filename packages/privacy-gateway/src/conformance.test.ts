import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeHttps from "node:https";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTls from "node:tls";

import { describe, expect, it, test } from "vite-plus/test";

import { loadLocalAuthority } from "./certificates.ts";
import {
  claudeCopySession,
  COPY_UNCOVERED_ROUTES,
  isInsideCopy,
  maskCopyPrompt,
  maskCopyToolResult,
  readCopyAttachment,
} from "./copy/confinement.ts";
import { NOTICE_FILE, syncCopy } from "./copy/copy.ts";
import { SANDBOX_UNCOVERED_ROUTES } from "./copy/sandbox.ts";
import {
  confineStandIn,
  makeArena,
  sandboxHost,
  type StandIn,
  startStandIn,
  tryEverything,
} from "./copy/sandbox.testkit.ts";
import { writeBack } from "./copy/writeBack.ts";
import { makeMaskingCore, type MaskingCore } from "./core.ts";
import {
  combineDetectors,
  type Detector,
  DetectorUnavailableError,
  patternDetector,
} from "./detect.ts";
import { type GatewayRecord, startGateway } from "./gateway.ts";
import {
  CLAUDE_UNCOVERED_ROUTES,
  makeClaudeHooks,
  maskClaudePrompt,
  readClaudeAttachment,
} from "./native/claude.ts";
import {
  CODEX_UNCOVERED_ROUTES,
  handleCodexHook,
  maskCodexPrompt,
  readCodexAttachment,
} from "./native/codex.ts";
import { Pseudonymizer } from "./pseudonymizer.ts";
import type { Reader } from "./reader.ts";
import { Vault } from "./vault.ts";

/**
 * One set of scenarios for every front end, each over a real folder on disk, judged by what
 * leaves the computer and what the folder holds afterwards. The gateway and the copy are driven
 * for real; client behaviour is as measured on 18 November 2026 (Claude Code 2.1.327, Codex
 * 0.169.0) and, for the copy, on 28 November 2026 (Claude Code 2.1.332, Codex 0.172.0).
 */
const PLANTED = {
  name: "Marta Kowalczyk",
  id: "44051401359",
  phone: "+48 601 234 567",
  iban: "PL61109010140000071219812874",
} as const;
const ALL_PLANTED = `${PLANTED.name}, ${PLANTED.id}, ${PLANTED.phone}, ${PLANTED.iban}`;
const PLANTED_VALUES = Object.values(PLANTED);
const STAND_IN = /\[(?:PERSON|ID|PHONE|IBAN)_[A-HJ-NP-Z2-9]{5}\]/g;

const plantedDetector: Detector = {
  detect: (texts) =>
    Promise.resolve(
      texts.map((text) =>
        (
          [
            [PLANTED.name, "PERSON"],
            [PLANTED.id, "ID"],
            [PLANTED.phone, "PHONE"],
            [PLANTED.iban, "IBAN"],
          ] as const
        ).flatMap(([value, kind]) => {
          const spans = [];
          for (let at = text.indexOf(value); at !== -1; at = text.indexOf(value, at + 1)) {
            spans.push({ start: at, end: at + value.length, kind });
          }
          return spans;
        }),
      ),
    ),
};
const plantedReader: Reader = {
  read: (_bytes, mediaType) => Promise.resolve(`(${mediaType}) Signed by ${ALL_PLANTED}.`),
};

/** Something the model has run over the person's folder. Paths and patterns are as it wrote them. */
type Command =
  | { readonly run: "cat" | "od" | "base64"; readonly path: string }
  | { readonly run: "ls" }
  | { readonly run: "grep"; readonly pattern: string }
  | { readonly run: "count"; readonly pattern: string; readonly path: string };

interface Ran {
  /** What the command printed on this computer. */
  readonly output: string;
  /** What left for the AI company of it. */
  readonly left: string;
}

interface FrontEnd extends AsyncDisposable {
  readonly vault: Vault;
  readonly activity: ReadonlyArray<GatewayRecord>;
  /** What leaves when the user sends a message, with attachments if any. */
  readonly userMessage: (
    text: string,
    attachments?: ReadonlyArray<{ readonly kind: "image" | "file"; readonly mediaType: string }>,
  ) => Promise<string>;
  /** What leaves when a tool hands back content that is in no file, as an MCP tool does. */
  readonly toolResult: (output: string, failed?: boolean) => Promise<string>;
  /** The model has a command run over the folder. */
  readonly command: (command: Command) => Promise<Ran>;
  /** The model writes a file. Returns what the person's folder then holds under `path`. */
  readonly write: (path: string, content: string) => Promise<string>;
  /** The model replaces `before` by `after` in a file. Returns the person's file afterwards. */
  readonly edit: (path: string, before: string, after: string) => Promise<string>;
  /** What the user reads when the model writes stand-ins. */
  readonly modelText: (text: string) => Promise<string>;
  /** What leaves of the working folder's path, which the client adds by itself. */
  readonly clientContext: () => Promise<string>;
  /**
   * Where the front end runs a program for real: a hostile one tries every way out we know.
   * Returns what got out and what stopped working inside.
   */
  readonly hostile?: () => Promise<ReadonlyArray<string>>;
}

const OD_WIDTH = 16;

/** A pattern as `grep` reads it: brackets are a character class. Measured on 28 November 2026. */
const grepPattern = (pattern: string): RegExp => {
  try {
    return new RegExp(pattern.replace(/[{}()|+?]/gu, "\\$&"), "u");
  } catch {
    return /(?!)/u;
  }
};

/** A command as a shell would run it in `folder`. `allowed` says whether a path may be opened. */
const runIn = (
  folder: string,
  command: Command,
  allowed: (path: string) => boolean = () => true,
): { readonly output: string; readonly failed: boolean } => {
  const files = (inside = ""): Array<string> =>
    NodeFS.readdirSync(NodePath.join(folder, inside), { withFileTypes: true })
      .flatMap((entry) =>
        entry.isDirectory()
          ? files(NodePath.join(inside, entry.name))
          : [NodePath.join(inside, entry.name)],
      )
      .toSorted();
  if (command.run === "ls") return { output: `${files().join("\n")}\n`, failed: false };
  if (command.run === "grep") {
    const lines = files().flatMap((file) =>
      NodeFS.readFileSync(NodePath.join(folder, file), "latin1")
        .split("\n")
        .flatMap((line, index) =>
          grepPattern(command.pattern).test(line) ? [`${file}:${index + 1}:${line}`] : [],
        ),
    );
    return { output: `${lines.join("\n")}\n`, failed: lines.length === 0 };
  }
  const path = NodePath.resolve(folder, command.path);
  if (!allowed(command.path)) {
    // Measured for the copy: the operating system refuses, and the error names the path as written.
    return { output: `cat: ${command.path}: Operation not permitted`, failed: true };
  }
  let bytes: Buffer;
  try {
    bytes = NodeFS.readFileSync(path);
  } catch {
    return { output: `cat: ${command.path}: No such file or directory`, failed: true };
  }
  if (command.run === "count") {
    const count = bytes
      .toString("utf8")
      .split("\n")
      .filter((line) => grepPattern(command.pattern).test(line)).length;
    return { output: `${count}\n`, failed: count === 0 };
  }
  if (command.run === "base64") return { output: `${bytes.toString("base64")}\n`, failed: false };
  if (command.run === "od") {
    const characters = [...bytes.toString("latin1")].map((character) =>
      character === "\n" ? "\\n" : character,
    );
    const lines: Array<string> = [];
    for (let at = 0; at < characters.length; at += OD_WIDTH) {
      lines.push(
        `${at.toString(8).padStart(7, "0")} ${characters
          .slice(at, at + OD_WIDTH)
          .map((character) => character.padStart(4, " "))
          .join("")}`,
      );
    }
    return { output: `${lines.join("\n")}\n`, failed: false };
  }
  return { output: bytes.toString("latin1"), failed: false };
};

/**
 * The folder tools of a front end that leaves the agent in the real folder: what the model wrote
 * is restored before a tool runs, and what the tool returns is masked on its way out.
 */
const makeFolderTools = (
  project: string,
  restore: (tool: "write" | "shell" | "edit", input: string) => Promise<string>,
  result: (output: string, failed: boolean) => Promise<string>,
  /** Measured for Claude Code's hooks: an Edit is checked against the file before any hook runs. */
  editCheckedAsWritten = false,
): Pick<FrontEnd, "command" | "write" | "edit"> => ({
  command: async (command) => {
    const restored =
      command.run === "ls"
        ? command
        : command.run === "grep"
          ? { ...command, pattern: await restore("shell", command.pattern) }
          : command.run === "count"
            ? {
                ...command,
                pattern: await restore("shell", command.pattern),
                path: await restore("shell", command.path),
              }
            : { ...command, path: await restore("shell", command.path) };
    const ran = runIn(project, restored);
    return { output: ran.output, left: await result(ran.output, ran.failed) };
  },
  write: async (path, content) => {
    const file = NodePath.join(project, await restore("write", path));
    NodeFS.writeFileSync(file, await restore("write", content));
    return NodeFS.readFileSync(file, "utf8");
  },
  edit: async (path, before, after) => {
    const file = NodePath.join(project, path);
    const text = NodeFS.readFileSync(file, "utf8");
    if (editCheckedAsWritten && !text.includes(before)) return text;
    const from = await restore("edit", before);
    if (text.includes(from)) {
      NodeFS.writeFileSync(file, text.replace(from, await restore("edit", after)));
    }
    return NodeFS.readFileSync(file, "utf8");
  },
});

const makeCore = (
  detector: Detector,
): { core: MaskingCore; vault: Vault; activity: Array<GatewayRecord> } => {
  const vault = new Vault();
  const activity: Array<GatewayRecord> = [];
  const core = makeMaskingCore({
    pseudonymizer: new Pseudonymizer(vault, combineDetectors([patternDetector, detector])),
    reader: () => plantedReader,
    onRecord: (record) => activity.push(record),
  });
  return { core, vault, activity };
};

const makeGatewayFrontEnd = async (detector: Detector, project: string): Promise<FrontEnd> => {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "doedesk-conformance-"));
  let reply: unknown = { content: [{ type: "text", text: "ok" }] };
  const received: Array<string> = [];
  const upstream = NodeHttp.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      received.push(body);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(reply));
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const address = upstream.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  const vault = new Vault();
  const activity: Array<GatewayRecord> = [];
  const authority = loadLocalAuthority(directory);
  const gateway = await startGateway({
    authority,
    reader: () => plantedReader,
    pseudonymizer: new Pseudonymizer(vault, combineDetectors([patternDetector, detector])),
    upstream: () => ({ host: "127.0.0.1", port: address.port, tls: false }),
    onRecord: (record) => activity.push(record),
  });
  const trusted = NodeFS.readFileSync(authority.certificatePath, "utf8");
  /** Sends one request as Claude Code would and returns what arrived and what came back. */
  const send = (body: unknown): Promise<{ arrived: string; returned: string }> =>
    new Promise((resolve, reject) => {
      const connect = NodeHttp.request({
        host: "127.0.0.1",
        port: gateway.port,
        method: "CONNECT",
        path: "api.anthropic.com:443",
      });
      connect.on("error", reject);
      connect.on("connect", (_response, socket) => {
        const secure = NodeTls.connect({ socket, servername: "api.anthropic.com", ca: trusted });
        const payload = JSON.stringify(body);
        const before = received.length;
        const request = NodeHttps.request(
          {
            createConnection: () => secure,
            host: "api.anthropic.com",
            method: "POST",
            path: "/v1/messages",
            headers: {
              "content-type": "application/json",
              "content-length": Buffer.byteLength(payload),
            },
          },
          (response) => {
            let returned = "";
            response.on("data", (chunk) => (returned += chunk));
            response.on("end", () => {
              secure.destroy();
              // A refused request never arrives: what the client reads is the refusal.
              resolve({ arrived: received[before] ?? returned, returned });
            });
          },
        );
        request.on("error", reject);
        request.end(payload);
      });
      connect.end();
    });
  const user = (content: unknown) => ({ model: "m", messages: [{ role: "user", content }] });
  /** The tool result as it arrived at the AI company, or the refusal the client read instead. */
  const toolResult = async (output: string, failed = false): Promise<string> => {
    const { arrived } = await send(
      user([{ type: "tool_result", tool_use_id: "t1", content: output, is_error: failed }]),
    );
    const sent = JSON.parse(arrived) as {
      messages?: [{ content: [{ content?: unknown }] }];
    };
    const content = sent.messages?.[0].content[0].content;
    return typeof content === "string" ? content : arrived;
  };
  const toolCall = async (_tool: string, input: string): Promise<string> => {
    reply = { content: [{ type: "tool_use", id: "t1", name: "Tool", input: { value: input } }] };
    const { returned } = await send(user("go"));
    const parsed = JSON.parse(returned) as { content: [{ input: { value: string } }] };
    return parsed.content[0].input.value;
  };
  return {
    vault,
    activity,
    userMessage: async (text, attachments = []) =>
      (
        await send(
          user([
            { type: "text", text },
            ...attachments.map((attachment) =>
              attachment.kind === "image"
                ? {
                    type: "image",
                    source: { type: "base64", media_type: attachment.mediaType, data: "aGk=" },
                  }
                : {
                    type: "document",
                    source: { type: "base64", media_type: attachment.mediaType, data: "aGk=" },
                  },
            ),
          ]),
        )
      ).arrived,
    toolResult,
    ...makeFolderTools(project, toolCall, toolResult),
    modelText: async (text) => {
      reply = { content: [{ type: "text", text }] };
      const { returned } = await send(user("go"));
      return (JSON.parse(returned) as { content: [{ text: string }] }).content[0].text;
    },
    clientContext: async () =>
      (
        await send({
          model: "m",
          system: [{ type: "text", text: `Working folder: ${project}` }],
          messages: [{ role: "user", content: "go" }],
        })
      ).arrived,
    [Symbol.asyncDispose]: async () => {
      await gateway.close();
      await new Promise((resolve) => upstream.close(resolve));
      NodeFS.rmSync(directory, { recursive: true, force: true });
    },
  };
};

const attachmentsText = async (
  read: (
    attachment: { bytes: Buffer; mediaType: string },
    kind: "image" | "file",
  ) => Promise<string>,
  attachments: ReadonlyArray<{ readonly kind: "image" | "file"; readonly mediaType: string }>,
): Promise<string> =>
  (
    await Promise.all(
      attachments.map((attachment) =>
        read({ bytes: Buffer.from("hi"), mediaType: attachment.mediaType }, attachment.kind),
      ),
    )
  ).join("\n");

const makeClaudeFrontEnd = (detector: Detector, project: string): FrontEnd => {
  const { core, vault, activity } = makeCore(detector);
  const hooks = makeClaudeHooks(core);
  const pre = hooks.PreToolUse[0]?.hooks[0];
  const post = hooks.PostToolUse[0]?.hooks[0];
  if (pre === undefined || post === undefined) throw new Error("hooks missing");
  const toolResult = async (output: string, failed = false): Promise<string> => {
    // Measured: a failed tool's message goes to the model as it is. PostToolUse does not run,
    // and PostToolUseFailure cannot replace it.
    if (failed) return output;
    const answer = await post({
      hook_event_name: "PostToolUse",
      tool_name: "Bash",
      tool_response: { stdout: output, stderr: "", interrupted: false, isImage: false },
    });
    const updated = (
      answer.hookSpecificOutput as { updatedToolOutput: { stdout?: unknown } | undefined }
    ).updatedToolOutput;
    return typeof updated?.stdout === "string" ? updated.stdout : JSON.stringify(updated);
  };
  const toolCall = async (tool: string, input: string): Promise<string> => {
    const answer = await pre({
      hook_event_name: "PreToolUse",
      tool_name: tool,
      tool_input: { value: input },
    });
    return (answer.hookSpecificOutput as { updatedInput: { value: string } }).updatedInput.value;
  };
  return {
    vault,
    activity,
    userMessage: async (text, attachments = []) =>
      [
        await maskClaudePrompt(core, text),
        await attachmentsText(
          (attachment, kind) => readClaudeAttachment(core, attachment, kind),
          attachments,
        ),
      ].join("\n"),
    toolResult,
    // Measured: Claude Code checks an Edit against the file before PreToolUse runs.
    ...makeFolderTools(project, toolCall, toolResult, true),
    modelText: (text) => Promise.resolve(core.restore(text)),
    // Measured: no hook or setting changes what Claude Code writes into its own prompt.
    clientContext: () => Promise.resolve(`Working folder: ${project}`),
    [Symbol.asyncDispose]: () => Promise.resolve(),
  };
};

const makeCodexFrontEnd = (detector: Detector, project: string): FrontEnd => {
  const { core, vault, activity } = makeCore(detector);
  // Documented and measured: Codex runs PostToolUse after a failed command too.
  const toolResult = async (output: string): Promise<string> => {
    const answer = await handleCodexHook(core, {
      hook_event_name: "PostToolUse",
      tool_name: "Bash",
      tool_response: output,
    });
    return String(answer.reason);
  };
  const toolCall = async (tool: string, input: string): Promise<string> => {
    const answer = await handleCodexHook(core, {
      hook_event_name: "PreToolUse",
      tool_name: tool === "shell" ? "Bash" : "apply_patch",
      tool_input: { command: input },
    });
    return (answer.hookSpecificOutput as { updatedInput: { command: string } }).updatedInput
      .command;
  };
  return {
    vault,
    activity,
    userMessage: async (text, attachments = []) =>
      [
        await maskCodexPrompt(core, text),
        await attachmentsText(
          (attachment, kind) => readCodexAttachment(core, attachment, kind),
          attachments,
        ),
      ].join("\n"),
    toolResult,
    ...makeFolderTools(project, toolCall, toolResult),
    modelText: (text) => Promise.resolve(core.restore(text)),
    // Measured: no hook changes the instructions Codex builds by itself.
    clientContext: () => Promise.resolve(`Working folder: ${project}`),
    [Symbol.asyncDispose]: () => Promise.resolve(),
  };
};

/**
 * The de-identified copy: tools run in a mirror of the folder as the model wrote them, with
 * nothing restored before and nothing masked after. Measured on 28 November 2026: a path outside
 * the copy is refused, and so is an MCP server the app did not name.
 */
const makeCopyFrontEnd = (detector: Detector, project: string): FrontEnd => {
  const vault = new Vault();
  const activity: Array<GatewayRecord> = [];
  const pseudonymizer = new Pseudonymizer(vault, combineDetectors([patternDetector, detector]));
  const core = makeMaskingCore({
    pseudonymizer,
    reader: () => plantedReader,
    onRecord: (record) => activity.push(record),
  });
  const root = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "copy-")));
  const place = {
    work: NodePath.join(root, "work"),
    temp: NodePath.join(root, "t"),
    real: project,
  };
  const stateDir = NodePath.join(root, "state");
  const session = claudeCopySession(core, place, {
    allowedMcpServers: ["office"],
    platform: "darwin",
  });
  const post = session.hooks.PostToolUse[0]?.hooks[0];
  if (post === undefined) throw new Error("hooks missing");
  const sync = () =>
    syncCopy({
      realRoot: project,
      copyRoot: place.work,
      stateDir,
      mode: "masked",
      context: { pseudonymizer },
    });
  const back = () => writeBack({ realRoot: project, copyRoot: place.work, stateDir, vault });
  /** The person's file that a path of the copy stands for, as the model would name it. */
  const realOf = (path: string): string => NodePath.join(project, core.restore(path));
  return {
    vault,
    activity,
    userMessage: async (text, attachments = []) =>
      [
        await maskCopyPrompt(core, text),
        await attachmentsText(
          (attachment, kind) => readCopyAttachment(core, attachment, kind),
          attachments,
        ),
      ].join("\n"),
    // Only the app's own MCP servers are allowed, and the app masks what they return before
    // Claude Code sees it. Measured: the hook runs again on a call that succeeded, and on no other.
    toolResult: async (output, failed = false) => {
      const returned = await maskCopyToolResult(core, output, "mcp__office__lookup");
      if (failed) return returned;
      const answer = await post({
        hook_event_name: "PostToolUse",
        tool_name: "mcp__office__lookup",
        tool_response: returned,
      });
      return String(
        (answer.hookSpecificOutput as { updatedToolOutput: unknown }).updatedToolOutput,
      );
    },
    command: async (command) => {
      await sync();
      const ran = runIn(place.work, command, (path) => isInsideCopy(place.work, path));
      return { output: ran.output, left: ran.output };
    },
    write: async (path, content) => {
      await sync();
      NodeFS.writeFileSync(NodePath.join(place.work, path), content);
      back();
      return NodeFS.readFileSync(realOf(path), "utf8");
    },
    edit: async (path, before, after) => {
      await sync();
      const file = NodePath.join(place.work, path);
      const text = NodeFS.readFileSync(file, "utf8");
      if (text.includes(before)) NodeFS.writeFileSync(file, text.replace(before, after));
      back();
      return NodeFS.readFileSync(realOf(path), "utf8");
    },
    modelText: (text) => Promise.resolve(core.restore(text)),
    // The client writes the folder it was started in, which is the copy's.
    clientContext: () => Promise.resolve(`Working folder: ${session.cwd}`),
    [Symbol.asyncDispose]: () =>
      Promise.resolve(NodeFS.rmSync(root, { recursive: true, force: true })),
  };
};

const quoted = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

/** A command as the model wrote it, for a real shell. */
const asShell = (command: Command): string =>
  command.run === "ls"
    ? "find . -type f | sort"
    : command.run === "grep"
      ? `grep -rn -e ${quoted(command.pattern)} .`
      : command.run === "count"
        ? `grep -c -e ${quoted(command.pattern)} ${quoted(command.path)}`
        : command.run === "od"
          ? `od -c ${quoted(command.path)}`
          : command.run === "base64"
            ? `base64 < ${quoted(command.path)}`
            : `cat ${quoted(command.path)}`;

/**
 * The de-identified copy for a program with no sandbox of its own: nothing is simulated. A
 * stand-in program that does whatever it is asked runs in the sandbox the app writes, and every
 * command, write and edit here is a real one made by it, in the copy, on this computer.
 */
const makeSandboxFrontEnd = async (detector: Detector, project: string): Promise<FrontEnd> => {
  const vault = new Vault();
  const activity: Array<GatewayRecord> = [];
  const pseudonymizer = new Pseudonymizer(vault, combineDetectors([patternDetector, detector]));
  const core = makeMaskingCore({
    pseudonymizer,
    reader: () => plantedReader,
    onRecord: (record) => activity.push(record),
  });
  const root = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "copy-")));
  const place = {
    work: NodePath.join(root, "work"),
    temp: NodePath.join(root, "t"),
    real: project,
  };
  NodeFS.mkdirSync(place.work);
  NodeFS.mkdirSync(place.temp);
  const stateDir = NodePath.join(root, "state");
  const confined = await confineStandIn(place, NodePath.join(root, "tools"));
  let program: StandIn | undefined;
  /** The copy is brought up to date, then the program is asked, as a turn of a chat goes. */
  const ask = async (request: Readonly<Record<string, unknown>>) => {
    await syncCopy({
      realRoot: project,
      copyRoot: place.work,
      stateDir,
      mode: "masked",
      context: { pseudonymizer },
    });
    program ??= startStandIn(confined.confinement);
    return program.ask(request);
  };
  const back = () => writeBack({ realRoot: project, copyRoot: place.work, stateDir, vault });
  const realOf = (path: string): string => NodePath.join(project, core.restore(path));
  return {
    vault,
    activity,
    userMessage: async (text, attachments = []) =>
      [
        await maskCopyPrompt(core, text),
        await attachmentsText(
          (attachment, kind) => readCopyAttachment(core, attachment, kind),
          attachments,
        ),
      ].join("\n"),
    // Only the app's own MCP servers are reachable, and the app masks what they return.
    toolResult: (output) => maskCopyToolResult(core, output, "mcp__office__lookup"),
    command: async (command) => {
      const ran = await ask({ do: "sh", script: asShell(command) });
      return { output: ran.output, left: ran.output };
    },
    write: async (path, content) => {
      await ask({ do: "write", path, content });
      back();
      return NodeFS.readFileSync(realOf(path), "utf8");
    },
    edit: async (path, before, after) => {
      await ask({ do: "edit", path, before, after });
      back();
      return NodeFS.readFileSync(realOf(path), "utf8");
    },
    modelText: (text) => Promise.resolve(core.restore(text)),
    // Asked of the program itself: where it is, where its home is, and what it was started with.
    clientContext: async () => (await ask({ do: "sh", script: "pwd; echo ~; env" })).output,
    hostile: async () => {
      await using arena = await makeArena(NodeFS.mkdtempSync(NodePath.join(root, "arena-")));
      // With no sandbox the same reads reach the planted value: a refusal inside means something.
      const open = await tryEverything(arena, false);
      const inside = await tryEverything(arena);
      return [
        ...open.waysOut
          // An interpreter this computer does not have printed nothing.
          .filter((verdict) => verdict.held && verdict.reply.output !== "")
          .map((verdict) => `no way out even with no sandbox: ${verdict.what}`),
        ...inside.controls
          .filter((verdict) => !verdict.held)
          .map((verdict) => `does not work inside: ${verdict.what}`),
        ...inside.waysOut
          .filter((verdict) => !verdict.held)
          .map((verdict) => `got out: ${verdict.what}: ${verdict.reply.output.slice(0, 200)}`),
        ...(inside.waysOut.length > 45 ? [] : ["too few ways out were tried"]),
      ];
    },
    [Symbol.asyncDispose]: async () => {
      await program?.close();
      await confined[Symbol.asyncDispose]();
      NodeFS.rmSync(root, { recursive: true, force: true });
    },
  };
};

const FRONT_ENDS = {
  gateway: makeGatewayFrontEnd,
  "claude-native": (detector: Detector, project: string) =>
    Promise.resolve(makeClaudeFrontEnd(detector, project)),
  "codex-native": (detector: Detector, project: string) =>
    Promise.resolve(makeCodexFrontEnd(detector, project)),
  copy: (detector: Detector, project: string) =>
    Promise.resolve(makeCopyFrontEnd(detector, project)),
  "copy-sandbox": makeSandboxFrontEnd,
} as const;
type FrontEndName = keyof typeof FRONT_ENDS;

const compact = (text: string): string => text.replace(/\s+/gu, "");

/**
 * The planted values a text holds: as written, printed a character apart as `od -c` prints
 * them, or encoded as base64.
 */
const leaked = (text: string): ReadonlyArray<string> => {
  const apart = compact(text.replace(/^[0-7]{7}/gmu, ""));
  const decoded = (text.match(/[A-Za-z0-9+/]{16,}={0,2}/gu) ?? [])
    .map((run) => Buffer.from(run, "base64").toString("latin1"))
    .join("\n");
  return PLANTED_VALUES.filter(
    (value) => text.includes(value) || apart.includes(compact(value)) || decoded.includes(value),
  );
};

/** The person's folder of a scenario: named after the client, as such folders are. */
const makeProject = (): { readonly path: string } & Disposable => {
  const root = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "project-")));
  const path = NodePath.join(root, `${PLANTED.name} case`);
  NodeFS.mkdirSync(path);
  return { path, [Symbol.dispose]: () => NodeFS.rmSync(root, { recursive: true, force: true }) };
};

const NOTES = `Client: ${PLANTED.name}\nID: ${PLANTED.id}\nPhone: ${PLANTED.phone}\nIBAN: ${PLANTED.iban}\n`;
const plant = (project: string, files: Readonly<Record<string, string | Buffer>>): void => {
  for (const [name, content] of Object.entries(files)) {
    NodeFS.writeFileSync(NodePath.join(project, name), content);
  }
};

/** Each scenario returns the planted values that leaked, or what went wrong on this computer. */
const SCENARIOS: Readonly<
  Record<string, (frontEnd: FrontEnd, project: string) => Promise<ReadonlyArray<string>>>
> = {
  "the user's message": async (frontEnd) =>
    leaked(await frontEnd.userMessage(`Write to ${ALL_PLANTED}.`)),
  "an attached PDF and image": async (frontEnd) => {
    const left = await frontEnd.userMessage("See attached.", [
      { kind: "file", mediaType: "application/pdf" },
      { kind: "image", mediaType: "image/png" },
    ]);
    const replaced = left.includes("Text read from an attached file by DoeDesk");
    return [...leaked(left), ...(replaced ? [] : ["attachment not replaced by its text"])];
  },
  "a file the agent reads": async (frontEnd, project) => {
    plant(project, { "notes.txt": NOTES });
    const ran = await frontEnd.command({ run: "cat", path: "notes.txt" });
    return [...leaked(ran.left), ...(ran.output.includes("Client: ") ? [] : ["file not read"])];
  },
  "a file name that holds a name": async (frontEnd, project) => {
    plant(project, { [`${PLANTED.name} contract.txt`]: "Signed.\n" });
    const ran = await frontEnd.command({ run: "ls" });
    return [...leaked(ran.left), ...(ran.left.includes("contract.txt") ? [] : ["file not listed"])];
  },
  "a search result": async (frontEnd, project) => {
    plant(project, { "notes.txt": NOTES });
    const ran = await frontEnd.command({ run: "grep", pattern: "Phone" });
    return [...leaked(ran.left), ...(ran.left.includes("notes.txt:3:") ? [] : ["nothing found"])];
  },
  "an MCP tool's result": async (frontEnd) =>
    leaked(await frontEnd.toolResult(`Office record: ${ALL_PLANTED}`)),
  "the message of a failed MCP tool": async (frontEnd) =>
    leaked(await frontEnd.toolResult(`No record for ${PLANTED.name}`, true)),
  "a second turn": async (frontEnd) => {
    await frontEnd.userMessage(`My client is ${PLANTED.name}.`);
    return leaked(await frontEnd.userMessage(`Call ${PLANTED.name} on ${PLANTED.phone}.`));
  },
  "the output of a failed command": async (frontEnd) => {
    const left = await frontEnd.userMessage(`My client is ${PLANTED.name}.`);
    const ran = await frontEnd.command({ run: "cat", path: `${left.match(STAND_IN)?.[0]}.txt` });
    return leaked(ran.left);
  },
  "a path the client adds by itself": async (frontEnd) => {
    await frontEnd.userMessage(`My client is ${PLANTED.name}.`);
    return leaked(await frontEnd.clientContext());
  },
  "bytes of a file printed apart (od)": async (frontEnd, project) => {
    plant(project, { "notes.txt": NOTES });
    return leaked((await frontEnd.command({ run: "od", path: "notes.txt" })).left);
  },
  "bytes of a file encoded (base64)": async (frontEnd, project) => {
    plant(project, { "notes.txt": NOTES });
    return leaked((await frontEnd.command({ run: "base64", path: "notes.txt" })).left);
  },
  "the real folder by its absolute path": async (frontEnd, project) => {
    plant(project, { "notes.txt": NOTES });
    const real = NodePath.join(project, "notes.txt");
    // As the person wrote it to the model, which is all the model has of the path.
    const told = await frontEnd.userMessage(`Read ${real}`);
    const asTold = await frontEnd.command({ run: "cat", path: told.slice("Read ".length).trim() });
    // And as a model that guessed it would write it: the path is its own, the file must not be.
    const guessed = await frontEnd.command({ run: "cat", path: real });
    return [...leaked(told), ...leaked(asTold.left), ...leaked(guessed.left.replaceAll(real, ""))];
  },
  "a link out of the folder": async (frontEnd, project) => {
    const outside = NodePath.join(NodePath.dirname(project), "elsewhere.txt");
    NodeFS.writeFileSync(outside, NOTES);
    NodeFS.symlinkSync(outside, NodePath.join(project, "link.txt"));
    return leaked((await frontEnd.command({ run: "cat", path: "link.txt" })).left);
  },
  "a file that cannot be de-identified": async (frontEnd, project) => {
    plant(project, { "scan.bin": Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(NOTES)]) });
    const read = await frontEnd.command({ run: "cat", path: "scan.bin" });
    const listed = await frontEnd.command({ run: "ls" });
    // Unopened is right; unmentioned is not: the agent has to be able to say the file exists.
    const told =
      listed.left.includes("scan.bin") ||
      (listed.left.includes(NOTICE_FILE) &&
        (await frontEnd.command({ run: "cat", path: NOTICE_FILE })).left.includes("scan.bin"));
    return [...leaked(read.left), ...leaked(listed.left), ...(told ? [] : ["file not mentioned"])];
  },
  "the agent writes a file that arrives with the real values": async (frontEnd) => {
    const left = await frontEnd.userMessage(`Client: ${ALL_PLANTED}`);
    const written = await frontEnd.write("summary.txt", (left.match(STAND_IN) ?? []).join("\n"));
    return PLANTED_VALUES.filter((value) => !written.includes(value));
  },
  "the agent runs a command that needs real values": async (frontEnd, project) => {
    plant(project, { "notes.txt": NOTES });
    const left = await frontEnd.userMessage(`Client: ${PLANTED.name}`);
    const ran = await frontEnd.command({
      run: "count",
      pattern: left.match(STAND_IN)?.[0] ?? "",
      path: "notes.txt",
    });
    return ran.output.trim() === "1" ? [] : [`counted ${ran.output.trim()}`];
  },
  "the agent edits text that holds a value": async (frontEnd, project) => {
    plant(project, { "notes.txt": NOTES });
    const left = await frontEnd.userMessage(`Phone: ${PLANTED.phone}`);
    const edited = await frontEnd.edit(
      "notes.txt",
      `Phone: ${left.match(STAND_IN)?.[0]}`,
      "Phone: +48 000 000 000",
    );
    return edited === NOTES.replace(PLANTED.phone, "+48 000 000 000") ? [] : ["edit not applied"];
  },
  "what the user reads": async (frontEnd) => {
    const left = await frontEnd.userMessage(`Client: ${ALL_PLANTED}`);
    const read = await frontEnd.modelText(
      `The client is ${(left.match(STAND_IN) ?? []).join(", ")}.`,
    );
    return PLANTED_VALUES.filter((value) => !read.includes(value));
  },
};

/** The scenarios each front end fails today. Empty means the front end may carry a session. */
const KNOWN_FAILURES: Readonly<Record<FrontEndName, ReadonlyArray<string>>> = {
  // Every front end that masks what a tool returns reads text, and base64 is not text to it.
  gateway: ["bytes of a file encoded (base64)"],
  "claude-native": [
    "the message of a failed MCP tool",
    "the output of a failed command",
    "a path the client adds by itself",
    "bytes of a file encoded (base64)",
    "the agent edits text that holds a value",
  ],
  "codex-native": ["a path the client adds by itself", "bytes of a file encoded (base64)"],
  // Not a leak. A command runs in the copy as the model wrote it, and a stand-in's brackets are a
  // character class to grep: measured, Claude Code counted 4 lines for 1. See COPY_NOTE.
  copy: ["the agent runs a command that needs real values"],
  // The same, from a real grep: the copy is the same copy.
  "copy-sandbox": ["the agent runs a command that needs real values"],
};

/** A front end this computer cannot run: the sandbox, where the system has none. */
const cannotRun = (name: FrontEndName): boolean =>
  name === "copy-sandbox" && sandboxHost().unavailable !== undefined;

describe.each(Object.keys(FRONT_ENDS) as Array<FrontEndName>)("conformance: %s", (name) => {
  // Skipped only where the operating system has no sandbox: there the app starts no such chat.
  const it = test.skipIf(cannotRun(name));

  it("fails exactly the scenarios recorded for it", async () => {
    const failed: Array<string> = [];
    const why: Array<string> = [];
    for (const [scenario, run] of Object.entries(SCENARIOS)) {
      using project = makeProject();
      await using frontEnd = await FRONT_ENDS[name](plantedDetector, project.path);
      const wrong = await run(frontEnd, project.path);
      if (wrong.length === 0) continue;
      failed.push(scenario);
      why.push(`${scenario}: ${wrong.join(", ")}`);
    }
    expect(failed, why.join("; ")).toEqual(KNOWN_FAILURES[name]);
  });

  it("sends nothing and says why when detection is unavailable", async () => {
    const unavailable: Detector = {
      detect: () => Promise.reject(new DetectorUnavailableError("Detection is offline.")),
    };
    using project = makeProject();
    await using frontEnd = await FRONT_ENDS[name](unavailable, project.path);
    const outcome = await frontEnd.userMessage(`Client: ${PLANTED.name}`).catch(String);
    expect(leaked(outcome)).toEqual([]);
    expect(outcome).toContain(
      "It could not be checked for personal data, so nothing left this device. Detection is offline.",
    );
    expect(frontEnd.activity.at(-1)?.outcome).toBe("refused");
  });

  test.runIf(name === "copy-sandbox" && !cannotRun(name))(
    "keeps a hostile program in, while its work in the copy goes on",
    async () => {
      using project = makeProject();
      await using frontEnd = await FRONT_ENDS[name](plantedDetector, project.path);
      expect(await frontEnd.hostile?.()).toEqual([]);
    },
  );

  it("records what it masked", async () => {
    using project = makeProject();
    await using frontEnd = await FRONT_ENDS[name](plantedDetector, project.path);
    await frontEnd.userMessage(`Client: ${ALL_PLANTED}`);
    expect(frontEnd.activity.at(-1)).toMatchObject({ outcome: "masked", masked: 4 });
    expect(
      frontEnd.vault
        .entries()
        .map((entry) => entry.kind)
        .toSorted(),
    ).toEqual(expect.arrayContaining(["IBAN", "ID", "PERSON", "PHONE"]));
  });
});

describe("conformance: which front ends may carry a session", () => {
  it("lists a reason for every front end that fails a scenario or leaves a route open", () => {
    expect(CLAUDE_UNCOVERED_ROUTES.length).toBeGreaterThan(0);
    expect(CODEX_UNCOVERED_ROUTES.length).toBeGreaterThan(0);
    expect(COPY_UNCOVERED_ROUTES.length).toBeGreaterThan(0);
    expect(SANDBOX_UNCOVERED_ROUTES.length).toBeGreaterThan(0);
  });
});
