import type { CreateTrackGroupRequest, TrackGroup, UpdateTrackGroupRequest } from "@second-self/shared";
import { useRef, useState } from "react";
import { View } from "react-native";
import { api } from "../../lib/api";
import { useTheme } from "../../theme";
import { confirm } from "../../ui/confirm";
import { Button, Field, LinkText, Row } from "../../ui/controls";
import { T } from "../../ui/Text";
import { failureText } from "../SuggestionBlock";
import { Problem } from "./parts";

/**
 * Your groups, to rename, put in order or delete. A group is only a label:
 * deleting one leaves its tracks as they are, ungrouped.
 */
export function GroupManager({ groups, onChanged, onClose }: { groups: TrackGroup[]; onChanged(groups: TrackGroup[]): void; onClose(): void }) {
  const { colors } = useTheme();
  const [renaming, setRenaming] = useState<number | null>(null);
  const [draft, setDraft] = useState("");
  const [adding, setAdding] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);

  async function run(work: () => Promise<TrackGroup[]>) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setProblem(null);
    try {
      onChanged(await work());
    } catch (error) {
      setProblem(failureText(error));
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  const reload = async () => (await api<{ groups: TrackGroup[] }>("/api/track-groups")).groups;

  /** Moves one group up or down, numbering them all again in the new order. */
  const move = (index: number, by: -1 | 1) =>
    run(async () => {
      const order = [...groups];
      const [moved] = order.splice(index, 1);
      order.splice(index + by, 0, moved!);
      for (const [position, group] of order.entries()) {
        if (group.position !== position) await api(`/api/track-groups/${group.id}`, { method: "PATCH", body: { position } satisfies UpdateTrackGroupRequest });
      }
      return reload();
    });

  return (
    <View testID="group-manager" style={{ marginTop: 12, paddingTop: 12, paddingBottom: 4, borderTopWidth: 1, borderBottomWidth: 1, borderColor: colors.line, gap: 10 }}>
      <Row style={{ justifyContent: "space-between" }}>
        <T variant="small" weight="semibold">
          Your groups
        </T>
        <LinkText variant="small" label="Done" accessibilityLabel="Done with groups" onPress={onClose} />
      </Row>
      {groups.length === 0 && (
        <T variant="small" soft>
          No groups yet. A group is a label for tracks that go together, like Health or Work.
        </T>
      )}
      {groups.map((group, index) =>
        renaming === group.id ? (
          <View key={group.id} style={{ gap: 8 }}>
            <Field label={`New name for ${group.name}`} value={draft} onChangeText={setDraft} autoFocus />
            <Row>
              <Button
                label="Save name"
                disabled={busy || !draft.trim()}
                onPress={() =>
                  void run(async () => {
                    await api(`/api/track-groups/${group.id}`, { method: "PATCH", body: { name: draft.trim() } satisfies UpdateTrackGroupRequest });
                    setRenaming(null);
                    return reload();
                  })
                }
              />
              <Button quiet label="Cancel" onPress={() => setRenaming(null)} />
            </Row>
          </View>
        ) : (
          <View key={group.id} testID="group-row" style={{ flexDirection: "row", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
            <T weight="medium" style={{ flex: 1, minWidth: 100 }}>
              {group.name}
            </T>
            {index > 0 && <LinkText variant="small" soft label="Up" accessibilityLabel={`Move ${group.name} up`} onPress={() => void move(index, -1)} />}
            {index < groups.length - 1 && <LinkText variant="small" soft label="Down" accessibilityLabel={`Move ${group.name} down`} onPress={() => void move(index, 1)} />}
            <LinkText variant="small" soft label="Rename" accessibilityLabel={`Rename ${group.name}`} onPress={() => (setDraft(group.name), setRenaming(group.id))} />
            <LinkText
              variant="small"
              soft
              label="Delete"
              accessibilityLabel={`Delete ${group.name}`}
              onPress={async () => {
                if (await confirm(`Delete the group ${group.name}? Its tracks stay as they are, with no group.`, "Delete")) {
                  await run(async () => (await api<{ groups: TrackGroup[] }>(`/api/track-groups/${group.id}`, { method: "DELETE" })).groups);
                }
              }}
            />
          </View>
        ),
      )}
      <Row style={{ alignItems: "flex-end" }}>
        <View style={{ flex: 1, minWidth: 160 }}>
          <Field label="New group" value={adding} onChangeText={setAdding} placeholder="Health" />
        </View>
        <Button
          quiet
          label="Add group"
          disabled={busy || !adding.trim()}
          onPress={() =>
            void run(async () => {
              await api("/api/track-groups", { method: "POST", body: { name: adding.trim() } satisfies CreateTrackGroupRequest });
              setAdding("");
              return reload();
            })
          }
        />
      </Row>
      <Problem text={problem} />
    </View>
  );
}
