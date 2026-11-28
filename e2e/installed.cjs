const { chromium } = require("playwright");
const crypto = require("node:crypto");
const path = require("node:path");
const fs = require("node:fs");

const BASE = "http://localhost:3100";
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
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-audio-capture=${MEDIA}/walk.wav`],
  });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: Number(process.env.SCALE || 1), permissions: ["microphone", "camera"], colorScheme: "dark" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));

  // setup with the server's setup token
  await page.goto(BASE);
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByLabel("Setup token").fill("wrong");
  await page.getByRole("button", { name: "Create account" }).click();
  log("wrong setup token:", await page.getByRole("alert").textContent());
  await page.getByLabel("Setup token").fill("let-me-in");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByRole("heading", { name: "Add the second factor" }).waitFor();
  const secret = (await page.locator("strong").first().textContent()).trim();
  await page.getByLabel("Code from the app").fill(totp(secret));
  await page.getByRole("button", { name: "Confirm the code" }).click();
  await page.getByRole("button", { name: "I've saved them" }).click();
  await page.getByRole("button", { name: "Start recording" }).waitFor();

  // installable: manifest + service worker in control
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 15000 }).catch(() => {});
  if (!(await page.evaluate(() => !!navigator.serviceWorker.controller))) { await page.reload(); await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 15000 }); }
  const manifest = await page.evaluate(() => fetch(document.querySelector('link[rel="manifest"]').href).then((r) => r.json()));
  log("service worker controls the page | manifest:", manifest.name, manifest.display, manifest.icons.length, "icons, share target:", manifest.share_target.action);
  await shot(page, "20-dark-capture");

  // hold to talk
  const key = page.locator("button.key");
  const box = await key.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.getByRole("timer").waitFor();
  await page.waitForTimeout(3500);
  await page.mouse.up();
  await page.locator(".receipt", { hasText: "Voice" }).filter({ hasText: "Saved" }).waitFor({ timeout: 30000 });
  log("hold to talk: released →", (await page.locator(".receipt").first().textContent()).trim());

  // film
  await page.getByRole("button", { name: "Film", exact: true }).click();
  await page.getByRole("button", { name: "Start filming" }).click();
  await page.locator("video.viewfinder").waitFor();
  await page.waitForTimeout(4000);
  await shot(page, "21-dark-filming");
  await page.getByRole("button", { name: "Stop and save" }).click();
  await page.locator(".receipt", { hasText: "Film" }).filter({ hasText: "Saved" }).waitFor({ timeout: 60000 });
  log("film saved");

  // interrupted recording: the page dies mid-recording, what was captured is recovered
  await page.getByRole("button", { name: "Talk", exact: true }).click();
  await page.getByRole("button", { name: "Start recording" }).click();
  await page.getByRole("timer").waitFor();
  await page.waitForTimeout(9500);
  const before = await page.evaluate(() => fetch("/api/entries").then((r) => r.json()).then((d) => d.entries.length));
  // Kill the tab without giving the app any chance to stop the recorder.
  await page.close({ runBeforeUnload: false });
  const page2 = await context.newPage();
  page2.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  await page2.goto(BASE);
  await page2.locator(".receipt", { hasText: "Voice" }).filter({ hasText: "Saved" }).waitFor({ timeout: 30000 });
  const after = await page2.evaluate(() => fetch("/api/entries").then((r) => r.json()).then((d) => d.entries));
  log("recording interrupted by the tab being killed → recovered on next open:", before, "→", after.length, "entries");

  // share target: a file shared into the installed app lands in the outbox and is sent
  const shared = await page2.evaluate(async (bytes) => {
    const form = new FormData();
    form.append("files", new File([new Uint8Array(bytes)], "voice-memo.wav", { type: "audio/wav", lastModified: new Date(2026, 10, 20, 9, 0).getTime() }));
    const response = await fetch("/share-target", { method: "POST", body: form, redirect: "manual" });
    return response.type + " " + response.status;
  }, Array.from(fs.readFileSync(`${MEDIA}/walk.wav`)));
  await page2.goto(`${BASE}/?shared=1`);
  await until(async () => (await page2.evaluate(() => fetch("/api/entries").then((r) => r.json()).then((d) => d.entries.length))) === 4, 30000, "the shared file to become an entry");
  log("shared file (", shared, ") → queued by the service worker and sent: 4 entries");

  // offline: the app still opens from the service worker cache and capture works
  await context.setOffline(true);
  await page2.reload();
  await page2.getByRole("button", { name: "Start recording" }).waitFor({ timeout: 15000 });
  log("offline reload: capture screen opens |", (await page2.locator(".notice").first().textContent()).trim());
  await page2.getByRole("button", { name: "Write", exact: true }).click();
  await page2.getByLabel("Your entry").fill("Typed on the train with no signal.");
  await page2.getByRole("button", { name: "Save entry" }).click();
  await page2.getByText("On this device", { exact: true }).waitFor();
  await shot(page2, "22-dark-offline");
  await context.setOffline(false);
  await page2.evaluate(() => window.dispatchEvent(new Event("online")));
  await until(async () => (await page2.evaluate(() => fetch("/api/entries").then((r) => r.json()).then((d) => d.entries.some((e) => e.preview === "Typed on the train with no signal.")))) === true, 20000, "the offline entry to be sent");
  log("back online: the entry typed offline was sent on its own");
  log("nothing left on the device:", await page2.locator(".receipt", { hasText: "On this device" }).count() === 0 && await page2.locator(".receipt", { hasText: "Not saved" }).count() === 0);

  // wait for processing, then look at the film entry and dark timeline
  await page2.getByRole("link", { name: "Timeline" }).click();
  await page2.waitForFunction(() => document.querySelectorAll(".entry-row").length >= 5 && document.querySelectorAll(".status-working").length === 0, null, { timeout: 120000 });
  for (const row of await page2.locator(".entry-row").all()) log("  row:", (await row.locator(".entry-meta").innerText()).replace(/\n/g, " | "), "→", (await row.locator(".entry-preview").textContent()).slice(0, 48));
  await shot(page2, "23-dark-timeline");
  await page2.locator(".entry-row", { hasText: "Film" }).click();
  const video = page2.locator("video");
  await video.waitFor();
  const meta = await video.evaluate((el) => new Promise((resolve) => { const done = () => resolve(`${el.videoWidth}x${el.videoHeight}`); if (el.readyState >= 1) done(); else { el.addEventListener("loadedmetadata", done); el.addEventListener("error", () => resolve("error")); } }));
  log("film entry: video", meta, "| status:", await page2.locator(".notice").count() ? (await page2.locator(".notice").first().textContent()).trim().slice(0, 90) : "ready", "| text:", (await page2.locator(".moment-text, .reading").first().textContent().catch(() => "")).slice(0, 50));
  await shot(page2, "24-dark-entry-film");

  console.log(errors.length ? "PAGE ERRORS:\n" + errors.join("\n") : "no page errors");
  await browser.close();
})().catch((e) => { console.error("FAILED:", e.message.split("\n").slice(0, 8).join("\n")); process.exit(1); });
