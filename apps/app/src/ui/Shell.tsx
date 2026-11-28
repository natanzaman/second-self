import { usePathname, useRouter } from "expo-router";
import type { ComponentRef, ReactNode, Ref } from "react";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, useWindowDimensions, View, type ScrollViewProps } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useOutbox } from "../lib/outbox/useOutbox";
import { fonts, size, space, useTheme } from "../theme";
import { T } from "./Text";

const PLACES = [
  { href: "/", name: "Capture" },
  { href: "/timeline", name: "Timeline" },
  { href: "/search", name: "Search" },
  { href: "/settings", name: "Settings" },
] as const;

export function useWide(): boolean {
  return useWindowDimensions().width >= space.wide;
}

/** The frame around every signed-in screen: tabs along the bottom on a phone, a rail on a wide screen. */
export function Shell({ children }: { children: ReactNode }) {
  const { colors } = useTheme();
  const wide = useWide();
  const insets = useSafeAreaInsets();
  const pathname = usePathname();
  const router = useRouter();
  const waiting = useOutbox().filter((item) => item.state !== "recording").length;

  const links = PLACES.map((place) => {
    const current = place.href === "/" ? pathname === "/" : pathname.startsWith(place.href);
    const count = place.href === "/" && waiting > 0 ? waiting : 0;
    return (
      <Pressable
        key={place.href}
        accessibilityRole="link"
        accessibilityState={{ selected: current }}
        accessibilityLabel={count ? `${place.name}, ${count} waiting to be sent` : place.name}
        onPress={() => router.navigate(place.href)}
        style={
          wide
            ? { paddingVertical: 9, paddingHorizontal: 12, borderRadius: 8, backgroundColor: current ? colors.paperRaised : "transparent", flexDirection: "row", alignItems: "center" }
            : { flex: 1, maxWidth: 144, alignItems: "center", justifyContent: "center" }
        }
      >
        {!wide && current && <View style={{ position: "absolute", top: -1, width: "44%", height: 3, backgroundColor: colors.ink, borderBottomLeftRadius: 3, borderBottomRightRadius: 3 }} />}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <T weight="medium" color={current ? colors.ink : colors.inkSoft}>
            {place.name}
          </T>
          {count > 0 && (
            <View style={{ minWidth: 20, paddingHorizontal: 5, borderRadius: 16, backgroundColor: colors.ink, alignItems: "center" }}>
              <T style={{ fontSize: 12, lineHeight: 20 }} color={colors.paper}>
                {count}
              </T>
            </View>
          )}
        </View>
      </Pressable>
    );
  });

  return (
    <View style={{ flex: 1, flexDirection: wide ? "row" : "column", backgroundColor: colors.paper }}>
      {wide && (
        <View accessibilityRole={Platform.OS === "web" ? ("navigation" as never) : undefined} style={{ width: space.railWidth, paddingVertical: 32, paddingHorizontal: 20, gap: 2, borderRightWidth: 1, borderColor: colors.line }}>
          <T weight="bold" style={{ fontSize: size.lead, letterSpacing: -0.2, marginBottom: 28, paddingLeft: 12 }}>
            Second Self
          </T>
          {links}
        </View>
      )}
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        {children}
      </KeyboardAvoidingView>
      {!wide && (
        <View
          accessibilityRole={Platform.OS === "web" ? ("navigation" as never) : undefined}
          style={{
            flexDirection: "row",
            justifyContent: "center",
            gap: 4,
            height: space.navHeight + insets.bottom,
            paddingBottom: insets.bottom,
            backgroundColor: colors.paper,
            borderTopWidth: 1,
            borderColor: colors.line,
          }}
        >
          {links}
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
  return (
    <ScrollView
      ref={scrollRef}
      keyboardShouldPersistTaps="handled"
      style={{ flex: 1, backgroundColor: colors.paper }}
      {...rest}
      contentContainerStyle={[
        {
          flexGrow: 1,
          width: "100%",
          maxWidth: space.column + (wide ? 96 : 0),
          alignSelf: wide ? "flex-start" : "center",
          paddingTop: (wide ? 40 : 20) + insets.top,
          paddingHorizontal: wide ? 48 : space.gutter,
          paddingBottom: wide ? 64 : 32,
        },
        contentContainerStyle,
      ]}
    >
      {children}
    </ScrollView>
  );
}

export function ScreenTitle({ children }: { children: string }) {
  return (
    <T accessibilityRole="header" weight="bold" style={{ fontSize: size.h1, lineHeight: 36, letterSpacing: -0.64, fontFamily: fonts.bold, marginBottom: 10 }}>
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
