import type { DesktopBridge, DesktopCliCommandState } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  bootErrorCopy,
  type BootErrorEnvironment,
  buildErrorReport,
  resolveTriageCommand,
} from "./bootError";

const desktopWith = (getState: () => Promise<DesktopCliCommandState>) =>
  ({ cliCommand: { getState } }) as unknown as DesktopBridge;

const notOnPath = (launcherPath: string | null): DesktopCliCommandState => ({
  supported: launcherPath !== null,
  installedPath: null,
  onPath: false,
  launcherPath,
});

describe("resolveTriageCommand", () => {
  it("never suggests downloading another app when a launcher is unavailable", async () => {
    await expect(resolveTriageCommand(undefined)).resolves.toBe("doedesk triage");
  });

  it("prefers doedesk on PATH, then the desktop launcher", async () => {
    const onPath = { ...notOnPath("/home/me/.doedesk/bin/doedesk"), onPath: true };
    await expect(resolveTriageCommand(desktopWith(async () => onPath))).resolves.toBe(
      "doedesk triage",
    );
    await expect(
      resolveTriageCommand(desktopWith(async () => notOnPath("/home/me/.doedesk/bin/doedesk"))),
    ).resolves.toBe("/home/me/.doedesk/bin/doedesk triage");
  });

  it("in WSL-only mode runs the Windows launcher whatever the distro's PATH says", async () => {
    const launcher = "C:\\Users\\me\\.doedesk\\bin\\doedesk.cmd";
    for (const onPath of [false, true]) {
      const state = { ...notOnPath(launcher), onPath, wslDistro: "Ubuntu" };
      await expect(resolveTriageCommand(desktopWith(async () => state))).resolves.toBe(
        `${launcher} triage`,
      );
    }
  });
});

const environment: BootErrorEnvironment = {
  version: "0.1.3-nightly.20261026.3707",
  channel: "nightly",
  surface: "web",
  platform: "MacIntel",
  userAgent: "Test",
  time: "2026-10-26T00:00:00.000Z",
};

describe("buildErrorReport", () => {
  it("drops hosts and tokens from URLs in the error", () => {
    const error = new TypeError(
      "Failed to fetch dynamically imported module: http://studio.tail1234.ts.net:3773/assets/a.js?pair=SECRET#token=SECRET",
      {
        cause: new Error(
          "ws://studio.tail1234.ts.net:3773/ws?token=SECRET closed, main-a.js?sig=SECRET",
        ),
      },
    );
    error.stack = `TypeError: ${error.message}\n    at http://studio.tail1234.ts.net:3773/src/main.tsx?t=1:10:5`;
    const report = buildErrorReport(error, environment);
    expect(report).not.toContain("SECRET");
    expect(report).not.toContain("tail1234");
    expect(report).toContain("module: /assets/a.js\n    at /src/main.tsx:10:5");
    expect(report).toContain("Caused by: Error: /ws closed, main-a.js");
    expect(report).toContain("Version: 0.1.3-nightly.20261026.3707");
  });
});

describe("bootErrorCopy", () => {
  it("selects Arabic copy for Arabic document tags and English otherwise", () => {
    expect(bootErrorCopy("ar").title).toBe("تعذّر تشغيل DoeDesk");
    expect(bootErrorCopy("ar-SA").reload).toBe("إعادة التحميل");
    expect(bootErrorCopy("ar").downloadingUpdate(42)).toBe("جارٍ تنزيل التحديث (42%)");
    expect(bootErrorCopy("en").title).toBe("DoeDesk failed to start");
    expect(bootErrorCopy(undefined).reload).toBe("Reload");
  });
});
