import { describe, expect, it } from "vite-plus/test";

import { isOfferedProviderDriver, OFFERED_PROVIDER_DRIVERS } from "./offeredProviders.ts";

describe("OFFERED_PROVIDER_DRIVERS", () => {
  // Offering another AI tool is a product decision: it changes this list and this test together.
  it("names the three AI tools DoeDesk offers", () => {
    expect([...OFFERED_PROVIDER_DRIVERS].toSorted()).toEqual([
      "antigravity",
      "claudeAgent",
      "codex",
    ]);
  });

  it("offers no other driver T3 Code ships", () => {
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
      expect(isOfferedProviderDriver(driver), driver).toBe(false);
    }
  });
});
