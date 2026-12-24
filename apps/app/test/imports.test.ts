import type { ImportFound, JournalImport } from "@second-self/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dayAndMonth } from "../src/lib/dates";
import {
  aboutDollars,
  canForget,
  defaultLimit,
  defaultYears,
  dollars,
  dollarsDown,
  entriesText,
  filesText,
  firstToShow,
  fractionOf,
  idAsked,
  limitProblem,
  offeredMost,
  pastText,
  pollEvery,
  readLimit,
  roomProblem,
  selection,
  showsReading,
  sizeText,
  spanText,
  stepOf,
  toOpen,
  withImport,
} from "../src/lib/imports";
import { sendZip, StoppedError } from "../src/lib/importUpload.web";
import type { PickedFile } from "../src/lib/pick.types";

vi.mock("../src/lib/api", () => ({
  ApiError: class extends Error {
    constructor(
      public status: number,
      public code: string,
      message: string,
    ) {
      super(message);
    }
  },
  OfflineError: class extends Error {},
}));

const found = (more: Partial<ImportFound> = {}): ImportFound => ({
  entries: 412,
  first_on: "2015-03-12",
  last_on: "2023-05-04",
  photos: 3,
  recordings: 1,
  films: 0,
  file_bytes: 1000,
  needed_bytes: 1000,
  already_here: 0,
  left_out: 0,
  notes: [],
  samples: [],
  room_bytes: null,
  ...more,
});

const one = (more: Partial<JournalImport> = {}): JournalImport => ({
  id: 1,
  source: "day_one",
  filename: "export.zip",
  status: "saved",
  status_detail: null,
  created_at: "2026-12-24T10:00:00Z",
  found: found(),
  saved: 412,
  failed: 0,
  undone_at: null,
  reading: null,
  ...more,
});

const reading = (state: "reading" | "paused" | "done") => ({ state, detail: null, of: 10, read: 2, failed: 0, limit_usd: 5, spent_usd: 1 });

describe("what the page shows", () => {
  it("tells a scan that failed from a save that stopped", () => {
    expect(stepOf(one({ status: "failed", found: null }))).toBe("scan_failed");
    expect(stepOf(one({ status: "failed" }))).toBe("save_failed");
    expect(stepOf(one({ status: "scanned" }))).toBe("found");
    expect(stepOf(one({ undone_at: "2026-12-24T11:00:00Z" }))).toBe("undone");
    expect(["uploading", "scanning", "saving", "saved"].map((status) => stepOf(one({ status: status as JournalImport["status"] })))).toEqual(["uploading", "scanning", "saving", "saved"]);
  });

  it("asks again only while something moves by itself", () => {
    expect(pollEvery(one({ status: "scanning", found: null }))).toBe(1500);
    expect(pollEvery(one({ status: "saving" }))).toBe(2000);
    expect(pollEvery(one({ reading: reading("reading") }))).toBe(4000);
    expect(pollEvery(one({ reading: reading("paused") }))).toBe(15_000);
    for (const still of [one(), one({ status: "scanned" }), one({ status: "failed" }), one({ reading: reading("done") }), one({ reading: reading("reading"), undone_at: "2026-12-24T11:00:00Z" })]) {
      expect(pollEvery(still)).toBeNull();
    }
  });

  it("comes back to the running import, then to one waiting for him", () => {
    const done = one({ id: 9 });
    const waiting = one({ id: 8, status: "scanned", saved: 0 });
    expect(firstToShow([done, waiting, one({ id: 7, status: "saving" })])).toBe(7);
    expect(firstToShow([done, waiting, one({ id: 6, reading: reading("reading") })])).toBe(6);
    expect(firstToShow([done, waiting])).toBe(8);
    expect(firstToShow([done, one({ id: 5, reading: reading("paused") })])).toBe(5);
    expect(firstToShow([done, one({ id: 4, undone_at: "2026-12-24T11:00:00Z", reading: reading("paused") })])).toBeNull();
    expect(firstToShow([])).toBeNull();
  });

  it("opens the import a link asks for, also one saved and never read", () => {
    const saved = one({ id: 9 });
    const running = one({ id: 7, status: "saving" });
    expect(toOpen([running, saved], null, 9)).toBe(9);
    // The address changed while the page was open.
    expect(toOpen([running, saved], 7, 9)).toBe(9);
    expect(toOpen([running, saved], "new", 9)).toBe(9);
    // One that is not there, or none asked for: as before.
    expect(toOpen([running, saved], null, 4)).toBe(7);
    expect(toOpen([saved], null, null)).toBe("new");
    expect(toOpen([running, saved], 9, null)).toBe(9);
    expect(toOpen([running, saved], "new", null)).toBe("new");
    expect(toOpen([running], 9, null)).toBe("new");
  });

  it("reads the import's id from the address", () => {
    expect(["12", undefined, "", "abc", "-1", "1.5", ["3", "4"]].map((id) => idAsked(id))).toEqual([12, null, null, null, null, null, 3]);
  });

  it("shows how far reading has got also while entries are saved again, and keeps asking", () => {
    const now = reading("reading");
    expect(pollEvery(one({ status: "failed", reading: now }))).toBe(4000);
    expect(showsReading(one())).toBe(true);
    for (const status of ["saving", "failed"] as const) {
      expect(showsReading(one({ status, reading: now }))).toBe(true);
      expect(showsReading(one({ status, reading: reading("paused") }))).toBe(false);
      expect(showsReading(one({ status }))).toBe(false);
    }
    expect(showsReading(one({ undone_at: "2026-12-24T11:00:00Z", reading: now }))).toBe(false);
    expect(showsReading(one({ status: "scanned" }))).toBe(false);
  });

  it("offers to forget a zip only before anything was saved and while no job runs", () => {
    expect(canForget(one({ status: "scanned", saved: 0 }))).toBe(true);
    expect(canForget(one({ status: "failed", found: null, saved: 0 }))).toBe(true);
    expect(canForget(one({ status: "failed", saved: 3 }))).toBe(false);
    expect(canForget(one({ status: "scanning", saved: 0 }))).toBe(false);
    expect(canForget(one({ status: "saving", saved: 0 }))).toBe(false);
  });

  it("puts an answer in its place in the list, and a new one first", () => {
    const list = [one({ id: 2 }), one({ id: 1 })];
    expect(withImport(list, one({ id: 1, saved: 5 })).map((item) => [item.id, item.saved])).toEqual([[2, 412], [1, 5]]);
    expect(withImport(list, one({ id: 3 })).map((item) => item.id)).toEqual([3, 2, 1]);
  });

  it("names a past import by where it came from and how it stands", () => {
    expect(pastText(one())).toEqual({ name: "Day One, 412 entries", state: "Saved" });
    expect(pastText(one({ failed: 2 })).state).toBe("Saved, except 2");
    expect(pastText(one({ source: null, found: null, status: "failed" }))).toEqual({ name: "export.zip", state: "Couldn't be looked through" });
    expect(pastText(one({ reading: reading("paused") })).state).toBe("Reading paused");
  });
});

describe("counts and sizes", () => {
  it("are said in plain words", () => {
    expect([entriesText(1), entriesText(2)]).toEqual(["1 entry", "2 entries"]);
    expect(entriesText(1234)).toBe(`${(1234).toLocaleString()} entries`);
    expect(filesText(found())).toBe("3 photos, 1 recording");
    expect(filesText(found({ photos: 0, recordings: 0 }))).toBe("");
    expect(spanText("2015-03-12", "2023-05-04")).toBe(`${dayAndMonth("2015-03-12")} to ${dayAndMonth("2023-05-04")}`);
    expect(spanText("2015-03-12", "2015-03-12")).toBe(dayAndMonth("2015-03-12"));
    expect(spanText(null, null)).toBe("");
  });

  it("go up to gigabytes", () => {
    const MB = 1024 * 1024;
    expect([0, 10, 2048, 1.5 * MB, 312 * MB, 1023.8 * MB, 2.25 * 1024 * MB].map(sizeText)).toEqual(["0 KB", "1 KB", "2 KB", "1.5 MB", "312 MB", "1.0 GB", "2.3 GB"]);
  });

  it("keep a bar between empty and full", () => {
    expect([fractionOf(0, 0), fractionOf(1, 4), fractionOf(9, 4)]).toEqual([0, 0.25, 1]);
  });

  it("say when the files do not fit, and nothing when room is not counted", () => {
    expect(roomProblem(found({ needed_bytes: 5000, room_bytes: null }))).toBeNull();
    expect(roomProblem(found({ needed_bytes: 5000, room_bytes: 5000 }))).toBeNull();
    expect(roomProblem(found({ needed_bytes: 5000, room_bytes: 2048 }))).toContain("need 5 KB and the journal has room for 2 KB");
  });
});

describe("what reading costs", () => {
  const years = [
    { year: 2023, entries: 100, estimate_usd: 4 },
    { year: 2021, entries: 200, estimate_usd: 8.2 },
    { year: 2022, entries: 50, estimate_usd: 2 },
  ];

  it("writes dollars short, and says an estimate is one", () => {
    expect([30, 3.2, 0.42, 0, 0.001, 1234.5].map(dollars)).toEqual(["$30", "$3.20", "$0.42", "$0", "less than $0.01", "$1,234.50"]);
    expect([aboutDollars(3.2), aboutDollars(0.004)]).toEqual(["about $3.20", "less than $0.01"]);
    expect(dollarsDown(12.999)).toBe("$12.99");
  });

  it("keeps $5 of the month back, never offering over what is left or under $1 while there is that much", () => {
    expect([null, 40, 12.349, 5.5, 1, 0.4, 0, -2].map(offeredMost)).toEqual([1000, 35, 7.34, 1, 1, 0.4, 0, 0]);
  });

  it("selects every year that fits, else the newest that do, and always one", () => {
    expect(defaultYears(years, null)).toEqual([2023, 2022, 2021]);
    expect(defaultYears(years, 40)).toEqual([2023, 2022, 2021]);
    expect(defaultYears(years, 12)).toEqual([2023, 2022]);
    expect(defaultYears(years, 6)).toEqual([2023]);
    // The newest only: a cheap older year does not jump over a dear one.
    expect(defaultYears([{ year: 2023, entries: 1, estimate_usd: 1 }, { year: 2022, entries: 1, estimate_usd: 9 }, { year: 2021, entries: 1, estimate_usd: 1 }], 10)).toEqual([2023]);
    expect(defaultYears([], 10)).toEqual([]);
  });

  it("adds up the years selected and forgets ones no longer there", () => {
    expect(selection(years, [2023, 2022, 1999])).toEqual({ years: [2023, 2022], entries: 150, estimate: 6 });
  });

  it("offers the estimate rounded up to the next dollar, within the month", () => {
    expect(defaultLimit(14.2, null)).toBe(15);
    expect(defaultLimit(3, null)).toBe(3);
    expect(defaultLimit(0.1 + 0.2 + 2.7, null)).toBe(3);
    expect(defaultLimit(0, null)).toBe(1);
    expect(defaultLimit(14.2, 12)).toBe(7);
    expect(defaultLimit(14.2, 0.4)).toBe(0.4);
  });

  it("reads a limit as people type it", () => {
    expect(["30", " $30 ", "30.5", "30,50", "", "abc", "1.234", "-3", "3 0"].map(readLimit)).toEqual([30, 30, 30.5, 30.5, null, null, null, null, null]);
  });

  it("refuses a limit the server would", () => {
    expect(limitProblem(10, 10)).toBeNull();
    expect(limitProblem(10, null)).toBeNull();
    expect(limitProblem(null, 10)).toContain("Type an amount");
    expect(limitProblem(0, 10)).toContain("more than $0");
    expect(limitProblem(1001, null)).toContain("$1,000");
    expect(limitProblem(10.01, 10)).toContain("$10 left");
    expect(limitProblem(1, 0)).toContain("Nothing is left");
  });
});

describe("sending the zip from the browser", () => {
  class FakeRequest {
    static last: FakeRequest;
    upload: { onprogress?: (event: { loaded: number }) => void; onload?: () => void } = {};
    headers: Record<string, string> = {};
    status = 0;
    aborted = false;
    onload?: () => void;
    onabort?: () => void;
    onerror?: () => void;
    constructor() {
      FakeRequest.last = this;
    }
    open() {}
    setRequestHeader(name: string, value: string) {
      this.headers[name] = value;
    }
    send() {}
    abort() {
      this.aborted = true;
      this.onabort?.();
    }
  }
  const zip: PickedFile = { name: "a.zip", mime: "application/zip", blob: new Blob(["1234567890"]), text: async () => "" };
  const target = { url: "/put", headers: { "Content-Type": "application/zip" } };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("XMLHttpRequest", FakeRequest);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("reports the bytes sent and settles with the server's answer", async () => {
    const sent: number[] = [];
    const sending = sendZip(target, zip, (bytes) => sent.push(bytes), new AbortController().signal);
    FakeRequest.last.upload.onprogress?.({ loaded: 4 });
    FakeRequest.last.upload.onprogress?.({ loaded: 10 });
    FakeRequest.last.status = 204;
    FakeRequest.last.onload?.();
    await sending;
    expect(sent).toEqual([4, 10]);
    expect(FakeRequest.last.headers).toEqual(target.headers);
  });

  it("stops the request when it is cancelled, which is not a failure", async () => {
    const stop = new AbortController();
    const sending = sendZip(target, zip, () => undefined, stop.signal);
    const check = expect(sending).rejects.toBeInstanceOf(StoppedError);
    stop.abort();
    await check;
    expect(FakeRequest.last.aborted).toBe(true);
  });

  it("gives up when nothing moves, but waits longer for the answer once all is sent", async () => {
    const hung = sendZip(target, zip, () => undefined, new AbortController().signal);
    const lost = expect(hung).rejects.not.toBeInstanceOf(StoppedError);
    await vi.advanceTimersByTimeAsync(60_000);
    await lost;
    expect(FakeRequest.last.aborted).toBe(true);

    const slow = sendZip(target, zip, () => undefined, new AbortController().signal);
    FakeRequest.last.upload.onprogress?.({ loaded: 10 });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(FakeRequest.last.aborted).toBe(false);
    FakeRequest.last.status = 500;
    const refused = expect(slow).rejects.toMatchObject({ status: 500 });
    FakeRequest.last.onload?.();
    await refused;
  });
});
