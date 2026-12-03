import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { PGlite } from "@electric-sql/pglite";
import type { SQL } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import type * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as RelayConfiguration from "../Config.ts";
import * as RelayDb from "../db.ts";
import {
  relayEnvironmentCredentials,
  relayEnvironmentLinks,
  relayLiveActivities,
  relayManagedEndpointAllocations,
  relayManagedTunnelLimits,
  relayMobileDevices,
} from "../persistence/schema.ts";
import * as AccountExport from "./AccountExport.ts";

const ADMIN_SECRET = "relay-admin-test-secret";

const config = {
  adminSecret: Redacted.make(ADMIN_SECRET),
} as unknown as RelayConfiguration.RelayConfiguration["Service"];

const exportRequest = (
  path: string,
  options: { readonly secret?: string | null; readonly method?: string } = {},
) =>
  HttpServerRequest.fromWeb(
    new Request(`https://relay.test${path}`, {
      method: options.method ?? "GET",
      headers:
        options.secret === null
          ? {}
          : { authorization: `Bearer ${options.secret ?? ADMIN_SECRET}` },
    }),
  );

const respond = (
  request: HttpServerRequest.HttpServerRequest,
  settings: RelayConfiguration.RelayConfiguration["Service"] = config,
) =>
  AccountExport.handleAccountExportRequest(request).pipe(
    Effect.provideService(RelayConfiguration.RelayConfiguration, settings),
  );

const bodyText = (response: HttpServerResponse.HttpServerResponse): string => {
  const body = response.body;
  if (body._tag === "Uint8Array") return new TextDecoder().decode(body.body);
  throw new Error(`Unexpected ${body._tag} body`);
};

const at = (minute: number) => `2026-12-01T10:${String(minute).padStart(2, "0")}:00.000Z`;

// Values that must never appear in an export. Each is stored in a row of the exported account.
const SECRETS = {
  environmentPublicKey: "ENVIRONMENT-PUBLIC-KEY-do-not-export",
  recoveryPublicKey: "RECOVERY-PUBLIC-KEY-do-not-export",
  credentialHash: "CREDENTIAL-HASH-do-not-export",
  pushToken: "PUSH-TOKEN-do-not-export",
  pushToStartToken: "PUSH-TO-START-TOKEN-do-not-export",
  activityPushToken: "ACTIVITY-PUSH-TOKEN-do-not-export",
  tunnelId: "TUNNEL-ID-do-not-export",
  tunnelName: "t3coderelay-managedendpoint-dev-do-not-export",
  dnsRecordId: "DNS-RECORD-ID-do-not-export",
};

/** A Postgres with the relay's migrations, read the way the service reads the production one. */
const layerExportDatabase = Layer.effect(
  AccountExport.AccountExport,
  Effect.gen(function* () {
    const pg = yield* Effect.acquireRelease(
      Effect.promise(() => PGlite.create()),
      (client) => Effect.promise(() => client.close()),
    );
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const migrationsDir = yield* path.fromFileUrl(
      new URL("../../migrations/postgres/", import.meta.url),
    );
    for (const name of (yield* fs.readDirectory(migrationsDir)).toSorted()) {
      const migration = yield* fs.readFileString(`${migrationsDir}${name}/migration.sql`);
      yield* Effect.promise(() => pg.exec(migration));
    }
    const db = drizzle({ client: pg });

    const preferences = {
      liveActivitiesEnabled: true,
      notificationsEnabled: true,
      notifyOnApproval: true,
      notifyOnInput: true,
      notifyOnCompletion: false,
      notifyOnFailure: true,
    };
    const link = {
      environmentPublicKey: SECRETS.environmentPublicKey,
      endpointWsBaseUrl: "wss://office.doedesk.link",
      endpointProviderKind: "cloudflare_tunnel",
    };
    yield* Effect.promise(async () => {
      await db.insert(relayEnvironmentLinks).values([
        {
          ...link,
          userId: "user_1",
          environmentId: "env-office",
          environmentLabel: "Office Mac",
          endpointHttpBaseUrl: "https://office.doedesk.link",
          managedTunnelsEnabled: true,
          createdAt: at(1),
          updatedAt: at(2),
        },
        {
          ...link,
          userId: "user_1",
          environmentId: "env-old",
          environmentLabel: "Old laptop",
          endpointHttpBaseUrl: "https://old.doedesk.link",
          liveActivitiesEnabled: false,
          revokedAt: at(9),
          createdAt: at(3),
          updatedAt: at(9),
        },
        {
          ...link,
          userId: "user_2",
          environmentId: "env-other",
          environmentLabel: "Someone else's computer",
          endpointHttpBaseUrl: "https://other.doedesk.link",
          createdAt: at(1),
          updatedAt: at(1),
        },
      ]);
      await db.insert(relayManagedEndpointAllocations).values([
        {
          userId: "user_1",
          environmentId: "env-office",
          hostname: "office.doedesk.link",
          tunnelId: SECRETS.tunnelId,
          tunnelName: SECRETS.tunnelName,
          dnsRecordId: SECRETS.dnsRecordId,
          recoveryEnvironmentPublicKey: SECRETS.recoveryPublicKey,
          readyAt: at(2),
          createdAt: at(1),
          updatedAt: at(2),
        },
        {
          userId: "user_2",
          environmentId: "env-other",
          hostname: "other.doedesk.link",
          tunnelName: "t3coderelay-managedendpoint-dev-other",
          createdAt: at(1),
          updatedAt: at(1),
        },
      ]);
      await db.insert(relayEnvironmentCredentials).values({
        credentialId: "credential-1",
        environmentId: "env-office",
        environmentPublicKey: SECRETS.environmentPublicKey,
        credentialHash: SECRETS.credentialHash,
        createdAt: at(1),
        updatedAt: at(1),
      });
      await db
        .insert(relayManagedTunnelLimits)
        .values({ userId: "user_1", maxTunnels: 5, createdAt: at(1), updatedAt: at(1) });
      await db.insert(relayMobileDevices).values([
        {
          userId: "user_1",
          deviceId: "device-phone",
          label: "Fawaz's iPhone",
          platform: "ios",
          iosMajorVersion: 26,
          appVersion: "2026.12.1",
          pushToken: SECRETS.pushToken,
          pushToStartToken: SECRETS.pushToStartToken,
          preferencesJson: preferences,
          createdAt: at(4),
          updatedAt: at(5),
        },
        {
          userId: "user_1",
          deviceId: "device-tablet",
          label: "Tablet",
          platform: "android",
          androidApiLevel: 35,
          preferencesJson: { ...preferences, notificationsEnabled: false },
          createdAt: at(6),
          updatedAt: at(6),
        },
        {
          userId: "user_2",
          deviceId: "device-other",
          label: "Someone else's phone",
          platform: "ios",
          preferencesJson: preferences,
          createdAt: at(1),
          updatedAt: at(1),
        },
      ]);
      await db.insert(relayLiveActivities).values({
        userId: "user_1",
        deviceId: "device-phone",
        activityPushToken: SECRETS.activityPushToken,
        createdAt: at(4),
        updatedAt: at(4),
      });
    });

    // PGlite returns promises where the production Drizzle driver returns Effects.
    const effectDb = {
      select: (fields: Record<string, PgColumn | SQL>) => ({
        from: (table: PgTable) => ({
          where: (condition: SQL | undefined) => ({
            orderBy: (...order: ReadonlyArray<SQL>) =>
              Effect.promise(() =>
                db
                  .select(fields)
                  .from(table)
                  .where(condition)
                  .orderBy(...order),
              ),
          }),
        }),
      }),
    } as unknown as RelayDb.RelayDb["Service"];
    return yield* Effect.service(AccountExport.AccountExport).pipe(
      Effect.provide(
        AccountExport.layer.pipe(Layer.provide(Layer.succeed(RelayDb.RelayDb, effectDb))),
      ),
    );
  }),
).pipe(Layer.provide(NodeServices.layer));

describe("account export request", () => {
  it.effect("answers only a caller that holds the admin secret", () => {
    const asked: Array<string> = [];
    return Effect.gen(function* () {
      const status = (
        request: HttpServerRequest.HttpServerRequest,
        settings?: RelayConfiguration.RelayConfiguration["Service"],
      ) => respond(request, settings).pipe(Effect.map((response) => response.status));
      const path = "/internal/accounts/user_1/export";
      expect(yield* status(exportRequest(path, { secret: null }))).toBe(401);
      expect(yield* status(exportRequest(path, { secret: "another-secret" }))).toBe(401);
      expect(yield* status(exportRequest("/internal/accounts/a%2Fb/export"))).toBe(400);
      expect(yield* status(exportRequest("/internal/accounts/%E0%A4%A/export"))).toBe(400);
      // Without a configured secret the route is off, whatever the caller sends.
      expect(
        yield* status(exportRequest(path), {
          ...config,
          adminSecret: undefined,
        } as unknown as RelayConfiguration.RelayConfiguration["Service"]),
      ).toBe(404);
      expect(asked).toEqual([]);
      expect(yield* status(exportRequest(path))).toBe(200);
      expect(asked).toEqual(["user_1"]);
    }).pipe(
      Effect.provide(
        Layer.mock(AccountExport.AccountExport, {
          exportAccount: ({ userId }) =>
            Effect.sync(() => {
              asked.push(userId);
              return {
                accountId: userId,
                exportedAt: at(0),
                computers: [],
                tunnels: [],
                tunnelLimit: null,
                devices: [],
                pushDeviceCount: 0,
              };
            }),
        }),
      ),
    );
  });

  it.effect("answers 500 without a body when the records cannot be read", () =>
    Effect.gen(function* () {
      const response = yield* respond(exportRequest("/internal/accounts/user_1/export"));
      expect(response.status).toBe(500);
      expect(response.body._tag).toBe("Empty");
    }).pipe(
      Effect.provide(
        Layer.mock(AccountExport.AccountExport, {
          exportAccount: ({ userId }) =>
            Effect.fail(
              new AccountExport.AccountExportFailed({ userId, cause: new Error("database down") }),
            ),
        }),
      ),
    ),
  );

  it.effect("cuts an answer DoeDesk Cloud would refuse down to counts", () =>
    Effect.gen(function* () {
      const response = yield* respond(exportRequest("/internal/accounts/user_1/export"));
      const text = bodyText(response);
      expect(new TextEncoder().encode(text).length).toBeLessThan(1024 * 1024);
      expect(JSON.parse(text)).toEqual({
        accountId: "user_1",
        exportedAt: at(0),
        truncated: true,
        computerCount: 0,
        tunnelCount: 0,
        tunnelLimit: null,
        deviceCount: 1,
        pushDeviceCount: 1,
      });
    }).pipe(
      Effect.provide(
        Layer.mock(AccountExport.AccountExport, {
          exportAccount: ({ userId }) =>
            Effect.succeed({
              accountId: userId,
              exportedAt: at(0),
              computers: [],
              tunnels: [],
              tunnelLimit: null,
              devices: [
                {
                  deviceId: "device-phone",
                  // Arabic letters are two bytes each: the limit is counted in bytes.
                  label: "ج".repeat(600_000),
                  platform: "ios",
                  appVersion: null,
                  notificationsEnabled: true,
                  liveActivitiesEnabled: true,
                  receivesPush: true,
                  registeredAt: at(0),
                  updatedAt: at(0),
                },
              ],
              pushDeviceCount: 1,
            }),
        }),
      ),
    ),
  );
});

describe("AccountExport", () => {
  it.layer(layerExportDatabase)((it) => {
    it.effect("answers an account the relay never knew with empty lists", () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(at(30)));
        const response = yield* respond(exportRequest("/internal/accounts/user_unknown/export"));
        expect(response.status).toBe(200);
        expect(response.headers["content-type"]).toBe("application/json");
        expect(response.headers["cache-control"]).toBe("no-store");
        expect(JSON.parse(bodyText(response))).toEqual({
          accountId: "user_unknown",
          exportedAt: at(30),
          computers: [],
          tunnels: [],
          tunnelLimit: null,
          devices: [],
          pushDeviceCount: 0,
        });
      }),
    );

    it.effect("lists the account's own computers, tunnels and devices", () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(at(30)));
        const response = yield* respond(exportRequest("/internal/accounts/user_1/export"));
        expect(response.status).toBe(200);
        expect(JSON.parse(bodyText(response))).toEqual({
          accountId: "user_1",
          exportedAt: at(30),
          computers: [
            {
              computerId: "env-office",
              name: "Office Mac",
              status: "linked",
              address: "https://office.doedesk.link",
              connection: "cloudflare_tunnel",
              notificationsEnabled: true,
              liveActivitiesEnabled: true,
              managedTunnelEnabled: true,
              holdsWebhooksWhileOffline: false,
              linkedAt: at(1),
              updatedAt: at(2),
              unlinkedAt: null,
            },
            {
              computerId: "env-old",
              name: "Old laptop",
              status: "unlinked",
              address: "https://old.doedesk.link",
              connection: "cloudflare_tunnel",
              notificationsEnabled: true,
              liveActivitiesEnabled: false,
              managedTunnelEnabled: false,
              holdsWebhooksWhileOffline: false,
              linkedAt: at(3),
              updatedAt: at(9),
              unlinkedAt: at(9),
            },
          ],
          tunnels: [
            {
              computerId: "env-office",
              hostname: "office.doedesk.link",
              readyAt: at(2),
              releasedAt: null,
              createdAt: at(1),
              updatedAt: at(2),
            },
          ],
          tunnelLimit: 5,
          devices: [
            {
              deviceId: "device-phone",
              label: "Fawaz's iPhone",
              platform: "ios",
              appVersion: "2026.12.1",
              notificationsEnabled: true,
              liveActivitiesEnabled: true,
              receivesPush: true,
              registeredAt: at(4),
              updatedAt: at(5),
            },
            {
              deviceId: "device-tablet",
              label: "Tablet",
              platform: "android",
              appVersion: null,
              notificationsEnabled: false,
              liveActivitiesEnabled: true,
              receivesPush: false,
              registeredAt: at(6),
              updatedAt: at(6),
            },
          ],
          pushDeviceCount: 1,
        });
      }),
    );

    it.effect("leaves out every token, key and credential the relay stores", () =>
      Effect.gen(function* () {
        const response = yield* respond(exportRequest("/internal/accounts/user_1/export"));
        const text = bodyText(response);
        for (const [name, secret] of Object.entries(SECRETS)) {
          expect(text, name).not.toContain(secret);
        }
        expect(text).not.toMatch(/token|secret|credential|publicKey|privateKey|password/i);
        // Nor anything of another account's.
        expect(text).not.toContain("other");
        expect(text).not.toContain("user_2");
      }),
    );
  });
});
