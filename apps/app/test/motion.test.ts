import { afterEach, describe, expect, it, vi } from "vitest";
import { ENTER_RISE, enterTrigger, motionFor, PRESS_SCALE, shouldFadeLook, tabIndicatorX, tabWidth } from "../src/ui/motionValues";
import { getReduced, setReduced, subscribe } from "../src/ui/reducedMotionStore";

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

describe("the reduced motion setting", () => {
  afterEach(() => setReduced(false));

  it("stops telling only the listener that unsubscribed, even when two read the same as text", () => {
    const first = vi.fn();
    const second = vi.fn();
    // Bound functions all stringify the same, as React's state setters do.
    const stopFirst = subscribe(first.bind(null));
    const stopSecond = subscribe(second.bind(null));
    stopFirst();
    setReduced(true);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(getReduced()).toBe(true);
    stopSecond();
  });

  it("tells nobody when the value is the same", () => {
    const listener = vi.fn();
    const stop = subscribe(listener);
    setReduced(getReduced());
    expect(listener).not.toHaveBeenCalled();
    stop();
  });
});

describe("when a screen's entrance plays again", () => {
  it("not when an entry opens on top of a place and closes again", () => {
    const place = enterTrigger("/timeline", "/timeline");
    const under = enterTrigger(place, "/entries/1");
    expect(under).toBe(place);
    expect(enterTrigger(under, "/timeline")).toBe(place);
  });

  it("when you go from one place to another", () => {
    expect(enterTrigger("/timeline", "/today")).toBe("/today");
  });
});

describe("when a new look fades in", () => {
  it("not when the saved look arrives at launch", () => {
    expect(shouldFadeLook("original", "saved", false)).toBe(false);
  });

  it("when another look is chosen in the open app, and only then", () => {
    expect(shouldFadeLook("original", "saved", true)).toBe(true);
    expect(shouldFadeLook("saved", "saved", true)).toBe(false);
  });
});
