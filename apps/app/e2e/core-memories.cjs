// "Remember this" and the core memories screens, in Chromium, against the real
// API over the phase 2 seed (rows written as the pipeline would have, so no
// model runs). Needs an empty journal with no owner yet:
//
//   createdb second_self_remember_e2e
//   (cd apps/api && NODE_ENV=production FORCE_SSL=false MIGRATE_ON_BOOT=true PORT=3320 \
//     DATABASE_URL=postgres:///second_self_remember_e2e SECRET_KEY_BASE=<anything long> SETUP_TOKEN=<token> node dist/server.js) &
//   SEED_DB=second_self_remember_e2e SETUP_TOKEN=<token> SHOTS=<dir> BASE=http://localhost:3320 node apps/app/e2e/core-memories.cjs
//
// Covers: a bare moment remembered; an item remembered with its prefill; the
// moment then linking to its memory; the list and its filter; the page, with a
// quote that opens the entry at that moment; the level changed and the change
// recorded; a second passage; the last passage kept; archive and bring back; an
// accepted goal in the list; the wide rail; and what happens with no connection.
const { chromium } = require("playwright");
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const path = require("node:path");

const BASE = process.env.BASE || "http://localhost:3320";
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

const log = (...args) => console.log("•", ...args);
let failures = 0;
let current = null;
function check(what, ok, detail = "") {
  if (!ok) failures += 1;
  console.log(ok ? "✓" : "✗", what, detail);
}

(async () => {
  if (!process.env.SEED_DB) throw new Error("Set SEED_DB to the API's (empty) database.");
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "light", timezoneId: "Europe/Lisbon" });
  const page = await context.newPage();
  current = page;
  const errors = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => message.type() === "error" && errors.push(`console: ${message.text()}`));
  // Archive and remove ask first; the answer here is yes.
  page.on("dialog", (dialog) => void dialog.accept());
  const shot = async (name, full = false) => {
    if (!SHOTS) return;
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(SHOTS, `cm-${name}.png`), fullPage: full });
  };
  // Both schemes of the same screen.
  const shots = async (name, full = false) => {
    await shot(`${name}-light`, full);
    await page.emulateMedia({ colorScheme: "dark" });
    await shot(`${name}-dark`, full);
    await page.emulateMedia({ colorScheme: "light" });
  };
  // The places stay mounted when you leave them (inert, underneath), so lookups are scoped to the live screen.
  const live = (selector) => page.locator(`${selector}:not([inert] *)`);
  const tid = (id) => live(`[data-testid="${id}"]`);
  const nav = (name) => page.getByRole("navigation").getByRole("link", { name: new RegExp(`^${name}`) });
  const api = (url, method = "GET", body) =>
    page.evaluate(
      async ({ url, method, body }) => {
        const session = await (await fetch("/api/session")).json();
        const response = await fetch(url, { method, headers: { "Content-Type": "application/json", "X-CSRF-Token": session.csrf_token }, body: body ? JSON.stringify(body) : undefined });
        return { status: response.status, json: await response.json() };
      },
      { url, method, body },
    );

  // --- the owner, and the seeded journal ---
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
  const today = await page.evaluate(() => new Date().toLocaleDateString("en-CA"));
  execFileSync("psql", ["-q", "-d", process.env.SEED_DB, "-v", `today=${today}`, "-f", path.join(__dirname, "phase2-seed.sql")], { stdio: ["ignore", "ignore", "inherit"] });
  log("seeded the journal for", today);
  await page.reload();
  await page.getByRole("button", { name: "Start recording" }).waitFor();

  const tabs = await page.getByRole("navigation").getByRole("link").allInnerTexts();
  check("the phone keeps its five tabs", tabs.map((t) => t.replace(/\s*\d+$/, "").trim()).join(", ") === "Capture, Today, Tracks, Timeline, People", JSON.stringify(tabs));

  // --- a bare moment ---
  await page.goto(`${BASE}/entries/12`);
  await tid("moment-text").first().waitFor();
  check("each moment has a quiet Remember this", (await live('[aria-label="Remember this passage"]').count()) === 1);
  await live('[aria-label="Remember this passage"]').click();
  await tid("remember-form").waitFor();
  const statementField = live('[aria-label="What to remember"]');
  check("for a bare moment the statement starts empty, with no placeholder", (await statementField.inputValue()) === "" && !(await statementField.getAttribute("placeholder")));
  check("the passage is shown as the evidence", /Sailing again next summer, maybe in Lisbon\. The journal app is coming along\./.test(await tid("remember-form").getByTestId("quote").innerText()));
  check("no kind is chosen for you, and Save waits for one", (await live('[role="radio"][aria-checked="true"]').count()) === 0 && (await live('[role="button"][aria-disabled="true"]').filter({ hasText: /^Save$/ }).count()) === 1);
  await statementField.fill("I keep coming back to sailing");
  await live('[role="radio"][aria-label="Interest"]').click();
  await shots("01-remember-moment");
  // Two taps in the same instant, before the screen can redraw: one request.
  const creates = [];
  const countCreate = (request) => request.method() === "POST" && new URL(request.url()).pathname === "/api/memories" && creates.push(request);
  page.on("request", countCreate);
  await live('[role="button"]').filter({ hasText: /^Save$/ }).evaluate((button) => {
    button.click();
    button.click();
  });
  await tid("moment-memories").waitFor();
  check("the moment now says it backs a core memory, as a link", /Backs a core memory: I keep coming back to sailing/.test(await tid("moment-memories").innerText()));
  check("the form has closed", (await tid("remember-form").count()) === 0);
  page.off("request", countCreate);
  check("a double tap on Save sends one request", creates.length === 1, `${creates.length} sent`);
  await shots("02-moment-backs");

  // --- an item found in a moment, with its prefill ---
  await page.goto(`${BASE}/entries/2`);
  await tid("found-item").first().waitFor();
  check("a plan and a thing done each offer Remember this", (await live('[aria-label="Remember this: Sent the invoice to the client"]').count()) === 1 && (await live('[aria-label="Remember this: Email the landlord about the heating"]').count()) === 1);
  await live('[aria-label="Remember this: Sent the invoice to the client"]').click();
  await tid("remember-form").waitFor();
  check("prefilled with the item's text", (await live('[aria-label="What to remember"]').inputValue()) === "Sent the invoice to the client");
  check("and its quote as the evidence", (await tid("remember-form").getByTestId("quote").innerText()).trim() === "Sent the invoice to the client at last.");
  check("and a sensible kind: something done", (await live('[role="radio"][aria-checked="true"]').getAttribute("aria-label")) === "Something done");
  await shots("03-remember-item");
  await live('[role="button"]').filter({ hasText: /^Save$/ }).click();
  await tid("moment-memories").waitFor();
  check("the moment links to the new memory", /Backs a core memory: Sent the invoice to the client/.test(await tid("moment-memories").innerText()));

  // --- the moment links to its memory ---
  await live('[aria-label="Open the core memory: Sent the invoice to the client"]').click();
  await tid("memory-title").waitFor();
  check("the link opens the memory's page", (await tid("memory-title").innerText()) === "Sent the invoice to the client");
  check("its level and reason are shown", /^Active\. Marked by you\. 1 passage, last yesterday\./.test(await tid("memory-level").innerText()), await tid("memory-level").innerText());
  await shots("04-memory-item", true);

  // --- the list, from Today, and its filter ---
  await nav("Today").click();
  await tid("today-date").waitFor();
  await live('[role="link"]').filter({ hasText: /^Core memories$/ }).click();
  await page.getByRole("heading", { name: "Core memories" }).waitFor();
  await tid("memory-row").first().waitFor();
  const statements = await tid("memory-statement").allInnerTexts();
  check("the list holds both, most recently supported first", JSON.stringify(statements) === JSON.stringify(["Sent the invoice to the client", "I keep coming back to sailing"]), JSON.stringify(statements));
  check("each row says kind, level, passages and when last supported", /^Something done, Active\. 1 passage, last yesterday\.$/.test((await tid("memory-meta").first().innerText()).trim()), await tid("memory-meta").first().innerText());
  const filters = await live('[role="radiogroup"][aria-label="Which kind"] [role="radio"]').allInnerTexts();
  check("the filter offers All and the kinds in use", JSON.stringify(filters) === JSON.stringify(["All", "Interest", "Something done"]), JSON.stringify(filters));
  await shots("05-list");
  await live('[role="radio"][aria-label="Interest"]').click();
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="memory-statement"]')].filter((node) => !node.closest("[inert]")).length === 1);
  check("filtering by kind leaves the interest", JSON.stringify(await tid("memory-statement").allInnerTexts()) === JSON.stringify(["I keep coming back to sailing"]));
  await live('[role="radio"][aria-label="All"]').click();
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="memory-statement"]')].filter((node) => !node.closest("[inert]")).length === 2);

  // Timeline reaches the list too.
  await nav("Timeline").click();
  await page.getByRole("heading", { name: "Timeline" }).waitFor();
  check("Timeline has a plain link to core memories", (await live('[role="link"]').filter({ hasText: /^Core memories$/ }).count()) === 1);
  await live('[role="link"]').filter({ hasText: /^Core memories$/ }).click();
  await page.getByRole("heading", { name: "Core memories" }).waitFor();

  // --- one memory's page; its quote opens the entry at that moment ---
  await tid("memory-row").filter({ hasText: "I keep coming back to sailing" }).click();
  await tid("memory-title").filter({ hasText: "I keep coming back to sailing" }).waitFor();
  check("the evidence trail quotes the passage", (await tid("evidence-quote").allInnerTexts()).join("|") === "Sailing again next summer, maybe in Lisbon. The journal app is coming along.");
  await tid("evidence-quote").first().click();
  await tid("moment-target").waitFor();
  check("the quote opens the entry at that moment", page.url().endsWith("/entries/12?moment=12") && /Sailing again/.test(await tid("moment-target").innerText()), page.url());
  await page.goBack();
  await tid("memory-title").filter({ hasText: "I keep coming back to sailing" }).waitFor();

  // --- the level, in one tap, and the change recorded ---
  check("the level is offered as Defining, Active, Background", JSON.stringify(await live('[role="radiogroup"][aria-label="Level"] [role="radio"]').allInnerTexts()) === JSON.stringify(["Defining", "Active", "Background"]));
  await live('[role="radio"][aria-label="Defining"]').click();
  await page.waitForFunction(() => /^Defining\. Set by you\./.test(document.querySelector('[data-testid="memory-level"]')?.innerText ?? ""));
  const changes = await tid("level-change").allInnerTexts();
  check("the change is recorded with the old level, the new and the reason", changes.length === 2 && /^Active\s+Marked by you/.test(changes[0]) && /^Active to Defining\s+Set by you/.test(changes[1]), JSON.stringify(changes));

  // --- a second passage, from another entry ---
  await page.goto(`${BASE}/entries/2`);
  await live('[aria-label="Remember this passage"]').click();
  await tid("remember-form").waitFor();
  await live('[role="link"]').filter({ hasText: /^Add to one you already have$/ }).click();
  await tid("remember-candidate").first().waitFor();
  await shots("06-add-to-existing");
  await live('[aria-label="Add to: I keep coming back to sailing"]').click();
  await live('[role="button"]').filter({ hasText: /^Add the passage$/ }).click();
  await page.waitForFunction(() => /I keep coming back to sailing/.test([...document.querySelectorAll('[data-testid="moment-memories"]')].map((node) => node.innerText).join(" ")));
  check("the moment now backs both memories", /Sent the invoice to the client/.test(await tid("moment-memories").innerText()) && /I keep coming back to sailing/.test(await tid("moment-memories").innerText()));
  await live('[aria-label="Open the core memory: I keep coming back to sailing"]').click();
  await tid("memory-title").filter({ hasText: "I keep coming back to sailing" }).waitFor();
  await tid("evidence").nth(1).waitFor();
  check("the page lists both passages, oldest first", (await tid("evidence").count()) === 2 && /Sailing again/.test(await tid("evidence-quote").nth(0).innerText()) && /learn to sail properly/.test(await tid("evidence-quote").nth(1).innerText()));
  check("and counts them", /2 passages, last yesterday/.test(await tid("memory-level").innerText()), await tid("memory-level").innerText());

  // --- a note on a passage ---
  await live('[role="link"]').filter({ hasText: /^Add a note$/ }).first().click();
  await live('[aria-label="Your note on this passage"]').fill("The first time I said it out loud");
  await live('[role="button"]').filter({ hasText: /^Save note$/ }).click();
  await tid("evidence-note").waitFor();
  check("the note shows under its passage", (await tid("evidence-note").innerText()) === "Your note: The first time I said it out loud");
  await shots("07-memory-page", true);

  // --- removing a passage, but never the last ---
  await live('[role="link"]').filter({ hasText: /^Remove$/ }).nth(1).click();
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="evidence"]')].filter((node) => !node.closest("[inert]")).length === 1);
  check("one passage is removed", (await tid("evidence").count()) === 1);
  check("the last passage offers no Remove", (await live('[role="link"]').filter({ hasText: /^Remove$/ }).count()) === 0);
  const memoryId = Number(page.url().match(/memories\/(\d+)/)[1]);
  const only = (await api(`/api/memories/${memoryId}`)).json.evidence[0].id;
  const refused = await api(`/api/memories/${memoryId}/evidence/${only}`, "DELETE");
  check("and the journal refuses to remove it", refused.status === 409 && refused.json.message === "A core memory needs at least one passage. Add another before removing this one, or archive the memory.", JSON.stringify(refused));

  // --- archive and bring back ---
  await live('[role="link"]').filter({ hasText: /^Archive$/ }).click();
  await page.getByText("This core memory is archived.", { exact: false }).waitFor();
  check("archived: the level is Archive, the passages are kept", /^Archive\. Archived by you\./.test(await tid("memory-level").innerText()) && (await tid("evidence").count()) === 1, await tid("memory-level").innerText());
  await shots("08-archived");
  await live('[role="link"]').filter({ hasText: /^Back to core memories$/ }).click();
  await page.getByRole("heading", { name: "Core memories" }).waitFor();
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="memory-statement"]')].filter((node) => !node.closest("[inert]")).length === 1);
  check("it leaves the list, reachable at the bottom", (await tid("show-archived").innerText()) === "One archived");
  await tid("show-archived").click();
  await tid("memory-row").filter({ hasText: "I keep coming back to sailing" }).click();
  await tid("memory-title").filter({ hasText: "I keep coming back to sailing" }).waitFor();
  await live('[role="link"]').filter({ hasText: /^Bring it back$/ }).click();
  await page.waitForFunction(() => /^Defining\. Brought back by you\./.test(document.querySelector('[data-testid="memory-level"]:not([inert] *)')?.innerText ?? ""));
  check("brought back at the level it had", true);

  // --- an accepted goal appears in the list ---
  await page.goto(`${BASE}/inbox`);
  await page.getByRole("button", { name: "Accept: Learn to sail properly" }).click();
  await live('[role="link"]').filter({ hasText: /^Open the core memory$/ }).waitFor();
  check("the accepted goal links to its core memory", true);
  await live('[role="link"]').filter({ hasText: /^Open the core memory$/ }).click();
  await tid("memory-title").filter({ hasText: "Learn to sail properly" }).waitFor();
  check("the goal's page says where it came from and stands on its passage", (await page.getByText("Kept when you accepted it as a goal in the inbox.").count()) >= 1 && (await tid("evidence-quote").innerText()) === "I really want to learn to sail properly.");
  check("at Active, marked by you", /^Active\. Marked by you\./.test(await tid("memory-level").innerText()));

  // A goal kept before levels were set by hand sits at 1, Passing: its level can still be chosen.
  execFileSync("psql", ["-q", "-d", process.env.SEED_DB, "-c", "UPDATE core_memories SET level = 1 WHERE statement = 'Learn to sail properly'"], { stdio: ["ignore", "ignore", "inherit"] });
  await page.reload();
  await tid("memory-title").filter({ hasText: "Learn to sail properly" }).waitFor();
  check("a memory at Passing offers the three levels, none of them chosen", (await live('[role="radiogroup"][aria-label="Level"] [role="radio"]').count()) === 3 && (await live('[role="radiogroup"][aria-label="Level"] [role="radio"][aria-checked="true"]').count()) === 0);
  await live('[role="radio"][aria-label="Background"]').click();
  await page.waitForFunction(() => /^Background\. Set by you\./.test(document.querySelector('[data-testid="memory-level"]:not([inert] *)')?.innerText ?? ""));
  check("and one tap sets it", true);

  // Quick taps on the level go one at a time: what shows is what was stored last.
  await live('[role="radio"][aria-label="Defining"]').evaluate((defining) => {
    defining.click();
    document.querySelector('[role="radio"][aria-label="Active"]:not([inert] *)').click();
  });
  await page.waitForFunction(() => /^Active\. Set by you\./.test(document.querySelector('[data-testid="memory-level"]:not([inert] *)')?.innerText ?? ""));
  const stored = (await api(`/api/memories/${Number(page.url().match(/memories\/(\d+)/)[1])}`)).json.memory.level_name;
  check("two quick level taps end on the second, on screen and in the journal", stored === "Active", stored);

  // A half-typed edit survives opening the passage and coming back.
  await live('[role="link"]').filter({ hasText: /^Edit$/ }).click();
  await live('[aria-label="What to remember"]').fill("Learn to sail, prop");
  await tid("evidence-quote").first().click();
  await tid("moment-target").waitFor();
  await page.goBack();
  await tid("memory-title").filter({ hasText: "Learn to sail properly" }).waitFor();
  check("a half-typed edit is still there after visiting the entry", (await live('[aria-label="What to remember"]').inputValue()) === "Learn to sail, prop");
  await live('[role="button"]').filter({ hasText: /^Cancel$/ }).click();
  await live('[role="link"]').filter({ hasText: /^Back to core memories$/ }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="memory-statement"]')].filter((node) => !node.closest("[inert]")).length === 3);
  check("and is in the list like any other", (await tid("memory-statement").allInnerTexts()).includes("Learn to sail properly"), JSON.stringify(await tid("memory-statement").allInnerTexts()));

  // --- wide: the rail ---
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto(`${BASE}/today`);
  await tid("today-date").waitFor();
  const rail = (await page.getByRole("navigation").getByRole("link").allInnerTexts()).map((t) => t.replace(/\s*\d+$/, "").trim());
  check("the wide rail has Core memories", rail.join(", ") === "Capture, Today, Inbox, Tracks, Timeline, People, Core memories, Search, Settings", JSON.stringify(rail));
  await nav("Core memories").click();
  await page.getByRole("heading", { name: "Core memories" }).waitFor();
  check("and the rail item opens the list, marked as the current place", (await nav("Core memories").getAttribute("aria-current")) === "page");
  await shots("09-wide-list");
  await tid("memory-row").filter({ hasText: "I keep coming back to sailing" }).click();
  await tid("memory-title").filter({ hasText: "I keep coming back to sailing" }).waitFor();
  await shots("10-wide-memory", true);
  await page.goto(`${BASE}/entries/2`);
  await tid("moment-memories").waitFor();
  await shots("11-wide-entry");

  // --- no connection ---
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${BASE}/entries/12`);
  await tid("moment-text").first().waitFor();
  await context.setOffline(true);
  await live('[aria-label="Remember this passage"]').click();
  await live('[aria-label="What to remember"]').fill("Lisbon keeps coming up");
  await live('[role="radio"][aria-label="Pattern"]').click();
  await live('[role="button"]').filter({ hasText: /^Save$/ }).click();
  await live('[role="alert"]').waitFor();
  check("saving with no connection says plainly that nothing was changed", /Can't reach the journal, so nothing was changed/.test(await live('[role="alert"]').innerText()), await live('[role="alert"]').innerText());
  await shots("12-offline-save");
  await nav("Today").click();
  await tid("today-date").waitFor().catch(() => undefined);
  await live('[role="link"]').filter({ hasText: /^Core memories$/ }).click();
  await page.getByText(/^No connection\. Your core memories will load when you're back online\.$/).waitFor();
  check("the list with no connection is one line, not an error wall", (await live('[role="alert"]').count()) === 0);
  await shots("13-offline-list");
  await context.setOffline(false);

  // The archived ones, when they cannot load: the same one line, not an empty section.
  const invoice = (await api("/api/memories")).json.memories.find((memory) => memory.statement === "Sent the invoice to the client");
  await api(`/api/memories/${invoice.id}`, "PATCH", { archived: true });
  await nav("Timeline").click();
  await live('[role="link"]').filter({ hasText: /^Core memories$/ }).click();
  await tid("show-archived").waitFor();
  await context.setOffline(true);
  await tid("show-archived").click();
  await page.getByText(/^No connection\. Archived core memories will load when you're back online\.$/).waitFor();
  check("the archived list with no connection says so in one line, and the way to it stays", (await tid("show-archived").count()) === 1);
  await context.setOffline(false);

  const unexpected = errors.filter((error) => !/ERR_INTERNET_DISCONNECTED|Failed to fetch|409 \(Conflict\)/.test(error));
  console.log(unexpected.length ? "ERRORS:\n" + unexpected.join("\n") : "no unexpected console errors");
  console.log(failures ? `${failures} check(s) failed` : "all checks passed");
  await browser.close();
  process.exit(failures || unexpected.length ? 1 : 0);
})().catch(async (error) => {
  console.error("FAILED:", error.message.split("\n").slice(0, 8).join("\n"));
  if (current) {
    console.error("AT:", current.url());
    if (SHOTS) await current.screenshot({ path: path.join(SHOTS, "cm-failure.png") }).catch(() => undefined);
  }
  process.exit(1);
});
