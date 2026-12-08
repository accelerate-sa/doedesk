import { expect, it } from "vite-plus/test";
import {
  dismissContextMenu,
  isContextMenuOpen,
  showContextMenuFallback,
} from "./contextMenuFallback";

const items = [
  { id: "heading", label: "Chat actions", header: true },
  { id: "disabled", label: "Unavailable", disabled: true },
  { id: "rename", label: "Rename" },
  { id: "pin", label: "Pinned", checked: true, separatorBefore: true },
  {
    id: "copy",
    label: "Copy",
    children: [
      { id: "copy-unavailable", label: "Unavailable copy", disabled: true },
      { id: "path", label: "Path" },
      { id: "branch", label: "Branch" },
    ],
  },
];

function setup() {
  const origin = document.createElement("button");
  origin.textContent = "Selected chat";
  document.body.append(origin);
  origin.focus();
  return {
    origin,
    [Symbol.dispose]() {
      dismissContextMenu();
      origin.remove();
    },
  };
}

function press(key: string, shiftKey = false) {
  const event = new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true });
  document.activeElement!.dispatchEvent(event);
  return event;
}

const label = () => document.activeElement?.textContent;

it("opens and cancels one submenu level at a time, then returns to the thread", async () => {
  using fixture = setup();
  const result = showContextMenuFallback(items);
  press("End");
  const parent = document.activeElement;
  press("ArrowRight");
  expect(label()).toBe("Path");
  press("ArrowLeft");
  expect(document.activeElement).toBe(parent);
  press("Enter");
  expect(label()).toBe("Path");
  press("Escape");
  expect(document.activeElement).toBe(parent);
  expect(isContextMenuOpen()).toBe(true);
  press("Escape");
  expect(document.activeElement).toBe(fixture.origin);
  await expect(result).resolves.toBeNull();
});

it("activates the focused action with Space or Enter", async () => {
  using _fixture = setup();
  const first = showContextMenuFallback(items);
  press(" ");
  await expect(first).resolves.toBe("rename");
  const second = showContextMenuFallback(items);
  press("Enter");
  await expect(second).resolves.toBe("rename");
});

it("opens leftward and swaps the submenu arrows in a right-to-left page", async () => {
  using _fixture = setup();
  document.documentElement.dir = "rtl";
  try {
    const x = Math.round(window.innerWidth * 0.8);
    void showContextMenuFallback(items, { x, y: 40 }, "keyboard");
    const menu = document.querySelector<HTMLElement>("[data-context-menu][data-level='0']")!;
    await expect.poll(() => Math.round(menu.getBoundingClientRect().right)).toBe(x);
    press("End");
    expect(label()).toBe("Copy");
    press("ArrowRight");
    expect(isContextMenuOpen()).toBe(true);
    expect(document.querySelector("[data-context-menu][data-level='1']")).toBeNull();
    press("ArrowLeft");
    expect(label()).toBe("Path");
    const submenu = document.querySelector<HTMLElement>("[data-context-menu][data-level='1']")!;
    await expect
      .poll(() => submenu.getBoundingClientRect().right <= menu.getBoundingClientRect().left)
      .toBe(true);
    press("ArrowRight");
    expect(label()).toBe("Copy");
  } finally {
    document.documentElement.removeAttribute("dir");
  }
});
