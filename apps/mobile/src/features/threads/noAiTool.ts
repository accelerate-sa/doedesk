import { isManagedDriverAllowed, type ServerConfig } from "@t3tools/contracts";

import { aiToolReadiness } from "../../lib/modelOptions";
import { claudeSetupOffered } from "../settings/claude-setup";

/**
 * What a chat offers while its computer has no AI tool that can take a message: Claude's setup
 * when this session may run it there, the AI accounts page otherwise, and nothing while the
 * computer is away or its tools are still being checked.
 */
export function noAiToolAction(input: {
  readonly config: ServerConfig | null | undefined;
  readonly connected: boolean;
  readonly canManageProviders: boolean;
}): "setUpClaude" | "openAccounts" | null {
  const { config } = input;
  if (!input.connected || !config || aiToolReadiness(config) !== "missing") return null;
  const claude = config.providers.some(
    (provider) =>
      provider.enabled &&
      claudeSetupOffered(provider) &&
      isManagedDriverAllowed(config.managedPolicy, provider.driver),
  );
  return claude && input.canManageProviders ? "setUpClaude" : "openAccounts";
}
