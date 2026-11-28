import type { Entity, EntityKind, EntityList } from "@second-self/shared";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, TextInput, View } from "react-native";
import { api, OfflineError } from "../lib/api";
import { dayText } from "../lib/when";
import { fonts, size, useTheme } from "../theme";
import { Choices, Notice } from "../ui/controls";
import { Screen, ScreenTitle } from "../ui/Shell";
import { T } from "../ui/Text";

export const KIND_CHOICES: { value: EntityKind; label: string }[] = [
  { value: "person", label: "People" },
  { value: "place", label: "Places" },
  { value: "project", label: "Projects" },
  { value: "interest", label: "Interests" },
];

export const KIND_WORDS: Record<EntityKind, string> = { person: "Person", place: "Place", project: "Project", interest: "Interest" };

const NONE_YET: Record<EntityKind, string> = {
  person: "No one has come up in your entries yet.",
  place: "No places have come up in your entries yet.",
  project: "No projects have come up in your entries yet.",
  interest: "No interests have come up in your entries yet.",
};

export function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** "Came up 5 times, last yesterday." */
export function seenText(entity: Pick<Entity, "mention_count" | "last_seen_on">): string {
  const times = entity.mention_count === 1 ? "once" : `${entity.mention_count} times`;
  if (!entity.last_seen_on) return `Came up ${times}.`;
  const day = dayText(entity.last_seen_on);
  return `Came up ${times}, last ${/^(Today|Yesterday|Tomorrow)$/.test(day) ? day.toLowerCase() : `on ${day}`}.`;
}

/**
 * The people, places, projects and interests your entries mention, most
 * recently mentioned first. Each opens a sheet of what you have said.
 */
export function People() {
  const router = useRouter();
  const { colors } = useTheme();
  const [kind, setKind] = useState<EntityKind>("person");
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  const [entities, setEntities] = useState<Entity[] | null>(null);
  const [shown, setShown] = useState({ kind, query: "" });
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async (which: EntityKind, text: string) => {
    try {
      const search = text ? `&q=${encodeURIComponent(text)}` : "";
      const list = await api<EntityList>(`/api/entities?kind=${which}${search}`);
      setEntities(list.entities);
      setShown({ kind: which, query: text });
      setProblem(null);
    } catch (error) {
      setProblem(error instanceof OfflineError ? "No connection. This list will load when you're back online." : "This list couldn't be loaded.");
    }
  }, []);

  // The latest of each, for the two triggers below to read without re-running on the other's change.
  const latest = useRef({ kind, query });
  latest.current = { kind, query };

  // On arriving, and on changing the kind: load straight away.
  useFocusEffect(
    useCallback(() => {
      void load(kind, latest.current.query.trim());
    }, [load, kind]),
  );

  // While typing: wait for a pause.
  const typed = useRef(false);
  useEffect(() => {
    if (!typed.current) {
      typed.current = true;
      return;
    }
    const timer = setTimeout(() => void load(latest.current.kind, query.trim()), 300);
    return () => clearTimeout(timer);
  }, [load, query]);

  return (
    <Screen>
      <ScreenTitle>{KIND_CHOICES.find((choice) => choice.value === kind)!.label}</ScreenTitle>
      <View style={{ marginLeft: -10 }}>
        <Choices small label="What to list" options={KIND_CHOICES} value={kind} onChange={setKind} />
      </View>
      <TextInput
        accessibilityLabel="Find by name"
        placeholder="Find by name"
        placeholderTextColor={colors.inkSoft}
        autoCapitalize="none"
        autoCorrect={false}
        clearButtonMode="while-editing"
        value={query}
        onChangeText={setQuery}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={{ marginTop: 18, paddingTop: 6, paddingBottom: focused ? 7 : 8, borderBottomWidth: focused ? 2 : 1, borderColor: focused ? colors.ink : colors.line, color: colors.ink, fontFamily: fonts.regular, fontSize: size.lead }}
      />

      {problem && (
        <Notice style={{ marginTop: 16 }}>
          <T variant="small">{problem}</T>
        </Notice>
      )}

      {entities && entities.length === 0 && (
        <T soft testID="people-empty" style={{ marginTop: 24 }}>
          {shown.query ? `Nothing here is called "${shown.query}".` : NONE_YET[shown.kind]}
        </T>
      )}

      <View style={{ marginTop: 8 }}>
        {entities?.map((entity, index) => (
          <Pressable
            key={entity.id}
            accessibilityRole="link"
            testID="entity-row"
            onPress={() => router.navigate(`/people/${entity.id}`)}
            style={({ pressed }) => ({ paddingVertical: 16, borderTopWidth: index === 0 ? 0 : 1, borderColor: colors.line, opacity: pressed ? 0.7 : 1 })}
          >
            <View style={{ flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", columnGap: 10 }}>
              <T variant="lead" weight="medium" testID="entity-name">
                {entity.name}
              </T>
              {entity.relation && <T soft>{entity.relation}</T>}
            </View>
            <T variant="small" soft style={{ marginTop: 2 }}>
              {seenText(entity)}
              {entity.aliases.length > 0 ? ` Also called ${entity.aliases.join(", ")}.` : ""}
            </T>
          </Pressable>
        ))}
      </View>
    </Screen>
  );
}
