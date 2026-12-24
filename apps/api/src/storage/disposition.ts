/**
 * The Content-Disposition header for a file. A header holds plain characters
 * only, so the fallback name keeps printable ASCII and nothing that ends the
 * quoted string; the real name travels encoded in filename*.
 */
export function contentDisposition(disposition: "inline" | "attachment", filename: string): string {
  const fallback = filename.replace(/[^\x20-\x7e]|["\\]/g, "_");
  // Half of a surrogate pair (a name cut in the middle of an emoji) cannot be encoded.
  return `${disposition}; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(filename.toWellFormed())}`;
}
