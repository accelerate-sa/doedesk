import type { ConfinedTool } from "./sandbox.ts";

/**
 * The programs the app confines in a sandbox of its own, each as it was run for real in one
 * (`scripts/confinement-tool.ts`). A program is not listed until it has been: an unlisted one
 * gets no Masked or Redacted chat.
 */
export const CONFINED_TOOLS = {
  opencode: {
    name: "opencode",
    // Its own models and its model list. A model at another company adds that company's host.
    hosts: ["opencode.ai"],
  },
  pi: {
    name: "pi",
    hosts: [],
    // Its start-up checks ask the network for a newer version.
    environment: () => ({ PI_OFFLINE: "1" }),
  },
} as const satisfies Readonly<Record<string, ConfinedTool>>;
