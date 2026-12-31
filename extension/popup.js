// 확장 아이콘을 누르면 나오는 창: 내 사무소에 연결하기, 지금 보는 대화 넣기, 사무소에 있는 대화 가운데 열려 있는 것
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls, textContent: text });
const NAMES = { claude: "Claude", chatgpt: "ChatGPT", gemini: "Gemini", local: "로컬 LLM" };
const local = (...keys) => chrome.storage.local.get(keys);
const say = (text) => { $("error").textContent = text; $("error").hidden = !text; };
const activeTab = async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0];

// 주소를 사람이 적는 대로 받아 준다. 앞의 https:// 나 뒤의 경로는 있어도 없어도 된다
function originOf(text) {
  try { const u = new URL(/^https?:/i.test(text) ? text : "https://" + text); return u.hostname.includes(".") ? u.origin : ""; } catch (e) { return ""; }
}
async function askLink() {
  const tab = await activeTab(), { home } = await local("home");
  $("main").hidden = true; $("link").hidden = false;
  $("url").value = (tab && tab.url && /^AI 사무소/.test(tab.title || "") && originOf(tab.url)) || home || "";
  $("url").focus();
}
$("link").onsubmit = async (e) => {
  e.preventDefault(); say("");
  const want = originOf($("url").value.trim());
  if (!want) return say("주소를 다시 확인해 주세요.");
  chrome.storage.local.set({ want }); // 권한 창에 가려 이 창이 닫혀도 background.js 가 이어서 마친다
  const u = new URL(want);
  if (!(await chrome.permissions.request({ origins: [u.protocol + "//" + u.hostname + "/*"] }).catch(() => false))) return say("이 주소에 연결하려면 허용해 주셔야 합니다.");
  if (!(await chrome.runtime.sendMessage({ type: "sd-office" })) && (await local("home")).home !== want) return say("이 주소에는 AI 사무소가 없습니다. 주소를 다시 확인해 주세요.");
  const tabs = await chrome.tabs.query({ url: u.protocol + "//" + u.hostname + "/*" });
  if (!tabs.length) chrome.tabs.create({ url: want }); // 사무소 화면이 접속 열쇠를 넘겨준다
  await start();
};
$("change").onclick = askLink;
$("open").onclick = async () => chrome.tabs.create({ url: (await local("home")).home });

async function start() {
  const { home } = await local("home");
  if (!home) return askLink();
  $("link").hidden = true; $("main").hidden = false;
  $("home").textContent = new URL(home).host;
  await status(); await show(); await showLocal();
}
// 지금 보는 화면이 로컬 LLM(Open WebUI)이면 사무소에 잇거나 끊게 한다. 다른 화면에서는 보이지 않는다
const patternOf = (origin) => { const u = new URL(origin); return u.protocol + "//" + u.hostname + "/*"; };
async function isOpenWebUI(tab) {
  const look = async () => {
    try { const j = await (await fetch("/api/config", { signal: AbortSignal.timeout(3000) })).json(); return j.status === true && typeof j.version === "string" && !!j.features && "auth" in j.features; } catch (e) { return false; }
  };
  const [r] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: look }).catch(() => []);
  return !!r && r.result === true;
}
async function showLocal() {
  const tab = await activeTab(), { locals = [], home } = await local("locals", "home");
  let origin = "";
  try { const u = new URL(tab.url); if (/^https?:$/.test(u.protocol) && !u.hostname.includes("[")) origin = u.origin; } catch (e) { /* 새 탭 등 */ }
  const on = locals.includes(origin), yes = origin && origin !== home && (on || await isOpenWebUI(tab));
  $("local").hidden = !yes;
  if (!yes) return;
  const [text, btn] = $("local").children;
  text.textContent = "로컬 LLM (" + new URL(origin).host + ")";
  btn.textContent = on ? "연결 끊기" : "연결"; btn.className = on ? "plain" : "";
  btn.onclick = async () => {
    say("");
    if (on) await chrome.runtime.sendMessage({ type: "sd-local", off: origin });
    else {
      chrome.storage.local.set({ wantLocal: origin }); // 권한 창에 가려 이 창이 닫혀도 background.js 가 이어서 마친다
      if (!(await chrome.permissions.request({ origins: [patternOf(origin)] }).catch(() => false))) return say("이 화면에 연결하려면 허용해 주셔야 합니다.");
      await chrome.runtime.sendMessage({ type: "sd-local" });
    }
    await showLocal();
  };
}
async function status() {
  const { home, token } = await local("home", "token");
  if (!home) return;
  try {
    const r = token && await fetch(home + "/api/devices", { headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(10000) });
    $("status").textContent = r && r.ok ? "연결됨 · " + chrome.runtime.getManifest().version : "사무소를 열면 연결됩니다";
  } catch (e) { $("status").textContent = "인터넷 연결을 확인해 주세요"; }
}

async function show() {
  const all = (await chrome.storage.session.get("tabs")).tabs || {}, tab = await activeTab(), now = tab && all[tab.id];
  $("add").hidden = !now || now.mine !== false || now.key.startsWith("path:");
  if (!$("add").hidden) {
    $("add").querySelector("span").textContent = now.title || "지금 보는 대화";
    const addBtn = $("add").querySelector("button");
    addBtn.onclick = async () => {
      say(""); addBtn.disabled = true;
      try {
        const { home, token } = await local("home", "token");
        const r = await fetch(home + "/api/import", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + token }, body: JSON.stringify({ items: [{ provider: now.provider, key: now.key, title: now.title, url: now.url }] }), signal: AbortSignal.timeout(10000) }).catch(() => null);
        if (!r || !r.ok) return say("넣지 못했습니다. 잠시 뒤 다시 눌러 주세요.");
        chrome.runtime.sendMessage({ type: "sd-mine", provider: now.provider, key: now.key }).catch(() => {});
      } finally { addBtn.disabled = false; }
    };
  }
  const convs = new Map(); // 같은 대화를 탭 여러 개로 열었으면 한 줄로 합친다
  for (const r of Object.values(all)) {
    if (r.key.startsWith("path:") || !r.mine) continue; // 대화가 아닌 첫 화면, 넣지 않은 대화
    const id = r.provider + "|" + r.key, was = convs.get(id);
    convs.set(id, { ...r, busy: r.busy || !!(was && was.busy) });
  }
  $("tabs").replaceChildren(...[...convs.values()].map((r) => {
    const li = el("li", "", "");
    li.append(el("span", "from", NAMES[r.provider] || r.provider), el("span", "t", r.title || "(제목 없음)"), el("span", r.busy ? "run" : "mute", r.busy ? "일하는 중" : "쉬는 중"));
    return li;
  }));
}
start();
chrome.storage.session.onChanged.addListener(show);
chrome.storage.local.onChanged.addListener((c) => { if (c.token || c.home) start(); });
