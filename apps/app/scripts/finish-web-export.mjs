/// <reference types="node" />
// Runs after `expo export --platform web` (package.json, "build") and makes the
// first load of the exported app faster:
//   1. index.html preloads the two layout chunks. The app asks for them only
//      once its first scripts have run, which costs an extra round trip.
//   2. Every text-like file gets a .br and a .gz sibling, squeezed as far as
//      they go, which the API serves as they are (apps/api/src/http/web.ts).
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";

const CHUNKS = "_expo/static/js/web";
/** The root layout and the tabs': every screen a visit can start on needs the first, most need both. */
const LAYOUTS = 2;
const COMPRESSIBLE = new Set([".js", ".css", ".html", ".svg", ".json", ".webmanifest", ".ttf"]);
/** Below this a response fits in one packet anyway. */
const SMALLEST = 1024;

const brotliAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

/**
 * The page with a preload for each layout chunk among `chunks` (file names).
 * The app loads them with a plain same-origin <script>, so the preload has no
 * crossorigin: with one, the browser would not match the two and fetch twice.
 * @param {string} html
 * @param {string[]} chunks
 * @returns {string}
 */
export function withLayoutPreloads(html, chunks) {
  const layouts = chunks.filter((name) => /^_layout-[0-9a-f]+\.js$/.test(name)).sort();
  if (layouts.length !== LAYOUTS) {
    throw new Error(`Expected ${LAYOUTS} _layout-*.js chunks in ${CHUNKS}, found ${layouts.length}. If the app's layouts changed, change what apps/app/scripts/finish-web-export.mjs preloads.`);
  }
  const end = html.indexOf("</head>");
  if (end === -1) throw new Error("index.html has no </head> to put the preloads in.");
  const links = layouts.map((name) => `<link rel="preload" href="/${CHUNKS}/${name}" as="script">`).join("");
  return html.slice(0, end) + links + html.slice(end);
}

/**
 * Writes the .br and .gz siblings of everything in `dist` worth compressing.
 * Siblings already there go first, so none can outlive the file it came from.
 * @param {string} dist
 * @returns {Promise<number>} how many files got at least one sibling
 */
export async function precompress(dist) {
  const entries = await readdir(dist, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
  await Promise.all(files.filter((file) => /\.(br|gz)$/.test(file)).map((file) => rm(file)));

  // All at once: the work happens on zlib's own threads.
  const written = await Promise.all(
    files
      .filter((file) => COMPRESSIBLE.has(path.extname(file)))
      .map(async (file) => {
        const plain = await readFile(file);
        if (plain.length < SMALLEST) return false;
        const [br, gz] = await Promise.all([
          brotliAsync(plain, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: plain.length } }),
          gzipAsync(plain, { level: 9 }),
        ]);
        if (br.length < plain.length) await writeFile(`${file}.br`, br);
        if (gz.length < plain.length) await writeFile(`${file}.gz`, gz);
        return br.length < plain.length || gz.length < plain.length;
      }),
  );
  return written.filter(Boolean).length;
}

/**
 * Both steps, the page first so that its siblings hold the preloads too.
 * @param {string} dist
 */
export async function finishWebExport(dist) {
  const page = path.join(dist, "index.html");
  await writeFile(page, withLayoutPreloads(await readFile(page, "utf8"), await readdir(path.join(dist, CHUNKS))));
  return precompress(dist);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const count = await finishWebExport(path.join(import.meta.dirname, "..", "dist"));
  console.log(`Preloaded the layouts and compressed ${count} files in dist`);
}
