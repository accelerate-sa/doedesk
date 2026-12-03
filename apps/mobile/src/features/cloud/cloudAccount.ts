import { useAtomValue } from "@effect/atom-react";
import {
  type CloudAccountSessionState,
  type CloudAccountSessionStorage,
  createCloudAccountSessionSource,
} from "@t3tools/client-runtime/relay";
import { type CloudAccountSession, createCloudAccountClient } from "@t3tools/shared/cloudAccount";
import { Atom } from "effect/reactivity";
import * as Device from "expo-device";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

import { appAtomRegistry } from "../../state/atom-registry";

/**
 * The DoeDesk Cloud account this phone uses for DoeDesk Connect. The phone has no DoeDesk server
 * of its own to ask, so it signs in to DoeDesk Cloud itself and keeps that session in the
 * device's secure store.
 */

const SESSION_KEY = "doedesk.cloud.account-session.v1";

// Readable after the first unlock, so a launch in the background still finds the sign-in.
const SESSION_STORE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
};

const isStoredSession = (value: unknown): value is CloudAccountSession => {
  if (typeof value !== "object" || value === null) return false;
  const { token, accountId, label } = value as Record<string, unknown>;
  return (
    typeof token === "string" &&
    typeof accountId === "string" &&
    (label === null || typeof label === "string")
  );
};

// A read that throws rejects: a keychain that cannot be read is not a sign-out.
const sessionStorage: CloudAccountSessionStorage = {
  read: async () => {
    const stored = await SecureStore.getItemAsync(SESSION_KEY, SESSION_STORE_OPTIONS);
    if (stored === null) return null;
    try {
      const parsed: unknown = JSON.parse(stored);
      return isStoredSession(parsed) ? parsed : null;
    } catch {
      return null;
    }
  },
  write: async (session) => {
    if (session === null) await SecureStore.deleteItemAsync(SESSION_KEY, SESSION_STORE_OPTIONS);
    else {
      await SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(session), SESSION_STORE_OPTIONS);
    }
  },
};

// DoeDesk Cloud shows this beside the sign-in, so the person can tell their devices apart.
const deviceName = (): string => {
  const model = Device.modelName?.trim();
  // oxlint-disable-next-line t3code/no-untranslated-copy -- a device label stored by DoeDesk Cloud, not shown in this app
  return `DoeDesk on ${model || (Platform.OS === "ios" ? "iPhone" : "Android")}`;
};

/** The DoeDesk Cloud client this phone signs in with. */
export const cloudAccountClient = createCloudAccountClient({
  client: "mobile",
  device: deviceName(),
});

export const cloudAccountSource = createCloudAccountSessionSource({
  client: cloudAccountClient,
  storage: sessionStorage,
});

const cloudAccountStateAtom = Atom.make<CloudAccountSessionState>(
  cloudAccountSource.getState(),
).pipe(Atom.keepAlive, Atom.withLabel("mobile:cloud:account"));

let started = false;

/** Begins reading who is signed in, for the life of the app. Safe to call again. */
export function startCloudAccount(): void {
  if (started) return;
  started = true;
  cloudAccountSource.subscribe((state) => appAtomRegistry.set(cloudAccountStateAtom, state));
  void cloudAccountSource.load();
}

/**
 * The account as the DoeDesk Connect screens read it. `isSignedIn` and `userId` are undefined
 * until the stored sign-in has been read, so "not known yet" is never taken for "signed out".
 */
export function useCloudAuth(): {
  readonly isLoaded: boolean;
  readonly isSignedIn: boolean | undefined;
  readonly userId: string | null | undefined;
  /** The account's email, or its phone number with the middle hidden. */
  readonly label: string | null;
} {
  const state = useAtomValue(cloudAccountStateAtom);
  if (state.status === "loading") {
    return { isLoaded: false, isSignedIn: undefined, userId: undefined, label: null };
  }
  return state.status === "signedIn"
    ? { isLoaded: true, isSignedIn: true, userId: state.accountId, label: state.label }
    : { isLoaded: true, isSignedIn: false, userId: null, label: null };
}

/** A token the relay accepts for the next few minutes, or null when nobody is signed in. */
export function readCloudRelayToken(): Promise<string | null> {
  return cloudAccountSource.readRelayToken();
}
