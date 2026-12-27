// Notifications only: nothing is cached, so a deploy shows up as soon as the page reloads.
self.addEventListener("push", (event) =>
  event.waitUntil(self.registration.showNotification("agent DM", { body: "An agent replied.", icon: "/icon-192.png", tag: "reply", renotify: true })));
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(clients.matchAll({ type: "window" }).then((open) => (open[0] ? open[0].focus() : clients.openWindow("/"))));
});
