/// <reference types="node" />
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { finishWebExport, precompress, withLayoutPreloads } from "../scripts/finish-web-export.mjs";

const CHUNKS = "_expo/static/js/web";
const LAYOUTS = ["_layout-0a1b.js", "_layout-2c3d.js"];

describe("the layout preloads", () => {
  it("go at the end of the head, one for each layout and nothing else", () => {
    const page = withLayoutPreloads("<head><title>x</title></head><body></body>", ["entry-ff.js", LAYOUTS[1]!, "today-aa.js", LAYOUTS[0]!]);
    expect(page).toBe(
      `<head><title>x</title><link rel="preload" href="/${CHUNKS}/_layout-0a1b.js" as="script"><link rel="preload" href="/${CHUNKS}/_layout-2c3d.js" as="script"></head><body></body>`,
    );
  });

  it("stop the build when a layout or the head is missing", () => {
    expect(() => withLayoutPreloads("<head></head>", [LAYOUTS[0]!])).toThrow("found 1");
    expect(() => withLayoutPreloads("<head></head>", [...LAYOUTS, "_layout-4e5f.js"])).toThrow("found 3");
    expect(() => withLayoutPreloads("<body></body>", LAYOUTS)).toThrow("</head>");
  });
});

describe("the compressed siblings", () => {
  let dist: string;
  const at = (name: string) => path.join(dist, name);
  const long = "const words = 'the same again and again';\n".repeat(100);

  beforeEach(() => {
    dist = mkdtempSync(path.join(os.tmpdir(), "second-self-dist-"));
    mkdirSync(at(CHUNKS), { recursive: true });
  });
  afterEach(() => rmSync(dist, { recursive: true, force: true }));

  it("hold exactly the file, for text-like files of 1 KB and up", async () => {
    writeFileSync(at(`${CHUNKS}/entry-ff.js`), long);
    writeFileSync(at("small.js"), "x".repeat(1023));
    writeFileSync(at("photo.png"), long);

    expect(await precompress(dist)).toBe(1);
    expect(brotliDecompressSync(readFileSync(at(`${CHUNKS}/entry-ff.js.br`))).toString()).toBe(long);
    expect(gunzipSync(readFileSync(at(`${CHUNKS}/entry-ff.js.gz`))).toString()).toBe(long);
    for (const name of ["small.js.br", "small.js.gz", "photo.png.br", "photo.png.gz"]) expect([name, existsSync(at(name))]).toEqual([name, false]);
  });

  it("are left out when no smaller, and never outlive an earlier build", async () => {
    // Hashes: nothing in them to squeeze, and the same on every run.
    const noise = Buffer.concat(Array.from({ length: 64 }, (_, i) => createHash("sha256").update(String(i)).digest()));
    writeFileSync(at("noise.ttf"), noise);
    writeFileSync(at("noise.ttf.br"), "stale");
    writeFileSync(at("gone.js.gz"), "stale");

    expect(await precompress(dist)).toBe(0);
    for (const name of ["noise.ttf.br", "noise.ttf.gz", "gone.js.gz"]) expect([name, existsSync(at(name))]).toEqual([name, false]);
  });

  it("of the page hold the preloads", async () => {
    writeFileSync(at("index.html"), `<head></head>${"<p>words</p>".repeat(200)}`);
    for (const name of LAYOUTS) writeFileSync(at(`${CHUNKS}/${name}`), "1");

    await finishWebExport(dist);
    const page = readFileSync(at("index.html"), "utf8");
    expect(page.match(/rel="preload"/g)).toHaveLength(2);
    expect(brotliDecompressSync(readFileSync(at("index.html.br"))).toString()).toBe(page);
    expect(gunzipSync(readFileSync(at("index.html.gz"))).toString()).toBe(page);
  });
});
