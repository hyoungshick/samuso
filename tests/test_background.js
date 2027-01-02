// 확장 백그라운드 시험. 가짜 chrome 과 사무소로 탭 이동, 닫기, 뒤에서 지켜보기를 확인한다.
//     node tests/test_background.js
const fs = require("fs"), assert = require("assert"), path = require("path");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function world() {
  const w = { posts: [], toasts: [], tabs: new Map(), next: 100, mem: {}, on: {}, token: "t", local: { home: "https://x.workers.dev" }, allowed: ["https://x.workers.dev/*"], hooks: [] };
  const ev = (n) => ({ addListener: (f) => { w.on[n] = f; } });
  const chrome = {
    storage: { session: { get: async () => JSON.parse(JSON.stringify(w.mem)), set: async (o) => Object.assign(w.mem, JSON.parse(JSON.stringify(o))), remove: async (k) => { delete w.mem[k]; } }, local: { get: async (k) => ({ [k]: { token: w.token, ...w.local }[k] }), set: async (o) => { w.local = { ...w.local, ...o }; } }, onChanged: ev("changed") },
    action: { setBadgeText() {}, setBadgeBackgroundColor() {} },
    windows: { update: async () => { if (w.badWindow) throw new Error("창을 바꿀 수 없음"); }, remove: async (id) => { (w.closed = w.closed || []).push(id); }, getAll: async () => [], onRemoved: ev("windowGone"),
      get: async (id) => { if ((w.gone || []).includes(id)) throw 0; return { focused: true }; },
      create: async (o) => { const id = 50 + (w.made = (w.made || 0) + 1); for (const url of o.url) w.tabs.set(w.next, { id: w.next++, windowId: id, url, status: "complete", list: [] }); return { id, tabs: [...w.tabs.values()].filter((t) => t.windowId === id) }; } },
    notifications: { create: (id, o) => w.toasts.push({ id, ...o }), clear() {}, onClicked: ev("click") },
    runtime: { onMessage: ev("msg"), onInstalled: ev("installed"), getURL: (f) => "ext:" + f, getManifest: () => ({ version: "1" }), reload: () => { w.reloads = (w.reloads || 0) + 1; } },
    alarms: { get: async () => null, create: () => { w.alarm = true; }, onAlarm: ev("alarm") },
    permissions: { contains: async (o) => w.allowed.includes(o.origins[0]), remove: async (o) => { w.allowed = w.allowed.filter((x) => x !== o.origins[0]); }, onAdded: ev("added") },
    management: { getSelf: async () => ({ installType: w.store ? "normal" : "development" }) },
    scripting: { getRegisteredContentScripts: async ({ ids }) => w.hooks.filter((h) => ids.includes(h.id)), unregisterContentScripts: async ({ ids }) => { w.hooks = w.hooks.filter((h) => !ids.includes(h.id)); }, registerContentScripts: async (x) => { w.hooks.push(...x); }, executeScript: async (o) => { (w.injected = w.injected || []).push(o.target.tabId); (w.ran = w.ran || []).push({ id: o.target.tabId, file: o.files[0] }); } },
    tabs: {
      create: async (o) => { const t = { id: w.next++, windowId: 1, active: true, ...o }; w.tabs.set(t.id, t); return t; },
      update: async (id, o) => { if (!w.tabs.has(id)) throw 0; if (w.stuck && w.stuck--) throw new Error("Tabs cannot be edited right now"); return (() => { if (o.url) (w.loads = w.loads || []).push(o.url); return Object.assign(w.tabs.get(id), o); })(); },
      get: async (id) => { if (!w.tabs.has(id)) throw 0; return w.tabs.get(id); },
      remove: async (id) => { w.tabs.delete(id); w.on.removed(id, {}); },
      query: async () => [...w.tabs.values()],
      sendMessage: async (id, m) => { if (m.type === "sd-free") { const f = await w.tabs.get(id).free; return !!f; } if (m.type === "sd-go") return false; if (m.type === "sd-again") { if (w.deaf) throw 0; (w.again = w.again || []).push(id); return true; } if (m.type === "sd-list") return w.tabs.get(id).list; return w.tabs.get(id).page; }, onRemoved: ev("removed"),
    },
  };
  const fetch = async (u, o) => { if (w.beforeFetch) await w.beforeFetch(u, o); if (u.endsWith("/api/hello")) return { json: async () => (u.includes("workers.dev") ? { claimed: true } : {}) }; if (w.cut) return { ok: false, status: 401 }; if (w.offline || !w.token) return { ok: false }; if (!o.body) return { ok: true }; const b = JSON.parse(o.body); w.posts.push(b); if (u.endsWith("/api/keep")) return { ok: true, json: async () => ({ keep: !w.off, ask: ["chatgpt"], sessions: w.managed || [] }) }; return { ok: true, json: async () => ({ ...(w.office || {})[b.key], session_id: (w.family || []).includes(b.key) ? null : 1, notices: (b.items || []).filter((i) => i.running === false && !i.watching).map((i) => ({ title: "완료", message: i.title, url: i.url })), notify: b.state === "done" && !b.watching, title: "완료", message: b.title }) }; };
  const read = (name) => fs.readFileSync(path.join(__dirname, "../extension", name), "utf8");
  // 실제와 같은 차례로 이어 붙이고, 기다리는 시간만 줄인다
  const src = read("background.js").replace(/importScripts\((.+)\);/, (_, names) => JSON.parse("[" + names + "]").map(read).join("\n"));
  const quick = [["SETTLE_MS = 2500", "SETTLE_MS = 30"], ["YOUNG_MS = 20000", "YOUNG_MS = 90"], ["TELL_MS = 4000", "TELL_MS = 60"], ["SERIAL_MS = 45000", "SERIAL_MS = 400"], ["setTimeout(done, ms));\n\n// 목록에서", "setTimeout(done, ms / 100));\n\n// 목록에서"], ["RETRY_MS = 400", "RETRY_MS = 5"], ["s.busy, 7000)", "s.busy, 60)"], ["l.length > 2, 15000)", "l.length > 2, 60)"]]
    .reduce((t, [a, b]) => { assert.equal(t.split(a).length, 2, "시험이 코드와 어긋남: " + a); return t.replace(a, b); }, src);
  new Function("chrome", "fetch", quick + "; Object.assign(chrome, { post, payOwed, setOffice, serial, movedUp, keepProvider, keepWatch, recheck, readUsage });")(chrome, fetch);
  Object.assign(w, { post: chrome.post, payOwed: chrome.payOwed, setOffice: chrome.setOffice }); w.serial = chrome.serial; w.movedUp = chrome.movedUp; Object.assign(w, { keepProvider: chrome.keepProvider, keepWatch: chrome.keepWatch, recheck: chrome.recheck, readUsage: chrome.readUsage });
  w.tab = (id, active = true) => w.tabs.set(id, { id, windowId: 1, active });
  w.page = async (id, key, busy) => {
    const page = { type: "sd-state", provider: "claude", key, title: key, url: "https://claude.ai/chat/" + key, busy };
    Object.assign(w.tabs.get(id), { page, url: page.url });
    w.on.msg(page, { tab: { id } });
    await wait(5);
  };
  w.list = async (id, key, running) => { w.on.msg({ type: "sd-titles", provider: "claude", items: [{ key, title: key, running, url: "https://claude.ai/chat/" + key }] }, { tab: { id } }); await wait(10); };
  w.states = (key) => w.posts.filter((p) => p.key === key).map((p) => p.state);
  w.opened = () => [...w.tabs.values()].find((t) => t.id >= 100);
  return w;
}
(async () => {
  let w = world(); w.tab(1);                                   // 새 대화: 주소가 확정돼도 한 대화
  await w.page(1, "path:/new", true); await w.page(1, "A", true); await w.page(1, "A", false); await wait(60);
  assert.equal(w.posts.find((p) => p.key === "A").prev_key, "path:/new"); assert.equal(w.states("A").at(-1), "done"); assert(!w.opened());

  // 같은 탭을 다른 서비스가 이어 써도 이전 서비스의 작업을 넘기거나 끝내지 않는다.
  const gpt = (key, busy) => ({ type: "sd-state", provider: "chatgpt", key, title: key, url: "https://chatgpt.com/c/" + key, busy });
  const switchTo = async (page) => {
    Object.assign(w.tabs.get(1), { page, url: page.url });
    w.on.msg(page, { tab: { id: 1 } }); await wait(10);
  };
  w = world(); w.tab(1); await w.page(1, "path:/new", true); await switchTo(gpt("B", false));
  const moved = w.posts.map(({ provider, state, prev_key }) => [provider, state, prev_key]);
  w = world(); w.tab(1); await w.page(1, "A", true); await switchTo(gpt("A", true));
  const sameKey = w.posts.map(({ provider, state }) => [provider, state]);
  w = world(); w.tab(1); await w.page(1, "A", true); await w.page(1, "A", false);
  w.tabs.get(1).page = gpt("B", false); // 이동 소식보다 완료 확인이 먼저 도착
  await wait(60);
  assert.deepStrictEqual({ moved, sameKey, old: w.states("A") }, {
    moved: [["claude", "running", undefined], ["claude", "closed", undefined], ["chatgpt", "title", undefined]],
    sameKey: [["claude", "running"], ["chatgpt", "running"]], old: ["running"],
  });

  w = world(); w.tab(1); w.tab(2);                             // 일하는 중인 대화를 떠나거나 닫아도 탭을 새로 열지 않는다. 끝은 다른 탭의 목록이나 지켜보기 창이 알아챈다
  await w.page(1, "A", true); await w.page(1, "B", false); await w.page(2, "C", true); w.tabs.delete(2); w.on.removed(2, {}); await wait(40);
  assert(!w.opened(), "탭을 새로 열지 않음"); assert.deepEqual([w.states("A"), w.states("C")], [["running"], ["running"]], "닫혔다거나 끝났다고 하지 않음");
  await w.list(1, "A", true); await w.list(1, "A", false); assert.equal(w.posts.at(-1).items[0].running, false, "목록으로 끝을 앎");
  assert.equal(w.toasts.length, 1); await w.on.click(w.toasts[0].id); assert(w.opened().url.endsWith("/A"), "알림을 누르면 그 대화를 엶");
  w = world(); w.tab(1); await w.page(1, "path:/new", true); w.tabs.delete(1); w.on.removed(1, {}); await wait(10); assert.equal(w.posts.at(-1).state, "closed", "번호가 나오기 전에 닫은 새 대화만 닫혔다고 알림");
  w = world(); w.tab(1); await w.page(1, "A", true); w.on.msg({ ...w.tabs.get(1).page, busy: false, young: true }, { tab: { id: 1 } }); w.tabs.get(1).page.busy = false; await wait(50); assert(!w.states("A").includes("done"), "막 연 화면은 성급히 끝내지 않음"); await wait(80); assert.equal(w.states("A").at(-1), "done");

  w = world(); w.tab(1); // 사무소에는 새 이름과 진행 변화만 보냄
  const list = async (items) => { w.on.msg({ type: "sd-titles", provider: "claude", items }, { tab: { id: 1 } }); await wait(10); };
  await list([{ key: "a", title: "가" }, { key: "b", title: "나" }]); await list([{ key: "a", title: "가" }]); await list([{ key: "a", title: "가" }, { key: "b", title: "나" }]); assert.equal(w.posts.length, 1);
  await list([{ key: "a", title: "가" }, { key: "b", title: "새 이름" }]); assert.deepEqual(w.posts[1].items.map((i) => i.title), ["새 이름"]);
  await list([{ key: "a", title: "가", running: true }, { key: "b", title: "새 이름" }]); assert.deepEqual(w.posts[2].items.map((i) => i.key), ["a"]);

  w = world(); w.tab(1); w.tab(2);                             // 화면에서 누르면 열려 있는 탭으로, 없으면 새 탭으로
  const open = async (key, from = "https://x.workers.dev/") => { w.on.msg({ type: "sd-open", url: key.startsWith("http") ? key : "https://claude.ai/chat/" + key }, { tab: { id: 9 }, url: from }); await wait(10); };
  await w.page(1, "A", false); await w.page(2, "B", false); w.tabs.get(1).active = false; w.tabs.get(1).url += "?artifact=1";
  await open("A"); assert(w.tabs.get(1).active); assert.equal(w.tabs.size, 2);
  await open("C"); assert.equal(w.tabs.size, 3); assert(w.opened().url.endsWith("/C"));
  await open("D", "http://127.0.0.1:3000/"); await open("https://evil.test/chat/A"); assert.equal(w.tabs.size, 3, "AI 사무소가 아닌 화면이나 다른 주소는 무시");

  w = world(); w.family = ["F"]; w.tab(1);                     // 넣지 않은 대화는 인터넷이 끊겨도 알림을 띄우지 않음
  await w.page(1, "F", true); await w.page(1, "B", false); await w.page(1, "F", true); w.offline = true; w.tabs.get(1).active = false; await w.page(1, "F", false); await wait(60); assert.equal(w.toasts.length, 0);

  w = world(); w.tab(1); w.tab(2); w.tab(3);                   // 같은 서비스의 쉬는 탭을 다시 쓴다. 일하는 중이거나 쓰던 글이 있으면 새 탭
  await w.page(1, "A", true); await w.page(2, "B", false); await w.page(3, "K", false);
  w.mem.keep = { win: 7, tabs: { chatgpt: 50, gemini: 51, claude: 3 } }; Object.assign(w.tabs.get(3), { windowId: 7, free: true }); w.tabs.get(1).free = false;
  await open("C"); assert.equal(w.tabs.size, 4, "일하는 탭, 쓰던 글이 있는 탭, 지켜보기 창은 그대로"); w.tabs.delete(100);
  w.tabs.get(2).free = true; await open("C"); assert.equal(w.tabs.size, 3); assert(w.tabs.get(2).url.endsWith("/C") && w.tabs.get(2).active);
  await open("K"); assert(w.tabs.get(3).url.endsWith("/K") && w.tabs.get(2).url.endsWith("/K"), "지켜보기 창에 떠 있어도 보이는 탭에서 연다");
  w.tabs.get(1).free = true; w.tabs.get(2).free = false; await open("E"); assert.equal(w.tabs.size, 3, "일하는 중이어도 떠나도 되는 탭이면 다시 쓴다"); assert(w.tabs.get(1).url.endsWith("/E"));
  await open("https://chatgpt.com/c/11111111-aaaa"); assert.equal(w.tabs.size, 4, "다른 서비스 탭은 쓰지 않음");

  w = world(); w.tab(1);                                       // 진행 중인 다른 대화로 옮겨도 둘을 섞지 않음
  await w.page(1, "A", true); await w.page(1, "B", true);
  assert(w.posts.every((p) => !p.prev_key)); assert.deepEqual(w.states("B"), ["running"]);

  w = world(); w.tab(1);                                       // 이미 끝난 대화를 열기만 해도 이름을 맞춤
  await w.page(1, "A", false); assert.deepEqual(w.states("A"), ["title"]); await w.page(1, "A", false); assert.equal(w.states("A").length, 1);

  // 연결되기 전에 시작한 일: 연결되는 순간 열려 있는 탭에게 다시 물어 놓치지 않음
  const page = (what, extra, url = "https://x.workers.dev/") => new Promise((done) => { w.on.msg({ type: "sd-page", what, ...extra }, { tab: { id: 9 }, url }, done) || done("무시"); });
  w = world(); w.tab(1); w.token = ""; await w.page(1, "A", true); assert.equal(w.posts.length, 0);
  assert.equal(await page("connect", { token: "훔침" }, "https://evil.test/"), null); assert(!w.local.token);
  w.token = "t"; assert.deepEqual(await page("connect", { token: "t" }), { version: "1", linked: true, store: false, locals: [], why: [] }); await wait(20); assert.deepEqual(w.again, [1]);
  await w.page(1, "A", true); assert.deepEqual(w.states("A"), ["running"]); await w.page(1, "A", true); assert.equal(w.posts.length, 1, "다시 보내는 것은 한 번만");

  // 인터넷이 끊긴 사이에 끝난 일: 다시 이어지면 전하고, 알림은 한 번만
  w.tabs.get(1).active = false; w.offline = true; await w.page(1, "A", false); await wait(60); assert.equal(w.toasts.length, 1); assert(w.alarm); assert.equal(w.posts.length, 1);
  w.offline = false; await w.on.alarm(); await wait(20); assert.equal(w.again.length, 2); await w.page(1, "A", false); await wait(60);
  assert.equal(w.states("A").at(-1), "done"); assert.equal(w.toasts.length, 1); await w.on.alarm(); await wait(20); assert.equal(w.again.length, 2, "밀린 것이 없으면 묻지 않음");

  // 내 사무소에 연결하기: 허용한 주소에 정말 사무소가 있을 때만 바꾸고, 다른 사무소로 옮기면 예전 열쇠와 권한을 버린다
  w = world(); await wait(10); assert.deepEqual(w.hooks[0].matches, ["https://x.workers.dev/*"]);
  const pick = async (want, ok = true) => { Object.assign(w.local, { want }); if (ok) w.allowed.push(want + "/*"); w.on.added(); await wait(10); return w.local.home; };
  w.local.token = "old"; assert.equal(await pick("https://evil.test"), "https://x.workers.dev"); assert.equal(await pick("https://y.workers.dev", false), "https://x.workers.dev");
  assert.equal(await pick("https://y.workers.dev"), "https://y.workers.dev"); assert.equal(w.local.token, ""); assert(!w.allowed.includes("https://x.workers.dev/*")); assert.deepEqual(w.hooks[0].matches, ["https://y.workers.dev/*"]);
  w = world(); w.local.home = ""; w.tab(1); await w.page(1, "A", true); await w.page(1, "A", false); await wait(60); assert.equal(w.posts.length, 0); assert(!w.alarm || !w.mem.missed, "연결 전에는 아무 데도 보내지 않음");

  w = world(); w.tab(1); w.deaf = true; await w.on.installed(); await wait(20); assert(w.injected.includes(1), "설치 직후에는 열린 탭에 스크립트를 넣음");
  w = world(); const up = w.movedUp;                            // 목록에서 위로 올라온 대화 찾기
  assert.deepEqual(up(["a", "b", "c"], ["c", "a", "b"]), ["c"]); assert.deepEqual(up(["a", "b"], ["a", "b"]), []); assert.deepEqual(up([], ["a"]), []);
  assert.deepEqual(up(["a", "b", "c"], ["new", "a", "b", "c", "old"]), ["new"]); assert.deepEqual(up(["a", "b", "c"], ["a", "c"]), [], "지워진 대화는 움직임이 아님");

  // 지켜보기 창의 목록은 늦게 바뀔 수 있다. 사무소가 끝났다고 아는 대화는 들어가서 일하는 것을 직접 본 뒤에만 되살린다
  const conv = (key, busy) => ({ provider: "claude", key, title: key, url: "https://claude.ai/chat/" + key, busy });
  for (const really of [false, true]) {
    w = world(); w.tabs.set(3, { id: 3, windowId: 7, status: "complete", list: [conv("A", true), conv("N", true), conv("z", false)], page: { ...conv("A", really) } });
    await w.keepProvider("claude", { tabs: { claude: 3 }, order: {}, turn: 0 }, [{ ...conv("A"), running: false }], 0, false);
    assert.deepEqual(w.states("A"), really ? ["running"] : [], "낡은 목록이 끝난 대화를 되살리지 않음"); assert.deepEqual(w.states("N"), ["running"], "모르던 대화는 목록만 보고 넣음");
    if (really) assert.equal(w.posts.find((p) => p.key === "A").seen, true);
  }
  // 옆 탭이 옛 목록의 진행 표시로만 "일하는 중"이라 여기는 대화는 지켜보기가 직접 들어가 본다. 답을 만드는 것을 직접 보고 있으면 그 탭에 맡긴다
  for (const sure of [false, true]) {
    w = world(); w.tab(1); await w.page(1, "A", true); w.on.msg({ ...w.tabs.get(1).page, sure, title: "A2" }, { tab: { id: 1 } }); await wait(10);
    w.tabs.set(3, { id: 3, windowId: 7, status: "complete", list: [conv("A", false), conv("y", false), conv("z", false)], page: conv("A", false) });
    const said = await w.keepProvider("claude", { tabs: { claude: 3 }, order: {}, turn: 0 }, [{ ...conv("A"), running: true }], 0, false);
    assert.equal(w.states("A").at(-1), sure ? "running" : "done", "옛 진행 표시를 끝없이 믿지 않음"); assert.equal(said, sure ? "A 다른 탭이 보는 중" : "");
  }
  { // 일하는 대화가 많아도 돌아가며 모두 본다
    const keys = ["a", "b", "c", "d", "e", "f"], looked = new Set(); w = world(); w.tabs.set(3, { id: 3, windowId: 7, status: "complete", get list() { return keys.map((k) => conv(k, false)); }, get page() { const k = (this.url || "").split("/").pop(); looked.add(k); return conv(k, true); } });
    for (let turn = 0; turn < 3; turn++) await w.keepProvider("claude", { tabs: { claude: 3 }, order: {}, turn }, keys.map((k) => ({ ...conv(k), running: true })), 0, false);
    assert(keys.every((k) => looked.has(k)), "밀려서 끝내 못 보는 대화가 없음");
  }
  // 지켜보기가 서비스를 여는 횟수. 너무 자주 열면 계정 전체가 막힌다(Too many requests)
  for (const [name, setup, most, least] of [
    ["조용할 때", {}, 20, 6], ["넣은 대화가 없으면 열지 않음", { none: true }, 0, 0], ["일하는 중", { running: true }, 40, 15], ["막혔을 때는 점점 오래 쉼", { blind: true }, 4, 2]]) {
    w = world(); const g = (key) => ({ provider: "chatgpt", key, title: key, url: "https://chatgpt.com/c/" + key, busy: false }), keys = ["a", "b", "c", "d", "e"];
    for (const [id, p] of [[1, "chatgpt"], [2, "gemini"], [3, "claude"]]) w.tabs.set(id, { id, windowId: 7, status: "complete", list: p === "chatgpt" && !setup.blind ? keys.map(g) : [], get page() { return g((this.url || "").split("/").pop()); } });
    w.mem.keep = { win: 7, tabs: { chatgpt: 1, gemini: 2, claude: 3 }, order: {}, turn: 0, at: 0 }; w.managed = setup.none ? [] : [...keys, "p", "q"].map((k) => ({ ...g(k), running: !!setup.running && k === "a" }));
    for (let i = 0; i < 30; i++) await w.keepWatch(); // 한 시간
    const n = (w.loads || []).filter((u) => u.includes("chatgpt.com")).length; assert(n <= most && n >= least, `${name}: 한 시간에 ${n}번`); console.log("  ", name, "한 시간에", n + "번");
  }
  { // 지켜보기 창: 탭만 닫히면 그 탭만 채우고, 사용자가 창을 닫으면 Chrome 을 다시 켤 때까지 만들지 않는다
    w = world(); await w.keepWatch(); await w.keepWatch(); assert.equal(w.made, 1, "창은 한 번만 만듦");
    w.tabs.delete(w.mem.keep.tabs.gemini); await w.keepWatch(); assert.equal(w.made, 1, "탭 하나가 닫혔다고 창을 새로 만들지 않음"); assert.equal(w.tabs.get(w.mem.keep.tabs.gemini).windowId, w.mem.keep.win);
    const win = w.mem.keep.win; w.gone = [win]; if (w.on.windowGone) w.on.windowGone(win); await wait(10); await w.keepWatch(); await w.keepWatch(); assert.equal(w.made, 1, "닫은 창을 다시 띄우지 않음");
    w.mem = {}; await w.keepWatch(); assert.equal(w.made, 2, "Chrome 을 다시 켜면 다시 지켜봄");
    const open = w.mem.keep.win; w.off = true; await w.keepWatch(); await w.keepWatch(); assert.deepEqual(w.closed, [open], "사무소가 끄면 창을 닫음"); assert.equal(w.made, 2, "다시 만들지 않음");
  }
  // 끝나기 전에 떠났거나 그사이 확장이 갱신되어 사무소만 일하는 중으로 아는 대화: 열어서 끝난 것이 보이면 바로잡는다
  for (const [yours, young, really, want] of [[true, false, false, "done"], [false, true, false, "done"], [false, false, false, "title"], [true, false, true, "title"]]) {
    w = world(); w.tab(1); w.office = { A: { running: true, yours } }; const page = { type: "sd-state", provider: "claude", key: "A", title: "A", url: "https://claude.ai/chat/A", busy: false, young };
    Object.assign(w.tabs.get(1), { page: { ...page, busy: really }, url: page.url }); w.on.msg(page, { tab: { id: 1 } }); await wait(40); assert.deepEqual(w.states("A"), ["title"], "성급히 끝내지 않음"); await wait(90);
    assert.equal(w.states("A").at(-1), want, JSON.stringify({ yours, young, really }));
  }
  // 연결이 끊긴 동안의 끝남은 탭을 닫거나 다른 대화로 옮기거나 Chrome 을 껐다 켜도 잃지 않는다
  for (const how of ["탭을 닫음", "다른 대화로 옮김"]) {
    w = world(); w.tab(1); await w.page(1, "A", true); w.offline = true; await w.page(1, "A", false); await wait(60);
    if (how === "탭을 닫음") { w.tabs.delete(1); w.on.removed(1, {}); } else await w.page(1, "B", false);
    await wait(20); assert(!w.states("A").includes("done")); w.mem = {}; w.offline = false; await w.on.alarm({ name: "keep" }); await wait(30);
    const end = w.posts.filter((p) => p.key === "A" && p.state === "done"); assert.equal(end.length, 1, how + ": 끝남을 나중에 전함"); assert(end[0].late > 0);
    await w.on.alarm({ name: "keep" }); await wait(20); assert.equal(w.states("A").filter((s) => s === "done").length, 1, "한 번만");
  }
  w = world(); w.tab(1); await w.page(1, "A", true); w.offline = true; await w.page(1, "A", false); await wait(60); w.offline = false; await w.page(1, "A", true); await wait(10); await w.on.alarm({ name: "keep" }); await wait(20);
  assert.equal(w.states("A").at(-1), "running", "그사이 다시 시킨 일을 끝내지 않음");
  w = world(); w.tab(1); w.offline = true; await w.list(1, "L", false); w.on.msg({ type: "sd-deleted", provider: "claude", keys: ["D"] }, { tab: { id: 1 } }); await wait(20); w.mem = {}; w.offline = false; await w.on.alarm({ name: "keep" }); await wait(30);
  assert(w.posts.some((p) => p.items && p.items[0].key === "L" && p.items[0].running === false), "목록에서 본 끝남"); assert.deepEqual(w.states("D"), ["deleted"], "삭제");
  // 지켜보기와 일반 탭이 동시에 실패해도 양쪽의 미전송 보고를 보존한다.
  const report = (key, state) => ({ provider: "claude", key, state });
  w = world(); w.offline = true;
  await Promise.all([w.post(report("A", "done")), w.post(report("B", "deleted"))]);
  const pending = Object.keys(w.local.owed).sort();
  // 복구 중 앞선 보고가 지연되고 그사이 뒤쪽 대화에 새 일을 시킨다.
  w = world(); w.offline = true;
  await w.post(report("A", "done")); await w.post(report("B", "done"));
  let unblock, entered;
  const blocked = new Promise((done) => { unblock = done; }), started = new Promise((done) => { entered = done; });
  w.offline = false;
  w.beforeFetch = async (u, o) => { if (o.body && JSON.parse(o.body).key === "A") { entered(); await blocked; } };
  const replay = w.payOwed(); await started;
  const restart = w.post(report("B", "running")); await wait(10); unblock(); await Promise.all([replay, restart]);
  assert.deepStrictEqual({ pending, newer: w.states("B") }, { pending: ["claude|A", "claude|B"], newer: ["running"] });
  // 연결 주소 변경 뒤에는 이전 사무소의 밀린 소식을 보내지 않는다.
  w = world(); w.offline = true;
  await w.post(report("A", "done")); await w.post(report("B", "deleted"));
  const hold = new Promise((done) => { unblock = done; }), enteredAgain = new Promise((done) => { entered = done; });
  w.offline = false; w.beforeFetch = async (u, o) => { if (o.body && JSON.parse(o.body).key === "A") { entered(); await hold; } };
  const old = w.payOwed(); await enteredAgain;
  w.local.want = "https://y.workers.dev"; w.allowed.push("https://y.workers.dev/*");
  const switched = w.setOffice(); await wait(10); unblock(); await Promise.all([old, switched]);
  assert.equal(w.local.home, "https://y.workers.dev");
  assert.deepStrictEqual([w.states("B"), w.local.owed], [[], {}], "다른 사무소로 이전 보고를 보내지 않음");

  // 끝날 때 화면이 빈 제목(예: 아티팩트 보기)을 돌려줘도 기존 제목을 지우지 않음
  w = world(); w.tab(1); await w.page(1, "A", true);
  w.tabs.get(1).page = { type: "sd-state", provider: "claude", key: "A", title: "", url: "https://claude.ai/chat/A?artifact=1", busy: false };
  w.on.msg(w.tabs.get(1).page, { tab: { id: 1 } }); await wait(60);
  assert.equal(w.posts.find((p) => p.key === "A" && p.state === "done").title, "A");

  // ---- 한 곳이 멈추거나 실패해도 나머지는 이어진다
  const state = (key, busy, more = {}) => ({ type: "sd-state", provider: "claude", key, title: key, url: "https://claude.ai/chat/" + key, busy, ...more });
  // 타이머가 이미 실행 대기열에 들어간 뒤 탭이 바뀌거나 같은 대화에서 새 일을 시작한다.
  const premature = [];
  for (const key of ["A", "B"]) {
    w = world(); w.tab(1); await w.page(1, "A", true); await w.page(1, "A", false);
    let release;
    const blocked = new Promise((done) => { release = done; });
    w.serial(() => blocked);
    w.on.msg(state(key, true), { tab: { id: 1 } });
    w.tabs.get(1).page = state(key, false, { young: true });
    w.on.msg(w.tabs.get(1).page, { tab: { id: 1 } });
    await wait(50); release(); await w.serial(() => {});
    if (w.states(key).includes("done")) premature.push(key);
    await wait(120);
    assert.equal(w.states(key).filter((s) => s === "done").length, 1, "새 확인은 한 번만 실행");
  }
  // 탭이 이동 중이라 응답이 없을 때 이전 화면의 완료 추측을 보내지 않는다.
  w = world(); w.tab(1); await w.page(1, "A", true); await w.page(1, "A", false);
  Object.assign(w.tabs.get(1), { page: undefined, pendingUrl: "https://claude.ai/chat/B" });
  await wait(60);
  assert.deepStrictEqual({ premature, moved: w.states("A") }, { premature: [], moved: ["running"] });
  Object.assign(w.tabs.get(1), { page: state("B", true), url: state("B", true).url, pendingUrl: undefined });
  await w.recheck();
  assert.deepStrictEqual([w.states("A"), w.states("B")], [["running"], ["running"]], "응답이 돌아오면 새 대화만 보고");


  w = world(); w.tab(1); w.tab(2); await w.page(1, "A", true);  // 답하지 않는 탭이 있어도 다른 탭의 보고와 그 탭의 끝남이 전해짐
  w.tabs.get(1).url += "?artifact=1"; // 같은 대화의 결과물 보기
  Object.defineProperty(w.tabs.get(1), "page", { get: () => new Promise(() => {}), configurable: true });
  w.on.msg(state("A", false), { tab: { id: 1 } }); await wait(50); w.on.msg(state("B", true), { tab: { id: 2 } }); await wait(150);
  assert.equal(w.states("A").at(-1), "done"); assert.deepEqual(w.states("B"), ["running"], "멈춘 탭이 다른 보고를 막지 않음");

  w = world(); w.tab(1); w.on.msg({ type: "sd-titles", provider: "claude", items: null }, { tab: { id: 1 } }); await w.page(1, "A", true); assert.deepEqual(w.states("A"), ["running"], "잘못된 소식 하나가 다음 일을 막지 않음");
  const asked = (msg) => Promise.race([new Promise((done) => w.on.msg(msg, { tab: { id: 1 }, url: "https://x.workers.dev/" }, (v) => done(["답", v]))), wait(300).then(() => ["무응답"])]);
  assert.deepEqual(await asked({ type: "sd-rules" }), ["답", null], "실패해도 답은 돌려준다");

  // ---- 놓친 소식은 다시 확인해 바로잡는다
  w = world(); w.tab(1); await w.page(1, "A", true); w.tabs.get(1).page.busy = false; await w.recheck(); await wait(80); assert.equal(w.states("A").at(-1), "done", "끝난 소식을 놓쳐도 알아챔");
  w = world(); w.tab(1); await w.page(1, "A", true); await w.recheck(); await wait(80); assert.deepEqual(w.states("A"), ["running"], "아직 일하는 중이면 그대로");
  w = world(); w.tab(1); await w.page(1, "A", true); w.tabs.get(1).url = "https://www.google.com/"; await w.recheck(); await wait(20); assert(!w.mem.tabs[1] && !w.opened(), "그 탭이 다른 사이트로 갔으면 잊고, 탭을 새로 열지 않음");
  w = world(); w.tab(1); await w.page(1, "A", true); w.tabs.delete(1); await w.recheck(); assert(!w.mem.tabs[1], "닫힌 소식을 놓쳐도 정리됨");
  w = world(); w.tab(1); await w.page(1, "A", true); w.tabs.get(1).discarded = true; await w.recheck(); assert(!w.mem.tabs[1], "메모리 절약으로 내려간 탭은 정리됨");

  // ---- 지켜보기 창: 잠깐 끊기면 그대로 두고, 사무소에서 이 기기를 끊었으면 닫는다
  w = world(); w.mem.keep = { win: 7, tabs: {}, order: {} }; w.offline = true; await w.keepWatch(); assert(!w.closed && w.mem.keep, "잠깐 끊긴 것은 그대로");
  w.offline = false; w.local.token = "t"; w.cut = true; await w.keepWatch(); assert.equal(w.local.token, "", "못 쓰게 된 열쇠는 버림"); assert.deepEqual(w.closed, [7]); assert(!w.mem.keep);
  // 아티팩트 보기 등으로 빈 제목이 반복 보고되어도 불필요한 중복 보고를 보내지 않음
  w = world(); w.tab(1); await w.page(1, "A", true); const nBefore = w.posts.length;
  w.on.msg({ type: "sd-state", provider: "claude", key: "A", title: "", url: "https://claude.ai/chat/A?artifact=1", busy: true }, { tab: { id: 1 } }); await wait(10);
  assert.equal(w.posts.length, nBefore, "빈 제목 때문에 같은 running 보고를 되풀이하지 않음");
  // 써도 된다고 답한 직후 그 탭이 닫혔으면 새 탭으로 대신 엶
  w = world(); w.tab(1); await w.page(1, "A", false); Object.defineProperty(w.tabs.get(1), "free", { get: () => { setTimeout(() => w.tabs.delete(1)); return new Promise((done) => setTimeout(() => done(true), 5)); } });
  w.on.msg({ type: "sd-open", url: "https://claude.ai/chat/Z" }, { tab: { id: 9 }, url: "https://x.workers.dev/" });
  await wait(40); assert(w.opened() && w.opened().url.endsWith("/Z"), "열려던 탭이 사라졌으면 새 탭으로 엶");
  // 탭은 멀쩡한데 앞으로 가져오는 일만 잠깐 실패했을 때는 새 탭을 열지 않음 (사용자가 탭을 끌고 있는 때 등)
  w = world(); w.tab(1); await w.page(1, "A", false); w.tabs.get(1).free = true; w.stuck = 1; w.badWindow = true;
  w.on.msg({ type: "sd-open", url: "https://claude.ai/chat/Z" }, { tab: { id: 9 }, url: "https://x.workers.dev/" }); await wait(60);
  assert(!w.opened(), "탭이 있으면 새로 열지 않음"); assert(w.tabs.get(1).url.endsWith("/Z"), "그 탭에서 엶");
  // 로컬 LLM: 확장 창에서 허용한 주소만 잇고, 끊으면 권한까지 돌려준다
  w = world(); w.local.wantLocal = "http://localhost:3000"; const askLocal = (m = {}, tab) => new Promise((done) => w.on.msg({ type: "sd-local", ...m }, { tab, url: tab ? "http://localhost:3000/" : "ext:popup.html" }, done));
  assert.equal(await askLocal(), false, "허용 전에는 잇지 않음"); assert.deepEqual(w.local.locals, undefined);
  w.allowed.push("http://localhost/*"); assert.equal(await askLocal({}, { id: 1 }), null, "웹 화면이 보낸 것은 듣지 않음");
  assert.equal(await askLocal(), true); assert.deepEqual(w.local.locals, ["http://localhost:3000"]);
  assert.deepEqual(w.hooks.find((h) => h.id === "local"), { id: "local", matches: ["http://localhost/*"], js: ["content.js"], runAt: "document_idle" });
  w.tab(1); w.tabs.get(1).url = "http://localhost:3000/c/aaaa1111"; w.tabs.get(1).active = false;
  const openLocal = async (url) => { w.on.msg({ type: "sd-open", url }, { tab: { id: 9 }, url: "https://x.workers.dev/" }); await wait(10); };
  await openLocal("http://localhost:3000/c/aaaa1111"); assert(w.tabs.get(1).active && w.tabs.size === 1, "열린 탭으로");
  await openLocal("http://localhost:8080/c/aaaa1111"); assert.equal(w.tabs.size, 1, "연결하지 않은 주소는 열지 않음");
  assert.equal(await askLocal({ off: "http://localhost:3000" }), true); assert.deepEqual([w.local.locals, w.hooks.filter((h) => h.id === "local"), w.allowed.includes("http://localhost/*")], [[], [], false]);
  // 새 작업: 대화를 열어 본 탭에서 열고, 첫 화면만 열린 탭(로그인 전일 수 있다)이나 일하는 탭은 쓰지 않는다
  w = world(); const run = async () => { w.on.msg({ type: "sd-open", url: "https://claude.ai/new?q=%EC%9D%BC", fresh: true }, { tab: { id: 9, windowId: 1 }, url: "https://x.workers.dev/" }); await wait(20); };
  w.tab(1); w.tab(2); w.tab(3); await w.page(1, "path:/new", false); w.tabs.get(1).url = "https://claude.ai/new"; await w.page(2, "B", false); await w.page(3, "C", true); for (const i of [1, 2]) w.tabs.get(i).free = true; w.tabs.get(3).free = false; w.tabs.get(1).lastAccessed = 9;
  await run(); assert(!w.opened(), "새 탭을 열지 않음"); assert(w.tabs.get(2).url.endsWith("?q=%EC%9D%BC") && w.tabs.get(2).active); assert.equal(w.tabs.get(1).url, "https://claude.ai/new");
  w.tabs.get(1).free = w.tabs.get(2).free = false; await run(); assert(w.opened().url.endsWith("?q=%EC%9D%BC"), "쓸 탭이 없으면 새 탭");
  // 남은 사용량: 열린 탭에서만, 정한 간격으로만 읽고 탭이나 창을 만들지 않는다
  w = world(); w.local.rules = JSON.parse(fs.readFileSync(path.join(__dirname, "../extension/rules.json"), "utf8")); w.ran = [];
  const tick = async () => { await w.readUsage(); await wait(5); }, used = () => w.ran.filter((r) => r.file === "usage.js").map((r) => r.id);
  await tick(); assert.deepEqual(used(), []); assert.equal(w.tabs.size, 0, "탭이 없으면 읽지 않고, 열지도 않음");
  const put = (id, url, o) => w.tabs.set(id, { id, windowId: 1, url, status: "complete", active: false, ...o });
  put(1, "https://claude.ai/new", { active: true }); put(2, "https://claude.ai/chat/a"); put(3, "https://chatgpt.com/", { discarded: true }); put(4, "https://gemini.google.com/app");
  await tick(); assert.deepEqual(used(), [2], "보고 있지 않은 탭에서. 잠든 탭과 Gemini 는 건드리지 않음");
  await tick(); assert.deepEqual(used(), [2], "간격을 지킴");
  w.local.usageAt = { claude: Date.now() - 31 * 60000 }; w.tabs.delete(2); await tick(); assert.deepEqual(used(), [2, 1]); assert(!w.opened() && !w.made);
  w.on.msg({ type: "sd-state", provider: "gemini", key: "path:/usage", title: "", url: "https://gemini.google.com/usage", busy: false }, { tab: { id: 4 } }); await wait(20); assert.deepEqual(used(), [2, 1, 4], "사용량 화면을 열면 읽음");
  w.on.msg({ type: "sd-usage", provider: "gemini", week: { left: 97, reset: 1 }, short: null }, { tab: { id: 4 } }); await wait(20); assert.deepEqual(w.posts.at(-1).week, { left: 97, reset: 1 });
  console.log("확장 시험 통과");
})().catch((e) => { console.error(e); process.exit(1); });
