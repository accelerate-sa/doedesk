// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { codexCopyConfig } from "@t3tools/privacy-gateway";
import type { WorkingCopy } from "@t3tools/provider-core/server/workingCopy";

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
