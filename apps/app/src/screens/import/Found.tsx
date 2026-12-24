import type { ImportFound } from "@second-self/shared";
import { View } from "react-native";
import { dayAndMonth } from "../../lib/dates";
import { counted, entriesText, filesText, sizeText, spanText } from "../../lib/imports";
import { useTheme } from "../../theme";
import { Disclosure } from "../../ui/controls";
import { T } from "../../ui/Text";

/** What the export holds, with a few entries to check it by. */
export function Found({ found }: { found: ImportFound }) {
  const { colors } = useTheme();
  const span = spanText(found.first_on, found.last_on);
  const files = filesText(found);
  const unlisted = found.left_out - found.notes.length;
  return (
    <View style={{ gap: 20 }}>
      <View style={{ gap: 4 }}>
        <T variant="lead" weight="semibold" testID="import-found-count">
          {found.entries > 0 ? entriesText(found.entries) : "No new entries"}
        </T>
        {span !== "" && <T testID="import-found-span">{span}</T>}
        {files !== "" && <T testID="import-found-files">{`${files}, ${sizeText(found.file_bytes)}`}</T>}
        {found.already_here > 0 && (
          <T variant="small" soft testID="import-already-here">
            {`${entriesText(found.already_here)} already in your journal. ${found.already_here === 1 ? "It stays as it is." : "They stay as they are."}`}
          </T>
        )}
      </View>

      {found.samples.length > 0 && (
        <View style={{ gap: 16 }}>
          <T variant="small" soft>
            A few of them, as they will read. Check that the days and the words look right.
          </T>
          {found.samples.map((sample, index) => (
            <View key={index} testID="import-sample" style={{ borderLeftWidth: 2, borderColor: colors.line, paddingLeft: 12, gap: 4 }}>
              <T variant="small" weight="semibold">
                {dayAndMonth(sample.occurred_on)}
              </T>
              {/* Its own text, so each sample runs in its own direction. */}
              {sample.text.trim() !== "" && (
                <T variant="readingSmall" numberOfLines={5}>
                  {sample.text}
                </T>
              )}
              {filesText(sample) !== "" && (
                <T variant="small" soft>
                  {filesText(sample)}
                </T>
              )}
            </View>
          ))}
        </View>
      )}

      {found.left_out > 0 && (
        <View testID="import-left-out">
          <Disclosure small title={`${counted(found.left_out, "thing")} left out`}>
            <View style={{ gap: 12, paddingTop: 12 }}>
              {found.notes.map((note, index) => (
                <View key={index} testID="import-note" style={{ gap: 2 }}>
                  <T variant="small" weight="medium">
                    {note.what}
                  </T>
                  <T variant="small" soft>
                    {note.occurred_on ? `${dayAndMonth(note.occurred_on)}. ${note.why}` : note.why}
                  </T>
                </View>
              ))}
              {unlisted > 0 && (
                <T variant="small" soft>
                  {`And ${unlisted.toLocaleString()} more.`}
                </T>
              )}
            </View>
          </Disclosure>
        </View>
      )}
    </View>
  );
}
