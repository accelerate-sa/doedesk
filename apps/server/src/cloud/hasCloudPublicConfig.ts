import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";

declare const __T3CODE_BUILD_RELAY_URL__: string | undefined;

export function readBuildTimeValue(value: string | undefined): string {
  return typeof value === "undefined" ? "" : value.trim();
}

export const buildTimeRelayUrl =
  typeof __T3CODE_BUILD_RELAY_URL__ === "undefined"
    ? ""
    : (normalizeSecureRelayUrl(__T3CODE_BUILD_RELAY_URL__) ?? "");

/** DoeDesk Connect is offered wherever a relay is configured; the account is DoeDesk Cloud's. */
export const hasCloudPublicConfig = Boolean(
  normalizeSecureRelayUrl(process.env.T3CODE_RELAY_URL ?? "") ?? buildTimeRelayUrl,
);
