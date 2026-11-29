import { describe, expect, it } from "vite-plus/test";

import { isProviderOffered } from "./providerConnections";

describe("isProviderOffered", () => {
  it("offers Claude and Codex with Developer mode on or off", () => {
    for (const driver of ["claudeAgent", "codex"]) {
      expect(isProviderOffered(driver, false), driver).toBe(true);
      expect(isProviderOffered(driver, true), driver).toBe(true);
    }
  });

  it("offers Antigravity's Google sign-in only in Developer mode", () => {
    expect(isProviderOffered("antigravity", false)).toBe(false);
    expect(isProviderOffered("antigravity", true)).toBe(true);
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
