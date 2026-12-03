import {
  createCloudAccountSessionSource,
  managedRelaySessionAtom,
} from "@t3tools/client-runtime/relay";
import type { CloudAccountSession } from "@t3tools/shared/cloudAccount";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { appAtomRegistry } from "../../state/atom-registry";
import {
  activateCloudRelayAccount,
  cloudAccountService,
  deactivateCloudRelayAccount,
} from "./cloudAccountService";
import { setAgentAwarenessRelayTokenProvider } from "../agent-awareness/remoteRegistration";
import { clearConnectOnboardingRequest, requestConnectOnboarding } from "./connectOnboarding";
import { restoreCloudComposerDrafts } from "../../state/use-composer-drafts";

vi.mock("../../lib/runtime", () => ({
  runtime: {
    runPromiseExit: vi.fn(),
  },
}));

vi.mock("../../connection/catalog", () => ({
  environmentCatalog: {
    removeRelayEnvironments: {},
  },
}));

vi.mock("./cloud-drafts", () => ({ removeCloudEnvironments: {} }));
vi.mock("./connectOnboarding", () => ({
  clearConnectOnboardingRequest: vi.fn(),
  requestConnectOnboarding: vi.fn(),
}));
vi.mock("../../state/use-composer-drafts", () => ({
  getComposerCloudAccountId: vi.fn(async () => null),
  restoreCloudComposerDrafts: vi.fn(async () => undefined),
}));

vi.mock("./publicConfig", () => ({
  resolveCloudPublicConfig: vi.fn(() => ({ relay: { url: null } })),
}));

vi.mock("./cloudAccount", () => ({
  cloudAccountSource: {},
  startCloudAccount: vi.fn(),
}));

vi.mock("../agent-awareness/remoteRegistration", () => ({
  releaseAgentAwarenessRelayTokenProvider: vi.fn(),
  setAgentAwarenessRelayTokenProvider: vi.fn(),
  unregisterAgentAwarenessDeviceForCurrentUser: vi.fn(),
}));

const session = (accountId: string): CloudAccountSession => ({
  token: `session-${accountId}`,
  accountId,
  label: `${accountId}@example.sa`,
});

/** A phone's sign-in as the app holds it: a secure store and a DoeDesk Cloud that mints tokens. */
function fakeAccount(stored: CloudAccountSession | null = null) {
  let kept = stored;
  return createCloudAccountSessionSource({
    client: {
      relayToken: async (sessionToken) => ({
        ok: true,
        value: { token: `relay-token-for-${sessionToken}`, expiresAtMillis: 300_000 },
      }),
      signOut: async () => undefined,
    },
    storage: {
      read: async () => kept,
      write: async (next) => {
        kept = next;
      },
    },
  });
}

afterEach(() => {
  deactivateCloudRelayAccount();
  vi.clearAllMocks();
});

describe("relay account isolation", () => {
  it("clears relay and agent-awareness credentials before cleanup can fail", async () => {
    const tokenProvider = async () => "account-1-token";
    activateCloudRelayAccount("account-1", tokenProvider);
    expect(appAtomRegistry.get(managedRelaySessionAtom)?.accountId).toBe("account-1");

    deactivateCloudRelayAccount();
    const cleanup = Promise.reject(new Error("Persistence removal failed.")).catch(() => undefined);

    expect(appAtomRegistry.get(managedRelaySessionAtom)).toBeNull();
    expect(vi.mocked(setAgentAwarenessRelayTokenProvider)).toHaveBeenLastCalledWith(null);
    await cleanup;
  });
});

describe("cloudAccountService", () => {
  it("activates the stored sign-in once its drafts are restored", async () => {
    const source = fakeAccount(session("account-1"));
    using _detach = { [Symbol.dispose]: cloudAccountService.attach(source) };

    await source.load();
    expect(appAtomRegistry.get(managedRelaySessionAtom)).toBeNull();

    await vi.waitFor(() =>
      expect(appAtomRegistry.get(managedRelaySessionAtom)?.accountId).toBe("account-1"),
    );
    expect(vi.mocked(restoreCloudComposerDrafts)).toHaveBeenCalledWith("account-1");
    // The account was already signed in at launch, so this is not a fresh sign-in.
    expect(vi.mocked(requestConnectOnboarding)).not.toHaveBeenCalled();
  });

  it("reads relay and push tokens from the DoeDesk Cloud sign-in", async () => {
    const source = fakeAccount(session("account-1"));
    using _detach = { [Symbol.dispose]: cloudAccountService.attach(source) };

    await source.load();
    await vi.waitFor(() =>
      expect(appAtomRegistry.get(managedRelaySessionAtom)?.accountId).toBe("account-1"),
    );

    const [pushTokenProvider, pushAccount] =
      vi.mocked(setAgentAwarenessRelayTokenProvider).mock.lastCall ?? [];
    expect(pushAccount).toBe("account-1");
    expect(await pushTokenProvider?.()).toBe("relay-token-for-session-account-1");
  });

  it("offers DoeDesk Connect setup after a sign-in made in the app", async () => {
    const source = fakeAccount(null);
    using _detach = { [Symbol.dispose]: cloudAccountService.attach(source) };

    await source.load();
    await vi.waitFor(() => expect(cloudAccountService.getState()._tag).toBe("SignedOut"));

    await source.signIn(session("account-1"));
    await vi.waitFor(() =>
      expect(appAtomRegistry.get(managedRelaySessionAtom)?.accountId).toBe("account-1"),
    );
    expect(vi.mocked(requestConnectOnboarding)).toHaveBeenCalledExactlyOnceWith("account-1");
  });

  it("drops the relay session the moment the account signs out", async () => {
    const source = fakeAccount(session("account-1"));
    using _detach = { [Symbol.dispose]: cloudAccountService.attach(source) };

    await source.load();
    await vi.waitFor(() =>
      expect(appAtomRegistry.get(managedRelaySessionAtom)?.accountId).toBe("account-1"),
    );

    await source.signOut();
    expect(appAtomRegistry.get(managedRelaySessionAtom)).toBeNull();
    expect(vi.mocked(setAgentAwarenessRelayTokenProvider)).toHaveBeenLastCalledWith(null);
    expect(vi.mocked(clearConnectOnboardingRequest)).toHaveBeenCalled();
  });

  it("retries an activation whose draft restore failed on the next emission", async () => {
    const source = fakeAccount(null);
    using _detach = { [Symbol.dispose]: cloudAccountService.attach(source) };
    vi.mocked(restoreCloudComposerDrafts).mockRejectedValueOnce(new Error("Storage busy."));

    await source.load();
    await source.signIn(session("account-1"));
    await vi.waitFor(() => expect(cloudAccountService.getState()._tag).toBe("Failed"));
    expect(appAtomRegistry.get(managedRelaySessionAtom)).toBeNull();

    await source.signIn(session("account-1"));
    await vi.waitFor(() =>
      expect(appAtomRegistry.get(managedRelaySessionAtom)?.accountId).toBe("account-1"),
    );
  });
});
