import { useLayoutEffect, useRef, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { size, useTheme, type Theme } from "../../theme";
import type { FontWeight } from "../../looks";

// Browser only: plain markup, because a combobox and its list need more than
// React Native's roles can say. Only QuickJump.web.tsx leads here.

/** Text in the look's face, for plain markup. */
export function face(theme: Theme, variant: "small" | "body" | "lead", weight: FontWeight = "regular"): CSSProperties {
  return { fontFamily: theme.fonts[weight], fontSize: size[variant], lineHeight: 1.45 };
}

/** A panel over the app. The app behind it cannot be reached until it closes; whoever opened it gives the focus back. */
export function Dialog({ label, testID, onClose, onKeyDown, children }: { label: string; testID: string; onClose(): void; onKeyDown?(event: KeyboardEvent): void; children: ReactNode }) {
  const theme = useTheme();
  const { colors, radius } = theme;
  const panel = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const app = document.getElementById("root");
    app?.setAttribute("inert", "");
    panel.current?.querySelector<HTMLElement>("[data-first]")?.focus();
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      panel.current?.animate([{ opacity: 0, transform: "translateY(-6px)" }, { opacity: 1, transform: "none" }], { duration: 140, easing: "ease-out" });
    }
    return () => app?.removeAttribute("inert");
  }, []);

  return createPortal(
    <div
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
      style={{ position: "fixed", inset: 0, zIndex: 1000, display: "flex", justifyContent: "center", alignItems: "flex-start", padding: "12vh 16px 16px", boxSizing: "border-box", backgroundColor: colors.keyShadow }}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        // A press on the panel itself must not take the focus from the one thing that has it.
        onMouseDown={(event) => event.target instanceof HTMLInputElement || event.preventDefault()}
        data-testid={testID}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") {
            event.preventDefault();
            onClose();
          } else if (event.key === "Tab") {
            // Each panel has one thing to focus, so Tab stays on it.
            event.preventDefault();
          } else onKeyDown?.(event);
        }}
        style={{ width: "100%", maxWidth: 560, maxHeight: "72vh", display: "flex", flexDirection: "column", overflow: "hidden", boxSizing: "border-box", backgroundColor: colors.paperRaised, color: colors.ink, border: `1.5px solid ${colors.line}`, borderRadius: Math.min(radius.card, 18), boxShadow: `0 18px 50px ${colors.keyShadow}` }}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}
