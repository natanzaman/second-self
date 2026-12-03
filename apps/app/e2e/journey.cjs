// Drives the web build of the app through the everyday journey in Chromium,
// with a fake microphone and camera: first run, write, talk, photograph a page,
// timeline, corrections, adding to a session, search, offline capture, export,
// sign out and back in. Expects an empty journal (no owner yet).
//
//   MEDIA=<dir with walk.wav and page.jpg> SHOTS=<dir> BASE=http://localhost:3300 node apps/app/e2e/journey.cjs
//
// It calls the configured AI providers, so it needs real keys on the API.
const { chromium } = require("playwright");
const crypto = require("node:crypto");
const path = require("node:path");

const BASE = process.env.BASE || "http://localhost:3300";
const MEDIA = process.env.MEDIA;
const SHOTS = process.env.SHOTS;
const EMAIL = "owner@example.com";
const PASSWORD = "a long passphrase for testing";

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
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
const id = (name) => `[data-testid="${name}"]`;
let failing = null;
let failingErrors = null;

async function until(check, timeout, what) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check().catch(() => false)) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

(async () => {
  const browser = await chromium.launch({
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-audio-capture=${MEDIA}/walk.wav%noloop`],
  });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: Number(process.env.SCALE || 1),
    permissions: ["microphone", "camera"],
    colorScheme: process.env.SCHEME || "light",
  });
  const page = await context.newPage();
  failing = page;
  const errors = [];
  failingErrors = errors;
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && errors.push(`console: ${m.text()}`));

  await page.goto(BASE);
  // --- first run ---
  await page.getByRole("heading", { name: "Second Self" }).waitFor();
  await shot(page, "01-setup");
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  if (process.env.SETUP_TOKEN) await page.getByLabel("Setup token").fill(process.env.SETUP_TOKEN);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByRole("heading", { name: "Add the second factor" }).waitFor();
  const secret = (await page.locator(id("otp-secret")).textContent()).trim();
  log("QR code drawn:", (await page.locator(".qr svg path").count()) > 0);
  await shot(page, "02-second-factor");
  await page.getByLabel("Code from the app").fill("000000");
  await page.getByRole("button", { name: "Confirm the code" }).click();
  await page.getByRole("alert").waitFor();
  log("wrong code refused:", await page.getByRole("alert").textContent());
  await page.getByLabel("Code from the app").fill(totp(secret));
  await page.getByRole("button", { name: "Confirm the code" }).click();
  await page.getByRole("heading", { name: "Keep these somewhere safe" }).waitFor();
  log("recovery codes shown:", await page.getByText(/^[a-z0-9]{5}-[a-z0-9]{5}$/).count());
  await shot(page, "03-recovery-codes");
  await page.getByRole("button", { name: "I've saved them" }).click();

  // --- capture: the home screen ---
  await page.getByRole("button", { name: "Start recording" }).waitFor();
  await shot(page, "04-capture");

  // write
  await page.getByRole("tab", { name: "Write" }).click();
  await page
    .getByLabel("Your entry")
    .fill(
      "Coffee with Aviv near the old port. He thinks I should take the Lisbon job and I am not sure. I want to sleep on it.\n\nSeparately, I need to book the dentist before the end of the month. I keep putting it off.",
    );
  await shot(page, "05-write");
  await page.getByRole("button", { name: "Save entry" }).click();
  await page.locator(id("receipt"), { hasText: "Saved" }).first().waitFor();
  log("typed entry saved; the box is blank again:", (await page.getByLabel("Your entry").inputValue()) === "");

  // talk: tap to start, tap to stop
  await page.getByRole("tab", { name: "Talk" }).click();
  await page.getByRole("button", { name: "Start recording" }).click();
  await page.getByRole("timer").waitFor();
  await page.waitForTimeout(6000);
  await shot(page, "06-recording");
  await page.waitForTimeout(12500);
  log("timer before stop:", await page.getByRole("timer").textContent());
  await page.getByRole("button", { name: "Stop and save" }).click();
  await page.locator(id("receipt"), { hasText: "Voice" }).filter({ hasText: "Saved" }).waitFor({ timeout: 30000 });
  log("voice entry saved");

  // page: photograph (file chooser) with a past date
  await page.getByRole("tab", { name: "Page" }).click();
  await page.locator('input[type="date"]').fill("2026-11-24");
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: "Photograph a page" }).click()]);
  await chooser.setFiles(`${MEDIA}/page.jpg`);
  await page.getByRole("button", { name: "Save page" }).waitFor();
  await page.waitForTimeout(400);
  log("page thumbnail loaded:", await page.getByRole("img", { name: /^Page:/ }).count());
  await shot(page, "07-page");
  await page.getByRole("button", { name: "Save page" }).click();
  await page.locator(id("receipt"), { hasText: "filed under" }).waitFor({ timeout: 30000 });
  log("page entry saved:", (await page.locator(id("receipt"), { hasText: "filed under" }).innerText()).replace(/\n/g, " | "));
  await shot(page, "08-receipts");

  // --- timeline ---
  await page.getByRole("link", { name: "Timeline" }).click();
  await page.getByRole("heading", { name: "Timeline" }).waitFor();
  await shot(page, "09-timeline-working");
  await until(async () => (await page.locator(id("working")).count()) === 0 && (await page.locator(id("entry-row")).count()) === 3, 90000, "three entries to be read");
  await shot(page, "10-timeline");
  log("timeline rows:", await page.locator(id("entry-row")).count(), "| days:", await page.locator(id("day")).count());
  for (const row of await page.locator(id("entry-row")).all())
    log("  row:", (await row.locator(id("entry-meta")).innerText()).replace(/\n/g, " | "), "→", (await row.locator(id("entry-preview")).textContent()).slice(0, 70));

  // --- voice entry ---
  await page.locator(id("entry-row"), { hasText: "Voice" }).click();
  await page.locator(id("moment")).first().waitFor();
  const audio = page.locator("audio");
  await audio.waitFor();
  const playable = await audio.evaluate(
    (el) =>
      new Promise((resolve) => {
        if (el.readyState >= 1) return resolve(el.duration);
        el.addEventListener("loadedmetadata", () => resolve(el.duration));
        el.addEventListener("error", () => resolve("error " + el.error?.message));
      }),
  );
  log("voice moments:", await page.locator(id("moment")).count(), "| audio metadata:", playable);
  for (const m of await page.locator(id("moment")).all())
    log("  ", (await m.locator(id("moment-time")).textContent()).trim(), "|", (await m.locator(id("moment-label")).count()) ? await m.locator(id("moment-label")).textContent() : "(no label)", "|", (await m.locator(id("moment-text")).textContent()).slice(0, 60));
  await page.locator(id("moment-time")).last().click();
  await page.waitForTimeout(500);
  log("seek to last moment →", await audio.evaluate((el) => el.currentTime.toFixed(1)), "s");
  await audio.evaluate((el) => el.pause());
  await shot(page, "11-entry-voice");

  // correct the transcript
  await page.getByRole("link", { name: "Correct the text" }).click();
  const box = page.getByLabel("Corrected text");
  const original = await box.inputValue();
  await box.fill(original.replace("Lisbon", "Lisboa"));
  await page.getByRole("button", { name: "Save correction" }).click();
  await page.locator(id("moment-text"), { hasText: "Lisboa" }).waitFor({ timeout: 60000 });
  await page.getByRole("button", { name: "Earlier versions of this text" }).click();
  await page.locator(id("version")).first().waitFor();
  log("correction applied; earlier version kept:", (await page.locator(id("version")).first().innerText()).split("\n")[0]);
  log("timestamps survive correction:", await page.locator(id("moment-time")).allTextContents());

  // add a note to the session
  await page.getByRole("button", { name: "Write a note" }).click();
  await page.getByLabel("Note", { exact: true }).fill("Context: the move is about the Lisbon job offer.");
  await page.getByRole("button", { name: "Add note" }).click();
  await page.locator(id("entry-input"), { hasText: "Added written" }).locator(id("moment-text")).waitFor({ timeout: 60000 });
  log("note added to the session");

  // what the AI did
  await page.getByRole("button", { name: "What the AI did with this entry" }).click();
  await page.locator(id("run")).first().waitFor();
  log("pipeline runs shown:", await page.locator(id("run")).count(), "|", (await page.locator(id("run-detail")).first().textContent()).trim());
  await page.locator(id("run")).last().scrollIntoViewIfNeeded();
  await shot(page, "12-entry-runs");

  // --- page entry (photo) ---
  await page.goto(`${BASE}/timeline`);
  await page.locator(id("entry-row"), { hasText: "Page" }).click();
  const image = page.getByRole("img", { name: "The photographed page" });
  await image.waitFor();
  // The image takes the page's own proportions once it has loaded (the test page is 1400 x 900).
  await until(async () => { const box = await image.boundingBox(); return box.width / box.height > 1.4; }, 15000, "the page image to load");
  const pageBox = await image.boundingBox();
  log("photo entry: date", await page.locator(id("entry-date")).textContent(), "| image shown at", `${Math.round(pageBox.width)}x${Math.round(pageBox.height)}`, "|", (await page.locator(id("moment-text")).first().textContent()).slice(0, 60).replace(/\n/g, " / "));
  await shot(page, "13-entry-page");

  // --- search ---
  // On a phone, Search is reached from the top of Timeline.
  await page.getByRole("navigation").getByRole("link", { name: "Timeline" }).click();
  await page.locator('[role="link"]:not([inert] *)').filter({ hasText: /^Search$/ }).click();
  await page.getByLabel("Search your journal").fill("sister");
  await page.locator(id("result")).first().waitFor();
  log("search 'sister':", await page.locator(id("result")).count(), "result(s) | status:", await page.locator(id("search-status")).textContent());
  await shot(page, "14-search");
  await page.getByLabel("Search your journal").fill("teeth appointment");
  await until(async () => /moment|Nothing/.test(await page.locator(id("search-status")).textContent()) && (await page.locator(id("result-text"), { hasText: "sister" }).count()) === 0, 15000, "the second search").catch(() => {});
  await page.waitForTimeout(1000);
  log("search by meaning 'teeth appointment':", (await page.locator(id("result-text")).allTextContents()).map((x) => x.slice(0, 50)));
  await page.locator(id("result")).first().click();
  await page.locator(id("moment-target")).waitFor();
  log("result opens the entry at the moment:", page.url().replace(BASE, ""));

  // --- offline capture ---
  await page.getByRole("link", { name: /^Capture/ }).click();
  await context.setOffline(true);
  await page.getByRole("tab", { name: "Write" }).click();
  await page.getByLabel("Your entry").fill("Written with no connection at all.");
  await page.getByRole("button", { name: "Save entry" }).click();
  await page.getByText("On this device", { exact: true }).waitFor();
  await shot(page, "15-offline");
  log("offline:", (await page.locator(id("receipt")).first().innerText()).replace(/\n/g, " | "));
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await until(async () => (await page.evaluate(() => fetch("/api/entries").then((r) => r.json()).then((d) => d.entries.some((e) => e.preview === "Written with no connection at all.")))) === true, 20000, "the offline entry to be sent");
  log("back online: sent from the outbox | nothing left waiting:", (await page.getByText("On this device", { exact: true }).count()) === 0);

  // --- settings + export ---
  await page.getByRole("link", { name: "Settings" }).click();
  await page.getByText("Models in use").waitFor();
  await shot(page, "16-settings");
  log("settings facts:", (await page.locator(id("fact")).allInnerTexts()).slice(0, 4).map((t) => t.replace(/\n/g, " ")).join("; "));
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Export everything" }).click()]);
  const zip = path.join(SHOTS, await download.suggestedFilename());
  await download.saveAs(zip);
  log("export downloaded:", path.basename(zip));

  // --- sign out, sign in with password + code ---
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("Code from your authenticator app").waitFor();
  await shot(page, "17-sign-in-code");
  await page.getByLabel("Code from your authenticator app").fill(totp(secret, Date.now() + 30000));
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("button", { name: "Start recording" }).waitFor();
  log("signed back in with password + code");

  // wide layout
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${BASE}/timeline`);
  await page.locator(id("entry-row")).first().waitFor();
  await shot(page, "18-wide-timeline");
  await page.goto(BASE);
  await page.getByRole("button", { name: "Start recording" }).waitFor();
  await shot(page, "19-wide-capture");

  console.log(errors.length ? "ERRORS:\n" + errors.join("\n") : "no console errors");
  await browser.close();
})().catch(async (e) => {
  console.error("FAILED:", e.message.split("\n").slice(0, 8).join("\n"));
  if (failing) {
    await failing.screenshot({ path: path.join(SHOTS, "failure.png") }).catch(() => {});
    console.error("ON SCREEN:", (await failing.locator("body").innerText().catch(() => "")).replace(/\n+/g, " | ").slice(0, 600));
    if (failingErrors?.length) console.error("ERRORS:\n" + failingErrors.join("\n"));
  }
  process.exit(1);
});
