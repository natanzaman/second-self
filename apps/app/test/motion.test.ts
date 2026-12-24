import { describe, expect, it } from "vitest";
import { ENTER_RISE, motionFor, PRESS_SCALE, tabIndicatorX, tabWidth } from "../src/ui/motionValues";

const centres = (barWidth: number) => [0, 1, 2, 3, 4].map((index) => tabIndicatorX(index, 5, barWidth, 144, 4));

describe("the tab indicator's place", () => {
  it("shares a phone's width between the tabs", () => {
    expect(tabWidth(5, 390, 144, 4)).toBeCloseTo(74.8);
    [37.4, 116.2, 195, 273.8, 352.6].forEach((x, index) => expect(centres(390)[index]).toBeCloseTo(x));
  });

  it("keeps the tabs at their widest and centres them on a wider bar", () => {
    expect(tabWidth(5, 800, 144, 4)).toBe(144);
    expect(centres(800)).toEqual([104, 252, 400, 548, 696]);
  });
});

describe("motionFor", () => {
  it("moves nothing and takes no time with reduced motion", () => {
    expect(motionFor(true)).toEqual({ press: 0, enter: 0, look: 0, rise: 0, scale: 1 });
  });

  it("otherwise moves a little, and briefly", () => {
    const motion = motionFor(false);
    expect(motion).toMatchObject({ rise: ENTER_RISE, scale: PRESS_SCALE });
    // The browser checks read a page right after going to it.
    expect(motion.enter).toBeGreaterThan(0);
    expect(motion.enter).toBeLessThanOrEqual(220);
  });
});
