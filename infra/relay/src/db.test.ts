import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { databaseOriginFromUrl, DatabaseUrlInvalidError } from "./db.ts";

const isDatabaseUrlInvalid = Schema.is(DatabaseUrlInvalidError);

describe("databaseOriginFromUrl", () => {
  it("reads the origin Hyperdrive connects to", () => {
    const origin = databaseOriginFromUrl(
      "postgresql://relay%40app:p%40ss%2Fword@db.example.sa:6432/relay_prod?sslmode=require",
    );
    expect({ ...origin, password: Redacted.value(origin.password) }).toEqual({
      scheme: "postgresql",
      host: "db.example.sa",
      port: 6432,
      database: "relay_prod",
      user: "relay@app",
      password: "p@ss/word",
    });
    expect(databaseOriginFromUrl("postgres://u:p@db.example.sa/relay").port).toBe(5432);
  });

  it("refuses an address that is not a Postgres database", () => {
    const reasonOf = (value: string) => {
      try {
        databaseOriginFromUrl(value);
        return "accepted";
      } catch (cause) {
        return isDatabaseUrlInvalid(cause) ? cause.reason : "unexpected";
      }
    };
    expect(reasonOf("not a url")).toBe("not-a-url");
    expect(reasonOf("mysql://u:p@db.example.sa/relay")).toBe("not-postgres");
    expect(reasonOf("postgres://u:p@db.example.sa/")).toBe("missing-database");
  });

  it("never puts the password in its error", () => {
    try {
      databaseOriginFromUrl("mysql://u:hunter2@db.example.sa/relay");
    } catch (cause) {
      expect(String((cause as Error).message)).not.toContain("hunter2");
    }
  });
});
