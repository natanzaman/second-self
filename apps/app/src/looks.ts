import type { FontName } from "./lookFonts";

// The looks the owner can switch between in Settings. Each one is a whole
// set of colours, type and a few shapes; screens never name a look, they read
// what the active one says through `useTheme()`.
//
// Red (`record`) means one thing only in every look: recording. The marker
// means one thing only: a word the machine is unsure of.

export interface Colors {
  paper: string;
  paperRaised: string;
  ink: string;
  inkSoft: string;
  line: string;
  /** Recording, and nothing else: the record key, its dot, the pen while recording. */
  record: string;
  /** Error and alert text: the recording hue made dark (or light) enough to read as text on both papers. */
  alert: string;
  /** An unsure word or a search hit, and nothing else. */
  marker: string;
  markerInk: string;
  ok: string;
  navBackdrop: string;
  keyShadow: string;
  /** The fill of a primary button, and its label. */
  accent: string;
  onAccent: string;
  /** The voice line while recording. */
  trace: string;
  /** A journal skin's cover: the band at the top of a phone, the backdrop around the page on a wide screen. */
  cover?: string;
  /** Text drawn on the cover (the rail's labels on a wide screen): whichever of ink and paper reads better on it. */
  onCover?: string;
}

export interface Fonts {
  light: FontName;
  regular: FontName;
  medium: FontName;
  semibold: FontName;
  bold: FontName;
  /** Big dates and titles. */
  display: FontName;
  /** The recording timer. */
  timer: FontName;
  reading: FontName;
  readingItalic: FontName;
}

export type FontWeight = "light" | "regular" | "medium" | "semibold" | "bold";

export interface DisplaySettings {
  uppercase?: boolean;
  /** Replaces the letter spacing a screen would give its title. */
  letterSpacing?: number;
  /** Multiplies the size (and line height) a screen gives its title. */
  sizeScale?: number;
  /** Letter spacing of the recording timer, when its face differs from the display face. */
  timerLetterSpacing?: number;
}

export type LookId =
  | "original"
  | "afterhours"
  | "mirror"
  | "frontpage"
  | "pocket"
  | "sunset"
  | "conservatory"
  | "lipstick"
  | "notebook"
  | "fieldbook"
  | "diary"
  | "composition";

export interface Look {
  id: LookId;
  name: string;
  group: "original" | "direction" | "skin";
  blurb: string;
  dark: boolean;
  colors: Colors;
  fonts: Fonts;
  display: DisplaySettings;
  /** Multiplies the size of reading text; a handwriting face needs more. */
  readingScale: number;
  /** Corners: buttons, and cards, fields and boxes. */
  radius: { button: number; card: number };
  /** What the page behind reading text looks like. */
  paper: "plain" | "ruled" | "dots" | "margin";
  /** How the big round key is drawn. */
  key: "plain" | "glow" | "raised";
}

export const DEFAULT_LOOK: LookId = "afterhours";

// --- helpers -------------------------------------------------------------

function rgba(hex: string, alpha: number): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** A #rrggbb colour mixed toward black by `amount` (0..1). */
export function shade(hex: string, amount: number): string {
  return `#${[1, 3, 5]
    .map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * (1 - amount)))
    .map((v) => v.toString(16).padStart(2, "0"))
    .join("")}`;
}

/** A #rrggbb colour mixed toward white by `amount` (0..1). */
export function tint(hex: string, amount: number): string {
  return `#${[1, 3, 5]
    .map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) + (255 - parseInt(hex.slice(i, i + 2), 16)) * amount))
    .map((v) => v.toString(16).padStart(2, "0"))
    .join("")}`;
}

/**
 * A colour for text in `hex`'s hue that reads at 4.5:1 on each surface: the
 * colour itself when it already does, else the least darkened (on a light look)
 * or lightened (on a dark one) step that does.
 */
export function readableText(hex: string, surfaces: string[], dark: boolean): string {
  for (let step = 0; step <= 100; step += 1) {
    const candidate = dark ? tint(hex, step / 100) : shade(hex, step / 100);
    if (surfaces.every((surface) => contrast(candidate, surface) >= 4.5)) return candidate;
  }
  return dark ? "#ffffff" : "#000000";
}

/**
 * The keyboard focus ring's colour: ink on the page, and on a skin's cover
 * (the rail of a wide screen) the colour drawn on the cover, since ink on a dark
 * cover would not show.
 */
export function focusRing(look: Look, onCover: boolean): string {
  return onCover && look.colors.onCover ? look.colors.onCover : look.colors.ink;
}

/**
 * The phone status bar's text: light or dark to suit what lies behind it,
 * which is the paper, or a skin's cover where the cover band is drawn.
 */
export function statusBarStyle(look: Look, coverBand: boolean): "light" | "dark" {
  const cover = coverBand ? look.colors.cover : undefined;
  if (cover) return contrast("#ffffff", cover) >= contrast("#000000", cover) ? "light" : "dark";
  return look.dark ? "light" : "dark";
}

/** WCAG contrast ratio of two #rrggbb colours. */
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

type Palette = Omit<Colors, "navBackdrop" | "keyShadow" | "trace" | "onCover" | "alert"> & { trace?: string };

function palette(dark: boolean, p: Palette): Colors {
  return {
    ...p,
    navBackdrop: rgba(p.paper, 0.94),
    keyShadow: dark ? "rgba(0, 0, 0, 0.55)" : "rgba(20, 16, 24, 0.3)",
    trace: p.trace ?? p.ink,
    alert: readableText(p.record, [p.paper, p.paperRaised], dark),
    onCover: p.cover ? (contrast(p.ink, p.cover) >= contrast(p.paper, p.cover) ? p.ink : p.paper) : undefined,
  };
}

/** One family's five interface weights, with missing weights mapped to the nearest file it has. */
function ui(family: string, has: { light?: boolean } = { light: true }): Pick<Fonts, FontWeight> {
  const name = (suffix: string) => `${family}_${suffix}` as FontName;
  return {
    light: name(has.light ? "300Light" : "400Regular"),
    regular: name("400Regular"),
    medium: name("500Medium"),
    semibold: name("600SemiBold"),
    bold: name("700Bold"),
  };
}

const literata = { reading: "Literata_400Regular", readingItalic: "Literata_400Regular_Italic" } as const;

// --- Original: follows the system's light and dark ----------------------

const originalFonts: Fonts = { ...ui("BricolageGrotesque"), display: "BricolageGrotesque_700Bold", timer: "BricolageGrotesque_300Light", ...literata };

const originalBase = {
  id: "original",
  name: "Original",
  group: "original",
  blurb: "The look Second Self started with.",
  fonts: originalFonts,
  display: {},
  readingScale: 1,
  radius: { button: 32, card: 10 },
  paper: "plain",
  key: "plain",
} as const satisfies Omit<Look, "dark" | "colors">;

export const originalLight: Look = {
  ...originalBase,
  dark: false,
  colors: {
    paper: "#edeff4",
    paperRaised: "#f8f9fc",
    ink: "#1a2142",
    inkSoft: "#55608a",
    line: "#d3d8e6",
    record: "#e8452c",
    alert: readableText("#e8452c", ["#edeff4", "#f8f9fc"], false),
    marker: "#ffe066",
    markerInk: "#1a2142",
    // #2c7a68 before looks; a step darker to read at 4.5:1 as small text.
    ok: "#2c7967",
    navBackdrop: "rgba(237, 239, 244, 0.94)",
    keyShadow: "rgba(26, 33, 66, 0.35)",
    accent: "#1a2142",
    onAccent: "#edeff4",
    trace: "#1a2142",
  },
};

export const originalDark: Look = {
  ...originalBase,
  dark: true,
  colors: {
    paper: "#10142a",
    paperRaised: "#181d38",
    ink: "#e7e9f4",
    inkSoft: "#9aa3c7",
    line: "#2a3157",
    record: "#ff5a3d",
    alert: readableText("#ff5a3d", ["#10142a", "#181d38"], true),
    marker: "#ffe066",
    markerInk: "#10142a",
    ok: "#5cc2a8",
    navBackdrop: "rgba(16, 20, 42, 0.94)",
    keyShadow: "rgba(0, 0, 0, 0.5)",
    accent: "#e7e9f4",
    onAccent: "#10142a",
    trace: "#e7e9f4",
  },
};

// --- The seven directions -----------------------------------------------

const afterhours: Look = {
  id: "afterhours",
  name: "Afterhours",
  group: "direction",
  blurb: "A low-lit room at 1am, one ember light.",
  dark: true,
  colors: palette(true, {
    paper: "#141016",
    paperRaised: "#221B25",
    ink: "#F2EAE1",
    inkSoft: "#B3A6AE",
    line: "#332A35",
    record: "#FF5436",
    marker: "#F2C14E",
    markerInk: "#141016",
    ok: "#7FD1AE",
    accent: "#F2EAE1",
    onAccent: "#141016",
    trace: "#FF5436",
  }),
  fonts: { ...ui("Geist"), display: "InstrumentSerif_400Regular_Italic", timer: "InstrumentSerif_400Regular_Italic", ...literata },
  display: { sizeScale: 1.18, letterSpacing: -0.6 },
  readingScale: 1,
  radius: { button: 22, card: 22 },
  paper: "plain",
  key: "glow",
};

const mirror: Look = {
  id: "mirror",
  name: "Mirror",
  group: "direction",
  blurb: "Cool silver and ultraviolet.",
  dark: false,
  colors: palette(false, {
    paper: "#ECEAF2",
    paperRaised: "#FFFFFF",
    ink: "#15121F",
    inkSoft: "#5A5470",
    line: "#D3D0DE",
    record: "#E8452C",
    marker: "#FFE066",
    markerInk: "#15121F",
    // #2C7A68 in the design; darkened to read at 4.5:1 as small text.
    ok: "#2B7665",
    accent: "#4B1FE0",
    onAccent: "#FFFFFF",
  }),
  fonts: { ...ui("Inter"), display: "Syne_800ExtraBold", timer: "Syne_800ExtraBold", ...literata },
  display: { sizeScale: 0.78, letterSpacing: -1.6 },
  readingScale: 1,
  radius: { button: 30, card: 30 },
  paper: "plain",
  key: "plain",
};

const frontpage: Look = {
  id: "frontpage",
  name: "Front Page",
  group: "direction",
  blurb: "Your day as a magazine cover.",
  dark: false,
  colors: palette(false, {
    paper: "#FFFFFF",
    paperRaised: "#F2F2F2",
    ink: "#0B0B0B",
    inkSoft: "#595959",
    // A hard grey rule rather than ink, so a focused field (ink) differs from an unfocused one.
    line: "#BDBDBD",
    record: "#E4002B",
    marker: "#FFE600",
    markerInk: "#0B0B0B",
    ok: "#1F7A4D",
    accent: "#1B3BFF",
    onAccent: "#FFFFFF",
  }),
  fonts: { ...ui("Archivo"), display: "Anton_400Regular", timer: "Anton_400Regular", ...literata },
  display: { uppercase: true, letterSpacing: 0.4, sizeScale: 1.05 },
  readingScale: 1,
  radius: { button: 0, card: 0 },
  paper: "plain",
  key: "plain",
};

const pocket: Look = {
  id: "pocket",
  name: "Pocket",
  group: "direction",
  blurb: "A little recorder you want to hold.",
  dark: false,
  colors: palette(false, {
    paper: "#E4E2DC",
    paperRaised: "#F3F2EE",
    ink: "#1B1B1A",
    inkSoft: "#5E5C57",
    line: "#C9C6BE",
    // #FF5A1F in the design; darkened just enough to reach 3:1 against the paper.
    record: "#E5491A",
    marker: "#FFD60A",
    markerInk: "#1B1B1A",
    // #2C7A4B in the design; darkened to read at 4.5:1 as small text.
    ok: "#297146",
    accent: "#1B1B1A",
    onAccent: "#F3F2EE",
  }),
  fonts: { ...ui("BricolageGrotesque"), display: "BricolageGrotesque_700Bold", timer: "DMMono_400Regular", ...literata },
  display: { timerLetterSpacing: -2 },
  readingScale: 1,
  radius: { button: 16, card: 16 },
  paper: "plain",
  key: "raised",
};

const sunset: Look = {
  id: "sunset",
  name: "Sunset Club",
  group: "direction",
  blurb: "A seventies listening room.",
  dark: true,
  colors: palette(true, {
    paper: "#2B1810",
    paperRaised: "#3A2216",
    ink: "#F7E7C6",
    inkSoft: "#CDB592",
    line: "#5A3A28",
    record: "#FF5A2B",
    marker: "#F2B33D",
    markerInk: "#2B1810",
    ok: "#5CC2A8",
    // Cream, not the marker's amber: the marker means only an unsure word.
    accent: "#F7E7C6",
    onAccent: "#2B1810",
  }),
  fonts: { ...ui("DMSans"), display: "Fraunces_800ExtraBold", timer: "Fraunces_800ExtraBold", ...literata },
  display: { letterSpacing: -1.4 },
  readingScale: 1,
  radius: { button: 32, card: 32 },
  paper: "plain",
  key: "plain",
};

const conservatory: Look = {
  id: "conservatory",
  name: "Conservatory",
  group: "direction",
  blurb: "Bottle green and brass, after hours.",
  dark: true,
  colors: palette(true, {
    paper: "#0E2A22",
    paperRaised: "#173D32",
    ink: "#EFE9DA",
    inkSoft: "#A9B8AE",
    line: "#2B5446",
    record: "#FF6A55",
    marker: "#F2D16B",
    markerInk: "#0E2A22",
    ok: "#7FD1AE",
    accent: "#EFE9DA",
    onAccent: "#0E2A22",
  }),
  fonts: { ...ui("HankenGrotesk"), display: "BodoniModa_500Medium_Italic", timer: "BodoniModa_500Medium_Italic", ...literata },
  display: { sizeScale: 1.06, letterSpacing: -0.8 },
  readingScale: 1,
  radius: { button: 0, card: 0 },
  paper: "plain",
  key: "plain",
};

const lipstick: Look = {
  id: "lipstick",
  name: "Lipstick",
  group: "direction",
  blurb: "Blush, wine and one slash of red.",
  dark: false,
  colors: palette(false, {
    paper: "#F7DDE0",
    paperRaised: "#FFF5F3",
    ink: "#3A0B1E",
    inkSoft: "#7A4B5A",
    line: "#E9BFC6",
    record: "#E3122D",
    marker: "#FFE066",
    markerInk: "#3A0B1E",
    // #2C7A68 in the design; darkened to read at 4.5:1 as small text.
    ok: "#297161",
    accent: "#3A0B1E",
    onAccent: "#F7DDE0",
    trace: "#E3122D",
  }),
  fonts: { ...ui("Figtree"), display: "PlayfairDisplay_900Black_Italic", timer: "PlayfairDisplay_900Black_Italic", ...literata },
  display: { letterSpacing: -1 },
  readingScale: 1,
  radius: { button: 26, card: 26 },
  paper: "plain",
  key: "plain",
};

// --- The four journal skins ---------------------------------------------

const notebook: Look = {
  id: "notebook",
  name: "Black Notebook",
  group: "skin",
  blurb: "Cream ruled pages, black cover.",
  dark: false,
  colors: palette(false, {
    paper: "#F4EEDD",
    paperRaised: "#FBF7EC",
    ink: "#23201A",
    inkSoft: "#6B6453",
    line: "#D9CFB8",
    record: "#C8102E",
    marker: "#FFE066",
    markerInk: "#23201A",
    ok: "#2C7A4B",
    accent: "#171717",
    onAccent: "#F4EEDD",
    cover: "#171717",
  }),
  fonts: { ...ui("Inter"), display: "Newsreader_500Medium_Italic", timer: "Newsreader_500Medium_Italic", ...literata },
  display: { sizeScale: 1.04, letterSpacing: -1 },
  readingScale: 1,
  radius: { button: 12, card: 12 },
  paper: "ruled",
  key: "plain",
};

const fieldbook: Look = {
  id: "fieldbook",
  name: "Field Book",
  group: "skin",
  blurb: "Kraft cover, dot grid, typewriter.",
  dark: false,
  colors: palette(false, {
    paper: "#F7F3E8",
    paperRaised: "#FFFDF6",
    ink: "#2B2A26",
    inkSoft: "#5C5646",
    line: "#CFC8B6",
    record: "#D5391F",
    marker: "#FFE066",
    markerInk: "#2B2A26",
    ok: "#1F4D3A",
    accent: "#1F4D3A",
    onAccent: "#F7F3E8",
    cover: "#B88A56",
  }),
  fonts: {
    ...ui("ArchivoNarrow", { light: false }),
    display: "ArchivoNarrow_700Bold",
    timer: "ArchivoNarrow_700Bold",
    reading: "SpecialElite_400Regular",
    readingItalic: "SpecialElite_400Regular",
  },
  display: { uppercase: true, letterSpacing: 0.2, sizeScale: 1.02 },
  readingScale: 0.95,
  radius: { button: 0, card: 0 },
  paper: "dots",
  key: "plain",
};

const diary: Look = {
  id: "diary",
  name: "Leather Diary",
  group: "skin",
  blurb: "Oxblood leather, gilt edges.",
  dark: false,
  colors: palette(false, {
    paper: "#FBF6EA",
    paperRaised: "#FFFBF2",
    ink: "#2A1A14",
    inkSoft: "#6E5A4E",
    line: "#E6D9BD",
    record: "#C42B1F",
    marker: "#FFE066",
    markerInk: "#2A1A14",
    ok: "#3E6B3A",
    accent: "#4A1420",
    onAccent: "#FBF6EA",
    cover: "#4A1420",
  }),
  fonts: {
    ...ui("EBGaramond", { light: false }),
    display: "CormorantGaramond_500Medium_Italic",
    timer: "CormorantGaramond_500Medium_Italic",
    reading: "EBGaramond_400Regular",
    readingItalic: "EBGaramond_400Regular_Italic",
  },
  display: { sizeScale: 1.16, letterSpacing: -0.6 },
  readingScale: 1.06,
  radius: { button: 20, card: 20 },
  paper: "ruled",
  key: "plain",
};

const composition: Look = {
  id: "composition",
  name: "Composition Book",
  group: "skin",
  blurb: "Speckled cover, blue lines, your handwriting.",
  dark: false,
  colors: palette(false, {
    paper: "#FDFDF8",
    paperRaised: "#FFFFFF",
    ink: "#111111",
    inkSoft: "#55534B",
    line: "#A9C4E8",
    record: "#E0362C",
    marker: "#FFE066",
    markerInk: "#111111",
    ok: "#2C7A4B",
    accent: "#1E2A5A",
    onAccent: "#FDFDF8",
    cover: "#111111",
  }),
  fonts: { ...ui("Nunito"), display: "Caveat_700Bold", timer: "Caveat_700Bold", reading: "Caveat_400Regular", readingItalic: "Caveat_400Regular" },
  display: { sizeScale: 1.22, letterSpacing: 0 },
  readingScale: 1.3,
  radius: { button: 22, card: 22 },
  paper: "margin",
  key: "plain",
};

/** In the order the picker shows them. Original stands for both of its palettes. */
export const LOOKS: Look[] = [originalLight, afterhours, mirror, frontpage, pocket, sunset, conservatory, lipstick, notebook, fieldbook, diary, composition];

export function findLook(id: string | null | undefined): Look | undefined {
  return LOOKS.find((look) => look.id === id);
}

/** The faces a look uses. Original's two palettes share theirs. */
export function lookFonts(look: Look): FontName[] {
  return [...new Set(Object.values(look.fonts))];
}
