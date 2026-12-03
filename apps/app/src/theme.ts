import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useColorScheme, type TextStyle } from "react-native";
import { showPage } from "./lib/page";
import { getItem, setItem } from "./lib/storage";
import { loadFonts } from "./lookFonts";
import { DEFAULT_LOOK, findLook, lookFonts, LOOKS, originalDark, originalLight, type Look, type LookId } from "./looks";

export type { Colors, FontWeight, Look, LookId } from "./looks";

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

/**
 * The active look: colours, faces and shapes. "Original" follows the system's
 * light and dark setting; every other look has one palette.
 */
export type Theme = Look;

interface LookState {
  /** The look chosen on this device. */
  current: LookId;
  /** A look picked whose faces are still loading. */
  pending: LookId | null;
  /** The starting look's faces are ready (or failed to load): the app can show. */
  ready: boolean;
  choose(id: LookId): void;
}

const STORAGE_KEY = "look";

const LookContext = createContext<LookState>({ current: DEFAULT_LOOK, pending: null, ready: true, choose: () => undefined });

/**
 * Holds the look chosen on this device. The choice is kept with `setItem`, so
 * each phone and browser has its own; a device with none starts on the default.
 * Only the active look's faces are loaded: the starting look's before the app
 * shows, a newly picked one's when it is picked (the switch waits for them).
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [current, setCurrent] = useState<LookId>(DEFAULT_LOOK);
  const [pending, setPending] = useState<LookId | null>(null);
  const [ready, setReady] = useState(false);
  const latest = useRef(0);

  useEffect(() => {
    const ticket = ++latest.current;
    void getItem(STORAGE_KEY).then(async (saved) => {
      const look = findLook(saved) ?? findLook(DEFAULT_LOOK)!;
      await loadFonts(lookFonts(look));
      if (ticket === latest.current) setCurrent(look.id);
      setReady(true);
    });
  }, []);

  const choose = useCallback((id: LookId) => {
    const look = findLook(id);
    if (!look) return;
    const ticket = ++latest.current;
    void setItem(STORAGE_KEY, id);
    setPending(id);
    void loadFonts(lookFonts(look)).then(() => {
      // Only the last pick counts when several are made in a row.
      if (ticket !== latest.current) return;
      setCurrent(id);
      setPending(null);
    });
  }, []);

  const state = useMemo(() => ({ current, pending, ready, choose }), [current, pending, ready, choose]);
  return createElement(LookContext.Provider, { value: state }, createElement(PageColors), children);
}

/** Keeps what lies behind the app (the web page and the browser's bar, the phone's root view) in the look's colours. */
function PageColors() {
  const theme = useTheme();
  useEffect(() => showPage(theme), [theme]);
  return null;
}

/** The look chosen, and a way to choose another. */
export function useLooks(): LookState {
  return useContext(LookContext);
}

export function useTheme(): Theme {
  const { current } = useContext(LookContext);
  const scheme = useColorScheme();
  if (current === "original") return scheme === "dark" ? originalDark : originalLight;
  return findLook(current) ?? LOOKS[0];
}

/**
 * The style of a big title (a date, a screen's name) in the look's display
 * face. The size, line height and spacing are what the screen would use with
 * the original face; the look scales, spaces and cases them for its own.
 */
export function displayType(theme: Theme, base: { fontSize: number; lineHeight: number; letterSpacing: number }): TextStyle {
  const scale = theme.display.sizeScale ?? 1;
  return {
    fontFamily: theme.fonts.display,
    fontSize: Math.round(base.fontSize * scale),
    lineHeight: Math.round(base.lineHeight * scale),
    letterSpacing: theme.display.letterSpacing ?? base.letterSpacing,
    textTransform: theme.display.uppercase ? "uppercase" : "none",
  };
}

/** The recording timer: the display face, or the look's own timer face. */
export function timerType(theme: Theme): TextStyle {
  const base = { fontSize: size.timer, lineHeight: size.timer, letterSpacing: -2.4 };
  if (theme.fonts.timer === theme.fonts.display) return displayType(theme, base);
  return { ...base, fontFamily: theme.fonts.timer, letterSpacing: theme.display.timerLetterSpacing ?? base.letterSpacing };
}

/** Reading text's size and line height, which the paper's rules follow. */
export function readingType(theme: Theme, variant: "reading" | "readingSmall" = "reading"): { fontSize: number; lineHeight: number; fontFamily: string } {
  const base = variant === "reading" ? { fontSize: size.lead, ratio: 1.62 } : { fontSize: 17, ratio: 1.55 };
  const fontSize = Math.round(base.fontSize * theme.readingScale);
  return { fontSize, lineHeight: Math.round(fontSize * base.ratio), fontFamily: theme.fonts.reading };
}
