// A small stand-in for the API, for looking at the phase 2 screens without the
// real backend: it serves the exported web app (apps/app/dist) and answers the
// routes those screens use with the shapes in packages/shared, from memory.
// It is signed in from the start, keeps no data, and runs no models. It is a
// tool for checking screens, never part of the app.
//
//   node apps/app/e2e/standin.cjs            # http://localhost:8400
//   PORT=8400 DIST=apps/app/dist node apps/app/e2e/standin.cjs
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const PORT = Number(process.env.PORT || 8400);
const DIST = path.resolve(process.env.DIST || path.join(__dirname, "..", "dist"));

const pad = (n) => String(n).padStart(2, "0");
const iso = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const day = (offset) => {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return iso(date);
};
const at = (offset, hours, minutes = 0) => {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  date.setHours(hours, minutes, 0, 0);
  return date.toISOString();
};
const TODAY = day(0);
const YESTERDAY = day(-1);
const now = () => new Date().toISOString();

// --- the journal, in memory -----------------------------------------------------

const entities = [
  { id: 1, kind: "person", name: "Dana", aliases: ["my sister"], relation: "sister", summary: "Lives in Lisbon since the spring. You talk most Sundays. She is the one you ask before a big decision.", first_seen_on: day(-70), last_seen_on: YESTERDAY, mention_count: 9, entry_count: 6, archived: false },
  { id: 2, kind: "person", name: "Aviv", aliases: [], relation: "friend", summary: "Coffee near the old port. He thinks you should take the Lisbon job.", first_seen_on: day(-40), last_seen_on: TODAY, mention_count: 4, entry_count: 3, archived: false },
  { id: 3, kind: "person", name: "Dana Levi", aliases: [], relation: null, summary: null, first_seen_on: day(-3), last_seen_on: day(-3), mention_count: 1, entry_count: 1, archived: false },
  { id: 4, kind: "place", name: "Lisbon", aliases: [], relation: null, summary: "Where Dana lives, and where the job would be.", first_seen_on: day(-70), last_seen_on: YESTERDAY, mention_count: 7, entry_count: 5, archived: false },
  { id: 5, kind: "project", name: "The journal app", aliases: ["the app"], relation: null, summary: null, first_seen_on: day(-20), last_seen_on: TODAY, mention_count: 5, entry_count: 4, archived: false },
  { id: 6, kind: "interest", name: "Sailing", aliases: [], relation: null, summary: "You keep saying you want to learn properly.", first_seen_on: day(-60), last_seen_on: day(-2), mention_count: 6, entry_count: 4, archived: false },
];
const ref = (id) => {
  const entity = entities.find((e) => e.id === id);
  return { id: entity.id, kind: entity.kind, name: entity.name };
};

const PLAN_TEXT = "Today I want to finish the budget draft in the morning, then lunch with Aviv at one.";
const EVENING_TEXT = "I should email the landlord about the heating tomorrow. I'll call my sister at seven tonight. Sent the invoice to the client at last. I really want to learn to sail properly.";
const moments = [
  { id: 11, entry_id: 1, input_id: 101, position: 0, start_char: 0, end_char: PLAN_TEXT.length, start_ms: null, end_ms: null, text: PLAN_TEXT, label: "plan for the day" },
  { id: 21, entry_id: 2, input_id: 201, position: 0, start_char: 0, end_char: EVENING_TEXT.length, start_ms: null, end_ms: null, text: EVENING_TEXT, label: "landlord, sister and the invoice" },
];
const mentions = [
  { id: 1, entity: ref(2), surface: "Aviv", quote: "lunch with Aviv at one", moment_id: 11, entry_id: 1, input_id: 101, occurred_on: TODAY, start_char: 70, end_char: 74 },
  { id: 2, entity: ref(1), surface: "my sister", quote: "I'll call my sister at seven tonight.", moment_id: 21, entry_id: 2, input_id: 201, occurred_on: YESTERDAY, start_char: 68, end_char: 77 },
  ...Array.from({ length: 8 }, (_, i) => ({ id: 10 + i, entity: ref(1), surface: "Dana", quote: `Talked to Dana about the move, part ${i + 1}. She thinks I should wait until the spring.`, moment_id: 21, entry_id: 2, input_id: 201, occurred_on: day(-7 * (i + 1)), start_char: null, end_char: null })),
];
const items = [
  { id: 1, kind: "intention", text: "Finish the budget draft this morning", quote: "finish the budget draft in the morning", moment_id: 11, entry_id: 1, occurred_on: TODAY },
  { id: 2, kind: "event", text: "Lunch with Aviv at one", quote: "lunch with Aviv at one", moment_id: 11, entry_id: 1, occurred_on: TODAY },
  { id: 3, kind: "intention", text: "Email the landlord about the heating", quote: "I should email the landlord about the heating tomorrow.", moment_id: 21, entry_id: 2, occurred_on: YESTERDAY },
  { id: 4, kind: "accomplishment", text: "Sent the invoice to the client", quote: "Sent the invoice to the client at last.", moment_id: 21, entry_id: 2, occurred_on: TODAY },
];

let nextId = 100;
const suggestion = (fields) => ({ status: "pending", quote: null, moment_id: null, entry_id: null, entry_kind: null, occurred_on: null, entity: null, rule_version: "propose@1", edited: false, decision: null, result: null, created_at: now(), decided_at: null, ...fields });
const suggestions = [
  suggestion({ id: 1, kind: "schedule_block", title: "Finish the budget draft", quote: "finish the budget draft in the morning", proposal: { title: "Finish the budget draft", date: TODAY, part_of_day: "morning" }, moment_id: 11, entry_id: 1, entry_kind: "text", occurred_on: TODAY }),
  suggestion({ id: 2, kind: "schedule_block", title: "Lunch with Aviv", quote: "lunch with Aviv at one", proposal: { title: "Lunch with Aviv", date: TODAY, start_time: "13:00" }, moment_id: 11, entry_id: 1, entry_kind: "text", occurred_on: TODAY }),
  suggestion({ id: 3, kind: "task", title: "Email the landlord about the heating", quote: "I should email the landlord about the heating tomorrow.", proposal: { title: "Email the landlord about the heating", due_on: day(1) }, moment_id: 21, entry_id: 2, entry_kind: "text", occurred_on: YESTERDAY }),
  suggestion({ id: 4, kind: "reminder", title: "Call your sister", quote: "I'll call my sister at seven tonight.", proposal: { title: "Call your sister", remind_at: at(0, 19) }, moment_id: 21, entry_id: 2, entry_kind: "text", occurred_on: YESTERDAY }),
  suggestion({ id: 5, kind: "question", title: "Is Dana Levi the same person as Dana?", quote: "Met Dana Levi from the housing office.", proposal: { options: [{ value: "merge:1", label: "Yes, the same person" }, { value: "separate", label: "No, someone else" }] }, entity: ref(3), entry_id: 2, moment_id: 21, entry_kind: "text", occurred_on: day(-3) }),
  suggestion({ id: 6, kind: "goal", title: "Learn to sail properly", quote: "I really want to learn to sail properly.", proposal: { title: "Learn to sail properly", first_step: "Book a trial lesson at the harbour" }, entry_id: 2, moment_id: 21, entry_kind: "text", occurred_on: YESTERDAY }),
  suggestion({ id: 7, kind: "check_in", title: "Book the dentist", proposal: { options: [{ value: "done", label: "Done" }, { value: "keep", label: "Still on, remind me tomorrow" }, { value: "drop", label: "Let it go" }] } }),
];

const tasks = [
  { id: 1, title: "Book the dentist", notes: null, due_on: YESTERDAY, status: "open", done_at: null, done_source: null, done_moment: null, suggestion_id: null, quote: null, created_at: now() },
  { id: 2, title: "Sort the bookshelf", notes: null, due_on: null, status: "open", done_at: null, done_source: null, done_moment: null, suggestion_id: null, quote: null, created_at: now() },
  { id: 3, title: "Send the invoice to the client", notes: null, due_on: TODAY, status: "done", done_at: now(), done_source: "journal", done_moment: { moment_id: 21, entry_id: 2, quote: "Sent the invoice to the client at last." }, suggestion_id: null, quote: null, created_at: now() },
];
const events = [
  { id: 1, title: "Standup", date: TODAY, start_time: "09:00", end_time: "09:30", part_of_day: null, status: "planned", done_source: null, done_moment: null, suggestion_id: null, quote: null, created_at: now() },
  { id: 2, title: "Run by the river", date: TODAY, start_time: null, end_time: null, part_of_day: "evening", status: "planned", done_source: null, done_moment: null, suggestion_id: null, quote: null, created_at: now() },
];
const reminders = [
  { id: 1, title: "Pick up the parcel", remind_at: at(0, 17, 30), status: "scheduled", sent_count: 0, task_id: null, event_id: null, suggestion_id: null, quote: null, created_at: now() },
  { id: 2, title: "Water the plants", remind_at: at(-1, 18), status: "sent", sent_count: 2, task_id: null, event_id: null, suggestion_id: null, quote: null, created_at: now() },
];

function entry(id) {
  const first = id === 1;
  const own = moments.filter((moment) => moment.entry_id === id);
  return {
    id, kind: "text", origin: "live", occurred_on: first ? TODAY : YESTERDAY, occurred_at: first ? at(0, 7, 40) : at(-1, 21, 5), uploaded_at: first ? at(0, 7, 40) : at(-1, 21, 5),
    status: "ready", status_detail: null, preview: own[0].text, archived: false, processed_at: now(), moment_count: own.length, uncertain_count: 0,
    pending_suggestions: suggestions.filter((s) => s.entry_id === id && s.status === "pending").length, labels: own.map((m) => m.label),
    inputs: [{
      id: first ? 101 : 201, kind: "text", role: "original", position: 0, status: "transcribed", status_detail: null, duration_ms: null, captured_at: null, added_at: now(),
      transcript: { id: id * 10, version: 1, source: "typed", text: own[0].text, uncertain: [], timed: false, created_at: now(), current: true, versions: 1 },
      moments: own.map(({ entry_id, input_id, ...moment }) => ({ ...moment, mentions: mentions.filter((m) => m.moment_id === moment.id && m.id < 10), items: items.filter((i) => i.moment_id === moment.id) })),
    }],
  };
}

// --- what a decision does ---------------------------------------------------------

function accept(s, changes) {
  const proposal = { ...s.proposal, ...(changes || {}) };
  const title = proposal.title || s.title;
  const decision = { suggestion: s };
  if (s.kind === "task" || s.kind === "goal") {
    const task = { id: nextId++, title: s.kind === "goal" ? proposal.first_step || title : title, notes: null, due_on: proposal.due_on ?? null, status: "open", done_at: null, done_source: null, done_moment: null, suggestion_id: s.id, quote: s.quote, created_at: now() };
    tasks.push(task);
    s.result = { task_id: task.id };
    decision.task = task;
  } else if (s.kind === "schedule_block") {
    const event = { id: nextId++, title, date: proposal.date || TODAY, start_time: proposal.start_time ?? null, end_time: proposal.end_time ?? null, part_of_day: proposal.part_of_day ?? null, status: "planned", done_source: null, done_moment: null, suggestion_id: s.id, quote: s.quote, created_at: now() };
    events.push(event);
    s.result = { event_id: event.id };
    decision.event = event;
  } else if (s.kind === "reminder") {
    const reminder = { id: nextId++, title, remind_at: proposal.remind_at, status: "scheduled", sent_count: 0, task_id: null, event_id: null, suggestion_id: s.id, quote: s.quote, created_at: now() };
    reminders.push(reminder);
    s.result = { reminder_id: reminder.id };
    decision.reminder = reminder;
  }
  s.status = "accepted";
  s.edited = !!changes && Object.keys(changes).length > 0;
  s.decision = changes && Object.keys(changes).length > 0 ? changes : null;
  s.decided_at = now();
  if (s.edited) s.title = title;
  return decision;
}

function reopen(s) {
  if (s.result?.task_id) tasks.find((t) => t.id === s.result.task_id).status = "dropped";
  if (s.result?.event_id) events.splice(events.findIndex((e) => e.id === s.result.event_id), 1);
  if (s.result?.reminder_id) reminders.find((r) => r.id === s.result.reminder_id).status = "cancelled";
  Object.assign(s, { status: "pending", edited: false, decision: null, result: null, decided_at: null });
  return { suggestion: s };
}

function todayFor(date) {
  const plan = new Map();
  for (const s of suggestions) {
    if (s.kind !== "schedule_block" || s.status !== "pending" || s.proposal.date !== date) continue;
    plan.set(s.entry_id, [...(plan.get(s.entry_id) || []), s]);
  }
  const open = tasks.filter((t) => t.status === "open");
  return {
    date,
    plan: [...plan.entries()].map(([entry_id, list]) => ({ entry_id, suggestions: list })),
    schedule: events.filter((e) => e.date === date),
    tasks: [...open.filter((t) => t.due_on && t.due_on <= date), ...open.filter((t) => !t.due_on), ...tasks.filter((t) => t.status === "done" && t.done_at && iso(new Date(t.done_at)) === date)],
    reminders: reminders.filter((r) => (r.status !== "cancelled" && r.status !== "converted" && iso(new Date(r.remind_at)) === date) || r.status === "sent"),
    accomplishments: items.filter((i) => i.kind === "accomplishment" && i.occurred_on === date),
    inbox_count: suggestions.filter((s) => s.status === "pending").length,
  };
}

function sheet(id) {
  const entity = entities.find((e) => e.id === id && !e.merged_into);
  if (!entity) return null;
  const own = mentions.filter((m) => m.entity.id === id).sort((a, b) => b.occurred_on.localeCompare(a.occurred_on));
  const months = [];
  for (let back = 4; back >= 0; back--) {
    const date = new Date();
    date.setMonth(date.getMonth() - back, 1);
    const month = `${date.getFullYear()}-${pad(date.getMonth() + 1)}`;
    months.push({ month, mentions: own.filter((m) => m.occurred_on.startsWith(month)).length });
  }
  return {
    entity,
    mentions: own.slice(0, 5),
    next_cursor: own.length > 5 ? "5" : null,
    related: id === 1 ? [{ entity: ref(4), strength: 0.8, together_count: 5 }, { entity: ref(2), strength: 0.3, together_count: 1 }] : id === 4 ? [{ entity: ref(1), strength: 0.8, together_count: 5 }] : [],
    months,
  };
}

// --- http -------------------------------------------------------------------------

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".webmanifest": "application/manifest+json", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".ttf": "font/ttf", ".woff2": "font/woff2" };

function serveFile(response, file) {
  response.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-cache" });
  fs.createReadStream(file).pipe(response);
}

const routes = [];
const on = (method, pattern, handler) => routes.push({ method, pattern: new RegExp(`^${pattern}$`), handler });
const find = (list, id) => list.find((row) => row.id === Number(id));
const session = () => ({ state: "signed_in", setup_token_required: false, user: { email: "owner@example.com", recovery_codes_left: 8, time_zone: "Europe/Lisbon" }, csrf_token: "stand-in" });

on("GET", "/api/session", () => session());
on("PATCH", "/api/account", () => session());
on("GET", "/api/status", () => ({
  models: { speech_to_text: null, vision: null, llm: null, embedding: null }, storage: "local",
  rulebooks: ["normalize", "segment", "extract", "resolve", "connect", "propose"].map((pass) => ({ pass, version: 1, notes: null })),
  counts: { entries: 2, archived: 0, moments: 2, waiting: 0, failed: 0, people: 3, interests: 1, inbox: suggestions.filter((s) => s.status === "pending").length, open_tasks: tasks.filter((t) => t.status === "open").length },
  spend_usd: 0,
}));
on("GET", "/api/push", () => ({ web_public_key: null, ios: false }));
on("POST", "/api/devices", () => ({ device: { id: 1 } }));
on("GET", "/api/entries", () => ({ entries: [entry(1), entry(2)].map(({ inputs, ...rest }) => ({ ...rest, inputs: inputs.map(({ transcript, moments: _moments, ...input }) => input) })), next_cursor: null }));
on("GET", "/api/entries/(\\d+)", (_q, _b, id) => (id === "1" || id === "2" ? { entry: entry(Number(id)) } : null));
on("GET", "/api/entries/(\\d+)/runs", () => ({ runs: ["propose", "connect", "resolve", "extract", "segment", "normalize"].map((pass, index) => ({ id: index + 1, asset_id: null, pass, rule_version: `${pass}@1`, trigger: "upload", status: "succeeded", provider: null, model: pass === "normalize" ? null : "stand-in", input: {}, output: {}, usage: {}, cost_usd: null, error: null, started_at: now(), finished_at: now(), duration_ms: 420 })) }));
on("GET", "/api/search", (query) => ({ query: query.get("q") || "", results: [] }));

on("GET", "/api/suggestions", (query) => {
  const status = query.get("status") || "pending";
  const list = suggestions.filter((s) => s.status === status).sort((a, b) => a.id - b.id);
  return { suggestions: list.slice(0, Number(query.get("limit") || 30)), pending_count: suggestions.filter((s) => s.status === "pending").length, next_cursor: null };
});
on("POST", "/api/suggestions/accept", (_q, body) => ({ decisions: body.ids.map((id) => accept(find(suggestions, id))) }));
on("POST", "/api/suggestions/(\\d+)/accept", (_q, body, id) => accept(find(suggestions, id), body.changes));
on("POST", "/api/suggestions/(\\d+)/dismiss", (_q, _b, id) => {
  const s = find(suggestions, id);
  Object.assign(s, { status: "dismissed", decided_at: now() });
  return { suggestion: s };
});
on("POST", "/api/suggestions/(\\d+)/answer", (_q, body, id) => {
  const s = find(suggestions, id);
  Object.assign(s, { status: "accepted", decision: { value: body.value }, decided_at: now() });
  return { suggestion: s };
});
on("POST", "/api/suggestions/(\\d+)/reopen", (_q, _b, id) => reopen(find(suggestions, id)));

on("GET", "/api/today", (query) => todayFor(query.get("date") || TODAY));
on("GET", "/api/tasks", () => ({ tasks: tasks.filter((t) => t.status === "open") }));
on("POST", "/api/tasks", (_q, body) => {
  const task = { id: nextId++, title: body.title, notes: body.notes ?? null, due_on: body.due_on ?? null, status: "open", done_at: null, done_source: null, done_moment: null, suggestion_id: null, quote: null, created_at: now() };
  tasks.push(task);
  return { task };
});
on("PATCH", "/api/tasks/(\\d+)", (_q, body, id) => {
  const task = find(tasks, id);
  Object.assign(task, body);
  if (body.status === "done") Object.assign(task, { done_at: now(), done_source: "you", done_moment: null });
  if (body.status === "open") Object.assign(task, { done_at: null, done_source: null, done_moment: null });
  return { task };
});
on("GET", "/api/events", () => ({ events }));
on("POST", "/api/events", (_q, body) => {
  const event = { id: nextId++, title: body.title, date: body.date, start_time: body.start_time ?? null, end_time: body.end_time ?? null, part_of_day: body.part_of_day ?? null, status: "planned", done_source: null, done_moment: null, suggestion_id: null, quote: null, created_at: now() };
  events.push(event);
  return { event };
});
on("PATCH", "/api/events/(\\d+)", (_q, body, id) => {
  const event = find(events, id);
  Object.assign(event, body);
  if (body.status) Object.assign(event, { done_source: body.status === "done" ? "you" : null, done_moment: null });
  return { event };
});
on("GET", "/api/reminders", () => ({ reminders: reminders.filter((r) => r.status === "scheduled" || r.status === "sent") }));
on("POST", "/api/reminders", (_q, body) => {
  const reminder = { id: nextId++, title: body.title, remind_at: body.remind_at, status: "scheduled", sent_count: 0, task_id: null, event_id: null, suggestion_id: null, quote: null, created_at: now() };
  reminders.push(reminder);
  return { reminder };
});
on("PATCH", "/api/reminders/(\\d+)", (_q, body, id) => ({ reminder: Object.assign(find(reminders, id), body) }));
on("POST", "/api/reminders/(\\d+)/acknowledge", (_q, _b, id) => ({ reminder: Object.assign(find(reminders, id), { status: "acknowledged" }) }));

on("GET", "/api/entities", (query) => {
  const text = (query.get("q") || "").toLowerCase();
  const list = entities.filter((e) => !e.merged_into && !e.archived && (!query.get("kind") || e.kind === query.get("kind")) && (!text || [e.name, ...e.aliases].some((name) => name.toLowerCase().includes(text))));
  return { entities: list.sort((a, b) => (b.last_seen_on || "").localeCompare(a.last_seen_on || "")).map(({ merged_into, ...e }) => e) };
});
on("GET", "/api/entities/(\\d+)", (_q, _b, id) => sheet(Number(id)));
on("GET", "/api/entities/(\\d+)/mentions", (query, _b, id) => {
  const own = mentions.filter((m) => m.entity.id === Number(id)).sort((a, b) => b.occurred_on.localeCompare(a.occurred_on));
  const from = Number(query.get("cursor") || 0);
  return { mentions: own.slice(from, from + 5), next_cursor: own.length > from + 5 ? String(from + 5) : null };
});
on("PATCH", "/api/entities/(\\d+)", (_q, body, id) => {
  const entity = Object.assign(find(entities, id), body);
  for (const mention of mentions) if (mention.entity.id === entity.id) mention.entity = { id: entity.id, kind: entity.kind, name: entity.name };
  return { entity };
});
on("POST", "/api/entities/(\\d+)/merge", (_q, body, id) => {
  const from = find(entities, id);
  const into = find(entities, body.into_id);
  for (const mention of mentions) if (mention.entity.id === from.id) mention.entity = { id: into.id, kind: into.kind, name: into.name };
  into.aliases = [...new Set([...into.aliases, from.name, ...from.aliases])];
  into.mention_count += from.mention_count;
  from.merged_into = into.id;
  return { entity: into };
});

http
  .createServer((request, response) => {
    const url = new URL(request.url, "http://localhost");
    let raw = "";
    request.on("data", (chunk) => (raw += chunk));
    request.on("end", () => {
      if (url.pathname.startsWith("/api/")) {
        const body = raw ? JSON.parse(raw) : {};
        for (const route of routes) {
          const match = route.method === request.method && route.pattern.exec(url.pathname);
          if (!match) continue;
          const result = route.handler(url.searchParams, body, ...match.slice(1));
          response.writeHead(result ? 200 : 404, { "Content-Type": "application/json" });
          return response.end(JSON.stringify(result || { error: "not_found", message: "That does not exist." }));
        }
        response.writeHead(404, { "Content-Type": "application/json" });
        return response.end(JSON.stringify({ error: "not_found", message: "The stand-in has no such route." }));
      }
      const file = path.join(DIST, decodeURIComponent(url.pathname));
      if (file.startsWith(DIST) && path.extname(file) && fs.existsSync(file)) return serveFile(response, file);
      return serveFile(response, path.join(DIST, "index.html"));
    });
  })
  .listen(PORT, () => console.log(`Stand-in API with ${DIST} on http://localhost:${PORT}`));
