import {
  confinableTool,
  forwarderStartsInSandbox,
  inheritedByWindowsContainer,
  linuxSandbox,
  SandboxUnavailableError,
  startConfined,
  startWindowsContainer,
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

/** Providers whose programs have a sandbox of their own that the copy sets. */
const OWN_SANDBOX: ReadonlySet<string> = new Set(["claudeAgent", "codex"]);

/**
 * The server's answer to "can this provider's program be kept inside a chat's copy on this
 * computer", and the start of one that can. Claude Code and Codex are confined by their own
 * sandboxes, every other described program by the one the app writes. On Windows none has its
 * own: one a real chat was run with starts whole in an AppContainer, by the app's launcher.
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
  /** Linux: the folder of the static bubblewrap and socat this install carries. */
  readonly linuxSandboxPrograms?: string | undefined;
  /** Linux: what `linuxSandbox` found, given by a test. */
  readonly linuxSandbox?: ReturnType<typeof linuxSandbox>;
  /** Linux: whether the forwarder's Node.js starts inside the sandbox, given by a test. */
  readonly forwarderStarts?: typeof forwarderStartsInSandbox;
}) => {
  let linux: ReturnType<typeof linuxSandbox> | undefined = input.linuxSandbox;
  const sandbox = () => (linux ??= linuxSandbox(input.environment, input.linuxSandboxPrograms));
  let forwarderStarted = false;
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
      // On Linux their sandboxes are bubblewrap too, the app's carried one where it works.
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
    sandboxPrograms: () =>
      input.platform === "linux" && !("missing" in sandbox())
        ? input.linuxSandboxPrograms
        : undefined,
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
      // Checked until it once works: a forwarder that cannot start would fail every chat with
      // an exit code. This error is told to the person as the plain sandbox-start failure.
      if (host !== undefined && !forwarderStarted) {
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
        },
      });
      return {
        command: started.command,
        args: started.args,
        env: started.environment,
        cwd: started.cwd,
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
const windowsLauncher = Effect.gen(function* () {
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
 * The static bubblewrap and socat this install carries: named by a variable, beside the resource
 * monitor in a packaged app (`stageLinuxSandbox`), or as `native/linux-sandbox/build.sh` built
 * them in a checkout.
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
