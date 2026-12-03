/**
 * Signs in to DoeDesk Cloud and proves that sign-in to the DoeDesk Connect relay. For clients with
 * no DoeDesk server to ask: the hosted web app, the phone app and the command line.
 */

const DOEDESK_CLOUD_URL = "https://api.doedesk.com";

/** The audience a token must carry for the DoeDesk Connect relay to accept it. */
const DOEDESK_RELAY_TOKEN_AUDIENCE = "doedesk-relay";

/** Which kind of app holds the session. DoeDesk Cloud lists it beside each sign-in. */
export type CloudAccountClientKind = "desktop" | "web" | "mobile" | "server";

export type CloudAccountSignInMethod = "phone" | "email";

/** A signed-in account. `token` is the session: it stays on the device that signed in. */
export interface CloudAccountSession {
  readonly token: string;
  readonly accountId: string;
  /** The email, or the phone number with its middle hidden. */
  readonly label: string | null;
}

export interface CloudAccountFailure {
  readonly ok: false;
  /** DoeDesk Cloud's error code, such as `terms_required`. Null when it did not answer. */
  readonly code: string | null;
  /** The HTTP status. Null when DoeDesk Cloud could not be reached. */
  readonly status: number | null;
  readonly message: string;
}

export type CloudAccountAnswer<A> = { readonly ok: true; readonly value: A } | CloudAccountFailure;

export interface CloudAccountSignInOptions {
  /** The ways this person may sign in, the first being the one to show. */
  readonly methods: ReadonlyArray<CloudAccountSignInMethod>;
  /** False when no new account can be created where this person is. */
  readonly signUpAvailable: boolean;
}

export interface CloudAccountRelayToken {
  readonly token: string;
  /** When the token stops being accepted, in milliseconds since the epoch. */
  readonly expiresAtMillis: number;
}

export interface CloudAccountClient {
  readonly signInOptions: () => Promise<CloudAccountAnswer<CloudAccountSignInOptions>>;
  readonly startPhone: (input: {
    readonly phone: string;
  }) => Promise<CloudAccountAnswer<{ readonly requestId: string; readonly resendIn: number }>>;
  readonly verifyPhone: (input: {
    readonly requestId: string;
    readonly code: string;
  }) => Promise<CloudAccountAnswer<CloudAccountSession>>;
  readonly startEmail: (input: {
    readonly email: string;
    readonly locale?: string;
  }) => Promise<CloudAccountAnswer<{ readonly requestId: string; readonly pollSecret: string }>>;
  /** Null while the emailed link has not been opened. */
  readonly pollEmail: (input: {
    readonly requestId: string;
    readonly pollSecret: string;
  }) => Promise<CloudAccountAnswer<CloudAccountSession | null>>;
  /** A token the relay accepts for the next few minutes. A `401` means the session has ended. */
  readonly relayToken: (
    sessionToken: string,
  ) => Promise<CloudAccountAnswer<CloudAccountRelayToken>>;
  /** Ends the session at DoeDesk Cloud. Best effort: the caller forgets it either way. */
  readonly signOut: (sessionToken: string) => Promise<void>;
}

export interface CloudAccountClientOptions {
  readonly client: CloudAccountClientKind;
  /** Names this device to the person signing in, such as `DoeDesk in Safari`. */
  readonly device: string;
  readonly cloudUrl?: string;
  readonly fetch?: typeof fetch;
}

const REQUEST_TIMEOUT_MS = 20_000;

type JsonRecord = Record<string, unknown>;

const asRecord = (value: unknown): JsonRecord | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : undefined;

const asText = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

const unexpected: CloudAccountFailure = {
  ok: false,
  code: null,
  status: null,
  message: "DoeDesk Cloud sent an unexpected answer.",
};

const sessionOf = (body: JsonRecord): CloudAccountAnswer<CloudAccountSession> => {
  const account = asRecord(body.account) ?? body;
  const token = asText(body.token);
  const accountId = asText(account.id);
  if (token === null || accountId === null) return unexpected;
  return {
    ok: true,
    value: { token, accountId, label: asText(account.email) ?? asText(account.phone) },
  };
};

export function createCloudAccountClient(options: CloudAccountClientOptions): CloudAccountClient {
  const cloudUrl = (options.cloudUrl ?? DOEDESK_CLOUD_URL).replace(/\/+$/, "");
  const fetchImpl = options.fetch ?? globalThis.fetch;

  const call = async (
    path: string,
    body: unknown,
    token?: string,
  ): Promise<CloudAccountAnswer<JsonRecord>> => {
    let response: Response;
    try {
      response = await fetchImpl(`${cloudUrl}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      return {
        ok: false,
        code: null,
        status: null,
        message: "DoeDesk Cloud could not be reached. Check your connection.",
      };
    }
    const parsed = asRecord(await response.json().catch(() => undefined)) ?? {};
    if (!response.ok) {
      const error = asRecord(parsed.error) ?? {};
      return {
        ok: false,
        code: asText(error.code),
        status: response.status,
        message: asText(error.message) ?? `DoeDesk Cloud answered ${response.status}.`,
      };
    }
    return { ok: true, value: parsed };
  };

  return {
    signInOptions: async () => {
      const answer = await call("/v1/auth/options", undefined);
      if (!answer.ok) return answer;
      const methods = Array.isArray(answer.value.methods)
        ? answer.value.methods.filter(
            (method): method is CloudAccountSignInMethod =>
              method === "phone" || method === "email",
          )
        : [];
      const first: CloudAccountSignInMethod =
        answer.value.default === "phone" && methods.includes("phone") ? "phone" : "email";
      return {
        ok: true,
        value: {
          methods: [first, ...methods.filter((method) => method !== first)],
          signUpAvailable: asRecord(answer.value.signUp)?.available !== false,
        },
      };
    },
    startPhone: async (input) => {
      const answer = await call("/v1/auth/phone/start", {
        phone: input.phone,
        client: options.client,
        device: options.device,
      });
      if (!answer.ok) return answer;
      const requestId = asText(answer.value.requestId);
      if (requestId === null) return unexpected;
      const resendIn = typeof answer.value.resendIn === "number" ? answer.value.resendIn : 60;
      return { ok: true, value: { requestId, resendIn } };
    },
    verifyPhone: async (input) => {
      const answer = await call("/v1/auth/phone/verify", {
        requestId: input.requestId,
        code: input.code,
      });
      return answer.ok ? sessionOf(answer.value) : answer;
    },
    startEmail: async (input) => {
      const answer = await call("/v1/auth/email/start", {
        email: input.email,
        client: options.client,
        device: options.device,
        ...(input.locale === undefined ? {} : { locale: input.locale }),
      });
      if (!answer.ok) return answer;
      const requestId = asText(answer.value.requestId);
      const pollSecret = asText(answer.value.pollSecret);
      if (requestId === null || pollSecret === null) return unexpected;
      return { ok: true, value: { requestId, pollSecret } };
    },
    pollEmail: async (input) => {
      const answer = await call("/v1/auth/email/poll", {
        requestId: input.requestId,
        pollSecret: input.pollSecret,
      });
      if (!answer.ok) return answer;
      if (answer.value.status !== "approved") return { ok: true, value: null };
      return sessionOf(answer.value);
    },
    relayToken: async (sessionToken) => {
      const answer = await call(
        "/v1/auth/token",
        { audience: DOEDESK_RELAY_TOKEN_AUDIENCE },
        sessionToken,
      );
      if (!answer.ok) return answer;
      const token = asText(answer.value.token);
      const expiresAt = answer.value.expiresAt;
      if (token === null || typeof expiresAt !== "number") return unexpected;
      return { ok: true, value: { token, expiresAtMillis: expiresAt * 1_000 } };
    },
    signOut: async (sessionToken) => {
      await call("/v1/auth/sign-out", {}, sessionToken);
    },
  };
}

/** Whether DoeDesk Cloud answered that the session no longer stands, as opposed to not answering. */
export const cloudSessionEnded = (failure: CloudAccountFailure): boolean => failure.status === 401;
