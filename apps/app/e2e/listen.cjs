// Listens back in Chromium against the real built API: three short tones made
// with ffmpeg and uploaded as voice entries, their words written straight into
// the database (no model runs). Proves the second starts after the first ends,
// with the short quiet between, and the third after a jump; then pause, back,
// speed, tapping the words, an expired link, and quiet on leaving.
//
//   E2E_DB=second_self_listen_e2e E2E_PORT=3353 apps/app/e2e/run.sh listen.cjs
//
// With SHOTS set (run.sh sets it), it photographs each step; SCALE=2 for sharper ones.
const { chromium } = require("playwright");
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const BASE = process.env.BASE || "http://localhost:3353";
const SHOTS = process.env.SHOTS;
if (!process.env.SEED_DB) {
  console.error("Run it through apps/app/e2e/run.sh: it needs the real API and SEED_DB.");
  process.exit(1);
}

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
let current = null;
function check(what, ok, detail = "") {
  if (!ok) failures += 1;
  console.log(ok ? "✓" : "✗", what, detail);
}
const psql = (sql) => execFileSync("psql", ["-qAt", "-v", "ON_ERROR_STOP=1", "-d", process.env.SEED_DB, "-c", sql], { encoding: "utf8" }).trim();

const TONES = [
  { pitch: 330, seconds: 5, day: "2026-03-02", label: "the walk home", words: ["The river was high this morning.", "Then I thought of Mira, and of the boat."], starts: [0, 2500] },
  { pitch: 440, seconds: 5, day: "2026-03-09", label: "a decision about the desk", words: ["I am putting the desk under the window.", "The light will be fine."], starts: [0, 2000] },
  { pitch: 550, seconds: 20, day: "2026-04-01", label: "after the concert", words: ["My ears are still ringing.", "She broke a string and nobody took out a phone.", "I would like to learn an instrument badly."], starts: [0, 6000, 12000] },
];

(async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: Number(process.env.SCALE || 1), colorScheme: "dark", locale: "en-GB", timezoneId: "Europe/Lisbon" });
  // What the player does, noted as it happens: the app keeps its one player off the page.
  await context.addInitScript(() => {
    window.heard = [];
    const Real = window.Audio;
    window.Audio = function (...args) {
      const audio = new Real(...args);
      window.player = audio;
      for (const name of ["playing", "ended", "pause", "error"]) audio.addEventListener(name, () => window.heard.push({ name, input: Number(/inputs\/(\d+)/.exec(audio.src)?.[1]), when: performance.now(), at: audio.currentTime }));
      return audio;
    };
  });
  const page = await context.newPage();
  current = page;
  const errors = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => message.type() === "error" && errors.push(`console: ${message.text()} (${message.location().url})`));
  const live = (selector) => page.locator(`${selector}:not([inert] *)`);
  const tid = (id) => live(`[data-testid="${id}"]`);
  const shot = async (name) => {
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `listen-${name}.png`) });
  };
  const heard = () => page.evaluate(() => window.heard);
  const said = () => live('[data-testid="listen-passage"][aria-current="true"]').innerText();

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

  // --- three recordings, uploaded as the app does it ---
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "listen-"));
  const ids = [];
  for (const [index, tone] of TONES.entries()) {
    const file = path.join(dir, `tone-${index}.wav`);
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `sine=frequency=${tone.pitch}:duration=${tone.seconds}`, "-ar", "16000", file]);
    const entry = await page.evaluate(
      async ({ data, day, ms, name }) => {
        const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
        const { csrf_token } = await (await fetch("/api/session")).json();
        const send = async (url, body) => {
          const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf_token }, body: JSON.stringify(body) });
          if (!response.ok) throw new Error(`${url}: ${response.status}`);
          return response.json();
        };
        const up = await send("/api/uploads", { blob: { filename: name, byte_size: bytes.length, content_type: "audio/wav" } });
        const put = await fetch(up.direct_upload.url, { method: "PUT", headers: up.direct_upload.headers, body: bytes });
        if (!put.ok) throw new Error(`upload: ${put.status}`);
        return (await send("/api/entries", { kind: "voice", occurred_on: day, inputs: [{ kind: "audio", signed_id: up.signed_id, duration_ms: ms }] })).entry;
      },
      { data: fs.readFileSync(file).toString("base64"), day: tone.day, ms: tone.seconds * 1000, name: `tone-${index}.wav` },
    );
    ids.push(entry.inputs[0].id);
  }
  fs.rmSync(dir, { recursive: true });
  // The pipeline makes no words without a model; wait until it has given up, then write them.
  for (let tries = 0; tries < 40 && psql("SELECT count(*) FROM entries WHERE status IN ('saved','processing')") !== "0"; tries += 1) await page.waitForTimeout(500);
  console.log("• entries:", psql("SELECT string_agg(status, ', ') FROM entries"), "| copies made:", psql("SELECT count(*) FROM files WHERE role = 'audio_track'"));
  for (const [index, tone] of TONES.entries()) {
    const text = tone.words.join("\n\n");
    let from = 0;
    const segments = tone.words.map((words, n) => {
      const start_char = text.indexOf(words, from);
      from = start_char + words.length;
      return { start_char, end_char: from, start_ms: tone.starts[n], end_ms: tone.starts[n] + 1500 };
    });
    psql(`WITH t AS (INSERT INTO transcripts (entry_id, asset_id, version, source, text, segments) SELECT entry_id, id, 1, 'machine', $$${text}$$, $$${JSON.stringify(segments)}$$ FROM assets WHERE id = ${ids[index]} RETURNING *)
      INSERT INTO moments (entry_id, asset_id, transcript_id, position, start_char, end_char, start_ms, text, label) SELECT entry_id, asset_id, id, 0, 0, length(text), 0, text, $$${tone.label}$$ FROM t`);
  }
  // Chromium has no AAC here, so it plays the originals; a phone and other browsers take the copy.
  psql("DELETE FROM files WHERE role = 'audio_track'");

  // --- choosing ---
  await page.goto(`${BASE}/look-back`);
  await live('[role="link"]').filter({ hasText: /^Listen back$/ }).click();
  await page.waitForURL("**/listen");
  await tid("listen-summary").waitFor();
  check("a month with none says so", (await tid("listen-summary").innerText()) === "No recordings in these days.");
  await live('[role="radio"][aria-label="Two dates"]').click();
  await page.getByLabel("First day to hear").fill("2026-03-01");
  await page.getByLabel("Last day to hear").fill("2026-04-30");
  await tid("listen-player").waitFor();
  check("how many and how long", (await tid("listen-summary").innerText()) === "3 recordings, 30 seconds", await tid("listen-summary").innerText());
  check("it opens on the oldest, quiet", /2 March/.test(await tid("listen-day").innerText()) && (await tid("listen-title").innerText()) === "the walk home" && (await heard()).length === 0, await tid("listen-day").innerText());

  // --- one after another ---
  await tid("listen-play").click();
  await page.waitForTimeout(1200);
  check("the first words are marked", (await said()) === TONES[0].words[0], await said());
  await shot("1-playing");
  await page.waitForTimeout(2200);
  check("then the next words", (await said()) === TONES[0].words[1], await said());
  await page.waitForFunction((id) => window.heard.some((one) => one.name === "playing" && one.input === id), ids[1], { timeout: 10000 });
  const events = await heard();
  const end = events.find((one) => one.name === "ended" && one.input === ids[0]);
  const start = events.find((one) => one.name === "playing" && one.input === ids[1]);
  const quiet = start && end ? Math.round(start.when - end.when) : null;
  check("the second starts by itself after the first ends, with a short quiet between", quiet !== null && end.at > 4.8 && quiet >= 1000 && quiet < 3000, `first ended at ${end?.at.toFixed(2)}s, second began ${quiet} ms later`);
  check("the screen has moved on with it", /9 March/.test(await tid("listen-day").innerText()) && (await tid("listen-place").innerText()) === "2 of 3");
  await shot("2-second");

  // --- the controls ---
  await tid("listen-next").click();
  await page.waitForFunction((id) => window.heard.some((one) => one.name === "playing" && one.input === id), ids[2]);
  check("next plays the third, the last there is", (await tid("listen-place").innerText()) === "3 of 3" && (await tid("listen-next").getAttribute("aria-disabled")) === "true");
  await tid("listen-passage").nth(2).click();
  await page.waitForFunction(() => window.player.currentTime >= 12 && window.player.currentTime < 14);
  await page.waitForTimeout(400);
  check("tapping words goes to them", (await said()) === TONES[2].words[2], await said());
  await tid("listen-back").click();
  await page.waitForTimeout(300);
  check("back 15 seconds stops at the start", await page.evaluate(() => window.player.currentTime < 2));
  await live('[role="radio"][aria-label="1.5×"]').click();
  check("speed", await page.evaluate(() => window.player.playbackRate === 1.5));
  await tid("listen-play").click();
  check("pause", await page.evaluate(() => window.player.paused) && (await tid("listen-play").getAttribute("aria-label")) === "Play");
  await tid("listen-seek").evaluate((input) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "8000");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  check("the line moves it while paused, and the words follow", (await said()) === TONES[2].words[1] && (await tid("listen-at").innerText()) === "0:08", await tid("listen-at").innerText());
  await shot("3-paused");

  // --- a link that ran out while it played ---
  await tid("listen-play").click();
  await page.waitForFunction(() => !window.player.paused && window.player.currentTime > 8.5);
  const before = await page.evaluate(() => {
    window.heard.length = 0;
    const at = window.player.currentTime;
    window.player.dispatchEvent(new Event("error"));
    return at;
  });
  await page.waitForFunction(() => window.heard.some((one) => one.name === "playing"));
  const after = await page.evaluate(() => ({ at: window.player.currentTime, rate: window.player.playbackRate }));
  check("a failed link is fetched again and goes on from the same place at the same speed", after.at >= before - 1 && after.at < before + 2 && after.rate === 1.5, `${before.toFixed(1)}s, then ${after.at.toFixed(1)}s`);

  // --- leaving ---
  await live('[role="link"]').filter({ hasText: /^Open this entry$/ }).click();
  await page.waitForURL("**/entries/*");
  await page.waitForTimeout(300);
  check("moving away stops it", await page.evaluate(() => window.player.paused));
  await page.goBack();
  await tid("listen-player").waitFor();
  const [quietNow, place] = [await page.evaluate(() => window.player.paused), await tid("listen-place").innerText()];
  check("coming back keeps the place, quietly", quietNow && place === "3 of 3" && (await tid("listen-at").innerText()) !== "0:00", `${place}, ${await tid("listen-at").innerText()}`);
  await tid("listen-seek").evaluate((input) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "18500");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await tid("listen-play").click();
  await live('[data-testid="listen-play"][aria-label="Play again from the first"]').waitFor({ timeout: 8000 });
  check("after the last it stops, and can start over", (await tid("listen-place").innerText()) === "3 of 3");

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForTimeout(300);
  await shot("4-wide");
  check("no console or page errors", errors.length === 0, errors.join("\n"));
  console.log(failures ? `${failures} check(s) failed` : "all checks passed");
  await browser.close();
  process.exit(failures ? 1 : 0);
})().catch(async (error) => {
  console.error("FAILED:", error.message.split("\n").slice(0, 8).join("\n"));
  if (current) {
    console.error("AT:", current.url(), JSON.stringify(await current.evaluate(() => window.heard).catch(() => null)));
    if (SHOTS) await current.screenshot({ path: path.join(SHOTS, "listen-failure.png") }).catch(() => undefined);
  }
  process.exit(1);
});
