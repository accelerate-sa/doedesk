/**
 * Claude Code on Linux, whole inside DoeDesk's own sandbox (the bubblewrap the app carries, so
 * nothing is installed). See `../claude.ts`.
 */
import { runClaudeCell } from "../claude.ts";
import { linuxSystem } from "../linux.ts";
import type { Cell } from "../shared.ts";

export const cell: Cell = {
  name: "claude-linux",
  system: "linux",
  run: () => runClaudeCell(linuxSystem()),
};
