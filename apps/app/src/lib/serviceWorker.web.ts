/**
 * Registers the service worker that keeps the installed web app opening with
 * no connection and receives files shared into it (public/sw.js). Done from
 * the app, not from a script in the page, so the page needs no inline script.
 */
export function registerServiceWorker(): void {
  if (__DEV__ || !("serviceWorker" in navigator)) return;
  const register = () => void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
}
