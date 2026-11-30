/**
 * Codex on Linux, whole inside DoeDesk's own sandbox (the bubblewrap the app carries, so nothing
 * is installed). See `../codex.ts`.
 */
import { runCodexCell } from "../codex.ts";
import { linuxSystem } from "../linux.ts";
import type { Cell } from "../shared.ts";

export const cell: Cell = {
  name: "codex-linux",
  system: "linux",
  run: () => runCodexCell(linuxSystem()),
};
