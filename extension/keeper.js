// 다른 기기에서 시킨 일 지켜보기.
// ChatGPT 와 Gemini 는 집이나 휴대폰에서 시킨 일을, 열려 있는 탭에 저절로 보여 주지 않는다. 그래서 최소화된 창을 하나 두고
// 가끔 목록을 새로 열어, 움직임이 있는 대화만 들어가 본다. 너무 자주 열면 서비스가 계정 전체를 막으므로(Too many requests) 여는 횟수는 pace 한 곳에서 정한다. Claude 는 열린 화면이 스스로 바뀌므로 탭 하나만 함께 둔다.
// 여러 PC에 확장이 있어도 한 대만 맡는다. 누가 맡을지는 사무소가 정한다(/api/keep).
const KEEP_MIN = 2, VISITS = 4;
const RUN_TURNS = 2, IDLE_TURNS = 5, REST_TURNS = 15; // 차례(2분) 수. 확인할 일이 있을 때, 없을 때, 목록을 못 볼 때 가장 길게 쉬는 만큼
const HOMES = { chatgpt: "https://chatgpt.com/", gemini: "https://gemini.google.com/app", claude: "https://claude.ai/recents" };
const BLIND = "목록을 못 봄";
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

// 목록에서 다른 대화를 앞질러 올라온 것과 새로 생긴 것. 일을 시키면 그 대화가 위로 올라온다.
function movedUp(was, now) {
  if (!was.length) return [];
  const at = new Map(was.map((k, i) => [k, i]));
  return now.filter((k, i) => at.has(k) ? now.slice(i + 1).some((x) => at.has(x) && at.get(x) < at.get(k))
    : now.slice(i + 1).some((x) => at.has(x))); // 목록 끝에 더 불러와진 오래된 대화는 새것이 아니다
}

const getKeep = async () => (await chrome.storage.session.get("keep")).keep || {};
// 이 창의 탭은 우리가 이리저리 옮기는 것이라 보통 탭의 보고로 다루지 않는다.
async function isKeeperTab(tabId) {
  const { tabs = {} } = await getKeep();
  return Object.values(tabs).includes(tabId);
}

async function keeperWindow() {
  const keep = await getKeep();
  if (keep.win && await chrome.windows.get(keep.win).catch(() => null)) {
    // 창은 그대로인데 탭만 닫혔거나 다른 창으로 옮겨졌으면 그 탭만 채운다. 창을 새로 만들지 않는다
    for (const [name, id] of Object.entries(keep.tabs)) {
      const tab = await chrome.tabs.get(id).catch(() => null);
      if (!tab || tab.windowId !== keep.win) keep.tabs[name] = (await chrome.tabs.create({ windowId: keep.win, url: HOMES[name], active: false })).id;
    }
    await chrome.storage.session.set({ keep });
    return keep;
  }
  // Chrome 을 다시 켜며 되살아난 지난번 창이 있으면 치운다. 최소화된 채 세 서비스만 들어 있는 창이다.
  const mark = (await chrome.storage.local.get("keepMark")).keepMark;
  if (mark) for (const w of await chrome.windows.getAll({ populate: true })) {
    const hosts = (w.tabs || []).map((t) => { try { return new URL(t.pendingUrl || t.url).hostname; } catch (e) { return ""; } }).sort().join();
    if (w.state === "minimized" && hosts === "chatgpt.com,claude.ai,gemini.google.com") await chrome.windows.remove(w.id).catch(() => {});
  }
  const win = await chrome.windows.create({ url: [HOMES.chatgpt, HOMES.gemini, HOMES.claude], state: "minimized", focused: false });
  const ids = win.tabs || (await chrome.tabs.query({ windowId: win.id })), tabs = { chatgpt: ids[0].id, gemini: ids[1].id, claude: ids[2].id };
  for (const id of Object.values(tabs)) chrome.tabs.update(id, { autoDiscardable: false }).catch(() => {});
  const fresh = { win: win.id, tabs, order: keep.order || {}, turn: 0, at: keep.at || 0 };
  await chrome.storage.session.set({ keep: fresh });
  await chrome.storage.local.set({ keepMark: true });
  return fresh;
}
// 사용자가 이 창을 닫았으면 원하지 않는다는 뜻이므로 Chrome 을 다시 켤 때까지 만들지 않는다. 소식이 끊기면 다른 PC가 이어받는다
async function onWindowGone(windowId) {
  const keep = await getKeep();
  if (!keep.win || keep.win !== windowId) return; // closeKeeper 가 닫은 것은 기억을 먼저 지우므로 여기 걸리지 않는다
  await chrome.storage.session.set({ shut: true });
  await chrome.storage.session.remove("keep");
}
async function closeKeeper() {
  const keep = await getKeep();
  await chrome.storage.session.remove("keep");
  if (keep.win) await chrome.windows.remove(keep.win).catch(() => {});
}

// 주소를 열고 화면이 자리 잡을 때까지 물어본다. ok 가 참인 답을 받으면 바로, 아니면 마지막 답을 돌려준다.
// url 이 없으면 열려 있는 화면을 그대로 두고 더 지켜본다.
async function visit(tabId, url, ask, ok, ms) {
  if (url) await chrome.tabs.update(tabId, { url });
  await pause(1500);
  for (let i = 0; i < 25 && (await chrome.tabs.get(tabId)).status !== "complete"; i++) await pause(1000);
  let last = null;
  for (const end = Date.now() + ms; Date.now() < end; await pause(1500)) {
    last = (await tell(tabId, { type: ask })) || last;
    if (last && ok(last)) return last;
  }
  return last;
}

// 이번 차례에 이 서비스를 열어 볼까. Claude 는 열어 둔 화면이 스스로 바뀌어 새로 여는 일이 드물므로 매번 본다
async function pace(provider, keep, managed, ask) {
  if (provider === "claude") return true;
  if (ask && !managed.length) return false; // 직접 넣은 대화만 다루는데 넣은 것이 없다
  const { at, blind = 0 } = (keep.pace || {})[provider] || {};
  if (at === undefined) return true;
  if (blind) return keep.turn - at >= Math.min(IDLE_TURNS * blind, REST_TURNS); // 막혔거나 로그인이 풀렸다. 볼수록 더 막히므로 점점 오래 쉰다
  const watched = Object.values(await getTabs()).filter((t) => t.provider === provider && t.busy && t.sure).map((t) => t.key);
  return keep.turn - at >= (managed.some((m) => m.running && !watched.includes(m.key)) ? RUN_TURNS : IDLE_TURNS);
}

async function keepProvider(provider, keep, managed, since, ask) {
  const tabId = keep.tabs[provider], home = HOMES[provider];
  // Claude 목록은 열어 둔 채로도 스스로 바뀌므로 가끔만 새로 연다(다른 기기에서 고친 이름까지 맞추려고)
  let list = provider === "claude" && keep.turn % 5 !== 4 ? await tell(tabId, { type: "sd-list" }) : null;
  if (!list || list.length < 3) list = await visit(tabId, home, "sd-list", (l) => l.length > 2, 15000);
  if (!list || !list.length) return BLIND; // 로그인이 풀렸거나 화면이 늦다. 다음 차례에 다시 본다
  const now = list.filter((c) => !c.pinned).map((c) => c.key), was = keep.order[provider] || [], moved = movedUp(was, now);
  keep.order[provider] = now.slice(0, 60);
  const byKey = new Map([...managed, ...list].map((c) => [c.key, c])); // ask: 직접 넣은 대화만 다루는 서비스
  const put = new Set(managed.map((m) => m.key)), mine = { has: (k) => !ask || put.has(k) };
  // 이 PC의 다른 탭이 답을 만드는 것을 직접 보고 있으면 맡긴다. 그 탭이 옛 목록의 진행 표시로만 아는 것은 믿지 않는다. 지워지지 않고 남기도 한다
  const elsewhere = new Set(Object.values(await getTabs()).filter((t) => t.provider === provider && t.busy && t.sure).map((t) => t.key));
  const all = managed.filter((m) => m.running).map((m) => m.key), first = all.length > VISITS ? (keep.turn * VISITS) % all.length : 0;
  const running = [...all.slice(first), ...all.slice(0, first)]; // 한 차례에 다 볼 수 없으면 돌아가며 본다
  // 목록의 진행 표시는 늦게 사라질 때가 있다. 사무소가 끝났다고 아는 대화는 들어가서 직접 본 뒤에만 되살린다
  const doubt = list.filter((c) => c.busy && put.has(c.key) && !running.includes(c.key)).map((c) => c.key);
  // 순서로는 알 수 없는 것(고정한 대화, 목록에 안 보이는 대화)은 돌아가며 열어 본다. 맨 위 대화는 또 시켜도 순서가 그대로다.
  const quiet = keep.quiet = keep.quiet || {}, wide = provider !== "claude" && !(keep.turn - quiet[provider] < IDLE_TURNS); // 이것은 일하는 중인 대화가 있어도 드물게만 한다
  if (wide) { quiet[provider] = keep.turn; keep.round = (keep.round || 0) + 1; }
  const hidden = managed.map((m) => m.key).filter((k) => !now.includes(k)), turn = hidden.length ? keep.round % hidden.length : 0;
  const look = [...new Set(provider === "claude" ? [...doubt, ...running] : [...doubt, ...running, ...moved, ...(wide ? [...now.slice(0, 1), ...hidden.slice(turn, turn + 1)] : [])])].filter((k) => mine.has(k) && !elsewhere.has(k) && (doubt.includes(k) || !list.some((c) => c.busy && c.key === k))).slice(0, VISITS);
  const inList = new Set(list.filter((c) => c.busy && !doubt.includes(c.key)).map((c) => c.key)); // 목록의 진행 표시만으로 아는 것은 들어가 보지 않는다
  for (const c of list) if (mine.has(c.key) && inList.has(c.key) && !running.includes(c.key) && !elsewhere.has(c.key)) await post({ provider, key: c.key, title: c.title, url: c.url, state: "running" });
  const missed = running.filter((k) => !look.includes(k)).map((k) => k.slice(0, 8) + (elsewhere.has(k) ? " 다른 탭이 보는 중" : list.some((c) => c.busy && c.key === k) ? " 목록에 진행 표시" : " 다음 차례"));
  for (const key of look) {
    const c = byKey.get(key);
    if (!c || !c.url) continue;
    const see = (url) => visit(tabId, url, "sd-probe", (s) => s.key === key && s.busy, 7000);
    let s = await see(c.url);
    if (!s || s.key !== key) { missed.push(key.slice(0, 8) + (s ? " 다른 화면이 열림" : " 답이 없음")); continue; }
    const known = running.includes(key);
    if (!s.busy && known) { s = await see(); if (!s || s.key !== key) continue; } // 막 연 화면은 진행 중인 것을 늦게 보여 줄 때가 있어 한 번 더 본다
    const ev = { provider, key, title: c.title || s.title, url: c.url };
    if (s.busy) { if (!known) await post({ ...ev, state: "running", seen: true }); }
    else if (known || moved.includes(key)) {
      const res = await post({ ...ev, state: known ? "done" : "missed", since });
      if (res && res.notify) toast(tabId, c.url, res.title, res.message, true);
    }
  }
  if (look.length && provider === "claude") await chrome.tabs.update(tabId, { url: home }).catch(() => {});
  return missed.join(", ");
}

let keeping = false;
async function keepWatch() {
  if (keeping || (await chrome.storage.session.get("shut")).shut) return;
  keeping = true;
  try {
    const job = await getToken() ? await post({ saw: (await getKeep()).saw }, "/api/keep") : null;
    if (!(await getToken())) return await closeKeeper(); // 연결 전이거나 사무소에서 이 기기를 끊었다
    if (!job) return; // 잠깐 끊긴 것이면 창과 순서 기억을 그대로 둔다
    if (!job.keep) return await closeKeeper();
    const keep = await keeperWindow(), start = Date.now() / 1000;
    keep.saw = {}; keep.pace = keep.pace || {}; // 이번 차례에 확인하지 못한 것과 까닭. 다음에 사무소에 알려 둔다
    for (const provider of ["chatgpt", "gemini", "claude"]) {
      const managed = job.sessions.filter((s) => s.provider === provider), ask = job.ask.includes(provider), was = keep.pace[provider] || {}, time = Date.now() / 1000;
      if (!(await pace(provider, keep, managed, ask))) { if (was.blind) keep.saw[provider] = BLIND + ", 쉬는 중"; continue; }
      const said = await keepProvider(provider, keep, managed, was.time || keep.at || start, ask).catch((e) => "오류 " + (e && e.message || e)) || "", blind = said === BLIND;
      keep.saw[provider] = said;
      keep.pace[provider] = { at: keep.turn, blind: blind ? (was.blind || 0) + 1 : 0, time: blind ? was.time : time }; // time: 마지막으로 목록을 본 때. 그 뒤에 끝난 것만 새 결과다
    }
    keep.at = start;
    keep.turn++;
    if ((await getKeep()).win === keep.win) await chrome.storage.session.set({ keep }); // 그사이 창이 닫혔으면 되살리지 않는다
  } finally { keeping = false; }
}
