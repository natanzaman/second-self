import type { MediaLink } from "@second-self/shared";
import * as Linking from "expo-linking";
import { useEffect, useState } from "react";
import { absoluteUrl, api } from "./api";

// Media on the phone: players and images cannot send the bearer token, so the
// app asks the API for a short-lived private link and hands that to them.

async function link(inputId: number, track?: "audio"): Promise<string> {
  const result = await api<MediaLink>(`/api/inputs/${inputId}/media/link${track ? `?track=${track}` : ""}`);
  return absoluteUrl(result.url);
}

/** A URL a player or image can load for this input, or null while it is being fetched. */
export function useMediaUrl(inputId: number, track?: "audio"): string | null {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setUrl(null);
    link(inputId, track)
      .then((next) => alive && setUrl(next))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [inputId, track]);

  return url;
}

/** Opens the original file exactly as it was captured. */
export async function openOriginal(inputId: number): Promise<void> {
  await Linking.openURL(await link(inputId));
}

/** A fresh private link to this input. It lasts minutes, so fetch one each time it is needed. */
export const mediaUrl = link;
