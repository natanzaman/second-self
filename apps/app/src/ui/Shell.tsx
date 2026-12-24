import { usePathname, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState, type ComponentRef, type ReactNode, type Ref } from "react";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, useWindowDimensions, View, type ScrollViewProps } from "react-native";
import { StatusBar } from "expo-status-bar";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { refreshInboxCount, useInboxCount } from "../lib/inbox";
import { inLookBack } from "../lib/lookBack";
import { useOutbox } from "../lib/outbox/useOutbox";
import { statusBarStyle } from "../looks";
import { displayType, size, space, useTheme } from "../theme";
import { Enter, Slide } from "./Motion";
import { enterTrigger, tabIndicatorX, tabWidth } from "./motionValues";
import { T } from "./Text";

// A phone has room for five tabs. Inbox is reached from Today, Search and Look back from the
// top of Timeline, and Settings from a link at the top of Capture and Today. A
// wide screen lists everything.
const TABS = [
  { href: "/", name: "Capture" },
  { href: "/today", name: "Today" },
  { href: "/tracks", name: "Tracks" },
  { href: "/timeline", name: "Timeline" },
  { href: "/people", name: "People" },
] as const;

const RAIL = [
  { href: "/", name: "Capture" },
  { href: "/today", name: "Today" },
  { href: "/inbox", name: "Inbox" },
  { href: "/tracks", name: "Tracks" },
  { href: "/timeline", name: "Timeline" },
  { href: "/look-back", name: "Look back" },
  { href: "/people", name: "People" },
  { href: "/memories", name: "Core memories" },
  { href: "/search", name: "Search" },
  { href: "/settings", name: "Settings" },
] as const;

/** The height of a skin's cover band below a phone's status bar. */
const COVER_BAND = 10;

/** The phone tab bar: the widest a tab gets, and the space between two. */
const TAB_MAX = 144;
const TAB_GAP = 4;

export function useWide(): boolean {
  return useWindowDimensions().width >= space.wide;
}

/** The places that live in the navigation, as opposed to an entry or a sheet opened on top of them. */
export type Place = "/" | "/today" | "/inbox" | "/tracks" | "/timeline" | "/look-back" | "/people" | "/memories" | "/search" | "/settings";

/**
 * Goes to one of the places. An entry or a sheet opens on top of the places;
 * going to a place from there closes what is on top first, so the app is never
 * holding a pile of screens you can no longer see.
 */
export function useGo(): (place: Place) => void {
  const router = useRouter();
  return useCallback(
    (place: Place) => {
      if (!router.canDismiss()) return router.navigate(place);
      // Close what is on top, then go: the second step waits for the first to
      // land, or the router works it out from where you no longer are.
      router.dismissAll();
      setTimeout(() => router.navigate(place), 0);
    },
    [router],
  );
}

/** The frame around every signed-in screen: tabs along the bottom on a phone, a rail on a wide screen. */
export function Shell({ children }: { children: ReactNode }) {
  const theme = useTheme();
  const { colors } = theme;
  // A journal skin's cover: around the page on a wide screen, a band across the top on a phone.
  const cover = colors.cover;
  const onCover = colors.onCover ?? colors.ink;
  const wide = useWide();
  const insets = useSafeAreaInsets();
  const pathname = usePathname();
  const go = useGo();
  const waiting = useOutbox().filter((item) => item.state !== "recording").length;
  const inbox = useInboxCount();

  // Keep the inbox count current: on arriving anywhere, and now and then while the app is open.
  useEffect(() => {
    void refreshInboxCount();
  }, [pathname]);
  useEffect(() => {
    const timer = setInterval(() => void refreshInboxCount(), 60_000);
    return () => clearInterval(timer);
  }, []);

  const [barWidth, setBarWidth] = useState(0);
  let currentTab = -1;

  const links = (wide ? RAIL : TABS).map((place, index) => {
    // On a phone the inbox lives under Today and Search and Look back under Timeline, so that is where you are when one is open.
    const current =
      place.href === "/"
        ? pathname === "/"
        : pathname.startsWith(place.href) || (place.href === "/look-back" && inLookBack(pathname)) || (!wide && ((place.href === "/today" && pathname.startsWith("/inbox")) || (place.href === "/timeline" && (pathname.startsWith("/search") || inLookBack(pathname)))));
    if (current) currentTab = index;
    const sending = place.href === "/" ? waiting : 0;
    const suggested = place.href === (wide ? "/inbox" : "/today") ? inbox : 0;
    const count = sending || suggested;
    return (
      <Pressable
        key={place.href}
        accessibilityRole="link"
        accessibilityState={{ selected: current }}
        accessibilityLabel={sending ? `${place.name}, ${sending} waiting to be sent` : suggested ? `${place.name}, ${suggested} waiting in the inbox` : place.name}
        // On the web this is how a link says it is the page you are on.
        {...(Platform.OS === "web" && current ? { "aria-current": "page" } : null)}
        onPress={() => go(place.href)}
        style={({ pressed }) => [
          wide
            ? { paddingVertical: 9, paddingHorizontal: 12, borderRadius: 8, backgroundColor: current ? colors.paperRaised : "transparent", flexDirection: "row", alignItems: "center" }
            : { flex: 1, maxWidth: TAB_MAX, alignItems: "center", justifyContent: "center" },
          { opacity: pressed ? 0.6 : 1 },
        ]}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <T weight="medium" color={current ? colors.ink : wide && cover ? onCover : colors.inkSoft}>
            {place.name}
          </T>
          {count > 0 && (
            <View style={{ minWidth: 20, paddingHorizontal: 5, borderRadius: 16, backgroundColor: wide && cover && !current ? onCover : colors.ink, alignItems: "center" }}>
              <T style={{ fontSize: 12, lineHeight: 20 }} color={wide && cover && !current ? cover : colors.paper}>
                {count}
              </T>
            </View>
          )}
        </View>
      </Pressable>
    );
  });

  const indicatorWidth = tabWidth(TABS.length, barWidth, TAB_MAX, TAB_GAP) * 0.44;

  return (
    <View style={{ flex: 1, flexDirection: wide ? "row" : "column", backgroundColor: wide && cover ? cover : colors.paper }}>
      {wide && (
        <View
          accessibilityRole={Platform.OS === "web" ? ("navigation" as never) : undefined}
          // Marks the rail as lying on a skin's cover, so the browser draws the focus ring in the cover's text colour (index.html).
          {...(Platform.OS === "web" && cover ? ({ dataSet: { cover: "true" } } as object) : null)}
          style={{ width: space.railWidth, paddingVertical: 32, paddingHorizontal: 20, gap: 2, borderRightWidth: cover ? 0 : 1, borderColor: colors.line }}
        >
          <T weight="bold" color={cover ? onCover : colors.ink} style={{ fontSize: size.lead, letterSpacing: -0.2, marginBottom: 28, paddingLeft: 12 }}>
            Second Self
          </T>
          {links}
        </View>
      )}
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        {children}
        {!wide && cover && (
          <>
            <View testID="cover" pointerEvents="none" style={{ position: "absolute", top: 0, left: 0, right: 0, height: insets.top + COVER_BAND, backgroundColor: cover }} />
            {/* The band lies behind the status bar here, so its text follows the cover (the root layout's follows the paper). */}
            <StatusBar style={statusBarStyle(theme, true)} />
          </>
        )}
      </KeyboardAvoidingView>
      {!wide && (
        <View
          accessibilityRole={Platform.OS === "web" ? ("navigation" as never) : undefined}
          onLayout={(event) => setBarWidth(event.nativeEvent.layout.width)}
          style={{
            flexDirection: "row",
            justifyContent: "center",
            gap: TAB_GAP,
            height: space.navHeight + insets.bottom,
            paddingBottom: insets.bottom,
            backgroundColor: colors.paper,
            borderTopWidth: 1,
            borderColor: colors.line,
          }}
        >
          {links}
          {barWidth > 0 && currentTab >= 0 && (
            <Slide
              x={tabIndicatorX(currentTab, TABS.length, barWidth, TAB_MAX, TAB_GAP) - indicatorWidth / 2}
              span={barWidth}
              style={{ top: -1, width: indicatorWidth, height: 3, backgroundColor: colors.ink, borderBottomLeftRadius: 3, borderBottomRightRadius: 3 }}
            />
          )}
        </View>
      )}
    </View>
  );
}

/** The instance a ref to a ScrollView points at. */
export type ScrollHandle = ComponentRef<typeof ScrollView>;

/** A scrolling screen: one readable column, clear of the status bar. */
export function Screen({ children, contentContainerStyle, scrollRef, ...rest }: ScrollViewProps & { children: ReactNode; scrollRef?: Ref<ScrollHandle> }) {
  const wide = useWide();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const pathname = usePathname();
  // The path is the whole app's, so a screen lying under an entry hears of it too; it should not play again.
  const trigger = useRef(pathname);
  trigger.current = enterTrigger(trigger.current, pathname);
  // On a wide screen a skin's page lies on its cover; on a phone the cover is a band across the top.
  const onCover = wide && !!colors.cover;
  return (
    <ScrollView
      ref={scrollRef}
      keyboardShouldPersistTaps="handled"
      style={{ flex: 1, backgroundColor: onCover ? colors.cover : colors.paper }}
      {...rest}
      contentContainerStyle={[
        {
          flexGrow: 1,
          width: "100%",
          maxWidth: space.column + (wide ? 96 : 0),
          alignSelf: wide ? "flex-start" : "center",
          paddingTop: (wide ? 40 : 20) + insets.top + (!wide && colors.cover ? COVER_BAND : 0),
          paddingHorizontal: wide ? 48 : space.gutter,
          paddingBottom: wide ? 64 : 32,
        },
        onCover && { backgroundColor: colors.paper, marginVertical: 24, marginLeft: 8, borderRadius: 4 },
        contentContainerStyle,
      ]}
    >
      <Enter trigger={trigger.current} style={{ flexGrow: 1 }}>
        {children}
      </Enter>
    </ScrollView>
  );
}

export function ScreenTitle({ children }: { children: string }) {
  const theme = useTheme();
  return (
    <T accessibilityRole="header" weight="bold" style={[displayType(theme, { fontSize: size.h1, lineHeight: 36, letterSpacing: -0.64 }), { marginBottom: 10 }]}>
      {children}
    </T>
  );
}

/** A titled block separated by a rule, as on the settings and entry screens. */
export function Section({ title, children }: { title?: string; children: ReactNode }) {
  const { colors } = useTheme();
  return (
    <View style={{ paddingVertical: 28, borderTopWidth: 1, borderColor: colors.line }}>
      {title && (
        <T accessibilityRole="header" variant="lead" weight="bold" style={{ marginBottom: 14 }}>
          {title}
        </T>
      )}
      {children}
    </View>
  );
}
