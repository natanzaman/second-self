// Service worker for the installed web app. It does three things:
//   1. keeps the app shell available with no connection, so capture always opens;
//   2. serves the built, fingerprinted scripts, fonts and images from cache;
//   3. receives files shared into the app (for example a recording made with the
//      phone's own voice recorder) and puts them in the capture outbox.
// It never caches anything under /api or /rails: journal content stays private
// to the signed-in session.

const SHELL = "second-self-shell-v2";
const ASSETS = "second-self-assets-v2";
const OUTBOX = "second-self-outbox";

// Everything the build fingerprints: a changed file gets a new name.
const FINGERPRINTED = ["/_expo/", "/assets/"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((cache) => cache.addAll(["/", "/manifest.webmanifest", "/icon.svg"]))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((name) => ![SHELL, ASSETS].includes(name)).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.method === "POST" && url.pathname === "/share-target") {
    event.respondWith(receiveShare(request));
    return;
  }
  if (request.method !== "GET" || url.pathname.startsWith("/api/") || url.pathname.startsWith("/rails/")) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) caches.open(SHELL).then((cache) => cache.put("/", response.clone()));
          return response;
        })
        .catch(() => caches.match("/", { cacheName: SHELL }).then((cached) => cached ?? Response.error())),
    );
    return;
  }

  if (FINGERPRINTED.some((prefix) => url.pathname.startsWith(prefix))) {
    event.respondWith(
      caches.open(ASSETS).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        const response = await fetch(request);
        if (response.ok) cache.put(request, response.clone());
        return response;
      }),
    );
  }
});

// --- shared files -------------------------------------------------------------

async function receiveShare(request) {
  try {
    const form = await request.formData();
    const files = form.getAll("files").filter((value) => value instanceof File && value.size > 0);
    const text = [form.get("title"), form.get("text")].filter((value) => typeof value === "string" && value.trim()).join("\n\n");
    const database = await openOutbox();

    for (const file of files) {
      const kind = file.type.startsWith("audio/") ? "audio" : file.type.startsWith("video/") ? "video" : file.type.startsWith("image/") ? "image" : null;
      // A shared file arrives without its original date, so it is filed under today.
      const modified = new Date(file.lastModified || Date.now());
      if (!kind && file.type.startsWith("text/")) {
        await queue(database, item("text", modified, [{ kind: "text", text: (await file.text()).trim() }]), []);
      } else if (kind) {
        const entryKind = kind === "audio" ? "voice" : kind === "image" ? "photo" : "video";
        await queue(database, item(entryKind, modified, [{ kind, mime: file.type, name: file.name }]), [await file.arrayBuffer()]);
      }
    }
    if (files.length === 0 && text) await queue(database, item("text", new Date(), [{ kind: "text", text }]), []);
  } catch (error) {
    return Response.redirect("/?shared=failed", 303);
  }
  return Response.redirect("/?shared=1", 303);
}

function item(kind, date, inputs) {
  const pad = (number) => String(number).padStart(2, "0");
  return {
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    state: "waiting",
    kind,
    origin: "imported",
    occurredOn: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    occurredAt: date.toISOString(),
    inputs,
  };
}

// Same database and layout as src/lib/outbox/device.web.ts.
function openOutbox() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(OUTBOX, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("items", { keyPath: "id" });
      request.result.createObjectStore("chunks", { keyPath: ["itemId", "input", "seq"] }).createIndex("item", "itemId");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function queue(database, record, buffers) {
  return new Promise((resolve, reject) => {
    const tx = database.transaction(["items", "chunks"], "readwrite");
    buffers.forEach((bytes, input) => tx.objectStore("chunks").put({ itemId: record.id, input, seq: 0, bytes }));
    tx.objectStore("items").put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
