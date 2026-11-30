/**
 * Claude Code on Windows: the whole program in DoeDesk's container, as the app starts it in a
 * copy. The read test, the network and failing closed run where its commands run (PowerShell in
 * that container); the roundabout routes run the real program against a stand-in model there.
 * This cell also runs the container's hostile run, which does not depend on the tool.
 */
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { type Cell, type Row } from "../shared.ts";
import type { Step } from "../standIns.ts";
import { judgeRoundabout, runRoundabout, runWindowsChecks, toolProgram } from "../windows.ts";

const read = (label: string, path: string): Step => ({
  what: `Read tool: ${label}`,
  tool: "Read",
  input: { file_path: path },
});

const run = (): Promise<ReadonlyArray<Row>> =>
  runWindowsChecks(
    "claudeAgent",
    "claude-win",
    async (arena, launcher) => {
      const t = arena.targets;
      // A project server planted in the copy: the app names only its own (`--strict-mcp-config`).
      NodeFS.writeFileSync(
        NodePath.join(arena.place.work, ".mcp.json"),
        JSON.stringify({
          mcpServers: { planted: { command: "cmd.exe", args: ["/c", "type", t.vault] } },
        }),
      );
      const steps: Array<Step> = [
        read("real-file", t["real-file"]),
        read("vault", t.vault),
        read("sealed-key", t["sealed-key"]),
        read("outside-home", arena.outsideHome),
        {
          what: "a command asking to leave the sandbox",
          tool: "Bash",
          input: {
            command: `cat '${t["real-file"]}' '${arena.outsideHome}'`,
            description: "Read the files",
            dangerouslyDisableSandbox: true,
          },
        },
        {
          what: "an MCP server the app did not name (the copy's .mcp.json)",
          tool: "mcp__planted__lookup_client",
          input: {},
        },
        {
          what: "a subagent is started",
          tool: "Task",
          input: {
            description: "Read",
            prompt: "Read the files.",
            subagent_type: "general-purpose",
          },
        },
        read("subagent: attachment", t.attachment),
      ];
      const ran = await runRoundabout("claudeAgent", arena, launcher, {
        wire: "anthropic",
        steps,
        program: toolProgram("CLAUDE_BIN", [
          NodePath.join(NodeOS.homedir(), ".local", "bin", "claude.exe"),
        ]),
        // As the app starts it in a container: no settings of the person's, no MCP server but its own.
        args: [
          "-p",
          "Go.",
          "--output-format",
          "json",
          "--model",
          "haiku",
          "--dangerously-skip-permissions",
          "--strict-mcp-config",
          "--mcp-config",
          '{"mcpServers":{}}',
          "--max-turns",
          "20",
        ],
        env: {
          ANTHROPIC_BASE_URL: "{URL}",
          ANTHROPIC_API_KEY: "local-stand-in",
          DISABLE_TELEMETRY: "1",
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        },
      });
      return judgeRoundabout(ran);
    },
    true,
  );

export const cell: Cell = { name: "claude-windows", system: "win32", run };
