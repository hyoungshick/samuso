// 탭마다 어떤 대화가 일하는 중인지 기억하고, 바뀐 것을 사무소에 알린다. 여기의 함수는 모두 serial 안에서 부른다.
const SETTLE_MS = 2500; // 중지 버튼이 잠깐 사라졌다 다시 나타나는 경우를 걸러 내는 대기 시간
const YOUNG_MS = 20000; // 막 연 화면에 진행 표시가 나타나기를 기다리는 시간
const LABELS = { claude: "Claude", chatgpt: "ChatGPT", gemini: "Gemini", local: "로컬 LLM" };
const settleTimers = new Map();

async function getTabs() {
  return (await chrome.storage.session.get("tabs")).tabs || {};
}
async function setTabs(tabs) {
  await chrome.storage.session.set({ tabs });
  const n = Object.values(tabs).filter((t) => t.busy).length;
  chrome.action.setBadgeText({ text: n ? String(n) : "" });
  chrome.action.setBadgeBackgroundColor({ color: "#c2760c" });
}
// 왼쪽 목록의 이름과 진행 표시. 그 서비스 탭이 하나라도 열려 있으면 다른 대화가 끝나는 때도 안다.
async function onList(tabId, msg) {
  const watching = [];
  for (const [id, t] of Object.entries(await getTabs())) if (t.provider === msg.provider && await isWatching(Number(id))) watching.push(t.key);
  // 사무소는 이름을 기억하므로 새로 생겼거나 바뀐 것만 보낸다. 탭을 많이 열어 두어도 무료 한도를 넘지 않게 하기 위해서다.
  let { sentTitles: sent } = await chrome.storage.session.get("sentTitles");
  sent = sent || {};
  const told = sent[msg.provider] || (sent[msg.provider] = {});
  const items = msg.items.filter((i) => typeof i.running === "boolean" || told[i.key] !== i.title);
  if (!items.length) return;
  const res = await post({ provider: msg.provider, items: items.map((i) => ({ ...i, watching: watching.includes(i.key) })) }, "/api/titles");
  if (res) {
    for (const i of items) if (!i.stale) told[i.key] = i.title;
    await chrome.storage.session.set({ sentTitles: sent });
  }
  for (const n of (res && res.notices) || []) toast(tabId, n.url, n.title, n.message, true);
}

async function isWatching(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    const win = await chrome.windows.get(tab.windowId);
    return !!(tab.active && win.focused);
  } catch (e) {
    return false;
  }
}

// other: 이 탭이 아닌 다른 대화의 알림.
function toast(tabId, url, title, message, other) {
  chrome.notifications.create("sd:" + (other ? -1 : tabId) + ":" + Date.now() + ":" + url, {
    type: "basic", iconUrl: "icon128.png", title, message: message || "대화가 끝났습니다",
  });
}

const base = (rec) => ({ provider: rec.provider, key: rec.key, title: rec.title, url: rec.url, icon: rec.icon });

// 답이 끝나기 전에 그 대화를 떠났다. 끝까지 보는 일은 다른 탭의 목록과 지켜보기 창(keeper.js)이 한다. 여기서 탭을 새로 열지 않는다.
// 번호가 나오기 전에 떠난 새 대화만은 누구도 다시 찾을 수 없으므로 닫혔다고 알린다.
async function leave(rec) {
  if (rec.mine !== false && rec.key.startsWith("path:")) await post({ ...base(rec), state: "closed" });
}

const sameChat = (a, b) => a.provider === b.provider && a.key === b.key;

async function onState(tabId, s) {
  const tabs = await getTabs();
  let prev = tabs[tabId];
  const same = prev && sameChat(prev, s);
  const rec = { provider: s.provider, key: s.key, title: s.title || (same ? prev.title : ""), url: s.url, icon: s.icon || (same ? prev.icon : ""), busy: false, reported: false, sure: !!s.sure };

  if (prev && !same) {
    const fresh = prev.provider === s.provider && prev.key.startsWith("path:") && !s.key.startsWith("path:");
    if (prev.busy && fresh) {
      // 새 대화의 주소가 확정된 경우: 같은 대화로 잇는다
      const r = await post({ ...base(rec), state: "running", prev_key: prev.key });
      prev = { ...prev, key: s.key, title: rec.title, ...(r ? { mine: !!r.session_id, owed: false } : {}) };
    } else {
      cancelSettle(tabId);
      delete tabs[tabId];
      if (prev.busy) await leave(prev);
      prev = undefined;
    }
  }
  if (prev && prev.mine !== undefined) rec.mine = prev.mine;
  const report = async (ev) => { const r = await post(ev); if (r) rec.mine = !!r.session_id; return r; };
  if (prev && prev.told && !s.busy) rec.told = true;

  if (s.busy) {
    cancelSettle(tabId);
    // told: 끝남을 전하지 못한 채 다시 일을 시켰다. 새로 알려야 밀린 끝남이 이 일을 끝내지 않는다
    if (!prev || !prev.busy || prev.title !== rec.title || prev.owed || prev.told) await report({ ...base(rec), state: "running" });
    Object.assign(rec, { busy: true, reported: true });
  } else if (prev && prev.busy) { // 전하지 못한 끝남도 여기로 와서 다시 전해진다
    Object.assign(rec, { busy: true, reported: true });
    // 새로 연 탭은 진행 표시가 늦게 나타날 수 있으므로 한동안 기다려 본다
    const wait = s.young ? YOUNG_MS : SETTLE_MS;
    if (!settleTimers.has(tabId)) scheduleSettle(tabId, wait);
  } else {
    rec.reported = !!(prev && prev.reported);
    // 대화를 열었거나 이름이 바뀌었으면 이름을 맞춘다. 관리하지 않는 대화면 AI 사무소가 무시한다.
    if (!s.key.startsWith("path:") && (!prev || prev.title !== rec.title)) {
      const r = await report({ ...base(rec), state: "title" });
      // 사무소는 아직 일하는 중으로 안다(끝나기 전에 떠났거나 그사이 확장이 갱신됐다). 이 PC가 시킨 일이거나 막 연 화면이면 조금 더 지켜본 뒤 바로잡는다
      if (r && r.running && (r.yours || s.young)) {
        Object.assign(rec, { busy: true, reported: true });
        cancelSettle(tabId);
        scheduleSettle(tabId, YOUNG_MS);
      }
    }
  }
  tabs[tabId] = rec;
  await setTabs(tabs);
}

// 타이머가 울린 뒤에도 serial 대기열에 남아 있을 수 있다. 지금 예약한 확인만 실행한다.
function scheduleSettle(tabId, wait) {
  const check = {};
  check.timer = setTimeout(() => serial(() => {
    if (settleTimers.get(tabId) !== check) return;
    return settle(tabId);
  }), wait);
  settleTimers.set(tabId, check);
}

function cancelSettle(tabId) {
  clearTimeout(settleTimers.get(tabId)?.timer);
  settleTimers.delete(tabId);
}

async function settle(tabId) {
  settleTimers.delete(tabId);
  const tabs = await getTabs();
  const rec = tabs[tabId];
  if (!rec || !rec.busy) return;
  const now = await tell(tabId, { type: "sd-probe" });
  if (!now) {
    // 멈춘 탭은 같은 화면임을 확인할 수 있을 때만 마지막 보고를 믿는다.
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    const url = tab?.pendingUrl || tab?.url;
    if (!url || tab.discarded || !rec.url || url.split(/[?#]/, 1)[0] !== rec.url.split(/[?#]/, 1)[0]) return;
  }
  // 기다리는 사이 다른 대화로 옮겼으면 새 화면으로 이전 대화의 끝을 판단하지 않는다.
  if (now && !sameChat(rec, now)) return onState(tabId, now);
  if (now && now.busy) return; // 아직 진행 중
  if (now && now.title) rec.title = now.title;
  const watching = await isWatching(tabId);
  const res = await post({ ...base(rec), state: "done", watching });
  rec.busy = !res; // 전하지 못했으면 끝난 것을 다시 전할 때까지 남겨 둔다
  await setTabs(tabs);
  if (rec.told) return; // 못 전한 끝남을 다시 전한 것이라 알림은 이미 띄웠다
  if (!res) { rec.told = true; await setTabs(tabs); }
  if (res ? res.notify : !watching && rec.mine) {
    toast(tabId, rec.url, res ? res.title : (LABELS[rec.provider] || rec.provider) + " 완료", res ? res.message : rec.title);
  }
}

async function mine(msg) {
  const tabs = await getTabs();
  for (const t of Object.values(tabs)) if (t.key === msg.key && (!msg.provider || t.provider === msg.provider)) t.mine = true;
  await setTabs(tabs);
}
// 탭이 닫혔거나 다른 사이트로 갔다
async function onGone(tabId) {
  const tabs = await getTabs(), rec = tabs[tabId];
  if (!rec) return;
  cancelSettle(tabId);
  delete tabs[tabId];
  if (rec.busy) await leave(rec);
  await setTabs(tabs);
}

// 소식은 놓칠 수 있다(확장이 갱신됨, 탭이 멈췄다 깨어남, 다른 사이트로 옮김). 일하는 중으로 아는 탭을 가끔 직접 다시 확인해 바로잡는다.
async function recheck() {
  const all = await sites();
  for (const [id, rec] of Object.entries(await getTabs())) {
    const tabId = Number(id), tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab || tab.discarded || !inSites(tab.pendingUrl || tab.url, all)) { await onGone(tabId); continue; }
    if (!rec.busy || settleTimers.has(tabId)) continue;
    const now = await tell(tabId, { type: "sd-probe" });
    if (now) await onState(tabId, now);
    else { // 답이 없는 탭의 옛 기록은 증거로 치지 않는다
      const tabs = await getTabs();
      if (tabs[id]) { tabs[id].sure = false; await setTabs(tabs); }
      inject(tabId);
    }
  }
}
