import { expect, it, vi } from "vitest";
import { holdUnsaved, mayLeave } from "../src/lib/unsaved";

it("asks before leaving only while a form holds unsaved text", async () => {
  const ask = vi.fn(async () => false);
  expect(await mayLeave(ask)).toBe(true);
  expect(ask).not.toHaveBeenCalled();

  const release = holdUnsaved();
  expect(await mayLeave(ask)).toBe(false);
  expect(await mayLeave(async () => true)).toBe(true);

  release();
  release();
  expect(await mayLeave(ask)).toBe(true);
  expect(ask).toHaveBeenCalledTimes(1);
});
