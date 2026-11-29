// Drives the Settings screen's "Models in use" lines for passes with their own
// model, and its Reminders section, in Chromium against the real built API with
// an empty journal. Start the API with a fresh database, a setup token and one
// pass given its own model (no key is needed: nothing is asked of it), e.g.
//
//   cd apps/api && NODE_ENV=production FORCE_SSL=false MIGRATE_ON_BOOT=true \
//     DATABASE_URL=postgres:///<fresh database> SECRET_KEY_BASE=<random> SETUP_TOKEN=<token> \
//     PORT=3310 AI_LLM_EXTRACT=openai:gpt-5.4-mini node dist/server.js
//   SETUP_TOKEN=<token> [SHOTS=<dir>] BASE=http://localhost:3310 node apps/app/e2e/settings.cjs
//
// The account is created through the app, as in phase2-screens.cjs.
const { chromium } = require("playwright");
const crypto = require("node:crypto");
const path = require("node:path");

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

(async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: process.env.SCHEME || "light" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => message.type() === "error" && !/Failed to load resource/.test(message.text()) && errors.push(`console: ${message.text()}`));
  if (process.env.DEBUG) page.on("request", (request) => request.method() === "PATCH" && console.log("  PATCH", new URL(request.url()).pathname, request.postData()));
  // The screen scrolls inside the app, so each picture is of the Reminders section brought into view.
  const shot = async (name) => {
    if (!SHOTS) return;
    await page.locator('[role="heading"]:not([inert] *)').filter({ hasText: /^Reminders$/ }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  };
  const live = (selector) => page.locator(`${selector}:not([inert] *)`);
  const value = (name) => live(`[data-testid="${name}"]`).innerText();
  const reminders = async () => (await page.evaluate(() => fetch("/api/session").then((response) => response.json()))).user.reminders;
  /** Resolves once the journal itself holds these values; rejects after five seconds. */
  const saved = async (want) => {
    for (const deadline = Date.now() + 5000; Date.now() < deadline; await page.waitForTimeout(100)) {
      const now = await reminders();
      if (now.nudge_minutes === want.nudge_minutes && now.max_nudges === want.max_nudges) return;
    }
    throw new Error(`not saved: ${JSON.stringify(await reminders())}`);
  };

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

  await page.getByRole("link", { name: "Settings" }).click();
  await live('[role="heading"]').filter({ hasText: /^Reminders$/ }).waitFor();

  // --- models in use ---
  const facts = await live('[data-testid="fact"]').allInnerTexts();
  const line = facts.find((fact) => fact.startsWith("Finding people and plans"));
  check("a pass with its own model has its own line, in plain words", !!line && /gpt-5\.4-mini \(openai\)/.test(line), JSON.stringify(line));
  const main = facts.find((fact) => fact.startsWith("Splitting into moments, finding people and plans")) ?? "";
  check("the main line speaks only of passes with no model of their own", /None\. Moments are split by simple rules\./.test(main) && !/Nothing is read out of entries/.test(main) && !/nothing is suggested/i.test(main), JSON.stringify(main));
  check("passes on the main model are not listed again", !facts.some((fact) => /^(Splitting into moments|Writing summary sheets)\n/.test(fact)), JSON.stringify(facts.filter((f) => !/^(Entries|Moments|People|Interests|Open tasks)/.test(f))));

  // --- reminders: the defaults ---
  check("nudge delay shows the server's default", (await value("Nudge again after")) === "1 hour", await value("Nudge again after"));
  check("count shows the server's default", (await value("Stop after")) === "3 notifications", await value("Stop after"));
  check("says what happens after the last one", /third notification goes unanswered too, the reminder stops and becomes a check-in in your inbox/.test(await live('[data-testid="reminder-last"]').innerText()));
  check("says these are the defaults", await page.getByText("These are the journal's defaults.").isVisible());
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  check("nothing runs off a phone-width screen", width <= 390, String(width));
  await shot("settings-01-defaults-phone");

  // --- change, saved on change ---
  await page.getByRole("button", { name: "Nudge again after: sooner" }).click();
  check("one step sooner is 45 minutes", (await value("Nudge again after")) === "45 minutes");
  await saved({ nudge_minutes: 45, max_nudges: 3 }).then(() => check("saved without a save button", true), () => check("saved without a save button", false, JSON.stringify(reminders())));
  // Stepping away and back to the default stores "use the default", not a copy of it.
  await page.getByRole("button", { name: "Nudge again after: later" }).click();
  await saved({ nudge_minutes: 60, max_nudges: 3 });
  const back60 = await reminders();
  check("away and back to the default is the default again, not the owner's own 60", back60.nudge_minutes_set === false, JSON.stringify(back60));
  check("and says so, with no way back offered", (await page.getByText("These are the journal's defaults.").isVisible()) && (await page.getByRole("button", { name: /^Back to the default/ }).count()) === 0);
  await page.getByRole("button", { name: "Nudge again after: sooner" }).click();
  for (let i = 0; i < 4; i += 1) await page.getByRole("button", { name: "Nudge again after: later" }).click();
  check("hours are shown as hours", (await value("Nudge again after")) === "3 hours", await value("Nudge again after"));
  await page.getByRole("button", { name: "Nudge again after: sooner" }).click();
  check("one step back is 2 hours", (await value("Nudge again after")) === "2 hours", await value("Nudge again after"));
  await page.getByRole("button", { name: "Nudge again after: sooner" }).click();
  check("and an hour and a half is said in hours and minutes", (await value("Nudge again after")) === "1 hour 30 minutes", await value("Nudge again after"));
  await page.getByRole("button", { name: "Stop after: fewer" }).click();
  await page.getByRole("button", { name: "Stop after: fewer" }).click();
  check("down to one notification", (await value("Stop after")) === "1 notification");
  check("the lowest count cannot go lower", await page.getByRole("button", { name: "Stop after: fewer" }).isDisabled());
  check("the last-one line follows the count", /If the first notification goes unanswered, the reminder stops/.test(await live('[data-testid="reminder-last"]').innerText()));
  await saved({ nudge_minutes: 90, max_nudges: 1 }).then(() => check("rapid taps are saved as their last value", true), async () => check("rapid taps are saved as their last value", false, JSON.stringify(await reminders())));
  await page.reload();
  await live('[data-testid="Nudge again after"]').waitFor();
  check("kept after a reload", (await value("Nudge again after")) === "1 hour 30 minutes" && (await value("Stop after")) === "1 notification", `${await value("Nudge again after")} / ${await value("Stop after")} / ${JSON.stringify(await reminders())} / ${page.url()}`);
  await shot("settings-02-changed-phone");

  // --- back to the default ---
  const back = page.getByRole("button", { name: "Back to the default: 1 hour, 3 notifications" });
  check("a way back to the default is offered", await back.isVisible());
  await back.click();
  await saved({ nudge_minutes: 60, max_nudges: 3 }).then(() => check("back to the default is saved", true), () => check("back to the default is saved", false));
  check("and shown", (await value("Nudge again after")) === "1 hour" && (await value("Stop after")) === "3 notifications" && (await page.getByText("These are the journal's defaults.").isVisible()));

  // --- the server cannot be reached ---
  await page.route("**/api/account", (route) => route.abort("internetdisconnected"));
  await page.getByRole("button", { name: "Stop after: more" }).click();
  await live('[data-testid="reminder-notice"]').waitFor({ timeout: 5000 });
  const notice = await live('[data-testid="reminder-notice"]').innerText();
  check("one line says the change wasn't saved", /couldn't be reached, so that change wasn't saved/.test(notice), notice);
  check("the value goes back to what is saved", (await value("Stop after")) === "3 notifications", await value("Stop after"));
  check("the rest of the screen still works", await page.getByRole("button", { name: "Export everything" }).isEnabled());
  await shot("settings-03-offline-phone");
  await page.unroute("**/api/account");
  await page.getByRole("button", { name: "Stop after: more" }).click();
  await saved({ nudge_minutes: 60, max_nudges: 4 }).then(() => check("works again once the server answers, and the notice goes", true), () => check("works again once the server answers", false));
  check("the notice is gone", (await live('[data-testid="reminder-notice"]').count()) === 0);

  // --- a reload that answers after a change does not undo it on screen ---
  await page.route("**/api/session", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    // Answered by the server now, handed to the page late: the answer is from before the change.
    const response = await route.fetch();
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.fulfill({ response }).catch(() => undefined);
  });
  await page.getByRole("link", { name: "Back to capture" }).click();
  await page.getByRole("link", { name: "Settings" }).click(); // coming back reloads the settings, slowly
  await page.getByRole("button", { name: "Stop after: more" }).click();
  check("the change shows at once", (await value("Stop after")) === "5 notifications", await value("Stop after"));
  await page.waitForTimeout(2500);
  check("and the slow reload that started before it does not put the old value back", (await value("Stop after")) === "5 notifications", await value("Stop after"));
  await page.unroute("**/api/session");
  await saved({ nudge_minutes: 60, max_nudges: 5 }).then(() => check("and it is saved", true), () => check("and it is saved", false));

  // --- wide screen ---
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForTimeout(300);
  const box = await live('[data-testid="Stop after"]').boundingBox();
  const label = await live('[role="heading"]').filter({ hasText: /^Reminders$/ }).boundingBox();
  check("on a wide screen the steps sit beside their names", !!box && !!label && box.x > label.x + 150, JSON.stringify({ box, label }));
  await shot("settings-04-wide");

  check("no errors in the page", errors.length === 0, errors.join(" | "));
  await browser.close();
  console.log(failures === 0 ? "\nall checks passed" : `\n${failures} check(s) failed`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
