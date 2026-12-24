// The app's motion, as numbers: how long, how far, how springy. Kept free of
// React Native so it can be tested without a phone; Motion.tsx puts it to work.

/** How long each kind of movement takes, in milliseconds. */
export const duration = { press: 110, enter: 200, look: 240 } as const;

/** A button giving under a finger: quick, with barely any bounce. */
export const pressSpring = { stiffness: 520, damping: 30, mass: 0.7 } as const;

/** The tab indicator sliding along the bar: settles without swinging past. */
export const slideSpring = { stiffness: 320, damping: 32, mass: 0.8 } as const;

/** How far below its place a screen starts, in points. */
export const ENTER_RISE = 8;

/** How small a pressed button gets. */
export const PRESS_SCALE = 0.97;

export interface MotionValues {
  press: number;
  enter: number;
  look: number;
  rise: number;
  scale: number;
}

/** The values to move by; with reduced motion nothing moves and nothing takes time. */
export function motionFor(reduced: boolean): MotionValues {
  return reduced ? { press: 0, enter: 0, look: 0, rise: 0, scale: 1 } : { ...duration, rise: ENTER_RISE, scale: PRESS_SCALE };
}

/** The width of one tab: an equal share of the bar, up to a limit. */
export function tabWidth(count: number, barWidth: number, maxTabWidth: number, gap: number): number {
  return Math.max(0, Math.min(maxTabWidth, (barWidth - gap * (count - 1)) / count));
}

/** The centre of tab `index`, from the bar's left edge. The tabs sit as one group in the middle of the bar. */
export function tabIndicatorX(index: number, count: number, barWidth: number, maxTabWidth: number, gap: number): number {
  const width = tabWidth(count, barWidth, maxTabWidth, gap);
  const start = (barWidth - (width * count + gap * (count - 1))) / 2;
  return start + index * (width + gap) + width / 2;
}
