// 상태 판단 시험. 무작위 보고를 많이 넣어도 지켜져야 하는 것을 확인한다.
//     node tests/test_state.mjs
import assert from "node:assert";
import { decide, STATES } from "../server/state.mjs";
let seed = 7; const rnd = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n; // 늘 같은 순서로 돌게
const line = (o = {}) => ({ provider: "claude", state: "running", started_at: 1, finished_at: null, unread: 0, archived: 0, dev: 1, listed: 0, ...o });
const go = (s, ev, at) => { const r = decide(s, ev, { minSeconds: 15, ...at }); return [{ ...s, ...r.fields }, r]; };

// 정해진 경우
let [s, r] = go(line(), { state: "done" }, { t: 100, dev: 1 }); assert.deepEqual([s.state, s.unread, r.notify], ["done", 1, true]);
[s, r] = go(line(), { state: "done", watching: true }, { t: 100, dev: 1 }); assert.deepEqual([s.unread, r.notify], [0, false], "보고 있으면 알리지 않음");
[s, r] = go(line(), { state: "done" }, { t: 5, dev: 1 }); assert.equal(r.notify, false, "아주 짧은 일은 알리지 않음");
const done = line({ state: "done", finished_at: 100 });
assert.equal(go(done, { state: "running", icon: "" }, { t: 110, dev: 2 })[0].state, "done", "다른 기기의 늦은 보고"); assert.equal(go(done, { state: "running", icon: "" }, { t: 110, dev: 1 })[0].state, "running");
assert.equal(go(done, { state: "running", icon: "" }, { t: 130, dev: 2 })[0].state, "running");
assert.equal(go(done, { state: "running" }, { t: 400, dev: 1 })[0].state, "done", "목록만 본 보고"); assert.equal(go(done, { state: "running", seen: true }, { t: 400, dev: 1 })[0].state, "running");
assert.equal(go(line(), { state: "closed" }, { t: 50, dev: 2 })[0].state, "running"); assert.equal(go(line({ dev: null }), { state: "closed" }, { t: 50, dev: 2 })[0].state, "closed", "맡은 기기가 없으면 받아들임");
assert.equal(go(done, { state: "missed", since: 90 }, { t: 200, dev: 2 })[1].notify, false); assert.equal(go(done, { state: "missed", since: 300 }, { t: 400, dev: 2 })[1].notify, true);
assert.equal(go(line({ state: "deleted", finished_at: 100, archived: 1 }), { state: "missed", since: 300 }, { t: 400, dev: 2 })[0].state, "deleted", "삭제된 대화는 missed 로 되살아나지 않음");

// 무작위: 어떤 순서로 와도 앞뒤가 맞는 줄만 남는다
for (let round = 0; round < 3000; round++) {
  s = line({ state: ["running", "done", "closed"][rnd(3)], provider: ["claude", "gemini"][rnd(2)] }); if (s.state !== "running") s.finished_at = 0;
  for (let t = 1, i = 0; i < 40; i++, t += rnd(60)) {
    const ev = { state: STATES[rnd(STATES.length)], ...(rnd(2) ? { icon: "" } : {}), ...(rnd(4) ? {} : { seen: true }), ...(rnd(4) ? {} : { watching: true }), since: t - rnd(200) }, was = s, dev = 1 + rnd(3);
    [s, r] = go(s, ev, { t, dev, byList: !rnd(3) });
    const why = JSON.stringify([was, ev, s]);
    assert(["running", "done", "closed", "deleted"].includes(s.state), why);
    assert.equal(s.state === "running", s.finished_at == null, "일하는 중이면 끝난 때가 없고, 끝났으면 있다 " + why);
    assert(!(s.state === "running" && s.unread), "일하는 중인 것은 새 결과가 아니다 " + why);
    if (ev.state === "done") assert.notEqual(s.state, "running", "끝났다는 보고를 받고도 일하는 중으로 남지 않는다 " + why);
    if (r.notify) assert(s.state === "done" && was.state + ev.state !== "donedone", "끝난 것만, 한 번만 알린다 " + why);
    if (r.why) assert.deepEqual(r.fields, {}, "까닭이 있으면 아무것도 바꾸지 않는다 " + why);
  }
}
console.log("상태 시험 통과");
