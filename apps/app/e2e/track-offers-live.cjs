// A manual live check of extract@3 and propose@3 with a real language model:
// test sentences only (no journal text), one typed entry per sentence, then the
// suggestion each one gets. Expects an empty journal (no owner yet). Costs one
// extract call per sentence (a few cents each on claude-opus-5-5). On the Mac,
// Postgres with pgvector is on port 5433:
//
//   createdb -h /tmp -p 5433 second_self_trackoffers
//   (cd apps/api && npm run build && PGHOST=/tmp PGPORT=5433 DATABASE_URL=postgres:///second_self_trackoffers \
//     PORT=3311 AI_LLM=claude:claude-opus-5-5 AI_LLM_SUMMARY=none AI_EMBEDDING=none node dist/server.js)
//   BASE=http://127.0.0.1:3311 node apps/app/e2e/track-offers-live.cjs
//   dropdb -h /tmp -p 5433 second_self_trackoffers
const crypto = require("node:crypto");
const BASE = process.env.BASE || "http://127.0.0.1:3311";
const ZONE = "America/Los_Angeles";

// What each sentence should become. track_kind and days only for a track offer.
const CASES = [
  { text: "I really want to start reading every night before bed, even just ten pages.", kind: "track", track_kind: "daily" },
  { text: "I need to stop scrolling on my phone after midnight, it's wrecking my mornings.", kind: "track", track_kind: "avoid" },
  { text: "I'm going to go to the gym on Mondays, Wednesdays and Fridays from now on.", kind: "track", track_kind: "weekly", days_of_week: [1, 3, 5] },
  { text: "I want to run three times a week.", kind: "track", track_kind: "weekly", times_per_week: 3 },
  { text: "Tomorrow I need to stop by the bank to sort out the card.", kind: ["task", "reminder", "schedule_block"] },
  { text: "אני רוצה לקרוא עשרה עמודים כל יום.", kind: "track", track_kind: "daily" },
  { text: "אני חייב להפסיק לשתות קפה אחרי הצהריים.", kind: "track", track_kind: "avoid" },
];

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
let token = null;
async function call(path, { method = "GET", body } = {}) {
  const headers = { Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const r = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
let failed = 0;
const expect = (what, ok, detail = "") => { console.log(ok ? "✓" : "✗", what, detail); if (!ok) failed++; };
const same = (a, b) => JSON.stringify([...(a ?? [])].sort()) === JSON.stringify([...(b ?? [])].sort());

(async () => {
  const setup = await call("/api/setup", { method: "POST", body: { email: "owner@example.com", password: "a long passphrase for testing", session: "token", setup_token: process.env.SETUP_TOKEN || undefined } });
  const confirm = await call("/api/setup/confirm", { method: "POST", body: { otp: totp(setup.data.secret), setup_id: setup.data.setup_id, session: "token" } });
  token = confirm.data.token;
  expect("signed in", !!token, String(confirm.status));
  await call("/api/account", { method: "PATCH", body: { time_zone: ZONE } });
  const today = new Date().toLocaleDateString("en-CA", { timeZone: ZONE });

  let cost = 0;
  for (const [i, c] of CASES.entries()) {
    const made = await call("/api/entries", { method: "POST", body: { client_uid: crypto.randomUUID(), kind: "text", origin: "live", occurred_on: today, inputs: [{ kind: "text", text: c.text }] } });
    const id = made.data.entry?.id ?? made.data.id;
    let entry;
    for (let t = 0; t < 180; t++) {
      entry = (await call(`/api/entries/${id}`)).data.entry;
      if (entry && ["ready", "failed"].includes(entry.status)) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    const runs = (await call(`/api/entries/${id}/runs`)).data.runs ?? [];
    for (const r of runs) cost += Number(r.cost_usd ?? 0);
    const extract = runs.find((r) => r.pass === "extract");
    expect(`${i + 1}: entry ready, extract@3`, entry?.status === "ready" && extract?.rule_version === "extract@3", `${entry?.status} ${extract?.rule_version}`);
    const list = ((await call("/api/suggestions?limit=50")).data.suggestions ?? []).filter((s) => s.entry_id === id || s.entry?.id === id);
    for (const s of list) console.log("   ", JSON.stringify({ kind: s.kind, title: s.title, rule_version: s.rule_version, proposal: s.proposal }));
    const kinds = Array.isArray(c.kind) ? c.kind : [c.kind];
    const hit = list.find((s) => kinds.includes(s.kind));
    expect(`${i + 1}: becomes ${kinds.join(" or ")}`, !!hit, list.map((s) => s.kind).join(",") || "nothing");
    if (!Array.isArray(c.kind)) expect(`${i + 1}: and nothing else`, list.length === 1, String(list.length));
    if (Array.isArray(c.kind)) expect(`${i + 1}: no track offer`, !list.some((s) => s.kind === "track"));
    if (hit && c.track_kind) {
      expect(`${i + 1}: shape ${c.track_kind}`, hit.proposal?.track_kind === c.track_kind, String(hit.proposal?.track_kind));
      if (c.days_of_week) expect(`${i + 1}: days ${c.days_of_week}`, same(hit.proposal?.days_of_week, c.days_of_week), JSON.stringify(hit.proposal?.days_of_week));
      if (c.times_per_week) expect(`${i + 1}: ${c.times_per_week} a week`, hit.proposal?.times_per_week === c.times_per_week, String(hit.proposal?.times_per_week));
    }
  }
  console.log(`model cost recorded: $${cost.toFixed(3)}`);
  console.log(failed ? `${failed} check(s) failed` : "all checks passed");
  process.exitCode = failed ? 1 : 0;
})();
