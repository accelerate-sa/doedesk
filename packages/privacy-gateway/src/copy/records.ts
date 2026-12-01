/**
 * What an AI tool's own folder holds. Its records of past chats hold real contents from Unmasked
 * chats and terminal use. A confined chat reaches only the sign-in it names in its description
 * (`ConfinedTool.ownFolder`); the isolation runner prints entries on neither list here
 * (`unclassifiedEntries`).
 */

/** An entry by name, or every entry starting so when it ends in `*`, with why it is a record. */
export type Records = Readonly<Record<string, string>>;

export interface ToolFolder {
  /** Holds what past chats said, read or changed: never opened. */
  readonly records: Records;
  /** Looked at, and holds no customer data. */
  readonly known: ReadonlyArray<string>;
}

/** Claude Code's settings folder (`~/.claude`, or `CLAUDE_CONFIG_DIR`). Seen with 2.1.332. */
export const CLAUDE_FOLDER: ToolFolder = {
  records: {
    projects: "every past conversation's transcript",
    sessions: "the state of past sessions",
    "history.jsonl": "every prompt typed",
    "file-history": "copies of files past chats changed",
    "paste-cache": "text pasted into past chats",
    "image-cache": "pictures from past chats",
    "shell-snapshots": "the shell of past sessions",
    "session-env": "the environment of past sessions",
    backups: "copies of the state file, with past projects in it",
    ".claude.json": "the state file when the folder is named: past projects and their history",
    debug: "debug logs of past sessions, with prompts and paths",
    "child-logs": "logs of past sessions' helpers",
    todos: "past sessions' task lists",
    tasks: "past sessions' tasks",
    plans: "plans written in past chats",
    "file-transfers": "files sent in past chats",
    downloads: "files past chats downloaded",
    uploads: "files past chats uploaded",
    "scheduled-tasks": "scheduled prompts and their results",
    daemon: "background sessions",
    jobs: "background sessions",
    "bridge-spawn": "sessions handed over to another surface",
    remote: "remote sessions",
    telemetry: "queued usage events, which name files",
    "usage-data": "usage records of past sessions",
    "api-dumps": "requests of past sessions",
  },
  known: [
    ".credentials.json",
    "settings.json",
    "settings.local.json",
    "CLAUDE.md",
    ".mcp.json",
    "skills",
    "plugins",
    "agents",
    "commands",
    "rules",
    "hooks",
    "output-styles",
    "ide",
    "cache",
    "chrome",
    "stats-cache.json",
    "mcp-needs-auth-cache.json",
    ".last-cleanup",
    ".last-update-result.json",
    ".oauth_refresh.lock",
    ".oauth_refresh.lock.owner",
    ".device-keys.json",
    ".device-keys.lock",
  ],
};

/** Codex's home (`~/.codex`, or `CODEX_HOME`). Seen with 0.172.0. */
export const CODEX_FOLDER: ToolFolder = {
  records: {
    sessions: "every past conversation",
    archived_sessions: "archived past conversations",
    "history.jsonl": "every prompt typed",
    "session_index.jsonl": "past conversations' titles",
    "memories*": "what past chats asked it to remember",
    "logs_*": "logs of past sessions",
    "goals_*": "past goals",
    "thread_history_*": "past conversations",
    "state_*": "past conversations' records",
    "queue_*": "queued prompts",
    log: "logs of past sessions",
    generated_images: "pictures past chats made",
    visualizations: "what past chats drew",
    "dictation-history": "dictated prompts",
    "transcription-history.jsonl": "dictated prompts",
    "ambient-suggestions": "suggestions drawn from past work",
    shell_snapshots: "the shell of past sessions",
    worktrees: "copies of folders past chats worked in",
    automations: "scheduled prompts",
    "external_agent_session_imports.json": "conversations imported from other tools",
    "rollout-migrations": "past conversations, being moved",
  },
  known: [
    "auth.json",
    "config.toml",
    "AGENTS.md",
    "skills",
    "plugins",
    "rules",
    "bin",
    "packages",
    "vendor_imports",
    "models_cache.json",
    "version.json",
    "installation_id",
    "cache",
    "tmp",
  ],
};

/** Gemini's folder (`~/.gemini`), and Antigravity's inside it. */
export const GEMINI_FOLDER: ToolFolder = {
  records: {
    history: "past conversations",
    tmp: "past sessions' files and checkpoints",
    "antigravity/brain": "what past chats learned",
    "antigravity/conversations": "past conversations",
    "antigravity/implicit": "past conversations' context",
    "antigravity/knowledge": "what past chats learned",
    "antigravity/context_state": "past conversations' context",
    "antigravity/html_artifacts": "what past chats made",
    "antigravity/playground": "past chats' scratch files",
    "antigravity-cli": "past conversations of its command line",
  },
  known: [
    "settings.json",
    "GEMINI.md",
    "oauth_creds.json",
    "google_accounts.json",
    "installation_id",
    "config",
    "state.json",
    "trustedFolders.json",
    "projects.json",
    "antigravity",
  ],
};

const matches = (pattern: string, name: string): boolean =>
  pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern;

/** Whether an entry of the folder, by its path relative to the folder, is a record. */
export const isRecord = (folder: ToolFolder, entry: string): boolean =>
  Object.keys(folder.records).some(
    (pattern) => matches(pattern, entry) || entry.startsWith(`${pattern.replace(/\*$/u, "")}/`),
  );

/** Entries on neither list, for a person to classify. */
export const unclassifiedEntries = (
  folder: ToolFolder,
  entries: ReadonlyArray<string>,
): ReadonlyArray<string> =>
  entries.filter((entry) => !isRecord(folder, entry) && !folder.known.includes(entry));
