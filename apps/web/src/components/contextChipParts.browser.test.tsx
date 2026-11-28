import { describe, expect, it } from "vite-plus/test";

import { render } from "../../test/render";
import "../index.css";

import { FileChip } from "./contextChipParts";

/** Where `words` are drawn inside `within`, in one text node. */
function drawnAt(within: Element, words: string): DOMRect {
  const walker = document.createTreeWalker(within, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const start = (node.textContent ?? "").indexOf(words);
    if (start === -1) continue;
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, start + words.length);
    return range.getBoundingClientRect();
  }
  throw new Error(`"${words}" is not drawn`);
}

describe.each([{ dir: "ltr" }, { dir: "rtl" }] as const)(
  "a file chip in a $dir interface",
  ({ dir }) => {
    it("keeps an Arabic name's dot before its type, and a size in its own order", async () => {
      document.documentElement.dir = dir;
      using _direction = {
        [Symbol.dispose]: () => document.documentElement.removeAttribute("dir"),
      };
      await using screen = await render(
        <FileChip
          name="بطاقة عمل.jpg"
          size="38 KB"
          isVideo={false}
          theme="light"
          accessibleLabel="بطاقة عمل.jpg"
          tooltip="بطاقة عمل.jpg"
        />,
      );
      const chip = screen.container;
      const words = drawnAt(chip, "بطاقة عمل");
      const dot = drawnAt(chip, ".");
      const type = drawnAt(chip, "jpg");
      if (dir === "rtl") {
        expect(type.right).toBeLessThanOrEqual(dot.left + 1);
        expect(dot.right).toBeLessThanOrEqual(words.left + 1);
      } else {
        expect(dot.left).toBeGreaterThanOrEqual(words.right - 1);
        expect(type.left).toBeGreaterThanOrEqual(dot.right - 1);
      }
      // "38 KB", never "KB 38".
      expect(drawnAt(chip, "38").right).toBeLessThanOrEqual(drawnAt(chip, "KB").left + 1);
    });
  },
);
