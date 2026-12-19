import { claudeCopySession, type MaskingCore } from "@t3tools/privacy-gateway";
import type { WorkingCopy } from "@t3tools/provider-core/server/workingCopy";

/** The parts of a Claude Agent SDK query that say what the program may reach. */
interface ConfinableQuery {
  readonly cwd?: string | undefined;
  readonly settings?: unknown;
  readonly extraArgs?: Readonly<Record<string, string | null>> | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly hooks?: Readonly<Record<string, ReadonlyArray<unknown> | undefined>> | undefined;
  readonly disallowedTools?: ReadonlyArray<string> | undefined;
  readonly additionalDirectories?: ReadonlyArray<string> | undefined;
  readonly settingSources?: ReadonlyArray<"user" | "project" | "local"> | undefined;
  readonly title?: unknown;
}

type Settings = Readonly<Record<string, unknown>>;

const settingsObject = (settings: unknown): Settings =>
  typeof settings === "object" && settings !== null ? (settings as Settings) : {};

// A browser extension runs outside the sandbox. Windows environment names ignore case.
export const claudeCopyEnvironment = <Value>(env: Readonly<Record<string, Value>>) =>
  Object.fromEntries(
    Object.entries(env).filter(([name]) => name.toUpperCase() !== "CLAUDE_CODE_ENABLE_CFC"),
  );

export const claudeCopyExtraArgs = (args: ConfinableQuery["extraArgs"]) => {
  const { chrome: _chrome, ...rest } = args ?? {};
  return { ...rest, "no-chrome": null };
};

/**
 * The keys that keep a session in its copy, laid over any settings, so a change of settings
 * while the session runs cannot take them off.
 */
export const withCopyConfinement = <Flags extends object>(
  settings: Flags | undefined,
  confinement: Settings,
): Flags => {
  const env = settingsObject(settings).env;
  return {
    ...settings,
    ...confinement,
    ...(env === undefined ? {} : { env: claudeCopyEnvironment(settingsObject(env)) }),
    permissions: {
      ...settingsObject(settingsObject(settings).permissions),
      ...settingsObject(confinement.permissions),
    },
  } as Flags;
};

/**
 * A Claude Code query as it is started in a chat's de-identified copy, whole in the app's
 * sandbox. The settings, skills and plugins it loads are the copies in the chat's own home and
 * what is in the copy; the only MCP server is the app's own.
 */
export const confineClaudeQuery = <Query extends ConfinableQuery, Servers extends object>(input: {
  readonly options: Query;
  readonly mcpServers: Servers | undefined;
  readonly copy: WorkingCopy;
  readonly core: MaskingCore;
  readonly platform: string;
  /** The MCP server the app itself answers for. */
  readonly ownMcpServer: string;
  /** The program runs whole in the app's sandbox or container, with this settings folder in it. */
  readonly contained: { readonly home: string };
}) => {
  const session = claudeCopySession(input.core, input.copy, {
    platform: input.platform,
    allowedMcpServers: [input.ownMcpServer],
    contained: input.contained,
  });
  const { options } = input;
  // The chat's title is the person's wording and may name a client: the program names its own
  // conversation, from what it sees in the copy.
  const { title: _title, ...kept } = options;
  const hooks = options.hooks ?? {};
  const own = Object.entries(input.mcpServers ?? {}).filter(
    ([name]) => name === input.ownMcpServer,
  );
  return {
    confinement: session.settings as Settings,
    mcpServers: (own.length === 0 ? undefined : Object.fromEntries(own)) as Servers | undefined,
    options: {
      ...kept,
      cwd: session.cwd,
      // A settings file named on the command line is the person's: it is not loaded here.
      settings: withCopyConfinement(
        typeof options.settings === "object" && options.settings !== null ? options.settings : {},
        session.settings,
      ),
      // "user" is the chat's own home, where the person's reusable settings were copied.
      settingSources: options.settingSources ?? (["user", "project", "local"] as const),
      strictMcpConfig: true,
      additionalDirectories: [session.cwd],
      disallowedTools: [
        ...new Set([...(options.disallowedTools ?? []), ...session.disallowedTools]),
      ],
      extraArgs: claudeCopyExtraArgs(options.extraArgs),
      env: { ...claudeCopyEnvironment(options.env ?? {}), ...session.environment },
      hooks: {
        ...hooks,
        // The copy's check runs first: a tool that reaches outside is refused before any other.
        PreToolUse: [...session.hooks.PreToolUse, ...(hooks.PreToolUse ?? [])],
        PostToolUse: [...(hooks.PostToolUse ?? []), ...session.hooks.PostToolUse],
      },
    },
  };
};
