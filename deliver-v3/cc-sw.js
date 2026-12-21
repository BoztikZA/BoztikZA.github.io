// Command Centre notification worker. It exists only so phones can show system notifications
// (Android Chrome requires a service worker). It has no fetch handler and caches nothing.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const view = /^[a-z]{3,20}$/.test(event.notification.data?.view || "") ? event.notification.data.view : "overview";
  event.waitUntil((async () => {
    const dashboardUrl = new URL("dashboard.html", self.registration.scope);
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const open = windows.find((client) => {
      try {
        const url = new URL(client.url);
        return url.origin === dashboardUrl.origin && url.pathname === dashboardUrl.pathname;
      } catch {
        return false;
      }
    });

    if (open) {
      try {
        await open.focus();
        open.postMessage({ type: "cc-open", view });
        return;
      } catch {
        // A stale or unfocusable dashboard must not prevent opening a working one.
      }
    }
    await self.clients.openWindow(`${dashboardUrl.href}#view=${encodeURIComponent(view)}`);
  })());
});
