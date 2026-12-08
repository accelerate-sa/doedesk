// @effect-diagnostics nodeBuiltinImport:off - Effect has no incremental digest or zstd stream.
import { ProviderDriverKind, type ProviderInstallState } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeStreamPromises from "node:stream/promises";
import * as NodeZlib from "node:zlib";
import * as ServerConfig from "../config.ts";

const DRIVER = ProviderDriverKind.make("claudeAgent");
/** Anthropic's own release bucket, the one `claude.ai/install.sh` and `install.ps1` read. */
const CLAUDE_RELEASES_URL = "https://downloads.claude.ai/claude-code-releases";
const STAGING_STALE_AFTER_MS = 24 * 60 * 60_000;
const UPDATE_CHECK_INTERVAL_MS = 60 * 60_000;
const LOOKUP_TIMEOUT = "30 seconds";
const SUPPORTED_PLATFORMS: ReadonlySet<string> = new Set([
  "darwin-arm64",
  "darwin-x64",
  "linux-arm64",
  "linux-x64",
  "win32-arm64",
  "win32-x64",
]);
const MUSL_LOADERS = ["/lib/libc.musl-x86_64.so.1", "/lib/libc.musl-aarch64.so.1"];

const Version = Schema.String.check(Schema.isPattern(/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/u));
const Sha256 = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u));
const ActiveRelease = Schema.Struct({ version: Version });
const InstalledRelease = Schema.Struct({
  version: Version,
  platform: Schema.String,
  sha256: Sha256,
});
const ReleaseManifest = Schema.fromJsonString(
  Schema.Struct({
    version: Version,
    platforms: Schema.Record(
      Schema.String,
      Schema.Struct({
        binary: Schema.String,
        checksum: Sha256,
        size: Schema.Int.check(Schema.isGreaterThan(0)),
      }),
    ),
  }),
);
const decodeVersion = Schema.decodeUnknownEffect(Version);
const decodeManifest = Schema.decodeUnknownEffect(ReleaseManifest);
const encodeRecord = Schema.encodeEffect(Schema.fromJsonString(InstalledRelease));
const encodeActive = Schema.encodeEffect(Schema.fromJsonString(ActiveRelease));

export class ClaudeInstallationError extends Schema.TaggedError<ClaudeInstallationError>()(
  "ClaudeInstallationError",
  {
    operation: Schema.String,
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message() {
    return this.detail;
  }
}
const isInstallationError = Schema.is(ClaudeInstallationError);
const installationError = (operation: string, detail: string, cause?: unknown) =>
  new ClaudeInstallationError({ operation, detail, ...(cause === undefined ? {} : { cause }) });
const wrapFailure = (operation: string, detail: string) => (cause: unknown) =>
  isInstallationError(cause) ? cause : installationError(operation, detail, cause);

export interface ClaudeExecutable {
  readonly executablePath: string;
  readonly version: string;
  readonly managedVersionDirectory: string;
}
interface ClaudeRelease {
  readonly version: string;
  readonly platform: string;
  readonly url: string;
  /** Of the downloaded file: the `.zst` when `compressed`. */
  readonly sha256: string;
  readonly bytes: number;
  readonly compressed: boolean;
}
interface ClaudeInstallationService {
  readonly managedDirectory: string;
  /** The managed install only. A `claude` on PATH is the caller's fallback. */
  readonly resolve: () => Effect.Effect<ClaudeExecutable, ClaudeInstallationError>;
  /** `resolve`, keeping that release from being removed or pruned until the scope closes. */
  readonly acquire: () => Effect.Effect<ClaudeExecutable, ClaudeInstallationError, Scope.Scope>;
  readonly start: Effect.Effect<ProviderInstallState, ClaudeInstallationError>;
  readonly cancel: (
    operationId: string,
  ) => Effect.Effect<ProviderInstallState, ClaudeInstallationError>;
  readonly state: Effect.Effect<ProviderInstallState>;
  readonly changes: Stream.Stream<ProviderInstallState>;
  /**
   * Looks up Anthropic's newest release, at most hourly, and offers it through
   * `state.version` when it is newer than the managed install.
   */
  readonly checkForUpdate: Effect.Effect<void>;
  readonly remove: (
    protectedBinaryPaths?: ReadonlyArray<string>,
  ) => Effect.Effect<void, ClaudeInstallationError>;
}
export class ClaudeInstallation extends Context.Service<
  ClaudeInstallation,
  ClaudeInstallationService
>()("t3/provider/ClaudeInstallation") {
  static readonly layer = Layer.effect(
    ClaudeInstallation,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      return yield* makeClaudeInstallation({ baseDir: config.baseDir });
    }),
  );
}
export interface ClaudeInstallationOptions {
  readonly baseDir: string;
  readonly releasesUrl?: string;
  readonly validate?: (
    executable: ClaudeExecutable,
  ) => Effect.Effect<void, ClaudeInstallationError, Scope.Scope>;
  /** Unpacks a `.zst` download. Null downloads the uncompressed binary instead. */
  readonly decompress?:
    | ((from: string, to: string) => Effect.Effect<void, ClaudeInstallationError>)
    | null;
}

// Node 22.15 added zstd; without it the uncompressed binary is about three times the download.
const zstdDecompress =
  typeof NodeZlib.createZstdDecompress === "function"
    ? (from: string, to: string) =>
        Effect.tryPromise({
          try: (signal) =>
            NodeStreamPromises.pipeline(
              NodeFS.createReadStream(from),
              NodeZlib.createZstdDecompress(),
              NodeFS.createWriteStream(to, { flags: "wx", mode: 0o755 }),
              { signal },
            ),
          catch: (cause) =>
            installationError("extract", "Could not unpack the Claude Code download.", cause),
        })
    : null;

const isRunning = (state: ProviderInstallState) =>
  ["downloading", "extracting", "verifying"].includes(state.phase);

function describeHttpFailure(cause: HttpClientError.HttpClientError): ClaudeInstallationError {
  const status = cause.reason._tag === "StatusCodeError" ? cause.reason.response.status : undefined;
  return installationError(
    "download",
    status === undefined
      ? "Could not reach Anthropic's download server. Check your internet connection, then try again."
      : status === 403 || status === 451
        ? `Anthropic's download server refused the request (HTTP ${status}). Claude Code may be unavailable on this network or in this region.`
        : `Anthropic's download server returned HTTP ${status}. Try again later.`,
    cause,
  );
}

export const makeClaudeInstallation = Effect.fn("makeClaudeInstallation")(function* (
  options: ClaudeInstallationOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const http = yield* HttpClient.HttpClient;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const serviceScope = yield* Effect.scope;
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  const releasesUrl = options.releasesUrl ?? CLAUDE_RELEASES_URL;
  const decompress = options.decompress === undefined ? zstdDecompress : options.decompress;
  const toolsDirectory = path.join(options.baseDir, "tools");
  const managedDirectory = path.join(toolsDirectory, "claude");
  const stagingDirectory = path.join(managedDirectory, ".staging");
  const activePath = path.join(managedDirectory, "active.json");
  const executableName = platform === "win32" ? "claude.exe" : "claude";
  const gate = yield* Semaphore.make(1);
  const updateCheckGate = yield* Semaphore.make(1);
  const leases = new Map<string, number>();
  let running: { readonly operationId: string; readonly fiber: Fiber.Fiber<void> } | undefined;
  let upstream: ClaudeRelease | null = null;
  let upstreamCheckedAt: number | null = null;

  // What `start` installs next: the newest known release, never a downgrade.
  const nextRelease = (installedVersion: string | null) =>
    upstream !== null &&
    (installedVersion === null || compareSemverVersions(upstream.version, installedVersion) > 0)
      ? upstream
      : null;
  // Clients compare `version` with `installedVersion` to offer an update.
  const offer = (installedVersion: string | null) => {
    const release = nextRelease(installedVersion);
    return {
      version: release?.version ?? installedVersion,
      totalBytes: release?.bytes ?? null,
    };
  };

  const state = yield* SubscriptionRef.make<ProviderInstallState>({
    driver: DRIVER,
    operationId: null,
    phase: "idle",
    downloadedBytes: 0,
    version: null,
    totalBytes: null,
    installedVersion: null,
    executablePath: null,
    source: null,
    canRemove: false,
    message: null,
  });

  const readRecord = Effect.fn("ClaudeInstallation.readRecord")(function* <A>(
    file: string,
    schema: Schema.Codec<A>,
  ) {
    const info = yield* fs.stat(file);
    if (info.type !== "File" || Number(info.size) > 8192)
      return yield* installationError(
        "resolve",
        "The managed Claude Code installation record is invalid. Reinstall Claude Code.",
      );
    return yield* Schema.decodeEffect(Schema.fromJsonString(schema))(
      yield* fs.readFileString(file),
    );
  });
  const fromDirectory = Effect.fn("ClaudeInstallation.fromDirectory")(function* (
    directory: string,
    version: string,
  ) {
    const executablePath = path.join(directory, executableName);
    const info = yield* fs.stat(executablePath);
    if (
      info.type !== "File" ||
      Number(info.size) === 0 ||
      (platform !== "win32" && (info.mode & 0o111) === 0)
    )
      return yield* installationError(
        "verify",
        "The managed Claude Code install is incomplete. Reinstall Claude Code.",
      );
    return {
      executablePath,
      version,
      managedVersionDirectory: directory,
    } satisfies ClaudeExecutable;
  });
  const completedRelease = Effect.fn("ClaudeInstallation.completedRelease")(function* (
    version: string,
  ) {
    yield* decodeVersion(version);
    const directory = path.join(managedDirectory, version);
    const record = yield* readRecord(
      path.join(directory, ".install-complete.json"),
      InstalledRelease,
    );
    if (record.version !== version)
      return yield* installationError(
        "resolve",
        "The managed Claude Code installation record has the wrong version.",
      );
    return yield* fromDirectory(directory, version);
  });
  const resolve = Effect.fn("ClaudeInstallation.resolve")(
    function* () {
      const active = yield* readRecord(activePath, ActiveRelease);
      return yield* completedRelease(active.version);
    },
    Effect.mapError(
      wrapFailure("resolve", "Claude Code is not installed in DoeDesk. Install it to continue."),
    ),
  );
  const leaseKey = (executable: ClaudeExecutable) => executable.managedVersionDirectory;
  const acquire = Effect.fn("ClaudeInstallation.acquire")(function* () {
    return yield* Effect.acquireRelease(
      gate.withPermit(
        resolve().pipe(
          Effect.tap((executable) =>
            Effect.sync(() => {
              leases.set(leaseKey(executable), (leases.get(leaseKey(executable)) ?? 0) + 1);
            }),
          ),
        ),
      ),
      (executable) =>
        Effect.sync(() => {
          const remaining = (leases.get(leaseKey(executable)) ?? 1) - 1;
          if (remaining > 0) leases.set(leaseKey(executable), remaining);
          else leases.delete(leaseKey(executable));
        }),
    );
  });

  const releasePlatform = Effect.gen(function* () {
    const key = `${platform}-${arch}`;
    if (!SUPPORTED_PLATFORMS.has(key))
      return yield* installationError(
        "start",
        `Anthropic does not publish Claude Code for ${key}. Use a supported remote environment or a custom executable.`,
      );
    if (platform !== "linux") return key;
    for (const loader of MUSL_LOADERS) {
      if (yield* fs.exists(loader).pipe(Effect.orElseSucceed(() => false))) return `${key}-musl`;
    }
    return key;
  });
  const fetchText = (url: string) =>
    http.execute(HttpClientRequest.get(url)).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) => response.text),
      Effect.mapError(describeHttpFailure),
    );
  const lookupManifestRelease = Effect.fn("ClaudeInstallation.lookupManifestRelease")(function* (
    version: string,
    target: string,
    compressed: boolean,
  ) {
    const manifest = yield* fetchText(
      `${releasesUrl}/${version}/${compressed ? "manifest.zst.json" : "manifest.json"}`,
    ).pipe(
      Effect.flatMap((text) =>
        decodeManifest(text).pipe(
          Effect.mapError((cause) =>
            installationError(
              "download",
              "Anthropic's download server returned an unreadable release list. Try again later.",
              cause,
            ),
          ),
        ),
      ),
    );
    const entry = manifest.platforms[target];
    const binary = compressed ? `${executableName}.zst` : executableName;
    if (manifest.version !== version || entry === undefined || entry.binary !== binary)
      return yield* installationError(
        "download",
        `Anthropic's release ${version} has no Claude Code download for ${target}.`,
      );
    return {
      version,
      platform: target,
      url: `${releasesUrl}/${version}/${target}/${binary}`,
      sha256: entry.checksum,
      bytes: entry.size,
      compressed,
    } satisfies ClaudeRelease;
  });
  const lookupRelease = Effect.gen(function* () {
    const target = yield* releasePlatform;
    // A captive portal or regional block answers 200 with a page, not a version.
    const version = yield* fetchText(`${releasesUrl}/latest`).pipe(
      Effect.flatMap((text) =>
        decodeVersion(text.trim()).pipe(
          Effect.mapError((cause) =>
            installationError(
              "download",
              "Anthropic's download server did not answer with a Claude Code version. A network filter or regional block may be in the way.",
              cause,
            ),
          ),
        ),
      ),
    );
    if (decompress === null) return yield* lookupManifestRelease(version, target, false);
    return yield* lookupManifestRelease(version, target, true).pipe(
      Effect.catch(() => lookupManifestRelease(version, target, false)),
    );
  }).pipe(
    Effect.timeoutOrElse({
      duration: LOOKUP_TIMEOUT,
      orElse: () =>
        Effect.fail(
          installationError(
            "download",
            "Anthropic's download server did not answer in time. Check your internet connection, then try again.",
          ),
        ),
    }),
  );

  // A check already in flight covers concurrent subscribers, including when it fails.
  const checkForUpdate = updateCheckGate
    .withPermitsIfAvailable(1)(
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        if (upstreamCheckedAt !== null && now - upstreamCheckedAt < UPDATE_CHECK_INTERVAL_MS)
          return;
        // A failed lookup counts too, and keeps whatever release was offered before.
        upstreamCheckedAt = now;
        upstream = yield* lookupRelease.pipe(Effect.orElseSucceed(() => upstream));
        // A running install already published the release it is installing.
        yield* SubscriptionRef.update(state, (current) =>
          isRunning(current) ? current : { ...current, ...offer(current.installedVersion) },
        );
      }),
    )
    .pipe(Effect.ignore);

  const withValidationTimeout = Effect.timeoutOrElse({
    duration: "90 seconds",
    orElse: () =>
      Effect.fail(
        installationError(
          "verify",
          "Claude Code did not start within 90 seconds. Check this environment's security software, then retry installation.",
        ),
      ),
  });
  const validate =
    options.validate ??
    Effect.fn("ClaudeInstallation.validate")(
      function* (executable: ClaudeExecutable) {
        const child = yield* spawner.spawn(
          ChildProcess.make(executable.executablePath, ["--version"], { shell: false }),
        );
        const [output, , exitCode] = yield* Effect.all(
          [
            child.stdout.pipe(Stream.decodeText(), Stream.mkString),
            child.stderr.pipe(Stream.runDrain),
            child.exitCode,
          ],
          { concurrency: "unbounded" },
        );
        // `2.1.334 (Claude Code)`
        if (Number(exitCode) !== 0 || output.trim().split(/\s+/u)[0] !== executable.version)
          return yield* installationError(
            "verify",
            "The downloaded Claude Code reported the wrong version. Nothing was installed.",
          );
      },
      Effect.mapError(wrapFailure("verify", "The downloaded Claude Code could not start.")),
    );

  // Each update lands in its own directory. Best effort: a busy gate means a session is
  // resolving, so the next start or update finishes the cleanup.
  const pruneInactiveReleases = Effect.gen(function* () {
    const active = yield* readRecord(activePath, ActiveRelease);
    for (const entry of yield* fs.readDirectory(managedDirectory)) {
      if (
        entry === active.version ||
        Option.isNone(yield* decodeVersion(entry).pipe(Effect.option))
      )
        continue;
      const directory = path.join(managedDirectory, entry);
      if (leases.has(directory)) continue;
      yield* fs.remove(directory, { recursive: true, force: true }).pipe(Effect.ignore);
    }
  }).pipe(
    gate.withPermitsIfAvailable(1),
    Effect.ignore,
    Effect.withSpan("ClaudeInstallation.pruneInactiveReleases"),
  );

  const publishInstalled = (executable: ClaudeExecutable) =>
    SubscriptionRef.update(
      state,
      (current) =>
        ({
          ...current,
          ...offer(executable.version),
          phase: "succeeded",
          source: "managed",
          installedVersion: executable.version,
          executablePath: executable.executablePath,
          canRemove: true,
          message: null,
        }) satisfies ProviderInstallState,
    );

  const install = Effect.fn("ClaudeInstallation.install")(
    function* (release: ClaudeRelease) {
      yield* fs.makeDirectory(stagingDirectory, { recursive: true });
      yield* SubscriptionRef.update(
        state,
        (current) =>
          ({
            ...current,
            canRemove: true,
            version: release.version,
            totalBytes: release.bytes,
            message: "Downloading Claude Code.",
          }) satisfies ProviderInstallState,
      );
      const destination = path.join(managedDirectory, release.version);
      const staging = yield* fs.makeTempDirectoryScoped({
        directory: stagingDirectory,
        prefix: "install-",
      });
      const activate = Effect.fn("ClaudeInstallation.activate")(function* () {
        const executable = yield* completedRelease(release.version);
        const pointer = path.join(staging, "active.json");
        yield* fs.writeFileString(pointer, yield* encodeActive({ version: release.version }), {
          mode: 0o600,
        });
        yield* fs.rename(pointer, activePath);
        yield* pruneInactiveReleases;
        yield* fs.remove(staging, { recursive: true, force: true }).pipe(Effect.ignore);
        yield* publishInstalled(executable);
      }, Effect.uninterruptible);
      const setPhase = (phase: "extracting" | "verifying", message: string) =>
        SubscriptionRef.update(
          state,
          (current) => ({ ...current, phase, message }) satisfies ProviderInstallState,
        );

      // Left by an install that stopped between its last rename and activation.
      const existing = yield* completedRelease(release.version).pipe(Effect.option);
      if (Option.isSome(existing)) {
        yield* setPhase("verifying", "Checking Claude Code.");
        yield* validate(existing.value).pipe(Effect.scoped, withValidationTimeout);
        yield* activate();
        return;
      }
      yield* fs.remove(destination, { recursive: true, force: true });

      const runtime = path.join(staging, "runtime");
      yield* fs.makeDirectory(runtime);
      const executablePath = path.join(runtime, executableName);
      const downloadPath = release.compressed ? path.join(staging, "download.zst") : executablePath;
      const hash = NodeCrypto.createHash("sha256");
      let downloadedBytes = 0;
      let lastProgressAt = yield* Clock.currentTimeMillis;
      const response = yield* http
        .execute(HttpClientRequest.get(release.url))
        .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));
      yield* response.stream.pipe(
        Stream.tap((chunk) =>
          Effect.gen(function* () {
            downloadedBytes += chunk.byteLength;
            if (downloadedBytes > release.bytes)
              return yield* installationError(
                "download",
                "The Claude Code download exceeded the published release size.",
              );
            hash.update(chunk);
            const now = yield* Clock.currentTimeMillis;
            if (now - lastProgressAt >= 250 || downloadedBytes === release.bytes) {
              lastProgressAt = now;
              yield* SubscriptionRef.update(state, (current) => ({ ...current, downloadedBytes }));
            }
          }),
        ),
        Stream.run(fs.sink(downloadPath, { flag: "wx", mode: 0o755 })),
        Effect.timeoutOrElse({
          duration: "45 minutes",
          orElse: () =>
            Effect.fail(
              installationError(
                "download",
                "The Claude Code download timed out. Retry installation.",
              ),
            ),
        }),
      );
      if (downloadedBytes !== release.bytes || hash.digest("hex") !== release.sha256)
        return yield* installationError(
          "download",
          "The Claude Code download failed its size or SHA-256 check. Nothing was installed.",
        );
      if (release.compressed) {
        if (decompress === null)
          return yield* installationError("extract", "Could not unpack the Claude Code download.");
        yield* setPhase("extracting", "Unpacking Claude Code.");
        yield* decompress(downloadPath, executablePath);
      }
      yield* setPhase("verifying", "Checking Claude Code.");
      if (platform !== "win32") yield* fs.chmod(executablePath, 0o755);
      const executable = yield* fromDirectory(runtime, release.version);
      yield* validate(executable).pipe(Effect.scoped, withValidationTimeout);
      yield* fs.writeFileString(
        path.join(runtime, ".install-complete.json"),
        yield* encodeRecord({
          version: release.version,
          platform: release.platform,
          sha256: release.sha256,
        }),
        { flag: "wx", mode: 0o600 },
      );
      // Windows Defender or process rundown may retain claude.exe handles briefly after --version exits.
      const renameRuntime = fs.rename(runtime, destination);
      yield* platform === "win32"
        ? renameRuntime.pipe(Effect.retry({ times: 10, schedule: Schedule.spaced("100 millis") }))
        : renameRuntime;
      yield* activate();
    },
    Effect.scoped,
    Effect.catchTags({ HttpClientError: (cause) => Effect.fail(describeHttpFailure(cause)) }),
    Effect.mapError(
      wrapFailure(
        "install",
        "Could not install Claude Code. Check disk space and directory access, then try again.",
      ),
    ),
  );
  // Nothing newer exists, so "reinstall" re-checks the active install.
  const reverify = Effect.fn("ClaudeInstallation.reverify")(
    function* () {
      yield* SubscriptionRef.update(
        state,
        (current) =>
          ({
            ...current,
            phase: "verifying",
            message: "Checking Claude Code.",
          }) satisfies ProviderInstallState,
      );
      const executable = yield* resolve();
      yield* validate(executable).pipe(Effect.scoped, withValidationTimeout);
      yield* publishInstalled(executable);
    },
    Effect.mapError(
      wrapFailure("verify", "The installed Claude Code could not start. Remove it and reinstall."),
    ),
  );

  const start = gate
    .withPermit(
      Effect.gen(function* () {
        const current = yield* SubscriptionRef.get(state);
        if (isRunning(current)) return current;
        yield* releasePlatform;
        const operationId = yield* random.uuidV4();
        const next: ProviderInstallState = {
          ...current,
          operationId,
          phase: "downloading",
          downloadedBytes: 0,
          ...offer(current.installedVersion),
          message: "Looking up the newest Claude Code.",
        };
        yield* SubscriptionRef.set(state, next);
        const work = Effect.gen(function* () {
          upstream = yield* lookupRelease;
          upstreamCheckedAt = yield* Clock.currentTimeMillis;
          const release = nextRelease(current.installedVersion);
          yield* release ? install(release) : reverify();
        }).pipe(
          Effect.onExit((exit) =>
            Exit.isFailure(exit)
              ? SubscriptionRef.update(state, (value) => {
                  if (value.operationId !== operationId || value.phase === "succeeded")
                    return value;
                  const error = Cause.findErrorOption(exit.cause);
                  const cancelled = Cause.hasInterruptsOnly(exit.cause);
                  return {
                    ...value,
                    ...offer(value.installedVersion),
                    phase: cancelled ? "cancelled" : "failed",
                    message: cancelled
                      ? "Installation cancelled. The previous install is unchanged."
                      : Option.isSome(error)
                        ? error.value.detail
                        : "Could not finish the Claude Code installation. Check disk space and directory access.",
                  } satisfies ProviderInstallState;
                })
              : Effect.void,
          ),
          Effect.ignoreCause,
          Effect.ensuring(
            Effect.sync(() => {
              if (running?.operationId === operationId) running = undefined;
            }),
          ),
        );
        const fiber = yield* Effect.forkIn(Effect.interruptible(work), serviceScope);
        running = { operationId, fiber };
        return next;
      }).pipe(Effect.uninterruptible),
    )
    .pipe(Effect.mapError(wrapFailure("start", "Could not start the Claude Code installation.")));

  const cancel = Effect.fn("ClaudeInstallation.cancel")(function* (operationId: string) {
    return yield* gate.withPermit(
      Effect.gen(function* () {
        const current = yield* SubscriptionRef.get(state);
        if (current.operationId !== operationId) {
          return yield* installationError(
            "cancel",
            "This installation is no longer current. Refresh its status before cancelling.",
          );
        }
        if (running?.operationId === operationId && isRunning(current)) {
          yield* Fiber.interrupt(running.fiber);
        }
        return yield* SubscriptionRef.get(state);
      }),
    );
  });

  const remove = Effect.fn("ClaudeInstallation.remove")(
    function* (protectedBinaryPaths: ReadonlyArray<string> = []) {
      yield* gate.withPermit(
        Effect.gen(function* () {
          if (isRunning(yield* SubscriptionRef.get(state)) || leases.size > 0) {
            return yield* installationError(
              "remove",
              "Stop Claude chats and sign-in before removing Claude Code from DoeDesk.",
            );
          }
          const realManaged = yield* fs.realPath(managedDirectory).pipe(Effect.option);
          if (Option.isSome(realManaged)) {
            for (const binary of protectedBinaryPaths) {
              const resolved = yield* fs.realPath(binary).pipe(Effect.option);
              const candidate = Option.getOrElse(resolved, () => path.resolve(binary));
              if (candidate.startsWith(`${realManaged.value}${path.sep}`))
                return yield* installationError(
                  "remove",
                  "A provider instance uses a custom path inside managed Claude Code. Clear that path before removing it.",
                );
            }
            // Windows refuses to move a folder holding a running claude.exe, so a busy install
            // is left whole instead of half deleted.
            const retired = path.join(toolsDirectory, `.claude-removed-${yield* random.uuidV4()}`);
            yield* fs.rename(managedDirectory, retired);
            yield* fs.remove(retired, { recursive: true, force: true }).pipe(Effect.ignore);
          }
          yield* SubscriptionRef.update(
            state,
            (current) =>
              ({
                ...current,
                ...offer(null),
                operationId: null,
                phase: "idle",
                downloadedBytes: 0,
                installedVersion: null,
                executablePath: null,
                source: null,
                canRemove: false,
                message: null,
              }) satisfies ProviderInstallState,
          );
        }).pipe(Effect.uninterruptible),
      );
    },
    Effect.mapError(
      wrapFailure(
        "remove",
        "Could not remove Claude Code. Close anything still running it, then try again.",
      ),
    ),
  );

  const removeStale = Effect.fn("ClaudeInstallation.removeStale")(function* (
    directory: string,
    isStale: (name: string) => boolean,
  ) {
    const entries = yield* fs
      .readDirectory(directory)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    const now = yield* Clock.currentTimeMillis;
    for (const entry of entries.filter(isStale)) {
      const target = path.join(directory, entry);
      const info = yield* fs.stat(target).pipe(Effect.option);
      if (Option.isNone(info)) continue;
      const modifiedAt = Option.match(info.value.mtime, {
        onNone: () => now,
        onSome: (date) => date.getTime(),
      });
      // Another server on a shared home may still be writing a recent one.
      if (now - modifiedAt < STAGING_STALE_AFTER_MS) continue;
      yield* fs.remove(target, { recursive: true, force: true }).pipe(Effect.ignore);
    }
  });

  yield* Effect.gen(function* () {
    yield* removeStale(stagingDirectory, () => true);
    yield* removeStale(toolsDirectory, (name) => name.startsWith(".claude-removed-"));
    const entries = yield* fs.readDirectory(managedDirectory).pipe(Effect.option);
    // An unreadable root stays removable.
    const canRemove =
      (yield* fs.exists(managedDirectory)) &&
      (Option.isNone(entries) || entries.value.some((name) => name !== ".staging"));
    yield* SubscriptionRef.update(state, (current) => ({ ...current, canRemove }));
    if (!(yield* fs.exists(activePath))) return;
    const installed = yield* resolve();
    yield* SubscriptionRef.update(
      state,
      (current) =>
        ({
          ...current,
          version: installed.version,
          installedVersion: installed.version,
          executablePath: installed.executablePath,
          source: "managed",
        }) satisfies ProviderInstallState,
    );
  }).pipe(
    Effect.catch(() =>
      SubscriptionRef.update(
        state,
        (current) =>
          ({
            ...current,
            phase: "failed",
            canRemove: true,
            message: "The managed Claude Code install is incomplete. Remove it and reinstall.",
          }) satisfies ProviderInstallState,
      ),
    ),
  );
  yield* pruneInactiveReleases;

  return ClaudeInstallation.of({
    managedDirectory,
    resolve,
    acquire,
    start,
    cancel,
    state: SubscriptionRef.get(state),
    changes: SubscriptionRef.changes(state),
    checkForUpdate,
    remove,
  });
});
