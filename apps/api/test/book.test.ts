import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { db, type Db } from "../src/db";
import * as book from "../src/domain/book";
import { type Client, addAsset, app, attachFile, client, createOwner, textEntry } from "./support/helpers";

const DAY = "/api/book?from=2026-11-27&to=2026-11-27";
const RANGE = { from: "2026-11-27", to: "2026-11-27" };
let api: Client;
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "second-self-book-test-"));
  api = await client();
  await api.signIn(await createOwner());
});

afterEach(async () => {
  book.PICTURE_LIMITS.timeout_ms = 30_000;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

/** Puts a script in ffmpeg's place. It notes when it starts; its last argument is the picture to write. */
async function ffmpegIs(script: string): Promise<() => Promise<string[]>> {
  const log = path.join(dir, "log");
  await writeFile(log, "");
  await writeFile(path.join(dir, "ffmpeg"), `#!/bin/sh\necho start >> "${log}"\n${script.replaceAll("LOG", `"${log}"`)}\n`);
  await chmod(path.join(dir, "ffmpeg"), 0o755);
  vi.stubEnv("PATH", `${dir}:${process.env.PATH}`);
  return async () => (await readFile(log, "utf8")).trim().split("\n").filter(Boolean);
}
const WRITES = 'sleep 0.2\nfor last; do :; done\nprintf picture > "$last"\necho end >> LOG';

async function page(): Promise<void> {
  const file = path.join(dir, "page.jpg");
  await writeFile(file, "a photographed page");
  await attachFile(await addAsset(await textEntry("Words with it."), { kind: "image", position: 1 }), file, "image/jpeg");
}

test("a long run of blanks inside an entry does not hold up the book", async () => {
  await textEntry(`Before${" ".repeat(100_000)}after`);
  const started = performance.now();
  const response = await api.get(DAY);
  expect(response.raw.toString()).toContain("after</p>");
  expect(performance.now() - started).toBeLessThan(1000);
});

test("asking only for the headers converts no pictures", async () => {
  await page();
  const runs = await ffmpegIs(WRITES);
  const cookie = [...api.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  const response = await (await app()).inject({ method: "HEAD", url: DAY, headers: { cookie } });
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(response.statusCode).toBe(404);
  expect(await runs()).toEqual([]);
});

test("two books at once convert one picture at a time", async () => {
  await page();
  await page();
  const runs = await ffmpegIs(WRITES);
  const books = await Promise.all([api.get(DAY), api.get(DAY)]);
  for (const one of books) expect(one.raw.toString().match(/<img /g)).toHaveLength(2);
  expect(await runs()).toEqual(Array.from({ length: 4 }, () => ["start", "end"]).flat());
});

test("a picture that takes too long is said to be unreadable, and the book goes on", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  expect(book.PICTURE_LIMITS.timeout_ms).toBe(30_000);
  book.PICTURE_LIMITS.timeout_ms = 200;
  await page();
  await ffmpegIs("exec sleep 5");
  const started = performance.now();
  const text = (await api.get(DAY)).raw.toString();
  expect(performance.now() - started).toBeLessThan(4000);
  expect(text).toContain("A photographed page could not be shown here.");
  expect(text).toContain("Words with it.");
});

test("a failure part way says so on the page and closes it", async () => {
  const said = vi.spyOn(console, "error").mockImplementation(() => {});
  await textEntry("The first day's words.");
  await textEntry("Never reached.");
  let asked = 0;
  const failing = {
    getExecutor() {
      asked += 1;
      if (asked > 1) throw new Error("the first day's words");
      return db().getExecutor();
    },
  } as unknown as Db;
  let text = "";
  try {
    for await (const piece of book.bookPage(RANGE, await book.bookEntries(RANGE), failing)) text += piece;
  } catch {
    // A cut connection: what came before it is judged below.
  }
  expect(text).toContain("The first day&#39;s words.");
  expect(text).toMatch(/<\/article>\n<\/section>\n<p class="stopped">This book stopped before its end\. Try again\.<\/p>\n<\/body>\n<\/html>\n$/);
  for (const tag of ["article", "section"]) expect(text.split(`<${tag} `).length).toBe(text.split(`</${tag}>`).length);
  expect(JSON.stringify(said.mock.calls)).not.toContain("words");
});
