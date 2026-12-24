import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { ai } from "../src/ai";
import { db } from "../src/db";
import { correctTranscript } from "../src/domain/transcripts";
import { QUEUES } from "../src/pipeline";
import { exportPaging } from "../src/http/routes/journal";
import { FakeEmbedding, FakeSpeech, FakeVision } from "./support/fake-ai";
import { Client, assetsOf, client, count, createOwner, currentTranscriptOf, firstAsset, mediaEntry, performJobs, process, reload, runsOf, textEntry } from "./support/helpers";
import { mediaFiles } from "./support/media-files";
import { queue } from "./support/setup";

function unzip(data: Buffer): Record<string, Buffer> {
  const dir = mkdtempSync(path.join(os.tmpdir(), "export-"));
  try {
    writeFileSync(path.join(dir, "export.zip"), data);
    execFileSync("unzip", ["-q", path.join(dir, "export.zip"), "-d", path.join(dir, "out")]);
    const files: Record<string, Buffer> = {};
    const walk = (folder: string) => {
      for (const name of readdirSync(folder)) {
        const full = path.join(folder, name);
        if (statSync(full).isDirectory()) walk(full);
        else files[path.relative(path.join(dir, "out"), full)] = readFileSync(full);
      }
    };
    walk(path.join(dir, "out"));
    return files;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("the journal over HTTP", () => {
  let api: Client;

  beforeEach(async () => {
    api = await client();
    await api.signIn(await createOwner());
  });

  test("a typed entry is saved first, then processed in the background", async () => {
    const created = await api.post("/api/entries", { occurred_on: "2026-11-24", client_uid: "abc-1", inputs: [{ text: "Tuesday was a long day. I want to sleep earlier." }] });
    expect(created.status).toBe(201);
    expect(queue.ready.map((job) => job.name)).toEqual([QUEUES.normalize]);

    let entry = created.json.entry;
    expect([entry.kind, entry.origin, entry.status, entry.occurred_on]).toEqual(["text", "live", "saved", "2026-11-24"]);
    expect(entry.preview).toBe("Tuesday was a long day. I want to sleep earlier."); // readable before processing
    expect(entry.inputs[0].transcript).toBeNull();

    await performJobs();
    entry = await api.entry(entry.id);
    expect(entry.status).toBe("ready");
    expect(entry.inputs[0].transcript.text).toBe("Tuesday was a long day. I want to sleep earlier.");
    expect(entry.inputs[0].moments).toHaveLength(1);
  });

  test("the outbox can retry a save without creating a duplicate", async () => {
    expect((await api.post("/api/entries", { client_uid: "same-uid", inputs: [{ text: "Only once." }] })).status).toBe(201);
    expect((await api.post("/api/entries", { client_uid: "same-uid", inputs: [{ text: "Only once." }] })).status).toBe(200);
    expect(await count("entries")).toBe(1);
    expect(queue.ready).toHaveLength(1); // and it is processed once
  });

  test("an addition resent by the outbox as a new entry is not saved twice", async () => {
    // The phone's outbox sends an addition with its id as the input's
    // client_uid. If the phone later lost track of it, the same id comes back
    // as a new entry's client_uid: that is the addition, already saved.
    const entry = await process(await textEntry("The first part."));
    expect((await api.post(`/api/entries/${entry.id}/inputs`, { text: "Added later.", client_uid: "outbox-item" })).status).toBe(201);
    const again = await api.post("/api/entries", { client_uid: "outbox-item", inputs: [{ text: "Added later.", client_uid: "outbox-item:0" }] });
    expect(again.status).toBe(200);
    expect(again.json.entry.id).toBe(entry.id);
    expect(await count("entries")).toBe(1);
  });

  test("an entry with no input is refused", async () => {
    expect((await api.post("/api/entries", { inputs: [] })).status).toBe(400);
    expect((await api.post("/api/entries", {})).status).toBe(400);
    expect((await api.post("/api/entries", { inputs: [{ text: "  " }] })).status).toBe(422);
    expect(await count("entries")).toBe(0);
  });

  test("a recording is uploaded straight to storage and attached to a new entry", async () => {
    const signedId = await api.upload(mediaFiles.tone(), "audio/mp4;codecs=mp4a");
    const created = await api.post("/api/entries", { origin: "imported", occurred_on: "2026-11-20", inputs: [{ kind: "audio", signed_id: signedId, duration_ms: 2000 }] });
    expect(created.status).toBe(201);

    const input = created.json.entry.inputs[0];
    expect([created.json.entry.kind, created.json.entry.origin]).toEqual(["voice", "imported"]);
    expect([input.kind, input.content_type, input.duration_ms]).toEqual(["audio", "audio/mp4", 2000]);

    const redirect = await api.get(input.media_url);
    expect(redirect.status).toBe(302);
    expect(redirect.headers.location).toMatch(/^\/api\/files\//);
    // The link itself needs no session: it is signed, and it expires.
    const file = await api.app.inject({ method: "GET", url: redirect.headers.location as string });
    expect(file.statusCode).toBe(200);
    expect(file.headers["content-type"]).toBe("audio/mp4");
    expect(file.rawPayload.equals(readFileSync(mediaFiles.tone()))).toBe(true); // the original comes back byte for byte
  });

  test("only audio, video and images can be uploaded", async () => {
    const refused = await api.post("/api/uploads", { blob: { filename: "x.exe", byte_size: 10, checksum: "abc", content_type: "application/octet-stream" } });
    expect(refused.status).toBe(422);
    expect((await api.post("/api/uploads", { blob: { filename: "x.mp4", byte_size: 0, content_type: "video/mp4" } })).status).toBe(422);
    expect((await api.post("/api/entries", { inputs: [{ kind: "audio", signed_id: "forged" }] })).status).toBe(422);
  });

  test("the entry date can be put right without touching the upload date", async () => {
    const entry = await textEntry("A page from last Tuesday.", "2026-11-28");
    const changed = await api.patch(`/api/entries/${entry.id}`, { occurred_on: "2026-11-24" });
    expect(changed.status).toBe(200);
    expect(changed.json.entry.occurred_on).toBe("2026-11-24");
    expect(changed.json.entry.uploaded_at).toBe(entry.created_at.toISOString());

    expect((await api.patch(`/api/entries/${entry.id}`, { occurred_on: "not a date" })).status).toBe(422);
    expect((await api.patch(`/api/entries/${entry.id}`, { occurred_on: "2026-13-45" })).status).toBe(422);
    expect((await api.patch(`/api/entries/${entry.id}`, {})).status).toBe(400);
    expect((await api.patch("/api/entries/999999", { occurred_on: "2026-11-24" })).status).toBe(404);
  });

  test("the timeline is ordered by entry date and pages with a cursor", async () => {
    for (const date of ["2026-11-01", "2026-11-03", "2026-11-02"]) await process(await textEntry(`Entry for ${date}.`, date));

    const first = (await api.get("/api/entries?limit=2")).json;
    expect(first.entries.map((entry: { occurred_on: string }) => entry.occurred_on)).toEqual(["2026-11-03", "2026-11-02"]);
    expect(first.entries[0].moment_count).toBe(1);
    const second = (await api.get(`/api/entries?limit=2&cursor=${first.next_cursor}`)).json;
    expect(second.entries.map((entry: { occurred_on: string }) => entry.occurred_on)).toEqual(["2026-11-01"]);
    expect(second.next_cursor).toBeNull();

    expect((await api.get("/api/entries?on=2026-11-02")).json.entries).toHaveLength(1);
  });

  test("a session takes extra notes afterwards", async () => {
    const entry = await process(await textEntry("What I said on the walk."));
    const added = await api.post(`/api/entries/${entry.id}/inputs`, { text: "Later: I was talking about the move.", client_uid: "note-1" });
    expect(added.status).toBe(201);
    expect(added.json.entry.inputs.map((input: { role: string }) => input.role)).toEqual(["original", "addition"]);
    expect(added.json.entry.status).toBe("processing");

    await api.post(`/api/entries/${entry.id}/inputs`, { text: "Later: I was talking about the move.", client_uid: "note-1" });
    expect(await assetsOf(entry)).toHaveLength(2); // a retried note is not added twice

    await performJobs();
    const detail = await api.entry(entry.id);
    expect(detail.inputs.flatMap((input) => input.moments!.map((moment) => moment.text))).toEqual(["What I said on the walk.", "Later: I was talking about the move."]);
    expect(detail.status).toBe("ready");
  });

  test("correcting a transcript keeps the original, flags nothing, and re-reads the entry", async () => {
    const vision = new FakeVision("Met Aviv at the peer.", [{ text: "peer", reason: "smudged" }]);
    const entry = await mediaEntry("image", mediaFiles.page(), "image/png", "photo");
    await ai.with({ vision }, () => process(entry));
    const input = await firstAsset(entry);

    let detail = await api.entry(entry.id);
    expect(detail.uncertain_count).toBe(1);
    expect(detail.inputs[0]!.transcript!.uncertain[0]!.text).toBe("peer");

    const corrected = await api.patch(`/api/inputs/${input.id}/transcript`, { text: "Met Aviv at the pier." });
    expect(corrected.status).toBe(200);
    expect(corrected.json.entry.uncertain_count).toBe(0);
    await performJobs();

    const versions = (await api.get(`/api/inputs/${input.id}/transcripts`)).json.transcripts;
    expect(versions.map((t: { version: number; source: string; text: string }) => [t.version, t.source, t.text])).toEqual([
      [1, "machine", "Met Aviv at the peer."],
      [2, "user", "Met Aviv at the pier."],
    ]);
    detail = await api.entry(entry.id);
    expect(detail.inputs[0]!.moments!.map((moment) => moment.text)).toEqual(["Met Aviv at the pier."]);
    expect(detail.inputs[0]!.transcript!.versions).toBe(2);
    expect((await runsOf(entry)).at(-1)!.trigger).toBe("correction");

    expect((await api.patch(`/api/inputs/${input.id}/transcript`, { text: "   " })).status).toBe(422);
  });

  test("flagged words can be confirmed without editing", async () => {
    const vision = new FakeVision("Met Aviv.", [{ text: "Aviv", reason: "smudged" }]);
    const entry = await mediaEntry("image", mediaFiles.page(), "image/png", "photo");
    await ai.with({ vision }, () => process(entry));

    const confirmed = await api.post(`/api/inputs/${(await firstAsset(entry)).id}/transcript/confirm`);
    expect(confirmed.status).toBe(200);
    expect(confirmed.json.entry.uncertain_count).toBe(0);
    expect(await count("transcripts")).toBe(1);
  });

  test("archiving hides an entry from the timeline and search, and it can come back", async () => {
    const entry = await process(await textEntry("Something about lighthouses."));
    expect((await api.post(`/api/entries/${entry.id}/archive`)).status).toBe(200);

    expect((await api.get("/api/entries")).json.entries).toEqual([]);
    expect((await api.get("/api/search?q=lighthouses")).json.results).toEqual([]);
    expect((await api.get("/api/entries?archived=1")).json.entries.map((e: { id: number }) => e.id)).toEqual([entry.id]);
    expect(await count("entries")).toBe(1); // nothing is deleted

    await api.post(`/api/entries/${entry.id}/unarchive`);
    expect((await api.get("/api/search?q=lighthouses")).json.results).toHaveLength(1);
  });

  test("archived=false lists the entries that are not archived", async () => {
    const kept = await textEntry("Still here.");
    const gone = await textEntry("Put away.");
    await api.post(`/api/entries/${gone.id}/archive`);
    const ids = async (value: string) => (await api.get(`/api/entries?archived=${value}`)).json.entries.map((entry: { id: number }) => entry.id);
    expect(await ids("false")).toEqual([kept.id]);
    expect(await ids("0")).toEqual([kept.id]);
    expect(await ids("true")).toEqual([gone.id]);
    expect(await ids("1")).toEqual([gone.id]);
  });

  test("an id too long to be one is a 404, not a server error", async () => {
    const id = "9".repeat(20);
    const answers = [
      await api.get(`/api/entries/${id}`),
      await api.patch(`/api/entries/${id}`, { occurred_on: "2026-11-27" }),
      await api.post(`/api/entries/${id}/archive`),
      await api.post(`/api/entries/${id}/inputs`, { text: "More." }),
      await api.get(`/api/inputs/${id}/transcripts`),
    ];
    expect(answers.map((answer) => answer.status)).toEqual([404, 404, 404, 404, 404]);
  });

  test("search finds moments by word, with stemming, a date range and highlights", async () => {
    await process(await textEntry("I went sailing with Dana. The harbour was calm.", "2026-11-10"));
    await process(await textEntry("Dana wants to sail to Greece next year.", "2026-11-20"));
    await process(await textEntry("Spent the day on the tax return.", "2026-11-21"));

    type Result = { highlight: { text: string; hit: boolean }[]; entry: { occurred_on: string } };
    let results: Result[] = (await api.get("/api/search?q=sailing")).json.results;
    expect(results).toHaveLength(2);
    expect(results.every((result) => result.highlight.some((piece) => piece.hit))).toBe(true);
    const tenth = results.find((result) => result.entry.occurred_on === "2026-11-10")!;
    expect(tenth.highlight.filter((piece) => piece.hit).map((piece) => piece.text)).toEqual(["sailing"]);

    results = (await api.get("/api/search?q=sailing&from=2026-11-15")).json.results;
    expect(results.map((result) => result.entry.occurred_on)).toEqual(["2026-11-20"]);
    expect((await api.get(`/api/search?q=${encodeURIComponent('"tax return" -sailing')}`)).json.results).toHaveLength(1);
    expect((await api.get("/api/search?q=%20%20")).json.results).toEqual([]);
    expect((await api.get(`/api/search?q=${encodeURIComponent("'); DROP TABLE moments; --")}`)).status).toBe(200);
    expect(await count("moments")).toBe(3);
  });

  test("search also finds moments by meaning when an embedding model is configured", async () => {
    const embedding = new FakeEmbedding();
    const results = await ai.with({ embedding }, async () => {
      await process(await textEntry("zzzz zzzz zzzz buzzing"));
      await process(await textEntry("quiet evening with a book"));
      return (await api.get("/api/search?q=zzz")).json.results;
    });
    expect([...new Set(results.map((result: { matched: string }) => result.matched))]).toEqual(["meaning"]);
    expect(results[0].text).toMatch("buzzing");
    // Moments are embedded as documents and the search as a query (Gemini embeds the two differently).
    expect(embedding.purposes).toEqual(["document", "document", "query"]);
  });

  test("how close a meaning must be is the embedding model's call, not one number for all", async () => {
    // To the fake, "a lazy zebra" is about 0.53 from "zzz": inside the old
    // global cut-off of 0.75, outside a model that asks for 0.3.
    const search = (embedding: FakeEmbedding) => ai.with({ embedding }, async () => (await api.get("/api/search?q=zzz")).json.results.map((result: { text: string }) => result.text));
    await ai.with({ embedding: new FakeEmbedding() }, async () => {
      await process(await textEntry("zzzz zzzz zzzz buzzing"));
      await process(await textEntry("a lazy zebra"));
    });
    expect(await search(new FakeEmbedding(0.75))).toEqual(["zzzz zzzz zzzz buzzing", "a lazy zebra"]);
    expect(await search(new FakeEmbedding(0.3))).toEqual(["zzzz zzzz zzzz buzzing"]);
  });

  test("every pass on an entry can be opened with its input and output", async () => {
    const entry = await process(await textEntry("One thing. Another thing."));
    const { runs } = (await api.get(`/api/entries/${entry.id}/runs`)).json;
    expect(runs.map((run: { pass: string }) => run.pass)).toEqual(["connect", "extract", "segment", "normalize"]);
    const segment = runs[2];
    expect(segment.input.text).toBe("One thing. Another thing.");
    expect(segment.rule_version).toBe("segment@1");
    expect(segment.output.moments.length).toBeGreaterThan(0);
  });

  test("a failed entry can be retried, and passes can be forced to run again", async () => {
    const entry = await process(await textEntry("Run me again please."));
    const accepted = await api.post(`/api/entries/${entry.id}/reprocess`, { passes: ["segment", "bogus"] });
    expect(accepted.status).toBe(202);
    expect(accepted.json.entry.status).toBe("processing");
    await performJobs();

    const segments = await runsOf(entry, "segment");
    expect(segments).toHaveLength(2);
    expect(segments[1]!.trigger).toBe("rerun");
    expect((await reload(entry)).status).toBe("ready");

    expect((await api.post(`/api/entries/${entry.id}/reprocess`, { versions: { segment: 99 } })).status).toBe(404);
  });

  test("the export holds every original file, every transcript version and the records", async () => {
    const signedId = await api.upload(mediaFiles.tone(), "audio/mp4");
    const speech = new FakeSpeech([{ text: "Spoken words.", start_ms: 0, end_ms: 900, confidence: 0.9 }]);
    const created = await api.post("/api/entries", { occurred_on: "2026-11-20", inputs: [{ kind: "audio", signed_id: signedId }] });
    await ai.with({ speech_to_text: speech }, () => performJobs());
    const voice = created.json.entry;
    await correctTranscript(await currentTranscriptOf(await firstAsset(voice)), "Spoken words, corrected.");
    const text = await process(await textEntry("Typed words.", "2026-11-21"));

    const response = await api.get("/api/export");
    expect(response.status).toBe(200);
    expect(response.headers["content-disposition"]).toMatch(/second-self-export-.*\.zip/);

    const files = unzip(response.raw);
    expect(files[`entries/2026-11-20-entry-${voice.id}/01-audio.m4a`]!.equals(readFileSync(mediaFiles.tone()))).toBe(true);
    expect(files[`entries/2026-11-20-entry-${voice.id}/transcript.txt`]!.toString()).toBe("Spoken words, corrected.");
    expect(files[`entries/2026-11-21-entry-${text.id}/01-text.txt`]!.toString()).toBe("Typed words.");

    // journal.json keeps the small top-level records; each entry's details sit in its own folder.
    const journal = JSON.parse(files["journal.json"]!.toString());
    const listed = journal.entries.find((entry: { id: number }) => entry.id === voice.id);
    expect(listed).toMatchObject({ id: voice.id, occurred_on: "2026-11-20", folder: `entries/2026-11-20-entry-${voice.id}`, details: `entries/2026-11-20-entry-${voice.id}/entry.json` });
    expect(listed).not.toHaveProperty("pipeline_runs");
    expect(listed).not.toHaveProperty("inputs");
    expect(journal.entries.map((entry: { id: number }) => entry.id)).toEqual([voice.id, text.id]);

    const exported = JSON.parse(files[listed.details]!.toString());
    expect(exported).toMatchObject({ id: voice.id, folder: listed.folder });
    expect(exported.inputs[0].transcripts.map((t: { text: string }) => t.text)).toEqual(["Spoken words.", "Spoken words, corrected."]);
    expect(exported.pipeline_runs.some((run: { pass: string }) => run.pass === "normalize")).toBe(true);
    expect(exported.pipeline_runs.find((run: { pass: string }) => run.pass === "segment").input.text).toBe("Spoken words.");
    expect(exported.moments.map((m: { text: string; active: boolean }) => [m.text, m.active])).toEqual([["Spoken words.", true]]);
    expect(JSON.parse(files[`entries/2026-11-21-entry-${text.id}/entry.json`]!.toString()).inputs[0].transcripts[0].text).toBe("Typed words.");
    expect(journal.rulebooks.map((rulebook: { pass: string; version: number }) => `${rulebook.pass}@${rulebook.version}`).sort()).toEqual([
      "connect@1", "connect@2", "extract@1", "extract@2", "extract@3", "normalize@1", "normalize@2", "propose@1", "propose@2", "propose@3", "propose@4", "resolve@1", "segment@1",
    ]);
  });

  test("the export reads the journal a page at a time and leaves nothing out", async () => {
    exportPaging.size = 2;
    try {
      const made = [];
      for (const day of ["2026-11-05", "2026-11-01", "2026-11-03", "2026-11-03", "2026-11-02"]) made.push(await textEntry(`Written about ${day}.`, day));
      for (const title of ["One", "Two", "Three", "Four", "Five"]) await api.post("/api/tasks", { title });

      const files = unzip((await api.get("/api/export")).raw);
      const journal = JSON.parse(files["journal.json"]!.toString());
      const expected = [...made].sort((a, b) => a.occurred_on.localeCompare(b.occurred_on) || a.id - b.id);
      expect(journal.entries.map((entry: { id: number }) => entry.id)).toEqual(expected.map((entry) => entry.id));
      for (const entry of journal.entries) expect(JSON.parse(files[entry.details]!.toString()).inputs[0].kind).toBe("text");
      expect(journal.tasks.map((task: { title: string }) => task.title)).toEqual(["One", "Two", "Three", "Four", "Five"]);
      expect(journal.entities).toEqual([]);
    } finally {
      exportPaging.size = 200;
    }
  });

  test("the export adds file after file without piling up listeners on the zip", async () => {
    const warnings: Error[] = [];
    const onWarning = (warning: Error) => warnings.push(warning);
    globalThis.process.on("warning", onWarning);
    try {
      for (let i = 0; i < 8; i += 1) await textEntry(`Entry ${i}.`); // two files each, well past ten
      const files = unzip((await api.get("/api/export")).raw);
      expect(Object.keys(files).length).toBeGreaterThan(16);
      await new Promise((resolve) => setImmediate(resolve)); // warnings are emitted on a later tick
      expect(warnings.filter((warning) => warning.name === "MaxListenersExceededWarning").map((warning) => warning.message)).toEqual([]);
    } finally {
      globalThis.process.off("warning", onWarning);
    }
  });

  test("status reports the models in use and what is in the journal", async () => {
    await process(await textEntry("One."));
    const status = (await ai.with({ speech_to_text: new FakeSpeech([]) }, () => api.get("/api/status"))).json;
    expect(status.models.speech_to_text).toEqual({ provider: "fake", model: "fake-speech" });
    expect(status.models.vision).toBeNull();
    expect([status.counts.entries, status.counts.moments, status.counts.failed]).toEqual([1, 1, 0]);
    expect(status.rulebooks.map((rulebook: { pass: string }) => rulebook.pass)).toEqual(["connect", "extract", "normalize", "propose", "resolve", "segment"]);
    expect(status.storage).toBe("local");
  });

  test("the journal answers 404 for things that do not exist", async () => {
    for (const url of ["/api/entries/999", "/api/entries/abc", "/api/entries/999/runs", "/api/inputs/999/transcripts", "/api/inputs/999/media", "/api/nope"]) {
      const response = await api.get(url);
      expect([url, response.status, response.json?.error]).toEqual([url, 404, "not_found"]);
    }
    expect((await db().selectFrom("entries").selectAll().execute()).length).toBe(0);
  });
});

test("an id with a character the database cannot keep is refused in a sentence", async () => {
  const api = await client();
  await api.signIn(await createOwner());
  const input = { kind: "text", text: "Hello" };
  for (const body of [{ inputs: [input], client_uid: "a\u0000b" }, { inputs: [{ ...input, client_uid: "a\u0000b" }] }]) {
    const response = await api.post("/api/entries", body);
    expect([response.status, response.json]).toEqual([422, { error: "invalid", message: "The id of this save has to be plain text, at most 200 characters." }]);
  }
});
