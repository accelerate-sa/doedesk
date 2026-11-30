import * as NodeChildProcess from "node:child_process";
import * as NodeOS from "node:os";
import * as NodeReadline from "node:readline";

import { SandboxUnavailableError } from "./sandbox.ts";
import {
  CLAUDE_RENEWAL_NEEDED,
  CODEX_RENEWAL_NEEDED,
  type HandedSignIn,
  type SignInHandOver,
  type SignInInput,
} from "./signIns.ts";

/**
 * A confined program holds a sign-in it cannot renew. Outside the sandbox, before each turn and
 * shortly before it runs out, the app has the tool's own program renew the person's sign-in when
 * the tool would, and writes any newer one into the program's home, which it reads again itself.
 */

type Environment = Readonly<Record<string, string | undefined>>;

/** The tool's own program as the app would start it outside any sandbox. */
export interface RenewingProgram {
  readonly command: string;
  readonly environment: Environment;
  /** The program's home inside: a settings folder named there is not the person's. */
  readonly inside: string;
}

export interface SignInRenewal {
  /** How long before its end the tool's own program renews a sign-in: the app has it do so then. */
  readonly within: number;
  /** What the person reads when it cannot be renewed: signed out, or no network. */
  readonly expired: string;
  /** Runs the tool's own program on the person's own sign-in, until it has renewed it. */
  readonly renew: (program: RenewingProgram) => Promise<void>;
}

export interface SignInClock {
  readonly now: () => number;
  /** `run` settles when what the timer started has finished. */
  readonly setTimeout: (run: () => Promise<void>, delay: number) => unknown;
  readonly clearTimeout: (timer: unknown) => void;
}

const systemClock: SignInClock = {
  now: () => Date.now(),
  setTimeout: (run, delay) => setTimeout(() => void run(), delay).unref(),
  clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

/** A sign-in with less left than this is not handed over: a request would fail on the way. */
const LEAST_LEFT = 60_000;
/** After a renewal that did not happen, the next try. */
const RETRY = 60_000;

export interface KeptSignIn {
  /** What was handed over at the start: its variables are the program's. */
  readonly handed: HandedSignIn;
  /** Before each turn. Rejects with `SandboxUnavailableError`, in words for the person. */
  readonly ensure: () => Promise<void>;
  readonly stop: () => void;
}

export const keepSignIn = async (input: {
  readonly handOver: SignInHandOver;
  readonly request: SignInInput;
  /** Without, what is stored is handed over as it is: a sign-in that renews itself, or a key. */
  readonly renewal?: SignInRenewal | undefined;
  readonly program: RenewingProgram;
  /** Writes one file of the program's home, by its path relative to that home. */
  readonly write: (file: string, contents: string | Buffer) => void;
  readonly clock?: SignInClock;
}): Promise<KeptSignIn> => {
  const clock = input.clock ?? systemClock;
  const { renewal } = input;
  const written = new Map<string, string>();
  let timer: unknown;
  let running: Promise<HandedSignIn> | undefined;
  let stopped = false;
  /** When what the program holds runs out. */
  let holds: number | undefined;

  const schedule = (at: number | undefined) => {
    if (timer !== undefined) clock.clearTimeout(timer);
    timer = undefined;
    if (stopped || at === undefined || renewal === undefined) return;
    timer = clock.setTimeout(
      () => {
        timer = undefined;
        return ensure().catch(() => {
          // The next turn says it; until the handed one runs out, try again.
          if (!stopped && holds !== undefined && clock.now() < holds) {
            schedule(clock.now() + RETRY);
          }
        });
      },
      Math.max(at - clock.now(), 0),
    );
  };

  const writeOut = (handed: HandedSignIn): HandedSignIn => {
    for (const [file, contents] of Object.entries(handed.files ?? {})) {
      const text = typeof contents === "string" ? contents : contents.toString("base64");
      if (written.get(file) === text) continue;
      input.write(file, contents);
      written.set(file, text);
    }
    return handed;
  };

  const once = async (): Promise<HandedSignIn> => {
    let handed = input.handOver(input.request);
    if (renewal === undefined) return writeOut(handed);
    if (handed.expiresAt !== undefined && handed.expiresAt < clock.now() + renewal.within) {
      try {
        await renewal.renew(input.program);
      } catch {
        // Judged by what is stored after it.
      }
      handed = input.handOver(input.request);
    }
    if (handed.expiresAt !== undefined && handed.expiresAt < clock.now() + LEAST_LEFT) {
      throw new SandboxUnavailableError(renewal.expired);
    }
    writeOut(handed);
    holds = handed.expiresAt;
    // Inside the window in which the tool's own program renews, so that it does; a minute on
    // when it was already inside and did not.
    schedule(
      handed.expiresAt === undefined
        ? undefined
        : Math.max(handed.expiresAt - renewal.within + 30_000, clock.now() + RETRY),
    );
    return handed;
  };

  const run = (): Promise<HandedSignIn> => {
    running ??= once().finally(() => {
      running = undefined;
    });
    return running;
  };
  const ensure = async (): Promise<void> => {
    if (!stopped) await run();
  };

  const handed = await run();
  return {
    handed,
    ensure,
    stop: () => {
      stopped = true;
      if (timer !== undefined) clock.clearTimeout(timer);
      timer = undefined;
    },
  };
};

/** The longest a tool's own program may take to start and renew. */
const RENEWAL_TIMEOUT = 45_000;

/**
 * Starts the tool's program outside any sandbox, writes `requests` as JSON lines, and waits for
 * the answer that `done` recognises, its exit, or the time limit. Then it is ended.
 */
const converse = (
  command: string,
  args: ReadonlyArray<string>,
  environment: Environment,
  requests: ReadonlyArray<object>,
  done: (message: Readonly<Record<string, unknown>>) => boolean,
): Promise<void> =>
  new Promise((resolve) => {
    const child = NodeChildProcess.spawn(command, [...args], {
      cwd: NodeOS.tmpdir(),
      env: Object.fromEntries(
        Object.entries(environment).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      ),
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      clearTimeout(limit);
      child.stdin.end();
      // Given a moment to save what it renewed, then stopped.
      setTimeout(() => child.kill(), 5_000).unref();
    };
    const limit = setTimeout(end, RENEWAL_TIMEOUT);
    child.once("error", () => {
      end();
      resolve();
    });
    child.once("close", () => {
      end();
      resolve();
    });
    child.stdin.on("error", () => {});
    NodeReadline.createInterface({ input: child.stdout }).on("line", (line) => {
      try {
        if (done(JSON.parse(line) as Record<string, unknown>)) end();
      } catch {
        // Not a message.
      }
    });
    for (const request of requests) child.stdin.write(`${JSON.stringify(request)}\n`);
  });

const without = (environment: Environment, name: string, inside: string): Environment => {
  const value = environment[name];
  return value !== undefined && value.toLowerCase().startsWith(inside.toLowerCase())
    ? { ...environment, [name]: undefined }
    : environment;
};

/**
 * Claude Code renews its sign-in as it starts, before it answers the app's first request, when
 * less than five minutes are left (measured with 2.1.332). This is the start the app's own
 * status check makes: no prompt, so no request to the model; no settings, hooks or MCP servers.
 */
export const CLAUDE_RENEWAL: SignInRenewal = {
  within: 5 * 60_000,
  expired: CLAUDE_RENEWAL_NEEDED,
  renew: ({ command, environment, inside }) =>
    converse(
      command,
      [
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--setting-sources",
        "",
        "--strict-mcp-config",
        "--no-session-persistence",
        "--settings",
        '{"disableAllHooks":true}',
      ],
      { ...without(environment, "CLAUDE_CONFIG_DIR", inside), DISABLE_AUTOUPDATER: "1" },
      [{ type: "control_request", request_id: "renew", request: { subtype: "initialize" } }],
      (message) => message.type === "control_response",
    ),
};

/**
 * Codex renews its sign-in when ten minutes are left (`CHATGPT_ACCESS_TOKEN_REFRESH_WINDOW_MINUTES`);
 * its app-server's `account/read` with `refreshToken` renews it there and then. No conversation is
 * started.
 */
export const CODEX_RENEWAL: SignInRenewal = {
  within: 10 * 60_000,
  expired: CODEX_RENEWAL_NEEDED,
  renew: ({ command, environment, inside }) =>
    converse(
      command,
      ["app-server"],
      without(environment, "CODEX_HOME", inside),
      [
        { id: 1, method: "initialize", params: { clientInfo: { name: "doedesk", version: "1" } } },
        { method: "initialized" },
        { id: 2, method: "account/read", params: { refreshToken: true } },
      ],
      (message) => message.id === 2,
    ),
};
