// 화면 갱신, 기기 연결, 알림, 확장 잇기
"use strict";
const Devices = (() => {
  const STORE = "https://chromewebstore.google.com/detail/acjimkgfmnoabnalhachobpobmiaihcl";
  const APP = window.SamusoApp || null; // 안드로이드 앱 안에서만 있다
  const phone = !!APP || /Android|iPhone|iPad/.test(navigator.userAgent);

  // ---- 화면 갱신 ----
  let wait = null, tries = 0, mine = 0; // mine: 이 화면을 열었을 때의 사무소 판
  // 사무소가 업데이트되면 화면도 새로 연다. 창을 열어 두었거나 글을 쓰는 중이면 건드리지 않고, 같은 판으로는 한 번만 한다
  function renew() {
    if (!mine || S.app.built === mine) return;
    const at = document.activeElement;
    if (document.querySelector("dialog[open]") || (at && /^(INPUT|TEXTAREA|SELECT)$/.test(at.tagName)) || $("search").value) return;
    try { if (sessionStorage.getItem("sd-built") === String(S.app.built)) return; sessionStorage.setItem("sd-built", S.app.built); } catch (e) { return; }
    whenIdle(() => location.reload());
  }
  const sync = () => load().then(renew).catch(() => {});
  function connect() {
    const ws = new WebSocket(location.origin.replace(/^http/, "ws") + "/api/stream");
    let heard = Date.now(), over = false;
    // PC가 잠들거나 인터넷이 바뀌면 연결이 끊긴 줄 모르고 남아 있을 수 있다. 대답이 없으면 새로 잇는다
    const beat = setInterval(() => { if (Date.now() - heard > 120000) ws.onclose({ code: 0 }); else if (ws.readyState === 1) ws.send("ping"); }, 50000);
    ws.onopen = () => { heard = Date.now(); sync(); tries = 0; };
    ws.onmessage = (e) => { heard = Date.now(); if (e.data === "changed") { clearTimeout(wait); wait = setTimeout(sync, 150); } };
    ws.onclose = (e) => {
      if (over) return;
      over = true; clearInterval(beat); try { ws.close(); } catch (er) { /* 이미 끊김 */ }
      if (e.code === 4001) return location.replace("/start");
      setTimeout(connect, Math.min(30000, 1500 * 2 ** tries++));
    };
  }
  addEventListener("visibilitychange", () => { if (!document.hidden) { sync(); if (lost()) hello().catch(() => {}); } }); // 휴대폰에서 다시 켰을 때

  // ---- 이 브라우저의 확장과 말하기 (확장의 link.js 가 받는다) ----
  let ext = null, seq = 0, turn = 0;
  const ask = (what, extra = {}, ms = 1500) => new Promise((done) => {
    const id = ++seq, on = (e) => { if (e.source === window && e.origin === location.origin && e.data && e.data.samusoReply === id) { end(); done(e.data.data); } };
    const end = () => { removeEventListener("message", on); clearTimeout(timer); }, timer = setTimeout(() => { end(); done(null); }, ms);
    addEventListener("message", on);
    postMessage({ samuso: what, id, ...extra }, location.origin);
  });
  async function hello() { // 확장이 있는데 아직 열쇠가 없으면 바로 연결한다
    const my = ++turn, got = phone ? null : (await ask("hello")) || (S.paired && my === turn ? await ask("hello", {}, 6000) : null); // 연결된 적이 있으면 늦은 답도 기다린다
    if (my !== turn) return; // 그사이 확장이 연결되어 다시 물었다. 늦게 온 "없음"으로 덮지 않는다
    ext = got;
    if (ext && !ext.linked) {
      const { token } = await api("/api/ext", "POST", {});
      ext = (await ask("connect", { token })) || ext;
    }
    ready = true;
    render();
  }
  // 확장이 나중에 연결되면 link.js 가 알려 온다. 새로고침하지 않아도 그 자리에서 이어진다
  addEventListener("message", (e) => { if (e.source === window && e.origin === location.origin && e.data && e.data.samusoReady && S.app) hello().catch(() => {}); });
  const num = (v) => v.split(".").reduce((n, x) => n * 1000 + Number(x), 0);
  const fresh = () => !!ext && (ext.store || ext.version === S.ext.latest); // 스토어에서 설치한 것은 Chrome 이 갱신한다
  const lost = () => ready && !phone && S.paired && !ext; // 연결했던 확장이 답하지 않는다. 그러면 대화가 새 탭으로 열리고 상태도 멈추므로 알린다
  const outdated = () => !!ext && !ext.store && num(ext.version) < num(S.ext.oldest);

  // ---- QR (5-L, 마스크 0, 106바이트까지) ----
  function qr(text) {
    const n = 37, W = 108, E = 26, data = new TextEncoder().encode(text);
    if (data.length > 106) return "";
    let bits = "0100" + data.length.toString(2).padStart(8, "0") + [...data].map((b) => b.toString(2).padStart(8, "0")).join("") + "0000";
    bits = bits.slice(0, W * 8); bits += "0".repeat((8 - (bits.length % 8)) % 8);
    const code = bits.match(/.{8}/g).map((b) => parseInt(b, 2));
    for (let i = 0; code.length < W; i++) code.push(i % 2 ? 0x11 : 0xec);
    const exp = [], log = [];
    for (let i = 0, x = 1; i < 255; i++) { exp[i] = exp[i + 255] = x; log[x] = i; x = (x << 1) ^ (x & 128 ? 0x11d : 0); }
    let gen = [1];
    for (let i = 0; i < E; i++) { const a = [...gen, 0], b = [0, ...gen]; gen = a.map((v, j) => v ^ (b[j] ? exp[log[b[j]] + i] : 0)); }
    const rem = [...code, ...Array(E).fill(0)];
    for (let i = 0; i < W; i++) { const lead = rem[i]; if (lead) gen.forEach((g, j) => { rem[i + j] ^= exp[log[g] + log[lead]]; }); }
    const stream = [...code, ...rem.slice(W)].map((b) => b.toString(2).padStart(8, "0")).join("") + "0000000";
    const m = Array.from({ length: n }, () => Array(n).fill(null)), abs = Math.abs, max = Math.max;
    for (const [r0, c0] of [[0, 0], [0, n - 7], [n - 7, 0]]) for (let r = -1; r < 8; r++) for (let c = -1; c < 8; c++)
      if (m[r0 + r] && c0 + c >= 0 && c0 + c < n) m[r0 + r][c0 + c] = +[0, 1, 3].includes(max(abs(r - 3), abs(c - 3)));
    for (let r = -2; r < 3; r++) for (let c = -2; c < 3; c++) m[30 + r][30 + c] = +(max(abs(r), abs(c)) !== 1);
    for (let i = 8; i < n - 8; i++) m[6][i] = m[i][6] = +(i % 2 === 0);
    const f = [..."111011111000100"].map(Number); // 오류 정정 L, 마스크 0 의 형식 정보
    const A = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
    f.forEach((b, i) => { const [r, c] = A[i], [r2, c2] = i < 7 ? [n - 1 - i, 8] : [8, n - 15 + i]; m[r][c] = m[r2][c2] = b; });
    m[n - 8][8] = 1;
    for (let k = 0, up = true, col = n - 1; col > 0; col -= 2, up = !up) {
      if (col === 6) col--;
      for (let i = 0; i < n; i++) { const r = up ? n - 1 - i : i; for (const c of [col, col - 1]) if (m[r][c] === null) m[r][c] = +stream[k++] ^ +((r + c) % 2 === 0); }
    }
    const d = m.flatMap((row, r) => row.map((v, c) => (v ? `M${c + 4} ${r + 4}h1v1h-1z` : ""))).join(""), s = n + 8;
    return `data:image/svg+xml,` + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${s} ${s}" shape-rendering="crispEdges"><path fill="#fff" d="M0 0h${s}v${s}H0z"/><path d="${d}"/></svg>`);
  }

  // ---- 알림 ----
  const canWebPush = () => !APP && "serviceWorker" in navigator && "PushManager" in window;
  const saveSub = (sub) => api("/api/push", "POST", { sub });
  window.onSamusoPush = (json) => { // 앱이 알림 주소를 받으면 부른다. 주소는 가끔 바뀌므로 그때마다 다시 알린다
    const s = JSON.parse(json);
    if (s.error) return alert(s.error);
    saveSub(s).then(S.push ? load : pushed).catch((e) => alert(e.message));
  };
  async function pushOn() {
    const { vapid } = await saveSub(undefined);
    if (APP) return APP.enablePush(vapid);
    if ((await Notification.requestPermission()) !== "granted") throw new Error("브라우저에서 알림을 허용해 주세요");
    await navigator.serviceWorker.register("/sw.js");
    const reg = await navigator.serviceWorker.ready, key = Uint8Array.from(atob(vapid.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }).catch((e) => {
      console.log("알림 등록", e);
      throw new Error("알림을 켜지 못했습니다. 인터넷 연결을 확인하고 잠시 뒤 다시 눌러 주세요.");
    });
    const j = sub.toJSON();
    await saveSub({ endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth });
  }

  const canPush = () => !!APP || canWebPush();
  // 알림은 맨 위의 단추 하나로 켜고 끈다. 켜면 시험 알림이 바로 와서 잘 되는지 알 수 있다.
  // 알림은 켜 둔 기기 모두에 온다. 어느 PC가 끝난 것을 알아챘는지와는 상관없다.
  let ready = false; // 확장이 있는지 확인하기 전에는 단추를 보이지 않는다
  function bell() {
    $("bell").hidden = !ready || (!S.push && !canPush());
    $("bell").textContent = S.push ? "알림 끄기" : "알림 켜기";
    $("bell").className = S.push ? "" : "primary";
  }
  // 알림을 누르면 sw.js 가 묻는다. 확장이 있으면 대화 줄을 누른 것과 똑같이 연다
  if (canWebPush()) navigator.serviceWorker.addEventListener("message", (e) => {
    if (e.data && "arrived" in e.data) return arrived && arrived(e.data.shown);
    if (!e.data || !e.data.open || !e.ports[0]) return;
    const a = h("a", { href: e.data.open, "data-samuso-conv": "", hidden: true }), took = !!ext && !!ext.linked;
    e.ports[0].postMessage(took);
    if (!took) return;
    document.body.append(a); a.click(); a.remove();
    if (e.data.id) patch(e.data.id, { unread: 0 });
  });
  let arrived = null;
  // 켠 뒤 시험 알림을 보내고, 어디까지 갔는지 알려 준다. 도착했는데 안 보이는 것은 Windows 설정 때문이다
  const pushed = async () => {
    await load();
    let t = null;
    const came = APP ? null : new Promise((done) => { arrived = done; t = setTimeout(() => done(null), 15000); });
    try {
      await api("/api/test-push", "POST", {});
      if (APP) return;
      const shown = await came;
      alert(shown ? "시험 알림이 도착했습니다.\n화면 오른쪽 아래에 보이지 않았다면 Windows 설정 > 시스템 > 알림에서 Chrome 을 켜고 방해 금지를 꺼 주세요."
        : shown === false ? "알림은 도착했지만 Chrome 이 띄우지 못했습니다. 주소창 왼쪽의 사이트 설정에서 알림을 허용해 주세요."
        : "시험 알림이 15초 안에 도착하지 않았습니다. 조금 뒤에 올 수도 있습니다. 오지 않으면 알림을 껐다가 다시 켜 주세요.");
    } finally {
      clearTimeout(t);
      arrived = null;
    }
  };
  $("bell").onclick = async () => {
    $("bell").disabled = true;
    try {
      if (S.push) { await saveSub(null); await load(); }
      else { await pushOn(); if (!APP) await pushed(); } // 앱은 주소를 받은 뒤 onSamusoPush 로 이어진다
    } catch (e) { alert(e.message); }
    $("bell").disabled = false;
  };

  // ---- 설정: 새 대화 자동 추가, 기기, Chrome 확장, 복구 번호 ----
  let timer = null, shown = "", recovery = "", unfolded = "", adding = false;
  const fail = (e) => { $("netErr").textContent = e.message; };
  const act = (f) => async (e) => { $("netErr").textContent = ""; try { await f(e); await draw(); } catch (e) { fail(e); } };
  const btn = (text, f, cls) => h("button", { class: cls || "", onclick: act(f) }, text);
  function open(part) {
    document.body.classList.remove("menu");
    shown = recovery = ""; unfolded = typeof part === "string" ? part : ""; adding = false; $("netErr").textContent = "";
    clearInterval(timer);
    if (!$("netDlg").open) $("netDlg").showModal();
    paint({}); draw().catch(fail);
    timer = setInterval(() => draw().catch(() => {}), 4000);
  }
  $("netDlg").addEventListener("close", () => clearInterval(timer));
  async function draw() {
    if (!$("netDlg").open) return;
    const part = unfolded + adding; // 연결 번호는 "기기 추가"를 눌렀을 때만 만든다
    const d = unfolded === "devices" ? { ...(await api("/api/devices")), ...(adding ? await api("/api/code", "POST", {}) : {}) } : (await load(), {});
    if (part !== unfolded + adding) return;
    if (unfolded === "devices") await load(); // 버전과 대수도 함께 맞춘다
    const sig = JSON.stringify([part, d, ext, recovery, S.devices, S.manual, S.app], (k, v) => (k === "seen_at" ? undefined : v));
    if (sig !== shown) whenIdle(() => { shown = sig; paint(d); });
  }
  // 한 줄에 하나씩: 이름과 지금 상태. 누르면 그 자리에서 펼쳐진다.
  const line = (key, name, state, body) => h("div", { class: "set" },
    h("button", { class: "top", "aria-expanded": String(unfolded === key), onclick: act(async () => { unfolded = unfolded === key ? "" : key; recovery = ""; adding = false; }) }, h("span", { class: "name" }, name), h("span", { class: "info" }, state)),
    unfolded === key && h("div", { class: "in" }, body()));
  function paint(d) {
    const day = S.app && new Date(S.app.built).toLocaleDateString("ko-KR", { year: "numeric", month: "long", day: "numeric" });
    fill($("ver"), S.app && (mine && S.app.built !== mine ? ["새 버전이 나왔습니다 ", h("button", { class: "text", type: "button", onclick: () => location.reload() }, "새로고침")] : "버전 " + S.app.version + " · " + day + " 업데이트"));
    const auto = Object.keys(S.labels).filter((p) => !S.manual.includes(p));
    fill($("netBody"), line("auto", "새 대화 자동 추가", auto.length === Object.keys(S.labels).length ? "모두" : auto.map((p) => S.labels[p]).join(", ") || "안 함", autoBody),
      line("devices", "기기", (d.list ? d.list.length : S.devices) + "대", () => (d.list ? devicesBody(d) : h("p", {}, "확인하는 중입니다"))),
      !phone && line("ext", "Chrome 확장", ext ? (fresh() ? "연결됨" : "새 버전 있음") : "연결 필요", extBody),
      line("recovery", "복구 번호", "", recoveryBody));
  }
  function autoBody() {
    return [h("p", {}, "켜 두면 새로 시킨 일이 \u201C프로젝트 없음\u201D 에 저절로 들어옵니다. 끄면 직접 넣은 대화만 보여 주고 알립니다."),
      Object.entries(S.labels).map(([p, name]) => h("label", { class: "tick" }, h("input", { type: "checkbox", checked: !S.manual.includes(p), onchange: act((e) => api("/api/auto", "POST", { provider: p, on: e.target.checked })) }), name))];
  }
  function devicesBody(d) {
    // 이 PC의 확장은 지금 답하는지를 직접 보고 적는다. 서버의 기록은 끊긴 뒤에도 남아 있을 수 있다
    const extOf = (x) => (x.id === d.me && !phone && ready ? (ext ? "확장 " + ext.version : "확장 연결 필요") : x.ext !== null && ("확장 " + x.ext).trim());
    const about = (x) => [extOf(x), !!x.push && "알림 켜짐", x.id === d.me ? "지금 이 기기" : ago(x.seen_at)].filter(Boolean).join(" · ");
    const list = [...d.list].sort((a, b) => (b.id === d.me) - (a.id === d.me)); // 이 기기가 맨 위
    return [list.map((x) => h("div", { class: "dev" }, h("div", { class: "name" }, h("div", {}, x.name), h("div", { class: "info" }, about(x))),
        h("button", { class: "text", onclick: act(async () => { const name = (prompt("기기 이름", x.name) || "").trim(); if (name && name !== x.name) await api("/api/devices/" + x.id, "POST", { name }); }) }, "이름 바꾸기"),
        x.id !== d.me && h("button", { class: "text", onclick: act(async () => { if (confirm("\u201C" + x.name + "\u201D 의 연결을 끊을까요? 그 기기에서는 다시 연결하기 전까지 사무소를 볼 수 없습니다.")) await api("/api/devices/" + x.id, "DELETE"); }) }, "끊기"))),
      d.code ? addBody(d.code) : h("div", { class: "acts2", style: "margin-top:12px" }, btn("기기 추가", async () => { adding = true; }))];
  }
  function addBody(code) {
    return [!phone && [h("h3", {}, "휴대폰 추가"), h("div", { class: "pair" }, h("img", { src: qr(location.origin + "/start#" + code), alt: "휴대폰으로 찍을 QR 코드" }),
        h("ol", {}, h("li", {}, "휴대폰 카메라로 QR을 찍습니다."), h("li", {}, "앱을 받아 설치합니다."), h("li", {}, "같은 화면에서 \u201C앱에서 연결하기\u201D 를 누릅니다.")))],
      h("h3", {}, "PC 추가"), h("p", {}, "그 PC의 Chrome에서 아래 주소를 열고 번호를 적습니다. 번호는 10분 동안 쓸 수 있습니다."),
      h("div", { class: "addr" }, location.host), h("div", { class: "big" }, code.slice(0, 3) + " " + code.slice(3))];
  }
  function recoveryBody() {
    if (recovery) return h("p", {}, "새 복구 번호입니다. 적어 두세요. 예전 번호는 이제 쓸 수 없습니다.", h("span", { class: "addr", style: "display:block" }, recovery));
    return [h("p", {}, "연결된 기기를 모두 잃었을 때 다시 들어오는 번호입니다. 적어 둔 번호를 잊었다면 새로 만드세요."),
      h("div", { class: "acts2" }, btn("새 복구 번호 만들기", async () => { if (confirm("예전 복구 번호는 쓸 수 없게 됩니다. 새로 만들까요?")) recovery = (await api("/api/recovery", "POST", {})).recovery; }))];
  }
  function extBody() {
    const get = h("a", { class: "btn", href: "/extension.zip", download: "" }, "확장 받기");
    if (fresh()) return h("p", {}, "이 PC에 잘 연결돼 있습니다. 더 하실 일이 없습니다.");
    if (ext) return [h("ol", {}, h("li", {}, "새 확장을 받아 압축을 풀고, 지금 쓰는 확장 폴더에 덮어씁니다."), h("li", {}, "chrome://extensions 를 열어 AI 사무소 연결의 새로고침(둥근 화살표)을 누릅니다."),
      h("li", {}, "이 화면으로 돌아와 새로고침합니다. 그래도 연결되지 않으면 Chrome 오른쪽 위의 AI 사무소 아이콘을 누르고 \u201C동의하고 연결\u201D 을 누릅니다.")), h("div", { class: "acts2" }, get)];
    // 설치만 하고 연결하지 않은 것인지, 아직 설치하지 않은 것인지는 화면이 알 수 없어 차례대로 적는다
    return [h("ol", {}, h("li", {}, "Chrome 웹 스토어에서 확장을 추가합니다. 이미 있으면 다음으로 넘어갑니다."),
        h("li", {}, "이 화면으로 돌아와 Chrome 오른쪽 위의 ", h("img", { src: "/icon32.png", alt: "", class: "mini" }), " AI 사무소 아이콘을 누릅니다. 안 보이면 퍼즐 모양 단추를 누르면 있습니다."),
        h("li", {}, "\u201C동의하고 연결\u201D 을 누르고, Chrome이 물으면 \u201C허용\u201D 을 누릅니다. 연결되면 이 자리에 바로 표시됩니다.")),
      h("div", { class: "acts2" }, h("a", { class: "btn", href: STORE, target: "_blank", rel: "noopener" }, "Chrome 웹 스토어 열기"))];
  }
  // 처음 여는 순간 인터넷이 끊겨 있어도 빈 화면으로 멈추지 않고, 이어질 때까지 다시 한다
  function start() {
    load().then(() => { tries = 0; mine = S.app.built; if (S.push && canWebPush()) navigator.serviceWorker.register("/sw.js").catch(() => {}); connect(); hello().catch(() => {}); }, (e) => {
      if (!S.app) fill($("list"), h("div", { class: "empty" }, e.message));
      setTimeout(start, Math.min(30000, 1500 * 2 ** tries++));
    });
  }
  start();
  return { locals: () => (ext && ext.locals) || [], open, outdated, lost, bell, phone };
})();
