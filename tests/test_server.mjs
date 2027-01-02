// 서버 시험. 이 PC 안에서 Cloudflare 와 같은 실행 환경을 띄워 확인한다.
//     npm install && node tests/test_server.mjs
import assert from "node:assert";
import { webcrypto } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), ".."), PORT = 18791, U = `http://127.0.0.1:${PORT}`, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = { ...process.env, NO_PROXY: "*", no_proxy: "*", WRANGLER_SEND_METRICS: "false" };
let store = mkdtempSync(join(tmpdir(), "samuso")), dev, log = "", watch = true;
async function up() {
  dev = spawn("npx", ["wrangler", "dev", "--port", PORT, "--ip", "127.0.0.1", "--var", "DEV:1", ...(watch ? ["--var", "WATCH:1"] : []), "--persist-to", store], { cwd: root, env, detached: true });
  dev.stdout.on("data", (d) => (log += d)); dev.stderr.on("data", (d) => (log += d));
  for (let i = 0; ; i++) { try { if ((await fetch(U + "/api/hello")).ok) break; } catch { /* 아직 */ } if (i > 120) throw new Error("시작하지 못함\n" + log); await sleep(500); }
}
// 사무소를 껐다 켜며 그사이 저장된 것을 고친다 (며칠 지난 것처럼)
const down = async () => { const over = new Promise((y) => dev.once("exit", y)); process.kill(-dev.pid); await over; await sleep(500); };
async function later(sql) {
  await down();
  const at = readdirSync(store, { recursive: true }).map(String).find((f) => /office/i.test(f) && /[0-9a-f]{64}\.sqlite$/.test(f)), db = new DatabaseSync(join(store, at)); db.exec(sql); db.close();
  await up();
}

const crypto = globalThis.crypto ?? webcrypto;
const b64 = (b) => Buffer.from(b).toString("base64url"), S = crypto.subtle, enc = new TextEncoder();
const pushes = [];
let gone = false;
const mail = createServer((q, r) => { const c = []; q.on("data", (d) => c.push(d)).on("end", () => { pushes.push({ h: q.headers, body: Buffer.concat(c) }); r.writeHead(gone ? 410 : 201).end(); }); }).listen(18792, "127.0.0.1");
async function open(keys, auth, body) { // 휴대폰이 하는 것처럼 알림을 푼다
  const salt = body.subarray(0, 16), n = body[20], theirs = body.subarray(21, 21 + n), data = body.subarray(21 + n), mine = new Uint8Array(await S.exportKey("raw", keys.publicKey));
  const hk = async (s, k, info, len) => new Uint8Array(await S.deriveBits({ name: "HKDF", hash: "SHA-256", salt: s, info }, await S.importKey("raw", k, "HKDF", false, ["deriveBits"]), len * 8));
  const shared = await S.deriveBits({ name: "ECDH", public: await S.importKey("raw", theirs, { name: "ECDH", namedCurve: "P-256" }, false, []) }, keys.privateKey, 256);
  const ikm = await hk(auth, shared, Buffer.concat([enc.encode("WebPush: info\0"), mine, theirs]), 32);
  const key = await S.importKey("raw", await hk(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["decrypt"]);
  const out = Buffer.from(await S.decrypt({ name: "AES-GCM", iv: await hk(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12) }, key, data));
  assert.equal(out.at(-1), 2);
  return JSON.parse(out.subarray(0, -1));
}

const call = async (path, { m, body, dev: d, origin = U, h = {} } = {}) => {
  const headers = { ...h }; if (d?.cookie) headers.Cookie = d.cookie; if (d?.token) headers.Authorization = "Bearer " + d.token; if (origin && !d?.token) headers.Origin = origin;
  const r = await fetch(U + path, { method: m || (body ? "POST" : "GET"), headers, body: body && JSON.stringify(body) }), t = await r.text();
  let j; try { j = JSON.parse(t); } catch { j = t; }
  return { s: r.status, j, cookie: r.headers.get("set-cookie"), r };
};
const ok = async (...a) => { const r = await call(...a); assert.equal(r.s, 200, a[0] + " " + JSON.stringify(r.j)); return r.j; };
const jar = (r) => ({ cookie: r.cookie.split(";")[0] });

try {
  await up();
  // 1. 처음 연 사람이 주인이 되고, 두 번째부터는 안 된다
  assert.deepEqual(await ok("/api/hello"), { claimed: false, linked: false });
  for (const p of ["/api/state", "/api/devices", "/api/candidates"]) assert.equal((await call(p)).s, 401);
  assert.equal((await call("/api/claim", { body: {}, origin: "https://evil.example" })).s, 403);
  const first = await call("/api/claim", { body: {}, h: { "User-Agent": "Windows NT" } }), pc = jar(first), recovery = first.j.recovery;
  assert(/HttpOnly; Secure; SameSite=Strict/.test(first.cookie) && /^([2-9A-Z]{6}-){3}[2-9A-Z]{6}$/.test(recovery));
  assert.equal((await call("/api/claim", { body: {} })).s, 403);

  // 2. 번호로 연결, 틀리면 버림, 복구 번호, 다른 사이트의 요청 거절
  const code = (await ok("/api/code", { body: {}, dev: pc })).code;
  assert.match(code, /^\d{6}$/); assert.equal((await ok("/api/code", { body: {}, dev: pc })).code, code);
  const p = await call("/api/login", { body: { code: code.slice(0, 3) + " " + code.slice(3) }, h: { "User-Agent": "Android SamusoApp/1" } }), phone = jar(p);
  assert.equal(p.s, 200); assert.equal((await call("/api/login", { body: { code } })).s, 403, "한 번 쓴 번호는 다시 못 씀");
  const code2 = (await ok("/api/code", { body: {}, dev: pc })).code; assert.equal((await call("/api/login", { body: { code: "0".repeat(6000) } })).s, 413, "연결 전에는 큰 요청을 받지 않음");
  for (let i = 0; i < 8; i++) assert.equal((await call("/api/login", { body: { code: code2 === "000000" ? "111111" : "000000" } })).s, 403);
  assert.equal((await call("/api/login", { body: { code: code2 } })).s, 403, "여러 번 틀린 뒤에는 맞는 번호도 못 씀");
  assert.equal((await call("/api/login", { body: { code: recovery.toLowerCase() } })).s, 200);
  assert.equal((await call("/api/projects", { body: { name: "x" }, dev: pc, origin: "https://evil.example" })).s, 401);
  assert.equal((await call("/api/projects", { body: { name: "x" }, dev: pc, origin: null })).s, 401);

  // 3. 확장 두 대 (회사, 집)
  const lab = { token: (await ok("/api/ext", { body: {}, dev: pc })).token }, home = { token: (await ok("/api/ext", { body: {}, dev: phone })).token };
  const ev = (d, key, state, extra = {}) => ok("/api/events", { dev: d, body: { provider: "claude", key, title: "", url: "https://claude.ai/chat/" + key, state, icon: "", v: "0.8.0", ...extra } });
  const sess = async (key) => (await ok("/api/state", { dev: pc })).sessions.find((s) => s.key === key);

  // 4. 알림 켜기: 주소 검사, 암호화, 그만 받는 기기 정리
  const keys = await S.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]), auth = crypto.getRandomValues(new Uint8Array(16));
  const sub = { endpoint: "http://127.0.0.1:18792/x", p256dh: b64(await S.exportKey("raw", keys.publicKey)), auth: b64(auth) };
  assert.equal((await call("/api/push", { dev: phone, body: { sub: { ...sub, endpoint: "https://evil.example/x" } } })).s, 400);
  assert.equal((await call("/api/push", { dev: phone, body: { sub: { ...sub, auth: "AAAA" } } })).s, 400);
  const { vapid } = await ok("/api/push", { dev: phone, body: { sub } });
  await ok("/api/test-push", { dev: phone, body: {} });
  assert.equal((await open(keys, auth, pushes[0].body)).body, "알림이 켜졌습니다. 대화가 끝나면 이렇게 알려 드립니다");
  const [, jwt, k] = pushes[0].h.authorization.match(/^vapid t=(.+), k=(.+)$/), [a, b, c] = jwt.split(".");
  assert.equal(k, vapid);
  assert(await S.verify({ name: "ECDSA", hash: "SHA-256" }, await S.importKey("raw", Buffer.from(vapid, "base64url"), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]), Buffer.from(c, "base64url"), enc.encode(a + "." + b)));
  assert.equal(JSON.parse(Buffer.from(b, "base64url")).aud, "http://127.0.0.1:18792");

  // 5. 시작과 끝, 휴대폰 알림
  const pid = (await ok("/api/projects", { dev: pc, body: { name: "논문 작업", tags: ["Work", "work"] } })).id;
  await ok("/api/launch", { dev: pc, body: { provider: "claude", project_id: pid } });
  await ev(lab, "path:/new", "running"); await ev(lab, "A", "running", { prev_key: "path:/new", title: "실험 표 정리" });
  let s = await sess("A"); assert.equal(s.state, "running"); assert.equal(s.project_id, pid);
  const r = await ev(lab, "A", "done"); assert(r.sent && !r.notify, "켜 둔 기기에 보내고, 확장은 따로 띄우지 않음"); await sleep(400);
  const got = await open(keys, auth, pushes.at(-1).body);
  assert.deepEqual([got.title, got.body, got.url], ["Claude 완료", "[논문 작업] 실험 표 정리", "https://claude.ai/chat/A"]);
  assert.equal((await sess("A")).unread, 1);
  // 다른 PC의 늦은 보고는 완료 후 20초 동안만 무시한다. 다른 시험의 실행 시간에 기대지 않는다.
  await ev(home, "A", "running"); assert.equal((await sess("A")).state, "done");

  // 5-0. Claude 와 Gemini 는 저절로, 자동 추가를 끈 서비스는 직접 넣은 대화만. 전부터 있던 대화나 다른 기기의 대화를 새 작업으로 오해하지 않는다
  const put = (key, title = "", project = "", provider = "claude") => ok("/api/import", { dev: pc, body: { items: [{ provider, key, title, url: "https://claude.ai/chat/" + key }], project } });
  const gpt = (d, key, state, extra = {}) => ev(d, key, state, { provider: "chatgpt", ...extra }), before = pushes.length;
  await ev(lab, "C1", "running", { title: "저절로" }); assert.deepEqual([(await sess("C1")).state, (await sess("C1")).project_id], ["running", null]);
  assert.deepEqual((await ok("/api/state", { dev: pc })).manual, [], "처음에는 모두 저절로"); const auto = (provider, on) => ok("/api/auto", { dev: pc, body: { provider, on } });
  await gpt(lab, "F0", "running", { title: "저절로" }); assert.equal((await sess("F0")).state, "running"); await auto("chatgpt", false);
  assert.equal((await gpt(lab, "F1", "running", { title: "다른 대화" })).session_id, null); assert.equal((await gpt(lab, "F1", "done")).sent, undefined);
  await ok("/api/launch", { dev: pc, body: { provider: "chatgpt", project_id: null } }); await gpt(home, "F2", "running", { title: "다른 기기의 새 대화" }); await gpt(lab, "F1", "running", { title: "다른 대화" });
  assert(!(await sess("F1")) && !(await sess("F2"))); await gpt(lab, "path:/new", "running"); await gpt(lab, "M1", "running", { prev_key: "path:/new" }); assert.equal((await sess("M1")).state, "running");
  await put("F1", "다른 대화", "", "chatgpt"); assert.equal((await sess("F1")).state, "running", "일하는 중에 넣으면 일하는 중"); await gpt(lab, "F1", "done"); await sleep(200); assert.equal((await sess("F1")).unread, 1); assert(pushes.length > before);
  for (const k of ["M1", "F1", "C1", "F0"]) await ok("/api/sessions/" + (await sess(k)).id, { dev: pc, m: "DELETE" });

  // 삭제한 대화는 다시 일해도 들어오지 않고, 직접 넣으면 들어온다. 끝내기는 다시 일하면 돌아온다
  const C2 = async () => { await ev(lab, "C2", "running", { title: "대화 둘" }); return sess("C2"); }; let c2 = await C2(); await ok("/api/sessions/" + c2.id, { dev: pc, body: { archived: 1 } }); await ev(lab, "C2", "done"); assert.equal((await C2()).archived, 0);
  await ok("/api/sessions/" + c2.id, { dev: pc, m: "DELETE" }); await ev(lab, "C2", "done"); assert.equal(await C2(), undefined); await ok("/api/titles", { dev: home, body: { provider: "claude", items: [{ key: "C2", title: "대화 둘", running: true }] } }); assert.equal(await sess("C2"), undefined);
  assert((await ok("/api/candidates", { dev: pc })).items.some((x) => x.key === "C2")); await put("C2", "대화 둘"); assert.equal((await C2()).state, "running"); await ok("/api/sessions/" + (await sess("C2")).id, { dev: pc, m: "DELETE" });

  // 5-1. 같은 대화는 어느 기기가 어떤 순서로 알려도 한 줄이다
  const rows = async () => (await ok("/api/state", { dev: pc })).sessions.filter((x) => x.key.startsWith("path:") || ["N1", "N2"].includes(x.key)).map((x) => x.key).sort();
  await ev(lab, "path:/new", "running"); assert.equal((await rows()).length, 1);
  await put("N1"); await ev(home, "N1", "running"); // 번호로 먼저 들어옴
  await ev(lab, "N1", "running", { prev_key: "path:/new", title: "새 대화" }); await put("N2"); await ev(home, "N2", "running"); assert.deepEqual(await rows(), ["N1", "N2"]);
  await ok("/api/titles", { dev: home, body: { provider: "claude", items: [{ key: "N1", title: "고친 이름", running: true, url: "https://claude.ai/chat/N1" }] } });
  await ok("/api/titles", { dev: lab, body: { provider: "claude", items: [{ key: "N1", title: "새 대화", stale: true, running: true, url: "https://claude.ai/chat/N1" }] } });
  assert.deepEqual(await rows(), ["N1", "N2"]); assert.equal((await sess("N1")).title, "고친 이름", "오래된 탭이 이름을 되돌리지 않음");
  await ev(lab, "path:/new", "running"); await ev(lab, "path:/new", "closed"); assert.deepEqual(await rows(), ["N1", "N2"], "번호 없이 닫힌 대화는 남지 않음");

  // 5-2. 예약 작업은 돌 때마다 대화가 새로 생겨도 한 줄이고, 프로젝트를 이어받는다. 이름이 같아도 예약이 아니면 합치지 않는다
  const T = "\u26A1 버그 검토 (8시간마다)", runs = async (t) => (await ok("/api/state", { dev: pc })).sessions.filter((x) => x.title === t);
  await put("R1", T, "논문 작업"); await ev(lab, "R1", "running", { title: T }); await ev(lab, "R1", "done");
  await sleep(20); await ev(home, "R2", "running"); await ev(home, "R2", "running", { title: T }); await ev(lab, "R2", "running", { title: T });
  let run = await runs(T); assert.deepEqual(run.map((x) => [x.key, x.state, x.project_id]), [["R2", "running", pid]]);
  await ev(lab, "R1", "title", { title: T }); assert.equal((await runs(T)).length, 1, "지난번 대화를 열어 봐도 되살아나지 않음");
  await put("S1", "같은 이름"); await put("S2", "같은 이름"); assert.equal((await runs("같은 이름")).length, 2);
  await sleep(20); await ev(lab, "R2b", "running");
  await ok("/api/titles", { dev: lab, body: { provider: "claude", items: [{ key: "R2b", title: T }, { key: "R2", title: T + " (갱신)" }] } });
  assert.deepEqual((await runs(T)).map((x) => x.key), ["R2b"], "같은 목록 응답 안에서 이전 예약 줄이 합쳐져도 오류가 나지 않음");
  await ok("/api/sessions/" + (await sess("R2b")).id, { dev: pc, m: "DELETE" }); await ev(lab, "R3", "running", { title: T }); assert.equal((await runs(T)).length, 0, "삭제한 예약 작업은 다음 차례도 들어오지 않음");
  for (const k of ["S1", "S2"]) await ok("/api/sessions/" + (await sess(k)).id, { dev: pc, m: "DELETE" });

  // 5-1. 요청 하나가 잘못되어도 나머지는 살아남고, 반쯤 바뀐 채로 남지 않는다
  await ev(lab, "Q1", "running", { title: "하나" });
  await ok("/api/titles", { dev: lab, body: { provider: "claude", items: [null, 3, { key: {} }, { key: "Q0", title: 5, running: true }, { key: "Q1", title: "하나 고침" }] } });
  assert.equal((await sess("Q1")).title, "하나 고침");
  for (const [m, p] of [["GET", "/api/sessions/1"], ["DELETE", "/api/state"], ["POST", "/api/projects/99999"], ["DELETE", "/api/sessions/99999"], ["POST", "/api/order/1"]]) assert.equal((await call(p, { dev: pc, m, ...(m === "GET" ? {} : { body: {} }) })).s, 404, m + p);
  // 확장을 다시 설치해 열쇠가 바뀌어도 일하던 대화를 이어받는다. 예전에는 "다른 기기"로 보여 닫혔다는 보고를 무시했다
  const lab2 = { token: (await ok("/api/ext", { body: {}, dev: pc })).token };
  await ev(lab2, "Q1", "closed"); assert.equal((await sess("Q1")).state, "closed"); lab.token = lab2.token;
  for (const k of ["Q0", "Q1"]) if (await sess(k)) await ok("/api/sessions/" + (await sess(k)).id, { dev: pc, m: "DELETE" });

  // 6. 두 PC가 같은 대화를 볼 때: 다른 PC가 창을 닫아도 멈춘 것으로 만들지 못한다
  await ev(lab, "A", "running"); await ev(home, "A", "closed"); assert.equal((await sess("A")).state, "running");
  const keeper = (seen) => ev(lab, "A", "running", { icon: undefined, seen }); await ev(lab, "A", "done"); // 지켜보기: 목록만 본 것으로는 끝난 대화를 되살리지 못하고, 들어가서 봤으면 되살린다
  await keeper(); assert.equal((await sess("A")).state, "done"); await keeper(true); assert.equal((await sess("A")).state, "running");
  const { log } = await ok("/api/log", { dev: pc }); assert.deepEqual([log[0].via, log[0].was, log[0].now, log[1].now], ["지켜보기", "done", "running", "done"]);
  const n = pushes.length, w = await ev(lab, "A", "done", { watching: true }); await sleep(300);
  assert(!w.sent && pushes.length === n && (await sess("A")).unread === 0, "보고 있었으면 알리지 않음");
  await ev(home, "A", "done"); assert.equal(pushes.length, n);

  // 7. 목록: 이름 맞추기, 진행 표시, 가져오기 후보
  const list = (d, items) => ok("/api/titles", { dev: d, body: { provider: "gemini", items } });
  await put("g1", "하르덴", "", "gemini");
  await list(lab, [{ key: "g1", title: "하르덴 스토리", running: true, url: "https://gemini.google.com/app/g1" }, { key: "g2", title: "여행 계획", running: false }]);
  s = await sess("g1"); assert.deepEqual([s.state, s.listed, s.title], ["running", 1, "하르덴 스토리"]);
  const cands = async () => (await ok("/api/candidates", { dev: pc })).items.filter((x) => x.provider === "gemini"), cand = await cands(); assert.deepEqual(cand, [{ provider: "gemini", key: "g2", title: "여행 계획", url: "https://gemini.google.com/app/g2" }]);
  const done = await list(lab, [{ key: "g1", title: "하르덴 스토리 2부", running: false }]); assert.equal(done.notices.length, 0);
  s = await sess("g1"); assert.deepEqual([s.state, s.title], ["done", "하르덴 스토리 2부"]);
  await ok("/api/import", { dev: phone, body: { items: cand, project: "논문 작업" } }); assert.equal((await sess("g2")).project_id, pid);
  assert.equal((await cands()).length, 0);

  await list(lab, [{ key: "g1", title: "콘텐츠로 바로 가기" }]); assert.equal((await sess("g1")).title, "하르덴 스토리 2부", "화면 안내 글은 이름으로 받지 않음");

  // 8. 제안, 옮기기, 순서, 태그, 삭제
  await put("B", "논문 그림 다듬기"); await ev(lab, "B", "running", { title: "논문 그림 다듬기" }); s = await sess("B"); assert.equal(s.sug_project_id, pid);
  await ok(`/api/sessions/${s.id}/accept`, { dev: phone, body: {} }); assert.equal((await sess("B")).project_id, pid);
  await ok("/api/order", { dev: pc, body: { project_id: pid, ids: [s.id, (await sess("A")).id] } }); assert.equal((await sess("A")).pos, 1);
  assert.deepEqual((await ok("/api/state", { dev: pc })).projects[0].tags, ["Work"]);
  assert.equal((await call(`/api/sessions/${s.id}`, { dev: pc, body: { project_id: 999 } })).s, 404);
  await ev(lab, "B", "deleted"); s = await sess("B"); assert.deepEqual([s.state, s.archived], ["deleted", 1]);

  // 다른 기기에서 시킨 일 지켜보기: 한 대만 맡고, 지켜보기 사이에 끝난 일은 한 번만 새 결과로
  assert((await ok("/api/keep", { dev: lab, body: {} })).keep); assert(!(await ok("/api/keep", { dev: home, body: {} })).keep);
  assert((await ok("/api/keep", { dev: lab, body: { v: "0.15.7" } })).sessions.some((x) => x.key === "g2" && x.url));
  await ok("/api/keep", { dev: lab, body: { v: "0.8.0" } });
  const keep = async (dev, v) => (await ok("/api/keep", { dev, body: { v } })).keep;
  assert(await keep(lab, "0.9.9")); assert(!(await keep(home, "0.9.9")), "같은 버전이면 맡던 PC가 계속"); assert(await keep(home, "0.10.0"), "더 새 확장이 넘겨받음"); assert(!(await keep(lab, "0.9.9"))); assert(await keep(lab, "0.10.1")); await keep(lab, "0.8.0"); await keep(home, "0.8.0");
  let full = 0; for (let i = 0; i < 10; i++) full += (await ok("/api/keep", { dev: home, body: { v: "0.15.6" } })).sessions.some((x) => x.key === "g2"); assert.equal(full, 2, "예전 확장은 다섯 번에 한 번만 모두 봄");
  for (let i = 0; i < 3; i++) assert((await ok("/api/keep", { dev: home, body: { v: "0.15.7" } })).sessions.some((x) => x.key === "g2")); await keep(home, "0.8.0"); // 새 확장은 스스로 조절한다
  const miss = (since) => ok("/api/events", { dev: lab, body: { provider: "gemini", key: "g2", state: "missed", since } });
  assert((await miss(Date.now() / 1000)).sent); assert.equal((await sess("g2")).unread, 1); assert(!(await miss(Date.now() / 1000 - 100)).sent, "이미 아는 끝남");
  assert.equal((await ok("/api/events", { dev: lab, body: { provider: "gemini", key: "모름", state: "missed", since: 1e12 } })).session_id, null);

  // 9. 화면 갱신 (다른 사이트에서는 연결 못 함)
  const { WebSocket } = await import("undici").catch(() => globalThis);
  const ws = new WebSocket(U.replace("http", "ws") + "/api/stream", { headers: { Cookie: pc.cookie, Origin: U } }), msgs = [];
  await new Promise((y, n_) => { ws.onopen = y; ws.onerror = (e) => n_(e.error || new Error("ws")); }); ws.onmessage = (e) => msgs.push(e.data);
  ws.send("ping"); await ok("/api/projects", { dev: pc, body: { name: "새것" } }); await sleep(300); assert(msgs.includes("pong") && msgs.includes("changed"));
  const bad = new WebSocket(U.replace("http", "ws") + "/api/stream", { headers: { Cookie: pc.cookie, Origin: "https://evil.example" } });
  await new Promise((y, n_) => { bad.onopen = () => n_(new Error("연결되면 안 됨")); bad.onerror = y; });

  // 10. 기기 끊기: 그 기기의 확장까지, 그만 받는 알림 정리
  gone = true; assert.equal((await call("/api/test-push", { dev: phone, body: {} })).s, 502); assert.equal((await ok("/api/devices", { dev: phone })).push, false);
  const d = await ok("/api/devices", { dev: pc }), ph = d.list.find((x) => x.name === "휴대폰 앱"); assert.equal(d.list.length, 3, "확장은 따로 세지 않고 그 PC에 딸린 것으로"); assert.equal(d.list.find((x) => x.id === d.me).ext, "0.8.0"); assert.equal((await ok("/api/state", { dev: pc })).devices, 3);
  await ok("/api/devices/" + d.me, { dev: pc, body: { name: "회사" } }); await ok("/api/events", { dev: lab, body: { provider: "claude", key: "zz", state: "title", v: "0.9.9" } });
  const mine = (await ok("/api/devices", { dev: pc })).list.find((x) => x.id === d.me); assert.deepEqual([mine.name, mine.ext], ["회사", "0.9.9"]); assert.equal((await call("/api/devices/" + d.me, { dev: pc, body: { name: " " } })).s, 400);
  await ok("/api/devices/" + ph.id, { m: "DELETE", dev: pc }); assert.equal((await call("/api/state", { dev: phone })).s, 401); assert.equal((await call("/api/state", { dev: home })).s, 401);

  assert.equal((await ok("/rules.json")).sites["chatgpt.com"].provider, "chatgpt");

  // 11. 확장 받기: 누구나 같은 것을 받음
  const z = Buffer.from(await (await fetch(U + "/extension.zip")).arrayBuffer()), text = z.toString("latin1");
  assert(text.includes("samuso-extension/manifest.json") && !text.includes("workers.dev/*") && !text.includes("hyoungshick"), "누구의 사무소 주소도 들어 있지 않음");
  assert.equal((await fetch(U + "/")).status, 200); assert((await (await fetch(U + "/start")).text()).includes("AI 사무소 연결"));

  // 12. 일주일 넘게 조용한 대화는 끝낸 대화로 간다. 다만 방금 꺼내거나 읽거나 옮긴 것은 그대로 두고, 순서도 바꾸지 않는다
  await ok("/api/import", { dev: pc, body: { items: ["O1", "O2", "O3", "O4"].map((key) => ({ provider: "claude", key, title: "오래된 " + key })) } });
  await later("UPDATE sessions SET updated_at=updated_at-864000, touched=NULL, unread=(key='O2'), archived=(key='O4') WHERE key LIKE 'O_'");
  const o = Object.fromEntries((await ok("/api/state", { dev: pc })).sessions.map((x) => [x.key, x])); assert.deepEqual(["O1", "O2", "O3", "O4"].map((k) => o[k].archived), [1, 0, 1, 1], "읽지 않은 것만 남음");
  await ok("/api/sessions/" + o.O1.id, { dev: pc, body: { archived: 0 } }); assert.equal((await sess("O1")).archived, 0, "다시 꺼낸 것은 남음"); assert.equal((await sess("O1")).updated_at, o.O1.updated_at, "순서는 그대로");
  await ok("/api/sessions/" + o.O2.id, { dev: pc, body: { unread: 0 } }); assert.equal((await sess("O2")).archived, 0, "방금 읽은 것은 남음");
  { // 안정성: 두 기기 동시 사용, 연결 끊김, 저장 실패
  const fails = [], check = async (name, work) => { try { await work(); } catch (e) { fails.push(name + ": " + String(e.message).split("\n")[0]); } };
  let newPc = null;
  const second = jar(await call("/api/login", { body: { code: (await ok("/api/code", { body: {}, dev: pc })).code }, h: { "User-Agent": "Windows NT" } }));
  const P = async (path, body, d = pc) => ok(path, { dev: d, body });
  const two = (await P("/api/projects", { name: "둘째" })).id, one1 = (await P("/api/projects", { name: "첫째" })).id;
  await P("/api/import", { items: ["m1", "m2", "m3", "m4"].map((key) => ({ provider: "claude", key, title: "옮김 " + key })), project: "첫째" });
  const M = async (k) => sess(k);
  await check("다른 기기에서 끝내거나 옮긴 대화를 낡은 화면의 순서 바꾸기가 되돌리지 않음", async () => {
    const ids = []; for (const k of ["m1", "m2", "m3"]) ids.push((await M(k)).id);
    await P("/api/sessions/" + ids[1], { archived: 1 }); await P("/api/sessions/" + ids[2], { project_id: two });
    const m4 = (await M("m4")).id; await P("/api/sessions/" + m4, { project_id: two });
    await P("/api/order", { project_id: one1, id: m4, ids: [m4, ...ids] });
    assert.equal((await M("m2")).archived, 1, "끝낸 것이 되살아남"); assert.equal((await M("m3")).project_id, two, "옮긴 것이 돌아옴"); assert.equal((await M("m4")).project_id, one1, "끌어 놓은 것은 옮겨져야 함"); assert.equal((await M("m4")).pos, 0);
  });
  await check("두 기기에서 고친 태그가 모두 남음", async () => {
    await P("/api/projects/" + one1, { tags: ["가"], was: [] }); await P("/api/projects/" + one1, { tags: ["나"], was: [] }); await P("/api/projects/" + one1, { tags: ["나"], was: ["가", "나"] });
    const at = async () => (await ok("/api/state", { dev: pc })).projects.find((p) => p.id === one1).tags;
    assert.deepEqual(await at(), ["나"]); await P("/api/projects/" + one1, { tags: ["다"], was: [] }); assert.deepEqual(await at(), ["나", "다"]);
  });
  await check("화면 두 개가 함께 확장을 연결해도 먼저 받은 열쇠가 죽지 않음", async () => {
    const [a, b] = await Promise.all([P("/api/ext", {}), P("/api/ext", {})]);
    for (const t of [a, b]) assert.equal((await call("/api/devices", { dev: { token: t.token } })).s, 200);
    await later("UPDATE devices SET created_at=created_at-100"); await P("/api/ext", {});
    for (const t of [a, b]) assert.equal((await call("/api/devices", { dev: { token: t.token } })).s, 401, "쓰지 않는 열쇠는 나중에 버림");
  });
  const x1 = { token: (await P("/api/ext", {})).token }, x2 = { token: (await ok("/api/ext", { dev: second, body: {} })).token };
  await check("두 기기가 함께 시킨 새 작업이 각자의 프로젝트로 감", async () => {
    await P("/api/launch", { provider: "gemini", project_id: one1 }); await P("/api/launch", { provider: "gemini", project_id: two }, second);
    await ev(x1, "n1", "running", { provider: "gemini" }); await ev(x2, "n2", "running", { provider: "gemini" });
    assert.equal((await sess("n1")).project_id, one1); assert.equal((await sess("n2")).project_id, two);
  });
  await check("다른 PC가 일하는 중인 대화를 막 열었다고 끝난 것으로 고치게 하지 않음", async () => {
    await ev(x1, "r1", "running"); assert.equal((await ev(x2, "r1", "title")).running, false); assert.equal((await ev(x1, "r1", "title")).running, true);
  });
  await check("늦게 전해진 끝남이 그 뒤에 다시 시킨 일을 끝내지 않음", async () => {
    await ev(x1, "r2", "running"); await sleep(1100); assert(!(await ev(x2, "r2", "done", { late: 600 })).sent); assert.equal((await sess("r2")).state, "running");
    await ev(x1, "r2", "done", { late: 1 }); const s = await sess("r2"); assert.equal(s.state, "done"); assert(s.finished_at < Date.now() / 1000 - 0.9, "끝난 때는 실제로 끝난 때");
  });
  await later("CREATE TRIGGER boom1 BEFORE INSERT ON log BEGIN SELECT RAISE(ABORT,'disk'); END; CREATE TRIGGER boom2 BEFORE INSERT ON sessions WHEN NEW.key='터짐' BEGIN SELECT RAISE(ABORT,'disk'); END;");
  await check("기록을 못 남겨도 보고는 받음", async () => { await ev(x1, "g1", "running"); assert.equal((await sess("g1")).state, "running"); });
  await check("일부를 저장하지 못했으면 됐다고 하지 않고 나머지는 저장함", async () => {
    const r = await call("/api/titles", { dev: x1, body: { provider: "claude", items: [{ key: "터짐", title: "터짐", running: true }, { key: "g2x", title: "멀쩡", running: true }] } });
    assert.equal((await sess("g2x")).state, "running"); assert.equal(r.s, 500);
  });
  await later("DROP TRIGGER boom1; DROP TRIGGER boom2;");
  await down(); store = mkdtempSync(join(tmpdir(), "samuso")); await up(); // 새 사무소
  await check("두 사람이 함께 처음 열어도 주인은 하나", async () => {
    const mine = "a".repeat(30), claim = (attempt) => call("/api/claim", { body: { attempt } });
    const r = await Promise.all([mine, "b".repeat(30), "c".repeat(30)].map(claim)); newPc = jar(r.find((x) => x.s === 200)); assert.equal(r.filter((x) => x.s === 200).length, 1);
    const me = [mine, "b".repeat(30), "c".repeat(30)][r.findIndex((x) => x.s === 200)];
    assert.equal((await claim("d".repeat(30))).s, 403, "다른 사람은 가로챌 수 없음"); assert.equal((await claim("")).s, 403);
    const again = await claim(me); assert.equal(again.s, 200, "답이 끊겼으면 그 브라우저는 다시 할 수 있음"); assert.equal((await call("/api/state", { dev: newPc })).s, 401); newPc = jar(again);
    await ok("/api/state", { dev: newPc }); assert.equal((await claim(me)).s, 403, "쓰기 시작한 뒤에는 안 됨");
  });
  await check("두 기기가 함께 알림을 처음 켜도 열쇠는 하나", async () => {
    if (!newPc) { const r = await call("/api/claim", { body: {} }); newPc = r.cookie ? jar(r) : null; }
    const v = await Promise.all([1, 2, 3].map(() => P("/api/push", {}, newPc))); assert.equal(new Set(v.map((x) => x.vapid)).size, 1);
  });
  await check("번호를 버리게 하며 끝없이 맞혀 볼 수 없다", async () => {
    let made = 0;
    for (; made < 9; made++) { const r = await call("/api/code", { dev: newPc, body: {} }); if (r.s === 429) break; for (let i = 0; i < 8; i++) await call("/api/login", { body: { code: r.j.code === "000000" ? "111111" : "000000" } }); }
    assert.equal(made, 3);
  });
  await check("주소 뒤에 붙은 지시를 적지 않음", async () => {
    const x = { token: (await P("/api/ext", {}, newPc)).token };
    await call("/api/events", { dev: x, body: { provider: "claude", key: "path:/new", title: "", url: "https://claude.ai/new?q=%EB%B9%84%EB%B0%80#x", state: "running" } });
    const s = (await ok("/api/state", { dev: newPc })).sessions.find((s) => s.key.startsWith("path:/new")); assert.equal(s.url, "https://claude.ai/new");
    await call("/api/events", { dev: x, body: { provider: "claude", key: "path:/new", title: "", url: "https://claude.ai/new", state: "closed" } });
  });
  await check("남은 사용량", async () => {
    const x = { token: (await P("/api/ext", {}, newPc)).token }, t = Date.now() / 1000, get = async () => (await ok("/api/state", { dev: newPc })).usage, say = (b) => call("/api/usage", { dev: x, body: b });
    assert.deepEqual(await get(), {});
    assert.equal((await say({ provider: "claude", week: { left: 62.6, reset: t + 86400 }, short: { left: 0, reset: t + 3600 } })).s, 200);
    const u = (await get()).claude; assert.deepEqual([u.week.left, u.short.left, u.page], [62, 0, "https://claude.ai/settings/usage"]);
    await ok("/api/import", { dev: newPc, body: { project: "", items: [{ provider: "gemini", key: "usagegem1", title: "사용량 시험", url: "https://gemini.google.com/app/usagegem1" }] } });
    const g = await get(); assert.deepEqual([g.gemini.at, g.gemini.week, g.gemini.page], [0, null, "https://gemini.google.com/usage"], "쓰는 서비스인데 읽지 못했으면 알림"); assert(!g.chatgpt || g.chatgpt.week === null);
    for (const b of [{ provider: "local", week: { left: 1, reset: null } }, { provider: "claude" }, { provider: "claude", week: { left: 120, reset: t + 9 } }, { provider: "claude", week: { left: 9, reset: t - 9 } }, { provider: "claude", week: { left: "9", reset: t + 9 } }]) assert.equal((await say(b)).s, 400);
    assert.equal((await get()).claude.week.left, 62, "잘못된 값이 앞의 값을 지우지 않음");
    // 앞선 요청을 기다리는 동안 만료되지 않도록 전송 직전에 기준 시각을 잡는다.
    const reset = Date.now() / 1000 + 3;
    assert.equal((await say({ provider: "gemini", week: { left: 5, reset }, short: null })).s, 200);
    await sleep(3500);
    assert.equal((await get()).gemini.week, null, "그사이 초기화된 값은 보이지 않음");
    assert.equal((await call("/api/usage", { dev: {}, body: { provider: "claude", week: { left: 1, reset: null } } })).s, 401);
  });
  await check("로컬 LLM", async () => {
    const x = { token: (await P("/api/ext", {}, newPc)).token }, u = (k, h = "localhost:3000") => `http://${h}/c/${k}`, all = async (d = newPc) => (await ok("/api/state", { dev: d }));
    assert(!("local" in (await all()).labels), "쓰지 않는 사람에게는 보이지 않음");
    await ok("/api/titles", { dev: x, body: { provider: "local", items: [{ key: "l0", title: "지난 대화", url: u("l0") }] } });
    assert.equal((await ok("/api/candidates", { dev: newPc })).items.find((c) => c.key === "l0").url, u("l0"), "고를 때 주소까지");
    const { recovery } = await P("/api/recovery", {}, newPc), other = jar(await call("/api/login", { body: { code: recovery } })), y = { token: (await P("/api/ext", {}, other)).token };
    await ok("/api/import", { dev: other, body: { items: [{ provider: "local", key: "l0", title: "지난 대화", url: u("l0") }] } });
    const say = (d, key, state, url) => ok("/api/events", { dev: d, body: { provider: "local", key, title: key, url, state, icon: "http://localhost:3000/favicon.png" } });
    await say(x, "l1", "running", u("l1")); await say(x, "l2", "running", u("l2", "192.168.0.9:3000"));
    const one = async (d, k) => (await all(d)).sessions.find((s) => s.key === k), s = await all();
    assert.equal(s.labels.local, "로컬 LLM"); assert.equal(s.icons.local, "/local.svg");
    assert.deepEqual([(await one(newPc, "l1")).url, (await one(newPc, "l0")).url], [u("l1"), u("l0")], "그 PC에서는 열림");
    assert.deepEqual([(await one(other, "l1")).url, !!(await one(other, "l1")).at, (await one(other, "l2")).url], ["", true, u("l2", "192.168.0.9:3000")], "다른 기기에서는 상태만. 같은 망의 주소는 그대로");
    await say(x, "l1", "done", u("l1")); assert.equal((await one(other, "l1")).unread, 1);
    await say(y, "l1", "title", u("l1")); assert.equal((await one(other, "l1")).url, u("l1"), "지금 보고 있는 PC를 따라감");
  });
  await check("기기 넷이 뒤섞어 알려도 대화마다 한 줄, 끝난 것은 끝난 채", async () => {
    const { recovery } = await P("/api/recovery", {}, newPc), ds = [];
    for (let i = 0; i < 4; i++) ds.push({ token: (await P("/api/ext", {}, jar(await call("/api/login", { body: { code: recovery } })))).token });
    const keys = Array.from({ length: 40 }, (_, i) => "폭풍" + i), work = [], pickOne = (a) => a[Math.floor(Math.random() * a.length)];
    for (let i = 0; i < 1200; i++) {
      const key = pickOne(keys), d = pickOne(ds), running = Math.random() < .5;
      work.push(Math.random() < .5 ? call("/api/events", { dev: d, body: { provider: "claude", key, title: key, url: "https://claude.ai/chat/" + key, state: running ? "running" : "done", icon: "" } })
        : call("/api/titles", { dev: d, body: { provider: "claude", items: [{ key, title: key, running }] } }));
      if (work.length >= 40) for (const r of await Promise.all(work.splice(0))) assert.equal(r.s, 200);
    }
    for (const d of ds) for (const key of keys) assert.equal((await call("/api/events", { dev: d, body: { provider: "claude", key, title: key, state: "done", icon: "" } })).s, 200);
    const rows = (await ok("/api/state", { dev: newPc })).sessions.filter((s) => s.key.startsWith("폭풍"));
    assert.equal(rows.length, new Set(rows.map((s) => s.key)).size); assert(rows.length > 30); assert(rows.every((s) => s.state === "done" && s.finished_at >= s.started_at));
  });
  if (process.env.SOFT) console.log(fails.length + "개 실패\n" + fails.join("\n")); else assert.deepEqual(fails, []);

  // 13. 평소에는 지켜보기를 끈다. 어떤 확장에도 창을 만들라고 하지 않는다
  watch = false; await later("SELECT 1");
  for (const v of ["0.15.4", "0.15.8", "9.0.0"]) assert.equal((await ok("/api/keep", { dev: newPc, body: { v } })).keep, false);
  }
  console.log("서버 시험 통과");
} catch (e) { console.error(e, log.slice(-1500)); process.exitCode = 1; } finally { mail.close(); process.kill(-dev.pid); }
