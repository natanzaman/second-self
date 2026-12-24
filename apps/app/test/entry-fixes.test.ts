import type { Entry, EntryList } from "@second-self/shared";
import { describe, expect, it } from "vitest";
import { answerOrder, reloadThrough } from "../src/lib/timelinePaging";

/** A server with `total` entries that, like the real one, never gives more than 100 at once. */
function server(total: number) {
  const calls: [number, string | null][] = [];
  const fetchPage = async (limit: number, cursor: string | null): Promise<EntryList> => {
    calls.push([limit, cursor]);
    const from = cursor ? Number(cursor) : 0;
    const to = Math.min(total, from + Math.min(100, limit));
    const entries = Array.from({ length: to - from }, (_, index) => ({ id: from + index }) as Entry);
    return { entries, next_cursor: to < total ? String(to) : null };
  };
  return { calls, fetchPage };
}

describe("refreshing the timeline", () => {
  it("keeps a list that has grown past one answer", async () => {
    const { calls, fetchPage } = server(500);
    const list = await reloadThrough(fetchPage, 130);
    expect(list.entries.map((entry) => entry.id)).toEqual(Array.from({ length: 130 }, (_, id) => id));
    expect(list.next_cursor).toBe("130");
    expect(calls).toEqual([[100, null], [30, "100"]]);
  });

  it("asks once for a short list, and stops where the journal does", async () => {
    const short = server(500);
    expect((await reloadThrough(short.fetchPage, 0)).entries).toHaveLength(30);
    expect(short.calls).toHaveLength(1);

    const ended = server(110);
    const list = await reloadThrough(ended.fetchPage, 130);
    expect(list.entries).toHaveLength(110);
    expect(list.next_cursor).toBeNull();
    expect(ended.calls).toHaveLength(2);
  });
});

describe("answers that arrive out of order", () => {
  it("drops one asked for before a change landed, and takes the next", () => {
    const order = answerOrder();
    const before = order.ask();
    order.supersede();
    expect(order.accept(before)).toBe(false);
    expect(order.accept(order.ask())).toBe(true);
  });

  it("drops an older answer behind a newer one, but not a slow one in turn", () => {
    const order = answerOrder();
    const first = order.ask();
    const second = order.ask();
    const third = order.ask();
    expect(order.accept(second)).toBe(true);
    expect(order.accept(first)).toBe(false);
    expect(order.accept(third)).toBe(true);
  });
});
