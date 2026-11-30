import { describe, expect, it } from "vite-plus/test";

import { appMcpServer, containedMcpServers, mcpServersForSession } from "./appMcpServer.ts";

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

describe("the app's MCP server given to a session", () => {
  const http = [
    {
      type: "http" as const,
      name: "t3-code",
      url: "http://127.0.0.1:3790/mcp",
      headers: [{ name: "Authorization", value: "Bearer key" }],
    },
  ];
  const bridge = [
    {
      name: "t3-code",
      command: "/opt/DoeDesk/doedesk",
      args: ["acp-mcp-bridge"],
      env: [{ name: "T3_ACP_MCP_ENDPOINT", value: "http://127.0.0.1:3790/mcp" }],
    },
  ];
  const given = (
    confined: Parameters<typeof mcpServersForSession>[0]["confined"],
    capabilities?: { http?: boolean },
  ) =>
    mcpServersForSession({
      confined,
      capabilities,
      acpServers: [],
      httpServers: http,
      stdioServers: bridge,
    });

  it("is given over HTTP in a Linux or macOS sandbox, which cannot start the bridge", () => {
    // Antigravity 1.5.20 advertises no MCP capabilities and takes HTTP servers all the same.
    expect(given({})).toEqual(http);
  });

  it("is the bridge outside a copy unless the agent advertises HTTP", () => {
    expect(given(undefined)).toEqual(bridge);
    expect(given(undefined, { http: true })).toEqual(http);
  });

  it("is the relay inside a Windows container", () => {
    expect(given({ mcpServer: { command: "doedesk-confine.exe", args: ["mcp", "pipe"] } })).toEqual(
      [{ name: "t3-code", command: "doedesk-confine.exe", args: ["mcp", "pipe"], env: [] }],
    );
  });
});
