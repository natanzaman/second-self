import { describe, expect, it } from "vitest";
import { POP_PEAK, POP_RISE, popSpring, shouldPop } from "../src/ui/popValues";

describe("when a mark pops", () => {
  it("pops when what it shows changes, either way", () => {
    expect(shouldPop(false, true, true)).toBe(true);
    expect(shouldPop(true, false, true)).toBe(true);
    expect(shouldPop(2, 3, true)).toBe(true);
    expect(shouldPop("open", "kept", true)).toBe(true);
  });

  it("holds still when nothing changed", () => {
    expect(shouldPop(true, true, true)).toBe(false);
    expect(shouldPop(0, 0, true)).toBe(false);
    expect(shouldPop(Number.NaN, Number.NaN, true)).toBe(false);
  });

  it("holds still as it first appears", () => {
    expect(shouldPop(false, true, false)).toBe(false);
  });
});

describe("the pop itself", () => {
  const { stiffness, damping, mass } = popSpring;
  const ratio = damping / (2 * Math.sqrt(stiffness * mass));

  it("grows a little", () => {
    expect(POP_PEAK).toBe(1.18);
  });

  it("overshoots slightly on the way back", () => {
    const overshoot = Math.exp((-Math.PI * ratio) / Math.sqrt(1 - ratio ** 2));
    expect(ratio).toBeLessThan(1);
    expect(overshoot).toBeGreaterThan(0.01);
    expect(overshoot).toBeLessThan(0.1);
  });

  it("is over in about a quarter of a second", () => {
    // The spring is within 2% of its rest after four time constants.
    const settle = (4 * 2 * mass * 1000) / damping;
    expect(POP_RISE + settle).toBeGreaterThan(200);
    expect(POP_RISE + settle).toBeLessThan(300);
  });
});
