// Command Centre notification worker. It exists only so phones can show system notifications
// (Android Chrome requires a service worker). It has no fetch handler and caches nothing.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const view = /^[a-z]{3,20}$/.test(event.notification.data?.view || "") ? event.notification.data.view : "overview";
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const open = windows.find((c) => new URL(c.url).pathname.endsWith("/dashboard.html"));
    if (open) { await open.focus(); open.postMessage({ type: "cc-open", view }); return; }
    await self.clients.openWindow(`dashboard.html#view=${view}`);
  })());
});
