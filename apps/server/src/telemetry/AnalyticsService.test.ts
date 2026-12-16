import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HostProcess from "@t3tools/shared/HostProcess";

import type { ManagedPolicyDocument } from "@t3tools/contracts";

import * as ServerConfig from "../config.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as AnalyticsService from "./AnalyticsService.ts";
import * as UsageDataConsent from "./UsageDataConsent.ts";

interface RecordedBatchRequest {
  readonly path: string;
  readonly body: {
    readonly batch?: ReadonlyArray<{
      readonly uuid: string;
      readonly event?: string;
      readonly properties?: {
        readonly index?: number;
        readonly clientType?: string;
        readonly serverOs?: string;
        readonly serverArch?: string;
        readonly serverAppVersion?: string;
        readonly serverMode?: string;
        readonly t3CodeVersion?: string;
        readonly wsl?: string;
        readonly serverWslDistro?: string;
      };
    }>;
  } | null;
}

interface RecordedBatchBody {
  readonly batch: ReadonlyArray<{
    readonly uuid: string;
    readonly event?: string;
    readonly properties?: {
      readonly index?: number;
      readonly clientType?: string;
      readonly serverOs?: string;
      readonly serverArch?: string;
      readonly serverAppVersion?: string;
      readonly serverMode?: string;
      readonly t3CodeVersion?: string;
      readonly wsl?: string;
      readonly serverWslDistro?: string;
    };
  }>;
}

const SentBatch = Schema.fromJsonString(
  Schema.Struct({
    batch: Schema.Array(
      Schema.Struct({
        uuid: Schema.String,
        event: Schema.String,
        distinct_id: Schema.String,
        properties: Schema.Struct({
          telemetryChannel: Schema.String,
          // Absent from an anonymous event, which names no installation.
          installId: Schema.optionalKey(Schema.String),
          serverOs: Schema.optionalKey(Schema.String),
          consent: Schema.optionalKey(
            Schema.Struct({ wordingId: Schema.String, at: Schema.String }),
          ),
        }),
      }),
    ),
  }),
);
const decodeSentBatch = Schema.decodeEffect(SentBatch);
type SentEvent = (typeof SentBatch.Type)["batch"][number];
type Respond = (
  request: HttpClientRequest.HttpClientRequest,
) => Effect.Effect<HttpClientResponse.HttpClientResponse, HttpClientError.HttpClientError>;

const respondWithStatus =
  (status: number): Respond =>
  (request) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status })));

/**
 * Answers 503 for `minutes` after the first send, then 204. `answers` holds each
 * answer with its time in ms after the first send (the test clock runs on across tests).
 */
const failingFor = (minutes: number) => {
  const answers: Array<{ readonly at: number; readonly status: number }> = [];
  let firstSend: number | undefined;
  const respond: Respond = (request) =>
    Effect.flatMap(Clock.currentTimeMillis, (now) => {
      firstSend ??= now;
      const at = now - firstSend;
      const status = at < minutes * 60_000 ? 503 : 204;
      answers.push({ at, status });
      return respondWithStatus(status)(request);
    });
  return { respond, answers };
};

/** The person agrees to usage data, as the first-run choice records it. */
const agree = Effect.flatMap(UsageDataConsent.UsageDataConsent, (consent) =>
  consent.choose({ on: true, wordingId: "usage-data-2026-11", locale: "en" }),
);

const recordTwentyEvents = Effect.gen(function* () {
  yield* agree;
  const analytics = yield* AnalyticsService.AnalyticsService;
  for (let index = 0; index < 20; index += 1) {
    yield* analytics.record("client.turn.requested", { index });
  }
});

const analyticsLayerWith = (
  client: HttpClient.HttpClient,
  policy?: ManagedPolicyDocument,
  /** A folder to keep between two starts; a new one each time when left out. */
  baseDir?: string,
  telemetryEnv: { readonly T3CODE_TELEMETRY_ENABLED?: boolean } = {
    T3CODE_TELEMETRY_ENABLED: true,
  },
) =>
  AnalyticsService.layer.pipe(
    Layer.provideMerge(UsageDataConsent.layer),
    Layer.provideMerge(
      ServerConfig.ServerConfig.layerTest(
        process.cwd(),
        baseDir ?? { prefix: "t3-telemetry-retry-" },
      ),
    ),
    Layer.provide(
      ConfigProvider.layer(
        ConfigProvider.fromUnknown({
          ...telemetryEnv,
          T3CODE_TELEMETRY_KEY: "phc_test_key",
          T3CODE_TELEMETRY_HOST: "http://localhost",
          DOEDESK_CLOUD_URL: "http://cloud.test",
        }),
      ),
    ),
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(HostProcess.Platform, "win32"),
        Layer.succeed(HostProcess.Architecture, "x64"),
        Layer.succeed(HttpClient.HttpClient, client),
        ManagedPolicy.layerTest(policy),
      ),
    ),
  );

/**
 * Runs `record` (20 events by default), then lets `minutes` of background
 * flushes run against a client that answers every send with `respond`.
 * Returns the sent batches.
 */
const sendFor = (
  minutes: number,
  respond: Respond,
  record: Effect.Effect<
    void,
    never,
    AnalyticsService.AnalyticsService | UsageDataConsent.UsageDataConsent
  > = recordTwentyEvents,
  policy?: ManagedPolicyDocument,
  baseDir?: string,
  telemetryEnv?: Parameters<typeof analyticsLayerWith>[3],
) =>
  Effect.gen(function* () {
    const batches: Array<ReadonlyArray<SentEvent>> = [];
    const client = HttpClient.make((request) =>
      Effect.gen(function* () {
        // The record of the choice goes to its own address and is answered without being kept.
        if (!request.url.endsWith("/batch/")) return yield* respondWithStatus(204)(request);
        if (request.body._tag === "Uint8Array") {
          const body = yield* decodeSentBatch(new TextDecoder().decode(request.body.body)).pipe(
            Effect.orDie,
          );
          batches.push(body.batch);
        }
        return yield* respond(request);
      }),
    );
    const runtimeLayer = analyticsLayerWith(client, policy, baseDir, telemetryEnv);

    yield* Effect.gen(function* () {
      yield* record;
      // The choice is saved to disk in the background, under the lock a send takes. These virtual
      // minutes pass in real milliseconds, so the clock starts only once that save is done.
      yield* Effect.flatMap(UsageDataConsent.UsageDataConsent, (consent) => consent.reported);
      for (let second = 0; second < minutes * 60; second += 1) {
        yield* TestClock.adjust("1 second");
      }
    }).pipe(Effect.provide(runtimeLayer));
    return batches;
  });

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("AnalyticsService test", (it) => {
  it.effect("waits for desktop shell consent and honors a late telemetry opt-out", () =>
    Effect.gen(function* () {
      const env: NodeJS.ProcessEnv = { T3CODE_DESKTOP_SHELL_DISCOVERY_PENDING: "1" };
      const batches = yield* sendFor(
        0,
        respondWithStatus(204),
        Effect.gen(function* () {
          const analytics = yield* AnalyticsService.AnalyticsService;
          // Agreeing counts for nothing while the shell has not been asked.
          yield* agree;
          yield* analytics.record("client.turn.requested");
          yield* analytics.flush;
          env.T3CODE_TELEMETRY_ENABLED = "false";
          delete env.T3CODE_DESKTOP_SHELL_DISCOVERY_PENDING;
          yield* analytics.record("client.turn.requested");
          yield* analytics.flush;
          env.T3CODE_TELEMETRY_ENABLED = "true";
          yield* agree;
          yield* analytics.record("client.turn.requested");
          yield* analytics.flush;
        }),
      ).pipe(Effect.provideService(HostProcess.Environment, env));
      assert.deepEqual(
        batches.flat().map((event) => event.event),
        ["client.turn.requested"],
      );
    }),
  );

  it.effect(
    "sends nothing before the person has chosen, and nothing from before the choice after it",
    () =>
      Effect.gen(function* () {
        const batches = yield* sendFor(
          1,
          respondWithStatus(204),
          Effect.gen(function* () {
            const analytics = yield* AnalyticsService.AnalyticsService;
            yield* analytics.record("client.turn.requested");
            yield* analytics.flush;
            yield* agree;
            yield* analytics.record("client.turn.requested");
          }),
        );
        assert.deepEqual(
          batches.flat().map((event) => event.event),
          ["client.turn.requested"],
        );
      }),
  );

  it.effect("sends nothing while DO_NOT_TRACK is set", () =>
    Effect.gen(function* () {
      const env: NodeJS.ProcessEnv = { DO_NOT_TRACK: "1" };
      const batches = yield* sendFor(
        0,
        respondWithStatus(204),
        Effect.gen(function* () {
          const analytics = yield* AnalyticsService.AnalyticsService;
          yield* agree;
          yield* analytics.record("client.turn.requested");
          yield* analytics.flush;
          env.DO_NOT_TRACK = "0";
          yield* agree;
          yield* analytics.record("client.turn.requested");
          yield* analytics.flush;
        }),
      ).pipe(Effect.provideService(HostProcess.Environment, env));
      assert.deepEqual(
        batches.flat().map((event) => event.event),
        ["client.turn.requested"],
      );
    }),
  );

  it.effect(
    "requires fresh detailed permission at capture and delivery, even across a basic reset",
    () =>
      Effect.gen(function* () {
        const batches = yield* sendFor(
          1,
          respondWithStatus(204),
          Effect.gen(function* () {
            yield* agree;
            const consent = yield* UsageDataConsent.UsageDataConsent;
            const analytics = yield* AnalyticsService.AnalyticsService;
            const details = (on: boolean) =>
              consent.choose({
                on,
                detailsOnly: true,
                wordingId: "diagnostics-2026-12",
                locale: "en",
              });
            const turn = analytics.record("provider.turn.completed", { durationMs: 55 });
            assert.isFalse(yield* turn);
            assert.isFalse(yield* analytics.record("new.event", { prompt: "private" }));
            yield* details(true);
            assert.isTrue(yield* turn);
            yield* details(false);
            yield* analytics.flush;
            yield* details(true);
            yield* turn;
            yield* analytics.flush;
            yield* analytics.record("client.turn.requested");
            yield* consent.choose({ on: false, wordingId: "off", locale: "en" });
            yield* agree;
            assert.isFalse(yield* turn);
            yield* analytics.flush;
          }),
        );
        assert.deepEqual(
          batches.flat().map((e) => e.event),
          ["provider.turn.completed"],
        );
      }),
  );

  it.effect("sends an anonymous event under its own id and without the install id", () =>
    Effect.gen(function* () {
      const batches = yield* sendFor(
        0,
        respondWithStatus(204),
        Effect.gen(function* () {
          const analytics = yield* AnalyticsService.AnalyticsService;
          yield* agree;
          yield* analytics.record("client.turn.requested");
          yield* analytics.record("agent.feedback", {}, { anonymous: true });
          yield* analytics.flush;
        }),
      );
      assert.equal(batches.length, 2);
      const [linked, anonymous] = batches.map(([event]) => event);

      assert.isDefined(linked?.properties.installId);
      assert.isDefined(linked?.properties.serverOs);
      assert.equal(anonymous?.distinct_id, anonymous?.uuid);
      assert.notEqual(anonymous?.distinct_id, linked?.distinct_id);
      assert.isUndefined(anonymous?.properties.installId);
      assert.isUndefined(anonymous?.properties.consent);
      assert.isUndefined(anonymous?.properties.serverOs);
    }),
  );

  it.effect("names the installation by one random identifier that survives a restart", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      // What apps before 0.2 named an installation by: both are left behind.
      const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-telemetry-home-" });
      yield* fileSystem.makeDirectory(`${home}/.codex`);
      yield* fileSystem.writeFileString(
        `${home}/.codex/auth.json`,
        JSON.stringify({ tokens: { account_id: "workspace-1" } }),
      );
      yield* fileSystem.writeFileString(`${home}/.claude.json`, JSON.stringify({ userID: "u-1" }));
      const recordOne = Effect.gen(function* () {
        const analytics = yield* AnalyticsService.AnalyticsService;
        yield* analytics.record("client.turn.requested");
      });
      const identifierOf = (
        baseDir: string,
        record: Effect.Effect<
          void,
          never,
          AnalyticsService.AnalyticsService | UsageDataConsent.UsageDataConsent
        > = recordOne,
      ) =>
        sendFor(1, respondWithStatus(204), record, undefined, baseDir).pipe(
          Effect.provideService(HostProcess.HomeDirectory, home),
          Effect.map((batches) => batches.flat()[0]),
        );

      const first = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-telemetry-a-" });
      const agreed = yield* identifierOf(first, Effect.andThen(agree, recordOne));
      const restarted = yield* identifierOf(first);
      const other = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-telemetry-b-" });
      const elsewhere = yield* identifierOf(other, Effect.andThen(agree, recordOne));

      assert.match(
        agreed?.distinct_id ?? "",
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      assert.equal(agreed?.properties.installId, agreed?.distinct_id);
      assert.equal(restarted?.distinct_id, agreed?.distinct_id);
      // The same provider logins on the same computer, a different identifier: it comes from neither.
      assert.notEqual(elsewhere?.distinct_id, agreed?.distinct_id);
      // The person agreed, so every event says to which wording and when.
      assert.equal(agreed?.properties.consent?.wordingId, "usage-data-2026-11");
      assert.deepEqual(restarted?.properties.consent, agreed?.properties.consent);
    }),
  );

  it.effect(
    "discards the identifier when usage data is turned off, and makes a new one after",
    () =>
      Effect.gen(function* () {
        const batches = yield* sendFor(
          1,
          respondWithStatus(204),
          Effect.gen(function* () {
            const analytics = yield* AnalyticsService.AnalyticsService;
            const consent = yield* UsageDataConsent.UsageDataConsent;
            yield* agree;
            yield* analytics.record("client.turn.requested");
            yield* analytics.flush;
            yield* consent.choose({
              on: false,
              wordingId: "usage-data-settings-2026-11",
              locale: "en",
            });
            yield* analytics.record("client.turn.requested");
            yield* analytics.flush;
            yield* agree;
            yield* analytics.record("server.boot.heartbeat");
          }),
        );
        const sent = batches.flat();
        assert.deepEqual(
          sent.map((event) => event.event),
          ["client.turn.requested", "server.boot.heartbeat"],
        );
        assert.notEqual(sent[0]?.distinct_id, sent[1]?.distinct_id);
      }),
  );

  it.effect("keeps a failed batch through a 20-minute outage and sends it once after", () =>
    Effect.gen(function* () {
      const ingest = failingFor(20);
      const batches = yield* sendFor(40, ingest.respond);
      const statuses = ingest.answers.map(({ status }) => status);
      assert.equal(statuses.at(-1), 204);
      assert.equal(statuses.filter((status) => status === 204).length, 1);
      const sentUuids = new Set(batches.map((batch) => batch.map(({ uuid }) => uuid).join()));
      assert.equal(sentUuids.size, 1);
      assert.equal(batches[0]?.length, 20);
    }),
  );

  it.effect("drops a batch that keeps failing for 30 minutes", () =>
    Effect.gen(function* () {
      const ingest = failingFor(Infinity);
      yield* sendFor(60, ingest.respond);
      const lastSend = ingest.answers.at(-1)?.at ?? 0;
      assert.isAtLeast(lastSend, 30 * 60_000);
      assert.isBelow(lastSend, 36 * 60_000);
    }),
  );

  it.effect(
    "sends nothing when a managed policy turns telemetry off, despite the environment",
    () =>
      Effect.gen(function* () {
        const policy = { schemaVersion: 1, organization: "Example Corp" } as const;
        const allowed = yield* sendFor(1, respondWithStatus(204), recordTwentyEvents, {
          ...policy,
          limits: { telemetry: true },
        });
        assert.equal(allowed.length, 1);
        const denied = yield* sendFor(1, respondWithStatus(204), recordTwentyEvents, {
          ...policy,
          limits: { telemetry: false },
        });
        assert.deepEqual(denied, []);
      }),
  );

  it.effect("sends nothing on a CI runner unless the environment opts in", () =>
    Effect.gen(function* () {
      const onCi = (telemetryEnv: Parameters<typeof analyticsLayerWith>[3]) =>
        sendFor(
          1,
          respondWithStatus(204),
          recordTwentyEvents,
          undefined,
          undefined,
          telemetryEnv,
        ).pipe(Effect.provideService(HostProcess.Environment, { GITHUB_ACTIONS: "true" }));
      assert.deepEqual(yield* onCi({}), []);
      assert.equal((yield* onCi({ T3CODE_TELEMETRY_ENABLED: true })).length, 1);
    }),
  );

  it.effect("drops a batch the endpoint rejects without sending it again", () =>
    Effect.gen(function* () {
      const batches = yield* sendFor(10, respondWithStatus(400));
      assert.equal(batches.length, 1);
    }),
  );

  it.effect("shutdown stops waiting for a telemetry endpoint that never answers", () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const context = yield* Layer.buildWithScope(
        analyticsLayerWith(HttpClient.make(() => Effect.never)),
        scope,
      );
      yield* recordTwentyEvents.pipe(Effect.provide(context));

      const shutdown = yield* Scope.close(scope, Exit.void).pipe(Effect.forkChild);
      yield* TestClock.adjust("1 second");
      yield* Fiber.join(shutdown);
    }),
  );

  it.effect("flush drains all buffered events across multiple batches", () =>
    Effect.gen(function* () {
      const capturedRequests: Array<RecordedBatchRequest> = [];
      const layerServerConfig = ServerConfig.ServerConfig.layerTest(process.cwd(), {
        prefix: "t3-telemetry-base-",
      });

      const layerTelemetry = AnalyticsService.layer.pipe(
        Layer.provideMerge(UsageDataConsent.layer),
        Layer.provideMerge(layerServerConfig),
      );
      const layerConfig = ConfigProvider.layer(
        ConfigProvider.fromUnknown({
          T3CODE_TELEMETRY_ENABLED: true,
          T3CODE_TELEMETRY_KEY: "phc_test_key",
          T3CODE_TELEMETRY_HOST: "http://localhost",
          T3CODE_TELEMETRY_FLUSH_BATCH_SIZE: 20,
          // A name its user chose; only the family may leave the machine.
          WSL_DISTRO_NAME: "Acme-Client-Secret-Ubuntu",
        }),
      );
      const layerBatchServer = HttpServer.serve(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          if (request.method !== "POST") {
            return HttpServerResponse.empty({ status: 404 });
          }

          const payload = yield* request.json.pipe(
            Effect.map((body) => body as RecordedBatchRequest["body"]),
            Effect.orElseSucceed(() => null),
          );

          capturedRequests.push({ path: request.url, body: payload });

          return HttpServerResponse.jsonUnsafe({});
        }),
      );
      const layerRuntime = layerTelemetry.pipe(
        Layer.provide(layerConfig),
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(HostProcess.Platform, "linux"),
            Layer.succeed(HostProcess.Architecture, "arm64"),
            ManagedPolicy.layerTest(),
          ),
        ),
        Layer.provideMerge(NodeHttpServer.layerTest),
      );

      yield* Effect.gen(function* () {
        yield* Layer.launch(layerBatchServer).pipe(Effect.forkScoped);
        yield* agree;
        const analytics = yield* AnalyticsService.AnalyticsService;

        for (let index = 0; index < 45; index += 1) {
          yield* analytics.record("client.turn.requested", { index });
        }

        yield* analytics.flush;
      }).pipe(Effect.provide(layerRuntime));

      const batchRequests = capturedRequests.filter(
        (request): request is RecordedBatchRequest & { readonly body: RecordedBatchBody } =>
          Array.isArray(request.body?.batch),
      );
      assert.equal(batchRequests.length, 3);
      assert.equal(
        batchRequests.every(
          (request) => request.path.endsWith("/batch/") || request.path.endsWith("/batch"),
        ),
        true,
      );
      const delivered = batchRequests.flatMap((request) => request.body.batch);
      assert.equal(delivered.length, 45);
      assert.equal(new Set(delivered.map((e) => e.uuid)).size, 45);
      for (const event of delivered) {
        assert.equal(event.event, "client.turn.requested");
        assert.equal(event.properties?.clientType, "cli-web-client");
        assert.equal(event.properties?.serverOs, "Linux");
        assert.isUndefined(event.properties?.index);
        assert.isUndefined(event.properties?.serverArch);
        assert.isUndefined(event.properties?.wsl);
      }
      assert.equal(JSON.stringify(batchRequests).includes("Acme-Client-Secret-Ubuntu"), false);
    }),
  );

  it.effect("does not send batch requests when telemetry is disabled", () =>
    Effect.gen(function* () {
      const capturedPaths: Array<string> = [];
      const layerServerConfig = ServerConfig.ServerConfig.layerTest(process.cwd(), {
        prefix: "t3-telemetry-disabled-",
      });
      const layerTelemetry = AnalyticsService.layer.pipe(
        Layer.provideMerge(UsageDataConsent.layer),
        Layer.provideMerge(layerServerConfig),
      );
      const layerConfig = ConfigProvider.layer(
        ConfigProvider.fromUnknown({
          T3CODE_TELEMETRY_ENABLED: false,
          T3CODE_TELEMETRY_KEY: "phc_test_key",
          T3CODE_TELEMETRY_HOST: "http://localhost",
        }),
      );
      const layerBatchServer = HttpServer.serve(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          capturedPaths.push(request.url);
          return HttpServerResponse.jsonUnsafe({});
        }),
      );
      const layerRuntime = layerTelemetry.pipe(
        Layer.provide(layerConfig),
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(HostProcess.Platform, "linux"),
            Layer.succeed(HostProcess.Architecture, "arm64"),
            ManagedPolicy.layerTest(),
          ),
        ),
        Layer.provideMerge(NodeHttpServer.layerTest),
      );

      yield* Effect.gen(function* () {
        yield* Layer.launch(layerBatchServer).pipe(Effect.forkScoped);
        const analytics = yield* AnalyticsService.AnalyticsService;
        yield* agree;
        yield* analytics.record("client.turn.requested", { index: 1 });
        yield* analytics.flush;
      }).pipe(Effect.provide(layerRuntime));

      assert.deepEqual(capturedPaths, []);
    }),
  );
});
