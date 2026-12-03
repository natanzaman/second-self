// Drives the web build through phase 2 against the real API and real models:
// entries that mention people and plans, the inbox (accept, edit, dismiss),
// the plan confirmed on Today, an evening entry that marks something done from
// the journal and its undo, then People: who was mentioned, a sheet whose
// quotes open the moment, rename and merge. Expects an empty journal (no owner
// yet) and, if the API requires one, the setup token in SETUP_TOKEN.
//
//   SHOTS=<dir> BASE=http://localhost:3300 node apps/app/e2e/phase2-journey.cjs
//
// What the models extract varies from run to run, so the checks are about the
// shape of what comes back (a quote on every suggestion, the plan on the day),
// not exact wording.
const { chromium } = require("playwright");
const crypto = require("node:crypto");
const path = require("node:path");

const BASE = process.env.BASE || "http://localhost:3300";
const SHOTS = process.env.SHOTS;
const EMAIL = "owner@example.com";
const PASSWORD = "a long passphrase for testing";

const MORNING =
  "Plan for today. This morning I'll finish the budget draft, and at one I'm having lunch with Aviv. " +
  "I need to email the landlord about the heating, it keeps cutting out at night. I'll call my sister Dana at seven tonight.";
const AFTERNOON =
  "Coffee with Aviv near the old port. Aviv thinks I should take the Lisbon job and I am not sure. " +
  "Dana called from Lisbon, she wants me to visit in the spring. Also met Mr Castellanos, the new neighbour, on the stairs. I keep meaning to start running again.";
const EVENING = "Good day in the end. I finished the budget draft before lunch, and I emailed the landlord about the heating this afternoon.";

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

const log = (...args) => console.log("•", ...args);
let failures = 0;
function check(what, ok, detail = "") {
  if (!ok) failures += 1;
  console.log(ok ? "✓" : "✗", what, detail);
}
let current = null;

async function until(test, timeout, what) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await test().catch(() => false)) return;
    await new Promise((resolve) => setTimeout(resolve, 700));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

(async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: Number(process.env.SCALE || 1), colorScheme: process.env.SCHEME || "light" });
  const page = await context.newPage();
  current = page;
  const errors = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  const shot = (name) => (SHOTS ? page.screenshot({ path: path.join(SHOTS, `${name}.png`) }) : Promise.resolve());
  const nav = (name) => page.getByRole("navigation").getByRole("link", { name: new RegExp(`^${name}`) });
  // The places stay mounted when you leave them (inert, underneath), so things are looked up in the live screen only.
  const tid = (id) => page.locator(`[data-testid="${id}"]:not([inert] *)`);
  const live = (role) => page.locator(`[role="${role}"]:not([inert] *)`);
  const get = (url) => page.evaluate((u) => fetch(u).then((r) => r.json()), url);

  async function write(text) {
    await nav("Capture").click();
    await page.getByRole("tab", { name: "Write" }).click();
    await page.getByLabel("Your entry").fill(text);
    await page.getByRole("button", { name: "Save entry" }).click();
    await until(async () => (await page.getByLabel("Your entry").inputValue()) === "", 15000, "the entry to be saved");
  }
  const settled = (count) =>
    until(async () => {
      const { entries } = await get("/api/entries");
      return entries.length === count && entries.every((entry) => entry.status === "ready" || entry.status === "failed");
    }, 240000, `${count} entries to be read`);

  // --- first run ---
  await page.goto(BASE);
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  if (process.env.SETUP_TOKEN) await page.getByLabel("Setup token").fill(process.env.SETUP_TOKEN);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByRole("heading", { name: "Add the second factor" }).waitFor();
  const secret = (await page.locator('[data-testid="otp-secret"]').textContent()).trim();
  await page.getByLabel("Code from the app").fill(totp(secret));
  await page.getByRole("button", { name: "Confirm the code" }).click();
  await page.getByRole("button", { name: "I've saved them" }).click();
  await page.getByRole("button", { name: "Start recording" }).waitFor();

  const zone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  await until(async () => (await get("/api/session")).user?.time_zone === zone, 10000, "the time zone to be reported");
  check("the device's time zone is reported after sign-in", true, zone);

  // --- two entries: a plan, and people ---
  await write(MORNING);
  await write(AFTERNOON);
  await settled(2);
  const entries = (await get("/api/entries")).entries;
  check("both entries were read", entries.every((entry) => entry.status === "ready"), JSON.stringify(entries.map((entry) => [entry.status, entry.status_detail])));
  await until(async () => (await get("/api/suggestions?limit=1")).pending_count > 0, 60000, "suggestions to arrive");
  const waiting = (await get("/api/suggestions?limit=50")).suggestions;
  log("suggested:", waiting.map((s) => `${s.kind}: ${s.title}${s.proposal.date ? ` [${s.proposal.date} ${s.proposal.start_time ?? s.proposal.part_of_day ?? ""}]` : ""}${s.proposal.due_on ? ` [due ${s.proposal.due_on}]` : ""}${s.proposal.remind_at ? ` [${s.proposal.remind_at}]` : ""}`).join(" | "));
  check("every suggestion from an entry carries the words that triggered it", waiting.filter((s) => s.entry_id).every((s) => s.quote && (MORNING + AFTERNOON).includes(s.quote.replace(/[.,]$/, "").slice(0, 20))), JSON.stringify(waiting.map((s) => s.quote)));

  // --- Today, in the morning ---
  await nav("Today").click();
  await tid("today-date").waitFor();
  await until(async () => /\d/.test(await nav("Today").innerText()), 15000, "the inbox count on the Today tab");
  check("the Today tab carries the inbox count", true, (await nav("Today").innerText()).replace(/\n/g, " "));
  const planned = waiting.filter((s) => s.kind === "schedule_block");
  let confirmed = 0;
  if (planned.length > 0) {
    await page.getByText("Your plan for today").waitFor();
    const lines = page.getByLabel("Your plan for today").locator('[data-testid="suggestion"]');
    confirmed = await lines.count();
    check("the plan from the morning's entry is on Today with its quotes", confirmed > 0 && (await page.getByLabel("Your plan for today").locator('[data-testid="quote"]').count()) === confirmed, `${confirmed} line(s)`);
    await shot("p2r-01-today-plan");
    await page.getByRole("button", { name: /^Confirm the plan/ }).click();
    await page.getByText("Your plan for today").waitFor({ state: "detached" });
    const schedule = await tid("schedule-item").allInnerTexts();
    check("one tap confirms the plan onto the schedule", schedule.length === confirmed, JSON.stringify(schedule.map((s) => s.split("\n").slice(0, 2).join(" | "))));
  } else {
    check("the morning's entry produced a plan for today", false, "no schedule suggestions were proposed");
  }
  await shot("p2r-02-today-confirmed");

  // --- the inbox: accept one, edit one, dismiss one ---
  await liveLinkClick(page, /^Inbox/);
  await page.getByRole("heading", { name: "Inbox" }).waitFor();
  await tid("suggestion").first().waitFor();
  const before = await tid("suggestion").count();
  check("the inbox lists what is still pending, each with its quote", before > 0 && (await tid("quote").count()) >= before - (await tid("suggestion").filter({ hasText: /^(Check-in|Question)/ }).count()), `${before} pending`);
  await shot("p2r-03-inbox");

  const acceptable = live("button").filter({ hasText: /^Accept$/ });
  const editable = live("button").filter({ hasText: /^Edit$/ });
  let accepted = null;
  if ((await acceptable.count()) > 0) {
    accepted = (await acceptable.first().getAttribute("aria-label")).replace(/^Accept: /, "");
    await acceptable.first().click();
    await tid("suggestion-outcome").first().waitFor();
    check("accept: it says what was made, with an undo", /Added to your (tasks|schedule)|Reminder set|Kept as a goal/.test(await tid("suggestion-outcome").first().innerText()), `${accepted} → ${await tid("suggestion-outcome").first().innerText()}`);
  } else check("there was something to accept", false);

  let edited = null;
  if ((await editable.count()) > 0) {
    edited = (await editable.first().getAttribute("aria-label")).replace(/^Edit: /, "");
    await editable.first().click();
    await page.getByLabel("What", { exact: true }).fill(`${edited}, properly`);
    await shot("p2r-04-inbox-edit");
    await page.getByRole("button", { name: "Accept with these changes" }).click();
    await until(async () => (await tid("suggestion-outcome").filter({ hasText: /with your changes|as you changed it/ }).count()) === 1, 15000, "the edit to be accepted");
    check("edit: accepted with the changes", await tid("suggestion-title").filter({ hasText: `${edited}, properly` }).isVisible());
  } else log("nothing left to edit after accepting one");

  const dismissable = live("link").filter({ hasText: /^Dismiss$/ });
  let dismissed = null;
  if ((await dismissable.count()) > 0) {
    dismissed = (await dismissable.first().getAttribute("aria-label")).replace(/^Dismiss: /, "");
    await dismissable.first().click();
    await tid("suggestion-outcome").filter({ hasText: "Dismissed" }).waitFor();
    check("dismiss: says so, with an undo", (await page.getByRole("link", { name: `Undo the decision on: ${dismissed}` }).count()) >= 1, dismissed);
    await page.getByRole("link", { name: `Undo the decision on: ${dismissed}` }).first().click();
    await until(async () => (await tid("suggestion-outcome").filter({ hasText: "Dismissed" }).count()) === 0, 15000, "the dismissal to be undone");
    check("undo brings a dismissed suggestion back", true);
  } else log("nothing left to dismiss");
  const decided = await get("/api/suggestions?status=accepted&limit=50");
  check("decisions are kept against the rules that produced them", decided.suggestions.length >= (accepted ? 1 : 0) + (edited ? 1 : 0) && decided.suggestions.every((s) => /@\d+$/.test(s.rule_version)), decided.suggestions.map((s) => `${s.title} (${s.rule_version}${s.edited ? ", edited" : ""})`).join(" | "));

  // --- evening: the journal marks things done ---
  await write(EVENING);
  await settled(3);
  await nav("Today").click();
  await tid("today-date").waitFor();
  await until(async () => (await tid("from-journal").count()) > 0 || (await tid("accomplishment").count()) > 0, 60000, "the evening entry to show on Today");
  const fromJournal = await tid("from-journal").count();
  check("the evening entry shows what got done", (await tid("accomplishment").count()) > 0, JSON.stringify(await tid("accomplishment").allInnerTexts()));
  check("something on the plan was marked done from the journal, and says so", fromJournal > 0, fromJournal ? (await tid("from-journal").first().innerText()).replace(/\n/g, " ") : "nothing was matched");
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot("p2r-05-today-evening");
  if (fromJournal > 0) {
    const line = page.locator('[data-testid="schedule-item"]:not([inert] *), [data-testid="task"]:not([inert] *)').filter({ has: page.locator('[data-testid="from-journal"]') }).first();
    const title = (await line.innerText()).split("\n").find((part) => part.trim() && !/AM|PM|Morning|Afternoon|Evening/.test(part));
    await line.getByRole("link", { name: /^Undo/ }).click();
    await until(async () => (await tid("from-journal").count()) === fromJournal - 1, 15000, "the undo to take");
    check("what the journal marked done can be undone", true, title);
    await line.getByRole("link", { name: "Open the passage" }).click().catch(() => undefined);
  }

  // --- People ---
  await nav("People").click();
  await tid("entity-row").first().waitFor();
  const people = await tid("entity-name").allInnerTexts();
  check("People lists who was mentioned", people.some((name) => /Aviv/.test(name)) && people.some((name) => /Dana/.test(name)), people.join(", "));
  await shot("p2r-06-people");
  await tid("entity-row").filter({ hasText: "Aviv" }).first().click();
  await tid("sheet-name").waitFor();
  await tid("mention").first().waitFor();
  const quotes = await tid("mention-quote").allInnerTexts();
  check("the sheet shows what you said, in your words", quotes.length >= 2 && quotes.every((quote) => (MORNING + AFTERNOON + EVENING).includes(quote.slice(0, 15))), JSON.stringify(quotes));
  check("the sheet says when they come up", await tid("months").isVisible());
  await shot("p2r-07-sheet");
  await tid("mention").first().click();
  await tid("moment-target").waitFor();
  check("a quote opens the entry at that moment", /\/entries\/\d+\?moment=\d+/.test(page.url()), page.url().replace(BASE, ""));
  check("the moment lists who it mentions, as links to their sheets", (await page.getByRole("link", { name: /^Open the sheet for / }).count()) > 0, JSON.stringify(await tid("found").first().innerText()));
  await tid("found").first().scrollIntoViewIfNeeded();
  await shot("p2r-08-entry-found");
  await page.getByRole("button", { name: "What the AI did with this entry" }).click();
  await tid("run").first().waitFor();
  const passes = await page.locator('[data-testid="run"]:not([inert] *) >> nth=0').evaluate(() => [...document.querySelectorAll('[data-testid="run"]')].map((run) => run.innerText.split("\n")[0]));
  check("the new passes are shown in plain words", ["Find people, plans and things done", "Match names to who you already know", "Suggest tasks, reminders, plans and tracks"].every((name) => passes.includes(name)), JSON.stringify([...new Set(passes)]));

  await nav("People").click();
  await tid("entity-row").filter({ hasText: "Aviv" }).first().click();
  await tid("sheet-name").waitFor();
  await page.getByRole("link", { name: "Edit", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("Aviv K.");
  await page.getByLabel("Who they are to you").fill("friend");
  await page.getByRole("button", { name: "Save" }).click();
  await tid("sheet-name").filter({ hasText: "Aviv K." }).waitFor();
  check("rename and relation are saved", (await get("/api/entities?kind=person")).entities.some((entity) => entity.name === "Aviv K." && entity.relation === "friend"));

  const others = (await get("/api/entities?kind=person")).entities.filter((entity) => entity.name !== "Aviv K.");
  const victim = others.find((entity) => !/Dana/.test(entity.name)) ?? others[others.length - 1];
  if (victim) {
    await nav("People").click();
    await tid("entity-row").filter({ hasText: victim.name }).first().click();
    await tid("sheet-name").filter({ hasText: victim.name }).waitFor();
    await page.getByRole("link", { name: "This is the same as…" }).click();
    await page.getByRole("button", { name: "The same as Aviv K." }).click();
    const statement = await tid("merge-statement").innerText();
    check("merging says exactly what it will do", statement.includes(`filed under Aviv K.`) && /Nothing is deleted/.test(statement), statement);
    await shot("p2r-09-merge");
    await page.getByRole("button", { name: "Merge into Aviv K." }).click();
    await tid("sheet-name").filter({ hasText: "Aviv K." }).waitFor();
    const after = (await get("/api/entities?kind=person")).entities;
    const survivor = after.find((entity) => entity.name === "Aviv K.");
    check("merge moves everything to the survivor and keeps the other name", !after.some((entity) => entity.id === victim.id) && survivor.aliases.includes(victim.name) && survivor.mention_count >= victim.mention_count + 1, `${victim.name} → ${survivor.name}, also called ${survivor.aliases.join(", ")}`);
  } else log("only one person was found, so there was nothing to merge");

  // --- wide ---
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto(`${BASE}/today`);
  await tid("today-date").waitFor();
  await shot("p2r-10-wide-today");
  await page.goto(`${BASE}/people`);
  await tid("entity-row").first().waitFor();
  await shot("p2r-11-wide-people");

  console.log(errors.length ? "PAGE ERRORS:\n" + errors.join("\n") : "no page errors");
  console.log(failures ? `${failures} check(s) failed` : "all checks passed");
  await browser.close();
  process.exit(failures || errors.length ? 1 : 0);
})().catch(async (error) => {
  console.error("FAILED:", error.message.split("\n").slice(0, 8).join("\n"));
  if (current) {
    console.error("AT:", current.url());
    if (SHOTS) await current.screenshot({ path: path.join(SHOTS, "p2r-failure.png") }).catch(() => undefined);
  }
  process.exit(1);
});

/** Clicks the first link, in the live screen, whose text matches. */
async function liveLinkClick(page, pattern) {
  await page.locator('[role="link"]:not([inert] *)').filter({ hasText: pattern }).first().click();
}
