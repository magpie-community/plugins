// Accounts brought in from a file (magpie's auth.import): a Trae export of
// accounts ({ accounts: [{ name, token, refreshToken, enabled, cookies }] }),
// a list or one account object, or magpie's own plugin-auth.json entries.
// Each account gets a fresh device and its ECDSA P-256 key pair, as a browser
// sign-in makes them: a token that still lives is bound to that device at
// /trae/api/v3/oauth/ExchangeToken (what signedIn does), and a token that has
// run out is renewed first. An account Trae refuses is a failed result with
// Trae's words; one the file marks disabled, or whose cookies belong to the
// other realm, is not sent anywhere.
import "./nonet.mjs"
import { afterEach, expect, test } from "bun:test"
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto"
import { TraeCNAuthPlugin, TraeGlobalAuthPlugin } from "./index.mjs"
import { fakeTrae, json, jwtOf } from "./fake.mjs"

let f
afterEach(() => f?.close())

const nowSec = () => Math.floor(Date.now() / 1000)
const DAY_MS = 24 * 3600_000
// a Cloud-IDE-JWT as Trae issues it: the user id under data.id, exp in seconds
const cloudJwt = (uid, expSec) => jwtOf({ data: { id: uid, source: "refresh_token", source_id: "s".repeat(61), tenant_id: "7o2d894p7dr0o4", type: "user" }, exp: expSec, iat: expSec - 14 * 86400 })

const authOf = async (plugin) => (await plugin({ client: {} })).auth
const cn = () => authOf(TraeCNAuthPlugin)

// the answer boundExchange gives for a sign-in it took: a new pair, bound to
// the device the proof was signed with
const boundAnswer = (uid, refresh = "r-new") => json({ Result: { Token: cloudJwt(uid, nowSec() + 14 * 86400), RefreshToken: refresh, TokenExpireAt: Date.now() + 14 * DAY_MS, RefreshExpireAt: Date.now() + 180 * DAY_MS } })
// the answer the older /cloudide/… exchange gives: a pair and the account
const exchangeAnswer = (uid, name, refresh = "r-exchanged") => json({ Result: { Token: cloudJwt(uid, nowSec() + 14 * 86400), RefreshToken: refresh, TokenExpireAt: Date.now() + 14 * DAY_MS, RefreshExpireAt: Date.now() + 180 * DAY_MS, UserInfo: JSON.stringify({ UserID: uid, ScreenName: name }) } })
const refused = (status = 400) => () => json({ error: { code: 10101, message: "refresh token expired" } }, status)

test("auth.import is there, with its wording and same() by uid", async () => {
  for (const plugin of [TraeCNAuthPlugin, TraeGlobalAuthPlugin]) {
    const auth = await authOf(plugin)
    expect(typeof auth.import).toBe("function")
    expect(auth.importFrom).toContain("refreshToken")
    for (const lang of ["zh", "zh-TW", "ja", "de"]) expect(auth.importFroms[lang]).toContain("refreshToken")
    // the browser sign-ins are still the methods offered
    expect(auth.methods.map((m) => m.type)).toEqual(["oauth", "oauth"])
  }
  const auth = await cn()
  expect(auth.same({ uid: "1" }, { uid: "1" })).toBe(true)
  expect(auth.same({ uid: "1" }, { uid: "2" })).toBe(false)
  expect(auth.same({ accountId: "a" }, { uid: "2" })).toBeUndefined()
  // a personal account and an enterprise seat, or two tenants' seats, of one
  // id aren't said to be one account
  const seat = (tenant) => jwtOf({ data: { id: "1", scope: "saas", tenant_id: tenant }, exp: nowSec() + 86400 })
  expect(auth.same({ uid: "1", access: cloudJwt("1", nowSec() + 86400) }, { uid: "1", access: seat("tob_a") })).toBeUndefined()
  expect(auth.same({ uid: "1", access: seat("tob_a") }, { uid: "1", access: seat("tob_b") })).toBeUndefined()
  expect(auth.same({ uid: "1", access: seat("tob_a") }, { uid: "1", access: seat("tob_a") })).toBe(true)
})

test("a live token is bound to a fresh device and saved as a browser sign-in is", async () => {
  f = fakeTrae()
  const uid = "4307209795679651"
  const original = cloudJwt(uid, nowSec() + 13 * 86400)
  f.route("POST /trae/api/v3/oauth/ExchangeToken", () => boundAnswer(uid))
  const auth = await cn()
  const file = { accounts: [{
    name: "账号516", token: original, refreshToken: "r-file", deviceId: "", machineId: "", enabled: true,
    cookies: [{ name: "X-Cloudide-Session", value: "v", host_key: ".trae.cn", path: "/" }, { name: "gfkadpd", value: "v", host_key: "www.trae.cn", path: "/" }],
  }] }
  const got = await auth.import([JSON.stringify(file)])
  expect(Array.isArray(got)).toBe(true)
  expect(got.length).toBe(1)
  const a = got[0]
  expect(a.type).toBe("success")
  expect(a.accountId).toBe("账号516")
  expect(a.uid).toBe(uid)
  // the pair Trae gave for the fresh device, not the file's
  expect(a.access).not.toBe(original)
  expect(JSON.parse(Buffer.from(a.access.split(".")[1], "base64url").toString()).data.id).toBe(uid)
  expect(a.refresh).toBe("r-new")
  expect(a.expires).toBeGreaterThan(Date.now() + 13 * DAY_MS)
  expect(a.refreshExpiresAt).toBeGreaterThan(Date.now() + 179 * DAY_MS)
  expect(a.refreshLead).toBe(86400000)
  expect(a.refreshEndSettled).toBe(false)
  expect(a.clientId).toBe("ono9krqynydwx5")
  // a Trae CN device in the shape its clients register, with its own key pair
  expect(a.deviceId).toMatch(/^[1-9]\d{14}$/)
  expect(a.machineId).toMatch(/^[0-9a-f]{64}$/)
  expect(a.devicePublicKey).toContain("BEGIN PUBLIC KEY")
  expect(a.devicePrivateKey).toContain("BEGIN PRIVATE KEY")
  // the cookies stay out of what is kept
  expect(a.cookies).toBeUndefined()
  expect(JSON.stringify(a)).not.toContain("X-Cloudide-Session")

  // one boundExchange ask, to the first client the site names, with the file's refresh token and a proof signed by the device key
  expect(f.seen.length).toBe(1)
  const ask = f.seen[0]
  expect(ask.path).toBe("/trae/api/v3/oauth/ExchangeToken")
  expect(ask.json.ClientID).toBe("en1oxy7wnw8j9n")
  expect(ask.json.RefreshToken).toBe("r-file")
  expect(ask.json.DeviceInfo.DeviceID).toBe(a.deviceId)
  expect(ask.json.DeviceInfo.MachineID).toBe(a.machineId)
  expect(ask.json.DeviceInfo.DevicePublicKey).toBe(a.devicePublicKey)
  const proof = ask.json.DeviceProof
  const signed = ["POST", ask.path, ask.json.ClientID, "r-file", String(proof.Timestamp), proof.Nonce].join("\n")
  expect(verify("sha256", Buffer.from(signed), createPublicKey(a.devicePublicKey), Buffer.from(proof.Signature, "base64"))).toBe(true)
})

test("a token boundExchange won't take is kept as it came, with its fresh device", async () => {
  f = fakeTrae()
  const uid = "1035063191679529"
  const original = cloudJwt(uid, nowSec() + 13 * 86400)
  const expMs = (nowSec() + 13 * 86400) * 1000
  f.route("POST /trae/api/v3/oauth/ExchangeToken", () => json({ code: 4001, message: "no" }, 400))
  const auth = await cn()
  const got = await auth.import([JSON.stringify({ name: "账号517", token: original, refreshToken: "r-old", enabled: true })])
  expect(got.length).toBe(1)
  const a = got[0]
  expect(a.type).toBe("success")
  expect(a.access).toBe(original)
  expect(a.refresh).toBe("r-old")
  expect(a.expires).toBe(expMs)
  expect(a.deviceId).toMatch(/^[1-9]\d{14}$/)
  expect(a.machineId).toMatch(/^[0-9a-f]{64}$/)
  // both clients were asked before it gave up on binding it
  expect(f.seen.map((r) => r.json.ClientID)).toEqual(["en1oxy7wnw8j9n", "ono9krqynydwx5"])
})

test("an expired token is renewed with its refresh token", async () => {
  f = fakeTrae()
  const uid = "3568337982069299"
  f.route("POST /trae/api/v3/oauth/ExchangeToken", () => boundAnswer(uid, "r-renewed"))
  const auth = await cn()
  const expired = cloudJwt(uid, nowSec() - 3600)
  const got = await auth.import([JSON.stringify({ name: "账号518", token: expired, refreshToken: "r-file", enabled: true })])
  expect(got.length).toBe(1)
  const a = got[0]
  expect(a.type).toBe("success")
  expect(a.access).not.toBe(expired)
  expect(a.refresh).toBe("r-renewed")
  expect(a.expires).toBeGreaterThan(Date.now() + 13 * DAY_MS)
  expect(a.uid).toBe(uid)
  expect(a.accountId).toBe("账号518")
  expect(f.seen.length).toBe(1)
  expect(f.seen[0].json.RefreshToken).toBe("r-file")
})

test("when Trae won't bind it, an expired token is renewed at /cloudide/… instead", async () => {
  f = fakeTrae()
  const uid = "3410008306878688"
  f.route("POST /trae/api/v3/oauth/ExchangeToken", () => json({ code: 4001, message: "no" }, 400))
  f.route("POST /cloudide/api/v3/trae/oauth/ExchangeToken", () => exchangeAnswer(uid, "用户888"))
  const auth = await cn()
  const expired = cloudJwt(uid, nowSec() - 3600)
  const got = await auth.import([JSON.stringify({ name: "账号519", token: expired, refreshToken: "r-file", enabled: true })])
  expect(got.length).toBe(1)
  const a = got[0]
  expect(a.type).toBe("success")
  expect(a.refresh).toBe("r-exchanged")
  expect(a.uid).toBe(uid) // the uid the file's token named stays
  expect(a.accountId).toBe("账号519") // and so does the file's label
  const ex = f.seen.filter((r) => r.path === "/cloudide/api/v3/trae/oauth/ExchangeToken")
  expect(ex.length).toBe(1)
  expect(ex[0].json).toEqual({ ClientID: "ono9krqynydwx5", RefreshToken: "r-file", ClientSecret: "-", UserID: "" })
})

test("an expired token whose refresh token Trae refuses is a failed result with Trae's words", async () => {
  f = fakeTrae()
  f.route("POST /trae/api/v3/oauth/ExchangeToken", refused(400))
  f.route("POST /cloudide/api/v3/trae/oauth/ExchangeToken", refused(401))
  const auth = await cn()
  const got = await auth.import([JSON.stringify({ name: "账号520", token: cloudJwt("3357231749009971", nowSec() - 3600), refreshToken: "r-dead", enabled: true })])
  expect(got.length).toBe(1)
  expect(got[0].type).toBe("failed")
  expect(got[0].accountId).toBe("账号520")
  expect(got[0].error).toContain("Trae CN")
  expect(got[0].error).toContain("refresh token expired")
  expect(got[0].error).toContain("sign in again")
})

test("a refresh token alone is exchanged for a pair", async () => {
  f = fakeTrae()
  const uid = "8888888888888888"
  f.route("POST /cloudide/api/v3/trae/oauth/ExchangeToken", () => exchangeAnswer(uid, "用户888"))
  const auth = await cn()
  const got = await auth.import([JSON.stringify({ name: "只有刷新令牌", refreshToken: "r-only", enabled: true })])
  expect(got.length).toBe(1)
  const a = got[0]
  expect(a.type).toBe("success")
  expect(a.refresh).toBe("r-exchanged")
  expect(a.uid).toBe(uid)
  expect(a.accountId).toBe("只有刷新令牌")
  expect(a.deviceId).toMatch(/^[1-9]\d{14}$/)
  expect(f.seen.length).toBe(1)
  expect(f.seen[0].json.RefreshToken).toBe("r-only")
})

test("disabled entries, the other realm's and repeats are not imported twice", async () => {
  f = fakeTrae()
  const uid = "1111111111111111"
  f.route("POST /trae/api/v3/oauth/ExchangeToken", () => boundAnswer(uid))
  const auth = await cn()
  const live = { name: "账号A", token: cloudJwt(uid, nowSec() + 13 * 86400), refreshToken: "r-a", enabled: true, cookies: [{ host_key: ".trae.cn" }] }
  const file = { accounts: [
    live,
    { ...live }, // the same account again
    { name: "关掉的", token: cloudJwt("3333333333333333", nowSec() + 13 * 86400), refreshToken: "r-off", enabled: false },
    { name: "Global的", token: cloudJwt("4444444444444444", nowSec() + 13 * 86400), refreshToken: "r-g", enabled: true, cookies: [{ host_key: ".trae.ai" }] },
  ] }
  const got = await auth.import([JSON.stringify(file)])
  expect(got.length).toBe(3)
  expect(got[0].type).toBe("success")
  expect(got[0].accountId).toBe("账号A")
  expect(got[1].type).toBe("failed")
  expect(got[1].accountId).toBe("关掉的")
  expect(got[1].error).toContain("enabled: false")
  expect(got[2].type).toBe("failed")
  expect(got[2].accountId).toBe("Global的")
  expect(got[2].error).toContain("Trae Global")
  expect(got[2].error).toContain("trae.ai")
  // the disabled and the other realm's were never sent to Trae
  expect(f.seen.length).toBe(1)
})

test("a malformed or empty file fails cleanly, and other providers' entries are passed over", async () => {
  f = fakeTrae()
  const auth = await cn()
  let got = await auth.import(["not json"])
  expect(got.length).toBe(1)
  expect(got[0].type).toBe("failed")
  expect(got[0].error).toContain("not JSON")
  got = await auth.import([JSON.stringify({ foo: "bar" })])
  expect(got[0].type).toBe("failed")
  expect(got[0].error).toContain("no Trae CN account")
  // magpie's plugin-auth.json: only trae-cn / trae-cn# entries are taken
  const uid = "2222222222222222"
  f.route("POST /trae/api/v3/oauth/ExchangeToken", () => boundAnswer(uid))
  const map = {
    loomy: { access: "someone-else", refresh: "r-x", expires: Date.now() + DAY_MS },
    "trae-cn#abc123": { access: cloudJwt(uid, nowSec() + 13 * 86400), refresh: "r-map", expires: Date.now() + 13 * DAY_MS },
  }
  got = await auth.import([JSON.stringify(map)])
  expect(got.length).toBe(1)
  expect(got[0].type).toBe("success")
  expect(got[0].uid).toBe(uid)
  expect(got[0].accountId).toBe(uid) // no label in the map: the uid names it
  // nothing of loomy's was sent
  expect(f.seen.every((r) => r.json.RefreshToken !== "r-x")).toBe(true)
})

test("a magpie export keeps the device its refresh token is bound to", async () => {
  f = fakeTrae()
  const uid = "5555555555555555"
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
  const own = {
    type: "oauth", access: cloudJwt(uid, nowSec() + 13 * 86400), refresh: "r-own", expires: Date.now() + 13 * DAY_MS,
    accountId: "用户555", uid, clientId: "ono9krqynydwx5",
    deviceId: "123456789012345", machineId: "ab".repeat(32),
    devicePublicKey: publicKey.export({ type: "spki", format: "pem" }), devicePrivateKey: privateKey.export({ type: "pkcs8", format: "pem" }),
  }
  // Trae won't take the binding for it here, so the sign-in is kept as exported
  f.route("POST /trae/api/v3/oauth/ExchangeToken", () => json({ code: 4001, message: "no" }, 400))
  const auth = await cn()
  const got = await auth.import([JSON.stringify({ "trae-cn": own })])
  expect(got.length).toBe(1)
  const a = got[0]
  expect(a.type).toBe("success")
  expect(a.deviceId).toBe(own.deviceId)
  expect(a.machineId).toBe(own.machineId)
  expect(a.devicePublicKey).toBe(own.devicePublicKey)
  expect(a.access).toBe(own.access)
  expect(a.accountId).toBe("用户555")
  // the binding ask carried the exported device, and a proof its own key signed
  const ask = f.seen[0]
  expect(ask.json.DeviceInfo.DeviceID).toBe(own.deviceId)
  expect(ask.json.DeviceInfo.DevicePublicKey).toBe(own.devicePublicKey)
  const proof = ask.json.DeviceProof
  const signed = ["POST", ask.path, ask.json.ClientID, "r-own", String(proof.Timestamp), proof.Nonce].join("\n")
  expect(verify("sha256", Buffer.from(signed), createPublicKey(own.devicePublicKey), Buffer.from(proof.Signature, "base64"))).toBe(true)
})

test("Trae Global: 19-digit devices, trae.ai cookies, and the /cloudide/… exchange for an expired token", async () => {
  f = fakeTrae("trae-global")
  const uid = "7777777777777777"
  const auth = await authOf(TraeGlobalAuthPlugin)
  // a live token: Trae Global has no device-bound exchange, so it is kept as it came
  let got = await auth.import([JSON.stringify([{ name: "G", token: cloudJwt(uid, nowSec() + 5 * 86400), refreshToken: "r-g", enabled: true, cookies: [{ host_key: ".trae.ai" }] }])])
  expect(got.length).toBe(1)
  expect(got[0].type).toBe("success")
  expect(got[0].deviceId).toMatch(/^[1-9]\d{18}$/)
  expect(got[0].machineId).toMatch(/^[0-9a-f]{32}$/)
  expect(f.seen.length).toBe(0)
  // trae.cn's cookies are Trae CN's account, not this provider's
  got = await auth.import([JSON.stringify({ name: "C", token: cloudJwt("6666666666666666", nowSec() + 5 * 86400), refreshToken: "r-c", enabled: true, cookies: [{ host_key: ".trae.cn" }] })])
  expect(got[0].type).toBe("failed")
  expect(got[0].error).toContain("Trae CN")
  // an expired one is renewed at /cloudide/… as the site's exchange does
  f.route("POST /cloudide/api/v3/trae/oauth/ExchangeToken", () => exchangeAnswer(uid, "Global user", "r-g2"))
  got = await auth.import([JSON.stringify({ name: "G2", token: cloudJwt(uid, nowSec() - 3600), refreshToken: "r-g", enabled: true, cookies: [{ host_key: ".trae.ai" }] })])
  expect(got[0].type).toBe("success")
  expect(got[0].refresh).toBe("r-g2")
  expect(f.seen.length).toBe(1)
  expect(f.seen[0].path).toBe("/cloudide/api/v3/trae/oauth/ExchangeToken")
  expect(f.seen[0].json.RefreshToken).toBe("r-g")
})

test("an import that is called off stops before sending anything", async () => {
  f = fakeTrae()
  const auth = await cn()
  const live = { name: "A", token: cloudJwt("1111111111111111", nowSec() + 13 * 86400), refreshToken: "r-a", enabled: true }
  const ac = new AbortController()
  ac.abort()
  await expect(auth.import([JSON.stringify([live])], { signal: ac.signal })).rejects.toThrow()
  expect(f.seen.length).toBe(0)
})

// magpie keeps 100 results of an import and nothing at all of one that runs
// past its deadline, while Trae has spent every refresh token it renewed: an
// account that can't be kept is never asked for
const many = (n) => Array.from({ length: n }, (_, i) => {
  const uid = String(1000000000000000 + i)
  return { uid, name: "n" + i, token: cloudJwt(uid, nowSec() + 13 * 86400), refreshToken: "r-" + i, enabled: true }
})
const bindEach = () => f.route("POST /trae/api/v3/oauth/ExchangeToken", (r) => {
  const i = Number(r.json.RefreshToken.slice(2))
  return boundAnswer(String(1000000000000000 + i), "new-" + i)
})

test("more accounts than magpie keeps: the rest are named and never sent", async () => {
  f = fakeTrae()
  bindEach()
  const auth = await cn()
  const got = await auth.import([JSON.stringify({ accounts: many(130) })])
  expect(got.length).toBe(100)
  expect(got.slice(0, 99).every((a, i) => a.type === "success" && a.accountId === "n" + i && a.refresh === "new-" + i)).toBe(true)
  expect(got[99].type).toBe("failed")
  expect(got[99].error).toContain("31 more accounts weren't imported")
  expect(new Set(f.seen.map((r) => r.json.RefreshToken)).size).toBe(99)
})

test("exactly 100 accounts are all imported", async () => {
  f = fakeTrae()
  bindEach()
  const auth = await cn()
  const got = await auth.import([JSON.stringify({ accounts: many(100) })])
  expect(got.length).toBe(100)
  expect(got.every((a) => a.type === "success")).toBe(true)
})

test("no account is begun once time is up; the ones done are kept", async () => {
  f = fakeTrae()
  // every answer is held until the first six are asked for, so the time runs
  // out while they are on their way
  let open
  const gate = new Promise((r) => (open = r))
  f.route("POST /trae/api/v3/oauth/ExchangeToken", async (r) => {
    await gate
    const i = Number(r.json.RefreshToken.slice(2))
    return boundAnswer(String(1000000000000000 + i), "new-" + i)
  })
  const auth = await cn()
  const ms = 1500
  const at = Date.now()
  const run = auth.import([JSON.stringify({ accounts: many(20) })], { ms })
  while (f.seen.length < 6) await Bun.sleep(5)
  while (Date.now() <= at + ms + 100) await Bun.sleep(20)
  open()
  const got = await run
  expect(got.length).toBe(7)
  expect(got.slice(0, 6).every((a, i) => a.type === "success" && a.refresh === "new-" + i)).toBe(true)
  expect(got[6].type).toBe("failed")
  expect(got[6].error).toContain("14 more accounts weren't imported")
  expect(f.seen.length).toBe(6)
})

test("the token's own end counts, not the file's", async () => {
  f = fakeTrae()
  const uid = "8888888888888888"
  f.route("POST /cloudide/api/v3/trae/oauth/ExchangeToken", () => exchangeAnswer(uid, "屏幕名", "r-2"))
  const auth = await cn()
  // the token ended an hour ago, the file says it lives another month
  const got = await auth.import([JSON.stringify([{ name: "A", token: cloudJwt(uid, nowSec() - 3600), refreshToken: "r-1", expires: Date.now() + 30 * DAY_MS }])])
  expect(got[0].type).toBe("success")
  expect(got[0].refresh).toBe("r-2")
  expect(got[0].expires).toBeLessThan(Date.now() + 15 * DAY_MS)
})

test("an entry with no name takes Trae's screen name", async () => {
  f = fakeTrae()
  const uid = "9999999999999999"
  f.route("POST /cloudide/api/v3/trae/oauth/ExchangeToken", () => exchangeAnswer(uid, "屏幕名", "r-2"))
  const auth = await cn()
  const got = await auth.import([JSON.stringify([{ token: cloudJwt(uid, nowSec() - 3600), refreshToken: "r-1" }])])
  expect(got[0].accountId).toBe("屏幕名")
})

test("the file's account fields are held to the ones a sign-in keeps", async () => {
  f = fakeTrae()
  const uid = "1212121212121212"
  f.route("POST /trae/api/v3/oauth/ExchangeToken", () => boundAnswer(uid))
  const auth = await cn()
  const got = await auth.import([JSON.stringify({ "trae-cn": {
    access: cloudJwt(uid, nowSec() + 13 * 86400), refresh: "r-1", expires: Date.now() + DAY_MS,
    account: { TenantID: "t-1", LoginToken: "secret", Email: "someone", nested: { tenant: "x" } },
  } })])
  expect(got[0].type).toBe("success")
  expect(got[0].account).toEqual({ TenantID: "t-1" })
})
