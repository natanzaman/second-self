// Quick jump: what can be jumped to, how it is ranked, and what each key does.
// Pure, so all of it is tested without a browser; the drawing is in ui/quickjump.

export interface JumpItem {
  /** Names it among the recent jumps, which keep this and never a name. */
  key: string;
  label: string;
  /** What it is, in a word or two: "Person", "Track". Empty for the places. */
  hint: string;
  href: string;
  /** Other words that find it. */
  also: string[];
}

export interface PlaceItem extends JumpItem {
  /** One of the places in the navigation, which close what is on top of them. */
  tab: boolean;
  /** The letter that goes there after g. */
  go: string | null;
}

function place(href: string, label: string, go: string | null, more: { tab?: boolean; hint?: string; also?: string[] } = {}): PlaceItem {
  return { key: `place:${href}`, label, href, go, tab: more.tab ?? false, hint: more.hint ?? "", also: more.also ?? [] };
}

export const PLACES: PlaceItem[] = [
  place("/", "Capture", "c", { tab: true, also: ["New entry"] }),
  place("/today", "Today", "t", { tab: true }),
  place("/inbox", "Inbox", "i", { tab: true }),
  place("/tracks", "Tracks", "k", { tab: true }),
  place("/timeline", "Timeline", "l", { tab: true, also: ["Entries"] }),
  place("/look-back", "Look back", "b", { tab: true }),
  place("/people", "People", "p", { tab: true, also: ["Places", "Projects", "Interests"] }),
  place("/memories", "Core memories", "m", { tab: true }),
  place("/search", "Search", "f", { tab: true, also: ["Find"] }),
  place("/settings", "Settings", "s", { tab: true }),
  place("/letters", "Letters", "e"),
  place("/chapters", "Chapters", "h"),
  place("/decisions", "Decisions", "d"),
  place("/wall", "Wall", "w", { also: ["Pages and films", "Photos"] }),
  place("/book", "Book", "o"),
  place("/listen", "Listen back", "r", { also: ["Recordings", "Voice"] }),
  place("/letters/new", "New letter", null, { hint: "Write" }),
  place("/decisions/new", "New decision", null, { hint: "Write" }),
  place("/tracks/new", "New track", null, { hint: "Make" }),
];

// --- ranking --------------------------------------------------------------------

/** Lower case, without accents, single spaces. */
function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/** The shortest stretch of `text` holding the query's letters in order, or null. */
function stretch(text: string, query: string): number | null {
  const letters = [...query.replace(/ /g, "")];
  let best: number | null = null;
  for (let start = text.indexOf(letters[0]!); start !== -1; start = text.indexOf(letters[0]!, start + 1)) {
    let at = start;
    for (const letter of letters.slice(1)) {
      at = text.indexOf(letter, at + 1);
      if (at === -1) return best; // no later start can do better
    }
    if (best === null || at - start < best) best = at - start;
  }
  return best;
}

/** Every word typed starts a word of the name, each its own. */
function startsWords(text: string, query: string): boolean {
  const words = text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  // The longest first, so a short one does not take the only word a longer one fits.
  return query
    .split(" ")
    .sort((a, b) => b.length - a.length)
    .every((typed) => {
      const found = words.findIndex((word) => word.startsWith(typed));
      if (found !== -1) words.splice(found, 1);
      return found !== -1;
    });
}

/** How well a name fits: lower is better, first number first. Null when it does not. */
function fit(name: string, query: string): [tier: number, spread: number] | null {
  const text = fold(name);
  if (text.startsWith(query)) return [0, 0];
  if (startsWords(text, query)) return [1, 0];
  const spread = stretch(text, query);
  return spread === null ? null : [2, spread];
}

/**
 * What fits the words typed, best first: names that start with them, then names
 * with a word that does, then names with the letters in order, closest together
 * first. Accents are ignored. Equals keep the order they came in.
 */
export function rank<Item extends JumpItem>(items: Item[], query: string, limit = 12): Item[] {
  const typed = fold(query);
  if (!typed) return [];
  const fits: { item: Item; score: [number, number, number] }[] = [];
  for (const item of items) {
    let best: [number, number, number] | null = null;
    [item.label, ...item.also].forEach((name, index) => {
      const found = fit(name, typed);
      if (!found) return;
      const score: [number, number, number] = [found[0], index === 0 ? 0 : 1, found[1]];
      if (!best || compare(score, best) < 0) best = score;
    });
    if (best) fits.push({ item, score: best });
  }
  return fits
    .sort((a, b) => compare(a.score, b.score))
    .slice(0, limit)
    .map((one) => one.item);
}

function compare(a: number[], b: number[]): number {
  for (let index = 0; index < a.length; index += 1) if (a[index] !== b[index]) return a[index]! - b[index]!;
  return 0;
}

// --- recent jumps ----------------------------------------------------------------

const KEPT = 12;
const SHOWN = 6;

export function remember(recent: string[], key: string): string[] {
  return [key, ...recent.filter((one) => one !== key)].slice(0, KEPT);
}

/** The keys saved on this device; none when there are none or the value is spoiled. */
export function readRecent(saved: string | null): string[] {
  try {
    const value: unknown = JSON.parse(saved ?? "[]");
    return Array.isArray(value) ? value.filter((one) => typeof one === "string") : [];
  } catch {
    return [];
  }
}

/** The recent jumps that still exist, latest first. */
export function recentItems<Item extends JumpItem>(items: Item[], saved: string | null): Item[] {
  return readRecent(saved)
    .flatMap((key) => items.find((item) => item.key === key) ?? [])
    .slice(0, SHOWN);
}

// --- keys ------------------------------------------------------------------------

export type KeyPress = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">;

/** The character pressed; on a keyboard in another script, the one a Latin keyboard has there. */
function character(press: KeyPress): string | null {
  if (press.key.length !== 1) return null;
  if (press.key <= "~") return press.key.toLowerCase();
  if (press.code === "Slash") return press.shiftKey ? "?" : "/";
  return /^Key([A-Z])$/.exec(press.code)?.[1]?.toLowerCase() ?? null;
}

export function isPaletteKey(press: KeyPress): boolean {
  return (press.metaKey || press.ctrlKey) && !press.altKey && !press.shiftKey && character(press) === "k";
}

/** The key as one that could be a shortcut on its own: no modifier held, except the Shift a "?" needs. */
export function plainKey(press: KeyPress): string | null {
  if (press.metaKey || press.ctrlKey || press.altKey) return null;
  const pressed = character(press);
  return pressed && press.shiftKey && /[a-z]/.test(pressed) ? null : pressed;
}

export type KeyAction = { do: "place"; key: string } | { do: "search" } | { do: "new" } | { do: "keys" };

/** How long after g its letter still counts. */
export const GO_WINDOW_MS = 1500;

/** What a plain key does. `since` is when g was pressed, or null; hand back the one returned with the next key. */
export function keyStep(since: number | null, key: string, now: number): { since: number | null; action: KeyAction | null } {
  if (key === "g") return { since: now, action: null };
  if (since !== null && now - since <= GO_WINDOW_MS) {
    const found = PLACES.find((one) => one.go === key);
    return { since: null, action: found ? { do: "place", key: found.key } : null };
  }
  if (key === "/") return { since: null, action: { do: "search" } };
  if (key === "n") return { since: null, action: { do: "new" } };
  if (key === "?") return { since: null, action: { do: "keys" } };
  return { since: null, action: null };
}

// --- passages --------------------------------------------------------------------

/** Cuts what comes before the first hit, so the hit shows in the two lines a passage gets here. */
export function trimLead(pieces: { text: string; hit: boolean }[], keep = 40): { text: string; hit: boolean }[] {
  const first = pieces.findIndex((piece) => piece.hit);
  if (first <= 0) return pieces;
  const lead = pieces
    .slice(0, first)
    .map((piece) => piece.text)
    .join("");
  if (lead.length <= keep) return pieces;
  let rest = lead.slice(-keep);
  const gap = rest.search(/\s\S/);
  if (gap !== -1) rest = rest.slice(gap + 1);
  else if (/^[\uDC00-\uDFFF]/.test(rest)) rest = rest.slice(1);
  return [{ text: `… ${rest}`, hit: false }, ...pieces.slice(first)];
}
