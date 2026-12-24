import { describe, expect, it } from "vitest";
import { inOrder } from "../src/lib/inOrder";

function asked() {
  let answer!: (value: string) => void;
  let fail!: (error: Error) => void;
  const request = new Promise<string>((resolve, reject) => ([answer, fail] = [resolve, reject]));
  return { request, answer, fail };
}

describe("answers in order", () => {
  it("never lets an older answer replace a newer one", async () => {
    const [settle, seen, first, second] = [inOrder(), [] as string[], asked(), asked()];
    const both = [first, second].map(({ request }) => settle(request, (value) => seen.push(value), () => seen.push("failed")));
    second.answer("new");
    await both[1];
    first.answer("old");
    await both[0];
    expect(seen).toEqual(["new"]);
  });

  it("says nothing of an older failure, and tells of the newest", async () => {
    const [settle, seen, first, second] = [inOrder(), [] as string[], asked(), asked()];
    const both = [first, second].map(({ request }) => settle(request, (value) => seen.push(value), (error) => seen.push((error as Error).message)));
    first.fail(new Error("first"));
    second.fail(new Error("second"));
    await Promise.all(both);
    expect(seen).toEqual(["second"]);
  });

  it("still takes an older answer when the newest failed", async () => {
    const [settle, seen, first, second] = [inOrder(), [] as string[], asked(), asked()];
    const both = [first, second].map(({ request }) => settle(request, (value) => seen.push(value), () => seen.push("failed")));
    second.fail(new Error());
    await both[1];
    first.answer("old");
    await both[0];
    expect(seen).toEqual(["failed", "old"]);
  });
});
