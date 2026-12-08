import { InfoIcon } from "lucide-react";
import { expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { ComposerBanner } from "./ComposerBanner";
import { ComposerBannerStack, type ComposerBannerStackItem } from "./ComposerBannerStack";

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
