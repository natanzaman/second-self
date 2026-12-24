import type { Entry, EntryList } from "@second-self/shared";
import { useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { api, OfflineError } from "../../lib/api";
import { T } from "../../ui/Text";
import { EntryRow } from "../Timeline";

export function EntryRows({ entries }: { entries: Entry[] }) {
  const router = useRouter();
  return (
    <View style={{ gap: 24 }}>
      {entries.map((entry) => (
        <EntryRow key={entry.id} entry={entry} onOpen={() => router.navigate(`/entries/${entry.id}`)} />
      ))}
    </View>
  );
}

/**
 * One day's entries. Give it a `key` of the day. `initial` is what is already
 * known of it; it is read again when `version` changes (the screen was come
 * back to), so an entry archived meanwhile does not linger.
 */
export function DayEntries({ date, version, initial }: { date: string; version: number; initial?: Entry[] }) {
  const [entries, setEntries] = useState<Entry[] | null>(initial ?? null);
  const [problem, setProblem] = useState<string | null>(null);
  const known = useRef(initial ? version : null);

  useEffect(() => {
    if (known.current === version) return;
    let alive = true;
    api<EntryList>(`/api/entries?on=${date}&limit=100`)
      .then((list) => {
        if (!alive) return;
        known.current = version;
        setEntries(list.entries);
        setProblem(null);
      })
      .catch((error) => alive && setProblem(error instanceof OfflineError ? "No connection. This day will load when you're back online." : "This day couldn't be loaded."));
    return () => {
      alive = false;
    };
  }, [date, version]);

  if (entries && entries.length > 0) return <EntryRows entries={entries} />;
  return (
    <T variant="small" soft>
      {entries ? "Nothing is left on this day." : (problem ?? "Opening the day")}
    </T>
  );
}
