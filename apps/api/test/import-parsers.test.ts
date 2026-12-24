import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DigitOrders, dayOfInstant, instantOn, isOnlyDate, readHeader } from "../src/imports/dates";
import { JsonEntries } from "../src/imports/json-entries";
import { ImportError, type Parsed, type ParsedEntry } from "../src/imports/types";
import { openExport } from "../src/imports/zip";
import { type ApplePage, appleZip, dayOneEntry, dayOneZip, lyingZip, makeZip, type ZipPart } from "./support/import-zips";

let dir: string;
let made = 0;
beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "second-self-import-test-"));
});
afterAll(() => rm(dir, { recursive: true, force: true }));

async function saved(bytes: Buffer): Promise<string> {
  const file = path.join(dir, `${(made += 1)}.zip`);
  await writeFile(file, bytes);
  return file;
}
const opened = async (bytes: Buffer, zone = "Asia/Jerusalem") => openExport(await saved(bytes), zone);

async function readAll(bytes: Buffer, zone?: string): Promise<Parsed[]> {
  const found = await opened(bytes, zone);
  try {
    const all: Parsed[] = [];
    for await (const one of found.entries()) all.push(one);
    return all;
  } finally {
    await found.close();
  }
}
async function entriesOf(bytes: Buffer, zone?: string): Promise<ParsedEntry[]> {
  return (await readAll(bytes, zone)).map((one) => {
    if ("skipped" in one) throw new Error(`Skipped: ${one.skipped.why}`);
    return one.entry;
  });
}
const only = async (bytes: Buffer, zone?: string) => {
  const all = await entriesOf(bytes, zone);
  expect(all).toHaveLength(1);
  return all[0]!;
};
const skipsOf = async (bytes: Buffer) => (await readAll(bytes)).flatMap((one) => ("skipped" in one ? [one.skipped] : []));
const refusal = async (bytes: Buffer): Promise<string> => {
  const error = await opened(bytes).then(
    async (found) => {
      await found.close();
      return null;
    },
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ImportError);
  return (error as Error).message;
};
const oneDay = (fields: Record<string, unknown>, media: Record<string, string> = {}) => dayOneZip({ Journal: [dayOneEntry(fields)] }, media);
const onePage = (page: Partial<ApplePage>, resources: Record<string, string> = {}) => appleZip([{ file: "2024-08-28.html", header: "Wednesday, August 28, 2024", ...page }], resources);
const htmlPage = (html: string, resources: Record<string, string> = {}, file = "2024-08-28.html") => appleZip([[file, html]], resources);

describe("a Day One export", () => {
  it("gives the entry's own day, instant, text, place, tags and star, and keeps the record", async () => {
    const zip = oneDay({
      creationDate: "2019-05-04T22:30:00Z",
      timeZone: "Asia/Tokyo",
      text: "Walked far\\. It cost 5\\-6 euros\\!",
      tags: ["travel", "walks"],
      starred: true,
      location: { placeName: "Senso-ji", localityName: "Tokyo", country: "Japan" },
      weather: { temperatureCelsius: 21 },
    });
    const found = await opened(zip);
    expect(found.source).toBe("day_one");
    await found.close();
    const entry = await only(zip);
    expect(entry).toMatchObject({
      uid: "dayone:0123456789ABCDEF0123456789ABCDEF",
      occurredOn: "2019-05-05",
      occurredAt: "2019-05-04T22:30:00.000Z",
      body: "Walked far. It cost 5-6 euros!",
      title: null,
      place: "Senso-ji, Tokyo, Japan",
      tags: ["travel", "walks"],
      starred: true,
      media: [],
      leftOut: [],
    });
    expect(entry.source).toMatchObject({ text: "Walked far\\. It cost 5\\-6 euros\\!", weather: { temperatureCelsius: 21 }, journal_name: "Journal" });
  });

  it("uses the owner's zone when the entry has none that is known", async () => {
    for (const timeZone of [undefined, "", "Mars/Olympus"]) {
      expect((await only(oneDay({ creationDate: "2019-05-04T22:30:00Z", timeZone }), "Asia/Jerusalem")).occurredOn).toBe("2019-05-05");
    }
  });

  it("takes backslashes off punctuation only, and none in code", async () => {
    const text = "\\# not a heading\n\\*stars\\* and a\\\\b, C:\\new\n`a\\.b` \\`tick\\`\n```\nx\\.y\n```";
    expect((await only(oneDay({ text }))).body).toBe("# not a heading\n*stars* and a\\b, C:\\new\n`a\\.b` `tick`\n```\nx\\.y\n```");
  });

  it("reads media in the order the entry shows them, and drops their marks from the text", async () => {
    const entry = await only(
      oneDay(
        {
          text: "Before\n\n![](dayone-moment://P1)\n\nBetween ![](dayone-moment:/video/V1)words\n![](dayone-moment:/audio/A1)\n[link](https://example.com/)",
          photos: [
            { identifier: "P1", md5: "aa11", type: "jpeg", orderInEntry: 2, filename: "IMG_1.HEIC" },
            { identifier: "P2", md5: "aa22", type: "png", orderInEntry: 0 },
          ],
          videos: [{ identifier: "V1", md5: "bb11", type: "mov", orderInEntry: 1, duration: 4.5 }],
          audios: [{ identifier: "A1", md5: "cc11", format: "aac", duration: 61.2 }],
        },
        { "photos/aa11.jpeg": "one", "photos/aa22.png": "two!", "videos/bb11.mov": "film", "audios/cc11.m4a": "sound" },
      ),
    );
    expect(entry.body).toBe("Before\n\nBetween words\n[link](https://example.com/)");
    expect(entry.media).toEqual([
      { kind: "image", zipPath: "photos/aa22.png", filename: "aa22.png", contentType: "image/png", byteSize: 4, durationMs: null },
      { kind: "video", zipPath: "videos/bb11.mov", filename: "bb11.mov", contentType: "video/quicktime", byteSize: 4, durationMs: 4500 },
      { kind: "image", zipPath: "photos/aa11.jpeg", filename: "IMG_1.jpeg", contentType: "image/jpeg", byteSize: 3, durationMs: null },
      { kind: "audio", zipPath: "audios/cc11.m4a", filename: "cc11.m4a", contentType: "audio/mp4", byteSize: 5, durationMs: 61_200 },
    ]);
  });

  it("says which files could not come in, and why", async () => {
    const entry = await only(
      oneDay(
        {
          photos: [{ identifier: "P1", md5: "gone", orderInEntry: 0 }, { identifier: "P2", md5: "odd", orderInEntry: 1 }, { identifier: "P3", md5: "none", orderInEntry: 2 }],
          pdfAttachments: [{ identifier: "D1", md5: "doc", filename: "lease.pdf", orderInEntry: 3 }],
        },
        { "photos/odd.psd": "x", "photos/none.jpeg": "", "pdfs/doc.pdf": "%PDF" },
      ),
    );
    expect(entry.media).toEqual([]);
    expect(entry.leftOut).toEqual([
      { name: "Photo 1", why: "The file is not in the export" },
      { name: "Photo 2", why: "This kind of file cannot come in" },
      { name: "Photo 3", why: "The file is empty" },
      { name: "lease.pdf", why: "PDFs cannot come in" },
    ]);
  });

  it("keeps an entry that is only a photo, and notes one with nothing", async () => {
    const photo = await only(oneDay({ text: "![](dayone-moment://P1)", photos: [{ identifier: "P1", md5: "aa" }] }, { "photos/aa.jpeg": "x" }));
    expect(photo.body).toBe("");
    expect(photo.media).toHaveLength(1);
    expect(await skipsOf(oneDay({ text: " " }))).toEqual([{ occurred_on: "2019-05-04", what: "Entry 1 of Journal", why: "It is empty" }]);
    expect((await skipsOf(oneDay({ text: "", pdfAttachments: [{ md5: "a" }] })))[0]!.why).toBe("It has no text, and the files with it could not come in");
  });

  it("falls back to richText when there is no text", async () => {
    const richText = JSON.stringify({ contents: [{ text: "Dear diary\n", attributes: { line: { header: 1 } } }, { embeddedObjects: [{ type: "photo" }] }, { text: "it rained." }] });
    expect((await only(oneDay({ text: undefined, richText }))).body).toBe("Dear diary\nit rained.");
    expect(await skipsOf(oneDay({ text: undefined, richText: "{not json" }))).toHaveLength(1);
  });

  it("notes an entry whose day cannot be read, never using today", async () => {
    for (const creationDate of [undefined, "yesterday", "2019-02-31T10:00:00Z", "5", 1556994600]) {
      expect(await skipsOf(oneDay({ creationDate }))).toEqual([{ occurred_on: null, what: "A quiet day.", why: "Its date could not be read" }]);
    }
  });

  it("reads several journals, in a wrapping folder, past what macOS adds", async () => {
    const zip = makeZip([
      { name: "__MACOSX/Export/._Work.json", data: "junk" },
      { name: "Export/", data: "" },
      { name: "Export/.DS_Store", data: "junk" },
      { name: "Export/Work.json", data: JSON.stringify({ metadata: {}, entries: [dayOneEntry({ uuid: "WORK0001", text: "Work", photos: [{ md5: "aa" }] })] }) },
      { name: "Export/Home.json", data: JSON.stringify({ entries: [dayOneEntry({ uuid: "HOME0001", text: "Home" })], metadata: {} }) },
      { name: "Export/settings.json", data: "{}" },
      { name: "Export/photos/aa.jpeg", data: "photo" },
    ]);
    const all = await entriesOf(zip);
    expect(all.map((one) => [one.uid, one.body, one.media.map((file) => file.zipPath)])).toEqual([
      ["dayone:WORK0001", "Work", ["Export/photos/aa.jpeg"]],
      ["dayone:HOME0001", "Home", []],
    ]);
  });

  it("reads Hebrew, emoji and a byte order mark, and leaves two records with one uid to the caller", async () => {
    const text = "היום הלכתי לים 🌊, והיה \"נהדר\" {כן} [מאוד]";
    const json = `\ufeff${JSON.stringify({ entries: [dayOneEntry({ text }), dayOneEntry({ text })] }, null, 2)}`;
    const all = await entriesOf(makeZip([{ name: "יומן.json", data: json }]));
    expect(all.map((one) => one.body)).toEqual([text, text]);
    expect(all[0]!.uid).toBe(all[1]!.uid);
  });

  it("takes out what Postgres cannot store, in the text and in the record", async () => {
    const json = `{"entries":[${JSON.stringify(dayOneEntry()).replace("A quiet day.", "A\\u0000 quiet \\ud83d day.").replace("starred", "a\\u0000b")}]}`;
    const entry = await only(makeZip([{ name: "Journal.json", data: json }]));
    expect(entry.body).toBe("A quiet \ufffd day.");
    expect(JSON.stringify(entry.source)).not.toMatch(/\\u0000|\\ud83d/);
    expect(entry.source).toHaveProperty("ab");
  });

  it("notes one broken or huge entry and reads the others", async () => {
    const good = (uuid: string) => JSON.stringify(dayOneEntry({ uuid }));
    const deep = `{"text":${"[".repeat(5000)}${"]".repeat(5000)}}`;
    const json = `{"entries":[${good("GOOD0001")},{"text": nope},7,${deep},${JSON.stringify(dayOneEntry({ text: "x".repeat(6 * 1024 * 1024) }))},${good("GOOD0002")}]}`;
    const all = await readAll(makeZip([{ name: "Journal.json", data: json }]));
    expect(all.map((one) => ("entry" in one ? one.entry.uid : `${one.skipped.what}: ${one.skipped.why}`))).toEqual([
      "dayone:GOOD0001",
      "Entry 2 of Journal: It could not be read",
      "Entry 3 of Journal: It could not be read",
      "Entry 4 of Journal: It could not be read",
      "Entry 5 of Journal: It is larger than 5 MB of text",
      "dayone:GOOD0002",
    ]);
  });

  it("says so when the journal file stops in the middle", async () => {
    const json = JSON.stringify({ entries: [dayOneEntry(), dayOneEntry()] }).slice(0, -30);
    const all = await readAll(makeZip([{ name: "Journal.json", data: json }]));
    expect(all).toHaveLength(2);
    expect(all[1]).toMatchObject({ skipped: { why: "The journal file stops in the middle, so anything after that is missing" } });
  });

  it("knows a record without an id by its content", async () => {
    const [first, again, other] = await Promise.all([only(oneDay({ uuid: undefined })), only(oneDay({ uuid: undefined })), only(oneDay({ uuid: undefined, text: "Other" }))]);
    expect(first!.uid).toMatch(/^dayone:[0-9a-f]{64}$/);
    expect(again!.uid).toBe(first!.uid);
    expect(other!.uid).not.toBe(first!.uid);
  });
});

describe("splitting the JSON", () => {
  it("does not depend on where the chunks end", () => {
    const list = [{ text: 'one " and }, { then' }, 'one " and ], [', { text: 'braces { [ } ] and "quotes\\" and שלום 🌊', nested: { entries: [1, { a: [] }] } }, "bare, string]", 12, [{ b: "]" }], { text: "\\" }];
    const json = Buffer.from(`\ufeff{"metadata": {"entries": [9], "x": "entries"}, "entries" : ${JSON.stringify(list, null, 1)} , "after": [1, 2]}`);
    for (const size of [1, 2, 3, 7, 64, json.length]) {
      const splitter = new JsonEntries(1000);
      const items: unknown[] = [];
      for (let at = 0; at < json.length; at += size) items.push(...splitter.push(json.subarray(at, at + size)).map((item) => JSON.parse(item!.toString("utf8"))));
      expect(items).toEqual(list);
      expect(splitter.complete).toBe(true);
    }
  });

  it("reads a 60 MB journal in little memory and little time", async () => {
    const words = 'It rained {all} day, and "nobody" minded שלום. '.repeat(100);
    const target = 60 * 1024 * 1024;
    const records: string[] = [];
    for (let size = 0; size < target; ) {
      const record = JSON.stringify(dayOneEntry({ uuid: `RECORD${String(records.length).padStart(8, "0")}`, text: `${records.length} ${words}` }));
      records.push(record);
      size += Buffer.byteLength(record);
    }
    const count = records.length;
    const file = await saved(makeZip([{ name: "Journal.json", data: `{"metadata":{},"entries":[${records.join(",")}]}` }]));
    records.length = 0;

    const found = await openExport(file, "UTC");
    const used = () => process.memoryUsage().heapUsed;
    const before = used();
    const began = performance.now();
    let most = 0;
    let read = 0;
    for await (const one of found.entries()) {
      if (!("entry" in one)) throw new Error("skipped");
      read += 1;
      if (read % 200 === 0) most = Math.max(most, used() - before);
    }
    const seconds = (performance.now() - began) / 1000;
    await found.close();
    expect(read).toBe(count);
    expect(most).toBeLessThan(60 * 1024 ** 2);
    expect(seconds).toBeLessThan(10);
  }, 60_000);
});

describe("an Apple Journal export", () => {
  it("gives the day, the title as the first line, the text and the media", async () => {
    const zip = onePage(
      { title: "By the sea", paragraphs: ["We swam &amp; ate.", "", "Then home."], show: ["A 1.heic", "B2.mov", "C3.m4a"] },
      { "A 1.heic": "photo", "B2.mov": "film", "C3.m4a": "sound" },
    );
    const found = await opened(zip);
    expect(found.source).toBe("apple_journal");
    await found.close();
    const entry = await only(zip);
    expect(entry).toMatchObject({ occurredOn: "2024-08-28", occurredAt: null, title: "By the sea", body: "By the sea\nWe swam & ate.\n\nThen home.", place: null, tags: [], starred: false, leftOut: [] });
    expect(entry.uid).toMatch(/^applejournal:[0-9a-f]{64}$/);
    expect(entry.media).toEqual([
      { kind: "image", zipPath: "AppleJournalEntries/Resources/A 1.heic", filename: "A 1.heic", contentType: "image/heic", byteSize: 5, durationMs: null },
      { kind: "video", zipPath: "AppleJournalEntries/Resources/B2.mov", filename: "B2.mov", contentType: "video/quicktime", byteSize: 4, durationMs: null },
      { kind: "audio", zipPath: "AppleJournalEntries/Resources/C3.m4a", filename: "C3.m4a", contentType: "audio/mp4", byteSize: 5, durationMs: null },
    ]);
    expect(entry.source).toMatchObject({ file: "Entries/2024-08-28.html", header: "Wednesday, August 28, 2024", cards: ["Recording"] });
  });

  it("keeps the small JSON notes beside its files, and passes over the rest", async () => {
    const page = { paragraphs: ["Words"], show: ["AB12.heic", "c3.mov", "D4.m4a", "e5.jpg"] };
    const media = { "AB12.heic": "photo", "c3.mov": "film", "D4.m4a": "sound", "e5.jpg": "photo" };
    const plain = await only(onePage(page, media));
    expect(plain.source).not.toHaveProperty("sidecars");
    const entry = await only(
      onePage(page, { ...media, "ab12.json": '{"date":746000000,"place":"Tel\\u0000 Aviv"}', "c3.json": "{broken", "D4.json": JSON.stringify("x".repeat(200 * 1024)), "e5.jpg.json": "[1]", "other.json": "{}" }),
    );
    expect(entry.source.sidecars).toEqual([
      { file: "Resources/ab12.json", data: { date: 746000000, place: "Tel Aviv" } },
      { file: "Resources/e5.jpg.json", data: [1] },
    ]);
    expect(entry.leftOut).toEqual([]);
    expect(entry.uid).toBe(plain.uid);
  });

  it("keeps the notes of at most twenty files", async () => {
    const names = Array.from({ length: 22 }, (_, index) => `p${index}`);
    const resources = Object.fromEntries(names.flatMap((name) => [[`${name}.jpg`, "x"], [`${name}.json`, "{}"]]));
    const entry = await only(onePage({ show: names.map((name) => `${name}.jpg`) }, resources));
    expect(entry.media).toHaveLength(22);
    expect(entry.source.sidecars).toHaveLength(20);
  });

  it("knows an entry by its day, text and files", async () => {
    const uid = async (page: Partial<ApplePage>) => (await only(onePage({ paragraphs: ["Same"], ...page }, { "a.heic": "x" }))).uid;
    const first = await uid({});
    expect(await uid({})).toBe(first);
    expect(await uid({ paragraphs: ["Other"] })).not.toBe(first);
    expect(await uid({ show: ["a.heic"] })).not.toBe(first);
    expect(await uid({ file: "2024-08-29.html" })).not.toBe(first);
  });

  it("keeps the captions of cards out of the text", async () => {
    const cards: [string, string][] = [["multiPinMap", "Tel Aviv Port"], ["workoutIcon", "Outdoor Walk 3.2 km"], ["stateOfMind", "Slightly Pleasant"], ["music", "Some Song"], ["contact", "Dana"]];
    const entry = await only(onePage({ paragraphs: ["My own words."], cards }));
    expect(entry.body).toBe("My own words.");
    expect(entry.source.cards).toEqual(cards.map(([, text]) => text));
    // Cards alone are not an entry.
    expect((await skipsOf(onePage({ cards })))[0]).toEqual({ occurred_on: "2024-08-28", what: "2024-08-28.html", why: "It has no text and no pictures or recordings" });
  });

  it("goes by the shape of a page with none of the known classes", async () => {
    const zip = htmlPage(
      `<html><body><main><h2>28 August 2024</h2>
        <div><div><img src="../Resources/a.jpg"><p>Tel Aviv Port</p></div><div><span>Outdoor Walk</span></div></div>
        <p>First.</p><ul><li>milk</li><li>bread</li></ul><p>Last<br>line.</p></main></body></html>`,
      { "a.jpg": "x" },
      "entry.html",
    );
    const entry = await only(zip);
    expect(entry.occurredOn).toBe("2024-08-28");
    expect(entry.body).toBe("First.\n\n- milk\n- bread\n\nLast\nline.");
    expect(entry.source.cards).toEqual(["Tel Aviv Port", "Outdoor Walk"]);
    expect(entry.media).toHaveLength(1);
  });

  it("does not lose writing that sits beside a photo, or outside any <p>", async () => {
    const beside = await only(htmlPage(`<body><div class="pageHeader">28 August 2024</div><div class="content"><img src="../Resources/a.jpg"><p>Words.</p></div></body>`, { "a.jpg": "x" }));
    expect(beside.body).toBe("Words.");
    const loose = await only(htmlPage(`<body><div class="pageHeader">28 August 2024</div><div>Words<br>here.</div></body>`));
    expect(loose.body).toBe("Words\nhere.");
  });

  it("reads Hebrew, and drops script and style", async () => {
    const entry = await only(onePage({ file: "x.html", header: "יום רביעי, 28 באוגוסט 2024", title: "בים", paragraphs: ["היה <b>נהדר</b>&nbsp;🌊<script>alert(1)</script>"] }));
    expect(entry.occurredOn).toBe("2024-08-28");
    expect(entry.body).toBe("בים\nהיה נהדר 🌊");
  });

  it("lists what a page shows but the zip lacks, and leaves the web alone", async () => {
    const entry = await only(
      htmlPage(
        `<body><div class="pageHeader">28 August 2024</div><img src="../Resources/gone.heic"><img src="../Resources/scan.pdf"><img src="https://example.com/x.jpg"><img src="data:image/png;base64,AAAA"><a href="https://example.com/">x</a><p>Words</p></body>`,
        { "scan.pdf": "x" },
      ),
    );
    expect(entry.media).toEqual([]);
    expect(entry.leftOut).toEqual([
      { name: "gone.heic", why: "The file is not in the export" },
      { name: "scan.pdf", why: "This kind of file cannot come in" },
    ]);
  });

  it("prefers the file name's day, and keeps a time only on the same day", async () => {
    const at = async (file: string, header: string) => {
      const entry = await only(onePage({ file, header, paragraphs: ["x"] }), "Asia/Jerusalem");
      return [entry.occurredOn, entry.occurredAt];
    };
    expect(await at("2024-08-27_Trip.html", "August 28, 2024 at 3:45 PM")).toEqual(["2024-08-27", null]);
    expect(await at("2024-08-28.html", "August 28, 2024 at 3:45\u202fPM")).toEqual(["2024-08-28", "2024-08-28T12:45:00.000Z"]);
    expect(await at("trip.html", "28.8.2024, 09:05")).toEqual(["2024-08-28", "2024-08-28T06:05:00.000Z"]);
  });

  it("settles 03/04/2024 by the rest of the export, or leaves it out", async () => {
    const pages = (...headers: string[]) => appleZip(headers.map((header, index) => ({ file: `entry${index}.html`, header, paragraphs: [`Entry ${index}`] })));
    expect((await entriesOf(pages("03/04/2024", "28/08/2024"))).map((one) => one.occurredOn)).toEqual(["2024-04-03", "2024-08-28"]);
    expect((await entriesOf(pages("03/04/2024", "08/28/2024"))).map((one) => one.occurredOn)).toEqual(["2024-03-04", "2024-08-28"]);
    const why = "Its date can be read two ways, and nothing else in the export says which is right";
    expect(await skipsOf(pages("03/04/2024"))).toEqual([{ occurred_on: null, what: "Entry 0", why }]);
    expect(await skipsOf(pages("03/04/2024", "28/08/2024", "08/28/2024"))).toEqual([{ occurred_on: null, what: "Entry 0", why }]);
    expect(await skipsOf(pages("Some day"))).toEqual([{ occurred_on: null, what: "Entry 0", why: "Its date could not be read" }]);
    const named = appleZip([{ file: "2024-04-03.html", header: "03/04/2024", paragraphs: ["a"] }, { file: "b.html", header: "05/06/2024", paragraphs: ["b"] }]);
    expect((await entriesOf(named)).map((one) => one.occurredOn)).toEqual(["2024-04-03", "2024-06-05"]);
  });

  it("notes a page that is too large or too tangled, and reads the others", async () => {
    const zip = appleZip([
      ["2024-01-01.html", `<p>${"x".repeat(5 * 1024 * 1024 + 1)}</p>`],
      ["2024-01-02.html", "<div>".repeat(400_000)],
      ["2024-01-03.html", "<br>".repeat(400_000)],
      { file: "2024-01-04.html", header: "January 4, 2024", paragraphs: ["Fine"] },
    ]);
    const all = await readAll(zip);
    expect(all.map((one) => ("entry" in one ? one.entry.body : `${one.skipped.occurred_on} ${one.skipped.why}`))).toEqual([
      "2024-01-01 The page is larger than 5 MB",
      "2024-01-02 The page could not be read",
      "2024-01-03 The page could not be read",
      "Fine",
    ]);
  });
});

describe("dates", () => {
  it("reads a header in any of these languages", () => {
    const date = new Date(Date.UTC(2024, 0, 9, 12));
    for (const locale of ["en-US", "en-GB", "he", "es", "fr", "de", "it", "pt-BR", "nl", "ja", "zh-CN", "ko", "ru", "ar-EG", "ar-SY", "sv", "pl", "tr", "uk"]) {
      for (let month = 0; month < 12; month += 1) {
        for (const dateStyle of ["full", "long", "medium"] as const) {
          date.setUTCMonth(month);
          const header = new Intl.DateTimeFormat(locale, { dateStyle, timeZone: "UTC" }).format(date);
          const read = readHeader(header);
          const want = `2024-${String(month + 1).padStart(2, "0")}-09`;
          if (read.kind === "ambiguous") expect([read.dayFirst, read.monthFirst], `${locale} ${header}`).toContain(want);
          else expect(read, `${locale} ${header}`).toMatchObject({ kind: "day", on: want });
        }
      }
    }
  });

  it.each([
    ["2024年8月28日 水曜日", "2024-08-28", null],
    ["2024年8月28日 下午3:45", "2024-08-28", "15:45"],
    ["2024년 8월 28일 수요일 오전 12:10", "2024-08-28", "00:10"],
    ["٢٨ أغسطس ٢٠٢٤", "2024-08-28", null],
    ["2024/8/28", "2024-08-28", null],
    ["2024. 8. 28.", "2024-08-28", null],
    ["28/8/2024", "2024-08-28", null],
    ["04/04/2024", "2024-04-04", null],
    ["mercredi 28 août 2024 à 15h45", "2024-08-28", "15:45"],
    ["mar. 27 août 2024", "2024-08-27", null],
    ["Mittwoch, 28. August 2024 um 09:05", "2024-08-28", "09:05"],
    ["\u200fיום רביעי, 28 באוג׳ 2024", "2024-08-28", null],
    ["August 28th, 2024 12:30 a.m.", "2024-08-28", "00:30"],
  ])("reads %s", (header, on, time) => {
    expect(readHeader(header)).toMatchObject({ kind: "day", on, time });
  });

  it.each(["", "August 2024", "28 August", "31 February 2024", "28 August 24", "28/08/24", "28 August 2567", "99/99/2024", "A walk"])("does not guess at %j", (header) => {
    expect(readHeader(header)).toEqual({ kind: "none" });
  });

  it("tells a line that is a date from one that mentions one", () => {
    for (const line of ["28 de agosto de 2024", "Wednesday, August 28, 2024 at 3:45 PM", "2024年8月28日 水曜日", "יום רביעי, 28 באוגוסט 2024"]) expect(isOnlyDate(line), line).toBe(true);
    for (const line of ["On 28 August 2024 we went to the sea", "A walk"]) expect(isOnlyDate(line), line).toBe(false);
  });

  it("says nothing about the order when the export says both", () => {
    const orders = new DigitOrders();
    expect(orders.order).toBeNull();
    orders.add(readHeader("28/08/2024"));
    expect(orders.order).toBe("day_first");
    orders.add(readHeader("08/28/2024"));
    expect(orders.order).toBeNull();
  });

  it("dates an instant on the clocks of its zone", () => {
    expect(dayOfInstant("2024-12-31T23:30:00Z", "GMT+0200", "UTC")).toEqual({ on: "2025-01-01", at: "2024-12-31T23:30:00.000Z" });
    expect(dayOfInstant("2025-01-01T03:00:00+0000", "America/New_York", "UTC")!.on).toBe("2024-12-31");
    expect(instantOn("2024-08-28", "09:00", "Nowhere/Atall")).toBeNull();
  });
});

describe("a zip nobody should trust", () => {
  const journal: ZipPart = { name: "Journal.json", data: JSON.stringify({ entries: [dayOneEntry()] }) };

  it("says what is wrong with one that is not an export", async () => {
    expect(await refusal(Buffer.from("not a zip"))).toMatch(/not a zip/);
    expect(await refusal(makeZip([journal]).subarray(0, 150))).toMatch(/not a zip/);
    expect(await refusal(makeZip([]))).toMatch(/empty/);
    expect(await refusal(makeZip([{ name: "a/one.zip", data: "x" }, { name: "a/two.zip", data: "x" }]))).toMatch(/holds other zips/);
    expect(await refusal(makeZip([{ ...journal, encrypted: true }]))).toMatch(/password/);
    expect(await refusal(makeZip([{ name: "Journal.dayone/entries/1.doentry", data: "<plist/>" }]))).toMatch(/choose JSON/);
    expect(await refusal(makeZip([{ name: "Journal.md", data: "# x" }, { name: "photos/a.jpeg", data: "x" }]))).toMatch(/choose JSON/);
    expect(await refusal(makeZip([{ name: "Journal.pdf", data: "%PDF" }]))).toMatch(/choose JSON/);
    expect(await refusal(makeZip([{ name: "data.json", data: "{}" }]))).toMatch(/not an export from Day One or Apple Journal/);
    const own = [{ name: "journal.json", data: '{"exported_at":"x","entries":[{"id":1}]}' }, { name: "entries/2024-01-01-1/entry.json", data: "{}" }];
    expect(await refusal(makeZip(own))).toMatch(/Second Self itself/);
  });

  it("passes on the disk's own errors", async () => {
    await expect(openExport(path.join(dir, "nothing.zip"), "UTC")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("ignores entries whose names climb out, and still reads the rest", async () => {
    const names = ["../../etc/passwd.jpeg", "/photos/aa.jpeg", "C:/photos/aa.jpeg", "..\\photos\\aa.jpeg"];
    const record = dayOneEntry({ photos: [{ md5: "aa", filename: "../../../evil.jpeg" }, { md5: "bb", filename: "..\\up\\two.jpeg" }] });
    const zip = makeZip([
      { name: "Journal.json", data: JSON.stringify({ entries: [record] }) },
      ...names.map((name) => ({ name, data: "x" })),
      { name: "photos\\bb.jpeg", data: "ok" },
    ]);
    const entry = await only(zip);
    expect(entry.leftOut).toEqual([{ name: "evil.jpeg", why: "The file is not in the export" }]);
    expect(entry.media.map((one) => [one.zipPath, one.filename])).toEqual([["photos/bb.jpeg", "two.jpeg"]]);
    const found = await opened(zip);
    for (const name of names) await expect(found.copyOut(name, path.join(dir, "never"))).rejects.toThrow(ImportError);
    await found.close();
    expect(existsSync(path.join(dir, "never"))).toBe(false);
  });

  it("copies a file out whole, and only when its size is the one it claims", async () => {
    const target = path.join(dir, "copy");
    const photo = Buffer.from("a photo's bytes ".repeat(20_000));
    const found = await opened(makeZip([journal, { name: "photos/a.jpeg", data: photo }]));
    expect(await found.copyOut("photos/a.jpeg", target)).toBe(photo.length);
    expect((await readFile(target)).equals(photo)).toBe(true);
    await rm(target);
    await expect(found.copyOut("photos/a.jpeg", target, AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
    await found.close();

    for (const [says, real] of [[10, 50_000_000], [5000, 100]] as const) {
      const lying = await opened(lyingZip("photos/bomb.jpeg", says, real, [journal]));
      await expect(lying.copyOut("photos/bomb.jpeg", target)).rejects.toThrow(/damaged/);
      await lying.close();
      expect(existsSync(target)).toBe(false);
    }
  });

  it("notices a byte that changed on the way, when the size still fits", async () => {
    const zip = makeZip([journal, { name: "photos/a.jpeg", data: "a photo's bytes", store: true }]);
    zip[zip.indexOf("a photo's bytes") + 3]! ^= 1;
    const found = await opened(zip);
    const target = path.join(dir, "flipped");
    await expect(found.copyOut("photos/a.jpeg", target)).rejects.toThrow(/damaged/);
    await found.close();
    expect(existsSync(target)).toBe(false);
  });

  it("refuses a journal that unpacks to more than it says, or to more than any journal", async () => {
    const more = { ...journal, saysSize: 20 };
    await expect(readAll(makeZip([more]))).rejects.toThrow(/damaged/);
    await expect(readAll(makeZip([{ ...journal, saysSize: 2 * 1024 ** 3 }]))).rejects.toThrow(/shorter range/);
  });

  it("reads the zip64 records that exports over 4 GB have", async () => {
    const entry = await only(makeZip([{ ...journal, zip64: true }, { name: "photos/a.jpeg", data: "x", zip64: true }]));
    expect(entry.body).toBe("A quiet day.");
  });

  it("reads names a Mac wrote without saying they are UTF-8, with accents apart", async () => {
    const zip = makeZip([
      { name: "index.html", data: "" },
      { name: "Entries/a.html", data: `<div class="pageHeader">28 August 2024</div><img src="../Resources/caf%C3%A9.jpg"><p>x</p>` },
      { name: Buffer.from("Resources/café.jpg".normalize("NFD")), data: "x" },
    ]);
    expect((await only(zip)).media).toHaveLength(1);
  });

  it("is not slowed down by text made to be slow", async () => {
    const size = 1024 * 1024;
    const texts = ["[".repeat(size), "[](dayone-moment:".repeat(size / 16), "`".repeat(size), " ".repeat(size)];
    const began = performance.now();
    await readAll(dayOneZip({ Journal: texts.map((text) => dayOneEntry({ text: `x${text}x` })) }));
    await readAll(onePage({ header: `${"#".repeat(size)}`, show: [], paragraphs: [`<img src="${"#a".repeat(size)}\nx">x`] }));
    await readAll(htmlPage(`<img src="x${"#".repeat(size)}\nx"><p>x</p>`));
    expect(performance.now() - began).toBeLessThan(5000);
  });

  it("keeps journal text out of every error", async () => {
    const secret = "SECRETWORDS";
    const zip = makeZip([{ name: "Journal.json", data: `{"entries":[{"text":"${secret}" oops}]}` }]);
    expect(JSON.stringify(await readAll(zip))).not.toContain(secret);
  });
});
