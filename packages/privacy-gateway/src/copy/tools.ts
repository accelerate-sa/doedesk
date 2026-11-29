import type { ConfinedTool } from "./sandbox.ts";

/** A described program, and the operating systems a real chat of it was run confined on. */
export interface DescribedTool extends ConfinedTool {
  /**
   * `darwin`, `linux`: where the real program carried a real chat inside the sandbox. A program
   * gets a Masked or Redacted chat only on a system listed here: a description alone, or a run
   * of the hostile stand-in alone, is not enough.
   */
  readonly ranOn: ReadonlyArray<string>;
  /** The hosts a model is served from when it is not the program's own vendor's. */
  readonly modelHosts?: (model: string) => ReadonlyArray<string>;
}

/**
 * Companies a program can be pointed at for its model, by the name programs give them, and the
 * hosts each is reached at. A model of a company not listed here reaches nothing in a confined
 * chat: the tunnel refuses the host, and the program reports that it could not connect.
 */
const MODEL_COMPANY_HOSTS: Readonly<Record<string, ReadonlyArray<string>>> = {
  anthropic: ["api.anthropic.com"],
  openai: ["api.openai.com"],
  openrouter: ["openrouter.ai"],
  google: ["generativelanguage.googleapis.com"],
  groq: ["api.groq.com"],
  mistral: ["api.mistral.ai"],
  deepseek: ["api.deepseek.com"],
  xai: ["api.x.ai"],
};

/** `company/model`, as OpenCode and Pi name a model. */
const hostsOfCompanyModel = (model: string): ReadonlyArray<string> =>
  MODEL_COMPANY_HOSTS[model.split("/")[0]?.toLowerCase() ?? ""] ?? [];

/**
 * The programs the app confines in a sandbox of its own, by provider driver. A provider with no
 * entry gets no Masked or Redacted chat. Adding a program is adding an entry here, running the
 * hostile stand-in and one real chat, and then naming the system in `ranOn`.
 */
export const CONFINED_TOOLS: Readonly<Record<string, DescribedTool>> = {
  opencode: {
    name: "opencode",
    // Its own models and its model list.
    hosts: ["opencode.ai"],
    modelHosts: hostsOfCompanyModel,
    // The app's own settings for it (permissions, the app's MCP server) and its server password.
    keeps: ["OPENCODE_*"],
    signIn: [".local/share/opencode/auth.json"],
    ranOn: ["darwin", "linux"],
  },
  pi: {
    name: "pi",
    hosts: [],
    modelHosts: hostsOfCompanyModel,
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
    // Measured with runtime 1.5.20 on macOS, from the tunnel's record and the program's log. Left
    // off, and the chat still runs: `www.googleapis.com` (the account's name), `play.googleapis.com`
    // (usage reports), `aicode.googleapis.com` (a settings fetch that falls back to the first host).
    // Agent Platform needs Google Cloud credentials from outside the profile, so it gets no host.
    hosts: [
      // A Google-account sign-in: its account check, its model list and the chat itself.
      "daily-cloudcode-pa.googleapis.com",
      // The same sign-in renewed an hour after it was made: without it the chat cannot sign in.
      "oauth2.googleapis.com",
      // A sign-in with a Gemini API key sends its chat here (measured with a made-up key).
      "generativelanguage.googleapis.com",
    ],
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
    // A real chat with Gemini 4 Neon, signed in with a Google account kept in the profile's file.
    ranOn: ["darwin"],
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
