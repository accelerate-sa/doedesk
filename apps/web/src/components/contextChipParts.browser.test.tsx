import { describe, expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../test/render";
import { AppAtomRegistryProvider } from "../rpc/atomRegistry";
import { FileChip, ImageChipButton } from "./contextChipParts";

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
    it("keeps an Arabic name's dot before its type", async () => {
      document.documentElement.dir = dir;
      using _direction = {
        [Symbol.dispose]: () => document.documentElement.removeAttribute("dir"),
      };
      await using screen = await render(
        <FileChip
          name="بطاقة عمل.jpg"
          isVideo={false}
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
    });
  },
);

describe("FileChip", () => {
  it("names a file where it sits in the text, without a thumbnail or its size", async () => {
    await using screen = await render(
      <AppAtomRegistryProvider>
        <FileChip
          name="logo.svg"
          isVideo={false}
          accessibleLabel="File attachment, logo.svg, 1 KB"
          tooltip={"logo.svg\n1 KB"}
          onOpen={() => {}}
        />
      </AppAtomRegistryProvider>,
    );
    const chip = screen.getByRole("button", { name: "File attachment, logo.svg, 1 KB" });
    await expect.element(chip).toBeVisible();
    expect(chip.element().textContent).toBe("logo.svg");
    expect(screen.container.querySelector("img")).toBeNull();
  });

  it("keeps the upload status in its accessible label", async () => {
    await using screen = await render(
      <AppAtomRegistryProvider>
        <FileChip
          name="logo.svg"
          isVideo={false}
          error
          accessibleLabel="Retry upload for logo.svg"
          suffix="upload failed"
          tooltip="logo.svg"
          onOpen={() => {}}
        />
      </AppAtomRegistryProvider>,
    );
    await expect
      .element(screen.getByRole("button", { name: "Retry upload for logo.svg, upload failed" }))
      .toBeInTheDocument();
  });
});

describe("ImageChipButton", () => {
  it("keeps the upload status in its accessible label", async () => {
    await using screen = await render(
      <AppAtomRegistryProvider>
        <ImageChipButton name="photo.png" size="1 KB" suffix="upload failed" onClick={() => {}} />
      </AppAtomRegistryProvider>,
    );
    await expect
      .element(
        screen.getByRole("button", { name: "Image attachment, photo.png, 1 KB, upload failed" }),
      )
      .toBeInTheDocument();
  });
});
