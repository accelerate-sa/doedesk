import { claudeCopySession, type MaskingCore } from "@t3tools/privacy-gateway";
import type { WorkingCopy } from "@t3tools/provider-core/server/workingCopy";

/** The parts of a Claude Agent SDK query that say what the program may reach. */
interface ConfinableQuery {
  readonly cwd?: string | undefined;
  readonly settings?: unknown;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly hooks?: Readonly<Record<string, ReadonlyArray<unknown> | undefined>> | undefined;
  readonly disallowedTools?: ReadonlyArray<string> | undefined;
  readonly additionalDirectories?: ReadonlyArray<string> | undefined;
  readonly plugins?: unknown;
  readonly title?: unknown;
}

type Settings = Readonly<Record<string, unknown>>;

const settingsObject = (settings: unknown): Settings =>
  typeof settings === "object" && settings !== null ? (settings as Settings) : {};

/**
 * The keys that keep a session in its copy, laid over any settings, so a change of settings
 * while the session runs cannot take them off.
 */
export const withCopyConfinement = <Flags extends object>(
  settings: Flags | undefined,
  confinement: Settings,
): Flags =>
  ({
    ...settings,
    ...confinement,
    permissions: {
      ...settingsObject(settingsObject(settings).permissions),
      ...settingsObject(confinement.permissions),
    },
  }) as Flags;

/**
 * A Claude Code query as it is started in a chat's de-identified copy: the configuration stage
 * one measured. The program is confined to the copy by its own documented settings and by a
 * check before each tool; it loads no settings file, skill or plugin of the person's, and no MCP
 * server but the app's own. The program itself is not changed, and nothing it sends is.
 */
export const confineClaudeQuery = <Query extends ConfinableQuery, Servers extends object>(input: {
  readonly options: Query;
  readonly mcpServers: Servers | undefined;
  readonly copy: WorkingCopy;
  readonly core: MaskingCore;
  readonly platform: string;
  /** The MCP server the app itself answers for. */
  readonly ownMcpServer: string;
  /** Windows: the program runs whole in a container, with this settings folder inside it. */
  readonly contained?: { readonly home: string } | undefined;
  /** Linux: the folder of the sandbox programs the app carries, put on the program's PATH. */
  readonly sandboxPrograms?: string | undefined;
}) => {
  const session = claudeCopySession(input.core, input.copy, {
    platform: input.platform,
    allowedMcpServers: [input.ownMcpServer],
    contained: input.contained,
    sandboxPrograms: input.sandboxPrograms,
  });
  const { options } = input;
  // The chat's title is the person's wording and may name a client: the program names its own
  // conversation, from what it sees in the copy.
  const { plugins: _plugins, title: _title, ...kept } = options;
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
      settingSources: [],
      strictMcpConfig: true,
      additionalDirectories: [session.cwd],
      disallowedTools: [
        ...new Set([...(options.disallowedTools ?? []), ...session.disallowedTools]),
      ],
      env: { ...options.env, ...session.environment },
      hooks: {
        ...hooks,
        // The copy's check runs first: a tool that reaches outside is refused before any other.
        PreToolUse: [...session.hooks.PreToolUse, ...(hooks.PreToolUse ?? [])],
        PostToolUse: [...(hooks.PostToolUse ?? []), ...session.hooks.PostToolUse],
      },
    },
  };
};
