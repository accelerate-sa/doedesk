/** Claude Code on macOS, whole inside DoeDesk's own sandbox (Seatbelt). See `../claude.ts`. */
import { macSystem, runClaudeCell } from "../claude.ts";
import type { Cell } from "../shared.ts";

export const cell: Cell = {
  name: "claude-macos",
  system: "darwin",
  run: () => runClaudeCell(macSystem()),
};
