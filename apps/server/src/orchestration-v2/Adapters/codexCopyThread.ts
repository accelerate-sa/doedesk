// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

/**
 * Whether each chat needs a Codex process of its own: a chat in a copy runs Codex whole in a
 * sandbox or container that holds that copy and nothing else, so one process cannot serve two.
 */
export const codexProcessPerChat = (_platform: NodeJS.Platform): boolean => true;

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
 * A Codex conversation whose whole program runs in the app's sandbox or container: that is the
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

// Codex 0.172.0 when the access token it was handed runs out: it cannot renew one without the
// token that renews it, and the server's 401 asks the person to sign in again.
const CODEX_SIGN_IN_FAILURE =
  /Failed to refresh token|could not be refreshed|refresh token|sign(?:ing)? in again|\b401\b.*unauthori[sz]ed|unauthori[sz]ed.*\b401\b/isu;

/** Whether a failed turn's words say Codex's sign-in ran out. */
export const codexSignInFailed = (message: string | undefined): boolean =>
  message !== undefined && CODEX_SIGN_IN_FAILURE.test(message);
