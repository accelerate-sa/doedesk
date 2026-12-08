import { describe, expect, it } from "vite-plus/test";

import {
  clampThreadSidebarWidth,
  resolveInitialThreadSidebarWidth,
  resolveThreadSidebarMaximumWidth,
  resolveThreadSidebarMinimumWidth,
  sidebarHeaderShowsHistoryButtons,
} from "./threadSidebarWidth";

function renderedWidth(sidebarWidth: number, viewportWidth: number): number {
  const minimumWidth = resolveThreadSidebarMinimumWidth(0, 16);
  return clampThreadSidebarWidth(
    sidebarWidth,
    minimumWidth,
    resolveThreadSidebarMaximumWidth(viewportWidth, minimumWidth),
  );
}

describe("thread sidebar width", () => {
  it("restores the stored width when the viewport widens after a narrow startup", () => {
    const sidebarWidth = resolveInitialThreadSidebarWidth(350);
    expect(renderedWidth(sidebarWidth, 840)).toBe(208);
    expect(renderedWidth(sidebarWidth, 1638)).toBe(350);
  });

  it("restores the default width when the viewport widens after a narrow startup", () => {
    const sidebarWidth = resolveInitialThreadSidebarWidth(null);
    expect(renderedWidth(sidebarWidth, 840)).toBe(208);
    expect(renderedWidth(sidebarWidth, 1638)).toBe(256);
  });
});

describe("history buttons in the sidebar header", () => {
  const cases = [
    { system: "Windows", isMac: false, direction: "ltr", shown: true },
    { system: "Windows", isMac: false, direction: "rtl", shown: false },
    { system: "Mac", isMac: true, direction: "ltr", shown: true },
    { system: "Mac", isMac: true, direction: "rtl", shown: true },
  ] as const;

  it.each(cases)("on $system in $direction: shown $shown", ({ isMac, direction, shown }) => {
    expect(sidebarHeaderShowsHistoryButtons({ isElectron: true, isMac, direction })).toBe(shown);
  });

  it("never shows them in a browser, which has its own", () => {
    expect(
      sidebarHeaderShowsHistoryButtons({ isElectron: false, isMac: true, direction: "ltr" }),
    ).toBe(false);
  });
});
