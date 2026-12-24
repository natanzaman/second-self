import { describe, expect, it } from "vitest";
import { followClock, importDate } from "../src/lib/captureDate";

describe("the capture screen's date, on a tab left open overnight", () => {
  it("moves to the new day when no date was picked", () => {
    expect(followClock("2026-12-03", false, "2026-12-04")).toBe("2026-12-04");
  });

  it("keeps a date the owner picked", () => {
    expect(followClock("2026-11-20", true, "2026-12-04")).toBe("2026-11-20");
  });
});

describe("the date an imported file is filed under", () => {
  it("is the file's own day when no date was picked, even if the screen still shows yesterday", () => {
    expect(importDate("2026-12-03", false, "2026-10-01")).toBe("2026-10-01");
  });

  it("is the picked date when there is one", () => {
    expect(importDate("2026-11-20", true, "2026-10-01")).toBe("2026-11-20");
  });
});
