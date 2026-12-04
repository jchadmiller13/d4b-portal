/* TFD District 4-B portal: background file that lets a phone or computer receive
   portal alerts while the portal is closed. It does not cache pages or data. */
self.window = self; // config.js sets window.FIREBASE_CONFIG
importScripts("https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js");
importScripts("config.js");

firebase.initializeApp(self.FIREBASE_CONFIG);
const messaging = firebase.messaging();

/* Alerts sent with a "notification" part are shown automatically by Firebase.
   This covers data-only alerts so nothing arrives silently. */
messaging.onBackgroundMessage(payload => {
  if (payload.notification) return;
  const d = payload.data || {};
  return self.registration.showNotification(d.title || "District 4-B", {
    body: d.body || "",
    icon: "icon-192.png",
    badge: "icon-192.png",
    data: { link: d.link || "./" }
  });
});

self.addEventListener("notificationclick", event => {
  const link = (event.notification.data && (event.notification.data.link || (event.notification.data.FCM_MSG && event.notification.data.FCM_MSG.fcmOptions && event.notification.data.FCM_MSG.fcmOptions.link))) || "./";
  event.notification.close();
  const url = new URL(link, self.registration.scope).href;
  event.waitUntil((async () => {
    const wins = await clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const w of wins) {
      if (w.url.startsWith(self.registration.scope)) { await w.focus(); if ("navigate" in w) { try { await w.navigate(url); } catch (e) {} } return; }
    }
    await clients.openWindow(url);
  })());
});
