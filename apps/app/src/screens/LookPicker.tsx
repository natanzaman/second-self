import { useEffect, useState } from "react";
import { Platform, Pressable, useColorScheme, View } from "react-native";
import { loadFonts } from "../lookFonts";
import { LOOKS, originalDark, originalLight, type Look } from "../looks";
import { displayType, useLooks, useTheme } from "../theme";
import { useWide } from "../ui/Shell";
import { T } from "../ui/Text";

const GROUPS: { title: string; looks: Look[] }[] = [
  { title: "Looks", looks: LOOKS.filter((look) => look.group !== "skin") },
  { title: "Journal skins", looks: LOOKS.filter((look) => look.group === "skin") },
];

/**
 * The "Look" choices in Settings. Each is drawn in itself: its name in its
 * own display face on its own paper, a row of its colours and its one line.
 * Choosing one applies it at once (once its faces have loaded) and keeps it on
 * this device.
 */
export function LookPicker() {
  const { current, pending, choose } = useLooks();
  const wide = useWide();
  const scheme = useColorScheme();
  const [, setFacesLoaded] = useState(false);

  // Only each look's display face, for its name here; a look's other faces load when it is chosen.
  useEffect(() => {
    let alive = true;
    void loadFonts(LOOKS.map((look) => look.fonts.display)).then(() => alive && setFacesLoaded(true));
    return () => {
      alive = false;
    };
  }, []);

  return (
    <View style={{ gap: 22 }}>
      {GROUPS.map((group) => (
        <View key={group.title} style={{ gap: 10 }}>
          <T variant="small" weight="semibold" soft>
            {group.title}
          </T>
          <View accessibilityRole="radiogroup" accessibilityLabel={group.title} style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
            {group.looks.map((look) => {
              const shown = look.id === "original" ? (scheme === "dark" ? originalDark : originalLight) : look;
              const selected = (pending ?? current) === look.id;
              return <Choice key={look.id} look={shown} selected={selected} loading={pending === look.id} wide={wide} onPress={() => choose(look.id)} />;
            })}
          </View>
        </View>
      ))}
    </View>
  );
}

function Choice({ look, selected, loading, wide, onPress }: { look: Look; selected: boolean; loading: boolean; wide: boolean; onPress(): void }) {
  const { colors, radius } = useTheme();
  const own = look.colors;
  const swatches = [own.paper, own.ink, own.accent, own.record, own.marker];
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={look.name}
      accessibilityHint={look.blurb}
      accessibilityState={{ checked: selected }}
      // The browser reads the chosen one from aria-checked; accessibilityState alone does not reach it.
      aria-checked={selected}
      testID={`look-${look.id}`}
      onPress={onPress}
      // In the browser Enter presses any pressable, but Space only a button: a radio takes Space too.
      {...(Platform.OS === "web"
        ? ({
            onKeyDown: (event: { key: string; preventDefault(): void }) => {
              if (event.key !== " " && event.key !== "Spacebar") return;
              event.preventDefault();
              onPress();
            },
          } as object)
        : null)}
      style={({ pressed }) => ({
        width: wide ? "48.5%" : "100%",
        minHeight: 44,
        paddingVertical: 14,
        paddingHorizontal: 16,
        gap: 8,
        borderRadius: Math.min(radius.card, 18),
        backgroundColor: own.paper,
        borderWidth: selected ? 2.5 : 1,
        borderColor: selected ? own.ink : colors.line,
        opacity: pressed ? 0.85 : 1,
      })}
    >
      <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 12 }}>
        <T numberOfLines={1} color={own.ink} style={[displayType(look, { fontSize: 26, lineHeight: 32, letterSpacing: -0.6 }), { flexShrink: 1 }]}>
          {look.name}
        </T>
        {(selected || loading) && (
          <T variant="small" weight="semibold" color={own.ink}>
            {loading ? "Loading" : "In use"}
          </T>
        )}
      </View>
      <View style={{ flexDirection: "row", gap: 6 }}>
        {swatches.map((swatch, index) => (
          <View key={index} style={{ width: 18, height: 18, borderRadius: 9, backgroundColor: swatch, borderWidth: 1, borderColor: own.line }} />
        ))}
        {own.cover && <View style={{ width: 30, height: 18, borderRadius: 3, backgroundColor: own.cover, marginLeft: 6 }} />}
      </View>
      <T variant="small" color={own.inkSoft}>
        {look.blurb}
      </T>
    </Pressable>
  );
}
