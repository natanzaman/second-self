// A manual live check of propose@4 with a real language model: entries that say
// something on the owner's tracks or list got done, and what each one ticks or
// asks. Test sentences only (no journal text). Expects an empty journal. Costs one
// extract call and one match call per sentence (a few cents on claude-opus-5-5).
// On the Mac, Postgres with pgvector is on port 5433:
//
//   createdb -h /tmp -p 5433 second_self_trackticks
//   (cd apps/api && npm run build && PGHOST=/tmp PGPORT=5433 DATABASE_URL=postgres:///second_self_trackticks \
//     PORT=3312 AI_LLM=claude:claude-opus-5-5 AI_LLM_SUMMARY=none AI_EMBEDDING=none node dist/server.js)
//   BASE=http://127.0.0.1:3312 node apps/app/e2e/track-ticks-live.cjs
//   dropdb -h /tmp -p 5433 second_self_trackticks
const crypto = require("node:crypto");
const BASE = process.env.BASE || "http://127.0.0.1:3312";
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
let failed = 0;
const expect = (what, ok, detail = "") => { console.log(ok ? "✓" : "✗", what, detail); if (!ok) failed++; };
const info = (what, detail = "") => console.log("·", what, detail);
const shift = (day, n) => { const d = new Date(day + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

(async () => {
  const setup = await call("/api/setup", { method: "POST", body: { email: "owner@example.com", password: "a long passphrase for testing", session: "token", setup_token: process.env.SETUP_TOKEN || undefined } });
  const confirm = await call("/api/setup/confirm", { method: "POST", body: { otp: totp(setup.data.secret), setup_id: setup.data.setup_id, session: "token" } });
  token = confirm.data.token;
  expect("signed in", !!token, String(confirm.status));
  await call("/api/account", { method: "PATCH", body: { time_zone: ZONE } });
  const today = new Date().toLocaleDateString("en-CA", { timeZone: ZONE });
  const yesterday = shift(today, -1);
  const started = shift(today, -10);

  const make = async (body) => (await call("/api/tracks", { method: "POST", body: { started_on: started, ...body } })).data.track;
  const gym = await make({ kind: "daily", title: "Gym" });
  const run = await make({ kind: "daily", title: "Run" });
  const read = await make({ kind: "daily", title: "Read", target_per_day: 10, unit: "pages" });
  const coffee = await make({ kind: "avoid", title: "No coffee after 2" });
  const meditate = await make({ kind: "daily", title: "Meditate" });
  const swim = await make({ kind: "weekly", title: "Swim", times_per_week: 2 });
  const bike = await make({ kind: "daily", title: "Bike ride" });
  const goal = await make({ kind: "goal", title: "Write a book", target_value: 50000, unit: "words" });
  const task = (await call("/api/tasks", { method: "POST", body: { title: "Email the landlord about the heating" } })).data.task;
  expect("tracks and a task made", [gym, run, read, coffee, meditate, swim, bike, goal, task].every((row) => row?.id));

  const daysOf = async (track) => (await call(`/api/tracks/${track.id}`)).data.days ?? [];
  let cost = 0;
  async function enter(text) {
    const made = await call("/api/entries", { method: "POST", body: { client_uid: crypto.randomUUID(), kind: "text", origin: "live", occurred_on: today, inputs: [{ kind: "text", text }] } });
    const id = made.data.entry?.id ?? made.data.id;
    let entry;
    for (let t = 0; t < 240; t++) {
      entry = (await call(`/api/entries/${id}`)).data.entry;
      if (entry && ["ready", "failed"].includes(entry.status)) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    const runs = (await call(`/api/entries/${id}/runs`)).data.runs ?? [];
    for (const r of runs) cost += Number(r.cost_usd ?? 0);
    const propose = runs.find((r) => r.pass === "propose");
    const changes = (await call(`/api/entries/${id}/changes`)).data;
    return { id, entry, propose, changes, ticks: changes.ticks ?? [], checks: changes.checks ?? [] };
  }
  const line = (r) => `ticks=${JSON.stringify(r.ticks.map((t) => [t.kind, t.title, t.day, t.state, t.amount]))} checks=${JSON.stringify(r.checks.map((c) => [c.title, c.proposal?.target, c.proposal?.day, c.proposal?.state]))}`;

  // 1. a clear tick, today
  let r = await enter("I went to the gym this morning.");
  expect("1: ready, propose@4", r.entry?.status === "ready" && r.propose?.rule_version === "propose@4", `${r.entry?.status} ${r.propose?.rule_version}`);
  let days = await daysOf(gym);
  expect("1: Gym kept today, from the entry", days.length === 1 && days[0].day === today && days[0].state === "kept" && days[0].source === "entry", JSON.stringify(days.map((d) => [d.day, d.state, d.source])));
  info("1", line(r));

  // 2. yesterday
  r = await enter("I went for a run yesterday evening.");
  days = await daysOf(run);
  expect("2: Run kept yesterday", days.length === 1 && days[0].day === yesterday && days[0].source === "entry", JSON.stringify(days.map((d) => [d.day, d.state, d.source])));
  info("2", line(r));

  // 3. a counted track, with an amount
  r = await enter("I read 20 pages of my book tonight.");
  days = await daysOf(read);
  const tickedRead = days.some((d) => d.day === today && d.source === "entry" && Number(d.amount) === 20);
  expect("3: Read ticked today with 20 pages, or asked", tickedRead || r.checks.some((c) => c.proposal?.target === "track"), JSON.stringify(days.map((d) => [d.day, d.state, d.amount, d.source])));
  info("3", line(r));

  // 4. a slip on an avoid track: asked, never ticked
  r = await enter("I had a coffee at 4 today, so much for that.");
  expect("4: no day written for the avoid track", (await daysOf(coffee)).length === 0);
  expect("4: a check about the slip", r.checks.some((c) => c.proposal?.target === "track" && c.proposal?.target_id === coffee.id && c.proposal?.state === "slipped"), line(r));

  // 5. a task
  r = await enter("I sent the landlord the email about the heating.");
  const after = [...(await call("/api/tasks")).data.tasks, ...(await call("/api/tasks?status=done")).data.tasks].find((t) => t.id === task.id);
  expect("5: the task is closed from the journal, or asked", after?.status === "done" || r.checks.some((c) => c.proposal?.target === "task"), `${after?.status} ${after?.done_source}`);
  info("5", line(r));

  // 6. did not happen
  r = await enter("I wanted to meditate today but never got round to it.");
  expect("6: nothing ticked for Meditate", (await daysOf(meditate)).length === 0 && !r.checks.some((c) => c.proposal?.target_id === meditate.id), line(r));

  // 7. a vague day
  r = await enter("I think I went swimming at some point last week.");
  expect("7: nothing ticked for Swim (no clear day)", (await daysOf(swim)).length === 0, line(r));

  // 8. likely but not plain: informational
  r = await enter("I did a bit of exercise on the bike machine.");
  info("8 (informational: a probable match should be a check, not a tick)", line(r));

  // never touches a goal
  const g = (await call(`/api/tracks/${goal.id}`)).data.track;
  expect("a goal track was never changed by an entry", g?.status === "active" && (await daysOf(goal)).length === 0, `${g?.status}`);

  console.log(`model cost recorded: $${cost.toFixed(3)}`);
  console.log(failed ? `${failed} check(s) failed` : "all checks passed");
  process.exitCode = failed ? 1 : 0;
})();
