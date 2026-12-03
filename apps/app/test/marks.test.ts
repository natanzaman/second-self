import type { Track } from "@second-self/shared";
import { describe, expect, it } from "vitest";
import { checkDay } from "../src/lib/trackMarks";

const shown = (today: string) => ({ id: 1, stats: { today } }) as unknown as Track;

describe("marking today from a screen loaded yesterday", () => {
  it("the same day on the phone and the screen: marks the day shown, with no load", async () => {
    let loads = 0;
    const result = await checkDay(shown("2026-12-03"), "2026-12-03", async () => {
      loads += 1;
      return shown("2026-12-03");
    });
    expect(result).toEqual({ moved: false, day: "2026-12-03" });
    expect(loads).toBe(0);
  });

  it("the phone has moved to a new day: loads again, and the journal's day has moved too, so nothing is marked", async () => {
    const fresh = shown("2026-12-04");
    const result = await checkDay(shown("2026-12-03"), "2026-12-04", async () => fresh);
    expect(result).toEqual({ moved: true, track: fresh });
  });

  it("the phone's day differs but the journal's has not moved (a phone in another zone): marks the journal's day", async () => {
    const result = await checkDay(shown("2026-12-03"), "2026-12-04", async () => shown("2026-12-03"));
    expect(result).toEqual({ moved: false, day: "2026-12-03" });
  });
});
