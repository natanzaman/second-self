import { View } from "react-native";
import { LinkText } from "../../ui/controls";
import { usePushOnce } from "../../ui/usePushOnce";

const PLACES = [
  { href: "/letters", name: "Letters to later" },
  { href: "/chapters", name: "Chapters" },
  { href: "/decisions", name: "Decisions" },
  { href: "/wall", name: "Pages and films" },
  { href: "/book", name: "Make a book" },
  { href: "/listen", name: "Listen back" },
] as const;

/** The other ways to look back, each on its own screen. */
export function Shelf() {
  const push = usePushOnce();
  return (
    <View accessibilityLabel="More ways to look back" style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 18, rowGap: 8, marginTop: 4, marginBottom: 24 }}>
      {PLACES.map((place) => (
        <LinkText key={place.href} variant="small" label={place.name} onPress={() => push(place.href)} />
      ))}
    </View>
  );
}
