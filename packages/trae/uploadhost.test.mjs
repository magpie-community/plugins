// An enterprise (SaaS) seat's images: an enterprise sign-in names the
// console as its host (a.host is console.enterprise.trae.cn), and the
// console's token is turned away by the billing host (401, code 1001) —
// measured 2026-12-31: the same token uploads fine when the calls go to
// console.enterprise.trae.cn. uploadImage used site.hosts.billing for every
// account, so an enterprise seat's upload always failed and the model was
// told the image was one it can't see. The console takes the same upload
// calls, so uploadBase sends an enterprise seat's upload there.
import "./nonet.mjs"
import { afterEach, expect, test } from "bun:test"
import { createDecipheriv } from "node:crypto"
import { TraeCNAuthPlugin, _internal } from "./index.mjs"
import { fakeTrae, json, signedIn } from "./fake.mjs"

const CN = _internal.SITES["trae-cn"]
const ENT = "https://console.enterprise.trae.cn"
let f
afterEach(() => { f?.close(); f = null })

const wire = (pairs) => pairs.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify({ event, ...data })}\n\n`).join("")
const v5sse = (pairs) => new Response(wire(pairs), { headers: { "content-type": "text/event-stream" } })
const answered = (text) => v5sse([["output_text_delta", { delta: text }], ["request_completion", { status: "completed", finish_reason: "stop" }]])

const KEY = Buffer.from("6195f24ca4d430f8a4833de7db8dac37d148a084e7464a351ffa68585c16b955", "hex")
function openV5(body, pin, at) {
  const raw = Buffer.from(body, "base64")
  const key = Buffer.from(KEY)
  const salt = Buffer.from(pin, "hex")
  for (let i = 0; i < 8; i++) key[i] ^= salt[i]
  const d = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12))
  d.setAAD(Buffer.from(String(at), "ascii"))
  d.setAuthTag(raw.subarray(raw.length - 16))
  return JSON.parse(Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString("utf8"))
}

const seeing = (data) => [{ role: "user", content: [{ type: "text", text: "what colour?" }, { type: "image_url", image_url: { url: "data:image/png;base64," + data } }] }]

// the console on its own path of the fake, so the billing host and the
// console differ (billing stays at f.origin, the console at f.origin/console)
function consoleApart() {
  f = fakeTrae()
  CN.hosts.console = f.origin + "/console"
  return f
}

test("an enterprise seat's image is uploaded to its console, not the billing host", async () => {
  const f = consoleApart()
  f.route("POST /console/api/ide/v1/get_resource_upload_url", () => json({ session_key: "sk", store_infos: [{ auth: "key", store_uri: "store/1" }], upload_hosts: [f.origin] }))
  f.route("PUT /store/1", () => json({ code: 2000 }))
  f.route("POST /console/api/ide/v1/commit_resource_upload_result", () => json({ Result: { success_oids: [] } }))
  f.route("POST /console/api/agent/v5/generate", () => answered("blue"))
  // the billing host as Trae answers a console token: 401, code 1001
  f.route("POST /api/ide/v1/get_resource_upload_url", () => json({ code: 1001, message: "not able to authenticate you" }, 401))

  const hooks = await TraeCNAuthPlugin({ client: {} })
  const opts = await hooks.auth.loader(async () => signedIn({ host: ENT, api: ENT, uid: "u-ent" }))
  const res = await opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "Doubao-Seed-2.2-turbo", messages: seeing("iVBORw0KGgpX") }) })
  expect(res.status).toBe(200)
  expect((await res.json()).choices[0].message.content).toBe("blue")

  // the upload was asked of the console, never of the billing host
  expect(f.seen.filter((r) => r.path === "/api/ide/v1/get_resource_upload_url")).toHaveLength(0)
  expect(f.seen.filter((r) => r.path === "/console/api/ide/v1/get_resource_upload_url")).toHaveLength(1)
  // and the v5 message names the uploaded picture, the model told it can't see nothing
  const ask = f.seen.find((r) => r.path === "/console/api/agent/v5/generate")
  const sent = openV5(ask.text, ask.headers.get("x-request-pin"), ask.headers.get("x-requested-at")).input.user_message.messages
  expect(sent.slice(1)).toEqual([{ type: "image", image_id: "store/1" }])
  expect(JSON.stringify(sent)).not.toContain("can't see")
})

test("a consumer sign-in's image still goes to the billing host", async () => {
  const f = consoleApart()
  f.route("POST /api/ide/v1/get_resource_upload_url", () => json({ session_key: "sk", store_infos: [{ auth: "key", store_uri: "store/2" }], upload_hosts: [f.origin] }))
  f.route("PUT /store/2", () => json({ code: 2000 }))
  f.route("POST /api/ide/v1/commit_resource_upload_result", () => json({ Result: { success_oids: [] } }))
  f.route("POST /api/agent/v5/generate", () => answered("red"))
  f.route("POST /console/api/ide/v1/get_resource_upload_url", () => json({ code: 1001 }, 401))

  const hooks = await TraeCNAuthPlugin({ client: {} })
  const opts = await hooks.auth.loader(async () => signedIn())
  const res = await opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "Doubao-Seed-2.2-turbo", messages: seeing("iVBORw0KGgpY") }) })
  expect(res.status).toBe(200)
  expect(f.seen.filter((r) => r.path === "/console/api/ide/v1/get_resource_upload_url")).toHaveLength(0)
  expect(f.seen.filter((r) => r.path === "/api/ide/v1/get_resource_upload_url")).toHaveLength(1)
})
