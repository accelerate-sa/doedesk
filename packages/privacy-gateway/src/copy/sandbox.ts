import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assertConfinable, type CopyPlace, CopyPlaceError } from "./confinement.ts";
import { SANDBOX_FORWARDER } from "./sandboxForwarder.ts";
import type { ToolFolder } from "./records.ts";

/**
 * Confinement for a program with no sandbox of its own to set: the app starts it inside one it
 * writes itself. The program reads the copy, its program files and a home made for it, and
 * reaches the internet through `startTunnel`. A program is added by describing it (`ConfinedTool`).
 */

/** What one program needs. Everything not named here is refused. */
export interface ConfinedTool {
  readonly name: string;
  /** Variables that point the program at its files, given the home made for it. */
  readonly environment?: (home: string) => Readonly<Record<string, string>>;
  /**
   * macOS services beyond the base list, by Mach name. The Keychain is one
   * (`com.apple.SecurityServer`), and opens it to every command the program runs as well.
   */
  readonly services?: ReadonlyArray<string>;
  /**
   * The program is one file that needs nothing beside it: only that file is opened. A script in
   * its place (an install through a package manager) is opened with its folders as any other.
   */
  readonly standalone?: boolean;
  /** The program opens ports of its own on this computer, for its own parts to talk over. */
  readonly listens?: boolean;
  /**
   * Variables the program is given by the app that it keeps: its key, its switches. A name
   * ending in `*` keeps every variable that starts so. Nothing else of the app's is passed on.
   */
  readonly keeps?: ReadonlyArray<string>;
  /**
   * Variables that name a folder of the program's own settings and sign-in, kept by the app
   * outside the person's home. Each folder is copied into the home made for the program and the
   * variable is pointed at the copy.
   */
  readonly carries?: ReadonlyArray<string>;
  /**
   * Options whose value is a file the app wrote for the program, outside the copy: each file is
   * copied into the home made for the program and the option is pointed at the copy.
   */
  readonly fileOptions?: ReadonlyArray<string>;
  /** The same for an option whose value is a folder of the program's own, as `carries` is. */
  readonly folderOptions?: ReadonlyArray<string>;
  /**
   * The files of a carried folder that are copied, by their path in it; nothing else of it is.
   * Unset, the whole folder is copied. A folder that also keeps past chats names only its
   * sign-in and settings here: past chats hold real contents.
   */
  readonly carriedFiles?: ReadonlyArray<string>;
  /**
   * Where the program keeps its sign-in under the person's home folder, as files. Each is copied
   * to the same place in the home made for it. A program whose sign-in is in the Keychain has
   * none to copy, and is not confined until it is given one in a file.
   */
  readonly signIn?: ReadonlyArray<string>;
  /**
   * Linux: the tool's own folder, bound in place so that it renews its sign-in there under its
   * own lock, as it does outside DoeDesk. Every other entry is covered by the chat's own: its
   * settings, skills and records of past chats are read and written nowhere but the chat's home.
   * On macOS the folder is not reached: the sign-in is in the Keychain (`keychain`).
   */
  readonly ownFolder?: {
    /** The variable that names it when the person moved it. */
    readonly variable: string;
    /** Where the program looks for it, relative to its home: by default, the person's too. */
    readonly inside: string;
    readonly folder: ToolFolder;
    /** Its sign-in and the locks it renews it under: the only entries reached in place. */
    readonly signIn: ReadonlyArray<string>;
    /**
     * What it loads outside a copy, covered even when the person has none, so that no command
     * can plant one to run or instruct it there later. Its records are covered so too.
     */
    readonly loaded: ReadonlyArray<string>;
  };
  /**
   * macOS: the program keeps its sign-in in the login Keychain and reaches it in place, to read
   * and to renew it. A command it runs reaches the Keychain too.
   */
  readonly keychain?: boolean;
  /** Variables the program is given by the app (`keeps`) that it must not get on this system. */
  readonly drops?: (platform: string) => ReadonlyArray<string>;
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
  /**
   * A program that is one file is opened as that file alone: the folder it lies in (a `bin` of
   * the person's own) may hold other things.
   */
  readonly programFiles?: ReadonlyArray<string>;
  /** Where the tunnel listens: the only way to the network. See `startTunnel`. */
  readonly tunnel: { readonly port: number } | { readonly socket: string };
  /** Other ports on this computer the program may call: the app's own MCP server. */
  readonly localPorts?: ReadonlyArray<number>;
  /** Variables of the program's own that the app gives it. See `ConfinedTool.keeps`. */
  readonly environment?: Readonly<Record<string, string>>;
  /** Ports the program opens that the app calls, as OpenCode's server. */
  readonly listenPorts?: ReadonlyArray<number>;
  /**
   * Linux: the tool's own folder in place (`ConfinedTool.ownFolder`), `real` where it lies,
   * `inside` where the program finds it, and `covered` its entries the chat's own lie over.
   */
  readonly own?: {
    readonly real: string;
    readonly inside: string;
    readonly covered: ReadonlyArray<string>;
  };
  /** macOS: the folders of the login Keychain, opened for reading and writing. */
  readonly keychains?: ReadonlyArray<string>;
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
    route: "the public internet, from a command",
    why: "A command reaches any public host through the tunnel, as the program does. What it could send there is de-identified. This computer and the local network stay closed.",
  },
  {
    route: "the program's own sign-in, from a command",
    why: "The sign-in lies in the home made for the program, which a command can read, and the internet is open to it.",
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
  for (let depth = 0; depth < (packaged ? 4 : 0); depth += 1) {
    if (NodeFS.existsSync(NodePath.join(folder, "package.json"))) {
      folders.add(folder);
      break;
    }
    folder = NodePath.dirname(folder);
  }
  // The packages it was installed with lie beside it (measured: Pi loads `jiti` from there).
  const marker = `${NodePath.sep}node_modules${NodePath.sep}`;
  if (packaged)
    folders.add(resolvedPath.slice(0, resolvedPath.indexOf(marker) + marker.length - 1));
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
  // Where Apple's developer tools (`git`, `make`, `cc`) find the active Xcode or Command Line Tools.
  "/private/var/db/xcode_select_link",
];

/**
 * Links to system folders that tools name: `/etc/ssl/cert.pem` for curl's certificates, and
 * `/var/select/developer_dir`, which Apple's `git` and other developer tools read to start.
 */
const MAC_SYSTEM_LINKS: ReadonlyArray<string> = ["/etc", "/var"];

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
export const seatbeltProfile = (
  tool: ConfinedTool,
  confinement: Confinement,
  /** The person's own toolchains, read and never written (`toolchainsOf`). */
  toolchainFolders: ReadonlyArray<string> = [],
): string => {
  if (!("port" in confinement.tunnel)) {
    throw new SandboxUnavailableError("On macOS the tunnel listens on a port.");
  }
  const { place, home } = confinement;
  const written = [place.work, place.temp, home].map(real);
  const read = [
    ...MAC_SYSTEM,
    ...written,
    ...confinement.programFolders.map(real),
    ...toolchainFolders,
  ];
  const files = (confinement.programFiles ?? []).flatMap((file) => [
    ...new Set([NodePath.resolve(file), real(file)]),
  ]);
  const ports = [confinement.tunnel.port, ...(confinement.localPorts ?? [])];
  // In place: the Keychain, with its real path too.
  const inPlace = (confinement.keychains ?? []).flatMap((path) => [
    ...new Set([NodePath.resolve(path), real(path)]),
  ]);
  const services = [
    ...MAC_SERVICES,
    ...(tool.services ?? []),
    // The Keychain's service, through which `security` reads and writes an entry.
    ...(tool.keychain === true ? ["com.apple.SecurityServer"] : []),
  ];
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
    ...(files.length === 0 ? [] : [`(allow file-read* ${literals(files)})`]),
    `(allow file-read-metadata ${literals([...ancestorsOf([...read, ...files, ...inPlace]), ...MAC_SYSTEM_LINKS])})`,
    `(deny file-read* ${subpaths(MAC_SYSTEM_CLOSED)})`,
    `(allow file-write* ${subpaths(written)})`,
    ...(inPlace.length === 0 ? [] : [`(allow file-read* file-write* ${subpaths(inPlace)})`]),
    `(allow file-read* file-write-data file-ioctl ${literals(DEVICES)} (subpath "/dev/fd"))`,
    // A terminal the program opens itself. Not `/dev/tty`: typing into the app's own terminal
    // would run a command outside the sandbox.
    "(allow pseudo-tty)",
    '(allow file-read* file-write* file-ioctl (literal "/dev/ptmx"))',
    '(allow file-read* file-write* file-ioctl (require-all (regex #"^/dev/ttys[0-9]+$") (extension "com.apple.sandbox.pty")))',
    `(allow mach-lookup ${services.map((name) => `(global-name ${quoted(name)})`).join(" ")})`,
    // The Keychain's search list, the one preference it reads: no other domain is opened.
    ...(tool.keychain === true
      ? ['(allow user-preference-read (preference-domain "com.apple.security"))']
      : []),
    `(allow network-outbound ${ports.map((port) => `(remote tcp "localhost:${port}")`).join(" ")})`,
    ...(tool.listens === true
      ? ['(allow network-bind network-inbound (local tcp "localhost:*"))']
      : (confinement.listenPorts ?? []).length > 0
        ? [
            `(allow network-bind network-inbound ${(confinement.listenPorts ?? [])
              .map((port) => `(local tcp "localhost:${port}")`)
              .join(" ")})`,
          ]
        : []),
  ].join("\n");
};

/** Where a program that is one file is found inside the Linux sandbox (`programFiles`). */
const linuxProgramPath = (file: string, at: number): string =>
  NodePath.join("/run/doedesk-programs", String(at), NodePath.basename(real(file)));

/** Where the tunnel is heard inside the Linux sandbox, which has a network of its own. */
const LINUX_TUNNEL_PORT = 3128;
const LINUX_SOCKETS = "/run/doedesk";
const LINUX_FORWARDER = "/run/doedesk-forwarder";

/** The socket a port of this computer is carried over, in the folder the tunnel's socket lies in. */
export const portSocket = (
  confinement: Confinement,
  direction: "in" | "out",
  port: number,
): string =>
  NodePath.join(
    "socket" in confinement.tunnel ? NodePath.dirname(confinement.tunnel.socket) : "",
    `${direction}-${port}`,
  );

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

/** The system's folders, and the program's and optional Node forwarder's own, as a Linux sandbox holds them read-only. */
const linuxReadOnlyFolders = (node: string | undefined, programFolders: ReadonlyArray<string>) => {
  const system = LINUX_SYSTEM.filter((path) => NodeFS.existsSync(path));
  const programs = [
    ...new Set([
      ...programFolders.map(real),
      ...(node === undefined ? [] : programFoldersOf(node)),
    ]),
  ].filter((folder) => !system.some((root) => isUnder(root, folder)));
  return { system, programs };
};

/**
 * Whether the forwarder's Node.js starts inside the sandbox, which holds only the system's
 * folders and its own. One that needs a library from elsewhere (by `LD_LIBRARY_PATH`) exits at
 * once there, and so would every chat's sandbox.
 */
export const forwarderStartsInSandbox = (
  bubblewrap: string,
  node: string,
  nodeIsElectron: boolean,
): boolean => {
  const { system, programs } = linuxReadOnlyFolders(node, []);
  const ran = NodeChildProcess.spawnSync(
    bubblewrap,
    [
      "--unshare-all",
      "--die-with-parent",
      ...system.flatMap((path) => ["--ro-bind", path, path]),
      "--proc",
      "/proc",
      "--dev",
      "/dev",
      "--tmpfs",
      "/tmp",
      ...programs.flatMap((folder) => ["--ro-bind", folder, folder]),
      ...(nodeIsElectron ? ["--setenv", "ELECTRON_RUN_AS_NODE", "1"] : []),
      "--",
      node,
      "-e",
      "0",
    ],
    { env: {}, stdio: "ignore", timeout: 30_000 },
  );
  return ran.status === 0;
};

/**
 * Arguments for bubblewrap: a file system that holds only what is bound here, and a network that
 * is its own loopback. The static `doedesk-forwarder` (or `SANDBOX_FORWARDER` on Node.js when no
 * static forwarder is carried) carries the tunnel, the app's servers (`localPorts`) and the
 * program's own (`listenPorts`) over sockets in one folder shared with the app.
 */
export const bubblewrapArguments = (
  confinement: Confinement,
  /** A Node.js to run the JS forwarder with when `staticForwarder` is not carried. */
  node?: string,
  /**
   * Set when that Node.js is the app's own Electron program, which is Node.js only while
   * `ELECTRON_RUN_AS_NODE` is set: the value the confined program is to have, or null for none.
   */
  electronRunAsNode?: { readonly forProgram: string | null },
  /** The static `doedesk-forwarder` binary carried beside `bwrap`, preferred over Node.js. */
  staticForwarder?: string,
  /** The person's own toolchains, read and never written (`toolchainsOf`). */
  toolchainFolders: ReadonlyArray<string> = [],
): ReadonlyArray<string> => {
  if (!("socket" in confinement.tunnel)) {
    throw new SandboxUnavailableError("On Linux the tunnel listens on a socket.");
  }
  if (staticForwarder === undefined && node === undefined) {
    throw new SandboxUnavailableError(
      "This copy of DoeDesk lacks the program that keeps an AI tool inside its copy on Linux. Install DoeDesk again.",
    );
  }
  const { place, home } = confinement;
  const { system, programs } = linuxReadOnlyFolders(
    staticForwarder === undefined ? node : undefined,
    confinement.programFolders,
  );
  // At a path of their own, not their real one: a program the app installed under the home
  // folder would otherwise show the names of the folders on the way to it.
  const files = (confinement.programFiles ?? []).map(
    (file, at) => [real(file), linuxProgramPath(file, at)] as const,
  );
  const sockets = NodePath.dirname(confinement.tunnel.socket);
  const tunnelSocket = NodePath.join(LINUX_SOCKETS, NodePath.basename(confinement.tunnel.socket));
  const inPorts = (confinement.localPorts ?? []).map((port) => ({
    port,
    socket: NodePath.join(LINUX_SOCKETS, `in-${port}`),
  }));
  const outPorts = (confinement.listenPorts ?? []).map((port) => ({
    port,
    socket: NodePath.join(LINUX_SOCKETS, `out-${port}`),
  }));
  const forwarderCommand =
    staticForwarder !== undefined
      ? [
          "--",
          LINUX_FORWARDER,
          "--in",
          `${LINUX_TUNNEL_PORT}:${tunnelSocket}`,
          ...inPorts.flatMap(({ port, socket }) => ["--in", `${port}:${socket}`]),
          ...outPorts.flatMap(({ port, socket }) => ["--out", `${socket}:${port}`]),
          "--",
        ]
      : [
          ...(electronRunAsNode === undefined ? [] : ["--setenv", "ELECTRON_RUN_AS_NODE", "1"]),
          "--",
          node!,
          "-e",
          SANDBOX_FORWARDER,
          // Ends Node.js's own options: the program's arguments are the program's.
          "--",
          JSON.stringify({
            tunnel: { socket: tunnelSocket, port: LINUX_TUNNEL_PORT },
            in: inPorts,
            out: outPorts,
            ...(electronRunAsNode === undefined
              ? {}
              : { environment: { ELECTRON_RUN_AS_NODE: electronRunAsNode.forProgram } }),
          }),
        ];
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
    ...toolchainFolders.flatMap((folder) => ["--ro-bind", folder, folder]),
    ...programs.flatMap((folder) => ["--ro-bind", folder, folder]),
    ...files.flatMap(([file, inside]) => ["--ro-bind", file, inside]),
    ...(staticForwarder === undefined ? [] : ["--ro-bind", real(staticForwarder), LINUX_FORWARDER]),
    ...[place.work, place.temp, home].flatMap((folder) => ["--bind", real(folder), real(folder)]),
    ...ownFolderBinds(confinement),
    "--bind",
    sockets,
    LINUX_SOCKETS,
    // The root bubblewrap makes is scratch: a write outside the folders bound above would land
    // there unseen, at a path that may stand in for the person's. Refused instead, as on macOS.
    "--remount-ro",
    "/",
    "--chdir",
    real(place.work),
    ...forwarderCommand,
  ];
};

/**
 * The tool's own folder, bound whole and in place where the program looks for it, so that it
 * renews its sign-in and takes its lock there as it does outside. Each other entry is covered by
 * the chat's own entry of that name, which the app made beside it in the home.
 */
const ownFolderBinds = (confinement: Confinement): ReadonlyArray<string> => {
  const own = confinement.own;
  if (own === undefined) return [];
  const at = NodePath.join(real(confinement.home), own.inside);
  return [
    "--bind",
    real(own.real),
    at,
    // Its source is read where the app made it, outside: the chat's own, never the person's.
    ...own.covered.flatMap((entry) => [
      "--bind",
      NodePath.join(at, entry),
      NodePath.join(at, entry),
    ]),
  ];
};

/** The program as it is named inside the Linux sandbox: a one-file program by its own path there. */
const linuxCommandOf = (confinement: Confinement, command: string): string => {
  const at = (confinement.programFiles ?? []).findIndex(
    (file) => NodePath.resolve(file) === NodePath.resolve(command) || real(file) === real(command),
  );
  return at === -1 ? command : linuxProgramPath(command, at);
};

const SYSTEM_PATH = [
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
  "/usr/sbin",
  "/sbin",
];

/**
 * Developer toolchains under the person's home: the folder opened, its folders of commands, and
 * the variable its commands find it by. Nothing else of the home is opened. Cargo is its `bin`
 * alone, since the keys of the person's registries lie beside it.
 */
const TOOLCHAINS: ReadonlyArray<{
  readonly root: string;
  readonly bins?: ReadonlyArray<string>;
  readonly variable?: string;
  /** Entries that identify this toolchain when its home path resolves through a symlink. */
  readonly markers?: ReadonlyArray<string>;
}> = [
  { root: ".local/bin", bins: [""] },
  { root: ".bun", bins: ["bin"], markers: ["bin/bun"] },
  { root: ".deno", bins: ["bin"], markers: ["bin/deno"] },
  { root: ".nvm", markers: ["nvm.sh", "versions/node"] },
  { root: ".fnm", markers: ["node-versions", "aliases"] },
  { root: ".local/share/fnm", markers: ["node-versions", "aliases"] },
  { root: ".volta", bins: ["bin"], variable: "VOLTA_HOME", markers: ["bin/volta", "tools/image"] },
  { root: ".npm-global", bins: ["bin"], markers: ["lib/node_modules"] },
  { root: ".local/share/pnpm", bins: [""], markers: ["pnpm"] },
  { root: ".cargo/bin", bins: [""], markers: ["cargo", "rustc"] },
  { root: ".rustup", variable: "RUSTUP_HOME", markers: ["toolchains", "settings.toml"] },
  { root: "go/bin", bins: [""] },
  {
    root: ".pyenv",
    bins: ["shims", "bin"],
    variable: "PYENV_ROOT",
    markers: ["shims", "bin/pyenv"],
  },
  { root: ".local/share/uv", markers: ["python", "tools"] },
  { root: ".local/share/pipx", markers: ["venvs"] },
  {
    root: ".rbenv",
    bins: ["shims", "bin"],
    variable: "RBENV_ROOT",
    markers: ["shims", "bin/rbenv"],
  },
  {
    root: ".asdf",
    bins: ["shims", "bin"],
    variable: "ASDF_DATA_DIR",
    markers: ["shims", "installs"],
  },
  {
    root: ".local/share/mise",
    bins: ["shims"],
    variable: "MISE_DATA_DIR",
    markers: ["shims", "installs"],
  },
  { root: ".sdkman", markers: ["candidates", "bin/sdkman-init.sh"] },
];

/** Nix keeps every program here and links to it from the home folder. It holds no home. */
const NIX_STORE = "/nix/store";

/** Folders already open to every confined program that may hold commands. */
const COMMAND_ROOTS: Readonly<Record<string, ReadonlyArray<string>>> = {
  darwin: ["/usr", "/bin", "/sbin", "/opt", "/Library", "/Applications"],
  linux: ["/usr", "/bin", "/sbin", "/opt"],
};

export interface Toolchains {
  /** Folders opened for reading, by their real path. None is ever written. */
  readonly folders: ReadonlyArray<string>;
  /** Folders of commands, in the order the person's own `PATH` has them. */
  readonly path: ReadonlyArray<string>;
  readonly environment: Readonly<Record<string, string>>;
}

/** A folder at this very path: a link, here or above, could lead into the person's files. */
const isFolderInPlace = (path: string): boolean => {
  try {
    return NodeFS.lstatSync(path).isDirectory() && NodeFS.realpathSync(path) === path;
  } catch {
    return false;
  }
};

/**
 * Resolve one toolchain folder. In-place directories are accepted directly; a symlinked root
 * (e.g. `~/.nvm -> /Volumes/work/.devdata/nvm`) is followed only when its real target is a
 * directory that does not enclose the home folder and carries one of that toolchain's markers.
 */
const resolveToolchainFolder = (
  path: string,
  home: string,
  markers: ReadonlyArray<string> | undefined,
): string | null => {
  if (isFolderInPlace(path)) return path;
  if (markers === undefined || markers.length === 0) return null;
  try {
    const target = NodeFS.realpathSync(path);
    if (!NodeFS.statSync(target).isDirectory()) return null;
    if (target === NodePath.dirname(target) || isUnder(target, home)) return null;
    if (!markers.some((marker) => NodeFS.existsSync(NodePath.join(target, marker)))) return null;
    return target;
  } catch {
    return null;
  }
};

/**
 * The toolchains the person installed that a confined program may run: the ones in `TOOLCHAINS`
 * that exist, and every folder of the person's `PATH` that resolves inside one of them, as the
 * active version of a version manager does, or inside a folder already open.
 */
export const toolchainsOf = (input: {
  readonly personHome: string;
  /** The `PATH` the app itself runs with. */
  readonly hostPath: string;
  readonly platform: string;
  readonly confinement: Pick<Confinement, "place" | "home">;
}): Toolchains => {
  const home = real(input.personHome);
  const { place } = input.confinement;
  const kept = [place.real, place.work, place.temp, input.confinement.home].map(real);
  const folders: Array<string> = [];
  const environment: Record<string, string> = {};
  const candidates = input.hostPath.split(":");
  for (const toolchain of TOOLCHAINS) {
    const folder = resolveToolchainFolder(
      NodePath.join(home, toolchain.root),
      home,
      toolchain.markers,
    );
    if (folder === null) continue;
    // The person's folder is closed whole, wherever it lies.
    if (kept.some((path) => isUnder(folder, path) || isUnder(path, folder))) continue;
    folders.push(folder);
    if (toolchain.variable !== undefined) environment[toolchain.variable] = folder;
    candidates.push(...(toolchain.bins ?? []).map((bin) => NodePath.join(folder, bin)));
  }
  candidates.push(NodePath.join(home, ".nix-profile", "bin"));
  const open = COMMAND_ROOTS[input.platform] ?? [];
  const path = new Set<string>();
  let nix = false;
  for (const candidate of candidates) {
    if (!NodePath.isAbsolute(candidate)) continue;
    let resolved: string;
    try {
      resolved = NodeFS.realpathSync(candidate);
      if (!NodeFS.statSync(resolved).isDirectory()) continue;
    } catch {
      continue;
    }
    const inStore = isUnder(NIX_STORE, resolved) && resolved !== NIX_STORE;
    const reached =
      inStore ||
      folders.some((folder) => isUnder(folder, resolved)) ||
      (open.some((root) => isUnder(root, resolved)) &&
        !MAC_SYSTEM_CLOSED.some((closed) => isUnder(closed, resolved)));
    if (!reached) continue;
    nix ||= inStore;
    // As it resolves: the link that led here may lie in a folder that stays closed.
    path.add(resolved);
  }
  return { folders: nix ? [...folders, NIX_STORE] : folders, path: [...path], environment };
};

const assertPlaced = (
  confinement: Confinement,
  personHome: string,
  toolchainFolders: ReadonlyArray<string>,
): void => {
  const { place } = confinement;
  assertConfinable(place, personHome);
  const closed = [real(place.real), real(personHome)];
  const opened = [
    ...confinement.programFolders,
    confinement.home,
    place.work,
    place.temp,
    ...toolchainFolders,
  ].map(real);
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
    /** The `PATH` the person's toolchains are found on: by default, the app's own. */
    readonly path?: string;
    /** Linux: the bubblewrap program, plus either the static forwarder or a Node.js for the JS one. */
    readonly bubblewrap?: string;
    readonly forwarder?: string;
    readonly node?: string;
    /** True when that Node.js is the app's own Electron program, as in an installed app. */
    readonly nodeIsElectron?: boolean;
  },
): ConfinedCommand => {
  const personHome = host.home ?? NodeOS.homedir();
  const toolchains = toolchainsOf({
    personHome,
    hostPath: host.path ?? process.env.PATH ?? "",
    platform: host.platform,
    confinement,
  });
  assertPlaced(confinement, personHome, toolchains.folders);
  const proxy = `http://127.0.0.1:${
    "port" in confinement.tunnel ? confinement.tunnel.port : LINUX_TUNNEL_PORT
  }`;
  // As they resolve: a program that walks its home from `/var` would meet a link it may not read.
  const home = real(confinement.home);
  const environment = {
    HOME: home,
    TMPDIR: real(confinement.place.temp),
    PATH: [
      ...new Set([
        ...confinement.programFolders,
        ...confinement.programFolders.map((folder) => NodePath.join(folder, "bin")),
        ...toolchains.path,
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
    // The app's own server is called directly, never through the tunnel, which refuses it.
    NO_PROXY: "127.0.0.1,localhost,::1",
    no_proxy: "127.0.0.1,localhost,::1",
    ...toolchains.environment,
    ...confinement.environment,
    ...tool.environment?.(home),
  };
  if (tool.keychain === true && host.platform === "darwin") {
    // The Keychain files a program's entry under the account name, which the program reads here.
    (environment as Record<string, string | undefined>).USER = NodeOS.userInfo().username;
  }
  for (const name of tool.drops?.(host.platform) ?? []) {
    delete (environment as Record<string, string | undefined>)[name];
  }
  const cwd = real(confinement.place.work);
  if (host.platform === "darwin") {
    return {
      command: "/usr/bin/sandbox-exec",
      args: [
        "-p",
        seatbeltProfile(tool, confinement, toolchains.folders),
        program.command,
        ...program.args,
      ],
      // Apple's developer tools (`git`) keep a cache in the user's own temp folder, which is
      // closed; this one is the chat's.
      environment: {
        ...environment,
        xcrun_db: NodePath.join(real(confinement.place.temp), "xcrun_db"),
      },
      cwd,
    };
  }
  if (host.platform === "linux") {
    if (
      host.bubblewrap === undefined ||
      (host.forwarder === undefined && host.node === undefined)
    ) {
      throw new SandboxUnavailableError(
        "This copy of DoeDesk lacks the program that keeps an AI tool inside its copy on Linux. Install DoeDesk again.",
      );
    }
    return {
      command: host.bubblewrap,
      args: [
        ...bubblewrapArguments(
          confinement,
          host.node,
          host.nodeIsElectron === true
            ? {
                forProgram:
                  (environment as Readonly<Record<string, string>>).ELECTRON_RUN_AS_NODE ?? null,
              }
            : undefined,
          host.forwarder,
          toolchains.folders,
        ),
        linuxCommandOf(confinement, program.command),
        ...program.args,
      ],
      environment,
      cwd,
    };
  }
  throw new SandboxUnavailableError(
    "Masked and Redacted chats with this agent are not supported on Windows yet. Use Claude or Codex for them, or run this chat Unmasked.",
  );
};
