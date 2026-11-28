import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { CopyPlace } from "./confinement.ts";
import { SandboxUnavailableError } from "./sandbox.ts";

/**
 * The start of a program in a Windows AppContainer of the chat's own, by the launcher in
 * `native/confine`. The container is granted the chat's copy, a temp folder, a home made for the
 * program and the program's own files, and holds the public internet only: no folder of the
 * person's, no server on this computer, no local network. `scripts/confinement-windows.mjs` is
 * the run that tries every way out.
 */

type Environment = Readonly<Record<string, string | undefined>>;

/** What one program needs inside the container, beyond the folders every program gets. */
export interface WindowsContainerTool {
  /** Variables of the app's own start that the program is given: a name, or a start ended by `*`. */
  readonly inherits: ReadonlyArray<string>;
  /** Variables that point the program at its home inside the container. */
  readonly environment: (home: string) => Readonly<Record<string, string>>;
  /**
   * The program's sign-in, as variables: read out here, where the person's home is open, and
   * handed over without a file. Throws `SandboxUnavailableError` when there is none to hand over.
   */
  readonly signIn: (input: {
    readonly home: string;
    /** The program's home inside the container, which holds no sign-in. */
    readonly inside: string;
    readonly environment: Environment;
    readonly now: number;
  }) => Readonly<Record<string, string>>;
}

const CLAUDE_SIGN_IN = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"];

/**
 * Claude Code keeps its sign-in in `.credentials.json` under its settings folder on Windows.
 * Only the access token goes in: the container cannot renew it, so it cannot replace the token
 * the person's own Claude Code holds and sign them out.
 */
const claudeSignIn: WindowsContainerTool["signIn"] = ({ home, inside, environment, now }) => {
  if (CLAUDE_SIGN_IN.some((name) => (environment[name] ?? "") !== "")) return {};
  const named = environment.CLAUDE_CONFIG_DIR;
  const settings =
    named === undefined || named.toLowerCase().startsWith(inside.toLowerCase())
      ? NodePath.win32.join(home, ".claude")
      : named;
  const file = NodePath.win32.join(settings, ".credentials.json");
  let token: unknown;
  let expires: unknown;
  try {
    const stored = JSON.parse(NodeFS.readFileSync(file, "utf8")) as {
      readonly claudeAiOauth?: { readonly accessToken?: unknown; readonly expiresAt?: unknown };
    };
    token = stored.claudeAiOauth?.accessToken;
    expires = stored.claudeAiOauth?.expiresAt;
  } catch {
    token = undefined;
  }
  if (typeof token !== "string" || token === "") {
    throw new SandboxUnavailableError(
      "Claude Code is not signed in on this computer. Open Claude Code, sign in, and try again.",
    );
  }
  if (typeof expires === "number" && expires < now + 60_000) {
    throw new SandboxUnavailableError(
      "Claude Code's sign-in has to be renewed before a Masked chat can use it. Open Claude Code once, then try again.",
    );
  }
  return { CLAUDE_CODE_OAUTH_TOKEN: token };
};

/** The folder Claude Code keeps its settings and its record of the conversation in. */
export const claudeHomeInContainer = (place: Pick<CopyPlace, "work">): string =>
  NodePath.win32.join(NodePath.win32.dirname(place.work), "h", ".claude");

/**
 * Programs a real chat ran in the container, by driver. Windows 10 22H2 (19045), Claude Code
 * 2.1.332: file tools, search, PowerShell and the app's MCP server. Its Bash tool does not run:
 * Git Bash's runtime makes a shared name a container may not.
 */
export const WINDOWS_CONTAINER_TOOLS: Readonly<Record<string, WindowsContainerTool>> = {
  claudeAgent: {
    inherits: ["ANTHROPIC_*", "CLAUDE_*", "DISABLE_*", "MAX_*", "MCP_*", "T3CODE_THREAD_ID"],
    environment: (home) => ({
      CLAUDE_CONFIG_DIR: NodePath.win32.join(home, ".claude"),
      // An update would be downloaded into a home that is removed with the chat.
      DISABLE_AUTOUPDATER: "1",
    }),
    signIn: claudeSignIn,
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

/** A copy of a program file where every chat's container may read it, made once a version. */
const installed = (tools: string, source: string, name: string): string => {
  const stat = NodeFS.statSync(source);
  const folder = NodePath.win32.join(tools, `${name}-${stat.size}-${Math.trunc(stat.mtimeMs)}`);
  const target = NodePath.win32.join(folder, NodePath.win32.basename(source));
  if (NodeFS.existsSync(target) && NodeFS.statSync(target).size === stat.size) return target;
  NodeFS.mkdirSync(folder, { recursive: true });
  const pending = `${target}.${NodeCrypto.randomBytes(4).toString("hex")}.tmp`;
  NodeFS.copyFileSync(source, pending);
  NodeFS.renameSync(pending, target);
  // Copies of versions before this one, where no chat still runs them.
  for (const entry of NodeFS.readdirSync(tools)) {
    if (!entry.startsWith(`${name}-`) || entry === NodePath.win32.basename(folder)) continue;
    try {
      NodeFS.rmSync(NodePath.win32.join(tools, entry), { recursive: true, force: true });
    } catch {
      // In use by a chat that started before the update.
    }
  }
  return target;
};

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
  readonly close: () => Promise<void>;
}

export const startWindowsContainer = (input: {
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
  readonly now?: number;
}): WindowsContainerStart => {
  const tool = WINDOWS_CONTAINER_TOOLS[input.driver];
  if (tool === undefined) {
    throw new SandboxUnavailableError(
      "This agent cannot be kept inside the de-identified copy on Windows.",
    );
  }
  const { place, program } = input;
  if (!program.command.toLowerCase().endsWith(".exe") || !NodeFS.existsSync(program.command)) {
    throw new SandboxUnavailableError(
      "A Masked chat on Windows needs the agent's own program file (.exe). Install Claude Code with its Windows installer and try again.",
    );
  }
  const chat = NodePath.win32.dirname(place.work);
  const tools = NodePath.win32.join(NodePath.win32.dirname(chat), "tools");
  const home = NodePath.win32.join(chat, "h");
  for (const folder of [tools, home]) NodeFS.mkdirSync(folder, { recursive: true });
  const programInside = installed(tools, program.command, "program");
  const launcherInside = installed(tools, input.launcher, "confine");
  const signIn = tool.signIn({
    home: input.home,
    inside: home,
    environment: program.environment,
    now: input.now ?? Date.now(),
  });
  const pipe =
    input.mcp === undefined ? undefined : `doedesk-mcp-${NodeCrypto.randomBytes(8).toString("hex")}`;
  const policy = windowsContainerPolicy({
    tool,
    place,
    home: input.home,
    environment: program.environment,
    mcp: input.mcp === undefined || pipe === undefined ? undefined : { ...input.mcp, pipe },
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
  Object.assign(environment, signIn, { [POLICY_VARIABLE]: JSON.stringify(policy) });
  return {
    command: input.launcher,
    args: ["run", "--policy", `env:${POLICY_VARIABLE}`, "--", programInside, ...program.args],
    environment,
    cwd: place.work,
    ...(pipe === undefined
      ? {}
      : { mcpServer: { command: launcherInside, args: ["mcp", pipe] } }),
    close: () =>
      new Promise((resolve) => {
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
