// Cache the shell and logos so an installed phone picks up a deploy, then always revalidate.
const CACHE = "agent-dm-avatars-9";
const SHELL = ["/", "/app.js", "/theme.js", "/logos/grok.svg", "/logos/engineer.png", "/logos/duet.svg", "/logos/duet-line.svg", "/logos/claude.svg", "/logos/cursor.svg", "/icon-192.png"];
// Who wrote, as a picture. Notifications take no SVG, and an agent without one here gets none.
const face = (sender = "") => ["engineer", "cursor", "grok", "duet"].find((name) => sender.toLowerCase().includes(name));

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)))).then(() => self.clients.claim()));
});
// What Android shares, kept on the device until the page asks which chat it is for.
async function keepShared(request) {
  try {
    const form = await request.formData();
    const parts = ["title", "text", "url"].map((name) => String(form.get(name) || "").trim()).filter(Boolean);
    const text = parts.filter((part, i) => !parts.some((other, j) => j !== i && other.includes(part) && (other !== part || j < i))).join("\n");
    const files = form.getAll("files").filter((file) => typeof file !== "string" && file.size);
    if (text || files.length) {
      const db = await new Promise((resolve, reject) => {
        const open = indexedDB.open("agentdm.shared", 1);
        open.onupgradeneeded = () => open.result.createObjectStore("shared");
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
      });
      await new Promise((resolve, reject) => {
        const tx = db.transaction("shared", "readwrite");
        tx.objectStore("shared").put({ text, files }, "last");
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    }
  } catch { /* the app still opens */ }
  return Response.redirect("/", 303);
}
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method === "POST" && url.origin === location.origin && url.pathname === "/share") return event.respondWith(keepShared(event.request));
  if (event.request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/") || url.pathname === "/mcp") return;
  event.respondWith(fetch(event.request).then((response) => {
    // A link to one message is the same page as "/", which is kept already.
    if (!url.search) {
      const copy = response.clone();
      caches.open(CACHE).then((cache) => cache.put(event.request, copy));
    }
    return response;
  }).catch(() => caches.match(event.request, { ignoreSearch: true })));
});

self.addEventListener("push", (event) => {
  let shown = { title: "agent DM", body: "Notifications are on." };
  let place = {};
  try {
    const data = event.data?.json();
    if (data?.chat_id) place = { chat: data.chat_id, message: data.message_id };
    if (data?.title) shown = data;
  } catch { /* shown below without its text */ }
  if (!event.data) shown.body = "New message."; // a device that subscribed without keys gets no payload
  // Always shown, at once: Safari ends the subscription when a push shows nothing. The server skips the push while Owner is watching.
  const icon = face(shown.sender);
  event.waitUntil(Promise.all([
    self.registration.showNotification(shown.title, { body: shown.body, badge: "/badge.png", ...(icon && { icon: "/logos/" + icon + "-notice.png" }), tag: place.chat ? place.chat + ":" + place.message : "agent-dm", renotify: true, data: place }),
    // An open list moves that chat up at once.
    clients.matchAll({ type: "window" }).then((open) => { for (const client of open) client.postMessage({ refresh: true }); }),
  ]));
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const { chat, message } = event.notification.data || {};
  event.waitUntil(clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (open) => {
    const app = open.find((client) => client.frameType === "top-level"); // not the second pane
    if (!app) return clients.openWindow(chat ? "/?chat=" + encodeURIComponent(chat) + "&m=" + Number(message) : "/");
    if (chat) app.postMessage({ chat, message });
    return app.focus();
  }));
});
