import type { Entity, EntityList, EntryKind } from "@second-self/shared";
import { ENTRY_KINDS } from "@second-self/shared/values";
import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { api, OfflineError } from "../lib/api";
import { filterSummary, KIND_LABELS, NO_FILTERS, type SearchFilters, type When } from "../lib/searchFilters";
import { useTheme } from "../theme";
import { Choices, Field, LinkText } from "../ui/controls";
import { DateInput } from "../ui/pickers";
import { T } from "../ui/Text";

const KINDS: { value: EntryKind | "any"; label: string }[] = [{ value: "any", label: "Any" }, ...ENTRY_KINDS.map((kind) => ({ value: kind, label: KIND_LABELS[kind] }))];

const WHENS: { value: When; label: string }[] = [
  { value: "any", label: "Any time" },
  { value: "month", label: "This month" },
  { value: "year", label: "This year" },
  { value: "dates", label: "Two dates" },
];

/** The two dates share a line on a phone. */
const DAY = { flexGrow: 1, flexBasis: 150, maxWidth: 220 } as const;

/** How many names are offered at once. */
const OFFERED = 8;

interface Props {
  filters: SearchFilters;
  /** What the chosen person or thing is called, once known. */
  name: string | null;
  onChange(filters: SearchFilters, name: string | null): void;
}

/** The filters under the search field, folded behind one line that says what is on. */
export function SearchFilterPanel({ filters, name, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const summary = filterSummary(filters, name);
  const change = (changes: Partial<SearchFilters>) => onChange({ ...filters, ...changes }, name);

  return (
    <View style={{ paddingBottom: open ? 20 : 0, marginBottom: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", columnGap: 14 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={summary ? `Filter: ${summary}` : "Filter"}
          accessibilityState={{ expanded: open }}
          // accessibilityState alone does not reach the browser.
          aria-expanded={open}
          testID="search-filter"
          onPress={() => setOpen(!open)}
          style={({ pressed }) => ({ flexShrink: 1, minHeight: 44, flexDirection: "row", alignItems: "center", columnGap: 8, opacity: pressed ? 0.7 : 1 })}
        >
          <T variant="small" weight="semibold">
            Filter
          </T>
          {summary !== "" && (
            <T variant="small" testID="search-filter-on" style={{ flexShrink: 1 }}>
              {summary}
            </T>
          )}
          <T variant="small" soft>
            {open ? "−" : "+"}
          </T>
        </Pressable>
        {summary !== "" && <LinkText variant="small" label="Clear" accessibilityLabel="Clear the filter" testID="search-filter-clear" onPress={() => onChange(NO_FILTERS, null)} />}
      </View>

      {open && (
        <View testID="search-filter-panel" style={{ gap: 16 }}>
          <View style={{ marginLeft: -10, gap: 4 }}>
            <Choices small label="Kind of entry" options={KINDS} value={filters.kind ?? "any"} onChange={(kind) => change({ kind: kind === "any" ? null : kind })} />
            <Choices small label="When" options={WHENS} value={filters.when} onChange={(when) => change({ when })} />
          </View>
          {filters.when === "dates" && (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16 }}>
              <View style={DAY}>
                <DateInput optional label="From" value={filters.from} onChange={(from) => change({ from })} />
              </View>
              <View style={DAY}>
                <DateInput optional label="To" value={filters.to} onChange={(to) => change({ to })} />
              </View>
            </View>
          )}
          {filters.entity ? (
            <View style={{ flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", columnGap: 12 }}>
              <T variant="small" weight="semibold">
                Who or what
              </T>
              <T testID="search-filter-name">{name ?? "One name"}</T>
              <LinkText variant="small" label="Remove" accessibilityLabel={`Stop looking only for ${name ?? "this name"}`} onPress={() => onChange({ ...filters, entity: null }, null)} />
            </View>
          ) : (
            <NamePicker onPick={(entity) => onChange({ ...filters, entity: entity.id }, entity.name)} />
          )}
        </View>
      )}
    </View>
  );
}

/** Finds a person, place, project or interest by name; the most recently mentioned ones before anything is typed. */
function NamePicker({ onPick }: { onPick(entity: Entity): void }) {
  const { colors, radius } = useTheme();
  const [text, setText] = useState("");
  const [found, setFound] = useState<{ query: string; entities: Entity[] } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    const query = text.trim();
    let cancelled = false;
    const timer = setTimeout(
      async () => {
        try {
          const list = await api<EntityList>(`/api/entities${query ? `?q=${encodeURIComponent(query)}` : ""}`);
          if (cancelled) return;
          setFound({ query, entities: list.entities.slice(0, OFFERED) });
          setProblem(null);
        } catch (error) {
          if (!cancelled) setProblem(error instanceof OfflineError ? "No connection. Names will load when you're back online." : "The names couldn't be loaded.");
        }
      },
      query ? 300 : 0,
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [text]);

  return (
    <View style={{ gap: 10 }}>
      <Field label="Who or what" placeholder="A name" autoCapitalize="none" autoCorrect={false} clearButtonMode="while-editing" value={text} onChangeText={setText} />
      {problem ? (
        <T variant="small" soft accessibilityLiveRegion="polite">
          {problem}
        </T>
      ) : found && found.entities.length === 0 ? (
        <T variant="small" soft accessibilityLiveRegion="polite">
          {found.query ? `Nothing here is called "${found.query}".` : "No names have come up in your entries yet."}
        </T>
      ) : (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {found?.entities.map((entity) => (
            <Pressable
              key={entity.id}
              accessibilityRole="button"
              accessibilityLabel={`Only ${entity.name}`}
              testID="search-filter-offer"
              onPress={() => onPick(entity)}
              style={({ pressed }) => ({ minHeight: 44, justifyContent: "center", paddingHorizontal: 14, borderWidth: 1.5, borderColor: colors.line, borderRadius: radius.button, opacity: pressed ? 0.7 : 1 })}
            >
              <T variant="small" weight="medium">
                {entity.name}
              </T>
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}
