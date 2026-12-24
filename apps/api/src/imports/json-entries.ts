// Splits a Day One journal, {"metadata": ..., "entries": [ ... ]}, into its
// entries without ever holding the whole file: parsing 64 MB at once takes
// over 500 MB of memory. It works on bytes. Every character JSON gives a
// meaning to is ASCII, and no byte of a longer UTF-8 character looks like one,
// so a chunk may end anywhere.

const QUOTE = 0x22;
const COMMA = 0x2c;
const COLON = 0x3a;
const BACKSLASH = 0x5c;
const OPEN_LIST = 0x5b;
const CLOSE_LIST = 0x5d;
const OPEN_OBJECT = 0x7b;
const CLOSE_OBJECT = 0x7d;

/** One element of `entries`: its bytes, or null when it was over the limit. */
export type JsonItem = Buffer | null;

export class JsonEntries {
  /** True once a top-level "entries" list was seen. */
  found = false;

  private depth = 0;
  private inString = false;
  private escaped = false;
  /** The latest string directly inside the top-level object, and the key it turned out to be. */
  private word: number[] = [];
  private key: string | null = null;
  private inEntries = false;

  private open = false;
  private parts: Buffer[] = [];
  private size = 0;

  constructor(private readonly maxItem: number) {}

  push(chunk: Buffer): JsonItem[] {
    const items: JsonItem[] = [];
    // Where the open element starts in this chunk.
    let start = 0;
    for (let i = 0; i < chunk.length; i += 1) {
      const byte = chunk[i]!;
      if (this.inString) {
        if (this.escaped) this.escaped = false;
        else if (byte === BACKSLASH) this.escaped = true;
        else if (byte === QUOTE) this.inString = false;
        if (this.depth === 1 && this.inString && this.word.length < 100) this.word.push(byte);
        continue;
      }
      if (byte <= 0x20) continue;

      if (this.inEntries && this.depth === 2) {
        if (byte === COMMA || byte === CLOSE_LIST) {
          if (this.open) {
            this.keep(chunk.subarray(start, i));
            items.push(this.take());
          }
          if (byte === CLOSE_LIST) {
            this.inEntries = false;
            this.depth = 1;
          }
          continue;
        }
        if (!this.open) {
          this.open = true;
          start = i;
        }
      }

      if (byte === QUOTE) {
        this.inString = true;
        if (this.depth === 1) this.word = [];
      } else if (byte === OPEN_OBJECT || byte === OPEN_LIST) {
        if (byte === OPEN_LIST && this.depth === 1 && this.key === "entries") {
          this.inEntries = true;
          this.found = true;
        }
        this.depth += 1;
      } else if (byte === CLOSE_OBJECT || byte === CLOSE_LIST) {
        this.depth -= 1;
      } else if (this.depth === 1) {
        if (byte === COLON) this.key = Buffer.from(this.word).toString("utf8");
        else if (byte === COMMA) this.key = null;
      }
    }
    if (this.open) this.keep(chunk.subarray(start));
    return items;
  }

  /** True when the file stopped where a complete one would. */
  get complete(): boolean {
    return this.depth === 0 && !this.inString && !this.open;
  }

  private keep(bytes: Buffer) {
    this.size += bytes.length;
    if (this.size > this.maxItem) this.parts = [];
    else this.parts.push(bytes);
  }

  private take(): JsonItem {
    const item = this.size > this.maxItem ? null : Buffer.concat(this.parts);
    this.open = false;
    this.parts = [];
    this.size = 0;
    return item;
  }
}
