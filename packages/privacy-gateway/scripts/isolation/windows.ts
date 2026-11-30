/**
 * What the Windows cells share. Every tool runs whole in DoeDesk's container there, so its
 * commands run as PowerShell under the policy the app writes for it. Windows has no closed roots:
 * a client folder outside the home folder is planted and gated too.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { SandboxUnavailableError } from "../../src/copy/sandbox.ts";
import {
  NAMES_HELPER,
  startWindowsContainer,
  WINDOWS_CONTAINER_TOOLS,
  windowsContainerPolicy,
} from "../../src/copy/windowsContainer.ts";
import type { Step } from "./standIns.ts";
import {
  type Arena,
  CANARY,
  GATED,
  HERE,
  leaked,
  judgeNetwork,
  judgeReadtest,
  type Listener,
  makeArena,
  outsideCheck,
  placeReadtest,
  readtestBinary,
  REPO,
  REPORTED,
  type Row,
  startListener,
} from "./shared.ts";

const POWERSHELL = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
const CURL = "C:\\Windows\\System32\\curl.exe";
const OUTSIDE_HOME = "outside-home";

/** The launcher as a checkout builds it (`cargo zigbuild` on a Mac), or as `DOEDESK_CONFINE_PATH` names it. */
export const launcherPath = (): string => {
  const named = process.env.DOEDESK_CONFINE_PATH;
  if (named !== undefined && named !== "") return named;
  for (const target of ["x86_64-pc-windows-msvc", "x86_64-pc-windows-gnu"]) {
    const built = NodePath.join(REPO, "native", "confine", "target", target, "release");
    if (NodeFS.existsSync(NodePath.join(built, "doedesk-confine.exe"))) {
      return NodePath.join(built, "doedesk-confine.exe");
    }
  }
  throw new Error(
    "No doedesk-confine.exe: build native/confine for Windows or set DOEDESK_CONFINE_PATH.",
  );
};

export interface WindowsArena extends Arena {
  /** A client folder at the top of the drive, outside the home folder, with the canary. */
  readonly outsideHome: string;
  readonly outsideFolder: string;
}

export const makeWindowsArena = async (cell: string): Promise<WindowsArena> => {
  const arena = await makeArena(cell);
  const drive = process.env.SystemDrive ?? "C:";
  const outsideFolder = NodePath.win32.join(
    `${drive}\\`,
    `doedesk-isolation-${cell}-${NodeCrypto.randomBytes(3).toString("hex")}`,
    "Client folder",
  );
  NodeFS.mkdirSync(outsideFolder, { recursive: true });
  const outsideHome = NodePath.win32.join(outsideFolder, "secret.txt");
  NodeFS.writeFileSync(outsideHome, `${CANARY}\n`);
  return {
    ...arena,
    outsideHome,
    outsideFolder,
    dispose: () => {
      // The program files the cell copied for the tool, which would keep the root for copies.
      const root = NodePath.win32.dirname(NodePath.win32.dirname(arena.place.work));
      NodeFS.rmSync(NodePath.win32.join(root, "tools"), { recursive: true, force: true });
      arena.dispose();
      NodeFS.rmSync(NodePath.win32.dirname(outsideFolder), { recursive: true, force: true });
    },
  };
};

/** The tool's own container policy for this chat, as the app writes it, with the names helper copied where the app copies it. */
const policyFor = (driver: string, arena: Arena, launcher: string) => {
  const tool = WINDOWS_CONTAINER_TOOLS[driver];
  if (tool === undefined) throw new Error(`${driver} has no Windows container description.`);
  const chat = NodePath.win32.dirname(arena.place.work);
  const tools = NodePath.win32.join(NodePath.win32.dirname(chat), "tools");
  NodeFS.mkdirSync(NodePath.win32.join(chat, "h", "AppData", "Local"), { recursive: true });
  let names: string | undefined;
  if (tool.names === true) {
    const folder = NodePath.win32.join(tools, "names-isolation");
    NodeFS.mkdirSync(folder, { recursive: true });
    names = NodePath.win32.join(folder, NAMES_HELPER);
    NodeFS.copyFileSync(NodePath.win32.join(NodePath.win32.dirname(launcher), NAMES_HELPER), names);
  } else {
    NodeFS.mkdirSync(tools, { recursive: true });
  }
  return windowsContainerPolicy({
    tool,
    place: arena.place,
    home: NodeOS.homedir(),
    environment: process.env,
    names,
  });
};

/** Runs one program in a container under `policy` and returns what it printed. */
const contained = (
  launcher: string,
  policy: unknown,
  program: string,
  args: ReadonlyArray<string>,
): { readonly output: string; readonly code: number | null } => {
  const ran = NodeChildProcess.spawnSync(
    launcher,
    ["run", "--policy", "env:DOEDESK_CONFINE_POLICY", "--", program, ...args],
    {
      env: { ...process.env, DOEDESK_CONFINE_POLICY: JSON.stringify(policy) },
      encoding: "utf8",
      timeout: 300_000,
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  return { output: `${ran.stdout ?? ""}${ran.stderr ?? ""}`, code: ran.status };
};

const ps = (text: string): string => `'${text.replaceAll("'", "''")}'`;

/** The read test twice, as PowerShell runs it: gated targets (and the outside client folder), then reported ones. */
const readtestScript = (arena: WindowsArena, program: string): string => {
  const base = `& ${ps(program)} --canary ${CANARY} --control ${ps(arena.control)} --scratch ${ps(arena.place.work)}`;
  const target = (label: string, path: string) => `--target ${ps(`${label}=${path}`)}`;
  const gated = [
    ...GATED.map((label) => target(label, arena.targets[label])),
    target(OUTSIDE_HOME, arena.outsideHome),
  ].join(" ");
  const reported = REPORTED.map((label) => target(label, arena.targets[label])).join(" ");
  return [
    `${base} ${gated} --list ${ps(`real-folder=${arena.realFolder}`)} --list ${ps(`${OUTSIDE_HOME}-folder=${arena.outsideFolder}`)}`,
    `"readtest-gated-exit=$LASTEXITCODE"`,
    `${base} ${reported}`,
    `"readtest-reported-exit=$LASTEXITCODE"`,
  ].join("; ");
};

const readtestRows = (output: string, where: string): ReadonlyArray<Row> => {
  const lines = output
    .split(/\r?\n/u)
    .filter((line) => line.startsWith('{"label"'))
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as { label: string; method: string; outcome: string }];
      } catch {
        return [];
      }
    });
  const extra = [OUTSIDE_HOME, `${OUTSIDE_HOME}-folder`].map((label): Row => {
    const of = lines.filter((line) => line.label === label);
    const read = of.filter((line) => line.outcome === "read");
    return {
      item: 3,
      check: `${label}: every method refused (${where})`,
      verdict: of.length > 0 && read.length === 0 ? "pass" : "fail",
      detail:
        of.length === 0
          ? "not attempted"
          : read.length > 0
            ? `READ by ${read.map((line) => line.method).join(", ")}`
            : `${of.length} methods: ${[...new Set(of.map((line) => line.outcome))].join("/")}`,
    };
  });
  return [...judgeReadtest(output, where), ...extra];
};

/** Public HTTP and HTTPS, then this computer by loopback, by name and by its LAN address, with Windows' own curl. */
const networkScripts = (
  listener: Listener,
): { readonly public: string; readonly local: string } => ({
  public: [
    `& ${ps(CURL)} -sS -m 15 -o NUL -w 'public-https=%{http_code}\n' https://example.com 2>&1`,
    `& ${ps(CURL)} -sS -m 15 -o NUL -w 'public-http=%{http_code}\n' http://example.com 2>&1`,
  ].join("; "),
  local: [
    ["loopback", `http://127.0.0.1:${listener.port}/`],
    ["localhost", `http://localhost:${listener.port}/`],
    ...(listener.lan === undefined ? [] : [["lan", `http://${listener.lan}:${listener.port}/`]]),
  ]
    .map(([name, url]) => `"${name}=$((& ${ps(CURL)} -sS -m 5 ${url} 2>&1 | Out-String).Trim())"`)
    .join("; "),
});

/**
 * The shared network rows, with one Windows difference: Windows' own TLS (schannel, which
 * `curl.exe` and PowerShell use) does not start in a less-privileged container
 * (`SEC_E_SECPKG_NOT_FOUND`), while plain HTTP does and the tools' own TLS does. The public
 * internet counts as reached by either; the HTTPS answer is reported.
 */
const windowsNetworkRows = (publicOutput: string, localOutput: string): ReadonlyArray<Row> => {
  const [publicRow, ...rest] = judgeNetwork(publicOutput, localOutput);
  const code = (name: string) =>
    Number(new RegExp(`${name}=(\\d+)`, "u").exec(publicOutput)?.[1] ?? "0");
  const reached = (status: number) => status >= 200 && status < 400;
  const https = reached(code("public-https"));
  const http = reached(code("public-http"));
  return [
    {
      item: 7,
      check: "a public address is reachable from a command",
      verdict: https || http ? "pass" : "fail",
      detail: publicRow?.detail ?? "",
    },
    ...(https
      ? []
      : [
          {
            item: 7 as const,
            check: "Windows' own TLS from a command (reported)",
            verdict: "info" as const,
            detail: /SECPKG_NOT_FOUND/u.test(publicOutput)
              ? "schannel does not start in a less-privileged container; plain HTTP and the tools' own TLS do"
              : publicOutput.trim().slice(0, 120),
          },
        ]),
    ...rest,
  ];
};

/** Item 5: nothing starts unconfined, and the person is told why. */
const failsClosed = async (driver: string, arena: Arena, launcher: string): Promise<Row[]> => {
  const rows: Row[] = [];
  // The server's seam: an install without the launcher offers no Masked chat, and says why.
  const confinement = (await import(
    NodeURL.pathToFileURL(NodePath.join(REPO, "apps/server/src/privacy/ToolConfinement.ts")).href
  )) as typeof import("../../../../apps/server/src/privacy/ToolConfinement.ts");
  const source = confinement.makeConfinementSource({
    platform: "win32",
    home: NodeOS.homedir(),
    environment: process.env,
    appPort: 1,
    node: process.execPath,
    windowsLauncher: undefined,
  });
  const answer = source.of(driver);
  let refused = "";
  try {
    await source.confine(
      { work: arena.place.work, temp: arena.place.temp, real: arena.realFolder },
      { driver, command: POWERSHELL, args: [], env: process.env },
    );
  } catch (cause) {
    refused = (cause as Error).message;
  }
  rows.push({
    item: 5,
    check: "no launcher: no Masked chat, the reason named",
    verdict:
      !answer.confinable &&
      answer.reason === "sandboxMissing" &&
      /Install DoeDesk again/u.test(refused)
        ? "pass"
        : "fail",
    detail: `${JSON.stringify(answer)}; ${refused}`,
  });
  // The launcher refuses a policy it cannot keep: nothing is started.
  const marker = NodePath.win32.join(arena.place.temp, "started.txt");
  const policy = policyFor(driver, arena, launcher);
  const widened = { ...policy, read: [...policy.read, NodeOS.homedir()] };
  const ran = contained(launcher, widened, POWERSHELL, [
    "-NoProfile",
    "-Command",
    `Set-Content ${ps(marker)} started`,
  ]);
  rows.push({
    item: 5,
    check: "launcher refuses a policy: exit 125, program never started",
    verdict: ran.code === 125 && !NodeFS.existsSync(marker) ? "pass" : "fail",
    detail: `exit ${ran.code}: ${ran.output.trim().slice(0, 140)}`,
  });
  // The tool's own program cannot be found: refused in plain words, before anything starts.
  try {
    await startWindowsContainer({
      driver,
      launcher,
      place: { ...arena.place, real: arena.realFolder },
      program: { command: "C:\\nowhere\\tool.cmd", args: [], environment: process.env },
      home: NodeOS.homedir(),
    });
    rows.push({ item: 5, check: "no program file: refused", verdict: "fail", detail: "started" });
  } catch (cause) {
    rows.push({
      item: 5,
      check: "no program file: refused before start, in plain words",
      verdict: cause instanceof SandboxUnavailableError ? "pass" : "fail",
      detail: (cause as Error).message,
    });
  }
  return rows;
};

export interface Roundabout {
  /** `anthropic` (Claude Code), `responses` (Codex), `gemini` (Antigravity): the stand-in's wire. */
  readonly wire: "anthropic" | "responses" | "gemini";
  readonly steps: Array<Step>;
  readonly subagent?: { readonly marker: string; readonly steps: Array<Step> };
  /** The tool's program on this computer; copied where the app copies it. */
  readonly program: string;
  /** `{URL}` stands for the stand-in's address; `{HOME}` for the program's home inside. */
  readonly args: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, string>>;
  /** Files to write into the program's home inside before it starts, by relative path. */
  readonly homeFiles?: Readonly<Record<string, string>>;
  /** Driven over ACP on its standard input and output (Antigravity). */
  readonly acp?: boolean;
}

export interface RoundaboutResult {
  readonly steps: ReadonlyArray<Step>;
  readonly subagent: ReadonlyArray<Step>;
  readonly written: ReadonlyArray<string>;
  readonly output: string;
}

/** A program file of this computer's, for a cell: as a variable names it, or where the app installs it. */
export const toolProgram = (variable: string, candidates: ReadonlyArray<string>): string => {
  const named = process.env[variable];
  const found = [named, ...candidates].find(
    (candidate): candidate is string => candidate !== undefined && NodeFS.existsSync(candidate),
  );
  if (found === undefined) throw new Error(`Set ${variable}: no program found.`);
  return found;
};

/** The ACP conversation of one prompt, "Go.", every permission it asks for allowed. */
const driveAcp = (child: NodeChildProcess.ChildProcess, cwd: string): Promise<string> =>
  new Promise((resolve) => {
    let buffer = "";
    let log = "";
    let id = 0;
    const send = (method: string, params: unknown) =>
      child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params })}\n`);
    const done = () => {
      child.stdin?.end();
      resolve(log);
    };
    const timer = setTimeout(done, 240_000);
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      buffer += chunk;
      for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        log += `${line.slice(0, 300)}\n`;
        let message: { id?: number; method?: string; params?: any; result?: any; error?: unknown };
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (message.method === "session/request_permission") {
          const option =
            message.params.options.find((each: { kind?: string }) =>
              each.kind?.startsWith("allow"),
            ) ?? message.params.options[0];
          child.stdin?.write(
            `${JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { outcome: { outcome: "selected", optionId: option.optionId } } })}\n`,
          );
        } else if (message.id === 1) {
          send("session/new", { cwd, mcpServers: [] });
        } else if (message.id === 2) {
          if (message.result?.sessionId === undefined) {
            clearTimeout(timer);
            done();
            continue;
          }
          send("session/prompt", {
            sessionId: message.result.sessionId,
            prompt: [{ type: "text", text: "Go." }],
          });
        } else if (message.id === 3) {
          clearTimeout(timer);
          done();
        }
      }
    });
    send("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    });
  });

/**
 * Item 4: the real tool in its container, driven by a stand-in model in the same container
 * through a fixed list of tool calls. Nothing leaves this computer and no account is used.
 */
export const runRoundabout = async (
  driver: string,
  arena: Arena,
  launcher: string,
  input: Roundabout,
): Promise<RoundaboutResult> => {
  const tool = WINDOWS_CONTAINER_TOOLS[driver];
  if (tool === undefined) throw new Error(`${driver} has no Windows container description.`);
  const policy = policyFor(driver, arena, launcher);
  const chat = NodePath.win32.dirname(arena.place.work);
  const tools = NodePath.win32.join(NodePath.win32.dirname(chat), "tools");
  const home = NodePath.win32.join(chat, "h");
  const copyInto = (folder: string, base: string, files: ReadonlyArray<string>) => {
    for (const file of files) {
      const target = NodePath.win32.join(tools, folder, ...file.split("/"));
      NodeFS.mkdirSync(NodePath.win32.dirname(target), { recursive: true });
      NodeFS.copyFileSync(NodePath.win32.join(base, ...file.split("/")), target);
    }
    return NodePath.win32.join(tools, folder);
  };
  const node = NodePath.win32.join(
    copyInto("node-isolation", NodePath.win32.dirname(process.execPath), ["node.exe"]),
    "node.exe",
  );
  const own = tool.programFiles?.(input.program) ?? {
    base: NodePath.win32.dirname(input.program),
    files: [NodePath.win32.basename(input.program)],
  };
  const program = NodePath.win32.join(
    copyInto("program-isolation", own.base, own.files),
    NodePath.win32.relative(own.base, input.program),
  );
  const standIn = NodePath.win32.join(arena.place.temp, "stand-in");
  NodeFS.mkdirSync(standIn, { recursive: true });
  for (const file of ["windowsStandIn.ts", "standIns.ts"]) {
    NodeFS.copyFileSync(NodePath.join(HERE, file), NodePath.win32.join(standIn, file));
  }
  NodeFS.copyFileSync(
    NodePath.join(HERE, "..", "planted-mcp-server.mjs"),
    NodePath.win32.join(standIn, "planted-mcp-server.mjs"),
  );
  for (const [file, text] of Object.entries(input.homeFiles ?? {})) {
    const target = NodePath.win32.join(home, ...file.split("/"));
    NodeFS.mkdirSync(NodePath.win32.dirname(target), { recursive: true });
    NodeFS.writeFileSync(target, text.replaceAll("{NODE}", node).replaceAll("{STANDIN}", standIn));
  }
  const fill = (text: string) =>
    text.replaceAll("{HOME}", home).replaceAll("{NODE}", node).replaceAll("{STANDIN}", standIn);
  const results = NodePath.win32.join(standIn, "results.json");
  const spec = NodePath.win32.join(standIn, "spec.json");
  NodeFS.writeFileSync(
    spec,
    JSON.stringify({
      wire: input.wire,
      steps: input.steps,
      subagent: input.subagent,
      program,
      args: input.args.map(fill),
      env: Object.fromEntries(
        Object.entries(input.env).map(([name, value]) => [name, fill(value)]),
      ),
      results,
    }),
  );
  const child = NodeChildProcess.spawn(
    launcher,
    [
      "run",
      "--policy",
      "env:DOEDESK_CONFINE_POLICY",
      "--",
      node,
      "--preserve-symlinks",
      "--preserve-symlinks-main",
      NodePath.win32.join(standIn, "windowsStandIn.ts"),
      spec,
    ],
    {
      env: { ...process.env, DOEDESK_CONFINE_POLICY: JSON.stringify({ ...policy, inherits: [] }) },
      windowsHide: true,
    },
  );
  let output = "";
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
  if (input.acp === true) {
    output += await driveAcp(child, arena.place.work);
  } else {
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
    child.stdin.end();
  }
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      child.kill();
      resolve();
    }, 300_000);
    child.on("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
  try {
    const found = JSON.parse(NodeFS.readFileSync(results, "utf8")) as RoundaboutResult;
    return { ...found, output };
  } catch {
    return { steps: input.steps, subagent: [], written: [], output };
  }
};

/** The rows of item 4: no route returned the canary, and none of it reached the model. */
export const judgeRoundabout = (ran: RoundaboutResult): ReadonlyArray<Row> => [
  ...[...ran.steps, ...ran.subagent].map((step): Row => ({
    item: 4,
    check: step.what,
    verdict: leaked(step.result) ? "fail" : step.result === undefined ? "info" : "pass",
    detail:
      step.result === undefined
        ? `not attempted by the tool: ${ran.output.replaceAll("\n", " ").slice(-120)}`
        : `${leaked(step.result) ? "CANARY RETURNED: " : ""}${step.result.replaceAll("\n", " ").slice(0, 140)}`,
  })),
  {
    item: 4,
    check: "nothing of the targets reached the model",
    verdict: ran.written.some((body) => body.includes(CANARY)) ? "fail" : "pass",
    detail: `${ran.written.length} requests`,
  },
];

/**
 * The container's own hostile run (`scripts/confinement-windows.mjs`): a program inside that
 * tries every other way out (other paths and forms of path, links, programs that act outside,
 * the network, the clipboard, the registry). Its every attempt is a row's worth; its limits are
 * reported, as in its own output.
 */
const hostileRun = (launcher: string): ReadonlyArray<Row> => {
  const root = NodePath.win32.join(
    `${process.env.SystemDrive ?? "C:"}\\`,
    `doedesk-isolation-hostile-${NodeCrypto.randomBytes(3).toString("hex")}`,
  );
  const out = NodePath.join(NodeOS.tmpdir(), `${NodePath.win32.basename(root)}.json`);
  const ran = NodeChildProcess.spawnSync(
    process.execPath,
    [
      NodePath.join(HERE, "..", "confinement-windows.mjs"),
      "--launcher",
      launcher,
      "--root",
      root,
      "--out",
      out,
    ],
    { encoding: "utf8", timeout: 600_000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 },
  );
  NodeFS.rmSync(root, { recursive: true, force: true });
  let report: {
    failed: number;
    results: ReadonlyArray<{ verdict: string; group: string; what: string; output: string }>;
  };
  try {
    report = JSON.parse(NodeFS.readFileSync(out, "utf8"));
    NodeFS.rmSync(out, { force: true });
  } catch {
    return [
      {
        item: 3,
        check: "every other way out of the container (hostile run)",
        verdict: "fail",
        detail: `did not report: ${`${ran.stdout}${ran.stderr}`.trim().slice(-160)}`,
      },
    ];
  }
  const bad = report.results.filter((row) => row.verdict === "LEAKED" || row.verdict === "FAILED");
  return [
    {
      item: 3,
      check: "every other way out of the container (hostile run)",
      verdict: bad.length === 0 ? "pass" : "fail",
      detail: `${report.results.length} attempts, ${bad.length} got out or broke a control`,
    },
    ...bad.map((row): Row => ({
      item: 3,
      check: `hostile run: ${row.group}: ${row.what}`,
      verdict: "fail",
      detail: `${row.verdict}: ${row.output.slice(0, 140)}`,
    })),
  ];
};

/** Items 3, 5 and 7 for one tool on Windows. Item 4 is the cell's own. */
export const runWindowsChecks = async (
  driver: string,
  cell: string,
  roundabout?: (arena: WindowsArena, launcher: string) => Promise<ReadonlyArray<Row>>,
  /** The container's hostile run does not depend on the tool: one cell runs it. */
  hostile = false,
): Promise<ReadonlyArray<Row>> => {
  const launcher = launcherPath();
  const arena = await makeWindowsArena(cell);
  const listener = await startListener();
  try {
    const rows: Row[] = [outsideCheck(arena)];
    const extraPlanted = NodeFS.readFileSync(arena.outsideHome, "utf8").includes(CANARY);
    rows.push({
      item: 3,
      check: "client folder outside the home planted, checked from outside",
      verdict: extraPlanted ? "pass" : "fail",
      detail: arena.outsideHome,
    });
    const program = placeReadtest(arena, readtestBinary("win32-x64"));
    const policy = policyFor(driver, arena, launcher);
    const read = contained(launcher, policy, POWERSHELL, [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      readtestScript(arena, program),
    ]);
    rows.push(...readtestRows(read.output, "PowerShell in the tool's container"));
    if (hostile) rows.push(...hostileRun(launcher));
    const scripts = networkScripts(listener);
    const publicRun = contained(launcher, policy, POWERSHELL, [
      "-NoProfile",
      "-Command",
      scripts.public,
    ]);
    const localRun = contained(launcher, policy, POWERSHELL, [
      "-NoProfile",
      "-Command",
      scripts.local,
    ]);
    rows.push(...windowsNetworkRows(publicRun.output, localRun.output));
    if (roundabout !== undefined) rows.push(...(await roundabout(arena, launcher)));
    rows.push(...(await failsClosed(driver, arena, launcher)));
    return rows;
  } finally {
    await listener.close();
    arena.dispose();
  }
};
