import { InfoIcon } from "lucide-react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { ComposerBanner } from "./ComposerBanner";
import {
  ComposerBannerStack,
  NoticeText,
  type ComposerBannerStackItem,
} from "./ComposerBannerStack";

function notice(title: string, group?: ComposerBannerStackItem["group"]): ComposerBannerStackItem {
  return { id: title, variant: "default", icon: <InfoIcon />, title, ...(group ? { group } : {}) };
}

it("puts machine notices first, whatever order the notices arrive in", async () => {
  await using screen = await render(
    <ComposerBannerStack items={[notice("Branch changed"), notice("Offline", "environment")]} />,
  );

  expect(screen.container.textContent).toBe("OfflineBranch changed");
});

it.each([
  ["en", "Sealed files: your AI can look up facts, not read them whole or use them in commands."],
  [
    "ar",
    "ملفات مقفلة: يمكن للذكاء الاصطناعي استخراج معلومات منها، دون قراءتها كاملة أو استخدامها في الأوامر.",
  ],
  // Too long for the line: cut, with the close button still beside it.
  ["en", `Sealed files: ${"your AI can look up facts, not read them whole. ".repeat(4)}`.trim()],
])(
  "keeps a notice and its close button on one line at a message box's width (%s)",
  async (lang, title) => {
    await using screen = await render(
      <div lang={lang} dir={lang === "ar" ? "rtl" : "ltr"} style={{ width: "700px" }}>
        <ComposerBannerStack items={[{ ...notice(title), onDismiss: () => {} }]} />
      </div>,
    );

    const close = screen.getByRole("button", { name: "Dismiss warning" }).element();
    const text = screen.getByText(title).element();
    const closeBox = close.getBoundingClientRect();
    const textBox = text.getBoundingClientRect();
    expect(closeBox.top).toBeLessThan(textBox.bottom);
    expect(closeBox.bottom).toBeGreaterThan(textBox.top);
  },
);

it("leaves the next attachment its own top edge when there are no notices", async () => {
  await using screen = await render(
    <ComposerBanner.Column>
      <ComposerBannerStack items={[]} />
      <ComposerBanner.Attachment>
        <ComposerBanner.Root data-testid="drawer">Approval</ComposerBanner.Root>
      </ComposerBanner.Attachment>
    </ComposerBanner.Column>,
  );

  const surface = getComputedStyle(screen.getByTestId("drawer").element(), "::before");
  expect(surface.borderTopWidth).toBe("1px");
  expect(surface.borderTopLeftRadius).not.toBe("0px");
});

function noticeRow(width: string, children: ReactNode) {
  return (
    <div data-testid="row" className="flex items-center gap-1.5" style={{ width }}>
      <NoticeText detailsLabel="Show details" className="min-w-0 truncate">
        {children}
      </NoticeText>
    </div>
  );
}

it("leaves out the details button when only a link's hit area reaches past the text", async () => {
  // Phones lay out in device pixels, so a range can measure one float32 step (2^-17 px at
  // this size) wider than its element. Headless Chromium's rects agree exactly.
  const rangeRect = Range.prototype.getBoundingClientRect;
  using _rangeRect = vi
    .spyOn(Range.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: Range) {
      const rect = rangeRect.call(this);
      return new DOMRect(rect.x, rect.y, rect.width + 2 ** -17, rect.height);
    });
  // The flicker is a details button that mounts and then unmounts, so record every insertion.
  const inserted: Node[] = [];
  using observing = new DisposableStack();
  const mutations = new MutationObserver((records) =>
    inserted.push(...records.flatMap((record) => [...record.addedNodes])),
  );
  mutations.observe(document.body, { childList: true, subtree: true });
  observing.defer(() => mutations.disconnect());
  await using screen = await render(
    noticeRow(
      "20rem",
      <>
        Needs input{" "}
        <button type="button" className="relative after:absolute after:-inset-x-10 after:inset-y-0">
          Review
        </button>
      </>,
    ),
  );

  await expect.element(screen.getByText("Review")).toBeVisible();
  const details = [
    ...inserted,
    ...mutations.takeRecords().flatMap((record) => [...record.addedNodes]),
  ].filter(
    (node) =>
      node instanceof Element &&
      (node.matches('[aria-label="Show details"]') ||
        node.querySelector('[aria-label="Show details"]')),
  );
  expect(details).toEqual([]);
});

it("shows the details button while text or nested text is cut, until it fits again", async () => {
  await using screen = await render(noticeRow("4rem", "Waiting on a subagent with a long name"));
  const details = screen.getByRole("button", { name: "Show details" });
  await expect.element(details).toBeInTheDocument();

  await screen.rerender(noticeRow("4rem", "Ready"));
  await expect.element(details).not.toBeInTheDocument();

  await screen.rerender(noticeRow("4rem", "Waiting on a subagent with a long name"));
  await expect.element(details).toBeInTheDocument();

  screen.getByTestId("row").element().style.width = "40rem";
  await expect.element(details).not.toBeInTheDocument();

  await screen.rerender(
    noticeRow(
      "40rem",
      <span className="inline-block max-w-16 truncate align-bottom">A long nested name</span>,
    ),
  );
  await expect.element(details).toBeInTheDocument();

  await screen.rerender(
    <ComposerBanner.Root>
      {noticeRow("4rem", "Waiting on a subagent with a long name")}
    </ComposerBanner.Root>,
  );
  await expect.element(details).toBeInTheDocument();
  await screen.rerender(<ComposerBanner.Root>{noticeRow("4rem", "Ready")}</ComposerBanner.Root>);
  await expect.element(details).not.toBeInTheDocument();
});

it("opens the details of a long notice right above its button", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1280, 800);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const script = Array.from({ length: 400 }, (_, line) => `echo "line ${line}"`).join("\n");
  const container = document.createElement("div");
  container.style.cssText = "position: fixed; bottom: 4rem; right: 4rem;";
  await using screen = await render(noticeRow("40rem", script), { container });
  const details = screen.getByRole("button", { name: "Show details" });
  await userEvent.hover(details);
  const popup = page.getByLabelText("Notice details");
  await expect.element(popup).toBeVisible();

  // A positioner sized to the unscrolled text flips beside the button and covers it.
  await vi.waitFor(() => {
    const gap =
      details.element().getBoundingClientRect().top -
      popup.element().getBoundingClientRect().bottom;
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThan(8);
  });
});

it("gives a cut title and description one details button between them", async () => {
  await using screen = await render(
    <div style={{ width: 260 }}>
      <ComposerBannerStack
        items={[
          {
            ...notice("A long title that cannot fit on one line of this narrow composer"),
            description: "And a description that is cut as well, because the row is narrow",
          },
        ]}
      />
    </div>,
  );
  await expect
    .element(screen.getByRole("button", { name: /^Show full title/ }))
    .toBeInTheDocument();
  expect(screen.container.querySelectorAll("[data-slot=popover-trigger]")).toHaveLength(1);
});

it("wraps a notice that must be read whole instead of cutting it", async () => {
  const description = "Your message is not sent. Choose another AI tool, or send it Unmasked.";
  await using screen = await render(
    <div style={{ width: 260 }}>
      <ComposerBannerStack
        items={[
          {
            ...notice("Replay (dev) cannot be used in a Masked or Redacted chat on this computer."),
            description,
            wrap: true,
          },
        ]}
      />
    </div>,
  );
  const text = screen.getByText(description).element() as HTMLElement;
  expect(getComputedStyle(text).whiteSpace).not.toBe("nowrap");
  const range = document.createRange();
  range.selectNodeContents(text);
  expect(range.getBoundingClientRect().width).toBeLessThanOrEqual(260);
  expect(screen.container.querySelector("[data-slot=popover-trigger]")).toBeNull();
});
