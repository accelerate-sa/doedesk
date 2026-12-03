import {
  ProviderSetupError,
  type ProviderAuthMethod,
  type ProviderAuthState,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { ChildProcess, type ChildProcessSpawner } from "effect/process";
import { isLoopbackHost } from "@t3tools/shared/preview";

import type { ProviderAuthController } from "./ProviderAuthService.ts";

const AUTH_TIMEOUT_MS = 600_000;
const LOGOUT_TIMEOUT = "30 seconds";
const LOGIN_CODE_FIELD = "code";
const MAX_CODE_LENGTH = 4_096;
const MAX_STDERR_LENGTH = 4_096;
const BROWSER_URL_FILE_ENV = "T3CODE_CLAUDE_AUTH_URL_FILE";
// The CLI prints its link without waiting for its browser, so the browser's link gets a moment.
const BROWSER_URL_GRACE = "5 seconds";
const METHODS = [
  { id: "claudeai", name: "Claude subscription", description: null, type: "agent" },
  { id: "console", name: "Anthropic Console (API billing)", description: null, type: "agent" },
] as const satisfies ReadonlyArray<ProviderAuthMethod>;
const isSetupError = Schema.is(ProviderSetupError);

/** One `claude auth` run. Closing the scope it was started in stops the process. */
export interface ClaudeAuthProcess {
  readonly stdout: Stream.Stream<Uint8Array, PlatformError.PlatformError>;
  readonly stderr: Stream.Stream<Uint8Array, PlatformError.PlatformError>;
  /** The link the CLI gave its browser. It does not end while the CLI has given none. */
  readonly browserUrl: Effect.Effect<string>;
  readonly write: (text: string) => Effect.Effect<void>;
  readonly exitCode: Effect.Effect<number, PlatformError.PlatformError>;
}

export interface ClaudeAuthOptions {
  readonly instanceId: ProviderInstanceId;
  /** Runs `claude auth <args>` with this instance's Claude Code, home and environment. */
  readonly run: (
    args: ReadonlyArray<string>,
  ) => Effect.Effect<ClaudeAuthProcess, ProviderSetupError, Scope.Scope>;
  /** Drops what was read with the previous sign-in and publishes the provider's status again. */
  readonly onCredentialsChanged: Effect.Effect<void>;
  /** Instances that read the same Claude home share one sign-in. */
  readonly credentialKey: string;
}

interface AuthSnapshot {
  readonly ownerSessionId: string | null;
  readonly state: ProviderAuthState;
}

interface AuthFlow {
  readonly id: string;
  readonly ownerSessionId: string;
  readonly expiresAtMillis: number;
  state: ProviderAuthState;
  submitCode: ((code: string) => Effect.Effect<void>) | undefined;
  codeSent: boolean;
  fiber: Fiber.Fiber<void> | undefined;
}

/**
 * `claude auth login` prints a link that ends in a code to paste. The link that finishes by
 * itself goes only to the browser it opens, which it starts as `BROWSER <link>`. This program
 * stands in for that browser: it writes the link where the server reads it and opens nothing,
 * because the person is not always at the machine the CLI runs on.
 */
function claudeAuthBrowserProgram(platform: NodeJS.Platform) {
  return platform === "win32"
    ? {
        fileName: "browser.cmd",
        // cmd expands `%~1` once, so the link's `%3A` survives; the quotes keep its `&` literal.
        script: `@echo off\r\nsetlocal DisableDelayedExpansion\r\n>"%${BROWSER_URL_FILE_ENV}%" echo "%~1"\r\n`,
      }
    : {
        fileName: "browser.sh",
        script: `#!/bin/sh\nprintf '%s\\n' "$1" > "$${BROWSER_URL_FILE_ENV}"\n`,
      };
}

/** `claude auth login` prints the link on a line of its own, after a line of prose. */
export function parseClaudeAuthorizationUrl(line: string): string | undefined {
  const url = /https:\/\/[^\s\u001b]+/u.exec(line)?.[0];
  return url !== undefined && url.length <= 16_384 ? url : undefined;
}

/** What the stand-in browser wrote, once the whole line is there. */
export function parseClaudeBrowserUrl(written: string): string | undefined {
  if (!written.endsWith("\n")) return undefined;
  return parseClaudeAuthorizationUrl(written.trim().replace(/^"|"$/gu, ""));
}

/** Claude returns the browser to its own listener on this machine, so no code is pasted. */
export function isClaudeLoopbackAuthorizationUrl(url: string): boolean {
  const redirect = URL.parse(URL.parse(url)?.searchParams.get("redirect_uri") ?? "");
  return redirect?.protocol === "http:" && isLoopbackHost(redirect.hostname);
}

export const spawnClaudeAuthProcess = Effect.fn("ClaudeAuth.spawnProcess")(function* (input: {
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly platform: NodeJS.Platform;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly shell: boolean;
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
}): Effect.fn.Return<ClaudeAuthProcess, PlatformError.PlatformError, Scope.Scope> {
  const directory = yield* input.fileSystem.makeTempDirectoryScoped({
    prefix: "doedesk-claude-sign-in-",
  });
  const program = claudeAuthBrowserProgram(input.platform);
  const browser = input.path.join(directory, program.fileName);
  const urlFile = input.path.join(directory, "url");
  yield* input.fileSystem.writeFileString(browser, program.script, { mode: 0o700 });
  const browserUrl: Effect.Effect<string> = input.fileSystem.readFileString(urlFile).pipe(
    Effect.map(parseClaudeBrowserUrl),
    Effect.orElseSucceed(() => undefined),
    Effect.filterOrElse(Predicate.isNotUndefined, () =>
      Effect.sleep("50 millis").pipe(Effect.andThen(Effect.suspend(() => browserUrl))),
    ),
  );
  const child = yield* input.spawner.spawn(
    ChildProcess.make(input.command, input.args, {
      cwd: input.cwd,
      env: { ...input.env, BROWSER: browser, [BROWSER_URL_FILE_ENV]: urlFile },
      extendEnv: false,
      shell: input.shell,
    }),
  );
  const typed = yield* Queue.unbounded<string>();
  yield* Stream.fromQueue(typed).pipe(
    Stream.encodeText,
    Stream.run(child.stdin),
    Effect.ignore,
    Effect.forkScoped,
  );
  return {
    stdout: child.stdout,
    stderr: child.stderr,
    browserUrl,
    write: (text) => Queue.offer(typed, text).pipe(Effect.asVoid),
    exitCode: child.exitCode.pipe(Effect.map(Number)),
  };
});

function visibleSnapshot(snapshot: AuthSnapshot, ownerSessionId: string): ProviderAuthState {
  if (snapshot.ownerSessionId === null || snapshot.ownerSessionId === ownerSessionId) {
    return snapshot.state;
  }
  const busy = ["starting", "waiting", "verifying"].includes(snapshot.state.phase);
  return {
    ...snapshot.state,
    flowId: null,
    authorizationUrl: null,
    loopbackAuthorizationUrl: null,
    expiresAt: null,
    ...(busy ? { message: "Sign-in is in progress in another client." } : {}),
  };
}

// The CLI's own reason, as `Couldn't log in: That code wasn't accepted. …`.
function loginFailure(stderr: string): string {
  const reason = stderr
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .findLast((line) => line.length > 0)
    ?.replace(/^Couldn't log in:\s*/u, "")
    .slice(0, 400);
  return reason
    ? `Claude sign-in failed: ${reason}`
    : "Claude sign-in failed. Start sign-in again.";
}

export const makeClaudeAuth = Effect.fn("makeClaudeAuth")(function* (
  options: ClaudeAuthOptions,
): Effect.fn.Return<ProviderAuthController, never, SecureRandom.SecureRandom | Scope.Scope> {
  const random = yield* SecureRandom.SecureRandom;
  const instanceScope = yield* Scope.Scope;
  const lock = yield* Semaphore.make(1);
  const closed = yield* Deferred.make<void>();
  const emptyState: ProviderAuthState = {
    instanceId: options.instanceId,
    phase: "idle",
    flowId: null,
    authorizationUrl: null,
    expiresAt: null,
    message: null,
  };
  const snapshot = yield* SubscriptionRef.make<AuthSnapshot>({
    ownerSessionId: null,
    state: emptyState,
  });
  let activeFlow: AuthFlow | undefined;
  let operation: "idle" | "auth" | "logout" | "closed" = "idle";

  const setupError = (name: string, detail: string) =>
    new ProviderSetupError({ instanceId: options.instanceId, operation: name, detail });
  const publishFlow = (flow: AuthFlow, state: ProviderAuthState) => {
    flow.state = state;
    return SubscriptionRef.set(snapshot, { ownerSessionId: flow.ownerSessionId, state });
  };
  const whileActive = (flow: AuthFlow, change: (state: ProviderAuthState) => ProviderAuthState) =>
    lock.withPermits(1)(
      Effect.suspend(() =>
        activeFlow === flow ? publishFlow(flow, change(flow.state)) : Effect.void,
      ),
    );
  const collectStderr = (process: ClaudeAuthProcess) =>
    process.stderr.pipe(
      Stream.decodeText(),
      Stream.runFold(
        () => "",
        (text, chunk) => (text + chunk).slice(-MAX_STDERR_LENGTH),
      ),
      Effect.orElseSucceed(() => ""),
    );

  const finishFlow = (flow: AuthFlow, result: Exit.Exit<void, ProviderSetupError>) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        if (activeFlow !== flow) return;
        activeFlow = undefined;
        operation = "idle";
        flow.submitCode = undefined;
        const failure = Exit.isFailure(result) ? Cause.findErrorOption(result.cause) : undefined;
        yield* publishFlow(flow, {
          ...flow.state,
          phase: Exit.isSuccess(result) ? "succeeded" : "failed",
          authorizationUrl: null,
          loopbackAuthorizationUrl: null,
          expiresAt: null,
          message: Exit.isSuccess(result)
            ? "Signed in to Claude."
            : failure !== undefined && Option.isSome(failure)
              ? failure.value.detail
              : "Claude sign-in failed. Start sign-in again.",
        });
      }),
    );

  const runSignIn = Effect.fn("ClaudeAuth.runSignIn")(
    function* (
      flow: AuthFlow,
      methodId: string,
      stopSessions: Effect.Effect<void, ProviderSetupError>,
    ) {
      const process = yield* options.run(["auth", "login", `--${methodId}`]);
      flow.submitCode = (code) => process.write(`${code}\n`);
      const stderr = yield* collectStderr(process).pipe(Effect.forkScoped);
      yield* process.stdout.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        // Read to the end: a closed pipe would fail the CLI's last line and with it the sign-in.
        Stream.runForEach((line) => {
          const authorizationUrl = parseClaudeAuthorizationUrl(line);
          if (authorizationUrl === undefined || flow.state.phase !== "starting") return Effect.void;
          return process.browserUrl.pipe(
            Effect.timeoutOption(BROWSER_URL_GRACE),
            Effect.flatMap((browserUrl) =>
              whileActive(flow, (state) =>
                state.phase === "starting"
                  ? {
                      ...state,
                      phase: "waiting",
                      authorizationUrl,
                      loopbackAuthorizationUrl: browserUrl.pipe(
                        Option.filter(isClaudeLoopbackAuthorizationUrl),
                        Option.getOrNull,
                      ),
                      message: "Open the sign-in link, then paste the code it shows here.",
                    }
                  : state,
              ),
            ),
          );
        }),
        Effect.ignore,
        Effect.forkScoped,
      );
      const exitCode = yield* process.exitCode.pipe(
        Effect.mapError(() => setupError("start", "Claude sign-in stopped unexpectedly.")),
      );
      if (exitCode !== 0)
        return yield* setupError("start", loginFailure(yield* Fiber.join(stderr)));
      yield* whileActive(flow, (state) => ({
        ...state,
        phase: "verifying",
        authorizationUrl: null,
        loopbackAuthorizationUrl: null,
        message: "Checking your Claude account.",
      }));
      // Running chats hold the previous account in memory.
      yield* stopSessions.pipe(Effect.ignore({ log: true }));
      yield* options.onCredentialsChanged;
    },
    (effect, flow) =>
      effect.pipe(
        Effect.scoped,
        Effect.timeoutOrElse({
          duration: AUTH_TIMEOUT_MS,
          orElse: () =>
            Effect.fail(setupError("start", "Claude sign-in expired. Start sign-in again.")),
        }),
        Effect.exit,
        Effect.flatMap((result) => finishFlow(flow, result)),
      ),
  );

  /** Detaches the flow under the lock, then stops its process outside it. */
  const stopFlow = (flow: AuthFlow, message: string) =>
    Effect.uninterruptible(
      Effect.gen(function* () {
        const detached = yield* lock.withPermits(1)(
          Effect.gen(function* () {
            if (activeFlow !== flow) return false;
            activeFlow = undefined;
            operation = "idle";
            flow.submitCode = undefined;
            yield* publishFlow(flow, {
              ...flow.state,
              phase: "cancelled",
              authorizationUrl: null,
              loopbackAuthorizationUrl: null,
              expiresAt: null,
              message,
            });
            return true;
          }),
        );
        if (detached && flow.fiber) yield* Fiber.interrupt(flow.fiber);
      }),
    );

  const requireFlow = Effect.fn("ClaudeAuth.requireFlow")(function* (
    ownerSessionId: string,
    flowId: string,
    name: string,
  ) {
    const flow = activeFlow;
    if (!flow || flow.id !== flowId || flow.ownerSessionId !== ownerSessionId) {
      return yield* setupError(name, "This sign-in is no longer active in this client.");
    }
    if ((yield* Clock.currentTimeMillis) >= flow.expiresAtMillis) {
      return yield* setupError(name, "Claude sign-in expired. Start sign-in again.");
    }
    return flow;
  });

  const controller: ProviderAuthController = {
    credentialBinding: { owner: "provider", key: options.credentialKey },
    isChangingCredentials: Effect.sync(() => operation === "auth" || operation === "logout"),
    invalidate: options.onCredentialsChanged,
    start: (ownerSessionId, stopSessions = Effect.void, methodId) =>
      lock.withPermits(1)(
        Effect.uninterruptible(
          Effect.gen(function* () {
            if (activeFlow?.ownerSessionId === ownerSessionId && operation === "auth") {
              return activeFlow.state;
            }
            if (operation !== "idle") {
              return yield* setupError("start", "Claude sign-in or sign-out is already running.");
            }
            const method = METHODS.find((candidate) => candidate.id === methodId) ?? METHODS[0];
            const flowId = yield* random
              .uuidV4()
              .pipe(
                Effect.mapError(() =>
                  setupError("start", "Could not start Claude sign-in. Try again."),
                ),
              );
            const expiresAtMillis = (yield* Clock.currentTimeMillis) + AUTH_TIMEOUT_MS;
            const state: ProviderAuthState = {
              ...emptyState,
              phase: "starting",
              flowId,
              expiresAt: DateTime.formatIso(DateTime.makeUnsafe(expiresAtMillis)),
              message: "Starting Claude sign-in.",
            };
            const flow: AuthFlow = {
              id: flowId,
              ownerSessionId,
              expiresAtMillis,
              state,
              submitCode: undefined,
              codeSent: false,
              fiber: undefined,
            };
            activeFlow = flow;
            operation = "auth";
            yield* publishFlow(flow, state);
            flow.fiber = yield* runSignIn(flow, method.id, stopSessions).pipe(
              Effect.interruptible,
              Effect.forkIn(instanceScope),
            );
            return state;
          }),
        ),
      ),
    // The CLI takes the browser's answer on its own local port, or as a pasted code.
    complete: (_ownerSessionId, _input) =>
      Effect.fail(
        setupError("complete", "Paste the code from the Claude sign-in page instead of a URL."),
      ),
    respond: Effect.fn("ClaudeAuth.respond")(function* (ownerSessionId, input) {
      return yield* lock.withPermits(1)(
        Effect.gen(function* () {
          const flow = yield* requireFlow(ownerSessionId, input.flowId, "respond");
          const code =
            input.interactionId === flow.id && input.response.type === "credentials"
              ? (input.response.values[LOGIN_CODE_FIELD] ?? "").trim()
              : "";
          if (!flow.submitCode || flow.state.phase !== "waiting" || flow.codeSent) {
            return yield* setupError(
              "respond",
              flow.codeSent
                ? "The code was already sent. Wait for Claude to finish sign-in."
                : "Wait for the Claude sign-in link before you send a code.",
            );
          }
          if (code === "" || code.length > MAX_CODE_LENGTH || /[\r\n]/u.test(code)) {
            return yield* setupError("respond", "Paste the code from the Claude sign-in page.");
          }
          flow.codeSent = true;
          yield* flow.submitCode(code);
          yield* publishFlow(flow, {
            ...flow.state,
            phase: "verifying",
            authorizationUrl: null,
            loopbackAuthorizationUrl: null,
            message: "Checking the code with Claude.",
          });
          return flow.state;
        }),
      );
    }),
    cancel: Effect.fn("ClaudeAuth.cancel")(function* (ownerSessionId, flowId) {
      const flow = yield* lock.withPermits(1)(requireFlow(ownerSessionId, flowId, "cancel"));
      yield* stopFlow(flow, "Claude sign-in was cancelled.");
      return flow.state;
    }),
    logout: Effect.fn("ClaudeAuth.logout")(function* (stopSessions) {
      const task = Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          if (activeFlow) yield* stopFlow(activeFlow, "Claude sign-in was cancelled by sign-out.");
          yield* lock.withPermits(1)(
            Effect.suspend(() => {
              if (operation !== "idle") {
                return Effect.fail(
                  setupError("logout", "Claude sign-in or sign-out is already running."),
                );
              }
              operation = "logout";
              return Effect.void;
            }),
          );
          const result = yield* restore(
            Effect.gen(function* () {
              yield* stopSessions;
              const process = yield* options.run(["auth", "logout"]);
              yield* Stream.runDrain(process.stdout).pipe(Effect.ignore, Effect.forkScoped);
              yield* Stream.runDrain(process.stderr).pipe(Effect.ignore, Effect.forkScoped);
              const exitCode = yield* process.exitCode.pipe(
                Effect.mapError(() => setupError("logout", "Claude sign-out failed. Try again.")),
              );
              if (exitCode !== 0) {
                return yield* setupError("logout", "Claude sign-out failed. Try again.");
              }
            }).pipe(
              Effect.scoped,
              Effect.timeoutOrElse({
                duration: LOGOUT_TIMEOUT,
                orElse: () => Effect.fail(setupError("logout", "Claude sign-out timed out.")),
              }),
            ),
          ).pipe(Effect.exit);
          // A failed sign-out may still have removed the sign-in.
          yield* options.onCredentialsChanged;
          const failure = Exit.isFailure(result)
            ? Cause.findErrorOption(result.cause).pipe(
                Option.filter(isSetupError),
                Option.getOrElse(() => setupError("logout", "Claude sign-out failed. Try again.")),
              )
            : undefined;
          const state: ProviderAuthState = {
            ...emptyState,
            phase: failure === undefined ? "idle" : "failed",
            message: failure === undefined ? "Signed out of Claude." : failure.detail,
          };
          yield* lock.withPermits(1)(
            Effect.suspend(() => {
              operation = "idle";
              return SubscriptionRef.set(snapshot, { ownerSessionId: null, state });
            }),
          );
          return failure === undefined ? state : yield* failure;
        }),
      );
      // Its own fiber: a client that disconnects mid sign-out must not leave it half done.
      const worker = yield* task.pipe(Effect.forkIn(instanceScope));
      return yield* Fiber.await(worker).pipe(Effect.flatten);
    }),
    subscribe: (ownerSessionId) =>
      SubscriptionRef.changes(snapshot).pipe(
        Stream.map((value) => {
          const state = visibleSnapshot(value, ownerSessionId);
          return {
            ...state,
            methods: METHODS,
            credentialOwner: "provider" as const,
            interaction:
              state.phase === "waiting" && state.authorizationUrl && state.flowId
                ? {
                    type: "credentials" as const,
                    id: state.flowId,
                    fields: [
                      {
                        name: LOGIN_CODE_FIELD,
                        label: "Code from the sign-in page",
                        secret: false,
                      },
                    ],
                  }
                : null,
          };
        }),
        Stream.interruptWhen(Deferred.await(closed)),
      ),
  };

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      operation = "closed";
      const flow = activeFlow;
      activeFlow = undefined;
      if (flow?.fiber) yield* Fiber.interrupt(flow.fiber);
      yield* Deferred.succeed(closed, undefined);
    }),
  );

  return controller;
});
