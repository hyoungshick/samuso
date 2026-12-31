// 사무소에서 확장을 내려받고 감지 규칙과 최신 버전을 알려 줄 수 있게, 배포할 때 서버 코드 안에 넣어 둔다.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
const dir = new URL("./extension/", import.meta.url), read = (name) => readFileSync(new URL(name, dir));
const app = { version: JSON.parse(readFileSync(new URL("./package.json", import.meta.url))).version, built: Date.now() }; // 사무소 버전은 package.json, 업데이트한 때는 배포할 때 저절로
const files = readdirSync(dir).sort().map((name) => ({ name, data: read(name).toString("base64") }));
writeFileSync(new URL("./server/ext.gen.js", import.meta.url), "// build.mjs 가 만든 파일\nexport const VERSION = " + JSON.stringify(JSON.parse(read("manifest.json")).version) + ";\nexport const APP = " + JSON.stringify(app) + ";\nexport const FILES = " + JSON.stringify(files) + ";\n");

// 화면에 직접 적힌 스크립트는 여기서 센 지문과 같을 때만 실행되게 한다. 바깥에서 끼어든 스크립트는 브라우저가 막는다.
import { createHash } from "node:crypto";
const web = new URL("./web/", import.meta.url), marks = [];
for (const name of readdirSync(web).filter((n) => n.endsWith(".html")).sort())
  for (const [, code] of readFileSync(new URL(name, web), "utf8").matchAll(/<script>([\s\S]*?)<\/script>/g)) marks.push("'sha256-" + createHash("sha256").update(code).digest("base64") + "'");
const headers = new URL("_headers", web), was = readFileSync(headers, "utf8"), now = was.replace(/script-src [^;]*/, "script-src 'self' " + marks.join(" "));
if (now !== was) writeFileSync(headers, now); // 그대로면 건드리지 않는다. wrangler dev 가 파일이 바뀐 줄 알고 되풀이하지 않게
