import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as RelayConfiguration from "../Config.ts";

const sha256 = (value: string) =>
  crypto.subtle
    .digest("SHA-256", new TextEncoder().encode(value))
    .then((hash) => new Uint8Array(hash));

/** Compares two secrets by their digests, so the time taken says nothing about where they differ. */
const sameSecret = async (given: string, expected: string): Promise<boolean> => {
  const [left, right] = await Promise.all([sha256(given), sha256(expected)]);
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }
  return difference === 0;
};

// DoeDesk Cloud account ids are short opaque strings; anything else is not one.
const ACCOUNT_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

const decodeAccountId = (encoded: string): string => {
  try {
    return decodeURIComponent(encoded);
  } catch {
    return "";
  }
};

export type AccountAdminRequest =
  | { readonly _tag: "Authorized"; readonly accountId: string }
  | { readonly _tag: "Refused"; readonly response: HttpServerResponse.HttpServerResponse };

const refused = (status: number): AccountAdminRequest => ({
  _tag: "Refused",
  response: HttpServerResponse.empty({ status }),
});

/**
 * Admits a request DoeDesk Cloud makes about one account on an `/internal/accounts` route. `path`
 * captures the account id. The handlers read the raw request, so a caller without the secret
 * learns nothing from a decoding error.
 */
export const authorizeAccountAdminRequest = Effect.fn("relay.account_admin.authorize")(function* (
  request: HttpServerRequest.HttpServerRequest,
  path: RegExp,
) {
  const config = yield* RelayConfiguration.RelayConfiguration;
  const adminSecret = config.adminSecret;
  // Without the secret nobody may ask, and the route does not say it exists.
  if (adminSecret === undefined) return refused(404);
  const given = /^Bearer (.+)$/i.exec(request.headers.authorization ?? "")?.[1] ?? "";
  const authorized = yield* Effect.promise(() => sameSecret(given, Redacted.value(adminSecret)));
  if (!authorized) {
    yield* Effect.annotateCurrentSpan({ "relay.account_admin.rejected": true });
    return refused(401);
  }
  const encoded = path.exec(new URL(request.url, "https://relay.invalid").pathname)?.[1];
  const accountId = decodeAccountId(encoded ?? "");
  return ACCOUNT_ID.test(accountId)
    ? ({ _tag: "Authorized", accountId } satisfies AccountAdminRequest)
    : refused(400);
});
