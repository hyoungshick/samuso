// 대화 페이지 안에서 실행 중인지 여부만 읽어 백그라운드로 넘긴다.
// 대화 내용은 읽지 않으며, 보내는 값은 제공자 이름, 대화 ID, 제목, 주소, 실행 여부, 삭제 여부뿐이다.
// 대화 목록의 이름도 넘기지만, AI 사무소는 관리하는 대화의 이름을 맞추고 "기존 대화 가져오기" 목록을 보여 주는 데만 쓴다.
(async () => {
  // 규칙이 바뀌면 이 스크립트를 다시 넣는다. 한 화면에서는 가장 나중에 들어온 것 하나만 일한다.
  const me = globalThis.samuso = {}, alive = () => globalThis.samuso === me;
  // 규칙은 사무소에서 받아 둔 것을 쓰고, 아직 없으면 확장에 든 것을 background.js 에 묻는다(이 화면에서는 확장 안의 파일을 읽을 수 없다).
  const own = () => chrome.runtime.sendMessage({ type: "sd-rules" }).catch(() => null);
  const saved = (await chrome.storage.local.get("rules")).rules || await own();
  if (!saved) return;
  // 로컬 LLM 화면은 확장 창에서 연결한 주소일 때만 본다
  const local = !saved.sites[location.hostname] && ((await chrome.storage.local.get("locals")).locals || []).includes(location.origin);
  const raw = local ? saved.local || ((await own()) || {}).local : saved.sites[location.hostname], re = (s) => new RegExp(s, "i");
  if (!raw || !alive()) return;
  const rule = { ...raw, conv: re(raw.conv), strip: re(raw.strip), listBusy: raw.listBusy && re(raw.listBusy), pinned: raw.pinned && re(raw.pinned) }, STOP = re(saved.stop), ATTACHED = re(saved.attached || "(파일|첨부).*(삭제|제거)|(삭제|제거).*(파일|첨부)|remove.*(file|attachment|image)");

  let last = null;
  let syncedAt = 0; // 목록을 마지막으로 본 때
  let timer = null;
  let listed = new Map(); // 목록의 진행 표시: 대화 ID -> 진행 중 여부
  const quiet = new Map(); // 진행 표시가 사라진 횟수. 잠깐 깜빡인 것을 걸러 낸다
  let names = new Map(); // 왼쪽 대화 목록에 보이는 이름: 대화 ID -> 이름. 이름을 바꾸면 여기에 가장 먼저 나타난다.

  // 막 연 화면은 믿기 이르다. 진행 표시가 늦게 붙기도 하고, 서비스가 저장해 둔 옛 목록을 먼저 보여 주기도 한다
  const isYoung = () => performance.now() < 20000;

  const shown = (el) => !!(el && el.getClientRects().length);

  function isBusy() {
    for (const sel of rule.busy) {
      try {
        for (const el of document.querySelectorAll(sel)) if (shown(el)) return true;
      } catch (e) { /* 잘못된 선택자는 건너뛴다 */ }
    }
    for (const b of document.querySelectorAll("button[aria-label]")) {
      if (STOP.test(b.getAttribute("aria-label") || "") && shown(b)) return true;
    }
    return false;
  }

  function snapshot() {
    const m = location.pathname.match(rule.conv);
    // 대화 안의 결과물(아티팩트)을 열면 탭 제목과 아이콘이 그 결과물의 것으로 바뀌므로 믿지 않는다.
    const own = !new URLSearchParams(location.search).has("artifact");
    return {
      type: "sd-state",
      provider: rule.provider,
      key: m ? m[1] : "path:" + location.pathname,
      title: (m && names.get(m[1])) || (own ? (document.title || "").replace(rule.strip, "").trim() : ""),
      own,
      url: m ? location.origin + location.pathname : location.href, // 결과물을 보던 주소(?artifact=)로 대화를 열지 않게
      busy: isBusy() || !!(m && listed.get(m[1])),
      sure: isBusy(), // 목록의 표시가 아니라 답을 만드는 것을 이 화면에서 보고 있다
      young: isYoung(),
    };
  }

  function evaluate(force) {
    timer = null;
    if (!alive()) return;
    if (Date.now() - syncedAt > 5000) return syncNames(force); // 목록을 본 뒤 이 함수로 돌아온다. 뒤에 있는 탭은 시계가 느려 화면이 바뀐 때에도 본다
    const s = snapshot();
    const sig = [s.busy, s.key, s.title].join("|");
    if (!force && sig === last) return;
    last = sig;
    try {
      chrome.runtime.sendMessage(s).catch(() => {});
    } catch (e) {
      observer.disconnect(); // 확장이 다시 로드되면 이전 스크립트는 멈춘다
    }
  }

  // 화면이 바뀔 때만 확인한다. 백그라운드 탭에서도 DOM 변경 알림은 그대로 온다.
  const observer = new MutationObserver(() => {
    if (!alive()) return observer.disconnect();
    if (!timer) timer = setTimeout(evaluate, 400);
  });
  observer.observe(document.documentElement, {
    childList: true, subtree: true, attributes: true,
    attributeFilter: ["aria-label", "data-testid", "data-is-streaming", "class", "disabled", "fonticon", "aria-describedby"],
  });

  // 다른 화면으로 가는 링크만. "콘텐츠로 바로 가기"처럼 이 화면 안을 가리키는 링크는 주소가 지금 대화와 같아 이름으로 오해하기 쉽다.
  const pageLinks = (from = document) => [...from.querySelectorAll("a[href]")].filter((a) => !a.getAttribute("href").includes("#"));

  // 대화 링크에 적힌 이름. 옆에 붙은 메뉴 단추나 화면에 안 보이는 안내 글자는 뺀다.
  function linkTitle(a) {
    const copy = a.cloneNode(true);
    for (const x of copy.querySelectorAll('button, [role="button"], svg, style, .sr-only, .visually-hidden, .cdk-visually-hidden')) x.remove();
    // 목록 화면의 줄에는 이름 뒤에 "업데이트됨", 시각 등이 이어 붙으므로 첫 글자 덩어리만 이름으로 본다
    const walk = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) {
      const t = walk.currentNode.data.replace(/\s+/g, " ").trim();
      if (t) return t;
    }
    return "";
  }

  // 목록 링크의 접근성 이름에는 제목과 함께 "실행 중" 같은 표시가 붙는다. 제목 자체에 든 말은 뺀다.
  function linkBusy(a, title) {
    if (rule.listMark) try { return !!a.querySelector(rule.listMark); } catch (e) { return false; } // 말이 아니라 도는 그림으로 알리는 곳
    // 표시가 링크 옆에 따로 붙기도 한다(ChatGPT). 그 줄 안의 상태 표시(role="status")까지 본다
    let row = a;
    while (row.parentElement && row.parentElement !== document.body && !pageLinks(row.parentElement).some((x) => x !== a && x.pathname !== a.pathname)) row = row.parentElement;
    const labels = [a, ...a.querySelectorAll("[aria-label], [title]"), ...row.querySelectorAll('[role="status"]')].map((x) => (x.getAttribute("aria-label") || "") + " " + (x.getAttribute("title") || "") + (x.getAttribute("role") === "status" ? " " + (x.textContent || "") : ""));
    for (const id of (a.getAttribute("aria-describedby") || "").split(/\s+/)) labels.push((id && document.getElementById(id) || {}).textContent || "");
    const text = labels.join(" ") + " " + (a.textContent || "");
    return rule.listBusy.test(title ? text.split(title).join(" ") : text);
  }

  // 이름과 진행 상태 맞추기: 본문 속 링크는 엉뚱한 글자일 수 있으므로 본문 밖의 목록만 본다.
  // Gemini 는 메뉴(nav)까지 main 안에 두므로 메뉴 안의 링크는 어디에 있든 목록으로 본다.
  const inBody = (a) => rule.list ? !a.closest(rule.list) : !a.closest("nav") && !!a.closest("main, article, [role='main']");
  const resend = new Set(), ended = new Map(); // 전하지 못했을지 모르니 다시 말할 대화, 끝난 것을 본 때
  let sentNames = "", lastNames = new Map();
  function syncNames(force) {
    if (!alive()) return clearInterval(nameTimer);
    syncedAt = Date.now();
    const listPage = !rule.conv.test(location.pathname); // 전체 대화 목록 화면이면 본문도 대화 목록이다
    const map = new Map(), changes = new Map(), urls = new Map();
    for (const a of pageLinks()) {
      const m = a.host === location.host && a.pathname.match(rule.conv);
      if (!m || map.has(m[1]) || ((!listPage || rule.list) && inBody(a))) continue;
      const t = linkTitle(a);
      if (!t) continue;
      map.set(m[1], t);
      urls.set(m[1], a.origin + a.pathname);
      if (!rule.listBusy && !rule.listMark) continue;
      const now = linkBusy(a, t), was = listed.get(m[1]);
      // 끝났다는 말은 이 화면에서 일하는 것을 직접 본 대화에만 한다. 표시가 처음부터 없는 것은 갱신되지 않은 목록일 수 있어 아무 뜻이 없다.
      if (now && !was && isYoung()) continue;
      if (!now && !was && !(was === false && resend.has(m[1]))) continue;
      if (!now && was) {
        quiet.set(m[1], (quiet.get(m[1]) || 0) + 1);
        if (quiet.get(m[1]) < 2) continue;
      }
      quiet.delete(m[1]);
      if (now !== was || resend.has(m[1])) {
        if (was && !now) ended.set(m[1], Date.now());
        resend.delete(m[1]); listed.set(m[1], now); changes.set(m[1], now);
      }
    }
    names = map;
    if (!timer) evaluate(force);
    const names_ = [...map].map(([key, title]) => ({ key, title }));
    const sig = JSON.stringify(names_);
    if (!names_.length || (sig === sentNames && !changes.size)) return;
    // 진행 여부는 바뀐 순간에만 싣는다. 오래된 탭이 옛 상태를 되풀이해 보내지 않게 하기 위해서다.
    // 이 화면이 이미 알린 이름은 stale 로 표시한다. 오래 열어 둔 탭이 다른 기기에서 고친 새 이름을 옛 이름으로 되돌리지 않게 하기 위해서다.
    if (!sentNames) lastNames = new Map();
    const items = names_.map((n) => ({ ...n, ...(local ? { url: urls.get(n.key) } : {}), ...(lastNames.get(n.key) === n.title ? { stale: true } : {}), ...(changes.has(n.key) ? { running: changes.get(n.key), url: urls.get(n.key) } : {}) }))
      .filter((n) => !n.stale || typeof n.running === "boolean");
    sentNames = sig;
    for (const n of names_) lastNames.set(n.key, n.title);
    if (!items.length) return;
    try { chrome.runtime.sendMessage({ type: "sd-titles", provider: rule.provider, items }).catch(() => {}); } catch (e) { clearInterval(nameTimer); }
  }
  const nameTimer = setInterval(syncNames, 5000);

  const isPinned = (a) => !!rule.pinned && rule.pinned.test((a.getAttribute("aria-describedby") || "").split(/\s+/).map((id) => ((id && document.getElementById(id)) || {}).textContent || "").join(" "));

  // 화면에 있는 대화 링크를 모은다. 대화 주소 형식만 보므로 화면 모양이 바뀌어도 잘 견딘다.
  function conversations() {
    const found = new Map();
    for (const a of pageLinks()) {
      let u;
      try { u = new URL(a.href); } catch (e) { continue; }
      const m = u.host === location.host && u.pathname.match(rule.conv);
      if (!m || (rule.list && inBody(a))) continue;
      const title = linkTitle(a);
      if (!found.has(m[1]) || (!found.get(m[1]).title && title)) {
        found.set(m[1], { provider: rule.provider, key: m[1], title, url: u.origin + u.pathname, pinned: isPinned(a), busy: !!(rule.listBusy || rule.listMark) && linkBusy(a, title) });
      }
    }
    const here = snapshot();
    if (!here.key.startsWith("path:") && !(found.get(here.key) || {}).title) {
      found.set(here.key, { provider: here.provider, key: here.key, title: here.title, url: location.origin + location.pathname });
    }
    return [...found.values()];
  }

  // 지켜보기 창이 묻는 목록. 창이 최소화되어 목록이 접혀 있으면 펴고, 다음에 물을 때 답한다. 두 번 누르면 도로 접히므로 한 화면에서 한 번만 누른다
  let unfolded = false;
  function allConversations() {
    const list = conversations();
    if (list.length > 2 || unfolded || !rule.menu || document.readyState !== "complete") return list;
    let b = null;
    try { b = document.querySelector(rule.menu); } catch (e) { /* 잘못된 선택자는 건너뛴다 */ }
    if (b) { unfolded = true; (b.closest("button") || b.querySelector("button") || b).click(); }
    return list;
  }

  // 삭제 감지: 삭제 단추를 누른 직후에 목록에서 사라진 대화만 삭제된 것으로 본다.
  // 목록이 접히거나 화면이 바뀌어 사라진 것과 구분하려고 단추를 누른 때만 비교한다.
  const DELETE_LABEL = /^(삭제|삭제하기|채팅 삭제|대화 삭제|delete|delete chat|delete conversation)$/i;
  let watch = null;
  document.addEventListener("click", (e) => {
    if (!alive()) return;
    const b = e.target && e.target.closest && e.target.closest('button, [role="button"], [role="menuitem"]');
    if (!b || !DELETE_LABEL.test((b.innerText || b.textContent || "").trim())) return;
    if (watch) clearInterval(watch);
    const before = new Set(conversations().map((c) => c.key));
    const path = location.pathname;
    const current = (path.match(rule.conv) || [])[1];
    let prev = "", ticks = 0;
    const timer = setInterval(() => {
      const after = new Set(conversations().map((c) => c.key));
      let gone = [...before].filter((k) => !after.has(k));
      if (location.pathname !== path) gone = gone.filter((k) => k === current); // 화면이 바뀌면 열려 있던 대화만 믿는다
      else if (before.size > 2 && ![...after].some((k) => k !== current)) gone = []; // 목록이 통째로 사라진 것은 접힌 것이다
      const sig = gone.join("|");
      if (sig && sig === prev) { // 두 번 이어서 같은 결과일 때만 알린다
        clearInterval(timer);
        try { chrome.runtime.sendMessage({ type: "sd-deleted", provider: rule.provider, keys: gone }).catch(() => {}); } catch (err) { /* 무시 */ }
      } else if (++ticks >= 15) clearInterval(timer);
      prev = sig;
    }, 1000);
    watch = timer;
  }, true);

  // 이 탭에서 다른 대화(url)를 열어도 잃을 것이 없으면 true, 아니면 까닭을 돌려준다. 막는 것은 정말 잃을 것이 있을 때뿐이다.
  // 결과물(?artifact=)이나 설정 같은 화면은 다시 열면 그대로 있다. 무엇을 쓰던 글과 붙인 파일로 볼지는 rules.json 에서 고칠 수 있다.
  // 답을 만드는 중이어도 목록에서 그 대화를 눌러 옮겨 갈 수 있으면 괜찮다. 서비스는 하던 일을 이어서 하고, 끝나는 것은 목록으로 안다.
  const linkTo = (url) => { let key; try { key = (new URL(url).pathname.match(rule.conv) || [])[1]; } catch (e) { return null; } return key && pageLinks().find((a) => a.host === location.host && (a.pathname.match(rule.conv) || [])[1] === key && !inBody(a)); };
  function inputs() {
    const usual = "textarea, [contenteditable='true']";
    try { return [...document.querySelectorAll(saved.typed || usual)]; } catch (e) { return [...document.querySelectorAll(usual)]; } // 규칙에 오타가 있어도 쓰던 글은 지킨다
  }
  function isFree(url) {
    if (inputs().some((e) => shown(e) && (e.value || e.textContent || "").trim())) return "쓰던 글이 있음";
    if ([...document.querySelectorAll("button[aria-label]")].some((b) => shown(b) && ATTACHED.test(b.getAttribute("aria-label") || ""))) return "붙인 파일이 있음";
    if (isBusy() && !(rule.conv.test(location.pathname) && url && linkTo(url))) return "일하는 중이고 목록에 갈 대화가 없음";
    return true;
  }
  // 화면을 새로 열지 않고 목록의 링크를 눌러 옮겨 간다. 옮겨 갔으면 true
  async function go(url) {
    const a = linkTo(url), want = a && a.pathname;
    if (!a) return false;
    a.click();
    for (const end = Date.now() + 2500; Date.now() < end && location.pathname !== want;) await new Promise((r) => setTimeout(r, 100));
    return location.pathname === want;
  }

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (!alive()) return;
    if (msg && msg.type === "sd-probe") reply(snapshot());
    if (msg && msg.type === "sd-list") reply(allConversations());
    if (msg && msg.type === "sd-free") reply(isFree(msg.url));
    if (msg && msg.type === "sd-go") { go(msg.url).then(reply); return true; }
    if (msg && msg.type === "sd-again") { // 연결되기 전에 놓친 것이 있어 처음부터 다시 말한다
      last = null; sentNames = "";
      for (const [key, busy] of listed) if (busy || Date.now() - (ended.get(key) || 0) < 600000) resend.add(key); // 일하는 중인 것과 방금 끝난 것만
      syncNames(); evaluate(true); reply(true);
    }
  });

  evaluate(true);
  syncNames();
})();
