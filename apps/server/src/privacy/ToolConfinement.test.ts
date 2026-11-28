import { CONFINED_TOOLS } from "@t3tools/privacy-gateway";
import { describe, expect, it } from "vite-plus/test";

import { makeConfinementSource } from "./ToolConfinement.ts";

const on = (platform: string) =>
  makeConfinementSource({
    platform,
    home: "/Users/person",
    // No bubblewrap anywhere on this path.
    environment: { PATH: "/nonexistent" },
    appPort: 3773,
    node: process.execPath,
  });

describe("whether a provider can be confined on this computer", () => {
  it("answers for Claude Code and Codex by their own sandboxes", () => {
    expect(on("darwin").of("claudeAgent")).toEqual({ confinable: true });
    expect(on("linux").of("codex")).toEqual({ confinable: true });
    expect(on("win32").of("codex")).toEqual({ confinable: false, reason: "operatingSystem" });
  });

  it("offers a described program only where a real chat of it was run", () => {
    for (const [driver, tool] of Object.entries(CONFINED_TOOLS)) {
      expect(on("darwin").of(driver), driver).toEqual(
        tool.ranOn.includes("darwin")
          ? { confinable: true }
          : { confinable: false, reason: "notProven" },
      );
      expect(on("win32").of(driver), driver).toEqual({
        confinable: false,
        reason: "operatingSystem",
      });
    }
  });

  it("says why for a program with no description", () => {
    for (const driver of ["cursor", "grok", "kiro", "fx", "muse", "acpRegistry", "unknown"]) {
      expect(on("darwin").of(driver), driver).toEqual({
        confinable: false,
        reason: "noDescription",
      });
    }
  });

  it("starts nothing for a program it cannot confine", async () => {
    const copy = {
      work: "/Users/Shared/DoeDesk/a1/work",
      temp: "/Users/Shared/DoeDesk/a1/t",
      real: "/Users/person/case",
    };
    await expect(
      on("darwin").confine(copy, { driver: "cursor", command: "/bin/echo", args: [], env: {} }),
    ).rejects.toThrow(/cannot be kept inside/u);
  });
});
