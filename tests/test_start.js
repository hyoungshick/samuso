// 처음 연결하는 화면(web/start.html) 시험: 링크로 바로 연결, 두 번 누르기, 틀린 번호
//     node tests/test_start.js
const assert = require("node:assert"), fs = require("node:fs"), vm = require("node:vm"), path = require("node:path");
const code = fs.readFileSync(path.join(__dirname, "../web/start.html"), "utf8").match(/<script>([\s\S]*)<\/script>/)[1];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function open({ hash = "", claimed = true, linked = false, agent = "Windows", saved = {}, cut = false }) {
  const els = {}, calls = [], w = { els, calls, went: 0 };
  const document = { getElementById: (id) => els[id] || (els[id] = { hidden: true, value: "", textContent: "" }) };
  const fetch = async (at, o) => {
    calls.push(at); await wait(5);
    if (cut && at === "/api/claim") { claimed = true; w.tried = JSON.parse(o.body).attempt; throw new TypeError("끊김"); }
    if (w.tried && at === "/api/claim" && JSON.parse(o.body).attempt === w.tried) claimed = false;
    if (at === "/api/hello") return { ok: true, json: async () => ({ claimed, linked }) };
    if (at === "/api/claim") { const first = !claimed; claimed = true; return { ok: first, status: first ? 200 : 403, json: async () => (first ? { recovery: "복구-번호" } : { error: "이미 주인이 있음" }) }; }
    const good = JSON.parse(o.body).code === "123456"; return { ok: good, json: async () => (good ? {} : { error: "번호가 맞지 않습니다" }) };
  };
  vm.runInNewContext(code, { crypto, localStorage: { getItem: (k) => saved[k] ?? null, setItem: (k, v) => { saved[k] = v; }, removeItem: (k) => { delete saved[k]; } }, document, fetch, navigator: { userAgent: agent }, location: { hash, pathname: "/start", host: "x", replace: () => w.went++ }, history: { replaceState() {} } });
  await wait(40); return w;
}
(async () => {
  let w = await open({ hash: "#123456" }); assert.equal(w.went, 1, "연결 링크를 열면 누르지 않아도 연결됨");
  w = await open({ hash: "#999999" }); assert.equal(w.went, 0); assert.equal(w.els.code.hidden, false); assert.equal(w.els.msg.textContent, "번호가 맞지 않습니다");
  w.els.given.value = "123456"; w.els.code.onsubmit(); w.els.code.onsubmit(); await wait(30); assert.equal(w.went, 1, "틀린 뒤 고쳐 적으면 연결됨"); assert.equal(w.calls.filter((c) => c === "/api/login").length, 2);
  w = await open({ hash: "#123456", agent: "Android" }); assert.equal(w.els.phone.hidden, false); assert.equal(w.went, 0); w.els.webBtn.onclick(); await wait(30); assert.equal(w.went, 1, "앱 없이 쓰기");
  w = await open({ claimed: false }); w.els.claimBtn.onclick(); w.els.claimBtn.onclick(); await wait(30); assert.equal(w.els.done.hidden, false, "두 번 눌러도 복구 번호가 보임"); assert.equal(w.els.recovery.textContent, "복구-번호");
  const saved = {}; w = await open({ claimed: false, cut: true, saved }); w.els.claimBtn.onclick(); await wait(30); const tried = w.tried; assert(tried.length >= 20);
  w = await open({ claimed: true, saved }); assert.equal(w.els.claim.hidden, false, "시작하다 끊긴 브라우저는 다시 시작할 수 있음"); w.tried = tried; w.els.claimBtn.onclick(); await wait(30); assert.equal(w.els.done.hidden, false);
  w = await open({ claimed: true, saved: { "sd-attempt": "x".repeat(48) } }); w.els.claimBtn.onclick(); await wait(30); assert.equal(w.els.code.hidden, false, "다른 사람이 주인이면 번호를 묻는다");
  w = await open({ linked: true }); assert.equal(w.went, 1);
  console.log("연결 화면 시험 통과");
})().catch((e) => { console.error(e); process.exit(1); });
