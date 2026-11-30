// Ruby's service worker: makes Ruby installable as an app. Everything still
// comes from the PC (Ruby needs it to think), so requests simply pass through.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {});
// tapping a notification brings Ruby to the front
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window" }).then((w) => (w[0] ? w[0].focus() : self.clients.openWindow("/"))));
});
