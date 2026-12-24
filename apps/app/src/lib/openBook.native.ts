import type { BookRange } from "@second-self/shared";
import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { absoluteUrl, api, authHeaders } from "./api";
import { bookPath } from "./book";

/** How a book's file in the cache folder is named; signing out clears them (thisDevice.native.ts). */
export const BOOK_PREFIX = "journal-";

export const openBookLabel = "Make the book";
export const openBookHint = "Print it or save it from the share sheet.";

/** Downloads the book with this phone's session, then opens the share sheet, as the export does. */
export async function openBook(range: BookRange): Promise<void> {
  const path = bookPath(range);
  const target = new File(Paths.cache, `${BOOK_PREFIX}${range.from}-to-${range.to}.html`);
  if (target.exists) target.delete();
  const file = await File.downloadFileAsync(absoluteUrl(path), target, { headers: authHeaders() }).catch(async (error: unknown) => {
    // The download only says it failed. Asked the usual way, the journal says why.
    await api(path);
    throw error;
  });
  await Sharing.shareAsync(file.uri, { mimeType: "text/html", dialogTitle: "Your book", UTI: "public.html" });
}
