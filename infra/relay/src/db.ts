import type { PgClient } from "@effect/sql-pg/PgClient";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Drizzle from "@alchemy.run/drizzle";
import type { EffectPgDatabase } from "drizzle-orm/effect-postgres";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

export class RelayDb extends Context.Service<
  RelayDb,
  EffectPgDatabase & {
    readonly $client: PgClient;
  }
>()("t3code-relay/db/RelayDb") {}

export class RelayTransactions extends Context.Service<
  RelayTransactions,
  {
    readonly withTransaction: RelayDb["Service"]["$client"]["withTransaction"];
  }
>()("t3code-relay/db/RelayTransactions") {
  static readonly layer = Layer.effect(
    RelayTransactions,
    Effect.gen(function* () {
      const db = yield* RelayDb;
      return RelayTransactions.of({
        withTransaction: db.$client.withTransaction,
      });
    }),
  );
}

/** Generates the migrations `scripts/migrate.ts` applies; the stack itself changes no table. */
export const RelaySchema = Drizzle.Schema("RelaySchema", {
  schema: "./src/persistence/schema.ts",
  out: "./migrations/postgres",
  dialect: "postgres",
});

export class DatabaseUrlInvalidError extends Schema.TaggedError<DatabaseUrlInvalidError>()(
  "DatabaseUrlInvalidError",
  {
    reason: Schema.Literals(["not-a-url", "not-postgres", "missing-host", "missing-database"]),
  },
) {
  override get message(): string {
    return `DATABASE_URL is not a usable Postgres address (${this.reason}). Expected postgres://user:password@host:5432/database.`;
  }
}

/**
 * The origin Hyperdrive connects to, read from a `postgres://` address. Hyperdrive always
 * connects over TLS, so the address's own `sslmode` is not carried over.
 */
export const databaseOriginFromUrl = (value: string) => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new DatabaseUrlInvalidError({ reason: "not-a-url" });
  }
  const scheme = url.protocol.replace(/:$/, "");
  if (scheme !== "postgres" && scheme !== "postgresql") {
    throw new DatabaseUrlInvalidError({ reason: "not-postgres" });
  }
  if (url.hostname === "") throw new DatabaseUrlInvalidError({ reason: "missing-host" });
  const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (database === "") throw new DatabaseUrlInvalidError({ reason: "missing-database" });
  return {
    scheme,
    host: url.hostname,
    port: url.port === "" ? 5432 : Number(url.port),
    database,
    user: decodeURIComponent(url.username),
    password: Redacted.make(decodeURIComponent(url.password)),
  } as const;
};

/**
 * The relay's Postgres, reached through Hyperdrive. The database is one the operator runs;
 * each stage is given its own in `DATABASE_URL`.
 *
 * Hyperdrive encrypts the connection but accepts any certificate unless it is given the
 * authority that signed the database's: `DATABASE_CA_CERT` uploads it and turns the check on.
 */
export const RelayHyperdrive = Effect.gen(function* () {
  const databaseUrl = yield* Config.Redacted("DATABASE_URL");
  // A deploy with an unusable address stops here with the reason; there is nothing to recover.
  const origin = yield* Effect.sync(() => databaseOriginFromUrl(Redacted.value(databaseUrl)));
  const caCertificate = Option.filter(
    yield* Config.option(Config.String("DATABASE_CA_CERT")),
    (value) => value.trim().length > 0,
  );
  const mtls = Option.isSome(caCertificate)
    ? {
        caCertificateId: (yield* Cloudflare.MtlsCertificate.MtlsCertificate("RelayDatabaseCa", {
          ca: true,
          certificates: caCertificate.value,
        })).mtlsCertificateId,
        sslmode: "verify-ca" as const,
      }
    : undefined;
  return yield* Cloudflare.Hyperdrive.Connection("RelayHyperdrive", {
    origin,
    ...(mtls === undefined ? {} : { mtls }),
    caching: {
      disabled: true,
    },
    // The operator's Postgres is reached directly, so this stays under its max_connections.
    originConnectionLimit: 40,
  });
});
