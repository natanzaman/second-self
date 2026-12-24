import type { BookRange } from "@second-self/shared";
import { api, OfflineError } from "./api";
import { bookPath } from "./book";

export const openBookLabel = "Open the book";
export const openBookHint = "It opens in a new tab. Print it from there, or save it as a PDF.";

/**
 * Opens the book in a tab of its own. The tab has to be opened during the
 * press or the browser blocks it, so it waits empty while the journal is asked
 * whether there is a book for these days, and closes again if there is not.
 */
export async function openBook(range: BookRange): Promise<void> {
  const path = bookPath(range);
  const tab = window.open("", "_blank");
  if (!tab) throw new Error("The browser stopped the new tab. Allow pop-ups for the journal and try again.");
  try {
    const asked = new AbortController();
    const reply = await fetch(path, { credentials: "same-origin", signal: asked.signal }).catch(() => {
      throw new OfflineError();
    });
    // The tab reads the book itself; only whether there is one was wanted here.
    asked.abort();
    // Asked again the usual way, which says what is wrong or that you are signed out.
    if (!reply.ok) await api(path);
    if (tab.closed) return;
    tab.opener = null;
    tab.location.replace(path);
  } catch (error) {
    tab.close();
    throw error;
  }
}
