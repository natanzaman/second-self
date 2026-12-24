import type { SearchResponse, SearchResult } from "@second-self/shared";
import { useLocalSearchParams, useNavigation, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, TextInput, View } from "react-native";
import { api, ApiError, OfflineError } from "../lib/api";
import { dayAndMonth, duration, today, weekday } from "../lib/dates";
import { addressKey, addressMoved, addressOf, anyFilter, filtersFrom, oneOf, searchPath, statusText, type SearchFilters } from "../lib/searchFilters";
import { size, useTheme } from "../theme";
import { Screen } from "../ui/Shell";
import { Mark, T } from "../ui/Text";
import { SearchFilterPanel } from "./SearchFilters";

export function Search() {
  const router = useRouter();
  const navigation = useNavigation<{ setParams(params: object): void }>();
  const { colors, fonts } = useTheme();
  const params = useLocalSearchParams<Record<keyof ReturnType<typeof addressOf>, string>>();
  const [query, setQuery] = useState(oneOf(params.q));
  const [filters, setFilters] = useState(() => filtersFrom(params));
  const [name, setName] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const [results, setResults] = useState<SearchResult[] | null>(null);
  /** What the results on the screen are for. */
  const [shown, setShown] = useState<{ query: string; filtered: boolean } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const here = addressKey(params);
  const ours = useRef([here]);

  // Keeps the search in the address, so a reload or a shared link finds it again.
  const keep = useCallback(
    (query: string, filters: SearchFilters) => {
      const next = addressOf(query, filters);
      const key = addressKey(next);
      if (ours.current.at(-1) === key) return;
      ours.current.push(key);
      // This screen's own address, even when another one has been opened meanwhile.
      navigation.setParams(next);
    },
    [navigation],
  );

  // A link can bring another search while this one is open.
  useEffect(() => {
    const moved = addressMoved(ours.current, here);
    ours.current = moved.ours;
    if (moved.does === "restore") keep(query, filters);
    if (moved.does !== "follow") return;
    setQuery(oneOf(params.q));
    setFilters(filtersFrom(params));
    setName(null);
    // Only a change of address counts here, not of what is typed.
  }, [here]);

  useEffect(() => {
    const path = searchPath(query, filters, today());
    if (!path) {
      setResults(null);
      setShown(null);
      setProblem(null);
      keep(query, filters);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const data = await api<SearchResponse>(path);
        if (cancelled) return;
        setResults(data.results);
        setShown({ query: query.trim(), filtered: anyFilter(filters) });
        // The address holds only its number; the journal says what it is called now.
        if (data.entity) setName(data.entity.name);
        setProblem(null);
        keep(query, filters);
      } catch (error) {
        if (cancelled) return;
        const refused = error instanceof ApiError && error.status === 422;
        setProblem(error instanceof OfflineError ? "No connection. Search needs the journal to be reachable." : refused ? error.message : "Search didn't work. Try again.");
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, filters, keep]);

  const status = problem ?? statusText(results && shown ? { ...shown, count: results.length } : null);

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
      <T variant="small" soft accessibilityLiveRegion="polite" testID="search-status" style={{ marginTop: 10, minHeight: 19 }}>
        {status}
      </T>
      <SearchFilterPanel
        filters={filters}
        name={name}
        onChange={(next, called) => {
          setFilters(next);
          setName(called);
        }}
      />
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
          {/* Without words there is no passage to cut to, so a long moment shows its beginning. */}
          <T variant="readingSmall" testID="result-text" numberOfLines={shown?.query ? undefined : 4} style={{ marginTop: 4 }}>
            {result.highlight.map((piece, index) => (piece.hit ? <Mark key={index}>{piece.text}</Mark> : piece.text))}
          </T>
        </Pressable>
      ))}
    </Screen>
  );
}
