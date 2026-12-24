import { stat } from "node:fs/promises";
import path from "node:path";
import { randomKey } from "../crypto";
import { db, type Db } from "../db";
import type { FileRow } from "../db/schema";
import { withDisplayImage } from "../media";
import { storage } from "../storage";

// Apple exports photos as HEIC, which only Safari can show. Beside each such
// original goes a JPEG to look at. The original is never touched, and without
// the JPEG (a missing tool, a damaged picture) it is served as it is.

export interface DisplayOriginal {
  key: string;
  filename: string;
  content_type: string | null;
}

const isHeic = ({ filename, content_type }: DisplayOriginal) => /^image\/hei[cf](-sequence)?$/i.test(content_type ?? "") || /\.hei[cf]$/i.test(filename);

let converting: Promise<unknown> = Promise.resolve();
/** One picture at a time in this process: unpacking one takes more memory than the rest of an import. */
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const turn = converting.then(work);
  converting = turn.catch(() => {});
  return turn;
}

/** Makes the JPEG for a HEIC original, unless it has one already. Never throws: the import goes on without it. */
export async function addDisplayCopy(assetId: number, original: DisplayOriginal, signal?: AbortSignal): Promise<void> {
  if (!isHeic(original)) return;
  try {
    await inTurn(async () => {
      if (signal?.aborted || (await displayCopy(assetId))) return;
      await storage().withLocalFile(original.key, (file) => withDisplayImage(file, (jpeg) => keep(assetId, original, jpeg), signal));
    });
  } catch (error) {
    // Only the kind of failure: a file's name can hold journal text.
    if (!signal?.aborted) console.error(`a copy of a picture for showing could not be made: ${(error as Error).constructor.name}`);
  }
}

/** The JPEG of a picture that browsers cannot show, when it has one. */
export async function displayCopy(assetId: number, conn: Db = db()): Promise<FileRow | null> {
  return (await conn.selectFrom("files").selectAll().where("asset_id", "=", assetId).where("role", "=", "display").executeTakeFirst()) ?? null;
}

async function keep(assetId: number, original: DisplayOriginal, jpeg: string): Promise<void> {
  const { size } = await stat(jpeg);
  await db()
    .transaction()
    .execute(async (tx) => {
      // Holds back another process doing the same picture until this one is written down.
      const asset = await tx.selectFrom("assets").select("id").where("id", "=", assetId).forNoKeyUpdate().executeTakeFirst();
      if (!asset || (await displayCopy(assetId, tx))) return;
      const key = randomKey();
      await storage().put(key, jpeg, "image/jpeg");
      await tx
        .insertInto("files")
        .values({ asset_id: assetId, role: "display", key, filename: `${path.parse(original.filename).name || "picture"}.jpg`, content_type: "image/jpeg", byte_size: size })
        .execute();
    });
}
