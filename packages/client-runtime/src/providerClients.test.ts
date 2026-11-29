import { OFFERED_PROVIDER_DRIVERS, ProviderDriverKind } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { providerClients } from "./providerClients.ts";

describe("providerClients", () => {
  it("lists exactly the AI tools DoeDesk offers", () => {
    expect(
      providerClients.definitions.map((definition) => definition.driverKind).toSorted(),
    ).toEqual([...OFFERED_PROVIDER_DRIVERS].toSorted());
  });

  it("still names a hidden tool, for a chat or a setting that already uses it", () => {
    for (const driver of [
      "opencode",
      "cursor",
      "grok",
      "kiro",
      "pi",
      "muse",
      "fx",
      "acpRegistry",
    ]) {
      expect(providerClients.get(ProviderDriverKind.make(driver))?.label, driver).toBeTruthy();
    }
  });
});
