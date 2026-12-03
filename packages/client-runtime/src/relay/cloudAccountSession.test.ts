import type { CloudAccountSession } from "@t3tools/shared/cloudAccount";
import { describe, expect, it } from "vite-plus/test";

import {
  CloudAccountUnreachableError,
  createCloudAccountSessionSource,
} from "./cloudAccountSession.ts";

const SESSION: CloudAccountSession = { token: "session-1", accountId: "acct-1", label: "a@b.sa" };

const harness = (
  initial: CloudAccountSession | null = null,
  options: { readonly unreadable?: boolean } = {},
) => {
  let stored = initial;
  const cloud = {
    answer: { ok: true as const, value: { token: "relay-1", expiresAtMillis: 300_000 } } as
      | { readonly ok: true; readonly value: { token: string; expiresAtMillis: number } }
      | { readonly ok: false; code: string | null; status: number | null; message: string },
    signedOut: [] as Array<string>,
  };
  const source = createCloudAccountSessionSource({
    client: {
      relayToken: async () => cloud.answer,
      signOut: async (token) => void cloud.signedOut.push(token),
    },
    storage: {
      read: async () => {
        if (options.unreadable) throw new Error("The store is locked.");
        return stored;
      },
      write: async (next) => {
        stored = next;
      },
    },
  });
  const accounts: Array<string | null> = [];
  source.addListener((resources) => accounts.push(resources.user?.id ?? null));
  return { source, cloud, accounts, stored: () => stored };
};

describe("createCloudAccountSessionSource", () => {
  it("says nothing about the account until the stored session has been read", async () => {
    const { source, accounts } = harness(SESSION);
    expect(source.getState()).toEqual({ status: "loading" });
    expect(accounts).toEqual([]);
    await source.load();
    expect(source.getState()).toEqual({ status: "signedIn", accountId: "acct-1", label: "a@b.sa" });
    expect(accounts).toEqual(["acct-1"]);
  });

  it("confirms a signed-out launch, so data left by an earlier account is cleaned up", async () => {
    const { source, accounts } = harness(null);
    await source.load();
    const emitted: Array<unknown> = [];
    source.addListener((resources) => emitted.push(resources));
    expect(accounts).toEqual([null]);
    expect(emitted).toEqual([{ client: { id: "doedesk-cloud" }, user: null }]);
  });

  it("does not confirm a sign-out it could not read, so nothing saved is cleaned up", async () => {
    const { source, stored } = harness(SESSION, { unreadable: true });
    await source.load();
    const emitted: Array<unknown> = [];
    source.addListener((resources) => emitted.push(resources));
    expect(source.getState()).toEqual({ status: "signedOut" });
    expect(emitted).toEqual([{ user: null }]);
    expect(stored()).toEqual(SESSION);

    await source.signIn(SESSION);
    expect(emitted.at(-1)).toEqual({ client: { id: "doedesk-cloud" }, user: { id: "acct-1" } });
  });

  it("keeps a new sign-in and mints relay tokens with it", async () => {
    const { source, stored } = harness(null);
    await source.load();
    await source.signIn(SESSION);
    expect(stored()).toEqual(SESSION);
    expect(await source.readRelayToken()).toBe("relay-1");
  });

  it("signs out when DoeDesk Cloud says the session has ended", async () => {
    const { source, cloud, accounts, stored } = harness(SESSION);
    await source.load();
    cloud.answer = { ok: false, code: "unauthenticated", status: 401, message: "Sign in again." };
    expect(await source.readRelayToken()).toBeNull();
    expect(source.getState()).toEqual({ status: "signedOut" });
    expect(stored()).toBeNull();
    expect(accounts).toEqual(["acct-1", null]);
  });

  it("stays signed in while DoeDesk Cloud cannot be reached", async () => {
    const { source, cloud, stored } = harness(SESSION);
    await source.load();
    cloud.answer = { ok: false, code: null, status: null, message: "offline" };
    await expect(source.readRelayToken()).rejects.toBeInstanceOf(CloudAccountUnreachableError);
    expect(source.getState().status).toBe("signedIn");
    expect(stored()).toEqual(SESSION);
  });

  it("forgets the session here before telling DoeDesk Cloud", async () => {
    const { source, cloud, stored } = harness(SESSION);
    await source.load();
    await source.signOut();
    expect(stored()).toBeNull();
    expect(source.getState()).toEqual({ status: "signedOut" });
    expect(cloud.signedOut).toEqual(["session-1"]);
    expect(await source.readRelayToken()).toBeNull();
  });
});
