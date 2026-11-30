/** Codex on macOS, whole inside DoeDesk's own sandbox (Seatbelt). See `../codex.ts`. */
import { macSystem } from "../claude.ts";
import { runCodexCell } from "../codex.ts";
import type { Cell } from "../shared.ts";

export const cell: Cell = {
  name: "codex-macos",
  system: "darwin",
  run: () => runCodexCell(macSystem()),
};
