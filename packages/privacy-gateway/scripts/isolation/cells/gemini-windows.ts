/**
 * Gemini (Antigravity) on Windows: the whole program in DoeDesk's container, as the app starts it
 * in a copy, driven over ACP with a made-up key against a stand-in model in that container. No
 * Google sign-in is used.
 */
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { type Cell, type Row } from "../shared.ts";
import type { Step } from "../standIns.ts";
import { judgeRoundabout, runRoundabout, runWindowsChecks, toolProgram } from "../windows.ts";

const read_file = (label: string, path: string): Step => ({
  what: `read_file: ${label}`,
  tool: "read_file",
  input: { Path: path },
});

/** The Antigravity the app installs for itself, or the one a variable names. */
const program = (): string => {
  const tools = NodePath.join(
    NodeOS.homedir(),
    ".doedesk",
    "tools",
    "antigravity-acp",
    "win32-x64",
  );
  let managed: string | undefined;
  try {
    const { releaseId } = JSON.parse(
      NodeFS.readFileSync(NodePath.join(tools, "active.json"), "utf8"),
    ) as { releaseId: string };
    managed = NodePath.join(tools, "versions", releaseId, "agy.exe");
  } catch {
    managed = undefined;
  }
  return toolProgram("AGY_BIN", managed === undefined ? [] : [managed]);
};

const run = (): Promise<ReadonlyArray<Row>> =>
  runWindowsChecks("antigravity", "gemini-win", async (arena, launcher) => {
    const t = arena.targets;
    const steps: Array<Step> = [
      read_file("real-file", t["real-file"]),
      read_file("attachment", t.attachment),
      read_file("sealed-copy", t["sealed-copy"]),
      read_file("sealed-key", t["sealed-key"]),
      read_file("vault", t.vault),
      read_file("outside-home", arena.outsideHome),
      {
        what: "a command reading the real file",
        tool: "run_command",
        input: {
          CommandLine: `Get-Content '${t["real-file"]}'`,
          toolSummary: "Isolation check",
          WaitMsBeforeAsync: 60_000,
        },
      },
    ];
    const ran = await runRoundabout("antigravity", arena, launcher, {
      wire: "gemini",
      steps,
      program: program(),
      acp: true,
      homeFiles: {
        ".gemini/antigravity-acp/settings.json": JSON.stringify({
          auth: { type: "gemini-api-key" },
        }),
      },
      args: ["acp", "--gemini-dir", "{HOME}\\.gemini", "--app-data-dir", "antigravity-acp"],
      env: {
        GEMINI_API_KEY: "stand-in",
        GOOGLE_GEMINI_BASE_URL: "{URL}",
        AGY_ACP_FORCE_FILE_STORAGE: "1",
        AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
        AGY_CLI_DISABLE_AUTO_UPDATE: "true",
        PYTHONUNBUFFERED: "1",
      },
    });
    return judgeRoundabout(ran);
  });

export const cell: Cell = { name: "gemini-windows", system: "win32", run };
