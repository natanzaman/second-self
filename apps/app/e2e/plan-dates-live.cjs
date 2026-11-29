// The manual live check described in plan-dates.json, against a running API with
// a real language model: one back-dated typed entry, then the two suggestions'
// kind, due date, notes and rule versions, and the extract run's version.
// Expects an empty journal (no owner yet). Costs one extract call (about $0.03 on
// claude-opus-5-5). On the Mac, Postgres with pgvector is on port 5433:
//
//   createdb -h /tmp -p 5433 second_self_plandates
//   (cd apps/api && npm run build && PGHOST=/tmp PGPORT=5433 DATABASE_URL=postgres:///second_self_plandates \
//     PORT=3310 AI_LLM=claude:claude-opus-5-5 AI_LLM_SUMMARY=none AI_EMBEDDING=none node dist/server.js)
//   BASE=http://127.0.0.1:3310 node apps/app/e2e/plan-dates-live.cjs
//   dropdb -h /tmp -p 5433 second_self_plandates
const crypto = require("node:crypto");
const fs = require("node:fs");
const BASE = process.env.BASE || "http://127.0.0.1:3310";
const fixture = JSON.parse(fs.readFileSync(require("node:path").join(__dirname, "plan-dates.json"), "utf8"));
const ZONE = "America/Los_Angeles";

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
const addDays = (d, n) => { const t = new Date(`${d}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
let failed = 0;
const expect = (what, ok, detail = "") => { console.log(ok ? "✓" : "✗", what, detail); if (!ok) failed++; };

(async () => {
  const setup = await call("/api/setup", { method: "POST", body: { email: "owner@example.com", password: "a long passphrase for testing", session: "token", setup_token: process.env.SETUP_TOKEN || undefined } });
  const confirm = await call("/api/setup/confirm", { method: "POST", body: { otp: totp(setup.data.secret), setup_id: setup.data.setup_id, session: "token" } });
  token = confirm.data.token;
  expect("signed in", !!token, String(confirm.status));
  await call("/api/account", { method: "PATCH", body: { time_zone: ZONE } });

  const today = new Date().toLocaleDateString("en-CA", { timeZone: ZONE });
  const written = addDays(today, -fixture.entry_days_ago);
  const birthday = addDays(written, fixture.birthday_days_after_entry);
  const month = new Date(`${birthday}T00:00:00Z`).toLocaleString("en-GB", { month: "long", timeZone: "UTC" });
  const lines = fixture.lines.map((l) => l.replace("{birthday}", `${Number(birthday.slice(8))} ${month}`));
  console.log("today", today, "entry", written, "birthday", birthday);
  console.log("text:", lines.join(" "));

  const started = Date.now();
  const made = await call("/api/entries", { method: "POST", body: { client_uid: crypto.randomUUID(), kind: "text", origin: "live", occurred_on: written, inputs: [{ kind: "text", text: lines.join(" ") }] } });
  const id = made.data.entry?.id ?? made.data.id;
  expect("entry created", made.status === 201 || made.status === 200, `${made.status} id ${id}`);

  let entry;
  for (let i = 0; i < 120; i++) {
    entry = (await call(`/api/entries/${id}`)).data.entry;
    if (entry && ["ready", "failed"].includes(entry.status)) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  expect("entry ready", entry?.status === "ready", `${entry?.status} after ${Math.round((Date.now() - started) / 1000)} s`);

  const runs = (await call(`/api/entries/${id}/runs`)).data.runs ?? [];
  for (const r of runs) console.log("  run", r.pass, r.status, r.rule_version, r.model, r.cost_usd, r.duration_ms ?? "");
  const extract = runs.find((r) => r.pass === "extract");
  expect("extract run is extract@2", extract?.rule_version === "extract@2", `${extract?.rule_version} ${extract?.status}`);

  const list = (await call("/api/suggestions?limit=50")).data.suggestions ?? [];
  for (const s of list) console.log("  suggestion", JSON.stringify({ kind: s.kind, quote: s.quote, rule_version: s.rule_version, status: s.status, proposal: s.proposal }));
  fixture.expect.forEach((exp) => {
    const line = lines[exp.line];
    const s = list.find((x) => x.quote && line.includes(x.quote.replace(/[.]$/, "")));
    expect(`line ${exp.line}: suggestion found by quote`, !!s, s?.quote ?? "");
    if (!s) return;
    const due = addDays(written, exp.suggestion.due_days_after_entry);
    expect(`line ${exp.line}: kind ${exp.suggestion.kind}`, s.kind === exp.suggestion.kind, s.kind);
    expect(`line ${exp.line}: due ${due}`, s.proposal?.due_on === due, String(s.proposal?.due_on));
    if (exp.suggestion.notes) expect(`line ${exp.line}: notes "${exp.suggestion.notes}"`, s.proposal?.notes === exp.suggestion.notes, JSON.stringify(s.proposal?.notes));
    expect(`line ${exp.line}: propose@2`, s.rule_version === "propose@2", s.rule_version);
  });
  console.log(failed ? `${failed} check(s) failed` : "all checks passed");
  process.exitCode = failed ? 1 : 0;
})();
