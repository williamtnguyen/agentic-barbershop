/**
 * Light or dark, chosen on the pull-down shop card and kept on this device. Light unless
 * dark was chosen: the phone's own setting doesn't count. Dark sets data-theme="dark" on
 * <html>, which index.css and the `dark:` variant follow. index.html applies a saved choice
 * before the first paint.
 */
import { useSyncExternalStore } from "react";

export type Theme = "light" | "dark";

export const THEME_KEY = "theme";

/** The browser bar's color for each (index.html's theme-color tag starts light). */
const BAR = { light: "#f8f8f9", dark: "#1a1715" };

export function loadTheme(): Theme {
  try {
    return localStorage.getItem(THEME_KEY) === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

export function applyTheme(theme: Theme) {
  const root = document.documentElement;
  if (theme === "dark") root.dataset.theme = "dark";
  else delete root.dataset.theme;
  document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.setAttribute("content", BAR[theme]);
}

export function saveTheme(theme: Theme) {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // Private mode or blocked storage: the choice lasts until the page closes.
  }
  applyTheme(theme);
}

/** The theme showing now, kept up to date: for drawings (a canvas) that use its colours. */
export function useShownTheme(): Theme {
  return useSyncExternalStore(
    (changed) => {
      const watch = new MutationObserver(changed);
      watch.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
      return () => watch.disconnect();
    },
    () => (document.documentElement.dataset.theme === "dark" ? "dark" : "light"),
    () => "light",
  );
}
