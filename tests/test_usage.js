// 남은 사용량 읽기 시험. 실제 화면에서 본 글로 확인한다.
//     node tests/test_usage.js
const fs = require("fs"), path = require("path"), assert = require("assert");
const at = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8"), sites = JSON.parse(at("extension/rules.json")).sites;
const t = globalThis.usageTest = {};
new Function("chrome", at("extension/usage.js"))(undefined);
const now = new Date(2027, 0, 1, 0, 30).getTime(), sec = (...d) => new Date(...d).getTime() / 1000, gpt = sites["chatgpt.com"].usage, gem = sites["gemini.google.com"].usage;
// 2027-01-01 에 본 ChatGPT 와 Gemini 의 화면
const chatgpt = "사용량\n플랜 사용 한도\nChatGPT와 Codex 전체에서 함께 사용합니다. 더 많이 사용하려면 플랜을 업그레이드하세요.\n주간 사용 한도\n5일 11시간 후 초기화됩니다\n71% 남음\n최근 플랜 사용량\n사용 한도 초기화\n초기화를 사용해 5시간 한도나 주간 한도, 또는 두 한도를 모두 복원합니다.";
assert.deepEqual(t.byText(chatgpt, gpt, now), { week: { left: 71, reset: now / 1000 + (5 * 24 + 11) * 3600 }, short: null });
const gemini = "사용량 한도\nPRO\n방금 업데이트됨\n현재 사용량\ninfo\n27% 사용됨\n오전 2:17에 초기화\n주간 한도\n1월 7일 오전 2:17에 초기화\n3% 사용됨\n업그레이드";
assert.deepEqual(t.byText(gemini, gem, now), { week: { left: 97, reset: sec(2027, 0, 7, 2, 17) }, short: { left: 73, reset: sec(2027, 0, 1, 2, 17) } });
// 짧은 한도도 있는 요금제와 영어 화면
assert.deepEqual(t.byText("5시간 사용 한도\n2시간 10분 후 초기화됩니다\n0% 남음\n주간 사용 한도\n3일 후 초기화됩니다\n40% 남음", gpt, now), { week: { left: 40, reset: now / 1000 + 3 * 86400 }, short: { left: 0, reset: now / 1000 + 7800 } });
assert.deepEqual(t.byText("5 hour usage limit\nResets in 2h 10m\n12% left\nWeekly usage limit\nResets in 5 days 11 hours\n71% left", gpt, now), { week: { left: 71, reset: now / 1000 + 131 * 3600 }, short: { left: 12, reset: now / 1000 + 7800 } });
assert.equal(t.when("Resets Jan 7, 2:17 PM", now), sec(2027, 0, 7, 14, 17)); assert.equal(t.when("오전 12:05에 초기화", now), sec(2027, 0, 2, 0, 5), "지난 시각이면 내일");
assert.equal(t.when("1월 2일 오전 9:00에 초기화", sec(2026, 11, 30) * 1000), sec(2027, 0, 2, 9, 0), "해를 넘김");
// 알아볼 수 없으면 지어내지 않는다
assert.equal(t.byText("주간 사용 한도\n불러오는 중\n사용 내역 보기", gpt, now).week, null); assert.equal(t.byText("주간 사용 한도\n71% 남음\n곧 초기화됩니다", gpt, now).week, null);
assert.equal(t.byText("주간 한도\n5시간\n현재 사용량\n27% 사용됨\n오전 2:17에 초기화", gem, now).week, null, "다른 한도의 숫자를 가져오지 않음");
// Claude: 지금 모양과 예전 모양
const iso = "2027-01-02T00:00:00Z", r = Date.parse(iso) / 1000;
assert.deepEqual(t.byData({ limits: [{ kind: "session", percent: 20, resets_at: iso, scope: null }, { kind: "weekly_scoped", percent: 90, resets_at: iso, scope: { model: {} } }, { kind: "weekly_all", percent: 38, resets_at: iso, scope: null }] }), { week: { left: 62, reset: r }, short: { left: 80, reset: r } });
assert.deepEqual(t.byData({ five_hour: { utilization: 0, resets_at: null }, seven_day: { utilization: 38, resets_at: iso } }), { week: { left: 62, reset: r }, short: { left: 100, reset: null } });
for (const bad of [null, {}, { limits: "x" }, { seven_day: { utilization: "38" } }, { seven_day: { utilization: 38 } }]) assert.equal(t.byData(bad).week, null);
console.log("사용량 시험 통과");
