// Quick look at whatever screen comes up first. Usage:
//   BASE=http://localhost:3300 SHOTS=/tmp/shots node apps/app/e2e/smoke.cjs
const { chromium } = require("playwright");
const path = require("node:path");

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const problems = [];
  page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
  page.on("console", (message) => message.type() === "error" && problems.push(`console: ${message.text()}`));
  await page.goto(process.env.BASE || "http://localhost:3300");
  await page.waitForTimeout(2500);
  await page.screenshot({ path: path.join(process.env.SHOTS || ".", "smoke.png") });
  console.log((await page.locator("body").innerText()).slice(0, 400));
  console.log(problems.length ? problems.join("\n") : "no console errors");
  await browser.close();
})();
