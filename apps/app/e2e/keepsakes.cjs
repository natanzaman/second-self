// Walks Letters, Chapters and Decisions in Chromium against the real built API,
// over the made-up journal in look-back-seed.sql: a letter whose draft survives
// leaving, sealed, made ready and opened with its seal; chapters made,
// overlapping, edited, archived and brought back; a decision made, put right the
// same day, come due, and looked at again. No model runs.
//
//   E2E_DB=second_self_walkone_e2e E2E_PORT=3351 SCALE=2 apps/app/e2e/run.sh keepsakes.cjs
//
// Time passes by moving the rows' dates back in the database.
// With SHOTS set (run.sh sets it), it photographs each step; SCALE=2 for sharper ones.
const { chromium } = require("playwright");
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const path = require("node:path");

const BASE = process.env.BASE || "http://localhost:3351";
const SHOTS = process.env.SHOTS;
const SCALE = Number(process.env.SCALE || 1);
if (!process.env.SEED_DB) {
  console.error("Run it through apps/app/e2e/run.sh: it needs the real API and SEED_DB.");
  process.exit(1);
}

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
let current = null;
function check(what, ok, detail = "") {
  if (!ok) failures += 1;
  console.log(ok ? "✓" : "✗", what, detail);
}

(async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: SCALE, colorScheme: "dark", locale: "en-GB", timezoneId: "Europe/Lisbon" });
  const page = await context.newPage();
  current = page;
  const errors = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => message.type() === "error" && errors.push(`console: ${message.text()} (${message.location().url})`));
  // The places stay mounted when you leave them (inert, underneath), so things are looked up in the live screen only.
  const live = (selector) => page.locator(`${selector}:not([inert] *)`);
  const tid = (id) => live(`[data-testid="${id}"]`);
  const button = (text) => live('[role="button"]').filter({ hasText: new RegExp(`^${text}$`) });
  const link = (text) => live('[role="link"]').filter({ hasText: new RegExp(`^${text}$`) });
  const nav = (name) => page.getByRole("navigation").getByRole("link", { name: new RegExp(`^${name}`) });
  const api = (url) => page.evaluate((url) => fetch(url).then((response) => response.json()), url);

  /** What is on screen, and the whole of it: the app scrolls inside itself, so the window is made as tall as the content first. */
  async function shot(name, { full = false } = {}) {
    if (!SHOTS) return;
    await page.waitForTimeout(350); // screens and presses fade
    const size = page.viewportSize();
    if (full) {
      const height = await page.evaluate(() =>
        [...document.querySelectorAll("*")].filter((el) => !el.closest("[inert]") && el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)).reduce((most, el) => Math.max(most, window.innerHeight + el.scrollHeight - el.clientHeight), window.innerHeight),
      );
      await page.setViewportSize({ width: size.width, height: Math.min(height, 8000) });
      await page.waitForTimeout(150);
    }
    await page.screenshot({ path: path.join(SHOTS, `keepsakes-${name}.png`), fullPage: full });
    if (full) await page.setViewportSize(size);
  }
  /** Nothing on the live screen is wider than the window. */
  const noSideways = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth && [...document.querySelectorAll("[data-testid], input, textarea, [role]")].filter((el) => !el.closest("[inert]") && el.getBoundingClientRect().width > 0).every((el) => el.getBoundingClientRect().right <= window.innerWidth + 1 && el.getBoundingClientRect().left >= -1));
  const sql = (text) => execFileSync("psql", ["-q", "-v", "ON_ERROR_STOP=1", "-d", process.env.SEED_DB, "-c", text], { stdio: ["ignore", "ignore", "inherit"] });
  const at = () => new URL(page.url()).pathname;
  const arrives = (pattern) => page.waitForFunction((source) => new RegExp(source).test(location.pathname), pattern.source, { timeout: 8000 });
  const radio = (text) => live(`[role="radio"][aria-label="${text}"]`);
  const lookBack = () => tid("look-back-summary").waitFor();
  /** A day some months or days from today, by the calendar. */
  const from = (months, days = 0) => {
    const [y, m, d] = today.split("-").map(Number);
    const last = new Date(Date.UTC(y, m + months, 0)).getUTCDate();
    return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last) + days)).toISOString().slice(0, 10);
  };
  /** As the screens word a day: with its year only when it is another one. */
  const said = (iso, year = iso.slice(0, 4) !== today.slice(0, 4)) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: year ? "numeric" : undefined, timeZone: "UTC" });
  const sides = async (name) => check(`nothing runs off the side: ${name}`, await noSideways());

  // --- the owner, through the app, then the journal ---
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
  await page.waitForFunction(() => fetch("/api/session").then((response) => response.json()).then((session) => session.user?.time_zone === "Europe/Lisbon"), null, { timeout: 10000 }).catch(() => undefined);
  const today = await page.evaluate(() => new Date().toLocaleDateString("en-CA"));
  execFileSync("psql", ["-q", "-d", process.env.SEED_DB, "-v", `today=${today}`, "-f", path.join(__dirname, "look-back-seed.sql")], { stdio: ["ignore", "ignore", "inherit"] });
  log("seeded the journal for", today);
  await page.reload();
  await page.getByRole("button", { name: "Start recording" }).waitFor();

  // --- letters, on a phone ---
  await nav("Timeline").click();
  await link("Look back").click();
  await lookBack();
  await link("Letters to later").click();
  await tid("letters-empty").waitFor();
  await sides("letters, empty");
  await shot("01-phone-letters-empty");
  await tid("new-letter").click();
  const words = "Dear later me,\n\nIt is raining and the plums are in the oven. You were worried about the talk in spring, and about whether the cello was a silly idea.\n\nTell me the allotment has more than one rhubarb. Tell me you still walk home the long way.";
  check("nothing can be sealed before anything is written", (await tid("seal-letter").getAttribute("aria-disabled")) === "true");
  await tid("letter-text").fill(words);
  await radio("Six months").click();
  check("the promise names the day", (await tid("letter-promise").innerText()).includes(said(from(6))), await tid("letter-promise").innerText());
  await sides("a new letter");
  await shot("02-phone-letter-writing", { full: true });
  await link("All letters").click(); // at once: what is unkept is put away on the way out
  await arrives(/^\/letters$/);
  await tid("new-letter").click();
  await tid("letter-text").waitFor();
  check("the draft survives leaving", (await tid("letter-text").inputValue()) === words && (await radio("Six months").getAttribute("aria-checked")) === "true");
  await page.reload();
  await tid("letter-text").waitFor();
  check("and a reload", (await tid("letter-text").inputValue()) === words);
  await tid("seal-letter").click();
  await arrives(/^\/letters$/);
  await tid("letter-sealed").waitFor();
  const sealed = await tid("letter-sealed").innerText();
  check("a sealed letter shows only its two dates", sealed.replace(/\s+/g, " ").trim() === `Written ${said(today)} Opens ${said(from(6))}`, sealed.replace(/\n/g, " | "));
  const list = await api("/api/letters");
  check("its text never leaves the server", list.sealed.length === 1 && list.sealed[0].body === null && !JSON.stringify(list).includes("rhubarb"));
  await tid("letter-sealed").click();
  await tid("letter-closed").waitFor();
  check("its page has no way to open it yet", (await tid("open-letter").count()) === 0 && (await tid("letter-closed").innerText()).includes(`Sealed until ${said(from(6))}`));
  await shot("03-phone-letter-sealed");
  await link("All letters").click();
  await arrives(/^\/letters$/);
  await tid("new-letter").click();
  await tid("letter-text").waitFor();
  check("sealing clears the draft", (await tid("letter-text").inputValue()) === "");
  await link("Back to look back").click();
  await arrives(/^\/look-back$/);
  await lookBack();
  check("Back to look back leads there", true);

  // One more still sealed, one read before, and the first one's day comes.
  sql(`UPDATE letters SET sealed_on = '${from(-6)}', open_on = '${today}';
    INSERT INTO letters (body, sealed_on, open_on, opened_at) VALUES
      ('Keep going, whatever the shelf looks like.', '${from(-14)}', '${from(-2)}', now() - interval '40 days'),
      ('Five years is a long time to keep a secret.', '${from(-1)}', '${from(59)}', NULL)`);
  await nav("Today").click();
  await tid("letter-ready").waitFor();
  check("a letter whose day has come is on Today", (await tid("letter-ready").innerText()).trim() === `A letter you wrote on ${said(from(-6))} is ready to open.`, await tid("letter-ready").innerText());
  await tid("letters-ready").scrollIntoViewIfNeeded();
  await sides("Today with a letter");
  await shot("04-phone-today-letter", { full: true });
  await tid("letter-ready").click();
  await tid("open-letter").waitFor();
  await shot("05-phone-letter-ready");
  await tid("open-letter").click();
  await page.waitForTimeout(280);
  check("the seal breaks before the text shows", (await tid("letter-body").count()) === 0 && (await tid("letter-closed").count()) === 1);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "keepsakes-06-phone-letter-breaking.png") });
  await tid("letter-body").waitFor();
  await page.waitForTimeout(800);
  check("then the letter, word for word", (await tid("letter-body").innerText()).replace(/\n+/g, "\n") === words.replace(/\n+/g, "\n"));
  await sides("an opened letter");
  await shot("07-phone-letter-open");
  await link("All letters").click();
  await arrives(/^\/letters$/);
  await tid("letter-opened").first().waitFor();
  check("the list has one sealed and two opened", (await tid("letter-sealed").count()) === 1 && (await tid("letter-opened").count()) === 2 && (await tid("letter-ready").count()) === 0);
  await shot("08-phone-letters", { full: true });
  await nav("Today").click();
  await tid("on-this-day").waitFor();
  await tid("letters-ready").waitFor({ state: "detached", timeout: 5000 }).catch(() => undefined);
  check("and Today no longer mentions it", (await tid("letters-ready").count()) === 0);

  // --- chapters, on a phone ---
  await nav("Timeline").click();
  await link("Look back").click();
  await link("Chapters").click();
  await tid("new-chapter").waitFor();
  await shot("09-phone-chapters-empty");
  async function makeChapter(title, starts, ends, note) {
    await tid("new-chapter").click();
    await tid("chapter-form").waitFor();
    await tid("chapter-title").fill(title);
    await live('input[aria-label="Starts"]').fill(starts);
    if (ends) await live('input[aria-label^="Ends"]').fill(ends);
    if (note) await tid("chapter-note").fill(note);
    if (title.startsWith("The flat")) {
      await sides("a new chapter");
      await shot("10-phone-chapter-form", { full: true });
    }
    await tid("save-chapter").click();
    await arrives(/^\/chapters\/\d+$/);
    await tid("chapter-when").waitFor();
    const id = Number(at().split("/").pop());
    await link("All chapters").click();
    await arrives(/^\/chapters$/);
    await tid("chapter-row").filter({ hasText: title }).waitFor(); // the list is read again on coming back
    return id;
  }
  await makeChapter("Before all this", from(-40), from(-14));
  const flat = await makeChapter("The flat by the station", from(-13), null, "The first place that was only mine. Boxes, a rug, and a cat on the landing who thinks she owns it.");
  await makeChapter("Learning the cello", from(-9), from(-3));
  const plot = await makeChapter("Brambles", from(-7), from(-1));
  const rows = (await tid("chapter-row").allInnerTexts()).map((text) => text.split("\n")[0]);
  check("chapters lie latest first", rows.join("|") === "Brambles|Learning the cello|The flat by the station|Before all this", rows.join(" | "));
  await sides("chapters");
  await shot("11-phone-chapters", { full: true });

  await tid("chapter-row").filter({ hasText: "Brambles" }).click();
  await tid("edit-chapter").click();
  await tid("chapter-form").waitFor();
  check("editing starts from what it says", (await tid("chapter-title").inputValue()) === "Brambles" && (await live('input[aria-label="Starts"]').inputValue()) === from(-7));
  await live('input[aria-label^="Ends"]').fill(from(-8));
  check("a chapter cannot end before it starts", (await tid("chapter-form").innerText()).includes("It ends before it starts.") && (await tid("save-chapter").getAttribute("aria-disabled")) === "true");
  await shot("12-phone-chapter-wrong", { full: true });
  await live('input[aria-label^="Ends"]').fill(from(-1));
  await tid("chapter-title").fill("The allotment, and everything it taught us about brambles");
  await tid("save-chapter").click();
  await arrives(new RegExp(`^/chapters/${plot}$`));
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="chapter-title"]')].some((el) => !el.closest("[inert]") && el.textContent.startsWith("The allotment, and")), null, { timeout: 5000 });
  check("an edit comes back to its page", true);
  page.once("dialog", (dialog) => dialog.accept());
  await tid("archive-chapter").click();
  await link("Bring it back").waitFor();
  await shot("13-phone-chapter-archived");
  await link("All chapters").click();
  await arrives(/^\/chapters$/);
  await tid("archived-chapters").click();
  await tid("archived-chapter-row").waitFor();
  check("archived, it leaves the line and is kept below", (await tid("chapter-row").count()) === 3);
  await shot("14-phone-chapters-archived", { full: true });
  await tid("archived-chapter-row").click();
  await link("Bring it back").click();
  await tid("archive-chapter").waitFor();
  await link("All chapters").click();
  await arrives(/^\/chapters$/);
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="chapter-row"]')].filter((el) => !el.closest("[inert]")).length === 4, null, { timeout: 5000 }).catch(() => undefined);
  check("and can be brought back", (await tid("chapter-row").count()) === 4 && (await tid("archived-chapters").count()) === 0);

  await tid("chapter-row").filter({ hasText: "The flat by the station" }).click();
  await tid("chapter-totals").waitFor();
  const detail = await api(`/api/chapters/${flat}`);
  const count = (number) => number.toLocaleString("en-GB");
  check("its totals", (await tid("chapter-totals").innerText()) === `${count(detail.chapter.entries)} entries over ${count(detail.days)} days, ${count(detail.words)} words`, await tid("chapter-totals").innerText());
  check("who and what came up", (await tid("chapter-mentioned").locator('[role="link"]').count()) === detail.mentioned.length && detail.mentioned.length >= 5, detail.mentioned.map((one) => `${one.name} ${one.entries}`).join(", "));
  check("its first 30 entries, oldest first", (await tid("entry-row").count()) === 30);
  check("its length stays in one piece", (await tid("chapter-when").innerText()).endsWith("1\u00a0year,\u00a01\u00a0month\u00a0so\u00a0far"), await tid("chapter-when").innerText());
  await sides("a chapter");
  await shot("15-phone-chapter");
  await tid("later-entries").click();
  await tid("entry-row").nth(59).waitFor();
  check("then the next 30", (await tid("entry-row").count()) === 60);
  await tid("chapter-mentioned").locator('[role="link"]').first().click();
  await arrives(/^\/people\/\d+$/);
  await page.goBack();
  await arrives(new RegExp(`^/chapters/${flat}$`));
  await tid("entry-row").first().click();
  await arrives(/^\/entries\/\d+$/);
  await page.goBack();
  await tid("chapter-totals").waitFor();
  check("a person and an entry open from it, and Back returns", at() === `/chapters/${flat}`);
  await link("Back to look back").click();
  await arrives(/^\/look-back$/);
  await lookBack();

  // --- decisions, on a phone ---
  await link("Decisions").click();
  await tid("new-decision").waitFor();
  await shot("16-phone-decisions-empty");
  await tid("new-decision").click();
  await tid("decision-title").fill("Turn down the second project");
  await tid("decision-why").fill("Two evenings a week are already spoken for, and the cello is the one I would drop.");
  await tid("decision-expected").fill("They find somebody else within a fortnight, and I stop dreading Mondays.");
  await radio("Very sure").click();
  check("when to look again is a day in words", (await tid("decision-review-day").innerText()) === `On ${said(from(3))}.`);
  await sides("a new decision");
  await shot("17-phone-decision-form", { full: true });
  await tid("decision-save").click();
  await arrives(/^\/decisions\/\d+$/);
  await tid("decision-heading").waitFor();
  const decision = Number(at().split("/").pop());
  await tid("decision-edit").click();
  await live("h1, h2, h3, [role=heading]").filter({ hasText: /^Edit decision$/ }).waitFor();
  await tid("decision-title").fill("Turn down the second project at work");
  await tid("decision-save").click();
  await tid("decision-heading").waitFor();
  check("put right on the same day", (await tid("decision-heading").innerText()) === "Turn down the second project at work" && (await tid("decision-then").innerText()).includes("Very sure (90%)"));
  await sides("a decision");
  await shot("18-phone-decision", { full: true });
  await link("All decisions").click();
  await arrives(/^\/decisions$/);
  await tid("decisions-waiting").waitFor();
  check("it waits in the list", (await tid("decision-row").count()) === 1);

  // Its day comes; four others were looked at before, and one has no day.
  sql(`UPDATE decisions SET decided_on = '${from(-3)}', review_on = '${today}', created_at = created_at - interval '3 months' WHERE id = ${decision};
    INSERT INTO decisions (title, why, confidence, decided_on, review_on, outcome, verdict, reviewed_on) VALUES
      ('Desk under the window', 'A wall is worse than the light.', 90, '${from(-12)}', '${from(-11)}', 'Right, and weeks wasted.', 'better', '${from(-11)}'),
      ('Start cello lessons', NULL, 90, '${from(-9)}', '${from(-6)}', NULL, 'expected', '${from(-6)}'),
      ('Clear one corner of the plot properly', NULL, 90, '${from(-7)}', '${from(-4)}', NULL, 'worse', '${from(-4)}'),
      ('Say no to the Sunday market', NULL, 60, '${from(-5)}', '${from(-2)}', NULL, 'expected', '${from(-2)}');
    INSERT INTO decisions (title, confidence, decided_on) VALUES ('Keep the old bicycle', NULL, '${from(-1)}')`);
  await nav("Today").click();
  await tid("decisions-due").waitFor();
  check("a decision whose day has come is on Today", (await tid("decisions-due").innerText()).trim() === "You wanted to look at this again: Turn down the second project at work");
  sql(`UPDATE letters SET opened_at = NULL WHERE open_on = '${today}'`); // both at once, for the picture
  await page.reload();
  await tid("letter-ready").waitFor();
  await tid("decisions-due").waitFor();
  await sides("Today with both");
  await shot("19-phone-today-both", { full: true });
  await tid("decisions-due").locator('[role="link"]').click();
  await tid("decision-outcome-form").waitFor();
  check("after its day it can no longer be rewritten", (await tid("decision-edit").count()) === 0);
  await shot("20-phone-decision-due", { full: true });
  await radio("As expected").click();
  await tid("decision-outcome-text").fill("They asked Nadia, who wanted it. Mondays are only Mondays.");
  await shot("21-phone-decision-reviewing", { full: true });
  await tid("decision-outcome-save").click();
  await tid("decision-outcome").waitFor();
  check("then and now, one under the other", (await tid("decision-then").boundingBox()).y < (await tid("decision-outcome").boundingBox()).y && (await tid("decision-outcome").innerText()).includes("only Mondays"));
  await shot("22-phone-decision-reviewed", { full: true });
  await link("All decisions").click();
  await arrives(/^\/decisions$/);
  await tid("decision-calibration").waitFor();
  check("five looked at again make one line of fact", (await tid("decision-calibration").innerText()) === "When you were 90% sure, it went as expected or better 3 times out of 4.", await tid("decision-calibration").innerText());
  await sides("decisions");
  await shot("23-phone-decisions", { full: true });

  // --- wide ---
  await page.setViewportSize({ width: 1280, height: 900 });
  const visit = async (address, testId, name, options) => {
    await page.goto(`${BASE}${address}`);
    await tid(testId).first().waitFor();
    await sides(name);
    await shot(name, options);
  };
  const letterId = (await api("/api/letters")).ready[0].id;
  await visit("/today", "letter-ready", "24-wide-today", { full: true });
  await visit("/letters", "letter-ready", "25-wide-letters");
  check("a letter ready to open says its day is today", (await tid("letter-ready").innerText()).includes("Its day is today"));
  await tid("letter-ready").click();
  await tid("open-letter").click();
  await tid("letter-body").waitFor();
  await page.waitForTimeout(800);
  await shot("26-wide-letter-open");
  check("opened on a wide screen", at() === `/letters/${letterId}`);
  await visit("/letters/new", "letter-text", "27-wide-letter-writing");
  await visit("/chapters", "chapter-row", "28-wide-chapters");
  await visit(`/chapters/${flat}`, "chapter-totals", "29-wide-chapter");
  await visit(`/chapters/new?id=${flat}`, "chapter-form", "30-wide-chapter-form");
  await visit("/decisions", "decision-calibration", "31-wide-decisions", { full: true });
  await visit(`/decisions/${decision}`, "decision-outcome", "32-wide-decision");
  const [then, now] = [await tid("decision-then").boundingBox(), await tid("decision-outcome").boundingBox()];
  check("then and now side by side", Math.abs(then.y - now.y) < 4 && now.x > then.x + then.width);
  await link("All decisions").click(); // opened cold: there is nothing underneath to go back to
  await arrives(/^\/decisions$/);
  await visit("/decisions/new", "decision-title", "33-wide-decision-form", { full: true });

  // --- a light look ---
  await page.goto(`${BASE}/settings`);
  await live('[role="radio"][aria-label="Mirror"]').click();
  const turned = await page.waitForFunction(() => getComputedStyle(document.body).backgroundColor === "rgb(236, 234, 242)", null, { timeout: 5000 }).then(() => true, () => false);
  check("the page turns to Mirror's light paper", turned);
  await visit(`/letters/${letterId}`, "letter-body", "34-light-wide-letter");
  await visit("/chapters", "chapter-row", "35-light-wide-chapters");
  await page.setViewportSize({ width: 390, height: 844 });
  await visit("/letters", "letter-opened", "36-light-phone-letters", { full: true });
  await visit("/chapters", "chapter-row", "37-light-phone-chapters", { full: true });
  await visit(`/decisions/${decision}`, "decision-outcome", "38-light-phone-decision", { full: true });

  check("no console or page errors", errors.length === 0, errors.join("\n"));
  console.log(failures ? `${failures} check(s) failed` : "all checks passed");
  await browser.close();
  process.exit(failures ? 1 : 0);
})().catch(async (error) => {
  console.error("FAILED:", error.message.split("\n").slice(0, 8).join("\n"));
  if (current) {
    console.error("AT:", current.url());
    if (SHOTS) await current.screenshot({ path: path.join(SHOTS, "keepsakes-failure.png") }).catch(() => undefined);
  }
  process.exit(1);
});
