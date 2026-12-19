import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../test/render";
import { Button } from "./components/ui/button";
import { refreshTheme } from "./hooks/useTheme";
import { DOEDESK_THEME, getThemeColorsForMode, themeColorToHex } from "./themePalette";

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
  const accent = themeColorToHex(getThemeColorsForMode(DOEDESK_THEME, appearance)!.accent);
  expect(accent).not.toBeNull();
  expect(root.dataset.themeId).toBe(DOEDESK_THEME.id);
  const button = screen.getByRole("button", { name: "Continue" }).element();
  expect(themeColorToHex(getComputedStyle(button).backgroundColor)).toBe(accent);
  const link = screen.getByRole("link", { name: "Terms" }).element();
  expect(themeColorToHex(getComputedStyle(link).color)).toBe(accent);
});
