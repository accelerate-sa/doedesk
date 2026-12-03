import { asc, eq, sql } from "drizzle-orm";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as RelayDb from "../db.ts";
import {
  relayEnvironmentLinks,
  relayManagedEndpointAllocations,
  relayManagedTunnelLimits,
  relayMobileDevices,
} from "../persistence/schema.ts";
import { authorizeAccountAdminRequest } from "./adminRequest.ts";

export class AccountExportFailed extends Schema.TaggedError<AccountExportFailed>()(
  "AccountExportFailed",
  {
    userId: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to read relay data for ${this.userId}.`;
  }
}

/**
 * What the relay holds about one account, for the person's copy of their data. It names their
 * computers and devices and says when each was linked. It carries no token, key or credential:
 * the queries below never read those columns.
 */
export interface AccountExportRecords {
  readonly accountId: string;
  readonly exportedAt: string;
  readonly computers: ReadonlyArray<{
    readonly computerId: string;
    readonly name: string;
    readonly status: "linked" | "unlinked";
    readonly address: string;
    readonly connection: string;
    readonly notificationsEnabled: boolean;
    readonly liveActivitiesEnabled: boolean;
    readonly managedTunnelEnabled: boolean;
    readonly holdsWebhooksWhileOffline: boolean;
    readonly linkedAt: string;
    readonly updatedAt: string;
    readonly unlinkedAt: string | null;
  }>;
  readonly tunnels: ReadonlyArray<{
    readonly computerId: string;
    readonly hostname: string;
    readonly readyAt: string | null;
    readonly releasedAt: string | null;
    readonly createdAt: string;
    readonly updatedAt: string;
  }>;
  /** Null when the account has the default number of tunnels. */
  readonly tunnelLimit: number | null;
  readonly devices: ReadonlyArray<{
    readonly deviceId: string;
    readonly label: string;
    readonly platform: "ios" | "android";
    readonly appVersion: string | null;
    readonly notificationsEnabled: boolean;
    readonly liveActivitiesEnabled: boolean;
    readonly receivesPush: boolean;
    readonly registeredAt: string;
    readonly updatedAt: string;
  }>;
  /** How many of the devices can be sent a push notification. */
  readonly pushDeviceCount: number;
}

export class AccountExport extends Context.Service<
  AccountExport,
  {
    readonly exportAccount: (input: {
      readonly userId: string;
    }) => Effect.Effect<AccountExportRecords, AccountExportFailed>;
  }
>()("t3code-relay/accounts/AccountExport") {}

const make = Effect.gen(function* () {
  const db = yield* RelayDb.RelayDb;

  const exportAccount = Effect.fn("relay.account_export.export_account")(function* (input: {
    readonly userId: string;
  }) {
    const { userId } = input;
    yield* Effect.annotateCurrentSpan({ "relay.user_id": userId });
    const [links, allocations, limits, devices] = yield* Effect.all([
      db
        .select({
          environmentId: relayEnvironmentLinks.environmentId,
          environmentLabel: relayEnvironmentLinks.environmentLabel,
          endpointHttpBaseUrl: relayEnvironmentLinks.endpointHttpBaseUrl,
          endpointProviderKind: relayEnvironmentLinks.endpointProviderKind,
          notificationsEnabled: relayEnvironmentLinks.notificationsEnabled,
          liveActivitiesEnabled: relayEnvironmentLinks.liveActivitiesEnabled,
          managedTunnelsEnabled: relayEnvironmentLinks.managedTunnelsEnabled,
          holdWebhooksWhileOffline: relayEnvironmentLinks.holdWebhooksWhileOffline,
          revokedAt: relayEnvironmentLinks.revokedAt,
          createdAt: relayEnvironmentLinks.createdAt,
          updatedAt: relayEnvironmentLinks.updatedAt,
        })
        .from(relayEnvironmentLinks)
        .where(eq(relayEnvironmentLinks.userId, userId))
        .orderBy(asc(relayEnvironmentLinks.createdAt), asc(relayEnvironmentLinks.environmentId)),
      db
        .select({
          environmentId: relayManagedEndpointAllocations.environmentId,
          hostname: relayManagedEndpointAllocations.hostname,
          readyAt: relayManagedEndpointAllocations.readyAt,
          tunnelReleasedAt: relayManagedEndpointAllocations.tunnelReleasedAt,
          createdAt: relayManagedEndpointAllocations.createdAt,
          updatedAt: relayManagedEndpointAllocations.updatedAt,
        })
        .from(relayManagedEndpointAllocations)
        .where(eq(relayManagedEndpointAllocations.userId, userId))
        .orderBy(
          asc(relayManagedEndpointAllocations.createdAt),
          asc(relayManagedEndpointAllocations.environmentId),
        ),
      db
        .select({ maxTunnels: relayManagedTunnelLimits.maxTunnels })
        .from(relayManagedTunnelLimits)
        .where(eq(relayManagedTunnelLimits.userId, userId))
        .orderBy(asc(relayManagedTunnelLimits.userId)),
      db
        .select({
          deviceId: relayMobileDevices.deviceId,
          label: relayMobileDevices.label,
          platform: relayMobileDevices.platform,
          appVersion: relayMobileDevices.appVersion,
          preferences: relayMobileDevices.preferencesJson,
          // Whether a push token is held, never the token.
          receivesPush: sql<boolean>`${relayMobileDevices.pushToken} is not null`,
          createdAt: relayMobileDevices.createdAt,
          updatedAt: relayMobileDevices.updatedAt,
        })
        .from(relayMobileDevices)
        .where(eq(relayMobileDevices.userId, userId))
        .orderBy(asc(relayMobileDevices.createdAt), asc(relayMobileDevices.deviceId)),
    ]).pipe(Effect.mapError((cause) => new AccountExportFailed({ userId, cause })));

    return {
      accountId: userId,
      exportedAt: DateTime.formatIso(yield* DateTime.now),
      computers: links.map((link) => ({
        computerId: link.environmentId,
        name: link.environmentLabel,
        status: link.revokedAt === null ? "linked" : "unlinked",
        address: link.endpointHttpBaseUrl,
        connection: link.endpointProviderKind,
        notificationsEnabled: link.notificationsEnabled,
        liveActivitiesEnabled: link.liveActivitiesEnabled,
        managedTunnelEnabled: link.managedTunnelsEnabled,
        holdsWebhooksWhileOffline: link.holdWebhooksWhileOffline,
        linkedAt: link.createdAt,
        updatedAt: link.updatedAt,
        unlinkedAt: link.revokedAt,
      })),
      tunnels: allocations.map((allocation) => ({
        computerId: allocation.environmentId,
        hostname: allocation.hostname,
        readyAt: allocation.readyAt,
        releasedAt: allocation.tunnelReleasedAt,
        createdAt: allocation.createdAt,
        updatedAt: allocation.updatedAt,
      })),
      tunnelLimit: limits[0]?.maxTunnels ?? null,
      devices: devices.map((device) => ({
        deviceId: device.deviceId,
        label: device.label,
        platform: device.platform,
        appVersion: device.appVersion,
        notificationsEnabled: device.preferences.notificationsEnabled,
        liveActivitiesEnabled: device.preferences.liveActivitiesEnabled,
        receivesPush: device.receivesPush,
        registeredAt: device.createdAt,
        updatedAt: device.updatedAt,
      })),
      pushDeviceCount: devices.filter((device) => device.receivesPush).length,
    } satisfies AccountExportRecords;
  });

  return AccountExport.of({ exportAccount });
});

export const layer = Layer.effect(AccountExport, make);

const EXPORT_PATH = /^\/internal\/accounts\/([^/]+)\/export\/?$/;

// DoeDesk Cloud leaves a longer answer out of the copy, so a longer one is cut down to counts.
const MAX_EXPORT_BYTES = 1_000_000;

const exportBody = (records: AccountExportRecords): string => {
  const full = JSON.stringify(records);
  if (new TextEncoder().encode(full).length <= MAX_EXPORT_BYTES) return full;
  return JSON.stringify({
    accountId: records.accountId,
    exportedAt: records.exportedAt,
    truncated: true,
    computerCount: records.computers.length,
    tunnelCount: records.tunnels.length,
    tunnelLimit: records.tunnelLimit,
    deviceCount: records.devices.length,
    pushDeviceCount: records.pushDeviceCount,
  });
};

/**
 * DoeDesk Cloud calls this for a person's copy of their data. An account the relay never knew
 * answers `200` with empty lists: holding nothing is an answer too.
 */
export const handleAccountExportRequest = Effect.fn("relay.account_export.admin_request")(
  function* (request: HttpServerRequest.HttpServerRequest) {
    const admitted = yield* authorizeAccountAdminRequest(request, EXPORT_PATH);
    if (admitted._tag === "Refused") return admitted.response;
    const accounts = yield* AccountExport;
    return yield* accounts.exportAccount({ userId: admitted.accountId }).pipe(
      Effect.map((records) =>
        HttpServerResponse.text(exportBody(records), {
          contentType: "application/json",
          // A person's records are for the one who asked, not a cache between them.
          headers: { "cache-control": "no-store" },
        }),
      ),
      Effect.catch((error) =>
        Effect.logError("Could not export account", { cause: error }).pipe(
          Effect.as(HttpServerResponse.empty({ status: 500 })),
        ),
      ),
    );
  },
);
