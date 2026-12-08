import type { ProviderInstanceEnvironment } from "@t3tools/contracts";
import { stripAppImageRuntimeEnv } from "@t3tools/shared/appImageRuntimeEnv";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { vendorCliInstallDirectories } from "@t3tools/shared/vendorCliInstall";
import * as Effect from "effect/Effect";

import { expandHomeVariable } from "./pathExpansion.ts";

/**
 * Appends the vendor CLI install folders after PATH's own entries, so a CLI DoeDesk just installed
 * resolves by name without a restart and never shadows the user's copy. A PATH-less env stays so.
 * Only for envs that run those CLIs. `installEnv` locates the folders when `env` is an overlay.
 */
export const withVendorCliInstallPath = Effect.fnUntraced(function* (
  env: NodeJS.ProcessEnv,
  installEnv: NodeJS.ProcessEnv = env,
) {
  const platform = yield* HostProcess.Platform;
  const windows = platform === "win32";
  const key = windows
    ? Object.keys(env).findLast((name) => name.toUpperCase() === "PATH")
    : "PATH" in env
      ? "PATH"
      : undefined;
  const current = key === undefined ? undefined : env[key];
  if (key === undefined || current === undefined) return env;
  const delimiter = windows ? ";" : ":";
  const normalize = (entry: string) => {
    const trimmed = entry.replace(/[\\/]+$/u, "");
    return windows ? trimmed.toLowerCase() : trimmed;
  };
  const present = new Set(current.split(delimiter).map(normalize));
  const missing = vendorCliInstallDirectories({
    platform,
    home: yield* HostProcess.HomeDirectory,
    env: installEnv,
  }).filter((directory) => !present.has(normalize(directory)));
  if (missing.length === 0) return env;
  return { ...env, [key]: [current, ...missing].join(delimiter) };
});

/** Variables to add to one provider's processes, or `undefined` to add none. */
export type ProviderEnvironmentOverlay = (
  provider: string | undefined,
) => Readonly<Record<string, string>> | undefined;

let environmentOverlay: ProviderEnvironmentOverlay | undefined;

/**
 * Sets what is added to a provider process after its own configuration: a switch the person
 * chose in DoeDesk's settings. Never a proxy or a certificate: DoeDesk changes nothing on a
 * tool's way to its AI company.
 */
export const setProviderEnvironmentOverlay = (
  overlay: ProviderEnvironmentOverlay | undefined,
): void => {
  environmentOverlay = overlay;
};

let sealedFolderOf: (path: string) => string | undefined = () => undefined;

/** Set by the privacy gateway: tells which sealed folder, if any, holds a path. */
export const setSealedFolderLookup = (lookup: (path: string) => string | undefined): void => {
  sealedFolderOf = lookup;
};

const lastPart = (path: string): string =>
  path.split(/[\\/]/).findLast((part) => part !== "") ?? path;
const isAbsolutePath = (path: string): boolean => /^(?:[\\/]|[A-Za-z]:[\\/])/.test(path);

/**
 * Why an agent's file may not be written at this path, or undefined when it may: every file of a
 * sealed folder is sealed as it arrives, so one written there could never be read back. Told to
 * the agent in place of the write.
 */
export const sealedFolderWriteRefusal = (path: string, cwd: string | null): string | undefined => {
  const absolute = isAbsolutePath(path) || cwd === null ? path : `${cwd}/${path}`;
  const folder = sealedFolderOf(absolute);
  return folder === undefined
    ? undefined
    : `The folder "${lastPart(folder)}" is sealed: every file in it is kept from you, so nothing can be written there. Write the file somewhere else in the workspace, or finish it with fill_sealed if it needs sealed values.`;
};

const withOverlay = (
  environment: NodeJS.ProcessEnv,
  provider: string | undefined,
): NodeJS.ProcessEnv => {
  const overlay = environmentOverlay?.(provider);
  return overlay === undefined ? environment : { ...environment, ...overlay };
};

/**
 * `provider` is the driver kind the process belongs to.
 */
export const mergeProviderInstanceEnvironment = Effect.fn(function* (
  environment: ProviderInstanceEnvironment | undefined,
  baseEnv: NodeJS.ProcessEnv = process.env,
  provider?: string,
) {
  // Commands the agent runs inherit this env; the AppImage mount's libraries would shadow the system's.
  const hostEnv = stripAppImageRuntimeEnv(baseEnv);
  if (!environment || environment.length === 0) {
    return withOverlay(hostEnv, provider);
  }

  const home = yield* HostProcess.HomeDirectory;
  const windows = (yield* HostProcess.Platform) === "win32";
  const next: NodeJS.ProcessEnv = { ...hostEnv };
  for (const variable of environment) {
    // Windows reads names without regard to case, and a child gets the first spelling in sort
    // order. Upper case sorts first, so the configured value wins even where a spawn merges the
    // parent environment back in.
    const name = windows ? variable.name.toUpperCase() : variable.name;
    if (windows) {
      for (const inherited of Object.keys(next)) {
        if (inherited.toUpperCase() === name) delete next[inherited];
      }
    }
    // An unresolved secret reference carries no value (the registry resolves it for the
    // provider), and an inherited value of the same name must not stand in for it.
    if (typeof variable.value !== "string") delete next[name];
    else next[name] = expandHomeVariable(name, variable.value, home);
  }
  return withOverlay(next, provider);
});
