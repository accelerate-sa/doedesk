// oxlint-disable effecttsgo/node-builtin-import -- The synchronous Codex launch plan needs resolved executable paths.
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

/** What Codex starts or reaches an MCP server by, from its configuration. */
export interface CodexMcpTransport {
  readonly command?: string;
  readonly url?: string;
}

/**
 * The person's MCP servers, off, as one `mcp_servers` table. Measured on Codex 0.172.0: it splits
 * an override key on every dot, so no key can name a server called `a.b`, and this table takes
 * the place of the servers given at launch, so each keeps its transport to stay a valid server.
 */
const personServersOff = (
  personMcpServers: Readonly<Record<string, CodexMcpTransport>>,
  ownMcpServers: ReadonlySet<string>,
) =>
  Object.fromEntries(
    Object.entries(personMcpServers)
      .filter(([name]) => !ownMcpServers.has(name))
      .map(([name, transport]) => [name, { ...transport, enabled: false }]),
  );

/**
 * Off in every conversation in a copy: what reaches past the copy without a command. Memories
 * are drawn from past chats, which hold real contents in Unmasked chats and the terminal.
 */
const OFF_IN_A_COPY = {
  "features.apps": false,
  "features.connectors": false,
  "features.memories": false,
} as const;

/**
 * What a Codex conversation in a chat's de-identified copy is started and taken up with: the
 * permission profile stage one measured, and every MCP server of the person's own switched off
 * for this conversation. The app's own servers go in the same `mcp_servers` table.
 */
export const codexCopyThreadConfig = (input: {
  readonly copy: WorkingCopy;
  readonly programFolders: ReadonlyArray<string>;
  /** Every MCP server in the person's Codex configuration. */
  readonly personMcpServers: Readonly<Record<string, CodexMcpTransport>>;
  readonly ownMcpServers: ReadonlySet<string>;
}) => ({
  ...codexCopyConfig(input.copy, input.programFolders),
  ...OFF_IN_A_COPY,
  mcp_servers: personServersOff(input.personMcpServers, input.ownMcpServers),
});

/**
 * A Codex conversation whose whole program runs in a Windows container: the container is the
 * boundary, so Codex's own sandbox is off (it cannot run inside one) and nothing asks to leave
 * it. Everything else is as in every copy; the app's own servers are its relay.
 */
export const codexContainedThreadConfig = (input: {
  readonly personMcpServers: Readonly<Record<string, CodexMcpTransport>>;
  readonly ownMcpServers: ReadonlySet<string>;
}) => ({
  sandbox_mode: "danger-full-access",
  approval_policy: "never",
  ...OFF_IN_A_COPY,
  mcp_servers: personServersOff(input.personMcpServers, input.ownMcpServers),
});
