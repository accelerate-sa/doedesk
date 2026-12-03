// Applies the relay's migrations to the Postgres database in DATABASE_URL. Run it before a
// deploy that changes the schema: the stack reaches the database only through Hyperdrive and
// changes no table itself.
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as PgClient from "@effect/sql-pg/PgClient";
import * as PgDrizzle from "drizzle-orm/effect-postgres";
import { migrate } from "drizzle-orm/effect-postgres/migrator";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";

// The table the previous database kept its record in, so an imported database is not replayed.
const RELAY_MIGRATIONS_TABLE = "relay_migrations";

const main = Effect.gen(function* () {
  const db = yield* PgDrizzle.makeWithDefaults();
  yield* migrate(db, {
    migrationsFolder: new URL("../migrations/postgres", import.meta.url).pathname,
    migrationsTable: RELAY_MIGRATIONS_TABLE,
    migrationsSchema: "public",
  });
  yield* Console.log("Relay migrations are applied.");
}).pipe(
  Effect.provide(PgClient.layerConfig({ url: Config.Redacted("DATABASE_URL") })),
  Effect.scoped,
);

NodeRuntime.runMain(main);
