import type { ProviderAuthState, ProviderInstallState, ServerProvider } from "@t3tools/contracts";
import { AsyncResult, type Atom, type AtomRegistry } from "effect/reactivity";

import { CLAUDE_DRIVER } from "./claude-accounts";

// The rules below are web's `ClaudeSetupSection.logic.ts` and `CodexSetupSection.logic.ts`, so
// the phone and the computer agree on what a Claude setup step is. Change them together.

const RUNNING_INSTALL_PHASES = new Set(["downloading", "extracting", "verifying"]);
const RUNNING_AUTH_PHASES = new Set(["starting", "waiting", "verifying"]);

/** Whether this computer's server can download Claude or sign it in itself. */
export function claudeSetupOffered(provider: Pick<ServerProvider, "driver" | "setup">) {
  return (
    provider.driver === CLAUDE_DRIVER &&
    (provider.setup?.canInstall === true || provider.setup?.canAuthenticate === true)
  );
}

/**
 * Where Claude's setup stands, as one step the card shows. A running install or sign-in
 * outranks what the provider last reported, because that report trails the work.
 */
export function claudeSetupStep(input: {
  readonly provider: Pick<ServerProvider, "installed" | "auth" | "setup"> | undefined;
  readonly installation: ProviderInstallState | null;
  readonly auth: ProviderAuthState | null;
  /** This client started a sign-in and has not yet seen the provider report it. */
  readonly awaitingSignIn: boolean;
}) {
  const { provider, installation, auth } = input;
  if (installation !== null && RUNNING_INSTALL_PHASES.has(installation.phase)) return "installing";
  const authenticated = provider?.auth.status === "authenticated";
  if (auth !== null && RUNNING_AUTH_PHASES.has(auth.phase)) return "signingIn";
  // The sign-in ended well, but the provider has not been checked again yet.
  if (input.awaitingSignIn && !authenticated && auth?.phase === "succeeded") return "signingIn";
  if (authenticated) return "ready";
  if (provider?.installed || installation?.installedVersion != null) return "signIn";
  return provider?.setup?.canInstall ? "install" : "missingProgram";
}

export type ClaudeSetupStep = ReturnType<typeof claudeSetupStep>;

/** The server names the release its next install fetches; a different one is an update. */
export function claudeUpdateVersion(installation: ProviderInstallState | null) {
  return installation?.installedVersion != null &&
    installation.version !== null &&
    installation.version !== installation.installedVersion
    ? installation.version
    : null;
}

/**
 * The page a waiting Claude sign-in opens from a phone. Claude returns the browser to the
 * computer that runs it, and the phone is never that computer, so this is always the page that
 * ends in a code to paste. `loopbackAuthorizationUrl` would load a localhost page on the phone.
 */
export function claudeSignInUrl(auth: ProviderAuthState | null) {
  return auth?.phase === "waiting" ? auth.authorizationUrl : null;
}

/**
 * The code a sign-in page shows is typed here only when the server asks for one. The field
 * name is the server's, so the answer goes back under it.
 */
export function claudeCodeField(auth: ProviderAuthState | null) {
  if (auth?.phase !== "waiting" || auth.interaction?.type !== "credentials") return null;
  return auth.interaction.fields[0]?.name ?? null;
}

/**
 * Whether an install this client started ended with Claude installed: `undefined` while it runs.
 * The subscription can still carry the previous operation's state when start returns, so only a
 * state with the same operation id settles a running install.
 */
export function settleProviderInstall(
  started: ProviderInstallState,
  current: ProviderInstallState | null,
): boolean | undefined {
  const state = RUNNING_INSTALL_PHASES.has(started.phase)
    ? current?.operationId === started.operationId
      ? current
      : null
    : started;
  if (state === null || RUNNING_INSTALL_PHASES.has(state.phase)) return undefined;
  return state.phase !== "failed" && state.phase !== "cancelled" && state.installedVersion !== null;
}

/**
 * Resolves with the first defined `settle` result for a query atom's value, or `undefined` once
 * `signal` aborts or the query fails. Subscribing keeps the atom mounted, so every exit ends it.
 */
export function waitForQuerySettled<A, E, R>(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly atom: Atom.Atom<AsyncResult.AsyncResult<A, E>>;
  readonly settle: (value: A | null) => R | undefined;
  readonly signal: AbortSignal;
}): Promise<R | undefined> {
  const { registry, atom, settle, signal } = input;
  return new Promise((resolve) => {
    let done = false;
    let unsubscribe: (() => void) | undefined;
    const finish = (result: R | undefined) => {
      if (done) return;
      done = true;
      unsubscribe?.();
      signal.removeEventListener("abort", onAbort);
      resolve(result);
    };
    const onAbort = () => finish(undefined);
    const check = (result: AsyncResult.AsyncResult<A, E>) => {
      if (AsyncResult.isFailure(result)) return finish(undefined);
      const settled = settle(AsyncResult.getOrElse(result, () => null));
      if (settled !== undefined) finish(settled);
    };
    if (signal.aborted) return finish(undefined);
    signal.addEventListener("abort", onAbort);
    unsubscribe = registry.subscribe(atom, check, { immediate: true });
    if (done) unsubscribe();
  });
}
