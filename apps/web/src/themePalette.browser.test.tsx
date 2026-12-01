import { converter } from "culori/fn";
import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../test/render";
import { Button } from "./components/ui/button";
import { refreshTheme } from "./hooks/useTheme";
import { DOEDESK_THEME, getThemeColorsForMode } from "./themePalette";

const toRgb = converter("rgb");

function channels(color: string): number[] {
  const rgb = toRgb(color)!;
  return [rgb.r, rgb.g, rgb.b].map((channel) => Math.round(channel * 255));
}

it("paints DoeDesk's accent, not T3 Code's blue, when the standard theme is stored", async () => {
  window.localStorage.setItem("t3code:theme", "system");
  refreshTheme();
  using _theme = {
    [Symbol.dispose]: () => {
      window.localStorage.removeItem("t3code:theme");
      refreshTheme();
    },
  };
  await using screen = await render(
    <>
      <Button>Continue</Button>
      <a className="text-info-foreground" href="#terms">
        Terms
      </a>
    </>,
  );

  const root = document.documentElement;
  const appearance = root.classList.contains("dark") ? "dark" : "light";
  const accent = channels(getThemeColorsForMode(DOEDESK_THEME, appearance)!.accent);
  expect(root.dataset.themeId).toBe(DOEDESK_THEME.id);
  const button = screen.getByRole("button", { name: "Continue" }).element();
  expect(channels(getComputedStyle(button).backgroundColor)).toEqual(accent);
  const link = screen.getByRole("link", { name: "Terms" }).element();
  expect(channels(getComputedStyle(link).color)).toEqual(accent);
});
