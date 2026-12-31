// 서버 공용 도구 시험: 문자열 정리, base64url, SHA-256, ZIP 묶기, Web Push 암호화·서명
//     node tests/test_util.mjs
import assert from "node:assert";
import { webcrypto } from "node:crypto";
if (!globalThis.crypto) globalThis.crypto = webcrypto;

const { b64u, bytes, newVapid, one, push, sha, unb64u, zip } = await import("../server/util.mjs");
const enc = new TextEncoder(), S = globalThis.crypto.subtle;

// 1. 공백 정리, base64url, 해시
assert.equal(one("  안녕\n\t  세상   ", 20), "안녕 세상");
assert.equal(one("abcdef", 3), "abc");
assert.equal(one(null, 10), "");
const raw = bytes(33);
assert.deepEqual(unb64u(b64u(raw)), raw);
assert.equal(await sha("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");

// 2. ZIP 묶기: 로컬 헤더, 중앙 디렉터리, EOCD, UTF-8 파일명 검증
const blob = zip([
  { name: "samuso-extension/hello.txt", data: enc.encode("안녕하세요") },
  { name: "samuso-extension/empty.txt", data: new Uint8Array(0) },
]);
const buf = new Uint8Array(await blob.arrayBuffer()), dv = new DataView(buf.buffer);
assert.equal(dv.getUint32(0, true), 0x04034b50, "PKZIP 로컬 헤더");
assert.equal(dv.getUint32(buf.length - 22, true), 0x06054b50, "PKZIP EOCD");
assert.equal(dv.getUint16(buf.length - 12, true), 2, "파일 개수 2");
assert(Buffer.from(buf).toString("utf8").includes("안녕하세요"));

// 3. VAPID 키 생성 + Web Push 암호화/복호화 + ES256 서명 검증
const vapid = await newVapid();
assert.equal(unb64u(vapid.pub).length, 65);
const recv = await S.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
const auth = bytes(16);
const sub = { endpoint: "https://push.example/send/1", p256dh: b64u(await S.exportKey("raw", recv.publicKey)), auth: b64u(auth) };
let sent = null;
const origFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => { sent = { url, init }; return { ok: true, status: 201, body: { cancel: async () => {} } }; };
try {
  const status = await push(vapid, sub, { title: "AI 사무소", body: "완료", id: 7 }, "https://github.com/hyoungshick/ai-samuso");
  assert.equal(status, 201);
} finally {
  globalThis.fetch = origFetch;
}
// VAPID JWT 서명 검증
const [, jwt, pub] = sent.init.headers.Authorization.match(/^vapid t=(.+), k=(.+)$/), [h, p, sig] = jwt.split(".");
assert.equal(pub, vapid.pub);
assert.equal(JSON.parse(Buffer.from(p, "base64url")).aud, "https://push.example");
assert(await S.verify({ name: "ECDSA", hash: "SHA-256" }, await S.importKey("raw", unb64u(pub), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]), unb64u(sig), enc.encode(h + "." + p)));

// RFC 8291 복호화 검증
const body = Buffer.from(sent.init.body);
const salt = body.subarray(0, 16), n = body[20], theirs = body.subarray(21, 21 + n), data = body.subarray(21 + n);
const mine = new Uint8Array(await S.exportKey("raw", recv.publicKey));
const hk = async (s, k, info, len) => new Uint8Array(await S.deriveBits({ name: "HKDF", hash: "SHA-256", salt: s, info }, await S.importKey("raw", k, "HKDF", false, ["deriveBits"]), len * 8));
const shared = await S.deriveBits({ name: "ECDH", public: await S.importKey("raw", theirs, { name: "ECDH", namedCurve: "P-256" }, false, []) }, recv.privateKey, 256);
const ikm = await hk(auth, shared, Buffer.concat([enc.encode("WebPush: info\0"), mine, theirs]), 32);
const aesKey = await S.importKey("raw", await hk(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["decrypt"]);
const plain = Buffer.from(await S.decrypt({ name: "AES-GCM", iv: await hk(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12) }, aesKey, data));
assert.equal(plain.at(-1), 2);
assert.deepEqual(JSON.parse(plain.subarray(0, -1)), { title: "AI 사무소", body: "완료", id: 7 });

console.log("유틸 시험 통과");
