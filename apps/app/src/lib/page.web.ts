import { focusRing, type Look } from "../looks";

/**
 * Puts the look's colours on the page behind the app and on the browser's own
 * bar (`theme-color`), so neither shows another look's colours. Done here
 * rather than in index.html, which may hold no scripts.
 */
export function showPage(look: Look): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.style.setProperty("--paper", look.colors.paper);
  root.style.setProperty("--ink", look.colors.ink);
  // The focus ring on a skin's cover (the wide screen's rail), where ink would not show.
  root.style.setProperty("--ring-on-cover", focusRing(look, true));
  root.style.colorScheme = look.dark ? "dark" : "light";
  document.body.style.background = look.colors.paper;
  // Both metas (the page's light and dark ones) take the same colour: the look decides, not the system.
  const bar = look.colors.cover ?? look.colors.paper;
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) meta.content = bar;
}
