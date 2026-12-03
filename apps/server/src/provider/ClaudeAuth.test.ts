import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import { ProviderInstanceId, ProviderSetupError, type ProviderAuthState } from "@t3tools/contracts";
import type * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import {
  claudeAuthBrowserOverride,
  makeClaudeAuth,
  parseClaudeAuthorizationUrl,
  type ClaudeAuthProcess,
} from "./ClaudeAuth.ts";

const instanceId = ProviderInstanceId.make("claudeAgent");
const LOGIN_URL = "https://claude.ai/oauth/authorize?z-9-uXXrLyeel5EBGALPQR4tCHLvN8xeSv";
// What `claude auth login` 2.1.334 prints with its output piped.
const LOGIN_OUTPUT = `Opening browser to sign in…\nIf the browser didn't open, visit:\n${LOGIN_URL}\nPaste code here if prompted > `;
const encode = (text: string) => new TextEncoder().encode(text);

const makeProcess = Effect.fn("test.makeClaudeAuthProcess")(function* () {
  const stdout = yield* Queue.unbounded<Uint8Array, Cause.Done>();
  const stderr = yield* Queue.unbounded<Uint8Array, Cause.Done>();
  const typed = yield* Queue.unbounded<string>();
  const exit = yield* Deferred.make<number>();
  const process: ClaudeAuthProcess = {
    stdout: Stream.fromQueue(stdout),
    stderr: Stream.fromQueue(stderr),
    write: (text) => Queue.offer(typed, text).pipe(Effect.asVoid),
    exitCode: Deferred.await(exit),
  };
  return {
    process,
    typed,
    print: (text: string) => Queue.offer(stdout, encode(text)),
    exit: (code: number, error = "") =>
      Queue.offer(stderr, encode(error)).pipe(
        Effect.andThen(Queue.end(stdout)),
        Effect.andThen(Queue.end(stderr)),
        Effect.andThen(Deferred.succeed(exit, code)),
      ),
  };
});

const makeHarness = Effect.fn("test.makeClaudeAuth")(function* (
  input: { runFails?: boolean } = {},
) {
  const runs: Array<ReadonlyArray<string>> = [];
  const events: string[] = [];
  const processes = yield* Queue.unbounded<Effect.Success<ReturnType<typeof makeProcess>>>();
  const controller = yield* makeClaudeAuth({
    instanceId,
    credentialKey: "claude:/home/.claude",
    run: (args) =>
      input.runFails
        ? Effect.fail(
            new ProviderSetupError({
              instanceId,
              operation: "start",
              detail: "Claude Code could not be started. Install it, then try again.",
            }),
          )
        : Effect.acquireRelease(
            makeProcess().pipe(
              Effect.tap((made) => {
                runs.push(args);
                return Queue.offer(processes, made);
              }),
            ),
            () => Effect.sync(() => events.push(`stopped ${args.join(" ")}`)),
          ).pipe(Effect.map((made) => made.process)),
    onCredentialsChanged: Effect.sync(() => events.push("credentials changed")),
  });
  const stopSessions = Effect.sync(() => {
    events.push("sessions stopped");
  });
  const reach = (phase: ProviderAuthState["phase"], owner = "client-1") =>
    controller.subscribe(owner).pipe(
      Stream.filter((state) => state.phase === phase),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    );
  return { controller, runs, events, processes, stopSessions, reach };
});
const provide = Effect.provide(NodeCrypto.layer);

it.effect("shows the CLI's sign-in link and finishes when the browser signs in", () =>
  Effect.gen(function* () {
    const { controller, runs, events, processes, stopSessions, reach } = yield* makeHarness();
    expect((yield* reach("idle")).methods?.map((method) => method.id)).toEqual([
      "claudeai",
      "console",
    ]);
    const started = yield* controller.start("client-1", stopSessions);
    expect(started).toMatchObject({ phase: "starting", authorizationUrl: null });
    // A second click joins the running sign-in instead of starting another CLI.
    expect((yield* controller.start("client-1", stopSessions)).flowId).toBe(started.flowId);
    const process = yield* Queue.take(processes);
    yield* process.print(LOGIN_OUTPUT);

    expect(yield* reach("waiting")).toMatchObject({
      flowId: started.flowId,
      authorizationUrl: LOGIN_URL,
      credentialOwner: "provider",
      interaction: {
        type: "credentials",
        id: started.flowId,
        fields: [{ name: "code", secret: false }],
      },
    });
    expect(yield* reach("waiting", "client-2")).toMatchObject({
      flowId: null,
      authorizationUrl: null,
      interaction: null,
      message: "Sign-in is in progress in another client.",
    });
    expect(events).toEqual([]);

    yield* process.print("Login successful.\n");
    yield* process.exit(0);
    expect(yield* reach("succeeded")).toMatchObject({
      authorizationUrl: null,
      interaction: null,
      message: "Signed in to Claude.",
    });
    expect(runs).toEqual([["auth", "login", "--claudeai"]]);
    expect(events).toEqual([
      "sessions stopped",
      "credentials changed",
      "stopped auth login --claudeai",
    ]);
  }).pipe(Effect.scoped, provide),
);

it.effect("sends a pasted code to the CLI and reports the CLI's own refusal", () =>
  Effect.gen(function* () {
    const { controller, runs, events, processes, reach } = yield* makeHarness();
    const { flowId } = yield* controller.start("client-1", undefined, "console");
    const process = yield* Queue.take(processes);
    const respond = (code: string, owner = "client-1") =>
      controller.respond!(owner, {
        instanceId,
        flowId: flowId!,
        interactionId: flowId!,
        response: { type: "credentials", values: { code } },
      });
    expect((yield* Effect.flip(respond("abc#state"))).detail).toContain("Wait for the Claude");
    yield* process.print(LOGIN_OUTPUT);
    yield* reach("waiting");
    expect((yield* Effect.flip(respond("abc#state", "client-2"))).detail).toContain(
      "no longer active in this client",
    );
    expect((yield* Effect.flip(respond("  "))).detail).toContain("Paste the code");
    expect((yield* Effect.flip(respond("abc\nrm -rf"))).detail).toContain("Paste the code");

    expect(yield* respond("  abc#state ")).toMatchObject({
      phase: "verifying",
      authorizationUrl: null,
    });
    expect(yield* Queue.take(process.typed)).toBe("abc#state\n");
    expect((yield* Effect.flip(respond("abc#state"))).detail).toContain("already sent");

    yield* process.exit(1, "Couldn't log in: That code wasn't accepted. Sign in again.\n");
    expect((yield* reach("failed")).message).toBe(
      "Claude sign-in failed: That code wasn't accepted. Sign in again.",
    );
    expect(runs).toEqual([["auth", "login", "--console"]]);
    expect(events).toEqual(["stopped auth login --console"]);
  }).pipe(Effect.scoped, provide),
);

it.effect("stops the CLI when sign-in is cancelled and can start again", () =>
  Effect.gen(function* () {
    const { controller, events, processes, reach } = yield* makeHarness();
    const { flowId } = yield* controller.start("client-1");
    yield* (yield* Queue.take(processes)).print(LOGIN_OUTPUT);
    yield* reach("waiting");
    expect((yield* Effect.flip(controller.cancel("client-2", flowId!))).detail).toContain(
      "no longer active",
    );
    expect(yield* controller.cancel("client-1", flowId!)).toMatchObject({
      phase: "cancelled",
      authorizationUrl: null,
      message: "Claude sign-in was cancelled.",
    });
    expect(events).toEqual(["stopped auth login --claudeai"]);
    expect((yield* reach("cancelled")).interaction).toBeNull();

    const again = yield* controller.start("client-1");
    expect(again.flowId).not.toBe(flowId);
    yield* Queue.take(processes);
  }).pipe(Effect.scoped, provide),
);

it.effect("reports a Claude Code that cannot start", () =>
  Effect.gen(function* () {
    const { controller, events, reach } = yield* makeHarness({ runFails: true });
    yield* controller.start("client-1");
    expect((yield* reach("failed")).message).toBe(
      "Claude Code could not be started. Install it, then try again.",
    );
    expect(events).toEqual([]);
  }).pipe(Effect.scoped, provide),
);

it.effect.each([
  { exitCode: 0, phase: "idle", message: "Signed out of Claude." },
  { exitCode: 1, phase: "failed", message: "Claude sign-out failed. Try again." },
] as const)("signs out through the CLI, exit $exitCode", ({ exitCode, phase, message }) =>
  Effect.gen(function* () {
    const { controller, runs, events, processes, stopSessions, reach } = yield* makeHarness();
    yield* controller.start("client-1");
    yield* (yield* Queue.take(processes)).print(LOGIN_OUTPUT);
    yield* reach("waiting");

    const signOut = yield* controller.logout(stopSessions).pipe(Effect.exit, Effect.forkChild);
    yield* (yield* Queue.take(processes)).exit(exitCode);
    const result = yield* Fiber.join(signOut);
    expect(result._tag).toBe(exitCode === 0 ? "Success" : "Failure");
    expect(yield* reach(phase)).toMatchObject({ flowId: null, authorizationUrl: null, message });
    expect(runs).toEqual([
      ["auth", "login", "--claudeai"],
      ["auth", "logout"],
    ]);
    expect(events).toEqual([
      "stopped auth login --claudeai",
      "sessions stopped",
      "stopped auth logout",
      "credentials changed",
    ]);
  }).pipe(Effect.scoped, provide),
);

it("reads the sign-in link out of the CLI's output", () => {
  expect(LOGIN_OUTPUT.split("\n").map(parseClaudeAuthorizationUrl)).toEqual([
    undefined,
    undefined,
    LOGIN_URL,
    undefined,
  ]);
  expect(parseClaudeAuthorizationUrl(`\u001b[1m${LOGIN_URL}\u001b[22m`)).toBe(LOGIN_URL);
  expect(parseClaudeAuthorizationUrl("visit http://127.0.0.1:1/callback")).toBeUndefined();
});

it("replaces the CLI's browser with a program that does nothing", () => {
  expect(claudeAuthBrowserOverride("win32", { SystemRoot: "D:\\Windows" }, () => false)).toBe(
    "D:\\Windows\\System32\\where.exe",
  );
  expect(claudeAuthBrowserOverride("darwin", {}, () => true)).toBe("/usr/bin/true");
  expect(claudeAuthBrowserOverride("linux", {}, (path) => path === "/bin/true")).toBe("/bin/true");
  expect(claudeAuthBrowserOverride("linux", {}, () => false)).toBe("true");
});
