import { createHash } from "node:crypto";
import path from "node:path";
import { Parser } from "htmlparser2";
import { DigitOrders, dayOfFileName, type HeaderDate, instantOn, isOnlyDate, readHeader } from "./dates";
import { cleanJson, cleanText, firstWords, ImportError, mediaType, type Parsed, type ParsedEntry, type ParsedMedia, plainName, unusable } from "./types";
import type { ZipFile, ZipFiles } from "./zip";

// An Apple Journal export: Entries/*.html, one page per entry, and the media in
// Resources/. Apple describes none of it, and the class names below are from
// memory, not from a real export. So a page is read by those names when it has
// them and by its shape when it does not, and text that is not taken for the
// owner's writing is kept in `source.cards` rather than dropped.

const MAX_PAGE = 5 * 1024 * 1024;
/** Past these a page is not an entry but an attempt to use up memory. */
const MAX_NODES = 100_000;
const MAX_DEPTH = 300;
/** Past these a JSON file beside a picture or recording is more than a note about it. */
const MAX_SIDECAR = 200 * 1024;
const MAX_SIDECARS = 20;

export function applePages(files: ZipFiles): ZipFile[] {
  const html = [...files.all()].filter((file) => /\.html?$/i.test(file.name));
  let pages = html.filter((file) => /^entries\/[^/]+$/i.test(file.name));
  // The folder's name may be in the phone's language: then the pages one folder down from an index.
  if (pages.length === 0 && files.find("index.html")) pages = html.filter((file) => /^[^/]+\/[^/]+$/.test(file.name));
  return pages.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export async function* appleEntries(files: ZipFiles, pages: ZipFile[], ownerZone: string): AsyncGenerator<Parsed> {
  const resources = resourcesOf(files);
  const beside = sidecarsOf(files);
  const orders = new DigitOrders();
  // Only a page with no date in its name needs to know which way round the export writes 03/04/2024.
  if (pages.some((file) => !dayOfFileName(path.posix.basename(file.name)))) {
    for (const file of pages) {
      const page = await readPage(files, file);
      if (!("why" in page)) orders.add(readHeader(page.header), dayOfFileName(path.posix.basename(file.name)));
    }
  }

  for (const file of pages) {
    const page = await readPage(files, file);
    if ("why" in page) {
      const base = path.posix.basename(file.name);
      yield { skipped: { occurred_on: dayOfFileName(base), what: firstWords(plainName(base)), why: page.why } };
    } else {
      const one = entryFrom(file, page, resources, orders, ownerZone);
      if ("entry" in one) {
        const sidecars = await readSidecars(files, file, page.refs, resources, beside);
        if (sidecars.length) one.entry.source.sidecars = sidecars;
      }
      yield one;
    }
  }
}

function entryFrom(file: ZipFile, page: Page, resources: Resources, orders: DigitOrders, ownerZone: string): Parsed {
  const base = path.posix.basename(file.name);
  const body = [page.title, page.text].filter(Boolean).join("\n");
  const what = firstWords(body) || firstWords(plainName(base));

  const header = settle(readHeader(page.header), orders);
  const named = dayOfFileName(base);
  const on = named ?? (header.kind === "day" ? header.on : null);
  if (!on) {
    const why = header.kind === "ambiguous" ? "Its date can be read two ways, and nothing else in the export says which is right" : "Its date could not be read";
    return { skipped: { occurred_on: null, what, why } };
  }

  const { found, leftOut } = mediaOf(file, page.refs, resources);
  if (!body && found.length === 0) {
    const why = leftOut.length ? "It has no text, and the files with it could not come in" : "It has no text and no pictures or recordings";
    return { skipped: { occurred_on: on, what, why } };
  }
  const names = found.map((one) => path.posix.basename(one.zipPath)).sort();
  // A time belongs to the header's own day; when the file's name says another, there is none.
  const time = header.kind === "day" && header.on === on ? header.time : null;
  return {
    entry: {
      uid: `applejournal:${createHash("sha256").update(JSON.stringify([on, body, names])).digest("hex")}`,
      occurredOn: on,
      occurredAt: time ? instantOn(on, time, ownerZone) : null,
      body,
      title: page.title,
      media: found,
      source: { file: cleanText(file.name), header: page.header, title: page.title, cards: page.cards },
      place: null,
      tags: [],
      starred: false,
      leftOut,
    },
  };
}

function settle(date: HeaderDate, orders: DigitOrders): HeaderDate {
  if (date.kind !== "ambiguous" || !orders.order) return date;
  return { kind: "day", on: orders.order === "day_first" ? date.dayFirst : date.monthFirst, time: date.time, order: orders.order };
}

// --- media ------------------------------------------------------------------------------

type Resources = Map<string, ZipFile>;

/** Files that are not pages, by name and by name without extension. */
function resourcesOf(files: ZipFiles): Resources {
  const found: Resources = new Map();
  for (const file of files.all()) {
    if (/\.(html?|css|js|json)$/i.test(file.name)) continue;
    const base = path.posix.basename(file.name).normalize("NFC").toLowerCase();
    for (const key of [file.name.normalize("NFC").toLowerCase(), base, base.replace(/\.[^.]*$/, "")]) if (!found.has(key)) found.set(key, file);
  }
  return found;
}

/** Where a page's link leads: the file, when the export has it. */
function resolve(page: ZipFile, target: string, resources: Resources): { wanted: string; at: string; file: ZipFile | undefined } {
  const wanted = decoded(target);
  const at = path.posix.join(path.posix.dirname(page.name), wanted).toLowerCase();
  const base = path.posix.basename(wanted).toLowerCase();
  return { wanted, at, file: resources.get(at) ?? resources.get(base) ?? resources.get(base.replace(/\.[^.]*$/, "")) };
}

/** JSON files by folder and name without extension: "resources/ab12" for Resources/AB12.json. */
function sidecarsOf(files: ZipFiles): Resources {
  const found: Resources = new Map();
  for (const file of files.all()) {
    const name = file.name.normalize("NFC").toLowerCase();
    if (name.endsWith(".json") && name.includes("/")) found.set(name.slice(0, -".json".length), file);
  }
  return found;
}

/** What the export notes about the files on a page, kept because the zip itself is not. */
async function readSidecars(files: ZipFiles, page: ZipFile, refs: Ref[], resources: Resources, beside: Resources): Promise<{ file: string; data: unknown }[]> {
  const kept: { file: string; data: unknown }[] = [];
  const seen = new Set<ZipFile>();
  for (const ref of refs) {
    const { at, file } = resolve(page, ref.target, resources);
    const name = file?.name.normalize("NFC").toLowerCase() ?? at;
    for (const key of [name.replace(/\.[^./]*$/, ""), name]) {
      const sidecar = beside.get(key);
      if (!sidecar || seen.has(sidecar) || sidecar.size > MAX_SIDECAR) continue;
      if (kept.length === MAX_SIDECARS) return kept;
      seen.add(sidecar);
      try {
        kept.push({ file: cleanText(sidecar.name), data: cleanJson(JSON.parse(await files.text(sidecar, MAX_SIDECAR, "The file is too large"))) });
      } catch (error) {
        // A damaged or unreadable one is no loss to the entry; trouble with the disk is not its fault.
        if (error instanceof Error && "syscall" in error) throw error;
      }
    }
  }
  return kept;
}

function mediaOf(page: ZipFile, refs: Ref[], resources: Resources): { found: ParsedMedia[]; leftOut: ParsedEntry["leftOut"] } {
  const found: ParsedMedia[] = [];
  const leftOut: ParsedEntry["leftOut"] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    const { wanted, file } = resolve(page, ref.target, resources);
    // A link may lead anywhere: only one to a file of the export or to media counts.
    if (!file && ref.link && !mediaType(path.posix.basename(wanted))) continue;
    const name = plainName(file?.name ?? wanted) || "A file";
    if (seen.has(file?.path ?? name)) continue;
    seen.add(file?.path ?? name);
    const why = file ? unusable(file) : "The file is not in the export";
    if (why || !file) leftOut.push({ name, why: why ?? "" });
    else found.push({ ...mediaType(file.name)!, zipPath: file.path, filename: name, byteSize: file.size, durationMs: null });
  }
  return { found, leftOut };
}

function decoded(target: string): string {
  const bare = target.split(/[?#]/, 1)[0]!.replaceAll("\\", "/");
  try {
    return decodeURIComponent(bare).normalize("NFC");
  } catch {
    return bare.normalize("NFC");
  }
}

// --- a page -----------------------------------------------------------------------------

interface Ref {
  target: string;
  link: boolean;
}

interface Page {
  header: string;
  title: string | null;
  /** The owner's writing, without the title. */
  text: string;
  /** Captions of maps, workouts, songs and the like, and any text not known to be the owner's. */
  cards: string[];
  /** Files the page shows or links to, in order. */
  refs: Ref[];
}

interface Node {
  tag: string;
  classes: string[];
  parent: Node | null;
  kids: (Node | string)[];
  /** It shows a file, or something in it does. */
  media: boolean;
}

const SKIP = new Set(["head", "script", "style", "template", "noscript", "svg", "video", "audio", "object", "iframe", "select", "button"]);
const PARAGRAPHS = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "li", "blockquote", "pre"]);
const BLOCKS = new Set([...PARAGRAPHS, "body", "div", "section", "article", "main", "header", "footer", "aside", "nav", "figure", "figcaption", "ul", "ol", "table", "tr", "td", "th", "dl", "dt", "dd", "hr", "form"]);

const hasClass = (node: Node, pattern: RegExp) => node.classes.some((name) => pattern.test(name));
const isAsset = (node: Node) => hasClass(node, /^(asset|griditem)/i);
const isOneCard = (node: Node) => hasClass(node, /^(griditem$|assettype_)/i);
const isWriting = (node: Node) => hasClass(node, /^(body|entry-?(text|body)|journal-?text|text)/i);

async function readPage(files: ZipFiles, file: ZipFile): Promise<Page | { why: string }> {
  const tooBig = "The page is larger than 5 MB";
  if (file.size > MAX_PAGE) return { why: tooBig };
  let html: string;
  try {
    html = await files.text(file, MAX_PAGE, tooBig);
  } catch (error) {
    if (error instanceof ImportError) return { why: "The page is damaged" };
    throw error;
  }
  return parsePage(cleanText(html)) ?? { why: "The page could not be read" };
}

/** Null when the page is too tangled to be an entry. */
function parsePage(html: string): Page | null {
  const root: Node = { tag: "", classes: [], parent: null, kids: [], media: false };
  const refs: Ref[] = [];
  let at = root;
  let depth = 0;
  let count = 0;
  let tangled = false;
  const parser = new Parser({
    onopentag(tag, attributes) {
      count += 1;
      depth += 1;
      if (tangled || count > MAX_NODES || depth > MAX_DEPTH) {
        tangled = true;
        return;
      }
      const node: Node = { tag, classes: (attributes.class ?? "").split(/\s+/).filter(Boolean), parent: at, kids: [], media: false };
      at.kids.push(node);
      at = node;
      const target = (tag === "a" ? attributes.href : tag === "object" ? attributes.data : /^(img|video|audio|source|embed)$/.test(tag) ? attributes.src : "")?.trim();
      // Pictures drawn in the page itself are Apple's icons; the web is not part of the export.
      if (!target || /^(?!file:)[a-z][a-z0-9+.-]*:|^\/\/|^#/i.test(target)) return;
      const link = tag === "a";
      if (link && !mediaType(decoded(target)) && !/(^|\/)resources\//i.test(target)) return;
      refs.push({ target, link });
      for (let up: Node | null = node; up && !up.media; up = up.parent) up.media = true;
    },
    onclosetag() {
      depth -= 1;
      if (!tangled && at.parent) at = at.parent;
    },
    ontext(text) {
      count += 1;
      if (!tangled && count <= MAX_NODES) at.kids.push(text);
      else tangled = true;
    },
  });
  // In pieces, so that a page that is given up on stops being read.
  for (let start = 0; start < html.length && !tangled; start += 65_536) parser.write(html.slice(start, start + 65_536));
  if (tangled) return null;
  parser.end();

  const header = headerOf(root);
  const title = first(root, (node) => !isAsset(node), (node) => node !== header && hasClass(node, /^(entry|page)?-?title$/i));
  const written = writing(root, header, title);
  return { header: header ? textOf(header) : "", title: (title && textOf(title)) || null, refs, ...written };
}

/** The first node a test accepts, looking only inside nodes worth entering. */
function first(node: Node, enter: (node: Node) => boolean, test: (node: Node) => boolean): Node | null {
  for (const kid of node.kids) {
    if (typeof kid === "string" || SKIP.has(kid.tag) || !enter(kid)) continue;
    const found = test(kid) ? kid : first(kid, enter, test);
    if (found) return found;
  }
  return null;
}

/** The element with the date: by its class, else one of the first two texts on the page when it is a date and nothing more. */
function headerOf(root: Node): Node | null {
  const named = first(root, () => true, (node) => hasClass(node, /^page-?header$/i));
  if (named) return named;
  let looked = 0;
  let found: Node | null = null;
  first(root, (node) => !isAsset(node), (node) => {
    if (!node.kids.some((kid) => typeof kid === "string" && kid.trim())) return false;
    looked += 1;
    for (let up: Node | null = node; up && !found && !up.media; up = up.parent) {
      const text = textOf(up, 100);
      if (text.length > 80) break;
      if (isOnlyDate(text)) found = up;
    }
    return found !== null || looked >= 2;
  });
  return found;
}

/** All the text in a node on one line; stops early past `limit` characters. */
function textOf(node: Node, limit = Number.POSITIVE_INFINITY): string {
  let text = "";
  const add = (inside: Node) => {
    for (const kid of inside.kids) {
      if (text.length > limit) return;
      if (typeof kid === "string") text += kid;
      else if (!SKIP.has(kid.tag)) {
        const apart = BLOCKS.has(kid.tag) || kid.tag === "br" ? " " : "";
        text += apart;
        add(kid);
        text += apart;
      }
    }
  };
  add(node);
  return text.replace(/\s+/g, " ").trim();
}

interface Block {
  text: string;
  /** In a <p> or the like, or in an element whose class says it is the writing. */
  paragraph: boolean;
  /** In a container that also shows a file: more likely a caption. */
  boxed: boolean;
  item: boolean;
}

function writing(root: Node, header: Node | null, title: Node | null): { text: string; cards: string[] } {
  const blocks: Block[] = [];
  const cards: string[] = [];
  let known = false;
  let line = "";
  let item = false;

  const flush = (paragraph: boolean, boxed: boolean) => {
    const text = line.split("\n").map((one) => one.replace(/[^\S\n]+/g, " ").trim()).join("\n").trim();
    line = "";
    if (!text) return;
    blocks.push({ text: item ? `- ${text}` : text, paragraph, boxed, item });
    item = false;
  };
  const card = (node: Node) => {
    if (isOneCard(node) || !hasCards(node)) {
      const text = textOf(node);
      if (text) cards.push(text);
      return;
    }
    for (const kid of node.kids) {
      if (typeof kid !== "string") card(kid);
      else if (kid.trim()) cards.push(kid.replace(/\s+/g, " ").trim());
    }
  };
  const visit = (node: Node, paragraph: boolean, boxed: boolean) => {
    for (const kid of node.kids) {
      if (typeof kid === "string") {
        line += kid.replace(/\s+/g, " ");
      } else if (kid.tag === "br") {
        line += "\n";
      } else if (SKIP.has(kid.tag)) {
        // Its text is not on the page, and a file it shows was noted while parsing.
      } else if (kid === header || kid === title) {
        flush(paragraph, boxed);
      } else if (isAsset(kid) || (kid.tag === "a" && kid.media)) {
        // An asset, or a link to a file: "Recording 1".
        if (isAsset(kid)) {
          known = true;
          flush(paragraph, boxed);
        }
        card(kid);
      } else if (BLOCKS.has(kid.tag)) {
        flush(paragraph, boxed);
        const own = paragraph || PARAGRAPHS.has(kid.tag) || isWriting(kid);
        const inBox = boxed || (/^fig/.test(kid.tag) || (kid.media && !PARAGRAPHS.has(kid.tag) && !isWriting(kid)));
        const before = blocks.length;
        if (kid.tag === "li") item = true;
        visit(kid, own, inBox);
        flush(own, inBox);
        item = false;
        // An empty paragraph is a line the owner left blank.
        if (kid.tag === "p" && blocks.length === before && !kid.media) blocks.push({ text: "", paragraph: own, boxed: inBox, item: false });
      } else {
        visit(kid, paragraph, boxed);
      }
    }
  };
  const start = mainOf(root, header, title);
  visit(start, isWriting(start), false);
  flush(isWriting(start), false);

  // The likeliest kind of text there is any of is the writing, and the rest is captions.
  // Loose text on a page whose assets are marked is a caption too.
  const kinds: ((block: Block) => boolean)[] = [
    (block) => block.paragraph && !block.boxed,
    ...(known ? [] : [(block: Block) => !block.paragraph && !block.boxed]),
    (block) => block.paragraph && block.boxed,
  ];
  const isBody = kinds.find((kind) => blocks.some((block) => block.text && kind(block))) ?? (() => false);
  for (const block of blocks) if (block.text && !isBody(block)) cards.push(block.text);
  return { text: join(blocks.filter(isBody)), cards };
}

function hasCards(node: Node): boolean {
  return node.kids.some((kid) => typeof kid !== "string" && (isAsset(kid) || hasCards(kid)));
}

/** Steps into elements that only wrap the page, so that one of them is not taken for a picture's container. */
function mainOf(root: Node, header: Node | null, title: Node | null): Node {
  let main = root;
  for (;;) {
    const kids = main.kids.filter((kid) => (typeof kid === "string" ? kid.trim() : !SKIP.has(kid.tag) && kid !== header && kid !== title && !isBare(kid, header, title)));
    const only = kids[0];
    if (kids.length !== 1 || typeof only !== "object" || isAsset(only) || PARAGRAPHS.has(only.tag) || only.tag === "figure" || !only.kids.length) return main;
    main = only;
  }
}

/** A wrapper around nothing but the header or the title. */
function isBare(node: Node, header: Node | null, title: Node | null): boolean {
  if (node === header || node === title) return true;
  if (node.media || isAsset(node)) return false;
  return node.kids.every((kid) => (typeof kid === "string" ? !kid.trim() : isBare(kid, header, title)));
}

/** With blank paragraphs on the page each <p> is a line; without them each is a paragraph. */
function join(blocks: Block[]): string {
  const gap = blocks.some((block) => !block.text) ? "\n" : "\n\n";
  let text = "";
  let previous: Block | null = null;
  for (const block of blocks) {
    text += `${previous ? (previous.item && block.item ? "\n" : gap) : ""}${block.text}`;
    previous = block;
  }
  return text.replace(/\n{3,}/g, "\n\n").trim();
}
