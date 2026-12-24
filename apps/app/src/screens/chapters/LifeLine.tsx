import type { Chapter } from "@second-self/shared";
import { Pressable, View } from "react-native";
import { entriesText, lifeLine, whenText, type LifeRow } from "../../lib/chapters";
import { useTheme } from "../../theme";
import { T } from "../../ui/Text";

const LANE = 14;
const BAR = 4;

/** The chapters down one vertical line, latest at the top: ones that overlap run side by side. */
export function LifeLine({ chapters, today, onOpen }: { chapters: Chapter[]; today: string; onOpen(chapter: Chapter): void }) {
  const { colors } = useTheme();
  const { rows, lanes } = lifeLine(chapters, today);
  const gutter = lanes * LANE + 10;
  return (
    <View testID="life-line">
      {rows.map((row) =>
        row.chapter ? (
          <Pressable
            key={row.chapter.id}
            accessibilityRole="link"
            testID="chapter-row"
            onPress={() => onOpen(row.chapter!)}
            style={({ pressed }) => ({ paddingLeft: gutter, opacity: pressed ? 0.7 : 1 })}
          >
            <Lines row={row} />
            <ChapterText chapter={row.chapter} today={today} />
          </Pressable>
        ) : (
          <View key="today" testID="life-line-today" style={{ paddingLeft: gutter, paddingVertical: 6, flexDirection: "row", alignItems: "center", gap: 10 }}>
            <Lines row={row} />
            <T variant="small" soft>
              Today
            </T>
            <View style={{ flex: 1, height: 1, backgroundColor: colors.line }} />
          </View>
        ),
      )}
    </View>
  );
}

/** A chapter's name, its days and how much is in it. */
export function ChapterText({ chapter, today }: { chapter: Chapter; today: string }) {
  return (
    <View style={{ paddingVertical: 14, gap: 3 }}>
      <T variant="lead" weight="semibold">
        {chapter.title}
      </T>
      <T variant="small" soft>
        {whenText(chapter, today)}
      </T>
      <T variant="small" soft>
        {entriesText(chapter.entries)}
      </T>
    </View>
  );
}

/** The lines beside one row: the chapter's own in ink, and quietly those of the ones going on around it. */
function Lines({ row }: { row: LifeRow }) {
  const { colors } = useTheme();
  const at = (lane: number) => ({ position: "absolute", left: lane * LANE, width: BAR }) as const;
  return (
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ position: "absolute", left: 0, top: 0, bottom: 0 }}>
      {row.through
        .filter((lane) => lane !== row.lane)
        .map((lane) => (
          <View key={lane} style={[at(lane), { top: 0, bottom: 0, backgroundColor: colors.line }]} />
        ))}
      {row.lane !== null && (
        <View
          style={[
            at(row.lane),
            { top: row.on ? 0 : 18, bottom: 12, backgroundColor: colors.ink, borderBottomLeftRadius: BAR / 2, borderBottomRightRadius: BAR / 2 },
            !row.on && { borderTopLeftRadius: BAR / 2, borderTopRightRadius: BAR / 2 },
          ]}
        />
      )}
    </View>
  );
}
