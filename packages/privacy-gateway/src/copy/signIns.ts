import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { SandboxUnavailableError } from "./sandbox.ts";

/**
 * How Claude Code's and Codex's sign-ins are handed to a program that runs whole in DoeDesk's
 * sandbox or container: read out by the app, where the person's home is open, and handed over
 * without what renews them. A confined program cannot renew, so it cannot replace the sign-in the
 * person's own program holds and sign them out.
 */

type Environment = Readonly<Record<string, string | undefined>>;

export interface SignInInput {
  /** The person's home folder. */
  readonly home: string;
  /** The program's home inside the sandbox, which holds no sign-in until this returns. */
  readonly inside: string;
  readonly environment: Environment;
  readonly now: number;
  /** The app's token service hands the program its tokens: there is no sign-in to copy. */
  readonly managed: boolean;
  /** The operating system the program runs on: on macOS Claude Code's sign-in is in the Keychain. */
  readonly platform: string;
  /** macOS: reads one item of the login Keychain by its service name. Given by a test. */
  readonly keychain?: (service: string) => string | undefined;
}

export interface HandedSignIn {
  readonly environment?: Readonly<Record<string, string>>;
  /** By path relative to the program's home inside. */
  readonly files?: Readonly<Record<string, string | Buffer>>;
}

/** Throws `SandboxUnavailableError`, in words for the person, when there is none to hand over. */
export type SignInHandOver = (input: SignInInput) => HandedSignIn;

const CLAUDE_SIGN_IN = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"];

/**
 * The login Keychain's item, read by `security`, the program Claude Code itself reads and writes
 * it with: the item lets `security` read it, so macOS shows the person nothing (measured with
 * Claude Code 2.1.332). Never with a `security` of another path.
 */
const securityKeychain = (service: string): string | undefined => {
  try {
    const value = NodeChildProcess.execFileSync(
      "/usr/bin/security",
      ["find-generic-password", "-s", service, "-w"],
      { encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
    // `security` prints a value that is not plain text as hexadecimal.
    return /^[0-9a-f]+$/iu.test(value) && value.length % 2 === 0
      ? Buffer.from(value, "hex").toString("utf8")
      : value;
  } catch {
    return undefined;
  }
};

/**
 * Claude Code's Keychain item: named after its settings folder when one is named, as Claude Code
 * names it (the first eight hexadecimal digits of the folder's SHA-256).
 */
export const claudeKeychainService = (configDir: string | undefined): string =>
  configDir === undefined || configDir === ""
    ? "Claude Code-credentials"
    : `Claude Code-credentials-${NodeCrypto.createHash("sha256").update(configDir).digest("hex").slice(0, 8)}`;

/**
 * Claude Code keeps its sign-in in the login Keychain on macOS and in `.credentials.json` under
 * its settings folder elsewhere. Only the access token goes in, as `CLAUDE_CODE_OAUTH_TOKEN`.
 */
export const claudeSignIn: SignInHandOver = ({
  home,
  inside,
  environment,
  now,
  platform,
  keychain = securityKeychain,
}) => {
  if (CLAUDE_SIGN_IN.some((name) => (environment[name] ?? "") !== "")) return {};
  const named = environment.CLAUDE_CONFIG_DIR;
  const own =
    named === undefined || named === "" || named.toLowerCase().startsWith(inside.toLowerCase());
  const settings = own ? NodePath.join(home, ".claude") : named;
  const stored = (): string | undefined => {
    if (platform === "darwin") {
      const item = keychain(claudeKeychainService(own ? undefined : named));
      if (item !== undefined) return item;
    }
    try {
      return NodeFS.readFileSync(NodePath.join(settings, ".credentials.json"), "utf8");
    } catch {
      return undefined;
    }
  };
  let token: unknown;
  let expires: unknown;
  try {
    const parsed = JSON.parse(stored() ?? "{}") as {
      readonly claudeAiOauth?: { readonly accessToken?: unknown; readonly expiresAt?: unknown };
    };
    token = parsed.claudeAiOauth?.accessToken;
    expires = parsed.claudeAiOauth?.expiresAt;
  } catch {
    token = undefined;
  }
  if (typeof token !== "string" || token === "") {
    throw new SandboxUnavailableError(
      "Claude Code is not signed in on this computer. Open Claude Code, sign in, and try again.",
    );
  }
  if (typeof expires === "number" && expires < now + 60_000) {
    throw new SandboxUnavailableError(
      "Claude Code's sign-in has to be renewed before a Masked or Redacted chat can use it. Open Claude Code once, then try again.",
    );
  }
  return { environment: { CLAUDE_CODE_OAUTH_TOKEN: token } };
};

const CODEX_SIGN_IN = ["OPENAI_API_KEY", "CODEX_API_KEY"];
/** Codex renews its sign-in itself when this little of it is left (`CHATGPT_ACCESS_TOKEN_REFRESH_WINDOW_MINUTES`). */
const CODEX_RENEWAL_WINDOW = 10 * 60_000;

/** The `exp` of a JWT, in milliseconds, without checking it: only Codex's own server does that. */
const expiresAt = (token: string): number | undefined => {
  try {
    const claims = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString()) as {
      readonly exp?: unknown;
    };
    return typeof claims.exp === "number" ? claims.exp * 1000 : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Codex keeps its sign-in in `auth.json` in its home. The program's home inside gets a copy
 * without the token that renews it. Codex renews its own every few days; each start of a chat
 * copies anew.
 */
export const codexSignIn: SignInHandOver = ({ home, inside, environment, now, managed }) => {
  if (managed || CODEX_SIGN_IN.some((name) => (environment[name] ?? "") !== "")) return {};
  const named = environment.CODEX_HOME;
  const codexHome =
    named === undefined || named === "" || named.toLowerCase().startsWith(inside.toLowerCase())
      ? NodePath.join(home, ".codex")
      : named;
  let stored: {
    readonly auth_mode?: unknown;
    readonly OPENAI_API_KEY?: unknown;
    readonly tokens?: Readonly<Record<string, unknown>>;
    readonly last_refresh?: unknown;
  };
  try {
    stored = JSON.parse(NodeFS.readFileSync(NodePath.join(codexHome, "auth.json"), "utf8"));
  } catch {
    stored = {};
  }
  if (typeof stored.OPENAI_API_KEY === "string" && stored.OPENAI_API_KEY !== "") {
    return {
      files: { ".codex/auth.json": JSON.stringify({ OPENAI_API_KEY: stored.OPENAI_API_KEY }) },
    };
  }
  const access = stored.tokens?.access_token;
  if (typeof access !== "string" || access === "") {
    throw new SandboxUnavailableError(
      "Codex is not signed in on this computer. Open Codex, sign in, and try again.",
    );
  }
  const expires = expiresAt(access);
  if (expires !== undefined && expires < now + CODEX_RENEWAL_WINDOW) {
    throw new SandboxUnavailableError(
      "Codex's sign-in has to be renewed before a Masked or Redacted chat can use it. Open Codex once, then try again.",
    );
  }
  const copy = {
    ...(stored.auth_mode === undefined ? {} : { auth_mode: stored.auth_mode }),
    OPENAI_API_KEY: null,
    tokens: { ...stored.tokens, refresh_token: "" },
    ...(stored.last_refresh === undefined ? {} : { last_refresh: stored.last_refresh }),
  };
  return { files: { ".codex/auth.json": JSON.stringify(copy) } };
};

export interface TokenRelay {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
}

/** The program's arguments with its token command pointed at a relay, and what the relay asks. */
export type TokenCommand = (
  args: ReadonlyArray<string>,
  relay: TokenRelay,
) =>
  | { readonly args: ReadonlyArray<string>; readonly broker: string; readonly request: string }
  | undefined;

const MANAGED_TOKEN = "__managed-chatgpt-token";
const CODEX_TOKEN_AUTH =
  /auth=\{command=("(?:[^"\\]|\\.)*"),args=(\[(?:[^\]"]|"(?:[^"\\]|\\.)*")*\])/u;

/**
 * Codex signed in with DoeDesk's "Continue with ChatGPT" asks DoeDesk for each access token by a
 * command (`CodexManagedRuntime`). Confined, that command is a relay that asks DoeDesk's token
 * service from outside: Codex inside never holds the sign-in.
 */
export const codexTokenCommand: TokenCommand = (args, relay) => {
  for (const [index, arg] of args.entries()) {
    const found = CODEX_TOKEN_AUTH.exec(arg);
    if (found === null) continue;
    let command: ReadonlyArray<string>;
    try {
      command = JSON.parse(found[2] ?? "") as ReadonlyArray<string>;
    } catch {
      continue;
    }
    const at = command.indexOf(MANAGED_TOKEN);
    const [broker, instanceId, environmentId, profileKey] = command.slice(at + 1);
    if (at < 0 || broker === undefined || profileKey === undefined) continue;
    const replaced = arg.replace(
      found[0],
      `auth={command=${JSON.stringify(relay.command)},args=${JSON.stringify(relay.args)}`,
    );
    return {
      args: args.map((value, position) => (position === index ? replaced : value)),
      broker,
      request: JSON.stringify({ version: 1, instanceId, environmentId, profileKey }),
    };
  }
  return undefined;
};
