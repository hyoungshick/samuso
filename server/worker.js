// AI 사무소 서버. 화면 파일은 그대로 내주고, 나머지는 하나뿐인 Office 가 처리한다.
export { Office } from "./office.js";
export default {
  async fetch(req, env) {
    const path = new URL(req.url).pathname;
    if (path.startsWith("/api/") || path === "/extension.zip" || path === "/rules.json") return env.OFFICE.get(env.OFFICE.idFromName("main")).fetch(req);
    return env.ASSETS.fetch(req);
  },
};
