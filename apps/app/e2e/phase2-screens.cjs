// Walks the phase 2 screens (Today, Inbox, People, the entry additions and the
// navigation) in Chromium against the stand-in API in standin.cjs. It checks
// the screens and their wording, not the backend: no models run and nothing is
// stored. The journey against the real API is phase2-journey.cjs.
//
//   node apps/app/e2e/standin.cjs &
//   SHOTS=<dir> BASE=http://localhost:8400 node apps/app/e2e/phase2-screens.cjs
const { chromium } = require("playwright");
const path = require("node:path");

const BASE = process.env.BASE || "http://localhost:8400";
const SHOTS = process.env.SHOTS;
const SCALE = Number(process.env.SCALE || 1);

const log = (...args) => console.log("•", ...args);
let failures = 0;
let current = null;
function check(what, ok, detail = "") {
  if (!ok) failures += 1;
  console.log(ok ? "✓" : "✗", what, detail);
}

(async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: SCALE, colorScheme: process.env.SCHEME || "light" });
  const page = await context.newPage();
  current = page;
  const errors = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => message.type() === "error" && errors.push(`console: ${message.text()}`));
  const shot = (name, target = page) => (SHOTS ? target.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: false }) : Promise.resolve());
  const nav = (name) => page.getByRole("navigation").getByRole("link", { name: new RegExp(`^${name}`) });
  // The places stay mounted when you leave them (inert, underneath), so things are looked up in the live screen only.
  const tid = (id) => page.locator(`[data-testid="${id}"]:not([inert] *)`);
  const liveLink = (name) => page.locator('[role="link"]:not([inert] *)').filter({ hasText: new RegExp(`^${name}$`) });

  // --- navigation on a phone ---
  await page.goto(BASE);
  await page.getByRole("button", { name: "Start recording" }).waitFor();
  const tabs = await page.getByRole("navigation").getByRole("link").allInnerTexts();
  check("phone tabs are Capture, Today, Timeline, People, Search", tabs.map((t) => t.replace(/\s*\d+$/, "").trim()).join(", ") === "Capture, Today, Timeline, People, Search", JSON.stringify(tabs));
  check("the Today tab carries the inbox count", /7/.test(tabs[1]), tabs[1]);
  check("Capture has a Settings link at the top", (await page.getByRole("link", { name: "Settings" }).count()) === 1);
  await shot("p2-01-capture");

  // --- Today ---
  await nav("Today").click();
  await page.getByText("Your plan for today").waitFor();
  check("the plan shows both lines with their quotes", (await page.getByLabel("Your plan for today").getByTestId("suggestion").count()) === 2 && (await page.getByLabel("Your plan for today").getByTestId("quote").count()) === 2);
  check("one button confirms the whole plan", (await page.getByRole("button", { name: "Confirm the plan, 2 things" }).count()) === 1);
  check("the other suggestions are pointed to", await page.getByText("5 suggestions are waiting in the inbox.").isVisible());
  check("the journal-marked task says so", await tid("from-journal").first().isVisible(), await tid("from-journal").first().innerText());
  await shot("p2-02-today-morning");
  await page.screenshot({ path: SHOTS ? path.join(SHOTS, "p2-02-today-morning-full.png") : undefined, fullPage: true }).catch(() => undefined);

  await page.getByRole("button", { name: "Confirm the plan, 2 things" }).click();
  await page.getByText("Your plan for today").waitFor({ state: "detached" });
  const schedule = await tid("schedule-item").allInnerTexts();
  check("the confirmed plan is on the schedule, timed items first, then parts of the day", schedule.length === 4 && /Standup/.test(schedule[0]) && /Lunch with Aviv/.test(schedule[1]) && /Finish the budget draft/.test(schedule[2]) && /Run by the river/.test(schedule[3]), JSON.stringify(schedule.map((s) => s.split("\n").slice(0, 2).join(" | "))));

  await page.getByRole("link", { name: "Done: Standup" }).click();
  await page.getByRole("link", { name: "Undo: Standup" }).waitFor();
  check("a schedule item is done in one tap and can be undone", true);
  await page.getByRole("link", { name: "Undo: Standup" }).click();
  await page.getByRole("link", { name: "Done: Standup" }).waitFor();

  await page.getByRole("checkbox", { name: "Mark as done: Book the dentist" }).click();
  await page.getByRole("checkbox", { name: "Mark as not done: Book the dentist" }).waitFor();
  check("a task is done in one tap", true);
  await page.getByRole("checkbox", { name: "Mark as not done: Book the dentist" }).click();
  await page.getByRole("checkbox", { name: "Mark as done: Book the dentist" }).waitFor();

  await page.getByRole("link", { name: "Undo: Send the invoice to the client" }).click();
  await page.getByRole("checkbox", { name: "Mark as done: Send the invoice to the client" }).waitFor();
  check("what the journal marked done can be undone", (await tid("from-journal").count()) === 0);

  await page.getByRole("link", { name: "Got it: Water the plants" }).click();
  await page.getByRole("link", { name: "Got it: Water the plants" }).waitFor({ state: "detached" });
  check("a reminder that nudged is answered in one tap", true);

  await page.getByRole("button", { name: "Add a task" }).click();
  await page.getByLabel("Task", { exact: true }).fill("Renew the passport");
  await page.getByRole("button", { name: "Add task" }).click();
  await page.getByRole("checkbox", { name: "Mark as done: Renew the passport" }).waitFor();
  await page.getByRole("button", { name: "Add a reminder" }).click();
  await page.getByLabel("Remind me to").fill("Take the bread out");
  await page.getByLabel("Time", { exact: true }).fill("16:15");
  await page.getByRole("button", { name: "Add reminder" }).click();
  await tid("reminder").filter({ hasText: "Take the bread out" }).waitFor();
  await page.getByRole("button", { name: "Add to the schedule" }).click();
  await page.getByLabel("What").fill("Dentist");
  await page.getByLabel("Starts").fill("15:00");
  await page.getByRole("button", { name: "Add to the schedule" }).click();
  await tid("schedule-item").filter({ hasText: "Dentist" }).waitFor();
  check("a task, a reminder and a schedule item can be added by hand", true, (await tid("reminder").filter({ hasText: "Take the bread out" }).innerText()).split("\n")[0]);
  await shot("p2-03-today-day");
  const red = page.locator('[style*="232, 69, 44"]:not([inert] *), [style*="255, 90, 61"]:not([inert] *)');
  check("nothing on Today is coloured as a warning", (await red.count()) === 0, (await red.count()) ? await red.first().evaluate((el) => el.outerHTML.slice(0, 200)) : "");

  // --- Inbox ---
  await page.getByRole("link", { name: /^Inbox, 5 waiting/ }).click();
  await page.getByRole("heading", { name: "Inbox" }).waitFor();
  check("the inbox lists what is pending, each with its quote where there is one", (await tid("suggestion").count()) === 5 && (await tid("quote").count()) === 4);
  check("on a phone the inbox sits under Today", (await nav("Today").getAttribute("aria-current")) === "page");
  await shot("p2-04-inbox");

  await page.getByRole("button", { name: "Accept: Email the landlord about the heating" }).click();
  await page.getByText("Added to your tasks").waitFor();
  check("accept: the task is made and says so, with an undo", (await page.getByRole("link", { name: "Undo the decision on: Email the landlord about the heating" }).count()) === 1);

  await page.getByRole("button", { name: "Edit: Call your sister" }).click();
  await page.getByLabel("What").fill("Call Dana");
  await page.getByLabel("Time", { exact: true }).fill("19:30");
  await shot("p2-05-inbox-edit");
  await page.getByRole("button", { name: "Accept with these changes" }).click();
  await page.getByText("Reminder set, with your changes").waitFor();
  check("edit: accepted with the changes", await tid("suggestion-title").filter({ hasText: "Call Dana" }).isVisible());

  await page.getByRole("link", { name: "Dismiss: Learn to sail properly" }).click();
  await page.getByText("Dismissed").waitFor();
  check("dismiss: says so, with an undo", true);

  await page.getByRole("button", { name: "Yes, the same person" }).click();
  await page.getByText("You answered: Yes, the same person").waitFor();
  await page.getByRole("button", { name: "Still planning to" }).click();
  await page.getByText("You answered: Still planning to").waitFor();
  check("questions and check-ins are answered with their own buttons", true);
  check("the count on the Today tab is gone once nothing is pending", !/\d/.test(await nav("Today").innerText()), await nav("Today").innerText());
  await page.getByText("That's everything.").waitFor();

  await page.getByRole("link", { name: "Undo the decision on: Learn to sail properly" }).click();
  await page.getByRole("button", { name: "Accept: Learn to sail properly" }).waitFor();
  check("undo brings a suggestion back to pending", /1/.test(await nav("Today").innerText()), await nav("Today").innerText());

  await page.getByRole("button", { name: "Decisions you've made" }).click();
  await tid("suggestion-outcome").first().waitFor();
  check("earlier decisions can be looked at", (await tid("suggestion-outcome").count()) >= 4);
  await shot("p2-06-inbox-decided");

  await nav("Today").click();
  await tid("task").filter({ hasText: "Email the landlord about the heating" }).waitFor({ state: "detached" }).catch(() => undefined);
  await tid("reminder").filter({ hasText: "Call Dana" }).waitFor();
  check("the accepted reminder is on Today", true);

  // --- People ---
  await nav("People").click();
  await page.getByRole("heading", { name: "People" }).waitFor();
  await tid("entity-row").first().waitFor();
  const people = await tid("entity-name").allInnerTexts();
  check("people are listed, most recently mentioned first", people.join(", ") === "Aviv, Dana, Dana Levi", people.join(", "));
  await shot("p2-07-people");
  await page.getByRole("radio", { name: "Interests" }).click();
  await tid("entity-name").filter({ hasText: "Sailing" }).waitFor();
  check("the kind filter switches the list and its title", await page.getByRole("heading", { name: "Interests" }).isVisible());
  await page.getByRole("radio", { name: "People" }).click();
  await page.getByLabel("Find by name").fill("levi");
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="entity-row"]:not([inert] *)').length === 1);
  check("search narrows by name", (await tid("entity-name").innerText()) === "Dana Levi");
  await page.getByLabel("Find by name").fill("");
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="entity-row"]:not([inert] *)').length === 3);

  await tid("entity-row").filter({ hasText: "Dana" }).first().click();
  await tid("sheet-name").waitFor();
  await tid("mention").first().waitFor();
  check("the sheet has the summary, the months strip and who they come up with", (await tid("sheet-summary").isVisible()) && (await tid("months").isVisible()) && (await tid("related").count()) === 2);
  check("what you have said is shown as quotes, paged", (await tid("mention").count()) === 5);
  await shot("p2-08-sheet");
  await page.getByRole("button", { name: "Show earlier passages" }).click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="mention"]:not([inert] *)').length === 9);
  check("earlier passages load", true);

  await page.getByRole("link", { name: "Edit", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("Dana R.");
  await page.getByLabel("Other names you use").fill("my sister, Dani");
  await page.getByRole("button", { name: "Save" }).click();
  await tid("sheet-name").filter({ hasText: "Dana R." }).waitFor();
  check("rename and other names are saved", await page.getByText("Also called my sister, Dani.").isVisible());

  await tid("mention").first().click();
  await tid("moment-target").waitFor();
  check("a quote opens the entry at that moment", /\/entries\/2\?moment=21/.test(page.url()), page.url());

  // --- the entry ---
  check("the moment lists who it mentions and what was found in it", (await page.getByRole("link", { name: "Open the sheet for Dana R." }).count()) === 1 && (await tid("found-item").count()) === 2, JSON.stringify(await tid("found-item").allInnerTexts()));
  check("suggestions still pending from the entry are listed with the way to the inbox", (await tid("entry-suggestion").count()) === 1 && (await page.getByRole("link", { name: "Open the inbox" }).count()) === 1);
  await page.getByRole("button", { name: "What the AI did with this entry" }).click();
  await tid("run").first().waitFor();
  check("the new passes are named in plain words", (await page.getByText("Find people, plans and things done").isVisible()) && (await page.getByText("Suggest tasks, reminders and plans").isVisible()));
  await tid("found").scrollIntoViewIfNeeded();
  await shot("p2-09-entry");

  // --- merge and archive ---
  await nav("People").click();
  await tid("entity-row").filter({ hasText: "Dana Levi" }).click();
  await tid("sheet-name").filter({ hasText: "Dana Levi" }).waitFor();
  await page.getByRole("link", { name: "This is the same as…" }).click();
  await tid("merge-candidate").first().waitFor();
  await page.getByRole("button", { name: "The same as Dana R." }).click();
  const statement = await tid("merge-statement").innerText();
  check("merging says exactly what it will do", /filed under Dana R\./.test(statement) && /Nothing is deleted/.test(statement), statement);
  await shot("p2-10-merge");
  await page.getByRole("button", { name: "Merge into Dana R." }).click();
  await tid("sheet-name").filter({ hasText: "Dana R." }).waitFor();
  check("after merging you are on the surviving sheet, which gained the other name", await page.getByText(/^Came up 10 times.*Also called .*Dana Levi/).isVisible());
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("link", { name: "Archive" }).click();
  await page.getByText("This sheet is archived.").waitFor();
  check("archive keeps the sheet and offers to bring it back", (await page.getByRole("link", { name: "Bring it back" }).count()) === 1);

  // --- settings ---
  await nav("Capture").click();
  const landed = await page.waitForURL((url) => url.pathname === "/", { timeout: 5000 }).then(() => true, () => false);
  check("going to a place from a sheet closes the sheet and lands on the place", landed && (await tid("sheet-name").count()) === 0, page.url());
  await liveLink("Settings").click();
  await page.getByRole("heading", { name: "Settings" }).waitFor();
  check("Settings is reached from the link on Capture and leads back", (await page.getByRole("link", { name: "Back to capture" }).count()) === 1);

  // --- wide ---
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto(`${BASE}/today`);
  await tid("today-date").waitFor();
  const rail = await page.getByRole("navigation").getByRole("link").allInnerTexts();
  check("the wide rail lists Capture, Today, Inbox, Timeline, People, Search, Settings", rail.map((t) => t.replace(/\s*\d+$/, "").trim()).join(", ") === "Capture, Today, Inbox, Timeline, People, Search, Settings", JSON.stringify(rail));
  check("on a wide screen the count sits on Inbox, and the top links are not repeated", /1/.test(rail[2]) && (await liveLink("Settings").count()) === 1, rail[2]);
  await shot("p2-11-wide-today");
  await page.goto(`${BASE}/inbox`);
  await page.getByRole("heading", { name: "Inbox" }).waitFor();
  await shot("p2-12-wide-inbox");

  // --- offline ---
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${BASE}/inbox`);
  await tid("suggestion").first().waitFor();
  await context.setOffline(true);
  await page.getByRole("button", { name: "Accept: Learn to sail properly" }).click();
  await page.getByRole("alert").waitFor();
  check("a decision made with no connection says plainly that nothing was changed", /Can't reach the journal, so nothing was changed/.test(await page.getByRole("alert").innerText()), await page.getByRole("alert").innerText());
  await nav("Today").click();
  await page.getByText(/No connection\. Your day will load/).waitFor();
  check("Today with no connection shows one line, not an error wall", (await page.getByText(/No connection/).count()) === 1);
  await shot("p2-13-offline");
  await context.setOffline(false);

  const unexpected = errors.filter((error) => !/ERR_INTERNET_DISCONNECTED|Failed to fetch/.test(error));
  console.log(unexpected.length ? "ERRORS:\n" + unexpected.join("\n") : "no unexpected console errors");
  console.log(failures ? `${failures} check(s) failed` : "all checks passed");
  await browser.close();
  process.exit(failures || unexpected.length ? 1 : 0);
})().catch(async (error) => {
  console.error("FAILED:", error.message.split("\n").slice(0, 8).join("\n"));
  if (current) {
    console.error("AT:", current.url());
    if (SHOTS) await current.screenshot({ path: path.join(SHOTS, "p2-failure.png") }).catch(() => undefined);
  }
  process.exit(1);
});
