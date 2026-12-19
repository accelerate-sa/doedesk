import { readStoredCloudAccount, resolveDoeDeskCloudUrl } from "@t3tools/privacy-gateway";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  type CloudAccountClient,
  type CloudAccountSession,
  cloudSessionEnded,
  createCloudAccountClient,
} from "@t3tools/shared/cloudAccount";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";

/**
 * The DoeDesk Cloud account this computer uses for DoeDesk Connect: the one signed in in the app,
 * or, where nobody signed in there, one signed in from the command line. Never a second account.
 */

const CLOUD_ACCOUNT_SESSION_SECRET = "cloud-account-session";
// A relay token lives five minutes. One this close to its end is replaced before it is used.
const RELAY_TOKEN_REFRESH_EARLY_MS = 60_000;

const DEVICE_NAMES: Readonly<Record<string, string>> = {
  darwin: "Mac",
  win32: "Windows",
  linux: "Linux",
};

const StoredSession = Schema.Struct({
  token: Schema.String,
  accountId: Schema.String,
  label: Schema.NullOr(Schema.String),
});
const StoredSessionJson = Schema.fromJsonString(StoredSession);
const decodeStoredSession = Schema.decodeUnknownEffect(StoredSessionJson);
const encodeStoredSession = Schema.encodeEffect(StoredSessionJson);

/** A token the relay accepts for a few minutes. `identity` is the account's email or phone. */
export interface CloudAccountToken {
  readonly accessToken: string;
  readonly identity?: string;
}

export interface CloudAccountIdentity {
  readonly label: string | null;
  /** `app`: signed in to DoeDesk Cloud in the app. `cli`: signed in with `doedesk connect login`. */
  readonly source: "app" | "cli";
}

export class CloudCliCredentialRemovalError extends Schema.TaggedError<CloudCliCredentialRemovalError>()(
  "CloudCliCredentialRemovalError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not remove the stored DoeDesk Connect sign-in.";
  }
}

export class CloudCliCredentialRefreshError extends Schema.TaggedError<CloudCliCredentialRefreshError>()(
  "CloudCliCredentialRefreshError",
  {
    cause: Schema.Defect(),
    status: Schema.optional(Schema.Number),
  },
) {
  /** DoeDesk Cloud said the sign-in no longer stands. Trying again cannot help. */
  get requiresLogin(): boolean {
    return this.status === 401;
  }

  override get message(): string {
    return this.requiresLogin
      ? "This computer's DoeDesk Cloud sign-in has ended. Sign in again in the app, or run `doedesk connect login`."
      : "Could not reach DoeDesk Cloud to confirm this computer's sign-in.";
  }
}

export const isCloudCliCredentialRefreshError = Schema.is(CloudCliCredentialRefreshError);

export class CloudCliCredentialReadError extends Schema.TaggedError<CloudCliCredentialReadError>()(
  "CloudCliCredentialReadError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not read the stored DoeDesk Connect sign-in.";
  }
}

const isCloudCliCredentialReadError = Schema.is(CloudCliCredentialReadError);

export class CloudCliAuthorizationError extends Schema.TaggedError<CloudCliAuthorizationError>()(
  "CloudCliAuthorizationError",
  {
    cause: Schema.Defect(),
    /** What to tell the person, when DoeDesk Cloud or the terminal gave a reason. */
    reason: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    return this.reason ?? "Could not sign in to DoeDesk Cloud.";
  }
}

export class CloudCliAuthorizationTimeoutError extends Schema.TaggedError<CloudCliAuthorizationTimeoutError>()(
  "CloudCliAuthorizationTimeoutError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Timed out waiting for the DoeDesk Cloud sign-in to be confirmed.";
  }
}

export const CloudCliTokenManagerError = Schema.Union([
  CloudCliCredentialRemovalError,
  CloudCliCredentialRefreshError,
  CloudCliCredentialReadError,
  CloudCliAuthorizationError,
  CloudCliAuthorizationTimeoutError,
]);
export type CloudCliTokenManagerError = typeof CloudCliTokenManagerError.Type;

export class CloudCliTokenManager extends Context.Service<
  CloudCliTokenManager,
  {
    /** A token the relay accepts now. None when nobody is signed in on this computer. */
    readonly getExisting: Effect.Effect<
      Option.Option<CloudAccountToken>,
      CloudCliTokenManagerError
    >;
    readonly hasCredential: Effect.Effect<boolean, CloudCliTokenManagerError>;
    /** Who DoeDesk Connect would act as, without asking DoeDesk Cloud. */
    readonly account: Effect.Effect<Option.Option<CloudAccountIdentity>, CloudCliTokenManagerError>;
    /**
     * What this computer's own app is told: who is signed in, and a relay token when DoeDesk
     * Cloud gives one. An ended sign-in reads as signed out; an unreachable DoeDesk Cloud reads
     * as signed in with no token, so being offline never looks like signing out.
     */
    readonly access: Effect.Effect<
      {
        readonly signedIn: boolean;
        readonly accountLabel: string | null;
        readonly token: string | null;
      },
      CloudCliCredentialReadError
    >;
    /** Keeps a session made by signing in from the command line. */
    readonly store: (
      session: CloudAccountSession,
    ) => Effect.Effect<void, CloudCliTokenManagerError>;
    /** Forgets the command-line session. A sign-in made in the app is the app's to end. */
    readonly clear: Effect.Effect<void, CloudCliTokenManagerError>;
    /** The DoeDesk Cloud client a command-line sign-in is made with. */
    readonly signInClient: Effect.Effect<CloudAccountClient>;
  }
>()("t3/cloud/CliTokenManager/CloudCliTokenManager") {}

function stringToBytes(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function bytesToString(value: Uint8Array): string {
  return new TextDecoder().decode(value);
}

interface Candidate {
  readonly session: Pick<CloudAccountSession, "token" | "label">;
  readonly source: CloudAccountIdentity["source"];
}

interface CachedToken {
  readonly sessionToken: string;
  readonly token: CloudAccountToken;
  readonly expiresAtMillis: number;
}

/** @public */
export const make = Effect.fn("CloudCliTokenManager.make")(function* (options?: {
  readonly fetch?: typeof fetch;
  readonly cloudUrl?: string;
}) {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const semaphore = yield* Semaphore.make(1);
  const privacyDirectory = path.join(config.stateDir, "privacy");
  // Read as configuration, as the privacy controller reads the same variable from the environment.
  const configuredCloudUrl = yield* Config.String("DOEDESK_CLOUD_URL").pipe(
    Config.option,
    Effect.orElseSucceed(() => Option.none<string>()),
  );
  const client = createCloudAccountClient({
    client: "server",
    device: `DoeDesk on ${DEVICE_NAMES[platform] ?? "this computer"} (command line)`,
    cloudUrl: resolveDoeDeskCloudUrl(
      options?.cloudUrl ?? Option.getOrUndefined(configuredCloudUrl),
    ),
    ...(options?.fetch === undefined ? {} : { fetch: options.fetch }),
  });
  let cached: CachedToken | null = null;

  const readCliSession = Effect.fn("cloud.account.read_cli_session")(function* () {
    const encoded = yield* secrets.get(CLOUD_ACCOUNT_SESSION_SECRET);
    if (Option.isNone(encoded)) return Option.none<CloudAccountSession>();
    return Option.some(yield* decodeStoredSession(bytesToString(encoded.value)));
  });

  // The app's sign-in leads: it is the account the person sees in Settings.
  const candidates = Effect.fn("cloud.account.candidates")(
    function* () {
      const app = yield* Effect.sync(() => readStoredCloudAccount(privacyDirectory));
      const cli = yield* readCliSession();
      return [
        ...(app === null ? [] : [{ session: app, source: "app" } satisfies Candidate]),
        ...(Option.isSome(cli) ? [{ session: cli.value, source: "cli" } satisfies Candidate] : []),
      ];
    },
    Effect.mapError((cause) => new CloudCliCredentialReadError({ cause })),
  );

  const mint = Effect.fn("cloud.account.mint_relay_token")(function* (
    available: ReadonlyArray<Candidate>,
  ) {
    if (available.length === 0) {
      cached = null;
      return Option.none<CloudAccountToken>();
    }
    const now = yield* Clock.currentTimeMillis;
    const fresh = cached;
    if (
      fresh !== null &&
      fresh.expiresAtMillis - RELAY_TOKEN_REFRESH_EARLY_MS > now &&
      available.some((candidate) => candidate.session.token === fresh.sessionToken)
    ) {
      return Option.some(fresh.token);
    }
    let ended = false;
    for (const candidate of available) {
      const answer = yield* Effect.promise(() => client.relayToken(candidate.session.token));
      if (answer.ok) {
        const token: CloudAccountToken = {
          accessToken: answer.value.token,
          ...(candidate.session.label === null ? {} : { identity: candidate.session.label }),
        };
        cached = {
          sessionToken: candidate.session.token,
          token,
          expiresAtMillis: answer.value.expiresAtMillis,
        };
        return Option.some(token);
      }
      // An ended sign-in may have a standing one behind it; anything else is not about the session.
      if (!cloudSessionEnded(answer)) {
        return yield* new CloudCliCredentialRefreshError({
          cause: answer.message,
          ...(answer.status === null ? {} : { status: answer.status }),
        });
      }
      ended = true;
    }
    cached = null;
    return ended
      ? yield* new CloudCliCredentialRefreshError({ cause: "session ended", status: 401 })
      : Option.none<CloudAccountToken>();
  });

  // A mint that began before sign-out must finish before the credential and its cache are cleared.
  const serialized = semaphore.withPermits(1);
  const getExisting = serialized(candidates().pipe(Effect.flatMap(mint)));

  const access = Effect.gen(function* () {
    const available = yield* candidates();
    const account = Option.fromNullishOr(available[0]);
    if (Option.isNone(account)) return { signedIn: false, accountLabel: null, token: null };
    const accountLabel = account.value.session.label;
    return yield* mint(available).pipe(
      Effect.map((token) => ({
        signedIn: Option.isSome(token),
        accountLabel,
        token: Option.isSome(token) ? token.value.accessToken : null,
      })),
      Effect.catchTags({
        CloudCliCredentialRefreshError: (error) =>
          Effect.succeed({ signedIn: !error.requiresLogin, accountLabel, token: null }),
      }),
    );
  }).pipe(
    Effect.mapError((cause) =>
      isCloudCliCredentialReadError(cause) ? cause : new CloudCliCredentialReadError({ cause }),
    ),
    serialized,
    Effect.withSpan("cloud.account.access"),
  );

  return CloudCliTokenManager.of({
    signInClient: Effect.succeed(client),
    access,
    getExisting,
    hasCredential: candidates().pipe(
      Effect.map((available) => available.length > 0),
      serialized,
    ),
    account: candidates().pipe(
      serialized,
      Effect.map((available) =>
        Option.map(Option.fromNullishOr(available[0]), (candidate) => ({
          label: candidate.session.label,
          source: candidate.source,
        })),
      ),
    ),
    store: Effect.fn("cloud.account.store")(function* (session: CloudAccountSession) {
      yield* encodeStoredSession(session).pipe(
        Effect.flatMap((encoded) =>
          secrets.set(CLOUD_ACCOUNT_SESSION_SECRET, stringToBytes(encoded)),
        ),
        Effect.mapError((cause) => new CloudCliAuthorizationError({ cause })),
      );
      cached = null;
    }, serialized),
    clear: serialized(
      Effect.gen(function* () {
        const session = yield* readCliSession().pipe(
          Effect.orElseSucceed(() => Option.none<CloudAccountSession>()),
        );
        cached = null;
        yield* secrets
          .remove(CLOUD_ACCOUNT_SESSION_SECRET)
          .pipe(Effect.mapError((cause) => new CloudCliCredentialRemovalError({ cause })));
        // Best effort: the session is forgotten here whether or not DoeDesk Cloud hears of it.
        if (Option.isSome(session)) {
          yield* Effect.promise(() => client.signOut(session.value.token));
        }
      }),
    ),
  });
});

export const layer = Layer.effect(CloudCliTokenManager, make());
