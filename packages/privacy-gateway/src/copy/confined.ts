import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { copyEntry, copyNamedEntries, MAX_CARRIED_FILE } from "./carry.ts";
import type { CopyPlace } from "./confinement.ts";
import {
  type ConfinedCommand,
  type ConfinedTool,
  type Confinement,
  confinedCommand,
  portSocket,
  programFoldersOf,
  SandboxUnavailableError,
} from "./sandbox.ts";
import { startTunnel, type Tunnel } from "./tunnel.ts";

/**
 * Everything one start of a confined program needs, from its description: a home of the chat's
 * own with the program's sign-in copied in, the tunnel, the ports carried in and out, and the
 * command. The caller starts the command and calls `close` when the program has ended.
 */
export interface ConfinedStart extends ConfinedCommand {
  readonly tunnel: Tunnel;
  /**
   * Of variables the program's start adds after this answer (the Agent SDK adds its own), those
   * the program keeps by its description. The command's own environment wins over them.
   */
  readonly inherited: (environment: Environment) => Readonly<Record<string, string>>;
  readonly close: () => Promise<void>;
}

export interface ConfinedHost {
  readonly platform: string;
  /** The person's home folder: closed to the program, and where its sign-in is copied from. */
  readonly home: string;
  /** Linux: the bubblewrap program, plus either the static forwarder or a Node.js for the JS one. */
  readonly bubblewrap?: string;
  readonly forwarder?: string;
  readonly node?: string;
  /** True when that Node.js is the app's own Electron program, as in an installed app. */
  readonly nodeIsElectron?: boolean;
  /** macOS: the person's keychain files, in search order. Given by a test. */
  readonly keychains?: ReadonlyArray<string>;
  /** macOS: what the login Keychain holds under a service name, if anything. Given by a test. */
  readonly keychainEntry?: (service: string) => string | undefined;
}

type Environment = Readonly<Record<string, string | undefined>>;

const carryFile = (source: string, target: string): void => {
  NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true, mode: 0o700 });
  NodeFS.copyFileSync(source, target);
  NodeFS.chmodSync(target, 0o600);
};

/**
 * Copies a folder of the program's own: when `files` is set, only those named reusable files or
 * folders (following symlinks safely); otherwise files and folders only, never following symlinks.
 */
const carryFolder = (from: string, to: string, files?: ReadonlyArray<string>): void => {
  NodeFS.mkdirSync(to, { recursive: true, mode: 0o700 });
  if (files !== undefined) {
    copyNamedEntries(from, to, files);
    return;
  }
  for (const entry of NodeFS.readdirSync(from, { withFileTypes: true })) {
    const source = NodePath.join(from, entry.name);
    const target = NodePath.join(to, entry.name);
    if (entry.isDirectory()) carryFolder(source, target);
    else if (entry.isFile() && NodeFS.statSync(source).size <= MAX_CARRIED_FILE) {
      carryFile(source, target);
    }
  }
};

const executableOf = (command: string, environment: Environment): string | undefined => {
  const candidates = NodePath.isAbsolute(command)
    ? [command]
    : (environment.PATH ?? "")
        .split(NodePath.delimiter)
        .filter((folder) => folder !== "")
        .map((folder) => NodePath.join(folder, command));
  return candidates.find((candidate) => NodeFS.existsSync(candidate));
};

/** The interpreter a script names on its first line, when it is a script. */
const interpreterOf = (executable: string, environment: Environment): string | undefined => {
  const descriptor = NodeFS.openSync(executable, "r");
  const start = Buffer.alloc(256);
  const read = NodeFS.readSync(descriptor, start, 0, start.length, 0);
  NodeFS.closeSync(descriptor);
  const line = start.subarray(0, read).toString("latin1").split("\n")[0] ?? "";
  if (!line.startsWith("#!")) return undefined;
  const words = line.slice(2).trim().split(/\s+/u);
  const named =
    NodePath.basename(words[0] ?? "") === "env"
      ? words.slice(1).find((word) => !word.startsWith("-") && !word.includes("="))
      : words[0];
  return named === undefined ? undefined : executableOf(named, environment);
};

const kept = (tool: ConfinedTool, environment: Environment): Record<string, string> => {
  const names = tool.keeps ?? [];
  return Object.fromEntries(
    Object.entries(environment).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined &&
        names.some((name) =>
          name.endsWith("*") ? entry[0].startsWith(name.slice(0, -1)) : entry[0] === name,
        ),
    ),
  );
};

const listening = (server: NodeNet.Server, ...where: [string] | [number, string]): Promise<void> =>
  new Promise((resolve, reject) => {
    server.once("error", reject);
    if (where.length === 1) server.listen(where[0], resolve);
    else server.listen(where[0], where[1], resolve);
  });

/**
 * The app's end of the ports carried through the Linux sandbox: each of the app's own servers
 * is heard on a socket the sandbox holds, and each port the program opens is heard on this
 * computer's loopback under the same number. Bytes pass untouched.
 */
export const carryPorts = async (confinement: Confinement): Promise<() => void> => {
  const servers: Array<NodeNet.Server> = [];
  const open = new Set<NodeNet.Socket>();
  const pass = (from: NodeNet.Socket, to: NodeNet.Socket): void => {
    open.add(from).add(to);
    from.pipe(to);
    to.pipe(from);
    const end = () => {
      from.destroy();
      to.destroy();
      open.delete(from);
      open.delete(to);
    };
    from.on("error", end).on("close", end);
    to.on("error", end).on("close", end);
  };
  const close = () => {
    for (const server of servers) server.close();
    for (const socket of open) socket.destroy();
  };
  try {
    for (const port of confinement.localPorts ?? []) {
      const server = NodeNet.createServer((inside) =>
        pass(inside, NodeNet.connect(port, "127.0.0.1")),
      );
      servers.push(server);
      await listening(server, portSocket(confinement, "in", port));
    }
    for (const port of confinement.listenPorts ?? []) {
      const server = NodeNet.createServer((caller) =>
        pass(caller, NodeNet.connect(portSocket(confinement, "out", port))),
      );
      servers.push(server);
      await listening(server, port, "127.0.0.1");
    }
  } catch (cause) {
    close();
    throw cause;
  }
  return close;
};

export interface LinuxSandbox {
  readonly bubblewrap: string;
  /** The static `doedesk-forwarder` carried beside `bwrap`, when present. */
  readonly forwarder?: string;
  /**
   * `PATH` for Codex outside a copy, whose own sandbox looks bubblewrap up there: the folder the
   * app carries it in, ahead of the system's when the carried one is the one that works here,
   * behind it otherwise.
   */
  readonly path: (path: string | undefined) => string;
}

export type LinuxSandboxMissing = {
  readonly missing: string;
  /** `sandboxMissing`: no bubblewrap at all. `sandboxBlocked`: the system forbids it. */
  readonly reason: "sandboxMissing" | "sandboxBlocked";
};

/** A system may forbid an ordinary user a namespace (stock Ubuntu 24.04 does, by AppArmor). */
const makesSandbox = (bubblewrap: string): boolean =>
  NodeChildProcess.spawnSync(bubblewrap, ["--unshare-all", "--ro-bind", "/", "/", "/bin/true"], {
    timeout: 10_000,
  }).status === 0;

/**
 * What this computer confines with on Linux, or why it cannot. `carried` is the folder of the
 * static bubblewrap the app is installed with (`native/linux-sandbox`), so nothing has
 * to be installed; a bubblewrap of the system's is the second choice, for a system whose rules
 * allow only that one (Ubuntu 24.10 and later give their own an AppArmor profile).
 */
export const linuxSandbox = (
  environment: Environment,
  carried?: string,
  works: (bubblewrap: string) => boolean = makesSandbox,
): LinuxSandbox | LinuxSandboxMissing => {
  const own = carried === undefined ? undefined : executableOf(NodePath.join(carried, "bwrap"), {});
  const system = executableOf("bwrap", {
    PATH: `${environment.PATH ?? ""}:/usr/bin:/bin:/usr/local/bin`,
  });
  const candidates = [own, system].filter((path) => path !== undefined);
  if (candidates.length === 0) {
    return {
      reason: "sandboxMissing",
      missing:
        "This copy of DoeDesk lacks the program that keeps an AI tool inside its copy on Linux. Install DoeDesk again.",
    };
  }
  const bubblewrap = candidates.find(works);
  if (bubblewrap === undefined) {
    return {
      reason: "sandboxBlocked",
      missing:
        "This computer does not allow the protection that keeps an AI tool inside its copy. Ubuntu 24.04 forbids it unless an administrator allows it.",
    };
  }
  const forwarder =
    carried === undefined
      ? undefined
      : executableOf(NodePath.join(carried, "doedesk-forwarder"), {});
  const join = (...folders: ReadonlyArray<string | undefined>): string =>
    folders.filter((folder) => folder !== undefined && folder !== "").join(NodePath.delimiter);
  return {
    bubblewrap,
    ...(forwarder === undefined ? {} : { forwarder }),
    path: (path) =>
      carried === undefined
        ? (path ?? "")
        : bubblewrap === own
          ? join(carried, path)
          : join(path, carried),
  };
};

/**
 * The folder the person keeps this account in when it is not the usual one in their home. The
 * variable as the app gives it may already name the program's home here: then the usual one.
 */
const movedFolderOf = (
  tool: ConfinedTool,
  environment: Environment,
  home: string,
): string | undefined => {
  const named = tool.ownFolder === undefined ? undefined : environment[tool.ownFolder.variable];
  return named === undefined || named === "" || named.startsWith(`${home}${NodePath.sep}`)
    ? undefined
    : named;
};

/**
 * macOS: copies the tool's named reusable customization entries (settings, instructions, skills,
 * plugins) into the chat's isolated home. Host `.claude` is never mounted, so past chats stay out
 * and writes stay inside the chat's copy.
 */
const copyOwnFolderLoaded = (
  tool: ConfinedTool,
  host: ConfinedHost,
  environment: Environment,
  home: string,
): void => {
  const described = tool.ownFolder;
  if (described === undefined || host.platform !== "darwin") return;
  const realFolder =
    movedFolderOf(tool, environment, home) ?? NodePath.join(host.home, described.inside);
  if (!NodeFS.existsSync(realFolder) || !NodeFS.statSync(realFolder).isDirectory()) return;
  const inside = NodePath.join(home, described.inside);
  NodeFS.mkdirSync(inside, { recursive: true, mode: 0o700 });
  for (const entry of described.loaded) {
    const target = NodePath.join(inside, entry);
    if (!NodeFS.existsSync(target)) copyEntry(NodePath.join(realFolder, entry), target);
  }
};

/**
 * Linux: binds the tool's folder for in-place sign-in renewal and covers every other entry with
 * the chat's own in `home` — copies of `loaded` customizations, empty placeholders for records
 * and unlisted entries. Creates missing mount points in the real folder when needed.
 */
const ownFolderOf = (
  tool: ConfinedTool,
  host: ConfinedHost,
  environment: Environment,
  home: string,
): Confinement["own"] => {
  const described = tool.ownFolder;
  if (described === undefined || host.platform !== "linux") return undefined;
  const realFolder =
    movedFolderOf(tool, environment, home) ?? NodePath.join(host.home, described.inside);
  if (!NodeFS.existsSync(realFolder) || !NodeFS.statSync(realFolder).isDirectory()) {
    return undefined;
  }
  const inside = NodePath.join(home, described.inside);
  NodeFS.mkdirSync(inside, { recursive: true, mode: 0o700 });
  const loaded = new Set(described.loaded);
  const covered = [
    ...new Set([
      ...Object.keys(described.folder.records).filter(
        (name) => !name.endsWith("*") && !name.includes("/"),
      ),
      ...described.loaded,
      ...NodeFS.readdirSync(realFolder),
    ]),
  ].filter((entry) => !described.signIn.includes(entry));
  const laid: Array<string> = [];
  for (const entry of covered) {
    const there = NodePath.join(realFolder, entry);
    const ours = NodePath.join(inside, entry);
    const found = NodeFS.lstatSync(there, { throwIfNoEntry: false });
    // A link cannot be covered (the mount would land where it points). Its end is outside the
    // sandbox, so only the path it names is seen.
    if (found?.isSymbolicLink() === true) continue;
    const isFile = found === undefined ? NodePath.extname(entry) !== "" : !found.isDirectory();
    const empty = entry.endsWith(".json") ? "{}" : "";
    if (found !== undefined && loaded.has(entry)) {
      if (!NodeFS.existsSync(ours)) {
        const copied = copyEntry(there, ours);
        if (!copied) {
          if (isFile) NodeFS.writeFileSync(ours, empty, { mode: 0o600 });
          else NodeFS.mkdirSync(ours, { recursive: true, mode: 0o700 });
        }
      }
    } else if (isFile) {
      if (found === undefined) NodeFS.writeFileSync(there, empty, { mode: 0o600 });
      if (!NodeFS.existsSync(ours)) NodeFS.writeFileSync(ours, empty, { mode: 0o600 });
    } else {
      NodeFS.mkdirSync(there, { recursive: true, mode: 0o700 });
      NodeFS.mkdirSync(ours, { recursive: true, mode: 0o700 });
    }
    laid.push(entry);
  }
  return { real: realFolder, inside: described.inside, covered: laid };
};

/**
 * The person's keychains, which the program reaches in place, and a search list in the program's
 * home that names them: the Keychain finds its files by the home folder's preferences.
 */
const keychainsOf = (host: ConfinedHost, home: string): ReadonlyArray<string> => {
  const security = "/usr/bin/security";
  const files =
    host.keychains ??
    NodeChildProcess.execFileSync(security, ["list-keychains", "-d", "user"], {
      encoding: "utf8",
      env: { HOME: host.home, PATH: "/usr/bin:/bin" },
      timeout: 10_000,
    })
      .split("\n")
      .map((line) => line.trim().replace(/^"|"$/gu, ""))
      .filter((file) => file !== "");
  const own = files.filter((file) => file.startsWith(`${host.home}${NodePath.sep}`));
  // `security` writes the list there only when the folder is there.
  NodeFS.mkdirSync(NodePath.join(home, "Library", "Preferences"), { recursive: true, mode: 0o700 });
  NodeChildProcess.execFileSync(security, ["list-keychains", "-d", "user", "-s", ...own], {
    env: { HOME: home, PATH: "/usr/bin:/bin" },
    stdio: "ignore",
    timeout: 10_000,
  });
  return [...new Set(own.map((file) => NodePath.dirname(file)))];
};

const CLAUDE_SIGN_IN = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"];

const loginKeychainEntry =
  (host: ConfinedHost) =>
  (service: string): string | undefined => {
    try {
      return NodeChildProcess.execFileSync(
        "/usr/bin/security",
        ["find-generic-password", "-a", NodeOS.userInfo().username, "-s", service, "-w"],
        {
          encoding: "utf8",
          env: { HOME: host.home, PATH: "/usr/bin:/bin" },
          stdio: ["ignore", "pipe", "ignore"],
          timeout: 10_000,
        },
      ).trim();
    } catch {
      return undefined;
    }
  };

/**
 * macOS: a moved Claude folder's sign-in, read outside the sandbox and handed in as a token, as
 * on Windows. Claude Code 2.1.333 files it in the Keychain under "Claude Code-credentials-" and
 * the first 8 hex digits of the SHA-256 of the folder's path, which it cannot name inside.
 */
const movedClaudeSignIn = (
  folder: string,
  environment: Environment,
  host: ConfinedHost,
): Readonly<Record<string, string>> => {
  if (CLAUDE_SIGN_IN.some((name) => (environment[name] ?? "") !== "")) return {};
  const digest = NodeCrypto.createHash("sha256").update(folder.normalize("NFC")).digest("hex");
  const entry = (host.keychainEntry ?? loginKeychainEntry(host))(
    `Claude Code-credentials-${digest.slice(0, 8)}`,
  );
  let token: unknown;
  let expires: unknown;
  try {
    const stored = JSON.parse(entry ?? "") as {
      readonly claudeAiOauth?: { readonly accessToken?: unknown; readonly expiresAt?: unknown };
    };
    token = stored.claudeAiOauth?.accessToken;
    expires = stored.claudeAiOauth?.expiresAt;
  } catch {
    token = undefined;
  }
  if (typeof token !== "string" || token === "") {
    throw new SandboxUnavailableError(
      "This Claude account is not signed in on this computer. Open Claude Code with this account, sign in, and try again.",
    );
  }
  if (typeof expires === "number" && expires < Date.now() + 60_000) {
    throw new SandboxUnavailableError(
      "This Claude account's sign-in has to be renewed before a Masked or Redacted chat can use it. Open Claude Code with this account once, then try again.",
    );
  }
  return { CLAUDE_CODE_OAUTH_TOKEN: token };
};

export const startConfined = async (input: {
  readonly tool: ConfinedTool;
  readonly place: CopyPlace;
  /** The program as the app would start it with no confinement, and the environment it would get. */
  readonly program: {
    readonly command: string;
    readonly args: ReadonlyArray<string>;
    readonly environment: Environment;
  };
  /** The app's own servers on this computer that the program calls. */
  readonly localPorts?: ReadonlyArray<number>;
  /** Ports the program opens that the app calls. */
  readonly listenPorts?: ReadonlyArray<number>;
  readonly host: ConfinedHost;
  /** Where the tunnel connects a checked address to. Tests point it at a server of their own. */
  readonly connect?: (address: string, port: number) => NodeNet.Socket;
}): Promise<ConfinedStart> => {
  const { tool, place, program, host } = input;
  const executable = executableOf(program.command, program.environment);
  if (executable === undefined) {
    throw new SandboxUnavailableError(`The program "${program.command}" was not found.`);
  }
  // Beside the copy, so it is the chat's own and is removed with the copy.
  const chat = NodePath.dirname(place.work);
  const home = NodePath.join(chat, "h");
  const sockets = NodePath.join(chat, "s");
  const inKeychain = tool.keychain === true && host.platform === "darwin";
  const moved = inKeychain ? movedFolderOf(tool, program.environment, home) : undefined;
  // Before anything is laid out: an account that is not signed in starts nothing.
  const movedSignIn =
    moved === undefined ? undefined : movedClaudeSignIn(moved, program.environment, host);
  NodeFS.mkdirSync(home, { recursive: true, mode: 0o700 });
  NodeFS.rmSync(sockets, { recursive: true, force: true });
  NodeFS.mkdirSync(sockets, { mode: 0o700 });

  // One copy of a folder, however often it is named: by a variable, by an option, or both.
  const folders = new Map<string, string>();
  const carriedFolder = (folder: string): string => {
    const known = folders.get(folder);
    if (known !== undefined) return known;
    const target = NodePath.join(home, ".carried", `${folders.size}-${NodePath.basename(folder)}`);
    carryFolder(folder, target, tool.carriedFiles);
    const copy = NodeFS.realpathSync(target);
    folders.set(folder, copy);
    return copy;
  };
  const isFolder = (path: string | undefined): path is string =>
    path !== undefined && NodeFS.existsSync(path) && NodeFS.statSync(path).isDirectory();
  const carried: Record<string, string> = {};
  for (const name of tool.carries ?? []) {
    const folder = program.environment[name];
    if (isFolder(folder)) carried[name] = carriedFolder(folder);
  }
  for (const file of tool.signIn ?? []) {
    const source = NodePath.join(host.home, file);
    if (!NodeFS.existsSync(source) || !NodeFS.statSync(source).isFile()) continue;
    const target = NodePath.join(home, file);
    NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true, mode: 0o700 });
    NodeFS.copyFileSync(source, target);
    NodeFS.chmodSync(target, 0o600);
  }
  // A folder the program is pointed at in its home is there before it starts (Codex will not).
  for (const value of Object.values(tool.environment?.(NodeFS.realpathSync(home)) ?? {})) {
    if (value.startsWith(`${NodeFS.realpathSync(home)}${NodePath.sep}`)) {
      NodeFS.mkdirSync(value, { recursive: true, mode: 0o700 });
    }
  }
  const onLinux = host.platform === "linux";
  copyOwnFolderLoaded(tool, host, program.environment, home);
  const own = ownFolderOf(tool, host, program.environment, home);
  // A moved account is handed its token, so its sandbox opens no Keychain.
  const keychains = inKeychain && movedSignIn === undefined ? keychainsOf(host, home) : [];
  const confinedTool = movedSignIn === undefined ? tool : { ...tool, keychain: false };

  // A file the app hands the program by an option lies in the app's own folders.
  const options = tool.fileOptions ?? [];
  const given = new Map<string, string>();
  const folderOptions = tool.folderOptions ?? [];
  const givenArgs = program.args;
  const args = givenArgs.map((arg, at) => {
    if (at > 0 && folderOptions.includes(givenArgs[at - 1] ?? "") && isFolder(arg)) {
      return carriedFolder(arg);
    }
    if (at === 0 || !options.includes(givenArgs[at - 1] ?? "")) return arg;
    if (!NodeFS.existsSync(arg) || !NodeFS.statSync(arg).isFile()) return arg;
    const target = NodePath.join(home, ".given", `${at}-${NodePath.basename(arg)}`);
    NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true, mode: 0o700 });
    NodeFS.copyFileSync(arg, target);
    given.set(arg, NodeFS.realpathSync(target));
    return NodeFS.realpathSync(target);
  });
  // A variable that names the same file names its copy.
  const variables = Object.fromEntries(
    Object.entries(kept(tool, program.environment)).map(([name, value]) => [
      name,
      given.get(value) ?? value,
    ]),
  );

  const interpreter = interpreterOf(executable, program.environment);
  const standalone = tool.standalone === true && interpreter === undefined;
  const programFolders = standalone
    ? []
    : [
        ...new Set([
          ...programFoldersOf(executable),
          ...(interpreter === undefined ? [] : programFoldersOf(interpreter)),
        ]),
      ];
  const tunnel = await startTunnel({
    ...(onLinux ? { socket: NodePath.join(sockets, "tunnel") } : {}),
    ...(input.connect === undefined ? {} : { connect: input.connect }),
  });
  let stopPorts = (): void => {};
  try {
    const confinement: Confinement = {
      place,
      home,
      programFolders,
      ...(standalone ? { programFiles: [executable] } : {}),
      tunnel: tunnel.socket === undefined ? { port: tunnel.port } : { socket: tunnel.socket },
      environment: { ...variables, ...carried, ...movedSignIn },
      ...(input.localPorts === undefined ? {} : { localPorts: input.localPorts }),
      ...(input.listenPorts === undefined ? {} : { listenPorts: input.listenPorts }),
      ...(own === undefined ? {} : { own }),
      ...(keychains.length === 0 ? {} : { keychains }),
    };
    // By its real path: macOS refuses to start a program through a link it does not open.
    const command = confinedCommand(
      confinedTool,
      confinement,
      { command: standalone ? NodeFS.realpathSync(executable) : executable, args },
      host,
    );
    if (onLinux) stopPorts = await carryPorts(confinement);
    return {
      ...command,
      tunnel,
      inherited: (environment) => {
        const given = kept(tool, environment);
        for (const name of tool.drops?.(host.platform) ?? []) delete given[name];
        return given;
      },
      close: async () => {
        stopPorts();
        await tunnel.close();
      },
    };
  } catch (cause) {
    stopPorts();
    await tunnel.close();
    throw cause;
  }
};
