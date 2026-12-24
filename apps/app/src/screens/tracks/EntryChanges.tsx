import type { EntryChanges as Changes, EntryResponse, EntryTick, Suggestion, UndoEntryChangeRequest } from "@second-self/shared";
import { useEffect, useRef, useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { api } from "../../lib/api";
import { replaceCheck, tickLine, worthShowing } from "../../lib/entryChanges";
import { refreshInboxCount } from "../../lib/inbox";
import { useTheme } from "../../theme";
import { Button, LinkText, Row } from "../../ui/controls";
import { T } from "../../ui/Text";
import { failureText, SuggestionBlock } from "../SuggestionBlock";

// "From what you just said": when an entry you captured here finishes
// processing and it ticked a track, closed a task, or left done checks, this
// sheet shows them: each tick with Undo, each check with Yes / Not really.
// Missed, nothing is lost: checks wait in the inbox, ticks stay on the track
// day or the task with their passage and an undo.

const POLL_MS = 3000;
const GIVE_UP_MS = 10 * 60_000;

/** What the changes now are, or how to get there from what they are when it is applied. */
type ChangesUpdate = Changes | ((current: Changes) => Changes);

/**
 * Watches entries captured in this session until they are processed, and
 * gives back the first one whose processing changed something, with what it
 * changed. `dismiss` closes it and moves to the next.
 */
export function useEntryChanges(entryIds: number[]): { shown: { entryId: number; changes: Changes } | null; setChanges(next: ChangesUpdate): void; dismiss(): void } {
  const [queue, setQueue] = useState<{ entryId: number; changes: Changes }[]>([]);
  const watched = useRef(new Set<number>());
  // One waiting timer per entry, kept across captures: only leaving the screen stops them.
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  const gone = useRef(false);

  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      timers.current.forEach((timer) => clearTimeout(timer));
      timers.current.clear();
      watched.current.clear();
    };
  }, []);

  useEffect(() => {
    for (const entryId of entryIds) {
      if (watched.current.has(entryId)) continue;
      watched.current.add(entryId);
      const started = Date.now();
      const poll = async () => {
        try {
          const { entry } = await api<EntryResponse>(`/api/entries/${entryId}`);
          if (entry.status === "ready" || entry.status === "failed") {
            const changes = await api<Changes>(`/api/entries/${entryId}/changes`);
            if (worthShowing(changes)) setQueue((current) => [...current, { entryId, changes }]);
            return;
          }
        } catch {
          // Offline or signed out: try again on the next round.
        }
        if (!gone.current && Date.now() - started < GIVE_UP_MS) timers.current.set(entryId, setTimeout(() => void poll(), POLL_MS));
      };
      timers.current.set(entryId, setTimeout(() => void poll(), POLL_MS));
    }
    // Each id is watched once; a re-render with the same ids starts nothing new.
  }, [entryIds.join(",")]);

  return {
    shown: queue[0] ?? null,
    setChanges: (next) => setQueue((current) => (current.length ? [{ ...current[0]!, changes: typeof next === "function" ? next(current[0]!.changes) : next }, ...current.slice(1)] : current)),
    dismiss: () => setQueue((current) => current.slice(1)),
  };
}

export function EntryChangesSheet({ entryId, changes, onChange, onClose }: { entryId: number; changes: Changes; onChange(next: ChangesUpdate): void; onClose(): void }) {
  const { colors } = useTheme();
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function undo(tick: EntryTick) {
    setBusy(true);
    setProblem(null);
    try {
      onChange(await api<Changes>(`/api/entries/${entryId}/changes/undo`, { method: "POST", body: { kind: tick.kind, id: tick.id } satisfies UndoEntryChangeRequest }));
    } catch (error) {
      setProblem(failureText(error));
    } finally {
      setBusy(false);
    }
  }

  function checkChanged(next: Suggestion) {
    onChange((current) => replaceCheck(current, next));
    void refreshInboxCount();
  }

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={{ flex: 1, justifyContent: "flex-end", alignItems: "center", backgroundColor: "rgba(0,0,0,0.35)" }}>
        {/* Beside the sheet, not around it: an accessible parent would hide every button in the sheet from VoiceOver. */}
        <Pressable accessible={false} importantForAccessibility="no" tabIndex={-1} onPress={onClose} style={StyleSheet.absoluteFill} />
        <View
          testID="entry-changes"
          accessibilityViewIsModal
          accessibilityLabel="From what you just said"
          style={{ width: "100%", maxWidth: 560, maxHeight: "85%", borderTopLeftRadius: 18, borderTopRightRadius: 18, backgroundColor: colors.paperRaised, padding: 20 }}
        >
          <ScrollView contentContainerStyle={{ gap: 14 }}>
            <View>
              <T variant="lead" weight="semibold">
                From what you just said
              </T>
              <T variant="small" soft style={{ marginTop: 2 }}>
                {changes.ticks.length === 0
                  ? "Did these happen?"
                  : changes.checks.length === 0
                    ? "Marked for you. Undo anything that isn't right."
                    : "I marked what was clear and left the rest to you. Undo anything that isn't right."}
              </T>
            </View>

            {changes.ticks.map((tick) => (
              <View key={`${tick.kind}:${tick.id}`} testID="entry-tick" style={{ gap: 2 }}>
                <Row style={{ justifyContent: "space-between" }}>
                  <T weight="medium" style={{ flexShrink: 1 }} color={tick.undone ? colors.inkSoft : colors.ink}>
                    {tickLine(tick)}
                  </T>
                  {tick.undone ? (
                    <T variant="small" soft testID="entry-tick-undone">
                      Undone
                    </T>
                  ) : (
                    <LinkText label="Undo" accessibilityLabel={`Undo: ${tickLine(tick)}`} onPress={() => (busy ? undefined : void undo(tick))} />
                  )}
                </Row>
                {tick.quote && (
                  <T variant="small" soft>
                    “{tick.quote}”
                  </T>
                )}
              </View>
            ))}

            {changes.ticks.length > 0 && changes.checks.length > 0 && <View style={{ height: 1, backgroundColor: colors.line }} />}

            {changes.checks.map((check) => (
              <SuggestionBlock key={check.id} suggestion={check} plain compact onChange={checkChanged} />
            ))}

            {problem && (
              <T variant="small" weight="semibold" color={colors.alert} accessibilityRole="alert">
                {problem}
              </T>
            )}
            <Row style={{ justifyContent: "flex-end" }}>
              <Button quiet label="Done" onPress={onClose} />
            </Row>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}
