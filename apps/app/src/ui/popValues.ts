// The pop a tick gives when it changes, as numbers. Kept free of React Native
// so it can be tested without a phone; Pop.tsx puts it to work.

export type PopSignal = string | number | boolean;

/** How large the mark gets at the top of the pop. */
export const POP_PEAK = 1.18;

/** How long it takes to get there, in milliseconds. */
export const POP_RISE = 80;

/** Settling back to its own size: quick, dipping just under it once. */
export const popSpring = { stiffness: 900, damping: 36, mass: 0.7 } as const;

/** Whether to pop: only for a real change, never as the mark first appears. */
export function shouldPop(previous: PopSignal, next: PopSignal, mounted: boolean): boolean {
  return mounted && !Object.is(previous, next);
}
