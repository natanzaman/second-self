import { useEffect, useState } from "react";
import { Image, Pressable, ScrollView, View } from "react-native";
import type { PickedFile } from "../../lib/pick";
import { space, useTheme } from "../../theme";
import { CloseGlyph } from "../../ui/Key";

/** The pages photographed so far, each removable before saving. */
export function PageThumbs({ pages, onRemove }: { pages: PickedFile[]; onRemove(index: number): void }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 12, paddingVertical: 8, paddingHorizontal: space.gutter }}>
      {pages.map((page, index) => (
        <PageThumb key={`${page.name}-${page.lastModified ?? ""}-${index}`} page={page} onRemove={() => onRemove(index)} />
      ))}
    </ScrollView>
  );
}

function PageThumb({ page, onRemove }: { page: PickedFile; onRemove(): void }) {
  const { colors } = useTheme();
  const [uri, setUri] = useState<string | null>(page.uri ?? null);

  // The object URL is made in an effect, not during render: strict mode runs
  // render twice and would revoke a URL the image is still loading.
  useEffect(() => {
    if (!page.blob) return;
    const next = URL.createObjectURL(page.blob);
    setUri(next);
    return () => URL.revokeObjectURL(next);
  }, [page.blob]);

  return (
    <View style={{ width: 112, aspectRatio: 3 / 4, borderRadius: 6, overflow: "hidden", backgroundColor: colors.paperRaised, borderWidth: 1.5, borderColor: colors.line }}>
      {uri && <Image source={{ uri }} accessibilityLabel={`Page: ${page.name}`} resizeMode="cover" style={{ width: "100%", height: "100%" }} />}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Remove ${page.name}`}
        onPress={onRemove}
        hitSlop={8}
        style={{ position: "absolute", top: 5, right: 5, width: 28, height: 28, borderRadius: 14, backgroundColor: colors.ink, alignItems: "center", justifyContent: "center" }}
      >
        <CloseGlyph color={colors.paper} />
      </Pressable>
    </View>
  );
}
