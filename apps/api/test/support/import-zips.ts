import { crc32, deflateRawSync } from "node:zlib";

// Export zips made in memory, shaped like those of Day One and Apple Journal as
// far as public descriptions go. The zip writer is our own because the tests
// need zips no honest tool writes: sizes that lie, names that climb out.

export interface ZipPart {
  name: string | Buffer;
  data: string | Buffer;
  /** Kept as it is instead of packed. */
  store?: boolean;
  /** What the headers say the size is, when not the truth. */
  saysSize?: number;
  encrypted?: boolean;
  /** Sizes and place written the way files over 4 GB need. */
  zip64?: boolean;
}

export function makeZip(parts: ZipPart[]): Buffer {
  const chunks: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  const add = (bytes: Buffer) => {
    chunks.push(bytes);
    offset += bytes.length;
  };
  for (const part of parts) {
    const name = Buffer.from(part.name as string);
    const data = Buffer.from(part.data as string);
    const packed = part.store ? data : deflateRawSync(data);
    const size = part.saysSize ?? data.length;
    const flags = (typeof part.name === "string" ? 0x800 : 0) | (part.encrypted ? 1 : 0);
    const at = offset;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(part.store ? 0 : 8, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    add(local);
    add(name);
    add(packed);

    const extra = Buffer.alloc(part.zip64 ? 28 : 0);
    if (part.zip64) {
      extra.writeUInt16LE(1, 0);
      extra.writeUInt16LE(24, 2);
      extra.writeBigUInt64LE(BigInt(size), 4);
      extra.writeBigUInt64LE(BigInt(packed.length), 12);
      extra.writeBigUInt64LE(BigInt(at), 20);
    }
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(part.zip64 ? 45 : 20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(part.store ? 0 : 8, 10);
    central.writeUInt32LE(crc32(data), 16);
    central.writeUInt32LE(part.zip64 ? 0xffffffff : packed.length, 20);
    central.writeUInt32LE(part.zip64 ? 0xffffffff : size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(extra.length, 30);
    central.writeUInt32LE(part.zip64 ? 0xffffffff : at, 42);
    directory.push(central, name, extra);
  }
  const listing = Buffer.concat(directory);
  const listingAt = offset;
  add(listing);
  const big = parts.some((part) => part.zip64);
  if (big) {
    const record = Buffer.alloc(56);
    record.writeUInt32LE(0x06064b50, 0);
    record.writeBigUInt64LE(44n, 4);
    record.writeUInt16LE(45, 12);
    record.writeUInt16LE(45, 14);
    record.writeBigUInt64LE(BigInt(parts.length), 24);
    record.writeBigUInt64LE(BigInt(parts.length), 32);
    record.writeBigUInt64LE(BigInt(listing.length), 40);
    record.writeBigUInt64LE(BigInt(listingAt), 48);
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50, 0);
    locator.writeBigUInt64LE(BigInt(offset), 8);
    locator.writeUInt32LE(1, 16);
    add(record);
    add(locator);
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(big ? 0xffff : parts.length, 8);
  end.writeUInt16LE(big ? 0xffff : parts.length, 10);
  end.writeUInt32LE(big ? 0xffffffff : listing.length, 12);
  end.writeUInt32LE(big ? 0xffffffff : listingAt, 16);
  add(end);
  return Buffer.concat(chunks);
}

/** A zip with one file whose header says `saysSize` while `realSize` bytes come out: a bomb, or a cut-off file. */
export function lyingZip(name: string, saysSize: number, realSize: number, others: ZipPart[] = []): Buffer {
  return makeZip([...others, { name, data: Buffer.alloc(realSize), saysSize }]);
}

// --- Day One ------------------------------------------------------------------------

export type DayOneRecord = Record<string, unknown>;

export function dayOneEntry(fields: DayOneRecord = {}): DayOneRecord {
  return { uuid: "0123456789ABCDEF0123456789ABCDEF", creationDate: "2019-05-04T18:30:00Z", timeZone: "Europe/London", text: "A quiet day.", starred: false, isAllDay: false, ...fields };
}

/** `journals` by name; `media` by path, such as "photos/<md5>.jpeg". */
export function dayOneZip(journals: Record<string, DayOneRecord[]>, media: Record<string, string | Buffer> = {}, folder = ""): Buffer {
  return makeZip([
    ...Object.entries(journals).map(([name, entries]) => ({ name: `${folder}${name}.json`, data: JSON.stringify({ metadata: { version: "1.0" }, entries }) })),
    ...Object.entries(media).map(([name, data]) => ({ name: `${folder}${name}`, data, store: true })),
  ]);
}

// --- Apple Journal --------------------------------------------------------------------

export interface ApplePage {
  file: string;
  header?: string;
  title?: string;
  /** Each a <p>; "" is a blank one. */
  paragraphs?: string[];
  /** Files in Resources/ the page shows. */
  show?: string[];
  /** Captions of maps, workouts and the like: [kind, text]. */
  cards?: [string, string][];
}

export function applePageHtml(page: ApplePage): string {
  const shown = (page.show ?? []).map((name) => {
    const src = `../Resources/${encodeURIComponent(name)}`;
    if (/\.(mov|mp4)$/i.test(name)) return `<div class="gridItem assetType_video"><video controls><source src="${src}">Your browser cannot play this.</video></div>`;
    if (/\.(m4a|caf)$/i.test(name)) return `<div class="gridItem assetType_audio"><audio controls src="${src}"></audio><div class="caption">Recording</div></div>`;
    return `<div class="gridItem assetType_photo"><img class="asset_image" src="${src}"></div>`;
  });
  const cards = (page.cards ?? []).map(([kind, text]) => `<div class="gridItem assetType_${kind}"><div class="gridItemOverlayHeader">${text}</div></div>`);
  const assets = [...shown, ...cards];
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Journal</title><style>p { margin: 0 }</style></head><body><div class="pageContainer">
<div class="pageHeader">${page.header ?? ""}</div>
${assets.length ? `<div class="assetGrid">${assets.join("\n")}</div>` : ""}
${page.title ? `<div class="title">${page.title}</div>` : ""}
<div class="bodyText">${(page.paragraphs ?? []).map((text) => `<p class="p1"><span class="s1">${text || "<br>"}</span></p>`).join("\n")}</div>
</div></body></html>`;
}

/** `resources` by name. A page may be given as its HTML: [file, html]. */
export function appleZip(pages: (ApplePage | [string, string])[], resources: Record<string, string | Buffer> = {}, folder = "AppleJournalEntries/"): Buffer {
  return makeZip([
    { name: `${folder}index.html`, data: "<html><body>Journal</body></html>" },
    ...pages.map((page) => (Array.isArray(page) ? { name: `${folder}Entries/${page[0]}`, data: page[1] } : { name: `${folder}Entries/${page.file}`, data: applePageHtml(page) })),
    ...Object.entries(resources).map(([name, data]) => ({ name: `${folder}Resources/${name}`, data, store: true })),
  ]);
}
