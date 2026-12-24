// How a tapped row or card answers a finger, as plain values. Kept free of
// React Native so it can be tested without a phone; Tap.tsx puts it to work.

/** How faint a pressed row gets. */
export const TAP_DIM = 0.7;

/** How small a pressed row gets. Rows are wide, so a little already shows. */
export const TAP_SINK = 0.985;

/** The dimming alone. At rest it says nothing, so a row's own opacity stands. */
export function tapStyle(pressed: boolean, dim: number = TAP_DIM): { opacity: number } | null {
  return pressed ? { opacity: dim } : null;
}

/** The size to spring to. With reduced motion it never changes. */
export function tapScale(pressed: boolean, reduced: boolean, sink: number = TAP_SINK): number {
  return pressed && !reduced ? sink : 1;
}

/** A style given plainly or as a function of `pressed`, made plain. */
export function resolveTapStyle<S>(style: S | ((state: { pressed: boolean }) => S), pressed: boolean): S {
  return typeof style === "function" ? (style as (state: { pressed: boolean }) => S)({ pressed }) : style;
}
