// Drives Settings' "Signed-in devices" section in Chromium against the real
// built API with an empty journal: the list of devices, signing one out,
// signing out everywhere else, changing the password and making new recovery
// codes. A phone's session is made by signing in for a token from here.
//
//   E2E_DB=second_self_account_e2e apps/app/e2e/run.sh account-security.cjs
//
// Needs SEED_DB (run.sh sets it): each authenticator code works once, so the
// script forgets the last one used between steps instead of waiting 30 seconds.
// The server runs as in production, reading the caller's address from
// X-Forwarded-For; each step sends a new one, so the per-address sign-in limit
// (8 in 5 minutes) is not what the script ends up testing.
const { chromium } = require("playwright");
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const path = require("node:path");

const BASE = process.env.BASE || "http://localhost:3300";
const SHOTS = process.env.SHOTS;
const EMAIL = "owner@example.com";
const PASSWORD = "a long passphrase for testing";
const NEW_PASSWORD = "an even longer passphrase for testing";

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
  if (!process.env.SEED_DB) throw new Error("Set SEED_DB to the API's (empty) database.");
  let secret = "";
  /** A code the journal has not seen spent yet. */
  const code = () => {
    execFileSync("psql", ["-q", "-d", process.env.SEED_DB, "-c", "UPDATE users SET otp_last_used_step = NULL"], { stdio: ["ignore", "ignore", "inherit"] });
    return totp(secret);
  };
  /** Signs in as the iPhone app does, and returns its bearer token. */
  let addresses = 0;
  const address = () => `198.51.100.${(addresses += 1)}`;
  const phone = async (password = PASSWORD) => {
    const response = await fetch(`${BASE}/api/session`, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "SecondSelf/1 CFNetwork Darwin", "x-forwarded-for": address() },
      body: JSON.stringify({ email: EMAIL, password, otp: code(), session: "token" }),
    });
    return (await response.json()).token;
  };
  const opens = async (token) => (await fetch(`${BASE}/api/entries`, { headers: { authorization: `Bearer ${token}` } })).status === 200;

  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: process.env.SCHEME || "light" });
  const page = await context.newPage();
  /** The browser comes from a new address from here on. */
  const move = () => context.setExtraHTTPHeaders({ "x-forwarded-for": address() });
  const errors = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => message.type() === "error" && !/Failed to load resource/.test(message.text()) && errors.push(`console: ${message.text()}`));
  page.on("dialog", (dialog) => void dialog.accept());
  const live = (selector) => page.locator(`${selector}:not([inert] *)`);
  const rows = () => live('[data-testid="signed-in-device"]');
  const shot = async (name) => SHOTS && page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });

  await page.goto(BASE);
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  if (process.env.SETUP_TOKEN) await page.getByLabel("Setup token").fill(process.env.SETUP_TOKEN);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByRole("heading", { name: "Add the second factor" }).waitFor();
  secret = (await page.locator('[data-testid="otp-secret"]').textContent()).trim();
  await page.getByLabel("Code from the app").fill(totp(secret));
  await page.getByRole("button", { name: "Confirm the code" }).click();
  check("setup still shows its recovery codes", (await live('[data-testid="recovery-codes"]').innerText()).split("\n").filter(Boolean).length === 8);
  await page.getByRole("button", { name: "I've saved them" }).click();
  await page.getByRole("button", { name: "Start recording" }).waitFor();

  const first = await phone();
  const second = await phone();
  check("two phones are signed in", (await opens(first)) && (await opens(second)));

  await page.getByRole("link", { name: "Settings" }).click();
  await live('[role="heading"]').filter({ hasText: /^Signed-in devices$/ }).waitFor();
  await rows().first().waitFor();
  check("three devices are listed", (await rows().count()) === 3, String(await rows().count()));
  const texts = await rows().allInnerTexts();
  check("this browser is marked as this device", texts.filter((text) => /This device/.test(text)).length === 1 && texts.some((text) => /Chrom|A browser/.test(text) && /This device/.test(text)), JSON.stringify(texts));
  check("the phones are named as the iPhone app", texts.filter((text) => /^iPhone app/.test(text)).length === 2, JSON.stringify(texts));
  check("this device offers no Sign out of its own in the list", (await live('[role="link"]').filter({ hasText: /^Sign out$/ }).count()) === 2);
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  check("nothing runs off a phone-width screen", width <= 390, String(width));
  await shot("account-01-devices");

  // --- one device ---
  await move();
  await live('[role="link"]').filter({ hasText: /^Sign out$/ }).first().click();
  await live('[role="alert"]').filter({ hasText: /not right/ }).waitFor();
  check("signing another device out without a code is refused", (await rows().count()) === 3);
  await page.getByLabel("Code from your authenticator app").fill(code());
  await live('[role="link"]').filter({ hasText: /^Sign out$/ }).first().click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="signed-in-device"]').length === 2);
  check("signing one out leaves two", (await rows().count()) === 2);
  check("exactly one phone lost its session", [await opens(first), await opens(second)].filter(Boolean).length === 1);

  // --- everyone else ---
  await move();
  await page.getByLabel("Code from your authenticator app").fill(code());
  await page.getByRole("button", { name: "Sign out everywhere else" }).click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="signed-in-device"]').length === 1);
  check("everywhere else leaves only this device", (await rows().count()) === 1 && !(await opens(first)) && !(await opens(second)));
  check("and offers it no more", (await page.getByRole("button", { name: "Sign out everywhere else" }).count()) === 0);

  // --- the password ---
  await move();
  const third = await phone();
  await page.getByRole("button", { name: "Change password" }).click();
  await page.getByLabel("Current password").fill("not the password at all");
  await page.getByLabel("New password").fill(NEW_PASSWORD);
  await page.getByLabel("Code from your authenticator app").fill(code());
  await page.getByRole("button", { name: "Change password" }).last().click();
  await live('[role="alert"]').filter({ hasText: /not right/ }).waitFor();
  check("a wrong current password is refused in plain words", true);
  await move();
  await page.getByLabel("Current password").fill(PASSWORD);
  await page.getByLabel("Code from your authenticator app").fill(code());
  await page.getByRole("button", { name: "Change password" }).last().click();
  await live('[data-testid="password-changed"]').waitFor();
  check("the change is confirmed and says the phone was signed out", /One other device was signed out/.test(await live('[data-testid="password-changed"]').innerText()));
  check("the phone is signed out", !(await opens(third)));
  check("the new password works", !!(await phone(NEW_PASSWORD)));
  check("this browser stays signed in", (await page.evaluate(() => fetch("/api/session").then((r) => r.json()))).state === "signed_in");
  await shot("account-02-password");

  // --- recovery codes ---
  await move();
  await page.getByRole("button", { name: "New recovery codes" }).click();
  const field = page.getByLabel("Code from your authenticator app").last();
  await field.fill(code());
  await page.getByRole("button", { name: "Make new codes" }).click();
  await live('[data-testid="recovery-codes"]').last().waitFor();
  const shown = (await live('[data-testid="recovery-codes"]').last().innerText()).split("\n").filter(Boolean);
  check("eight new codes are shown once", shown.length === 8, JSON.stringify(shown.length));
  check("with a way to copy them", (await live('[role="link"]').filter({ hasText: /^Copy the codes$/ }).count()) === 1);
  const recovery = await fetch(`${BASE}/api/session`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": address() }, body: JSON.stringify({ email: EMAIL, password: NEW_PASSWORD, recovery_code: shown[0], session: "token" }) });
  check("a new code signs in", recovery.status === 200, String(recovery.status));
  await shot("account-03-codes");
  await page.getByRole("button", { name: "I've saved them" }).click();
  check("they are gone once saved", (await live('[data-testid="recovery-codes"]').count()) === 0);

  // --- signing in can sign every other device out ---
  await move();
  const stolen = await phone(NEW_PASSWORD);
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(NEW_PASSWORD);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("Code from your authenticator app").waitFor();
  await page.getByRole("switch", { name: "Sign out everywhere else" }).click();
  await page.getByLabel("Code from your authenticator app").fill(code());
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("button", { name: "Start recording" }).waitFor();
  check("signing in with 'Sign out everywhere else' ends the other sessions", !(await opens(stolen)));
  await shot("account-04-signed-in");

  check("no errors in the page", errors.length === 0, errors.join(" | "));
  await browser.close();
  console.log(failures === 0 ? "\nall checks passed" : `\n${failures} check(s) failed`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
