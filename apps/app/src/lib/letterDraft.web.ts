import type { DraftStore } from "./draftKeeper";

// The same place lib/storage.web.ts kept it, so a draft from before is still found.
const KEY = "second-self:letter-draft";

/** The unsent letter, kept in this browser. */
export const letterDraft: DraftStore = {
  async read() {
    try {
      return localStorage.getItem(KEY);
    } catch {
      return null; // No storage in this window, so nothing was kept either.
    }
  },
  async keep(text) {
    try {
      localStorage.setItem(KEY, text);
      return true;
    } catch {
      return false;
    }
  },
  async remove() {
    try {
      localStorage.removeItem(KEY);
    } catch {
      // Nothing to remove.
    }
  },
};
