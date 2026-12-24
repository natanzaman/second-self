import type { Wall as WallPage, WallItem } from "@second-self/shared";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useWindowDimensions, View } from "react-native";
import { api, OfflineError } from "../../lib/api";
import { byMonth, columnsFor, joined } from "../../lib/wall";
import { Button, Choices, LinkText, Notice } from "../../ui/controls";
import { Screen, ScreenTitle, useGo, useWide } from "../../ui/Shell";
import { T } from "../../ui/Text";
import { Tile, type Moves } from "./Tile";

type Kind = "all" | WallItem["kind"];
const GAP = 10;

const address = (kind: Kind, cursor: string | null) => {
  const query = [kind !== "all" && `kind=${kind}`, cursor && `cursor=${encodeURIComponent(cursor)}`].filter(Boolean).join("&");
  return `/api/wall${query ? `?${query}` : ""}`;
};

/** Every photographed page and film, by month. */
export function Wall() {
  const go = useGo();
  const router = useRouter();
  const wide = useWide();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const [kind, setKind] = useState<Kind>("all");
  const [items, setItems] = useState<WallItem[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [width, setWidth] = useState(0);
  const moves = useRef<Moves>(new Set()).current;
  // How many pages are on screen, and which answer still counts.
  const pages = useRef(1);
  const ticket = useRef(0);

  const load = useCallback(async () => {
    const mine = ++ticket.current;
    setLoadingMore(false);
    try {
      // Coming back keeps however much of the wall was already on screen.
      let all: WallItem[] = [];
      let next: string | null = null;
      for (let page = 0; page < pages.current; page += 1) {
        const read: WallPage = await api<WallPage>(address(kind, next));
        if (mine !== ticket.current) return;
        all = joined(all, read.items);
        next = read.next_cursor;
        if (!next) break;
      }
      setItems(all);
      setCursor(next);
      setProblem(null);
    } catch (error) {
      if (mine === ticket.current) setProblem(error instanceof OfflineError ? "No connection. The wall will load when you're back online." : "The wall couldn't be loaded.");
    }
  }, [kind]);
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  async function more() {
    if (!cursor || loadingMore) return;
    const mine = ++ticket.current;
    setLoadingMore(true);
    try {
      const read = await api<WallPage>(address(kind, cursor));
      if (mine !== ticket.current) return;
      pages.current += 1;
      setItems((current) => joined(current ?? [], read.items));
      setCursor(read.next_cursor);
      setProblem(null);
    } catch {
      if (mine === ticket.current) setProblem("Earlier ones couldn't be loaded. Check your connection.");
    } finally {
      if (mine === ticket.current) setLoadingMore(false);
    }
  }

  function show(next: Kind) {
    if (next === kind) return;
    ticket.current += 1;
    pages.current = 1;
    setItems(null);
    setCursor(null);
    setProblem(null);
    setKind(next);
  }

  // The tiles still waiting look again when the wall is scrolled or the window changes.
  const moved = useCallback(() => {
    for (const look of [...moves]) look();
  }, [moves]);
  useEffect(moved, [moved, windowWidth, windowHeight, width]);

  const months = useMemo(() => byMonth(items ?? []), [items]);
  const columns = columnsFor(width);
  const tile = Math.floor((width - GAP * (columns - 1)) / columns);

  return (
    <Screen onScroll={moved} scrollEventThrottle={100} contentContainerStyle={wide ? { maxWidth: 1096 } : undefined}>
      <LinkText variant="small" soft label="Back to look back" onPress={() => go("/look-back")} style={{ alignSelf: "flex-start", marginBottom: 24 }} />
      <ScreenTitle>Pages and films</ScreenTitle>
      {/* Its words line up with the rest of the page. */}
      <View style={{ marginLeft: -10 }}>
        <Choices
          small
          label="What to show"
          value={kind}
          onChange={show}
          options={[
            { value: "all", label: "All" },
            { value: "image", label: "Pages" },
            { value: "video", label: "Films" },
          ]}
        />
      </View>
      {problem && (
        <Notice style={{ marginTop: 16 }}>
          <T variant="small">{problem}</T>
        </Notice>
      )}
      {items?.length === 0 && (
        <T soft testID="wall-empty" style={{ marginTop: 28 }}>
          {kind === "all" ? "Pages you photograph and films you make will hang here." : kind === "image" ? "No photographed pages yet." : "No films yet."}
        </T>
      )}
      <View onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
        {width > 0 &&
          months.map((month) => (
            <View key={month.month} testID="wall-month" style={{ marginTop: 28 }}>
              <T accessibilityRole="header" variant="lead" weight="bold" style={{ marginBottom: 12 }}>
                {month.title}
              </T>
              <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: GAP, rowGap: 14 }}>
                {month.items.map((item) => (
                  <Tile key={item.input_id} item={item} width={tile} moves={moves} onOpen={() => router.navigate(`/entries/${item.entry.id}`)} />
                ))}
              </View>
            </View>
          ))}
      </View>
      {cursor && <Button quiet testID="wall-more" label="Show earlier ones" disabled={loadingMore} onPress={() => void more()} style={{ marginTop: 28 }} />}
    </Screen>
  );
}
