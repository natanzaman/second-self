// Walks Look back and Echoes in Chromium against the real built API, over the
// made-up journal in look-back-seed.sql (no model runs): the screen opened from
// Timeline and from the wide rail, this day before, a day at random and
// another, days opened and closed in the year, last year and back, the block on
// Today, and an echo opened from an entry with Back returning to it.
//
//   E2E_DB=second_self_lookback_e2e E2E_PORT=3341 SCALE=2 \
//   AI_EMBEDDING=openai:made-up-embedding-8 SECOND_SELF_OPENAI_API_KEY=not-a-real-key \
//   SECOND_SELF_OPENAI_BASE_URL=http://127.0.0.1:9 AI_LLM=none AI_VISION=none AI_SPEECH_TO_TEXT=none \
//     apps/app/e2e/run.sh look-back.cjs
//
// Echoes only show for the embedding model the server is set to, and need its
// adapter to exist, so the server gets the seed's made-up model, a stand-in key
// and an address where nothing listens: a call to a model would fail, not leave.
//
// With SHOTS set (run.sh sets it), it photographs each step; SCALE=2 for sharper ones.
const { chromium } = require("playwright");
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const path = require("node:path");

const BASE = process.env.BASE || "http://localhost:3341";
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
    await page.screenshot({ path: path.join(SHOTS, `lookback-${name}.png`), fullPage: full });
    if (full) await page.setViewportSize(size);
  }
  /** Nothing on the live screen is wider than the window. */
  const noSideways = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth && [...document.querySelectorAll('[data-testid^="look-back"], [data-testid="echo"], [data-testid="on-this-day"]')].filter((el) => !el.closest("[inert]")).every((el) => el.getBoundingClientRect().right <= window.innerWidth + 1));
  const headingOf = (testId) => tid(testId).locator('[role="heading"], h1, h2, h3').first().innerText();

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

  const thisYear = Number(today.slice(0, 4));
  const [year, lastYear, memories] = [await api("/api/look-back/year"), await api(`/api/look-back/year?year=${thisYear - 1}`), await api("/api/look-back/today")];
  const total = year.days.concat(lastYear.days).reduce((sum, day) => sum + day.entries, 0);
  log(`this year ${year.days.length} days, last year ${lastYear.days.length}, ${total} entries`);
  const summary = ({ days }) => `${days.length} ${days.length === 1 ? "day" : "days"}, ${days.reduce((sum, day) => sum + day.words, 0).toLocaleString("en-GB")} words`;

  // --- a phone ---
  await nav("Timeline").click();
  await tid("entry-row").first().waitFor();
  await shot("01-phone-timeline");
  await link("Look back").click();
  await tid("look-back-summary").waitFor();
  await tid("look-back-memory").first().waitFor();
  check("Look back opens from the top of Timeline, which stays the tab you are under", new URL(page.url()).pathname === "/look-back" && (await nav("Timeline").getAttribute("aria-current")) === "page", page.url());

  const spans = [];
  for (const memory of await tid("look-back-memory").all()) spans.push((await memory.locator('[role="heading"], h1, h2, h3').first().innerText()).trim());
  check("a year, a month and a week ago are remembered, the furthest back first", spans[0] === "One year ago" && spans.includes("One month ago") && spans.at(-1) === "One week ago" && spans.length === memories.memories.length, spans.join(" | "));
  const yearAgo = await tid("look-back-memory").first().locator('[data-testid="entry-row"]').count();
  check("the day a year ago shows all of its entries", yearAgo >= 2 && yearAgo === memories.memories[0].entries.length, `${yearAgo}`);
  check("the year in a line", (await tid("look-back-summary").innerText()) === summary(year), await tid("look-back-summary").innerText());
  check("every day with an entry has one square", (await tid("look-back-day").count()) === year.days.length, `${await tid("look-back-day").count()} of ${year.days.length}`);
  check("nothing runs off the side of a phone", await noSideways());
  const boxes = await tid("look-back-day").evaluateAll((all) => all.map((el) => el.getBoundingClientRect()).map(({ left, top, right, bottom }) => ({ left, top, right, bottom })));
  const smallest = Math.min(...boxes.flatMap((box) => [box.right - box.left, box.bottom - box.top]));
  const touching = boxes.some((a, i) => boxes.some((b, j) => i < j && a.left < b.right + 2 && b.left < a.right + 2 && a.top < b.bottom + 2 && b.top < a.bottom + 2));
  check("every day is at least 28px on a phone, and touches no other", smallest >= 28 && !touching, `${smallest}px`);
  await shot("02-phone-top");
  await shot("03-phone-full", { full: true });

  // A journal too young for a day at random says so, and can be asked again once come back to.
  await page.route("**/api/look-back/random*", (route) => route.fulfill({ json: { day: null } }), { times: 1 });
  await button("Show me a day").click();
  await page.getByText("No day is old enough yet").waitFor();
  await nav("Today").click();
  await tid("on-this-day").waitFor();
  // A refresh that fails leaves the memory where it is.
  await page.route("**/api/look-back/today", (route) => route.abort(), { times: 1 });
  await nav("Timeline").click();
  const refused = page.waitForEvent("requestfailed", (request) => request.url().endsWith("/api/look-back/today"));
  await nav("Today").click();
  await refused;
  await page.waitForTimeout(200);
  check("a failed refresh keeps the memory on Today", (await tid("on-this-day").count()) === 1);
  await tid("on-this-day").locator('[role="link"]').filter({ hasText: /^Look back$/ }).click();
  await tid("look-back-summary").waitFor();
  check("after no day was old enough, coming back offers one again", (await button("Show me a day").count()) === 1);

  // Two quick presses on the shelf open one screen.
  await link("Chapters").evaluate((el) => (el.click(), el.click()));
  await page.waitForURL("**/chapters");
  await page.goBack();
  await tid("look-back-summary").waitFor({ timeout: 5000 }).catch(() => undefined);
  check("a quick double press on the shelf opens one screen", new URL(page.url()).pathname === "/look-back", page.url());

  await button("Show me a day").click();
  await tid("look-back-random").waitFor();
  const first = await headingOf("look-back-random");
  check("a day at random, with its entries", (await tid("look-back-random").locator('[data-testid="entry-row"]').count()) >= 1, first);
  await tid("look-back-random").scrollIntoViewIfNeeded();
  await shot("04-phone-random");
  await button("Another day").click();
  await page.waitForFunction((first) => {
    const block = [...document.querySelectorAll('[data-testid="look-back-random"]')].find((el) => !el.closest("[inert]"));
    return block && !block.innerText.startsWith(first);
  }, first, { timeout: 5000 }).catch(() => undefined);
  const second = await headingOf("look-back-random");
  check("another day is another day", second !== first, second);

  /** Opens a day in the year, looks at its panel, and closes it again. */
  async function openAndClose(data, name) {
    // One with two entries where there is one, away from the edges.
    const index = Math.max(0, data.days.findIndex((day) => day.entries > 1));
    const day = data.days[index];
    const square = tid("look-back-day").nth(index);
    const label = await square.getAttribute("aria-label");
    const counted = (count, one, many) => `${count.toLocaleString("en-GB")} ${count === 1 ? one : many}`;
    check(`${name}: a square says its day, entries and words`, label.includes(`${counted(day.entries, "entry", "entries")}, ${counted(day.words, "word", "words")}`), label);
    await square.click();
    await tid("look-back-panel").locator('[data-testid="entry-row"]').first().waitFor();
    check(`${name}: pressing a day opens its entries`, (await tid("look-back-panel").locator('[data-testid="entry-row"]').count()) === day.entries && (await square.getAttribute("aria-expanded")) === "true", await headingOf("look-back-panel"));
    check(`${name}: the opened day's heading has the focus`, (await page.evaluate(() => document.activeElement?.textContent)) === (await headingOf("look-back-panel")));
    const [month, panel] = [await square.boundingBox(), await tid("look-back-panel").boundingBox()];
    check(`${name}: the panel sits under that row of months`, panel.y > month.y && panel.y - month.y < 330, `${Math.round(panel.y - month.y)}px below the square`);
    await tid("look-back-panel").scrollIntoViewIfNeeded();
    await shot(`${name}-day-open`);
    await square.click();
    await tid("look-back-panel").waitFor({ state: "detached" });
    check(`${name}: pressing it again closes it`, (await square.getAttribute("aria-expanded")) === "false");
  }
  await openAndClose(year, "05-phone");

  await live(`[aria-label="Previous year, ${thisYear - 1}"]`).click();
  await page.waitForFunction((text) => [...document.querySelectorAll('[data-testid="look-back-summary"]')].some((el) => !el.closest("[inert]") && el.innerText === text), summary(lastYear), { timeout: 5000 }).catch(() => undefined);
  check("last year has its own line and squares", (await tid("look-back-summary").innerText()) === summary(lastYear) && (await tid("look-back-day").count()) === lastYear.days.length, await tid("look-back-summary").innerText());
  await tid("look-back-summary").scrollIntoViewIfNeeded();
  await shot("06-phone-last-year");
  await live(`[aria-label="Next year, ${thisYear}"]`).click();
  await page.waitForFunction((text) => [...document.querySelectorAll('[data-testid="look-back-summary"]')].some((el) => !el.closest("[inert]") && el.innerText === text), summary(year), { timeout: 5000 }).catch(() => undefined);
  check("and back to this year", (await tid("look-back-summary").innerText()) === summary(year));

  // --- Today ---
  await nav("Today").click();
  await tid("on-this-day").waitFor();
  const block = await tid("on-this-day").innerText();
  check("Today ends with the furthest-back memory", /^One year ago/.test(block) && block.includes(memories.memories[0].entries[0].preview.slice(0, 30)), block.replace(/\n/g, " | "));
  await tid("on-this-day").scrollIntoViewIfNeeded();
  await shot("07-phone-today", { full: true });
  await tid("on-this-day").locator('[role="link"]').last().click();
  await page.waitForURL(`**/entries/${memories.memories[0].entries[0].id}`);
  check("the memory on Today opens its entry", true, page.url());
  await page.goBack();
  await tid("on-this-day").locator('[role="link"]').filter({ hasText: /^Look back$/ }).click();
  await tid("look-back-summary").waitFor();
  check("its link leads to Look back", new URL(page.url()).pathname === "/look-back");

  // --- echoes ---
  const list = await api("/api/entries?limit=100");
  const source = list.entries.find((entry) => entry.preview.startsWith("Said yes to two more things"));
  await nav("Timeline").click();
  await tid("entry-row").filter({ hasText: "Said yes to two more things" }).click();
  await tid("echo").first().waitFor();
  const echoes = await tid("echo").allInnerTexts();
  check("the entry has its two echoes, the closest first, and nothing unrelated", echoes.length === 2 && /street party/.test(echoes[0]) && /Three evenings out/.test(echoes[1]), echoes.map((text) => text.split("\n").slice(0, 2).join(" ")).join(" | "));
  check("nothing in the echoes runs off the side", await noSideways());
  await tid("echo").last().scrollIntoViewIfNeeded();
  await shot("08-phone-echoes");
  await shot("09-phone-echoes-full", { full: true });
  await tid("echo").first().evaluate((el) => (el.click(), el.click()));
  await page.waitForURL(/\/entries\/\d+\?moment=\d+/);
  await tid("moment-target").waitFor();
  check("an echo opens the other entry at its passage", /street party/.test(await tid("moment-target").innerText()) && !page.url().includes(`/entries/${source.id}?`), page.url());
  await shot("10-phone-echo-opened");
  await page.goBack();
  await page.waitForURL(`**/entries/${source.id}`);
  await tid("echo").first().waitFor();
  check("Back returns to the entry, echoes and all", (await tid("echo").count()) === 2, page.url());

  // --- wide ---
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${BASE}/today`);
  await tid("on-this-day").waitFor();
  await shot("11-wide-today", { full: true });
  await nav("Look back").click();
  await tid("look-back-memory").first().waitFor();
  await tid("look-back-summary").waitFor();
  check("Look back opens from the rail, and is the place you are in", new URL(page.url()).pathname === "/look-back" && (await nav("Look back").getAttribute("aria-current")) === "page");
  check("nothing runs off the side on a wide screen", await noSideways());
  await shot("12-wide-top");
  await openAndClose(year, "13-wide");
  await button("Show me a day").click();
  await tid("look-back-random").waitFor();
  check("a day at random on a wide screen", true, await headingOf("look-back-random"));
  await shot("14-wide-full", { full: true });
  await page.goto(`${BASE}/entries/${source.id}`);
  await tid("echo").first().waitFor();
  check("the echoes show on a wide screen, opened cold", (await tid("echo").count()) === 2);
  await shot("15-wide-echoes", { full: true });

  // --- a light look ---
  await page.goto(`${BASE}/settings`);
  await live('[role="radio"][aria-label="Mirror"]').click();
  const turned = await page.waitForFunction(() => getComputedStyle(document.body).backgroundColor === "rgb(236, 234, 242)", null, { timeout: 5000 }).then(() => true, () => false);
  check("the page turns to Mirror's light paper", turned);
  await nav("Look back").click();
  await tid("look-back-summary").waitFor();
  await tid("look-back-memory").first().waitFor();
  await shot("16-light-wide-full", { full: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await openAndClose(year, "17-light-phone");
  await shot("18-light-phone-full", { full: true });
  await nav("Today").click();
  await tid("on-this-day").waitFor();
  await shot("19-light-phone-today", { full: true });
  await page.goto(`${BASE}/entries/${source.id}`);
  await tid("echo").first().waitFor();
  await tid("echo").last().scrollIntoViewIfNeeded();
  await shot("20-light-phone-echoes");

  // The one refresh refused on purpose above.
  const unexpected = errors.filter((error) => !/ERR_FAILED.*\/api\/look-back\/today/.test(error));
  check("no console or page errors", unexpected.length === 0, unexpected.join("\n"));
  console.log(failures ? `${failures} check(s) failed` : "all checks passed");
  await browser.close();
  process.exit(failures ? 1 : 0);
})().catch(async (error) => {
  console.error("FAILED:", error.message.split("\n").slice(0, 8).join("\n"));
  if (current) {
    console.error("AT:", current.url());
    if (SHOTS) await current.screenshot({ path: path.join(SHOTS, "lookback-failure.png") }).catch(() => undefined);
  }
  process.exit(1);
});
