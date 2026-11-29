import { ProviderDriverKind } from "./providerInstance.ts";

/**
 * The AI tools DoeDesk offers. T3 Code's other drivers stay in the code, so that taking a new
 * T3 Code version does not conflict, but nothing lists, sets up, installs, signs in to, imports
 * from or recommends a driver that is not named here. A driver T3 Code adds is hidden until it
 * is added to this list.
 */
export const OFFERED_PROVIDER_DRIVERS: ReadonlyArray<ProviderDriverKind> = [
  "claudeAgent",
  "codex",
  "antigravity",
  "opencode",
].map((driver) => ProviderDriverKind.make(driver));

const OFFERED: ReadonlySet<string> = new Set(OFFERED_PROVIDER_DRIVERS);

export const isOfferedProviderDriver = (driver: string): boolean => OFFERED.has(driver);
