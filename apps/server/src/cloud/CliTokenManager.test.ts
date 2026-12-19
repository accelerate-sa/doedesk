import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as CliTokenManager from "./CliTokenManager.ts";

const CLI_SESSION = { token: "cli-session", accountId: "acct-cli", label: "cli@example.sa" };

interface Cloud {
  /** Session tokens DoeDesk Cloud still accepts. */
  readonly standing: Set<string>;
  readonly minted: Array<string>;
  readonly signedOut: Array<string>;
  offline: boolean;
  beforeMint?: () => Promise<void>;
}

const makeCloud = (standing: ReadonlyArray<string>): Cloud => ({
  standing: new Set(standing),
  minted: [],
  signedOut: [],
  offline: false,
});

const cloudFetch =
  (cloud: Cloud): typeof fetch =>
  async (input, init) => {
    if (cloud.offline) throw new Error("offline");
    const session = new Headers(init?.headers).get("authorization")?.replace(/^Bearer /, "") ?? "";
    const url = String(input);
    if (url.endsWith("/v1/auth/sign-out")) {
      cloud.signedOut.push(session);
      return Response.json({ ok: true });
    }
    if (!cloud.standing.has(session)) {
      return Response.json({ error: { code: "unauthenticated" } }, { status: 401 });
    }
    await cloud.beforeMint?.();
    cloud.minted.push(session);
    return Response.json({
      token: `relay-for-${session}-${cloud.minted.length}`,
      // The test clock starts at zero, and a relay token lives five minutes.
      expiresAt: 300 * cloud.minted.length,
    });
  };

const run = <A, E>(
  cloud: Cloud,
  options: { readonly appSession?: string; readonly cliSession?: typeof CLI_SESSION },
  body: (
    tokens: CliTokenManager.CloudCliTokenManager["Service"],
  ) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | ServerConfig.ServerConfig>,
) => {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const config = yield* ServerConfig.ServerConfig;
    if (options.appSession !== undefined) {
      const directory = path.join(config.stateDir, "privacy");
      yield* fs.makeDirectory(directory, { recursive: true });
      yield* fs.writeFileString(
        path.join(directory, "config.json"),
        JSON.stringify({
          mode: "cloud",
          token: options.appSession,
          accountId: "acct-app",
          accountLabel: "app@example.sa",
        }),
      );
    }
    const tokens = yield* CliTokenManager.make({
      fetch: cloudFetch(cloud),
      cloudUrl: "https://cloud.test",
    });
    if (options.cliSession !== undefined) yield* tokens.store(options.cliSession);
    return yield* body(tokens);
  }).pipe(
    Effect.provide(
      ServerSecretStore.layer.pipe(
        Layer.provideMerge(
          ServerConfig.layerTest(process.cwd(), { prefix: "doedesk-cloud-account-" }),
        ),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  );
};

it.effect("uses the app's DoeDesk Cloud sign-in, so DoeDesk Connect asks for no second one", () => {
  const cloud = makeCloud(["app-session"]);
  return run(cloud, { appSession: "app-session" }, (tokens) =>
    Effect.gen(function* () {
      assert.deepEqual(
        yield* tokens.account,
        Option.some({ label: "app@example.sa", source: "app" }),
      );
      assert.deepEqual(
        yield* tokens.getExisting,
        Option.some({ accessToken: "relay-for-app-session-1", identity: "app@example.sa" }),
      );
      // A token that still has minutes left is reused rather than minted again.
      yield* tokens.getExisting;
      assert.deepEqual(cloud.minted, ["app-session"]);
      yield* TestClock.adjust("5 minutes");
      assert.deepEqual(
        yield* tokens.getExisting,
        Option.some({ accessToken: "relay-for-app-session-2", identity: "app@example.sa" }),
      );
    }),
  );
});

it.effect("has nothing to offer when nobody is signed in", () => {
  const cloud = makeCloud([]);
  return run(cloud, {}, (tokens) =>
    Effect.gen(function* () {
      assert.isTrue(Option.isNone(yield* tokens.getExisting));
      assert.isFalse(yield* tokens.hasCredential);
      assert.deepEqual(yield* tokens.access, { signedIn: false, accountLabel: null, token: null });
      assert.deepEqual(cloud.minted, []);
    }),
  );
});

it.effect("falls back to the command-line sign-in when the app's has ended", () => {
  const cloud = makeCloud(["cli-session"]);
  return run(cloud, { appSession: "ended-app-session", cliSession: CLI_SESSION }, (tokens) =>
    Effect.gen(function* () {
      assert.deepEqual(
        yield* tokens.getExisting,
        Option.some({ accessToken: "relay-for-cli-session-1", identity: "cli@example.sa" }),
      );
    }),
  );
});

it.effect(
  "says the sign-in has ended, and reads as signed out, once DoeDesk Cloud refuses it",
  () => {
    const cloud = makeCloud([]);
    return run(cloud, { cliSession: CLI_SESSION }, (tokens) =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(tokens.getExisting);
        assert.equal(error._tag, "CloudCliCredentialRefreshError");
        assert.isTrue(
          CliTokenManager.isCloudCliCredentialRefreshError(error) && error.requiresLogin,
        );
        assert.deepEqual(yield* tokens.access, {
          signedIn: false,
          accountLabel: "cli@example.sa",
          token: null,
        });
      }),
    );
  },
);

it.effect("stays signed in while DoeDesk Cloud cannot be reached", () => {
  const cloud = makeCloud(["cli-session"]);
  cloud.offline = true;
  return run(cloud, { cliSession: CLI_SESSION }, (tokens) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(tokens.getExisting);
      assert.isTrue(
        CliTokenManager.isCloudCliCredentialRefreshError(error) && !error.requiresLogin,
      );
      assert.deepEqual(yield* tokens.access, {
        signedIn: true,
        accountLabel: "cli@example.sa",
        token: null,
      });
    }),
  );
});

it.effect("signing out forgets the command-line session and tells DoeDesk Cloud", () => {
  const cloud = makeCloud(["cli-session"]);
  return run(cloud, { cliSession: CLI_SESSION }, (tokens) =>
    Effect.gen(function* () {
      yield* tokens.getExisting;
      yield* tokens.clear;
      assert.deepEqual(cloud.signedOut, ["cli-session"]);
      assert.isFalse(yield* tokens.hasCredential);
      assert.isTrue(Option.isNone(yield* tokens.getExisting));
    }),
  );
});

it.effect(
  "finishes a pending mint before sign-out, then offers no token to the next reader",
  () => {
    const cloud = makeCloud(["cli-session"]);
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    cloud.beforeMint = () => {
      started.resolve();
      return release.promise;
    };
    return run(cloud, { cliSession: CLI_SESSION }, (tokens) =>
      Effect.gen(function* () {
        const mint = yield* Effect.forkChild(tokens.getExisting);
        yield* Effect.promise(() => started.promise);
        const clear = yield* Effect.forkChild(tokens.clear, { startImmediately: true });
        const read = yield* Effect.forkChild(tokens.getExisting, { startImmediately: true });
        release.resolve();
        assert.isTrue(Option.isSome(yield* Fiber.join(mint)));
        yield* Fiber.join(clear);
        assert.isTrue(Option.isNone(yield* Fiber.join(read)));
        assert.deepEqual(cloud.minted, ["cli-session"]);
        assert.deepEqual(cloud.signedOut, ["cli-session"]);
      }),
    );
  },
);
