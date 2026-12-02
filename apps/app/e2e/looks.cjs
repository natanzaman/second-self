// Drives the "Look" choices in Settings in Chromium against the real built
// API with an empty journal: a fresh browser starts on Afterhours with only
// its faces loaded; picking a dark direction, a light direction and a journal
// skin each repaints the page in that look's paper with its display face
// loaded; the choice survives a reload. With SHOTS set, it photographs
// Capture, Today and Settings in each look.
//
//   E2E_DB=second_self_looks_e2e E2E_PORT=3320 apps/app/e2e/run.sh looks.cjs
//
// The account is created through the app, as in settings.cjs.
const { chromium } = require("playwright");
const crypto = require("node:crypto");
const path = require("node:path");
const { checkLookData } = require("./looks-data.cjs");

const BASE = process.env.BASE || "http://localhost:3310";
const SHOTS = process.env.SHOTS;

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
  console.log(ok ? "✓" : "✗", what, detail);
}

const rgb = (hex) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;

// What each look should put on the page: its paper, the browser bar's colour, and its display face.
const LOOKS = {
  afterhours: { name: "Afterhours", paper: "#141016", bar: "#141016", display: "InstrumentSerif_400Regular_Italic" },
  sunset: { name: "Sunset Club", paper: "#2B1810", bar: "#2B1810", display: "Fraunces_800ExtraBold" },
  mirror: { name: "Mirror", paper: "#ECEAF2", bar: "#ECEAF2", display: "Syne_800ExtraBold" },
  notebook: { name: "Black Notebook", paper: "#F4EEDD", bar: "#171717", display: "Newsreader_500Medium_Italic" },
  composition: { name: "Composition Book", paper: "#FDFDF8", bar: "#111111", display: "Caveat_700Bold" },
  fieldbook: { name: "Field Book", paper: "#F7F3E8", bar: "#B88A56", display: "ArchivoNarrow_700Bold" },
  frontpage: { name: "Front Page", paper: "#FFFFFF", bar: "#FFFFFF", display: "Anton_400Regular" },
  conservatory: { name: "Conservatory", paper: "#0E2A22", bar: "#0E2A22", display: "BodoniModa_500Medium_Italic" },
};
// What a skin's cover band and its text on the cover should be.
const COVER = { notebook: "#171717", onNotebookCover: "#F4EEDD" };

/** What the page shows now: its background, the browser bar colour, and the state of the faces it knows. */
async function pageLook(page) {
  return page.evaluate(() => ({
    background: getComputedStyle(document.body).backgroundColor,
    bars: [...document.querySelectorAll('meta[name="theme-color"]')].map((meta) => meta.content.toLowerCase()),
    faces: [...document.fonts].map((face) => ({ family: face.family.replace(/["']/g, ""), status: face.status })),
  }));
}

async function waitForPaper(page, hex) {
  for (const deadline = Date.now() + 8000; Date.now() < deadline; await page.waitForTimeout(100)) {
    if ((await pageLook(page)).background === rgb(hex)) return true;
  }
  return false;
}

(async () => {
  // --- the colours themselves, as data: contrast, and red and the marker meaning one thing each ---
  const colourFailures = await checkLookData();
  for (const failure of colourFailures) check(`colours: ${failure}`, false);
  check("every look's colours pass their contrast and meaning checks", colourFailures.length === 0);

  const browser = await chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "light", permissions: ["microphone"] });
  const page = await context.newPage();
  const errors = [];
  const watch = (target) => {
    target.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
    target.on("console", (message) => message.type() === "error" && !/Failed to load resource/.test(message.text()) && errors.push(`console: ${message.text()}`));
  };
  watch(page);
  const live = (selector) => page.locator(`${selector}:not([inert] *)`);
  const shot = async (name) => SHOTS && page.screenshot({ path: path.join(SHOTS, `${name}.png`) });

  // --- a fresh browser starts on Afterhours, before and after signing in ---
  await page.goto(BASE);
  await page.getByLabel("Email").waitFor();
  check("a fresh browser starts on Afterhours's paper", await waitForPaper(page, LOOKS.afterhours.paper), (await pageLook(page)).background);

  await page.getByLabel("Email").fill("owner@example.com");
  await page.getByLabel("Password").fill("a long passphrase for testing");
  if (process.env.SETUP_TOKEN) await page.getByLabel("Setup token").fill(process.env.SETUP_TOKEN);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByRole("heading", { name: "Add the second factor" }).waitFor();
  const secret = (await page.locator('[data-testid="otp-secret"]').textContent()).trim();
  await page.getByLabel("Code from the app").fill(totp(secret));
  await page.getByRole("button", { name: "Confirm the code" }).click();
  await page.getByRole("button", { name: "I've saved them" }).click();
  await page.getByRole("button", { name: "Start recording" }).waitFor();

  const start = await pageLook(page);
  const loaded = (look, faces) => faces.some((face) => face.family === LOOKS[look].display && face.status === "loaded");
  check("Afterhours's display face is loaded", loaded("afterhours", start.faces), JSON.stringify(start.faces.filter((face) => face.family.startsWith("Instrument"))));
  check("the browser bar is Afterhours's paper", start.bars.length > 0 && start.bars.every((bar) => bar === LOOKS.afterhours.paper.toLowerCase()), JSON.stringify(start.bars));
  const families = [...new Set(start.faces.map((face) => face.family.split("_")[0]))];
  check("only the starting look's families are loaded at start", families.every((family) => ["Geist", "InstrumentSerif", "Literata"].includes(family)), JSON.stringify(families));
  const dateFont = await live('[data-testid="capture-date"]').evaluate((element) => getComputedStyle(element).fontFamily);
  check("the big date on Capture is in the display face", dateFont.includes(LOOKS.afterhours.display), dateFont);
  if (SHOTS) {
    await shot("looks-afterhours-capture");
    await page.goto(`${BASE}/today`);
    await live('[data-testid="today-date"]').waitFor();
    await shot("looks-afterhours-today");
  }

  // --- Settings has a Look section with the twelve choices ---
  await page.goto(`${BASE}/settings`);
  await live('[role="heading"]').filter({ hasText: /^Look$/ }).waitFor();
  const radios = live('[role="radio"]');
  const names = await radios.evaluateAll((elements) => elements.map((element) => element.getAttribute("aria-label")));
  check("twelve looks to choose from", names.length >= 12, JSON.stringify(names));
  check("in two groups, looks and journal skins", (await live('[role="radiogroup"][aria-label="Looks"]').count()) === 1 && (await live('[role="radiogroup"][aria-label="Journal skins"]').count()) === 1);
  const choice = (look) => live(`[role="radio"][aria-label="${LOOKS[look].name}"]`);
  check("Afterhours is marked as the one in use", (await choice("afterhours").getAttribute("aria-checked")) === "true");
  const box = await choice("mirror").boundingBox();
  check("each choice is at least 44 points tall", !!box && box.height >= 44, JSON.stringify(box));
  if (SHOTS) await shot("looks-afterhours-settings");

  // --- pick a dark direction, a light direction and a skin ---
  for (const look of ["sunset", "mirror", "notebook"]) {
    await choice(look).click();
    check(`${look}: the page turns to its paper`, await waitForPaper(page, LOOKS[look].paper), (await pageLook(page)).background);
    const now = await pageLook(page);
    check(`${look}: its display face is loaded`, loaded(look, now.faces), JSON.stringify(now.faces.filter((face) => face.family === LOOKS[look].display)));
    check(`${look}: the browser bar matches`, now.bars.every((bar) => bar === LOOKS[look].bar.toLowerCase()), JSON.stringify(now.bars));
    check(`${look}: marked as the one in use, and only it`, (await choice(look).getAttribute("aria-checked")) === "true" && (await live('[role="radio"][aria-checked="true"]').count()) === 1);
    const title = await live('[role="heading"]').filter({ hasText: /^Settings$/ }).evaluate((element) => getComputedStyle(element).fontFamily);
    check(`${look}: the screen's title is in its display face`, title.includes(LOOKS[look].display), title);
    if (SHOTS) {
      await page.waitForTimeout(300);
      await shot(`looks-${look}-settings`);
      await page.goto(`${BASE}/`);
      await page.getByRole("button", { name: "Start recording" }).waitFor();
      await page.waitForTimeout(300);
      await shot(`looks-${look}-capture`);
      await page.goto(`${BASE}/today`);
      await live('[data-testid="today-date"]').waitFor();
      await page.waitForTimeout(300);
      await shot(`looks-${look}-today`);
      await page.goto(`${BASE}/settings`);
      await live('[role="heading"]').filter({ hasText: /^Look$/ }).waitFor();
    }
  }

  // --- the choice is kept on this device ---
  await page.reload();
  await live('[role="heading"]').filter({ hasText: /^Look$/ }).waitFor();
  check("after a reload the page is still Black Notebook's paper", await waitForPaper(page, LOOKS.notebook.paper), (await pageLook(page)).background);
  check("and Black Notebook is still the one in use", (await choice("notebook").getAttribute("aria-checked")) === "true");
  check("and its faces are loaded again", loaded("notebook", (await pageLook(page)).faces));

  // --- two picks in a row: the last one wins, even when the first one's faces arrive later ---
  await choice("conservatory").click();
  await choice("notebook").click();
  await page.waitForTimeout(2500);
  check("two quick picks: the last one is shown", (await pageLook(page)).background === rgb(LOOKS.notebook.paper), (await pageLook(page)).background);
  check("two quick picks: only the last one is marked", (await choice("notebook").getAttribute("aria-checked")) === "true" && (await live('[role="radio"][aria-checked="true"]').count()) === 1);

  // --- the choices work from the keyboard: Space and Enter both choose ---
  await choice("mirror").focus();
  await page.keyboard.press("Space");
  check("Space chooses the focused look", await waitForPaper(page, LOOKS.mirror.paper), (await pageLook(page)).background);
  await choice("notebook").focus();
  await page.keyboard.press("Enter");
  check("Enter chooses the focused look", await waitForPaper(page, LOOKS.notebook.paper), (await pageLook(page)).background);

  // --- on a phone a skin's cover is a band across the top ---
  const band = await live('[data-testid="cover"]').evaluate((element) => {
    const box = element.getBoundingClientRect();
    return { top: box.top, height: box.height, width: box.width, color: getComputedStyle(element).backgroundColor };
  }).catch(() => null);
  check("a skin's cover band runs across the top of a phone", !!band && band.top === 0 && band.height >= 10 && band.width >= 390 && band.color === rgb(COVER.notebook), JSON.stringify(band));

  // --- the write panel draws the skin's paper behind the text ---
  await page.goto(`${BASE}/?way=write`);
  await page.getByLabel("Your entry").waitFor();
  check("the write panel has ruled paper behind it", (await live("pattern").count()) > 0);
  await page.getByLabel("Your entry").fill("A first line\nand a second one\nand a third");
  if (SHOTS) await shot("looks-notebook-write");

  // --- an entry's moments lie on the skin's paper too, on a phone and on a wide screen ---
  await page.getByLabel("Your entry").fill(
    "Walked to the river before work and the light was thin and grey. Called Mara about the trip; we settled on the second week of March.\n\nIn the evening I finished the draft and sent it off, which felt like putting down something heavy.",
  );
  await page.getByRole("button", { name: "Save entry" }).click();
  await live('[data-testid="receipt"]').getByRole("link", { name: /^Open the/ }).click({ timeout: 20000 });
  await live('[data-testid="moment-text"]').first().waitFor({ timeout: 30000 });
  const entryUrl = page.url();
  check("the entry's moments have the ruled paper behind them", (await live('[data-testid="moment"] pattern, [data-testid="moment-target"] pattern').count()) > 0);
  if (SHOTS) await shot("looks-notebook-entry");
  for (const look of ["composition", "fieldbook"]) {
    await page.goto(`${BASE}/settings`);
    await choice(look).click();
    check(`${look}: the page turns to its paper`, await waitForPaper(page, LOOKS[look].paper), (await pageLook(page)).background);
    await page.goto(entryUrl);
    await live('[data-testid="moment-text"]').first().waitFor();
    await page.waitForTimeout(300);
    if (SHOTS) await shot(`looks-${look}-entry`);
    if (look !== "composition") continue;
    // An earlier version of the text is reading text too: the handwriting face keeps its larger size there.
    await page.getByRole("link", { name: "Edit the text" }).click();
    await page.getByLabel("Corrected text").fill("Walked to the river before work. The light was thin and grey.");
    await page.getByRole("button", { name: "Save correction" }).click();
    await page.getByRole("button", { name: "Earlier versions of this text" }).click();
    const versionSize = await live('[data-testid="version"]').first().locator('[dir="auto"]').last().evaluate((element) => getComputedStyle(element).fontSize);
    const momentSize = await live('[data-testid="moment-text"]').first().evaluate((element) => getComputedStyle(element).fontSize);
    check("an earlier version keeps the look's reading scale (Caveat at 1.3)", versionSize === "21px", `${versionSize} (moments ${momentSize})`);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForTimeout(400);
  const coverShown = await page.evaluate(() => [...document.querySelectorAll("div")].some((element) => getComputedStyle(element).backgroundColor === "rgb(184, 138, 86)"));
  check("on a wide screen the skin's cover lies around the page", coverShown);
  if (SHOTS) await shot("looks-fieldbook-entry-wide");
  for (const [place, mark] of [
    ["/today", '[data-testid="today-date"]'],
    ["/", '[data-testid="capture-date"]'],
  ]) {
    await page.goto(`${BASE}${place}`);
    await live(mark).waitFor();
    await page.waitForTimeout(300);
    const overflow = await page.evaluate(() =>
      [...document.querySelectorAll("div")]
        .filter((element) => !element.closest("[inert]") && /auto|scroll/.test(getComputedStyle(element).overflowY) && element.clientHeight > 0)
        .map((element) => element.scrollHeight - element.clientHeight)
        .filter((extra) => extra > 1),
    );
    check(`on a wide screen a short page (${place}) on a skin's cover does not scroll`, overflow.length === 0, JSON.stringify(overflow));
    if (SHOTS) await shot(`looks-fieldbook-${place === "/" ? "capture" : "today"}-wide`);
  }

  // The keyboard's focus ring on the rail, which lies on a dark cover, must show on it.
  await page.goto(`${BASE}/settings`);
  await choice("notebook").click();
  await waitForPaper(page, LOOKS.notebook.paper);
  await page.mouse.click(5, 880);
  let ring = null;
  for (let i = 0; i < 40 && !ring; i += 1) {
    await page.keyboard.press("Tab");
    ring = await page.evaluate(() => {
      const element = document.activeElement;
      if (!element || element.getBoundingClientRect().right > 208 || element.getAttribute("role") !== "link") return null;
      return { name: element.textContent, outline: getComputedStyle(element).outlineColor, style: getComputedStyle(element).outlineStyle };
    });
  }
  check("on the cover the focus ring is drawn in the cover's own text colour", !!ring && ring.style !== "none" && ring.outline === rgb(COVER.onNotebookCover), JSON.stringify(ring));
  await page.setViewportSize({ width: 390, height: 844 });

  // --- the key and the timer while recording: Pocket's raised key and mono timer, Afterhours's glow ---
  for (const [name, timerFace] of [
    ["Pocket", "DMMono_400Regular"],
    ["Afterhours", LOOKS.afterhours.display],
  ]) {
    await page.goto(`${BASE}/settings`);
    await live(`[role="radio"][aria-label="${name}"]`).click();
    await page.waitForTimeout(1200);
    await page.goto(BASE);
    await page.getByRole("button", { name: "Start recording" }).click();
    await live('[role="timer"]').waitFor();
    await page.waitForTimeout(1500);
    const face = await live('[role="timer"]').evaluate((element) => getComputedStyle(element).fontFamily);
    check(`${name}: the recording timer is in its face`, face.includes(timerFace), face);
    if (SHOTS) await shot(`looks-${name.toLowerCase()}-recording`);
    await page.getByRole("link", { name: "Discard" }).click();
    await page.getByRole("button", { name: "Start recording" }).waitFor();
    if (SHOTS && name === "Pocket") await shot("looks-pocket-capture");
  }

  // --- switching between a plain and a ruled look keeps what is on screen (the text box is not rebuilt) ---
  await page.goto(`${BASE}/?way=write`);
  await page.getByLabel("Your entry").waitFor();
  await page.getByLabel("Your entry").fill("Kept while the look changes");
  await page.getByLabel("Your entry").evaluate((element) => (element.dataset.kept = "yes"));
  await page.getByRole("link", { name: "Settings" }).click();
  await choice("notebook").click();
  await waitForPaper(page, LOOKS.notebook.paper);
  await page.getByRole("link", { name: "Back to capture" }).click();
  await page.getByLabel("Your entry").waitFor();
  check("the write box is the same one after switching to a ruled look", (await page.getByLabel("Your entry").evaluate((element) => element.dataset.kept)) === "yes");

  // --- the rules move with the text when the write box scrolls ---
  const errorsBefore = errors.length;
  await page.getByLabel("Your entry").fill(Array.from({ length: 40 }, (_, i) => `Line ${i + 1} of a long entry`).join("\n"));
  const lineup = async () =>
    page.getByLabel("Your entry").evaluate((element) => {
      const lineHeight = parseFloat(getComputedStyle(element).lineHeight);
      const pattern = element.parentElement.querySelector("pattern");
      return { scrollTop: element.scrollTop, lineHeight, y: pattern ? parseFloat(pattern.getAttribute("y")) : null };
    });
  await page.getByLabel("Your entry").evaluate((element) => {
    element.scrollTop = 137;
    element.dispatchEvent(new Event("scroll"));
  });
  await page.waitForTimeout(400);
  const after = await lineup();
  const expected = (((4 - after.scrollTop) % after.lineHeight) + after.lineHeight) % after.lineHeight;
  check("scrolling the write box raises no error", errors.length === errorsBefore, errors.slice(errorsBefore).join(" | "));
  check("the rules stay under the lines after scrolling", after.scrollTop > 0 && after.y !== null && Math.abs(after.y - expected) < 0.5, JSON.stringify({ ...after, expected }));
  if (SHOTS) await shot("looks-notebook-write-scrolled");
  await page.getByLabel("Your entry").fill("");

  // --- the sign-in screen under a skin: its paper, no cover band (nothing of the cover is drawn there) ---
  const signOut = async () => {
    await page.goto(`${BASE}/settings`);
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.getByLabel("Email").waitFor();
  };
  await signOut();
  check("the sign-in screen is on the skin's paper", await waitForPaper(page, LOOKS.notebook.paper), (await pageLook(page)).background);
  check("and draws no cover band", (await page.locator('[data-testid="cover"]').count()) === 0);
  if (SHOTS) await shot("looks-notebook-signin");

  // --- a focused field shows it in every look, even Front Page with its hard rules ---
  const step = Math.floor(Date.now() / 30000);
  while (Math.floor(Date.now() / 30000) === step) await page.waitForTimeout(500); // a fresh code, not the one used to set up
  await page.getByLabel("Email").fill("owner@example.com");
  await page.getByLabel("Password").fill("a long passphrase for testing");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("Code from your authenticator app").fill(totp(secret));
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("button", { name: "Start recording" }).waitFor();
  await page.goto(`${BASE}/settings`);
  await choice("frontpage").click();
  await waitForPaper(page, LOOKS.frontpage.paper);
  await signOut();
  const border = () => page.getByLabel("Password").evaluate((element) => `${getComputedStyle(element).borderTopColor} ${getComputedStyle(element).borderTopWidth}`);
  await page.getByLabel("Email").focus();
  const unfocused = await border();
  await page.getByLabel("Password").focus();
  const focused = await border();
  check("Front Page: a focused field's border differs from an unfocused one", unfocused !== focused, `${unfocused} -> ${focused}`);
  if (SHOTS) await shot("looks-frontpage-signin-focus");

  // --- another browser still starts on the default ---
  const other = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const fresh = await other.newPage();
  watch(fresh);
  await fresh.goto(BASE);
  await fresh.getByRole("heading").first().waitFor();
  check("a second, fresh browser starts on Afterhours", await waitForPaper(fresh, LOOKS.afterhours.paper), (await pageLook(fresh)).background);
  await other.close();

  check("no errors in the page", errors.length === 0, errors.join(" | "));
  await browser.close();
  console.log(failures === 0 ? "\nall checks passed" : `\n${failures} check(s) failed`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
