import type * as EffectAcpSchema from "effect-acp/compat";

const APP_MCP_SERVER = "t3-code";

/** The app's own MCP server among those a session is given: its address and its key. */
export const appMcpServer = (options: {
  readonly mcpServers?: ReadonlyArray<EffectAcpSchema.McpServer>;
  readonly httpMcpServers?: ReadonlyArray<EffectAcpSchema.McpServer>;
}):
  | { readonly endpoint: string; readonly headers: Readonly<Record<string, string>> }
  | undefined => {
  for (const server of [...(options.httpMcpServers ?? []), ...(options.mcpServers ?? [])]) {
    if (server.name !== APP_MCP_SERVER) continue;
    if ("type" in server && server.type === "http") {
      const { url, headers } = server as {
        readonly url: string;
        readonly headers?: ReadonlyArray<{ readonly name: string; readonly value: string }>;
      };
      return {
        endpoint: url,
        headers: Object.fromEntries((headers ?? []).map((header) => [header.name, header.value])),
      };
    }
    if (!("type" in server) && "command" in server) {
      const variable = (name: string) =>
        (server.env ?? []).find((entry) => entry.name === name)?.value;
      const endpoint = variable("T3_ACP_MCP_ENDPOINT");
      const authorization = variable("T3_ACP_MCP_AUTHORIZATION");
      if (endpoint !== undefined) {
        return {
          endpoint,
          headers: authorization === undefined ? {} : { Authorization: authorization },
        };
      }
    }
  }
  return undefined;
};

/** In a container that reaches no server on this computer: the app's server is a relay inside. */
export const containedMcpServers = (relay: {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
}): ReadonlyArray<EffectAcpSchema.McpServer> => [
  { name: APP_MCP_SERVER, command: relay.command, args: [...relay.args], env: [] },
];

/**
 * The MCP servers a session is given. A Linux or macOS sandbox holds neither the app's program
 * nor its script, so the stdio bridge cannot start inside one; the app's port is carried in, so
 * there its server is given over HTTP, which Antigravity takes without advertising it.
 */
export const mcpServersForSession = (input: {
  readonly confined: { readonly mcpServer?: Parameters<typeof containedMcpServers>[0] } | undefined;
  readonly capabilities: { readonly acp?: boolean; readonly http?: boolean } | undefined;
  readonly acpServers: ReadonlyArray<EffectAcpSchema.McpServer>;
  readonly httpServers: ReadonlyArray<EffectAcpSchema.McpServer>;
  readonly stdioServers: ReadonlyArray<EffectAcpSchema.McpServer>;
}): ReadonlyArray<EffectAcpSchema.McpServer> => {
  if (input.confined?.mcpServer !== undefined) return containedMcpServers(input.confined.mcpServer);
  if (input.capabilities?.acp === true && input.acpServers.length > 0) return input.acpServers;
  if (
    (input.capabilities?.http === true || input.confined !== undefined) &&
    input.httpServers.length > 0
  ) {
    return input.httpServers;
  }
  return input.stdioServers;
};
