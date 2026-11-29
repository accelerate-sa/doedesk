import { describe, expect, it } from "vite-plus/test";

import { consumerLoginWarning, isProviderOffered } from "./providerConnections";

describe("isProviderOffered", () => {
  it("offers Claude, Codex and Gemini with Developer mode on or off", () => {
    for (const driver of ["claudeAgent", "codex", "antigravity"]) {
      expect(isProviderOffered(driver, false), driver).toBe(true);
      expect(isProviderOffered(driver, true), driver).toBe(true);
    }
  });

  // DoeDesk runs Google's own Antigravity program, so its sign-in carries no warning.
  it("warns about no sign-in of an offered tool", () => {
    for (const driver of ["claudeAgent", "codex", "antigravity"]) {
      expect(consumerLoginWarning(driver), driver).toBeUndefined();
    }
  });

  it("offers no other tool in either mode, Pi and the ACP Registry included", () => {
    for (const driver of [
      "opencode",
      "pi",
      "cursor",
      "grok",
      "kiro",
      "muse",
      "fx",
      "acpRegistry",
    ]) {
      expect(isProviderOffered(driver, false), driver).toBe(false);
      expect(isProviderOffered(driver, true), driver).toBe(false);
    }
  });
});
