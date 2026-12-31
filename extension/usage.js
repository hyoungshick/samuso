// 이 서비스의 남은 사용량(비율과 초기화 시각)을 읽어 background.js 에 알린다. 필요할 때만 열려 있는 탭에 넣어 한 번 돌고 끝난다.
// 무엇을 어디서 읽을지는 rules.json 의 usage 에 있다. 알아볼 수 없으면 아무것도 보내지 않는다. 틀린 숫자보다 없는 것이 낫다.
(async () => {
  const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], DAY = 86400000;
  // "5일 11시간 후 초기화", "1월 7일 오전 2:17에 초기화", "Resets in 5d 11h", "Resets Jan 7, 2:17 AM" -> 시각(초). 모르면 null
  function when(line, now) {
    if (/후|뒤|\bin\b/i.test(line)) {
      const n = (unit) => Number((line.match(new RegExp("(\\d+)\\s*(?:" + unit + ")", "i")) || [])[1] || 0);
      const ms = n("일|d(?:ays?)?\\b") * DAY + n("시간|h(?:(?:ou)?rs?)?\\b") * 3600000 + n("분|m(?:in(?:ute)?s?)?\\b") * 60000;
      return ms ? Math.round((now + ms) / 1000) : null;
    }
    const time = line.match(/(오전|오후)?\s*(\d{1,2}):(\d{2})\s*(am|pm)?/i);
    if (!time) return null;
    const ko = line.match(/(\d{1,2})월\s*(\d{1,2})일/), en = line.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})\b/i);
    const half = time[1] === "오후" || /pm/i.test(time[4] || "") ? 12 : 0, d = new Date(now);
    if (ko) d.setMonth(ko[1] - 1, Number(ko[2]));
    else if (en) d.setMonth(MONTHS.indexOf(en[1].toLowerCase()), Number(en[2]));
    d.setHours(time[1] || time[4] ? (time[2] % 12) + half : Number(time[2]), Number(time[3]), 0, 0);
    if (d.getTime() <= now) { if (ko || en) d.setFullYear(d.getFullYear() + 1); else d.setDate(d.getDate() + 1); } // 해가 바뀌거나 자정을 넘는 때
    return Math.round(d.getTime() / 1000);
  }
  // 화면의 글에서 한도 하나를 찾는다: 이름 줄 바로 아래 몇 줄 안에 비율과 초기화 시각이 있다
  function limit(text, name, now, others) {
    const lines = text.split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].length > 30 || !name.test(lines[i])) continue;
      let left = null, reset = null;
      for (const l of lines.slice(i + 1, i + 5)) {
        if (l.length > 60 || (l.length <= 30 && (name.test(l) || (others && others.test(l))))) break; // 다음 한도
        const p = l.match(/(\d{1,3}(?:\.\d+)?)\s*%\s*(남음|left|remaining|사용|used)/i);
        if (p && left === null) left = /남음|left|remaining/i.test(p[2]) ? Number(p[1]) : 100 - p[1];
        else if (/초기화|reset/i.test(l) && reset === null) reset = when(l, now);
      }
      if (left !== null && left >= 0 && left <= 100 && (reset || left === 100)) return { left, reset };
    }
    return null;
  }
  const byText = (text, u, now) => {
    const week = new RegExp(u.week, "i"), short = new RegExp(u.short, "i");
    return { week: limit(text, week, now, short), short: limit(text, short, now, week) };
  };
  // Claude 의 답. 지금 모양(limits 목록)과 예전 모양(seven_day, five_hour)을 모두 안다
  function byData(d) {
    const one = (kind, old) => {
      const l = Array.isArray(d && d.limits) && d.limits.find((x) => x && x.kind === kind && !x.scope), o = d && d[old];
      const used = l ? l.percent : o && o.utilization, at = Date.parse((l || o || {}).resets_at || "");
      if (typeof used !== "number" || used < 0 || (!at && used > 0)) return null;
      return { left: Math.max(0, 100 - used), reset: at ? Math.round(at / 1000) : null };
    };
    return { week: one("weekly_all", "seven_day"), short: one("session", "five_hour") };
  }
  if (typeof chrome === "undefined") return Object.assign(globalThis.usageTest, { when, byText, byData }); // 시험

  if (globalThis.samusoUsage) return; // 이미 읽는 중
  globalThis.samusoUsage = true;
  try {
    const { rules } = await chrome.storage.local.get("rules"), site = rules && rules.sites[location.hostname], u = site && site.usage;
    if (!u) return;
    const got = u.api ? await ask() : await look();
    if (got && got.week) await chrome.runtime.sendMessage({ type: "sd-usage", provider: site.provider, ...got });

    async function ask() {
      const get = async (path) => { const r = await fetch(path, { signal: AbortSignal.timeout(15000) }); return r.ok ? r.json() : null; };
      let org = (document.cookie.match(/(?:^|;\s*)lastActiveOrg=([\w-]+)/) || [])[1]; // 지금 쓰는 계정의 번호
      if (!org) org = ((await get(u.accounts)) || []).map((o) => o.uuid)[0];
      return org ? byData(await get(u.api.replace("{org}", org))) : null;
    }
    // 사용량 화면을 보고 있으면 그대로 읽고, 아니면 이 탭 안에 보이지 않게 불러 읽고 바로 치운다. 창이나 탭을 새로 열지 않는다
    async function look() {
      const here = new RegExp(u.path).test(location.pathname);
      if (!here && !u.every) return null;
      let f = null;
      if (!here) {
        f = document.createElement("iframe");
        f.inert = true; f.tabIndex = -1; f.setAttribute("aria-hidden", "true");
        f.style.cssText = "position:fixed;left:-3000px;top:0;width:1000px;height:800px;border:0;pointer-events:none";
        f.src = u.page;
        document.body.append(f);
      }
      try {
        for (const end = Date.now() + 60000; Date.now() < end;) {
          await new Promise((r) => setTimeout(r, 1000));
          const doc = f ? f.contentDocument : document, got = doc && doc.body && byText(doc.body.innerText, u, Date.now());
          if (got && got.week) return got;
        }
        return null;
      } finally { if (f) f.remove(); }
    }
  } catch (e) { /* 다음 차례에 다시 읽는다 */ } finally { globalThis.samusoUsage = false; }
})();
