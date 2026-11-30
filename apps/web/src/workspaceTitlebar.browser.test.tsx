import appCss from "./index.css?inline";
import { describe, expect, it } from "vite-plus/test";

import { render } from "../test/render";
import { WINDOW_CONTROLS_END_INSET_CLASS, WORKSPACE_CONTROLS_END_CLASS } from "./workspaceTitlebar";

// Native window buttons keep their physical edge whatever the page direction; the bar's
// controls and padding must clear them on that edge.
describe("room for the native window buttons", () => {
  function setUp(options: { dir: "ltr" | "rtl"; platform: "windows" | "mac" }) {
    const stack = new DisposableStack();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());
    const root = document.documentElement;
    const previousDir = root.getAttribute("dir");
    root.setAttribute("dir", options.dir);
    stack.defer(() =>
      previousDir === null ? root.removeAttribute("dir") : root.setAttribute("dir", previousDir),
    );
    if (options.platform === "windows") {
      // env(titlebar-area-*) only exists in a real overlay window; stand in for buttons 150px wide on the right.
      root.classList.add("wco");
      root.style.setProperty("--workspace-controls-left", "12px");
      root.style.setProperty("--workspace-controls-right", "150px");
      root.style.setProperty("--workspace-native-controls-inset", "150px");
      stack.defer(() => {
        root.classList.remove("wco");
        root.style.removeProperty("--workspace-controls-left");
        root.style.removeProperty("--workspace-controls-right");
        root.style.removeProperty("--workspace-native-controls-inset");
      });
    } else {
      root.setAttribute("data-macos-window-controls", "");
      root.style.setProperty("--desktop-window-controls-inset", "90px");
      stack.defer(() => {
        root.removeAttribute("data-macos-window-controls");
        root.style.removeProperty("--desktop-window-controls-inset");
      });
    }
    return stack;
  }

  function TitleBar() {
    return (
      <div>
        <span
          data-testid="start"
          className="fixed top-0 start-[var(--workspace-controls-start)] w-4 h-4"
        />
        <span data-testid="end" className={`fixed top-0 w-4 h-4 ${WORKSPACE_CONTROLS_END_CLASS}`} />
        <header data-testid="bar" className={`px-3 ${WINDOW_CONTROLS_END_INSET_CLASS}`} />
      </div>
    );
  }

  const cases = [
    {
      platform: "windows",
      dir: "ltr",
      startLeft: 12,
      endRight: 150,
      barRight: "150px",
      barLeft: "12px",
    },
    {
      platform: "windows",
      dir: "rtl",
      startRight: 150,
      endLeft: 12,
      barRight: "12px",
      barLeft: "12px",
    },
    { platform: "mac", dir: "ltr", startLeft: 90, endRight: 12, barRight: "12px", barLeft: "12px" },
    { platform: "mac", dir: "rtl", startRight: 12, endLeft: 90, barRight: "12px", barLeft: "90px" },
  ] as const;

  it.each(cases)("clears the buttons on $platform in $dir", async (testCase) => {
    using _setup = setUp(testCase);
    await using screen = await render(<TitleBar />, {
      router: false,
    });
    const viewport = document.documentElement.clientWidth;
    const rect = (id: string) => screen.getByTestId(id).element().getBoundingClientRect();
    if ("startLeft" in testCase) expect(rect("start").left).toBe(testCase.startLeft);
    if ("startRight" in testCase) expect(viewport - rect("start").right).toBe(testCase.startRight);
    if ("endLeft" in testCase) expect(rect("end").left).toBe(testCase.endLeft);
    if ("endRight" in testCase) expect(viewport - rect("end").right).toBe(testCase.endRight);
    const bar = getComputedStyle(screen.getByTestId("bar").element());
    expect(bar.paddingRight).toBe(testCase.barRight);
    expect(bar.paddingLeft).toBe(testCase.barLeft);
  });
});
