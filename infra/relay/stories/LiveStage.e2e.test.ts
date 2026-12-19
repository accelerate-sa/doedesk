// oxlint-disable effecttsgo/node-builtin-import -- Live E2E generates real Ed25519/P-256 keys for end-to-end verification.
// oxlint-disable effecttsgo/any-unknown-in-error-context -- Alchemy Test.make deploy/destroy use framework-typed any error channels.
import * as NodeCrypto from "node:crypto";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Drizzle from "@alchemy.run/drizzle";
import * as Test from "@alchemy.run/test/Vitest";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts";
import {
  RelayAccessTokenType,
  RelayDpopTokenExchangeGrantType,
  RelayEnvironmentConnectScope,
  RelayEnvironmentLinkResponse,
  RelayEnvironmentStatusScope,
  RelayJwtSubjectTokenType,
  RelayMobileClientId,
} from "@t3tools/contracts/relay";
import { RELAY_LINK_PROOF_TYP } from "@t3tools/shared/relayJwt";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import RelayStack from "../alchemy.run.ts";
import * as PreviewTunnelSweep from "../src/previewTunnelSweep.ts";
import * as Crypto from "../testkit/story/Crypto.ts";

const decodeLinkResponse = Schema.decodeUnknownEffect(RelayEnvironmentLinkResponse);
const encodeBody = (body: unknown) => JSON.stringify(body);
const decodeJson = (text: string): unknown => (text.length === 0 ? "" : JSON.parse(text));
// A brand-new custom domain answers with an HTML page until Cloudflare finishes provisioning it.
const isJson = (text: string) => Option.isSome(Option.liftThrowable(JSON.parse)(text));

class RelayHealthNotReadyError extends Schema.TaggedError<RelayHealthNotReadyError>()(
  "RelayHealthNotReadyError",
  { status: Schema.Number, body: Schema.String },
) {
  override get message(): string {
    return `Relay /health not ready yet (HTTP ${this.status}): ${this.body}`;
  }
}

const LIVE_URL = process.env.RELAY_LIVE_URL?.trim();
const LIVE_DEPLOY = process.env.RELAY_LIVE_DEPLOY === "1";
const ENABLED = Boolean(LIVE_URL) || LIVE_DEPLOY;
const LIVE_STAGE = (process.env.ALCHEMY_STAGE ?? process.env.STAGE ?? "").trim().toLowerCase();

const assertNonProdStage = () => {
  if (LIVE_STAGE === "prod" || LIVE_STAGE === "production") {
    throw new Error(`Refusing to run live E2E against production stage '${LIVE_STAGE}'.`);
  }
};

const assertNonProdTarget = (baseUrl: string) => {
  assertNonProdStage();
  const url = new URL(baseUrl);
  if (url.protocol !== "https:") throw new Error("Live relay tests require HTTPS.");
  const hostname = url.hostname.toLowerCase();
  if (
    hostname === "relay.doedesk.com" ||
    hostname === "connect.doedesk.com" ||
    hostname.startsWith("relay.")
  ) {
    throw new Error(
      `Refusing to run live E2E against production-looking host '${hostname}'. Target a personal or preview stage instead.`,
    );
  }
};

const send = Effect.fn("LiveStage.send")(function* (
  url: string,
  options?: {
    readonly method?: "GET" | "POST" | "DELETE";
    readonly headers?: Record<string, string>;
    readonly body?: string;
    readonly contentType?: string;
  },
) {
  const client = yield* HttpClient.HttpClient;
  let request = HttpClientRequest.make(options?.method ?? "GET")(url);
  if (options?.headers) {
    request = HttpClientRequest.setHeaders(request, options.headers);
  }
  if (options?.body !== undefined) {
    request = HttpClientRequest.bodyText(
      request,
      options.body,
      options.contentType ?? "application/json",
    );
  }
  const response = yield* client.execute(request);
  const text = yield* response.text;
  return { status: response.status, headers: response.headers, text };
});

const sendJson = Effect.fn("LiveStage.sendJson")(function* (
  url: string,
  options?: Parameters<typeof send>[1],
) {
  const res = yield* send(url, options);
  return { ...res, body: decodeJson(res.text) };
});

const runLiveRelayE2e = Effect.fn("LiveStage.runLiveRelayE2e")(function* (rawBaseUrl: string) {
  const baseUrl = rawBaseUrl.replace(/\/+$/u, "");
  assertNonProdTarget(baseUrl);

  // 1. Health & OAuth discovery prove Worker + Hyperdrive + Postgres are live.
  // Retry briefly so brand-new preview/staging custom domains finish DNS + TLS propagation.
  const health = yield* send(`${baseUrl}/health`).pipe(
    Effect.filterOrFail(
      (res) => res.status === 200 && isJson(res.text),
      (res) => new RelayHealthNotReadyError({ status: res.status, body: res.text }),
    ),
    Effect.retry({
      // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- Waiting on external Cloudflare DNS + TLS propagation right after deploy.
      schedule: Schedule.spaced("2 seconds"),
      times: 15,
    }),
  );
  expect(health.status).toBe(200);
  expect(decodeJson(health.text)).toEqual({ ok: true, service: "relay" });

  const discovery = yield* sendJson(`${baseUrl}/.well-known/oauth-authorization-server`);
  expect(discovery.status).toBe(200);
  expect(discovery.body).toMatchObject({ issuer: baseUrl });

  const openapi = yield* sendJson(`${baseUrl}/openapi.json`);
  expect(openapi.status).toBe(200);

  // 2. Real DoeDesk Cloud auth rejects invalid bearer tokens and accepts a real session JWT.
  const unauth = yield* sendJson(`${baseUrl}/v1/environments`);
  expect(unauth.status).toBe(401);
  const badBearer = yield* sendJson(`${baseUrl}/v1/environments`, {
    headers: { authorization: "Bearer not-a-real-account-jwt" },
  });
  expect(badBearer.status).toBe(401);

  const session = yield* Config.Redacted("RELAY_LIVE_ACCOUNT_TOKEN");
  const host = Crypto.makeTestHost(EnvironmentId.make(`env-live-e2e-${NodeCrypto.randomUUID()}`));
  let linkedCreated = false;

  const unlinkCleanup = Effect.suspend(() =>
    linkedCreated
      ? sendJson(`${baseUrl}/v1/client/environment-links/${host.environmentId}`, {
          method: "DELETE",
          headers: { authorization: `Bearer ${Redacted.value(session)}` },
        }).pipe(Effect.asVoid, Effect.ignore)
      : Effect.void,
  );

  yield* Effect.gen(function* () {
    const initialEnvs = yield* sendJson(`${baseUrl}/v1/environments`, {
      headers: { authorization: `Bearer ${Redacted.value(session)}` },
    });
    expect(initialEnvs.status).toBe(200);

    // 3. Challenge + Ed25519 link proof provisions a real Cloudflare Tunnel and DNS CNAME.
    const challengeRes = yield* sendJson(`${baseUrl}/v1/client/environment-link-challenges`, {
      method: "POST",
      headers: { authorization: `Bearer ${Redacted.value(session)}` },
      body: encodeBody({
        notificationsEnabled: false,
        liveActivitiesEnabled: false,
        managedTunnelsEnabled: true,
      }),
    });
    expect(challengeRes.status).toBe(200);
    const { challenge } = challengeRes.body as { readonly challenge: string };

    const nowSeconds = Math.floor((yield* Clock.currentTimeMillis) / 1_000);
    const proof = yield* host.signJwt(
      {
        iss: `t3-env:${host.environmentId}`,
        sub: host.environmentId,
        aud: baseUrl,
        jti: NodeCrypto.randomUUID(),
        iat: nowSeconds,
        exp: nowSeconds + 300,
        challenge,
        descriptor: {
          environmentId: host.environmentId,
          label: "Live E2E Host",
          platform: { os: "linux", arch: "x64" },
          serverVersion: "0.0.0-e2e",
          capabilities: { repositoryIdentity: true },
        },
        environmentId: host.environmentId,
        environmentPublicKey: host.publicKeyPem,
        endpoint: {
          httpBaseUrl: `${baseUrl}/placeholder`,
          wsBaseUrl: `${baseUrl.replace(/^https:/u, "wss:")}/placeholder`,
          providerKind: "cloudflare_tunnel",
        },
        origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
        scopes: ["managed_tunnels"],
      },
      { typ: RELAY_LINK_PROOF_TYP },
    );

    const linkRes = yield* sendJson(`${baseUrl}/v1/client/environment-links`, {
      method: "POST",
      headers: { authorization: `Bearer ${Redacted.value(session)}` },
      body: encodeBody({
        proof,
        notificationsEnabled: false,
        liveActivitiesEnabled: false,
        managedTunnelsEnabled: true,
      }),
    });
    expect(linkRes.status).toBe(200);
    const linked = yield* decodeLinkResponse(linkRes.body);
    linkedCreated = true;
    expect(linked.endpoint.providerKind).toBe("cloudflare_tunnel");
    expect(linked.endpointRuntime?.tunnelId).toBeDefined();

    // 4. Linked environment appears in /v1/environments.
    const listed = yield* sendJson(`${baseUrl}/v1/environments`, {
      headers: { authorization: `Bearer ${Redacted.value(session)}` },
    });
    expect(listed.status).toBe(200);
    expect(
      (
        listed.body as { readonly environments: ReadonlyArray<{ readonly environmentId: string }> }
      ).environments.some((env) => env.environmentId === host.environmentId),
    ).toBe(true);

    // 5. Real ES256 DPoP token exchange + replay rejection + DPoP status check.
    const dpopKey = Crypto.makeTestDpopKey();
    const tokenUrl = `${baseUrl}/v1/client/dpop-token`;
    const exchangeProof = dpopKey.signProof({
      method: "POST",
      url: tokenUrl,
      iat: Math.floor((yield* Clock.currentTimeMillis) / 1_000),
    });
    const form = new URLSearchParams({
      grant_type: RelayDpopTokenExchangeGrantType,
      subject_token: Redacted.value(session),
      subject_token_type: RelayJwtSubjectTokenType,
      requested_token_type: RelayAccessTokenType,
      resource: baseUrl,
      scope: `${RelayEnvironmentConnectScope} ${RelayEnvironmentStatusScope}`,
      client_id: RelayMobileClientId,
    });
    const exchanged = yield* sendJson(tokenUrl, {
      method: "POST",
      headers: { dpop: exchangeProof },
      body: form.toString(),
      contentType: "application/x-www-form-urlencoded",
    });
    expect(exchanged.status).toBe(200);
    const { access_token: accessToken } = exchanged.body as { readonly access_token: string };

    // Exact DPoP proof replay is rejected by live Postgres Postgres.
    const replayed = yield* sendJson(tokenUrl, {
      method: "POST",
      headers: { dpop: exchangeProof },
      body: form.toString(),
      contentType: "application/x-www-form-urlencoded",
    });
    expect(replayed.status).toBe(401);

    // Status call over DPoP reaches Cloudflare edge and reports offline (no cloudflared attached).
    const statusUrl = `${baseUrl}/v1/environments/${host.environmentId}/status`;
    const statusRes = yield* sendJson(statusUrl, {
      method: "POST",
      headers: {
        authorization: `DPoP ${accessToken}`,
        dpop: dpopKey.signProof({
          method: "POST",
          url: statusUrl,
          iat: Math.floor((yield* Clock.currentTimeMillis) / 1_000),
          accessToken,
        }),
      },
    });
    expect(statusRes.status).toBe(200);
    expect(statusRes.body).toMatchObject({
      environmentId: host.environmentId,
      status: "offline",
    });

    // 6. Unlink revokes link and tears down the real Cloudflare Tunnel & DNS CNAME.
    const unlinkRes = yield* sendJson(
      `${baseUrl}/v1/client/environment-links/${host.environmentId}`,
      {
        method: "DELETE",
        headers: { authorization: `Bearer ${Redacted.value(session)}` },
      },
    );
    expect(unlinkRes.status).toBe(200);
    expect(unlinkRes.body).toEqual({ ok: true });
    linkedCreated = false;

    const afterUnlink = yield* sendJson(`${baseUrl}/v1/environments`, {
      headers: { authorization: `Bearer ${Redacted.value(session)}` },
    });
    expect(afterUnlink.status).toBe(200);
    expect(
      (
        afterUnlink.body as {
          readonly environments: ReadonlyArray<{ readonly environmentId: string }>;
        }
      ).environments.some((env) => env.environmentId === host.environmentId),
    ).toBe(false);
  }).pipe(Effect.ensuring(unlinkCleanup));
});

describe.skipIf(!ENABLED || LIVE_DEPLOY)("Live relay stage E2E (existing stage)", () => {
  it.live(
    "exercises health, DoeDesk Cloud auth, real Cloudflare tunnel + DNS provisioning, DPoP replay, and unlink cleanup",
    () => runLiveRelayE2e(LIVE_URL!).pipe(Effect.provide(FetchHttpClient.layer)),
  );
});

describe.skipIf(!LIVE_DEPLOY)("Live relay stage E2E (Alchemy deploy + destroy)", () => {
  if (LIVE_DEPLOY) assertNonProdStage();

  const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
    providers: Layer.mergeAll(
      Cloudflare.providers(),
      Drizzle.providers(),
      PreviewTunnelSweep.PreviewTunnelSweepProvider(),
    ),
    state: Cloudflare.state(),
  });

  const deployed = beforeAll(deploy(RelayStack));
  afterAll.skipIf(Boolean(process.env.NO_DESTROY))(destroy(RelayStack));

  test(
    "deploys ephemeral stage, verifies Cloudflare + Postgres + DoeDesk Cloud end-to-end, and cleans up",
    Effect.gen(function* () {
      const outputs = yield* deployed;
      if (!outputs.url) {
        return yield* Effect.die("Deployed relay stack did not produce a Worker URL.");
      }
      const url = outputs.url;
      assertNonProdTarget(url);
      yield* Test.getWhenReady(`${url.replace(/\/+$/u, "")}/health`);
      yield* runLiveRelayE2e(url);
    }).pipe(Effect.provide(FetchHttpClient.layer)),
  );
});
