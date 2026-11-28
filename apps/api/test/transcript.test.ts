import { beforeEach, describe, expect, test } from "vitest";
import { db } from "../src/db";
import type { AssetRow, TranscriptRow } from "../src/db/schema";
import { preview, truncateWords } from "../src/domain/text";
import { appendTranscript, confirmUncertain, correctTranscript, currentTranscript, timeRangeFor, uncertainPending } from "../src/domain/transcripts";
import { count, firstAsset, textEntry } from "./support/helpers";

describe("transcripts", () => {
  let asset: AssetRow;
  let machine: TranscriptRow;

  beforeEach(async () => {
    asset = await firstAsset(await textEntry("placeholder"));
    machine = await appendTranscript({
      asset,
      source: "machine",
      text: "I met Dana at the peer. We talked about sailing.",
      segments: [
        { start_char: 0, end_char: 23, start_ms: 0, end_ms: 2000 },
        { start_char: 24, end_char: 48, start_ms: 2600, end_ms: 5000 },
      ],
      uncertain: [{ start_char: 18, end_char: 22, text: "peer", reason: "hard to hear" }],
    });
  });

  const reloaded = (row: TranscriptRow) => db().selectFrom("transcripts").selectAll().where("id", "=", row.id).executeTakeFirstOrThrow();

  test("a correction is a new version and the original is kept unchanged", async () => {
    const corrected = await correctTranscript(machine, "I met Dana at the pier. We talked about sailing.");

    expect(corrected.version).toBe(2);
    expect(corrected.source).toBe("user");
    expect(corrected.current).toBe(true);
    const original = await reloaded(machine);
    expect(original.current).toBe(false);
    expect(original.text).toBe("I met Dana at the peer. We talked about sailing.");
    expect((await currentTranscript(asset.id))!.id).toBe(corrected.id);
  });

  test("a saved transcript cannot be rewritten in place", async () => {
    await expect(db().updateTable("transcripts").set({ text: "Something else entirely" }).where("id", "=", machine.id).execute()).rejects.toThrow(
      /cannot change once saved/,
    );
    expect((await reloaded(machine)).text).toBe("I met Dana at the peer. We talked about sailing.");
  });

  test("a raw input cannot be rewritten in place either", async () => {
    await expect(db().updateTable("assets").set({ body: "Rewritten" }).where("id", "=", asset.id).execute()).rejects.toThrow(/cannot change once saved/);
    await expect(db().updateTable("assets").set({ kind: "audio" }).where("id", "=", asset.id).execute()).rejects.toThrow(/cannot change once saved/);
    // Everything about an input other than what was captured may still move on.
    await db().updateTable("assets").set({ status: "transcribed" }).where("id", "=", asset.id).execute();
  });

  test("saving a correction clears the flagged words", async () => {
    expect(uncertainPending(machine)).toBe(true);
    const corrected = await correctTranscript(machine, "I met Dana at the pier. We talked about sailing.");
    expect(uncertainPending(corrected)).toBe(false);
  });

  test("flagged words can be confirmed as they stand", async () => {
    await confirmUncertain(machine);
    const confirmed = await reloaded(machine);
    expect(uncertainPending(confirmed)).toBe(false);
    expect(confirmed.uncertain).toHaveLength(1); // the flags stay on record
  });

  test("recording timestamps survive a correction that changes length", async () => {
    const corrected = await correctTranscript(machine, "Yesterday I met my friend Dana at the pier. We talked about sailing.");

    const [first, second] = corrected.segments;
    expect(corrected.text.slice(first!.start_char, first!.end_char)).toBe("I met my friend Dana at the pier.");
    expect(first!.start_ms).toBe(0);
    expect(corrected.text.slice(second!.start_char, second!.end_char)).toBe("We talked about sailing.");
    expect(timeRangeFor(corrected, second!.start_char, second!.end_char)).toEqual([2600, 5000]);
  });

  test("an unchanged correction does not create a version", async () => {
    const before = await count("transcripts");
    expect((await correctTranscript(machine, machine.text)).id).toBe(machine.id);
    expect(await count("transcripts")).toBe(before);
  });

  test("an empty correction is refused", async () => {
    await expect(correctTranscript(machine, "   ")).rejects.toThrow("A transcript cannot be empty");
  });
});

describe("previews", () => {
  test("long text is cut at a word, the way the Rails app cut it", () => {
    const text = Array.from({ length: 90 }, (_, index) => `word${index + 1}`).join("  \n ");
    const cut = preview(text)!;
    expect(cut).toHaveLength(315);
    expect(cut.endsWith("word43 word44 word45 word46...")).toBe(true);
    expect(truncateWords("short", 320)).toBe("short");
    expect(preview("   ")).toBeNull();
  });
});
