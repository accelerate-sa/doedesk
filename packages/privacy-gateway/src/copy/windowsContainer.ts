import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { CopyPlace } from "./confinement.ts";
import { rootCertificates, SandboxUnavailableError } from "./sandbox.ts";
import { CLAUDE_RENEWAL, CODEX_RENEWAL, keepSignIn, type SignInRenewal } from "./signInKeeper.ts";
import {
  claudeSignIn,
  codexSignIn,
  codexTokenCommand,
  type SignInHandOver,
  type TokenCommand,
} from "./signIns.ts";

/**
 * The start of a program in a Windows AppContainer of the chat's own, by `native/confine`: the
 * copy, a temp folder, a home made for it and its own program files, and the public internet.
 * `scripts/confinement-windows.mjs` is the run that tries every way out.
 */

type Environment = Readonly<Record<string, string | undefined>>;

/** What one program needs inside the container, beyond the folders every program gets. */
export interface WindowsContainerTool {
  /** The program's name, in what the person reads. */
  readonly name: string;
  /** What the person does when the program's own `.exe` cannot be found. */
  readonly install: string;
  /** Variables of the app's own start that the program is given: a name, or a start ended by `*`. */
  readonly inherits: ReadonlyArray<string>;
  /** Variables that point the program at its home inside the container. */
  readonly environment: (home: string) => Readonly<Record<string, string>>;
  /** The program's arguments with every place of the person's turned into one in its home. */
  readonly args?: (args: ReadonlyArray<string>, home: string) => ReadonlyArray<string>;
  /**
   * Files of the program's own install that it runs beside it, relative to `base`: they are
   * copied with it, in the same layout. Without, the program file alone is copied.
   */
  readonly programFiles?: (program: string) => {
    readonly base: string;
    readonly files: ReadonlyArray<string>;
  };
  /**
   * The program asks Windows for the full names of its own files, which Windows answers to no
   * container: the launcher loads its names helper into it (`native/confine/src/names`).
   */
  readonly names?: boolean;
  /**
   * The variable that names a file of root certificates, for a program that cannot read
   * Windows' own store in a container. The app writes the store's certificates there.
   */
  readonly certificates?: string;
  /**
   * A token command of the app's own among the program's arguments, which the app's token service
   * answers outside the container: pointed at the launcher's relay inside, with the one request
   * the launcher sends that service. Undefined when the arguments hold none.
   */
  readonly tokenCommand?: TokenCommand;
  /**
   * The program's sign-in: read out here, where the person's home is open, and handed over as
   * variables or as files of the program's home inside the container. Throws
   * `SandboxUnavailableError` when there is none to hand over.
   */
  readonly signIn: SignInHandOver;
  /** How the tool's own program renews that sign-in, outside, while the chat runs. */
  readonly renewal?: SignInRenewal;
}

/** The files of Antigravity's profile a contained chat starts from: its sign-in and settings. */
const ANTIGRAVITY_PROFILE_FILES = [
  "antigravity-acp/antigravity-oauth-token",
  "antigravity-acp/settings.json",
  "config/config.json",
  "GEMINI.md",
];

/**
 * Antigravity's profile is a folder of the app's own data, inside the person's home. The
 * container's home gets a copy of its sign-in and settings, on the same computer: a Google
 * sign-in renews without replacing the one it was copied from.
 */
const antigravitySignIn: WindowsContainerTool["signIn"] = ({ environment, inside }) => {
  const profile = environment.GEMINI_HOME;
  if (
    profile === undefined ||
    profile === "" ||
    profile.toLowerCase().startsWith(inside.toLowerCase())
  ) {
    return {};
  }
  const files: Record<string, Buffer> = {};
  for (const file of ANTIGRAVITY_PROFILE_FILES) {
    try {
      files[`.gemini/${file}`] = NodeFS.readFileSync(NodePath.join(profile, ...file.split("/")));
    } catch {
      // Not every sign-in keeps every file: a key comes as a variable.
    }
  }
  return { files };
};

/** Where Codex's helper programs lie in its package, beside `bin\\codex.exe`. */
const CODEX_PACKAGE_FILES = ["bin/codex.exe", "bin/codex-code-mode-host.exe", "codex-path/rg.exe"];

/**
 * Programs a real chat ran in the container, by driver, on Windows 10 22H2 (19045). Claude Code
 * 2.1.332: file tools, search, PowerShell and the app's MCP server; its Bash tool does not run,
 * as Git Bash's runtime makes a shared name a container may not. Codex 0.172.0 and Antigravity
 * 1.5.20: file tools, PowerShell and the app's MCP server.
 */
export const WINDOWS_CONTAINER_TOOLS: Readonly<Record<string, WindowsContainerTool>> = {
  claudeAgent: {
    name: "Claude Code",
    install: "Install Claude Code with its Windows installer and try again.",
    inherits: ["ANTHROPIC_*", "CLAUDE_*", "DISABLE_*", "MAX_*", "MCP_*", "T3CODE_THREAD_ID"],
    environment: (home) => ({
      CLAUDE_CONFIG_DIR: NodePath.win32.join(home, ".claude"),
      // An update would be downloaded into a home that is removed with the chat.
      DISABLE_AUTOUPDATER: "1",
    }),
    signIn: claudeSignIn,
    renewal: CLAUDE_RENEWAL,
  },
  codex: {
    name: "Codex",
    install: "Install Codex in Settings, under AI accounts, and try again.",
    inherits: ["OPENAI_API_KEY", "CODEX_API_KEY", "RUST_LOG", "T3CODE_THREAD_ID"],
    environment: (home) => ({ CODEX_HOME: NodePath.win32.join(home, ".codex") }),
    programFiles: (program) => {
      const folder = NodePath.win32.dirname(program);
      if (NodePath.win32.basename(folder).toLowerCase() !== "bin") {
        return { base: folder, files: [NodePath.win32.basename(program)] };
      }
      const base = NodePath.win32.dirname(folder);
      return {
        base,
        files: CODEX_PACKAGE_FILES.filter((file) =>
          NodeFS.existsSync(NodePath.win32.join(base, ...file.split("/"))),
        ),
      };
    },
    // Rust's `canonicalize`: without the helper Codex cannot find its own home (measured).
    names: true,
    // Its TLS reads Windows' store of certificates, which a container cannot open (measured).
    certificates: "CODEX_CA_CERTIFICATE",
    tokenCommand: codexTokenCommand,
    signIn: codexSignIn,
    renewal: CODEX_RENEWAL,
  },
  antigravity: {
    name: "Antigravity",
    install: "Install Antigravity in Settings, under AI accounts, and try again.",
    inherits: ["AGY_*", "GEMINI_API_KEY", "GOOGLE_API_KEY", "SSH_CONNECTION", "PYTHONUNBUFFERED"],
    environment: (home) => ({ GEMINI_HOME: NodePath.win32.join(home, ".gemini") }),
    args: (args, home) =>
      args.map((arg, index) =>
        args[index - 1] === "--gemini-dir" ? NodePath.win32.join(home, ".gemini") : arg,
      ),
    signIn: antigravitySignIn,
  },
};

/** Measured: with fewer, Winsock or PowerShell does not start in a less-privileged container. */
const CAPABILITIES = ["internetClient", "registryRead", "lpacCom", "lpacInstrumentation"];

/** Windows' own variables a program needs to load at all. They name no person. */
const SYSTEM_VARIABLES = [
  "SystemRoot",
  "windir",
  "SystemDrive",
  "ComSpec",
  "PATHEXT",
  "OS",
  "PROCESSOR_ARCHITECTURE",
  "PROCESSOR_IDENTIFIER",
  "NUMBER_OF_PROCESSORS",
  "ProgramFiles",
  "ProgramFiles(x86)",
  "ProgramW6432",
  "ProgramData",
  "CommonProgramFiles",
  "CommonProgramFiles(x86)",
  "CommonProgramW6432",
];

const valueOf = (environment: Environment, name: string): string | undefined => {
  const found = Object.entries(environment).find(
    ([key]) => key.toLowerCase() === name.toLowerCase(),
  );
  return found?.[1];
};

const inherited = (pattern: string, name: string): boolean =>
  pattern.endsWith("*")
    ? name.toLowerCase().startsWith(pattern.slice(0, -1).toLowerCase())
    : name.toLowerCase() === pattern.toLowerCase();

/** Every folder between the drive and `path`: a program looks at each on the way to its own. */
const above = (path: string): ReadonlyArray<string> => {
  const parent = NodePath.win32.dirname(path);
  return parent === NodePath.win32.dirname(parent) ? [] : [...above(parent), parent];
};

/**
 * A copy of a program's files where every chat's container may read them, made once a version:
 * `files` relative to `base`, in the same layout. Returns the copy's folder.
 */
const installed = (
  tools: string,
  base: string,
  files: ReadonlyArray<string>,
  name: string,
): string => {
  const first = NodeFS.statSync(NodePath.win32.join(base, ...(files[0] ?? "").split("/")));
  const folder = NodePath.win32.join(tools, `${name}-${first.size}-${Math.trunc(first.mtimeMs)}`);
  for (const file of files) {
    const source = NodePath.win32.join(base, ...file.split("/"));
    const target = NodePath.win32.join(folder, ...file.split("/"));
    const size = NodeFS.statSync(source).size;
    if (NodeFS.existsSync(target) && NodeFS.statSync(target).size === size) continue;
    NodeFS.mkdirSync(NodePath.win32.dirname(target), { recursive: true });
    const pending = `${target}.${NodeCrypto.randomBytes(4).toString("hex")}.tmp`;
    NodeFS.copyFileSync(source, pending);
    NodeFS.renameSync(pending, target);
  }
  // Copies of versions before this one, where no chat still runs them.
  for (const entry of NodeFS.readdirSync(tools)) {
    if (!entry.startsWith(`${name}-`) || entry === NodePath.win32.basename(folder)) continue;
    try {
      NodeFS.rmSync(NodePath.win32.join(tools, entry), { recursive: true, force: true });
    } catch {
      // In use by a chat that started before the update.
    }
  }
  return folder;
};

const installedFile = (tools: string, source: string, name: string): string =>
  NodePath.win32.join(
    installed(tools, NodePath.win32.dirname(source), [NodePath.win32.basename(source)], name),
    NodePath.win32.basename(source),
  );

/** The launcher's names helper, beside it in every install (`stageConfineLauncher`). */
export const NAMES_HELPER = "doedesk_confine_names.dll";

export interface WindowsContainerPolicy {
  readonly container: string;
  readonly lessPrivileged: true;
  readonly capabilities: ReadonlyArray<string>;
  readonly read: ReadonlyArray<string>;
  readonly write: ReadonlyArray<string>;
  readonly visible: ReadonlyArray<string>;
  readonly closed: ReadonlyArray<string>;
  readonly cwd: string;
  readonly environment: Readonly<Record<string, string>>;
  readonly inherits: ReadonlyArray<string>;
  readonly pipes: ReadonlyArray<{
    readonly name: string;
    readonly endpoint: string;
    readonly headers: Readonly<Record<string, string>>;
  }>;
  readonly names?: string;
  readonly tokens?: ReadonlyArray<{
    readonly name: string;
    readonly broker: string;
    readonly request: string;
  }>;
}

/**
 * What the launcher is told for one chat. Pure: the folders are named, not made. Nothing of the
 * person's is among the grants, and the program's environment names their home nowhere.
 */
export const windowsContainerPolicy = (input: {
  readonly tool: WindowsContainerTool;
  readonly place: CopyPlace;
  /** The person's home folder: closed, whatever else is asked. */
  readonly home: string;
  readonly environment: Environment;
  readonly mcp?:
    | {
        readonly pipe: string;
        readonly endpoint: string;
        readonly headers: Readonly<Record<string, string>>;
      }
    | undefined;
  /** The names helper's copy among the program files, for a tool that needs it. */
  readonly names?: string | undefined;
  /** The app's token service, asked by the launcher on a pipe of this name. */
  readonly token?:
    | { readonly pipe: string; readonly broker: string; readonly request: string }
    | undefined;
}): WindowsContainerPolicy => {
  const { place } = input;
  const chat = NodePath.win32.dirname(place.work);
  const root = NodePath.win32.dirname(chat);
  const home = NodePath.win32.join(chat, "h");
  const windows = valueOf(input.environment, "SystemRoot") ?? "C:\\Windows";
  const system = NodePath.win32.join(windows, "System32");
  const environment: Record<string, string> = {};
  for (const name of SYSTEM_VARIABLES) {
    const value = valueOf(input.environment, name);
    if (value !== undefined) environment[name] = value;
  }
  Object.assign(environment, {
    SystemRoot: windows,
    windir: windows,
    ComSpec: NodePath.win32.join(system, "cmd.exe"),
    // Windows' own programs only: nothing installed for the person is on the path.
    PATH: [
      system,
      windows,
      NodePath.win32.join(system, "Wbem"),
      NodePath.win32.join(system, "WindowsPowerShell", "v1.0"),
    ].join(";"),
    TEMP: place.temp,
    TMP: place.temp,
    USERPROFILE: home,
    HOME: home,
    HOMEDRIVE: home.slice(0, 2),
    HOMEPATH: home.slice(2),
    APPDATA: NodePath.win32.join(home, "AppData", "Roaming"),
    LOCALAPPDATA: NodePath.win32.join(home, "AppData", "Local"),
    ...input.tool.environment(home),
    ...(input.tool.certificates === undefined
      ? {}
      : { [input.tool.certificates]: NodePath.win32.join(home, "roots.pem") }),
  });
  return {
    container: `doedesk.chat.${NodePath.win32.basename(chat)}`,
    lessPrivileged: true,
    capabilities: CAPABILITIES,
    read: [NodePath.win32.join(root, "tools")],
    write: [place.work, place.temp, home],
    visible: [...above(chat), chat],
    closed: [...new Set([input.home, place.real])].filter((path) => /^[A-Za-z]:[\\/]/u.test(path)),
    cwd: place.work,
    environment,
    inherits: input.tool.inherits,
    pipes:
      input.mcp === undefined
        ? []
        : [{ name: input.mcp.pipe, endpoint: input.mcp.endpoint, headers: input.mcp.headers }],
    ...(input.names === undefined ? {} : { names: input.names }),
    ...(input.token === undefined
      ? {}
      : {
          tokens: [
            { name: input.token.pipe, broker: input.token.broker, request: input.token.request },
          ],
        }),
  };
};

const POLICY_VARIABLE = "DOEDESK_CONFINE_POLICY";

export interface WindowsContainerStart {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  /** The launcher's whole environment: the policy, and what the program inherits through it. */
  readonly environment: Readonly<Record<string, string>>;
  readonly cwd: string;
  /** The app's MCP server as the program is told of it: a relay inside, over a pipe. */
  readonly mcpServer?: { readonly command: string; readonly args: ReadonlyArray<string> };
  /** Before each turn: the program holds a sign-in that lasts, or this rejects in plain words. */
  readonly signIn: () => Promise<void>;
  readonly close: () => Promise<void>;
}

export const startWindowsContainer = async (input: {
  readonly driver: string;
  /** `doedesk-confine.exe`, as the app is installed. */
  readonly launcher: string;
  readonly place: CopyPlace;
  readonly program: {
    readonly command: string;
    readonly args: ReadonlyArray<string>;
    readonly environment: Environment;
  };
  readonly home: string;
  /** The app's MCP server on this computer, which no container can call. */
  readonly mcp?:
    | { readonly endpoint: string; readonly headers: Readonly<Record<string, string>> }
    | undefined;
  /** Stands for the clock and the tool's own program in a test. */
  readonly keeping?: Pick<Parameters<typeof keepSignIn>[0], "clock" | "renewal">;
}): Promise<WindowsContainerStart> => {
  const tool = WINDOWS_CONTAINER_TOOLS[input.driver];
  if (tool === undefined) {
    throw new SandboxUnavailableError(
      "This AI tool cannot be kept inside the de-identified copy on Windows.",
    );
  }
  const { place, program } = input;
  if (!program.command.toLowerCase().endsWith(".exe") || !NodeFS.existsSync(program.command)) {
    throw new SandboxUnavailableError(
      `A Masked or Redacted chat on Windows needs ${tool.name}'s own program file (.exe). ${tool.install}`,
    );
  }
  const helper = NodePath.win32.join(NodePath.win32.dirname(input.launcher), NAMES_HELPER);
  if (tool.names === true && !NodeFS.existsSync(helper)) {
    throw new SandboxUnavailableError(
      "This copy of DoeDesk lacks a part of the program that keeps an AI tool inside its copy on Windows. Install DoeDesk again.",
    );
  }
  const chat = NodePath.win32.dirname(place.work);
  const tools = NodePath.win32.join(NodePath.win32.dirname(chat), "tools");
  const home = NodePath.win32.join(chat, "h");
  for (const folder of [tools, home]) NodeFS.mkdirSync(folder, { recursive: true });
  const own = tool.programFiles?.(program.command);
  const programInside =
    own === undefined
      ? installedFile(tools, program.command, "program")
      : NodePath.win32.join(
          installed(tools, own.base, own.files, "program"),
          NodePath.win32.relative(own.base, program.command),
        );
  const launcherInside = installedFile(tools, input.launcher, "confine");
  const namesInside = tool.names === true ? installedFile(tools, helper, "names") : undefined;
  const tokenPipe = `doedesk-token-${NodeCrypto.randomBytes(8).toString("hex")}`;
  const given = tool.args?.(program.args, home) ?? program.args;
  const managed = tool.tokenCommand?.(given, {
    command: launcherInside,
    args: ["token", tokenPipe],
  });
  const kept = await keepSignIn({
    handOver: tool.signIn,
    renewal: input.keeping === undefined ? tool.renewal : input.keeping.renewal,
    ...(input.keeping?.clock === undefined ? {} : { clock: input.keeping.clock }),
    request: {
      home: input.home,
      inside: home,
      environment: program.environment,
      managed: managed !== undefined,
      platform: "win32",
    },
    program: { command: program.command, environment: program.environment, inside: home },
    write: (file, contents) => {
      const target = NodePath.win32.join(home, ...file.split("/"));
      NodeFS.mkdirSync(NodePath.win32.dirname(target), { recursive: true });
      // Whole or not at all: the program reads it again at any moment.
      const pending = `${target}.${process.pid}.pending`;
      NodeFS.writeFileSync(pending, contents);
      NodeFS.renameSync(pending, target);
    },
  });
  const signIn = kept.handed;
  if (tool.certificates !== undefined) {
    NodeFS.writeFileSync(NodePath.win32.join(home, "roots.pem"), rootCertificates());
  }
  const pipe =
    input.mcp === undefined
      ? undefined
      : `doedesk-mcp-${NodeCrypto.randomBytes(8).toString("hex")}`;
  const policy = windowsContainerPolicy({
    tool,
    place,
    home: input.home,
    environment: program.environment,
    mcp: input.mcp === undefined || pipe === undefined ? undefined : { ...input.mcp, pipe },
    names: namesInside,
    token:
      managed === undefined
        ? undefined
        : { pipe: tokenPipe, broker: managed.broker, request: managed.request },
  });
  // The launcher runs as the person: it needs Windows' own variables, and their home to close.
  const environment: Record<string, string> = {};
  for (const [name, value] of Object.entries(program.environment)) {
    if (value === undefined) continue;
    const own =
      SYSTEM_VARIABLES.some((known) => known.toLowerCase() === name.toLowerCase()) ||
      ["path", "userprofile", "onedrive", "onedriveconsumer", "onedrivecommercial"].includes(
        name.toLowerCase(),
      );
    if (own || tool.inherits.some((pattern) => inherited(pattern, name))) environment[name] = value;
  }
  Object.assign(environment, signIn.environment, { [POLICY_VARIABLE]: JSON.stringify(policy) });
  return {
    command: input.launcher,
    args: [
      "run",
      "--policy",
      `env:${POLICY_VARIABLE}`,
      "--",
      programInside,
      ...(managed?.args ?? given),
    ],
    environment,
    cwd: place.work,
    ...(pipe === undefined ? {} : { mcpServer: { command: launcherInside, args: ["mcp", pipe] } }),
    signIn: kept.ensure,
    close: () =>
      new Promise((resolve) => {
        kept.stop();
        // The container's registration goes with the run; its grants stay with the folders.
        NodeChildProcess.execFile(
          input.launcher,
          ["remove", policy.container],
          { windowsHide: true, timeout: 20_000 },
          () => resolve(),
        );
      }),
  };
};

/** Variables the program's own start adds later, which the launcher is to hand through. */
export const inheritedByWindowsContainer = (driver: string, environment: Environment) =>
  Object.fromEntries(
    Object.entries(environment).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined &&
        (WINDOWS_CONTAINER_TOOLS[driver]?.inherits ?? []).some((pattern) =>
          inherited(pattern, entry[0]),
        ),
    ),
  );
