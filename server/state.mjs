// 대화의 상태를 바꾸는 판단은 모두 여기서 한다. 저장소도 시계도 건드리지 않고, 지금 줄과 보고를 받아 무엇을 바꿀지만 돌려준다.
// 상태: running(일하는 중) done(끝남) closed(끝을 못 봄) deleted(서비스에서 지움)
export const STATES = ["running", "done", "closed", "title", "deleted", "missed"];
const LATE = 20;    // 다른 기기의 늦은 "일하는 중"을 믿지 않는 시간(초)
const STALE = 600;  // 목록만 보고 말하는 예전 확장의 "일하는 중"을 믿지 않는 시간(초)

const start = (t, dev) => ({ state: "running", started_at: t, updated_at: t, finished_at: null, unread: 0, archived: 0, error: null, dev });
const end = (state, t, unread) => ({ state, finished_at: t, updated_at: t, unread: unread ? 1 : 0, listed: 0 });

/**
 * s: 지금 줄, ev: 보고, at: { t 지금, dev 알린 기기, created 방금 만든 줄, byList 목록이 알림, minSeconds 이보다 짧은 일은 알리지 않음 }
 * 돌려주는 값: { fields 바꿀 칸, notify 알릴까, why 상태를 바꾸지 않은 까닭, doubt 믿지 않는 보고라 이름도 받지 않음 }
 */
export function decide(s, ev, { t, dev, created = false, byList = false, minSeconds = 0 }) {
  const running = s.state === "running", since = t - (s.finished_at || 0), late = Math.min(Math.max(Number(ev.late) || 0, 0), 7 * 86400), at = t - late, no = (why, doubt = false) => ({ fields: {}, notify: false, why, doubt });
  if (!created && ev.state === "running" && !running) {
    // 같은 대화를 여러 PC가 함께 지켜본다. 늦게 갱신된 다른 PC가 방금 끝난 대화를 되살리지 못하게 한다
    if (s.dev !== dev && since < LATE) return no("다른 기기의 늦은 보고", true);
    // 확장 0.13.0 까지의 지켜보기는 Claude 목록만 보고 알렸다. seen: 들어가서 직접 보았다
    if (s.provider === "claude" && !byList && !("icon" in ev) && !ev.seen && since < STALE) return no("목록만 본 보고", true);
  }
  if (ev.state === "closed" && !created && s.dev != null && s.dev !== dev) return no("다른 기기가 보고 있음", true);
  switch (ev.state) {
    case "running": return { fields: created || !running ? start(t, dev) : {}, notify: false };
    case "done":
      if (!running) return no("이미 끝남");
      if (late && s.started_at > at) return no("그 뒤에 다시 시킨 일"); // late: 연결이 끊겨 늦게 전해진 만큼(초)
      return { fields: end("done", at, !ev.watching), notify: !ev.watching && (created || at - (s.started_at || at) >= minSeconds) };
    case "missed": // 다른 기기에서 시킨 일이 지켜보기 사이에 끝났다. 그사이 이미 알던 끝남이면 넘어간다
      if (s.state === "deleted") return no("삭제된 대화");
      if (running || (s.finished_at || 0) >= Number(ev.since || 0) - 60) return no("이미 아는 끝남");
      return { fields: { ...end("done", t, true), started_at: t, archived: 0 }, notify: true };
    case "closed": return running ? { fields: end("closed", t, true), notify: false } : no("일하는 중이 아님");
    case "deleted": return { fields: { state: "deleted", finished_at: t, unread: 0, archived: 1, listed: 0 }, notify: false }; // 되돌릴 수 있게 지우지 않고 끝낸 대화로 옮긴다
    default: return { fields: {}, notify: false };
  }
}
