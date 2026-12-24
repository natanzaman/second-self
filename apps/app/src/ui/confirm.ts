import { useFocusEffect } from "expo-router";
import { useCallback } from "react";
import { Alert, Platform } from "react-native";
import { holdUnsaved, mayLeave } from "../lib/unsaved";

/** Asks before something that cannot be undone. */
export function confirm(message: string, action: string): Promise<boolean> {
  if (Platform.OS === "web") return Promise.resolve(window.confirm(message));
  return new Promise((resolve) => {
    Alert.alert(message, undefined, [
      { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
      { text: action, style: "destructive", onPress: () => resolve(true) },
    ]);
  });
}

/** While `unsaved`, and while its screen is the one in front, leaving asks first (see confirmLeave). */
export function useUnsaved(unsaved: boolean): void {
  useFocusEffect(useCallback(() => (unsaved ? holdUnsaved() : undefined), [unsaved]));
}

/** Whether to leave: asks only when a form on screen holds writing that is not saved. */
export const confirmLeave = () => mayLeave(() => confirm("Leave without saving what you wrote?", "Leave"));

/** Leaves, after asking if need be. */
export async function leave(go: () => void): Promise<void> {
  if (await confirmLeave()) go();
}
