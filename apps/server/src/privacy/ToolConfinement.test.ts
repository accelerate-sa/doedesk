import { CONFINED_TOOLS } from "@t3tools/privacy-gateway";
import { describe, expect, it } from "vite-plus/test";

import { makeConfinementSource } from "./ToolConfinement.ts";

const on = (platform: string, windowsLauncher?: string) =>
  makeConfinementSource({
    platform,
    home: "/Users/person",
    // No bubblewrap anywhere on this path.
    environment: { PATH: "/nonexistent" },
    appPort: 3773,
    node: process.execPath,
    windowsLauncher,
  });

describe("whether a provider can be confined on this computer", () => {
  it("answers for Claude Code and Codex by their own sandboxes", () => {
    expect(on("darwin").of("claudeAgent")).toEqual({ confinable: true });
    expect(on("linux").of("codex")).toEqual({ confinable: true });
    expect(on("win32").of("codex")).toEqual({ confinable: false, reason: "sandboxMissing" });
  });

  it("offers Claude Code, Codex and Antigravity on Windows when the install carries the launcher, and no other program", async () => {
    const launcher = "C:\\Program Files\\DoeDesk\\resources\\confine\\doedesk-confine.exe";
    for (const driver of ["claudeAgent", "codex", "antigravity"]) {
      expect(on("win32", launcher).of(driver), driver).toEqual({ confinable: true });
      expect(on("win32").of(driver), driver).toEqual({
        confinable: false,
        reason: "sandboxMissing",
      });
    }
    for (const driver of ["opencode", "pi", "cursor", "unknown"]) {
      expect(on("win32", launcher).of(driver), driver).toEqual({
        confinable: false,
        reason: "operatingSystem",
      });
    }
    // Asked to start one all the same, it starts nothing.
    const copy = {
      work: "C:\\DoeDesk-1a2b3c4d\\a1\\work",
      temp: "C:\\DoeDesk-1a2b3c4d\\a1\\t",
      real: "C:\\Users\\person\\case",
    };
    const spawn = { driver: "opencode", command: "C:\\opencode.exe", args: [], env: {} };
    await expect(on("win32", launcher).confine(copy, spawn)).rejects.toThrow(/Windows/u);
    await expect(on("win32").confine(copy, { ...spawn, driver: "codex" })).rejects.toThrow(
      /Install DoeDesk again/u,
    );
    // Not its own program file: a script a container cannot run.
    await expect(
      on("win32", launcher).confine(copy, { ...spawn, driver: "codex", command: "codex.cmd" }),
    ).rejects.toThrow(/Codex's own program file/u);
  });

  it("offers a described program only where a real chat of it was run", () => {
    for (const [driver, tool] of Object.entries(CONFINED_TOOLS)) {
      expect(on("darwin").of(driver), driver).toEqual(
        tool.ranOn.includes("darwin")
          ? { confinable: true }
          : { confinable: false, reason: "notProven" },
      );
      if (driver !== "antigravity") {
        expect(on("win32").of(driver), driver).toEqual({
          confinable: false,
          reason: "operatingSystem",
        });
      }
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
