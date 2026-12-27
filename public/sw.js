// Cache the shell and logos so an installed phone picks up a deploy, then always revalidate.
const CACHE = "agent-dm-avatars-3";
const SHELL = ["/", "/app.js", "/theme.js", "/logos/grok.svg", "/logos/engineer.png", "/logos/duet.png", "/logos/claude.svg", "/logos/cursor.svg", "/icon-192.png"];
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

function viewing(client, chatId) {
  return new Promise((resolve) => {
    if (client.visibilityState !== "visible") return resolve(false);
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(false), 400);
    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      resolve(Array.isArray(event.data?.chats) && event.data.chats.includes(chatId));
    };
    client.postMessage({ type: "agentdm-viewing" }, [channel.port2]);
  });
}

self.addEventListener("push", (event) => {
  let kind = "reply";
  let chatId = "";
  try {
    const data = event.data?.json();
    if (data?.kind === "done" || data?.kind === "question") kind = data.kind;
    if (typeof data?.chat_id === "string") chatId = data.chat_id;
  } catch { /* a payload-less push keeps the default notice */ }
  event.waitUntil((async () => {
    if (chatId) {
      const open = await clients.matchAll({ type: "window", includeUncontrolled: true });
      if ((await Promise.all(open.map((client) => viewing(client, chatId)))).some(Boolean)) return;
    }
    await self.registration.showNotification("agent DM", { body: NOTICE[kind], icon: "/icon-192.png", tag: kind, renotify: true });
  })());
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(clients.matchAll({ type: "window" }).then((open) => (open[0] ? open[0].focus() : clients.openWindow("/"))));
});
