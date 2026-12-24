// Imports made-up exports from Day One and Apple Journal in Chromium, against the
// real built API: choosing the zip, what was found, saving, the entries with
// their photo, the same zip again, undo and back, and what reading would cost.
// No model is called: the key is a stand-in and Read is never pressed.
//
//   E2E_DB=second_self_import_e2e E2E_PORT=3345 SCALE=2 SECOND_SELF_ANTHROPIC_API_KEY=not-a-real-key \
//   AI_VISION=none AI_SPEECH_TO_TEXT=none AI_EMBEDDING=none apps/app/e2e/run.sh import.cjs
const { chromium } = require("playwright");
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const BASE = process.env.BASE || "http://localhost:3345";
const { SHOTS, MEDIA } = process.env;
const SCALE = Number(process.env.SCALE || 1);
if (!process.env.SEED_DB) {
  console.error("Run it through apps/app/e2e/run.sh: it needs the real API.");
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

let failures = 0;
function check(what, ok, detail = "") {
  if (!ok) failures += 1;
  console.log(ok ? "✓" : "✗", what, ok ? "" : detail);
}

(async () => {
  const zips = fs.mkdtempSync(path.join(os.tmpdir(), "import-e2e-"));
  execFileSync("npx", ["tsx", path.join(__dirname, "import-zips.ts"), zips, MEDIA], { stdio: "inherit" });

  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: SCALE, colorScheme: "light", locale: "en-GB", timezoneId: "Europe/Lisbon" });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => message.type() === "error" && errors.push(`console: ${message.text()} (${message.location().url})`));
  page.on("dialog", (dialog) => dialog.accept());
  const live = (selector) => page.locator(`${selector}:not([inert] *)`);
  const tid = (id) => live(`[data-testid="${id}"]`);
  const text = async (id) => (await tid(id).first().innerText()).trim();
  const api = (url) => page.evaluate((url) => fetch(url).then((response) => response.json()), url);
  const noSideways = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

  /** The whole screen: the app scrolls inside itself, so the window is made as tall as the content first. */
  async function shot(name) {
    if (!SHOTS) return;
    await page.waitForTimeout(400);
    const size = page.viewportSize();
    const height = await page.evaluate(() =>
      [...document.querySelectorAll("*")].filter((el) => !el.closest("[inert]") && el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)).reduce((most, el) => Math.max(most, window.innerHeight + el.scrollHeight - el.clientHeight), window.innerHeight),
    );
    await page.setViewportSize({ width: size.width, height: Math.min(height, 3000) });
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(SHOTS, `import-${name}.png`) });
    await page.setViewportSize(size);
  }
  async function choose(file) {
    const chooser = page.waitForEvent("filechooser");
    await tid("import-choose").click();
    await (await chooser).setFiles(path.join(zips, file));
    await tid("import-found-count").waitFor();
  }

  try {
    await page.goto(BASE);
    await page.getByLabel("Email").fill("owner@example.com");
    await page.getByLabel("Password").fill("a long passphrase for testing");
    await page.getByLabel("Setup token").fill(process.env.SETUP_TOKEN);
    await page.getByRole("button", { name: "Create account" }).click();
    await page.getByRole("heading", { name: "Add the second factor" }).waitFor();
    await page.getByLabel("Code from the app").fill(totp((await page.locator('[data-testid="otp-secret"]').textContent()).trim()));
    await page.getByRole("button", { name: "Confirm the code" }).click();
    await page.getByRole("button", { name: "I've saved them" }).click();
    await page.getByRole("button", { name: "Start recording" }).waitFor();

    // --- Day One ---
    await page.goto(`${BASE}/settings`);
    await live('[role="button"]').filter({ hasText: /^Import an old journal$/ }).click();
    await tid("import-choose").waitFor();
    await shot("1-start");
    await choose("day-one.zip");
    check("the Day One zip shows its 42 entries", /^42 entries/.test(await text("import-found-count")), await text("import-found-count"));
    check("and its photo and recording", /photo/.test(await text("import-found-files")) && /recording/.test(await text("import-found-files")), await text("import-found-files"));
    check("nothing is saved by looking", (await api("/api/entries")).entries.length === 0);
    await shot("2-found");
    await tid("import-save").click();
    await tid("import-saved-count").waitFor();
    check("all are saved", /42/.test(await text("import-saved-count")), await text("import-saved-count"));
    await tid("import-estimate").waitFor();
    check("reading offers a price and a limit before anything is spent", /\$/.test(await text("import-estimate")) && (await tid("import-limit").count()) === 1, await text("import-estimate"));
    check("nothing runs off the side", await noSideways());
    await shot("3-saved");
    const spent = execFileSync("psql", ["-At", "-d", process.env.SEED_DB, "-c", "SELECT count(*) FROM pipeline_runs WHERE cost_usd > 0 OR model IS NOT NULL"]).toString().trim();
    check("saving called no model", spent === "0", spent);
    const zipLeft = execFileSync("psql", ["-At", "-d", process.env.SEED_DB, "-c", "SELECT count(*) FROM suggestions"]).toString().trim();
    check("and suggested nothing", zipLeft === "0", zipLeft);

    const found = execFileSync("psql", ["-At", "-d", process.env.SEED_DB, "-c", "SELECT id, occurred_on FROM entries WHERE occurred_on = '2018-07-14' ORDER BY id LIMIT 1"]).toString().trim().split("|");
    check("the entry keeps its own day", found[1] === "2018-07-14", found.join());
    await page.goto(`${BASE}/entries/${found[0]}`);
    await page.getByText("The water was cold", { exact: false }).first().waitFor();
    await page.waitForFunction(() => [...document.images].some((image) => image.naturalWidth > 100)).catch(() => undefined);
    check("its photo shows", await page.evaluate(() => [...document.images].some((image) => image.naturalWidth > 100)));
    await shot("4-entry");
    await live('[role="link"]').filter({ hasText: /^Open the import$/ }).click();
    await tid("import-saved-count").waitFor();
    await tid("import-estimate").waitFor();
    check("its link opens the import it came with", /42/.test(await text("import-saved-count")) && /\$/.test(await text("import-estimate")), await text("import-saved-count"));

    // --- Apple Journal, then the same zip again ---
    await page.goto(`${BASE}/import`);
    await choose("apple.zip");
    check("the Apple zip shows its two dated entries", /^2 entries/.test(await text("import-found-count")), await text("import-found-count"));
    check("and says one was left out", /1 thing left out/.test(await text("import-left-out")), await text("import-left-out"));
    await shot("5-apple-found");
    await tid("import-save").click();
    await tid("import-saved-count").waitFor();
    await tid("import-another").click();
    await choose("apple.zip");
    check("the same zip again has nothing new", /No new entries/.test(await text("import-found-count")) && /already in your journal/.test(await text("import-already-here")));

    // --- undo and back ---
    await page.goto(`${BASE}/import`);
    await tid("import-past").filter({ hasText: "Day One" }).first().click();
    await tid("import-undo").click();
    await tid("import-undone").waitFor();
    check("undo archives them", (await api("/api/entries")).entries.length === 2, `${(await api("/api/entries")).entries.length}`);
    await shot("6-undone");
    await tid("import-redo").click();
    await tid("import-saved-count").waitFor();
    check("and they come back", (await api("/api/entries")).entries.length > 2);

    // --- wide and dark ---
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.emulateMedia({ colorScheme: "dark" });
    await tid("import-estimate").waitFor();
    check("nothing runs off the side when wide", await noSideways());
    await shot("7-wide-dark");
  } catch (error) {
    failures += 1;
    console.log("✗ stopped:", error.message);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "import-stopped.png") });
  }
  check("no errors in the browser", errors.length === 0, errors.slice(0, 5).join("\n"));
  await browser.close();
  fs.rmSync(zips, { recursive: true, force: true });
  process.exit(failures ? 1 : 0);
})();
