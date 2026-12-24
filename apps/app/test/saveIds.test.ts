import { expect, it } from "vitest";
import { saveIds } from "../src/lib/saveIds";

it("sends the same thing again under the same id, and a changed one under another", () => {
  let made = 0;
  const idFor = saveIds(() => `id-${++made}`);
  expect(idFor({ title: "Haifa", note: null })).toBe("id-1");
  expect(idFor({ title: "Haifa", note: null })).toBe("id-1");
  expect(idFor({ title: "Haifa", note: "By the sea" })).toBe("id-2");
  // Changed back is still a new save: the one between may have been kept.
  expect(idFor({ title: "Haifa", note: null })).toBe("id-3");
});
