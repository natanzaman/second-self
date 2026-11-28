import type { ReactNode } from "react";
import { View } from "react-native";
import { space } from "../../theme";
import { T } from "../../ui/Text";

/** What every way of capturing is given by the capture screen. */
export interface PanelProps {
  /** The day the entry will be filed under. */
  date: string;
  /** The row that switches between ways, placed between the stage and the key. */
  ways: ReactNode;
  /** Tells the screen a capture is in progress, so the other ways are held. */
  onBusy(busy: boolean): void;
  onProblem(text: string | null): void;
  /** False while the capture screen is not the one in front. */
  active: boolean;
}

/** The open area above the key: the ink trace, the page, the viewfinder. */
export function Stage({ children }: { children?: ReactNode }) {
  return <View style={{ flex: 1, minHeight: 148, justifyContent: "center", marginVertical: 16, marginHorizontal: -space.gutter }}>{children}</View>;
}

export function KeyArea({ children }: { children: ReactNode }) {
  return <View style={{ alignItems: "center", gap: 14, paddingTop: 24, paddingBottom: 8 }}>{children}</View>;
}

export function Hint({ children }: { children: ReactNode }) {
  return (
    <T soft style={{ minHeight: 46, maxWidth: 352, textAlign: "center" }}>
      {children}
    </T>
  );
}
