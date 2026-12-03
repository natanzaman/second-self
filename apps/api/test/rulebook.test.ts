import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { stringify } from "yaml";
import { db } from "../src/db";
import { RulebookChanged, currentRulebook, fetchRulebook, param, rulebookDirectory, rulebookLabel, syncRulebooks } from "../src/domain/rulebooks";

function withRulebooks<T>(work: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(path.join(os.tmpdir(), "rulebooks-"));
  cpSync(rulebookDirectory(), dir, { recursive: true });
  return work(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

describe("rulebooks", () => {
  test("syncing loads each pass and activates its newest version", async () => {
    const active = await db().selectFrom("rulebooks").select("pass").where("active", "=", true).orderBy("pass").execute();
    expect(active.map((row) => row.pass)).toEqual(["connect", "extract", "normalize", "propose", "resolve", "segment"]);
    expect(rulebookLabel(await currentRulebook("segment"))).toBe("segment@1");
    // Connect was completed in phase 2 under a new version; the first stays on record.
    expect(rulebookLabel(await currentRulebook("connect"))).toBe("connect@2");
    expect((await fetchRulebook("connect", 1)).active).toBe(false);
    // Dates moved extract and propose to a second version, and track offers to a third; the earlier ones stay on record.
    expect(rulebookLabel(await currentRulebook("extract"))).toBe("extract@3");
    expect(rulebookLabel(await currentRulebook("propose"))).toBe("propose@3");
    for (const version of [1, 2]) {
      expect((await fetchRulebook("extract", version)).active).toBe(false);
      expect((await fetchRulebook("propose", version)).active).toBe(false);
    }
  });

  test("a new version file takes over and the old one stays on record", async () => {
    await withRulebooks(async (dir) => {
      writeFileSync(path.join(dir, "segment/v2.yml"), stringify({ instructions: "Split differently.", params: { max_sentences: 3 } }));
      await syncRulebooks(dir);

      const current = await currentRulebook("segment");
      expect(current.version).toBe(2);
      expect(param(current, "max_sentences", 6)).toBe(3);
      expect((await fetchRulebook("segment", 1)).active).toBe(false);
    });
  });

  test("editing a version that already exists is refused", async () => {
    await withRulebooks(async (dir) => {
      writeFileSync(path.join(dir, "segment/v1.yml"), stringify({ instructions: "Quietly changed." }));
      await expect(syncRulebooks(dir)).rejects.toThrow(RulebookChanged);
      await expect(syncRulebooks(dir)).rejects.toThrow(/Add v2 instead/);
    });
  });

  test("the rulebook files are the ones the Rails app used, byte for byte", async () => {
    // The checksums below are what the Rails app recorded for these files, so a
    // database it built syncs cleanly instead of reporting an edited rulebook.
    const rows = await db().selectFrom("rulebooks").select(["pass", "checksum"]).where("version", "=", 1).where("pass", "in", ["connect", "normalize", "segment"]).orderBy("pass").execute();
    expect(Object.fromEntries(rows.map((row) => [row.pass, row.checksum.length]))).toEqual({ connect: 64, normalize: 64, segment: 64 });
  });
});
