// oxlint-disable effecttsgo/node-builtin-import -- The sandbox profile builder requires synchronous native path resolution.
import * as NodePath from "node:path";

import {
  ANTIGRAVITY_SYNCED_ENTRIES,
  CLAUDE_CUSTOMIZATION_ENTRIES,
  CODEX_CUSTOMIZATION_ENTRIES,
  confinableTool,
  forwarderStartsInSandbox,
  inheritedByWindowsContainer,
  linuxSandbox,
  SandboxUnavailableError,
  startConfined,
  startWindowsContainer,
  trackCarriedConfig,
  WINDOWS_CONTAINER_TOOLS,
} from "@t3tools/privacy-gateway";
import {
  type ProviderConfinement,
  setConfinementSource,
} from "@t3tools/provider-core/server/confinement";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";

/** Providers whose programs have a sandbox of their own that the copy sets (Codex's profile). */
const OWN_SANDBOX: ReadonlySet<string> = new Set(["codex"]);

/** The value an option is given, in a program's arguments. */
const optionValue = (args: ReadonlyArray<string>, option: string): string | undefined => {
  const at = args.indexOf(option);
  return at === -1 ? undefined : args[at + 1];
};

/**
 * The reusable settings, skills and instructions a program was started with: the folder of the
 * person's they were copied from, their copy in the chat's home, and the entries by name. Where
 * each lies follows `startConfined` and `startWindowsContainer`. Undefined for a program that
 * was given none, and for a sign-in, which is never among them.
 */
export const carriedConfigOf = (input: {
  readonly platform: string;
  readonly driver: string;
  /** The person's home folder. */
  readonly home: string;
  /** The chat's copy folder: its home lies beside it. */
  readonly work: string;
  /** The program's environment and arguments as the app gave them, and as it was started. */
  readonly given: { readonly env: NodeJS.ProcessEnv; readonly args: ReadonlyArray<string> };
  readonly started: {
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly args: ReadonlyArray<string>;
  };
}):
  | {
      readonly hostRoot: string;
      readonly insideRoot: string;
      readonly entries: ReadonlyArray<string>;
    }
  | undefined => {
  const windows = input.platform === "win32";
  const path = windows ? NodePath.win32 : NodePath;
  const chatHome = path.join(path.dirname(input.work), "h");
  const insideChat = (folder: string): boolean =>
    windows
      ? folder.toLowerCase().startsWith(chatHome.toLowerCase())
      : folder.startsWith(`${chatHome}${path.sep}`);
  const named = (name: string): string | undefined => {
    const value = input.given.env[name];
    return value === undefined || value === "" || insideChat(value) ? undefined : value;
  };
  switch (input.driver) {
    case "claudeAgent":
      return {
        hostRoot: named("CLAUDE_CONFIG_DIR") ?? path.join(input.home, ".claude"),
        insideRoot: path.join(chatHome, ".claude"),
        entries: CLAUDE_CUSTOMIZATION_ENTRIES,
      };
    case "codex":
      // On macOS and Linux Codex is not started by the app's sandbox: its adapter decides.
      return windows
        ? {
            hostRoot: named("CODEX_HOME") ?? path.join(input.home, ".codex"),
            insideRoot: path.join(chatHome, ".codex"),
            entries: CODEX_CUSTOMIZATION_ENTRIES,
          }
        : undefined;
    case "antigravity": {
      const hostRoot = named("GEMINI_HOME") ?? optionValue(input.given.args, "--gemini-dir");
      const insideRoot = windows
        ? path.join(chatHome, ".gemini")
        : (input.started.env.GEMINI_HOME ?? optionValue(input.started.args, "--gemini-dir"));
      // The copy is named as it resolves, so it is told from the person's by not being theirs.
      return hostRoot === undefined || insideRoot === undefined || insideRoot === hostRoot
        ? undefined
        : { hostRoot, insideRoot, entries: ANTIGRAVITY_SYNCED_ENTRIES };
    }
    default:
      return undefined;
  }
};

/**
 * Whether a provider's program can be kept inside a chat's copy here, and its start. Codex keeps
 * its own sandbox on macOS and Linux; every described program starts whole in the app's
 * (Seatbelt, bubblewrap), and on Windows in an AppContainer by the app's launcher.
 */
export const makeConfinementSource = (input: {
  readonly platform: string;
  readonly home: string;
  readonly environment: NodeJS.ProcessEnv;
  /** The app's own port: its MCP server, the one server of this computer a program may call. */
  readonly appPort: number;
  /** A Node.js for the Linux forwarder. */
  readonly node: string;
  /** True in an installed app, where that Node.js is the app's own Electron program. */
  readonly nodeIsElectron?: boolean;
  /** Windows: the app's launcher (`doedesk-confine.exe`), when this install carries it. */
  readonly windowsLauncher?: string | undefined;
  /** Linux: the folder of the static bubblewrap and forwarder this install carries. */
  readonly linuxSandboxPrograms?: string | undefined;
  /** Linux: what `linuxSandbox` found, given by a test. */
  readonly linuxSandbox?: ReturnType<typeof linuxSandbox>;
  /** Linux: whether the forwarder's Node.js starts inside the sandbox, given by a test. */
  readonly forwarderStarts?: typeof forwarderStartsInSandbox;
}) => {
  let linux: ReturnType<typeof linuxSandbox> | undefined = input.linuxSandbox;
  const sandbox = () => (linux ??= linuxSandbox(input.environment, input.linuxSandboxPrograms));
  let forwarderStarted = false;
  // What the program holds of the person's reusable settings now, to compare with after a turn.
  const track = (
    work: string,
    spawn: {
      readonly driver: string;
      readonly args: ReadonlyArray<string>;
      readonly env: NodeJS.ProcessEnv | undefined;
    },
    started: {
      readonly env: Readonly<Record<string, string | undefined>>;
      readonly args: ReadonlyArray<string>;
    },
  ): void => {
    const config = carriedConfigOf({
      platform: input.platform,
      driver: spawn.driver,
      home: input.home,
      work,
      given: { env: spawn.env ?? input.environment, args: spawn.args },
      started,
    });
    if (config !== undefined) trackCarriedConfig(work, config);
  };
  const of = (driver: string): ProviderConfinement => {
    if (input.platform === "win32") {
      if (WINDOWS_CONTAINER_TOOLS[driver] === undefined) {
        return { confinable: false, reason: "operatingSystem" };
      }
      return input.windowsLauncher === undefined
        ? { confinable: false, reason: "sandboxMissing" }
        : { confinable: true };
    }
    const linuxAnswer = (): ProviderConfinement => {
      const found = sandbox();
      return "missing" in found
        ? { confinable: false, reason: found.reason }
        : { confinable: true };
    };
    if (OWN_SANDBOX.has(driver)) {
      // On Linux its sandbox is bubblewrap too, the app's carried one where it works.
      if (input.platform === "linux") return linuxAnswer();
      return input.platform === "darwin"
        ? { confinable: true }
        : { confinable: false, reason: "operatingSystem" };
    }
    const tool = confinableTool(driver, input.platform);
    if (typeof tool === "string") return { confinable: false, reason: tool };
    return input.platform === "linux" ? linuxAnswer() : { confinable: true };
  };
  return {
    of,
    sandboxPath: (path: string | undefined) => {
      if (input.platform !== "linux") return path;
      const found = sandbox();
      // No PATH given: the program inherits the server's, which the helpers' folder joins.
      return "missing" in found ? path : found.path(path ?? input.environment.PATH);
    },
    confine: async (
      copy: { readonly work: string; readonly temp: string; readonly real: string },
      spawn: {
        readonly driver: string;
        readonly command: string;
        readonly args: ReadonlyArray<string>;
        readonly env: NodeJS.ProcessEnv | undefined;
        readonly listenPorts?: ReadonlyArray<number>;
        readonly mcp?:
          | { readonly endpoint: string; readonly headers: Readonly<Record<string, string>> }
          | undefined;
      },
    ) => {
      if (input.platform === "win32") {
        if (input.windowsLauncher === undefined) {
          throw new SandboxUnavailableError(
            "This copy of DoeDesk lacks the program that keeps an AI tool inside its copy on Windows. Install DoeDesk again.",
          );
        }
        const started = startWindowsContainer({
          driver: spawn.driver,
          launcher: input.windowsLauncher,
          place: { work: copy.work, temp: copy.temp, real: copy.real },
          program: {
            command: spawn.command,
            args: spawn.args,
            environment: spawn.env ?? input.environment,
          },
          home: input.home,
          mcp: spawn.mcp,
        });
        track(copy.work, spawn, { env: started.environment, args: started.args });
        return {
          command: started.command,
          args: started.args,
          env: started.environment,
          cwd: started.cwd,
          ...(started.mcpServer === undefined ? {} : { mcpServer: started.mcpServer }),
          inherited: (environment: Readonly<Record<string, string | undefined>>) =>
            inheritedByWindowsContainer(spawn.driver, environment),
          close: started.close,
        };
      }
      const tool = confinableTool(spawn.driver, input.platform);
      if (typeof tool === "string") {
        throw new SandboxUnavailableError(
          "This AI tool cannot be kept inside the de-identified copy on this computer.",
        );
      }
      const host = input.platform === "linux" ? sandbox() : undefined;
      if (host !== undefined && "missing" in host) throw new SandboxUnavailableError(host.missing);
      // Checked until it once works: a JS forwarder that cannot start would fail every chat with
      // an exit code. A carried static forwarder needs no dynamic libraries.
      if (host !== undefined && host.forwarder === undefined && !forwarderStarted) {
        forwarderStarted = (input.forwarderStarts ?? forwarderStartsInSandbox)(
          host.bubblewrap,
          input.node,
          input.nodeIsElectron === true,
        );
        if (!forwarderStarted) {
          throw new Error(`${input.node} does not start inside the Linux sandbox.`);
        }
      }
      const started = await startConfined({
        tool,
        place: { work: copy.work, temp: copy.temp, real: copy.real },
        program: {
          command: spawn.command,
          args: spawn.args,
          environment: spawn.env ?? input.environment,
        },
        localPorts: [input.appPort],
        ...(spawn.listenPorts === undefined ? {} : { listenPorts: spawn.listenPorts }),
        host: {
          platform: input.platform,
          home: input.home,
          node: input.node,
          ...(input.nodeIsElectron === true ? { nodeIsElectron: true } : {}),
          ...(host === undefined ? {} : { bubblewrap: host.bubblewrap }),
          ...(host?.forwarder === undefined ? {} : { forwarder: host.forwarder }),
        },
      });
      track(copy.work, spawn, { env: started.environment, args: started.args });
      return {
        command: started.command,
        args: started.args,
        env: started.environment,
        cwd: started.cwd,
        inherited: started.inherited,
        close: started.close,
      };
    },
  };
};

const LAUNCHER = "doedesk-confine.exe";

/**
 * The launcher as this install carries it: named by a variable, beside the resource monitor in a
 * packaged app (`stageConfineLauncher`), or as `cargo` built it in a checkout.
 */
export const windowsLauncher = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const environment = yield* HostProcess.Environment;
  const source = path.resolve(import.meta.dirname, "../../../../native/confine/target");
  const candidates = [
    environment.DOEDESK_CONFINE_PATH,
    config.resourceMonitorPath === undefined
      ? undefined
      : path.join(path.dirname(config.resourceMonitorPath), LAUNCHER),
    path.join(source, "x86_64-pc-windows-msvc", "release", LAUNCHER),
    path.join(source, "x86_64-pc-windows-gnu", "release", LAUNCHER),
  ];
  for (const candidate of candidates) {
    if (candidate === undefined || candidate === "") continue;
    if (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))) return candidate;
  }
  return undefined;
});

const LINUX_SANDBOX = "linux-sandbox";

/**
 * The static bubblewrap and forwarder this install carries: named by a variable, beside the
 * resource monitor in a packaged app (`stageLinuxSandbox`), or as `native/linux-sandbox/build.sh`
 * built them in a checkout.
 */
const linuxSandboxPrograms = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const environment = yield* HostProcess.Environment;
  const architecture = yield* HostProcess.Architecture;
  const candidates = [
    environment.DOEDESK_LINUX_SANDBOX_PATH,
    config.resourceMonitorPath === undefined
      ? undefined
      : path.join(path.dirname(path.dirname(config.resourceMonitorPath)), LINUX_SANDBOX),
    path.resolve(import.meta.dirname, "../../../../native/linux-sandbox/out", architecture),
  ];
  for (const candidate of candidates) {
    if (candidate === undefined || candidate === "") continue;
    const bwrap = path.join(candidate, "bwrap");
    if (yield* fs.exists(bwrap).pipe(Effect.orElseSucceed(() => false))) return candidate;
  }
  return undefined;
});

/** Sets the answer for every provider. Run before any provider is set up. */
export const start = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const platform = yield* HostProcess.Platform;
  setConfinementSource(
    makeConfinementSource({
      platform,
      home: yield* HostProcess.HomeDirectory,
      environment: yield* HostProcess.Environment,
      appPort: config.port,
      node: process.execPath,
      nodeIsElectron: process.versions.electron !== undefined,
      windowsLauncher: platform === "win32" ? yield* windowsLauncher : undefined,
      linuxSandboxPrograms: platform === "linux" ? yield* linuxSandboxPrograms : undefined,
    }),
  );
});
