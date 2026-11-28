import { useColorScheme } from "react-native";

// Tokens ------------------------------------------------------------------
// Fog paper, indigo ink. Red means one thing only: recording.
// Highlighter yellow means one thing only: a word the machine is unsure of.

const light = {
  paper: "#edeff4",
  paperRaised: "#f8f9fc",
  ink: "#1a2142",
  inkSoft: "#55608a",
  line: "#d3d8e6",
  record: "#e8452c",
  marker: "#ffe066",
  markerInk: "#1a2142",
  ok: "#2c7a68",
  navBackdrop: "rgba(237, 239, 244, 0.94)",
  keyShadow: "rgba(26, 33, 66, 0.35)",
};

const dark: typeof light = {
  paper: "#10142a",
  paperRaised: "#181d38",
  ink: "#e7e9f4",
  inkSoft: "#9aa3c7",
  line: "#2a3157",
  record: "#ff5a3d",
  marker: "#ffe066",
  markerInk: "#10142a",
  ok: "#5cc2a8",
  navBackdrop: "rgba(16, 20, 42, 0.94)",
  keyShadow: "rgba(0, 0, 0, 0.5)",
};

export type Colors = typeof light;

/** Bricolage Grotesque for the interface, Literata for reading. Bundled, so they work offline. */
export const fonts = {
  light: "BricolageGrotesque_300Light",
  regular: "BricolageGrotesque_400Regular",
  medium: "BricolageGrotesque_500Medium",
  semibold: "BricolageGrotesque_600SemiBold",
  bold: "BricolageGrotesque_700Bold",
  reading: "Literata_400Regular",
  readingItalic: "Literata_400Regular_Italic",
} as const;

export type FontWeight = "light" | "regular" | "medium" | "semibold" | "bold";

/** The type scale, in points (the web app's rem steps at 16px). */
export const size = {
  small: 13,
  body: 16,
  lead: 19,
  h2: 24,
  h1: 32,
  display: 44,
  timer: 60,
} as const;

export const space = {
  gutter: 20,
  column: 640,
  navHeight: 60,
  railWidth: 208,
  wide: 960,
} as const;

export interface Theme {
  dark: boolean;
  colors: Colors;
}

export function useTheme(): Theme {
  const scheme = useColorScheme();
  return scheme === "dark" ? { dark: true, colors: dark } : { dark: false, colors: light };
}
