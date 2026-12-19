import { describe, expect, it } from "vite-plus/test";
import type { DesktopUpdateState } from "@t3tools/contracts";

import type { MessageResolver } from "../i18n/messages";

import {
  getDesktopManualUpdateNotice,
  getDesktopUpdateButtonTooltip,
  getDesktopUpdateDisabledReason,
  getDesktopUpdateActionError,
  installDesktopUpdate,
  resolveDesktopUpdateButtonAction,
} from "./desktopUpdate.logic";

const baseState: DesktopUpdateState = {
  enabled: true,
  status: "idle",
  channel: "latest",
  currentVersion: "1.0.0",
  hostArch: "x64",
  appArch: "x64",
  runningUnderArm64Translation: false,
  availableVersion: null,
  downloadedVersion: null,
  releaseNotes: [],
  omittedReleaseCount: 0,
  downloadPercent: null,
  checkedAt: null,
  message: null,
  errorContext: null,
  canRetry: false,
};

describe("desktop update button state", () => {
  it("explains a restart refused because the downloaded version changed", () => {
    const result = {
      accepted: false,
      completed: false,
      state: { ...baseState, status: "downloaded" as const, downloadedVersion: "1.2.0" },
    };
    expect(getDesktopUpdateActionError(result, "1.1.0")).toContain("1.2.0");
    expect(getDesktopUpdateActionError(result, "1.2.0")).toBeNull();
    expect(getDesktopUpdateActionError(result)).toBeNull();
  });

  it("keeps retry action available after a download error", () => {
    const state: DesktopUpdateState = {
      ...baseState,
      status: "error",
      availableVersion: "1.1.0",
      message: "network timeout",
      errorContext: "download",
      canRetry: true,
    };
    expect(resolveDesktopUpdateButtonAction(state)).toBe("download");
    expect(getDesktopUpdateButtonTooltip(state)).toContain("Click to retry");
  });

  it("reports an install the desktop refuses after accepting it", async () => {
    const downloaded: DesktopUpdateState = {
      ...baseState,
      status: "downloaded",
      availableVersion: "1.1.0",
      downloadedVersion: "1.1.0",
    };
    const failed: DesktopUpdateState = {
      ...downloaded,
      message: "OSStatus error -60006.",
      errorContext: "install",
      canRetry: true,
    };
    const listeners = new Set<(state: DesktopUpdateState) => void>();
    const emit = (state: DesktopUpdateState) => listeners.forEach((listener) => listener(state));
    const install = installDesktopUpdate({
      onUpdateState: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      installUpdate: async () => {
        // A retry's pre-install check can restore the previous failure before the restart starts.
        emit(failed);
        return { accepted: true, completed: false, state: downloaded };
      },
    });
    let settled = false;
    void install.then(() => {
      settled = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);
    emit(failed);
    const result = await install;
    expect(getDesktopUpdateActionError(result)).toBe("OSStatus error -60006.");
    expect(listeners.size).toBe(0);
  });

  it("sends an install that cannot replace itself to the download page", () => {
    const state: DesktopUpdateState = {
      ...baseState,
      status: "available",
      availableVersion: "1.1.0",
      manualInstallOnly: true,
    };
    expect(resolveDesktopUpdateButtonAction(state)).toBe("open-download-page");
    expect(getDesktopUpdateButtonTooltip(state)).toBe("A new version of DoeDesk is available");
    expect(getDesktopManualUpdateNotice(state)?.detail).toContain(
      "cannot update itself while it is on this disk",
    );

    // Never download or install, whatever the updater reports.
    for (const status of ["downloaded", "error", "up-to-date", "idle"] as const) {
      const other = { ...state, status, downloadedVersion: "1.1.0" };
      expect(resolveDesktopUpdateButtonAction(other)).toBe("none");
      expect(getDesktopManualUpdateNotice(other)).toBeNull();
    }
    const { manualInstallOnly: _manualInstallOnly, ...inPlace } = state;
    expect(resolveDesktopUpdateButtonAction(inPlace)).toBe("download");
    expect(getDesktopManualUpdateNotice(inPlace)).toBeNull();
  });

  it("prefers a newly available release over a stale downloaded version", () => {
    const state: DesktopUpdateState = {
      ...baseState,
      status: "available",
      availableVersion: "1.2.0",
      downloadedVersion: "1.1.0",
    };
    expect(resolveDesktopUpdateButtonAction(state)).toBe("download");
  });
});

describe("getDesktopUpdateDisabledReason", () => {
  const disabled = { enabled: false, status: "disabled" as const };
  const translate = (() => "translated: known") as unknown as MessageResolver;

  it("reads a reason it knows in the person's language", () => {
    expect(
      getDesktopUpdateDisabledReason(
        {
          ...disabled,
          message: "Automatic updates are not available because no update feed is configured.",
        },
        undefined,
        translate,
      ),
    ).toBe("translated: known");
  });

  it("shows any other reason from the desktop as it came", () => {
    expect(
      getDesktopUpdateDisabledReason(
        { ...disabled, message: "Updates are turned off on this machine." },
        undefined,
        translate,
      ),
    ).toBe("Updates are turned off on this machine.");
  });
});
