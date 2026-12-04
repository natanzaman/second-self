// Entries tick tracks (Tracks piece 4), in Chromium against the real built API
// with an empty journal. An entry is written on the Capture screen; what
// propose@4 would have made of it (a tick on Gym, done checks for a slip, a
// task and yesterday's run) is written straight into the database, so no model
// is needed. The "From what you just said" sheet opens when the entry is
// processed: Undo clears the tick, Yes marks the slip, Not really changes
// nothing. The check left in the sheet is answered in the inbox, and the day it
// marks shows its passage, with Undo, on the track's page.
//
//   E2E_DB=second_self_tracksticks_e2e E2E_PORT=3372 apps/app/e2e/run.sh tracks-ticks.cjs
const { chromium } = require("playwright");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const path = require("node:path");

const BASE = process.env.BASE || "http://localhost:3300";
const SHOTS = process.env.SHOTS;
const SCALE = Number(process.env.SCALE || 1);
const SEED_DB = process.env.SEED_DB;

function totp(secret, at = Date.now()) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of secret.replace(/\s/g, "").toUpperCase()) bits += alphabet.indexOf(c).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30000)));
  const hmac = crypto.createHmac("sha1", key).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0xf;
  return String((hmac.readUInt32BE(offset) & 0x7fffffff) % 1e6).padStart(6, "0");
}

let failures = 0;
let current = null;
function check(what, ok, detail = "") {
  if (!ok) failures += 1;
  console.log(ok ? "✓" : "✗", what, detail);
}


/**
 * What propose@4 would have written for an entry that said "went to the gym, had a coffee at 4,
 * wrote to the landlord, went for a run yesterday": a tick on Gym today (with its run record), and
 * done checks for the slip, the task and yesterday's Run. Written straight into the database, so
 * no model is needed.
 */
function seed(entryId, today, ids) {
  const moment = `(SELECT id FROM moments WHERE entry_id = ${entryId} ORDER BY id LIMIT 1)`;
  const sql = `
    BEGIN;
    INSERT INTO extracted_items (id, moment_id, entry_id, kind, text, quote, details) VALUES
      (9001, ${moment}, ${entryId}, 'accomplishment', 'Went to the gym', 'went to the gym', '{"tense":"past"}');
    INSERT INTO track_days (id, track_id, day, state, source, moment_id) VALUES (9001, ${ids.gym}, '${today}', 'kept', 'entry', ${moment});
    INSERT INTO pipeline_runs (entry_id, pass, rule_version, status, output) VALUES (${entryId}, 'propose', 'propose@4', 'succeeded',
      jsonb_build_object('evening_match', jsonb_build_object('checked', 1, 'matched', '[]'::jsonb, 'not_matched', '[]'::jsonb,
        'track_ticks', jsonb_build_array(jsonb_build_object('item_id', 9001, 'track_id', ${ids.gym}, 'track_day_id', 9001, 'day', '${today}', 'title', 'Gym', 'state', 'kept', 'amount', null)))));
    INSERT INTO suggestions (kind, title, quote, moment_id, entry_id, proposal, rule_version) VALUES
      ('done_check', 'Had a coffee at 4', 'had a coffee at 4', ${moment}, ${entryId},
        jsonb_build_object('target', 'track', 'target_id', ${ids.coffee}, 'target_title', 'Coffee after 2', 'day', '${today}', 'state', 'slipped'), 'propose@4'),
      ('done_check', 'Wrote to the landlord', 'wrote to the landlord', ${moment}, ${entryId},
        jsonb_build_object('target', 'task', 'target_id', ${ids.task}, 'target_title', 'Email the landlord', 'day', null), 'propose@4'),
      ('done_check', 'Went for a run', 'went for a run yesterday', ${moment}, ${entryId},
        jsonb_build_object('target', 'track', 'target_id', ${ids.run}, 'target_title', 'Run', 'day', ('${today}'::date - 1)::text), 'propose@4');
    COMMIT;`;
  execFileSync("psql", ["-q", "-v", "ON_ERROR_STOP=1", "-d", SEED_DB, "-c", sql], { stdio: ["ignore", "ignore", "inherit"] });
}

(async () => {
  if (!SEED_DB) throw new Error("Set SEED_DB (run.sh does): what propose@4 would write is written straight into the database.");
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: SCALE, colorScheme: "dark", timezoneId: "Europe/Lisbon" });
  const page = await context.newPage();
  current = page;
  const errors = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => message.type() === "error" && errors.push(`console: ${message.text()}`));
  page.on("dialog", (dialog) => dialog.accept());
  const live = (selector) => page.locator(`${selector}:not([inert] *)`);
  const tid = (id) => live(`[data-testid="${id}"]`);
  const apiCall = (method, url, body) =>
    page.evaluate(
      async ([method, url, body]) => {
        const session = await fetch("/api/session").then((r) => r.json());
        const response = await fetch(url, { method, headers: { "Content-Type": "application/json", "X-CSRF-Token": session.csrf_token }, body: body ? JSON.stringify(body) : undefined });
        return response.json();
      },
      [method, url, body],
    );

  // --- the owner, three tracks and a task ---
  await page.goto(BASE);
  await page.getByLabel("Email").fill("owner@example.com");
  await page.getByLabel("Password").fill("a long passphrase for testing");
  if (process.env.SETUP_TOKEN) await page.getByLabel("Setup token").fill(process.env.SETUP_TOKEN);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByRole("heading", { name: "Add the second factor" }).waitFor();
  await page.getByLabel("Code from the app").fill(totp((await page.locator('[data-testid="otp-secret"]').textContent()).trim()));
  await page.getByRole("button", { name: "Confirm the code" }).click();
  await page.getByRole("button", { name: "I've saved them" }).click();
  await page.getByRole("button", { name: "Start recording" }).waitFor();
  const today = await page.evaluate(() => new Date().toLocaleDateString("en-CA"));
  const started = await page.evaluate(() => new Date(Date.now() - 20 * 86_400_000).toLocaleDateString("en-CA"));
  const gym = (await apiCall("POST", "/api/tracks", { kind: "daily", title: "Gym", started_on: started })).track;
  const run = (await apiCall("POST", "/api/tracks", { kind: "daily", title: "Run", started_on: started })).track;
  const coffee = (await apiCall("POST", "/api/tracks", { kind: "avoid", title: "Coffee after 2", started_on: started })).track;
  const task = (await apiCall("POST", "/api/tasks", { title: "Email the landlord" })).task;

  // The sheet asks what the entry changed once it is processed; held until the seed is in.
  let release;
  const seeded = new Promise((resolve) => (release = resolve));
  await page.route("**/api/entries/*/changes", async (route) => {
    await seeded;
    await route.continue();
  });

  // --- an entry, written here ---
  await page.locator('[role="tab"][aria-label="Write"]').click();
  await page.getByLabel("Your entry").fill("Went to the gym, had a coffee at 4, wrote to the landlord. Went for a run yesterday.");
  await live('[aria-label="Save entry"]').click();
  await tid("receipt").filter({ hasText: "Saved" }).first().waitFor();
  const entryId = (await apiCall("GET", "/api/entries?limit=1")).entries[0].id;
  for (let tries = 0; tries < 60; tries++) {
    const { entry } = await apiCall("GET", `/api/entries/${entryId}`);
    if (entry.status === "ready" || entry.status === "failed") break;
    await page.waitForTimeout(500);
  }
  seed(entryId, today, { gym: gym.id, run: run.id, coffee: coffee.id, task: task.id });
  release();

  // --- the pop-up ---
  const sheet = tid("entry-changes");
  await sheet.waitFor({ timeout: 20000 });
  const text = await sheet.innerText();
  check(
    "the pop-up says what was marked, with the words, and asks about the rest",
    /From what you just said/.test(text) && /Marked Gym today/.test(text) && /went to the gym/.test(text) && /Mark a slip on Coffee after 2 for today\?/.test(text) && /Close the task “Email the landlord”\?/.test(text) && /Mark Run for yesterday\?/.test(text),
    text.replace(/\n/g, " | "),
  );
  await page.waitForTimeout(600); // let the sheet finish fading in
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "tracks-08-entry-changes.png"), fullPage: false });

  await sheet.locator('[aria-label="Undo: Marked Gym today"]').click();
  await tid("entry-tick-undone").waitFor();
  const gymDays = (await apiCall("GET", `/api/tracks/${gym.id}`)).days;
  check("Undo clears the day the entry marked", gymDays.length === 0, JSON.stringify(gymDays));

  await sheet.locator('[aria-label="Yes: Mark a slip on Coffee after 2 for today?"]').click();
  await sheet.locator('[data-testid="suggestion-outcome"]').filter({ hasText: /^Marked$/ }).waitFor();
  const coffeeDays = (await apiCall("GET", `/api/tracks/${coffee.id}`)).days;
  check("Yes marks the slip, from the journal", coffeeDays.length === 1 && coffeeDays[0].state === "slipped" && coffeeDays[0].source === "entry", JSON.stringify(coffeeDays));

  await sheet.locator('[aria-label="Not really: Close the task “Email the landlord”?"]').click();
  await sheet.locator('[data-testid="suggestion-outcome"]').filter({ hasText: /^Dismissed$/ }).waitFor();
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "tracks-09-entry-changes-answered.png"), fullPage: false });
  const tasks = (await apiCall("GET", "/api/tasks")).tasks;
  check("Not really changes nothing", tasks.find((row) => row.id === task.id).status === "open");

  await sheet.getByRole("button", { name: "Done" }).click();
  await sheet.waitFor({ state: "detached" });
  check("Done closes the sheet", (await sheet.count()) === 0);

  // --- missed in the sheet, it waits in the inbox ---
  await page.goto(`${BASE}/inbox`);
  const waiting = tid("suggestion").filter({ hasText: "Mark Run for yesterday?" });
  await waiting.waitFor();
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "tracks-10-inbox-done-check.png"), fullPage: false });
  await waiting.locator('[aria-label="Yes: Mark Run for yesterday?"]').click();
  await waiting.locator('[data-testid="suggestion-outcome"]').waitFor();

  // --- on the track, the day says where it came from, with Undo ---
  await page.goto(`${BASE}/tracks/${run.id}`);
  const yesterday = (await apiCall("GET", `/api/tracks/${run.id}`)).days[0];
  check("the confirmed check marked yesterday on Run, from the journal", yesterday && yesterday.source === "entry" && yesterday.moment && yesterday.moment.entry_id === entryId, JSON.stringify(yesterday));
  const label = await page.evaluate((day) => {
    const date = new Date(day + "T12:00:00");
    return date.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
  }, yesterday.day);
  const cell = live(`[data-testid="day-cell"][aria-label^="${label}"]`);
  if ((await cell.count()) === 0) {
    // The cell's words are the screen's own; fall back to the one marked kept.
    await live('[data-testid="day-cell"][aria-label*="kept"]').first().click();
  } else {
    await cell.first().click();
  }
  const from = tid("day-from-journal");
  await from.waitFor();
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "tracks-11-day-from-journal.png"), fullPage: false });
  check("the day shows the passage that marked it", /From your journal/.test(await from.innerText()) && /Went to the gym/.test(await from.innerText()), (await from.innerText()).replace(/\n/g, " | "));
  await from.locator('[aria-label="Undo the mark your journal made"]').click();
  await from.waitFor({ state: "detached" });
  check("Undo on the track clears the day", (await apiCall("GET", `/api/tracks/${run.id}`)).days.length === 0);

  const unexpected = errors.filter((error) => !/ERR_INTERNET_DISCONNECTED|Failed to fetch/.test(error));
  console.log(unexpected.length ? "ERRORS:\n" + unexpected.join("\n") : "no unexpected console errors");
  console.log(failures ? `${failures} check(s) failed` : "all checks passed");
  await browser.close();
  process.exit(failures || unexpected.length ? 1 : 0);
})().catch(async (error) => {
  console.error("FAILED:", error.message.split("\n").slice(0, 8).join("\n"));
  if (current) {
    console.error("AT:", current.url());
    if (SHOTS) await current.screenshot({ path: path.join(SHOTS, "tracks-ticks-failure.png") }).catch(() => undefined);
  }
  process.exit(1);
});
