// Cache the shell and logos so an installed phone picks up a deploy, then always revalidate.
const CACHE = "agent-dm-avatars-7";
const SHELL = ["/", "/app.js", "/voice-core.mjs", "/theme.js", "/logos/grok.svg", "/logos/engineer.png", "/logos/duet.svg", "/logos/duet-line.svg", "/logos/claude.svg", "/logos/cursor.svg", "/icon-192.png"];
const NOTICE = { done: "An agent finished.", question: "An agent asked a question.", reply: "An agent replied." };

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/") || url.pathname === "/mcp") return;
  event.respondWith(fetch(event.request).then((response) => {
    const copy = response.clone();
    caches.open(CACHE).then((cache) => cache.put(event.request, copy));
    return response;
  }).catch(() => caches.match(event.request)));
});

self.addEventListener("push", (event) => {
  let kind = "reply";
  try {
    const data = event.data?.json();
    if (data?.kind === "done" || data?.kind === "question") kind = data.kind;
  } catch { /* a payload-less push keeps the default notice */ }
  // Always shown, at once: Safari ends the subscription when a push shows nothing. The server skips the push while Owner is watching.
  event.waitUntil(self.registration.showNotification("agent DM", { body: NOTICE[kind], icon: "/icon-192.png", tag: kind, renotify: true }));
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(clients.matchAll({ type: "window" }).then((open) => (open[0] ? open[0].focus() : clients.openWindow("/"))));
});
