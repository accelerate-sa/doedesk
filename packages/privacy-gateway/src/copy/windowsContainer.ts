import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeTls from "node:tls";

import { collectNamedEntries } from "./carry.ts";
import type { CopyPlace } from "./confinement.ts";
import { SandboxUnavailableError } from "./sandbox.ts";
import {
  ANTIGRAVITY_PROFILE_FILES,
  CLAUDE_CUSTOMIZATION_ENTRIES,
  CODEX_CUSTOMIZATION_ENTRIES,
} from "./tools.ts";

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
  readonly tokenCommand?: (
    args: ReadonlyArray<string>,
    relay: { readonly command: string; readonly args: ReadonlyArray<string> },
  ) =>
    | { readonly args: ReadonlyArray<string>; readonly broker: string; readonly request: string }
    | undefined;
  /**
   * The program's sign-in: read out here, where the person's home is open, and handed over as
   * variables or as files of the program's home inside the container. Throws
   * `SandboxUnavailableError` when there is none to hand over.
   */
  readonly signIn: (input: {
    readonly home: string;
    /** The program's home inside the container, which holds no sign-in until this returns. */
    readonly inside: string;
    readonly environment: Environment;
    readonly now: number;
    /** The app's token service hands the program its tokens: there is no sign-in to copy. */
    readonly managed: boolean;
  }) => WindowsSignIn;
}

export interface WindowsSignIn {
  readonly environment?: Readonly<Record<string, string>>;
  /** By path relative to the program's home inside the container. */
  readonly files?: Readonly<Record<string, string | Buffer>>;
}

const CLAUDE_SIGN_IN = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"];

/**
 * Claude Code keeps its sign-in in `.credentials.json` under its settings folder on Windows.
 * Only the access token goes in: the container cannot renew it, so it cannot replace the token
 * the person's own Claude Code holds and sign them out. Reusable customizations (settings,
 * `CLAUDE.md`, skills, commands, hooks, plugins) are copied in; past chats stay out.
 */
const claudeSignIn: WindowsContainerTool["signIn"] = ({ home, inside, environment, now }) => {
  const named = environment.CLAUDE_CONFIG_DIR;
  const settings =
    named === undefined || named.toLowerCase().startsWith(inside.toLowerCase())
      ? NodePath.join(home, ".claude")
      : named;
  const customizations = collectNamedEntries(settings, CLAUDE_CUSTOMIZATION_ENTRIES, ".claude");
  const files = Object.keys(customizations).length === 0 ? undefined : customizations;
  if (CLAUDE_SIGN_IN.some((name) => (environment[name] ?? "") !== "")) {
    return files === undefined ? {} : { files };
  }
  const file = NodePath.join(settings, ".credentials.json");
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
      "Claude Code's sign-in has to be renewed before a Masked or Redacted chat can use it. Open Claude Code once, then try again.",
    );
  }
  return {
    environment: { CLAUDE_CODE_OAUTH_TOKEN: token },
    ...(files === undefined ? {} : { files }),
  };
};

const CODEX_SIGN_IN = ["OPENAI_API_KEY", "CODEX_API_KEY"];
/** Codex renews its sign-in itself when this little of it is left (`CHATGPT_ACCESS_TOKEN_REFRESH_WINDOW_MINUTES`). */
const CODEX_RENEWAL_WINDOW = 10 * 60_000;

/** The `exp` of a JWT, in milliseconds, without checking it: only Codex's own server does that. */
const expiresAt = (token: string): number | undefined => {
  try {
    const claims = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString()) as {
      readonly exp?: unknown;
    };
    return typeof claims.exp === "number" ? claims.exp * 1000 : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Codex keeps its sign-in in `auth.json` in its home. The container's home gets a copy without
 * the token that renews it: Codex inside cannot renew, so it cannot replace the person's sign-in
 * and sign them out. Codex renews its own every few days; each start of a chat copies anew.
 */
const codexSignIn: WindowsContainerTool["signIn"] = ({
  home,
  inside,
  environment,
  now,
  managed,
}) => {
  const named = environment.CODEX_HOME;
  const codexHome =
    named === undefined || named === "" || named.toLowerCase().startsWith(inside.toLowerCase())
      ? NodePath.join(home, ".codex")
      : named;
  const customizations = collectNamedEntries(codexHome, CODEX_CUSTOMIZATION_ENTRIES, ".codex");
  if (managed || CODEX_SIGN_IN.some((name) => (environment[name] ?? "") !== "")) {
    return Object.keys(customizations).length === 0 ? {} : { files: customizations };
  }
  let stored: {
    readonly auth_mode?: unknown;
    readonly OPENAI_API_KEY?: unknown;
    readonly tokens?: Readonly<Record<string, unknown>>;
    readonly last_refresh?: unknown;
  };
  try {
    stored = JSON.parse(NodeFS.readFileSync(NodePath.join(codexHome, "auth.json"), "utf8"));
  } catch {
    stored = {};
  }
  if (typeof stored.OPENAI_API_KEY === "string" && stored.OPENAI_API_KEY !== "") {
    return {
      files: {
        ...customizations,
        ".codex/auth.json": JSON.stringify({ OPENAI_API_KEY: stored.OPENAI_API_KEY }),
      },
    };
  }
  const access = stored.tokens?.access_token;
  if (typeof access !== "string" || access === "") {
    throw new SandboxUnavailableError(
      "Codex is not signed in on this computer. Open Codex, sign in, and try again.",
    );
  }
  const expires = expiresAt(access);
  if (expires !== undefined && expires < now + CODEX_RENEWAL_WINDOW) {
    throw new SandboxUnavailableError(
      "Codex's sign-in has to be renewed before a Masked or Redacted chat can use it. Open Codex once, then try again.",
    );
  }
  const copy = {
    ...(stored.auth_mode === undefined ? {} : { auth_mode: stored.auth_mode }),
    OPENAI_API_KEY: null,
    tokens: { ...stored.tokens, refresh_token: "" },
    ...(stored.last_refresh === undefined ? {} : { last_refresh: stored.last_refresh }),
  };
  return { files: { ...customizations, ".codex/auth.json": JSON.stringify(copy) } };
};

/**
 * Antigravity's profile is a folder of the app's own data, inside the person's home. The
 * container's home gets a copy of its sign-in, settings, instructions, and skills, on the same
 * computer: a Google sign-in renews without replacing the one it was copied from.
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
  return { files: collectNamedEntries(profile, ANTIGRAVITY_PROFILE_FILES, ".gemini") };
};

/** The folder Claude Code keeps its settings and its record of the conversation in. */
export const claudeHomeInContainer = (place: Pick<CopyPlace, "work">): string =>
  NodePath.win32.join(NodePath.win32.dirname(place.work), "h", ".claude");

const MANAGED_TOKEN = "__managed-chatgpt-token";
const CODEX_TOKEN_AUTH =
  /auth=\{command=("(?:[^"\\]|\\.)*"),args=(\[(?:[^\]"]|"(?:[^"\\]|\\.)*")*\])/u;

/**
 * Codex signed in with DoeDesk's "Continue with ChatGPT" asks DoeDesk for each access token by a
 * command (`CodexManagedRuntime`). In a container that command is the launcher's relay, which
 * asks DoeDesk's token service from outside: Codex inside never holds the sign-in.
 */
const codexTokenCommand: NonNullable<WindowsContainerTool["tokenCommand"]> = (args, relay) => {
  for (const [index, arg] of args.entries()) {
    const found = CODEX_TOKEN_AUTH.exec(arg);
    if (found === null) continue;
    let command: ReadonlyArray<string>;
    try {
      command = JSON.parse(found[2] ?? "") as ReadonlyArray<string>;
    } catch {
      continue;
    }
    const at = command.indexOf(MANAGED_TOKEN);
    const [broker, instanceId, environmentId, profileKey] = command.slice(at + 1);
    if (at < 0 || broker === undefined || profileKey === undefined) continue;
    const replaced = arg.replace(
      found[0],
      `auth={command=${JSON.stringify(relay.command)},args=${JSON.stringify(relay.args)}`,
    );
    return {
      args: args.map((value, position) => (position === index ? replaced : value)),
      broker,
      request: JSON.stringify({ version: 1, instanceId, environmentId, profileKey }),
    };
  }
  return undefined;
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
  },
  codex: {
    name: "Codex",
    install: "Install Codex in Settings, under AI accounts, and try again.",
    inherits: [...CODEX_SIGN_IN, "RUST_LOG", "T3CODE_THREAD_ID"],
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

/** Windows' own store of root certificates, for a program that cannot open it in a container. */
const rootCertificates = (): string => {
  const store = NodeTls as typeof NodeTls & {
    readonly getCACertificates?: (kind: string) => ReadonlyArray<string>;
  };
  const certificates = new Set<string>(NodeTls.rootCertificates);
  try {
    for (const certificate of store.getCACertificates?.("system") ?? []) {
      certificates.add(certificate);
    }
  } catch {
    // An older Node.js: the bundled list alone.
  }
  return `${[...certificates].join("\n")}\n`;
};

const PROGRAM_ROOTS = ["ProgramFiles", "ProgramFiles(x86)", "ProgramW6432"];

/** Git Bash's runtime, which makes a shared name no container may: its folders stay off the path. */
const MSYS_RUNTIME = "msys-2.0.dll";

const insideWindows = (root: string, path: string): boolean =>
  path.toLowerCase().startsWith(`${root.toLowerCase()}\\`);

/**
 * Folders of the person's `PATH` that hold programs installed for the whole computer, under
 * Program Files. A folder of their home, of their app data or of the person's folder is never
 * among them, wherever it claims to lie.
 */
export const windowsToolFolders = (
  input: {
    readonly environment: Environment;
    readonly home: string;
    readonly place: Pick<CopyPlace, "real">;
  },
  exists: (path: string) => boolean = NodeFS.existsSync,
): ReadonlyArray<string> => {
  const plain = (path: string): string =>
    NodePath.win32.normalize(path.trim().replace(/^"|"$/gu, "")).replace(/\\+$/u, "");
  const named = (names: ReadonlyArray<string>): ReadonlyArray<string> =>
    names
      .map((name) => valueOf(input.environment, name) ?? "")
      .filter((value) => /^[A-Za-z]:[\\/]/u.test(value))
      .map(plain);
  const roots = named(PROGRAM_ROOTS);
  const closed = [
    ...named(["USERPROFILE", "APPDATA", "LOCALAPPDATA"]),
    plain(input.home),
    plain(input.place.real),
  ];
  const found = new Map<string, string>();
  for (const entry of (valueOf(input.environment, "PATH") ?? "").split(";")) {
    if (!/^"?[A-Za-z]:[\\/]/u.test(entry.trim())) continue;
    const folder = plain(entry);
    if (!roots.some((root) => insideWindows(root, folder))) continue;
    const touches = (place: string): boolean =>
      place.toLowerCase() === folder.toLowerCase() ||
      insideWindows(place, folder) ||
      insideWindows(folder, place);
    if (closed.some(touches)) continue;
    if (/\\(?:usr\\bin|git\\bin)$/iu.test(folder)) continue;
    if (!exists(folder) || exists(NodePath.win32.join(folder, MSYS_RUNTIME))) continue;
    if (!found.has(folder.toLowerCase())) found.set(folder.toLowerCase(), folder);
  }
  return [...found.values()];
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
  /** Folders of programs installed for the whole computer, put on the path (`windowsToolFolders`). */
  readonly toolFolders?: ReadonlyArray<string> | undefined;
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
    // Windows' own programs, then those installed for the whole computer. Nothing installed in
    // the person's home is on the path. No grant is written for Program Files: the person's
    // account may not change its permissions, and the launcher starts nothing after a grant
    // that fails. A container reads there what Windows itself opens to every container.
    PATH: [
      system,
      windows,
      NodePath.win32.join(system, "Wbem"),
      NodePath.win32.join(system, "WindowsPowerShell", "v1.0"),
      ...(input.toolFolders ?? []),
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
  const signIn = tool.signIn({
    home: input.home,
    inside: home,
    environment: program.environment,
    now: input.now ?? Date.now(),
    managed: managed !== undefined,
  });
  for (const [file, contents] of Object.entries(signIn.files ?? {})) {
    const target = NodePath.win32.join(home, ...file.split("/"));
    NodeFS.mkdirSync(NodePath.win32.dirname(target), { recursive: true });
    NodeFS.writeFileSync(target, contents);
  }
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
    toolFolders: windowsToolFolders({ environment: program.environment, home: input.home, place }),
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
