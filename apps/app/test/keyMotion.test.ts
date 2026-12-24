import { describe, expect, it } from "vitest";
import { KEY_PRESS_SCALE, keyMotionFor, POP_FROM, popSpring, RING_MS, ringFrame } from "../src/ui/keyMotion";

describe("the key's motion", () => {
  it("grows the ring from the key's own size and fades it out by the end of a breath", () => {
    expect(ringFrame(0)).toEqual({ scale: 1, opacity: 0.35 });
    expect(ringFrame(1)).toEqual({ scale: 1.28, opacity: 0 });
    expect(ringFrame(0.5).scale).toBeCloseTo(1.14);
    expect(ringFrame(0.5).opacity).toBeCloseTo(0.175);
    expect(RING_MS).toBe(1400);
  });

  it("never draws the ring outside a breath", () => {
    expect(ringFrame(-1)).toEqual(ringFrame(0));
    expect(ringFrame(2)).toEqual(ringFrame(1));
  });

  it("breathes across the whole range when motion is allowed", () => {
    expect(keyMotionFor(false)).toEqual({ moves: true, ring: { from: ringFrame(0), to: ringFrame(1) } });
  });

  it("holds a faint ring still, and visible past the key's edge, with reduced motion", () => {
    const { moves, ring } = keyMotionFor(true);
    expect(moves).toBe(false);
    expect(ring.to).toEqual(ring.from);
    expect(ring.from.scale).toBeGreaterThan(1);
    expect(ring.from.opacity).toBeGreaterThan(0);
    expect(ring.from.opacity).toBeLessThan(0.35);
  });

  it("gives to 0.96 under a finger", () => {
    expect(KEY_PRESS_SCALE).toBe(0.96);
  });

  it("pops the dot from 0.8 with a spring that overshoots a little and settles", () => {
    expect(POP_FROM).toBe(0.8);
    const damping = popSpring.damping / (2 * Math.sqrt(popSpring.stiffness * popSpring.mass));
    expect(damping).toBeGreaterThan(0.3);
    expect(damping).toBeLessThan(1);
  });
});
