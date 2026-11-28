import {
  confinableTool,
  linuxSandbox,
  SandboxUnavailableError,
  startConfined,
} from "@t3tools/privacy-gateway";
import {
  type ProviderConfinement,
  setConfinementSource,
} from "@t3tools/provider-core/server/confinement";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";

import * as ServerConfig from "../config.ts";

/** Providers whose programs have a sandbox of their own that the copy sets. */
const OWN_SANDBOX: ReadonlySet<string> = new Set(["claudeAgent", "codex"]);

/**
 * The server's answer to "can this provider's program be kept inside a chat's copy on this
 * computer", and the start of one that can. Claude Code and Codex are confined by their own
 * sandboxes; every other program by the one the app writes, when it has a description and a real
 * chat of it was run on this operating system.
 */
export const makeConfinementSource = (input: {
  readonly platform: string;
  readonly home: string;
  readonly environment: NodeJS.ProcessEnv;
  /** The app's own port: its MCP server, the one server of this computer a program may call. */
  readonly appPort: number;
  /** A Node.js for the Linux forwarder. */
  readonly node: string;
}) => {
  let linux: ReturnType<typeof linuxSandbox> | undefined;
  const sandbox = () => (linux ??= linuxSandbox(input.environment));
  const of = (driver: string): ProviderConfinement => {
    if (OWN_SANDBOX.has(driver)) {
      return input.platform === "darwin" || input.platform === "linux"
        ? { confinable: true }
        : { confinable: false, reason: "operatingSystem" };
    }
    const tool = confinableTool(driver, input.platform);
    if (typeof tool === "string") return { confinable: false, reason: tool };
    if (input.platform === "linux" && "missing" in sandbox()) {
      return { confinable: false, reason: "sandboxMissing" };
    }
    return { confinable: true };
  };
  return {
    of,
    confine: async (
      copy: { readonly work: string; readonly temp: string; readonly real: string },
      spawn: {
        readonly driver: string;
        readonly command: string;
        readonly args: ReadonlyArray<string>;
        readonly env: NodeJS.ProcessEnv | undefined;
        readonly model?: string | undefined;
        readonly listenPorts?: ReadonlyArray<number>;
      },
    ) => {
      const tool = confinableTool(spawn.driver, input.platform);
      if (typeof tool === "string") {
        throw new SandboxUnavailableError(
          "This agent cannot be kept inside the de-identified copy on this computer.",
        );
      }
      const host = input.platform === "linux" ? sandbox() : undefined;
      if (host !== undefined && "missing" in host) throw new SandboxUnavailableError(host.missing);
      const started = await startConfined({
        tool,
        place: { work: copy.work, temp: copy.temp, real: copy.real },
        program: {
          command: spawn.command,
          args: spawn.args,
          environment: spawn.env ?? input.environment,
        },
        hosts: spawn.model === undefined ? [] : (tool.modelHosts?.(spawn.model) ?? []),
        localPorts: [input.appPort],
        ...(spawn.listenPorts === undefined ? {} : { listenPorts: spawn.listenPorts }),
        host: {
          platform: input.platform,
          home: input.home,
          node: input.node,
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

/** Sets the answer for every provider. Run before any provider is set up. */
export const start = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  setConfinementSource(
    makeConfinementSource({
      platform: yield* HostProcess.Platform,
      home: yield* HostProcess.HomeDirectory,
      environment: yield* HostProcess.Environment,
      appPort: config.port,
      node: process.execPath,
    }),
  );
});
