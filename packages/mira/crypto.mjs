// crypto.mjs — reproduce Mira's relay request signature (mrs-sig-v2).
//
// Mira signs every cloud-route request with the device key it minted at
// install time. The signing core is a WebAssembly module embedded in
// server-main.cjs; tools/crypto-core.wasm is that module extracted verbatim.
//
//   node crypto.mjs <data-dir>     # self-test: print the device id and a signature
import { readFileSync } from "node:fs"
import { createDecipheriv, createHash, createPrivateKey, createPublicKey, randomBytes } from "node:crypto"
import { join } from "node:path"

const VERSION = "0.0.881"

let cached = null
function core() {
  if (cached) return cached
  const wasm = readFileSync(new URL("./crypto-core.wasm", import.meta.url))
  cached = new WebAssembly.Instance(new WebAssembly.Module(wasm), {}).exports
  return cached
}

function alloc(bytes) {
  const e = core()
  const ptr = e.cc_alloc(bytes.length)
  new Uint8Array(e.memory.buffer).set(bytes, ptr)
  return [ptr, bytes.length]
}

function take(ret) {
  const e = core()
  const ptr = Number(ret >> 32n)
  const len = Number(ret & 0xffffffffn)
  if (!ptr) return null
  const out = Buffer.from(new Uint8Array(e.memory.buffer, ptr, len))
  e.cc_free(ptr, len)
  return out
}

// cc_sign(seed, canonical, meta, body) → detached signature bytes.
export function ccSign(seed, canonical, metaStr, body) {
  const e = core()
  const parts = [alloc(Buffer.from(seed)), alloc(Buffer.from(canonical, "utf8")), alloc(Buffer.from(metaStr, "utf8")), alloc(body)]
  try {
    return take(e.cc_sign(...parts.flat()))
  } finally {
    for (const p of parts) e.cc_free(p[0], p[1])
  }
}

const noNul = (s) => {
  if (String(s).includes("\0")) throw new Error("signature field contains NUL")
  return String(s)
}

export function canonicalString(fields) {
  return [fields.method, fields.path, fields.ts, fields.nonce, fields.deviceId, fields.clientVersion, fields.credential ?? ""].map(noNul).join("\0")
}

export function metaString(meta) {
  const out = []
  for (const [k, v] of Object.entries(meta ?? {})) {
    if (v == null || v === "") continue
    out.push(noNul(k), noNul(v))
  }
  return out.join("\0")
}

// deviceFromPem is WSs(): the Ed25519 seed plus the id Mira derives from the
// public key, which is what the relay knows this install by.
export function deviceFromPem(pem) {
  const priv = createPrivateKey(pem)
  const publicKeyB64 = createPublicKey(priv).export({ format: "der", type: "spki" }).toString("base64")
  const jwk = priv.export({ format: "jwk" })
  const seed = Buffer.from(jwk.d, "base64url")
  if (seed.length !== 32) throw new Error("device key has no usable 32-byte Ed25519 seed")
  return {
    deviceId: createHash("sha256").update(publicKeyB64).digest("base64url").slice(0, 22),
    publicKeyB64,
    seed,
  }
}

export function signHeaders(dev, { method, path, body, credential, meta, version = VERSION }) {
  const ts = String(Date.now())
  const nonce = randomBytes(12).toString("base64url")
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body ?? "", "utf8")
  const sig = ccSign(dev.seed, canonicalString({ method, path, ts, nonce, deviceId: dev.deviceId, clientVersion: version, credential }), metaString(meta), buf)
  if (!sig) throw new Error("crypto-core could not sign the relay request")
  const headers = {
    "x-mirasim-device": dev.deviceId,
    "x-mirasim-ts": ts,
    "x-mirasim-nonce": nonce,
    "x-mirasim-sig": sig.toString("base64url"),
  }
  if (version) headers["x-mirasim-client"] = version
  return headers
}

// cc_seal(sealPub, ephemeralPriv, iv, meta, aad) → sealed relay-metadata blob.
export function ccSeal(sealPub, ephPriv, iv, meta, aad) {
  const e = core()
  const parts = [alloc(sealPub), alloc(ephPriv), alloc(iv), alloc(meta), alloc(aad)]
  try {
    return take(e.cc_seal(...parts.flat()))
  } finally {
    for (const p of parts) e.cc_free(p[0], p[1])
  }
}

// sealKey reads the relay seal public key (32 bytes) out of the Mira bundle.
export function sealKey(bundle = process.env.MIRA_BUNDLE || "C:\\Users\\fw\\AppData\\Local\\Programs\\Mira\\resources\\server-main.cjs") {
  const src = readFileSync(bundle, "utf8")
  const m = /vwl="([A-Za-z0-9+/]{40,48}={0,2})"/.exec(src)
  if (!m) throw new Error("could not find the relay seal public key in the Mira bundle")
  const key = Buffer.from(m[1], "base64")
  if (key.length !== 32) throw new Error(`relay seal public key is ${key.length} bytes, expected 32`)
  return key
}

const SEALED = new Set(["x-mirasim-device", "x-mirasim-ts", "x-mirasim-nonce", "x-mirasim-sig"])
const isSealed = (name) => {
  const n = name.toLowerCase()
  return n.startsWith("x-mirasim-") && n !== "x-mirasim-client" && n !== "x-mirasim-enc"
}

// sealHeaders is GSs(): move every x-mirasim-* signing header into one
// x-mirasim-enc blob so the relay sees a sealed leg instead of plaintext proof.
// The AAD is "mrs-seal-v1\n<METHOD>\n<PATH>" — GSs(k2, method, path).
// Accepts a plain object or a Headers instance.
export function sealHeaders(headers, method, path, key = sealKey()) {
  const isH = typeof headers?.forEach === "function" && typeof headers?.get === "function"
  const all = []
  if (isH) headers.forEach((_v, k) => all.push(k))
  else all.push(...Object.keys(headers))
  const picked = all.filter(isSealed)
  if (!picked.length) return headers
  const get = (n) => (isH ? headers.get(n) : headers[n])
  const set = (n, v) => (isH ? headers.set(n, v) : (headers[n] = v))
  const del = (n) => (isH ? headers.delete(n) : delete headers[n])
  const meta = {}
  for (const n of picked) meta[n] = get(n)
  const aad = Buffer.from(`mrs-seal-v1\n${String(method).toUpperCase()}\n${path}`, "utf8")
  const blob = ccSeal(key, randomBytes(32), randomBytes(12), Buffer.from(JSON.stringify(meta), "utf8"), aad)
  if (!blob) throw new Error("crypto-core could not seal the relay metadata")
  set("x-mirasim-enc", blob.toString("base64url"))
  for (const n of picked) if (SEALED.has(n.toLowerCase())) del(n)
  return headers
}

// mrs1 opens the sealed blobs in setting.json with the 32-byte master key.
export function mrs1(blob, key) {
  const raw = Buffer.from(String(blob).slice(5), "base64")
  const d = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12))
  d.setAuthTag(raw.subarray(12, 28))
  return Buffer.concat([d.update(raw.subarray(28)), d.final()])
}

// deviceFromHome reads setting.json + secret.key the way Mira does.
export function deviceFromHome(home, masterKey) {
  const cfg = JSON.parse(readFileSync(join(home, "setting.json"), "utf8").replace(/^\uFEFF/, ""))
  const sealed = cfg?.device?.privateKey
  if (!sealed) throw new Error(`${home}/setting.json has no device.privateKey`)
  const pem = mrs1(sealed, masterKey).toString("utf8")
  return { device: deviceFromPem(pem), deviceId: cfg?.device?.deviceId ?? null, userId: cfg?.auth?.userId ?? null }
}

if (/(?:sign|crypto)\.mjs$/.test(process.argv[1] || "")) {
  const home = process.argv[2]
  if (!home) {
    console.log("usage: node crypto.mjs <mira data dir>")
    process.exit(1)
  }
  const { execFileSync } = await import("node:child_process")
  const hex = execFileSync("powershell", ["-NoProfile", "-Command",
    `$s = ((Get-Content '${join(home, "secret.key")}' -Raw) -replace '\\s','') | ConvertTo-SecureString; ` +
    `$p = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s); ` +
    `[Runtime.InteropServices.Marshal]::PtrToStringBSTR($p)`], { encoding: "utf8" }).trim()
  const key = Buffer.from(hex.replace(/\0/g, "").trim(), "hex")
  const { device, userId } = deviceFromHome(home, key)
  console.log("userId   ", userId)
  console.log("deviceId ", device.deviceId)
  console.log("publicKey", device.publicKeyB64.slice(0, 40) + "…")
  const h = signHeaders(device, { method: "POST", path: "/v1/messages", body: Buffer.from('{"model":"claude-haiku-5-5"}'), credential: "<token>" })
  console.log("headers  ", JSON.stringify({ ...h, "x-mirasim-sig": h["x-mirasim-sig"].slice(0, 22) + "…" }, null, 1))
}
