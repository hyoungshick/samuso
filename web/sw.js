// 브라우저의 알림. 사무소 화면이 닫혀 있어도 온다
addEventListener("install", () => skipWaiting()); // 고친 것이 바로 쓰이게
addEventListener("push", (e) => {
  let m = {}; try { m = (e.data && e.data.json()) || {}; } catch (err) { /* 빈 알림 */ }
  const show = registration.showNotification(m.title || "AI 사무소", { body: m.body || "", icon: "/icon192.png", tag: "sd-" + (m.id || 0), renotify: true, data: { url: m.url || "", id: m.id || 0 } });
  // 시험 알림이 정말 도착했는지 사무소 화면이 알 수 있게 한다
  e.waitUntil(show.then(() => true, () => false).then(async (shown) => { for (const page of await pages()) page.postMessage({ arrived: m.id || 0, shown }); }));
});
const pages = () => clients.matchAll({ type: "window", includeUncontrolled: true });
// 사무소가 열려 있고 확장이 있으면 사무소에 맡긴다. 그러면 이미 열린 탭에서 열린다. 아니면 새 탭으로 연다
async function openResult({ url, id }) {
  for (const page of url ? await pages() : []) {
    const took = await new Promise((done) => {
      const ch = new MessageChannel();
      ch.port1.onmessage = (e) => done(e.data === true);
      page.postMessage({ open: url, id }, [ch.port2]);
      setTimeout(() => done(false), 500);
    });
    if (took) return;
  }
  return clients.openWindow(url || "/");
}
addEventListener("notificationclick", (e) => { e.notification.close(); e.waitUntil(openResult(e.notification.data || {})); });
