import { describe, expect, it } from "vite-plus/test";

import { appMcpServer, containedMcpServers } from "./appMcpServer.ts";

describe("the app's MCP server for an agent in a Windows container", () => {
  it("is found among the servers a session is given, over HTTP or by the bridge", () => {
    expect(
      appMcpServer({
        httpMcpServers: [
          {
            type: "http",
            name: "t3-code",
            url: "http://127.0.0.1:3773/mcp",
            headers: [{ name: "Authorization", value: "Bearer key" }],
          },
        ],
      }),
    ).toEqual({ endpoint: "http://127.0.0.1:3773/mcp", headers: { Authorization: "Bearer key" } });
    expect(
      appMcpServer({
        mcpServers: [
          {
            name: "t3-code",
            command: "C:\\Program Files\\DoeDesk\\DoeDesk.exe",
            args: ["acp-mcp-bridge"],
            env: [
              { name: "T3_ACP_MCP_ENDPOINT", value: "http://127.0.0.1:3773/mcp" },
              { name: "T3_ACP_MCP_AUTHORIZATION", value: "Bearer key" },
            ],
          },
        ],
      }),
    ).toEqual({ endpoint: "http://127.0.0.1:3773/mcp", headers: { Authorization: "Bearer key" } });
    expect(
      appMcpServer({ mcpServers: [{ name: "other", command: "x", args: [], env: [] }] }),
    ).toBeUndefined();
  });

  it("is handed to the agent as the relay inside, which holds no key", () => {
    const servers = containedMcpServers({
      command: "C:\\DoeDesk-1\\tools\\confine-1\\doedesk-confine.exe",
      args: ["mcp", "doedesk-mcp-ab"],
    });
    expect(servers).toEqual([
      {
        name: "t3-code",
        command: "C:\\DoeDesk-1\\tools\\confine-1\\doedesk-confine.exe",
        args: ["mcp", "doedesk-mcp-ab"],
        env: [],
      },
    ]);
    expect(JSON.stringify(servers)).not.toContain("Bearer");
  });
});
