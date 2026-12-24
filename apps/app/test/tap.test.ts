import { describe, expect, it } from "vitest";
import { resolveTapStyle, TAP_DIM, TAP_SINK, tapScale, tapStyle } from "../src/ui/tapValues";

describe("a tapped row", () => {
  it("dims only while pressed, and leaves the row's own opacity alone at rest", () => {
    expect(tapStyle(true)).toEqual({ opacity: TAP_DIM });
    expect(tapStyle(true, 0.85)).toEqual({ opacity: 0.85 });
    expect(tapStyle(false, 0.85)).toBeNull();
  });

  it("sinks a little while pressed and comes back to full size", () => {
    expect(tapScale(true, false)).toBe(TAP_SINK);
    expect(tapScale(true, false, 0.97)).toBe(0.97);
    expect(tapScale(false, false, 0.97)).toBe(1);
  });

  it("holds its size with reduced motion", () => {
    expect(tapScale(true, true, 0.97)).toBe(1);
  });

  it("takes a style plainly or as a function of pressed", () => {
    const style = { padding: 4 };
    expect(resolveTapStyle(style, true)).toBe(style);
    expect(resolveTapStyle(({ pressed }: { pressed: boolean }) => ({ padding: pressed ? 1 : 2 }), true)).toEqual({ padding: 1 });
    expect(resolveTapStyle(({ pressed }: { pressed: boolean }) => ({ padding: pressed ? 1 : 2 }), false)).toEqual({ padding: 2 });
  });
});
