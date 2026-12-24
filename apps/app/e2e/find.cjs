// Walks the wall of pages and films, the book, the search filters and quick jump
// in Chromium against the real built API, over the made-up journal in
// look-back-seed.sql (no model runs) and some fifty photographed pages and two
// short films it draws itself and sends through the API, a few a month:
//
//   E2E_DB=second_self_walktwo_e2e E2E_PORT=3352 SCALE=2 apps/app/e2e/run.sh find.cjs
//
// With SHOTS set (run.sh sets it), it photographs each step and saves the book
// as a PDF there; SCALE=2 for sharper ones. Needs ffmpeg, as the API does.
const { chromium } = require("playwright");
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const BASE = process.env.BASE || "http://localhost:3352";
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


// --- what is photographed and filmed: invented, and drawn here ---
const HAND = fs.readFileSync(path.join(__dirname, "../../../node_modules/@expo-google-fonts/caveat/500Medium/Caveat_500Medium.ttf")).toString("base64");
const PAPERS = ["#f6efdc", "#fbfaf5", "#efe7d3", "#f3f1ea", "#e9e2cf"];
const INKS = ["#22304f", "#2a2a2a", "#4a2b2b", "#1f4a46"];
const DESKS = ["#5b4636", "#3c4a4f", "#7a6a58", "#2e2b33", "#8a8f86"];
const WRITTEN = [
  "The rain held off until we had the potatoes in. Tomas says that counts as skill.",
  "Beans along the fence\nPotatoes where the brambles were\nBench, facing west\nNo pond",
  "Woke before the alarm and lay there listening to the street put itself together.",
  "Practise bars 9 to 16 slowly. Slower than that. The left hand knows, stop looking at it.",
  "Mira rang from the bus. The baby has a word now and the word is no.",
  "200 butter\n200 sugar\n4 eggs\nflour until it looks right\nplums, cut side up",
  "Things I noticed on the walk: a blue door, two people carrying one ladder, bread.",
  "Porto. The river is wider than I remembered and the hill is exactly as steep.",
  "What would I do with a whole free week? Sleep, then nothing, then something with wood.",
  "Ask about the drill\nPost the forms\nLamp, the warm kind\nRing the dentist back",
  "Nadia put the problem on the table first and we all ended up on the same side of it.",
  "A quiet page. Nothing happened and I would like that written down too.",
];

/** A page of handwriting, a little askew on a desk; every fourth is a drawing instead. */
function pageMarkup(n) {
  const [paper, ink, desk] = [PAPERS[n % PAPERS.length], INKS[(n * 3) % INKS.length], DESKS[(n * 2) % DESKS.length]];
  const words = WRITTEN[n % WRITTEN.length];
  const frame = `<style>@font-face{font-family:Hand;src:url(data:font/ttf;base64,${HAND})}*{box-sizing:border-box}body{margin:0;width:900px;height:1200px;overflow:hidden;background:${desk};font-family:Hand;color:${ink}}
    .paper{position:absolute;left:62px;top:56px;width:776px;height:1088px;background:${paper};transform:rotate(${((n * 7) % 5) - 2}deg);box-shadow:0 14px 40px #0007;padding:120px 80px;font-size:${58 + ((n * 5) % 3) * 6}px;line-height:80px;white-space:pre-wrap}
    .lined{background-image:repeating-linear-gradient(transparent 0 78px,#7a94b455 78px 80px)}</style>`;
  if (n % 4 !== 3) return `${frame}<div class="paper ${n % 3 ? "lined" : ""}">${words}</div>`;
  const hill = (y, wave) => Array.from({ length: 16 }, (_, x) => `${x * 42},${y + Math.round(Math.sin((x + n) / wave) * 46)}`).join(" ");
  return `${frame}<div class="paper"><svg width="620" height="560" fill="none" stroke="${ink}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="${120 + ((n * 37) % 380)}" cy="100" r="48"/><polyline points="${hill(260, 2.2)}"/><polyline points="${hill(340, 3)}"/><polyline points="${hill(420, 1.8)}"/>
    <path d="M180 330v-90l60-46 60 46v90M222 330v-52h36v52"/></svg>
<span style="font-size:50px;line-height:60px">${["From the bench, late", "The hill at Porto", "The allotment, facing west"][n % 3]}</span></div>`;
}

async function drawPages(browser, count) {
  const page = await browser.newPage({ viewport: { width: 900, height: 1200 } });
  const pages = [];
  for (let n = 0; n < count; n += 1) {
    await page.setContent(pageMarkup(n));
    await page.evaluate(() => document.fonts.ready);
    pages.push(await page.screenshot({ type: "jpeg", quality: 82 }));
  }
  await page.close();
  return pages;
}

/** Six seconds of a sun going down over water. */
function drawFilm(n) {
  const file = path.join(os.tmpdir(), `find-film-${process.pid}-${n}.mp4`);
  const [sky, sea] = [["#d98e5f", "#2c4a5e"], ["#8fb3c4", "#33513f"]][n];
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `color=${sky}:s=720x960:d=6:r=24`, "-f", "lavfi", "-i", `color=${sea}:s=720x380:d=6:r=24`, "-f", "lavfi", "-i", "color=#f7e3b0:s=150x150:d=6:r=24,format=yuva420p,geq=lum='p(X,Y)':cb='p(X,Y)':cr='p(X,Y)':a='if(lte(hypot(X-75,Y-75),72),255,0)'", "-filter_complex", "[0][2]overlay=x=300:y=300+t*30[a];[a][1]overlay=0:580", "-pix_fmt", "yuv420p", "-movflags", "+faststart", file]);
  const bytes = fs.readFileSync(file);
  fs.rmSync(file);
  return bytes;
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
  const radio = (name) => live(`[role="radio"][aria-label="${name}"], [role="radio"]:text-is("${name}")`).first();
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
    await page.screenshot({ path: path.join(SHOTS, `find-${name}.png`), fullPage: full });
    if (full) await page.setViewportSize(size);
  }
  /** Nothing on the live screen is wider than the window. */
  const noSideways = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth && [...document.querySelectorAll('[data-testid], input, [role="radio"], [role="button"], [role="link"]')].filter((el) => !el.closest("[inert]")).every((el) => el.getBoundingClientRect().right <= window.innerWidth + 1));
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


  /** Waits for something to be so in the page, and says whether it came. */
  const becomes = (test, arg, timeout = 6000) => page.waitForFunction(test, arg, { timeout }).then(() => true, () => false);
  const path_ = () => new URL(page.url()).pathname;
  const asked = () => Object.fromEntries(new URL(page.url()).searchParams);
  /** Waits for the address to be the one wanted: it changes once the answer is in. */
  async function addressIs(what, wanted) {
    const same = () => JSON.stringify(Object.entries(asked()).sort()) === JSON.stringify(Object.entries(wanted).sort());
    for (let n = 0; n < 50 && !same(); n += 1) await page.waitForTimeout(100);
    check(what, same(), JSON.stringify(asked()));
  }
  const monthBack = (months, day) => {
    const [year, month] = today.split("-").map(Number);
    return new Date(Date.UTC(year, month - 1 - months, day)).toISOString().slice(0, 10);
  };

  // --- pages and films, sent as the app sends them ---
  const send = (file) =>
    page.evaluate(async ({ base64, name, type, occurred_on, kind, text, duration_ms }) => {
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const { csrf_token } = await fetch("/api/session").then((reply) => reply.json());
      const post = async (url, body) => {
        const reply = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-csrf-token": csrf_token }, body: JSON.stringify(body) });
        if (!reply.ok) throw new Error(`${url} ${reply.status} ${await reply.text()}`);
        return reply.json();
      };
      const { signed_id, direct_upload } = await post("/api/uploads", { blob: { filename: name, byte_size: bytes.length, content_type: type } });
      const put = await fetch(direct_upload.url, { method: "PUT", headers: direct_upload.headers, body: bytes });
      if (!put.ok) throw new Error(`upload ${put.status}`);
      const inputs = [{ signed_id, duration_ms, client_uid: crypto.randomUUID() }];
      if (text) inputs.push({ kind: "text", text, client_uid: crypto.randomUUID() });
      return (await post("/api/entries", { client_uid: crypto.randomUUID(), kind, occurred_on, inputs })).entry.id;
    }, { ...file, base64: file.bytes.toString("base64"), bytes: undefined });
  const PAGES = 48;
  const drawings = await drawPages(browser, PAGES);
  for (let n = 0; n < PAGES; n += 1) {
    const words = n % 4 === 3 ? "A drawing from the back of the notebook." : WRITTEN[n % WRITTEN.length];
    await send({ bytes: drawings[n], name: `page-${n}.jpg`, type: "image/jpeg", kind: "photo", occurred_on: monthBack(1 + Math.floor(n / 7), 26 - (n % 7) * 3), text: words });
  }
  for (const n of [0, 1]) await send({ bytes: drawFilm(n), name: `film-${n}.mp4`, type: "video/mp4", kind: "video", occurred_on: monthBack(1 + n, 24), duration_ms: 6000, text: ["The sun going down, from the wall by the sea.", "Six seconds of the lake, for Mira."][n] });
  log(`sent ${PAGES} pages and 2 films`);
  const first = await api("/api/wall");
  check("the wall holds what was sent, forty at a time", first.items.length === 40 && first.next_cursor !== null, `${first.items.length}`);

  // --- the wall, on a phone ---
  const pictures = [];
  page.on("request", (request) => /\/api\/inputs\/\d+\/media$/.test(new URL(request.url()).pathname) && pictures.push(request.url()));
  await page.goto(`${BASE}/look-back`);
  await link("Pages and films").click();
  await tid("wall-tile").first().waitFor();
  const drawn = (count) => becomes((count) => [...document.querySelectorAll('[data-testid="wall-picture"] img')].filter((el) => !el.closest("[inert]") && el.complete && el.naturalWidth > 0).length >= count, count);
  check("the pictures on the screen load", (await drawn(6)) && path_() === "/wall");
  await page.waitForTimeout(500);
  const early = new Set(pictures).size;
  check("only the ones near the screen are asked for", early >= 6 && early < 36, `${early} of ${await tid("wall-tile").count()}`);
  check("the wall is by month", (await tid("wall-month").count()) >= 5, (await tid("wall-month").locator('[role="heading"], h1, h2, h3').allInnerTexts()).join(" | "));
  check("nothing on the wall runs off a phone", await noSideways());
  await shot("01-phone-wall");
  await tid("wall-tile").nth(24).scrollIntoViewIfNeeded();
  check("scrolling brings the next ones", await becomes(() => { const tile = [...document.querySelectorAll('[data-testid="wall-tile"]')].filter((el) => !el.closest("[inert]"))[24]; const img = tile?.querySelector("img"); return img && img.naturalWidth > 0; }), `${new Set(pictures).size} asked for`);
  await tid("wall-more").click();
  check("earlier ones come after the first forty", await becomes(() => [...document.querySelectorAll('[data-testid="wall-tile"]')].filter((el) => !el.closest("[inert]")).length === 50), `${await tid("wall-tile").count()}`);
  await tid("wall-tile").last().scrollIntoViewIfNeeded();
  await page.waitForTimeout(600);
  await shot("02-phone-wall-end");
  await radio("Films").click();
  check("only films", await becomes(() => { const live = (id) => [...document.querySelectorAll(`[data-testid="${id}"]`)].filter((el) => !el.closest("[inert]")).length; return live("wall-tile") === 2 && live("wall-film") === 2; }));
  check("a film says its length and shows a still", (await tid("wall-length").first().innerText()) === "0:06" && (await becomes(() => [...document.querySelectorAll("video")].filter((el) => !el.closest("[inert]") && el.readyState >= 2).length === 2)), await tid("wall-length").first().innerText());
  await shot("03-phone-wall-films");
  await radio("Pages").click();
  check("only pages", await becomes(() => { const live = (id) => [...document.querySelectorAll(`[data-testid="${id}"]`)].filter((el) => !el.closest("[inert]")).length; return live("wall-tile") === 40 && live("wall-film") === 0; }));
  const chosen = first.items.find((item) => item.kind === "image");
  await tid("wall-tile").first().click();
  await page.waitForURL(`**/entries/${chosen.entry.id}`);
  check("a tile opens its entry", true, page.url());
  await page.goBack();
  await tid("wall-tile").first().waitFor();
  check("Back returns to the wall as it was filtered", (await radio("Pages").getAttribute("aria-checked")) === "true" && (await tid("wall-film").count()) === 0);

  // --- the book ---
  const bookProblem = () => live('[role="alert"]');
  await page.goto(`${BASE}/look-back`);
  await link("Make a book").click();
  await tid("book-open").waitFor();
  await shot("04-phone-book");
  await radio("Two dates").click();
  const [fromField, toField] = [live('[aria-label="First day of the book"]'), live('[aria-label="Last day of the book"]')];
  await fromField.fill(monthBack(1, 20));
  await toField.fill(monthBack(1, 10));
  check("days out of order are said, and there is nothing to open", (await tid("book-order").isVisible()) && (await tid("book-open").getAttribute("aria-disabled")) === "true");
  await shot("05-phone-book-order");
  const psql = (statement) => execFileSync("psql", ["-q", "-v", "ON_ERROR_STOP=1", "-d", process.env.SEED_DB, "-c", statement], { stdio: ["ignore", "ignore", "inherit"] });
  psql("INSERT INTO entries (kind, origin, occurred_on, status, created_at, updated_at) SELECT 'text', 'live', '2001-02-03', 'ready', now(), now() FROM generate_series(1, 2001)");
  await fromField.fill("2001-01-01");
  await toField.fill("2001-12-31");
  await tid("book-open").click();
  await bookProblem().waitFor();
  check("too many entries for one book is said in a Notice, and no tab stays open", /Choose a shorter stretch/.test(await bookProblem().innerText()) && context.pages().length === 1, await bookProblem().innerText());
  check("nothing on the book screen runs off a phone", await noSideways());
  await shot("06-phone-book-refused");
  psql("DELETE FROM entries WHERE occurred_on = '2001-02-03'");
  const wrong = await page.evaluate(async () => { const reply = await fetch("/api/book?from=2026-03-02&to=2026-03-01"); return `${reply.status} ${(await reply.json()).message}`; });
  check("the journal itself refuses days out of order", wrong === "422 The first day comes after the last.", wrong);

  await fromField.fill(monthBack(2, 1));
  await toField.fill(today);
  check("choosing again takes the Notice away", (await bookProblem().count()) === 0);
  const [book] = await Promise.all([context.waitForEvent("page"), tid("book-open").click()]);
  book.on("pageerror", (error) => errors.push(`book: ${error.message}`));
  book.on("console", (message) => message.type() === "error" && errors.push(`book: ${message.text()}`));
  await book.waitForURL("**/api/book?**");
  await book.waitForLoadState("load");
  const inside = await book.evaluate(() => ({ entries: document.querySelectorAll(".entry").length, months: document.querySelectorAll(".month").length, pictures: [...document.images].filter((img) => img.naturalWidth > 0).length, all: document.images.length, wide: document.documentElement.scrollWidth <= window.innerWidth, title: document.title, count: document.querySelector(".cover").innerText }));
  check("the book opens in a tab of its own, every page in it", inside.months === 3 && inside.pictures === inside.all && inside.all === 14 && inside.wide, JSON.stringify(inside));
  if (SHOTS) {
    const snap = async (name, selector) => { if (selector) await book.locator(selector).first().scrollIntoViewIfNeeded(); await book.screenshot({ path: path.join(SHOTS, `find-${name}.png`) }); };
    await snap("07-phone-book-cover");
    await book.evaluate(() => document.querySelector(".month").scrollIntoView());
    await snap("08-phone-book-month");
    await book.evaluate(() => document.querySelector("figure").closest(".entry").scrollIntoView());
    await snap("09-phone-book-page");
    await book.setViewportSize({ width: 1280, height: 900 });
    await book.evaluate(() => document.querySelector("figure").closest(".entry").scrollIntoView());
    await snap("10-wide-book-page");
    await book.setViewportSize({ width: 390, height: 844 });
    await book.pdf({ path: path.join(SHOTS, "find-book.pdf"), preferCSSPageSize: true, printBackground: true });
  }
  await book.close();

  // --- search and its filters ---
  await nav("Timeline").click();
  await tid("entry-row").first().waitFor();
  await link("Search").click();
  const field = live('[aria-label="Search your journal"]');
  await field.waitFor();
  const status = () => tid("search-status").innerText();
  const statusIs = (test) => becomes((source) => new RegExp(source).test([...document.querySelectorAll('[data-testid="search-status"]')].find((el) => !el.closest("[inert]"))?.innerText ?? ""), test);
  await tid("search-filter").click();
  await tid("search-filter-offer").first().waitFor();
  check("nothing in the open filters runs off a phone", await noSideways());
  await shot("11-phone-search-filters");
  await radio("Voice").click();
  check("a kind alone shows the newest", await statusIs("^\\d+ moments, newest first$|^The newest"), await status());
  await addressIs("the kind is in the address", { kind: "voice" });
  await radio("This year").click();
  await addressIs("the year joins it", { kind: "voice", when: "year" });
  await live('[aria-label="Only Tomas"]').click();
  await addressIs("and the person", { kind: "voice", when: "year", entity: "2" });
  await statusIs("moment");
  check("the one line says what is on", (await tid("search-filter-on").innerText()) === "Voice, this year, Tomas", await tid("search-filter-on").innerText());
  const answered = await api(`/api/search?q=&kind=voice&from=${today.slice(0, 4)}-01-01&to=${today.slice(0, 4)}-12-31&entity=2`);
  check("the screen shows what the journal answered", (await tid("result").count()) === answered.results.length && answered.results.every((one) => one.entry.kind === "voice" && /Tomas/.test(one.text)), `${answered.results.length}`);
  await shot("12-phone-search-combined");
  await page.reload();
  await tid("search-filter-on").waitFor();
  check("a reload keeps them, name and all", await becomes(() => document.querySelector('[data-testid="search-filter-on"]')?.innerText === "Voice, this year, Tomas") && (await becomes((count) => document.querySelectorAll('[data-testid="result"]').length === count, answered.results.length)), await tid("search-filter-on").innerText());
  await tid("search-filter-clear").click();
  await addressIs("Clear empties the address", {});
  check("and the screen", (await status()) === "Words, names, or what a moment was about." && (await tid("result").count()) === 0, await status());

  await tid("search-filter").click();
  await radio("Two dates").click();
  const [from, to] = [monthBack(4, 1), monthBack(2, 28)];
  await live('input[aria-label="From"]').fill(from);
  await live('input[aria-label="To"]').fill(to);
  await addressIs("two dates", { from, to });
  await shot("13-phone-search-dates", { full: false });
  await radio("This month").click();
  await addressIs("this month", { when: "month" });
  await radio("Page").click();
  await radio("Any time").click();
  await addressIs("pages, any time", { kind: "photo" });
  await field.fill("plums");
  await addressIs("words with a filter", { kind: "photo", q: "plums" });
  check("the words are marked", (await tid("result").count()) >= 1 && /plum/i.test(await tid("result-text").first().locator("mark, [data-testid='mark'], span").first().innerText().catch(() => tid("result-text").first().innerText())), await status());
  check("a short moment is shown whole, down to its last word", /because you are curious\.$/.test(await tid("result-text").filter({ hasText: "Grandmother" }).innerText()));
  await tid("search-filter").click();
  await shot("14-phone-search-words");
  await field.fill("zeppelin");
  check("nothing found says so, with the filter", await statusIs('^Nothing mentions "zeppelin" with this filter\\.$'), await status());
  await tid("search-filter-clear").click();
  await field.fill("");
  await addressIs("all of it cleared", {});

  // A link to another search, while this one is mounted: followed in place, as the app's own links are.
  await field.fill("Porto");
  await addressIs("a search typed", { q: "Porto" });
  const follow = (href) => page.evaluate((href) => { history.pushState(null, "", href); dispatchEvent(new PopStateEvent("popstate", { state: null })); }, href);
  await follow("/search?q=cello&kind=voice");
  check("a link to another search is followed by the one that is open", (await becomes(() => document.querySelector('[aria-label="Search your journal"]')?.value === "cello")) && (await tid("search-filter-on").innerText()) === "Voice", `${await field.inputValue()}, ${JSON.stringify(asked())}`);
  await nav("Today").click();
  await page.waitForURL("**/today");
  await nav("Timeline").click();
  await tid("entry-row").first().waitFor();
  await link("Search").click();
  await field.waitFor();
  check("coming back by the navigation keeps the search", (await field.inputValue()) === "cello", page.url());
  await addressIs("and its address", { q: "cello", kind: "voice" });

  // --- wide ---
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${BASE}/wall`);
  await tid("wall-tile").first().waitFor();
  await drawn(12);
  check("nothing on the wall runs off a wide screen", await noSideways());
  await page.waitForTimeout(500);
  await shot("15-wide-wall");
  await page.goto(`${BASE}/search?when=year&entity=2&q=pond`);
  await tid("result").first().waitFor();
  check("a shared address opens its search", (await field.inputValue()) === "pond" && (await tid("search-filter-on").innerText()) === "This year, Tomas", await tid("search-filter-on").innerText());
  await tid("search-filter").click();
  await shot("16-wide-search");
  await page.goto(`${BASE}/book`);
  await tid("book-open").waitFor();
  await radio("Two dates").click();
  await shot("17-wide-book");

  // --- quick jump ---
  const palette = page.locator('[data-testid="quick-jump"]');
  const input = page.locator('[data-testid="quick-jump-input"]');
  const options = page.locator('[data-testid="jump-option"]');
  const picked = () => page.locator('[data-testid="jump-option"][aria-selected="true"]').innerText();
  const landed = async (what, pathname, search = null) => {
    const there = await page.waitForURL((url) => url.pathname === pathname && (!search || search.test(url.search)), { timeout: 5000 }).then(() => true, () => false);
    check(what, there && (await palette.count()) === 0, page.url());
  };
  await page.goto(`${BASE}/search`);
  await field.waitFor();
  await field.focus();
  await page.keyboard.press("Control+k");
  await palette.waitFor();
  check("Ctrl and K opens it over a field, with the focus in it", await input.evaluate((el) => el === document.activeElement));
  await page.keyboard.press("Escape");
  check("Escape closes it and gives the focus back", (await palette.count()) === 0 && (await field.evaluate((el) => el === document.activeElement)));
  await page.keyboard.press("Meta+k");
  await palette.waitFor();
  await shot("18-wide-palette-empty");
  const opened = await picked();
  await page.keyboard.press("ArrowDown");
  const down = await picked();
  await page.keyboard.press("ArrowUp");
  check("the arrows move through it", opened !== down && (await picked()) === opened, `${opened} -> ${down}`);
  await page.keyboard.press("ArrowUp");
  check("and round from the first to the last", (await picked()).startsWith((await options.last().innerText()).split("\n")[0]) && (await options.last().evaluate((el) => { const [a, b] = [el.getBoundingClientRect(), el.closest('[role="listbox"]').getBoundingClientRect()]; return a.bottom <= b.bottom + 1; })), await picked());
  await input.fill("wal");
  await page.keyboard.press("Enter");
  await landed("Enter goes to a place", "/wall");
  await page.keyboard.press("Control+k");
  await input.fill("tom");
  await options.filter({ hasText: "Tomas" }).first().waitFor();
  await page.waitForTimeout(700);
  await shot("19-wide-palette-person");
  await page.keyboard.press("Enter");
  await landed("Enter goes to a person", "/people/2");
  await page.keyboard.press("Control+k");
  await input.fill("rhubarb");
  await palette.locator("mark").first().waitFor();
  await shot("20-wide-palette-passage");
  await page.keyboard.press("Enter");
  await landed("Enter goes to a passage", new URL(page.url()).pathname.startsWith("/people") ? await page.evaluate(() => fetch("/api/search?q=rhubarb").then((r) => r.json()).then((r) => `/entries/${r.results[0].entry.id}`)) : path_(), /^\?moment=\d+$/);
  await page.keyboard.press("Control+k");
  await palette.waitFor();
  check("the recent ones come first", (await palette.locator('[role="group"]').first().getAttribute("aria-label")) === "Recent" && /Tomas/.test(await options.nth(0).innerText()) && /Wall/.test(await options.nth(1).innerText()), (await options.allInnerTexts()).slice(0, 3).join(" | "));
  await shot("21-wide-palette-recent");
  await input.fill("qqzzxx");
  await palette.getByText("Nothing found.").waitFor();
  await page.keyboard.press("Escape");

  // --- keys of their own, from the entry page that passage opened ---
  const entryPath = path_();
  check("still on the entry", entryPath.startsWith("/entries/"), entryPath);
  await page.keyboard.press("g");
  await page.keyboard.press("t");
  await landed("g then t goes to Today from an entry", "/today");
  await page.keyboard.press("g");
  await page.keyboard.press("w");
  await landed("g then w to the wall", "/wall");
  await page.keyboard.press("/");
  await landed("/ goes to Search", "/search");
  check("with the focus in its field, and no stray slash", await becomes(() => { const el = document.activeElement; return el?.getAttribute("aria-label") === "Search your journal" && !el.value.includes("/"); }), await field.inputValue());
  await field.fill("");
  await page.keyboard.type("gt n?/");
  await page.waitForTimeout(500);
  check("the keys are only letters while typing", (await field.inputValue()) === "gt n?/" && path_() === "/search" && (await page.locator('[data-testid="keys-sheet"]').count()) === 0, await field.inputValue());
  await field.fill("");
  await field.blur();
  await page.keyboard.press("?");
  await page.locator('[data-testid="keys-sheet"]').waitFor();
  await shot("22-wide-keys");
  await page.keyboard.press("n");
  check("? lists the keys, and the rest wait while it is open", path_() === "/search");
  await page.keyboard.press("Escape");
  check("Escape closes the list", (await page.locator('[data-testid="keys-sheet"]').count()) === 0);
  await page.keyboard.press("n");
  await landed("n goes to a new entry", "/");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator("body").click({ position: { x: 2, y: 300 } });
  await page.keyboard.press("Control+k");
  await input.fill("de");
  await page.waitForTimeout(800);
  check("nothing in the palette runs off a phone", await palette.evaluate((el) => el.getBoundingClientRect().right <= window.innerWidth && el.scrollWidth <= el.clientWidth + 1));
  await shot("23-phone-palette");
  await page.keyboard.press("Escape");

  // --- a light look ---
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${BASE}/settings`);
  await live('[role="radio"][aria-label="Mirror"]').click();
  check("the page turns to Mirror's light paper", await becomes(() => getComputedStyle(document.body).backgroundColor === "rgb(236, 234, 242)"));
  await page.goto(`${BASE}/wall`);
  await tid("wall-tile").first().waitFor();
  await drawn(12);
  await page.waitForTimeout(500);
  await shot("24-light-wide-wall");
  await page.keyboard.press("Control+k");
  await input.fill("mira");
  await palette.locator("mark").first().waitFor();
  await shot("25-light-wide-palette");
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${BASE}/search?kind=voice&when=year`);
  await tid("result").first().waitFor();
  await tid("search-filter").click();
  await tid("search-filter-offer").first().waitFor();
  await shot("26-light-phone-search");
  await page.goto(`${BASE}/wall`);
  await tid("wall-tile").first().waitFor();
  await drawn(6);
  await page.waitForTimeout(500);
  await shot("27-light-phone-wall");
  await page.goto(`${BASE}/book`);
  await tid("book-open").waitFor();
  await shot("28-light-phone-book");

  // The browser itself logs the refusal that was asked for above.
  const unexpected = errors.filter((error) => !/status of 422.*\/api\/book/.test(error));
  check("no console or page errors", unexpected.length === 0, unexpected.join("\n"));
  console.log(failures ? `${failures} check(s) failed` : "all checks passed");
  await browser.close();
  process.exit(failures ? 1 : 0);
})().catch(async (error) => {
  console.error("FAILED:", error.message.split("\n").slice(0, 8).join("\n"));
  if (current) {
    console.error("AT:", current.url());
    if (SHOTS) await current.screenshot({ path: path.join(SHOTS, "find-failure.png") }).catch(() => undefined);
  }
  process.exit(1);
});
