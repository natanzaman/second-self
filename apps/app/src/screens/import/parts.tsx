import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import { fractionOf } from "../../lib/imports";
import { useTheme } from "../../theme";
import { Disclosure, Notice } from "../../ui/controls";
import { T } from "../../ui/Text";

/** How far something has got: a line filling up, with its words under it. */
export function Progress({ done, of, label, children, testID }: { done: number; of: number; label: string; children: string; testID: string }) {
  const { colors } = useTheme();
  const percent = Math.round(fractionOf(done, of) * 100);
  return (
    <View style={{ gap: 8 }}>
      <View
        accessibilityRole="progressbar"
        accessibilityLabel={label}
        accessibilityValue={{ min: 0, max: 100, now: percent }}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        style={{ height: 8, borderRadius: 4, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.paperRaised, overflow: "hidden" }}
      >
        <View style={{ height: "100%", width: `${percent}%`, backgroundColor: colors.ink }} />
      </View>
      <T testID={testID}>{children}</T>
    </View>
  );
}

export function Problem({ children, testID }: { children: string; testID?: string }) {
  return (
    <Notice problem>
      <T variant="small" testID={testID}>
        {children}
      </T>
    </Notice>
  );
}

function Steps({ name, children }: { name: string; children: string }) {
  return (
    <View style={{ gap: 2 }}>
      <T variant="small" weight="semibold">
        {name}
      </T>
      <T variant="small">{children}</T>
    </View>
  );
}

const Folded = ({ children }: { children: ReactNode }) => <View style={{ gap: 12, paddingTop: 12 }}>{children}</View>;

export function HowToExport() {
  return (
    <View>
      <View testID="import-how-day-one">
        <Disclosure title="How to export from Day One">
          <Folded>
            <Steps name="iPhone">Open Settings, then Import/Export. Choose JSON, then save the zip to Files.</Steps>
            <Steps name="Mac">Choose File, then Export, then JSON.</Steps>
          </Folded>
        </Disclosure>
      </View>
      <View testID="import-how-apple">
        <Disclosure title="How to export from Apple Journal">
          <Folded>
            <Steps name="iPhone">
              Open the journal, tap the ... button, then Export. Or open the Settings app, then Apps, Journal, Export All Journal Entries. Then in Files, press and hold the AppleJournalEntries folder and choose Compress.
            </Steps>
            <Steps name="Mac">Choose File, then Export. Right-click the exported folder and choose Compress.</Steps>
          </Folded>
        </Disclosure>
      </View>
    </View>
  );
}

/** One year that can be read, to tick or leave. */
export function YearRow({ year, detail, on, disabled, onPress }: { year: number; detail: string; on: boolean; disabled: boolean; onPress(): void }) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={`${year}, ${detail}`}
      accessibilityState={{ checked: on, disabled }}
      aria-checked={on}
      disabled={disabled}
      onPress={onPress}
      testID={`import-year-${year}`}
      style={({ pressed }) => ({ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 12, opacity: pressed ? 0.6 : 1 })}
    >
      <View style={{ width: 22, height: 22, borderRadius: 5, borderWidth: 1.5, borderColor: on ? colors.ink : colors.inkSoft, backgroundColor: on ? colors.ink : "transparent", alignItems: "center", justifyContent: "center" }}>
        {on && (
          <T variant="small" weight="bold" color={colors.paper} style={{ lineHeight: 18 }}>
            ✓
          </T>
        )}
      </View>
      <T weight="medium">{year}</T>
      <T variant="small" soft style={{ flex: 1, textAlign: "right" }}>
        {detail}
      </T>
    </Pressable>
  );
}
