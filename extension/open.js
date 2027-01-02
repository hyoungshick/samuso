// 대화를 연다. 그 대화가 열린 탭, 같은 서비스의 쉬고 있는 탭 순으로 찾아 쓰고, 둘 다 없을 때만 새 탭을 만든다.
// fresh: 새 작업. 같은 주소의 탭을 찾는 대신, 대화를 열어 본 탭(로그인되어 있다)을 먼저 쓴다.
const convOf = (url) => { // 주소 뒤의 ?artifact= 나 앞쪽 경로(/g/..., /u/1/...)가 달라도 같은 대화로 본다
  try { const u = new URL(url); return u.host + "|" + u.pathname.split("/").filter(Boolean).at(-1); } catch (e) { return ""; }
};
// 그 화면에 묻는다. 메모리 절약으로 내려간 탭(discarded)은 답할 화면이 없고 잃을 것도 없다
const isFree = async (t, url) => t.discarded ? true : (await tell(t.id, { type: "sd-free", url }, 1500)) || "답이 없음";
async function openConv(url, tabId, windowId, fresh = false) {
  const want = convOf(url), tabs = await getTabs(), all = [];
  for (const t of await chrome.tabs.query({ url: await sites() })) if (!(await isKeeperTab(t.id)) && t.windowId !== (await getKeep()).win) all.push(t); // 최소화해 둔 지켜보기 창은 쓰지 않는다
  let [tab] = all.filter((t) => !fresh && convOf(t.pendingUrl || t.url) === want)
    .sort((a, b) => (b.id === tabId) - (a.id === tabId) || (b.lastAccessed || 0) - (a.lastAccessed || 0));
  let move = false;
  if (!tab) {
    const host = want.split("|")[0], near = (t) => (t.windowId === windowId ? 1 : 0), idle = (t) => (tabs[t.id] && tabs[t.id].busy ? 0 : 1), known = (t) => (fresh && tabs[t.id] && !tabs[t.id].key.startsWith("path:") ? 1 : 0);
    const same = all.filter((t) => convOf(t.pendingUrl || t.url).split("|")[0] === host) // 떠나도 되는지는 그 화면이 답한다(isFree)
      .sort((a, b) => idle(b) - idle(a) || known(b) - known(a) || near(b) - near(a) || (b.lastAccessed || 0) - (a.lastAccessed || 0));
    const why = [];
    for (const t of same) {
      const free = await isFree(t, url);
      if (free === true) { tab = t; break; }
      why.push(free);
    }
    // 새 탭을 열었다면 그 까닭. 사무소 화면이 물으면 알려 준다
    await chrome.storage.session.set({ why: tab ? [] : why.length ? why : ["열려 있는 탭이 없음"] });
    move = !!tab;
  }
  if (!tab) return chrome.tabs.create({ url });
  if (!(await change(tab.id, { active: true }))) return chrome.tabs.create({ url }); // 그사이 닫혔다
  chrome.windows.update(tab.windowId, { focused: true }).catch(() => {}); // 창을 앞으로 못 가져와도 대화는 연다
  if (move && (fresh || !(await tell(tab.id, { type: "sd-go", url }))) && !(await change(tab.id, { url }))) await chrome.tabs.create({ url });
}
// 탭을 바꾼다. 사용자가 탭을 끌고 있으면 잠깐 실패하므로 조금 뒤 다시 한다. 탭이 없어졌을 때만 false
const RETRY_MS = 400;
async function change(tabId, to) {
  for (let i = 0; i < 5; i++) {
    try { await chrome.tabs.update(tabId, to); return true; } catch (e) { /* 아래에서 까닭을 가린다 */ }
    if (!(await chrome.tabs.get(tabId).catch(() => null))) return false;
    await new Promise((done) => setTimeout(done, RETRY_MS));
  }
  return true;
}
