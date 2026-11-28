import type { SuggestionList } from "@second-self/shared";
import { useEffect, useState } from "react";
import { api } from "./api";

// How many suggestions are waiting, shared by the navigation and the screens
// so the number is the same everywhere and changes the moment you decide one.

let count = 0;
const listeners = new Set<(count: number) => void>();

export function setInboxCount(next: number) {
  if (next === count) return;
  count = next;
  listeners.forEach((listener) => listener(count));
}

/** Asks the journal. Quietly keeps the last known number when it cannot be reached. */
export async function refreshInboxCount(): Promise<void> {
  try {
    setInboxCount((await api<SuggestionList>("/api/suggestions?limit=1")).pending_count);
  } catch {
    // Offline, or signed out: keep what was last known.
  }
}

export function useInboxCount(): number {
  const [value, setValue] = useState(count);
  useEffect(() => {
    setValue(count);
    listeners.add(setValue);
    return () => void listeners.delete(setValue);
  }, []);
  return value;
}
