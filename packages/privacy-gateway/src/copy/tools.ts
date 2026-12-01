import * as NodePath from "node:path";

import { CLAUDE_FOLDER } from "./records.ts";
import type { ConfinedTool } from "./sandbox.ts";

/** A described program, and the operating systems a real chat of it was run confined on. */
export interface DescribedTool extends ConfinedTool {
  /**
   * `darwin`, `linux`: where the real program carried a real chat inside the sandbox. A program
   * gets a Masked or Redacted chat only on a system listed here: a description alone, or a run
   * of the hostile stand-in alone, is not enough.
   */
  readonly ranOn: ReadonlyArray<string>;
}

/** Reusable Claude Code customizations copied into a confined chat's isolated home. */
export const CLAUDE_CUSTOMIZATION_ENTRIES: ReadonlyArray<string> = [
  "settings.json",
  "CLAUDE.md",
  "rules",
  "skills",
  "agents",
  "commands",
  "output-styles",
  "hooks",
  "plugins",
];

/** Reusable Codex customizations copied into a confined chat's isolated home on Windows. */
export const CODEX_CUSTOMIZATION_ENTRIES: ReadonlyArray<string> = [
  "AGENTS.md",
  "skills",
  "prompts",
];

/** The entries of Antigravity's profile a confined chat starts from: sign-in, settings, and skills. */
export const ANTIGRAVITY_PROFILE_FILES: ReadonlyArray<string> = [
  "antigravity-acp/antigravity-oauth-token",
  "antigravity-acp/settings.json",
  "config/config.json",
  "GEMINI.md",
  "config/skills",
];

/** Reusable Pi files and folders copied from `PI_CODING_AGENT_DIR`; past `sessions/` stay out. */
export const PI_CARRIED_ENTRIES: ReadonlyArray<string> = [
  "auth.json",
  "models.json",
  "settings.json",
  "AGENTS.md",
  "skills",
  "extensions",
  "prompts",
  "themes",
];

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
    // Sign-in stays in Keychain (macOS) or in place under its lock (Linux). Reusable settings,
    // instructions, skills, and plugins are copied into the chat's isolated home and synced back
    // by `configSync` according to execution mode; past chats and unknown files stay out.
    ownFolder: {
      variable: "CLAUDE_CONFIG_DIR",
      inside: ".claude",
      folder: CLAUDE_FOLDER,
      signIn: [
        ".credentials.json",
        ".oauth_refresh.lock",
        ".oauth_refresh.lock.owner",
        ".device-keys.json",
        ".device-keys.lock",
      ],
      loaded: CLAUDE_CUSTOMIZATION_ENTRIES,
    },
    // On macOS its sign-in is the login Keychain's "Claude Code-credentials", named so only when
    // `CLAUDE_CONFIG_DIR` is unset: there it finds its folder by the home made for it.
    keychain: true,
    drops: (platform) => (platform === "darwin" ? ["CLAUDE_CONFIG_DIR"] : []),
    // Claude Code 2.1.332 with Claude Haiku 5.5, on macOS and on Linux (Ubuntu 24.04, WSL2).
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
    carriedFiles: PI_CARRIED_ENTRIES,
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
    // The profile the app keeps for it, outside the person's own `~/.gemini`: its sign-in and
    // settings alone. The profile also keeps every past chat (`brain`, `conversations`).
    carries: ["GEMINI_HOME"],
    folderOptions: ["--gemini-dir"],
    carriedFiles: ANTIGRAVITY_PROFILE_FILES,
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
