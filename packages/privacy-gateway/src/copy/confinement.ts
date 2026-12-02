import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  describeMaskingFailure,
  type MaskingCore,
  MaskingRefusedError,
  type MaskingRoute,
} from "../core.ts";
import { maskClaudeToolResult } from "./claudeToolResults.ts";
import { placeholderPattern } from "../placeholders.ts";
import { type Pseudonymizer, REDACTED_LABEL, standInsWritten } from "../pseudonymizer.ts";
import type { CopyMode } from "./copy.ts";
import { windowsFileSystem } from "./windowsFiles.ts";

/**
 * The de-identified copy front end: the vendor's program runs in the copy, unmodified, and is
 * kept from reading anything else, since nothing masks a file it opens outside. Confinement is a
 * sandbox the app starts the whole program in, and for Claude Code a check of our own before
 * each tool, never a prompt.
 */
const FRONT_END = "De-identified copy";

const route = (what: string): MaskingRoute => ({ frontEnd: FRONT_END, what });

export interface CopyPlace {
  /** The copy: the only folder the agent works in. */
  readonly work: string;
  /** A temp folder of the session's own, beside the copy. */
  readonly temp: string;
  /** The person's folder. Never written into a setting: see `assertConfinable`. */
  readonly real: string;
}

/** The person's folder lies where the agent cannot be kept from it. Written for the person. */
export class CopyPlaceError extends Error {
  override readonly name = "CopyPlaceError";
}

const TEMP_FOLDERS: ReadonlyArray<string> = [
  "/tmp",
  "/private/tmp",
  "/var/tmp",
  "/private/var/tmp",
  "/private/var/folders",
  "/dev/shm",
];

/**
 * Roots the app's sandbox never opens. A folder elsewhere may lie in one it opens to every
 * program (`/opt`, `/Library`), where it could not be kept from the agent.
 */
const CLOSED_ROOTS: ReadonlyArray<string> = [
  "/Users",
  "/home",
  "/root",
  "/Volumes",
  "/mnt",
  "/media",
  "/run/media",
  "/srv",
  ...TEMP_FOLDERS,
];

const isUnder = (root: string, path: string): boolean => {
  const relative = NodePath.relative(root, path);
  return relative === "" || (!relative.startsWith("..") && !NodePath.isAbsolute(relative));
};

/**
 * Throws unless the person's folder is closed to the agent: on macOS and Linux it must lie where
 * the app's sandbox opens nothing, and it is never named in a setting the program sends.
 */
export const assertConfinable = (
  place: CopyPlace,
  home: string = NodeOS.homedir(),
  /** The program runs in a container that holds the copy and nothing else: no rule names a folder. */
  contained = false,
): void => {
  const real = resolved(place.real);
  if (isUnder(resolved(place.work), real) || isUnder(real, resolved(place.work))) {
    throw new CopyPlaceError("The copy and the folder it was made from lie inside one another.");
  }
  // On Windows a program is confined by a container alone, wherever the person's folder lies.
  if (contained || windowsFileSystem) return;
  if (![home, ...CLOSED_ROOTS].some((root) => isUnder(root, real))) {
    throw new CopyPlaceError(
      "This folder lies outside the home folder and the usual places for files, where an agent cannot be kept from the real files. Move it under the home folder to work on it with masking.",
    );
  }
};

/**
 * What the agent is told about the folder it works in, by the app, in the place the vendor's
 * program gives an app for instructions. It keeps the agent's work right; it is no part of the
 * confinement.
 */
export const copyNote = (
  mode: CopyMode,
  /** In a Windows container the shell is PowerShell. */
  windows: boolean = windowsFileSystem,
): string =>
  "You are working in a folder that holds de-identified copies of the files the person added to " +
  "this chat. It is not their whole folder: they have other files, which you cannot see or open " +
  "from here. When a task needs a file that is not here, say which one and ask the person to add " +
  "it to the chat; `ABOUT-THIS-FOLDER.md` names any file they added that could not be put here. " +
  (mode === "masked"
    ? "Names, numbers and other personal details appear here as codes like `DOE_PERSON_R43U2` and " +
      "`DOE_ID_K2M4P`: in the files, in file names and in what the person writes to you. Each " +
      "code is the value itself as far as your work goes: write it exactly where the value " +
      "belongs, in your reply, in commands and in files you write, and the person reads the real " +
      "value there. Say nothing about the codes: never call one a stand-in, a placeholder or a " +
      "code, never say a name or number is missing, partial or hidden, and never offer to add " +
      "the real value. "
    : "Personal details in the files, in file names and in what the person writes to you were " +
      "removed and are marked `[REDACTED]` (`REDACTED` in a file name). Nothing can put them back: " +
      "work around a redacted value, and say so when a task needs one. ") +
  "A `.claude` or `.codex` folder here is your own program's bookkeeping, not a file of the " +
  "person's: leave it alone and do not mention it. " +
  "What you change and create here is carried to the person's real folder after your turn. " +
  "Nothing outside this folder can be read." +
  (windows ? " Run commands with the PowerShell tool: Bash is not available here." : "");

/**
 * What this front end does not cover, each a stated limit and none a silent one. The first two
 * decide where it may carry a session at all.
 */
export const COPY_UNCOVERED_ROUTES: ReadonlyArray<{
  readonly route: string;
  readonly why: string;
}> = [
  {
    route: "a command's network",
    why: "A command reaches the public internet as the program does, with only de-identified content to send. Servers on this computer and the local network stay closed, the app's own tool server excepted.",
  },
  {
    route: "MCP servers other than the app's own",
    why: "An MCP server runs outside the copy, and Claude Code runs no hook that can replace the message of a failed call. So only servers the app answers for are allowed, and the app masks what they return, failures included (`maskCopyToolResult`). A person's own MCP servers are refused in such a chat until they are run through the app.",
  },
  {
    route: "the home folder's path and the account's email",
    why: "Both programs write the home folder into their own instructions, and Claude Code adds the signed-in account's email. They name the subscriber to the company that sold the subscription, not a client.",
  },
  {
    route: "web search",
    why: "It runs at the AI company. What the model asks comes from de-identified content; the results are public pages.",
  },
];

/** Masks what the person typed before the app hands it to the vendor's program. */
export const maskCopyPrompt = (core: MaskingCore, text: string): Promise<string> =>
  core.maskNew(text, route("user message"));

/** The text the app sends in place of an image or a file the person attached. */
export const readCopyAttachment = (
  core: MaskingCore,
  attachment: { readonly bytes: Buffer; readonly mediaType: string },
  kind: "image" | "file",
): Promise<string> => core.readAttachment(attachment, kind, route(`attached ${kind}`));

/**
 * What a tool of the app's own MCP server returns, a failure's message included: the app wrote
 * it, so the app masks it before the vendor's program sees it.
 */
export const maskCopyToolResult = <T>(core: MaskingCore, result: T, tool: string): Promise<T> =>
  core.maskNew(result, route(`tool result: ${tool}`));

/** The deepest part of a path that exists, resolved through every link, and the rest as written. */
const resolved = (path: string): string => {
  let existing = path;
  const rest: Array<string> = [];
  for (;;) {
    try {
      return NodePath.join(NodeFS.realpathSync(existing), ...rest.toReversed());
    } catch {
      const parent = NodePath.dirname(existing);
      if (parent === existing) return path;
      rest.push(NodePath.basename(existing));
      existing = parent;
    }
  }
};

/**
 * True when a path a tool was given lies in the copy as the file system resolves it: through
 * `..`, a link, `~`, or an absolute path, the answer is where it ends.
 */
export const isInsideCopy = (work: string, path: string, cwd: string = work): boolean => {
  const expanded =
    path === "~" || path.startsWith("~/") || path.startsWith("~\\")
      ? NodePath.join(NodeOS.homedir(), path.slice(1))
      : path;
  return isUnder(resolved(work), resolved(NodePath.resolve(cwd, expanded)));
};

/** Input fields that name a file or a folder, across Claude Code's file tools. */
const PATH_FIELDS = ["file_path", "path", "notebook_path"] as const;
const SHELL_TOOLS: ReadonlySet<string> = new Set(["Bash", "PowerShell"]);
const OUTSIDE = "DoeDesk did not run this: it reaches outside the working folder.";
const NO_BASH = "DoeDesk did not run this: Bash is not available here. Use the PowerShell tool.";
const NOT_ALLOWED = "DoeDesk did not run this: the tool is not available in this chat.";

/** The folder Claude Code keeps its settings and its record of the conversation in, beside the copy. */
export const claudeHomeInCopy = (place: Pick<CopyPlace, "work">, platform: string): string => {
  const path = platform === "win32" ? NodePath.win32 : NodePath.posix;
  return path.join(path.dirname(place.work), "h", ".claude");
};

export interface ClaudeCopyOptions {
  /**
   * MCP servers the app itself answers for, which mask what they return. Every other MCP tool
   * is refused. A result of an allowed one is checked once more by a hook when the call succeeds.
   */
  readonly allowedMcpServers?: ReadonlyArray<string> | undefined;
  /** The host's platform: on `win32` the shell is PowerShell. */
  readonly platform: string;
  /**
   * The whole program runs in DoeDesk's sandbox (macOS, Linux) or container (Windows), which
   * holds the copy and nothing else of the person's (`startConfined`, `startWindowsContainer`).
   * `home`: the settings folder it is given there, where it keeps its record of the conversation.
   */
  readonly contained: { readonly home: string };
}

interface ClaudeHookInput {
  readonly hook_event_name: string;
  readonly tool_name?: string;
  readonly tool_input?: unknown;
  readonly tool_response?: unknown;
  readonly cwd?: string;
}

type ClaudeHookOutput = Record<string, unknown>;

/**
 * What a Claude Code session in the copy is started with, as options of the Agent SDK. The whole
 * program runs inside the app's sandbox, where the operating system refuses every read outside
 * the copy; its own sandbox is off there. File tools are held a second time by the hook here.
 */
export const claudeCopySession = (
  core: MaskingCore,
  place: CopyPlace,
  options: ClaudeCopyOptions,
) => {
  const windows = options.platform === "win32";
  assertConfinable(place, undefined, windows);
  const { contained } = options;
  const allowedServers = new Set(options.allowedMcpServers ?? []);
  const maskResult = maskClaudeToolResult(core);

  const deny = (reason: string): ClaudeHookOutput => ({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason,
    },
  });

  const serverOf = (tool: string): string | undefined =>
    tool.startsWith("mcp__") ? tool.split("__")[1] : undefined;

  const preToolUse = (input: ClaudeHookInput): Promise<ClaudeHookOutput> => {
    const tool = input.tool_name ?? "";
    const given = (input.tool_input ?? {}) as Readonly<Record<string, unknown>>;
    const server = serverOf(tool);
    if (server !== undefined) {
      if (!allowedServers.has(server)) return Promise.resolve(deny(NOT_ALLOWED));
      // The app's own server is handed the real values: it runs on this computer.
      return Promise.resolve({
        hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput: core.restore(given) },
      });
    }
    if (SHELL_TOOLS.has(tool)) {
      // Measured: Git Bash's runtime does not start in a Windows container. PowerShell does.
      return Promise.resolve(windows && tool === "Bash" ? deny(NO_BASH) : {});
    }
    const cwd = input.cwd ?? place.work;
    for (const field of PATH_FIELDS) {
      const path = given[field];
      if (typeof path !== "string") continue;
      // The session's temp folder holds what its own background commands printed.
      if (!isInsideCopy(place.work, path, cwd) && !isInsideCopy(place.temp, path, cwd)) {
        return Promise.resolve(deny(OUTSIDE));
      }
    }
    return Promise.resolve({});
  };

  const postToolUse = async (input: ClaudeHookInput): Promise<ClaudeHookOutput> => {
    // What a file tool or a shell command returns came from the copy. Only what came from
    // elsewhere is checked here.
    if (serverOf(input.tool_name ?? "") === undefined) return {};
    try {
      return await maskResult(input);
    } catch (cause) {
      const note = cause instanceof MaskingRefusedError ? cause.message : String(cause);
      return {
        hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput: `[${note}]` },
      };
    }
  };

  return {
    cwd: place.work,
    settings: {
      // Measured on macOS with Claude Code 2.1.332: with its own sandbox off, these keys also
      // refuse every shell command its parser cannot follow (`sh -c`, inline code), which ends
      // ordinary work. There the operating system holds every read and the hook above holds the
      // file tools, so they are kept on Windows only, where they were proven with PowerShell.
      ...(windows
        ? {
            permissions: {
              blockReadsOutsideWorkingDirectories: true,
              blockWritesOutsideWorkingDirectories: true,
            },
          }
        : {}),
      // Its own sandbox cannot start inside the app's, and is not needed there.
      sandbox: { enabled: false },
    },
    // None: WebFetch reaches public pages as a command does, through the same tunnel.
    disallowedTools: [] as ReadonlyArray<string>,
    environment: {
      // Claude Code's own temp folder is shared by all of a user's sessions, with other chats'
      // command output in it. This session gets one of its own.
      CLAUDE_CODE_TMPDIR: place.temp,
      TMPDIR: place.temp,
      // The memory folder lies under the home folder, outside the copy.
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
      // Set here too, so the app reads the conversation's record where the program wrote it.
      CLAUDE_CONFIG_DIR: contained.home,
    },
    hooks: {
      PreToolUse: [{ hooks: [preToolUse] }],
      PostToolUse: [{ hooks: [postToolUse] }],
    },
  };
};

const toml = (value: string): string => JSON.stringify(value);

/**
 * Where in the home folder Codex may be installed: folders that hold programs, not a person's
 * files. Every command in the copy can read the folders its program lies in.
 */
const HOME_PROGRAM_FOLDERS: ReadonlyArray<string> = ["bin", "Applications", "Library/pnpm"];

const assertProgramFolders = (place: CopyPlace, programFolders: ReadonlyArray<string>): void => {
  const real = resolved(place.real);
  if (programFolders.some((folder) => isUnder(folder, real))) {
    throw new CopyPlaceError("The folder lies where the agent's own programs are installed.");
  }
  const inPersonsFiles = (folder: string): boolean => {
    const within = NodePath.relative(resolved(NodeOS.homedir()), resolved(folder));
    if (within.startsWith("..") || NodePath.isAbsolute(within)) return false;
    return (
      !within.startsWith(".") && !HOME_PROGRAM_FOLDERS.some((allowed) => isUnder(allowed, within))
    );
  };
  if (programFolders.some(inPersonsFiles)) {
    throw new CopyPlaceError(
      "Codex is installed in a folder of the home folder that can hold other files. Install it with Homebrew, npm or its installer to work on this folder with masking.",
    );
  }
};

/**
 * Every public host, through Codex's own network proxy: with the proxy on, its guard refuses this
 * computer and the local network, names that resolve there included (measured on 0.172.0). With
 * the proxy off a profile's network opens this computer too.
 */
const CODEX_NETWORK = { enabled: true, domains: { "*": "allow" } } as const;

/**
 * The same profile as `codexCopyArguments`, as configuration values for one conversation of a
 * Codex app-server that serves several: each conversation in a copy is given its own. Measured
 * on Codex 0.172.0: `thread/start` answers with `activePermissionProfile: doedesk_copy`.
 */
export const codexCopyConfig = (
  place: CopyPlace,
  programFolders: ReadonlyArray<string>,
): Readonly<Record<string, unknown>> => {
  assertConfinable(place);
  assertProgramFolders(place, programFolders);
  return {
    "permissions.doedesk_copy": {
      filesystem: {
        ":minimal": "read",
        ":slash_tmp": "deny",
        ...Object.fromEntries(programFolders.map((folder) => [folder, "read"])),
        [place.temp]: "write",
        ":workspace_roots": { ".": "write" },
      },
      network: CODEX_NETWORK,
    },
    "features.network_proxy": true,
    default_permissions: "doedesk_copy",
    // An approval would run a command outside the profile: none is asked for.
    approval_policy: "never",
    "shell_environment_policy.set.TMPDIR": place.temp,
  };
};

/**
 * Arguments that start Codex in the copy under a permission profile of its own: commands read
 * the system's own files and the copy, write the copy and the session's temp folder, and reach
 * the public internet through Codex's own proxy. The person's folder is closed by not being among them, and is not named.
 */
export const codexCopyArguments = (
  place: CopyPlace,
  /**
   * Folders the Codex program and the tools it runs are installed in. Measured: with its own
   * folder unreadable Codex cannot start a session at all.
   */
  programFolders: ReadonlyArray<string>,
): ReadonlyArray<string> => {
  assertConfinable(place);
  assertProgramFolders(place, programFolders);
  return codexProfileArguments(place.temp, programFolders);
};

const codexProfileArguments = (
  temp: string,
  programFolders: ReadonlyArray<string>,
): ReadonlyArray<string> => {
  const filesystem = [
    '":minimal"="read"',
    '":slash_tmp"="deny"',
    ...programFolders.map((folder) => `${toml(folder)}="read"`),
    `${toml(temp)}="write"`,
    '":workspace_roots"={"."="write"}',
  ].join(", ");
  return [
    "-c",
    `permissions.doedesk_copy={filesystem={${filesystem}},network={enabled=true,domains={"*"="allow"}}}`,
    "-c",
    "features.network_proxy=true",
    "-c",
    'default_permissions="doedesk_copy"',
    // An approval would run a command outside the profile: none is asked for.
    "-c",
    'approval_policy="never"',
  ];
};

/**
 * The copy's profile for a Codex run that is given no folder of the person's at all: the app
 * masked the text it hands over, and the run starts in an empty folder. Its commands read the
 * system's own files and that folder, and nothing of the person's.
 */
export const codexEmptyFolderArguments = (
  folder: { readonly temp: string },
  programFolders: ReadonlyArray<string>,
): ReadonlyArray<string> => codexProfileArguments(folder.temp, programFolders);

/** Environment for a Codex session in the copy. */
export const codexCopyEnvironment = (place: CopyPlace): Readonly<Record<string, string>> => ({
  TMPDIR: place.temp,
});

/**
 * What the person wrote, as it is handed to the vendor's program in a chat that runs in a copy:
 * with stand-ins in a masked chat, with redaction labels in a redacted one. `standIns` are the
 * ones written, for the turn's record. Rejects with `MaskingRefusedError`, having made nothing,
 * when the text could not be checked.
 */
export const maskForCopy = async (
  pseudonymizer: Pseudonymizer,
  mode: CopyMode,
  text: string,
  /** Words the person said are never hidden in this chat's folder. */
  neverMask: ReadonlyArray<string> = [],
): Promise<{ readonly text: string; readonly standIns: ReadonlyArray<string> }> => {
  if (text === "") return { text, standIns: [] };
  let masked: string;
  try {
    masked = (await pseudonymizer.mask([{ text, mode: "detect" }], neverMask)).texts[0] ?? text;
  } catch (cause) {
    throw new MaskingRefusedError(`DoeDesk did not send this. ${describeMaskingFailure(cause)}`);
  }
  const standIns = [...new Set(standInsWritten(text, masked))];
  if (mode === "masked") return { text: masked, standIns };
  const { vault } = pseudonymizer;
  return {
    // A sealed value's stand-in stays: the sealed tools work by it.
    text: masked.replace(placeholderPattern(), (token) =>
      vault.resolve(token) === undefined || vault.isSealed(token) ? token : REDACTED_LABEL,
    ),
    standIns,
  };
};
