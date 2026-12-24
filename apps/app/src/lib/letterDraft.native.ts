import { File, Paths } from "expo-file-system";
import type { DraftStore } from "./draftKeeper";
import { getItem, removeItem } from "./storage.native";

// The unsent letter, in a file in the app's documents: the Keychain is for
// small values and may refuse a long letter. A new copy is written whole beside
// the old one before it takes its place, so a crash leaves at least one.

const KEPT = "letter-draft.json";
const NEXT = "letter-draft.next.json";
/** Where drafts were kept before (lib/storage, the Keychain). */
const OLD = "letter-draft";

const file = (name: string) => new File(Paths.document, name);

/** A save cut short after the old copy went, before the new one took its place. */
function finishMove() {
  if (!file(KEPT).exists && file(NEXT).exists) file(NEXT).moveSync(file(KEPT));
}

export const letterDraft: DraftStore = {
  async read() {
    finishMove();
    const kept = file(KEPT);
    return kept.exists ? await kept.text() : getItem(OLD);
  },
  async keep(text) {
    try {
      finishMove();
      const next = file(NEXT);
      if (next.exists) next.delete();
      next.create();
      await next.write(text);
      const kept = file(KEPT);
      if (kept.exists) kept.delete();
      next.moveSync(kept);
    } catch {
      return false;
    }
    await removeItem(OLD);
    return true;
  },
  async remove() {
    for (const name of [NEXT, KEPT]) {
      try {
        if (file(name).exists) file(name).delete();
      } catch {
        // Tried again with the next draft.
      }
    }
    await removeItem(OLD);
  },
};
