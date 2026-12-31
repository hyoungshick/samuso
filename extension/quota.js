// 남은 사용량 읽기. 창이나 탭을 새로 열지 않고, 이미 열려 있는 탭에 usage.js 를 넣어 읽는다. 열린 탭이 없으면 다음 차례에 본다.
const usageRules = async () => Object.entries(((await chrome.storage.local.get("rules")).rules || { sites: {} }).sites).filter(([, r]) => r.usage);
const lookUp = (tabId) => chrome.scripting.executeScript({ target: { tabId }, files: ["usage.js"] }).catch(() => {});

async function readUsage() {
  if (!(await getToken())) return;
  const at = (await chrome.storage.local.get("usageAt")).usageAt || {};
  for (const [host, { provider, usage }] of await usageRules()) {
    if (!usage.every || Date.now() - (at[provider] || 0) < usage.every * 60000) continue;
    const tabs = [];
    for (const t of await chrome.tabs.query({ url: "https://" + host + "/*" })) if (inSites(t.url, ["https://" + host + "/*"]) && !t.discarded && t.status === "complete" && !(await isKeeperTab(t.id))) tabs.push(t);
    const tab = tabs.find((t) => !t.active) || tabs[0]; // 보고 있지 않은 탭부터
    if (!tab) continue;
    at[provider] = Date.now(); // 읽지 못해도 같은 간격을 지켜 서비스를 자꾸 두드리지 않는다
    await chrome.storage.local.set({ usageAt: at });
    await lookUp(tab.id);
  }
}
// 사용자가 사용량 화면을 열었으면 그 자리에서 읽는다
async function onUsagePage(tabId, url) {
  let u; try { u = new URL(url); } catch (e) { return; }
  const [, r] = (await usageRules()).find(([host]) => host === u.hostname) || [];
  if (r && r.usage.path && new RegExp(r.usage.path).test(u.pathname)) lookUp(tabId);
}
