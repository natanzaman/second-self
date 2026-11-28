const { chromium } = require("playwright");
const crypto = require("node:crypto");
const path = require("node:path");

const BASE = process.env.BASE || "http://localhost:5173";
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

(async () => {
  const browser = await chromium.launch({
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-audio-capture=${MEDIA}/walk.wav%noloop`],
  });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: Number(process.env.SCALE || 1), permissions: ["microphone", "camera"], colorScheme: process.env.SCHEME || "light" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && errors.push(`console: ${m.text()}`));

  await page.goto(BASE);
  // --- first run ---
  await page.getByRole("heading", { name: "Second Self" }).waitFor();
  await shot(page, "01-setup");
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByRole("heading", { name: "Add the second factor" }).waitFor();
  const secret = (await page.locator("strong").first().textContent()).trim();
  await shot(page, "02-second-factor");
  await page.getByLabel("Code from the app").fill("000000");
  await page.getByRole("button", { name: "Confirm the code" }).click();
  await page.getByRole("alert").waitFor();
  log("wrong code refused:", await page.getByRole("alert").textContent());
  await page.getByLabel("Code from the app").fill(totp(secret));
  await page.getByRole("button", { name: "Confirm the code" }).click();
  await page.getByRole("heading", { name: "Keep these somewhere safe" }).waitFor();
  log("recovery codes shown:", await page.locator(".codes li").count());
  await shot(page, "03-recovery-codes");
  await page.getByRole("button", { name: "I've saved them" }).click();

  // --- capture: the home screen ---
  await page.getByRole("button", { name: "Start recording" }).waitFor();
  await shot(page, "04-capture");

  // write
  await page.getByRole("button", { name: "Write", exact: true }).click();
  await page.getByLabel("Your entry").fill("Coffee with Aviv near the old port. He thinks I should take the Lisbon job and I am not sure. I want to sleep on it.\n\nSeparately, I need to book the dentist before the end of the month. I keep putting it off.");
  await shot(page, "05-write");
  await page.getByRole("button", { name: "Save entry" }).click();
  await page.getByText("Saved", { exact: true }).first().waitFor();
  log("typed entry saved");

  // talk: tap to start, tap to stop
  await page.getByRole("button", { name: "Talk", exact: true }).click();
  const key = page.locator("button.key");
  await key.click();
  await page.getByRole("timer").waitFor();
  await page.waitForTimeout(6000);
  await shot(page, "06-recording");
  await page.waitForTimeout(12500);
  log("timer before stop:", await page.getByRole("timer").textContent());
  await key.click();
  await page.locator(".receipt", { hasText: "Voice" }).filter({ hasText: "Saved" }).waitFor({ timeout: 30000 });
  log("voice entry saved");

  // page: photograph (file chooser) with a past date
  await page.getByRole("button", { name: "Page", exact: true }).click();
  await page.locator('input[type="date"]').fill("2026-11-24");
  await page.locator('input[type="file"][capture]').setInputFiles(`${MEDIA}/page.jpg`);
  await page.getByRole("button", { name: "Save page" }).waitFor();
  await shot(page, "07-page");
  await page.getByRole("button", { name: "Save page" }).click();
  await page.locator(".receipt", { hasText: "filed under" }).waitFor({ timeout: 30000 });
  log("page entry saved:", await page.locator(".receipt", { hasText: "filed under" }).textContent());
  await shot(page, "08-receipts");

  // --- timeline ---
  await page.getByRole("link", { name: "Timeline" }).click();
  await page.getByRole("heading", { name: "Timeline" }).waitFor();
  await shot(page, "09-timeline-working");
  await page.waitForFunction(() => document.querySelectorAll(".status-working").length === 0 && document.querySelectorAll(".entry-row").length === 3, null, { timeout: 90000 });
  await shot(page, "10-timeline");
  log("timeline rows:", await page.locator(".entry-row").count(), "| days:", await page.locator(".day").count());
  for (const row of await page.locator(".entry-row").all()) log("  row:", (await row.locator(".entry-meta").textContent()).trim(), "→", (await row.locator(".entry-preview").textContent()).slice(0, 70));

  // --- voice entry ---
  await page.locator(".entry-row", { hasText: "Voice" }).click();
  await page.locator(".moment").first().waitFor();
  const audio = page.locator("audio");
  await audio.waitFor();
  const playable = await audio.evaluate((el) => new Promise((resolve) => { if (el.readyState >= 1) return resolve(el.duration); el.addEventListener("loadedmetadata", () => resolve(el.duration)); el.addEventListener("error", () => resolve("error " + el.error?.message)); }));
  log("voice moments:", await page.locator(".moment").count(), "| audio metadata:", playable);
  for (const m of await page.locator(".moment").all()) log("  ", (await m.locator(".moment-time").textContent()).trim(), "|", ((await m.locator(".moment-label").count()) ? await m.locator(".moment-label").textContent() : "(no label)"), "|", (await m.locator(".moment-text").textContent()).slice(0, 60));
  await page.locator("button.moment-time").last().click();
  await page.waitForTimeout(500);
  log("seek to last moment →", await audio.evaluate((el) => el.currentTime.toFixed(1)), "s");
  await audio.evaluate((el) => el.pause());
  await shot(page, "11-entry-voice");

  // correct the transcript
  await page.getByRole("button", { name: "Correct the text" }).click();
  const box = page.getByLabel("Corrected text");
  const original = await box.inputValue();
  await box.fill(original.replace("Lisbon", "Lisboa"));
  await page.getByRole("button", { name: "Save correction" }).click();
  await page.locator(".moment-text", { hasText: "Lisboa" }).waitFor({ timeout: 60000 });
  await page.getByText("Earlier versions of this text").click();
  await page.locator(".version").first().waitFor();
  log("correction applied; earlier version kept:", (await page.locator(".version .small").first().textContent()).trim());
  log("timestamps survive correction:", await page.locator("button.moment-time").allTextContents());

  // add a note to the session
  await page.getByRole("button", { name: "Write a note" }).click();
  await page.getByLabel("Note").fill("Context: the move is about the Lisbon job offer.");
  await page.getByRole("button", { name: "Add note" }).click();
  await page.locator(".entry-input", { hasText: "Added written" }).locator(".moment-text").waitFor({ timeout: 60000 });
  log("note added to the session");

  // what the AI did
  await page.getByText("What the AI did with this entry").click();
  await page.locator(".run").first().waitFor();
  log("pipeline runs shown:", await page.locator(".run").count(), "|", (await page.locator(".run .small.soft").first().textContent()).trim());
  await page.locator(".run").last().scrollIntoViewIfNeeded();
  await shot(page, "12-entry-runs");

  // --- page entry (photo) ---
  await page.goto(`${BASE}/timeline`);
  await page.locator(".entry-row", { hasText: "Page" }).click();
  await page.locator(".page-image").waitFor();
  const imgOk = await page.locator(".page-image").evaluate((img) => new Promise((r) => (img.complete ? r(img.naturalWidth) : (img.onload = () => r(img.naturalWidth), img.onerror = () => r("error")))));
  log("photo entry: date", await page.locator(".entry-head h1").textContent(), "| image width", imgOk, "|", (await page.locator(".reading, .moment-text").first().textContent()).slice(0, 60).replace(/\n/g, " / "));
  await shot(page, "13-entry-page");

  // --- search ---
  await page.getByRole("link", { name: "Search" }).click();
  await page.getByLabel("Search your journal").fill("sister");
  await page.locator(".result").first().waitFor();
  log("search 'sister':", await page.locator(".result").count(), "result(s) | highlighted:", await page.locator(".result mark").allTextContents());
  await shot(page, "14-search");
  await page.getByLabel("Search your journal").fill("teeth appointment");
  await page.waitForFunction(() => document.querySelector('[role="status"]')?.textContent.match(/moment|Nothing/) && !document.querySelector(".result mark"), null, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(1500);
  log("search by meaning 'teeth appointment':", await page.locator(".result .reading").allTextContents().then((t) => t.map((x) => x.slice(0, 50))));
  await page.locator(".result").first().click();
  await page.locator('.moment[data-target="true"]').waitFor();
  log("result opens the entry at the moment");

  // --- offline capture ---
  await page.getByRole("link", { name: "Capture" }).click();
  await context.setOffline(true);
  await page.getByRole("button", { name: "Write", exact: true }).click();
  await page.getByLabel("Your entry").fill("Written with no connection at all.");
  await page.getByRole("button", { name: "Save entry" }).click();
  await page.getByText("On this device").waitFor();
  await shot(page, "15-offline");
  log("offline:", (await page.locator(".receipt").first().textContent()).trim());
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.locator(".receipt", { hasText: "Written" }).filter({ hasText: "Saved" }).first().waitFor({ timeout: 20000 });
  log("back online: sent from the outbox");

  // --- settings + export ---
  await page.getByRole("link", { name: "Settings" }).click();
  await page.getByText("Models in use").waitFor();
  await shot(page, "16-settings");
  log("settings facts:", (await page.locator(".facts").first().textContent()).slice(0, 80));
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Export everything" }).click()]);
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
  await page.getByRole("heading", { name: "Settings" }).waitFor();
  log("signed back in with password + code");

  // desktop layout
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${BASE}/timeline`);
  await page.locator(".entry-row").first().waitFor();
  await shot(page, "18-desktop-timeline");

  console.log(errors.length ? "ERRORS:\n" + errors.join("\n") : "no console errors");
  await browser.close();
})().catch((e) => { console.error("FAILED:", e.message.split("\n").slice(0, 6).join("\n")); process.exit(1); });
