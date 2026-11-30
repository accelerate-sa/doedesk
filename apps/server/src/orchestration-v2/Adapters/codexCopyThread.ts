// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { codexCopyConfig } from "@t3tools/privacy-gateway";
import type { WorkingCopy } from "@t3tools/provider-core/server/workingCopy";

/**
 * Whether each chat needs a Codex process of its own. On Windows a chat in a copy runs Codex
 * whole in a container that holds that copy and nothing else, so one process cannot serve two.
 */
export const codexProcessPerChat = (platform: NodeJS.Platform): boolean => platform === "win32";

/**
 * The folders the Codex program and what it was linked from are installed in. With its own
 * folder unreadable Codex cannot start a conversation under the copy's profile (measured).
 */
export const codexProgramFolders = (
  binary: string,
  environment: NodeJS.ProcessEnv,
): ReadonlyArray<string> => {
  const candidates = NodePath.isAbsolute(binary)
    ? [binary]
    : (environment.PATH ?? "")
        .split(NodePath.delimiter)
        .filter((folder) => folder !== "")
        .map((folder) => NodePath.join(folder, binary));
  const program = candidates.find((candidate) => NodeFS.existsSync(candidate));
  if (program === undefined) return [];
  try {
    return [
      ...new Set([NodePath.dirname(program), NodePath.dirname(NodeFS.realpathSync(program))]),
    ];
  } catch {
    return [NodePath.dirname(program)];
  }
};

/** Where Codex is started on Windows: its own program file, which a container can run. */
export const codexWindowsProgram = (binary: string, environment: NodeJS.ProcessEnv): string => {
  if (NodePath.win32.isAbsolute(binary)) return binary;
  for (const folder of (environment.PATH ?? environment.Path ?? "").split(";")) {
    if (folder === "") continue;
    const candidate = NodePath.win32.join(folder, `${binary}.exe`);
    if (NodeFS.existsSync(candidate)) return candidate;
  }
  return binary;
};

/**
 * What a Codex conversation in a chat's de-identified copy is started and taken up with: the
 * permission profile stage one measured, and every MCP server of the person's own switched off
 * for this conversation. The app's own servers stay: the app masks what they return.
 */
export const codexCopyThreadConfig = (input: {
  readonly copy: WorkingCopy;
  readonly programFolders: ReadonlyArray<string>;
  /** Every MCP server in the person's Codex configuration, by name. */
  readonly personMcpServers: ReadonlyArray<string>;
  readonly ownMcpServers: ReadonlySet<string>;
}): Readonly<Record<string, unknown>> => ({
  ...codexCopyConfig(input.copy, input.programFolders),
  ...Object.fromEntries(
    input.personMcpServers
      .filter((name) => !input.ownMcpServers.has(name))
      .map((name) => [`mcp_servers.${name}.enabled`, false]),
  ),
});

/**
 * A Codex conversation whose whole program runs in a Windows container: the container is the
 * boundary, so Codex's own sandbox is off (it cannot run inside one) and nothing asks to leave
 * it. The person's MCP servers and the account's apps, connectors and plugins stay off, as in
 * every copy; the app's own servers are its relay.
 */
export const codexContainedThreadConfig = (input: {
  readonly personMcpServers: ReadonlyArray<string>;
  readonly ownMcpServers: ReadonlySet<string>;
}): Readonly<Record<string, unknown>> => ({
  sandbox_mode: "danger-full-access",
  approval_policy: "never",
  "features.apps": false,
  "features.connectors": false,
  "features.plugins": false,
  ...Object.fromEntries(
    input.personMcpServers
      .filter((name) => !input.ownMcpServers.has(name))
      .map((name) => [`mcp_servers.${name}.enabled`, false]),
  ),
});
