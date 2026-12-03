import type { ProviderAuthState, ProviderInstallState, ServerProvider } from "@t3tools/contracts";

const RUNNING_INSTALL_PHASES = new Set(["downloading", "extracting", "verifying"]);
const RUNNING_AUTH_PHASES = new Set(["starting", "waiting", "verifying"]);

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
 * The code a sign-in page can show is typed here only when the server asks for one. The field
 * name is the server's, so the answer goes back under it.
 */
export function claudeCodeField(auth: ProviderAuthState | null) {
  if (auth?.phase !== "waiting" || auth.interaction?.type !== "credentials") return null;
  return auth.interaction.fields[0]?.name ?? null;
}
