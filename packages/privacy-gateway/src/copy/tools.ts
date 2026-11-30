import * as NodePath from "node:path";

import type { ConfinedTool } from "./sandbox.ts";
import { CLAUDE_RENEWAL, CODEX_RENEWAL } from "./signInKeeper.ts";
import { claudeSignIn, codexSignIn, codexTokenCommand } from "./signIns.ts";

/** A described program, and the operating systems a real chat of it was run confined on. */
export interface DescribedTool extends ConfinedTool {
  /**
   * `darwin`, `linux`: where the real program carried a real chat inside the sandbox. A program
   * gets a Masked or Redacted chat only on a system listed here: a description alone, or a run
   * of the hostile stand-in alone, is not enough.
   */
  readonly ranOn: ReadonlyArray<string>;
}

/**
 * The programs the app confines in a sandbox of its own, by provider driver. A provider with no
 * entry gets no Masked or Redacted chat. Adding a program is adding an entry here, running the
 * hostile stand-in and one real chat, and then naming the system in `ranOn`.
 */
export const CONFINED_TOOLS: Readonly<Record<string, DescribedTool>> = {
  claudeAgent: {
    name: "claude",
    // The native install is one file; an install through npm is a script and gets its folders.
    standalone: true,
    environment: (home) => ({
      // Its settings and its record of the conversation, which the app reads (`claudeCopySession`).
      CLAUDE_CONFIG_DIR: NodePath.join(home, ".claude"),
      // An update would be downloaded into a home that is removed with the chat.
      DISABLE_AUTOUPDATER: "1",
    }),
    keeps: ["ANTHROPIC_*", "CLAUDE_*", "DISABLE_*", "MAX_*", "MCP_*", "T3CODE_THREAD_ID"],
    // On macOS its sign-in is in the Keychain, which no confined program may reach.
    handOver: claudeSignIn,
    renewal: CLAUDE_RENEWAL,
    // Claude Code 2.1.332 with Claude Haiku 5.5, on macOS and on Linux (Ubuntu 24.04, WSL2).
    ranOn: ["darwin", "linux"],
  },
  codex: {
    name: "codex",
    environment: (home) => ({ CODEX_HOME: NodePath.join(home, ".codex") }),
    keeps: ["OPENAI_API_KEY", "CODEX_API_KEY", "RUST_LOG", "T3CODE_THREAD_ID"],
    // Measured on macOS: its TLS asks the Keychain's service, which the sandbox keeps closed.
    certificates: "CODEX_CA_CERTIFICATE",
    handOver: codexSignIn,
    renewal: CODEX_RENEWAL,
    tokenCommand: codexTokenCommand,
    // Codex 0.172.0: the person's own sign-in on macOS, DoeDesk's ChatGPT sign-in on Linux.
    ranOn: ["darwin", "linux"],
  },
  opencode: {
    name: "opencode",
    // The app's own settings for it (permissions, the app's MCP server) and its server password.
    keeps: ["OPENCODE_*"],
    signIn: [".local/share/opencode/auth.json"],
    ranOn: ["darwin", "linux"],
  },
  pi: {
    name: "pi",
    // Its start-up checks ask the network for a newer version.
    environment: () => ({ PI_OFFLINE: "1" }),
    keeps: ["PI_*", "T3CODE_*", "T3_*"],
    // The extension the app writes for Pi: its permission checks and the app's MCP server.
    fileOptions: ["--extension", "-e"],
    // Its folder of settings and sign-in, when the person moved it.
    carries: ["PI_CODING_AGENT_DIR"],
    signIn: [".pi/agent/auth.json", ".pi/agent/models.json", ".pi/agent/settings.json"],
    ranOn: ["darwin"],
  },
  antigravity: {
    name: "antigravity",
    // One file of 226 MB that unpacks itself into the temp folder it is given.
    standalone: true,
    // Its language server listens on this computer for the program's own parts.
    listens: true,
    // Go asks a macOS service for `localhost`; this makes it read `/etc/hosts` itself.
    environment: () => ({ GODEBUG: "netdns=go" }),
    // The app's switches for it, a key when the person signs in with one, and the variable that
    // makes it keep a Google sign-in in a file of the profile and not in the Keychain.
    keeps: [
      "AGY_*",
      "GEMINI_API_KEY",
      "GOOGLE_API_KEY",
      "SSH_CONNECTION",
      "PYTHONUNBUFFERED",
      "ELECTRON_RUN_AS_NODE",
    ],
    // The profile the app keeps for it, sign-in included, outside the person's own `~/.gemini`.
    carries: ["GEMINI_HOME"],
    folderOptions: ["--gemini-dir"],
    // A real chat signed in with a Google account kept in the profile's file: Gemini 4 Neon on
    // macOS, Gemini 3.8 Flash on Linux (Ubuntu 24.04, WSL2) with the bubblewrap the app carries.
    ranOn: ["darwin", "linux"],
  },
};

/** What a provider's program is confined with on a system, or why it is not. */
export const confinableTool = (
  driver: string,
  platform: string,
): DescribedTool | "noDescription" | "notProven" | "operatingSystem" => {
  const tool = CONFINED_TOOLS[driver];
  if (tool === undefined) return "noDescription";
  if (platform !== "darwin" && platform !== "linux") return "operatingSystem";
  return tool.ranOn.includes(platform) ? tool : "notProven";
};
