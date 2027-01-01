// AI 사무소 화면에서 대화를 누르면 이미 열려 있는 탭으로 옮겨 가게 확장에 넘긴다.
// 확장이 없거나 갱신되어 이 스크립트가 끊겼으면 아무것도 막지 않으므로, 링크가 평소처럼 새 탭으로 열린다.
(() => {
  if (globalThis.samusoLink) return; // 이미 일하고 있다
  globalThis.samusoLink = true;
  const onClick = (e) => {
    if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return; // Ctrl 클릭 등은 새 탭 그대로
    const a = e.target.closest && e.target.closest("a[data-samuso-conv]");
    if (!a) return;
    try {
      chrome.runtime.sendMessage({ type: "sd-open", url: a.href, fresh: a.dataset.samusoConv === "new" }).catch(() => window.open(a.href, "_blank", "noopener")); // 확장이 받지 못하면 평소처럼 새 탭으로
      e.preventDefault();
    } catch (err) {
      document.removeEventListener("click", onClick, true);
    }
  };
  document.addEventListener("click", onClick, true);

  // AI 사무소 화면의 물음을 확장에 전하고 답을 돌려준다. 이 화면이 정말 AI 사무소인지는 확장이 다시 확인한다.
  const onAsk = async (e) => {
    if (e.source !== window || e.origin !== location.origin || !e.data || !["hello", "connect", "reload"].includes(e.data.samuso)) return;
    try {
      const data = await chrome.runtime.sendMessage({ type: "sd-page", what: e.data.samuso, token: e.data.token });
      window.postMessage({ samusoReply: e.data.id, data }, location.origin);
    } catch (err) {
      window.removeEventListener("message", onAsk);
    }
  };
  window.addEventListener("message", onAsk);
  window.postMessage({ samusoReady: true }, location.origin); // 화면이 먼저 떠 있었으면 이 말을 듣고 연결한다
})();
