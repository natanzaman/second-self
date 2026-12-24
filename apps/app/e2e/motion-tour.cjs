// Films a short tour of the app's motion in Chromium at phone size, over the
// seeded journal of phase2-seed.sql: the tab indicator sliding, rows and
// buttons giving under a press, the record key, and a few looks fading in.
// It checks one thing (the recording ring keeps breathing) and leaves
// motion-tour.webm and stills in SHOTS.
//
//   E2E_DB=second_self_motion_e2e E2E_PORT=3340 apps/app/e2e/run.sh motion-tour.cjs
const { chromium } = require("playwright");
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const BASE = process.env.BASE || "http://localhost:3300";
const SHOTS = process.env.SHOTS || ".";
const size = { width: 390, height: 844 };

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

(async () => {
  const browser = await chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
  const options = { viewport: size, deviceScaleFactor: 2, colorScheme: "dark", timezoneId: "Europe/Lisbon", permissions: ["microphone"] };

  // The account and the journal, off camera.
  const setup = await browser.newContext(options);
  let page = await setup.newPage();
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
  if (process.env.SEED_DB) {
    const today = await page.evaluate(() => new Date().toLocaleDateString("en-CA"));
    execFileSync("psql", ["-q", "-d", process.env.SEED_DB, "-v", `today=${today}`, "-f", path.join(__dirname, "phase2-seed.sql")], { stdio: ["ignore", "ignore", "inherit"] });
  }
  const state = await setup.storageState();
  await setup.close();

  const context = await browser.newContext({ ...options, storageState: state, recordVideo: { dir: SHOTS, size } });
  page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const wait = (ms) => page.waitForTimeout(ms);
  const nav = (name) => page.getByRole("navigation").getByRole("link", { name: new RegExp(`^${name}`) });
  const live = (selector) => page.locator(`${selector}:not([inert] *)`);
  const shot = (name) => page.screenshot({ path: path.join(SHOTS, `motion-${name}.png`) });
  const step = async (name, action) => {
    try {
      await action();
    } catch (error) {
      console.log("skipped", name, String(error.message).split("\n")[0]);
    }
  };
  /** Presses and holds, so the give shows on film. */
  const hold = async (locator, ms = 450, name) => {
    const box = await locator.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await wait(ms);
    if (name) await shot(name);
    await page.mouse.up();
  };

  await page.goto(BASE);
  await page.getByRole("button", { name: "Start recording" }).waitFor();
  await wait(900);

  for (const place of ["Today", "Tracks", "Timeline", "People", "Timeline"]) {
    await step(place, async () => {
      await nav(place).click();
      await wait(110);
      if (place === "Tracks") await shot("02-tab-sliding");
      await wait(800);
    });
  }
  await step("row", async () => {
    const row = live('[data-testid="entry-row"]').first();
    await hold(row, 500, "03-row-pressed");
    await wait(900);
    await page.goBack();
    await wait(700);
  });
  await step("record", async () => {
    await nav("Capture").click();
    await wait(700);
    await hold(page.getByRole("button", { name: "Start recording" }), 350, "04-key-pressed");
    await wait(2600);
    // The ring must still be breathing well after its first breath (1.4 s): the browser has no native loop.
    let seen = 0;
    for (let i = 0; i < 15; i += 1) {
      seen = Math.max(seen, await page.locator('[data-testid="key-ring"]').evaluate((ring) => Number(getComputedStyle(ring).opacity)));
      await wait(100);
    }
    console.log(seen > 0.05 ? "✓" : "✗", "the recording ring is still breathing after two seconds", seen.toFixed(2));
    if (!(seen > 0.05)) process.exitCode = 1;
    await shot("05-recording-ring");
    await wait(600);
  });
  await step("looks", async () => {
    await page.goto(`${BASE}/settings`);
    const first = live('[data-testid="look-mirror"]');
    await first.scrollIntoViewIfNeeded();
    await wait(700);
    for (const look of ["mirror", "sunset", "notebook", "lipstick", "afterhours"]) {
      await hold(live(`[data-testid="look-${look}"]`), 260);
      await wait(120);
      if (look === "sunset") await shot("06-look-fading");
      await wait(1000);
    }
  });
  await step("button", async () => {
    const button = live('[role="button"]').filter({ hasText: /^Export everything$/ });
    await button.scrollIntoViewIfNeeded();
    await wait(400);
    const box = await button.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await wait(450);
    await shot("07-button-pressed");
    await page.mouse.move(box.x + 200, box.y - 200);
    await page.mouse.up();
    await wait(500);
  });

  const video = page.video();
  await context.close();
  fs.renameSync(await video.path(), path.join(SHOTS, "motion-tour.webm"));
  await browser.close();
  console.log(errors.length ? `page errors: ${errors.join(" | ")}` : "no page errors");
  console.log("film:", path.join(SHOTS, "motion-tour.webm"));
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
