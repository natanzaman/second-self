import type { EntryList } from "@second-self/shared";

// Keeping a list on screen right while it is refreshed underneath. Pure, so it
// is checked without a phone or a browser (test/entry-fixes.test.ts).

/** The most entries the server gives in one answer, and the fewest worth asking for. */
const MOST = 100;
const FEWEST = 30;

/** Reads the list again from the top, as far down as it is already loaded, in as many answers as that takes. */
export async function reloadThrough(fetchPage: (limit: number, cursor: string | null) => Promise<EntryList>, loaded: number): Promise<EntryList> {
  const wanted = Math.max(FEWEST, loaded);
  const list = await fetchPage(Math.min(MOST, wanted), null);
  const entries = [...list.entries];
  let cursor = list.next_cursor;
  while (cursor && entries.length < wanted) {
    const page = await fetchPage(Math.min(MOST, wanted - entries.length), cursor);
    entries.push(...page.entries);
    cursor = page.next_cursor;
  }
  return { entries, next_cursor: cursor };
}

export interface AnswerOrder {
  /** Numbers a request as it is sent. */
  ask(): number;
  /** Whether its answer is still news. An accepted answer makes every earlier request stale. */
  accept(asked: number): boolean;
  /** Something newer is on screen: every request sent so far is stale. */
  supersede(): void;
}

/** Keeps an answer that was asked for earlier from replacing something newer. */
export function answerOrder(): AnswerOrder {
  let sent = 0;
  let shown = 0;
  return {
    ask: () => ++sent,
    accept(asked) {
      if (asked <= shown) return false;
      shown = asked;
      return true;
    },
    supersede() {
      shown = sent;
    },
  };
}
