// 확장의 뒤에서 도는 부분. 여기서는 일어난 일을 받아 맡은 곳에 넘기기만 한다.
// tools.js 공통, office.js 사무소와의 통신, tabs.js 탭 상태, open.js 대화 열기, keeper.js 다른 기기에서 시킨 일 지켜보기, quota.js 남은 사용량
importScripts("tools.js", "office.js", "tabs.js", "open.js", "keeper.js", "quota.js");

every("rules", 1, 60);
every("keep", 0.5, KEEP_MIN);
serial(() => hookOffice());
serial(() => hookLocals());

async function onAlarm(name) {
  if (name === "rules") return getRules();
  if (name === "keep") { await serial(payOwed); await serial(recheck); await readUsage(); return keepWatch(); } // payOwed: Chrome 을 껐다 켜기 전에 못 전한 것까지
  if (!(await chrome.storage.session.get("missed")).missed) return;
  if (await isLinked()) return serial(resync);
  if (await getToken()) chrome.alarms.create("retry", { delayInMinutes: 2 });
}

const isHub = async (url) => { try { return new URL(url).origin === (await getHome()); } catch (e) { return false; } };
// AI 사무소 화면의 물음: 확장이 있는지, 접속 열쇠 받기, 다시 불러오기
async function onPage(msg, sender) {
  if (!(await isHub(sender.url))) return null;
  if (msg.what === "reload") { setTimeout(() => chrome.runtime.reload(), 300); return { version: VERSION }; } // 새 파일을 덮어쓴 뒤 누른다
  if (msg.what === "connect" && typeof msg.token === "string") await chrome.storage.local.set({ token: msg.token });
  const linked = await isLinked(), store = (await chrome.management.getSelf()).installType === "normal"; // 스토어에서 설치했으면 업데이트를 Chrome 이 한다
  if (msg.what === "connect" && linked) serial(resync); // 연결 전에 놓친 것을 다시 모은다
  return { version: VERSION, linked, store, locals: await getLocals(), why: (await chrome.storage.session.get("why")).why || [] };
}

// 답을 돌려주는 물음. 실패해도 꼭 답해서 묻는 쪽이 기다리지 않게 한다
const ASKS = {
  "sd-page": (msg, sender) => (sender.tab ? onPage(msg, sender) : null),
  "sd-rules": async () => (await fetch(chrome.runtime.getURL("rules.json"))).json(),
  "sd-office": () => serial(setOffice), // 확장 창에서 권한까지 받았다
  "sd-local": (msg, sender) => (!String(sender.url).startsWith(chrome.runtime.getURL("")) ? null : serial(() => (msg.off ? removeLocal(msg.off) : addLocal()))),
};
// 듣기만 하는 소식. 온 차례대로 하나씩 처리한다
const NEWS = {
  // 탭에 보이는 서비스 아이콘의 주소를 함께 넘겨 대시보드가 같은 아이콘을 쓰게 한다.
  "sd-state": async (msg, tab) => { if (!(await isKeeperTab(tab.id))) await onState(tab.id, { ...msg, icon: msg.own === false ? "" : tab.favIconUrl }); await onUsagePage(tab.id, msg.url); },
  "sd-titles": async (msg, tab) => {
    // 지켜보기 창은 이름만 맞춘다(목록이 스스로 바뀌는 Claude 는 그대로 믿는다). 일하는 중인지는 keeper.js 가 직접 들어가 보고 정한다
    if (msg.provider !== "claude" && await isKeeperTab(tab.id)) msg.items = msg.items.filter((i) => !i.stale).map(({ key, title }) => ({ key, title }));
    await onList(tab.id, msg);
  },
  "sd-open": async (msg, tab, sender) => {
    if (await isHub(sender.url) && inSites(msg.url, await sites())) await openConv(msg.url, 0, tab.windowId, !!msg.fresh);
  },
  "sd-usage": async ({ provider, week, short }) => { await send({ provider, week, short }, "/api/usage"); }, // 놓쳐도 다음 차례에 다시 읽으므로 post 로 간직하지 않는다
  "sd-deleted": async (msg) => { for (const key of msg.keys) await post({ provider: msg.provider, key, state: "deleted" }); },
};
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  const type = msg && msg.type;
  if (ASKS[type]) {
    Promise.resolve().then(() => ASKS[type](msg, sender)).then((out) => reply(out === undefined ? null : out), () => reply(null));
    return true;
  }
  if (type === "sd-mine") serial(() => mine(msg)); // 확장 창에서 지금 보는 대화를 넣었다. 확장 창은 탭이 아니다
  else if (NEWS[type] && sender.tab) serial(() => NEWS[type](msg, sender.tab, sender));
});

chrome.alarms.onAlarm.addListener((alarm) => onAlarm(alarm && alarm.name));
chrome.permissions.onAdded.addListener(() => { serial(setOffice); serial(addLocal); });
chrome.windows.onRemoved.addListener((windowId) => onWindowGone(windowId));
chrome.tabs.onRemoved.addListener((tabId) => serial(() => onGone(tabId)));
chrome.notifications.onClicked.addListener((id) => {
  const [, tabId, , ...url] = id.split(":");
  chrome.notifications.clear(id);
  return serial(() => openConv(url.join(":"), Number(tabId)));
});
// 새로 설치되거나 갱신되면 이미 열려 있는 대화 탭에도 바로 들어간다. 탭을 새로고침할 필요가 없다.
chrome.runtime.onInstalled.addListener(async () => {
  await serial(() => hookOffice(true));
  await serial(() => hookLocals(true));
  await getRules();
  await serial(resync);
});
