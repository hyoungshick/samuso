// 모두가 함께 쓰는 것. 무엇도 끝없이 기다리지 않게 하는 일을 여기서 맡는다.
const SITES = ["https://claude.ai/*", "https://chatgpt.com/*", "https://gemini.google.com/*"];
// 이 PC에서 돌리는 로컬 LLM 의 화면(Open WebUI). 주소가 사람마다 달라, 확장 창에서 연결한 곳(origin)만 적어 둔다
const getLocals = async () => (await chrome.storage.local.get("locals")).locals || [];
const sites = async () => [...SITES, ...(await getLocals()).map((o) => o + "/*")];
const inSites = (url, list) => list.some((s) => String(url || "").startsWith(s.slice(0, -1)));
const VERSION = chrome.runtime.getManifest().version;
const TELL_MS = 4000;    // 탭의 답을 기다리는 시간. 멈춰 있는 탭은 답하지 않는다
const SERIAL_MS = 45000; // 한 가지 일이 이보다 오래 걸리면 뒤의 일을 먼저 한다

const within = (promise, ms, otherwise) => {
  let timer;
  return Promise.race([promise, new Promise((done) => { timer = setTimeout(() => done(otherwise), ms); })]).finally(() => clearTimeout(timer));
};
// 탭에 묻는다. 답이 없거나 늦으면 undefined
const tell = (tabId, msg, ms = TELL_MS) => within(Promise.resolve().then(() => chrome.tabs.sendMessage(tabId, msg)).catch(() => undefined), ms);

// 탭 기록은 한 번에 하나씩만 고친다. 하나가 실패하거나 멈춰도 다음 일은 이어진다
let chain = Promise.resolve();
function serial(work) {
  const run = chain.then(work).catch((e) => console.warn("처리하지 못한 일", e));
  chain = within(run, SERIAL_MS);
  return run;
}
// 확장은 쉬다가 깨어날 때마다 처음부터 읽힌다. 이미 맞춰 둔 시계는 건드리지 않아야 제때 울린다.
async function every(name, first, period) {
  if (!(await chrome.alarms.get(name))) chrome.alarms.create(name, { delayInMinutes: first, periodInMinutes: period });
}
const inject = (tabId) => chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] }).catch(() => {});
