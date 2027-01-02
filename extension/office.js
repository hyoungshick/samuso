// 사무소와의 통신: 주소와 권한, 접속 열쇠, 보고, 감지 규칙
const POST_MS = 15000;

// 사무소 주소는 사용자가 확장 창에서 "연결"을 눌러 정하고, 접속 열쇠는 그 사무소 화면이 저절로 넘겨준다.
const getHome = async () => (await chrome.storage.local.get("home")).home || "";
const pattern = (origin) => { const u = new URL(origin); return u.protocol + "//" + u.hostname + "/*"; };
// 사무소 화면에서 일할 스크립트를 걸어 둔다. 확장이 갱신되면 풀리므로 깨어날 때마다 확인한다.
async function hookOffice(again) {
  const home = await getHome();
  await hook("office", home ? [home] : [], "link.js", again);
}
// 로컬 LLM 화면에는 다른 서비스와 똑같은 감지 스크립트를 건다
const hookLocals = async (again) => hook("local", await getLocals(), "content.js", again);
async function hook(id, origins, file, again) {
  const matches = [];
  for (const m of new Set(origins.map(pattern))) if (await chrome.permissions.contains({ origins: [m] })) matches.push(m);
  const [old] = await chrome.scripting.getRegisteredContentScripts({ ids: [id] });
  if (!again && (old ? old.matches : []).slice().sort().join() === matches.slice().sort().join()) return;
  if (old) await chrome.scripting.unregisterContentScripts({ ids: [id] });
  if (!matches.length) return;
  await chrome.scripting.registerContentScripts([{ id, matches, js: [file], runAt: "document_idle" }]);
  for (const tab of await chrome.tabs.query({ url: matches })) chrome.scripting.executeScript({ target: { tabId: tab.id }, files: [file] }).catch(() => {});
}
// 로컬 LLM 화면을 잇는다. setOffice 와 같은 까닭으로 고른 주소(wantLocal)를 적어 두고 여기서 마무리한다.
async function addLocal() {
  const { wantLocal } = await chrome.storage.local.get("wantLocal"), locals = await getLocals();
  if (!wantLocal || !(await chrome.permissions.contains({ origins: [pattern(wantLocal)] }))) return false;
  await chrome.storage.local.set({ wantLocal: "", locals: [...locals.filter((o) => o !== wantLocal), wantLocal] });
  await hookLocals(true);
  return true;
}
async function removeLocal(origin) {
  const locals = (await getLocals()).filter((o) => o !== origin), home = await getHome();
  await chrome.storage.local.set({ locals });
  for (const tab of await chrome.tabs.query({ url: origin + "/*" })) await inject(tab.id); // 다시 읽은 스크립트는 연결된 주소가 아님을 보고 멈춘다
  await hookLocals(true);
  if (![home, ...locals].some((o) => o && pattern(o) === pattern(origin))) await chrome.permissions.remove({ origins: [pattern(origin)] }).catch(() => {});
  return true;
}
// 권한 창이 뜨면 확장 창이 닫힐 수 있으므로, 고른 주소(want)를 적어 두고 여기서 마무리한다.
function setOffice() { return reportSerial(changeOffice); }
async function changeOffice() {
  const { want } = await chrome.storage.local.get("want");
  if (!want || !(await chrome.permissions.contains({ origins: [pattern(want)] }))) return false;
  const old = await getHome();
  try { if (typeof (await (await fetch(want + "/api/hello", { cache: "no-store", signal: AbortSignal.timeout(POST_MS) })).json()).claimed !== "boolean") throw 0; } catch (e) { await chrome.storage.local.set({ want: "" }); return false; }
  await chrome.storage.local.set({ want: "", home: want, ...(old !== want ? { token: "", owed: {} } : {}) });
  if (old && old !== want && !(await getLocals()).some((o) => pattern(o) === pattern(old))) chrome.permissions.remove({ origins: [pattern(old)] }).catch(() => {});
  await hookOffice(true);
  await getRules();
  return true;
}
const getToken = async () => (await chrome.storage.local.get("token")).token || "";

// 보고한다. 전하지 못했으면(연결 전, 인터넷 끊김) 표시해 두었다가 연결되면 resync 로 지금 상태를 다시 모은다.
// 일반 탭과 지켜보기는 서로 다른 실행 흐름이다. 보고와 미전송 기록 변경은
// 한 대기열에서 끝까지 처리해 같은 저장본을 읽고 서로 덮어쓰지 않게 한다.
let reportChain = Promise.resolve();
function reportSerial(work) {
  const run = reportChain.then(work);
  reportChain = run.catch(() => {});
  return run;
}
function post(ev, path = "/api/events") {
  return reportSerial(() => report(ev, path));
}
async function report(ev, path) {
  if (!(await getHome())) return null;
  const { res, status } = await send(ev, path);
  if (again(status)) {
    await later();
    await owe(ev, path);
  } else if (res) await settled(ev);
  return res;
}
const again = (status) => status !== 200 && !(status >= 400 && status < 500 && ![401, 408, 429].includes(status)); // 잘못된 보고는 다시 보내도 같다
async function later() {
  await chrome.storage.session.set({ missed: true });
  chrome.alarms.create("retry", { delayInMinutes: 1 });
}
// 끝남과 삭제는 전하지 못한 채 탭이 닫히거나 다른 대화로 옮기면 다시 알 길이 없다. Chrome 을 껐다 켜도 남게 적어 두었다가 연결되면 전한다.
const OWED = 200, ENDS = ["done", "closed", "deleted"];
const getOwed = async () => (await chrome.storage.local.get("owed")).owed || {};
const facts = (ev) => (ev.items || [ev]).map((i) => ({ id: (ev.provider || "") + "|" + i.key, i })); // 보고 하나, 또는 목록의 항목들
async function owe(ev, path) {
  const owed = await getOwed();
  for (const { id, i } of facts(ev)) {
    const end = path === "/api/titles" ? i.running === false : ENDS.includes(i.state), start = i.running === true || i.state === "running";
    if (!i.key || (!end && !start)) continue; // 이름만 바뀐 것
    delete owed[id]; // 대화마다 마지막 소식만
    if (end) owed[id] = { path, provider: ev.provider, i, at: Date.now() };
  }
  await chrome.storage.local.set({ owed: Object.fromEntries(Object.entries(owed).slice(-OWED)) });
}
async function settled(ev) { // 더 새로운 소식을 전했으면 밀린 것은 필요 없다
  const owed = await getOwed(), ids = facts(ev).filter(({ i }) => owed[(ev.provider || "") + "|" + i.key] && (ENDS.concat("running").includes(i.state) || typeof i.running === "boolean")).map((f) => f.id);
  if (!ids.length) return;
  for (const id of ids) delete owed[id];
  await chrome.storage.local.set({ owed });
}
async function payOwed() { // 오래된 것부터. 각 보고 사이에 새 보고도 받을 수 있게 한다
  const home = await getHome(), start = Date.now();
  for (const id of Object.keys(await getOwed())) {
    const next = await reportSerial(async () => {
      if (home !== await getHome()) return false; // 다른 사무소로 연결했다
      const owed = await getOwed(), item = owed[id];
      if (!item) return true; // 그동안 더 새로운 소식을 전했다
      const { path, provider, i, at } = item;
      const it = { ...i, late: Math.max(0, (Date.now() - at) / 1000) };
      if (again((await send(path === "/api/titles" ? { provider, items: [it] } : it, path)).status)) {
        await later();
        return false;
      }
      delete owed[id];
      await chrome.storage.local.set({ owed });
      return true;
    });
    if (!next) return;
    if (Date.now() - start >= 20000) { await later(); return; } // 오래 밀린 보고 때문에 다른 탭 확인이 밀리지 않게 한다
  }
}
async function send(ev, path) {
  const home = await getHome();
  const token = await getToken();
  let res = null, status = 0;
  try {
    const r = await fetch(home + path, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + token }, body: JSON.stringify({ ...ev, v: VERSION }), signal: AbortSignal.timeout(POST_MS),
    });
    status = r.status;
    if (r.ok) res = await r.json();
    // 사무소에서 이 기기를 끊었다. 잠깐 끊긴 것과 달리 다시 해도 소용없으므로 열쇠를 버린다. 사무소를 열면 새로 받는다
    else if (r.status === 401 && token && token === await getToken()) await chrome.storage.local.set({ token: "" });
  } catch (e) { /* 아래에서 다시 시도하도록 표시한다 */ }
  await chrome.storage.local.set({ ok: !!res });
  return { res, status: res ? 200 : status === 200 ? 0 : status };
}
// 열린 탭 모두에게 지금 상태를 처음부터 다시 말해 달라고 한다. 대답하지 않는 탭에는 스크립트를 새로 넣는다.
async function resync() {
  await chrome.storage.session.set({ missed: false, sentTitles: null });
  await payOwed();
  const tabs = await getTabs();
  for (const t of Object.values(tabs)) t.owed = true;
  await setTabs(tabs);
  for (const tab of await chrome.tabs.query({ url: await sites() })) {
    if (tab.discarded) continue;
    tell(tab.id, { type: "sd-again" }).then((said) => said || inject(tab.id));
  }
}
const isLinked = async () => {
  const token = await getToken();
  try { return !!token && (await fetch((await getHome()) + "/api/devices", { headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(POST_MS) })).ok; } catch (e) { return false; }
};
// 감지 규칙을 사무소에서 받아 둔다. 사이트 화면이 바뀌어 규칙을 고쳐도 확장을 다시 설치할 필요가 없다.
async function getRules() {
  if (!(await getHome())) return;
  try {
    const rules = await (await fetch((await getHome()) + "/rules.json", { cache: "no-store", signal: AbortSignal.timeout(POST_MS) })).json(), text = JSON.stringify(rules), old = (await chrome.storage.local.get("rulesText")).rulesText;
    for (const r of [...Object.values(rules.sites), ...(rules.local ? [rules.local] : [])]) { for (const k of ["conv", "strip"]) new RegExp(r[k]); for (const k of ["listBusy", "pinned"]) if (r[k]) new RegExp(r[k]); } // 잘못된 규칙이면 여기서 멈추고 쓰던 것을 계속 쓴다
    for (const { usage: u } of Object.values(rules.sites)) if (u) for (const k of ["path", "week", "short"]) new RegExp(u[k] || "");
    new RegExp(rules.stop);
    if (rules.attached) new RegExp(rules.attached);
    if (text === old) return; // 저장소는 항목 순서를 바꾸므로 글자 그대로 따로 둔 것과 견준다
    await chrome.storage.local.set({ rules, rulesText: text });
    for (const tab of await chrome.tabs.query({ url: await sites() })) inject(tab.id);
  } catch (e) { /* 다음에 다시 받는다 */ }
}
