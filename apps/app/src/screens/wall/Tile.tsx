import type { WallItem } from "@second-self/shared";
import { useCallback, useEffect, useRef, useState, type ComponentRef } from "react";
import { Animated, Dimensions, Image, Platform, Pressable, View } from "react-native";
import { duration, fromISODate } from "../../lib/dates";
import { useMediaUrl } from "../../lib/media";
import { isNear, tileLabel } from "../../lib/wall";
import { useTheme } from "../../theme";
import { useReducedMotion } from "../../ui/InkTrace";
import { T } from "../../ui/Text";
import { FilmStill } from "./FilmStill";

/** Tells the tiles that are still waiting that the wall has moved. */
export type Moves = Set<() => void>;

interface Props {
  item: WallItem;
  width: number;
  moves: Moves;
  onOpen(): void;
}

/** One page or film. Its picture is asked for once, when it first comes near the screen. */
export function Tile({ item, width, moves, onOpen }: Props) {
  const { colors, radius } = useTheme();
  const box = useRef<ComponentRef<typeof View>>(null);
  const [near, setNear] = useState(false);
  const [drawn, setDrawn] = useState(false);
  const [failed, setFailed] = useState(false);
  const film = item.kind === "video";

  const look = useCallback(() => {
    box.current?.measureInWindow((_x: number, y: number, _width: number, height: number) => {
      if (isNear(y, height, Dimensions.get("window").height)) setNear(true);
    });
  }, []);

  useEffect(() => {
    if (near) return;
    moves.add(look);
    look();
    return () => void moves.delete(look);
  }, [near, moves, look]);

  const ready = () => setDrawn(true);
  const fail = () => setFailed(true);

  return (
    <Pressable accessibilityRole="link" accessibilityLabel={tileLabel(item)} testID="wall-tile" onPress={onOpen} style={({ pressed }) => ({ width, gap: 4, opacity: pressed ? 0.75 : 1 })}>
      <View
        ref={box}
        onLayout={look}
        testID={film ? "wall-film" : "wall-page"}
        style={{ width, height: Math.round((width * 4) / 3), borderRadius: Math.min(radius.card, 8), overflow: "hidden", backgroundColor: colors.paperRaised, borderWidth: 1, borderColor: colors.line, justifyContent: "center" }}
      >
        {!drawn && (film || failed) && (
          <T variant="small" soft style={{ textAlign: "center", padding: 6 }}>
            {film ? "Film" : "This picture can't be shown here."}
          </T>
        )}
        {near && !failed && (
          <Appearing shown={drawn}>{film ? <FilmStill inputId={item.input_id} onReady={ready} onFail={fail} /> : <PageStill inputId={item.input_id} onReady={ready} onFail={fail} />}</Appearing>
        )}
        {film && item.duration_ms != null && (
          <View style={{ position: "absolute", right: 6, bottom: 6, paddingHorizontal: 6, paddingVertical: 1, borderRadius: Math.min(radius.card, 6), backgroundColor: colors.paper }}>
            <T variant="small" weight="medium" testID="wall-length">
              {duration(item.duration_ms)}
            </T>
          </View>
        )}
      </View>
      <T variant="small" soft>
        {fromISODate(item.entry.occurred_on).toLocaleDateString(undefined, { day: "numeric", month: "short" })}
      </T>
    </Pressable>
  );
}

function PageStill({ inputId, onReady, onFail }: { inputId: number; onReady(): void; onFail(): void }) {
  const url = useMediaUrl(inputId);
  if (!url) return null;
  // The tile says what it is, so the picture is not announced again.
  return <Image testID="wall-picture" source={{ uri: url }} accessibilityElementsHidden importantForAccessibility="no" resizeMode="cover" onLoad={onReady} onError={onFail} style={{ width: "100%", height: "100%" }} />;
}

/** Fades its picture in once it is drawn, or shows it at once when motion is unwelcome. */
function Appearing({ shown, children }: { shown: boolean; children: React.ReactNode }) {
  const reduced = useReducedMotion();
  const opacity = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!shown) return;
    if (reduced) return opacity.setValue(1);
    const fade = Animated.timing(opacity, { toValue: 1, duration: 220, useNativeDriver: Platform.OS !== "web" });
    fade.start();
    return () => fade.stop();
  }, [shown, reduced, opacity]);
  return <Animated.View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, opacity }}>{children}</Animated.View>;
}
