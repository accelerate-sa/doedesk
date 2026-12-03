import {
  type CloudAccountSessionSource,
  createCloudAccountService,
  ManagedRelay,
  setManagedRelaySession,
} from "@t3tools/client-runtime/relay";
import {
  reportAtomCommandResult,
  runAtomCommand,
  settleAsyncResult,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import * as Effect from "effect/Effect";

import { runtime } from "../../lib/runtime";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  getComposerCloudAccountId,
  restoreCloudComposerDrafts,
} from "../../state/use-composer-drafts";
import {
  releaseAgentAwarenessRelayTokenProvider,
  setAgentAwarenessRelayTokenProvider,
  unregisterAgentAwarenessDeviceForCurrentUser,
} from "../agent-awareness/remoteRegistration";
import { removeCloudEnvironments } from "./cloud-drafts";
import { cloudAccountSource, startCloudAccount } from "./cloudAccount";
import { clearConnectOnboardingRequest, requestConnectOnboarding } from "./connectOnboarding";
import { resolveCloudPublicConfig } from "./publicConfig";

export function deactivateCloudRelayAccount(): void {
  setAgentAwarenessRelayTokenProvider(null);
  setManagedRelaySession(appAtomRegistry, null);
}

export function activateCloudRelayAccount(
  accountId: string,
  tokenProvider: () => Promise<string | null>,
): void {
  setAgentAwarenessRelayTokenProvider(tokenProvider, accountId);
  setManagedRelaySession(appAtomRegistry, {
    accountId,
    readAccountToken: tokenProvider,
  });
}

const cleanUpCloudAccount = async (
  source: CloudAccountSessionSource,
  accountId: string | null,
  wasActive: boolean,
) => {
  const removal = await runAtomCommand(appAtomRegistry, removeCloudEnvironments, accountId, {
    reportFailure: false,
    reportDefect: false,
  });
  if (removal._tag !== "Success") throw squashAtomCommandFailure(removal);
  const results = await Promise.all([
    settleAsyncResult(() =>
      runtime.runPromiseExit(
        ManagedRelay.ManagedRelayClient.pipe(Effect.flatMap((client) => client.resetTokenCache)),
      ),
    ),
    ...(wasActive
      ? [
          settleAsyncResult(() =>
            runtime.runPromiseExit(
              unregisterAgentAwarenessDeviceForCurrentUser(source.readRelayToken),
            ),
          ),
        ]
      : []),
  ]);
  for (const result of results) {
    reportAtomCommandResult(result, { label: "cloud account cleanup" });
  }
};

export const cloudAccountService = createCloudAccountService<CloudAccountSessionSource>({
  deactivate: deactivateCloudRelayAccount,
  // Detaching is not a sign-out: the user is usually still signed in, so keep
  // lock-screen activities and the persisted registration for the next attach.
  detach: () => {
    releaseAgentAwarenessRelayTokenProvider();
    setManagedRelaySession(appAtomRegistry, null);
  },
  // A not-yet-presented onboarding request belongs to the account that left.
  onSignOutTransition: clearConnectOnboardingRequest,
  cleanUp: ({ source, accountId, wasActive }) => cleanUpCloudAccount(source, accountId, wasActive),
  prepare: async ({ source, accountId, isCurrent }) => {
    const storedAccount = await getComposerCloudAccountId();
    if (storedAccount !== null && storedAccount !== accountId) {
      await cleanUpCloudAccount(source, storedAccount, false);
    }
    if (!isCurrent()) return;
    await restoreCloudComposerDrafts(accountId);
  },
  activate: ({ source, accountId, isAccountTransition }) => {
    activateCloudRelayAccount(accountId, source.readRelayToken);
    // Issued after cleanup so the sheet never lists the previous account's environments.
    if (isAccountTransition) requestConnectOnboarding(accountId);
  },
});

let started = false;

/**
 * Follows the signed-in DoeDesk Cloud account for the life of the app. A build with no relay to
 * reach has no DoeDesk Connect, so it only drops what a build that had one left registered.
 */
export function startCloudAccountService(): void {
  if (started) return;
  started = true;
  if (resolveCloudPublicConfig().relay.url === null) {
    deactivateCloudRelayAccount();
    return;
  }
  cloudAccountService.attach(cloudAccountSource);
  startCloudAccount();
}

const SIGN_OUT_UNREGISTER_TIMEOUT = "8 seconds";

/**
 * Signs this phone out of DoeDesk Cloud. The relay is told to forget this device first, while
 * the sign-in still stands: once it has ended nothing can ask, and pushes would keep arriving.
 */
export async function signOutOfCloudAccount(): Promise<void> {
  const unregistered = await settleAsyncResult(() =>
    runtime.runPromiseExit(
      unregisterAgentAwarenessDeviceForCurrentUser(cloudAccountSource.readRelayToken).pipe(
        Effect.timeoutOption(SIGN_OUT_UNREGISTER_TIMEOUT),
      ),
    ),
  );
  reportAtomCommandResult(unregistered, { label: "cloud account sign-out" });
  await cloudAccountSource.signOut();
}
