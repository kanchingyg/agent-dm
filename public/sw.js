// Notifications only: nothing is cached, so a deploy shows up as soon as the page reloads.
const NOTICE = { done: "An agent finished.", question: "An agent asked a question.", reply: "An agent replied." };
self.addEventListener("push", (event) => {
  let kind = "reply";
  try {
    const data = event.data?.json();
    if (data?.kind === "done" || data?.kind === "question") kind = data.kind;
  } catch { /* a payload-less push keeps the default notice */ }
  event.waitUntil(self.registration.showNotification("agent DM", { body: NOTICE[kind], icon: "/icon-192.png", tag: kind, renotify: true }));
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(clients.matchAll({ type: "window" }).then((open) => (open[0] ? open[0].focus() : clients.openWindow("/"))));
});
