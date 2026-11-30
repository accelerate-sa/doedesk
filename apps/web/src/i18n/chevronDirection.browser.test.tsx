import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { expect, it } from "vite-plus/test";

import "../index.css";
import { render } from "../../test/render";

it("turns reading-direction chevrons in right-to-left text, leaving a component's own rotation", async () => {
  await using screen = await render(
    <div dir="rtl">
      <ChevronRightIcon data-testid="closed" />
      <ChevronLeftIcon data-testid="back" />
      <ChevronRightIcon data-testid="open" className="rotate-90" />
      <ChevronRightIcon data-testid="handled" className="rtl:rotate-180" />
      <div dir="ltr">
        <ChevronRightIcon data-testid="island" />
      </div>
    </div>,
    { router: false },
  );
  const rotate = (id: string) => getComputedStyle(screen.getByTestId(id).element()).rotate;
  expect(rotate("closed")).toBe("180deg");
  expect(rotate("back")).toBe("180deg");
  expect(rotate("open")).toBe("90deg");
  expect(rotate("handled")).toBe("180deg");
  expect(rotate("island")).toBe("none");
});
