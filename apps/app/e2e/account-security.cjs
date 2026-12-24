// Drives Settings' "Signed-in devices" section in Chromium against the real
// built API with an empty journal: the list of devices, signing one out,
// signing out everywhere else, changing the password, making new recovery
// codes, and setting up a new authenticator app from Settings and from the
// sign-in screen. A phone's session is made by signing in for a token from here.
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

  // --- a new authenticator app, from Settings ---
  const codesShown = async () => (await live('[data-testid="recovery-codes"]').last().innerText()).split("\n").filter(Boolean);
  const signInWith = async (proof) =>
    (await fetch(`${BASE}/api/session`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": address() }, body: JSON.stringify({ email: EMAIL, password: NEW_PASSWORD, session: "token", ...proof }) })).status;
  const narrow = async (what) => {
    const wide = await page.evaluate(() => document.documentElement.scrollWidth);
    check(`${what} fits a phone-width screen`, wide <= 390, String(wide));
  };
  await move();
  const lost = await phone(NEW_PASSWORD);
  await page.getByRole("link", { name: "Settings" }).click();
  await rows().first().waitFor();
  const section = page.getByRole("button", { name: "New authenticator app" });
  await section.click();
  await page.getByLabel("Password", { exact: true }).fill(NEW_PASSWORD);
  await page.getByLabel("Recovery code", { exact: true }).fill("aaaaa-bbbbb");
  await shot("account-05-new-app-ask");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByText(/not right/).waitFor();
  check("a wrong recovery code is refused in plain words", true);
  await page.getByLabel("Recovery code", { exact: true }).fill(shown[1]);
  await page.getByRole("button", { name: "Continue" }).click();
  await live('[data-testid="otp-secret"]').waitFor();
  const oldSecret = secret;
  const newSecret = (await live('[data-testid="otp-secret"]').textContent()).trim();
  check("it says what stops working before the confirm", (await page.getByText(/the old authenticator app and the old recovery codes stop working, and every other device is signed out/).count()) === 1);
  check("until then the phone stays signed in", await opens(lost));
  await narrow("the QR code");
  await shot("account-06-new-app-scan");
  await page.getByLabel("Code from the new app").fill(totp(newSecret) === "123456" ? "654321" : "123456");
  await page.getByRole("button", { name: "Confirm the new app" }).click();
  await page.getByText(/That code is not right/).waitFor();
  await shot("account-07-new-app-wrong-code");
  await page.getByLabel("Code from the new app").fill(totp(newSecret));
  await page.getByRole("button", { name: "Confirm the new app" }).click();
  await live('[data-testid="recovery-codes"]').waitFor();
  const second8 = await codesShown();
  check("eight new recovery codes are shown", second8.length === 8 && !second8.some((c) => shown.includes(c)), String(second8.length));
  await shot("account-08-new-app-codes");
  await section.click();
  await section.click();
  check("closing the section does not lose them", (await codesShown()).join() === second8.join());
  check("the lost phone is signed out and this browser is not", !(await opens(lost)) && (await page.evaluate(() => fetch("/api/session").then((r) => r.json()))).state === "signed_in");
  await page.getByRole("button", { name: "I've saved them" }).click();
  await live('[data-testid="recovery-codes"]').waitFor({ state: "detached" });
  check("the old app and an old recovery code are refused", (code(), await signInWith({ otp: totp(oldSecret) })) === 401 && (await signInWith({ recovery_code: shown[2] })) === 401);
  secret = newSecret;
  check("the new app signs in", (await signInWith({ otp: code() })) === 200);

  // --- and from the sign-in screen ---
  await move();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(NEW_PASSWORD);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("link", { name: "Use a recovery code" }).click();
  await page.getByLabel("Recovery code").fill(second8[0]);
  await shot("account-09-lost-phone-link");
  await page.getByRole("link", { name: "Lost your phone? Set up a new authenticator app" }).click();
  await page.getByRole("heading", { name: "New authenticator app" }).waitFor();
  check("what was typed is carried over", (await page.getByLabel("Email").inputValue()) === EMAIL && (await page.getByLabel("Recovery code").inputValue()) === second8[0]);
  await shot("account-10-lost-phone-ask");
  await page.getByRole("button", { name: "Continue" }).click();
  await live('[data-testid="otp-secret"]').waitFor();
  secret = (await live('[data-testid="otp-secret"]').textContent()).trim();
  await shot("account-11-lost-phone-scan");
  await page.getByLabel("Code from the new app").fill(totp(secret));
  await page.getByRole("button", { name: "Confirm the new app" }).click();
  await page.getByRole("heading", { name: "Keep these somewhere safe" }).waitFor();
  check("the new codes stay on screen though this browser is signed in", (await codesShown()).length === 8 && (await page.evaluate(() => fetch("/api/session").then((r) => r.json()))).state === "signed_in");
  await narrow("the new codes");
  await shot("account-12-lost-phone-codes");
  let saved = await codesShown();
  await page.getByRole("button", { name: "I've saved them" }).click();
  await page.getByRole("button", { name: "Start recording" }).waitFor();
  check("then the journal opens", true);
  check("and the newest app signs in", (await signInWith({ otp: code() })) === 200);

  // --- the confirm's reply is lost after the server handled it ---
  const appears = (locator) => locator.first().waitFor({ timeout: 8000 }).then(() => true, () => false);
  const unsaved = () => live('[data-testid="codes-unsaved"]');
  const GONE = "The change may already have gone through. Sign in with a code from the new app, then make new recovery codes in Settings: the old ones no longer work.";
  /** Lets one confirm reach the server once `release` is called, and drops everything it answers, its cookies too. */
  const loseReply = async () => {
    let release;
    let status = 0;
    const held = new Promise((resolve) => (release = resolve));
    await page.route("**/api/authenticator/confirm", async (route) => {
      await held;
      const { host, connection, "content-length": length, ...headers } = await route.request().allHeaders();
      status = (await fetch(route.request().url(), { method: "POST", headers, body: route.request().postData() })).status;
      await route.abort();
    }, { times: 1 });
    return { release, status: () => status };
  };
  const makeAndSaveCodes = async (where) => {
    await page.getByRole("link", { name: "Settings" }).click();
    await rows().first().waitFor();
    check(`${where}: Settings says the codes were not saved`, await appears(unsaved()));
    await shot(`account-${where === "Settings" ? 15 : 19}-settings-notice`);
    await page.getByRole("button", { name: "New recovery codes" }).click();
    await page.getByLabel("Code from your authenticator app").last().fill(code());
    await page.getByRole("button", { name: "Make new codes" }).click();
    await live('[data-testid="recovery-codes"]').last().waitFor();
    saved = await codesShown();
    await page.getByRole("button", { name: "I've saved them" }).click();
    await unsaved().waitFor({ state: "detached", timeout: 8000 }).catch(() => undefined);
    check(`${where}: and no longer once new ones are saved`, (await unsaved().count()) === 0);
  };
  const signBackIn = async () => {
    await page.getByLabel("Email").fill(EMAIL);
    await page.getByLabel("Password").fill(NEW_PASSWORD);
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByLabel("Code from your authenticator app").fill(code());
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.getByRole("button", { name: "Start recording" }).waitFor();
  };

  // From Settings, where the browser's session dies with the old ones.
  await move();
  await page.getByRole("link", { name: "Settings" }).click();
  await rows().first().waitFor();
  check("no notice after codes that were saved", (await unsaved().count()) === 0);
  await page.getByRole("button", { name: "New authenticator app" }).click();
  await page.getByLabel("Password", { exact: true }).fill(NEW_PASSWORD);
  await page.getByLabel("Recovery code", { exact: true }).fill(saved[1]);
  await page.getByRole("button", { name: "Continue" }).click();
  await live('[data-testid="otp-secret"]').waitFor();
  secret = (await live('[data-testid="otp-secret"]').textContent()).trim();
  let lose = await loseReply();
  lose.release();
  await page.getByLabel("Code from the new app").fill(totp(secret));
  await page.getByRole("button", { name: "Confirm the new app" }).click();
  await page.getByText(/Can't reach the journal/).waitFor();
  check("Settings: the server made the change", lose.status() === 200, String(lose.status()));
  await page.getByLabel("Code from the new app").fill(totp(secret));
  await page.getByRole("button", { name: "Confirm the new app" }).click();
  check("Settings: trying again says how to get back in", await appears(page.getByText(GONE)));
  await shot("account-13-reply-lost-settings");
  await page.goto(BASE);
  await page.getByLabel("Email").waitFor();
  check("Settings: the sign-in screen says the codes were not saved", await appears(unsaved()));
  await narrow("the notice on the sign-in screen");
  await shot("account-14-sign-in-notice");
  await signBackIn();
  await makeAndSaveCodes("Settings");

  // And from the sign-in screen.
  await move();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await page.getByLabel("Email").waitFor();
  check("signed out: no notice after codes that were saved", (await unsaved().count()) === 0);
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(NEW_PASSWORD);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("link", { name: "Use a recovery code" }).click();
  await page.getByLabel("Recovery code").fill(saved[0]);
  await page.getByRole("link", { name: "Lost your phone? Set up a new authenticator app" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await live('[data-testid="otp-secret"]').waitFor();
  secret = (await live('[data-testid="otp-secret"]').textContent()).trim();
  const back = page.getByRole("link", { name: "Back to signing in" });
  check("there is a way back before the confirm", (await back.count()) === 1);
  lose = await loseReply();
  await page.getByLabel("Code from the new app").fill(totp(secret));
  await page.getByRole("button", { name: "Confirm the new app" }).click();
  await page.getByRole("button", { name: "Confirming" }).waitFor();
  check("and none while it is on its way", (await back.count()) === 0);
  await shot("account-16-confirming");
  lose.release();
  await page.getByText(/Can't reach the journal/).waitFor();
  check("signed out: the server made the change", lose.status() === 200, String(lose.status()));
  check("and the way back returns", (await back.count()) === 1);
  await page.getByLabel("Code from the new app").fill(totp(secret));
  await page.getByRole("button", { name: "Confirm the new app" }).click();
  check("signed out: trying again says how to get back in", await appears(page.getByText(GONE)));
  await shot("account-17-reply-lost-signed-out");
  await back.click();
  check("signed out: the sign-in screen says the codes were not saved", await appears(unsaved()));
  await shot("account-18-sign-in-notice");
  await page.goto(BASE);
  await signBackIn();
  await makeAndSaveCodes("signed out");

  // --- a browser with notifications on, whose registration the switch dropped, registers again on signing in ---
  await move();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await page.getByLabel("Email").waitFor();
  await context.addInitScript(() => {
    Object.defineProperty(Notification, "permission", { get: () => "granted" });
    PushManager.prototype.getSubscription = async () => ({ endpoint: "https://push.example.com/fake", toJSON: () => ({ endpoint: "https://push.example.com/fake" }), unsubscribe: async () => true });
  });
  await context.route("**/api/push", (route) => route.fulfill({ json: { web_public_key: "fake" } }));
  await page.goto(BASE);
  const registering = page.waitForRequest((request) => request.url().endsWith("/api/devices") && request.method() === "POST", { timeout: 8000 }).then(() => true, () => false);
  await signBackIn();
  check("signing in registers this browser for notifications again", await registering);

  check("no errors in the page", errors.length === 0, errors.join(" | "));
  await browser.close();
  console.log(failures === 0 ? "\nall checks passed" : `\n${failures} check(s) failed`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
