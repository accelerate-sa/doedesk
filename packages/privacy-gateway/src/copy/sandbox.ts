import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { assertConfinable, type CopyPlace, CopyPlaceError } from "./confinement.ts";

/**
 * Confinement for a program with no sandbox of its own to set: the app starts it inside one it
 * writes itself. The program reads the copy, its program files and a home made for it, and
 * reaches its vendor through `startTunnel`. A program is added by describing it (`ConfinedTool`).
 */

/** What one program needs. Everything not named here is refused. */
export interface ConfinedTool {
  readonly name: string;
  /**
   * Hosts the program itself has to reach: its vendor's. A name also allows its subdomains. A
   * command the program runs can reach the same hosts and nothing else, since the operating
   * system cannot tell the two apart.
   */
  readonly hosts: ReadonlyArray<string>;
  /** Variables that point the program at its files, given the home made for it. */
  readonly environment?: (home: string) => Readonly<Record<string, string>>;
  /**
   * macOS services beyond the base list, by Mach name. The Keychain is one
   * (`com.apple.SecurityServer`), and opens it to every command the program runs as well.
   */
  readonly services?: ReadonlyArray<string>;
}

export interface Confinement {
  readonly place: CopyPlace;
  /**
   * A home folder of the program's own, at a path that names nobody. The person's home folder is
   * closed whole: their other chats, skills, rules and MCP settings are in no copy.
   */
  readonly home: string;
  /** Folders the program is installed in. See `programFoldersOf`. */
  readonly programFolders: ReadonlyArray<string>;
  /** Where the tunnel listens: the only way to the network. See `startTunnel`. */
  readonly tunnel: { readonly port: number } | { readonly socket: string };
  /** Other ports on this computer the program may call: the app's own MCP server. */
  readonly localPorts?: ReadonlyArray<number>;
  /** True when the app talks to the program over a port the program opens, as OpenCode's server. */
  readonly listens?: boolean;
}

/** This operating system cannot confine a program to the standard. Written for the person. */
export class SandboxUnavailableError extends Error {
  override readonly name = "SandboxUnavailableError";
}

/** What this confinement does not cover, each a stated limit and none a silent one. */
export const SANDBOX_UNCOVERED_ROUTES: ReadonlyArray<{
  readonly route: string;
  readonly why: string;
}> = [
  {
    route: "Windows",
    why: "No sandbox is built for Windows. The app starts no Masked or Redacted chat with such an agent there.",
  },
  {
    route: "the vendor's hosts, from a command",
    why: "The operating system cannot tell the program from a command it runs, so a command reaches the hosts the program does and no other. What it could send there is de-identified.",
  },
  {
    route: "the program's own sign-in, from a command",
    why: "The sign-in lies in the home made for the program, which a command can read. It can leave only for the vendor that issued it.",
  },
  {
    route: "the account name and this computer's name",
    why: "A command can ask the system for both. They name the subscriber to the company that sold the subscription, not a client.",
  },
  {
    route: "MCP servers the person set up, and their skills and rules",
    why: "They are not in the home made for the program, so the program does not load them. An MCP server it is given runs inside the sandbox with it.",
  },
];

export interface ConfinedCommand {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  /** The whole environment of the program. The app's own is not passed on: it holds keys. */
  readonly environment: Readonly<Record<string, string>>;
  readonly cwd: string;
}

const real = (path: string): string => {
  try {
    return NodeFS.realpathSync(path);
  } catch {
    return NodePath.resolve(path);
  }
};

const isUnder = (root: string, path: string): boolean => {
  const relative = NodePath.relative(root, path);
  return relative === "" || (!relative.startsWith("..") && !NodePath.isAbsolute(relative));
};

/**
 * Where a program is installed: the folder of its executable as it is named and as it resolves,
 * and the package it belongs to when it is a script of one. A folder that would open the home
 * folder is refused by `confinedCommand`.
 */
export const programFoldersOf = (executable: string): ReadonlyArray<string> => {
  const resolvedPath = real(executable);
  const folders = new Set([NodePath.dirname(NodePath.resolve(executable))]);
  let folder = NodePath.dirname(resolvedPath);
  folders.add(folder);
  // Only inside an installed package: a `package.json` in the home folder is no program's.
  const packaged = resolvedPath.includes(`${NodePath.sep}node_modules${NodePath.sep}`);
  for (let depth = 0; packaged && depth < 4; depth += 1) {
    if (NodeFS.existsSync(NodePath.join(folder, "package.json"))) {
      folders.add(folder);
      break;
    }
    folder = NodePath.dirname(folder);
  }
  return [...folders].map(real);
};

/** A home folder for one program under the app's neutral root, the user's alone. */
export const toolHome = (root: string, tool: ConfinedTool): string => {
  const home = NodePath.join(root, "homes", tool.name);
  NodeFS.mkdirSync(home, { recursive: true, mode: 0o700 });
  return home;
};

/**
 * System folders a confined program reads on macOS. `/Library`, `/opt` and `/Applications` are
 * programs and their support files; a person's folder there is refused by `assertConfinable`.
 */
const MAC_SYSTEM: ReadonlyArray<string> = [
  "/usr",
  "/bin",
  "/sbin",
  "/System",
  "/Library",
  "/opt",
  "/Applications",
  "/private/etc",
  "/private/var/db/timezone",
  "/private/var/db/dyld",
  "/private/var/select",
];

/** Inside the system folders, and no program: the data of services such as a database. */
const MAC_SYSTEM_CLOSED: ReadonlyArray<string> = [
  "/opt/homebrew/var",
  "/usr/local/var",
  "/Library/Keychains",
];

/**
 * Services every program needs to start: user lookup, logging, certificate checks. None reads a
 * file for its caller, shows a window, or reaches the clipboard, Finder or Spotlight.
 */
const MAC_SERVICES: ReadonlyArray<string> = [
  "com.apple.system.opendirectoryd.libinfo",
  "com.apple.system.notification_center",
  "com.apple.system.logger",
  "com.apple.logd",
  "com.apple.diagnosticd",
  "com.apple.trustd.agent",
  "com.apple.bsd.dirhelper",
];

const DEVICES: ReadonlyArray<string> = ["/dev/null", "/dev/zero", "/dev/random", "/dev/urandom"];

const quoted = (text: string): string => `"${text.replace(/[\\"]/gu, "\\$&")}"`;
const subpaths = (paths: ReadonlyArray<string>): string =>
  paths.map((path) => `(subpath ${quoted(path)})`).join(" ");
const literals = (paths: ReadonlyArray<string>): string =>
  paths.map((path) => `(literal ${quoted(path)})`).join(" ");

/** Every folder above the given ones: a program has to pass through them, not list them. */
const ancestorsOf = (paths: ReadonlyArray<string>): ReadonlyArray<string> => {
  const above = new Set<string>();
  for (const path of paths) {
    for (let at = NodePath.dirname(path); !above.has(at); at = NodePath.dirname(at)) {
      above.add(at);
      if (at === NodePath.dirname(at)) break;
    }
  }
  return [...above];
};

/**
 * The Seatbelt profile. It starts from nothing allowed, so what is missing from it is refused:
 * the home folder, `/Users`, `/Volumes`, the shared temp folders, the terminal the app was
 * started from, every service not listed, and every host and port but the tunnel's.
 */
export const seatbeltProfile = (tool: ConfinedTool, confinement: Confinement): string => {
  if (!("port" in confinement.tunnel)) {
    throw new SandboxUnavailableError("On macOS the tunnel listens on a port.");
  }
  const { place, home } = confinement;
  const written = [place.work, place.temp, home].map(real);
  const read = [...MAC_SYSTEM, ...written, ...confinement.programFolders.map(real)];
  const ports = [confinement.tunnel.port, ...(confinement.localPorts ?? [])];
  return [
    "(version 1)",
    "(deny default)",
    "(allow process-fork)",
    "(allow process-exec)",
    "(allow signal (target same-sandbox))",
    "(allow process-info* (target same-sandbox))",
    "(allow sysctl-read)",
    "(allow ipc-posix-sem)",
    `(allow file-read* (literal "/") ${subpaths(read)})`,
    `(allow file-read-metadata ${literals(ancestorsOf(read))})`,
    `(deny file-read* ${subpaths(MAC_SYSTEM_CLOSED)})`,
    `(allow file-write* ${subpaths(written)})`,
    `(allow file-read* file-write-data file-ioctl ${literals(DEVICES)} (subpath "/dev/fd"))`,
    // A terminal the program opens itself. Not `/dev/tty`: typing into the app's own terminal
    // would run a command outside the sandbox.
    "(allow pseudo-tty)",
    '(allow file-read* file-write* file-ioctl (literal "/dev/ptmx"))',
    '(allow file-read* file-write* file-ioctl (require-all (regex #"^/dev/ttys[0-9]+$") (extension "com.apple.sandbox.pty")))',
    `(allow mach-lookup ${[...MAC_SERVICES, ...(tool.services ?? [])]
      .map((name) => `(global-name ${quoted(name)})`)
      .join(" ")})`,
    `(allow network-outbound ${ports.map((port) => `(remote tcp "localhost:${port}")`).join(" ")})`,
    ...(confinement.listens === true
      ? ['(allow network-bind network-inbound (local tcp "localhost:*"))']
      : []),
  ].join("\n");
};

const FORWARDER = NodeURL.fileURLToPath(new URL("./sandboxForwarder.mjs", import.meta.url));
/** Where the tunnel is heard inside the Linux sandbox, which has a network of its own. */
const LINUX_TUNNEL_PORT = 3128;
const LINUX_SOCKET = "/run/doedesk-tunnel";

/** System folders a confined program reads on Linux. */
const LINUX_SYSTEM: ReadonlyArray<string> = [
  "/usr",
  "/bin",
  "/sbin",
  "/lib",
  "/lib32",
  "/lib64",
  "/etc",
  "/opt",
];

/**
 * Arguments for bubblewrap. The program gets a file system that holds only what is bound here,
 * and a network that holds only its own loopback, where `sandboxForwarder.mjs` passes the
 * tunnel's port on to a socket outside. No setting of the program is involved.
 */
export const bubblewrapArguments = (
  confinement: Confinement,
  /** A Node.js to run the forwarder with, readable inside. */
  node: string,
): ReadonlyArray<string> => {
  if (!("socket" in confinement.tunnel)) {
    throw new SandboxUnavailableError("On Linux the tunnel listens on a socket.");
  }
  const { place, home } = confinement;
  const system = LINUX_SYSTEM.filter((path) => NodeFS.existsSync(path));
  const programs = [
    ...new Set([
      ...confinement.programFolders.map(real),
      ...programFoldersOf(node),
      NodePath.dirname(FORWARDER),
    ]),
  ].filter((folder) => !system.some((root) => isUnder(root, folder)));
  return [
    "--unshare-all",
    "--die-with-parent",
    // No controlling terminal: typing into the app's own would run a command outside.
    "--new-session",
    ...system.flatMap((path) => ["--ro-bind", path, path]),
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--tmpfs",
    "/tmp",
    "--tmpfs",
    "/run",
    ...programs.flatMap((folder) => ["--ro-bind", folder, folder]),
    ...[place.work, place.temp, home].flatMap((folder) => ["--bind", real(folder), real(folder)]),
    "--bind",
    confinement.tunnel.socket,
    LINUX_SOCKET,
    "--chdir",
    real(place.work),
    "--",
    node,
    FORWARDER,
    LINUX_SOCKET,
    String(LINUX_TUNNEL_PORT),
  ];
};

const SYSTEM_PATH = [
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
  "/usr/sbin",
  "/sbin",
];

const assertPlaced = (confinement: Confinement, personHome: string): void => {
  const { place } = confinement;
  assertConfinable(place, personHome);
  const closed = [real(place.real), real(personHome)];
  const opened = [...confinement.programFolders, confinement.home, place.work, place.temp].map(
    real,
  );
  // Opening a folder opens everything in it: none may hold the person's folder or home folder.
  if (opened.some((folder) => closed.some((path) => isUnder(folder, path)))) {
    throw new CopyPlaceError(
      "The agent's own programs are installed in a folder that holds the person's files.",
    );
  }
  for (const folder of [confinement.home, place.work, place.temp].map(real)) {
    if (isUnder(real(personHome), folder)) {
      throw new CopyPlaceError("The copy and the agent's home lie in the person's home folder.");
    }
  }
};

/**
 * The command that starts a program confined. Throws where this operating system has no sandbox
 * that meets the standard: the caller says "not supported here" and starts nothing.
 */
export const confinedCommand = (
  tool: ConfinedTool,
  confinement: Confinement,
  program: { readonly command: string; readonly args: ReadonlyArray<string> },
  host: {
    readonly platform: string;
    readonly home?: string;
    /** Linux: the bubblewrap program and a Node.js for the forwarder. */
    readonly bubblewrap?: string;
    readonly node?: string;
  },
): ConfinedCommand => {
  assertPlaced(confinement, host.home ?? NodeOS.homedir());
  const proxy = `http://127.0.0.1:${
    "port" in confinement.tunnel ? confinement.tunnel.port : LINUX_TUNNEL_PORT
  }`;
  const environment = {
    HOME: confinement.home,
    TMPDIR: confinement.place.temp,
    PATH: [
      ...new Set([
        ...confinement.programFolders,
        ...confinement.programFolders.map((folder) => NodePath.join(folder, "bin")),
        ...SYSTEM_PATH,
      ]),
    ].join(":"),
    LANG: "en_US.UTF-8",
    TERM: "dumb",
    // Every usual spelling: a program that reads none of them reaches nothing at all.
    HTTPS_PROXY: proxy,
    https_proxy: proxy,
    HTTP_PROXY: proxy,
    http_proxy: proxy,
    ALL_PROXY: proxy,
    all_proxy: proxy,
    NODE_USE_ENV_PROXY: "1",
    ...tool.environment?.(confinement.home),
  };
  const cwd = real(confinement.place.work);
  if (host.platform === "darwin") {
    return {
      command: "/usr/bin/sandbox-exec",
      args: ["-p", seatbeltProfile(tool, confinement), program.command, ...program.args],
      environment,
      cwd,
    };
  }
  if (host.platform === "linux") {
    if ((confinement.localPorts ?? []).length > 0 || confinement.listens === true) {
      // The Linux sandbox has a network of its own: a port of this computer is not in it yet.
      throw new SandboxUnavailableError("This agent cannot be confined on Linux yet.");
    }
    if (host.bubblewrap === undefined || host.node === undefined) {
      throw new SandboxUnavailableError(
        "Masked and Redacted chats with this agent need bubblewrap on Linux. Install the bubblewrap package and try again.",
      );
    }
    return {
      command: host.bubblewrap,
      args: [...bubblewrapArguments(confinement, host.node), program.command, ...program.args],
      environment,
      cwd,
    };
  }
  throw new SandboxUnavailableError(
    "Masked and Redacted chats with this agent are not supported on Windows yet. Use Claude or Codex for them, or run this chat Unmasked.",
  );
};
