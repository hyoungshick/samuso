// 프로젝트, 대화 목록, 연결된 기기를 맡는 하나뿐인 저장소. 대화 내용은 받지도 저장하지도 않는다.
import { DurableObject } from "cloudflare:workers";
import { ApiError, b64u, bytes, newVapid, now, one, push, sha, unb64u, zip } from "./util.mjs";
import { APP, FILES, VERSION } from "./ext.gen.js";
import { decide, STATES } from "./state.mjs";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS projects(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE NOT NULL, keywords TEXT DEFAULT '', created_at REAL, pos INTEGER, tags TEXT DEFAULT '[]');
CREATE TABLE IF NOT EXISTS sessions(id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT DEFAULT 'watch', provider TEXT NOT NULL, key TEXT NOT NULL, title TEXT DEFAULT '', url TEXT DEFAULT '',
  state TEXT DEFAULT 'running', project_id INTEGER, started_at REAL, updated_at REAL, finished_at REAL, unread INTEGER DEFAULT 0, archived INTEGER DEFAULT 0, error TEXT,
  sug_project_id INTEGER, sug_new_name TEXT, sug_dismissed INTEGER DEFAULT 0, listed INTEGER DEFAULT 0, named INTEGER DEFAULT 0, pos INTEGER, dev INTEGER, UNIQUE(provider, key));
CREATE TABLE IF NOT EXISTS log(id INTEGER PRIMARY KEY, at REAL, dev INTEGER, via TEXT, provider TEXT, key TEXT, said TEXT, was TEXT, now TEXT);
CREATE TABLE IF NOT EXISTS catalog(provider TEXT, key TEXT, title TEXT, PRIMARY KEY(provider, key)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS gone(provider TEXT, key TEXT, title TEXT, PRIMARY KEY(provider, key)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS icons(provider TEXT PRIMARY KEY, url TEXT);
CREATE TABLE IF NOT EXISTS devices(id INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT UNIQUE NOT NULL, name TEXT, parent INTEGER, created_at REAL, seen_at REAL, push TEXT);
CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT);`;
const LABELS = { claude: "Claude", chatgpt: "ChatGPT", gemini: "Gemini", local: "로컬 LLM" };
const ICONS = { claude: "https://claude.ai/favicon.ico", chatgpt: "https://cdn.oaistatic.com/assets/favicon-l4nq08hd.svg", gemini: "https://www.gstatic.com/lamda/images/gemini_sparkle_aurora_33f86dc0c0257da337c63.svg", local: "/local.svg" };
const RULES = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(FILES.find((f) => f.name === "rules.json").data), (c) => c.charCodeAt(0))));
const RUN = /^\u26A1\uFE0F?\s*/; // Claude 가 예약 작업의 대화 이름 앞에 붙이는 번개 표시
const KEEP_LIFE = 480; // 지켜보기를 맡은 확장이 이만큼(초) 소식이 없으면 다른 확장이 맡는다
const OLDEST = "0.15.7"; // 이보다 예전 확장에는 고친 문제가 남아 있으므로 화면 위에 알린다. 눈에 띄는 버그를 고쳤을 때 올린다
const CONV = { claude: "https://claude.ai/chat/", chatgpt: "https://chatgpt.com/c/", gemini: "https://gemini.google.com/app/" };
const GENERIC = new Set(["", "claude", "chatgpt", "gemini", "google gemini", "new chat", "새 채팅", "새 대화", "open webui", "새로운 채팅", "untitled", "제목 없음", "콘텐츠로 바로 가기", "skip to content", "skip to main content"]);
const STOP = new Set("the a an of for and to in on with from new chat about 대화 관련 대한 그리고 정리 요청".split(" "));
const PARTICLES = ["으로", "에서", "에게", "부터", "까지", "은", "는", "이", "가", "을", "를", "의", "에", "로", "와", "과", "도", "만"];
const USAGE_PAGES = Object.fromEntries(Object.entries(RULES.sites).filter(([, r]) => r.usage).map(([host, r]) => [r.provider, "https://" + host + r.usage.page]));
const USAGE_LIFE = 86400; // 이보다 오래된 남은 사용량은 믿지 않는다
const MIN_SECONDS = 15, ACTIVE_DAYS = 7, CODE_LIFE = 600, CODE_TRIES = 8, CODE_BURNS = 3, SMALL = 4096, COOKIE = "__Host-samuso";
const PUSH_HOSTS = /(^|\.)(fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com|push\.apple\.com)$/;
// 그 PC에서만 열리는 주소. 로컬 LLM 의 대화는 다른 기기에서도 상태는 보이지만 열 수는 없다
const inPc = (url) => { try { return /^(localhost|.+\.localhost|127(\.\d+){3}|0\.0\.0\.0)$/.test(new URL(url).hostname); } catch { return false; } };
const safeUrl = (u) => (/^https?:\/\//.test(u = String(u ?? "").slice(0, 2000)) ? u : "");

function tokens(text) { // 제목에서 비교용 단어를 뽑는다. 한글 단어는 흔한 조사를 떼어 낸다
  const out = new Set();
  for (let t of String(text ?? "").toLowerCase().match(/[0-9a-z]+|[가-힣]+/g) || []) {
    if (/^[가-힣]/.test(t)) { const p = PARTICLES.find((p) => t.endsWith(p) && t.length - p.length >= 2); if (p) t = t.slice(0, -p.length); }
    if (t.length >= 2 && !STOP.has(t)) out.add(t);
  }
  return out;
}
// 연결된 기기만 쓸 수 있는 것. 여기에 없는 방법과 주소는 모두 404 다
const ROUTES = [
  ["GET", "/api/stream", (o, c) => o.stream(c.me, c.req)],
  ["GET", "/api/state", (o, c) => o.state(c.me)],
  ["GET", "/api/log", (o) => ({ log: o.q("SELECT l.*, (SELECT name FROM devices WHERE id=COALESCE(d.parent,d.id)) AS name FROM log l LEFT JOIN devices d ON d.id=l.dev ORDER BY l.id DESC LIMIT 500"), keeper: o.kv("keeper") })],
  ["GET", "/api/candidates", (o) => o.candidates()],
  ["POST", "/api/events", (o, c) => { o.ver(c.me, c.body); return o.ingest(c.body, c.me); }],
  ["POST", "/api/titles", (o, c) => { o.ver(c.me, c.body); return o.titles(c.body, c.me); }],
  ["POST", "/api/usage", (o, c) => { o.ver(c.me, c.body); return o.usage(c.body); }],
  ["POST", "/api/keep", (o, c) => o.keep(c.me, c.body)],
  ["POST", "/api/auto", (o, c) => o.auto(c.body)],
  ["POST", "/api/order", (o, c) => o.whole(() => o.order(c.body))],
  ["POST", "/api/launch", (o, c) => { o.put("launch:" + one(c.body.provider, 40) + ":" + c.me.id, { id: Number(c.body.project_id) || null, at: now(), dev: c.me.id }); return { ok: true }; }],
  ["POST", "/api/import", (o, c) => o.whole(() => o.import(c.body, c.me))],
  ["POST", "/api/projects", (o, c) => o.createProject(c.body.name, c.body.tags)],
  ["POST", /^\/api\/projects\/(\d+)$/, (o, c) => o.editProject(c.id, c.body)],
  ["DELETE", /^\/api\/projects\/(\d+)$/, (o, c) => o.removeProject(c.id)],
  ["POST", /^\/api\/sessions\/(\d+)$/, (o, c) => o.editSession(c.id, c.body)],
  ["DELETE", /^\/api\/sessions\/(\d+)$/, (o, c) => o.removeSession(c.id)],
  ["POST", /^\/api\/sessions\/(\d+)\/accept$/, (o, c) => o.acceptSuggestion(c.id)],
  ["POST", /^\/api\/sessions\/(\d+)\/dismiss$/, (o, c) => o.dismissSuggestion(c.id)],
  ["GET", "/api/devices", (o, c) => o.devices(c.me)],
  ["POST", /^\/api\/devices\/(\d+)$/, (o, c) => o.renameDevice(c.id, c.body)],
  ["DELETE", /^\/api\/devices\/(\d+)$/, (o, c) => o.removeDevice(c.id)],
  ["POST", "/api/code", (o) => o.pairCode()],
  ["POST", "/api/recovery", async (o) => ({ recovery: await o.newRecovery() })],
  ["POST", "/api/ext", (o, c) => o.newExtension(c.me)],
  ["POST", "/api/push", (o, c) => o.subscribe(c.me, c.body.sub)],
  ["POST", "/api/test-push", (o, c) => o.testPush(c.me)],
];
const pcOf = (me) => me.parent || me.id; // 확장은 그 PC에 딸린 것이다. 확장을 다시 설치해 열쇠가 바뀌어도 같은 PC로 본다
const both = (a, b) => [...a].filter((x) => b.has(x));

export class Office extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(SCHEMA);
    // url, dev: 로컬 LLM 처럼 번호만으로 주소를 알 수 없는 대화의 주소와 그것을 본 PC
    // at: 이 대화를 처음 본 때, busy: 일을 시작한 때. 넣지 않은 대화는 이름과 이 두 가지만 알고 화면에 보여 주지 않는다
    this.columns("catalog", { at: "REAL", busy: "REAL", url: "TEXT", dev: "INTEGER" });
    this.columns("log", { why: "TEXT" });
    this.columns("sessions", { touched: "REAL" }); // 사용자가 이 대화를 마지막으로 만진 때. 오래된 대화를 끝낸 대화로 보낼 때만 쓰고, 순서에는 쓰지 않는다
    this.sql.exec("UPDATE sessions SET dev=(SELECT parent FROM devices d WHERE d.id=sessions.dev) WHERE dev IN (SELECT id FROM devices WHERE parent IS NOT NULL)"); // 예전에는 확장의 번호를 적었다
    if (this.kv("optin")) { this.put("manual", ["chatgpt"]); this.put("optin", null); } // 이 구분이 설정으로 바뀌기 전에 쓰던 사무소는 그대로 이어 준다
    this.sql.exec("DELETE FROM sessions WHERE key LIKE 'path:%' AND key NOT LIKE '%@%'"); // 예전 방식의 임시 줄. 번호가 없어 다시 열 수 없는 기록이다
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong")); // 화면이 켜져 있어도 서버는 잠들 수 있다
  }
  columns(table, want) { // 나중에 생긴 칸을 예전 사무소에도 더한다
    const have = this.q(`PRAGMA table_info(${table})`).map((c) => c.name);
    for (const [c, type] of Object.entries(want)) if (!have.includes(c)) this.sql.exec(`ALTER TABLE ${table} ADD COLUMN ${c} ${type}`);
  }
  /** 여러 줄을 고치는 일은 모두 되거나 모두 안 되게 한다. 도중에 오류가 나도 반쯤 바뀐 목록이 남지 않는다 */
  whole(work) { return this.ctx.storage.transactionSync(work); }
  q(sql, ...a) { return this.sql.exec(sql, ...a).toArray(); }
  row(sql, ...a) { return this.q(sql, ...a)[0] || null; }
  set(table, id, f) { const k = Object.keys(f); if (k.length) this.sql.exec(`UPDATE ${table} SET ${k.map((x) => x + "=?").join(",")} WHERE id=?`, ...Object.values(f), id); }
  kv(k) { const r = this.row("SELECT v FROM kv WHERE k=?", k); return r && JSON.parse(r.v); }
  put(k, v) { v == null ? this.sql.exec("DELETE FROM kv WHERE k=?", k) : this.sql.exec("INSERT INTO kv(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", k, JSON.stringify(v)); }
  session(id) { const r = this.row("SELECT * FROM sessions WHERE id=?", id); if (!r) throw new ApiError("대화를 찾을 수 없습니다", 404); return r; }
  find(p, k) { return this.row("SELECT * FROM sessions WHERE provider=? AND key=?", p, k); }
  changed() { for (const ws of this.ctx.getWebSockets()) try { ws.send("changed"); } catch { /* 끊긴 화면 */ } }

  // ---- 요청 받기 ---------------------------------------------------------
  async fetch(req) {
    try {
      const out = await this.route(req, new URL(req.url));
      return out instanceof Response ? out : this.json(out);
    } catch (e) {
      if (e instanceof ApiError) return this.json({ error: e.message }, e.status);
      console.error(e);
      return this.json({ error: "서버 오류가 났습니다" }, 500);
    }
  }
  json(o, status = 200, headers = {}) { return new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers } }); }
  /** 다 받기 전에 크기를 센다. 연결되지 않은 사람도 부를 수 있는 곳(max)은 훨씬 작게 받아, 큰 요청으로 사무소를 멈추게 할 수 없다 */
  async body(req, max = 2_000_000) {
    const text = new TextDecoder(), parts = [];
    let size = 0;
    for (const r = req.body?.getReader(); r;) {
      const { done, value } = await r.read();
      if (done) break;
      if ((size += value.length) > max) { r.cancel().catch(() => {}); throw new ApiError("요청이 너무 큽니다", 413); }
      parts.push(text.decode(value, { stream: true }));
    }
    const t = parts.join("") + text.decode();
    let o; try { o = JSON.parse(t || "{}"); } catch { throw new ApiError("JSON 형식이 아닙니다"); }
    if (!o || typeof o !== "object" || Array.isArray(o)) throw new ApiError("JSON 객체가 필요합니다");
    return o;
  }
  sameSite(req, url) { return req.headers.get("Origin") === url.origin; }

  async device(req, url) {
    const auth = req.headers.get("Authorization") || "", bearer = auth.startsWith("Bearer ");
    const token = bearer ? auth.slice(7) : (req.headers.get("Cookie") || "").match(/(?:^|;\s*)__Host-samuso=([\w-]+)/)?.[1];
    // 쿠키로 온 변경 요청과 화면 연결은 이 화면이 보낸 것만 받는다. 다른 사이트가 대신 보낼 수 없다.
    if (!token || (!bearer && (req.method !== "GET" || req.headers.get("Upgrade")) && !this.sameSite(req, url))) return null;
    const d = this.row("SELECT * FROM devices WHERE hash=?", await sha(token));
    if (d && now() - d.seen_at > 600) this.set("devices", d.id, { seen_at: now() });
    return d;
  }
  async addDevice(name, parent = null) {
    const token = b64u(bytes(32)), t = now();
    const id = this.row("INSERT INTO devices(hash,name,parent,created_at,seen_at) VALUES(?,?,?,?,?) RETURNING id", await sha(token), name, parent, t, t).id;
    return { id, token };
  }
  kind(req) {
    const a = req.headers.get("User-Agent") || "";
    return /SamusoApp/.test(a) ? "휴대폰 앱" : /Android|iPhone/.test(a) ? "휴대폰 브라우저" : /Windows/.test(a) ? "Windows PC" : /Macintosh/.test(a) ? "Mac" : /Linux/.test(a) ? "Linux PC" : "다른 기기";
  }
  async welcome(req, extra = {}) {
    const kind = this.kind(req), taken = new Set(this.q("SELECT name FROM devices").map((d) => d.name));
    let name = kind;
    for (let i = 2; taken.has(name); i++) name = kind + " " + i; // 같은 종류의 기기도 구별되게
    const { token } = await this.addDevice(name);
    this.changed();
    return this.json({ ok: true, ...extra }, 200, { "Set-Cookie": `${COOKIE}=${token}; Path=/; Max-Age=34560000; HttpOnly; Secure; SameSite=Strict` });
  }
  async newRecovery(first = () => {}) {
    const abc = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ", code = [...bytes(24)].map((b) => abc[b & 31]).join("");
    const hash = await sha(code);
    first();
    this.put("recovery", hash);
    return code.match(/.{6}/g).join("-");
  }

  async login(req, url) {
    if (!this.sameSite(req, url)) throw new ApiError("허용되지 않은 요청입니다", 403);
    const given = String((await this.body(req, SMALL)).code || "").toUpperCase().replace(/[^0-9A-Z]/g, "").slice(0, 40), pair = this.kv("pair");
    if (given.length > 6) {
      if ((await sha(given)) === this.kv("recovery")) return this.welcome(req);
    } else if (pair && pair.until > now()) {
      if (given === pair.code) { this.put("pair", null); return this.welcome(req); } // 한 번 쓴 번호는 다시 쓸 수 없다
      const burnt = pair.wrong + 1 >= CODE_TRIES;
      this.put("pair", burnt ? null : { ...pair, wrong: pair.wrong + 1 }); // 여러 번 틀리면 번호를 버린다
      if (burnt) { const b = this.kv("burnt"); this.put("burnt", b && now() - b.at < CODE_LIFE ? { ...b, n: b.n + 1 } : { at: now(), n: 1 }); }
    }
    throw new ApiError("번호가 맞지 않거나 시간이 지났습니다. 연결된 기기에서 번호를 다시 확인해 주세요.", 403);
  }

  extensionZip() {
    const files = FILES.map((f) => ({ name: "samuso-extension/" + f.name, data: Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0)) }));
    return new Response(zip(files), { headers: { "Content-Type": "application/zip", "Content-Disposition": 'attachment; filename="samuso-extension.zip"', "Cache-Control": "no-store" } });
  }

  async route(req, url) {
    const path = url.pathname, m = req.method, is = (method, p) => m === method && path === p;
    // 연결 전에도 쓸 수 있는 것
    if (is("GET", "/extension.zip")) return this.extensionZip();
    if (is("GET", "/rules.json")) return this.json(RULES);
    if (is("GET", "/api/hello")) return { claimed: !!this.kv("recovery"), linked: !!(await this.device(req, url)) };
    if (is("POST", "/api/claim")) { // 처음 연 사람이 주인이 된다
      // 답이 도중에 끊기면 복구 번호도 쿠키도 받지 못한다. 사무소를 쓰기 시작할 때까지는 처음 누른 그 브라우저(attempt)만 다시 할 수 있다
      if (!this.sameSite(req, url)) throw new ApiError("허용되지 않은 요청입니다", 403);
      const given = String((await this.body(req, SMALL)).attempt || ""), mark = given.length >= 20 ? await sha(given) : "";
      const recovery = await this.newRecovery(() => {
        if (this.kv("recovery") && !(mark && this.kv("fresh") === mark)) throw new ApiError("이미 주인이 있는 사무소입니다", 403);
        this.sql.exec("DELETE FROM devices"); this.put("fresh", mark || null);
      });
      return this.welcome(req, { recovery });
    }
    if (is("POST", "/api/login")) return this.login(req, url);

    const me = await this.device(req, url);
    if (!me) throw new ApiError("연결되지 않은 기기입니다", 401);
    if (this.kv("fresh")) this.put("fresh", null);
    for (const [method, at, run] of ROUTES) {
      const x = method === m && (typeof at === "string" ? at === path && [path] : path.match(at));
      if (x) return run(this, { me, req, id: Number(x[1]) || 0, body: m === "GET" ? {} : await this.body(req) });
    }
    throw new ApiError("없는 경로입니다", 404);
  }
  webSocketMessage() { /* 화면은 듣기만 한다 */ }
  webSocketClose(ws) { try { ws.close(); } catch { /* 이미 닫힘 */ } }

  // ---- 기기 --------------------------------------------------------------
  stream(me, req) {
    if (req.headers.get("Upgrade") !== "websocket") throw new ApiError("화면 연결이 필요합니다", 426);
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, [String(me.id)]);
    return new Response(null, { status: 101, webSocket: client });
  }
  pairCode() {
    const c = this.kv("pair");
    if (c && c.until - now() > 60) return { code: c.code };
    // "기기 추가"를 펼쳐 둔 화면은 버려진 번호를 곧바로 새로 받는다. 그 사이를 노려 끝없이 맞혀 볼 수 없게 한다
    const b = this.kv("burnt");
    if (b && b.n >= CODE_BURNS && now() - b.at < CODE_LIFE) throw new ApiError("누군가 번호를 여러 번 틀려 잠시 막았습니다. 10분 뒤에 다시 해 주세요.", 429);
    const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1e6).padStart(6, "0");
    this.put("pair", { code, until: now() + CODE_LIFE, wrong: 0 });
    return { code };
  }
  renameDevice(id, b) {
    const name = one(b.name, 30);
    if (!name || !this.row("SELECT 1 FROM devices WHERE id=? AND parent IS NULL", id)) throw new ApiError("기기 이름을 적어 주세요");
    this.set("devices", id, { name });
    this.changed();
    return { ok: true };
  }
  /** 기기를 없앨 때는 그 기기가 맡고 있던 것(지켜보기, 일하는 중인 대화)도 함께 놓아야 다른 기기가 이어받는다 */
  release(ids) {
    const k = this.kv("keeper");
    if (k && ids.includes(k.id)) this.put("keeper", null);
    for (const id of ids) {
      this.sql.exec("UPDATE sessions SET dev=NULL WHERE dev=?", id);
      this.sql.exec("DELETE FROM devices WHERE id=?", id);
    }
  }
  removeDevice(id) {
    this.whole(() => this.release(this.q("SELECT id FROM devices WHERE id=? OR parent=?", id, id).map((d) => d.id)));
    for (const ws of this.ctx.getWebSockets(String(id))) ws.close(4001, "removed");
    this.changed();
    return { ok: true };
  }
  async newExtension(me) { // 이 브라우저의 확장에 줄 열쇠. 다시 받으면 예전 것은 버린다
    const { id, token } = await this.addDevice(me.name + " 확장", me.id);
    this.whole(() => this.release(this.q("SELECT id FROM devices WHERE parent=? AND id<>? AND created_at<?", me.id, id, now() - 60).map((d) => d.id))); // 화면 두 개가 함께 받으면 확장이 어느 쪽을 쓸지 모르므로 방금 준 것은 남긴다
    return { token };
  }
  keep(me, b) { // 다른 기기에서 시킨 일은 확장 한 대만 지켜본다. 맡은 확장이 쉬면 다음에 묻는 확장이 이어받는다
    this.ver(me, b);
    // 지금은 꺼 둔다. 지켜보기에 쓰는 창이 최소화되지 않고 사용자 앞에 뜨는 일이 있었다. keep: false 를 받은 확장은 어느 판이든 그 창을 닫고 다시 만들지 않는다
    if (!this.env.WATCH) { if (this.kv("keeper")) this.put("keeper", null); return { keep: false, ask: this.manual(), sessions: [] }; }
    const k = this.kv("keeper"), v = one(b.v, 12), num = (x) => String(x || "0").split(".").reduce((n, y) => n * 1000 + (Number(y) || 0), 0);
    const mine = !k || k.id === me.id || now() - k.at > KEEP_LIFE || num(v) > num(k.v); // 예전 확장이 맡고 있으면 고친 문제가 그대로이므로 더 새 확장이 넘겨받는다
    const saw = Object.fromEntries(Object.keys(LABELS).filter((p) => b.saw?.[p]).map((p) => [p, one(b.saw[p], 300)])); // 지난 차례에 확인하지 못한 것과 까닭
    if (mine) this.put("keeper", { id: me.id, at: now(), v, saw, turn: (k?.turn || 0) + 1 });
    let sessions = mine ? this.q("SELECT provider,key,title,url,state='running' AS running FROM sessions WHERE archived=0 ORDER BY updated_at DESC LIMIT 200") : [], ask = this.manual();
    // 0.15.7 이전 확장은 2분마다 대화를 하나하나 열어 서비스가 계정을 막을 수 있다. 다섯 번에 한 번만 모두 보게 하고 나머지는 일하는 중인 것만 준다
    if (mine && num(v) < num("0.15.7") && (k?.turn || 0) % 5) { sessions = sessions.filter((s) => s.provider === "claude" || s.running); ask = Object.keys(LABELS).filter((p) => p !== "claude" || ask.includes(p)); }
    return { keep: mine, ask, sessions };
  }

  // ---- 대화와 프로젝트 고치기 -----------------------------------------------
  // 서비스마다 가장 최근에 읽은 남은 사용량 하나만 둔다. week: 주간 한도, short: 몇 시간마다 다시 차는 한도
  usage(b) {
    const t = now(), clean = (l) => { const left = l?.left, reset = l?.reset ?? null; return typeof left === "number" && left >= 0 && left <= 100 && (reset === null || (typeof reset === "number" && reset > t && reset < t + 8 * 86400)) ? { left: Math.floor(left), reset } : null; };
    const week = clean(b.week);
    if (!USAGE_PAGES[b.provider] || !week) throw new ApiError("사용량이 올바르지 않습니다");
    this.put("usage:" + b.provider, { week, short: clean(b.short), at: t });
    this.changed();
    return { ok: true };
  }
  // 오래되었거나 그사이 초기화된 값은 틀린 숫자이므로 빼고, 다시 확인할 주소만 준다
  usages() {
    const t = now(), out = {}, had = Object.keys(USAGE_PAGES).map((p) => this.kv("usage:" + p));
    if (!had.some(Boolean)) return out;
    for (const [p, page] of Object.entries(USAGE_PAGES)) {
      const u = this.kv("usage:" + p);
      // 쓰는 서비스인데 아직 읽지 못했으면(Gemini 는 사용량 화면을 열어야 읽는다) 말없이 빼지 않고 확인하라고 보인다
      if (!u) { if (this.row("SELECT 1 FROM sessions WHERE provider=? AND archived=0", p)) out[p] = { page, at: 0, week: null, short: null }; continue; }
      const live = (l) => (l && (l.reset === null || l.reset > t) ? l : null), fresh = t - u.at < USAGE_LIFE;
      out[p] = { page, at: u.at, week: fresh ? live(u.week) : null, short: fresh ? live(u.short) : null };
    }
    return out;
  }
  auto(b) { // 새 대화가 저절로 들어오게 할지, 서비스마다
    if (!LABELS[b.provider]) throw new ApiError("모르는 서비스입니다");
    this.put("manual", [...this.manual().filter((p) => p !== b.provider), ...(b.on ? [] : [b.provider])]);
    this.changed();
    return { ok: true };
  }
  editProject(id, b) {
    const f = {};
    this.needProject(id);
    if ("name" in b) {
      f.name = one(b.name, 60);
      if (!f.name) throw new ApiError("프로젝트 이름이 필요합니다");
      if (this.row("SELECT id FROM projects WHERE name=? AND id<>?", f.name, id)) throw new ApiError("같은 이름의 프로젝트가 있습니다", 409);
    }
    if ("tags" in b) { // was: 고치기 전에 화면에 보이던 태그. 그사이 다른 기기에서 더하거나 뺀 것은 지킨다
      const want = JSON.parse(this.cleanTags(b.tags)), old = JSON.parse(this.row("SELECT tags FROM projects WHERE id=?", id).tags || "[]");
      f.tags = this.cleanTags(Array.isArray(b.was) ? [...old.filter((t) => want.includes(t) || !b.was.includes(t)), ...want.filter((t) => !old.includes(t) && !b.was.includes(t))] : want);
    }
    if ("keywords" in b) f.keywords = String(b.keywords ?? "").slice(0, 300);
    this.set("projects", id, f);
    this.changed();
    return { ok: true };
  }
  removeProject(id) {
    this.whole(() => {
      this.sql.exec("UPDATE sessions SET project_id=NULL, pos=NULL WHERE project_id=?", id);
      this.sql.exec("UPDATE sessions SET sug_project_id=NULL WHERE sug_project_id=?", id);
      this.sql.exec("DELETE FROM projects WHERE id=?", id);
    });
    this.changed();
    return { ok: true };
  }
  editSession(id, b) {
    const s = this.session(id), f = {};
    if ("unread" in b && !b.unread && s.state === "closed") f.state = "done"; // 직접 열어 확인했다
    if ("project_id" in b) {
      const pid = b.project_id == null ? null : Number(b.project_id);
      this.needProject(pid);
      Object.assign(f, this.place(s, pid));
    }
    for (const k of ["unread", "archived"]) if (k in b) f[k] = b[k] ? 1 : 0;
    if (f.archived) f.unread = 0;
    f.touched = now(); // 방금 꺼내거나 읽거나 옮긴 오래된 대화가 곧바로 끝낸 대화로 가지 않게
    this.set("sessions", id, f);
    this.changed();
    return { ok: true };
  }
  /** 대화를 프로젝트에 놓을 때 바뀌는 칸. 다른 프로젝트로 옮기면 그곳의 맨 위에 놓는다 */
  place(s, pid) { return { project_id: pid, sug_project_id: null, sug_new_name: null, ...(pid !== s.project_id ? { pos: null } : {}) }; }
  removeSession(id) {
    const s = this.session(id);
    this.whole(() => {
      if (!s.key.startsWith("path:")) {
        this.sql.exec("INSERT INTO gone VALUES(?,?,?) ON CONFLICT(provider,key) DO UPDATE SET title=excluded.title", s.provider, s.key, s.title);
        if (s.state !== "deleted" && s.title) this.sql.exec("INSERT INTO catalog(provider,key,title,at,url,dev) VALUES(?,?,?,?,?,?) ON CONFLICT(provider,key) DO NOTHING", s.provider, s.key, s.title, now(), CONV[s.provider] ? null : s.url, s.dev); // 다시 넣을 수 있게
      }
      this.sql.exec("DELETE FROM sessions WHERE id=?", id);
    });
    this.changed();
    return { ok: true };
  }
  acceptSuggestion(id) {
    const s = this.session(id), pid = s.sug_project_id || (s.sug_new_name && this.createProject(s.sug_new_name).id);
    if (!pid) throw new ApiError("받아들일 제안이 없습니다");
    this.set("sessions", id, { ...this.place(s, pid), touched: now() });
    this.changed();
    return { ok: true };
  }
  dismissSuggestion(id) {
    this.session(id);
    this.set("sessions", id, { sug_project_id: null, sug_new_name: null, sug_dismissed: 1, touched: now() });
    this.changed();
    return { ok: true };
  }
  candidates() {
    return { items: this.q("SELECT c.provider, c.key, c.title, c.url FROM catalog c WHERE NOT EXISTS(SELECT 1 FROM sessions s WHERE s.provider=c.provider AND s.key=c.key AND s.archived=0) ORDER BY c.at DESC LIMIT 3000").map((c) => ({ ...c, url: c.url || (CONV[c.provider] ? CONV[c.provider] + c.key : "") })) };
  }

  // ---- 조회 --------------------------------------------------------------
  state(me) {
    const old = now() - ACTIVE_DAYS * 86400, idle = "archived=0 AND unread=0 AND state<>'running' AND MAX(updated_at, COALESCE(touched, 0))<?";
    if (this.row(`SELECT 1 FROM sessions WHERE ${idle} LIMIT 1`, old)) this.sql.exec(`UPDATE sessions SET archived=1 WHERE ${idle}`, old);
    const icons = { ...ICONS };
    for (const r of this.q("SELECT * FROM icons")) icons[r.provider] = r.url;
    const pc = pcOf(me), names = new Map(this.q("SELECT id,name FROM devices WHERE parent IS NULL").map((d) => [d.id, d.name]));
    // at: 이 기기에서 열 수 없는 대화가 있는 PC 의 이름
    const sessions = this.q("SELECT * FROM sessions ORDER BY updated_at DESC LIMIT 1000").map((s) => (s.dev !== pc && inPc(s.url) ? { ...s, url: "", at: names.get(s.dev) || "다른 PC" } : s));
    const { local, ...labels } = LABELS, used = this.row("SELECT 1 FROM sessions WHERE provider='local'") || this.row("SELECT 1 FROM catalog WHERE provider='local'"); // 로컬 LLM 은 쓰는 사람에게만 보인다
    return { projects: this.projects(), sessions, labels: used ? LABELS : labels, icons, app: APP, ext: { latest: VERSION, oldest: OLDEST }, manual: this.manual(), usage: this.usages(),
      push: !!me.push, paired: !!this.row("SELECT 1 FROM devices WHERE parent=?", me.id), watchers: this.row("SELECT COUNT(*) AS n FROM devices WHERE parent IS NOT NULL").n, devices: this.row("SELECT COUNT(*) AS n FROM devices WHERE parent IS NULL").n };
  }
  projects() { return this.q("SELECT * FROM projects ORDER BY name COLLATE NOCASE").map((p) => ({ ...p, tags: JSON.parse(p.tags || "[]") })); }
  devices(me) {
    // 확장은 따로 된 기기가 아니라 그 PC에 딸린 것이다. 기기 한 대를 한 줄로 묶는다
    const all = this.q("SELECT id,name,parent,seen_at,push IS NOT NULL AS push FROM devices");
    const list = all.filter((d) => !d.parent).map(({ parent, ...d }) => {
      const num = (x) => ((x.name.match(/[\d.]+$/) || ["0"])[0]).split(".").reduce((n, y) => n * 1000 + Number(y), 0), [ext] = all.filter((x) => x.parent === d.id).sort((a, b) => num(b) - num(a) || b.seen_at - a.seen_at);
      return { ...d, ext: ext ? (ext.name.match(/[\d.]+$/) || [""])[0] : null, seen_at: Math.max(d.seen_at, ext ? ext.seen_at : 0) };
    });
    return { me: me.parent || me.id, vapid: this.kv("vapid")?.pub || null, push: !!me.push, list: list.sort((a, b) => b.seen_at - a.seen_at) };
  }
  ver(me, b) { // 확장의 버전이 바뀌면 이름 옆에 적어 둔다
    const name = one(me.name.replace(/ [\d.]+$/, ""), 60) + " " + one(b.v, 12);
    if (b.v && name !== me.name) this.set("devices", me.id, { name });
  }

  // ---- 알림 --------------------------------------------------------------
  async subscribe(me, sub) {
    let vapid = this.kv("vapid");
    if (!vapid) { const made = await newVapid(); vapid = this.kv("vapid"); if (!vapid) this.put("vapid", (vapid = made)); } // 만드는 사이 다른 기기가 먼저 만들었으면 그것을 쓴다
    if (sub) {
      let u; try { u = new URL(sub.endpoint); } catch { throw new ApiError("알림 주소가 올바르지 않습니다"); }
      if (!(u.protocol === "https:" && PUSH_HOSTS.test(u.hostname)) && !(this.env.DEV && u.hostname === "127.0.0.1")) throw new ApiError("알림 주소가 올바르지 않습니다");
      let ok = false; try { ok = unb64u(sub.p256dh).length === 65 && unb64u(sub.auth).length === 16; } catch { /* 아래에서 거절 */ }
      if (!ok) throw new ApiError("알림 열쇠가 올바르지 않습니다");
      this.set("devices", me.id, { push: JSON.stringify({ endpoint: u.href, p256dh: sub.p256dh, auth: sub.auth }) });
    } else if (sub === null) this.set("devices", me.id, { push: null });
    return { vapid: vapid.pub, on: sub ? true : sub === null ? false : !!me.push };
  }
  async send(devices, payload) {
    const vapid = this.kv("vapid");
    return Promise.all(devices.map(async (d) => {
      try {
        const status = await push(vapid, JSON.parse(d.push), payload.dev !== pcOf(d) && inPc(payload.url) ? { ...payload, url: "" } : payload, "https://github.com/hyoungshick/samuso");
        if ([404, 410].includes(status)) this.set("devices", d.id, { push: null });
        return status;
      } catch (e) { console.log("push " + e.message); return 0; }
    }));
  }
  async testPush(me) {
    if (!me.push) throw new ApiError("이 기기에서 알림이 꺼져 있습니다");
    const [status] = await this.send([me], { title: "AI 사무소", body: "알림이 켜졌습니다. 대화가 끝나면 이렇게 알려 드립니다", url: "" });
    if (status < 200 || status > 299) throw new ApiError("알림 서버가 받지 않았습니다 (" + status + "). 알림을 껐다가 다시 켜 주세요.", 502);
    return { ok: true, status };
  }
  notice(s) {
    const p = s.project_id && this.row("SELECT name FROM projects WHERE id=?", s.project_id);
    return { title: (LABELS[s.provider] || s.provider) + " 완료", message: (p ? `[${p.name}] ` : "") + (s.title || "대화가 끝났습니다") };
  }

  // ---- 확장이 알려 준 상태 -----------------------------------------------
  // 누가 무엇을 알려 상태가 어떻게 됐는지 최근 것만 적어 둔다. 끝남이 늦거나 틀렸을 때 까닭을 찾는 데 쓴다. 이름과 내용은 적지 않는다.
  // 주소 뒤의 물음표 아래는 받지 않는다. 새 작업의 지시(?q=)가 들어 있을 수 있다
  ingest(ev, me, via) {
    const provider = one(ev.provider, 40), key = this.keyOf(ev.key, me), was = (this.find(provider, key) || (ev.prev_key && this.find(provider, this.keyOf(ev.prev_key, me))) || {}).state || null;
    const { why, ...res } = this.whole(() => this.take(ev, me, via, provider, key));
    if (ev.state !== "title" && (was || res.session_id)) {
      try { // 기록은 까닭을 찾는 데만 쓰므로, 남기지 못해도 이미 받은 보고를 실패로 만들지 않는다
      const { id } = this.row("INSERT INTO log(at,dev,via,provider,key,said,was,now,why) VALUES(?,?,?,?,?,?,?,?,?) RETURNING id", now(), me.id, via || ("icon" in ev ? "탭" : "지켜보기") + (ev.watching ? " 보는 중" : ""), provider, key, ev.state, was, this.find(provider, key)?.state || null, why || null);
      this.sql.exec("DELETE FROM log WHERE id<?", id - 500);
      } catch (e) { console.error("기록", e); }
    }
    return res;
  }
  // 같은 대화는 서비스의 대화 번호로 한 줄만 둔다. 아직 번호가 없는 새 대화(path:)는 기기마다 따로 둔 임시 줄이고, 번호가 나오면 그 줄로 합친다.
  keyOf(k, me) { k = String(k ?? "").trim().slice(0, 280); return k.startsWith("path:") ? k + "@" + me.id : k; }
  take(ev, me, via, provider, key) {
    const state = ev.state, t = now();
    if (!provider || !key || !STATES.includes(state)) throw new ApiError("provider, key, state 가 필요합니다");
    const title = one(ev.title, 200), url = safeUrl(ev.url).replace(/[?#].*$/, ""), icon = String(ev.icon || "");
    if (provider !== "local" && /^https:\/\/[^\s"'<>\\]{1,500}$/.test(icon) && this.row("SELECT url FROM icons WHERE provider=?", provider)?.url !== icon)
      this.sql.exec("INSERT INTO icons VALUES(?,?) ON CONFLICT(provider) DO UPDATE SET url=excluded.url", provider, icon);
    let s = this.find(provider, key), created = false;
    const old = ev.prev_key && this.find(provider, this.keyOf(ev.prev_key, me));
    if (old && !s) { this.set("sessions", old.id, { key }); s = this.session(old.id); } // 새 대화의 번호가 나왔다
    else if (old && old.id !== s.id && old.key.startsWith("path:")) { // 다른 기기가 번호로 먼저 알렸다. 임시 줄은 합치고 지운다
      if (old.project_id && !s.project_id) this.set("sessions", s.id, { project_id: old.project_id, sug_project_id: null, sug_new_name: null });
      this.sql.exec("DELETE FROM sessions WHERE id=?", old.id);
      s = this.session(s.id); this.changed();
    }
    if (s && state === "closed" && key.startsWith("path:")) { // 번호가 나오기 전에 닫힌 대화는 다시 열 수 없으므로 남기지 않는다
      this.sql.exec("DELETE FROM sessions WHERE id=?", s.id); this.changed();
      return { ok: true, session_id: null, notify: false };
    }
    if (!s) {
      if (state === "deleted") this.sql.exec("DELETE FROM catalog WHERE provider=? AND key=?", provider, key);
      if (state !== "title") this.sql.exec("UPDATE catalog SET busy=NULL WHERE provider=? AND key=? AND ?<>'running'", provider, key, state);
      if (state !== "running") return { ok: true, session_id: null, notify: false };
      const go = this.launched(provider, key, me);
      if (!key.startsWith("path:")) this.busy(provider, key, title, t);
      if (this.isGone(provider, key, title) || (!go && this.manual().includes(provider) && !this.nextRun(provider, title))) return { ok: true, session_id: null, notify: false };
      const pid = go?.id && this.row("SELECT id FROM projects WHERE id=?", go.id) ? go.id : null;
      if (go) this.put(go.k, null);
      s = this.session(this.row("INSERT INTO sessions(provider,key,title,url,state,project_id,started_at,updated_at,dev) VALUES(?,?,?,?,'running',?,?,?,?) RETURNING id", provider, key, title, url, pid, t, t, pcOf(me)).id);
      created = true;
    }
    const { fields: f, notify, why, doubt } = decide(s, ev, { t, dev: pcOf(me), created, byList: via !== undefined, minSeconds: this.env.DEV ? 0 : MIN_SECONDS });
    if (!doubt) { // 믿기로 한 보고에서만 이름과 주소를 받는다
      if (!GENERIC.has(title.toLowerCase()) && !s.named && title !== s.title) f.title = title;
      if (url && url !== s.url) f.url = url;
    }
    if (inPc(url) && s.dev !== pcOf(me)) f.dev = pcOf(me); // 그 PC에서만 열리는 주소를 본 곳이 그 대화가 있는 PC다
    if (state === "deleted") this.sql.exec("DELETE FROM catalog WHERE provider=? AND key=?", provider, key);
    if (Object.keys(f).length) { this.set("sessions", s.id, f); s = this.session(s.id); }
    if (created || f.title) s = this.oneRun(s);
    if (Object.keys(f).length) { this.suggest(s); s = this.session(s.id); }
    if (created || Object.keys(f).length) this.changed();
    const n = this.notice(s);
    if (notify) this.ctx.waitUntil(this.send(this.q("SELECT * FROM devices WHERE push IS NOT NULL"), { title: n.title, body: n.message, url: s.url, id: s.id, dev: s.dev }));
    // 알림은 사무소가 켜 둔 기기 모두에 보낸다. 확장이 그 PC에 따로 띄우지 않도록 notify 는 늘 거짓이고, 보냈는지는 sent 로 알린다
    // running, yours: 아직 일하는 중으로 알고 있는지, 그것을 알린 것이 이 기기인지. 화면이 이미 끝나 있으면 확장이 바로잡는다
    const yours = s.dev === pcOf(me) || s.dev == null || t - s.started_at > 3600; // 다른 PC가 한창 보고 있는 일은 이 화면이 아직 못 보여 주는 것일 수 있다
    return { ok: true, session_id: s.id, running: s.state === "running" && yours, yours, notify: false, sent: notify, why, ...n };
  }

  // 새 대화가 저절로 들어오지 않게 설정한 서비스
  manual() { return this.kv("manual") || []; }
  // 사무소에서 삭제한 대화는 "대화 넣기"로 다시 넣기 전에는 들어오지 않는다. 예약 작업은 다음 차례의 새 대화도 마찬가지다.
  isGone(provider, key, title) {
    return !!this.row("SELECT 1 FROM gone WHERE provider=? AND key=?", provider, key)
      || (RUN.test(title) && this.q("SELECT title FROM gone WHERE provider=?", provider).some((g) => RUN.test(g.title) && g.title.replace(RUN, "") === title.replace(RUN, "")));
  }
  // 직접 넣은 대화만 다루는 서비스에서 저절로 들어오는 것은 사무소에서 시킨 새 작업과, 넣어 둔 예약 작업의 다음 차례뿐이다.
  launched(provider, key, me) {
    // 기기마다 따로 적어 두어, 두 기기에서 함께 시켜도 서로 덮지 않는다. 이 PC에서 시킨 것이 먼저고, 없으면 가장 최근 것
    const all = this.q("SELECT k, v FROM kv WHERE k LIKE 'launch:%'").filter((r) => r.k.split(":")[1] === provider).map((r) => ({ k: r.k, ...JSON.parse(r.v) })).sort((a, b) => (b.dev === me.parent) - (a.dev === me.parent) || b.at - a.at);
    for (const r of all) if (now() - r.at > 600) this.put(r.k, null);
    const go = all[0], own = go && go.dev === me.parent; // 시킨 PC의 확장이 알린 것인가
    if (!go || now() - go.at > (own ? 600 : 180) || (!own && this.row("SELECT 1 FROM devices WHERE parent=?", go.dev))) return null;
    const c = this.row("SELECT at FROM catalog WHERE provider=? AND key=?", provider, key);
    return c && (c.at || 0) < go.at ? null : go; // 전부터 있던 대화는 새 작업이 아니다
  }
  nextRun(provider, title) { return RUN.test(title) && this.q("SELECT title FROM sessions WHERE provider=?", provider).some((s) => RUN.test(s.title) && s.title.replace(RUN, "") === title.replace(RUN, "")); }
  busy(provider, key, title, t) {
    if (GENERIC.has(title.toLowerCase())) this.sql.exec("UPDATE catalog SET busy=? WHERE provider=? AND key=?", t, provider, key);
    else this.sql.exec("INSERT INTO catalog(provider,key,title,at,busy) VALUES(?,?,?,?,?) ON CONFLICT(provider,key) DO UPDATE SET busy=COALESCE(busy,excluded.busy)", provider, key, title, t, t);
  }

  /** 예약 작업(이름 앞의 번개 표시)은 돌 때마다 새 대화가 생긴다. 이름이 같은 지난번 줄을 지우고 프로젝트를 이어받아 늘 한 줄만 둔다. */
  oneRun(s) {
    const bare = (t) => String(t).replace(RUN, "");
    if (!s || bare(s.title) === s.title) return s;
    for (const o of this.q("SELECT * FROM sessions WHERE provider=? AND id<>?", s.provider, s.id)) {
      if (bare(o.title) !== bare(s.title) || bare(o.title) === o.title || (o.started_at || 0) > (s.started_at || 0)) continue;
      if (!s.project_id && o.project_id) this.set("sessions", s.id, { project_id: o.project_id, sug_project_id: null, sug_new_name: null });
      if (o.pos != null && s.pos == null) this.set("sessions", s.id, { pos: o.pos });
      this.sql.exec("DELETE FROM sessions WHERE id=?", o.id);
      s = this.session(s.id); this.changed();
    }
    return s;
  }

  /** 서비스 대화 목록의 이름과 진행 상태. 진행 중인 대화는 모르던 것도 넣는다. */
  titles(b, me) {
    const provider = one(b.provider, 40), items = (Array.isArray(b.items) ? b.items : []).slice(0, 2000).filter((i) => i && typeof i === "object" && i.key), mine = [];
    if (!provider) throw new ApiError("provider 가 필요합니다");
    const known = new Map(this.q("SELECT id,key,title,named FROM sessions WHERE provider=?", provider).map((r) => [r.key, r]));
    const seen = new Map(this.q("SELECT key,title,url FROM catalog WHERE provider=?", provider).map((r) => [r.key, r.title + "|" + (r.url || "")]));
    let changed = 0;
    // 항목 하나가 잘못되어도 나머지는 그대로 반영한다
    let lost = null; // 저장하지 못한 것이 있으면 나머지를 다 한 뒤 실패로 답해, 확장이 다시 보내게 한다. 항목이 잘못된 것은 다시 보내도 같으므로 넘어간다
    const each = (work) => { for (const it of items) try { work(it); } catch (e) { console.error("목록", provider, e); if (!(e instanceof ApiError || e instanceof TypeError)) lost = e; } };
    each((it) => {
      const key = String(it.key).slice(0, 300), title = one(it.title, 200), s = known.get(key);
      if (!title || it.stale || GENERIC.has(title.toLowerCase())) return;
      const url = CONV[provider] ? "" : safeUrl(it.url), sig = title + "|" + url; // 세 서비스의 주소는 번호로 만들 수 있어 적지 않는다
      if (seen.get(key) !== sig && (seen.has(key) || seen.size < 3000)) { this.sql.exec("INSERT INTO catalog(provider,key,title,at,url,dev) VALUES(?,?,?,?,?,?) ON CONFLICT(provider,key) DO UPDATE SET title=excluded.title, url=excluded.url, dev=excluded.dev", provider, key, title, now(), url || null, url ? pcOf(me) : null); seen.set(key, sig); }
      if (s && (s.title !== title || !s.named) && this.row("SELECT 1 FROM sessions WHERE id=?", s.id)) { this.set("sessions", s.id, { title, named: 1 }); this.suggest(this.oneRun(this.session(s.id))); changed++; }
      if (s && inPc(url) && this.find(provider, key)?.dev !== pcOf(me)) { this.set("sessions", s.id, { dev: pcOf(me) }); changed++; }
    });
    if (changed) this.changed();
    each((it) => {
      if (typeof it.running !== "boolean") return;
      const key = String(it.key).slice(0, 300), s = this.find(provider, key);
      if (it.running) {
        const r = this.ingest({ provider, key, state: "running", title: it.title, url: it.url }, me, "목록"), after = r.session_id && this.session(r.session_id);
        if (!after) return;
        mine.push(key);
        if (after.state === "running" && !after.listed) this.set("sessions", after.id, { listed: 1 });
      } else if (s?.listed) {
        this.ingest({ provider, key, state: "done", watching: it.watching, late: it.late }, me, it.watching ? "목록 보는 중" : "목록");
        this.set("sessions", s.id, { listed: 0 });
      } else if (!s) this.ingest({ provider, key, state: "done" }, me, "목록");
      else if (s.state === "closed") { this.set("sessions", s.id, { state: "done" }); this.changed(); }
    });
    if (lost) throw lost;
    return { ok: true, changed, notices: [], mine };
  }

  // ---- 프로젝트 ----------------------------------------------------------
  needProject(id) { if (id != null && !this.row("SELECT id FROM projects WHERE id=?", id)) throw new ApiError("프로젝트를 찾을 수 없습니다", 404); }
  cleanTags(tags) { // 대소문자만 다른 태그가 따로 생기지 않게 이미 쓰는 표기를 따른다
    if (!Array.isArray(tags)) throw new ApiError("태그는 목록이어야 합니다");
    const used = new Map(this.projects().flatMap((p) => p.tags).map((t) => [t.toLowerCase(), t])), out = new Map();
    for (let t of tags) { t = one(t, 40).replace(/^#+/, "").trim().slice(0, 30); const k = t.toLowerCase(); if (t && !out.has(k)) out.set(k, used.get(k) || t); }
    return JSON.stringify([...out.values()].slice(0, 10));
  }
  createProject(name, tags) {
    name = one(name, 60);
    if (!name) throw new ApiError("프로젝트 이름이 필요합니다");
    let p = this.row("SELECT * FROM projects WHERE name=?", name);
    if (!p) { p = this.row("INSERT INTO projects(name,created_at,tags) VALUES(?,?,?) RETURNING *", name, now(), this.cleanTags(tags || [])); this.changed(); }
    return { ...p, tags: JSON.parse(p.tags) };
  }
  order(b) {
    if (!Array.isArray(b.ids) || !b.ids.every(Number.isInteger)) throw new ApiError("순서를 정할 목록이 필요합니다");
    if (b.what === "projects") b.ids.forEach((id, i) => this.set("projects", id, { pos: i }));
    else {
      const pid = b.project_id ?? null;
      this.needProject(pid);
      // 옮기는 것은 끌어 놓은 대화(id) 하나뿐이다. 나머지는 순서만 바꾸고, 그사이 다른 기기에서 끝내거나 옮긴 것은 건드리지 않는다
      const here = new Set(this.q("SELECT id FROM sessions WHERE project_id IS ? AND archived=0", pid).map((s) => s.id));
      b.ids.forEach((id, i) => { if (id === b.id) this.set("sessions", id, { ...this.place(this.session(id), pid), archived: 0, touched: now(), pos: i }); else if (here.has(id)) this.set("sessions", id, { pos: i }); });
    }
    this.changed();
    return { ok: true };
  }
  suggest(s) {
    if (s.project_id || s.sug_dismissed || s.sug_project_id || s.sug_new_name || GENERIC.has(String(s.title).toLowerCase())) return;
    const t = tokens(s.title);
    let best = null, top = 1;
    if (t.size) for (const p of this.q("SELECT * FROM projects")) {
      const own = tokens(p.name + " " + (p.keywords || "")), member = new Set();
      for (const r of this.q("SELECT title FROM sessions WHERE project_id=? ORDER BY updated_at DESC LIMIT 30", p.id)) for (const w of tokens(r.title)) if (!own.has(w)) member.add(w);
      const score = 3 * both(t, own).length + both(t, member).length;
      if (score > top) { best = p; top = score; }
    }
    if (best) this.set("sessions", s.id, { sug_project_id: best.id });
  }
  import(b, me) {
    if (!Array.isArray(b.items) || !b.items.length || b.items.length > 500) throw new ApiError("가져올 대화를 골라 주세요");
    const name = one(b.project, 60), pid = name ? this.createProject(name).id : null, t = now();
    b.items.forEach((it, i) => {
      const provider = one(it?.provider, 40), key = String(it?.key ?? "").trim().slice(0, 300), title = one(it?.title, 200);
      if (!provider || !key) return;
      let s = this.find(provider, key);
      this.sql.exec("DELETE FROM gone WHERE provider=? AND key=?", provider, key);
      if (RUN.test(title)) for (const g of this.q("SELECT key,title FROM gone WHERE provider=?", provider)) if (RUN.test(g.title) && g.title.replace(RUN, "") === title.replace(RUN, "")) this.sql.exec("DELETE FROM gone WHERE provider=? AND key=?", provider, g.key);
      const seen = this.row("SELECT busy,dev FROM catalog WHERE provider=? AND key=?", provider, key), at = seen?.busy, on = !!at && t - at < 7200; // 일하는 중에 넣었으면 그대로 일하는 중으로
      if (!s) s = this.row("INSERT INTO sessions(provider,key,title,url,state,listed,project_id,started_at,updated_at,dev) VALUES(?,?,?,?,?,?,?,?,?,?) RETURNING *", provider, key, title, safeUrl(it.url), on ? "running" : "done", on ? 1 : 0, pid, on ? at : t, t - i / 1000, inPc(it.url) ? seen?.dev ?? pcOf(me) : null);
      else this.set("sessions", s.id, { archived: 0, ...(s.archived ? { updated_at: t - i / 1000 } : {}), ...(s.state === "deleted" ? { state: "done" } : {}), ...(title && !s.title ? { title } : {}), ...(pid ? this.place(s, pid) : {}) });
      this.suggest(this.session(s.id));
    });
    this.changed();
    return { ok: true };
  }
}
