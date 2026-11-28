// Makes exactly the requests the iPhone app makes, from Node, to check the
// API answers the way the phone's code expects: token sessions with no cookies,
// uploads without a checksum, private media links, device registration and the
// export download. It does not run the app itself (that needs a phone).
// Expects an empty journal and, if the API requires one, the setup token in SETUP_TOKEN.
//
//   BASE=http://localhost:3300 MEDIA=<dir with walk.wav> node apps/app/e2e/phone-contract.cjs
const crypto = require("node:crypto");
const fs = require("node:fs");

const BASE = process.env.BASE || "http://localhost:3300";
const MEDIA = process.env.MEDIA;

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
const absolute = (url) => (/^https?:/.test(url) ? url : BASE + url);

async function call(path, { method = "GET", body } = {}) {
  const headers = { Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(absolute(path), { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  return { status: response.status, data, cookies: response.headers.getSetCookie?.() ?? [] };
}

function expect(what, condition, detail = "") {
  console.log(condition ? "✓" : "✗", what, detail);
  if (!condition) process.exitCode = 1;
}

(async () => {
  // first run, with no cookies anywhere
  const setup = await call("/api/setup", { method: "POST", body: { email: "owner@example.com", password: "a long passphrase for testing", session: "token", setup_token: process.env.SETUP_TOKEN || undefined } });
  expect("setup answers 201 with a setup_id and a secret", setup.status === 201 && !!setup.data.setup_id && !!setup.data.secret);
  expect("setup sets no cookie for a token session", setup.cookies.length === 0, JSON.stringify(setup.cookies).slice(0, 80));

  const confirm = await call("/api/setup/confirm", { method: "POST", body: { otp: totp(setup.data.secret), setup_id: setup.data.setup_id, session: "token" } });
  expect("confirm returns recovery codes and a bearer token", confirm.status === 200 && confirm.data.recovery_codes?.length === 8 && typeof confirm.data.token === "string");
  token = confirm.data.token;

  const session = await call("/api/session");
  expect("the bearer token is a signed-in session", session.data.state === "signed_in", session.data.user?.email);

  // sign in again the way the sign-in screen does
  token = null;
  const first = await call("/api/session", { method: "POST", body: { email: "owner@example.com", password: "a long passphrase for testing", session: "token", setup_token: process.env.SETUP_TOKEN || undefined } });
  expect("password alone asks for the code", first.status === 401 && first.data.error === "otp_required");
  const second = await call("/api/session", { method: "POST", body: { email: "owner@example.com", password: "a long passphrase for testing", otp: totp(setup.data.secret, Date.now() + 30000), session: "token" } });
  expect("password and code return a token", second.status === 200 && typeof second.data.token === "string", `status ${second.status}`);
  token = second.data.token ?? confirm.data.token;

  // a change needs no CSRF token with a bearer session
  const text = await call("/api/entries", { method: "POST", body: { client_uid: crypto.randomUUID(), kind: "text", origin: "live", occurred_on: "2026-11-27", inputs: [{ kind: "text", text: "Typed on the phone." }] } });
  expect("a typed entry is created with only the bearer token", text.status === 201, `status ${text.status} ${text.data.error ?? ""}`);

  // upload without a checksum, then PUT the bytes with the headers given
  const bytes = fs.readFileSync(`${MEDIA}/walk.wav`);
  const upload = await call("/api/uploads", { method: "POST", body: { blob: { filename: "recording.wav", byte_size: bytes.length, content_type: "audio/wav" } } });
  expect("an upload is granted without a checksum", upload.status === 201 && !!upload.data.signed_id && !!upload.data.direct_upload?.url, upload.data.direct_upload?.url?.slice(0, 40));
  const put = await fetch(absolute(upload.data.direct_upload.url), { method: "PUT", headers: upload.data.direct_upload.headers, body: bytes });
  expect("the bytes are accepted with only the given headers", put.status >= 200 && put.status < 300, `status ${put.status}`);

  const uid = crypto.randomUUID();
  const voice = await call("/api/entries", { method: "POST", body: { client_uid: uid, kind: "voice", origin: "live", occurred_on: "2026-11-27", inputs: [{ kind: "audio", signed_id: upload.data.signed_id, duration_ms: 17495, client_uid: `${uid}:0` }] } });
  expect("the recording becomes an entry", voice.status === 201 && voice.data.entry?.inputs?.[0]?.kind === "audio", `status ${voice.status} ${voice.data.error ?? ""}`);
  const again = await call("/api/entries", { method: "POST", body: { client_uid: uid, kind: "voice", inputs: [{ kind: "audio", signed_id: upload.data.signed_id }] } });
  expect("a retry with the same client id does not duplicate", again.status === 200 && again.data.entry?.id === voice.data.entry?.id);

  // a private link the player can load without the token
  const input = voice.data.entry.inputs[0];
  const link = await call(`/api/inputs/${input.id}/media/link`);
  expect("media/link returns a url and an expiry", link.status === 200 && !!link.data.url && !!link.data.expires_at, link.data.url?.slice(0, 40));
  const media = await fetch(absolute(link.data.url));
  const body = Buffer.from(await media.arrayBuffer());
  expect("the link serves the original bytes with no credentials", media.status === 200 && body.equals(bytes), `status ${media.status}, ${body.length} bytes`);

  // push registration
  const device = await call("/api/devices", { method: "POST", body: { platform: "ios", push_token: "abcdef0123456789", name: "Test iPhone" } });
  expect("a device registers for push", device.status >= 200 && device.status < 300, `status ${device.status}`);

  // export with the bearer token
  const zip = await fetch(absolute("/api/export"), { headers: { Authorization: `Bearer ${token}` } });
  const head = Buffer.from(await zip.arrayBuffer()).subarray(0, 2).toString();
  expect("the export downloads as a zip with the bearer token", zip.status === 200 && head === "PK", `status ${zip.status}`);

  // sign out
  const out = await call("/api/session", { method: "DELETE" });
  const after = await call("/api/session");
  expect("signing out ends the token session", out.status === 200 && after.data.state === "signed_out", after.data.state);
})();
