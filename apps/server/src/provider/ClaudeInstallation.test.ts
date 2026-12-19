// oxlint-disable effecttsgo/node-builtin-import -- Native binary and compressed archive fixtures require Node APIs.
import * as PlatformNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import type { ProviderInstallState } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import * as TestClock from "effect/testing/TestClock";
import * as NodeCrypto from "node:crypto";
import * as NodeZlib from "node:zlib";

import * as ClaudeInstallation from "./ClaudeInstallation.ts";

const BASE = "https://releases.test/claude-code-releases";
const sha256 = (bytes: Uint8Array) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");
const binaryOf = (version: string) => Buffer.from(`claude ${version}\n`);

interface Served {
  latest: string;
  /** Versions with a `manifest.zst.json`; every version has a `manifest.json`. */
  compressed: ReadonlySet<string>;
  target: string;
  responses: Record<string, () => Response>;
  body: Stream.Stream<Uint8Array, HttpClientError.HttpClientError> | undefined;
  unreachable: boolean;
}

const makeHarness = Effect.fn("test.makeClaudeInstallation")(function* (
  input: {
    baseDir?: string;
    platform?: NodeJS.Platform;
    arch?: NodeJS.Architecture;
    served?: Partial<Served>;
    options?: Partial<ClaudeInstallation.ClaudeInstallationOptions>;
    musl?: boolean;
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const baseDir =
    input.baseDir ?? (yield* fs.makeTempDirectoryScoped({ prefix: "t3-claude-install-test-" }));
  const executable = input.platform === "win32" ? "claude.exe" : "claude";
  const served: Served = {
    latest: "2.1.334",
    compressed: new Set(["2.1.334", "2.2.0"]),
    target: "darwin-arm64",
    responses: {},
    body: undefined,
    unreachable: false,
    ...input.served,
  };
  const requests: string[] = [];
  const respond = (url: string): Response => {
    const override = served.responses[url];
    if (override) return override();
    if (url === `${BASE}/latest`) return new Response(`${served.latest}\n`);
    const [version = "", file = "", name] = url.slice(BASE.length + 1).split("/");
    const zst = (name ?? file).endsWith(".zst") || file === "manifest.zst.json";
    if (zst && !served.compressed.has(version)) return new Response(null, { status: 404 });
    const artifact = zst ? NodeZlib.zstdCompressSync(binaryOf(version)) : binaryOf(version);
    if (name !== undefined) return new Response(new Uint8Array(artifact));
    return Response.json({
      version,
      platforms: {
        [served.target]: {
          binary: zst ? `${executable}.zst` : executable,
          checksum: sha256(artifact),
          size: artifact.length,
        },
      },
    });
  };
  const installation = yield* ClaudeInstallation.makeClaudeInstallation({
    baseDir,
    releasesUrl: BASE,
    validate: () => Effect.void,
    ...input.options,
  }).pipe(
    Effect.provideService(HostProcess.Platform, input.platform ?? "darwin"),
    Effect.provideService(HostProcess.Architecture, input.arch ?? "arm64"),
    Effect.provideService(FileSystem.FileSystem, {
      ...fs,
      exists: (path) =>
        path.startsWith("/lib/libc.musl-") ? Effect.succeed(input.musl === true) : fs.exists(path),
    }),
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.suspend(() => {
          requests.push(request.url);
          if (served.unreachable)
            return Effect.fail(
              new HttpClientError.HttpClientError({
                reason: new HttpClientError.TransportError({
                  request,
                  cause: new TypeError("fetch failed"),
                }),
              }),
            );
          const response = HttpClientResponse.fromWeb(request, respond(request.url));
          const isDownload = request.url.split("/").length === BASE.split("/").length + 3;
          return Effect.succeed(
            served.body !== undefined && isDownload
              ? Object.defineProperty(response, "stream", { value: served.body })
              : response,
          );
        }),
      ),
    ),
  );
  return {
    installation,
    fs,
    baseDir,
    served,
    executable,
    requests,
    downloads: () => requests.filter((url) => /\/claude(\.exe)?(\.zst)?$/u.test(url)),
  };
});

/** Starts an install and returns every state it published, ending with the terminal one. */
const install = Effect.fn("test.install")(function* (
  installation: ClaudeInstallation.ClaudeInstallation["Service"],
) {
  const subscribed = yield* Deferred.make<void>();
  const states = yield* installation.changes.pipe(
    // The current state arrives once the subscription exists, so no later state is missed.
    Stream.tap(() => Deferred.succeed(subscribed, undefined)),
    Stream.drop(1),
    Stream.takeUntil((state) => ["succeeded", "failed", "cancelled"].includes(state.phase)),
    Stream.runCollect,
    Effect.forkChild,
  );
  yield* Deferred.await(subscribed);
  yield* installation.start;
  return Array.from(yield* Fiber.join(states));
});
const phasesOf = (states: ReadonlyArray<ProviderInstallState>) =>
  states.map((state) => state.phase).filter((phase, at, all) => phase !== all[at - 1]);
const provide = Effect.provide(Layer.mergeAll(NodeServices.layer, PlatformNodeCrypto.layer));

it.effect.each([
  { platform: "darwin" as const, zst: true },
  { platform: "win32" as const, zst: true },
  { platform: "darwin" as const, zst: false },
])("installs Anthropic's latest release on $platform, zstd=$zst", ({ platform, zst }) =>
  Effect.gen(function* () {
    const { installation, fs, executable, downloads } = yield* makeHarness({
      platform,
      served: {
        target: `${platform}-arm64`,
        compressed: new Set(zst ? ["2.1.334"] : []),
      },
    });
    expect(yield* installation.state).toMatchObject({
      phase: "idle",
      installedVersion: null,
      canRemove: false,
    });
    const states = yield* install(installation);
    expect(phasesOf(states)).toEqual(
      zst
        ? ["downloading", "extracting", "verifying", "succeeded"]
        : ["downloading", "verifying", "succeeded"],
    );
    const artifactBytes = (
      zst ? NodeZlib.zstdCompressSync(binaryOf("2.1.334")) : binaryOf("2.1.334")
    ).length;
    expect(states.find((state) => state.downloadedBytes > 0)).toMatchObject({
      phase: "downloading",
      downloadedBytes: artifactBytes,
      totalBytes: artifactBytes,
      version: "2.1.334",
    });
    const executablePath = `${installation.managedDirectory}/2.1.334/${executable}`;
    expect(yield* installation.state).toMatchObject({
      phase: "succeeded",
      source: "managed",
      version: "2.1.334",
      installedVersion: "2.1.334",
      executablePath,
      canRemove: true,
      message: null,
    });
    expect(yield* installation.resolve()).toEqual({
      executablePath,
      version: "2.1.334",
      managedVersionDirectory: `${installation.managedDirectory}/2.1.334`,
    });
    expect(yield* fs.readFileString(executablePath)).toBe("claude 2.1.334\n");
    if (platform !== "win32") expect((yield* fs.stat(executablePath)).mode & 0o111).toBe(0o111);
    expect(yield* fs.readDirectory(`${installation.managedDirectory}/.staging`)).toEqual([]);
    expect(downloads()).toEqual([
      `${BASE}/2.1.334/${platform}-arm64/${executable}${zst ? ".zst" : ""}`,
    ]);
  }).pipe(Effect.scoped, provide),
);

it.effect("downloads the musl build on a musl Linux", () =>
  Effect.gen(function* () {
    const { installation, downloads } = yield* makeHarness({
      platform: "linux",
      arch: "x64",
      musl: true,
      served: { target: "linux-x64-musl" },
    });
    expect((yield* install(installation)).at(-1)?.phase).toBe("succeeded");
    expect(downloads()).toEqual([`${BASE}/2.1.334/linux-x64-musl/claude.zst`]);
  }).pipe(Effect.scoped, provide),
);

it.effect("refuses a platform Anthropic does not publish for", () =>
  Effect.gen(function* () {
    const { installation, requests } = yield* makeHarness({ platform: "freebsd" });
    const error = yield* Effect.flip(installation.start);
    expect(error.detail).toContain("does not publish Claude Code for freebsd-arm64");
    expect(requests).toEqual([]);
    expect((yield* installation.state).phase).toBe("idle");
  }).pipe(Effect.scoped, provide),
);

it.effect.each([
  {
    name: "a blocked region's HTML page",
    responses: { [`${BASE}/latest`]: () => new Response("<html>Not available</html>") },
    message: "did not answer with a Claude Code version",
  },
  {
    name: "a refused request",
    responses: { [`${BASE}/latest`]: () => new Response(null, { status: 403 }) },
    message: "refused the request (HTTP 403)",
  },
  {
    name: "an unreachable server",
    unreachable: true,
    message: "Could not reach Anthropic's download server",
  },
  {
    name: "a release without this platform",
    responses: {
      [`${BASE}/2.1.334/manifest.zst.json`]: () => new Response(null, { status: 404 }),
      [`${BASE}/2.1.334/manifest.json`]: () => Response.json({ version: "2.1.334", platforms: {} }),
    },
    message: "has no Claude Code download for darwin-arm64",
  },
  {
    name: "a download that fails its checksum",
    responses: {
      [`${BASE}/2.1.334/darwin-arm64/claude.zst`]: () =>
        new Response(new Uint8Array(NodeZlib.zstdCompressSync(binaryOf("2.1.334")).reverse())),
    },
    message: "failed its size or SHA-256 check",
  },
  {
    name: "a download the server stops serving",
    responses: {
      [`${BASE}/2.1.334/darwin-arm64/claude.zst`]: () => new Response(null, { status: 500 }),
    },
    message: "returned HTTP 500",
  },
])("explains $name and installs nothing", ({ message, ...served }) =>
  Effect.gen(function* () {
    const { installation, fs } = yield* makeHarness({ served });
    const failed = (yield* install(installation)).at(-1);
    expect(failed).toMatchObject({ phase: "failed", installedVersion: null });
    expect(failed?.message).toContain(message);
    expect(yield* fs.exists(`${installation.managedDirectory}/active.json`)).toBe(false);
    expect(yield* fs.exists(`${installation.managedDirectory}/2.1.334`)).toBe(false);
    expect((yield* Effect.flip(installation.resolve())).detail).toContain("not installed");
  }).pipe(Effect.scoped, provide),
);

it.effect("keeps the running install when an update does not start", () =>
  Effect.gen(function* () {
    let reject = false;
    const { installation, fs, served } = yield* makeHarness({
      options: {
        validate: () =>
          reject
            ? Effect.fail(
                new ClaudeInstallation.ClaudeInstallationError({
                  operation: "verify",
                  detail: "The downloaded Claude Code could not start.",
                }),
              )
            : Effect.void,
      },
    });
    yield* install(installation);
    served.latest = "2.2.0";
    reject = true;
    expect((yield* install(installation)).at(-1)).toMatchObject({
      phase: "failed",
      message: "The downloaded Claude Code could not start.",
      installedVersion: "2.1.334",
      version: "2.2.0",
    });
    expect((yield* installation.resolve()).version).toBe("2.1.334");
    expect(yield* fs.exists(`${installation.managedDirectory}/2.2.0`)).toBe(false);
    expect(yield* fs.readDirectory(`${installation.managedDirectory}/.staging`)).toEqual([]);
  }).pipe(Effect.scoped, provide),
);

it.effect("cancels an in-flight download and leaves the previous install in place", () =>
  Effect.gen(function* () {
    const { installation, fs, served } = yield* makeHarness();
    yield* install(installation);
    const downloading = yield* Deferred.make<void>();
    served.latest = "2.2.0";
    served.body = Stream.fromEffect(
      Deferred.succeed(downloading, undefined).pipe(Effect.andThen(Effect.never)),
    );
    const started = yield* installation.start;
    expect(started).toMatchObject({ phase: "downloading", installedVersion: "2.1.334" });
    yield* Deferred.await(downloading);
    expect((yield* installation.start).operationId).toBe(started.operationId);
    expect((yield* Effect.flip(installation.cancel("another-operation"))).detail).toContain(
      "no longer current",
    );
    expect(yield* installation.cancel(started.operationId!)).toMatchObject({
      phase: "cancelled",
      installedVersion: "2.1.334",
    });
    expect(yield* fs.readDirectory(`${installation.managedDirectory}/.staging`)).toEqual([]);
    expect((yield* installation.resolve()).version).toBe("2.1.334");
  }).pipe(Effect.scoped, provide),
);

it.effect("offers and installs a newer release, prunes the old one and never downgrades", () =>
  Effect.gen(function* () {
    const { installation, fs, served, downloads } = yield* makeHarness();
    yield* install(installation);
    served.latest = "2.2.0";
    // The lookup that installed 2.1.334 counts as this hour's check.
    yield* installation.checkForUpdate;
    expect((yield* installation.state).version).toBe("2.1.334");
    yield* TestClock.adjust("61 minutes");
    yield* installation.checkForUpdate;
    expect(yield* installation.state).toMatchObject({
      phase: "succeeded",
      version: "2.2.0",
      installedVersion: "2.1.334",
    });
    expect((yield* install(installation)).at(-1)).toMatchObject({
      phase: "succeeded",
      version: "2.2.0",
      installedVersion: "2.2.0",
    });
    expect(
      (yield* fs.readDirectory(installation.managedDirectory)).filter((name) => /^\d/u.test(name)),
    ).toEqual(["2.2.0"]);

    served.latest = "2.1.0";
    expect(phasesOf(yield* install(installation))).toEqual([
      "downloading",
      "verifying",
      "succeeded",
    ]);
    expect((yield* installation.state).installedVersion).toBe("2.2.0");
    expect(downloads()).toHaveLength(2);
  }).pipe(Effect.scoped, provide),
);

it.effect("holds a leased release against removal, then removes it and falls back", () =>
  Effect.gen(function* () {
    const { installation, fs } = yield* makeHarness();
    yield* install(installation);
    const leaseScope = yield* Scope.make();
    const leased = yield* installation
      .acquire()
      .pipe(Effect.provideService(Scope.Scope, leaseScope));
    expect((yield* Effect.flip(installation.remove())).detail).toContain("Stop Claude chats");
    expect((yield* Effect.flip(installation.remove([leased.executablePath]))).detail).toContain(
      "Stop Claude chats",
    );
    yield* Scope.close(leaseScope, Exit.void);
    expect((yield* Effect.flip(installation.remove([leased.executablePath]))).detail).toContain(
      "custom path inside managed Claude Code",
    );
    yield* installation.remove();
    expect(yield* fs.exists(installation.managedDirectory)).toBe(false);
    expect(yield* installation.state).toMatchObject({
      phase: "idle",
      source: null,
      installedVersion: null,
      executablePath: null,
      canRemove: false,
    });
    expect((yield* Effect.flip(installation.resolve())).detail).toContain("not installed");
  }).pipe(Effect.scoped, provide),
);

it.effect("finds its install after a restart and clears abandoned staging files", () =>
  Effect.gen(function* () {
    const first = yield* makeHarness();
    yield* install(first.installation);
    const abandoned = `${first.installation.managedDirectory}/.staging/install-abandoned`;
    yield* first.fs.makeDirectory(abandoned);
    // The file system stamps real time; the installer reads the test clock.
    const abandonedAt = Option.getOrThrow((yield* first.fs.stat(abandoned)).mtime).getTime();
    yield* TestClock.setTime(abandonedAt + 25 * 60 * 60_000);
    const second = yield* makeHarness({ baseDir: first.baseDir });
    expect(yield* second.installation.state).toMatchObject({
      phase: "idle",
      source: "managed",
      version: "2.1.334",
      installedVersion: "2.1.334",
      canRemove: true,
    });
    expect(yield* first.fs.exists(abandoned)).toBe(false);
    expect(second.requests).toEqual([]);

    yield* first.fs.remove(`${first.installation.managedDirectory}/2.1.334/claude`);
    const broken = yield* makeHarness({ baseDir: first.baseDir });
    expect(yield* broken.installation.state).toMatchObject({ phase: "failed", canRemove: true });
    expect((yield* install(broken.installation)).at(-1)).toMatchObject({
      phase: "succeeded",
      installedVersion: "2.1.334",
    });
  }).pipe(Effect.scoped, provide),
);
