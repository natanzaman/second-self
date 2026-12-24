import type { Echo, EchoList, Entry } from "@second-self/shared";
import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { api } from "../../lib/api";
import { dayAndMonth } from "../../lib/dates";
import { Section } from "../../ui/Shell";
import { T } from "../../ui/Text";
import { usePushOnce } from "../../ui/usePushOnce";

/** Passages of other days close to something in this entry. Nothing shows when there are none, or they cannot be read. */
export function Echoes({ entry }: { entry: Pick<Entry, "id" | "status"> }) {
  const push = usePushOnce();
  const [found, setFound] = useState<{ id: number; echoes: Echo[] } | null>(null);

  useEffect(() => {
    // Its moments are being replaced, or are not there yet.
    if (entry.status !== "ready") return setFound(null);
    let alive = true;
    api<EchoList>(`/api/entries/${entry.id}/echoes`)
      .then(({ echoes }) => alive && setFound({ id: entry.id, echoes }))
      .catch(() => alive && setFound(null));
    return () => {
      alive = false;
    };
  }, [entry.id, entry.status]);

  if (!found || found.id !== entry.id || found.echoes.length === 0) return null;
  return (
    <Section title="Echoes">
      <T variant="small" soft>
        Other days you said something like this.
      </T>
      <View style={{ gap: 20, marginTop: 16 }}>
        {found.echoes.map((echo) => (
          <Pressable
            key={echo.entry.id}
            testID="echo"
            accessibilityRole="link"
            // Pushed, so Back returns to this entry rather than replacing it.
            onPress={() => push(`/entries/${echo.entry.id}?moment=${echo.moment.id}`)}
            style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
          >
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: 10 }}>
              <T variant="small" weight="semibold">
                {dayAndMonth(echo.entry.occurred_on)}
              </T>
              {echo.moment.label && (
                <T variant="small" soft>
                  {echo.moment.label}
                </T>
              )}
            </View>
            <T variant="readingSmall" numberOfLines={3} style={{ marginTop: 5 }}>
              {echo.moment.text}
            </T>
          </Pressable>
        ))}
      </View>
    </Section>
  );
}
