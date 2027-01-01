// The app opens from its saved copy, without waiting for the network. A newer one is fetched behind it and used the next time.
const CACHE = "agent-dm-shell-13";
const PAGE = ["/", "/app.js", "/theme.js"]; // one version of the app: always replaced together
const SHELL = [...PAGE, "/fonts/geist.woff2", "/logos/grok.svg", "/logos/engineer.png", "/logos/duet.svg", "/logos/duet-line.svg", "/logos/claude.svg", "/logos/cursor.svg", "/icon-192.png"];
// Who wrote, as a picture. Notifications take no SVG, and an agent without one here gets none.
const face = (sender = "") => ["engineer", "cursor", "grok", "duet"].find((name) => sender.toLowerCase().includes(name));

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL.map((path) => new Request(path, { cache: "no-cache" })))).then(() => self.skipWaiting()));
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
      return Response.redirect("/", 303);
    }
  } catch { /* the app still opens, and says so */ }
  return Response.redirect("/?share=lost", 303);
}
const tags = (responses) => responses.map((r) => r?.headers.get("etag")?.replace(/^W\//, "")).join();
let updating = null;
/** Saves the server's version of the app if it changed, and tells the open pages which one is saved. */
const update = () => (updating ||= (async () => {
  try {
    const cache = await caches.open(CACHE);
    const [fresh, saved] = await Promise.all([
      Promise.all(PAGE.map((path) => fetch(path, { cache: "no-cache" }))),
      Promise.all(PAGE.map((path) => cache.match(path))),
    ]);
    if (!fresh.every((response) => response.ok)) return;
    const version = tags(fresh);
    if (version !== tags(saved)) {
      // Read whole first, so a dropped connection cannot leave half of each version.
      const bodies = await Promise.all(fresh.map((response) => response.blob()));
      await Promise.all(PAGE.map((path, i) => cache.put(path, new Response(bodies[i], { headers: fresh[i].headers }))));
    }
    for (const client of await clients.matchAll({ type: "window" })) client.postMessage({ version });
  } catch { /* offline: the saved copy stays */ }
})().finally(() => { updating = null; }));

self.addEventListener("message", (event) => { if (event.data?.check) event.waitUntil(update()); });
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method === "POST" && url.origin === location.origin && url.pathname === "/share") return event.respondWith(keepShared(event.request));
  if (event.request.method !== "GET" || url.origin !== location.origin) return;
  // A link to one message is the same page as "/".
  if (PAGE.includes(url.pathname)) {
    event.respondWith(caches.open(CACHE).then((cache) => cache.match(url.pathname)).then((saved) => saved || fetch(event.request)));
    // Later, so this page does not get its own /app.js from the next version. It runs here too, so a broken page can still be replaced.
    if (url.pathname === "/") event.waitUntil(new Promise((done) => setTimeout(done, 3000)).then(update));
    return;
  }
  if (!/^\/(logos|fonts|vendor)\/|^\/(icon|badge|manifest)[^/]*$/.test(url.pathname)) return;
  event.respondWith(caches.open(CACHE).then(async (cache) => {
    const saved = await cache.match(event.request);
    const fresh = fetch(event.request).then(async (response) => {
      if (response.ok) await cache.put(event.request, response.clone());
      return response;
    });
    if (!saved) return fresh;
    event.waitUntil(fresh.catch(() => {}));
    return saved;
  }));
});

// Chrome shows two actions at most, so the written reply also takes the No.
const actionsOf = (card) => card
  ? [{ action: "yes", title: "Yes" }, { action: "text", type: "text", title: "No or reply", placeholder: "no, or your reply" }]
  : [{ action: "text", type: "text", title: "Reply", placeholder: "Your reply" }];
/** Sends what was answered on the notification. If it fails, a notification says so and keeps the text. */
async function answerNotice(place, answer) {
  let problem = "Could not reach the server.";
  try {
    const response = await fetch("/api/notice", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: place.token, chat_id: place.chat, message_id: place.message, answer }) });
    if (response.ok) {
      for (const client of await clients.matchAll({ type: "window" })) client.postMessage({ refresh: true });
      return;
    }
    problem = (await response.json()).error.message;
  } catch { /* shown below */ }
  await self.registration.showNotification("Not sent · " + (place.title || "agent DM"), { body: problem + (answer.text ? "\n" + answer.text : ""), badge: "/badge.png", tag: place.chat + ":" + place.message, data: { chat: place.chat, message: place.message, failed: true } });
}

self.addEventListener("push", (event) => {
  let shown = { title: "agent DM", body: "Notifications are on." };
  let place = {};
  try {
    const data = event.data?.json();
    if (data?.chat_id) place = { chat: data.chat_id, message: data.message_id, token: data.token, card: data.card, title: data.title };
    if (data?.title) shown = data;
  } catch { /* shown below without its text */ }
  if (!event.data) shown.body = "New message."; // a device that subscribed without keys gets no payload
  // Always shown, at once: Safari ends the subscription when a push shows nothing. The server skips the push while Owner is watching.
  const icon = face(shown.sender);
  event.waitUntil(Promise.all([
    self.registration.showNotification(shown.title, { body: shown.body, ...(place.token && { actions: actionsOf(place.card) }), badge: "/badge.png", ...(icon && { icon: "/logos/" + icon + "-notice.png" }), tag: place.chat ? place.chat + ":" + place.message : "agent-dm", renotify: true, data: place }),
    // An open list moves that chat up at once.
    clients.matchAll({ type: "window" }).then((open) => { for (const client of open) client.postMessage({ refresh: true }); }),
  ]));
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const place = event.notification.data || {};
  const { chat, message } = place;
  const written = event.reply?.trim();
  if (event.action === "yes") return event.waitUntil(answerNotice(place, { yes: true }));
  // Without a text box on this device the button just opens the chat.
  if (event.action === "text" && written) return event.waitUntil(answerNotice(place, place.card && /^no[.!]*$/i.test(written) ? { yes: false } : { text: written }));
  // TWA/Chrome often reject Client.focus() on notification click. An uncaught reject aborts the
  // handler so openWindow never runs and the tap does nothing — Owner's "does not enter the app".
  event.waitUntil(clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (open) => {
    const url = chat ? "/?chat=" + encodeURIComponent(chat) + "&m=" + Number(message) : "/";
    const app = open.find((client) => client.frameType === "top-level"); // not the second pane
    if (!app) return clients.openWindow(url);
    try {
      await app.focus();
    } catch {
      return clients.openWindow(url);
    }
    if (!chat) return;
    // Navigate reloads the deep link once the window is up; postMessage alone can race a frozen TWA.
    if (typeof app.navigate === "function") {
      try {
        const navigated = await app.navigate(url);
        if (navigated) return;
      } catch { /* fall through to postMessage */ }
    }
    app.postMessage({ chat, message });
  }));
});
