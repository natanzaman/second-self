import * as SystemUI from "expo-system-ui";
import type { Look } from "../looks";

/** The root view behind the app (seen while the keyboard or a sheet moves) takes the look's paper. */
export function showPage(look: Look): void {
  void SystemUI.setBackgroundColorAsync(look.colors.paper).catch(() => undefined);
}
