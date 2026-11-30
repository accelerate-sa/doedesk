import { useState } from "react";
import { describe, expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import {
  COMPOSER_FOOTER_TIGHT_CLASS,
  measureFooterOverlap,
  useComposerFooterTight,
} from "./useComposerFooterTight";

// The composer footer's shape: fixed controls at the start, then a shrinking slot whose model
// picker keeps a minimum width and overflows toward the start when the slot gets too small.
function Footer({ width, held }: { readonly width: number; readonly held: string }) {
  const [footer, setFooter] = useState<HTMLDivElement | null>(null);
  const tight = useComposerFooterTight(footer);
  return (
    <div
      ref={setFooter}
      data-testid="footer"
      data-chat-composer-footer-tight={tight ? "true" : undefined}
      className={`flex flex-nowrap items-center px-2 ${COMPOSER_FOOTER_TIGHT_CLASS}`}
      style={{ width }}
    >
      <button type="button" className="me-2 size-7 flex-none">
        +
      </button>
      <button type="button" data-chat-privacy-status="" className="flex flex-none gap-1 px-2">
        <span className="size-4">!</span>
        <span data-composer-control-label="">{held}</span>
      </button>
      <button type="button" className="size-8 flex-none">
        F
      </button>
      <div className="flex min-w-0 flex-1 items-center justify-end gap-2">
        <div className="flex min-w-0 flex-1 items-center justify-end">
          <button type="button" className="inline-flex min-w-0 shrink items-center gap-1.5 px-2">
            <span className="size-4 shrink-0">M</span>
            <span data-chat-provider-model-picker-label="" className="min-w-0 truncate">
              Showcase
            </span>
          </button>
        </div>
        <button type="button" className="size-7 flex-none">
          V
        </button>
        <button type="button" className="size-9 flex-none">
          S
        </button>
      </div>
    </div>
  );
}

describe("composer footer at narrow widths", () => {
  it.each([
    { language: "Arabic", held: "الإرسال متوقف" },
    { language: "English", held: "Held" },
  ])("drops words before its controls collide ($language)", async ({ held }) => {
    await using screen = await render(<Footer width={600} held={held} />, { router: false });
    const footer = screen.getByTestId("footer");
    await expect.element(footer).not.toHaveAttribute("data-chat-composer-footer-tight");

    await screen.rerender(<Footer width={240} held={held} />);
    await expect.element(footer).toHaveAttribute("data-chat-composer-footer-tight", "true");
    expect(measureFooterOverlap(footer.element() as HTMLElement)).toBe(0);

    await screen.rerender(<Footer width={600} held={held} />);
    await expect.element(footer).not.toHaveAttribute("data-chat-composer-footer-tight");
  });
});
