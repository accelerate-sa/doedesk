import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { hasCloudPublicConfig } from "./publicConfig.ts";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("hasCloudPublicConfig", () => {
  describe("DoeDesk Connect availability", () => {
    it("is offered wherever a relay is configured, with no other key", () => {
      vi.stubEnv("VITE_T3CODE_RELAY_URL", "https://relay.example.test");
      for (const origin of ["https://app.example.com", "http://localhost:3773"]) {
        vi.stubGlobal("window", { location: new URL(origin) });
        expect(hasCloudPublicConfig()).toBe(true);
      }
    });

    it("is off without a relay, and with one that is not secure", () => {
      vi.stubGlobal("window", { location: new URL("https://app.example.com") });
      vi.stubEnv("VITE_T3CODE_RELAY_URL", "");
      expect(hasCloudPublicConfig()).toBe(false);
      vi.stubEnv("VITE_T3CODE_RELAY_URL", "http://relay.example.test");
      expect(hasCloudPublicConfig()).toBe(false);
    });
  });
});
