// client.auth.lock: a renewal inside a request is made holding magpie's
// renewal lock of the account, and a record another host renewed and saved
// meanwhile is taken, not spent again. STS spends a refresh token once; a
// vendor that revokes the whole grant when a spent one comes again signs the
// account out when two hosts of one magpie each spend it (plugins#332).

import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

// Never the real ~/.config: records and ledgers go to scratch files.
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "codearts-renew-lock-"))
process.env.MAGPIE_CODEARTS_RECORDS = path.join(scratch, "records.json")
process.env.MAGPIE_CODEARTS_LEDGER = path.join(scratch, "ledger.json")
process.env.MAGPIE_CODEARTS_IDE_STATE = path.join(scratch, "no-ide", "state.vscdb")
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }))

// two hosts of one magpie: the plugin loaded twice, sharing nothing but the
// vendor, the stored record and the lock
const hostA = await import("./index.mjs?host=a")
const hostB = await import("./index.mjs?host=b")
const x = hostA._internal

const CHAT_URL = "https://snap-access.cn-north-4.myhuaweicloud.com/api/v2/chat/completions"
const OA_CHAT_URL = "https://api.modelarts-maas.com/v2/chat/completions"
const chatInit = (body) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
const okStream = 'data: {"id":"c1","choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
const staleBody = '{"error_code":"APIG.0602","error_msg":"the security token has expired"}'
const spentBody = JSON.stringify({ error_code: "STS5.1806", error_msg: "refresh token has been used" })
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString("base64url")
// a refresh token naming its account, as Huawei Cloud's do
const refreshOf = (n, urn) => `h.${b64u({ user_profile: JSON.stringify({ principal_urn: urn, principal_id: "pid", account_id: "d1", jti: n }) })}.s`

// vendor rotates the refresh token on each use (STS), and a spent one coming
// again revokes the grant: every credential it gave stops working. The chat
// takes the newest access key only (CodeArts' signature, OfficeAce's Basic
// pair read for it).
function vendor(urn, gate) {
  const v = { live: refreshOf(1, urn), ak: "AK", n: 0, revoked: false, spent: [], chats: [] }
  v.fetch = async (url, init = {}) => {
    const u = String(url)
    const auth = new Headers(init.headers).get("authorization") ?? ""
    if (u === x.STS_TOKEN_ENDPOINT) {
      const r = new URLSearchParams(String(init.body)).get("refresh_token")
      v.spent.push(r === v.live ? `R${v.n + 1}` : r)
      if (gate) await gate
      if (v.revoked || r !== v.live) {
        v.revoked = true
        return new Response(spentBody, { status: 400 })
      }
      v.n++
      v.live = refreshOf(v.n + 1, urn)
      v.ak = `AK${v.n + 1}`
      return new Response(JSON.stringify({
        credentials: { access_key_id: v.ak, secret_access_key: `SK-${v.ak}`, security_token: `ST-${v.ak}`, expiration: "2031-01-01T00:00:00Z" },
        refresh_token: v.live,
      }), { status: 200 })
    }
    if (u.includes("/v1/claw/client-permission-validate")) {
      if (v.revoked || !auth.includes(`Access=${v.ak},`)) return new Response(staleBody, { status: 401 })
      return new Response(JSON.stringify({ subscription: { model_info: { model_auth_info: { model_app_key: `key-${v.ak}`, model_app_secret: "secret" }, model_api_url_base: "" } } }), { status: 200 })
    }
    if (u.includes("/chat/completions")) {
      v.chats.push(auth)
      const live = u === CHAT_URL ? auth.includes(`Access=${v.ak},`) : auth === "Basic " + Buffer.from(`key-${v.ak}:secret`).toString("base64")
      if (v.revoked || !live) return new Response(staleBody, { status: 401 })
      return new Response(okStream, { status: 200, headers: { "content-type": "text/event-stream" } })
    }
    return new Response("{}", { status: 404 })
  }
  return v
}

// magpie's side: plugin-auth.json and the account's renewal lock, shared by
// every host
function magpie(id, stored) {
  const m = { stored, sets: 0, locks: 0 }
  let tail = Promise.resolve()
  m.getAuth = async () => m.stored
  m.client = () => ({
    app: { log: async () => {} },
    auth: {
      set: async ({ body }) => {
        m.sets++
        m.stored = { ...body }
      },
      lock: async (opts, fn) => {
        assert.equal(opts.path.id, id)
        m.locks++
        const prev = tail
        let release
        tail = new Promise((ok) => (release = ok))
        await prev
        try {
          return await fn({ ...m.stored })
        } finally {
          release()
        }
      },
    },
  })
  return m
}

const URN = "iam::d1:user:renewlock"

async function codeArtsRecord(urn = URN) {
  const keyPair = await x.generateDpopKeyPair()
  const cred = x.credentialFromTokenResponse(
    { credentials: { access_key_id: "AK", secret_access_key: "SK", security_token: "ST", expiration: "2030-01-01T00:00:00Z" }, refresh_token: refreshOf(1, urn) },
    "verifier",
    keyPair,
  )
  return { type: "oauth", access: JSON.stringify(cred), refresh: cred.refresh_token, expires: x.expiresFromCredential(cred) }
}

async function officeAceRecord(urn) {
  const keyPair = await x.generateDpopKeyPair()
  const refresh = refreshOf(1, urn)
  const credential = {
    modelAppKey: "key-AK", modelAppSecret: "secret", maasBaseUrl: "",
    access: "AK", secret: "SK", securityToken: "ST", projectId: "", expiresAt: "2031-01-01T00:00:00Z",
    refreshToken: refresh, codeVerifier: "verifier", dpopPrivateJwk: keyPair.privateKeyJwk,
    accountId: "d1", user_phone: "189****8051",
  }
  return { type: "oauth", access: JSON.stringify(credential), refresh, expires: Date.parse("2031-01-01T00:00:00Z"), accountId: "189****8051", uid: urn }
}

async function codeArtsSend(host, client, getAuth, fetcher) {
  const plugin = await host.CodeArtsAuthPlugin({ client }, { fetch: fetcher, retryDelays: [1], retryBudgetMs: 2_000 })
  const loaded = await plugin.auth.loader(getAuth)
  const res = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [], stream: true }))
  return { status: res.status, text: await res.text() }
}

async function officeAceSend(host, client, getAuth, fetcher) {
  const plugin = await host.OfficeAceAuthPlugin({ client }, { fetch: fetcher, ledgerPath: path.join(scratch, `oa-${Math.random()}.json`) })
  const loaded = await plugin.auth.loader(getAuth)
  const res = await loaded.fetch(OA_CHAT_URL, chatInit({ model: "glm-5.3", messages: [], stream: true }))
  return { status: res.status, text: await res.text() }
}

test("CodeArts: two hosts renewing one record in requests spend its refresh token once", async () => {
  let open
  const v = vendor(URN, new Promise((ok) => (open = ok)))
  const m = magpie("codearts", await codeArtsRecord())
  // the stored access key was renewed away (APIG.0602): each request renews
  v.ak = "AK0"
  const a = codeArtsSend(hostA, m.client(), m.getAuth, v.fetch)
  const b = codeArtsSend(hostB, m.client(), m.getAuth, v.fetch)
  while (v.spent.length < 1) await new Promise((r) => setTimeout(r, 5))
  await new Promise((r) => setTimeout(r, 30))
  open()
  const [ra, rb] = await Promise.all([a, b])
  assert.deepEqual(v.spent, ["R1"])
  assert.equal(v.revoked, false)
  assert.equal(ra.status, 200)
  assert.equal(rb.status, 200)
  assert.equal(m.stored.refresh, v.live)
  assert.equal(m.sets, 1)
})

test("OfficeAce: two hosts renewing one record in requests spend its refresh token once", async () => {
  hostA._officeace.renewalGates.clear()
  hostB._officeace.renewalGates.clear()
  const urn = "iam::d1:user:renewlock-oa"
  let open
  const v = vendor(urn, new Promise((ok) => (open = ok)))
  const m = magpie("officeace", await officeAceRecord(urn))
  // the MaaS pair was renewed away from under the stored one: every chat is
  // turned away until the record is renewed
  v.ak = "AK0"
  const a = officeAceSend(hostA, m.client(), m.getAuth, v.fetch)
  const b = officeAceSend(hostB, m.client(), m.getAuth, v.fetch)
  while (v.spent.length < 1) await new Promise((r) => setTimeout(r, 5))
  await new Promise((r) => setTimeout(r, 30))
  open()
  const [ra, rb] = await Promise.all([a, b])
  assert.deepEqual(v.spent, ["R1"])
  assert.equal(v.revoked, false)
  assert.equal(ra.status, 200, ra.text)
  assert.equal(rb.status, 200, rb.text)
  assert.equal(m.stored.refresh, v.live)
})

test("a magpie without the lock answers with a stub that never runs fn: the renewal is made as before", async () => {
  const v = vendor(URN)
  v.ak = "AK0"
  const sets = []
  // a client proxy answers every method it lacks this way
  const client = { auth: { set: async (o) => sets.push(o), lock: async () => ({ data: undefined }) } }
  const stored = await codeArtsRecord()
  const r = await codeArtsSend(hostA, client, async () => stored, v.fetch)
  assert.equal(r.status, 200)
  assert.deepEqual(v.spent, ["R1"])
  assert.equal(sets.length, 1)
  assert.equal(sets[0].body.refresh, v.live)
})

test("a lock that fails before fn runs renews nothing", async () => {
  const v = vendor(URN)
  v.ak = "AK0"
  const sets = []
  const client = { auth: { set: async (o) => sets.push(o), lock: async () => { throw new Error("no such route") } } }
  const stored = await codeArtsRecord()
  const r = await codeArtsSend(hostB, client, async () => stored, v.fetch)
  // a failed renewal, as a network error is: not a sign-in gone
  assert.equal(r.status, 503)
  assert.deepEqual(v.spent, [])
  assert.equal(sets.length, 0)
})

test("magpie's own renewal (auth.refresh) takes no lock of the plugin's", async () => {
  const v = vendor(URN)
  const m = magpie("codearts", await codeArtsRecord())
  const plugin = await hostA.CodeArtsAuthPlugin({ client: m.client() }, { fetch: v.fetch })
  const got = await plugin.auth.refresh(m.stored)
  assert.equal(got.refresh, v.live)
  assert.deepEqual(v.spent, ["R1"])
  assert.equal(m.locks, 0)
  assert.equal(m.sets, 0)
})
