import type { SearchResponse, SearchResult } from "@second-self/shared";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Pressable, TextInput, View } from "react-native";
import { api, OfflineError } from "../lib/api";
import { dayAndMonth, duration, weekday } from "../lib/dates";
import { size, useTheme } from "../theme";
import { Screen } from "../ui/Shell";
import { Mark, T } from "../ui/Text";

export function Search() {
  const router = useRouter();
  const { colors, fonts } = useTheme();
  const params = useLocalSearchParams<{ q?: string }>();
  const [query, setQuery] = useState(params.q ?? "");
  const [focused, setFocused] = useState(false);
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [searched, setSearched] = useState("");
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setResults(null);
      setSearched("");
      setProblem(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const data = await api<SearchResponse>(`/api/search?q=${encodeURIComponent(trimmed)}`);
        if (cancelled) return;
        setResults(data.results);
        setSearched(trimmed);
        setProblem(null);
        // Keeps the search in the address, so a reload or a shared link finds it again.
        router.setParams({ q: trimmed });
      } catch (error) {
        if (!cancelled) setProblem(error instanceof OfflineError ? "No connection. Search needs the journal to be reachable." : "Search didn't work. Try again.");
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, router]);

  const status =
    problem ?? (results && searched ? (results.length === 0 ? `Nothing mentions "${searched}".` : `${results.length} ${results.length === 1 ? "moment" : "moments"}`) : "Words, names, or what a moment was about.");

  return (
    <Screen>
      <TextInput
        accessibilityLabel="Search your journal"
        placeholder="Search your journal"
        placeholderTextColor={colors.inkSoft}
        autoFocus
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="search"
        clearButtonMode="while-editing"
        value={query}
        onChangeText={setQuery}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={{
          paddingTop: 8,
          paddingBottom: focused ? 9 : 10,
          borderBottomWidth: focused ? 3 : 2,
          borderColor: colors.ink,
          color: colors.ink,
          fontFamily: fonts.medium,
          fontSize: size.h2,
          letterSpacing: -0.36,
        }}
      />
      <T variant="small" soft accessibilityLiveRegion="polite" testID="search-status" style={{ marginTop: 10, marginBottom: 12, minHeight: 19 }}>
        {status}
      </T>
      {results?.map((result) => (
        <Pressable
          key={result.id}
          accessibilityRole="link"
          testID="result"
          onPress={() => router.navigate(`/entries/${result.entry.id}?moment=${result.id}`)}
          style={({ pressed }) => ({ paddingVertical: 18, borderTopWidth: 1, borderColor: colors.line, opacity: pressed ? 0.7 : 1 })}
        >
          <View style={{ flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", columnGap: 10 }}>
            <T variant="small" weight="semibold">
              {weekday(result.entry.occurred_on)}, {dayAndMonth(result.entry.occurred_on)}
            </T>
            {result.start_ms != null && (
              <T variant="small" soft>
                at {duration(result.start_ms)}
              </T>
            )}
            {result.label && (
              <T variant="small" soft>
                {result.label}
              </T>
            )}
            {result.matched === "meaning" && (
              <T variant="small" soft>
                Similar in meaning
              </T>
            )}
          </View>
          <T variant="readingSmall" testID="result-text" style={{ marginTop: 4 }}>
            {result.highlight.map((piece, index) => (piece.hit ? <Mark key={index}>{piece.text}</Mark> : piece.text))}
          </T>
        </Pressable>
      ))}
    </Screen>
  );
}
