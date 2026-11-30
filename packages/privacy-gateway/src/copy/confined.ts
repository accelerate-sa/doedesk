import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";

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
  readonly close: () => Promise<void>;
}

export interface ConfinedHost {
  readonly platform: string;
  /** The person's home folder: closed to the program, and where its sign-in is copied from. */
  readonly home: string;
  /** Linux: the bubblewrap program and a Node.js for the forwarder. */
  readonly bubblewrap?: string;
  readonly node?: string;
  /** True when that Node.js is the app's own Electron program, as in an installed app. */
  readonly nodeIsElectron?: boolean;
}

type Environment = Readonly<Record<string, string | undefined>>;

/** A settings file of a program is small. Anything larger is a cache or a download. */
const MAX_CARRIED_FILE = 8 * 1024 * 1024;

/**
 * Copies a folder of the program's own, files and folders only. A link is not followed: it may
 * lead into the person's home folder, which is in no copy.
 */
const carryFolder = (from: string, to: string): void => {
  NodeFS.mkdirSync(to, { recursive: true, mode: 0o700 });
  for (const entry of NodeFS.readdirSync(from, { withFileTypes: true })) {
    const source = NodePath.join(from, entry.name);
    const target = NodePath.join(to, entry.name);
    if (entry.isDirectory()) carryFolder(source, target);
    else if (entry.isFile() && NodeFS.statSync(source).size <= MAX_CARRIED_FILE) {
      NodeFS.copyFileSync(source, target);
      NodeFS.chmodSync(target, 0o600);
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
  /**
   * `PATH` for a vendor's program whose own sandbox looks bubblewrap and socat up there (Claude
   * Code, Codex): the folder of the programs the app carries, ahead of the system's when the
   * carried bubblewrap is the one that works here, behind it otherwise.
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
 * static bubblewrap and socat the app is installed with (`native/linux-sandbox`), so nothing has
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
        "This computer does not allow the sandbox that keeps an AI tool inside its copy: the system forbids ordinary programs the namespaces it needs, as Ubuntu 24.04 does unless an administrator allows them.",
    };
  }
  const join = (...folders: ReadonlyArray<string | undefined>): string =>
    folders.filter((folder) => folder !== undefined && folder !== "").join(NodePath.delimiter);
  return {
    bubblewrap,
    path: (path) =>
      carried === undefined
        ? (path ?? "")
        : bubblewrap === own
          ? join(carried, path)
          : join(path, carried),
  };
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
  /** Hosts for this chat only, beyond the program's own: the chat's model, hosted elsewhere. */
  readonly hosts?: ReadonlyArray<string>;
  /** The app's own servers on this computer that the program calls. */
  readonly localPorts?: ReadonlyArray<number>;
  /** Ports the program opens that the app calls. */
  readonly listenPorts?: ReadonlyArray<number>;
  readonly host: ConfinedHost;
  /** Where the tunnel connects a host to. Tests point it at a server of their own. */
  readonly connect?: (host: string, port: number) => NodeNet.Socket;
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
  NodeFS.mkdirSync(home, { recursive: true, mode: 0o700 });
  NodeFS.rmSync(sockets, { recursive: true, force: true });
  NodeFS.mkdirSync(sockets, { mode: 0o700 });

  // One copy of a folder, however often it is named: by a variable, by an option, or both.
  const folders = new Map<string, string>();
  const carriedFolder = (folder: string): string => {
    const known = folders.get(folder);
    if (known !== undefined) return known;
    const target = NodePath.join(home, ".carried", `${folders.size}-${NodePath.basename(folder)}`);
    carryFolder(folder, target);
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

  // A file the app hands the program by an option lies in the app's own folders.
  const options = tool.fileOptions ?? [];
  const given = new Map<string, string>();
  const folderOptions = tool.folderOptions ?? [];
  const args = program.args.map((arg, at) => {
    if (at > 0 && folderOptions.includes(program.args[at - 1] ?? "") && isFolder(arg)) {
      return carriedFolder(arg);
    }
    if (at === 0 || !options.includes(program.args[at - 1] ?? "")) return arg;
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

  const interpreter =
    tool.standalone === true ? undefined : interpreterOf(executable, program.environment);
  const programFolders =
    tool.standalone === true
      ? []
      : [
          ...new Set([
            ...programFoldersOf(executable),
            ...(interpreter === undefined ? [] : programFoldersOf(interpreter)),
          ]),
        ];
  const onLinux = host.platform === "linux";
  const tunnel = await startTunnel({
    hosts: [...tool.hosts, ...(input.hosts ?? [])],
    ...(onLinux ? { socket: NodePath.join(sockets, "tunnel") } : {}),
    ...(input.connect === undefined ? {} : { connect: input.connect }),
  });
  let stopPorts = (): void => {};
  try {
    const confinement: Confinement = {
      place,
      home,
      programFolders,
      ...(tool.standalone === true ? { programFiles: [executable] } : {}),
      tunnel: tunnel.socket === undefined ? { port: tunnel.port } : { socket: tunnel.socket },
      environment: { ...variables, ...carried },
      ...(input.localPorts === undefined ? {} : { localPorts: input.localPorts }),
      ...(input.listenPorts === undefined ? {} : { listenPorts: input.listenPorts }),
    };
    const command = confinedCommand(tool, confinement, { command: executable, args }, host);
    if (onLinux) stopPorts = await carryPorts(confinement);
    return {
      ...command,
      tunnel,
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
