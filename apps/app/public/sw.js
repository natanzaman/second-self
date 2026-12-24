// Service worker for the installed web app. It does four things:
//   1. keeps the app shell available with no connection, so capture always opens;
//   2. serves the built, fingerprinted scripts, fonts and images from cache;
//   3. receives files shared into the app (for example a recording made with the
//      phone's own voice recorder) and puts them in the capture outbox;
//   4. shows the reminders the journal pushes, and opens Today when one is clicked.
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
          if (response.ok) {
            // Copied now: once the page starts reading the answer it can no longer be copied.
            const copy = response.clone();
            event.waitUntil(
              caches
                .open(SHELL)
                .then((cache) => cache.put("/", copy))
                .catch(() => undefined),
            );
            return response;
          }
          // The server is restarting (a deploy): open the kept app instead of the host's error page.
          if (response.status >= 502 && response.status <= 504) {
            return caches.match("/", { cacheName: SHELL }).then((cached) => cached ?? response);
          }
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

// --- reminders ------------------------------------------------------------------

// A reminder the journal pushes to this browser. The payload is JSON:
// { reminder_id, title }, the title being your own words for the reminder, or
// a track's nudge, { track_id, title, url }, which opens the track's page.
// Reminders and track nudges are the only things that notify.
self.addEventListener("push", (event) => {
  let message = {};
  try {
    message = event.data ? event.data.json() : {};
  } catch (error) {
    message = { title: event.data ? event.data.text() : "" };
  }
  const title = typeof message.title === "string" && message.title ? message.title : "A reminder from Second Self";
  event.waitUntil(
    self.registration.showNotification(title, {
      body: typeof message.body === "string" ? message.body : undefined,
      // A second nudge for the same reminder replaces the first instead of piling up.
      tag: message.reminder_id != null ? `reminder-${message.reminder_id}` : message.track_id != null ? `track-${message.track_id}` : undefined,
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      data: { url: typeof message.url === "string" && message.url.startsWith("/") ? message.url : "/today" },
    }),
  );
});

// Clicking a reminder opens Today (a nudge, its track), in the app's window if it has one.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/today";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
      const open = windows.find((client) => new URL(client.url).origin === self.location.origin);
      if (!open) return self.clients.openWindow(url);
      return open.focus().then((client) => (client && "navigate" in client ? client.navigate(url) : undefined));
    }),
  );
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
