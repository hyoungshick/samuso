const enc = new TextEncoder();
export const now = () => Date.now() / 1000;
export const bytes = (n) => crypto.getRandomValues(new Uint8Array(n));
export const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
export const sha = async (t) => hex(await crypto.subtle.digest("SHA-256", enc.encode(t)));
export const b64u = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const unb64u = (s) => Uint8Array.from(atob(String(s).replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
export const one = (s, n) => String(s ?? "").split(/\s+/).filter(Boolean).join(" ").slice(0, n); // 공백을 정리한 한 줄
export class ApiError extends Error { constructor(m, status = 400) { super(m); this.status = status; } }

// ---- 압축 파일 (압축하지 않고 묶기만 한다)
const TABLE = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = TABLE[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
export function zip(files) { // [{ name, data: Uint8Array }]
  const parts = [], dir = [];
  let at = 0;
  const rec = (len, fill) => { const b = new Uint8Array(len); fill(new DataView(b.buffer)); return b; };
  for (const f of files) {
    const name = enc.encode(f.name), sum = crc(f.data), n = f.data.length;
    const common = (v, o) => { v.setUint16(o, 20, true); v.setUint16(o + 2, 0x800, true); v.setUint16(o + 8, 0x5b21, true); v.setUint32(o + 10, sum, true); v.setUint32(o + 14, n, true); v.setUint32(o + 18, n, true); v.setUint16(o + 22, name.length, true); };
    const head = rec(30, (v) => { v.setUint32(0, 0x04034b50, true); common(v, 4); });
    dir.push(rec(46, (v) => { v.setUint32(0, 0x02014b50, true); v.setUint16(4, 20, true); common(v, 6); v.setUint32(42, at, true); }), name);
    parts.push(head, name, f.data);
    at += 30 + name.length + n;
  }
  const size = dir.reduce((s, x) => s + x.length, 0);
  return new Blob([...parts, ...dir, rec(22, (v) => { v.setUint32(0, 0x06054b50, true); v.setUint16(8, files.length, true); v.setUint16(10, files.length, true); v.setUint32(12, size, true); v.setUint32(16, at, true); })]);
}

// ---- 알림 보내기 (Web Push, RFC 8291 과 8292)
const EC = { name: "ECDH", namedCurve: "P-256" }, DSA = { name: "ECDSA", namedCurve: "P-256" };
export async function newVapid() {
  const k = await crypto.subtle.generateKey(DSA, true, ["sign", "verify"]);
  return { jwk: await crypto.subtle.exportKey("jwk", k.privateKey), pub: b64u(await crypto.subtle.exportKey("raw", k.publicKey)) };
}
const cat = (...a) => { const o = new Uint8Array(a.reduce((s, x) => s + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
async function hkdf(salt, key, info, len) {
  const k = await crypto.subtle.importKey("raw", key, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, k, len * 8));
}
async function seal(sub, text) {
  const them = unb64u(sub.p256dh), me = await crypto.subtle.generateKey(EC, true, ["deriveBits"]);
  const mine = new Uint8Array(await crypto.subtle.exportKey("raw", me.publicKey));
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: await crypto.subtle.importKey("raw", them, EC, false, []) }, me.privateKey, 256));
  const ikm = await hkdf(unb64u(sub.auth), shared, cat(enc.encode("WebPush: info\0"), them, mine), 32), salt = bytes(16);
  const key = await crypto.subtle.importKey("raw", await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["encrypt"]);
  const iv = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, cat(enc.encode(text), new Uint8Array([2]))));
  return cat(salt, new Uint8Array([0, 0, 16, 0, mine.length]), mine, body);
}
/** 알림 서버의 답(201 은 접수, 404 와 410 은 그 기기가 더는 받지 않음)을 돌려준다 */
export async function push(vapid, sub, payload, subject) {
  const seg = (o) => b64u(enc.encode(JSON.stringify(o)));
  const head = seg({ typ: "JWT", alg: "ES256" }) + "." + seg({ aud: new URL(sub.endpoint).origin, exp: Math.floor(now()) + 43200, sub: subject });
  const key = await crypto.subtle.importKey("jwk", vapid.jwk, DSA, false, ["sign"]);
  const sig = b64u(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(head)));
  const r = await fetch(sub.endpoint, {
    method: "POST", redirect: "manual", body: await seal(sub, JSON.stringify(payload)),
    headers: { TTL: "86400", Urgency: "high", "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", Authorization: `vapid t=${head}.${sig}, k=${vapid.pub}` },
  });
  await r.body?.cancel();
  if (!r.ok) console.log("push " + r.status);
  return r.status;
}
