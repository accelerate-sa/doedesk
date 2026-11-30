import { DirectionProvider } from "@base-ui/react/direction-provider";
import { expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { ActionControl } from "./DeidentifyControls";

// The bar under a value is drawn inside the document, which keeps its own direction (a
// left-to-right letter in an Arabic window); the bar is interface and must not follow it.
it("lays out the value bar in the interface's direction inside a left-to-right document", async () => {
  await using screen = await render(
    <DirectionProvider direction="rtl">
      <div dir="rtl">
        <div dir="ltr" data-testid="document">
          <ActionControl action="mask" onAction={() => {}} worded />
        </div>
      </div>
    </DirectionProvider>,
    { router: false },
  );
  const control = screen.container.querySelector<HTMLElement>(
    "[data-slot=deidentify-action-control]",
  )!;
  expect(getComputedStyle(control).direction).toBe("rtl");
  const [mask, , keep] = Array.from(control.querySelectorAll("button"));
  // Mask comes first, at the reading start: the right.
  expect(mask!.getBoundingClientRect().left).toBeGreaterThan(keep!.getBoundingClientRect().left);
});
