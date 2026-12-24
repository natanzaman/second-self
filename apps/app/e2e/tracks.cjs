// Walks Tracks in Chromium against the real built API with an empty journal:
// the new tab (and Search moving to the top of Timeline), making one track of
// each shape by hand, ticking, slipping and counting today, a track's page
// (its month, a day marked, cleared and noted, an edit, pause and resume), a
// goal's page (a step added and ticked), the Tracks block on Today, the wide
// rail, and the tab in two other looks.
//
//   E2E_DB=second_self_tracks_e2e E2E_PORT=3340 apps/app/e2e/run.sh tracks.cjs
//
// With SHOTS set (run.sh sets it), it photographs each step; SCALE=2 for sharper ones.
const { chromium } = require("playwright");
const crypto = require("node:crypto");
const path = require("node:path");

const BASE = process.env.BASE || "http://localhost:3300";
const SHOTS = process.env.SHOTS;
const SCALE = Number(process.env.SCALE || 1);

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

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

(async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: SCALE, colorScheme: "dark", timezoneId: "Europe/Lisbon" });
  const page = await context.newPage();
  current = page;
  const errors = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => message.type() === "error" && errors.push(`console: ${message.text()}`));
  page.on("dialog", (dialog) => dialog.accept());
  const shot = (name) => (SHOTS ? page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: false }) : Promise.resolve());
  const fullShot = (name) => (SHOTS ? page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true }) : Promise.resolve());
  // The places stay mounted when you leave them (inert, underneath), so things are looked up in the live screen only.
  const live = (selector) => page.locator(`${selector}:not([inert] *)`);
  const tid = (id) => live(`[data-testid="${id}"]`);
  const role = (kind, name) => live(`[role="${kind}"][aria-label="${name}"]`);
  const button = (text) => live('[role="button"]').filter({ hasText: new RegExp(`^${text}$`) });
  const field = (label) => live(`[aria-label="${label}"]`);
  const nav = (name) => page.getByRole("navigation").getByRole("link", { name: new RegExp(`^${name}`) });
  const card = (title) => tid("track-card").filter({ has: page.locator(`[data-testid="track-title"]`, { hasText: new RegExp(`^${title}$`) }) });
  // A change made elsewhere (another device), straight to the journal.
  const apiCall = (method, url, body) =>
    page.evaluate(
      async ([method, url, body]) => {
        const session = await fetch("/api/session").then((r) => r.json());
        const response = await fetch(url, { method, headers: { "Content-Type": "application/json", "X-CSRF-Token": session.csrf_token }, body: body ? JSON.stringify(body) : undefined });
        return response.json();
      },
      [method, url, body],
    );
  const trackId = (title) => page.evaluate((title) => fetch("/api/tracks?status=all").then((r) => r.json()).then((body) => body.tracks.find((t) => t.title === title).id), title);
  // The browser tab hidden and shown again, as when the app goes to the background and comes back.
  const showAgain = (on = page) =>
    on.evaluate(() => {
      for (const state of ["hidden", "visible"]) {
        Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
      }
    });

  // --- the owner, through the app ---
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
  await page.waitForFunction(() => fetch("/api/session").then((response) => response.json()).then((session) => session.user?.time_zone === "Europe/Lisbon"), null, { timeout: 10000 }).catch(() => undefined);

  // --- navigation ---
  const tabs = (await page.getByRole("navigation").getByRole("link").allInnerTexts()).map((t) => t.trim());
  check("phone tabs are Capture, Today, Tracks, Timeline, People", tabs.join(", ") === "Capture, Today, Tracks, Timeline, People", JSON.stringify(tabs));
  await nav("Timeline").click();
  await live('[role="link"]').filter({ hasText: /^Search$/ }).click();
  await page.getByLabel("Search your journal").waitFor();
  check("Search is reached from the top of Timeline, which stays the tab you are under", (await nav("Timeline").getAttribute("aria-current")) === "page");

  // --- the empty tab ---
  await nav("Tracks").click();
  await tid("tracks-empty").waitFor();
  const empty = await tid("tracks-empty").innerText();
  check("the empty tab says the four shapes, one line each, and offers to make one", ["Every day.", "Certain days.", "Stop doing.", "Goal."].every((name) => empty.includes(name)) && (await button("Make a track").count()) === 1, empty.replace(/\n/g, " | "));
  await shot("tracks-01-empty");

  // --- making one of each shape ---
  async function makeTrack(title, shape, setup) {
    await tid("new-track").click();
    await tid("track-form").waitFor();
    await field("What").fill(title);
    await role("radio", shape).click();
    if (setup) await setup();
    await button("Start tracking").click();
    await card(title).or(tid("goal-card").filter({ hasText: title })).first().waitFor();
  }

  await makeTrack("Read 10 pages", "Every day", async () => {
    await role("button", "+ New group").click();
    await field("New group").fill("Mind");
    await button("Add group").click();
    await role("radio", "Mind").and(live('[aria-checked="true"]')).waitFor();
    await page.getByRole("switch", { name: "Nudge me" }).click();
    await field("Nudge at").fill("22:00");
    await field("When").fill("After my morning coffee");
    if (SHOTS) await fullShot("tracks-02-new-form");
    await shot("tracks-02-new");
  });
  check("a daily track is made, with a new group made on the way", (await role("radio", "Mind").count()) === 1);

  await makeTrack("Drink water", "Every day", async () => {
    await role("button", "+ New group").click();
    await field("New group").fill("Health");
    // Two quick taps (or Enter and a tap) while the first is still on its way make one group.
    await button("Add group").dblclick();
    await role("radio", "Health").and(live('[aria-checked="true"]')).waitFor();
    await page.waitForTimeout(300);
    const healths = await page.evaluate(() => fetch("/api/track-groups").then((r) => r.json()).then((body) => body.groups.filter((g) => g.name === "Health").length));
    check("a group added with two quick taps is made once", healths === 1 && (await role("radio", "Health").count()) === 1, String(healths));
    await page.getByRole("switch", { name: "Count an amount" }).click();
    await field("A day").fill("8");
    await field("Unit (optional)").fill("glasses");
  });
  check("a counted daily track says its amount", (await card("Drink water").innerText()).includes("8 glasses a day"));

  check("a card shows the track's cue under its title", (await card("Read 10 pages").locator('[data-testid="track-cue"]').innerText()) === "After my morning coffee" && (await card("Drink water").locator('[data-testid="track-cue"]').count()) === 0);

  await makeTrack("No phone in bed", "Stop doing", async () => {
    check("a stop-doing track is asked what to do instead", (await field("Instead").getAttribute("placeholder")) === "When I want one, I ..." && (await field("When").count()) === 0);
    await field("Instead").fill("When I want it, I read a page of my book");
    await shot("tracks-02-instead");
  });
  // Its run counts today, the same way its best run does: started today is one day, best one.
  check("an avoid track counts its run beside its best", /1\s*day without a slip · best 1/.test(await card("No phone in bed").innerText()), (await card("No phone in bed").innerText()).replace(/\n/g, " | "));

  const todayName = WEEKDAYS[await page.evaluate(() => new Date().getDay())];
  await makeTrack("Gym", "Certain days", async () => {
    const box = role("checkbox", todayName);
    if ((await box.getAttribute("aria-checked")) !== "true") await box.click();
  });
  check("a weekly track on set days shows this week's strip", (await card("Gym").innerText()).includes("This week 0 of"));

  await makeTrack("Run a half marathon", "Goal", async () => {
    await field("By when (optional)").fill("2027-04-12");
    check("a goal has no cue field", (await field("When").count()) + (await field("Instead").count()) === 0);
  });
  check("a goal is listed under Goals with its days left", /days left/.test(await tid("goal-card").innerText()), (await tid("goal-card").innerText()).replace(/\n/g, " | "));

  // --- marking today ---
  const label = async () => (await live('[role="heading"]').filter({ hasText: /^Today ·/ }).innerText()).trim();
  check("today's section counts what is kept", /^Today · 0 of 4 kept$/i.test(await label()), await label());
  await role("checkbox", "Mark kept today: Read 10 pages").click();
  await role("checkbox", "Kept today, undo: Read 10 pages").waitFor();
  check("a tick marks today kept and updates in place", /1 day streak/.test(await card("Read 10 pages").innerText()) && /^Today · 1 of 4 kept$/i.test(await label()), await label());

  const amount = async () => (await card("Drink water").locator('[data-testid="track-amount"]').innerText()).trim();
  for (const expected of ["1", "2", "3"]) {
    await role("button", "One more: Drink water").click();
    await page.waitForFunction((value) => document.querySelector('[data-testid="track-amount"]')?.textContent?.startsWith(value), expected);
  }
  check("one more counts up", (await amount()).startsWith("3 of 8 glasses"), await amount());
  await role("button", "Type today's amount: Drink water").click();
  await field("Today's amount: Drink water").fill("8");
  await field("Today's amount: Drink water").press("Enter");
  await role("checkbox", "Kept today, undo: Drink water").waitFor();
  check("typing the amount that reaches the target keeps the day", true);

  await role("button", "Slipped today: No phone in bed").click();
  await role("link", "Undo the slip: No phone in bed").waitFor();
  check("a slip is marked in one tap and can be undone", /Slipped today/.test(await card("No phone in bed").innerText()));
  await shot("tracks-03-tab");
  await fullShot("tracks-03-tab-full");
  const red = live('[style*="255, 84, 54"]');
  check("nothing on Tracks is drawn in the recording red", (await red.count()) === 0);

  // --- back to the app: what changed elsewhere shows ---
  // Today's slip undone somewhere else (another device), then this tab is hidden and shown again.
  const avoidId = await trackId("No phone in bed");
  const serverToday = await page.evaluate(() => fetch("/api/tracks").then((r) => r.json()).then((body) => body.tracks[0].stats.today));
  await apiCall("PUT", `/api/tracks/${avoidId}/days/${serverToday}`, { state: null });
  await showAgain();
  const unslipped = await role("button", "Slipped today: No phone in bed").waitFor({ timeout: 5000 }).then(() => true, () => false);
  check("coming back to the app reloads the Tracks tab", unslipped);
  if (!unslipped) await page.reload();
  await role("button", "Slipped today: No phone in bed").click();
  await role("link", "Undo the slip: No phone in bed").waitFor();

  // --- group filter ---
  await role("radio", "Health").click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="track-card"]:not([inert] *)').length === 1);
  check("the group filter shows that group's tracks", (await card("Drink water").count()) === 1);
  await role("radio", "All").click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="track-card"]:not([inert] *)').length === 4);

  // --- a track's page ---
  await role("link", "Open Read 10 pages").click();
  await tid("track-page-title").waitFor();
  const meta = await tid("track-meta").innerText();
  check("the page says the shape, group, start and nudge", /Every day · Mind · since .* · nudge at 22:00/.test(meta), meta);
  check("the page shows the cue", (await tid("track-cue").innerText()) === "After my morning coffee");
  await shot("tracks-04-page-cue");
  check("three stats cards and a month", (await tid("track-stats").locator(":scope > *").count()) === 3 && (await tid("month").isVisible()));
  await tid("day-cell").first().click();
  await tid("day-panel").waitFor();
  await button("Clear the mark").click();
  await button("Mark kept").waitFor();
  check("a day's mark is cleared from the grid", /0/.test(await tid("track-stats").innerText()));
  await button("Mark kept").click();
  await button("Clear the mark").waitFor();
  await field("Note for this day").fill("On the train home");
  await button("Save note").click();
  await button("Save note").waitFor({ state: "detached" });
  check("a day is marked again from the grid, with a note", true);
  await shot("tracks-04-page");
  await fullShot("tracks-04-page-full");
  const readId = await trackId("Read 10 pages");
  await apiCall("PATCH", `/api/tracks/${readId}`, { title: "Read 15 pages" });
  await showAgain();
  const renamed = await tid("track-page-title").filter({ hasText: "Read 15 pages" }).waitFor({ timeout: 5000 }).then(() => true, () => false);
  check("coming back to the app reloads a track's page", renamed);
  if (!renamed) await page.reload();

  await button("Edit").click();
  await tid("track-form").waitFor();
  await field("What").fill("Read 20 pages");
  await button("Save").click();
  await tid("track-page-title").filter({ hasText: "Read 20 pages" }).waitFor();
  check("an edit renames the track, and leaves its cue", (await tid("track-cue").innerText()) === "After my morning coffee");
  await button("Edit").click();
  await field("When").fill("");
  await button("Save").click();
  await tid("track-cue").waitFor({ state: "detached" });
  check("emptying the field clears the cue", true);
  await button("Edit").click();
  await field("When").fill("After dinner");
  await button("Save").click();
  await tid("track-cue").filter({ hasText: "After dinner" }).waitFor();
  check("a cue is set again from the page", true);
  await button("Pause").click();
  await page.getByText(/^Paused\. Nothing is asked/).waitFor();
  await button("Resume").click();
  await page.getByText(/^Paused\. Nothing is asked/).waitFor({ state: "detached" });
  check("pause and resume", true);

  // --- a goal's page ---
  await live('[role="link"]').filter({ hasText: /^Back to tracks$/ }).click();
  await tid("goal-card").click();
  await tid("goal-progress").waitFor();
  await role("button", "+ Add a step").click();
  await field("Step").fill("Buy proper running shoes");
  await button("Add step").click();
  await tid("step").filter({ hasText: "Buy proper running shoes" }).waitFor();
  await role("checkbox", "Mark as done: Buy proper running shoes").click();
  await role("checkbox", "Mark as not done: Buy proper running shoes").waitFor();
  check("a step is added to a goal and ticked through the task routes", /^1\s*of 1 step/.test((await tid("goal-steps").innerText()).trim()), await tid("goal-steps").innerText());
  await role("button", "+ Add a step").click();
  await field("Step").fill("Run 10k without stopping");
  await button("Add step").click();
  await tid("step").filter({ hasText: "Run 10k without stopping" }).waitFor();
  await shot("tracks-05-goal");

  // --- Today ---
  await nav("Today").click();
  await tid("today-tracks").waitFor();
  const block = await tid("today-tracks").innerText();
  check("Today has a Tracks block with today's tracks", ["Read 20 pages", "Drink water", "No phone in bed", "Gym"].every((title) => block.includes(title)) && /Tracks · 2 of 4/i.test(block), block.replace(/\n/g, " | "));
  check("Today's block shows the cues", block.includes("After dinner") && block.includes("When I want it, I read a page of my book"));
  await role("checkbox", "Mark kept today: Gym").click();
  await role("checkbox", "Kept today, undo: Gym").waitFor();
  check("one tap on Today ticks a track", /Tracks · 3 of 4/i.test(await tid("today-tracks").innerText()));
  await shot("tracks-06-today");
  const gymId = await trackId("Gym");
  await apiCall("PUT", `/api/tracks/${gymId}/days/${serverToday}`, { state: null });
  await showAgain();
  const untickedToday = await role("checkbox", "Mark kept today: Gym").waitFor({ timeout: 5000 }).then(() => true, () => false);
  check("coming back to the app reloads Today's tracks", untickedToday);
  if (!untickedToday) await page.reload();
  await role("checkbox", "Mark kept today: Gym").click();
  await role("checkbox", "Kept today, undo: Gym").waitFor();
  await nav("Tracks").click();
  await role("checkbox", "Kept today, undo: Gym").waitFor();
  check("the Tracks tab shows what was ticked on Today", true);

  // --- a phone whose clock is weeks ahead of the journal (another month, another day) ---
  {
    const ahead = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: SCALE, colorScheme: "dark", timezoneId: "Europe/Lisbon", storageState: await context.storageState() });
    await ahead.clock.setFixedTime(new Date(Date.parse(`${serverToday}T12:00:00Z`) + 40 * 86_400_000));
    const other = await ahead.newPage();
    current = other;
    other.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
    other.on("console", (message) => message.type() === "error" && errors.push(`console: ${message.text()}`));
    const otherLive = (selector) => other.locator(`${selector}:not([inert] *)`);

    // The timeline can't load: Search is still there to reach.
    await other.route("**/api/entries?*", (route) => route.abort("internetdisconnected"));
    await other.goto(`${BASE}/timeline`);
    await otherLive('[role="link"]').filter({ hasText: /^Search$/ }).waitFor({ timeout: 8000 }).catch(() => undefined);
    check("Search is reachable when the timeline can't load", (await otherLive('[role="link"]').filter({ hasText: /^Search$/ }).count()) === 1);
    await other.unroute("**/api/entries?*");

    // The month shown is the journal's, not the phone's.
    await other.goto(`${BASE}/tracks/${readId}`);
    await otherLive('[data-testid="month-title"]').waitFor();
    const expectedMonth = await other.evaluate((day) => new Date(`${day.slice(0, 7)}-01T12:00:00`).toLocaleDateString(undefined, { month: "long", year: "numeric" }), serverToday);
    const shownMonth = (await otherLive('[data-testid="month-title"]').innerText()).trim();
    check("a track's page opens on the journal's month", shownMonth === expectedMonth, `${shownMonth} / ${expectedMonth}`);

    // Marking today from it marks the journal's today, once it has checked.
    await other.goto(`${BASE}/tracks`);
    await otherLive('[role="link"][aria-label="Undo the slip: No phone in bed"]').click();
    await otherLive('[role="button"][aria-label="Slipped today: No phone in bed"]').waitFor();
    const stateNow = await other.evaluate((id) => fetch(`/api/tracks/${id}`).then((r) => r.json()).then((body) => body.track.stats.today_state), avoidId);
    check("a phone whose day differs from the journal's still marks the journal's today", stateNow === "kept", String(stateNow));

    // An avoid track's page counts the run beside the best, as its card does.
    await other.goto(`${BASE}/tracks/${avoidId}`);
    await otherLive('[data-testid="track-stats"]').waitFor();
    const avoidStats = (await otherLive('[data-testid="track-stats"]').innerText()).replace(/\n/g, " ");
    check("an avoid track's page shows its run and its best", /1\s*day without a slip/.test(avoidStats) && /1\s*best run/.test(avoidStats), avoidStats);
    await ahead.close();
    current = page;
  }

  // --- wide ---
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto(`${BASE}/tracks`);
  await card("Gym").waitFor();
  const rail = (await page.getByRole("navigation").getByRole("link").allInnerTexts()).map((t) => t.replace(/\s*\d+$/, "").trim());
  check("the wide rail gains Tracks and keeps Search", rail.join(", ") === "Capture, Today, Inbox, Tracks, Timeline, Look back, People, Core memories, Search, Settings", JSON.stringify(rail));
  await shot("tracks-07-wide");
  await page.setViewportSize({ width: 390, height: 844 });

  // --- other looks ---
  for (const look of ["Black Notebook", "Front Page"]) {
    await page.goto(`${BASE}/settings`);
    await role("radio", look).click();
    await role("radio", look).and(live('[aria-checked="true"]')).waitFor();
    await page.waitForTimeout(500);
    await nav("Tracks").click();
    await card("Gym").waitFor();
    const cards = await tid("track-card").count();
    check(`in ${look}, the Tracks tab renders its cards`, cards === 4, String(cards));
    await shot(`tracks-08-${look.toLowerCase().replace(/ /g, "-")}`);
  }

  const unexpected = errors.filter((error) => !/ERR_INTERNET_DISCONNECTED|Failed to fetch/.test(error));
  console.log(unexpected.length ? "ERRORS:\n" + unexpected.join("\n") : "no unexpected console errors");
  console.log(failures ? `${failures} check(s) failed` : "all checks passed");
  await browser.close();
  process.exit(failures || unexpected.length ? 1 : 0);
})().catch(async (error) => {
  console.error("FAILED:", error.message.split("\n").slice(0, 8).join("\n"));
  if (current) {
    console.error("AT:", current.url());
    if (SHOTS) await current.screenshot({ path: path.join(SHOTS, "tracks-failure.png") }).catch(() => undefined);
  }
  process.exit(1);
});
