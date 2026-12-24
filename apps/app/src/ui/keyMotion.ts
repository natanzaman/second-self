// The numbers behind the big key's movements (Key.tsx). No react-native here, so they can be tested.

interface RingFrame {
  scale: number;
  opacity: number;
}

/** One breath of the ring behind the key while it records, in milliseconds. */
export const RING_MS = 1400;

/**
 * How small the key gets under a finger. It is big, so it gives a little more
 * than the app's other buttons: Key.tsx stretches their press scale to this.
 */
export const KEY_PRESS_SCALE = 0.96;

/** The dot starts this small, then springs to full size, when recording starts or stops. */
export const POP_FROM = 0.8;
export const popSpring = { stiffness: 420, damping: 18, mass: 1 };

/** The ring at `progress` (0..1) through a breath: it grows out from under the key as it fades. */
export function ringFrame(progress: number): RingFrame {
  const p = Math.min(1, Math.max(0, progress));
  return { scale: 1 + 0.28 * p, opacity: 0.35 * (1 - p) };
}

/** What may move. With reduced motion the ring holds still, half way out so it shows, and nothing springs. */
export function keyMotionFor(reduced: boolean): { moves: boolean; ring: { from: RingFrame; to: RingFrame } } {
  const still = ringFrame(0.5);
  return reduced ? { moves: false, ring: { from: still, to: still } } : { moves: true, ring: { from: ringFrame(0), to: ringFrame(1) } };
}
