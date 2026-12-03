import {
  type CloudAccountClient,
  type CloudAccountSession,
  cloudSessionEnded,
} from "@t3tools/shared/cloudAccount";

import * as Schema from "effect/Schema";

import type { CloudAccountSource } from "./cloudAccountService.ts";

/**
 * Where a client keeps its DoeDesk Cloud session between launches: the device's secure store in
 * the phone app, the hosted origin's storage in a browser. The session is a bearer credential,
 * so it goes nowhere a page of another origin or another app can read.
 */
export interface CloudAccountSessionStorage {
  /** Null when nothing is stored. Rejects when the store could not be read. */
  readonly read: () => Promise<CloudAccountSession | null>;
  readonly write: (session: CloudAccountSession | null) => Promise<void>;
}

export type CloudAccountSessionState =
  | { readonly status: "loading" }
  | { readonly status: "signedOut" }
  | { readonly status: "signedIn"; readonly accountId: string; readonly label: string | null };

export class CloudAccountUnreachableError extends Schema.TaggedError<CloudAccountUnreachableError>()(
  "CloudAccountUnreachableError",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

/**
 * A client's own sign-in to DoeDesk Cloud, for an app with no DoeDesk server of its own to ask:
 * the hosted web app and the phone app. It is a `CloudAccountSource`, so `createCloudAccountService`
 * observes it, and `readRelayToken` is what a managed relay session reads its token with.
 */
export interface CloudAccountSessionSource extends CloudAccountSource {
  readonly getState: () => CloudAccountSessionState;
  readonly subscribe: (listener: (state: CloudAccountSessionState) => void) => () => void;
  /**
   * Reads the stored session. Call once at launch; it does not ask DoeDesk Cloud. A store that
   * could not be read shows as signed out without confirming it, so nothing saved for the account
   * is cleaned up on a guess.
   */
  readonly load: () => Promise<void>;
  /** Keeps the session a sign-in just returned. */
  readonly signIn: (session: CloudAccountSession) => Promise<void>;
  readonly signOut: () => Promise<void>;
  /**
   * A token the relay accepts for the next few minutes; null when signed out. A session DoeDesk
   * Cloud says has ended signs this client out. Rejects with `CloudAccountUnreachableError` when
   * DoeDesk Cloud did not answer, which leaves the sign-in standing.
   */
  readonly readRelayToken: () => Promise<string | null>;
}

// What `createCloudAccountService` reads as a state the source vouches for.
const CONFIRMED_CLIENT = { id: "doedesk-cloud" } as const;

export function createCloudAccountSessionSource(options: {
  readonly client: Pick<CloudAccountClient, "relayToken" | "signOut">;
  readonly storage: CloudAccountSessionStorage;
}): CloudAccountSessionSource {
  let session: CloudAccountSession | null | undefined;
  // False only while the store could not be read: then nobody knows who is signed in.
  let confirmed = true;
  const accountListeners = new Set<Parameters<CloudAccountSource["addListener"]>[0]>();
  const stateListeners = new Set<(state: CloudAccountSessionState) => void>();

  const getState = (): CloudAccountSessionState =>
    session === undefined
      ? { status: "loading" }
      : session === null
        ? { status: "signedOut" }
        : { status: "signedIn", accountId: session.accountId, label: session.label };

  const resources = () => ({
    ...(confirmed ? { client: CONFIRMED_CLIENT } : {}),
    user: session ? { id: session.accountId } : null,
  });

  const apply = (next: CloudAccountSession | null, known = true) => {
    confirmed = known;
    session = next;
    const state = getState();
    for (const listener of stateListeners) listener(state);
    for (const listener of accountListeners) listener(resources());
  };

  const forget = async (ended: CloudAccountSession) => {
    // A newer sign-in is not undone by an answer about the one before it.
    if (session?.token !== ended.token) return;
    apply(null);
    await options.storage.write(null);
  };

  return {
    getState,
    subscribe: (listener) => {
      stateListeners.add(listener);
      return () => void stateListeners.delete(listener);
    },
    addListener: (listener) => {
      accountListeners.add(listener);
      if (session !== undefined) listener(resources());
      return () => void accountListeners.delete(listener);
    },
    load: async () => {
      const stored = await options.storage.read().then(
        (value) => ({ readable: true, value }),
        () => ({ readable: false, value: null }),
      );
      // A sign-in finished while the store was being read stands.
      if (session === undefined) apply(stored.value, stored.readable);
    },
    signIn: async (next) => {
      apply(next);
      await options.storage.write(next);
    },
    signOut: async () => {
      const current = session;
      if (!current) return;
      await forget(current);
      await options.client.signOut(current.token);
    },
    readRelayToken: async () => {
      const current = session;
      if (!current) return null;
      const answer = await options.client.relayToken(current.token);
      if (answer.ok) return answer.value.token;
      if (cloudSessionEnded(answer)) {
        await forget(current);
        return null;
      }
      throw new CloudAccountUnreachableError({ detail: answer.message });
    },
  };
}
