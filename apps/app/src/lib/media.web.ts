// Media in the browser: the API redirects to a short-lived private link, and
// the session cookie travels with the request, so the plain URL is enough.

function path(inputId: number, track?: "audio"): string {
  return `/api/inputs/${inputId}/media${track ? `?track=${track}` : ""}`;
}

/** A URL a player or image can load for this input, or null while it is being fetched. */
export function useMediaUrl(inputId: number, track?: "audio"): string | null {
  return path(inputId, track);
}

/** Downloads the original file exactly as it was captured. */
export async function openOriginal(inputId: number): Promise<void> {
  window.location.assign(`${path(inputId)}?download=1`);
}
