import { useEffect, useRef } from "react";
import { AppState } from "react-native";

/**
 * Runs `callback` each time the app comes back to the foreground: the phone
 * app reopened, or the browser tab shown again (react-native-web's AppState
 * follows the page's visibility). A screen loaded yesterday and left open
 * loads again, so it shows the journal's today.
 */
export function useForeground(callback: () => void): void {
  const latest = useRef(callback);
  latest.current = callback;
  useEffect(() => {
    let last = AppState.currentState;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active" && last !== "active") latest.current();
      last = state;
    });
    return () => subscription.remove();
  }, []);
}
