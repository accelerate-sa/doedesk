import { useAtomValue } from "@effect/atom-react";
import {
  type CloudAccountSessionState,
  type CloudAccountSessionStorage,
  type CloudAccountSource,
  CloudAccountUnreachableError,
  createCloudAccountSessionSource,
} from "@t3tools/client-runtime/relay";
import {
  type CloudAccountClient,
  type CloudAccountSession,
  createCloudAccountClient,
} from "@t3tools/shared/cloudAccount";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";

import { PrimaryEnvironmentHttpClient } from "../environments/primary/httpClient";
import { isHostedStaticApp } from "../hostedPairing";
import { runPrimaryHttp } from "../lib/runtime";
import { privacyAccountKeyAtom } from "../privacy/privacyClient";
import { appAtomRegistry } from "../rpc/atomRegistry";

/**
 * The DoeDesk Cloud account this app uses for DoeDesk Connect.
 *
 * A DoeDesk server signs in once, in Settings under Privacy, and its own app asks it for relay
 * tokens: there is no second sign-in. The hosted app has no server of its own, so it signs in to
 * DoeDesk Cloud itself and keeps that session in this origin's storage.
 */
export interface CloudAccount {
  readonly isLoaded: boolean;
  readonly isSignedIn: boolean;
  readonly accountId: string | null;
  /** The account's email, or its phone number with the middle hidden. */
  readonly label: string | null;
}

interface WebCloudAccountSource extends CloudAccountSource {
  readonly getState: () => CloudAccountSessionState;
  readonly subscribe: (listener: (state: CloudAccountSessionState) => void) => () => void;
  readonly start: () => void;
  readonly refresh: () => Promise<void>;
  readonly readRelayToken: () => Promise<string | null>;
  /** Null where signing out is not this app's to do: the server's sign-in is ended in Settings. */
  readonly signOut: (() => Promise<void>) | null;
  /** Null where the server signs in. */
  readonly signIn: ((session: CloudAccountSession) => Promise<void>) | null;
}

const HOSTED_SESSION_KEY = "doedesk:cloud-account:v1";

const isStoredSession = (value: unknown): value is CloudAccountSession => {
  if (typeof value !== "object" || value === null) return false;
  const { token, accountId, label } = value as Record<string, unknown>;
  return (
    typeof token === "string" &&
    typeof accountId === "string" &&
    (label === null || typeof label === "string")
  );
};

// The hosted origin serves nothing but this app, so its storage holds nothing another site reads.
const hostedSessionStorage: CloudAccountSessionStorage = {
  read: async () => {
    try {
      const parsed: unknown = JSON.parse(window.localStorage.getItem(HOSTED_SESSION_KEY) ?? "null");
      return isStoredSession(parsed) ? parsed : null;
    } catch {
      return null;
    }
  },
  write: async (session) => {
    if (session === null) window.localStorage.removeItem(HOSTED_SESSION_KEY);
    else window.localStorage.setItem(HOSTED_SESSION_KEY, JSON.stringify(session));
  },
};

let hostedClient: CloudAccountClient | null = null;

/** The DoeDesk Cloud client the hosted app signs in with. */
export function hostedCloudAccountClient(): CloudAccountClient {
  hostedClient ??= createCloudAccountClient({ client: "web", device: "DoeDesk in a browser" });
  return hostedClient;
}

function makeHostedSource(): WebCloudAccountSource {
  const source = createCloudAccountSessionSource({
    client: hostedCloudAccountClient(),
    storage: hostedSessionStorage,
  });
  return {
    addListener: source.addListener,
    getState: source.getState,
    subscribe: source.subscribe,
    start: () => void source.load(),
    refresh: async () => undefined,
    readRelayToken: source.readRelayToken,
    signOut: source.signOut,
    signIn: source.signIn,
  };
}

const tokenSubject = (token: string): string | null => {
  try {
    const payload = token.split(".")[1] ?? "";
    const padded = payload
      .replace(/-/g, "+")
      .replace(/_/g, "/")
      .padEnd(Math.ceil(payload.length / 4) * 4, "=");
    const claims: unknown = JSON.parse(atob(padded));
    const sub =
      typeof claims === "object" && claims !== null ? (claims as { sub?: unknown }).sub : null;
    return typeof sub === "string" && sub.length > 0 ? sub : null;
  } catch {
    return null;
  }
};

const readPrimaryAccess = () =>
  runPrimaryHttp(
    PrimaryEnvironmentHttpClient.pipe(
      Effect.flatMap((client) => client.connect.accountToken({ headers: {} })),
    ),
  );

const UNCONFIRMED_RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 60_000] as const;

function makePrimarySource(): WebCloudAccountSource {
  let state: CloudAccountSessionState = { status: "loading" };
  // Whether the server has answered: only then does a signed-out state count as confirmed.
  let confirmed = false;
  let started = false;
  const accountListeners = new Set<Parameters<CloudAccountSource["addListener"]>[0]>();
  const stateListeners = new Set<(state: CloudAccountSessionState) => void>();

  const resources = () => ({
    ...(confirmed ? { client: { id: "doedesk-cloud" } } : {}),
    user: state.status === "signedIn" ? { id: state.accountId } : null,
  });

  const apply = (next: CloudAccountSessionState, serverAnswered: boolean) => {
    confirmed = serverAnswered;
    state = next;
    for (const listener of stateListeners) listener(state);
    if (state.status !== "loading") for (const listener of accountListeners) listener(resources());
  };

  const read = async (): Promise<string | null> => {
    const access = await readPrimaryAccess();
    if (!access.signedIn) {
      apply({ status: "signedOut" }, true);
      return null;
    }
    const accountId = access.token === null ? null : tokenSubject(access.token);
    if (access.token === null || accountId === null) {
      throw new CloudAccountUnreachableError({
        detail: "DoeDesk Cloud could not be reached to confirm this computer's sign-in.",
      });
    }
    apply({ status: "signedIn", accountId, label: access.accountLabel }, true);
    return access.token;
  };

  // A server still starting, or not yet paired with, cannot say who is signed in. Ask again a
  // few times, then leave it to the next sign-in or Privacy change.
  let retry = 0;
  const refresh = async () => {
    try {
      await read();
      retry = 0;
    } catch {
      // A server that cannot say leaves a known sign-in standing. One never read shows as signed
      // out, unconfirmed, so nothing saved for the account is cleaned up on a guess.
      if (state.status === "loading") apply({ status: "signedOut" }, false);
      const delay = confirmed ? undefined : UNCONFIRMED_RETRY_DELAYS_MS[retry];
      if (delay !== undefined) {
        retry += 1;
        setTimeout(() => void refresh(), delay);
      }
    }
  };

  return {
    addListener: (listener) => {
      accountListeners.add(listener);
      if (state.status !== "loading") listener(resources());
      return () => void accountListeners.delete(listener);
    },
    getState: () => state,
    subscribe: (listener) => {
      stateListeners.add(listener);
      return () => void stateListeners.delete(listener);
    },
    start: () => {
      if (started) return;
      started = true;
      void refresh();
      // Signing in or out under Privacy changes who DoeDesk Connect acts as.
      appAtomRegistry.subscribe(privacyAccountKeyAtom, () => void refresh());
    },
    refresh,
    readRelayToken: read,
    signOut: null,
    signIn: null,
  };
}

let source: WebCloudAccountSource | null = null;

function cloudAccountSource(): WebCloudAccountSource {
  source ??= isHostedStaticApp() ? makeHostedSource() : makePrimarySource();
  return source;
}

const cloudAccountStateAtom = Atom.make<CloudAccountSessionState>({ status: "loading" }).pipe(
  Atom.keepAlive,
  Atom.withLabel("cloud:account"),
);

const toCloudAccount = (state: CloudAccountSessionState): CloudAccount => ({
  isLoaded: state.status !== "loading",
  isSignedIn: state.status === "signedIn",
  accountId: state.status === "signedIn" ? state.accountId : null,
  label: state.status === "signedIn" ? state.label : null,
});

let started = false;

/**
 * Begins reading who is signed in. Returns the source for the managed relay account service to
 * observe. Safe to call again.
 */
export function startCloudAccount(): CloudAccountSource {
  const active = cloudAccountSource();
  if (!started) {
    started = true;
    appAtomRegistry.set(cloudAccountStateAtom, active.getState());
    active.subscribe((state) => appAtomRegistry.set(cloudAccountStateAtom, state));
    active.start();
  }
  return active;
}

export function useCloudAccount(): CloudAccount {
  return toCloudAccount(useAtomValue(cloudAccountStateAtom));
}

/**
 * The account as the DoeDesk Connect surfaces read it. `isSignedIn` and `userId` are undefined
 * until the account has been read, so "not known yet" is never taken for "signed out".
 */
export function useCloudAuth(): {
  readonly isLoaded: boolean;
  readonly isSignedIn: boolean | undefined;
  readonly userId: string | null | undefined;
} {
  const account = useCloudAccount();
  return account.isLoaded
    ? { isLoaded: true, isSignedIn: account.isSignedIn, userId: account.accountId }
    : { isLoaded: false, isSignedIn: undefined, userId: undefined };
}

/** A token the relay accepts for the next few minutes, or null when nobody is signed in. */
export function readCloudRelayToken(): Promise<string | null> {
  return cloudAccountSource().readRelayToken();
}

/** Asks again who is signed in, after a sign-in or sign-out made elsewhere in the app. */
export function refreshCloudAccount(): Promise<void> {
  return cloudAccountSource().refresh();
}

/** Whether this app holds the sign-in itself, as the hosted app does, and so can end it. */
export function cloudAccountIsOwnSession(): boolean {
  return cloudAccountSource().signOut !== null;
}

export async function signOutOfCloudAccount(): Promise<void> {
  await cloudAccountSource().signOut?.();
}

/** Keeps the session the hosted sign-in form just made. */
export async function completeHostedCloudSignIn(session: CloudAccountSession): Promise<void> {
  await cloudAccountSource().signIn?.(session);
}

const cloudSignInOpenAtom = Atom.make(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("cloud:sign-in-open"),
);

export function openCloudSignIn(): void {
  appAtomRegistry.set(cloudSignInOpenAtom, true);
}

export function closeCloudSignIn(): void {
  appAtomRegistry.set(cloudSignInOpenAtom, false);
}

export function useCloudSignInOpen(): boolean {
  return useAtomValue(cloudSignInOpenAtom);
}
