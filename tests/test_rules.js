// 감지 규칙 시험. 실제 화면에서 본 이름들이 맞게 갈리는지 확인한다.
//     node tests/test_rules.js
const fs = require("fs"), path = require("path"), assert = require("assert");
const file = JSON.parse(fs.readFileSync(path.join(__dirname, "../extension/rules.json"), "utf8")), re = (s) => new RegExp(s, "i"), stop = re(file.stop);
const rules = Object.fromEntries(Object.entries(file.sites).map(([k, r]) => { re(r.conv); re(r.strip); return [k, { listBusy: re(r.listBusy) }]; }));
for (const s of ["응답 중지", "대답 생성 중지", "대답 중지", "생성 중지", "답변 중단", "중지", "Stop response", "Stop generating", "Stop streaming", "Stop answering", "Stop"]) assert(stop.test(s), s);
for (const s of ["음성 입력 중지", "녹음 중지", "Stop recording", "Stop dictation", "대답 복사", "대답이 마음에 들어요", "프롬프트 수정", "Send message"]) assert(!stop.test(s), s);
assert(rules["gemini.google.com"].listBusy.test("진행 중") && rules["claude.ai"].listBusy.test("실행 중") && rules["chatgpt.com"].listBusy.test("작업 중"));
assert(!rules["chatgpt.com"].listBusy.test("고정된 채팅 채팅 고정 해제 채팅 액션"));
assert(!rules["gemini.google.com"].listBusy.test("옵션 더보기"));
const conv = (h, u) => (u.match(re(file.sites[h].conv)) || [])[1];
assert.equal(conv("gemini.google.com", "/gem/coding-partner/550ab585be055ded"), conv("gemini.google.com", "/u/1/app/550ab585be055ded")); // 어느 주소로 열어도 같은 대화
assert.equal(conv("gemini.google.com", "/gem/550ab585be05"), undefined);
const local = file.local; // 로컬 LLM (Open WebUI)
assert.equal("/c/d05e23c8-f59f-43f5-8cb4-5fd21c670e8f".match(re(local.conv))[1], "d05e23c8-f59f-43f5-8cb4-5fd21c670e8f");
for (const [t, want] of [["회의록 요약 / Open WebUI", "회의록 요약"], ["회의록 요약 • Open WebUI", "회의록 요약"], ["A/B 시험 / 우리 연구실 (Open WebUI)", "A/B 시험"]]) assert.equal(t.replace(re(local.strip), ""), want);
assert(stop.test("정지") && !stop.test("음성 정지"));
// 화면에 직접 적힌 스크립트의 지문이 정책과 맞는지. 어긋나면 화면이 열리지 않는다 (node build.mjs 로 맞춘다)
const web = path.join(__dirname, "../web"), policy = fs.readFileSync(path.join(web, "_headers"), "utf8");
for (const f of fs.readdirSync(web).filter((n) => n.endsWith(".html"))) {
  const html = fs.readFileSync(path.join(web, f), "utf8"); assert(!/\son[a-z]+=["']/.test(html.replace(/<script>[\s\S]*?<\/script>/g, "")), f + ": 태그에 적은 스크립트는 막힌다");
  for (const [, code] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) assert(policy.includes(require("crypto").createHash("sha256").update(code).digest("base64")), f + ": 지문이 다름. node build.mjs 를 돌리세요");
}
assert(!/script-src[^;]*unsafe/.test(policy));
console.log("규칙 시험 통과");
