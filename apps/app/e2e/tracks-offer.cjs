// The inbox's offer to start a track ("Want to start tracking this?"), in
// Chromium against the real built API with an empty journal. Offers are
// written straight into the database, as propose@3 would have written them, so
// no model is needed: one is accepted with its shape changed (every day to
// Mondays and Thursdays, in a group) and seen on the Tracks tab and its page,
// one is dismissed and makes nothing, an undo puts the track aside, and a
// third offer is looked at in every look.
//
//   E2E_DB=second_self_tracksoffer_e2e E2E_PORT=3371 apps/app/e2e/run.sh tracks-offer.cjs
//
// With SHOTS set (run.sh sets it), it photographs the offer in Afterhours; SCALE=2 for a sharper one.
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

const LOOKS = ["Original", "Afterhours", "Mirror", "Front Page", "Pocket", "Sunset Club", "Conservatory", "Lipstick", "Black Notebook", "Field Book", "Leather Diary", "Composition Book"];

/** Entries and offers as extraction and propose@3 would have written them. */
function seed(today) {
  const sql = `
    BEGIN;
    INSERT INTO entries (id, kind, origin, occurred_on, occurred_at, status, preview, processed_at) VALUES
      (1, 'text', 'live', '${today}'::date - 1, now() - interval '20 hours', 'ready', 'I really want to start reading every night before bed, even just ten pages.', now()),
      (2, 'text', 'live', '${today}'::date - 2, now() - interval '2 days', 'ready', 'I need to stop scrolling after midnight, it''s wrecking my mornings.', now()),
      (3, 'text', 'live', '${today}'::date, now() - interval '1 hour', 'ready', 'I''ll swim three times a week from now on.', now());
    INSERT INTO assets (id, entry_id, kind, body, status) SELECT id, id, 'text', preview, 'transcribed' FROM entries;
    INSERT INTO transcripts (id, entry_id, asset_id, version, source, text) SELECT id, id, id, 1, 'typed', preview FROM entries;
    INSERT INTO moments (id, entry_id, asset_id, transcript_id, position, start_char, end_char, text) SELECT id, id, id, id, 0, 0, length(preview), preview FROM entries;
    INSERT INTO suggestions (kind, title, quote, moment_id, entry_id, proposal, rule_version, created_at) VALUES
      ('track', 'Swim', 'I''ll swim three times a week from now on.', 3, 3,
        jsonb_build_object('title', 'Swim', 'track_kind', 'weekly', 'days_of_week', null, 'times_per_week', 3, 'nudge_time', null, 'group_id', null, 'started_on', '${today}'), 'propose@3', now() - interval '3 hours'),
      ('track', 'Scrolling after midnight', 'I need to stop scrolling after midnight, it''s wrecking my mornings.', 2, 2,
        jsonb_build_object('title', 'Scrolling after midnight', 'track_kind', 'avoid', 'days_of_week', null, 'times_per_week', null, 'nudge_time', null, 'group_id', null, 'started_on', ('${today}'::date - 2)::text), 'propose@3', now() - interval '2 hours'),
      ('track', 'Read 10 pages', 'I really want to start reading every night before bed, even just ten pages.', 1, 1,
        jsonb_build_object('title', 'Read 10 pages', 'track_kind', 'daily', 'days_of_week', null, 'times_per_week', null, 'nudge_time', '22:00', 'group_id', null, 'started_on', ('${today}'::date - 1)::text), 'propose@3', now() - interval '1 hour');
    SELECT setval('entries_id_seq', 10), setval('assets_id_seq', 10), setval('transcripts_id_seq', 10), setval('moments_id_seq', 10);
    COMMIT;`;
  execFileSync("psql", ["-q", "-v", "ON_ERROR_STOP=1", "-d", SEED_DB, "-c", sql], { stdio: ["ignore", "ignore", "inherit"] });
}

(async () => {
  if (!SEED_DB) throw new Error("Set SEED_DB (run.sh does): the offers are written straight into the database.");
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
  const role = (kind, name) => live(`[role="${kind}"][aria-label="${name}"]`);
  const button = (text) => live('[role="button"]').filter({ hasText: new RegExp(`^${text}$`) });
  const nav = (name) => page.getByRole("navigation").getByRole("link", { name: new RegExp(`^${name}`) });
  const offer = (title) => tid("suggestion").filter({ has: page.locator(`[aria-label="Start tracking: ${title}"]`) });
  const decided = (title) => tid("suggestion").filter({ hasText: title }).filter({ has: page.locator('[data-testid="suggestion-outcome"]') });
  const card = (title) => tid("track-card").filter({ has: page.locator(`[data-testid="track-title"]`, { hasText: new RegExp(`^${title}$`) }) });
  const apiCall = (method, url, body) =>
    page.evaluate(
      async ([method, url, body]) => {
        const session = await fetch("/api/session").then((r) => r.json());
        const response = await fetch(url, { method, headers: { "Content-Type": "application/json", "X-CSRF-Token": session.csrf_token }, body: body ? JSON.stringify(body) : undefined });
        return response.json();
      },
      [method, url, body],
    );
  async function useLook(look) {
    await page.goto(`${BASE}/settings`);
    await role("radio", look).click();
    await role("radio", look).and(live('[aria-checked="true"]')).waitFor();
    await page.waitForTimeout(300);
  }

  // --- the owner, and the offers ---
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
  seed(today);
  const mind = (await apiCall("POST", "/api/track-groups", { name: "Mind" })).group;

  // --- the offer, as it is proposed, in Afterhours ---
  await useLook("Afterhours");
  await page.goto(`${BASE}/inbox`);
  await offer("Read 10 pages").waitFor();
  const text = await offer("Read 10 pages").innerText();
  check(
    "the offer quotes the passage, asks, and says the title and shape",
    text.includes("Want to start tracking this?") && text.includes("Read 10 pages, every day") && text.includes("I really want to start reading every night before bed") && /From yesterday/.test(text),
    text.replace(/\n/g, " | "),
  );
  check("it offers the three shapes, not a goal", ["Every day", "Certain days", "Stop doing"].every((name) => text.includes(name)) && !/\bGoal\b/.test(text));
  check("its group and nudge are shown", /Group:\s*None/.test(text) && /Nudge:\s*22:00/.test(text));
  check("a stop offer says what to stop, with no nudge", /Stop doing: Scrolling after midnight/.test(await offer("Scrolling after midnight").innerText()) && !/Nudge:/.test(await offer("Scrolling after midnight").innerText()));
  check("a count a week says so", /Swim, 3 times a week/.test(await offer("Swim").innerText()));
  if (SHOTS) {
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.join(SHOTS, "tracks-07-offer.png"), fullPage: false });
  }

  // --- accepted with its shape changed ---
  const reading = offer("Read 10 pages");
  await reading.locator('[role="radio"][aria-label="Certain days"]').click();
  for (const day of ["Wednesday", "Friday", "Thursday"]) await reading.locator(`[role="checkbox"][aria-label="${day}"]`).click();
  await reading.locator('[aria-label="Group: None. Change it"]').click();
  await reading.locator('[role="radio"][aria-label="Mind"]').click();
  check("the line follows the changes", /Read 10 pages, Mon, Thu/.test(await reading.innerText()) && /Group:\s*Mind/.test(await reading.innerText()), (await reading.innerText()).replace(/\n/g, " | "));
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "tracks-07-offer-edited.png"), fullPage: false });
  await reading.locator('[aria-label="Start tracking: Read 10 pages"]').click();
  await decided("Read 10 pages").waitFor();
  check("accepted, it says so and links to the track", /Now tracking, as you changed it/.test(await decided("Read 10 pages").innerText()) && (await decided("Read 10 pages").getByRole("link", { name: "Open the track" }).count()) === 1);

  const tracks = (await apiCall("GET", "/api/tracks")).tracks;
  const made = tracks.find((track) => track.title === "Read 10 pages");
  check(
    "the track is made with the changed shape, the group and the nudge, from the offer",
    made && made.kind === "weekly" && JSON.stringify(made.days_of_week) === "[1,4]" && made.group_id === mind.id && made.nudge_time === "22:00" && made.suggestion_id !== null,
    JSON.stringify(made && { kind: made.kind, days: made.days_of_week, group: made.group_id, nudge: made.nudge_time }),
  );

  // --- dismissed ---
  await offer("Scrolling after midnight").locator('[aria-label="Not now: Scrolling after midnight"]').click();
  await decided("Scrolling after midnight").waitFor();
  check("Not now dismisses it", /Dismissed/.test(await decided("Scrolling after midnight").innerText()));

  // --- on the Tracks tab, and its page ---
  await nav("Tracks").click();
  await card("Read 10 pages").waitFor();
  check("the new track is on the Tracks tab, on its days, in its group", /Mon, Thu/.test(await card("Read 10 pages").innerText()) && (await role("radio", "Mind").count()) === 1, (await card("Read 10 pages").innerText()).replace(/\n/g, " | "));
  check("the dismissed offer made no track", (await card("Scrolling after midnight").count()) === 0 && !tracks.some((track) => track.title === "Scrolling after midnight"));

  const listed = await apiCall("GET", "/api/suggestions?status=accepted");
  const accepted = listed.suggestions.find((row) => row.title === "Read 10 pages");
  check("the accepted offer carries its track", accepted && accepted.result && accepted.result.track_id === made.id, JSON.stringify(accepted && accepted.result));

  // --- undo puts the track aside ---
  await apiCall("POST", `/api/suggestions/${accepted.id}/reopen`);
  await page.goto(`${BASE}/tracks`);
  await page.waitForTimeout(500);
  check("undone, the track leaves the Tracks tab", (await card("Read 10 pages").count()) === 0);
  await page.goto(`${BASE}/inbox`);
  await offer("Read 10 pages").waitFor();
  const again = offer("Read 10 pages");
  await again.locator('[data-testid="track-offer-shape-locked"]').waitFor();
  check(
    "offered again, it starts from the track it made: the shape is shown, not changeable",
    /Read 10 pages, Mon, Thu/.test(await again.innerText()) && /Group:\s*Mind/.test(await again.innerText()) && (await again.locator('[role="radio"][aria-label="Every day"]').count()) === 0 && (await again.locator('[role="checkbox"]').count()) === 0,
    (await again.innerText()).replace(/\n/g, " | "),
  );

  // --- a blank title says why it can't start ---
  const swim = offer("Swim");
  await swim.locator('[aria-label="Change what it\'s called"]').click();
  await swim.getByRole("textbox", { name: "What" }).fill("");
  check("with the title cleared, it says what is missing and won't start", /Say what to track\./.test(await swim.innerText()) && (await swim.locator('[aria-label="Start tracking: Swim"]').getAttribute("aria-disabled")) === "true");
  await swim.getByRole("textbox", { name: "What" }).fill("Swim");

  await again.locator('[aria-label="Start tracking: Read 10 pages"]').click();
  await decided("Read 10 pages").waitFor();
  await decided("Read 10 pages").getByRole("link", { name: "Open the track" }).click();
  await page.waitForURL(new RegExp(`/tracks/${made.id}$`));
  await live('[dir="auto"]').filter({ hasText: /^Read 10 pages$/ }).first().waitFor();
  check("accepted again, the same track comes back, and the link opens its page", page.url().endsWith(`/tracks/${made.id}`));

  // --- in every look ---
  for (const look of LOOKS) {
    await useLook(look);
    await page.goto(`${BASE}/inbox`);
    await offer("Swim").waitFor();
    const box = await offer("Swim").boundingBox();
    const visible = await offer("Swim").locator('[aria-label="Start tracking: Swim"]').isVisible();
    check(`in ${look}, the offer renders within the screen`, visible && box && box.x >= 0 && box.x + box.width <= 390, JSON.stringify(box));
  }

  const unexpected = errors.filter((error) => !/ERR_INTERNET_DISCONNECTED|Failed to fetch/.test(error));
  console.log(unexpected.length ? "ERRORS:\n" + unexpected.join("\n") : "no unexpected console errors");
  console.log(failures ? `${failures} check(s) failed` : "all checks passed");
  await browser.close();
  process.exit(failures || unexpected.length ? 1 : 0);
})().catch(async (error) => {
  console.error("FAILED:", error.message.split("\n").slice(0, 8).join("\n"));
  if (current) {
    console.error("AT:", current.url());
    if (SHOTS) await current.screenshot({ path: path.join(SHOTS, "tracks-offer-failure.png") }).catch(() => undefined);
  }
  process.exit(1);
});
