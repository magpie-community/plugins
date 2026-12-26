// Unit tests for the CodeArts OAuth plugin. Run with: bun test (node --test
// runs them too).
//
// These tests exercise the pieces magpie calls (_internal helpers) and the
// hooks the plugin returns, with the network stubbed out via `options.fetch`.

import test from "node:test"
import assert from "node:assert/strict"
import { createCipheriv, createHash, createHmac } from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"

import { CodeArtsAuthPlugin, OfficeAceAuthPlugin, _internal as x, _officeace as oa } from "./index.mjs"

// The record-key file lives beside the check-in ledger; a test must never write
// the real ~/.config (a fresh CI home hides this, a developer's does not).
process.env.MAGPIE_CODEARTS_RECORDS = path.join(os.tmpdir(), `codearts-records-test-${process.pid}.json`)

// Never the real ledger in ~/.config/magpie: every plugin made here keeps its
// check-ins in a scratch file of its own.
const ledgerDir = fs.mkdtempSync(path.join(os.tmpdir(), "codearts-ledger-"))
process.env.MAGPIE_CODEARTS_LEDGER = path.join(ledgerDir, "default.json")
test.after(() => fs.rmSync(ledgerDir, { recursive: true, force: true }))

// Never the real CodeArts Agent's state.vscdb: a plugin made here without an
// `ideStateFile` of its own looks at a file that isn't there.
process.env.MAGPIE_CODEARTS_IDE_STATE = path.join(ledgerDir, "no-ide", "state.vscdb")

const buf = (s) => new TextEncoder().encode(s)

// ---- crypto primitives -----------------------------------------------------

test("sha256Hex matches the known SHA-256 of the empty string", async () => {
  assert.equal(
    await x.sha256Hex(new Uint8Array()),
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  )
})

test("hmacSha256Hex matches RFC 4231 test case 2", async () => {
  assert.equal(
    await x.hmacSha256Hex(buf("Jefe"), buf("what do ya want for nothing?")),
    "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
  )
})

test("generatePkcePair derives the S256 challenge from the verifier", async () => {
  const pkce = await x.generatePkcePair()
  assert.match(pkce.codeVerifier, /^[A-Za-z0-9_-]{64}$/)
  const expected = x.b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", buf(pkce.codeVerifier))))
  assert.equal(pkce.codeChallenge, expected)
})

test("signDpopJws produces a verifiable ES256 dpop+jwt", async () => {
  const keyPair = await x.generateDpopKeyPair()
  const jws = await x.signDpopJws(keyPair, "POST", "https://sts.example.com/tokens")
  const [h, p, s] = jws.split(".")
  assert.equal(jws.split(".").length, 3)

  const header = JSON.parse(Buffer.from(h, "base64url").toString())
  assert.equal(header.alg, "ES256")
  assert.equal(header.typ, "dpop+jwt")
  assert.deepEqual(header.jwk, keyPair.publicKeyJwk)

  const payload = JSON.parse(Buffer.from(p, "base64url").toString())
  assert.equal(payload.htm, "POST")
  assert.equal(payload.htu, "https://sts.example.com/tokens")
  assert.equal(typeof payload.iat, "number")
  assert.equal(typeof payload.jti, "string")

  const key = await crypto.subtle.importKey(
    "jwk", keyPair.publicKeyJwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"],
  )
  const ok = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" }, key, Buffer.from(s, "base64url"), buf(`${h}.${p}`),
  )
  assert.ok(ok, "the DPoP signature must verify against the advertised public key")
})

// ---- SDK-HMAC-SHA256 signing -----------------------------------------------

test("buildCanonicalRequest lays out the canonical request exactly", () => {
  const headers = new Map([
    ["host", "example.com"],
    ["x-sdk-content-sha256", "H"],
    ["x-sdk-date", "D"],
    ["x-security-token", "ST"],
  ])
  const expected = [
    "GET",
    "/path/",
    "",
    "host:example.com",
    "x-sdk-content-sha256:H",
    "x-sdk-date:D",
    "x-security-token:ST",
    "",
    "host;x-sdk-content-sha256;x-sdk-date;x-security-token",
    "H",
  ].join("\n")
  assert.equal(x.buildCanonicalRequest("GET", "/path/", "", headers, "H"), expected)
})

test("signRequestHuawei signs a GET with the expected header set", async () => {
  const signed = await x.signRequestHuawei(
    "AK", "SK", "ST", "GET", "https://example.com/path", new Uint8Array(), undefined, "20260101T000000Z",
  )
  assert.equal(signed.get("x-sdk-date"), "20260101T000000Z")
  assert.equal(
    signed.get("x-sdk-content-sha256"),
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  )
  assert.equal(signed.get("x-security-token"), "ST")
  // GET carries no content-type.
  assert.equal(signed.has("content-type"), false)
  assert.match(
    signed.get("Authorization"),
    /^SDK-HMAC-SHA256 Access=AK,SignedHeaders=host;x-sdk-content-sha256;x-sdk-date;x-security-token,Signature=[0-9a-f]{64}$/,
  )
})

test("signRequestHuawei includes content-type and maas_type in a signed POST", async () => {
  const signed = await x.signRequestHuawei(
    "AK", "SK", "ST", "POST", "https://example.com/api/v2/chat/completions",
    buf('{"model":"glm-5.3-flash"}'), { maas_type: "benefit" }, "20260101T000000Z",
  )
  const auth = signed.get("Authorization")
  assert.match(auth, /SignedHeaders=content-type;host;maas_type;x-sdk-content-sha256;x-sdk-date;x-security-token,/)
  assert.equal(signed.get("content-type"), "application/json")
  assert.equal(signed.get("maas_type"), "benefit")
})

test("canonicalQuery sorts and RFC 3986-encodes the query the way the gateway checks it", () => {
  assert.equal(x.canonicalQuery(new URL("https://h/p?offset=0&limit=100")), "limit=100&offset=0")
  assert.equal(x.canonicalQuery(new URL("https://h/p?agent_id=a b&x=(1)*")), "agent_id=a%20b&x=%281%29%2A")
  assert.equal(x.canonicalQuery(new URL("https://h/p")), "")
})

test("vendorDate reads CodeArts' dates; a zone-less one is Beijing time", () => {
  assert.equal(x.vendorDate("2026-11-01"), Date.parse("2026-10-31T16:00:00Z"))
  assert.equal(x.vendorDate("2026-11-01 08:30:00"), Date.parse("2026-11-01T00:30:00Z"))
  assert.equal(x.vendorDate("2026-11-01T00:00:00Z"), Date.parse("2026-11-01T00:00:00Z"))
  assert.equal(x.vendorDate(1793462400), 1793462400000)
  assert.equal(x.vendorDate("1793462400000"), 1793462400000)
  assert.equal(x.vendorDate("soon"), undefined)
  assert.equal(x.vendorDate(""), undefined)
})

test("creditRateOf reads the 消耗系数 from one tier or a list of them", () => {
  assert.equal(x.creditRateOf({ ratio: 2, ratio_display: "1.5" }), 1.5)
  assert.equal(x.creditRateOf([{ ratio_display: 0.3 }, { ratio_display: 2 }]), 0.3)
  assert.equal(x.creditRateOf(undefined), 0)
  assert.equal(x.creditRateOf({ ratio_display: "0" }), 0)
})

test("signRequestHuawei is deterministic for a fixed date stamp", async () => {
  const args = ["AK", "SK", "ST", "POST", "https://example.com/x", buf("body"), undefined, "20260101T000000Z"]
  const a = await x.signRequestHuawei(...args)
  const b = await x.signRequestHuawei(...args)
  assert.equal(a.get("Authorization"), b.get("Authorization"))
})

test("signRequestHuawei matches an independent SDK-HMAC-SHA256 implementation", async () => {
  // A known answer, from an independent (Python) SDK-HMAC-SHA256: an unsorted
  // query, a signed extra header, a URI that needs its trailing slash. Signing
  // the wrong hash, dropping the slash or the query order all change it.
  const signed = await x.signRequestHuawei(
    "AK", "SK", "ST", "POST", "https://example.com/api/v2/chat/completions?b=2&a=1",
    buf('{"m":1}'), { maas_type: "benefit" }, "20260101T000000Z",
  )
  assert.equal(
    signed.get("Authorization"),
    "SDK-HMAC-SHA256 Access=AK,SignedHeaders=content-type;host;maas_type;x-sdk-content-sha256;x-sdk-date;x-security-token,"
      + "Signature=f33e9f9e8fa23cb4dbac42f858e310657f72cc67179a098e0b3a2fa9a693e161",
  )
})

// ---- helpers ---------------------------------------------------------------

test("normalizeModelId strips only a trailing 4-digit date", () => {
  assert.equal(x.normalizeModelId("deepseek-v4-flash-0731"), "deepseek-v4-flash")
  assert.equal(x.normalizeModelId("glm-5.3-flash"), "glm-5.3-flash")
  assert.equal(x.normalizeModelId("GLM-5.2"), "GLM-5.2")
})

test("upstreamModelId drops the host's provider prefix only", () => {
  assert.equal(x.upstreamModelId("codearts/deepseek-v4.1-flash"), "deepseek-v4.1-flash")
  assert.equal(x.upstreamModelId("GLM-5.2"), "GLM-5.2")
  assert.equal(x.upstreamModelId("other/GLM-5.2"), "other/GLM-5.2")
})

test("parseModelInfo drops vision models, dedupes, and fills context", () => {
  const seen = new Set()
  assert.equal(x.parseModelInfo({ model_id: "Qwen3-VL-235B", model_name: "Qwen3-VL-235B" }, seen), undefined)
  assert.equal(x.parseModelInfo({ model_id: "kimi-k2.6-vl" }, seen), undefined)
  const a = x.parseModelInfo({ model_id: "GLM-5.2", model_name: "GLM-5.2" }, seen)
  assert.deepEqual(a, { id: "GLM-5.2", name: "GLM-5.2", context: 202752 })
  assert.equal(x.parseModelInfo({ model_id: "GLM-5.2", model_name: "GLM-5.2" }, seen), undefined)
})

test("parseModelInfo keeps the dated id, and its bare form as another model", () => {
  const seen = new Set()
  const dated = x.parseModelInfo({ model_id: "deepseek-v4-flash-0731", model_name: "deepseek-v4-flash-0731", max_tokens: 131072 }, seen)
  assert.deepEqual(dated, { id: "deepseek-v4-flash-0731", name: "deepseek-v4-flash-0731", context: 1048576, output: x.MAX_OUTPUT_TOKENS })
  const bare = x.parseModelInfo({ model_id: "deepseek-v4-flash" }, seen)
  assert.equal(bare.id, "deepseek-v4-flash")
  assert.notEqual(bare.name, dated.name)
})

// #677 (errorcode7): /v1/model/builtin lists deepseek-v4.1-flash and
// deepseek-v4.1-flash-1017 side by side, two models with other off-peak
// rates. Each keeps the name the vendor gives it.
test("a dated builtin model keeps its own name beside its bare form (#677)", async () => {
  const builtin = {
    builtinModels: [
      { model_id: "deepseek-v4.1-flash", model_name: "DeepSeek-V4.1-Flash", model_desc: "【限时体验】能力更高, 速度更快" },
      { model_id: "deepseek-v4.1-flash-1017", model_name: "DeepSeek-V4.1-Flash-1017", model_desc: "【限时体验】许愿式编程一键成真" },
    ],
  }
  const fetcher = async (url) => String(url).includes("opengw")
    ? new Response(JSON.stringify({ result: { models: [] } }), { status: 200 })
    : new Response(JSON.stringify(builtin), { status: 200 })
  const models = await x.fetchRemoteModels(signedCred, fetcher)
  assert.deepEqual(models.map((m) => [m.id, m.name]), [
    ["deepseek-v4.1-flash", "DeepSeek-V4.1-Flash"],
    ["deepseek-v4.1-flash-1017", "DeepSeek-V4.1-Flash-1017"],
  ])
})

test("a dated model only the agent lists keeps its date, named or not (#677)", async () => {
  const detail = {
    gpts: {
      models: [
        { model_name: "DeepSeek-V4.1-Flash-1017", model_parameters: { model_id: "deepseek-v4.1-flash-1017" }, credit: [{ ratio: 0.0486, ratio_display: "0.18" }] },
        { model_parameters: { model_id: "deepseek-v4.1-flash-0930" } },
      ],
    },
  }
  const models = await x.fetchRemoteModels(signedCred, modelsFetcher([], { agents: agentList, detail }))
  const names = Object.fromEntries(models.map((m) => [m.id, m.name]))
  assert.equal(names["deepseek-v4.1-flash-1017"], "DeepSeek-V4.1-Flash-1017")
  assert.equal(names["deepseek-v4.1-flash-0930"], "Deepseek V4.1 Flash 0930")
})

test("stop never reaches the mainland gateway, which refuses any (#1120, magpie#6342)", () => {
  const stop = (v) => x.prepareChatBody({ model: "GLM-5.2", messages: [], stop: v }).body
  for (const v of [["\n\n"], ["", "###", "Observation:"], "###", "x", "</block>", [], [""], [null, 3], "", null, 7])
    assert.equal("stop" in stop(v), false, JSON.stringify(v))
  assert.equal("stop" in x.prepareChatBody({ model: "GLM-5.2", messages: [] }).body, false)
  // the international station takes a list only (#998)
  const intl = (v) => x.prepareChatBody({ model: "GLM-5.1", messages: [], stop: v }, { station: "international" }).body
  assert.deepEqual(intl("zzz").stop, ["zzz"])
  assert.deepEqual(intl(["", "###", 3, "Observation:"]).stop, ["###", "Observation:"])
  for (const v of [[], [""], [null, 3], "", null, 7]) assert.equal("stop" in intl(v), false, JSON.stringify(v))
})

test("prepareChatBody reshapes a chat into what the gateway accepts and meters", () => {
  const out = x.prepareChatBody({ model: "codearts/GLM-5.2", messages: [], max_tokens: 128000 })
  assert.equal(out.fold, true)
  assert.deepEqual(out.body, { model: "GLM-5.2", messages: [], max_tokens: x.MAX_OUTPUT_TOKENS, thinking: { type: "enabled" }, stream: true })

  const streamed = x.prepareChatBody({ model: "GLM-5.2", messages: [], stream: true, thinking: { type: "disabled" } })
  assert.equal(streamed.fold, false)
  assert.deepEqual(streamed.body.thinking, { type: "disabled" })

  assert.equal(x.prepareChatBody({ model: "GLM-5.2", messages: [] }, { thinking: false }).body.thinking, undefined)
  assert.equal(x.prepareChatBody({ model: "GLM-5.2" }), null)
  assert.equal(x.prepareChatBody(null), null)
})

// GLM holds a tool call's arguments back until the call is written, and the
// gateway's 60 s idle timeout cuts a long one off; `tool_stream` streams them.
test("a GLM chat with tools asks for its tool arguments streamed", () => {
  const tools = [{ type: "function", function: { name: "write_file", parameters: { type: "object", properties: {} } } }]
  for (const model of ["glm-5.3-flash", "codearts/glm-5.3", "GLM-5.2", "glm-5.2-sft-harmony"]) {
    const out = x.prepareChatBody({ model, messages: [], tools })
    assert.equal(out.body.tool_stream, true, model)
    assert.equal(out.toolStream, true, model)
  }
  // nothing to stream: no tools, or an empty list
  assert.equal("tool_stream" in x.prepareChatBody({ model: "glm-5.3-flash", messages: [] }).body, false)
  assert.equal("tool_stream" in x.prepareChatBody({ model: "glm-5.3-flash", messages: [], tools: [] }).body, false)
  // not a GLM: its arguments already stream
  const ds = x.prepareChatBody({ model: "deepseek-v4.1-flash-1017", messages: [], tools })
  assert.equal("tool_stream" in ds.body, false)
  assert.equal(ds.toolStream, false)
  // the caller's own word stands
  const said = x.prepareChatBody({ model: "glm-5.3-flash", messages: [], tools, tool_stream: false })
  assert.equal(said.body.tool_stream, false)
  assert.equal(said.toolStream, false)
  // the caller's body is never changed
  const parsed = { model: "glm-5.3-flash", messages: [], tools }
  x.prepareChatBody(parsed)
  assert.equal("tool_stream" in parsed, false)
})

// The caller's level is the gateway's own (measured 2026-11-03: none, low,
// medium, high, xhigh and max are accepted, every other value is a 400), and a
// level that was named is passed on as it is: `thinking: enabled` would
// overrule it. "No thinking" is the switch, not the level: `reasoning_effort:
// none` alone still thought (89 to 135 characters of it).
test("the caller's reasoning level is the model's own", () => {
  // A level the model takes is passed on as it is: `thinking: enabled` would
  // overrule it.
  for (const level of ["low", "medium", "high", "xhigh", "max"]) {
    const out = x.prepareChatBody({ model: "deepseek-v4.1-flash-1017", messages: [], reasoning_effort: level })
    assert.equal(out.body.reasoning_effort, level)
    assert.equal(out.body.thinking, undefined, level + " is the level; nothing else is asked")
  }

  // A host's word for no thinking is the gateway's way of not thinking.
  for (const word of ["off", "disabled", "none"]) {
    const out = x.prepareChatBody({ model: "deepseek-v4.1-flash-1017", messages: [], reasoning_effort: word })
    assert.deepEqual(out.body.thinking, { type: "disabled" }, word + " means no thinking")
    assert.equal("reasoning_effort" in out.body, false, "the level would only be a hint")
  }

  // A level the model does not take would turn the whole request away (a 400),
  // so it is dropped and the request goes as the model serves it.
  const notTaken = x.prepareChatBody({ model: "glm-5.3-flash", messages: [], reasoning_effort: "medium" })
  assert.equal("reasoning_effort" in notTaken.body, false, "glm-5.3-flash takes no medium")
  assert.deepEqual(x.prepareChatBody({ model: "glm-5.3-flash", messages: [], reasoning_effort: "high" }).body.reasoning_effort, "high")

  // A word no model takes is dropped as well.
  assert.equal("reasoning_effort" in x.prepareChatBody({ model: "deepseek-v4.1-flash-1017", messages: [], reasoning_effort: "loud" }).body, false)

  // A caller that said nothing still gets the thinking, as before.
  assert.deepEqual(x.prepareChatBody({ model: "deepseek-v4.1-flash-1017", messages: [] }).body.thinking, { type: "enabled" })
  // A caller that said so itself is not overruled.
  assert.deepEqual(x.prepareChatBody({ model: "deepseek-v4.1-flash-1017", messages: [], thinking: { type: "disabled" } }).body.thinking, { type: "disabled" })
})

// The free model's TPM limit, word for word as the gateway sent it in a 200.
const tpmEvent = 'data:{"text":"[DONE]","error_code":"InferHub.ModelArts.81111.429","error_msg":"The model TPM limit has been significantly exceeded. Please reduce the request rate and retry later."}'

test("classifyHead tells an answer from an embedded error", () => {
  const role = `data: ${JSON.stringify({ choices: [{ delta: { role: "assistant" } }] })}\n\n`
  const content = `data: ${JSON.stringify({ choices: [{ delta: { content: "hi" } }] })}\n\n`
  const cap = `data: {"error_code":"TM.00001041","error_msg":"并发会话数已达上限(3个)"}\n\n`
  assert.equal(x.classifyHead(role, false), undefined) // a role-only delta decides nothing
  assert.equal(x.classifyHead(role + content, false), "answer")
  assert.equal(x.classifyHead(role + cap, false), "TM.00001041")
  assert.equal(x.classifyHead(`data: {"error_code":"TM.00001041"`, false), undefined) // not whole yet
  assert.equal(x.classifyHead("", true), "answer")
  assert.equal(x.classifyHead(JSON.stringify({ choices: [{ message: { content: "x" } }] }), true), "answer")
  // The free model's TPM limit, as the gateway sends it: no space after
  // `data:`, a code of several parts, and a "[DONE]" that is no end.
  assert.equal(x.classifyHead(`${tpmEvent}\n\n`, false), "InferHub.ModelArts.81111.429")
  assert.equal(x.classifyHead(`data: ${JSON.stringify({ text: "[DONE]" })}\n\n`, false), undefined)
  assert.equal(x.classifyHead(role + "data: [DONE]\n\n", false), "answer")
})

test("errorCodeOf / errorMessageOf / isRateLimitCode read the gateway's errors", () => {
  const text = '{"error_code":"InferHub.4291.200","error_msg":"insufficient \\"quota\\""}'
  assert.equal(x.errorCodeOf(text), "InferHub.4291.200")
  assert.equal(x.errorMessageOf(text), 'insufficient "quota"')
  for (const code of ["InferHub.ModelArts.81111.429", "TM.00001041", "APIG.0602", "81114.429", "STS5.1806"]) {
    assert.equal(x.errorCodeOf(`{"error_code":"${code}"}`), code)
  }
  assert.equal(x.errorCodeOf('{"code":"build"}'), "", "a word is no code")
  assert.equal(x.isRateLimitCode("InferHub.ModelArts.81111.429"), true)
  assert.equal(x.isRateLimitCode("InferHub.4291.200"), true)
  assert.equal(x.isRateLimitCode("81111.429"), true)
  assert.equal(x.isRateLimitCode("InferHub.002002009.404"), false)
  assert.equal(x.isStaleCredential('{"error_code":"APIG.0602"}'), true)
  assert.equal(x.isStaleCredential('{"error_code":"APIG.0301","error_msg":"verify ak sk signature fail"}'), true)
})

test("accountIdentityOf reads the signer from the refresh token's user_profile", () => {
  const b64u = (o) => Buffer.from(JSON.stringify(o)).toString("base64url")
  const profile = { principal_urn: "iam::d1:user:alice", user_name: "alice" }
  const asString = `h.${b64u({ user_profile: JSON.stringify(profile) })}.s`
  assert.deepEqual(x.accountIdentityOf({ refresh_token: asString }), { id: "iam::d1:user:alice", name: "alice" })
  const asB64 = `h.${b64u({ user_profile: b64u(profile) })}.s`
  assert.deepEqual(x.accountIdentityOf({ refresh_token: asB64 }), { id: "iam::d1:user:alice", name: "alice" })
  assert.deepEqual(x.accountIdentityOf({ refresh_token: "opaque", user_name: "bob" }), { id: "bob", name: "bob" })
})

// A credential whose refresh token carries the IAM claims a real one does.
function credWithProfile(claims) {
  const b64u = (o) => Buffer.from(JSON.stringify(o)).toString("base64url")
  return {
    access_key_id: "AK",
    secret_access_key: "SK",
    security_token: "ST",
    refresh_token: `h.${b64u({ user_profile: JSON.stringify(claims) })}.s`,
  }
}

test("maskPhone shows a number a person can tell apart, or nothing", () => {
  // Huawei Cloud IAM answers `0086-13800138000`; the other magpie cards show
  // `138****8000`.
  assert.equal(x.maskPhone("0086-13800138000"), "138****8000")
  assert.equal(x.maskPhone("+86 138 0013 8000"), "138****8000")
  assert.equal(x.maskPhone("13800138000"), "138****8000")
  // Too short to be a number: no name, so the caller falls back.
  assert.equal(x.maskPhone(""), "")
  assert.equal(x.maskPhone("12345"), "")
  assert.equal(x.maskPhone(undefined), "")
})

test("accountIdentityOf names an account by its phone, never by IAM's ids", () => {
  const b64u = (o) => Buffer.from(JSON.stringify(o)).toString("base64url")
  const profile = { principal_urn: "iam::d1:user:hw12323", account_name: "hw12323" }
  const token = `h.${b64u({ user_profile: JSON.stringify(profile) })}.s`
  // The phone read from IAM stands in front of `hw12323` and of the URN.
  assert.deepEqual(x.accountIdentityOf({ refresh_token: token, user_phone: "138****8000" }), {
    id: "iam::d1:user:hw12323",
    name: "138****8000",
  })
  // Without one, the account name — while `id` stays the URN magpie keys by.
  assert.deepEqual(x.accountIdentityOf({ refresh_token: token }), { id: "iam::d1:user:hw12323", name: "hw12323" })
})

test("accountIdentityOf never makes an IAM id the account's name", () => {
  const b64u = (o) => Buffer.from(JSON.stringify(o)).toString("base64url")
  const urn = "iam::d1:user:hw123456789012345"
  // The claim names the signer only by its IAM ids. With no phone read there is
  // no name to show: `id` keeps the URN, `name` is empty (the host falls back
  // to the provider's name) — never the URN.
  for (const profile of [
    { principal_urn: urn, user_name: urn, account_name: urn, domain_name: urn },
    { principal_urn: urn, user_name: "hw123456789012345" },
  ]) {
    const token = `h.${b64u({ user_profile: JSON.stringify(profile) })}.s`
    assert.deepEqual(x.accountIdentityOf({ refresh_token: token }), { id: urn, name: "" })
  }
  // A credential without a `user_profile` is the same: `id` is the URN, and
  // `user_name` is not a name.
  assert.deepEqual(x.accountIdentityOf({ refresh_token: "opaque", user_name: urn }), { id: urn, name: "" })
})

test("looksLikeIdentifier spots the shapes IAM writes, and leaves names alone", () => {
  for (const id of [
    "iam::d1:user:hw123456789012345",
    "urn:ietf:params:oauth:jwt",
    "0123456789abcdef0123456789abcdef",
    "123e4567-e89b-12d3-a456-426614174000",
    "hw123456789012345",
  ]) {
    assert.equal(x.looksLikeIdentifier(id), true, id)
  }
  for (const name of ["alice", "138****8000", "a@b.com", "", "hw123"]) {
    assert.equal(x.looksLikeIdentifier(name), false, name)
  }
})

test("fetchAccountPhone reads IAM with the account's own credentials, and only once", async () => {
  const seen = []
  const cred = credWithProfile({ principal_id: "uid-1" })
  const fetcher = async (url, init) => {
    seen.push([String(url), new Headers(init.headers).get("authorization")])
    return new Response(JSON.stringify({ user: { name: "hw12323", phone: "0086-13800138000" } }), { status: 200 })
  }
  assert.equal(await x.fetchAccountPhone(cred, fetcher), "138****8000")
  assert.equal(seen.length, 1)
  assert.equal(seen[0][0], "https://iam.cn-north-4.myhuaweicloud.com/v3.0/OS-USER/users/uid-1")
  assert.ok(String(seen[0][1]).startsWith("SDK-HMAC-SHA256 "), "signed, like every other call of the account")
  // The number does not change: the second read is free.
  assert.equal(await x.fetchAccountPhone(cred, fetcher), "138****8000")
  assert.equal(seen.length, 1)
})

test('fetchAccountPhone is best effort — no claim, a refusal, or no number gives ""', async () => {
  // No `principal_id` in the token: IAM is never called.
  const unreadable = { access_key_id: "AK", secret_access_key: "SK", security_token: "ST", refresh_token: "R" }
  assert.equal(await x.fetchAccountPhone(unreadable, async () => { throw new Error("must not be called") }), "")
  const cred = credWithProfile({ principal_id: "uid-2" })
  assert.equal(await x.fetchAccountPhone(cred, async () => new Response("{}", { status: 403 })), "")
  assert.equal(
    await x.fetchAccountPhone(cred, async () => new Response(JSON.stringify({ user: { name: "hw12323" } }), { status: 200 })),
    "",
  )
})

test("usage names an account by the phone its credential carries", async () => {
  const cred = { ...(await makeCred()), user_phone: "138****8000" }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, {
    fetch: async () => new Response(JSON.stringify({ metrics: [
      { name: "usageTotalPackageCredit", package_credit_amount: 500, package_credit_remain: 500 },
    ] }), { status: 200 }),
    ledgerPath: path.join(ledgerDir, "unused.json"),
  })
  const usage = await plugin.auth.usage(async () => makeAuth(cred))
  assert.equal(usage.user, "138****8000")
  assert.equal(usage.windows.length > 0, true, "the phone must not replace the windows")
})

// A clean read is the credential requests use working now, so it says
// "renewed" and takes off a lapse magpie marked before (a request's 401, a
// renewal that failed), as agy-cli (plugins#2309) and agy-tui (0.1.96) do.
// It said "kept", which leaves magpie's mark as it is: the account stayed
// signed out while its credits read fine. A failed read still says nothing
// of the sign-in.
test("a clean usage read says renewed, so magpie's signed-out mark goes; a failed one doesn't", async () => {
  const cred = await makeCred()
  let answer = () => new Response(JSON.stringify({ metrics: [
    { name: "usageTotalPackageCredit", package_credit_amount: 500, package_credit_remain: 400 },
  ] }), { status: 200 })
  const fetcher = async (url) => {
    if (String(url).endsWith("/snap-manager/v1/statistics/plugin")) return answer()
    return new Response("", { status: 404 })
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher, ledgerPath: path.join(ledgerDir, "usage-renewed.json") })
  const read = await plugin.auth.usage(async () => makeAuth(cred))
  assert.equal(read.error, undefined)
  assert.equal(read.windows.length > 0, true)
  assert.equal(read.signIn, "renewed")
  answer = () => new Response("Service Unavailable", { status: 503 })
  const failed = await plugin.auth.usage(async () => makeAuth(cred))
  assert.match(failed.error, /503/)
  assert.notEqual(failed.signIn, "renewed")
})

test("a renewal keeps the account's name and its uid, with the phone in the credential", async () => {
  const saved = []
  const client = { auth: { set: async ({ body }) => { saved.push(body) } } }
  const cred = {
    ...(await makeCred()),
    user_phone: "138****8000",
    refresh_token: credWithProfile({ principal_urn: "iam::d:user:hw123" }).refresh_token,
  }
  const account = await x.persistCredential(client, { accountId: "iam::d:user:hw123", uid: "iam::d:user:hw123" }, cred)
  assert.equal(saved.length, 1)
  // accountId is the identity: it must not be renamed (magpie keys the user's
  // own settings by it). The phone lives in the credential and is shown by usage.
  assert.equal(saved[0].accountId, "iam::d:user:hw123")
  assert.equal(saved[0].uid, "iam::d:user:hw123")
  assert.equal(JSON.parse(saved[0].access).user_phone, "138****8000")
  assert.equal(account.accountId, "iam::d:user:hw123")
})

test("accountSessionIds is stable per account and differs between accounts", async () => {
  const a = await x.accountSessionIds({ session_id: "s1", access_key_id: "AK1" })
  assert.deepEqual(await x.accountSessionIds({ session_id: "s1", access_key_id: "AK2" }), a)
  assert.notDeepEqual(await x.accountSessionIds({ session_id: "s2", access_key_id: "AK1" }), a)
  assert.match(a.sessionId, /^[0-9a-f]{32}$/)
  assert.match(a.chatId, /^[0-9a-f]{32}$/)
})

test("createConcurrencyGate caps permits, admits in order, and honours abort", async () => {
  const gate = x.createConcurrencyGate(2)
  const r1 = await gate.acquire()
  const r2 = await gate.acquire()
  let third = false
  const p3 = gate.acquire().then((r) => { third = true; return r })
  const ctl = new AbortController()
  const p4 = gate.acquire(ctl.signal)
  await new Promise((r) => setTimeout(r, 5))
  assert.equal(third, false)
  assert.equal(gate.waiting, 2)
  ctl.abort()
  await assert.rejects(p4, { name: "AbortError" })
  r1()
  r1() // a second release is a no-op
  const r3 = await p3
  assert.equal(gate.active, 2)
  r2()
  r3()
  assert.equal(gate.active, 0)
})

test("credentialOf round-trips a credential stored in the access field", async () => {
  const keyPair = await x.generateDpopKeyPair()
  const cred = x.credentialFromTokenResponse(
    { credentials: { access_key_id: "AK", secret_access_key: "SK", security_token: "ST", expiration: "2030-01-01T00:00:00Z" }, refresh_token: "R" },
    "verifier",
    keyPair,
  )
  const auth = { type: "oauth", access: JSON.stringify(cred), refresh: "R" }
  const back = x.credentialOf(auth)
  assert.equal(back.access_key_id, "AK")
  assert.equal(back.refresh_token, "R")
  assert.equal(back.code_verifier, "verifier")
  assert.deepEqual(back.dpop_private_key_jwk, keyPair.privateKeyJwk)
  assert.equal(x.credentialOf({ type: "api", key: "k" }), null)
})

test("expiresFromCredential parses the STS expiration or falls back to +1d", () => {
  assert.equal(x.expiresFromCredential({ expires_at: "2030-01-01T00:00:00Z" }), Date.parse("2030-01-01T00:00:00Z"))
  const soon = x.expiresFromCredential({})
  assert.ok(soon > Date.now() + 86_000_000 && soon <= Date.now() + 86_400_000)
})

test("buildOAuthLoginUrl matches the real IDE parameters", () => {
  const url = new URL(x.buildOAuthLoginUrl(12345, { codeChallenge: "CH" }, "TICKET"))
  assert.equal(url.origin + url.pathname, "https://codearts.huaweicloud.com/portal/authorize")
  const q = url.searchParams
  assert.equal(q.get("client_id"), "codearts-agent")
  assert.equal(q.get("uri_scheme"), "codearts-agent")
  assert.equal(q.get("port"), "12345")
  assert.equal(q.get("code_challenge"), "CH")
  assert.equal(q.get("code_challenge_method"), "SHA-256")
  assert.equal(q.get("ticket_id"), "TICKET")
  assert.equal(q.get("plugin-name"), "snap_AIIDE")
  // The real plugin never sends auth_callback_url (portal derives it from port).
  assert.equal(q.has("auth_callback_url"), false)
  assert.equal(q.get("locale"), "zh-cn")
})

test("the international sign-in opens Huawei Cloud's international login, then its portal (#1090)", () => {
  const login = new URL(x.buildOAuthLoginUrl(12345, { codeChallenge: "CH" }, "TICKET", x.STATIONS.international))
  assert.equal(login.origin + login.pathname, "https://auth.huaweicloud.com/authui/login")
  assert.equal(login.searchParams.get("site"), "intl")
  assert.equal(login.searchParams.get("locale"), "en-us")
  const service = new URL(login.searchParams.get("service"))
  assert.equal(service.origin + service.pathname, "https://codearts.ap-southeast-1.huaweicloud.com/portal/authorize")
  assert.equal(service.searchParams.get("locale"), "en-us")
  assert.equal(service.searchParams.get("port"), "12345")
  assert.equal(service.searchParams.get("code_challenge"), "CH")
  assert.equal(service.searchParams.get("ticket_id"), "TICKET")
  assert.equal(service.searchParams.get("client_id"), "codearts-agent")
  assert.equal(
    x.buildPortalLoginResultUrl(true, x.STATIONS.international),
    "https://codearts.ap-southeast-1.huaweicloud.com/portal/login?login_succeed=true&uri_scheme=codearts-agent&locale=en-us",
  )
  assert.equal(
    x.buildPortalLoginResultUrl(true),
    "https://codearts.huaweicloud.com/portal/login?login_succeed=true&uri_scheme=codearts-agent&locale=zh-cn",
  )
})

test("usageFromStatistics maps credit metrics to windows with real numbers", () => {
  const usage = x.usageFromStatistics({
    package: { package_name_cn: "企业版" },
    metrics: [
      { name: "usageTotalPackageCredit", package_credit_amount: 1000, package_credit_remain: 250, package_credit_used: 750 },
      { name: "usageBasicPackageCredit", package_credit_amount: 1000, package_credit_remain: 250, package_credit_used: 750 },
      { name: "usageOnDemandPackageCredit", package_credit_amount: 20000, package_credit_remain: 20000 },
    ],
  })
  assert.equal(usage.plan, "企业版")
  assert.equal(usage.signIn, "renewed")
  // The buckets are listed first, then the package total, all with display
  // numbers; only the total may pause the account, the buckets are aside.
  assert.deepEqual(usage.windows, [
    { name: "基础积分包", used: 75, display: "750 / 1000", amount: 750, limit: 1000, unit: "credits", aside: true },
    { name: "按需积分包", used: 0, display: "0 / 2.0万", amount: 0, limit: 20000, unit: "credits", aside: true },
    { name: "总积分", used: 75, display: "750 / 1000", amount: 750, limit: 1000, unit: "credits" },
  ])
})

test("usageFromStatistics puts the total after the buckets and before the free pool, whatever order the vendor lists", () => {
  const usage = x.usageFromStatistics(
    {
      metrics: [
        { name: "usageTotalPackageCredit", package_credit_amount: 5000, package_credit_remain: 4100 },
        { name: "usageBasicPackageCredit", package_credit_amount: 4000, package_credit_remain: 3100 },
        { name: "usageBonusPackageCredit", package_credit_amount: 1000, package_credit_remain: 1000 },
      ],
    },
    { result: { daily_token_limit: 10_000_000, daily_tokens_used: 0 } },
  )
  // two buckets on the card's first row, the total on the next
  assert.deepEqual(usage.windows.map((w) => w.name), ["基础积分包", "赠送积分包", "总积分", "免费额度"])
})

test("usageFromStatistics adds the free daily pool as an aside window for the free models", () => {
  const usage = x.usageFromStatistics(
    { metrics: [{ name: "usageTotalPackageCredit", package_credit_amount: 1000, package_credit_remain: 1000 }] },
    { result: { daily_token_limit: 10_000_000, daily_tokens_used: 2_500_000 } },
  )
  const free = usage.windows.find((w) => w.name === "免费额度")
  assert.equal(free.used, 25)
  assert.equal(free.display, "250.0万 / 1000.0万")
  assert.equal(free.unit, "tokens")
  assert.equal(free.aside, true)
  assert.ok(free.models.includes("glm-5.3-flash"))
  assert.equal(x.benefitWindow({ result: {} }), undefined)
})

test("usageFromStatistics: the monthly buckets reset at end_date, expiring credits are said", () => {
  const usage = x.usageFromStatistics({
    end_date: "2026-11-01",
    metrics: [
      { name: "usageTotalPackageCredit", package_credit_amount: 6500, package_credit_remain: 6000 },
      { name: "usageBasicPackageCredit", package_credit_amount: 500, package_credit_remain: 0 },
      { name: "usageBonusPackageCredit", package_credit_amount: 6000, package_credit_remain: 6000, package_credit_expiring_amount: 1000 },
    ],
  })
  const [basic, bonus, total] = usage.windows
  const reset = new Date(Date.parse("2026-10-31T16:00:00Z")).toISOString()
  assert.equal(total.resetsAt, reset)
  assert.equal(basic.resetsAt, reset)
  assert.equal(bonus.resetsAt, undefined, "given credits don't come back at the month's end")
  assert.equal(bonus.display, "0 / 6000 · 1000 即将过期")
})

test("usageFromStatistics: the soonest check-in credits to lapse show on the bonus bucket", () => {
  const now = Date.now()
  const day = 86_400_000
  const grants = [
    { at: new Date(now - 40 * day).toISOString(), credit: 1000, expiresAt: new Date(now - 10 * day).toISOString() }, // gone
    { at: new Date(now - 25 * day).toISOString(), credit: 1000, expiresAt: new Date(now + 5 * day).toISOString() },
    { at: new Date(now - 2 * day).toISOString(), credit: 1000, expiresAt: new Date(now + 28 * day).toISOString() },
  ]
  const usage = x.usageFromStatistics({
    metrics: [
      { name: "usageTotalPackageCredit", package_credit_amount: 7000, package_credit_remain: 6500 },
      { name: "usageBonusPackageCredit", package_credit_amount: 2000, package_credit_remain: 1500, package_credit_expiring_amount: 1000 },
    ],
  }, undefined, { grants })
  const bonus = usage.windows.find((w) => w.name === "赠送积分包")
  assert.equal(bonus.runsOutAt, grants[1].expiresAt)
  assert.equal(bonus.runsOut, 1000)
  // The total loses them too.
  assert.equal(usage.windows.find((w) => w.name === "总积分").runsOutAt, grants[1].expiresAt)
  assert.equal(x.soonestLapse(x.grantBatches([grants[0]])), undefined)
})

test("an exhausted check-in doesn't stamp its date on the campaign's expiring credits", () => {
  const now = Date.now()
  const day = 86_400_000
  const grants = [
    { at: new Date(now - 2 * day).toISOString(), credit: 50, expiresAt: new Date(now + 1 * day).toISOString() },
    { at: new Date(now - 3 * day).toISOString(), credit: 1000, expiresAt: new Date(now - 1 * day).toISOString() },
  ]
  const campaignEnd = "2026-12-31T15:59:59.000Z" // 12/31 23:59 Beijing
  const stats = (amount, remain, expiring) => ({
    end_date: "2027-01-22",
    metrics: [
      { name: "usageTotalPackageCredit", package_credit_amount: amount, package_credit_remain: remain, package_credit_expiring_amount: expiring },
      { name: "usageBonusPackageCredit", package_credit_amount: amount, package_credit_remain: remain, package_credit_expiring_amount: expiring },
    ],
  })
  const read = (s) => {
    const usage = x.usageFromStatistics(s, undefined, { grants, now, campaignEndAt: Date.parse(campaignEnd) })
    return [usage.windows.find((w) => w.name === "总积分"), usage.windows.find((w) => w.name === "赠送积分包")]
  }
  const [total, bonus] = read(stats(14050, 13995.97, 9995.97))
  assert.equal(bonus.runsOutAt, campaignEnd, "the 50-credit check-in cannot date 9995.97 credits")
  assert.equal(bonus.runsOut, 9995.97)
  assert.equal(total.runsOutAt, campaignEnd)
  assert.equal(total.runsOut, 9995.97)
  // Usage grows, the vendor's expiring falls, and the yellow line follows.
  const [total2, bonus2] = read(stats(14050, 13900, 9900))
  assert.equal(bonus2.runsOut, 9900)
  assert.equal(total2.runsOut, 9900)
})

test("campaignExpiryAt picks the campaign closest to the expiring total", () => {
  const now = Date.parse("2026-12-27T00:00:00Z")
  const items = [
    { campaignId: 2, benefitAmount: 4000, extra: { endTime: "2026-12-30T16:00:00Z" } },
    { campaignId: 34, benefitAmount: 50, extra: { endTime: "2026-12-31T15:59:59Z" } },
    { campaignId: 25, benefitAmount: 10000, extra: { endTime: "2026-12-31T15:59:59Z" } },
  ]
  assert.equal(x.campaignExpiryAt(items, 9988.05, now), Date.parse("2026-12-31T15:59:59Z"))
  assert.equal(x.campaignExpiryAt(items, 0, now), undefined)
  assert.equal(x.campaignExpiryAt([], 9988.05, now), undefined)
})

test("when the ledger has no live batch left, expiring credits still show on the card until the campaign ends", () => {
  const now = Date.now()
  const day = 86_400_000
  const grants = [{ at: new Date(now - 5 * day).toISOString(), credit: 1000, expiresAt: new Date(now - 1 * day).toISOString() }]
  const campaignEnd = "2026-12-31T15:59:59.000Z"
  const usage = x.usageFromStatistics({
    end_date: "2027-01-22",
    metrics: [
      { name: "usageTotalPackageCredit", package_credit_amount: 14050, package_credit_remain: 13995.97, package_credit_expiring_amount: 9995.97 },
      { name: "usageBonusPackageCredit", package_credit_amount: 14050, package_credit_remain: 13995.97, package_credit_expiring_amount: 9995.97 },
    ],
  }, undefined, { grants, now, campaignEndAt: Date.parse(campaignEnd) })
  const total = usage.windows.find((w) => w.name === "总积分")
  const bonus = usage.windows.find((w) => w.name === "赠送积分包")
  assert.equal(bonus.runsOutAt, campaignEnd)
  assert.equal(bonus.runsOut, 9995.97)
  assert.equal(total.runsOutAt, campaignEnd)
  assert.equal(total.runsOut, 9995.97)
  // Nothing expiring: no lapse line at all.
  const spent = x.usageFromStatistics({
    end_date: "2027-01-22",
    metrics: [
      { name: "usageTotalPackageCredit", package_credit_amount: 14050, package_credit_remain: 13995.97, package_credit_expiring_amount: 0 },
      { name: "usageBonusPackageCredit", package_credit_amount: 14050, package_credit_remain: 13995.97, package_credit_expiring_amount: 0 },
    ],
  }, undefined, { grants, now })
  assert.equal(spent.windows.find((w) => w.name === "总积分").runsOutAt, undefined)
})

// #982 (KiMelody), two accounts read 2026-11-11 in Beijing, the numbers as
// filed. B's ledger grant is the last check-in to the millisecond; the vendor
// said nothing is about to lapse on either.
const NOW_982 = Date.parse("2026-11-11T10:00:00Z")
const GRANT_982 = { at: "2026-11-10T16:01:04.916Z", credit: 100, expiresAt: "2026-11-11T16:01:03.812Z" }

test("a spent check-in leaves no lapse on the bucket or the total (#982, account A)", () => {
  const stats = {
    metrics: [
      { name: "usageTotalPackageCredit", package_credit_amount: 600, package_credit_remain: 82.05, package_credit_expiring_amount: 0 },
      { name: "usageBasicPackageCredit", package_credit_amount: 500, package_credit_remain: 82.05, package_credit_expiring_amount: 0 },
      { name: "usageBonusPackageCredit", package_credit_amount: 100, package_credit_remain: 0, package_credit_expiring_amount: 0 },
    ],
  }
  // The ledger's grant, and a vendor batch whose counter lags the bucket.
  const ghost = [{ metric: "usageBonusPackageCredit", amount: 100, left: 100, expiresAt: Date.parse(GRANT_982.expiresAt) }]
  for (const opts of [{ grants: [GRANT_982] }, { batches: ghost }]) {
    const usage = x.usageFromStatistics(stats, undefined, { ...opts, now: NOW_982 })
    const total = usage.windows.find((w) => w.name === "总积分")
    const bonus = usage.windows.find((w) => w.name === "赠送积分包")
    assert.equal(bonus.amount, 100)
    assert.equal(bonus.runsOutAt, undefined)
    assert.equal(total.runsOutAt, undefined, "the total has none of the bonus bucket's credits left to lose")
    assert.equal(total.runsOut, undefined)
    assert.equal(total.expiring, 0)
  }
})

test("a check-in in the ledger is no lapse when the vendor says nothing expires (#982, account B)", () => {
  const stats = (expiring) => ({
    metrics: [
      { name: "usageTotalPackageCredit", package_credit_amount: 4100, package_credit_remain: 2344.81, package_credit_expiring_amount: expiring },
      { name: "usageBonusPackageCredit", package_credit_amount: 4100, package_credit_remain: 2344.81, package_credit_expiring_amount: expiring },
    ],
  })
  const read = (expiring) => {
    const usage = x.usageFromStatistics(stats(expiring), undefined, { grants: [GRANT_982], now: NOW_982 })
    return [usage.windows.find((w) => w.name === "总积分"), usage.windows.find((w) => w.name === "赠送积分包")]
  }
  const [total, bonus] = read(0)
  assert.equal(bonus.amount, 1755.19)
  assert.equal(bonus.used.toFixed(2), "42.81")
  assert.equal(bonus.expiring, 0)
  assert.equal(bonus.runsOutAt, undefined, "the ledger can't say the grant wasn't spent")
  assert.equal(total.runsOutAt, undefined)
  // Said by the vendor, the ledger tells when, and only that much lapses.
  const [total2, bonus2] = read(40)
  assert.equal(bonus2.runsOutAt, GRANT_982.expiresAt)
  assert.equal(bonus2.runsOut, 40)
  assert.equal(total2.runsOutAt, GRANT_982.expiresAt)
  assert.equal(total2.runsOut, 40)
  // Without the vendor's field nothing is known.
  assert.equal(read(undefined)[1].runsOutAt, undefined)
  assert.equal(x.grantBatches([GRANT_982])[0].estimated, true)
})

test("the total's lapse is the buckets' own, each held to what it has left (#982)", () => {
  const at = NOW_982 + 3 * 86_400_000
  const usage = x.usageFromStatistics({
    metrics: [
      { name: "usageTotalPackageCredit", package_credit_amount: 3000, package_credit_remain: 2500 },
      { name: "usageOnDemandPackageCredit", package_credit_amount: 2000, package_credit_remain: 2000 },
      { name: "usageBonusPackageCredit", package_credit_amount: 1000, package_credit_remain: 30 },
    ],
  }, undefined, {
    now: NOW_982,
    batches: [
      { metric: "usageBonusPackageCredit", amount: 1000, left: 400, expiresAt: at },
      { metric: "usageOnDemandPackageCredit", amount: 2000, left: 2000, expiresAt: at + 60 * 86_400_000 },
    ],
  })
  const bonus = usage.windows.find((w) => w.name === "赠送积分包")
  const total = usage.windows.find((w) => w.name === "总积分")
  assert.equal(bonus.runsOut, 30, "never more than the bucket has")
  assert.equal(total.runsOutAt, iso(at))
  assert.equal(total.runsOut, 30)
})

// Shaped as the console's own answers (personal-usage → 获取明细).
const day = 86_400_000
const iso = (ms) => new Date(ms).toISOString()
function creditFetcher(now = Date.now()) {
  const planEnd = now + 31 * day
  // Noon in Beijing, so the check-in a minute later is the same Beijing day
  // whatever the wall clock (#322).
  const signUp = Math.floor((now + 30 * day + 8 * 3600_000) / day) * day + 4 * 3600_000
  const checkin = signUp + 52_000
  const ok = (data) => new Response(JSON.stringify({ code: 0, message: "ok", data }), { status: 200 })
  const fetcher = async (url, init) => {
    const u = String(url)
    const body = init?.body ? JSON.parse(new TextDecoder().decode(init.body)) : undefined
    if (u === x.PACKAGE_CREDIT_PAGE_URL) {
      const list = body.packageTypes.includes("basic")
        ? [{ packageType: "basic", creditAmount: 500.0, creditUsed: 0.0, validityPeriod: "31", expiredTime: iso(planEnd).replace("Z", "+00:00"), status: 1 }]
        : []
      return new Response(JSON.stringify({ list, total: list.length, pageNum: 1, pageSize: 100 }), { status: 200 })
    }
    if (u === x.OPS_CREDIT_OVERVIEW_URL) {
      return ok({ items: [
        { campaignId: 4, campaignTitle: "新用户注册送 4000 积分", totalClaimed: 4000, totalConsumed: 0, totalExpired: 0 },
        { campaignId: 1, campaignTitle: "每日签到领1000积分", totalClaimed: 1000, totalConsumed: 0, totalExpired: 0 },
        { campaignId: 9, campaignTitle: "用完了", totalClaimed: 1000, totalConsumed: 1000, totalExpired: 0 },
      ] })
    }
    if (u === x.OPS_CREDIT_CAMPAIGN_URL(4)) {
      return ok({ campaignId: 4, benefits: [{ status: "CONFIRMED", claimedAmount: 4000, consumedAmount: 0, expiredAmount: 0, claimedAt: iso(signUp - 30 * day), expireAt: iso(signUp) }] })
    }
    if (u === x.OPS_CREDIT_CAMPAIGN_URL(1)) {
      return ok({ campaignId: 1, expirePolicy: { strategy: "DURATION", duration: 30, durationUnit: "DAYS" }, benefits: [{ status: "CONFIRMED", claimedAmount: 1000, consumedAmount: 0, expiredAmount: 0, claimedAt: iso(checkin - 30 * day), expireAt: iso(checkin) }] })
    }
    throw new Error(`unexpected ${u}`)
  }
  return { fetcher, planEnd, signUp, checkin }
}

test("the credit fixture's check-in is its sign-up's Beijing day at any hour (#322)", () => {
  const bj = (ms) => new Date(ms + 8 * 3600_000).toISOString().slice(0, 10)
  const midnight = Date.parse("2026-10-24T16:00:00Z") // 00:00 in Beijing
  for (const now of [midnight - 30_000, midnight - 1, midnight, midnight + 12 * 3600_000]) {
    const { signUp, checkin, planEnd } = creditFetcher(now)
    assert.equal(bj(checkin), bj(signUp))
    assert.ok(signUp > now && checkin < planEnd)
  }
})

test("fetchCreditBatches reads every batch with its own expiry, signed", async () => {
  const { fetcher, planEnd, signUp, checkin } = creditFetcher()
  const seen = []
  const batches = await x.fetchCreditBatches({ access_key_id: "AK", secret_access_key: "SK", security_token: "ST" }, async (url, init) => {
    seen.push([init.method, String(url), new Headers(init.headers).get("authorization")])
    return fetcher(url, init)
  })
  assert.deepEqual(batches, [
    { metric: "usageBasicPackageCredit", amount: 500, left: 500, expiresAt: planEnd },
    { metric: "usageBonusPackageCredit", amount: 4000, left: 4000, expiresAt: signUp },
    { metric: "usageBonusPackageCredit", amount: 1000, left: 1000, expiresAt: checkin },
  ])
  // A spent campaign is not asked for its grants.
  assert.equal(seen.some((s) => s[1] === x.OPS_CREDIT_CAMPAIGN_URL(9)), false)
  assert.ok(seen.every((s) => String(s[2]).startsWith("SDK-HMAC-SHA256 ")))
  // Nothing reached: no batches, so the caller falls back.
  assert.equal(await x.fetchCreditBatches({ access_key_id: "AK", secret_access_key: "SK", security_token: "ST" }, async () => new Response("", { status: 401 })), undefined)
})

test("usage with the vendor's batches: the plan's end is the reset, the grants' the lapse", async () => {
  const cred = await makeCred()
  const { fetcher: credit, planEnd, signUp } = creditFetcher()
  const fetcher = async (url, init) => {
    if (String(url).endsWith("/snap-manager/v1/statistics/plugin")) {
      return new Response(JSON.stringify({
        end_date: "2099-01-01",
        metrics: [
          { name: "usageTotalPackageCredit", package_credit_amount: 5500, package_credit_remain: 5500 },
          { name: "usageBasicPackageCredit", package_credit_amount: 500, package_credit_remain: 500 },
          { name: "usageBonusPackageCredit", package_credit_amount: 5000, package_credit_remain: 5000 },
        ],
      }), { status: 200 })
    }
    if (String(url) === x.BENEFIT_BALANCE_URL) return new Response("", { status: 404 })
    return credit(url, init)
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher, ledgerPath: path.join(ledgerDir, "unused.json") })
  const usage = await plugin.auth.usage(async () => makeAuth(cred))
  const [basic, bonus, total] = usage.windows
  // To the second, from the plan's batch, not end_date's day.
  assert.equal(total.resetsAt, iso(planEnd))
  assert.equal(basic.resetsAt, iso(planEnd))
  assert.equal(basic.runsOutAt, undefined, "the plan's credits come back, they don't lapse")
  // The sign-up grant and that day's check-in lapse together.
  assert.equal(bonus.runsOutAt, iso(signUp))
  assert.equal(bonus.runsOut, 5000)
  assert.equal(total.runsOutAt, iso(signUp))
  assert.equal(total.runsOut, 5000)
})

test("the free pool window comes back at the next Beijing midnight", () => {
  const w = x.benefitWindow({ result: { daily_token_limit: 100, daily_tokens_used: 10 } })
  const at = Date.parse(w.resetsAt)
  assert.ok(at > Date.now() && at - Date.now() <= 86_400_000)
  assert.equal(new Date(at + 8 * 3600 * 1000).toISOString().slice(11, 19), "00:00:00")
})

test("usageFromStatistics reports no credit plan when every bucket is empty", () => {
  const usage = x.usageFromStatistics({
    metrics: [{ name: "usageTotalPackageCredit", package_credit_amount: 0, package_credit_remain: 0 }],
  })
  assert.deepEqual(usage.windows, [])
  assert.equal(usage.error, "该账号无积分额度")
})

test("usageFromStatistics surfaces a business error code", () => {
  const usage = x.usageFromStatistics({ code: 500, message: "boom" })
  assert.equal(usage.error, "boom")
})

test("toBytes normalizes strings and views", async () => {
  assert.deepEqual(await x.toBytes("hi"), buf("hi"))
  assert.deepEqual(await x.toBytes(buf("hi")), buf("hi"))
  assert.equal((await x.toBytes(null)).length, 0)
})

test("isBenefitModel honours the static fallback and the host's prefix", () => {
  assert.equal(x.isBenefitModel("glm-5.3-flash"), true)
  assert.equal(x.isBenefitModel("codearts/glm-5.3-flash"), true)
  assert.equal(x.isBenefitModel("deepseek-v4-flash-0731"), true)
  // The bare id is a different, paid model.
  assert.equal(x.isBenefitModel("deepseek-v4-flash"), false)
  assert.equal(x.isBenefitModel("GLM-5.2"), false)
})

test("isBenefitModel / isRegularModel read the account's own lists once it has them", () => {
  const state = { benefit: new Set(["glm-5.3-flash"]), regular: new Set(["GLM-5.2"]), noBenefit: new Set() }
  assert.equal(x.isBenefitModel("deepseek-v4.1-flash", state), false, "the fallback no longer stands")
  assert.equal(x.isBenefitModel("glm-5.3-flash", state), true)
  state.noBenefit.add("glm-5.3-flash")
  assert.equal(x.isBenefitModel("glm-5.3-flash", state), false)
  assert.equal(x.isRegularModel("GLM-5.2", state), true)
  assert.equal(x.isRegularModel("glm-5.3-flash", state), false)
  assert.equal(x.isRegularModel("anything", { regular: null }), true, "not known yet")
})

// ---- remote model list -----------------------------------------------------

const gatewayBody = JSON.stringify({
  result: {
    models: [
      { model_id: "glm-5.3-flash", model_name: "glm-5.3-flash" },
      { model_id: "deepseek-v4-flash-0731", model_name: "deepseek-v4-flash-0731" },
      { model_id: "Qwen3-VL-235B", model_name: "Qwen3-VL-235B" },
    ],
  },
})
const builtinBody = JSON.stringify({ builtinModels: [{ model_id: "GLM-5.2", model_name: "GLM-5.2" }] })

function modelsFetcher(seen, { claim = "0000", agents, detail } = {}) {
  return async (url, init) => {
    const u = String(url)
    seen.push({ url: u, method: init?.method, auth: new Headers(init?.headers).get("authorization") })
    if (u === x.BENEFIT_CLAIM_URL) return new Response(JSON.stringify({ error_code: claim, error_msg: claim === "0000" ? "ok" : "权益不存在" }), { status: 200 })
    if (u === x.AGENT_LIST_URL) return new Response(JSON.stringify(agents ?? { total: 0, agents: [] }), { status: 200 })
    if (u.startsWith(`${x.AGENT_DETAIL_URL("")}`)) return new Response(JSON.stringify(detail ?? { gpts: { models: [] } }), { status: 200 })
    const body = u.includes("opengw") ? gatewayBody : builtinBody
    return new Response(body, { status: 200 })
  }
}

test("fetchRemoteModels merges both endpoints, filters VL, and keeps the published ids", async () => {
  const seen = []
  const models = await x.fetchRemoteModels(
    { access_key_id: "AK", secret_access_key: "SK", security_token: "ST" },
    modelsFetcher(seen),
  )
  const ids = models.map((m) => m.id)
  assert.deepEqual(ids, ["glm-5.3-flash", "deepseek-v4-flash-0731", "GLM-5.2"])
  // Everything gateway/config publishes is a free model.
  assert.deepEqual(models.map((m) => m.benefit === true), [true, true, false])
  assert.ok(seen.every((s) => String(s.auth).startsWith("SDK-HMAC-SHA256")))
})

test("signedGet returns undefined on a non-2xx response", async () => {
  const fetcher = async () => new Response("nope", { status: 401 })
  const text = await x.signedGet(x.SNAP_MODEL_BUILTIN_URL, { access_key_id: "AK", secret_access_key: "SK", security_token: "ST" }, fetcher)
  assert.equal(text, undefined)
})

// ---- plugin hooks ----------------------------------------------------------

function makeAuth(cred) {
  return { type: "oauth", access: JSON.stringify(cred), refresh: cred.refresh_token, expires: x.expiresFromCredential(cred) }
}

async function makeCred() {
  const keyPair = await x.generateDpopKeyPair()
  return x.credentialFromTokenResponse(
    { credentials: { access_key_id: "AK", secret_access_key: "SK", security_token: "ST", expiration: "2030-01-01T00:00:00Z" }, refresh_token: "R" },
    "verifier",
    keyPair,
  )
}

test("plugin exposes config, provider.models, and an oauth auth method", async () => {
  const plugin = await CodeArtsAuthPlugin({ client: {} }, {})
  assert.equal(typeof plugin.config, "function")
  assert.equal(plugin.provider.id, "codearts")
  assert.equal(plugin.auth.provider, "codearts")
  assert.ok(plugin.auth.methods.length >= 2)
  assert.equal(plugin.auth.methods[0].type, "oauth")
  assert.equal(plugin.auth.methods.at(-1).type, "oauth")
  assert.equal(typeof plugin.auth.checkin, "function")
  assert.equal(plugin.auth.maxConcurrency, x.ACCOUNT_MAX_INFLIGHT)

  const config = {}
  await plugin.config(config)
  const p = config.provider.codearts
  assert.equal(p.npm, "@ai-sdk/openai-compatible")
  assert.equal(p.api, x.CHAT_API_BASE)
  assert.ok(p.models["GLM-5.2"])
  assert.equal(p.models["GLM-5"], undefined)
  // The output budget is declared; nothing is called free before the
  // account's own list says so.
  assert.equal(p.models["GLM-5.2"].limit.output, x.MAX_OUTPUT_TOKENS)
  assert.equal(p.models["GLM-5.2"].free, undefined)
  assert.equal(p.models["glm-5.3-flash"].free, undefined)
})

const CHAT_URL = "https://snap-access.cn-north-4.myhuaweicloud.com/api/v2/chat/completions"
const sse = (...events) => events.map((e) => `data: ${typeof e === "string" ? e : JSON.stringify(e)}\n\n`).join("")
const sseResponse = (text) => new Response(text, { status: 200, headers: { "content-type": "text/event-stream" } })
const chatInit = (body) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
const okStream = sse(
  { id: "c1", model: "GLM-5.2", choices: [{ index: 0, delta: { role: "assistant" } }] },
  { id: "c1", choices: [{ index: 0, delta: { content: "你好" } }] },
  { id: "c1", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
  "[DONE]",
)
const fastRetry = { retryDelays: [1], retryBudgetMs: 2_000 }

test("loader signs each chat request with SDK-HMAC-SHA256 and sends it metered", async () => {
  const cred = await makeCred()
  const seen = []
  const fetcher = async (url, init) => {
    seen.push({ url: String(url), init })
    return sseResponse(okStream)
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  assert.equal(loaded.baseURL, x.CHAT_API_BASE)

  const res = await loaded.fetch(CHAT_URL, chatInit({ model: "codearts/GLM-5.2", messages: [] }))

  const headers = new Headers(seen[0].init.headers)
  assert.match(headers.get("authorization"), /^SDK-HMAC-SHA256 Access=AK,/)
  assert.equal(headers.has("lang"), false)
  assert.match(headers.get("chat-id"), /^[0-9a-f]{32}$/)
  assert.match(headers.get("session-id"), /^[0-9a-f]{32}$/)
  assert.equal(headers.has("maas_type"), false)
  // The body signed and sent: bare model, explicit thinking, streamed.
  assert.deepEqual(JSON.parse(new TextDecoder().decode(seen[0].init.body)), {
    model: "GLM-5.2", messages: [], thinking: { type: "enabled" }, stream: true,
  })
  // The caller asked for JSON, so the stream comes back folded.
  assert.equal(res.headers.get("content-type"), "application/json")
  const json = await res.json()
  assert.equal(json.object, "chat.completion")
  assert.deepEqual(json.choices[0].message, { role: "assistant", content: "你好" })
  assert.equal(json.choices[0].finish_reason, "stop")
})

test("one account keeps one Chat-Id/Session-Id across requests and loaders", async () => {
  const cred = await makeCred()
  const seen = []
  const fetcher = async (url, init) => {
    seen.push(new Headers(init.headers))
    return sseResponse(okStream)
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher })
  const a = await plugin.auth.loader(async () => makeAuth(cred))
  const b = await plugin.auth.loader(async () => makeAuth(cred))
  await (await a.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [] }))).text()
  await (await a.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [] }))).text()
  await (await b.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [] }))).text()
  assert.equal(new Set(seen.map((h) => h.get("chat-id"))).size, 1)
  assert.equal(new Set(seen.map((h) => h.get("session-id"))).size, 1)
})

test("a streaming caller gets the upstream stream intact, peeked bytes included", async () => {
  const cred = await makeCred()
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: async () => sseResponse(okStream) })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const res = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [], stream: true }))
  assert.equal(res.status, 200)
  assert.equal(await res.text(), okStream)
})

test("a folded answer keeps reasoning, tool calls and usage apart", async () => {
  const cred = await makeCred()
  const stream = sse(
    { id: "c2", model: "deepseek-v4.1-flash", choices: [{ delta: { reasoning_content: "想一想" } }] },
    { id: "c2", choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "read", arguments: '{"pa' } }] } }] },
    { id: "c2", choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'th":"a"}' } }] } }] },
    { id: "c2", choices: [{ delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12 } },
    "[DONE]",
  )
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: async () => sseResponse(stream) })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const json = await (await loaded.fetch(CHAT_URL, chatInit({ model: "deepseek-v4.1-flash", messages: [] }))).json()
  const msg = json.choices[0].message
  assert.equal(msg.content, "")
  assert.equal(msg.reasoning_content, "想一想")
  assert.deepEqual(msg.tool_calls, [{ id: "call_1", type: "function", function: { name: "read", arguments: '{"path":"a"}' } }])
  assert.equal(json.choices[0].finish_reason, "tool_calls")
  assert.deepEqual(json.usage, { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12 })
})

// ---- tool names over CodeArts' 64 characters (#432) -------------------------

// The reporter's tool, word for word: ZCode's android emulator MCP, 71 long.
const ANDROID_TOOL = "mcp__plugin_android-emulator_android-emulator__android_discover_project"
const toolOf = (name) => ({ type: "function", function: { name, description: "d", parameters: { type: "object", properties: {} } } })
const sentOf = (init) => JSON.parse(new TextDecoder().decode(init.body))

test("a tool name over 64 goes cut to 64: its first 55, _ and 8 hex of its SHA-256", async () => {
  assert.equal(ANDROID_TOOL.length, 71)
  const body = {
    model: "GLM-5.2",
    tools: [toolOf(ANDROID_TOOL), toolOf("read")],
    tool_choice: { type: "function", function: { name: ANDROID_TOOL } },
    messages: [
      { role: "user", content: "find the project" },
      { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: ANDROID_TOOL, arguments: "{}" } }] },
      { role: "tool", tool_call_id: "c1", name: ANDROID_TOOL, content: "ok" },
    ],
  }
  const { body: sent, names } = x.prepareChatBody(structuredClone(body))
  const hex = (await x.sha256Hex(new TextEncoder().encode(ANDROID_TOOL))).slice(0, 8)
  const cut = `${ANDROID_TOOL.slice(0, 55)}_${hex}`
  assert.equal(cut.length, 64)
  assert.equal(sent.tools[0].function.name, cut)
  assert.equal(sent.tools[1].function.name, "read")
  assert.equal(sent.tool_choice.function.name, cut)
  assert.equal(sent.messages[1].tool_calls[0].function.name, cut)
  assert.equal(sent.messages[2].name, cut)
  assert.deepEqual([...names], [[cut, ANDROID_TOOL]])
  // The same on the next request, so the history keeps matching its tool.
  assert.equal(x.prepareChatBody(structuredClone(body)).body.tools[0].function.name, cut)
  // Names that fit leave the body as it was, and nothing to put back.
  const fits = { model: "GLM-5.2", tools: [toolOf("read"), toolOf("x".repeat(64))], messages: [] }
  const plain = x.prepareChatBody(structuredClone(fits))
  assert.equal(plain.names, null)
  assert.deepEqual(plain.body.tools, fits.tools)
})

test("cut names never collide: alike for 55, or the cut of one being another tool's own name", () => {
  const a = `${ANDROID_TOOL}_a_long_tail`
  const b = `${ANDROID_TOOL}_b_long_tail`
  const taken = x.cutToolName(a, 0) // a tool the agent itself calls by a's cut
  const { body, names } = x.prepareChatBody({ model: "GLM-5.2", tools: [toolOf(a), toolOf(b), toolOf(taken)], messages: [] })
  const sent = body.tools.map((t) => t.function.name)
  assert.equal(new Set(sent).size, 3)
  for (const n of sent) assert.ok(n.length <= x.TOOL_NAME_LIMIT, n)
  // the agent's own short name goes as it is; a's is cut again, with a salt
  assert.equal(sent[2], taken)
  assert.notEqual(sent[0], taken)
  assert.equal(sent[0].slice(0, 55), a.slice(0, 55))
  assert.equal(names.get(sent[0]), a)
  assert.equal(names.get(sent[1]), b)
  assert.equal(names.has(taken), false)
})

test("a streamed tool call names the agent's tool again, whole or in pieces; other events pass byte for byte", async () => {
  const cred = await makeCred()
  const other = `${ANDROID_TOOL}_screenshot`
  const cutA = x.cutToolName(ANDROID_TOOL, 0)
  const cutB = x.cutToolName(other, 0)
  const sentBodies = []
  const head = sse({ id: "c3", model: "GLM-5.2", choices: [{ index: 0, delta: { role: "assistant", content: "" } }] })
  const stream = head + sse(
    // whole in one delta
    { id: "c3", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_a", type: "function", function: { name: cutA, arguments: "" } }] } }] },
    { id: "c3", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"p":1}' } }] } }] },
    // in three pieces, one across the 55th character
    { id: "c3", choices: [{ index: 0, delta: { tool_calls: [{ index: 1, id: "call_b", type: "function", function: { name: cutB.slice(0, 30) } }] } }] },
    { id: "c3", choices: [{ index: 0, delta: { tool_calls: [{ index: 1, function: { name: cutB.slice(30, 60) } }] } }] },
    { id: "c3", choices: [{ index: 0, delta: { tool_calls: [{ index: 1, function: { name: cutB.slice(60), arguments: "{}" } }] } }] },
    // a tool whose name fits
    { id: "c3", choices: [{ index: 0, delta: { tool_calls: [{ index: 2, id: "call_c", type: "function", function: { name: "read", arguments: "{}" } }] } }] },
    { id: "c3", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
    "[DONE]",
  )
  const fetcher = async (url, init) => {
    sentBodies.push(sentOf(init))
    return sseResponse(stream)
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const res = await loaded.fetch(CHAT_URL, chatInit({
    model: "GLM-5.2", stream: true, tools: [toolOf(ANDROID_TOOL), toolOf(other), toolOf("read")], messages: [{ role: "user", content: "hi" }],
  }))
  // CodeArts was sent names it takes
  assert.deepEqual(sentBodies[0].tools.map((t) => t.function.name), [cutA, cutB, "read"])
  for (const t of sentBodies[0].tools) assert.ok(t.function.name.length <= 64)
  const text = await res.text()
  // what the agent's stream folds to: its own names
  const folded = x.completionFromChunks(x.parseSseEvents(text)).choices[0].message.tool_calls
  assert.deepEqual(folded.map((c) => c.function.name), [ANDROID_TOOL, other, "read"])
  assert.deepEqual(folded.map((c) => c.function.arguments), ['{"p":1}', "{}", "{}"])
  // no cut name reaches the agent; events naming no cut tool are unchanged
  assert.equal(text.includes(cutA) || text.includes(cutB), false)
  assert.ok(text.startsWith(head))
  assert.ok(text.endsWith('data: {"id":"c3","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n'))
})

test("a gateway that repeats a cut name in each delta still gives the agent's name", async () => {
  const cut = x.cutToolName(ANDROID_TOOL, 0)
  const names = new Map([[cut, ANDROID_TOOL]])
  const text = sse(
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "c", function: { name: cut, arguments: "" } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { name: cut, arguments: "{}" } }] } }] },
    "[DONE]",
  )
  const out = await new Response(x.restoreToolNamesInStream(new Response(text).body, names)).text()
  const evs = x.parseSseEvents(out)
  assert.deepEqual(evs.map((e) => e.choices[0].delta.tool_calls[0].function.name), [ANDROID_TOOL, ANDROID_TOOL])
})

test("a folded tool call names the agent's tool again", async () => {
  const cred = await makeCred()
  const cut = x.cutToolName(ANDROID_TOOL, 0)
  const stream = sse(
    { id: "c4", model: "GLM-5.2", choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: cut, arguments: "{}" } }] } }] },
    { id: "c4", choices: [{ delta: {}, finish_reason: "tool_calls" }] },
    "[DONE]",
  )
  let sent
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: async (url, init) => { sent = sentOf(init); return sseResponse(stream) } })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const json = await (await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", tools: [toolOf(ANDROID_TOOL)], messages: [] }))).json()
  assert.equal(sent.tools[0].function.name, cut)
  assert.deepEqual(json.choices[0].message.tool_calls, [{ id: "call_1", type: "function", function: { name: ANDROID_TOOL, arguments: "{}" } }])
})

const capBody = JSON.stringify({ error_code: "TM.00001041", error_msg: "并发会话数已达上限(3个)，请关闭部分会话后重试。" })

test("TM.00001041 as a 400 is retried, re-signed, until a session frees", async () => {
  const cred = await makeCred()
  let calls = 0
  const seen = []
  const fetcher = async (url, init) => {
    seen.push(new Headers(init.headers))
    calls += 1
    return calls <= 2 ? new Response(capBody, { status: 400 }) : sseResponse(okStream)
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher, ...fastRetry })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const res = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [], stream: true }))
  assert.equal(calls, 3)
  assert.equal(res.status, 200)
  assert.equal(await res.text(), okStream)
  for (const name of ["x-ot-session-id", "user-msg-id", "x-ot-trace-id"]) {
    assert.equal(new Set(seen.map(headers => headers.get(name))).size, 1)
  }
  for (const name of ["x-snap-traceid", "x-ot-span-id"]) {
    assert.equal(new Set(seen.map(headers => headers.get(name))).size, 3)
  }
})

test("TM.00001041 inside a 200 stream is retried too", async () => {
  const cred = await makeCred()
  let calls = 0
  const fetcher = async () => {
    calls += 1
    return calls === 1 ? sseResponse(sse({ choices: [{ delta: { role: "assistant" } }] }, JSON.parse(capBody))) : sseResponse(okStream)
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher, ...fastRetry })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const json = await (await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [] }))).json()
  assert.equal(calls, 2)
  assert.equal(json.choices[0].message.content, "你好")
})

test("a session cap that outlasts the budget comes back as a 429 magpie fails over on", async () => {
  const cred = await makeCred()
  let calls = 0
  const fetcher = async () => {
    calls += 1
    return new Response(capBody, { status: 400 })
  }
  // A virtual clock that moves only when the plugin sleeps: however slow the
  // signing is, the budget is spent by the waits alone.
  let t = 0
  const now = () => t
  const sleep = async (ms) => { t += ms }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher, retryDelays: [10], retryBudgetMs: 13, now, sleep })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const res = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [] }))
  assert.equal(res.status, 429)
  // A wait is 10 ms ±20%: one (8–12) always fits the 13 ms budget, two (≥ 16)
  // never do. So exactly one retry, whatever the jitter.
  assert.equal(calls, 2)
  const body = await res.json()
  assert.equal(body.error.code, "TM.00001041")
  assert.match(body.error.message, /并发会话数已达上限/)
})

test("an abort while waiting for a session stops the retries", async () => {
  const cred = await makeCred()
  const fetcher = async () => new Response(capBody, { status: 400 })
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher, retryDelays: [10_000], retryBudgetMs: 60_000 })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const ctl = new AbortController()
  setTimeout(() => ctl.abort(), 20)
  await assert.rejects(
    loaded.fetch(CHAT_URL, { ...chatInit({ model: "GLM-5.2", messages: [] }), signal: ctl.signal }),
    { name: "AbortError" },
  )
})

test("an error inside a 200 becomes a status magpie acts on, with the vendor's words", async () => {
  const cred = await makeCred()
  const quota = sse({ error_code: "InferHub.4291.200", error_msg: "insufficient quota" })
  const unknown = sse({ error_code: "InferHub.002002009.404", error_msg: "model is not registered" })
  let next = quota
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: async () => sseResponse(next) })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))

  const a = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [], stream: true }))
  assert.equal(a.status, 429)
  assert.match((await a.json()).error.message, /insufficient quota \(InferHub\.4291\.200\)/)

  // A model the account doesn't have: retrying can't help, so a 400.
  next = unknown
  const b = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [] }))
  assert.equal(b.status, 400)
  const body = await b.json()
  assert.equal(body.error.code, "InferHub.002002009.404")
  assert.equal(body.error.message.startsWith("CodeArts"), false, "magpie adds the provider name itself")
})

test("the free model's TPM limit inside a 200 is a 429 magpie fails over on, not an empty reply", async () => {
  const cred = await makeCred()
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: async () => sseResponse(`${tpmEvent}\n\n`) })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  for (const stream of [true, false]) {
    const res = await loaded.fetch(CHAT_URL, chatInit({ model: "deepseek-v4.1-flash", messages: [{ role: "user", content: "你好" }], stream }))
    assert.equal(res.status, 429)
    const body = await res.json()
    assert.equal(body.error.code, "InferHub.ModelArts.81111.429")
    assert.match(body.error.message, /TPM limit/)
  }
})

// star21321321124 (Discord, 10-28): an agent sent a text-only model an
// image, and the "502: you can retry" had it ask again and again.
const notMultimodal = { error_code: "InferHub.001001020.406", error_msg: "The request model is not multimodal" }

test("an image a text-only model turns away is a 400, not a 502 to retry, on every path", async () => {
  const cred = await makeCred()
  let answer = () => sseResponse(sse(notMultimodal))
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: async () => answer() })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const ask = (stream) => loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [{ role: "user", content: "看图" }], stream }))
  const cases = [
    ["inside a 200", () => sseResponse(sse(notMultimodal))],
    ["as a 502", () => new Response(JSON.stringify(notMultimodal), { status: 502, headers: { "content-type": "application/json" } })],
    ["as a 406", () => new Response(JSON.stringify(notMultimodal), { status: 406, headers: { "content-type": "application/json" } })],
  ]
  for (const [how, make] of cases) {
    answer = make
    for (const stream of [true, false]) {
      const res = await ask(stream)
      assert.equal(res.status, 400, `${how}, stream ${stream}`)
      const body = await res.json()
      assert.equal(body.error.code, "InferHub.001001020.406", how)
      assert.match(body.error.message, /not multimodal/, how)
    }
  }
})

// qikairo7 (plugins#1868): a DeepSeek Harness design task on
// deepseek-v4.1-flash-1017, refused with these bytes while the same account
// and model answered the requests around it.
const contentRefused = {
  error_code: "InferHub.ModelArts.81011.403",
  error_msg: "抱歉，我无法提供关于您提问内容的建议。作为 AI 编程助手，我更擅长协助您处理代码编写、代码调试、架构设计或技术实现。请告诉我您的项目中遇到了什么具体难题，我们继续讨论技术方案吧。",
}

test("CodeArts' content refusal (81011) is a content_filter 400 for magpie's next member, never the sign-in", async () => {
  const cred = await makeCred()
  let answer
  let sent = 0
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: async () => (sent++, answer()) })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const json = (status) => () => new Response(JSON.stringify(contentRefused), { status, headers: { "content-type": "application/json" } })
  const cases = [
    ["as the reporter's 400", json(400)],
    ["as a 403", json(403)],
    ["inside a 200", () => sseResponse(sse(contentRefused))],
  ]
  for (const [how, make] of cases) {
    answer = make
    for (const stream of [true, false]) {
      sent = 0
      const res = await loaded.fetch(CHAT_URL, chatInit({ model: "deepseek-v4.1-flash-1017", messages: [{ role: "user", content: "做一张 banner" }], stream }))
      const what = `${how}, stream ${stream}`
      assert.equal(res.status, 400, what)
      assert.notEqual(res.headers.get("X-Magpie-Sign-In"), "expired", what)
      assert.equal(sent, 1, `${what}: asked once, not again`)
      const body = await res.json()
      // what magpie's policyRefusal reads as the safety filter refusing
      assert.equal(body.error.code, "content_filter", what)
      assert.equal(body.error.type, "content_filter", what)
      assert.match(body.error.message, /^抱歉，我无法提供关于您提问内容的建议/, what)
      assert.match(body.error.message, /\(InferHub\.ModelArts\.81011\.403\)$/, what)
    }
  }
})

// Karono (Discord, 2026-12-18): DeepSeek Harness on deepseek-v4.1-flash-1017,
// "写一个冒泡排序" refused, then answered when DSH sent the same history again
// under the refused turn's ids. A refusal is never sent again by the plugin,
// and the same history sent again is a new turn, judged again.
test("a content refusal is never resent, and the same history again is a new turn", async () => {
  const cred = await makeCred()
  const sends = []
  const fetch = async (url, init) => {
    const headers = new Headers(init.headers)
    sends.push({ msg: headers.get("user-msg-id"), trace: headers.get("x-ot-trace-id") })
    return new Response(JSON.stringify(contentRefused), { status: 400, headers: { "content-type": "application/json" } })
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const system = { role: "system", content: "You are DeepSeek Harness." }
  const first = { role: "user", content: "写一个冒泡排序" }
  const second = { role: "user", content: "写一个二叉树前序遍历" }
  const turns = [
    ["the first prompt", [system, first]],
    ["the next prompt", [system, first, { role: "assistant", content: "ok" }, second]],
  ]
  for (const [what, messages] of turns) {
    for (const stream of [true, false]) {
      sends.length = 0
      const how = `${what}, stream ${stream}`
      const once = await loaded.fetch(CHAT_URL, chatInit({ model: "deepseek-v4.1-flash-1017", reasoning_effort: "high", messages, stream }))
      assert.equal(once.status, 400, how)
      assert.equal(sends.length, 1, `${how}: refused, not sent again`)
      const again = await loaded.fetch(CHAT_URL, chatInit({ model: "deepseek-v4.1-flash-1017", reasoning_effort: "high", messages, stream }))
      assert.equal(again.status, 400, how)
      assert.equal(sends.length, 2, how)
      const [a, b] = sends
      assert.notEqual(b.msg, a.msg, `${how}: a new user-msg-id`)
      assert.notEqual(b.trace, a.trace, `${how}: a new x-ot-trace-id`)
    }
  }
})

// plugins#1868's remaining case (a probe against magpie's gateway): CodeArts
// reasons first and refuses after, so the head peek hands the stream over on
// the reasoning chunk. These are the bytes as they come: reasoning, then the
// raw 81011 event, then the stream's end.
const refusedMidStream =
  'data: {"id":"c1","object":"chat.completion.chunk","model":"deepseek-v4.1-flash-1017","choices":[{"index":0,"delta":{"role":"assistant","reasoning_content":"用户想要"},"finish_reason":null}]}\n\n' +
  'data: {"id":"c1","object":"chat.completion.chunk","model":"deepseek-v4.1-flash-1017","choices":[{"index":0,"delta":{"reasoning_content":"一张 banner 的设计"},"finish_reason":null}]}\n\n' +
  'data: {"error_code":"InferHub.ModelArts.81011.403","error_msg":"抱歉，我无法提供关于您提问内容的建议。作为 AI 编程助手，我更擅长协助您处理代码编写、代码调试、架构设计或技术实现。请告诉我您的项目中遇到了什么具体难题，我们继续讨论技术方案吧。"}\n\n'

// the bytes cut every `size` bytes, as a server's writes may fall
const cutResponse = (text, size) => {
  const b = new TextEncoder().encode(text)
  return new Response(new ReadableStream({
    start(c) {
      for (let i = 0; i < b.length; i += size) c.enqueue(b.slice(i, i + size))
      c.close()
    },
  }), { status: 200, headers: { "content-type": "text/event-stream" } })
}

test("a content refusal after reasoning began ends the stream with the content_filter error, sent once, the turn forgotten", async () => {
  const cred = await makeCred()
  const sends = []
  let size = 0
  const fetch = async (url, init) => {
    const headers = new Headers(init.headers)
    sends.push({ msg: headers.get("user-msg-id"), trace: headers.get("x-ot-trace-id") })
    return size ? cutResponse(refusedMidStream, size) : sseResponse(refusedMidStream)
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const messages = [{ role: "user", content: "做一张 banner" }]
  for (const cut of [0, 7, 1]) {
    size = cut
    for (const stream of [true, false]) {
      const how = `stream ${stream}, cut ${cut || "none"}`
      sends.length = 0
      const ask = () => loaded.fetch(CHAT_URL, chatInit({ model: "deepseek-v4.1-flash-1017", messages, stream }))
      const res = await ask()
      if (stream) {
        // the reasoning already went out, so the refusal is the stream's last event
        assert.equal(res.status, 200, how)
        const text = await res.text()
        assert.ok(text.startsWith(refusedMidStream.split("\n\n")[0] + "\n\n"), `${how}: the reasoning as it came`)
        assert.ok(!text.includes("error_code"), `${how}: not CodeArts' raw event`)
        const events = x.parseSseEvents(text)
        assert.equal(events.length, 3, how)
        const last = events.at(-1)
        // what magpie's policyRefusal reads as the safety filter refusing
        assert.equal(last.error.type, "content_filter", how)
        assert.equal(last.error.code, "content_filter", how)
        assert.match(last.error.message, /^抱歉，我无法提供关于您提问内容的建议/, how)
        assert.match(last.error.message, /\(InferHub\.ModelArts\.81011\.403\)$/, how)
        assert.ok(text.endsWith("\n\n"), how)
      } else {
        assert.equal(res.status, 400, how)
        assert.equal(res.headers.get("X-Magpie-Sign-In"), "kept", how)
        const body = await res.json()
        assert.equal(body.error.type, "content_filter", how)
        assert.equal(body.error.code, "content_filter", how)
        assert.match(body.error.message, /\(InferHub\.ModelArts\.81011\.403\)$/, how)
      }
      assert.equal(sends.length, 1, `${how}: refused, not sent again`)
      // the same history again is a new turn, judged again
      await (await ask()).text()
      assert.equal(sends.length, 2, how)
      assert.notEqual(sends[1].msg, sends[0].msg, `${how}: a new user-msg-id`)
      assert.notEqual(sends[1].trace, sends[0].trace, `${how}: a new x-ot-trace-id`)
    }
  }
})

test("an answer quoting the 81011 code is an answer, byte for byte", async () => {
  const cred = await makeCred()
  const quoting = sse(
    { id: "c1", model: "GLM-5.2", choices: [{ index: 0, delta: { role: "assistant", reasoning_content: "查一下" } }] },
    { id: "c1", choices: [{ index: 0, delta: { content: '{"error_code":"InferHub.ModelArts.81011.403"} 是内容审核的拒绝' } }] },
    { id: "c1", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    "[DONE]",
  )
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: async () => cutResponse(quoting, 5) })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const res = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [], stream: true }))
  assert.equal(res.status, 200)
  assert.equal(await res.text(), quoting)
  const folded = await (await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [] }))).json()
  assert.match(folded.choices[0].message.content, /81011/)
})

test("the five models CodeArts' kernel calls multimodal take images; the rest say text alone", async () => {
  const plugin = await CodeArtsAuthPlugin({ client: {} }, {})
  const config = {}
  await plugin.config(config)
  for (const [id, m] of Object.entries(config.provider.codearts.models)) {
    // The config catalog carries two of the five: glm-5.3-flash and
    // deepseek-v4.1-flash.
    const sees = id === "glm-5.3-flash" || id === "deepseek-v4.1-flash"
    assert.deepEqual(m.modalities, { input: sees ? ["text", "image"] : ["text"], output: ["text"] }, id)
    assert.equal(m.attachment, sees, id)
  }

  const cred = await makeCred()
  // The kernel's own list (CodeArts 0.2.9, 2026-11-23). The gateway and
  // builtin fixtures add GLM-5.2 and deepseek-v4-flash-0731, which stay text-only.
  const multimodalDetail = {
    gpts: {
      models: [
        { model_name: "DeepSeek-V4.1-Flash", model_parameters: { model_id: "deepseek-v4.1-flash" } },
        { model_name: "DeepSeek-V4.1-Flash-1017", model_parameters: { model_id: "deepseek-v4.1-flash-1017" } },
        { model_name: "Kimi-K3", model_parameters: { model_id: "kimi-k3" } },
        { model_name: "Kimi-K3.1-Pro", model_parameters: { model_id: "kimi-k3.1-pro" } },
        { model_name: "GLM-5.3", model_parameters: { model_id: "glm-5.3" } },
      ],
    },
  }
  const listed = await CodeArtsAuthPlugin({ client: {} }, { fetch: modelsFetcher([], { detail: multimodalDetail }) })
  const provider = { models: {} }
  const models = await listed.provider.models(provider, { auth: makeAuth(cred) })
  for (const id of ["deepseek-v4.1-flash", "deepseek-v4.1-flash-1017", "glm-5.3-flash", "kimi-k3", "kimi-k3.1-pro"]) {
    assert.equal(models[id].capabilities.input.image, true, id)
    assert.equal(models[id].capabilities.input.text, true, id)
    assert.equal(models[id].capabilities.attachment, true, id)
  }
  for (const id of ["GLM-5.2", "glm-5.3", "deepseek-v4-flash-0731"]) {
    assert.equal(models[id].capabilities.input.image, false, id)
    assert.equal(models[id].capabilities.input.text, true, id)
    assert.equal(models[id].capabilities.attachment, false, id)
  }
  // what the user's own config says stands
  const userProvider = { models: { "GLM-5.2": { capabilities: { attachment: true, input: { text: true, image: true } } } } }
  const userModels = await listed.provider.models(userProvider, { auth: makeAuth(cred) })
  assert.equal(userModels["GLM-5.2"].capabilities.input.image, true)
  assert.equal(userModels["GLM-5.2"].capabilities.attachment, true)
})

test("embeddedErrorStatus sorts the gateway's codes into what magpie acts on", () => {
  assert.equal(x.embeddedErrorStatus("InferHub.4291.200"), 429)
  assert.equal(x.embeddedErrorStatus("81114.429"), 429)
  assert.equal(x.embeddedErrorStatus("InferHub.4004.200"), 400)
  assert.equal(x.embeddedErrorStatus("ModelArts.81009.404"), 400)
  assert.equal(x.embeddedErrorStatus("InferHub.001001005.400"), 400)
  assert.equal(x.embeddedErrorStatus("InferHub.5000.500"), 502)
  assert.equal(x.embeddedErrorStatus("InferHub.001001020.406"), 400)
})

test("chat signs identity and empty parent, with turn IDs and request timestamps/traces", async () => {
  const cred = await makeCred()
  const seen = []
  const plugin = await CodeArtsAuthPlugin({ client: {} }, {
    fetch: async (url, init) => {
      const headers = new Headers(init.headers)
      const signedNames = headers.get("authorization").split("SignedHeaders=")[1].split(",")[0].split(";")
      assert.deepEqual(signedNames, ["client-ip", "content-type", "created-time", "host", "model-id", "model-name",
        "user-msg-id", "user-session-id", "x-language", "x-ot-client-type", "x-ot-client-version", "x-ot-function",
        "x-ot-parent-session-id", "x-ot-session-id", "x-ot-span-id", "x-ot-trace-id", "x-sdk-content-sha256", "x-sdk-date",
        "x-security-token", "x-snap-traceid"])
      // Independent canonical request/HMAC, using the bytes actually sent.
      const hash = value => createHash("sha256").update(value).digest("hex")
      const target = new URL(url)
      assert.equal(target.search, "")
      const canonical = ["POST", `${target.pathname}/`, "",
        ...signedNames.map(name => `${name}:${name === "host" ? target.host : headers.get(name)}`),
        "", signedNames.join(";"), hash(init.body)].join("\n")
      const signature = createHmac("sha256", cred.secret_access_key)
        .update(`SDK-HMAC-SHA256\n${headers.get("x-sdk-date")}\n${hash(canonical)}`).digest("hex")
      assert.equal(headers.get("authorization"), `SDK-HMAC-SHA256 Access=AK,SignedHeaders=${signedNames.join(";")},Signature=${signature}`)
      assert.equal(headers.get("created-time"), new RealDate(at).toISOString())
      seen.push(headers)
      return sseResponse(okStream)
    },
  })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const messages = [{ role: "user", content: "Read the file" }]
  const RealDate = Date
  let at = Math.floor(Date.now() / 1000) * 1000 + 123
  globalThis.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [at])) }
    static now() { return at }
  }
  try {
    const send = async () => {
      const init = chatInit({ model: "GLM-5.2", messages })
      init.headers = { ...init.headers, lang: "en" }
      await (await loaded.fetch(CHAT_URL, init)).text()
      at += 10
    }
    await send()
    messages.push(
      { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "read", arguments: '{"path":"example.txt"}' } }] },
      { role: "tool", tool_call_id: "call_1", content: "File contents" },
    )
    await send()
    messages.push({ role: "user", content: "Now summarize it" })
    await send()
  } finally {
    globalThis.Date = RealDate
  }
  const [a, b, c] = seen
  for (const headers of seen) {
    assert.match(headers.get("x-ot-session-id"), /^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/)
    assert.equal(headers.get("x-ot-session-id"), a.get("x-ot-session-id"))
    assert.equal(headers.get("user-session-id"), headers.get("x-ot-session-id"))
    assert.match(headers.get("user-msg-id"), /^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/)
    assert.match(headers.get("x-ot-trace-id"), /^[0-9a-f]{32}$/)
    assert.match(headers.get("x-snap-traceid"), /^[0-9a-f]{32}$/)
    assert.notEqual(headers.get("x-snap-traceid"), headers.get("x-ot-trace-id"))
    assert.equal(headers.get("x-ot-parent-session-id"), "")
    assert.equal(headers.get("user-agent"), "ai-sdk/provider-utils/4.0.21 runtime/bun/1.4.4")
    assert.equal(headers.has("lang"), false)
  }
  for (const name of ["user-msg-id", "x-ot-trace-id"]) {
    assert.equal(b.get(name), a.get(name), `${name} is reused for tool continuations`)
    assert.notEqual(c.get(name), a.get(name), `${name} rotates for a new user message`)
  }
  for (const name of ["x-snap-traceid", "x-ot-span-id", "created-time"]) {
    assert.equal(new Set(seen.map(headers => headers.get(name))).size, 3, `${name} changes each request`)
  }
})

test("invalid plugin/provider options warn and fall back; valid provider options override", async () => {
  const warnings = []
  const originalWarn = console.warn
  console.warn = message => warnings.push(message)
  try {
    const cred = await makeCred()
    const seen = []
    const plugin = await CodeArtsAuthPlugin({}, {
      clientType: "ide", language: "bad\r\nheader", clientIp: "not-an-ip",
      fetch: async (url, init) => { seen.push(new Headers(init.headers)); return sseResponse(okStream) },
    })
    assert.equal(warnings.length, 3)
    const defaults = await plugin.auth.loader(async () => makeAuth(cred), {
      options: { clientType: "bad", language: "\n", clientIp: 123 },
    })
    assert.equal(warnings.length, 6)
    await (await defaults.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [] }))).text()
    assert.equal(seen[0].get("x-ot-client-type"), "CLI")
    assert.equal(seen[0].get("x-language"), "zh-cn")
    const override = await plugin.auth.loader(async () => makeAuth(cred), {
      options: { clientType: "cli", language: "en-us", clientIp: "192.0.2.42" },
    })
    const init = chatInit({ model: "GLM-5.2", messages: [] })
    init.headers = { ...init.headers, "ide-name": " Host IDE ", "ide-version": "", "plugin-name": "", "plugin-version": "3.4" }
    await (await override.fetch(CHAT_URL, init)).text()
    assert.equal(seen[1].get("x-language"), "en-us")
    assert.equal(seen[1].get("client-ip"), "192.0.2.42")
    assert.equal(seen[1].get("ide-name"), "Host IDE")
    assert.equal(seen[1].get("plugin-version"), "3.4")
    assert.equal(seen[1].has("ide-version"), false)
    assert.equal(seen[1].has("plugin-name"), false)
    assert.match(seen[1].get("authorization"), /SignedHeaders=[^,]*ide-name;/)
    assert.match(seen[1].get("authorization"), /SignedHeaders=[^,]*plugin-version;/)
    assert.equal(warnings.length, 6)
    await plugin.auth.loader(async () => makeAuth(cred), { options: { clientType: null, language: null, clientIp: null } })
    assert.equal(warnings.length, 9)
    assert.ok(warnings.every(message => /^codearts: invalid (clientType|language|clientIp); using default$/.test(message)))
  } finally {
    console.warn = originalWarn
  }
})

test("turn state is shared by one account's loaders and isolated from another account", async () => {
  const cred = await makeCred()
  const seen = []
  const plugin = await CodeArtsAuthPlugin({}, { fetch: async (url, init) => {
    seen.push(new Headers(init.headers))
    return sseResponse(okStream)
  } })
  const a = await plugin.auth.loader(async () => makeAuth(cred))
  const again = await plugin.auth.loader(async () => makeAuth(cred))
  const b = await plugin.auth.loader(async () => makeAuth({ ...cred, access_key_id: "AKB", session_id: "b".repeat(32) }))
  for (const loaded of [a, again, b]) {
    await (await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [{ role: "user", content: "Same input" }] }))).text()
  }
  for (const name of ["x-ot-session-id", "user-msg-id", "x-ot-trace-id"]) {
    assert.equal(seen[0].get(name), seen[1].get(name))
    assert.notEqual(seen[0].get(name), seen[2].get(name))
  }
})

test("non-chat requests keep their original unsigned session headers and language", async () => {
  const cred = await makeCred()
  let headers
  const plugin = await CodeArtsAuthPlugin({}, { fetch: async (url, init) => {
    headers = new Headers(init.headers)
    return new Response("{}")
  } })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  await loaded.fetch(CHAT_URL, { method: "GET" })
  assert.equal(headers.get("x-ot-parent-session-id"), "")
  assert.equal(headers.get("lang"), "en")
  assert.equal(headers.get("user-agent"), "ai-sdk/provider-utils/4.0.21 runtime/bun/1.4.4")
  assert.equal(headers.get("authorization").split("SignedHeaders=")[1].split(",")[0],
    "host;x-sdk-content-sha256;x-sdk-date;x-security-token")
})

const signedCred = { access_key_id: "AK", secret_access_key: "SK", security_token: "ST" }

test("only the account's live free list decides the benefit header", async () => {
  const state = {}
  const fetcher = async (url) => String(url).includes("opengw")
    ? new Response(JSON.stringify({ result: { models: [{ model_id: "glm-5.3-flash" }] } }), { status: 200 })
    : new Response(JSON.stringify({ builtinModels: [{ model_id: "deepseek-v4.1-flash", model_name: "DeepSeek-V4.1-Flash" }] }), { status: 200 })
  // The claim answers with the gateway's own body here, so it is no 0000: read
  // the published list as it is (no state), then check the account's lists.
  const models = await x.fetchRemoteModels(signedCred, fetcher)
  assert.deepEqual(models.map((m) => [m.id, m.benefit === true]), [["glm-5.3-flash", true], ["deepseek-v4.1-flash", false]])
  const claimed = async (url, init) => (String(url) === x.BENEFIT_CLAIM_URL ? new Response('{"error_code":"0000"}', { status: 200 }) : fetcher(url, init))
  await x.fetchRemoteModels(signedCred, claimed, state)
  // In the fallback, but this account lists it as a plain builtin model.
  assert.equal(x.isBenefitModel("deepseek-v4.1-flash", state), false)
  assert.equal(x.isBenefitModel("glm-5.3-flash", state), true)
  assert.deepEqual([...state.regular], ["deepseek-v4.1-flash"])
  // A failed read keeps what was known.
  await x.fetchRemoteModels(signedCred, async () => new Response("", { status: 500 }), state)
  assert.equal(x.isBenefitModel("glm-5.3-flash", state), true)
})

test("one account's model lists never decide another's", async () => {
  // Two accounts in one plugin: A has the free model, B lists it only as builtin.
  const credA = await makeCred()
  const credB = { ...(await makeCred()), access_key_id: "AKB", session_id: "b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0" }
  const listFor = (ak) => async (url, init) => {
    const u = String(url)
    if (u === x.BENEFIT_CLAIM_URL) return new Response(JSON.stringify({ error_code: ak === "AK" ? "0000" : "4004" }), { status: 200 })
    if (u.includes("opengw")) return new Response(JSON.stringify({ result: { models: [{ model_id: "deepseek-v4.1-flash" }] } }), { status: 200 })
    if (u === x.CHAT_API_BASE + "/chat/completions") {
      return new Headers(init.headers).get("maas_type") && ak !== "AK"
        ? sseResponse(sse({ error_code: "InferHub.4004.200", error_msg: "benefit not found" }))
        : sseResponse(okStream)
    }
    return new Response(JSON.stringify({ builtinModels: ak === "AK" ? [] : [{ model_id: "deepseek-v4.1-flash" }] }), { status: 200 })
  }
  const sent = []
  const plugin = await CodeArtsAuthPlugin({ client: {} }, {
    fetch: async (url, init) => {
      const ak = /Access=([^,]+),/.exec(new Headers(init.headers).get("authorization") ?? "")?.[1]
      if (String(url) === CHAT_URL) sent.push([ak, new Headers(init.headers).get("maas_type")])
      return listFor(ak)(url, init)
    },
  })
  const a = await plugin.provider.models({ models: {} }, { auth: makeAuth(credA) })
  const b = await plugin.provider.models({ models: {} }, { auth: makeAuth(credB) })
  assert.equal(a["deepseek-v4.1-flash"].free, true)
  assert.equal(b["deepseek-v4.1-flash"].free, false)
  const loadedA = await plugin.auth.loader(async () => makeAuth(credA))
  const loadedB = await plugin.auth.loader(async () => makeAuth(credB))
  await (await loadedB.fetch(CHAT_URL, chatInit({ model: "deepseek-v4.1-flash", messages: [] }))).text()
  await (await loadedA.fetch(CHAT_URL, chatInit({ model: "deepseek-v4.1-flash", messages: [] }))).text()
  // B bills it as its builtin model; A still sends it as its free one.
  assert.deepEqual(sent, [["AKB", null], ["AK", "benefit"]])
})

test("benefit not found sends the request again as the plain builtin model, and remembers it", async () => {
  const cred = await makeCred()
  const sent = []
  const plugin = await CodeArtsAuthPlugin({ client: {} }, {
    fetch: async (url, init) => {
      const u = String(url)
      // The free list and the builtin list both name the model, and today's
      // benefit is claimed.
      if (u === x.BENEFIT_CLAIM_URL) return new Response('{"error_code":"0000"}', { status: 200 })
      if (u.includes("opengw")) return new Response(JSON.stringify({ result: { models: [{ model_id: "deepseek-v4.1-flash" }] } }), { status: 200 })
      if (u !== CHAT_URL) return new Response(JSON.stringify({ builtinModels: [{ model_id: "deepseek-v4.1-flash" }] }), { status: 200 })
      const benefit = new Headers(init.headers).get("maas_type")
      sent.push(benefit)
      return benefit
        ? sseResponse(sse({ error_code: "InferHub.4004.200", error_msg: "benefit not found" }))
        : sseResponse(okStream)
    },
  })
  await plugin.provider.models({ models: {} }, { auth: makeAuth(cred) })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const a = await loaded.fetch(CHAT_URL, chatInit({ model: "codearts/deepseek-v4.1-flash", messages: [] }))
  assert.equal(a.status, 200)
  assert.equal((await a.json()).choices[0].message.content, "你好")
  const b = await loaded.fetch(CHAT_URL, chatInit({ model: "deepseek-v4.1-flash", messages: [] }))
  await b.text()
  assert.deepEqual(sent, ["benefit", null, null])
})

test("a 429 that queues the request is waited out the agent's way, then sent again", async () => {
  const cred = await makeCred()
  const calls = []
  let polls = 0
  const fetcher = async (url, init) => {
    calls.push([init.method, String(url), new Headers(init.headers).get("authorization")])
    if (String(url) === x.TRACE_QUEUE_URL("T1")) {
      polls += 1
      return new Response(JSON.stringify(polls < 2 ? { status: "queued", queue_length: 2, retry_after: 0 } : { status: "promoted" }), { status: 200 })
    }
    return calls.filter((c) => c[1] === CHAT_URL).length === 1
      ? new Response("{}", { status: 429, headers: { "queue-status": "queued", "trace-id": "T1", "retry-after": "0" } })
      : sseResponse(okStream)
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const res = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [], stream: true }))
  assert.equal(res.status, 200)
  assert.equal(await res.text(), okStream)
  assert.deepEqual(calls.map((c) => [c[0], c[1]]), [
    ["POST", CHAT_URL],
    ["GET", x.TRACE_QUEUE_URL("T1")],
    ["GET", x.TRACE_QUEUE_URL("T1")],
    ["POST", CHAT_URL],
  ])
  assert.ok(calls.every((c) => String(c[2]).startsWith("SDK-HMAC-SHA256 ")))
})

// With another candidate after it (magpie's X-Magpie-Fallback), a queued
// request isn't waited out: it leaves the queue, and a 503 with the queue's
// retry-after goes back at once for magpie to ask the next (axuhere on X: a
// free model held in a queue while another provider could answer). The
// header never goes on to CodeArts.
test("told another candidate follows, a queued request leaves the queue and is answered at once", async () => {
  const cred = await makeCred()
  const calls = []
  let deleted
  const sawDelete = new Promise((r) => { deleted = r })
  const fetcher = async (url, init) => {
    calls.push([init.method, String(url), new Headers(init.headers).get("x-magpie-fallback")])
    if (init.method === "DELETE") deleted()
    if (String(url) === x.TRACE_QUEUE_URL("T9")) return new Response(JSON.stringify({ status: "queued", retry_after: 30 }), { status: 200 })
    return new Response("{}", { status: 429, headers: { "queue-status": "queued", "trace-id": "T9", "retry-after": "20" } })
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const init = chatInit({ model: "GLM-5.2", messages: [] })
  const res = await loaded.fetch(CHAT_URL, { ...init, headers: { ...Object.fromEntries(new Headers(init.headers)), "x-magpie-fallback": "1" } })
  assert.equal(res.status, 503)
  assert.equal(res.headers.get("retry-after"), "20")
  assert.match((await res.json()).error.message, /CodeArts queued the request; try again in 20s/)
  await sawDelete
  assert.deepEqual(calls.map((c) => [c[0], c[1]]), [["POST", CHAT_URL], ["DELETE", x.TRACE_QUEUE_URL("T9")]])
  assert.ok(calls.every((c) => c[2] === null))
})

test("giving up in the queue takes the request out of it", async () => {
  const cred = await makeCred()
  const calls = []
  // The DELETE is sent in the background (it signs first): wait for the DELETE
  // itself, never for a fixed time.
  let deleted
  let sawDelete = new Promise((r) => { deleted = r })
  // The caller gives up once the request is queued, never before it is sent.
  const ctl = new AbortController()
  const fetcher = async (url, init) => {
    calls.push([init.method, String(url)])
    if (init.method === "DELETE") deleted()
    if (String(url) === x.TRACE_QUEUE_URL("T2")) return new Response(JSON.stringify({ status: "queued", retry_after: 30 }), { status: 200 })
    setTimeout(() => ctl.abort(), 0)
    return new Response("{}", { status: 429, headers: { "queue-status": "queued", "trace-id": "T2", "retry-after": "30" } })
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  await assert.rejects(loaded.fetch(CHAT_URL, { ...chatInit({ model: "GLM-5.2", messages: [] }), signal: ctl.signal }), { name: "AbortError" })
  await sawDelete
  assert.deepEqual(calls.at(-1), ["DELETE", x.TRACE_QUEUE_URL("T2")])

  // A queue the wait budget can't cover is left at once, and answered 429.
  calls.length = 0
  sawDelete = new Promise((r) => { deleted = r })
  const quick = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher, queueBudgetMs: 1_000 })
  const res = await (await quick.auth.loader(async () => makeAuth(cred))).fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [] }))
  assert.equal(res.status, 429)
  await sawDelete
  assert.deepEqual(calls.map((c) => c[0]), ["POST", "DELETE"])
})

test("a queue poll that hangs can't outlast the wait: the request leaves the queue, a 429", async () => {
  const cred = await makeCred()
  const calls = []
  let deleted
  const sawDelete = new Promise((r) => { deleted = r })
  const fetcher = async (url, init) => {
    calls.push(init.method)
    if (init.method === "DELETE") {
      deleted()
      return new Response("{}", { status: 200 })
    }
    if (String(url) === x.TRACE_QUEUE_URL("T3")) {
      // The poll never answers: only its signal ends it (without one, never),
      // at once when it ended while the request was signed, as fetch does.
      // Its open socket is what keeps a real process alive meanwhile: an
      // AbortSignal.timeout alone doesn't, in node or bun.
      return new Promise((_, reject) => {
        if (init.signal?.aborted) return reject(init.signal.reason)
        const socket = setInterval(() => {}, 1_000)
        init.signal?.addEventListener("abort", () => {
          clearInterval(socket)
          reject(init.signal.reason)
        })
      })
    }
    return new Response("{}", { status: 429, headers: { "queue-status": "queued", "trace-id": "T3", "retry-after": "0" } })
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher, queueBudgetMs: 200 })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const res = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [] }))
  assert.equal(res.status, 429)
  await sawDelete
  assert.equal(calls[0], "POST")
  assert.equal(calls.at(-1), "DELETE")
  assert.ok(calls.slice(1, -1).length >= 1 && calls.slice(1, -1).every((m) => m === "GET"))
})

test("three failed polls take the request out of the queue before the 429", async () => {
  const cred = await makeCred()
  const calls = []
  let deleted
  const sawDelete = new Promise((r) => { deleted = r })
  const fetcher = async (url, init) => {
    calls.push(init.method)
    if (init.method === "DELETE") {
      deleted()
      return new Response("{}", { status: 200 })
    }
    if (String(url) === x.TRACE_QUEUE_URL("T4")) return new Response("busy", { status: 503 })
    return new Response("{}", { status: 429, headers: { "queue-status": "queued", "trace-id": "T4", "retry-after": "0" } })
  }
  // A budget the polls can't run out: it is the failures that end the wait.
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher, queueBudgetMs: 60_000 })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const res = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [] }))
  assert.equal(res.status, 429)
  // The DELETE is sent in the background, after it signs: wait for it, with a
  // bound so a missing one fails here rather than at the runner's timeout.
  await Promise.race([sawDelete, new Promise((r) => setTimeout(r, 2_000))])
  assert.deepEqual(calls, ["POST", "GET", "GET", "GET", "DELETE"])
})

test("a 429 that is no queue passes through for magpie to fail over", async () => {
  const cred = await makeCred()
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: async () => new Response('{"error_code":"81111.429"}', { status: 429 }) })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const res = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [] }))
  assert.equal(res.status, 429)
  assert.equal(await res.text(), '{"error_code":"81111.429"}')
})

test("a model that refuses the injected thinking parameter gets the caller's request", async () => {
  const cred = await makeCred()
  const bodies = []
  const fetcher = async (url, init) => {
    bodies.push(JSON.parse(new TextDecoder().decode(init.body)))
    return bodies.length === 1
      ? new Response('{"error_code":"InferHub.001001005.400","error_msg":"unknown field: thinking"}', { status: 400 })
      : sseResponse(okStream)
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const res = await loaded.fetch(CHAT_URL, chatInit({ model: "openpangu-2.0-pro", messages: [], stream: true }))
  assert.equal(res.status, 200)
  assert.deepEqual(bodies[0].thinking, { type: "enabled" })
  assert.equal("thinking" in bodies[1], false)
})

test("other upstream errors pass through untouched", async () => {
  const cred = await makeCred()
  const body = JSON.stringify({ error_code: "InferHub.001001005.400", error_msg: "RANGE_VALIDATOR" })
  let calls = 0
  const plugin = await CodeArtsAuthPlugin({ client: {} }, {
    fetch: async () => {
      calls += 1
      return new Response(body, { status: 400 })
    },
    ...fastRetry,
  })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const res = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [] }))
  assert.equal(res.status, 400)
  assert.equal(await res.text(), body)
  assert.equal(calls, 1)
})

const stsBody = (ak, refresh) => JSON.stringify({
  credentials: { access_key_id: ak, secret_access_key: `SK-${ak}`, security_token: `ST-${ak}`, expiration: "2031-01-01T00:00:00Z" },
  refresh_token: refresh,
})

test("a stale credential is renewed once, the request sent again, and the renewal kept", async () => {
  const cred = await makeCred()
  const sets = []
  const chats = []
  const fetcher = async (url, init) => {
    if (String(url) === x.STS_TOKEN_ENDPOINT) return new Response(stsBody("AK2", "R2"), { status: 200 })
    chats.push(new Headers(init.headers).get("authorization"))
    return chats.length === 1
      ? new Response(JSON.stringify({ error_code: "APIG.0602", error_msg: "the security token has expired" }), { status: 400 })
      : sseResponse(okStream)
  }
  const client = { auth: { set: async (o) => { sets.push(o) } } }
  const plugin = await CodeArtsAuthPlugin({ client }, { fetch: fetcher })
  const loaded = await plugin.auth.loader(async () => ({ ...makeAuth(cred), accountId: "alice" }))
  const res = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [], stream: true }))
  assert.equal(res.status, 200)
  assert.match(chats[0], /Access=AK,/)
  assert.match(chats[1], /Access=AK2,/)
  assert.equal(sets.length, 1)
  const saved = sets[0].body
  assert.equal(saved.accountId, "alice") // the host keeps the record whole: nothing may be lost
  assert.equal(saved.refresh, "R2")
  const next = JSON.parse(saved.access)
  assert.equal(next.access_key_id, "AK2")
  assert.equal(next.session_id, cred.session_id)
})

test("a stale credential takes over a renewal already stored instead of refreshing again", async () => {
  const cred = await makeCred()
  const renewed = { ...cred, access_key_id: "AK9", secret_access_key: "SK9", security_token: "ST9" }
  let reads = 0
  const getAuth = async () => (reads++ === 0 ? makeAuth(cred) : makeAuth(renewed))
  const chats = []
  const fetcher = async (url, init) => {
    assert.notEqual(String(url), x.STS_TOKEN_ENDPOINT, "the stored renewal must be used, not a second refresh")
    chats.push(new Headers(init.headers).get("authorization"))
    return chats.length === 1 ? new Response('{"error_code":"APIG.0301"}', { status: 401 }) : sseResponse(okStream)
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher })
  const loaded = await plugin.auth.loader(getAuth)
  const res = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [], stream: true }))
  assert.equal(res.status, 200)
  assert.match(chats[1], /Access=AK9,/)
})

test("a spent refresh token marks the sign-in and stops calling the vendor", async () => {
  const cred = await makeCred()
  let chats = 0
  const fetcher = async (url) => {
    if (String(url) === x.STS_TOKEN_ENDPOINT) {
      return new Response(JSON.stringify({ error_code: "STS5.1806", error_msg: "refresh token has been used" }), { status: 400 })
    }
    chats += 1
    return new Response('{"error_code":"APIG.0602","error_msg":"the security token has expired"}', { status: 400 })
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const a = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [] }))
  assert.equal(a.status, 401)
  assert.equal(a.headers.get("x-magpie-sign-in"), "expired")
  const b = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [] }))
  assert.equal(b.status, 401)
  assert.equal(chats, 1)
})


test("a body APIG can't sign is a 413 that keeps the sign-in, never a renewal (#1121)", async () => {
  const cred = await makeCred()
  const tooLarge = '{"error_msg":"Incorrect IAM authentication information: calc ak sk signature fail:body too large","error_code":"APIG.0301","request_id":"r"}'
  let chats = 0
  let renewals = 0
  const fetcher = async (url) => {
    if (String(url) === x.STS_TOKEN_ENDPOINT) {
      renewals += 1
      return new Response("{}", { status: 500 })
    }
    chats += 1
    return new Response(tooLarge, { status: 401 })
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  // under the 12 MB the plugin checks, the gateway's own answer is read
  const big = "x".repeat(2 * 1024 * 1024)
  for (const send of [
    () => loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [{ role: "user", content: big }] })),
    () => loaded.fetch("https://snap-access.cn-north-4.myhuaweicloud.com/api/v1/embeddings", { method: "POST", body: JSON.stringify({ input: big }) }),
  ]) {
    const res = await send()
    assert.equal(res.status, 413)
    assert.equal(res.headers.get("x-magpie-sign-in"), null)
    assert.match(await res.text(), /12 MB/)
  }
  assert.equal(chats, 2)
  assert.equal(renewals, 0, "a body too large is not a stale credential")
  // the sign-in is still usable: the next request goes out
  await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [] }))
  assert.equal(chats, 3)
})

test("a body over 12 MB is refused before it is signed or sent (#1121)", async () => {
  const cred = await makeCred()
  let calls = 0
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: async () => { calls += 1; return new Response("{}") } })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const image = "data:image/png;base64," + "A".repeat(13 * 1024 * 1024)
  const res = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: image } }] }] }))
  assert.equal(res.status, 413)
  assert.equal(res.headers.get("x-magpie-sign-in"), null)
  assert.match(await res.text(), /13\.0 MB/)
  assert.equal(calls, 0)
})
test("InferHub's 001001005 on a chat over 10 MB is the size: a 413 that names it, never retried", async () => {
  const cred = await makeCred()
  const refused = '{"error_code":"InferHub.001001005.400","error_msg":"The request param is invalid"}'
  for (const answer of [
    () => new Response(refused, { status: 400 }),
    // inside a 200, as the gateway also answers it when streaming
    () => sseResponse(sse(JSON.parse(refused))),
  ]) {
    let calls = 0
    let renewals = 0
    const plugin = await CodeArtsAuthPlugin({ client: {} }, {
      fetch: async (url) => {
        if (String(url) === x.STS_TOKEN_ENDPOINT) {
          renewals += 1
          return new Response("{}", { status: 500 })
        }
        calls += 1
        return answer()
      },
      ...fastRetry,
    })
    const loaded = await plugin.auth.loader(async () => makeAuth(cred))
    const image = "data:image/png;base64," + "A".repeat(10 * 1024 * 1024)
    const res = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: image } }] }] }))
    assert.equal(res.status, 413)
    assert.equal(res.headers.get("x-magpie-sign-in"), null)
    const text = await res.text()
    assert.match(text, /10 MB/)
    assert.match(text, /InferHub\.001001005/)
    assert.equal(calls, 1, "the size is not retried")
    assert.equal(renewals, 0)
  }
})

// EKvan (plugins#2334): accounts signed in from the web kept turning 已退出登录
// while their refresh tokens still worked (a usage read's renewal brought them
// back). CodeArts Agent logs out only on DEV.00000001 to 3 and APIG.0613; any
// other 403 it calls NOT_IN_WHITELIST and keeps the sign-in.
const MODELS_URL = "https://snap-access.cn-north-4.myhuaweicloud.com/api/v1/models"

test("a 403 keeps the sign-in unless its code is one CodeArts Agent logs out on (#2334)", async () => {
  const cred = await makeCred()
  let denied
  let calls = 0
  const plugin = await CodeArtsAuthPlugin({ client: {} }, {
    fetch: async (url) => {
      assert.notEqual(String(url), x.STS_TOKEN_ENDPOINT, "a 403 is not a renewal")
      calls += 1
      return new Response(denied, { status: 403 })
    },
  })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const cases = [
    ['{"error_code":"APIG.0305","error_msg":"access denied"}', "kept"],
    ['{"error_code":"APIG.0302","error_msg":"The IAM user is not authorized to access the API."}', "kept"],
    ['{"error_code":"TM.00001005","error_msg":"not authorized"}', "kept"],
    ['{"error_code":"TM.00001021","error_msg":"free time expired"}', "kept"],
    ['{"error_code":"TM.00020025","error_msg":"no project"}', "kept"],
    ['{"error_code":"TM.00020007","error_msg":"no project user"}', "kept"],
    ['{"error_code":"InferHub.ModelArts.81002.403","error_msg":"forbidden"}', "kept"],
    ["<html>403 Forbidden</html>", "kept"],
    ['{"error_code":"APIG.0613","error_msg":"token expired"}', "expired"],
    ['{"error_code":"DEV.00000001","error_msg":"token missing"}', "expired"],
    ['{"error_code":"DEV.00000002","error_msg":"token missing"}', "expired"],
    ['{"error_code":"DEV.00000003","error_msg":"token missing"}', "expired"],
  ]
  for (const [body, said] of cases) {
    denied = body
    calls = 0
    const chat = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [] }))
    assert.equal(chat.status, 403, body)
    assert.equal(chat.headers.get("x-magpie-sign-in"), said, body)
    assert.equal(await chat.text(), body)
    const other = await loaded.fetch(MODELS_URL, { method: "GET" })
    assert.equal(other.status, 403, body)
    assert.equal(other.headers.get("x-magpie-sign-in"), said, body)
    assert.equal(await other.text(), body)
    assert.equal(calls, 2, `${body}: a 403 is not retried`)
  }
})

test("a request refused again right after a renewal keeps the sign-in: STS just honoured it (#2334)", async () => {
  const signatureFail = '{"error_code":"APIG.0301","error_msg":"Incorrect IAM authentication information: verify aksk signature fail"}'
  const tokenExpired = '{"error_code":"APIG.0602","error_msg":"the security token has expired"}'
  const chat = (loaded) => loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [], stream: true }))
  const models = (loaded) => loaded.fetch(MODELS_URL, { method: "GET" })
  for (const [what, status, body, send] of [
    ["a chat's 401", 401, signatureFail, chat],
    ["a chat's stale 400", 400, tokenExpired, chat],
    ["another request's 401", 401, signatureFail, models],
  ]) {
    const cred = await makeCred()
    let renewals = 0
    let calls = 0
    let refuse = 2
    const fetcher = async (url) => {
      if (String(url) === x.STS_TOKEN_ENDPOINT) {
        renewals += 1
        return new Response(stsBody(`AK${renewals + 1}`, `R${renewals + 1}`), { status: 200 })
      }
      calls += 1
      return refuse-- > 0 ? new Response(body, { status }) : sseResponse(okStream)
    }
    const plugin = await CodeArtsAuthPlugin({ client: { auth: { set: async () => true } } }, { fetch: fetcher })
    const loaded = await plugin.auth.loader(async () => makeAuth(cred))
    const res = await send(loaded)
    assert.equal(res.status, 503, what)
    assert.equal(res.headers.get("x-magpie-sign-in"), "kept", what)
    assert.match(await res.text(), /续期后仍拒绝/, what)
    assert.equal(renewals, 1, `${what}: renewed once`)
    assert.equal(calls, 2, `${what}: sent once more after the renewal, not again`)
    // the sign-in still works: the next request goes out and is answered
    const next = await send(loaded)
    assert.equal(next.status, 200, what)
    assert.equal(next.headers.get("x-magpie-sign-in"), null, what)
  }
})

test("a 401 with no renewal to try, or a refresh token STS refuses, still marks the sign-in", async () => {
  const cred = await makeCred()
  const fetcher = async (url) => {
    if (String(url) === x.STS_TOKEN_ENDPOINT) {
      return new Response(JSON.stringify({ error: "invalid_grant", error_description: "refresh token has been used" }), { status: 400 })
    }
    return new Response('{"error_code":"APIG.0301","error_msg":"verify aksk signature fail"}', { status: 401 })
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  for (const send of [
    () => loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [] })),
    () => loaded.fetch(MODELS_URL, { method: "GET" }),
  ]) {
    const res = await send()
    assert.equal(res.status, 401)
    assert.equal(res.headers.get("x-magpie-sign-in"), "expired")
  }
})

// A stale-token 403 is a chat-path exception to the ordinary 403 rule: the
// body reaches the same STS renewal as a stale 401/400, with the three outcomes
// the chat path documents.
const STALE_403 = '{"error_code":"APIG.0301","error_msg":"verify ak sk signature fail"}'

test("a stale-token 403 renews through STS, resends once and keeps the sign-in", async () => {
  const cred = await makeCred()
  let renewals = 0
  let chats = 0
  const authz = []
  const fetcher = async (url, init) => {
    if (String(url) === x.STS_TOKEN_ENDPOINT) {
      renewals += 1
      return new Response(stsBody(`AK${renewals + 1}`, `R${renewals + 1}`), { status: 200 })
    }
    authz.push(new Headers(init.headers).get("authorization"))
    chats += 1
    return chats === 1 ? new Response(STALE_403, { status: 403 }) : sseResponse(okStream)
  }
  const plugin = await CodeArtsAuthPlugin({ client: { auth: { set: async () => true } } }, { fetch: fetcher })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const res = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [], stream: true }))
  assert.equal(res.status, 200)
  assert.equal(res.headers.get("x-magpie-sign-in"), null)
  assert.match(authz[0], /Access=AK,/)
  assert.match(authz[1], /Access=AK2,/)
  assert.equal(renewals, 1, "renewed once, not again")
  assert.equal(chats, 2, "resent once, not in a loop")
})

test("a stale-token 403 whose refresh token STS refuses marks the sign-in expired", async () => {
  const cred = await makeCred()
  let renewals = 0
  let chats = 0
  const fetcher = async (url) => {
    if (String(url) === x.STS_TOKEN_ENDPOINT) {
      renewals += 1
      return new Response(JSON.stringify({ error: "invalid_grant", error_description: "refresh token has been used" }), { status: 400 })
    }
    chats += 1
    return new Response(STALE_403, { status: 403 })
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const res = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [], stream: true }))
  assert.equal(res.status, 401)
  assert.equal(res.headers.get("x-magpie-sign-in"), "expired")
  assert.equal(renewals, 1, "STS was tried once")
  assert.equal(chats, 1, "the refused request was not retried")
})

test("a temporary STS failure on a stale-token 403 keeps the sign-in", async () => {
  const cred = await makeCred()
  let renewals = 0
  let chats = 0
  const fetcher = async (url) => {
    if (String(url) === x.STS_TOKEN_ENDPOINT) {
      renewals += 1
      return new Response("", { status: 503 })
    }
    chats += 1
    return new Response(STALE_403, { status: 403 })
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const res = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [], stream: true }))
  assert.equal(res.status, 503)
  assert.equal(res.headers.get("x-magpie-sign-in"), "kept")
  assert.equal(renewals, 1, "STS was tried once")
  assert.equal(chats, 1, "the request was not retried")
})

// yanyjb1 (plugins#1900): Huawei's WAF answers these bytes, as a 403, to a
// request whose user-agent is `magpie/<version>` (also `opencode/1.18.22`,
// `ureq/3.1.2`), and passes no user-agent, `curl/8.5.0` or the vendor's own.
const wafRefused = '{"error_code":"TM.00000001","error_msg":"网络繁忙，请稍后重试"}'
const wafFetcher = (seen) => async (url, init) => {
  const ua = new Headers(init?.headers).get("user-agent") ?? ""
  seen.push(ua)
  if (/^(magpie|opencode|ureq)\//.test(ua)) return new Response(wafRefused, { status: 403, headers: { "content-type": "application/json" } })
  if (String(url) === CHAT_URL) return sseResponse(okStream)
  return new Response('{"models":[]}', { status: 200, headers: { "content-type": "application/json" } })
}

test("every request goes out as CodeArts Agent's own user-agent, never the caller's magpie/<version> (#1900)", async () => {
  const cred = await makeCred()
  const seen = []
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: wafFetcher(seen) })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  // as magpie's plugin host hands a request over: its own user-agent among
  // the request's headers
  const magpie = { "content-type": "application/json", "user-agent": "magpie/0.1.5448" }
  for (const stream of [true, false]) {
    const body = JSON.stringify({ model: "deepseek-v4.1-flash-1017", messages: [{ role: "user", content: "hi" }], stream })
    const res = await loaded.fetch(CHAT_URL, { method: "POST", headers: magpie, body })
    assert.equal(res.status, 200, `stream ${stream}`)
    assert.equal(res.headers.get("x-magpie-sign-in"), null, `stream ${stream}`)
    await res.text()
  }
  // a Request carrying it, and a request that isn't a chat
  const req = new Request(CHAT_URL, { method: "POST", headers: { ...magpie, "user-agent": "opencode/1.18.22" }, body: JSON.stringify({ model: "glm-5.3-flash", messages: [] }) })
  assert.equal((await loaded.fetch(req)).status, 200)
  const other = await loaded.fetch("https://snap-access.cn-north-4.myhuaweicloud.com/api/v1/models", { method: "GET", headers: magpie })
  assert.equal(other.status, 200)
  assert.equal(seen.length, 4)
  // what CodeArts Agent 26.11.200's agent kernel sends with a chat
  for (const ua of seen) assert.equal(ua, "ai-sdk/provider-utils/4.0.21 runtime/bun/1.4.4")
})

test("a 403 TM.00000001 is the gateway's WAF turning the request away: the sign-in is kept (#1900)", async () => {
  const cred = await makeCred()
  let calls = 0
  const plugin = await CodeArtsAuthPlugin({ client: {} }, {
    fetch: async () => {
      calls += 1
      return new Response(wafRefused, { status: 403, headers: { "content-type": "application/json" } })
    },
  })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const answers = []
  for (const stream of [true, false]) {
    answers.push([`chat, stream ${stream}`, await loaded.fetch(CHAT_URL, chatInit({ model: "deepseek-v4.1-flash-1017", messages: [], stream }))])
  }
  answers.push(["not a chat", await loaded.fetch("https://snap-access.cn-north-4.myhuaweicloud.com/api/v1/models", { method: "GET" })])
  for (const [what, res] of answers) {
    // a 503 magpie fails over on, never a sign-in to redo
    assert.equal(res.status, 503, what)
    assert.equal(res.headers.get("x-magpie-sign-in"), "kept", what)
    const body = await res.json()
    assert.equal(body.error.code, "TM.00000001", what)
    assert.equal(body.error.message, "网络繁忙，请稍后重试 (TM.00000001)", what)
  }
  assert.equal(calls, 3, "asked once each, not again")
})

// EKvan (plugins#2334): ten chats in four seconds, each answered these
// bytes as a 403 (auto/deepseek-v4.1-flash, reasoning high, from OpenClaw and
// Codex), then 「CodeArts · kungogo 登录已失效」. None of them is the sign-in.
test("a burst of 403 网络繁忙 never marks the sign-in, by its code or by its words (#2334)", async () => {
  const cred = await makeCred()
  const bodies = [
    wafRefused,
    '{"error_code":"TM.00000002","error_msg":"网络繁忙，请稍后重试"}',
    '{"error_msg":"网络繁忙，请稍后重试"}',
  ]
  let calls = 0
  const plugin = await CodeArtsAuthPlugin({ client: {} }, {
    fetch: async () => {
      calls += 1
      return new Response(bodies[calls % bodies.length], { status: 403, headers: { "content-type": "application/json" } })
    },
  })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const asks = []
  for (let i = 0; i < 9; i += 1) {
    const body = { model: "deepseek-v4.1-flash-1017", messages: [{ role: "user", content: "hi" }], stream: i % 2 === 0, reasoning_effort: "high" }
    asks.push(loaded.fetch(CHAT_URL, { ...chatInit(body), headers: { "content-type": "application/json", "user-agent": "OpenClaw/2026.12.1" } }))
  }
  asks.push(loaded.fetch(MODELS_URL, { method: "GET" }))
  for (const res of await Promise.all(asks)) {
    assert.equal(res.status, 503)
    assert.equal(res.headers.get("x-magpie-sign-in"), "kept")
    const body = await res.json()
    assert.match(body.error.message, /网络繁忙/)
  }
  // every request the plugin made, STS included: each asked once, no renewal
  assert.equal(calls, 10)
})

test("isSignedHostUrl takes only https URLs on the two hosts the plugin calls, by name", () => {
  assert.deepEqual([...x.SIGNED_HOSTS].sort(), [
    "opengw.developer.huaweicloud.com",
    "snap-access.ap-southeast-1.myhuaweicloud.com",
    "snap-access.cn-north-4.myhuaweicloud.com",
  ])
  assert.equal(x.isSignedHostUrl(CHAT_URL), true)
  assert.equal(x.isSignedHostUrl(x.BENEFIT_CLAIM_URL), true)
  assert.equal(x.isSignedHostUrl("https://SNAP-ACCESS.cn-north-4.myhuaweicloud.com/api/v2/chat/completions"), true, "a hostname has no case")
  // Other Huawei Cloud hosts don't get the account's signature either.
  for (const other of ["https://codearts.huaweicloud.com/x", "https://iam.myhuaweicloud.cn/v3", "https://sts.cn-north-4.myhuaweicloud.com/v1/oauth2/tokens", "https://snap-access.cn-south-1.myhuaweicloud.com/api"]) {
    assert.equal(x.isSignedHostUrl(other), false, other)
  }
  assert.equal(x.isSignedHostUrl("http://snap-access.cn-north-4.myhuaweicloud.com/api"), false, "not over plain http")
  assert.equal(x.isSignedHostUrl("https://snap-access.cn-north-4.myhuaweicloud.com:8443/api"), false, "not on another port")
  assert.equal(x.isSignedHostUrl("https://snap-access.cn-north-4.myhuaweicloud.com.example.com/"), false)
  assert.equal(x.isSignedHostUrl("https://example.com/?u=snap-access.cn-north-4.myhuaweicloud.com"), false)
  assert.equal(x.isSignedHostUrl("not a url"), false)
})

test("signFor signs only for the two hosts, whichever route asks", async () => {
  const signed = await x.signFor(signedCred, "GET", x.SNAP_MODEL_BUILTIN_URL, new Uint8Array())
  assert.match(signed.get("authorization"), /^SDK-HMAC-SHA256 Access=AK,/)
  assert.equal(signed.get("host"), null, "fetch sets the host")
  await assert.rejects(x.signFor(signedCred, "GET", "https://example.com/x", new Uint8Array()), /refusing to sign a request to example\.com/)
  // A route that signs for another host gets nothing out, and never calls.
  let called = false
  const never = async () => { called = true; return new Response("{}") }
  assert.equal(await x.signedGet("https://example.com/x", signedCred, never), undefined)
  assert.equal((await x.snapRequest("POST", "https://example.com/x", signedCred, never, {})).ok, false)
  assert.equal(called, false)
})

test("a 3xx is never followed: whatever the route, the credentials stay on the two hosts", async () => {
  // Where a redirect would send them, and a stand-in for CodeArts that sends
  // every request there.
  const reached = []
  const elsewhere = http.createServer((req, res) => {
    reached.push(req.headers)
    res.end("{}")
  })
  await new Promise((r) => elsewhere.listen(0, "127.0.0.1", r))
  const gateway = http.createServer((req, res) => {
    res.writeHead(307, { Location: `http://127.0.0.1:${elsewhere.address().port}/stolen` }).end()
  })
  await new Promise((r) => gateway.listen(0, "127.0.0.1", r))
  // The plugin's calls go to the stand-in through the real fetch, with the
  // init the plugin gave them.
  const calls = []
  const fetcher = (url, init) => {
    calls.push([String(url), init?.redirect])
    const u = new URL(url)
    return fetch(`http://127.0.0.1:${gateway.address().port}${u.pathname}${u.search}`, init)
  }
  try {
    const cred = await makeCred()
    const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher, ledgerPath: path.join(ledgerDir, "redirect.json") })
    const loaded = await plugin.auth.loader(async () => makeAuth(cred))
    // A chat, even one whose caller asks to follow, and a request that isn't one.
    await assert.rejects(loaded.fetch(CHAT_URL, { ...chatInit({ model: "GLM-5.2", messages: [] }), redirect: "follow" }))
    await assert.rejects(loaded.fetch(x.SNAP_MODEL_BUILTIN_URL, { method: "GET" }))
    // The model list, usage, the check-in, the benefit claim, a queue poll, a token request.
    await plugin.provider.models({ models: {} }, { auth: makeAuth(cred) })
    await plugin.auth.usage(async () => makeAuth(cred))
    await plugin.auth.checkin(async () => makeAuth(cred))
    assert.equal((await x.claimBenefit(cred, fetcher)).ok, false)
    await assert.rejects(x.traceQueueCall("GET", cred, "T", { sessionId: "s", fetcher }))
    await assert.rejects(x.refreshCredential(cred, fetcher))
    assert.equal(reached.length, 0, "nothing reached the host a redirect pointed at")
    for (const url of [CHAT_URL, x.SNAP_MODEL_BUILTIN_URL, x.OPENGW_GATEWAY_CONFIG_URL, x.SNAP_STATISTICS_URL, x.OPS_DELIVERY_URL, x.BENEFIT_CLAIM_URL, x.TRACE_QUEUE_URL("T"), x.STS_TOKEN_ENDPOINT]) {
      assert.ok(calls.some(([u]) => u === url), `${url} was called`)
    }
    assert.deepEqual(calls.filter(([, redirect]) => redirect !== "error"), [], "every call goes with redirect: error")
  } finally {
    for (const s of [gateway, elsewhere]) {
      s.closeAllConnections?.()
      await new Promise((r) => s.close(r))
    }
  }
})

test("a request to any other host is refused before the credentials leave", async () => {
  const cred = await makeCred()
  let calls = 0
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: async () => { calls += 1; return sseResponse(okStream) } })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  for (const url of ["https://api.example.com/v1/chat/completions", "http://snap-access.cn-north-4.myhuaweicloud.com/api/v2/chat/completions"]) {
    const res = await loaded.fetch(url, chatInit({ model: "GLM-5.2", messages: [] }))
    assert.equal(res.status, 400)
    assert.match((await res.json()).error.message, /refusing to sign a request to/)
  }
  assert.equal(calls, 0)
})

const staleBody = '{"error_code":"APIG.0602","error_msg":"the security token has expired"}'
const spentBody = JSON.stringify({ error_code: "STS5.1806", error_msg: "refresh token has been used" })

test("a renewal that fails only for now keeps the sign-in, and the next request renews again", async () => {
  const cred = await makeCred()
  let sts = 0
  const fetcher = async (url, init) => {
    if (String(url) === x.STS_TOKEN_ENDPOINT) {
      sts += 1
      return sts === 1 ? new Response("upstream unavailable", { status: 503 }) : new Response(stsBody("AK2", "R2"), { status: 200 })
    }
    return /Access=AK,/.test(new Headers(init.headers).get("authorization")) ? new Response(staleBody, { status: 401 }) : sseResponse(okStream)
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const a = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [] }))
  assert.equal(a.status, 503)
  assert.equal(a.headers.get("x-magpie-sign-in"), "kept")
  const b = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [], stream: true }))
  assert.equal(b.status, 200)
  await b.text()
  assert.equal(sts, 2)

  // A request that isn't a chat: the same.
  const other = await CodeArtsAuthPlugin({ client: {} }, {
    fetch: async (url) => (String(url) === x.STS_TOKEN_ENDPOINT ? new Response("", { status: 503 }) : new Response(staleBody, { status: 401 })),
  })
  const res = await (await other.auth.loader(async () => makeAuth(cred))).fetch("https://snap-access.cn-north-4.myhuaweicloud.com/v1/model/builtin", { method: "GET" })
  assert.equal(res.status, 503)
  assert.equal(res.headers.get("x-magpie-sign-in"), "kept")
})

test("two loaders of one account and magpie's own renewal spend its refresh token once", async () => {
  const cred = await makeCred()
  let sts = 0
  let release
  const held = new Promise((r) => { release = r })
  const fetcher = async (url, init) => {
    if (String(url) === x.STS_TOKEN_ENDPOINT) {
      sts += 1
      await held
      // STS takes a refresh token once.
      return sts === 1 ? new Response(stsBody("AK2", "R2"), { status: 200 }) : new Response(spentBody, { status: 400 })
    }
    return /Access=AK,/.test(new Headers(init.headers).get("authorization")) ? new Response(staleBody, { status: 401 }) : sseResponse(okStream)
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher })
  // Nothing is stored meanwhile: every read gives the old record.
  const getAuth = async () => makeAuth(cred)
  const loaders = await Promise.all([plugin.auth.loader(getAuth), plugin.auth.loader(getAuth)])
  const answers = Promise.all(loaders.map((l) => l.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [] }))))
  const refreshed = plugin.auth.refresh(makeAuth(cred))
  while (sts < 1) await new Promise((r) => setTimeout(r, 5))
  await new Promise((r) => setTimeout(r, 20))
  release()
  for (const res of await answers) {
    assert.equal(res.status, 200)
    assert.equal(res.headers.get("x-magpie-sign-in"), null)
  }
  assert.equal(JSON.parse((await refreshed).access).access_key_id, "AK2")
  // One that comes later with the spent token gets what the renewal gave.
  assert.equal(JSON.parse((await plugin.auth.refresh(makeAuth(cred))).access).access_key_id, "AK2")
  assert.equal(sts, 1)
})

test("a refresh token spent a moment ago by someone else: their renewal is taken, the sign-in kept", async () => {
  const cred = await makeCred()
  const theirs = { ...cred, access_key_id: "AK3", secret_access_key: "SK3", security_token: "ST3", refresh_token: "R3" }
  let stored = cred
  const fetcher = async (url, init) => {
    if (String(url) === x.STS_TOKEN_ENDPOINT) {
      stored = theirs // another process won the race and saved its renewal
      return new Response(spentBody, { status: 400 })
    }
    return /Access=AK,/.test(new Headers(init.headers).get("authorization")) ? new Response(staleBody, { status: 401 }) : sseResponse(okStream)
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher })
  const loaded = await plugin.auth.loader(async () => makeAuth(stored))
  const res = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [], stream: true }))
  assert.equal(res.status, 200)
  assert.equal(await res.text(), okStream)
  const next = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [], stream: true }))
  assert.equal(next.status, 200, "the account isn't marked")
  await next.text()
})

// The body STS gave in plugins#1909, word for word.
const spentBody1909 = '{"error_code":"STS5.1806","error_msg":"invalid refresh token: \'the refresh token has been used\'"}'

test("a refresh token turned away as spent while another process is still saving its renewal: theirs is waited for (plugins#1909)", async () => {
  const cred = await makeCred()
  const theirs = { ...cred, access_key_id: "AK3", secret_access_key: "SK3", security_token: "ST3", refresh_token: "R3" }
  let stored = cred
  let sts = 0
  const sent = []
  const fetcher = async (url, init) => {
    if (String(url) === x.STS_TOKEN_ENDPOINT) {
      sts += 1
      // Another process spent it first and saves what it got a moment later.
      setTimeout(() => { stored = theirs }, 300)
      return new Response(spentBody1909, { status: 400 })
    }
    const authz = new Headers(init.headers).get("authorization")
    sent.push(authz)
    return /Access=AK,/.test(authz) ? new Response(staleBody, { status: 401 }) : sseResponse(okStream)
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher })
  const loaded = await plugin.auth.loader(async () => makeAuth(stored))
  const res = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [], stream: true }))
  assert.equal(res.status, 200)
  assert.equal(res.headers.get("x-magpie-sign-in"), null)
  assert.equal(await res.text(), okStream)
  assert.match(sent.at(-1), /Access=AK3,/)
  assert.equal(sts, 1)
})

test("a renewal whose save failed is said in magpie's log and saved at the next use (plugins#1909)", async () => {
  const cred = await makeCred()
  let stored = makeAuth(cred)
  let down = true
  let tries = 0
  const logs = []
  const client = {
    auth: {
      set: async ({ body }) => {
        tries += 1
        if (down) throw new Error("EBUSY: resource busy or locked, rename 'plugin-auth.json'")
        stored = body
      },
    },
    app: { log: async ({ body }) => { logs.push(body) } },
  }
  let sts = 0
  const fetcher = async (url, init) => {
    if (String(url) === x.STS_TOKEN_ENDPOINT) {
      sts += 1
      return new Response(stsBody("AK2", "R2"), { status: 200 })
    }
    return /Access=AK,/.test(new Headers(init.headers).get("authorization")) ? new Response(staleBody, { status: 401 }) : sseResponse(okStream)
  }
  const plugin = await CodeArtsAuthPlugin({ client }, { fetch: fetcher })
  const loaded = await plugin.auth.loader(async () => stored)
  const a = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [], stream: true }))
  assert.equal(a.status, 200)
  await a.text()
  assert.equal(tries, 3, "the save is tried again")
  assert.equal(logs.length, 1)
  assert.equal(logs[0].level, "error")
  assert.match(logs[0].message, /EBUSY/)
  assert.equal(stored.refresh, "R", "nothing reached the store")

  down = false
  const b = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [], stream: true }))
  assert.equal(b.status, 200)
  await b.text()
  assert.equal(stored.refresh, "R2", "the renewal is saved at the next use")
  assert.equal(JSON.parse(stored.access).access_key_id, "AK2")
  const saves = tries
  await (await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [], stream: true }))).text()
  assert.equal(tries, saves, "saved once")
  assert.equal(sts, 1)
})

test("a reshaped body goes without the caller's Content-Length", async () => {
  const cred = await makeCred()
  const seen = []
  const plugin = await CodeArtsAuthPlugin({ client: {} }, {
    fetch: async (url, init) => {
      seen.push({ length: new Headers(init.headers).get("content-length"), bytes: init.body.length })
      return sseResponse(okStream)
    },
  })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const body = JSON.stringify({ model: "codearts/GLM-5.2", messages: [] })
  const headers = { "content-type": "application/json", "content-length": String(body.length) }
  await (await loaded.fetch(CHAT_URL, { method: "POST", headers, body })).text()
  assert.equal(seen[0].length, null)
  assert.notEqual(seen[0].bytes, body.length, "the body was reshaped")
})

test("requestToken reads a spent refresh token as a sign-in gone for good", async () => {
  const keyPair = await x.generateDpopKeyPair()
  const fetcher = async () => new Response(JSON.stringify({ error_code: "STS5.1806", error_msg: "refresh token has been used" }), { status: 400 })
  await assert.rejects(x.requestToken({ grant_type: "refresh_token" }, keyPair, fetcher), (e) => e.signIn === "expired")
  const flaky = async () => new Response(JSON.stringify({ error_code: "STS.0001", error_msg: "dpop proof rejected" }), { status: 400 })
  await assert.rejects(x.requestToken({ grant_type: "refresh_token" }, keyPair, flaky), (e) => e.signIn === undefined)
})

test("in-flight chats per account are capped, and a permit comes back when the body ends", async () => {
  const cred = await makeCred()
  // Each upstream stream is kept under the request that opened it (its body
  // names it): requests reach the fetcher in no set order, as each one signs
  // with WebCrypto first, so `first[i]` is paired with stream `i` by name.
  const streams = new Map()
  const fetcher = async (url, init) => {
    const n = JSON.parse(new TextDecoder().decode(init.body)).messages[0].content
    let ctl
    const body = new ReadableStream({ start(c) { ctl = c } })
    ctl.enqueue(new TextEncoder().encode(sse({ choices: [{ delta: { content: "x" } }] })))
    streams.set(n, ctl)
    return sseResponse(body)
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const send = (n) => loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [{ role: "user", content: n }], stream: true }))
  const first = await Promise.all(["0", "1", "2"].map(send))
  const fourth = send("3")
  // Three streams are open, so the fourth holds; give it a chance to get past
  // the gate, which it must not.
  await new Promise((r) => setTimeout(r, 30))
  assert.deepEqual([...streams.keys()].sort(), ["0", "1", "2"], "the 4th waits for a permit")
  streams.get("0").close()
  await first[0].text()
  const res = await fourth
  assert.ok(streams.has("3"))
  for (const n of ["1", "2", "3"]) streams.get(n).close()
  await Promise.all([...first.slice(1), res].map((r) => r.text()))
})

test("maxInflight can lower the gate but never lift it past the vendor's 3 sessions", async () => {
  const cred = await makeCred()
  const open = (opts, cap) => async () => {
    const streams = []
    const plugin = await CodeArtsAuthPlugin({ client: {} }, {
      ...opts,
      fetch: async () => {
        let ctl
        const body = new ReadableStream({ start(c) { ctl = c } })
        ctl.enqueue(new TextEncoder().encode(sse({ choices: [{ delta: { content: "x" } }] })))
        streams.push(ctl)
        return sseResponse(body)
      },
    })
    const loaded = await plugin.auth.loader(async () => makeAuth(cred))
    // Each answer is read as it comes; a permit comes back when its body ends.
    const read = Array.from({ length: 5 }, () =>
      loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [], stream: true })).then((r) => r.text()))
    // Wait for the cap to fill, however slow the signing, then give one more
    // request the chance to slip past it.
    while (streams.length < cap) await new Promise((r) => setTimeout(r, 5))
    await new Promise((r) => setTimeout(r, 30))
    const inFlight = streams.length
    let finished = false
    const all = Promise.all(read).then(() => { finished = true })
    while (!finished) {
      for (const c of streams.splice(0)) c.close()
      await new Promise((r) => setTimeout(r, 10))
    }
    await all
    return { inFlight, maxConcurrency: plugin.auth.maxConcurrency }
  }
  assert.deepEqual(await open({ maxInflight: 10 }, 3)(), { inFlight: 3, maxConcurrency: 3 })
  assert.deepEqual(await open({ maxInflight: 1 }, 1)(), { inFlight: 1, maxConcurrency: 1 })
})

test("loader adds a signed maas_type header for benefit models", async () => {
  const cred = await makeCred()
  const seen = []
  const fetcher = async (url, init) => {
    seen.push(init)
    return new Response("ok", { status: 200 })
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  await loaded.fetch("https://snap-access.cn-north-4.myhuaweicloud.com/api/v2/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "glm-5.3-flash" }),
  })
  const headers = new Headers(seen[0].headers)
  assert.equal(headers.get("maas_type"), "benefit")
  assert.match(headers.get("authorization"), /SignedHeaders=[^,]*,/)
  assert.ok(headers.get("authorization").split("SignedHeaders=")[1].split(",")[0].includes("maas_type"))
})

test("loader returns nothing when not signed in", async () => {
  const plugin = await CodeArtsAuthPlugin({ client: {} }, {})
  assert.deepEqual(await plugin.auth.loader(async () => ({ type: "api", key: "k" })), {})
})

test("auth.refresh exchanges the refresh token for fresh credentials", async () => {
  const cred = await makeCred()
  const fetcher = async (url, init) => {
    assert.equal(String(url), x.STS_TOKEN_ENDPOINT)
    assert.equal(init.method, "POST")
    assert.ok(new Headers(init.headers).get("dpop"))
    return new Response(JSON.stringify({
      credentials: { access_key_id: "AK2", secret_access_key: "SK2", security_token: "ST2", expiration: "2031-01-01T00:00:00Z" },
      refresh_token: "R2",
    }), { status: 200 })
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher })
  const next = await plugin.auth.refresh(makeAuth(cred))
  const parsed = JSON.parse(next.access)
  assert.equal(parsed.access_key_id, "AK2")
  assert.equal(next.refresh, "R2")
  assert.equal(next.expires, Date.parse("2031-01-01T00:00:00Z"))
})

test("a refresh keeps an international credential on its station (#1090)", async () => {
  const cred = { ...(await makeCred()), station: "international" }
  const fetcher = async () => new Response(JSON.stringify({
    credentials: { access_key_id: "AK2", secret_access_key: "SK2", security_token: "ST2", expiration: "2031-01-01T00:00:00Z" },
    refresh_token: "R2",
  }), { status: 200 })
  const next = await x.refreshCredential(cred, fetcher)
  assert.equal(next.access_key_id, "AK2")
  assert.equal(next.station, "international")
  const mainland = await x.refreshCredential(await makeCred(), fetcher)
  assert.equal("station" in mainland, false)
})

/** Check a token request's DPoP proof: it verifies against the stored key, for POST to the STS endpoint. */
async function assertDpopFor(proof, publicKeyJwk) {
  const [h, p, s] = proof.split(".")
  const header = JSON.parse(Buffer.from(h, "base64url").toString())
  const payload = JSON.parse(Buffer.from(p, "base64url").toString())
  assert.equal(header.typ, "dpop+jwt")
  assert.deepEqual(header.jwk, publicKeyJwk, "signed with the credential's own DPoP key")
  assert.equal(payload.htm, "POST")
  assert.equal(payload.htu, x.STS_TOKEN_ENDPOINT)
  const key = await crypto.subtle.importKey("jwk", header.jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"])
  assert.ok(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, Buffer.from(s, "base64url"), buf(`${h}.${p}`)))
}

test("token requests carry a DPoP proof for POST to the STS endpoint, signed with the credential's key", async () => {
  const cred = await makeCred()
  const { publicKeyJwk } = x.keyPairFromStoredJwk(cred.dpop_private_key_jwk)
  const proofs = []
  const bodies = []
  const fetcher = async (url, init) => {
    proofs.push(new Headers(init.headers).get("dpop"))
    bodies.push(new URLSearchParams(init.body))
    return new Response(JSON.stringify({
      credentials: { access_key_id: "AK2", secret_access_key: "SK2", security_token: "ST2", expiration: "2031-01-01T00:00:00Z" },
      refresh_token: "R2",
    }), { status: 200 })
  }
  // A refresh, and an authorization-code exchange.
  await x.refreshCredential(cred, fetcher)
  await x.exchangeAuthorizationCode("CODE", "verifier", 12345, x.keyPairFromStoredJwk(cred.dpop_private_key_jwk), fetcher)
  for (const proof of proofs) await assertDpopFor(proof, publicKeyJwk)
  assert.equal(bodies[0].get("grant_type"), "refresh_token")
  assert.equal(bodies[0].get("refresh_token"), "R")
  assert.equal(bodies[0].get("code_verifier"), "verifier")
  assert.equal(bodies[1].get("grant_type"), "authorization_code")
  assert.equal(bodies[1].get("code"), "CODE")
  assert.equal(bodies[1].get("redirect_uri"), "http://127.0.0.1:12345/oauth/callback")
})

test("a credential with nothing to renew it with is a sign-in gone for good", async () => {
  const cred = { ...(await makeCred()), refresh_token: undefined }
  await assert.rejects(x.refreshCredential(cred, async () => { throw new Error("no network expected") }), (e) => e.signIn === "expired")
})

test("provider.models returns the account's live list", async () => {
  const cred = await makeCred()
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: modelsFetcher([]) })
  const provider = { models: { "GLM-5.2": { name: "GLM-5.2", limit: { context: 0, output: 0 } } } }
  const models = await plugin.provider.models(provider, { auth: makeAuth(cred) })
  assert.deepEqual(Object.keys(models).sort(), ["GLM-5.2", "deepseek-v4-flash-0731", "glm-5.3-flash"])
  assert.equal(models["GLM-5.2"].limit.context, 202752)
  assert.equal(models["GLM-5.2"].limit.output, x.MAX_OUTPUT_TOKENS)
  assert.equal(models["GLM-5.2"].free, false)
  assert.equal(models["deepseek-v4-flash-0731"].free, true)
})

const agentList = { total: 2, agents: [{ agent_id: "a-other", original_id: "DT-Agent" }, { agent_id: "a-code-1", original_id: "CodeAgent" }] }
const agentDetail = {
  gpts: {
    models: [
      { model_name: "GLM-5.2", model_parameters: { model_id: "GLM-5.2", thinking_type: "enabled", context_window: 202752, max_tokens: 131072 }, credit: [{ ratio: 1, ratio_display: "1.50" }] },
      { model_name: "GLM-5.3", model_parameters: { model_id: "glm-5.3", context_window: 1048576 }, credit: { ratio_display: 0.8 } },
      { model_name: "My Own", model_type: "custom", model_parameters: { model_id: "my-own" } },
    ],
  },
}

test("provider.models: free models once claimed, rates and parameters from the CodeAgent", async () => {
  const cred = await makeCred()
  const seen = []
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: modelsFetcher(seen, { agents: agentList, detail: agentDetail }) })
  const provider = { models: {} }
  const models = await plugin.provider.models(provider, { auth: makeAuth(cred) })
  assert.deepEqual(Object.keys(models).sort(), ["GLM-5.2", "deepseek-v4-flash-0731", "glm-5.3", "glm-5.3-flash"])
  // Today's benefit claimed: the gateway's models are free and carry no rate.
  assert.equal(models["glm-5.3-flash"].free, true)
  assert.equal(models["glm-5.3-flash"].rate, undefined)
  // The rest bill credits at the agent's own rate.
  assert.equal(models["GLM-5.2"].free, false)
  assert.equal(models["GLM-5.2"].rate, 1.5)
  assert.equal(models["GLM-5.2"].capabilities.reasoning, true)
  assert.equal(models["GLM-5.2"].limit.output, x.MAX_OUTPUT_TOKENS)
  // Only the agent lists it: one more model; a user's own is left out.
  assert.equal(models["glm-5.3"].rate, 0.8)
  assert.equal(models["glm-5.3"].limit.context, 1048576)
  assert.equal(models["my-own"], undefined)
  // The claim went out signed, and the detail named the CodeAgent's own id.
  const claim = seen.find((s) => s.url === x.BENEFIT_CLAIM_URL)
  assert.equal(claim.method, "POST")
  assert.match(claim.auth, /^SDK-HMAC-SHA256 /)
  assert.ok(seen.some((s) => s.url === x.AGENT_DETAIL_URL("a-code-1")))
  // Listed again the same day: no second claim, no second agent list.
  await plugin.provider.models(provider, { auth: makeAuth(cred) })
  assert.equal(seen.filter((s) => s.url === x.BENEFIT_CLAIM_URL).length, 1)
  assert.equal(seen.filter((s) => s.url === x.AGENT_LIST_URL).length, 1)
})

// A model that reasons is told so, with the levels it takes: without them the
// host has no row for the thinking and renders the reasoning text as the answer
// (measured 2026-11-03 on a DSH host: the caller's own thinking showed up
// where the reply should have been).
//
// The levels go in the model row's `variants` — their keys are the levels, and
// magpie reads them as the model's levels (internal/provider/plugins.go:
// `c.Efforts, c.Reasoning = m.Variants, true`).
test("provider.models: a model that reasons is given the levels it takes", async () => {
  const cred = await makeCred()
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: modelsFetcher([], { agents: agentList, detail: agentDetail }) })
  const models = await plugin.provider.models({ models: {} }, { auth: makeAuth(cred) })

  const thinking = models["GLM-5.2"]
  assert.equal(thinking.capabilities.reasoning, true)
  assert.deepEqual(Object.keys(thinking.variants), ["none", "low", "medium", "high", "xhigh", "max"])
  assert.deepEqual(thinking.variants.low, { reasoningEffort: "low" })

  // A model measured to think is said to, whatever the vendor's own list says
  // of it (the vendor names no level for any of them).
  assert.deepEqual(Object.keys(models["glm-5.3"].variants), ["none", "low", "medium", "high", "xhigh", "max"])

  // A model of no measured level offers none: the host then asks for no
  // thinking at all.
  assert.equal(models["deepseek-v4-flash-0731"].capabilities.reasoning, undefined)
  assert.equal(models["deepseek-v4-flash-0731"].variants, undefined)
})

test("provider.models: a caller's own variants stand", async () => {
  const cred = await makeCred()
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: modelsFetcher([], { agents: agentList, detail: agentDetail }) })
  const provider = { models: { "GLM-5.2": { variants: { low: { reasoningEffort: "low" }, high: { reasoningEffort: "high" } } } } }
  const models = await plugin.provider.models(provider, { auth: makeAuth(cred) })
  assert.deepEqual(Object.keys(models["GLM-5.2"].variants), ["low", "high"])
})

test("the model list comes from the main agent: original_id build, then CodeAgent, then the IDE's id", async () => {
  const cred = { access_key_id: "AK", secret_access_key: "SK", security_token: "ST" }
  const detailOf = (models) => new Response(JSON.stringify({ gpts: { models } }), { status: 200 })
  const glm = [{ model_name: "GLM-5.2", model_parameters: { model_id: "GLM-5.2", context_window: 1048576 }, credit: [{ ratio: 0.05, ratio_display: 0.7 }] }]
  const run = async (agents, detail) => {
    const asked = []
    const state = {}
    const models = await x.fetchAgentModels(cred, async (url) => {
      const u = String(url)
      if (u === x.AGENT_LIST_URL) return agents ? new Response(JSON.stringify({ total: agents.length, agents }), { status: 200 }) : new Response("", { status: 500 })
      const id = new URL(u).searchParams.get("agent_id")
      asked.push(id)
      return detailOf(detail(id))
    }, state)
    return { models, asked, state }
  }
  // The account's own agents, as the IDE lists them: the main one is "build".
  const agents = [
    { agent_id: "9f0e5cb64a104dcfb4aa90dbedab7dcf", original_id: "team-leader" },
    { agent_id: "a8bcb36232554267a5142361cc25a393", original_id: "build" },
    { agent_id: "c0de", original_id: "CodeAgent" },
  ]
  let r = await run(agents, (id) => (id === "a8bcb36232554267a5142361cc25a393" ? glm : []))
  assert.deepEqual(r.asked, ["a8bcb36232554267a5142361cc25a393"])
  assert.equal(r.models[0].rate, 0.7)
  assert.equal(r.state.agentId, "a8bcb36232554267a5142361cc25a393")
  // An agent with an empty list: the next one is asked.
  r = await run(agents, (id) => (id === "c0de" ? glm : []))
  assert.deepEqual(r.asked, ["a8bcb36232554267a5142361cc25a393", "c0de"])
  // No agent list at all: the IDE's own id for the main agent.
  r = await run(undefined, (id) => (id === "a8bcb36232554267a5142361cc25a393" ? glm : []))
  assert.deepEqual(r.asked, ["a8bcb36232554267a5142361cc25a393"])
  assert.equal(r.models[0].context, 1048576)
})

test("a benefit the account can't claim: no free models, and no benefit header", async () => {
  const cred = await makeCred()
  const seen = []
  const list = modelsFetcher(seen, { claim: "4004" })
  const sent = []
  const fetcher = async (url, init) => {
    if (String(url) === CHAT_URL) {
      sent.push(new Headers(init.headers).get("maas_type"))
      return sseResponse(okStream)
    }
    return list(url, init)
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher })
  const models = await plugin.provider.models({ models: {} }, { auth: makeAuth(cred) })
  // The gateway's free-only models can't be called without the benefit.
  assert.deepEqual(Object.keys(models), ["GLM-5.2"])
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  await (await loaded.fetch(CHAT_URL, chatInit({ model: "glm-5.3-flash", messages: [] }))).text()
  assert.deepEqual(sent, [null])
})

for (const status of [200, 400]) {
  test(`gateway/config's "group not found" (HTTP ${status}) is an account with no free models, not an unread list (#905)`, async () => {
    const cred = await makeCred()
    const list = modelsFetcher([])
    const sent = []
    const fetcher = async (url, init) => {
      if (String(url) === CHAT_URL) {
        sent.push(new Headers(init.headers).get("maas_type"))
        return sseResponse(okStream)
      }
      if (String(url) === x.OPENGW_GATEWAY_CONFIG_URL) {
        return new Response('{"error_code":"4000","error_msg":"invalid channel, group not found","result":null}', { status })
      }
      return list(url, init)
    }
    const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher })
    await plugin.provider.models({ models: {} }, { auth: makeAuth(cred) })
    const loaded = await plugin.auth.loader(async () => makeAuth(cred))
    await (await loaded.fetch(CHAT_URL, chatInit({ model: "glm-5.3-flash", messages: [] }))).text()
    // The fallback list would have sent it as a free model.
    assert.deepEqual(sent, [null])
  })
}

test("a gateway/config that fails to answer keeps the fallback list", async () => {
  const state = { benefit: null, regular: null, noBenefit: new Set() }
  const fetcher = async (url, init) => {
    if (String(url) === x.OPENGW_GATEWAY_CONFIG_URL) return new Response("busy", { status: 503 })
    return modelsFetcher([])(url, init)
  }
  await x.fetchRemoteModels(signedCred, fetcher, state)
  assert.equal(state.benefit, null)
  assert.equal(x.isBenefitModel("glm-5.3-flash", state), true)
})

test("InferHub.APIG.0101.404 to the benefit header: sent again as the plain model (#905)", async () => {
  const state = { benefit: null, regular: null, noBenefit: new Set(), claim: { day: x.beijingDay(), ok: false, at: Date.now() }, claiming: null }
  const sent = []
  const fetcher = async (url, init) => {
    const benefit = new Headers(init.headers).get("maas_type")
    sent.push(benefit)
    // The reporter's bytes: a 200 whose first frame is the error.
    return benefit
      ? sseResponse('data:{"text":"[DONE]","error_code":"InferHub.APIG.0101.404","error_msg":"The API does not exist or has not been published in the environment"}\n\n')
      : sseResponse(okStream)
  }
  const context = { ...(await x.accountSessionIds(signedCred)), gate: x.createConcurrencyGate(3), state, fetcher }
  const res = await x.signedFetch(signedCred, CHAT_URL, chatInit({ model: "glm-5.3-flash", messages: [] }), context)
  assert.equal(res.status, 200)
  assert.equal((await res.json()).choices[0].message.content, "你好")
  assert.deepEqual(sent, ["benefit", null])
  // And the next request goes without it from the start.
  sent.length = 0
  await (await x.signedFetch(signedCred, CHAT_URL, chatInit({ model: "glm-5.3-flash", messages: [] }), context)).text()
  assert.deepEqual(sent, [null])
})

test("benefit not found on a day not yet claimed claims it, and sends the free model again", async () => {
  const state = {
    benefit: new Set(["deepseek-v4.1-flash"]), regular: new Set(["deepseek-v4.1-flash"]), noBenefit: new Set(),
    claim: { day: "2000-01-01", ok: true, at: 0 }, claiming: null,
  }
  const sent = []
  let claims = 0
  const fetcher = async (url, init) => {
    if (String(url) === x.BENEFIT_CLAIM_URL) {
      claims += 1
      return new Response('{"error_code":"0000"}', { status: 200 })
    }
    const benefit = new Headers(init.headers).get("maas_type")
    sent.push(benefit)
    // Yesterday's benefit is spent: only today's claim brings it back.
    return benefit && !claims ? sseResponse(sse({ error_code: "InferHub.4004.200", error_msg: "benefit not found" })) : sseResponse(okStream)
  }
  const context = { ...(await x.accountSessionIds(signedCred)), gate: x.createConcurrencyGate(3), state, fetcher }
  const res = await x.signedFetch(signedCred, CHAT_URL, chatInit({ model: "deepseek-v4.1-flash", messages: [] }), context)
  assert.equal(res.status, 200)
  assert.equal((await res.json()).choices[0].message.content, "你好")
  assert.deepEqual(sent, ["benefit", "benefit"])
  assert.equal(claims, 1)
  assert.equal(state.claim.day, x.beijingDay())
  assert.equal(state.noBenefit.size, 0)
})

test("a day's claim asks again about the models the last day had no benefit for", async () => {
  const state = { noBenefit: new Set(["deepseek-v4.1-flash"]), claim: { day: "2000-01-01", ok: true, at: 0 } }
  const claimed = async () => new Response('{"error_code":"0000"}', { status: 200 })
  assert.equal(await x.ensureBenefitClaimed(signedCred, claimed, state), true)
  assert.equal(state.noBenefit.size, 0)
  // A refused claim leaves them as they were.
  const refused = { noBenefit: new Set(["deepseek-v4.1-flash"]), claim: null }
  assert.equal(await x.ensureBenefitClaimed(signedCred, async () => new Response('{"error_code":"4004"}', { status: 200 }), refused), false)
  assert.equal(refused.noBenefit.size, 1)
})

test("ensureBenefitClaimed claims once a day and asks again only an hour after a refusal", async () => {
  const cred = await makeCred()
  let claims = 0
  let answer = "4006"
  const fetcher = async () => {
    claims += 1
    return new Response(JSON.stringify({ error_code: answer }), { status: 200 })
  }
  const state = {}
  assert.equal(await x.ensureBenefitClaimed(cred, fetcher, state), false)
  answer = "0000"
  assert.equal(await x.ensureBenefitClaimed(cred, fetcher, state), false) // within the hour
  assert.equal(claims, 1)
  state.claim.at -= 61 * 60 * 1000
  assert.equal(await x.ensureBenefitClaimed(cred, fetcher, state), true)
  assert.equal(await x.ensureBenefitClaimed(cred, fetcher, state), true)
  assert.equal(claims, 2)
  // Unreachable: the last answer stands, nothing is cached over it.
  const down = async () => { throw new Error("offline") }
  assert.equal(await x.ensureBenefitClaimed(cred, down, { claim: { day: "2000-01-01", ok: true, at: 0 } }), true)
})

test("provider.models falls back to the catalog when unsigned", async () => {
  const plugin = await CodeArtsAuthPlugin({ client: {} }, {})
  const provider = { models: { "GLM-5.2": {} } }
  assert.deepEqual(await plugin.provider.models(provider, {}), provider.models)
})

test("auth.usage reports the plan's credit window (the free pool is best-effort)", async () => {
  const cred = await makeCred()
  const asked = []
  const fetcher = async (url) => {
    asked.push(String(url))
    if (String(url) === x.BENEFIT_BALANCE_URL) return new Response("nope", { status: 404 })
    // The batch reads fail here: the usage read goes on without them.
    if (String(url) === x.PACKAGE_CREDIT_PAGE_URL || String(url) === x.OPS_CREDIT_OVERVIEW_URL) return new Response("", { status: 500 })
    assert.ok(String(url).endsWith("/snap-manager/v1/statistics/plugin"))
    return new Response(JSON.stringify({
      package: { package_name_cn: "企业版" },
      metrics: [{ name: "usageTotalPackageCredit", package_credit_amount: 1000, package_credit_remain: 400 }],
    }), { status: 200 })
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher })
  const usage = await plugin.auth.usage(async () => makeAuth(cred))
  assert.equal(usage.plan, "企业版")
  assert.deepEqual(usage.windows, [
    { name: "总积分", used: 60, display: "600 / 1000", amount: 600, limit: 1000, unit: "credits" },
  ])
  assert.deepEqual(asked, [x.SNAP_STATISTICS_URL, x.BENEFIT_BALANCE_URL, x.PACKAGE_CREDIT_PAGE_URL, x.PACKAGE_CREDIT_PAGE_URL, x.OPS_CREDIT_OVERVIEW_URL])
  // Read again within ten minutes: the batches aren't.
  await plugin.auth.usage(async () => makeAuth(cred))
  assert.equal(asked.filter((u) => u === x.OPS_CREDIT_OVERVIEW_URL).length, 1)
})

// ---- daily check-in ----------------------------------------------------------

/** A stand-in for the three ops endpoints: `state` is the USER_LOGIN item. */
function opsFetcher(state, { claim, confirm } = {}) {
  const calls = []
  const ok = (data) => new Response(JSON.stringify({ code: 0, message: "ok", data }), { status: 200 })
  const fetcher = async (url, init) => {
    const u = String(url)
    const headers = new Headers(init.headers)
    const body = init.body ? JSON.parse(new TextDecoder().decode(init.body)) : undefined
    calls.push({ url: u, method: init.method, body, headers })
    if (u === x.OPS_DELIVERY_URL) {
      const items = [{ campaignId: 7, type: "INVITE_USER", claimable: false }]
      if (state.item) items.push(state.item)
      return state.listStatus ? new Response('{"error_code":"APIG.0301","error_msg":"verify ak sk signature fail"}', { status: state.listStatus }) : ok({ items })
    }
    if (u === x.OPS_CLAIM_URL) {
      if (claim) return claim(state)
      state.item = { ...state.item, claimable: false, status: "CLAIMED" }
      return ok({ id: 42, benefitAmount: 1000 })
    }
    if (u === x.OPS_CONFIRM_URL) {
      if (confirm) return confirm(state)
      state.item = { ...state.item, status: "CONFIRMED" }
      return ok(null)
    }
    throw new Error(`unexpected ${u}`)
  }
  return { fetcher, calls }
}

const daily = (extra) => ({ campaignId: 1, type: "USER_LOGIN", title: "每日领取", claimable: true, status: "ENTRY", benefitAmount: 1000, ...extra })

test("checkin claims and confirms the daily benefit the way the IDE does", async () => {
  const cred = await makeCred()
  const { fetcher, calls } = opsFetcher({ item: daily() })
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher })
  const r = await plugin.auth.checkin(async () => makeAuth(cred))
  assert.deepEqual(r, { outcome: "claimed", credit: 1000, message: "+1000 积分" })
  assert.deepEqual(calls.map((c) => [c.method, c.url]), [
    ["GET", x.OPS_DELIVERY_URL],
    ["POST", x.OPS_CLAIM_URL],
    ["POST", x.OPS_CONFIRM_URL],
  ])
  assert.deepEqual(calls[1].body, { campaignId: 1, channel: "IDE" })
  assert.deepEqual(calls[2].body, { campaignId: 1 })
  for (const c of calls) {
    const auth = c.headers.get("authorization")
    assert.match(auth, /^SDK-HMAC-SHA256 Access=AK,/)
    // Routing headers go along unsigned: signing them breaks the signature.
    assert.equal(c.headers.get("agent-type"), "PromptCenter")
    assert.equal(auth.split("SignedHeaders=")[1].split(",")[0].includes("agent-type"), false)
  }
  // Asked again the same day: in already, and nothing is claimed twice.
  const again = await plugin.auth.checkin(async () => makeAuth(cred))
  assert.equal(again.outcome, "done")
  assert.equal(calls.filter((c) => c.url === x.OPS_CLAIM_URL).length, 1)
})

test("a check-in found in already says what the day's campaigns give", async () => {
  const cred = await makeCred()
  // claimed in the CodeArts IDE before magpie asked: nothing to claim, and
  // the card still says what the day gave
  const { fetcher, calls } = opsFetcher({ item: daily({ claimable: false, status: "CONFIRMED", benefitAmount: 100 }) })
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher })
  assert.deepEqual(await plugin.auth.checkin(async () => makeAuth(cred)), { outcome: "done", credit: 100, message: "今天已领取" })
  assert.equal(calls.filter((c) => c.url === x.OPS_CLAIM_URL).length, 0)
  // a list that names no amount says none
  const bare = opsFetcher({ item: daily({ claimable: false, status: "CONFIRMED", benefitAmount: undefined }) })
  assert.deepEqual(await x.dailyCheckin(cred, bare.fetcher), { outcome: "done", message: "今天已领取" })
})

test("checkin claims both daily check-ins, and leaves a contest's one-time sign-up gift alone", async () => {
  const cred = await makeCred()
  const items = [
    { campaignId: 42, type: "USER_LOGIN", title: "Skill创新赛报名礼", claimable: true, status: "ELIGIBLE", benefitAmount: 2000 },
    { campaignId: 40, type: "USER_LOGIN", title: "Skill创新赛每日签到礼", claimable: true, status: "ELIGIBLE", benefitAmount: 1000 },
    { campaignId: 34, type: "USER_LOGIN", title: "每日签到领100积分", claimable: true, status: "ELIGIBLE", benefitAmount: 100 },
    { campaignId: 4, type: "NEW_USER_REGISTER", claimable: false, status: "CONSUMED" },
  ]
  const calls = []
  const fetcher = async (url, init) => {
    const u = String(url)
    const body = init.body ? JSON.parse(new TextDecoder().decode(init.body)) : undefined
    calls.push({ url: u, method: init.method, body })
    const ok = (data) => new Response(JSON.stringify({ code: 0, message: "ok", data }), { status: 200 })
    if (u === x.OPS_DELIVERY_URL) return ok({ items })
    if (u === x.OPS_CLAIM_URL) {
      const item = items.find((it) => it.campaignId === body.campaignId)
      item.claimable = false
      item.status = "CLAIMED"
      return ok({ id: body.campaignId + 1000, benefitAmount: item.benefitAmount })
    }
    if (u === x.OPS_CONFIRM_URL) {
      items.find((it) => it.campaignId === body.campaignId).status = "CONFIRMED"
      return ok(null)
    }
    throw new Error(`unexpected ${u}`)
  }

  const { grants, ...r } = await x.dailyCheckin(cred, fetcher)
  assert.deepEqual(r, { outcome: "claimed", credit: 1100, message: "+1100 积分" })
  assert.deepEqual(grants.map((g) => [g.campaignId, g.credit]), [[40, 1000], [34, 100]])
  assert.deepEqual(calls.filter((c) => c.url === x.OPS_CLAIM_URL).map((c) => c.body.campaignId), [40, 34])
  assert.deepEqual(calls.filter((c) => c.url === x.OPS_CONFIRM_URL).map((c) => c.body.campaignId), [40, 34])
  assert.deepEqual(
    [items[0].claimable, items[0].status],
    [true, "ELIGIBLE"],
    "the one-time sign-up gift is not claimed",
  )

  // Later the same day: both are in, and neither is claimed again.
  assert.deepEqual(await x.dailyCheckin(cred, fetcher), { outcome: "done", credit: 1100, message: "今天已领取" })
  assert.equal(calls.filter((c) => c.url === x.OPS_CLAIM_URL).length, 2)
})

test("a contest check-in the account has not joined is skipped, and the official one still claims", async () => {
  const cred = await makeCred()
  const items = [
    { campaignId: 40, type: "USER_LOGIN", title: "Skill创新赛每日签到礼", claimable: false, status: "ENTRY", benefitAmount: 1000 },
    { campaignId: 34, type: "USER_LOGIN", title: "每日签到领100积分", claimable: true, status: "ELIGIBLE", benefitAmount: 100 },
  ]
  const claims = []
  const ok = (data) => new Response(JSON.stringify({ code: 0, message: "ok", data }), { status: 200 })
  const fetcher = async (url, init) => {
    const u = String(url)
    const body = init.body ? JSON.parse(new TextDecoder().decode(init.body)) : undefined
    if (u === x.OPS_DELIVERY_URL) return ok({ items })
    if (u === x.OPS_CLAIM_URL) {
      claims.push(body.campaignId)
      const item = items.find((it) => it.campaignId === body.campaignId)
      item.claimable = false
      item.status = "CLAIMED"
      return ok({ id: body.campaignId, benefitAmount: item.benefitAmount })
    }
    if (u === x.OPS_CONFIRM_URL) {
      items.find((it) => it.campaignId === body.campaignId).status = "CONFIRMED"
      return ok(null)
    }
    throw new Error(`unexpected ${u}`)
  }
  const { grant, ...r } = await x.dailyCheckin(cred, fetcher)
  assert.deepEqual(r, { outcome: "claimed", credit: 100, message: "+100 积分" })
  assert.equal(grant.campaignId, 34)
  assert.deepEqual(claims, [34], "the contest campaign is not claimed")
})

test("a contest check-in refused for not having signed up is ineligible, not a failed day", async () => {
  const cred = await makeCred()
  const items = [
    { campaignId: 40, type: "USER_LOGIN", title: "Skill创新赛每日签到礼", claimable: true, status: "ELIGIBLE", benefitAmount: 1000 },
    { campaignId: 34, type: "USER_LOGIN", title: "每日签到领100积分", claimable: true, status: "ELIGIBLE", benefitAmount: 100 },
  ]
  const claims = []
  const ok = (data) => new Response(JSON.stringify({ code: 0, message: "ok", data }), { status: 200 })
  const fetcher = async (url, init) => {
    const u = String(url)
    const body = init.body ? JSON.parse(new TextDecoder().decode(init.body)) : undefined
    if (u === x.OPS_DELIVERY_URL) return ok({ items })
    if (u === x.OPS_CLAIM_URL) {
      claims.push(body.campaignId)
      if (body.campaignId === 40) {
        return new Response(JSON.stringify({ code: 40001, message: "该活动类型需要先通过触发接口激活" }), { status: 200 })
      }
      const item = items.find((it) => it.campaignId === body.campaignId)
      item.claimable = false
      item.status = "CLAIMED"
      return ok({ id: body.campaignId, benefitAmount: item.benefitAmount })
    }
    if (u === x.OPS_CONFIRM_URL) {
      items.find((it) => it.campaignId === body.campaignId).status = "CONFIRMED"
      return ok(null)
    }
    throw new Error(`unexpected ${u}`)
  }
  const { grant, ...r } = await x.dailyCheckin(cred, fetcher)
  assert.deepEqual(r, { outcome: "claimed", credit: 100, message: "+100 积分" })
  assert.equal(grant.campaignId, 34)
  assert.deepEqual(claims, [40, 34])
})

test("a claimed check-in is kept, and the usage card says when those credits run out", async () => {
  const cred = await makeCred()
  const ledgerPath = path.join(ledgerDir, "integrated.json")
  const ops = opsFetcher({ item: daily() })
  const fetcher = async (url, init) => {
    if (String(url).endsWith("/snap-manager/v1/statistics/plugin")) {
      return new Response(JSON.stringify({
        metrics: [
          { name: "usageTotalPackageCredit", package_credit_amount: 6500, package_credit_remain: 6500 },
          { name: "usageBonusPackageCredit", package_credit_amount: 1000, package_credit_remain: 1000, package_credit_expiring_amount: 1000 },
        ],
      }), { status: 200 })
    }
    if (String(url) === x.BENEFIT_BALANCE_URL) return new Response("", { status: 404 })
    return ops.fetcher(url, init)
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher, ledgerPath })
  const r = await plugin.auth.checkin(async () => makeAuth(cred))
  assert.equal(r.outcome, "claimed")
  assert.equal("grant" in r, false)
  const kept = JSON.parse(fs.readFileSync(ledgerPath, "utf8"))
  const [grant] = Object.values(kept)[0]
  assert.equal(grant.credit, 1000)
  assert.equal(Date.parse(grant.expiresAt) - Date.parse(grant.at), 30 * 86_400_000)

  const usage = await plugin.auth.usage(async () => makeAuth(cred))
  const bonus = usage.windows.find((w) => w.name === "赠送积分包")
  assert.equal(bonus.runsOutAt, grant.expiresAt)
  assert.equal(bonus.runsOut, 1000)
})

// 煮酒 (Discord, 2026-12-18): two 体验版 accounts, the second's card said only
// "暂时无法获取额度：CodeArts answered an error" while its check-in worked.
// The card now carries what CodeArts said.
test("a failed usage read says CodeArts' status, code and words, or why it wasn't reached", async () => {
  const cred = await makeCred()
  const cases = [
    ["a 403 with the gateway's code", () => new Response(JSON.stringify({ error_code: "APIG.0302", error_msg: "The IAM user is forbidden" }), { status: 403 }),
      "CodeArts answered HTTP 403: APIG.0302 The IAM user is forbidden"],
    ["a 500 with snap-manager's code", () => new Response(JSON.stringify({ code: 10010, message: "用户套餐不存在" }), { status: 500 }),
      "CodeArts answered HTTP 500: 10010 用户套餐不存在"],
    ["a 429 with plain text", () => new Response("Too Many Requests", { status: 429 }),
      "CodeArts answered HTTP 429: Too Many Requests"],
    ["no answer", () => { throw new TypeError("fetch failed: ECONNRESET") },
      "CodeArts couldn't be reached: fetch failed: ECONNRESET"],
  ]
  for (const [what, answer, said] of cases) {
    const fetcher = async (url) => {
      if (String(url).endsWith("/snap-manager/v1/statistics/plugin")) return answer()
      return new Response("", { status: 404 })
    }
    const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher, ledgerPath: path.join(ledgerDir, "usage-failure.json") })
    const usage = await plugin.auth.usage(async () => makeAuth(cred))
    assert.equal(usage.error, said, what)
    assert.deepEqual(usage.windows, [], what)
  }
})

test("grantExpiry takes the vendor's date when the claim gives one", () => {
  const at = Date.parse("2026-10-21T00:00:00Z")
  assert.equal(x.grantExpiry({}, at), at + 30 * 86_400_000)
  assert.equal(x.grantExpiry({ expire_time: "2026-11-15 00:00:00" }, at), Date.parse("2026-11-14T16:00:00Z"))
})

test("checkin skips the confirm when the claim answers no id", async () => {
  const cred = await makeCred()
  const ok = (data) => new Response(JSON.stringify({ code: 0, data }), { status: 200 })
  const { fetcher, calls } = opsFetcher({ item: daily() }, { claim: () => ok({ id: null }) })
  const { grant, ...r } = await x.dailyCheckin(cred, fetcher)
  assert.deepEqual(r, { outcome: "claimed", credit: 1000, message: "+1000 积分" })
  assert.equal(grant.credit, 1000)
  assert.equal(calls.some((c) => c.url === x.OPS_CONFIRM_URL), false)
})

test("checkin confirms the claim it left unconfirmed, and tries again later when the confirm fails", async () => {
  const cred = await makeCred()
  // The first try: the claim goes through, the confirm doesn't; the answer
  // says what to keep for the next check-in.
  const s = { item: daily() }
  const { unconfirmed, ...first } = await x.dailyCheckin(cred, opsFetcher(s, { confirm: () => new Response("", { status: 502 }) }).fetcher)
  assert.deepEqual(first, { outcome: "failed", message: "领取确认失败：HTTP 502" })
  assert.deepEqual(unconfirmed, { campaignId: 1, benefit: { id: 42, benefitAmount: 1000 } })
  assert.equal(s.item.status, "CLAIMED")
  // Later that day, told what it left: it is confirmed now, not taken as done.
  const { fetcher, calls } = opsFetcher(s)
  const { grant, ...again } = await x.dailyCheckin(cred, fetcher, { unconfirmed })
  assert.deepEqual(again, { outcome: "claimed", credit: 1000, message: "+1000 积分" })
  assert.equal(grant.credit, 1000)
  assert.deepEqual(calls.map((c) => [c.method, c.url]), [["GET", x.OPS_DELIVERY_URL], ["POST", x.OPS_CONFIRM_URL]])
  assert.deepEqual(calls[1].body, { campaignId: 1 })
  assert.equal((await x.dailyCheckin(cred, fetcher, { unconfirmed })).outcome, "done")
  // A claimed activity it didn't leave unconfirmed, or another campaign's, is
  // done, and nothing is confirmed: the IDE leaves `id: null` claims so.
  for (const left of [undefined, { campaignId: 9 }]) {
    const notOurs = opsFetcher({ item: daily({ claimable: false, status: "CLAIMED" }) })
    assert.equal((await x.dailyCheckin(cred, notOurs.fetcher, { unconfirmed: left })).outcome, "done")
    assert.deepEqual(notOurs.calls.map((c) => c.url), [x.OPS_DELIVERY_URL])
  }
  // A confirm the vendor turns down while the activity is still only claimed
  // (活动太火爆, a code in a 200, as much as a 503): a failure, tried again later.
  const busy = () => new Response(JSON.stringify({ code: 500, message: "活动太火爆" }), { status: 200 })
  for (const confirm of [busy, () => new Response("", { status: 503 })]) {
    const still = opsFetcher({ item: daily({ claimable: false, status: "CLAIMED" }) }, { confirm })
    const r = await x.dailyCheckin(cred, still.fetcher, { unconfirmed })
    assert.equal(r.outcome, "failed")
    assert.match(r.message, /^领取确认失败：/)
    assert.deepEqual(still.calls.map((c) => c.method), ["GET", "POST", "GET"], "the activity is looked at again")
  }
  // Turned down because it was confirmed meanwhile (the IDE): done.
  const elsewhere = (st) => {
    st.item = { ...st.item, status: "CONFIRMED" }
    return new Response(JSON.stringify({ code: 1002, message: "already confirmed" }), { status: 200 })
  }
  const meanwhile = opsFetcher({ item: daily({ claimable: false, status: "CLAIMED" }) }, { confirm: elsewhere })
  assert.equal((await x.dailyCheckin(cred, meanwhile.fetcher, { unconfirmed })).outcome, "done")
})

test("a failed confirm is still made by the next check-in when the ledger can't be written", async () => {
  const cred = await makeCred()
  // A ledger under a file, not a folder: every write to it fails.
  const blocker = path.join(ledgerDir, "not-a-folder")
  fs.writeFileSync(blocker, "")
  const ledgerPath = path.join(blocker, "ledger.json")
  let confirms = 0
  const ops = opsFetcher({ item: daily() }, {
    confirm: (st) => {
      confirms += 1
      if (confirms === 1) return new Response("", { status: 502 })
      st.item = { ...st.item, status: "CONFIRMED" }
      return new Response(JSON.stringify({ code: 0, data: null }), { status: 200 })
    },
  })
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: ops.fetcher, ledgerPath })
  assert.equal((await plugin.auth.checkin(async () => makeAuth(cred))).outcome, "failed")
  assert.equal(fs.existsSync(ledgerPath), false)
  assert.equal((await plugin.auth.checkin(async () => makeAuth(cred))).outcome, "claimed")
  assert.equal(confirms, 2)
  assert.equal((await plugin.auth.checkin(async () => makeAuth(cred))).outcome, "done")
  assert.equal(confirms, 2)
})

test("a claim answering no id is never confirmed, however many check-ins follow it", async () => {
  const cred = await makeCred()
  const ledgerPath = path.join(ledgerDir, "no-id.json")
  const ops = opsFetcher({ item: daily() }, {
    claim: (st) => {
      st.item = { ...st.item, claimable: false, status: "CLAIMED" } // as the IDE's id-less claim leaves it
      return new Response(JSON.stringify({ code: 0, data: { id: null, benefitAmount: 1000 } }), { status: 200 })
    },
  })
  const outcomes = []
  // A second magpie, a restart, OpenCode: each a plugin of its own.
  for (let i = 0; i < 3; i++) {
    const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: ops.fetcher, ledgerPath })
    outcomes.push((await plugin.auth.checkin(async () => makeAuth(cred))).outcome)
  }
  assert.deepEqual(outcomes, ["claimed", "done", "done"])
  assert.equal(ops.calls.filter((c) => c.url === x.OPS_CONFIRM_URL).length, 0, "no confirm the IDE wouldn't send")
  const [grants] = Object.entries(JSON.parse(fs.readFileSync(ledgerPath, "utf8"))).filter(([k]) => !k.startsWith("_")).map(([, v]) => v)
  assert.equal(grants.length, 1, "one grant, not one per check-in")
})

test("a confirm that failed is made by the next check-in, in another magpie too, and then forgotten", async () => {
  const cred = await makeCred()
  const ledgerPath = path.join(ledgerDir, "unconfirmed.json")
  let confirms = 0
  const ops = opsFetcher({ item: daily() }, {
    confirm: (st) => {
      confirms += 1
      if (confirms === 1) return new Response("", { status: 502 })
      st.item = { ...st.item, status: "CONFIRMED" }
      return new Response(JSON.stringify({ code: 0, data: null }), { status: 200 })
    },
  })
  const checkin = async () => {
    const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: ops.fetcher, ledgerPath })
    return plugin.auth.checkin(async () => makeAuth(cred))
  }
  assert.equal((await checkin()).outcome, "failed")
  const kept = JSON.parse(fs.readFileSync(ledgerPath, "utf8"))._unconfirmed
  assert.deepEqual(Object.values(kept).map((v) => [v.claims?.[0]?.campaignId, v.day]), [[1, x.beijingDay()]])
  assert.deepEqual(await checkin(), { outcome: "claimed", credit: 1000, message: "+1000 积分" })
  assert.equal(confirms, 2)
  assert.deepEqual(JSON.parse(fs.readFileSync(ledgerPath, "utf8"))._unconfirmed, {}, "confirmed, so forgotten")
  assert.equal((await checkin()).outcome, "done")
  assert.equal(confirms, 2)
})

test("checkin tells done, inactive and ineligible apart", async () => {
  const cred = await makeCred()
  for (const status of ["CONFIRMED", "CONSUMED"]) {
    const { fetcher, calls } = opsFetcher({ item: daily({ claimable: false, status }) })
    assert.equal((await x.dailyCheckin(cred, fetcher)).outcome, "done")
    assert.equal(calls.length, 1)
  }
  assert.equal((await x.dailyCheckin(cred, opsFetcher({}).fetcher)).outcome, "inactive")
  const ineligible = await x.dailyCheckin(cred, opsFetcher({ item: daily({ claimable: false, status: null }) }).fetcher)
  assert.equal(ineligible.outcome, "ineligible")
})

test("checkin looks again after a refused claim, and reports a real failure", async () => {
  const cred = await makeCred()
  const refused = (s) => {
    s.item = { ...s.item, claimable: false, status: "CLAIMED" } // claimed elsewhere meanwhile
    return new Response(JSON.stringify({ code: 1001, message: "already claimed" }), { status: 200 })
  }
  assert.equal((await x.dailyCheckin(cred, opsFetcher({ item: daily() }, { claim: refused }).fetcher)).outcome, "done")

  const boom = () => new Response(JSON.stringify({ code: 500, message: "活动太火爆" }), { status: 200 })
  const failed = await x.dailyCheckin(cred, opsFetcher({ item: daily() }, { claim: boom }).fetcher)
  assert.deepEqual(failed, { outcome: "failed", message: "领取失败：活动太火爆" })

  const listFailed = await x.dailyCheckin(cred, opsFetcher({ item: daily(), listStatus: 401 }).fetcher)
  assert.equal(listFailed.outcome, "failed")
  assert.match(listFailed.message, /HTTP 401: APIG\.0301/)
})

test("checkin without a sign-in fails without calling the vendor", async () => {
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: async () => { throw new Error("no network") } })
  assert.deepEqual(await plugin.auth.checkin(async () => ({ type: "api", key: "k" })), { outcome: "failed", message: "not signed in" })
})

// ---- OAuth callback server -------------------------------------------------

test("startOAuthFlow serves a callback server and a valid login URL", async () => {
  const flow = await x.startOAuthFlow(async () => new Response("", { status: 200 }))
  const url = new URL(flow.loginUrl)
  assert.equal(url.origin + url.pathname, "https://codearts.huaweicloud.com/portal/authorize")
  const port = Number(url.searchParams.get("port"))
  assert.ok(port >= 10000, "callback port must be >= 10000")

  // A callback without a code fails the flow at once (the browser is sent to
  // the portal's failure page, not followed there).
  const res = await fetch(`http://127.0.0.1:${port}/oauth/callback`, { redirect: "manual" })
  assert.equal(res.status, 307)
  await assert.rejects(flow.result, /without an authorization code/)

  await flow.close()
})

test("the callback port is one >= 10000, another while the one picked is taken", async () => {
  const { EventEmitter } = await import("node:events")
  // A stand-in server: the system gives a port below 10000, and the first
  // random picks are someone else's.
  const fakeServer = (taken, code = "EADDRINUSE") => {
    const tried = []
    const server = Object.assign(new EventEmitter(), {
      listen(port, host, cb) {
        tried.push(port)
        this.port = port === 0 ? 8080 : port
        if (port !== 0 && tried.length - 1 <= taken) {
          queueMicrotask(() => this.emit("error", Object.assign(new Error("listen failed"), { code })))
          return
        }
        queueMicrotask(cb)
      },
      address() { return { port: this.port } },
      close(cb) { queueMicrotask(cb) },
    })
    return { server, tried }
  }
  const busy = fakeServer(3)
  const port = await x.listenOnCallbackPort(busy.server)
  assert.equal(busy.tried[0], 0)
  assert.equal(busy.tried.length, 5)
  assert.ok(port >= 10000)
  assert.equal(port, busy.tried.at(-1))
  // Anything but a taken port is no reason to try another.
  const denied = fakeServer(1, "EACCES")
  await assert.rejects(x.listenOnCallbackPort(denied.server), { code: "EACCES" })
  assert.equal(denied.tried.length, 2)
})

/** Run a callback server for one test, its STS answered by `sts`. */
async function withCallbackServer(sts, run) {
  const pkce = await x.generatePkcePair()
  const keyPair = await x.generateDpopKeyPair()
  const exchanges = []
  const fetcher = async (url, init) => {
    exchanges.push(new URLSearchParams(init.body))
    return sts()
  }
  const { port, server, result } = await x.startOAuthCallbackServer(pkce, keyPair, fetcher)
  result.catch(() => {})
  const call = (query = "", init = {}) =>
    fetch(`http://127.0.0.1:${port}${x.REDIRECT_PATH}${query}`, { redirect: "manual", ...init })
  try {
    await run({ port, call, result, exchanges, pkce })
  } finally {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(() => resolve()))
  }
}

/**
 * A GET with its path sent as written, over a bare socket: fetch, and bun's
 * http.request, normalise `/oauth/./callback` before it leaves. Gives the
 * status and the Location.
 */
const rawGet = (port, rawPath) => new Promise((resolve, reject) => {
  const socket = net.connect(port, "127.0.0.1", () => {
    socket.write(`GET ${rawPath} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`)
  })
  let answer = ""
  socket.on("data", (d) => { answer += d })
  socket.on("end", () => resolve({
    status: Number(/^HTTP\/1\.1 (\d{3})/.exec(answer)?.[1]),
    location: /^location: *(.*?)\r?$/im.exec(answer.split("\r\n\r\n")[0])?.[1] ?? null,
  }))
  socket.on("error", reject)
})

test("the callback server takes only a GET to the exact path with a code, and never a redirect it is handed", async () => {
  await withCallbackServer(() => new Response(stsBody("AK", "R"), { status: 200 }), async ({ port, call, result, exchanges }) => {
    const post = await call("?code=C", { method: "POST" })
    assert.equal(post.status, 405)
    assert.equal(post.headers.get("allow"), "GET")
    // Only the path exactly as sent: none of these is it.
    const near = ["/other", "/oauth/./callback", "/oauth/%2e/callback", "/oauth/callback/", "/OAUTH/callback", "//oauth/callback"]
    for (const path of near.map((p) => `${p}?code=C`)) {
      assert.equal((await rawGet(port, path)).status, 404, path)
    }
    assert.equal(exchanges.length, 0)
    // The old login's parameters are no way in: no code is a sign-in that
    // failed, at once, and the browser goes to the portal's page, not theirs.
    // (Sent the raw way too, so the 404s above aren't the socket's doing.)
    const legacyRaw = await rawGet(port, `${x.REDIRECT_PATH}?secret=S&redirect=https%3A%2F%2Fevil.example%2F`)
    assert.deepEqual(legacyRaw, { status: 307, location: x.buildPortalLoginResultUrl(false) })
    await assert.rejects(result, /without an authorization code/)
    // Nothing after that is taken, nor exchanged.
    const legacy = await call(`?secret=${encodeURIComponent('{"access":"AK"}')}&redirect=${encodeURIComponent("https://evil.example/")}`)
    assert.equal(legacy.status, 409)
    assert.equal(legacy.headers.get("location"), null)
    assert.equal((await call("?code=C")).status, 409)
    assert.equal(exchanges.length, 0)
  })
})

test("a callback the portal sends back with an error ends the sign-in at once, in its words", async () => {
  await withCallbackServer(() => new Response(stsBody("AK", "R"), { status: 200 }), async ({ call, result }) => {
    const started = Date.now()
    const res = await call("?error=access_denied&error_description=user%20cancelled%20the%20sign-in")
    assert.equal(res.status, 307)
    assert.equal(res.headers.get("location"), x.buildPortalLoginResultUrl(false))
    await assert.rejects(result, /CodeArts sign-in failed: user cancelled the sign-in/)
    assert.ok(Date.now() - started < 5_000, "not left to the 180 s timeout")
  })
})

test("the callback server exchanges the code once, then sends the browser to the portal's result page", async () => {
  await withCallbackServer(() => new Response(stsBody("AK", "R"), { status: 200 }), async ({ port, call, result, exchanges, pkce }) => {
    const res = await call(`?code=C1&redirect=${encodeURIComponent("https://evil.example/")}`)
    assert.equal(res.status, 307)
    assert.equal(res.headers.get("location"), x.buildPortalLoginResultUrl(true))
    const signedIn = await result
    const cred = JSON.parse(signedIn.access)
    assert.equal(cred.access_key_id, "AK")
    assert.equal(cred.code_verifier, pkce.codeVerifier)
    assert.equal(exchanges.length, 1)
    assert.equal(exchanges[0].get("code"), "C1")
    assert.equal(exchanges[0].get("redirect_uri"), `http://127.0.0.1:${port}${x.REDIRECT_PATH}`)
    // A second callback for the same sign-in is refused, and not exchanged.
    const again = await call("?code=C2")
    assert.equal(again.status, 409)
    assert.equal(exchanges.length, 1)
  })
})

test("a code STS turns down sends the browser to the portal's failure page", async () => {
  await withCallbackServer(() => new Response('{"error":"invalid_grant"}', { status: 400 }), async ({ call, result }) => {
    const res = await call("?code=BAD")
    assert.equal(res.status, 307)
    assert.equal(res.headers.get("location"), x.buildPortalLoginResultUrl(false))
    await assert.rejects(result, /token request failed: 400/)
  })
})

test("auth.refresh keeps a named account's identity and gives an unnamed one the URN (review #483)", async () => {
  const urn = "iam::d:user:hw123"
  const profiled = credWithProfile({ principal_urn: urn, principal_id: "pid-1" })
  const cred = { ...(await makeCred()), refresh_token: profiled.refresh_token }
  const fetcher = async (url) =>
    String(url).includes("iam.cn-north-4")
      ? new Response(JSON.stringify({ user: { phone: "0086-13800138000" } }), { status: 200 })
      : new Response(JSON.stringify({
      credentials: { access_key_id: "AK2", secret_access_key: "SK2", security_token: "ST2", expiration: "2031-01-01T00:00:00Z" },
      refresh_token: profiled.refresh_token,
    }), { status: 200 })
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher })

  // an account that has an accountId: a renewal does not rename it
  const named = await plugin.auth.refresh({ ...makeAuth(cred), accountId: urn })
  assert.equal(named.accountId, undefined)
  // the phone is read on the renewal and kept on the credential
  assert.equal(JSON.parse(named.access).user_phone, "138****8000")

  // an account without one: the renewal gives it the URN (else a re-sign-in
  // would add a second row)
  const unnamed = await plugin.auth.refresh(makeAuth(cred))
  assert.match(String(unnamed.accountId ?? ""), /^iam::/)
  assert.equal(JSON.parse(unnamed.access).user_phone, "138****8000")
})

test("a sign-in names the account by its URN while the card shows the phone (review #483)", async () => {
  const b64u = (o) => Buffer.from(JSON.stringify(o)).toString("base64url")
  const urn = "iam::d1:user:hw123"
  const rt = `h.${b64u({ user_profile: JSON.stringify({ principal_urn: urn, principal_id: "pid-1", account_name: "hw123" }) })}.s`
  const fetcher = async (url) =>
    String(url).includes("iam.cn-north-4")
      ? new Response(JSON.stringify({ user: { phone: "0086-13800138000" } }), { status: 200 })
      : new Response(stsBody("AK", rt), { status: 200 })
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher })
  const a = await plugin.auth.methods[0].authorize()
  const done = a.callback()
  const port = new URL(a.url).searchParams.get("port")
  await fetch(`http://127.0.0.1:${port}${x.REDIRECT_PATH}?code=C1`, { redirect: "manual" })
  const out = await done
  // accountId is the identity (the URN); the phone is on the credential
  assert.equal(out.accountId, urn)
  assert.equal(JSON.parse(out.access).user_phone, "138****8000")
})

// ═══════════════════════════════════════════════════════════════════════════
// OfficeAce — the package's second provider, signed in on its own card. These
// tests are about the two records one account can have: the one `officeace-auth`
// already wrote, the one this package's own sign-in writes, and the renewal
// that must not spend a refresh token twice.
// ═══════════════════════════════════════════════════════════════════════════

const oaB64u = (o) => Buffer.from(JSON.stringify(o)).toString("base64url")

/** The refresh token of one Huawei Cloud account: a JWT whose `user_profile` names it. */
const oaRefreshToken = (claims = {}) =>
  `h.${oaB64u({ user_profile: JSON.stringify({ principal_urn: "iam::d1:user:hw1", principal_id: "pid-oa", account_id: "01a1642ad2ae7f93bf6387ad2fc5f09e", ...claims }) })}.s`

/**
 * A record exactly as the `officeace-auth` package stored it — the shape magpie
 * keeps in `plugin-auth.json` under key `officeace`. Values are fake; the field
 * names are the ones that package wrote.
 */
async function officeAceAuthRecord(overrides = {}, identity = "iam::d1:user:hw1") {
  const keyPair = await x.generateDpopKeyPair()
  // The identity is the one the refresh token's claim names: one per test, so a
  // rates or MaaS read one test made is never taken for another's.
  const refresh = oaRefreshToken({ principal_urn: identity })
  const credential = {
    modelAppKey: "app-key",
    modelAppSecret: "app-secret",
    maasBaseUrl: "",
    access: "HSTAOZ3JN3WWYF3L",
    secret: "9hefA4eK2KTT",
    securityToken: "ST-LEGACY",
    projectId: "",
    expiresAt: "2031-01-01T00:00:00Z",
    refreshToken: refresh,
    codeVerifier: "verifier",
    dpopPrivateJwk: keyPair.privateKeyJwk,
    accountId: "01a1642ad2ae7f93bf6387ad2fc5f09e",
    user_phone: "189****8051",
    ...overrides,
  }
  return {
    credential,
    record: {
      type: "oauth",
      access: JSON.stringify(credential),
      refresh,
      expires: Date.parse("2031-01-01T00:00:00Z"),
      accountId: "189****8051",
      uid: identity,
    },
  }
}

/** What the subscription endpoint answers: a plan, a trial, an expired plan, a bonus. */
const officeAceSubscriptionBody = () => ({
  domain_id: "01a1642ad2ae7f93bf6387ad2fc5f09e",
  subscribe_status: "SUBSCRIBED",
  skus: [
    {
      sku_code: "officeace_personal_trial.trial",
      sku_name: "个人体验版",
      quotas: [{ sku_attr_code: "officeace_points", sku_value: 500, current_value: 0, expired_time: "" }],
    },
    {
      sku_code: "officeace_personal_monthly",
      sku_name: "个人版",
      quotas: [{ sku_attr_code: "officeace_points", sku_value: 4000, current_value: 1780, expired_time: "2031-01-01T00:00:00Z" }],
    },
    {
      sku_code: "officeace_personal_old",
      sku_name: "旧套餐",
      quotas: [{ sku_attr_code: "officeace_points", sku_value: 100, current_value: 100, expired_time: "2020-01-01T00:00:00Z" }],
    },
  ],
  bonus_skus: [{ activity_name: "新用户专属福利", points: 4000, current_value: 1780, expired_time: "2031-01-01T00:00:00Z" }],
})

/** A fetcher that records every call and lets the test answer any URL. */
function oaFetcher(answer) {
  const seen = []
  const fetcher = async (url, init = {}) => {
    seen.push({ url: String(url), headers: new Headers(init.headers ?? {}), body: init.body })
    const made = answer ? answer(String(url), init) : undefined
    return made ?? new Response("{}", { status: 200 })
  }
  return { fetcher, seen }
}

const oaClient = (calls = []) => ({
  app: { log: async () => {} },
  auth: {
    set: async (opts) => {
      calls.push(opts)
      return { data: true }
    },
  },
})

/** The catalog the registry answers: 26 entries, most of them un-callable. */
const oaCatalogBody = () => ({
  data: [
    { id: "glm-5.3", name: "GLM-5.3" },
    { id: "kimi-k3", name: "Kimi-K3" },
    { id: "deepseek-v4.1-flash-0930", name: "DeepSeek-V4.1-Flash" },
    { id: "deepseek-v4.1-flash-1017", name: "DeepSeek-V4.1-Flash-1017" },
    { id: "deepseek-v4.1-flash-bnt", name: "DeepSeek-V4.1-Flash-BNT" },
    { id: "deepseek-v4-pro", name: "DeepSeek-V4-Pro" },
  ],
})

/** The billable list: names with the trailing newline the vendor writes. */
const oaRatesBody = () => ({
  models: [
    { model_name: "glm-5.3\n", cost_coefficient: 0.18 },
    { model_name: "kimi-k3", cost_coefficient: 1 },
    { model_name: "deepseek-v4.1-flash-0930", cost_coefficient: 1.5 },
    { model_name: "deepseek-v4.1-flash-1017", cost_coefficient: 0.1 },
    { model_name: "glm-5", cost_coefficient: 0.5 },
  ],
})

/** The account's MaaS credentials, as the CLAW permission check answers them. */
const oaMaasAnswer = (key = "app-key", secret = "app-secret") =>
  new Response(
    JSON.stringify({
      subscription: {
        model_info: { model_auth_info: { model_app_key: key, model_app_secret: secret }, model_api_url_base: "" },
      },
    }),
    { status: 200 },
  )

// ---- the migration path: an officeace-auth record keeps working ------------

test("an account signed in through officeace-auth is read as it is, no second sign-in", async () => {
  const { record } = await officeAceAuthRecord()
  // The record is read back as a credential this card can use.
  const cred = oa.officeAceCredentialOf(record)
  assert.equal(cred.access_key_id, "HSTAOZ3JN3WWYF3L")
  assert.equal(cred.secret_access_key, "9hefA4eK2KTT")
  assert.equal(cred.security_token, "ST-LEGACY")
  assert.equal(cred.model_app_key, "app-key")
  assert.equal(cred.model_app_secret, "app-secret")
  assert.equal(cred.user_phone, "189****8051")
  // ... and it is the old OfficeAce flow's refresh token, renewed that way.
  assert.equal(cred.oauth_client, "pdp5_for_agentarts")
  assert.equal(oa.isCodeArtsClient(cred), false)

  // Every hook works off it. The subscription read is V11-signed with it.
  const { fetcher, seen } = oaFetcher((url) =>
    url.includes("/v1/subscription") ? new Response(JSON.stringify(officeAceSubscriptionBody()), { status: 200 }) : undefined,
  )
  const plugin = await OfficeAceAuthPlugin({ client: oaClient() }, { fetch: fetcher })
  const usage = await plugin.auth.usage(async () => record)
  assert.equal(usage.plan, "个人体验版")
  assert.equal(usage.user, "189****8051")
  assert.equal(usage.windows.length, 5)
  assert.match(
    seen[0].headers.get("authorization"),
    /^V11-HMAC-SHA256 Credential=HSTAOZ3JN3WWYF3L\/\d{8}\/cn-southwest-2\/apic, SignedHeaders=/,
  )
})

test("the record officeace-auth wrote is named by the vendor's stable id, never by the phone", async () => {
  const { credential, record } = await officeAceAuthRecord()
  const identity = oa.officeAceIdentityOf(oa.officeAceCredentialOf(record))
  // accountId is what a user's own name, proxy and gateway key hang off (#483,
  // magpie#4416): the vendor's domain id, never the masked phone. The phone is
  // a display name and shows up only in usage().user.
  assert.deepEqual(identity, { accountId: "01a1642ad2ae7f93bf6387ad2fc5f09e", uid: "01a1642ad2ae7f93bf6387ad2fc5f09e" })
  // Writing it back gives the same shape, so the two packages can share a record.
  const again = oa.officeAceCredentialOf({ access: JSON.stringify(oa.officeAceCredentialRecord(oa.officeAceCredentialOf(record))) })
  assert.equal(again.access_key_id, credential.access)
  assert.equal(again.model_app_key, credential.modelAppKey)
  assert.equal(again.security_token, credential.securityToken)
  assert.equal(oa.isCodeArtsClient(again), false)
})

// ---- the signer that was measured against the live gateway ----------------

test("the subscription signer is the V11 signature measured against the live gateway", () => {
  const cred = { access_key_id: "HSTAOZ3JN3WWYF3L", secret_access_key: "9hefA4eK2KTT", security_token: "hQpjbi1ub3J0aC00AQAA" }
  const url = "https://officeace.cn-southwest-2.huaweicloud-agentarts.com/v1/subscription"
  // The vector was produced by the signer OfficeAce's own package uses, with the
  // clock frozen; that signature answered HTTP 200 on 2026-10-30.
  const headers = oa.signOfficeAceV11(url, cred, "GET", undefined, "20261030T081500Z")
  assert.equal(
    headers.Authorization,
    "V11-HMAC-SHA256 Credential=HSTAOZ3JN3WWYF3L/20261030/cn-southwest-2/apic, "
      + "SignedHeaders=host;x-sdk-date;x-security-token;x-subscription-type, "
      + "Signature=b57c95252df55e636edc8c31841b5f8dd064d66d40280ed19ffa4eecccb9adaf",
  )
  assert.equal(headers["X-Sdk-Date"], "20261030T081500Z")
  assert.equal(headers["X-Security-Token"], "hQpjbi1ub3J0aC00AQAA")
  assert.equal(headers["x-subscription-type"], "v2")
  // A claim carries a body: content-type takes part in the signature.
  const post = oa.signOfficeAceV11(`${url}/bonus/claim`, cred, "POST", undefined, "20261030T081500Z")
  assert.match(post.Authorization, /SignedHeaders=content-type;host;x-sdk-date;x-security-token;x-subscription-type,/)
})

// ---- usage: the three kinds of bucket, each with its own semantics --------

test("usage reads plan, trial and bonus buckets apart, and folds an expired one away", async () => {
  const { record } = await officeAceAuthRecord()
  const { fetcher } = oaFetcher((url) =>
    url.includes("/v1/subscription") ? new Response(JSON.stringify(officeAceSubscriptionBody()), { status: 200 }) : undefined,
  )
  const plugin = await OfficeAceAuthPlugin({ client: oaClient() }, { fetch: fetcher })
  const { windows } = await plugin.auth.usage(async () => record)

  const total = windows.find((w) => w.name === "总积分")
  assert.equal(total.display, "4940 / 8500")
  assert.equal(total.amount, 3560)
  assert.equal(total.limit, 8500)
  assert.equal(total.runsOutAt, "2031-01-01T00:00:00.000Z")
  assert.equal(total.runsOut, 4440)
  assert.equal("aside" in total, false)

  const trial = windows.find((w) => w.name === "个人体验版")
  assert.equal(trial.display, "500 / 500")
  assert.equal(trial.amount, 0)
  assert.equal(trial.limit, 500)
  assert.equal(trial.aside, true)
  // a `.trial` sku carries no expiry: the window must not invent one
  assert.equal("resetsAt" in trial, false)

  const plan = windows.find((w) => w.name === "个人版")
  assert.equal(plan.display, "2220 / 4000")
  assert.equal(plan.amount, 1780)
  assert.equal(plan.limit, 4000)
  assert.equal(plan.used, 45)
  assert.equal(plan.resetsAt, "2031-01-01T00:00:00.000Z")
  assert.equal(plan.aside, true)

  const old = windows.find((w) => w.name === "旧套餐")
  assert.equal(old.aside, true)
  // an aside window takes no part in routing: amount/limit would read as 100% left
  assert.equal(old.amount, undefined)
  assert.equal(old.limit, undefined)
  assert.equal(old.display, "0 / 100")

  const bonus = windows.find((w) => w.name === "新用户专属福利")
  assert.equal(bonus.display, "2220 / 4000")
  assert.equal(bonus.used, 45)
  assert.equal(bonus.aside, true)
})

test("a spent OfficeAce daily bonus does not pause credits left in other buckets", async () => {
  const { record } = await officeAceAuthRecord()
  const body = {
    skus: [{
      sku_code: "officeace_personal_trial.trial",
      sku_name: "个人体验版",
      quotas: [{ sku_attr_code: "officeace_points", sku_value: 500, current_value: 0, expired_time: "" }],
    }],
    bonus_skus: [
      { activity_name: "新用户专属福利", points: 4000, current_value: 294.78, expired_time: "2031-02-05T23:25:23.515Z" },
      { activity_name: "每日签到有礼", points: 100, current_value: 100, expired_time: "2030-11-11T15:59:59Z" },
    ],
  }
  const { fetcher } = oaFetcher((url) =>
    url.includes("/v1/subscription") ? new Response(JSON.stringify(body), { status: 200 }) : undefined,
  )
  const plugin = await OfficeAceAuthPlugin({ client: oaClient() }, { fetch: fetcher })
  const { windows } = await plugin.auth.usage(async () => record)

  const total = windows.find((w) => w.name === "总积分")
  assert.equal(total.display, "4205.22 / 4600")
  assert.equal(total.amount, 394.78)
  assert.equal(total.limit, 4600)
  assert.equal(total.runsOutAt, "2031-02-05T23:25:23.515Z")
  assert.equal(total.runsOut, 3705.22)
  assert.equal("aside" in total, false)

  const daily = windows.find((w) => w.name === "每日签到有礼")
  assert.equal(daily.display, "0 / 100")
  assert.equal(daily.amount, 100)
  assert.equal(daily.limit, 100)
  assert.equal(daily.aside, true)
  assert.equal(windows.filter((w) => !w.aside).length, 1)
})

// ---- a spent account is a quota failure, not a dead sign-in (#1329) -------

/** A credential for chats: a Basic pair, an STS triple, the official MaaS base. */
const oaChatCredential = () => ({
  access_key_id: "AK-CHAT",
  secret_access_key: "SK-CHAT",
  security_token: "ST-CHAT",
  model_app_key: "app-key",
  model_app_secret: "app-secret",
  maas_base_url: "",
})

/** A subscription body with `used` of `total` spent in one unexpired plan. */
const oaSpentSubscriptionBody = (used, total) => ({
  skus: [{
    sku_code: "officeace_personal_monthly",
    sku_name: "个人版",
    quotas: [{ sku_attr_code: "officeace_points", sku_value: total, current_value: used, expired_time: "2031-01-01T00:00:00Z" }],
  }],
})

/**
 * One chat request whose upstream answers 401 APIG.1009, with a renewal that
 * keeps the pair and a subscription endpoint the test answers as it likes.
 */
async function oaRejectedChat(subscription) {
  const seen = []
  const fetcher = async (url) => {
    seen.push(String(url))
    if (String(url).includes("/v2/chat/completions")) {
      return Response.json(
        { error_msg: "AppKey or AppSecret is invalid", error_code: "APIG.1009" },
        { status: 401 },
      )
    }
    if (String(url).includes("/v1/subscription")) return subscription()
    throw new Error(`unexpected request: ${url}`)
  }
  const credential = oaChatCredential()
  const res = await oa.officeAceChatFetch({
    input: "https://api.modelarts-maas.com/v2/chat/completions",
    init: { body: JSON.stringify({ model: "glm-5.3", messages: [] }) },
    credential,
    renew: async () => ({ ...credential }),
    fetcher,
  })
  return { res, seen }
}

test("a 401 APIG.1009 with a zero balance becomes a 429 quota_exhausted", async () => {
  const { res, seen } = await oaRejectedChat(() =>
    Response.json(oaSpentSubscriptionBody(550, 550), { status: 200 }),
  )
  assert.equal(res.status, 429)
  const body = await res.json()
  assert.equal(body.error.type, "quota_exhausted")
  assert.match(body.error.message, /0 \/ 550/)
  assert.match(body.error.message, /积分已用尽/)
  // One usage read, and only on this path; the pair did not change on renewal,
  // so the chat itself was sent once.
  assert.equal(seen.filter((u) => u.includes("/v1/subscription")).length, 1)
  assert.equal(seen.filter((u) => u.includes("/v2/chat/completions")).length, 1)
})

test("a 401 APIG.1009 with credit left stays the 401 it was", async () => {
  const { res, seen } = await oaRejectedChat(() =>
    Response.json(oaSpentSubscriptionBody(0, 550), { status: 200 }),
  )
  assert.equal(res.status, 401)
  const body = await res.json()
  assert.equal(body.error.type, "provider_error")
  assert.equal(body.error.credential_rejected, true)
  assert.equal(seen.filter((u) => u.includes("/v1/subscription")).length, 1)
})

test("a 401 APIG.1009 whose usage cannot be read stays the 401 it was", async () => {
  const { res, seen } = await oaRejectedChat(() => new Response("boom", { status: 500 }))
  assert.equal(res.status, 401)
  const body = await res.json()
  assert.equal(body.error.type, "provider_error")
  assert.equal(body.error.credential_rejected, true)
  assert.equal(seen.filter((u) => u.includes("/v1/subscription")).length, 1)
})

test("the aggregate expires with the soonest funded OfficeAce bonus", async () => {
  const { record } = await officeAceAuthRecord()
  const body = {
    skus: [],
    bonus_skus: [
      { activity_name: "Bonus A", points: 4000, current_value: 100, expired_time: "2031-02-05T23:25:23.515Z" },
      { activity_name: "Bonus B", points: 60, current_value: 10, expired_time: "2030-11-11T15:59:59Z" },
      { activity_name: "Bonus C", points: 40, current_value: 0, expired_time: "2030-11-11T15:59:59Z" },
    ],
  }
  const { fetcher } = oaFetcher((url) =>
    url.includes("/v1/subscription") ? new Response(JSON.stringify(body), { status: 200 }) : undefined,
  )
  const plugin = await OfficeAceAuthPlugin({ client: oaClient() }, { fetch: fetcher })
  const { windows } = await plugin.auth.usage(async () => record)

  const total = windows.find((w) => w.name === "总积分")
  assert.equal(total.display, "3990 / 4100")
  assert.equal(total.amount, 110)
  assert.equal(total.runsOutAt, "2030-11-11T15:59:59.000Z")
  assert.equal(total.runsOut, 90)
})

test("OfficeAce aggregate excludes an expired bonus", async () => {
  const { record } = await officeAceAuthRecord()
  const body = {
    skus: [],
    bonus_skus: [
      { activity_name: "Active", points: 100, current_value: 10, expired_time: "2031-01-01T00:00:00Z" },
      { activity_name: "Expired", points: 1000, current_value: 0, expired_time: "2020-01-01T00:00:00Z" },
    ],
  }
  const { fetcher } = oaFetcher((url) =>
    url.includes("/v1/subscription") ? new Response(JSON.stringify(body), { status: 200 }) : undefined,
  )
  const plugin = await OfficeAceAuthPlugin({ client: oaClient() }, { fetch: fetcher })
  const { windows } = await plugin.auth.usage(async () => record)

  const total = windows.find((w) => w.name === "总积分")
  assert.equal(total.display, "90 / 100")
  assert.equal(total.amount, 10)
  assert.equal(total.limit, 100)
  const expired = windows.find((w) => w.name === "Expired")
  assert.equal(expired.aside, true)
  assert.equal(expired.amount, undefined)
  assert.equal(expired.limit, undefined)
})

test("OfficeAce aggregate rounds a floating-point sum to two decimals", async () => {
  const { record } = await officeAceAuthRecord()
  const body = {
    skus: [],
    bonus_skus: [
      { activity_name: "A", points: 400, current_value: 294.67, expired_time: "" },
      { activity_name: "B", points: 200, current_value: 100.11, expired_time: "" },
    ],
  }
  assert.notEqual(body.bonus_skus[0].current_value + body.bonus_skus[1].current_value, 394.78)
  const { fetcher } = oaFetcher((url) =>
    url.includes("/v1/subscription") ? new Response(JSON.stringify(body), { status: 200 }) : undefined,
  )
  const plugin = await OfficeAceAuthPlugin({ client: oaClient() }, { fetch: fetcher })
  const { windows } = await plugin.auth.usage(async () => record)

  const total = windows.find((w) => w.name === "总积分")
  assert.equal(total.display, "205.22 / 600")
  assert.equal(total.amount, 394.78)
  const detail = windows.find((w) => w.name === "A")
  assert.equal("resetsAt" in detail, false)
})

test("OfficeAce caps overspent buckets and their aggregate at the available credit", async () => {
  const { record } = await officeAceAuthRecord()
  const body = {
    skus: [{
      sku_code: "officeace_personal_monthly",
      sku_name: "Plan",
      quotas: [{ sku_attr_code: "officeace_points", sku_value: 10, current_value: 11, expired_time: "" }],
    }],
    bonus_skus: [{ activity_name: "Bonus", points: 20, current_value: 21, expired_time: "" }],
  }
  const { fetcher } = oaFetcher((url) =>
    url.includes("/v1/subscription") ? new Response(JSON.stringify(body), { status: 200 }) : undefined,
  )
  const plugin = await OfficeAceAuthPlugin({ client: oaClient() }, { fetch: fetcher })
  const { windows } = await plugin.auth.usage(async () => record)

  const total = windows.find((w) => w.name === "总积分")
  assert.equal(total.display, "0 / 30")
  assert.equal(total.amount, 30)
  assert.equal(total.limit, 30)
  assert.equal(total.used, 100)
  assert.equal(windows.find((w) => w.name === "Plan").amount, 10)
  assert.equal(windows.find((w) => w.name === "Bonus").amount, 20)
})

test("an OfficeAce account with only expired buckets keeps a used-up routing total", async () => {
  const { record } = await officeAceAuthRecord()
  const body = {
    skus: [],
    bonus_skus: [{ activity_name: "Expired", points: 100, current_value: 0, expired_time: "2020-01-01T00:00:00Z" }],
  }
  const { fetcher } = oaFetcher((url) =>
    url.includes("/v1/subscription") ? new Response(JSON.stringify(body), { status: 200 }) : undefined,
  )
  const plugin = await OfficeAceAuthPlugin({ client: oaClient() }, { fetch: fetcher })
  const { windows } = await plugin.auth.usage(async () => record)

  const total = windows.find((w) => w.name === "总积分")
  assert.equal(total.display, "0 / 100")
  assert.equal(total.amount, 100)
  assert.equal(total.limit, 100)
  assert.equal(total.used, 100)
  assert.equal("aside" in total, false)
  assert.equal(windows.filter((w) => !w.aside).length, 1)
})

test("a sub-half-cent OfficeAce total stays finite and routable", async () => {
  const { record } = await officeAceAuthRecord()
  const body = {
    skus: [],
    bonus_skus: [{ activity_name: "Tiny", points: 0.004, current_value: 0.002, expired_time: "" }],
  }
  const { fetcher } = oaFetcher((url) =>
    url.includes("/v1/subscription") ? new Response(JSON.stringify(body), { status: 200 }) : undefined,
  )
  const plugin = await OfficeAceAuthPlugin({ client: oaClient() }, { fetch: fetcher })
  const { windows } = await plugin.auth.usage(async () => record)

  const total = windows.find((w) => w.name === "总积分")
  assert.equal(total.display, "0.002 / 0.004")
  assert.equal(total.amount, 0.002)
  assert.equal(total.limit, 0.004)
  assert.equal(total.used, 50)
  assert.equal(Number.isFinite(total.used), true)
})

test("OfficeAce window names stay the same from one reading to the next", async () => {
  // magpie keys windows by name: the all-accounts strip adds up one 总积分 a
  // name across accounts, so the amount left must not be in it.
  const { record } = await officeAceAuthRecord()
  const reading = (spent) => ({
    skus: [{
      sku_code: "officeace_personal_monthly",
      sku_name: "个人版",
      quotas: [{ sku_attr_code: "officeace_points", sku_value: 4000, current_value: spent, expired_time: "2031-01-01T00:00:00Z" }],
    }],
    bonus_skus: [
      { activity_name: "新用户专属福利", points: 4000, current_value: spent, expired_time: "2031-02-05T23:25:23.515Z" },
      // a check-in a day: yesterday's lapsed bucket is still listed beside today's
      { activity_name: "每日签到有礼", points: 100, current_value: 100, expired_time: "2020-11-10T15:59:59Z" },
      { activity_name: "每日签到有礼", points: 100, current_value: spent / 100, expired_time: "2030-11-11T15:59:59Z" },
    ],
  })
  const namesAt = async (spent) => {
    const { fetcher } = oaFetcher((url) =>
      url.includes("/v1/subscription") ? new Response(JSON.stringify(reading(spent)), { status: 200 }) : undefined,
    )
    const plugin = await OfficeAceAuthPlugin({ client: oaClient() }, { fetch: fetcher })
    const { windows } = await plugin.auth.usage(async () => record)
    return windows
  }
  const first = await namesAt(100)
  const second = await namesAt(2500)
  assert.notEqual(first[0].display, second[0].display)
  assert.deepEqual(first.map((w) => w.name), second.map((w) => w.name))
  assert.deepEqual(first.map((w) => w.name), [
    "总积分",
    "个人版",
    "新用户专属福利",
    "每日签到有礼 · 2020-11-10 到期",
    "每日签到有礼 · 2030-11-11 到期",
  ])
  assert.equal(new Set(first.map((w) => w.name)).size, first.length)
})

test("OfficeAce buckets of one name and one date are told apart in the vendor's order", async () => {
  const { record } = await officeAceAuthRecord()
  const body = {
    skus: [],
    bonus_skus: [
      { activity_name: "总积分", points: 10, current_value: 0, expired_time: "" },
      { activity_name: "活动", points: 10, current_value: 0, expired_time: "" },
      { activity_name: "活动", points: 20, current_value: 0, expired_time: "" },
    ],
  }
  const { fetcher } = oaFetcher((url) =>
    url.includes("/v1/subscription") ? new Response(JSON.stringify(body), { status: 200 }) : undefined,
  )
  const plugin = await OfficeAceAuthPlugin({ client: oaClient() }, { fetch: fetcher })
  const { windows } = await plugin.auth.usage(async () => record)
  assert.deepEqual(windows.map((w) => w.name), ["总积分", "总积分 #2", "活动", "活动 #2"])
  assert.equal(windows.filter((w) => !w.aside).length, 1)
  assert.equal(windows[0].limit, 40)
})

test("a failed usage read is said, never shown as an empty account", async () => {
  const { record } = await officeAceAuthRecord()
  const { fetcher } = oaFetcher((url) =>
    url.includes("/v1/subscription") ? new Response("APIGW.0101 API not found", { status: 404 }) : undefined,
  )
  const plugin = await OfficeAceAuthPlugin({ client: oaClient() }, { fetch: fetcher })
  const usage = await plugin.auth.usage(async () => record)
  assert.deepEqual(usage.windows, [])
  assert.match(usage.error, /订阅查询失败：HTTP 404/)
})

// ---- the daily check-in: a repeat claim is `done`, not a failure ----------

test("checkin tells a claim, a repeat and a real failure apart", async () => {
  const { record } = await officeAceAuthRecord()
  const answers = [
    new Response(JSON.stringify({ bonus_skus: [{ activity_name: "每日签到有礼", points: 100 }] }), { status: 200 }),
    new Response(JSON.stringify({ bonus_skus: [] }), { status: 200 }),
    new Response("boom", { status: 500 }),
  ]
  let i = 0
  const { fetcher } = oaFetcher(() => answers[i++])
  const plugin = await OfficeAceAuthPlugin({ client: oaClient() }, { fetch: fetcher })

  const claimed = await plugin.auth.checkin(async () => record)
  assert.equal(claimed.outcome, "claimed")
  assert.equal(claimed.credit, 100)
  assert.match(claimed.message, /每日签到有礼 \+100/)

  const again = await plugin.auth.checkin(async () => record)
  assert.equal(again.outcome, "done")

  const failed = await plugin.auth.checkin(async () => record)
  assert.equal(failed.outcome, "failed")
  assert.match(failed.message, /HTTP 500：boom/)
})

test("check-in says when the reply body could not be read (#2342)", async () => {
  const { record } = await officeAceAuthRecord()
  const { fetcher } = oaFetcher(() => ({
    ok: false,
    status: 500,
    text: async () => { throw new Error("socket hang up") },
  }))
  const plugin = await OfficeAceAuthPlugin({ client: oaClient() }, { fetch: fetcher })
  const failed = await plugin.auth.checkin(async () => record)
  assert.equal(failed.outcome, "failed")
  assert.match(failed.message, /响应读不出来：socket hang up/)
  assert.doesNotMatch(failed.message, /HTTP 500$/)
})

// plugins #1682 (WJMA-GIT): a new account that never opened 「个人体验版」.
// The body is the reporter's, byte for byte.
const OA_NO_PACKAGE_BODY =
  '{"error_code":"OfficeAce.11020604","error_msg":"未订购套餐","request_id":"57b61a93c5950b2407de46336865a702"}'

test("checkin of an account with no package says what to open and where, and is not a failure (#1682)", async () => {
  const { record } = await officeAceAuthRecord({}, "iam::d1:user:hw1682")
  const { fetcher, seen } = oaFetcher((url) =>
    url.endsWith("/v1/subscription/bonus/claim") ? new Response(OA_NO_PACKAGE_BODY, { status: 403 }) : undefined,
  )
  const plugin = await OfficeAceAuthPlugin({ client: oaClient() }, { fetch: fetcher })
  const out = await plugin.auth.checkin(async () => record)
  assert.equal(out.outcome, "ineligible")
  assert.match(out.message, /OfficeAce\.11020604 未订购套餐/)
  assert.match(out.message, /果办（OfficeAce）客户端的套餐页免费开通「个人体验版」/)
  assert.match(out.message, /立即签到/)
  assert.doesNotMatch(out.message, /HTTP 403/)
  // the trial is the user's to open: no order, no other call than the claim
  assert.deepEqual(seen.map((s) => new URL(s.url).pathname), ["/v1/subscription/bonus/claim"])

  // only that refusal: another 403 stays a failure, with its body
  const other = '{"error_code":"OfficeAce.11020001","error_msg":"forbidden","request_id":"x"}'
  const { fetcher: otherFetcher } = oaFetcher(() => new Response(other, { status: 403 }))
  const otherPlugin = await OfficeAceAuthPlugin({ client: oaClient() }, { fetch: otherFetcher })
  const failed = await otherPlugin.auth.checkin(async () => record)
  assert.equal(failed.outcome, "failed")
  assert.match(failed.message, /HTTP 403：.*OfficeAce\.11020001/)
})

test("checkin without a sign-in never calls the vendor", async () => {
  const { fetcher, seen } = oaFetcher()
  const plugin = await OfficeAceAuthPlugin({ client: oaClient() }, { fetch: fetcher })
  const out = await plugin.auth.checkin(async () => undefined)
  assert.equal(out.outcome, "failed")
  assert.equal(seen.length, 0)
})

// ---- models: the billable list, trimmed, without ids that always 404 ------

test("models are the billable list: the multiplier is trimmed, and an id that always 404s is never listed", async () => {
  const { record } = await officeAceAuthRecord({}, "iam::d1:user:hw0199")
  const { fetcher, seen } = oaFetcher((url) => {
    if (url.endsWith("/v2/models")) return new Response(JSON.stringify(oaCatalogBody()), { status: 200 })
    if (url.includes("/v1/model-token-rates")) return new Response(JSON.stringify(oaRatesBody()), { status: 200 })
    return undefined
  })
  const plugin = await OfficeAceAuthPlugin({ client: oaClient() }, { fetch: fetcher })
  const cfg = { provider: {} }
  await plugin.config(cfg)
  const models = await plugin.provider.models(cfg.provider.officeace, { auth: record })

  assert.deepEqual(Object.keys(models).sort(), ["deepseek-v4.1-flash-0930", "deepseek-v4.1-flash-1017", "glm-5.3", "kimi-k3"])
  // the name the vendor sent carries a trailing newline; the rate is trimmed too
  assert.equal(models["kimi-k3"].name, "Kimi-K3")
  assert.equal(models["glm-5.3"].name, "GLM-5.3 · x0.18")
  assert.equal(models["deepseek-v4.1-flash-0930"].name, "DeepSeek-V4.1-Flash · x1.5")
  // magpie's own rate: the billable list's cost_coefficient, not only the name
  assert.equal(models["glm-5.3"].rate, 0.18)
  assert.equal(models["kimi-k3"].rate, 1)
  assert.equal(models["deepseek-v4.1-flash-0930"].rate, 1.5)
  assert.equal(models["deepseek-v4.1-flash-1017"].name, "DeepSeek-V4.1-Flash-1017 · x0.1")
  assert.equal(models["deepseek-v4.1-flash-1017"].rate, 0.1)
  assert.equal(models["glm-5.3"].api.url, "https://api.modelarts-maas.com/v2")
  assert.equal(models["glm-5.3"].limit.context, 1_000_000)
  // the registry's un-callable placeholders are gone even though the rates list has one
  for (const id of oa.OA_UNAVAILABLE_IDS) assert.equal(models[id], undefined)
  // the catalog was read with the account's own Basic pair
  const catalogCall = seen.find((c) => c.url.endsWith("/v2/models"))
  assert.equal(
    catalogCall.headers.get("authorization"),
    "Basic " + Buffer.from("app-key:app-secret").toString("base64"),
  )
})

test("a failed rates read keeps the last good table; one that never read it falls back to the static list", async () => {
  const first = await officeAceAuthRecord({}, "iam::d1:user:hw0200")
  let ratesDown = false
  const { fetcher } = oaFetcher((url) => {
    if (url.endsWith("/v2/models")) return new Response(JSON.stringify(oaCatalogBody()), { status: 200 })
    if (url.includes("/v1/model-token-rates")) {
      return ratesDown ? new Response("nope", { status: 500 }) : new Response(JSON.stringify(oaRatesBody()), { status: 200 })
    }
    return undefined
  })
  const plugin = await OfficeAceAuthPlugin({ client: oaClient() }, { fetch: fetcher })
  const cfg = { provider: {} }
  await plugin.config(cfg)

  const before = await plugin.provider.models(cfg.provider.officeace, { auth: first.record })
  assert.deepEqual(Object.keys(before).sort(), ["deepseek-v4.1-flash-0930", "deepseek-v4.1-flash-1017", "glm-5.3", "kimi-k3"])
  // the rates endpoint goes down: the last table stands. An empty one would put
  // the registry's un-callable ids back in front of the user.
  ratesDown = true
  const after = await plugin.provider.models(cfg.provider.officeace, { auth: first.record })
  assert.deepEqual(Object.keys(after).sort(), Object.keys(before).sort())

  // an account that never read a rates table gets the catalog cut to the
  // known-callable ids: never the registry, and never a fallback id the
  // catalog has dropped (#1197)
  const fresh = await officeAceAuthRecord({}, "iam::d1:user:hw0201")
  const { fetcher: downFetcher, seen: downSeen } = oaFetcher((url) =>
    url.endsWith("/v2/models") ? new Response(JSON.stringify(oaCatalogBody()), { status: 200 }) : undefined,
  )
  const other = await OfficeAceAuthPlugin({ client: oaClient() }, { fetch: downFetcher })
  const cfg2 = { provider: {} }
  await other.config(cfg2)
  const fallback = await other.provider.models(cfg2.provider.officeace, { auth: fresh.record })
  assert.deepEqual(Object.keys(fallback).sort(), ["glm-5.3", "kimi-k3"])
  for (const id of Object.keys(fallback)) assert.ok(Object.hasOwn(oa.OA_FALLBACK_MODELS, id))
  // with no table to keep, a failed read was tried a second time
  assert.ok(downSeen.filter((c) => c.url.includes("/v1/model-token-rates")).length >= 2)
})

test("a rates read that fails once at start-up is tried again, and the account gets its own list (#1197)", async () => {
  const { record } = await officeAceAuthRecord({}, "iam::d1:user:hw0202")
  let ratesCalls = 0
  const { fetcher } = oaFetcher((url) => {
    if (url.endsWith("/v2/models")) return new Response(JSON.stringify(oaCatalogBody()), { status: 200 })
    if (url.includes("/v1/model-token-rates")) {
      ratesCalls++
      return ratesCalls === 1 ? new Response("blip", { status: 502 }) : new Response(JSON.stringify(oaRatesBody()), { status: 200 })
    }
    return undefined
  })
  // one read, as the catalog makes it: the blip is tried again inside it
  const rates = await oa.fetchOfficeAceTokenRates(oa.officeAceCredentialOf(record), fetcher)
  assert.equal(rates.size, 5)
  assert.equal(ratesCalls, 2)
  // and the listing that follows is the account's own, from the table now held
  const plugin = await OfficeAceAuthPlugin({ client: oaClient() }, { fetch: fetcher })
  const cfg = { provider: {} }
  await plugin.config(cfg)
  const models = await plugin.provider.models(cfg.provider.officeace, { auth: record })
  assert.deepEqual(Object.keys(models).sort(), ["deepseek-v4.1-flash-0930", "deepseek-v4.1-flash-1017", "glm-5.3", "kimi-k3"])
  assert.equal(ratesCalls, 2)
})

test("the fallback list holds no id OfficeAce has dropped (#1197)", () => {
  for (const id of ["deepseek-v4", "deepseek-v4.1", "qwen3-30b", "qwen3-32b", "kimi-k2.6", "pangu-2.0-pro", "pangu-2.0-flash"]) {
    assert.equal(Object.hasOwn(oa.OA_FALLBACK_MODELS, id), false, id)
  }
})

test("a refused catalog read never says the sign-in ended", async () => {
  // The catalog is read with the account's MaaS Basic pair, which Huawei
  // re-issues at client-permission-validate: a pair another client renewed is
  // refused there with 401/403 (APIG.1009) while chat, renewing the pair on
  // its own, keeps answering 200. Read as a sign-out, the listing marked
  // working accounts to sign in again on every refresh — measured 2026-11-16
  // on five accounts: 370 refused listings, 666 chats at 200.
  for (const status of [401, 403]) {
    const { record } = await officeAceAuthRecord({}, `iam::d1:user:hw02${status}`)
    const { fetcher } = oaFetcher((url) =>
      url.endsWith("/v2/models")
        ? new Response(JSON.stringify({ error_code: "APIG.1009", error_msg: "AppKey or AppSecret is invalid" }), { status })
        : undefined,
    )
    const plugin = await OfficeAceAuthPlugin({ client: oaClient() }, { fetch: fetcher })
    const cfg = { provider: {} }
    await plugin.config(cfg)
    // never throws: the listing falls back to the static table it was given
    const models = await plugin.provider.models(cfg.provider.officeace, { auth: record })
    assert.deepEqual(Object.keys(models).sort(), Object.keys(oa.OA_FALLBACK_MODELS).sort())
  }
})

test("a sign-in that really ended still answers chat with a 401, which magpie marks", async () => {
  // The other side of the catalog rule above: the verdict moved to chat, so
  // a refresh token the vendor spent has to come back from chat as a 401
  // (magpie marks a plugin's 401 without x-magpie-sign-in: kept).
  const { record } = await officeAceAuthRecord({}, "iam::d1:user:hw0401dead")
  let chats = 0
  const { fetcher } = oaFetcher((url) => {
    if (url.includes("/v2/chat/completions")) {
      chats++
      return new Response(JSON.stringify({ error_code: "APIG.1009", error_msg: "AppKey or AppSecret is invalid" }), { status: 401 })
    }
    if (url === x.STS_TOKEN_ENDPOINT) {
      return new Response(JSON.stringify({ error: "invalid_grant", error_description: "refresh token expired" }), { status: 400 })
    }
    return undefined
  })
  const plugin = await OfficeAceAuthPlugin({ client: oaClient() }, { fetch: fetcher })
  const loader = await plugin.auth.loader(async () => record)
  const response = await loader.fetch("https://api.modelarts-maas.com/v2/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: "glm-5.3", messages: [] }),
  })
  assert.equal(response.status, 401)
  assert.notEqual(response.headers.get("x-magpie-sign-in"), "kept")
  assert.equal(chats, 1)
})

test("before a sign-in the OfficeAce provider still lists its models", async () => {
  const plugin = await OfficeAceAuthPlugin({ client: oaClient() }, {})
  const cfg = { provider: {} }
  await plugin.config(cfg)
  assert.equal(cfg.provider.officeace.name, "OfficeAce")
  assert.equal(cfg.provider.officeace.npm, "@ai-sdk/openai-compatible")
  assert.equal(Object.keys(cfg.provider.officeace.models).length, Object.keys(oa.OA_FALLBACK_MODELS).length)
  assert.equal(plugin.auth.provider, "officeace")
  assert.equal(plugin.provider.id, "officeace")
  // the two providers of the package keep their own icons
  assert.ok(plugin.auth.icon.startsWith("data:image/png;base64,"))
})

// ---- chat: Bearer becomes Basic, one renewal is spent once ----------------

test("chat rewrites Bearer to Basic and strips the provider prefix", async () => {
  const { record } = await officeAceAuthRecord({}, "iam::d1:user:hw0300")
  const { fetcher, seen } = oaFetcher((url) =>
    url.includes("/v2/chat/completions") ? new Response(JSON.stringify({ ok: true }), { status: 200 }) : undefined,
  )
  const plugin = await OfficeAceAuthPlugin({ client: oaClient() }, { fetch: fetcher })
  const loader = await plugin.auth.loader(async () => record)
  const response = await loader.fetch("https://api.modelarts-maas.com/v2/chat/completions", {
    method: "POST",
    headers: { authorization: "Bearer sk-whatever" },
    body: JSON.stringify({ model: "officeace/glm-5.3", messages: [] }),
  })
  assert.equal(response.status, 200)
  const call = seen.find((c) => c.url.includes("/v2/chat/completions"))
  assert.equal(
    call.headers.get("authorization"),
    "Basic " + Buffer.from("app-key:app-secret").toString("base64"),
  )
  assert.equal(JSON.parse(call.body).model, "glm-5.3")
})

test("a 401 renews once, and only a renewal that changed the Basic pair is sent again", async () => {
  const { record } = await officeAceAuthRecord({}, "iam::d1:user:hw0310")
  let chats = 0
  let maasReads = 0
  const { fetcher } = oaFetcher((url) => {
    if (url.includes("/v2/chat/completions")) {
      chats++
      return chats === 1
        ? new Response(JSON.stringify({ error: "APIG.1009 invalid app key" }), { status: 401 })
        : new Response(JSON.stringify({ ok: true }), { status: 200 })
    }
    if (url.includes("/v1/claw/client-permission-validate")) {
      maasReads++
      return oaMaasAnswer(`app-key-${maasReads}`, `app-secret-${maasReads}`)
    }
    if (url === x.STS_TOKEN_ENDPOINT) {
      return new Response(stsBody("AK2", oaRefreshToken({ principal_urn: "iam::d1:user:hw0310" })), { status: 200 })
    }
    return undefined
  })
  const plugin = await OfficeAceAuthPlugin({ client: oaClient() }, { fetch: fetcher })
  const loader = await plugin.auth.loader(async () => record)
  const response = await loader.fetch("https://api.modelarts-maas.com/v2/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: "glm-5.3", messages: [] }),
  })
  assert.equal(response.status, 200)
  assert.equal(chats, 2)
  // the renewal re-read the MaaS pair, which changed: the retry was worth it
  assert.equal(maasReads, 1)
})

test("signed in without MaaS, chat says which step is missing instead of sending an empty Basic header", async () => {
  const { record } = await officeAceAuthRecord({ modelAppKey: "", modelAppSecret: "" }, "iam::d1:user:hw0320")
  const { fetcher, seen } = oaFetcher((url) =>
    url.includes("/v1/claw/client-permission-validate")
      ? new Response(JSON.stringify({ subscription: { model_info: {} } }), { status: 200 })
      : undefined,
  )
  const plugin = await OfficeAceAuthPlugin({ client: oaClient() }, { fetch: fetcher })
  const loader = await plugin.auth.loader(async () => record)
  const response = await loader.fetch("https://api.modelarts-maas.com/v2/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: "glm-5.3", messages: [] }),
  })
  assert.equal(response.status, 400)
  const body = await response.json()
  assert.equal(body.error.code, "MaaSNotLinked")
  assert.match(body.error.message, /modelAppKey/)
  // nothing was sent to the vendor's chat endpoint
  assert.equal(seen.some((c) => c.url.includes("/v2/chat/completions")), false)
})

// ---- a sign-in writes only its own card's record ---------------------------

/** The credential a CodeArts sign-in yields (as magpie stores it). */
async function codeArtsSignInCredential(overrides = {}) {
  const keyPair = await x.generateDpopKeyPair()
  return {
    access_key_id: "AK-CODEARTS",
    secret_access_key: "SK-CODEARTS",
    security_token: "ST-CODEARTS",
    expires_at: "2031-01-01T00:00:00Z",
    refresh_token: oaRefreshToken(),
    code_verifier: "verifier",
    dpop_private_key_jwk: keyPair.privateKeyJwk,
    session_id: "0123456789abcdef0123456789abcdef",
    ...overrides,
  }
}

test("a CodeArts sign-in writes only its own record", async () => {
  oa.seenProviderAccounts.clear()
  oa.renewalGates.clear()
  const calls = []
  const fetcher = async (url) => {
    if (String(url) === x.STS_TOKEN_ENDPOINT) return new Response(stsBody("AK-CODEARTS", oaRefreshToken()), { status: 200 })
    if (String(url).includes("iam.cn-north-4")) {
      return new Response(JSON.stringify({ user: { phone: "0086-18970098051" } }), { status: 200 })
    }
    if (String(url).includes("/v1/claw/client-permission-validate")) return oaMaasAnswer()
    return new Response("{}", { status: 200 })
  }
  const plugin = await CodeArtsAuthPlugin({ client: oaClient(calls) }, { fetch: fetcher })
  const a = await plugin.auth.methods[0].authorize()
  const done = a.callback()
  const port = new URL(a.url).searchParams.get("port")
  await fetch(`http://127.0.0.1:${port}${x.REDIRECT_PATH}?code=C1`, { redirect: "manual" })
  const out = await done
  assert.equal(out.type, "success")

  // This card's own record, at a key a renewal can find again.
  const own = calls.find((c) => c.path?.id?.startsWith("codearts"))
  assert.ok(own, "this card's record is written")
  assert.match(own.path.id, /^codearts#[0-9a-f]{8}$/)
  assert.equal(JSON.parse(own.body.access).access_key_id, "AK-CODEARTS")
  // No OfficeAce record: a Huawei Cloud refresh token is spent once, so a
  // second record holding it would sign this card out at its next renewal.
  assert.equal(calls.some((c) => c.path?.id?.startsWith("officeace")), false, "no record for the other card")
})

test("the international browser sign-in gives an international credential, with no mainland reads (#1090)", async () => {
  oa.seenProviderAccounts.clear()
  oa.renewalGates.clear()
  const calls = []
  const asked = []
  const fetcher = async (url) => {
    asked.push(String(url))
    if (String(url) === x.STS_TOKEN_ENDPOINT) return new Response(stsBody("AK-INTL", oaRefreshToken()), { status: 200 })
    return new Response("{}", { status: 200 })
  }
  const plugin = await CodeArtsAuthPlugin({ client: oaClient(calls) }, { fetch: fetcher, desktopStateDir: path.join(os.tmpdir(), `no-desktop-${process.pid}`) })
  const method = plugin.auth.methods.at(-1)
  assert.equal(method.label, "Sign in with Huawei Cloud (International)")
  assert.equal(plugin.auth.methods[0].label, "Sign in with Huawei Cloud", "the mainland one keeps its place")
  const a = await method.authorize()
  const service = new URL(new URL(a.url).searchParams.get("service"))
  const port = service.searchParams.get("port")
  const done = a.callback()
  const res = await fetch(`http://127.0.0.1:${port}${x.REDIRECT_PATH}?code=C1`, { redirect: "manual" })
  assert.match(res.headers.get("location"), /^https:\/\/codearts\.ap-southeast-1\.huaweicloud\.com\/portal\/login\?login_succeed=true/)
  const out = await done
  assert.equal(out.type, "success")
  const cred = JSON.parse(out.access)
  assert.equal(cred.access_key_id, "AK-INTL")
  assert.equal(cred.station, "international")
  assert.equal(x.stationOf(cred).id, "international")
  assert.equal(asked.some((u) => u.includes("iam.cn-north-4")), false, "no mainland IAM read")
  assert.equal(asked.some((u) => u.includes("client-permission-validate")), false, "no OfficeAce MaaS read")
})

test("a mainland browser sign-in's credential carries no station, as before (#1090)", async () => {
  const flow = await x.startOAuthFlow(async (url) => String(url) === x.STS_TOKEN_ENDPOINT
    ? new Response(stsBody("AK-CN", oaRefreshToken()), { status: 200 })
    : new Response("{}", { status: 200 }))
  const port = new URL(flow.loginUrl).searchParams.get("port")
  await fetch(`http://127.0.0.1:${port}${x.REDIRECT_PATH}?code=C1`, { redirect: "manual" })
  const out = await flow.result
  assert.equal("station" in JSON.parse(out.access), false)
  await flow.close()
})

test("the OfficeAce sign-in writes only its own record", async () => {
  oa.seenProviderAccounts.clear()
  oa.renewalGates.clear()
  const calls = []
  const fetcher = async (url) => {
    if (String(url) === x.STS_TOKEN_ENDPOINT) return new Response(stsBody("AK-OFFICEACE", oaRefreshToken()), { status: 200 })
    if (String(url).includes("iam.cn-north-4")) {
      return new Response(JSON.stringify({ user: { phone: "0086-18970098051" } }), { status: 200 })
    }
    if (String(url).includes("/v1/claw/client-permission-validate")) return oaMaasAnswer()
    return new Response("{}", { status: 200 })
  }
  const plugin = await OfficeAceAuthPlugin({ client: oaClient(calls) }, { fetch: fetcher })
  const a = await plugin.auth.methods[0].authorize()
  const done = a.callback()
  const port = new URL(a.url).searchParams.get("port")
  await fetch(`http://127.0.0.1:${port}${x.REDIRECT_PATH}?code=C1`, { redirect: "manual" })
  const out = await done
  assert.equal(out.type, "success")
  // its own record is officeace's shape
  const own = JSON.parse(out.access)
  assert.equal(own.securityToken, "ST-AK-OFFICEACE")
  assert.equal(own.modelAppKey, "app-key")
  // the vendor's stable id, not the phone the card shows as usage().user
  assert.equal(out.accountId, "01a1642ad2ae7f93bf6387ad2fc5f09e")

  const written = calls.find((c) => c.path?.id?.startsWith("officeace"))
  assert.ok(written, "this card's record is written")
  assert.equal(calls.some((c) => c.path?.id?.startsWith("codearts")), false, "no record for the other card")
})

test("recordKeyFor never picks a key another account already sits at", async () => {
  oa.seenProviderAccounts.clear()
  const { credential } = await officeAceAuthRecord({}, "iam::d1:user:hw-dedupe")
  const cred = oa.officeAceCredentialOf({ access: JSON.stringify(credential) })
  const identity = x.accountIdentityOf(cred).id
  oa.noteProviderAccount("officeace", identity)

  assert.equal(oa.recordKeyFor("officeace", identity), null)
  // a provider with no account at all takes its first one at its own key
  oa.noteProviderEmpty("codearts")
  assert.equal(oa.recordKeyFor("codearts", identity), "codearts")
  // any other account gets a key of its own, never one another account sits at
  assert.match(oa.recordKeyFor("officeace", "iam::d1:user:someone-else"), /^officeace#[0-9a-f]{8}$/)

  const calls = []
  const written = await oa.writeProviderRecord(oaClient(calls), "officeace", cred)
  assert.equal(written, null)
  assert.equal(calls.length, 0)
})

test("two renewals of one record at once spend its token once", async () => {
  oa.renewalGates.clear()
  const { credential } = await officeAceAuthRecord({}, "iam::d1:user:hw0400")
  const cred = oa.officeAceCredentialOf({ access: JSON.stringify(credential) })
  let stsCalls = 0
  const fetcher = async (url) => {
    if (String(url) === x.STS_TOKEN_ENDPOINT) {
      stsCalls++
      await new Promise((resolve) => setTimeout(resolve, 5))
      return new Response(stsBody("AK3", oaRefreshToken({ principal_urn: "iam::d1:user:hw0400", jti: "rotated" })), { status: 200 })
    }
    return new Response("{}", { status: 200 })
  }
  const run = (c) => oa.renewSharedCredential(c, () => oa.renewOfficeAceCredential(c, fetcher))
  const [a, b] = await Promise.all([run(cred), run({ ...cred })])
  assert.equal(stsCalls, 1, "one record, one token: it is spent once")
  assert.equal(a.access_key_id, "AK3")
  assert.equal(b.access_key_id, "AK3")
})

test("a spent token is not renewed again, and is never refilled from another chain", async () => {
  oa.renewalGates.clear()
  const { credential } = await officeAceAuthRecord({}, "iam::d1:user:hw0410")
  const cred = oa.officeAceCredentialOf({ access: JSON.stringify(credential) })
  let stsCalls = 0
  const fetcher = async (url) => {
    if (String(url) === x.STS_TOKEN_ENDPOINT) {
      stsCalls++
      // the token was spent elsewhere: STS turns it away for good
      return new Response(JSON.stringify({ error_code: "STS5.1806", error_msg: "refresh token has been used" }), { status: 400 })
    }
    return new Response("{}", { status: 200 })
  }
  await assert.rejects(() => oa.renewSharedCredential(cred, () => oa.renewOfficeAceCredential(cred, fetcher)))
  assert.equal(stsCalls, 1)
  // the failure stays a failure: no second attempt, no borrowed credential
  await assert.rejects(() => oa.renewSharedCredential(cred, () => oa.renewOfficeAceCredential(cred, fetcher)))
  assert.equal(stsCalls, 2, "each attempt spends what the record holds — nothing else")
})

test("the refresh chain is the OAuth client plus the token's lineage, never the account", () => {
  const token = "h.x.y"
  const pdp = oa.refreshChainOf({ refresh_token: token, oauth_client: "pdp5_for_agentarts" })
  const ca = oa.refreshChainOf({ refresh_token: token, oauth_client: "codearts-agent" })
  assert.notEqual(pdp.key, ca.key, "one token at two clients is two chains")
  assert.equal(pdp.key, oa.refreshChainOf({ refresh_token: token, oauth_client: "pdp5_for_agentarts" }).key)
  assert.equal(oa.refreshChainOf({}).key, "")
  // a rotation answers a new token for the same chain: the lineage — and so the
  // gate key — is the parent's, not a fresh one (review of #522 asked for this
  // by name: "the OAuth client plus the token lineage").
  oa.refreshLineages.clear()
  const parent = oa.refreshChainOf({ refresh_token: "T1", oauth_client: "codearts-agent" })
  oa.linkRotation({ refresh_token: "T1" }, { refresh_token: "T2" })
  const child = oa.refreshChainOf({ refresh_token: "T2", oauth_client: "codearts-agent" })
  assert.equal(child.lineage, parent.lineage)
  assert.equal(child.key, parent.key)
  assert.notEqual(oa.refreshChainOf({ refresh_token: "T3", oauth_client: "codearts-agent" }).key, parent.key)
})

test("two records on different chains renew independently, each with its own client", async () => {
  oa.renewalGates.clear()
  const { credential } = await officeAceAuthRecord({}, "iam::d1:user:hw5030")
  const pdpCred = oa.officeAceCredentialOf({ access: JSON.stringify(credential) })
  const caCred = await codeArtsSignInCredential({ refresh_token: oaRefreshToken({ principal_urn: "iam::d1:user:hw5030", jti: "Y" }) })
  const clients = []
  const fetcher = async (url, init) => {
    if (String(url) === x.STS_TOKEN_ENDPOINT) {
      clients.push(new URLSearchParams(String(init.body)).get("client_id"))
      return new Response(stsBody(clients.length === 1 ? "AK-PDP" : "AK-CA", oaRefreshToken({ principal_urn: "iam::d1:user:hw5030", jti: `R${clients.length}` })), { status: 200 })
    }
    return new Response("{}", { status: 200 })
  }
  const officeAceNext = await oa.renewSharedCredential(pdpCred, () => oa.renewOfficeAceCredential(pdpCred, fetcher))
  const codeArtsNext = await oa.renewSharedCredential(caCred, () => x.refreshCredential(caCred, fetcher))
  assert.deepEqual(clients, ["pdp5_for_agentarts", "codearts-agent"])
  assert.equal(officeAceNext.access_key_id, "AK-PDP")
  assert.equal(codeArtsNext.access_key_id, "AK-CA")
})

test("an officeace-auth record is renewed with its own token, after the CodeArts record of the account was polled", async () => {
  oa.renewalGates.clear()
  oa.seenProviderAccounts.clear()
  // The record officeace-auth wrote: its own chain, issued to pdp5_for_agentarts.
  const { record: oldRecord } = await officeAceAuthRecord({}, "iam::d1:user:hw5000")
  // The CodeArts record beside it, of the same Huawei Cloud account, on its own chain.
  const caCred = await codeArtsSignInCredential({ refresh_token: oaRefreshToken({ principal_urn: "iam::d1:user:hw5000", jti: "Y1" }) })
  const codeartsRecord = {
    type: "oauth",
    access: JSON.stringify(caCred),
    refresh: caCred.refresh_token,
    expires: Date.parse("2031-01-01T00:00:00Z"),
    accountId: "iam::d1:user:hw5000",
    uid: "iam::d1:user:hw5000",
  }
  const bodies = []
  const fetcher = async (url, init) => {
    if (String(url) === x.STS_TOKEN_ENDPOINT) {
      bodies.push(String(init.body))
      return new Response(stsBody("AK-X2", oaRefreshToken({ principal_urn: "iam::d1:user:hw5000", jti: "X2" })), { status: 200 })
    }
    return new Response("{}", { status: 200 })
  }
  // magpie polls usage() of every account, which is what used to leave the
  // CodeArts credential in a process-wide ledger the OfficeAce record then took.
  const ca = await CodeArtsAuthPlugin({ client: oaClient() }, { fetch: fetcher })
  await ca.auth.usage(async () => codeartsRecord)

  const of = await OfficeAceAuthPlugin({ client: oaClient() }, { fetch: fetcher })
  const out = await of.auth.refresh(oldRecord)
  const written = JSON.parse(out.access)

  assert.equal(bodies.length, 1, "the old record spends its own refresh token")
  assert.match(bodies[0], /client_id=pdp5_for_agentarts/)
  assert.equal(written.access, "AK-X2")
  assert.equal(written.oauth_client, "pdp5_for_agentarts")
  // the MaaS pair the old record carried survives the rotation (chat needs it)
  assert.equal(written.modelAppKey, "app-key")
  assert.equal(written.modelAppSecret, "app-secret")
  // and the account is not renamed: it already has an accountId
  assert.equal(out.accountId, undefined)
})

test("a CodeArts renewal that fails at STS fails, and is never handed the OfficeAce record's credential", async () => {
  oa.renewalGates.clear()
  const { record: oldRecord } = await officeAceAuthRecord({}, "iam::d1:user:hw5010")
  const caCred = await codeArtsSignInCredential({ refresh_token: oaRefreshToken({ principal_urn: "iam::d1:user:hw5010", jti: "Y1" }) })
  const codeartsRecord = {
    type: "oauth",
    access: JSON.stringify(caCred),
    refresh: caCred.refresh_token,
    expires: Date.parse("2031-01-01T00:00:00Z"),
    accountId: "iam::d1:user:hw5010",
    uid: "iam::d1:user:hw5010",
  }
  const fetcher = async (url) => {
    if (String(url) === x.STS_TOKEN_ENDPOINT) return new Response("upstream down", { status: 503 })
    return new Response("{}", { status: 200 })
  }
  const of = await OfficeAceAuthPlugin({ client: oaClient() }, { fetch: fetcher })
  await of.auth.usage(async () => oldRecord) // the other record is in this process too
  const ca = await CodeArtsAuthPlugin({ client: oaClient() }, { fetch: fetcher })
  await assert.rejects(() => ca.auth.refresh(codeartsRecord), /503/)
})

test("a renewal keeps the stored accountId and uid, so a user's name and keys stay with the account", async () => {
  oa.renewalGates.clear()
  const { record } = await officeAceAuthRecord({}, "iam::d1:user:hw5020")
  const stored = { ...record, accountId: "189****8051", uid: "01a1642ad2ae7f93bf6387ad2fc5f09e" }
  const fetcher = async (url) =>
    String(url) === x.STS_TOKEN_ENDPOINT
      ? new Response(stsBody("AK-X3", oaRefreshToken({ principal_urn: "iam::d1:user:hw5020", jti: "X3" })), { status: 200 })
      : new Response("{}", { status: 200 })
  const of = await OfficeAceAuthPlugin({ client: oaClient() }, { fetch: fetcher })
  const out = await of.auth.refresh(stored)
  // magpie merges the answer into the record: nothing here renames the account
  assert.equal(out.accountId, undefined)
  assert.equal(out.uid, undefined)

  // and a persist (a renewal met in a request) writes the stored ones back
  const calls = []
  await oa.persistOfficeAceRecord(oaClient(calls), oa.officeAceCredentialOf(stored), stored)
  assert.equal(calls[0].body.accountId, "189****8051")
  assert.equal(calls[0].body.uid, "01a1642ad2ae7f93bf6387ad2fc5f09e")
})

test("an OfficeAce account is only ever created by a sign-in: a listing writes no record", async () => {
  oa.seenProviderAccounts.clear()
  const calls = []
  const fetcher = async () => new Response("{}", { status: 200 })
  // A CodeArts account of the same Huawei Cloud account is signed in and polled
  // (what magpie does for every account), and the OfficeAce card has none: the
  // listing must not create one for it. An account the user signed out of must
  // not come back on the next listing.
  const caCred = await codeArtsSignInCredential({ refresh_token: oaRefreshToken({ principal_urn: "iam::d1:user:hw5040", jti: "Y1" }) })
  const codeartsRecord = {
    type: "oauth",
    access: JSON.stringify(caCred),
    refresh: caCred.refresh_token,
    expires: Date.parse("2031-01-01T00:00:00Z"),
    accountId: "iam::d1:user:hw5040",
    uid: "iam::d1:user:hw5040",
  }
  const ca = await CodeArtsAuthPlugin({ client: oaClient() }, { fetch: fetcher })
  await ca.auth.usage(async () => codeartsRecord)

  const plugin = await OfficeAceAuthPlugin({ client: oaClient(calls) }, { fetch: fetcher })
  const cfg = { provider: {} }
  await plugin.config(cfg)
  const models = await plugin.provider.models(cfg.provider.officeace, {})
  assert.deepEqual(Object.keys(models).sort(), Object.keys(oa.OA_FALLBACK_MODELS).sort())
  assert.equal(calls.length, 0, "no record is written by a listing")
})

test("a renewal never writes the other record of the account", async () => {
  oa.seenProviderAccounts.clear()
  oa.renewalGates.clear()
  const canonical = await codeArtsSignInCredential({ model_app_key: "app-key", model_app_secret: "app-secret" })
  const identity = x.accountIdentityOf(canonical).id
  const record = {
    type: "oauth",
    access: JSON.stringify(canonical),
    refresh: canonical.refresh_token,
    expires: Date.parse("2031-01-01T00:00:00Z"),
    accountId: identity,
    uid: identity,
  }
  // The OfficeAce record of this account exists and has been listed — even
  // then a renewal must not write it: the two records only share a sign-in,
  // never a credential.
  oa.noteProviderAccount("officeace", identity)

  const calls = []
  const fetcher = async (url) => {
    if (String(url) === x.STS_TOKEN_ENDPOINT) return new Response(stsBody("AK5", oaRefreshToken()), { status: 200 })
    return new Response("{}", { status: 200 })
  }
  const plugin = await CodeArtsAuthPlugin({ client: oaClient(calls) }, { fetch: fetcher })
  const renewed = await plugin.auth.refresh(record)
  assert.equal(JSON.parse(renewed.access).access_key_id, "AK5")
  assert.equal(calls.some((c) => c.path?.id?.startsWith("officeace")), false, "a renewal must not write the other record")
})

// ---- two cards, two records, one process restart ---------------------------
//
// Each card signs in on its own and holds its own refresh token, so the two
// records are separate chains. After a magpie restart — when every in-memory map
// is empty and the key this package wrote for a record is only in the small
// records file — renewing one record must leave the other card's record alone.

/** A magpie-like client that keeps the records it is handed, by key. */
function storeClient() {
  const store = new Map()
  return {
    store,
    client: {
      app: { log: async () => {} },
      auth: {
        set: async ({ path: p, body }) => {
          store.set(p.id, body)
          return { data: true }
        },
        remove: async ({ path: p }) => {
          store.delete(p.id)
        },
      },
    },
  }
}

/** Fake STS: the authorization code yields S1, and every refresh token is spendable once. */
function oneShotSts(urn = "iam::d1:user:hwRestart", tag = "") {
  const spent = new Set()
  const calls = []
  let n = 0
  const fetcher = async (url, init = {}) => {
    if (String(url) === x.STS_TOKEN_ENDPOINT) {
      const form = new URLSearchParams(String(init.body ?? ""))
      if (form.get("grant_type") !== "refresh_token") {
        return new Response(stsBody("AK-SIGNIN", oaRefreshToken({ principal_urn: urn, jti: `S1${tag}` })), { status: 200 })
      }
      const token = form.get("refresh_token")
      calls.push(token)
      if (spent.has(token)) {
        return new Response(JSON.stringify({ error_code: "STS5.1806", error_msg: "refresh token has been used" }), { status: 400 })
      }
      spent.add(token)
      n += 1
      return new Response(stsBody(`AK-${n}${tag}`, oaRefreshToken({ principal_urn: urn, jti: `S${n + 1}${tag}` })), { status: 200 })
    }
    if (String(url).includes("iam.cn-north-4")) {
      return new Response(JSON.stringify({ user: { phone: "0086-18970098051" } }), { status: 200 })
    }
    if (String(url).includes("/v1/claw/client-permission-validate")) return oaMaasAnswer()
    return new Response("{}", { status: 200 })
  }
  return { fetcher, calls }
}

test("a renewal never invalidates the other card's record", async () => {
  oa.seenProviderAccounts.clear()
  oa.renewalGates.clear()
  oa.refreshLineages.clear()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codearts-two-cards-"))
  const ledgerPath = path.join(dir, "checkins.json")
  const { client, store } = storeClient()
  const urn = "iam::d1:user:hwTwoCards"
  // Each card has its own sign-in, so each record has its own refresh token.
  const ca = oneShotSts(urn, "CA")
  const oaSts = oneShotSts(urn, "OA")
  await signInCodeArts(client, { fetch: ca.fetcher, ledgerPath })
  await signInOfficeAce(client, { fetch: oaSts.fetcher, ledgerPath })
  const codeartsKey = `codearts#${oa.accountKeySuffix(urn)}`
  const officeaceKey = `officeace#${oa.accountKeySuffix(urn)}`
  const accessOf = (body) => {
    const a = JSON.parse(body.access)
    return a.access_key_id ?? a.access
  }
  assert.ok(store.has(codeartsKey) && store.has(officeaceKey))
  const tokenOf = (body) => {
    const a = JSON.parse(body.access)
    return a.refresh_token ?? a.refreshToken
  }
  assert.notEqual(tokenOf(store.get(codeartsKey)), tokenOf(store.get(officeaceKey)), "two sign-ins, two refresh tokens")

  // magpie restarts; both records stay on their own chain
  oa.seenProviderAccounts.clear()
  oa.renewalGates.clear()
  oa.refreshLineages.clear()

  const ca2 = await CodeArtsAuthPlugin({ client }, { fetch: ca.fetcher, ledgerPath })
  assert.equal(ca2.auth.rotating, true)
  const renewed = await ca2.auth.refresh(store.get(codeartsKey))
  assert.equal(accessOf(renewed), "AK-1CA")

  // ... and the other card's record still renews with its own token
  const of = await OfficeAceAuthPlugin({ client }, { fetch: oaSts.fetcher, ledgerPath })
  assert.equal(of.auth.rotating, true)
  const again = await of.auth.refresh(store.get(officeaceKey))
  assert.equal(accessOf(again), "AK-1OA")
})

// ---- the four probes of the #522 review, as regressions ---------------------
//
// Each one names the behaviour it guards; they are the reviewer's probes kept
// as tests (the console lines say what the record did on each run).

async function probeRecords() {
  const kp = await x.generateDpopKeyPair()
  // the officeace-auth record: its own chain X, issued to pdp5_for_agentarts
  const oaCred = { modelAppKey: "app-key", modelAppSecret: "app-secret", maasBaseUrl: "", access: "AK-X", secret: "SK-X",
    securityToken: "ST-X", projectId: "", expiresAt: "2031-01-01T00:00:00Z", refreshToken: oaRefreshToken({ principal_urn: "iam::d1:user:hwprobe", jti: "X1" }), codeVerifier: "",
    dpopPrivateJwk: kp.privateKeyJwk, accountId: "01a1642ad2ae7f93bf6387ad2fc5f09e" }
  const officeace = { type: "oauth", access: JSON.stringify(oaCred), refresh: oaRefreshToken({ principal_urn: "iam::d1:user:hwprobe", jti: "X1" }), expires: Date.parse("2031-01-01T00:00:00Z"),
    accountId: "01a1642ad2ae7f93bf6387ad2fc5f09e", uid: "01a1642ad2ae7f93bf6387ad2fc5f09e" }
  // the codearts record of the same account: its own chain Y (signed in before 0.3.0)
  const caCred = { access_key_id: "AK-Y", secret_access_key: "SK-Y", security_token: "ST-Y", expires_at: "2031-01-01T00:00:00Z",
    refresh_token: oaRefreshToken({ principal_urn: "iam::d1:user:hwprobe", jti: "Y1" }), code_verifier: "v", dpop_private_key_jwk: kp.privateKeyJwk, session_id: "0123456789abcdef0123456789abcdef",
    user_phone: "189****8051" }
  const codearts = { type: "oauth", access: JSON.stringify(caCred), refresh: oaRefreshToken({ principal_urn: "iam::d1:user:hwprobe", jti: "Y1" }), expires: Date.parse("2031-01-01T00:00:00Z"), accountId: "iam::d1:user:hwprobe", uid: "iam::d1:user:hwprobe" }
  return { officeace, codearts }
}

test("an officeace-auth record's renewal stays on its own chain after a CodeArts usage read", async () => {
  oa.renewalGates.clear()
  const { officeace, codearts } = await probeRecords()
  const sts = []
  const fetcher = async (url, init) => {
    if (String(url) === x.STS_TOKEN_ENDPOINT) {
      sts.push(String(init?.body))
      return new Response(JSON.stringify({ credentials: { access_key_id: "AK-X2", secret_access_key: "s", security_token: "t", expiration: "2031-01-02T00:00:00Z" }, refresh_token: oaRefreshToken({ principal_urn: "iam::d1:user:hwprobe", jti: "X2" }) }), { status: 200 })
    }
    return new Response("{}", { status: 200 })
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "probe-rec-"))
  const opts = { fetch: fetcher, ledgerPath: path.join(dir, "l.json") }
  const ca = await CodeArtsAuthPlugin({ client: { auth: { set: async () => {} } } }, opts)
  const of = await OfficeAceAuthPlugin({ client: { auth: { set: async () => {} } } }, opts)
  await ca.auth.usage(async () => codearts) // magpie polls usage of every account
  const out = await of.auth.refresh(officeace)
  const got = JSON.parse(out.access)
  assert.equal(sts.length, 1, "the old record's own refresh token should be spent at STS")
  assert.equal(got.access, "AK-X2")
})

test("a CodeArts renewal that fails at STS fails instead of taking the OfficeAce chain", async () => {
  oa.renewalGates.clear()
  const { officeace, codearts } = await probeRecords()
  const fetcher = async (url) => {
    if (String(url) === x.STS_TOKEN_ENDPOINT) return new Response("upstream down", { status: 503 })
    return new Response("{}", { status: 200 })
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "probe-rec-"))
  const opts = { fetch: fetcher, ledgerPath: path.join(dir, "l.json") }
  const ca = await CodeArtsAuthPlugin({ client: { auth: { set: async () => {} } } }, opts)
  const of = await OfficeAceAuthPlugin({ client: { auth: { set: async () => {} } } }, opts)
  await of.auth.usage(async () => officeace)
  let out, err
  try { out = await ca.auth.refresh(codearts) } catch (e) { err = e }
  const got = out && JSON.parse(out.access)
  assert.ok(err || got.access_key_id !== "AK-X", "a failed renewal must not borrow the other chain's credential")
})

test("a new OfficeAce sign-in names the account by the vendor id, not the masked phone", async () => {
  oa.seenProviderAccounts.clear()
  const fetcher = async (url) => {
    if (String(url) === x.STS_TOKEN_ENDPOINT) return new Response(JSON.stringify({ credentials: { access_key_id: "AK-N", secret_access_key: "s", security_token: "t", expiration: "2031-01-02T00:00:00Z" }, refresh_token: oaRefreshToken({ principal_urn: "iam::d1:user:hwprobe" }) }), { status: 200 })
    if (String(url).includes("iam.cn-north-4")) return new Response(JSON.stringify({ user: { phone: "0086-18970098051" } }), { status: 200 })
    return new Response("{}", { status: 200 })
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "probe-rec-"))
  const of = await OfficeAceAuthPlugin({ client: { auth: { set: async () => {} } } }, { fetch: fetcher, ledgerPath: path.join(dir, "l.json") })
  const a = await of.auth.methods[0].authorize()
  const done = a.callback()
  const port = new URL(a.url).searchParams.get("port")
  await fetch(`http://127.0.0.1:${port}${x.REDIRECT_PATH}?code=C1`, { redirect: "manual" })
  const out = await done
  assert.equal(out.type, "success")
  assert.notEqual(out.accountId, "189****8051", "accountId must be the vendor's stable id, not the masked phone")
  assert.ok(String(out.accountId).length > 10, "accountId must be the vendor's stable id")
})

test("an officeace record renewal keeps a stored phone accountId", async () => {
  oa.renewalGates.clear()
  const { officeace } = await probeRecords()
  const stored = { ...officeace, accountId: "189****8051" } // what officeace-auth 0.1.14 stored
  const cred = JSON.parse(stored.access)
  delete cred.user_phone
  stored.access = JSON.stringify(cred)
  const fetcher = async (url) => String(url) === x.STS_TOKEN_ENDPOINT
    ? new Response(JSON.stringify({ credentials: { access_key_id: "AK-X2", secret_access_key: "s", security_token: "t", expiration: "2031-01-02T00:00:00Z" }, refresh_token: oaRefreshToken({ principal_urn: "iam::d1:user:hwprobe", jti: "X2" }) }), { status: 200 })
    : new Response("{}", { status: 200 })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "probe-rec-"))
  const of = await OfficeAceAuthPlugin({ client: { auth: { set: async () => {} } } }, { fetch: fetcher, ledgerPath: path.join(dir, "l.json") })
  const out = await of.auth.refresh(stored)
  assert.ok(out.accountId === undefined || out.accountId === "189****8051", "a renewal must keep the stored accountId as it was")
})

test("an OfficeAce renewal whose save failed is said in magpie's log and saved at the next request (plugins#1909)", async () => {
  oa.renewalGates.clear()
  const { officeace } = await probeRecords()
  let stored = officeace
  let down = true
  let tries = 0
  const logs = []
  const client = {
    auth: {
      set: async ({ body }) => {
        tries += 1
        if (down) throw new Error("EBUSY: resource busy or locked, rename 'plugin-auth.json'")
        stored = body
      },
    },
    app: { log: async ({ body }) => { logs.push(body) } },
  }
  const x2 = oaRefreshToken({ principal_urn: "iam::d1:user:hwprobe", jti: "X2" })
  let chats = 0
  const fetcher = async (url) => {
    if (String(url) === x.STS_TOKEN_ENDPOINT) {
      return new Response(JSON.stringify({ credentials: { access_key_id: "AK-X2", secret_access_key: "s", security_token: "t", expiration: "2031-01-02T00:00:00Z" }, refresh_token: x2 }), { status: 200 })
    }
    chats += 1
    return chats === 1 ? new Response("{}", { status: 401 }) : sseResponse(okStream)
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-unsaved-"))
  const of = await OfficeAceAuthPlugin({ client }, { fetch: fetcher, ledgerPath: path.join(dir, "l.json") })
  const loaded = await of.auth.loader(async () => stored)
  // MaaS turns the request away; the renewal that follows can't be saved.
  await (await loaded.fetch("https://example.invalid/v2/chat/completions", chatInit({ model: "glm-5", messages: [], stream: true }))).text()
  assert.equal(tries, 3, "the save is tried again")
  assert.equal(logs.filter((l) => l.level === "error").length, 1)
  assert.match(logs.find((l) => l.level === "error").message, /EBUSY/)
  assert.equal(stored, officeace, "nothing reached the store")

  down = false
  await (await loaded.fetch("https://example.invalid/v2/chat/completions", chatInit({ model: "glm-5", messages: [], stream: true }))).text()
  assert.equal(stored.refresh, x2, "the renewal is saved at the next request")
  const saves = tries
  await (await loaded.fetch("https://example.invalid/v2/chat/completions", chatInit({ model: "glm-5", messages: [], stream: true }))).text()
  assert.equal(tries, saves, "saved once")
})

test("magpie's renewal of an OfficeAce sign-in whose renewal here wasn't saved gives that renewal, not a spent token (plugins#1909)", async () => {
  oa.renewalGates.clear()
  const { officeace } = await probeRecords()
  const client = { auth: { set: async () => { throw new Error("EBUSY: resource busy or locked, rename 'plugin-auth.json'") } }, app: { log: async () => {} } }
  const x2 = oaRefreshToken({ principal_urn: "iam::d1:user:hwprobe", jti: "X2" })
  let sts = 0
  let chats = 0
  const fetcher = async (url) => {
    if (String(url) === x.STS_TOKEN_ENDPOINT) {
      sts += 1
      return sts === 1
        ? new Response(JSON.stringify({ credentials: { access_key_id: "AK-X2", secret_access_key: "s", security_token: "t", expiration: "2031-01-02T00:00:00Z" }, refresh_token: x2 }), { status: 200 })
        : new Response(spentBody1909, { status: 400 })
    }
    chats += 1
    return chats === 1 ? new Response("{}", { status: 401 }) : sseResponse(okStream)
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-unsaved-"))
  const of = await OfficeAceAuthPlugin({ client }, { fetch: fetcher, ledgerPath: path.join(dir, "l.json") })
  const loaded = await of.auth.loader(async () => officeace)
  await (await loaded.fetch("https://example.invalid/v2/chat/completions", chatInit({ model: "glm-5", messages: [], stream: true }))).text()
  assert.equal(sts, 1)
  const out = await of.auth.refresh(officeace)
  assert.equal(out.refresh, x2)
  assert.equal(sts, 1, "the spent token isn't sent")
})

// ---- a removed account stays removed ---------------------------------------

test("a removed OfficeAce record is not written back after a restart", async () => {
  oa.seenProviderAccounts.clear()
  oa.renewalGates.clear()
  oa.refreshLineages.clear()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codearts-removed-"))
  const ledgerPath = path.join(dir, "checkins.json")
  const { client, store } = storeClient()
  const urn = "iam::d1:user:hwRemoved"
  const caSts = oneShotSts(urn, "CA")
  const oaSts = oneShotSts(urn, "OA")
  // each card has its own sign-in: its own record, its own token
  await signInCodeArts(client, { fetch: caSts.fetcher, ledgerPath })
  await signInOfficeAce(client, { fetch: oaSts.fetcher, ledgerPath })
  const codeartsKey = [...store.keys()].find((k) => k.startsWith("codearts"))
  const officeaceKey = [...store.keys()].find((k) => k.startsWith("officeace"))
  assert.ok(codeartsKey && officeaceKey)

  // the user removes the OfficeAce account; magpie keeps the CodeArts one
  store.delete(officeaceKey)

  // magpie restarts, then lists the officeace provider: no accounts at all
  oa.seenProviderAccounts.clear()
  oa.renewalGates.clear()
  oa.refreshLineages.clear()
  const of = await OfficeAceAuthPlugin({ client }, { fetch: oaSts.fetcher, ledgerPath })
  await of.provider.models({ models: {} })

  // the CodeArts record still renews — and must not write the removed one back
  const ca2 = await CodeArtsAuthPlugin({ client }, { fetch: caSts.fetcher, ledgerPath })
  await ca2.auth.refresh(store.get(codeartsKey))
  assert.equal([...store.keys()].some((k) => k.startsWith("officeace")), false, "a removed account must stay removed")
})

test("the OfficeAce card's renewal error says OfficeAce, not CodeArts", async () => {
  const { officeace } = await probeRecords()
  const fetcher = async (url) => String(url) === x.STS_TOKEN_ENDPOINT
    ? new Response(JSON.stringify({ error_code: "STS5.1806", error_msg: "refresh token has been used" }), { status: 400 })
    : new Response("{}", { status: 200 })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "probe-rec-"))
  const of = await OfficeAceAuthPlugin({ client: { auth: { set: async () => {} } } }, { fetch: fetcher, ledgerPath: path.join(dir, "l.json") })
  let err
  try { await of.auth.refresh(officeace) } catch (e) { err = e }
  assert.ok(err, "a spent token must fail the renewal")
  assert.match(err.message, /^OfficeAce token request failed: 400/)
  assert.doesNotMatch(err.message, /CodeArts token request failed/)
})

/** Sign in once through the OfficeAce card with its own fake STS. */
async function signInOfficeAce(client, opts) {
  const of = await OfficeAceAuthPlugin({ client }, opts)
  const a = await of.auth.methods[0].authorize()
  const done = a.callback()
  const port = new URL(a.url).searchParams.get("port")
  await fetch(`http://127.0.0.1:${port}${x.REDIRECT_PATH}?code=C1`, { redirect: "manual" })
  assert.equal((await done).type, "success")
}

/** Sign in once through the CodeArts card with its own fake STS. */
async function signInCodeArts(client, opts) {
  const ca = await CodeArtsAuthPlugin({ client }, opts)
  const a = await ca.auth.methods[0].authorize()
  const done = a.callback()
  const port = new URL(a.url).searchParams.get("port")
  await fetch(`http://127.0.0.1:${port}${x.REDIRECT_PATH}?code=C1`, { redirect: "manual" })
  assert.equal((await done).type, "success")
}

test("two accounts: removing one OfficeAce record does not bring it back when the other is listed", async () => {
  for (const restart of [false, true]) {
    oa.seenProviderAccounts.clear()
    oa.renewalGates.clear()
    oa.refreshLineages.clear()
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codearts-two-"))
    const ledgerPath = path.join(dir, "checkins.json")
    const { client, store } = storeClient()
    const urnA = "iam::d1:user:hwA"
    const urnB = "iam::d1:user:hwB"
    const a = oneShotSts(urnA, "A")
    const b = oneShotSts(urnB, "B")
    const oaA = oneShotSts(urnA, "OA")
    const oaB = oneShotSts(urnB, "OB")
    await signInCodeArts(client, { fetch: a.fetcher, ledgerPath })
    await signInCodeArts(client, { fetch: b.fetcher, ledgerPath })
    await signInOfficeAce(client, { fetch: oaA.fetcher, ledgerPath })
    await signInOfficeAce(client, { fetch: oaB.fetcher, ledgerPath })
    const keyOf = (provider, urn) => `${provider}#${oa.accountKeySuffix(urn)}`
    assert.ok(store.has(keyOf("officeace", urnA)) && store.has(keyOf("codearts", urnA)))
    assert.ok(store.has(keyOf("officeace", urnB)) && store.has(keyOf("codearts", urnB)))

    // the user removes A's OfficeAce record; B stays
    store.delete(keyOf("officeace", urnA))
    if (restart) {
      oa.seenProviderAccounts.clear()
      oa.renewalGates.clear()
      oa.refreshLineages.clear()
    }

    // the officeace provider is listed with B's account: A is not in it
    const of = await OfficeAceAuthPlugin({ client }, { fetch: oaB.fetcher, ledgerPath })
    await of.provider.models({ models: {} }, { auth: store.get(keyOf("officeace", urnB)) })

    // A's CodeArts record renews — the removed OfficeAce record must stay gone
    const ca2 = await CodeArtsAuthPlugin({ client }, { fetch: a.fetcher, ledgerPath })
    await ca2.auth.refresh(store.get(keyOf("codearts", urnA)))
    assert.equal(store.has(keyOf("officeace", urnA)), false, `officeace A must stay removed (restart=${restart})`)
  }
})

test("a removed OfficeAce record is not written back when the first renewal comes before any listing", async () => {
  oa.seenProviderAccounts.clear()
  oa.renewalGates.clear()
  oa.refreshLineages.clear()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codearts-nolist-"))
  const ledgerPath = path.join(dir, "checkins.json")
  const { client, store } = storeClient()
  const urn = "iam::d1:user:hwNoList"
  const caSts = oneShotSts(urn, "CA")
  const oaSts = oneShotSts(urn, "OA")
  await signInCodeArts(client, { fetch: caSts.fetcher, ledgerPath })
  await signInOfficeAce(client, { fetch: oaSts.fetcher, ledgerPath })
  const codeartsKey = `codearts#${oa.accountKeySuffix(urn)}`
  const officeaceKey = `officeace#${oa.accountKeySuffix(urn)}`
  assert.ok(store.has(codeartsKey) && store.has(officeaceKey))
  store.delete(officeaceKey)

  // magpie restarts; a usage refresh and then a renewal come before any catalog listing
  oa.seenProviderAccounts.clear()
  oa.renewalGates.clear()
  oa.refreshLineages.clear()
  const ca2 = await CodeArtsAuthPlugin({ client }, { fetch: caSts.fetcher, ledgerPath })
  await ca2.auth.usage(async () => store.get(codeartsKey), {})
  await ca2.auth.refresh(store.get(codeartsKey))
  assert.equal(store.has(officeaceKey), false, "no listing yet: nothing may be written back")
})

// ---- a record that was listed or used still must not come back -------------
//
// The usual removal: the provider listed or used the account in this process,
// then the user removes it — no restart. The push must never write it back.

async function twoAccountsSignedIn(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `codearts-${tag}-`))
  const ledgerPath = path.join(dir, "checkins.json")
  const { client, store } = storeClient()
  const urnA = "iam::d1:user:hwA"
  const urnB = "iam::d1:user:hwB"
  const a = oneShotSts(urnA, "A")
  const b = oneShotSts(urnB, "B")
  const oaA = oneShotSts(urnA, "OA")
  const oaB = oneShotSts(urnB, "OB")
  await signInCodeArts(client, { fetch: a.fetcher, ledgerPath })
  await signInCodeArts(client, { fetch: b.fetcher, ledgerPath })
  await signInOfficeAce(client, { fetch: oaA.fetcher, ledgerPath })
  await signInOfficeAce(client, { fetch: oaB.fetcher, ledgerPath })
  const keyOf = (provider, urn) => `${provider}#${oa.accountKeySuffix(urn)}`
  return { client, store, ledgerPath, a, b, oaA, oaB, keyOf, urnA, urnB }
}

test("a removed OfficeAce record is not written back after its models hook listed it", async () => {
  oa.seenProviderAccounts.clear()
  oa.renewalGates.clear()
  oa.refreshLineages.clear()
  const { client, store, ledgerPath, a, b, keyOf, urnA, urnB } = await twoAccountsSignedIn("models")
  const of = await OfficeAceAuthPlugin({ client }, { fetch: b.fetcher, ledgerPath })
  // both accounts were listed in this process
  await of.provider.models({ models: {} }, { auth: store.get(keyOf("officeace", urnA)) })
  await of.provider.models({ models: {} }, { auth: store.get(keyOf("officeace", urnB)) })
  // the user removes A; the provider is listed again with B only
  store.delete(keyOf("officeace", urnA))
  await of.provider.models({ models: {} }, { auth: store.get(keyOf("officeace", urnB)) })
  // A's CodeArts record renews, no restart in between
  const ca2 = await CodeArtsAuthPlugin({ client }, { fetch: a.fetcher, ledgerPath })
  await ca2.auth.refresh(store.get(keyOf("codearts", urnA)))
  assert.equal(store.has(keyOf("officeace", urnA)), false, "a listed-but-removed record must stay removed")
})

test("a removed OfficeAce record is not written back after its loader used it", async () => {
  oa.seenProviderAccounts.clear()
  oa.renewalGates.clear()
  oa.refreshLineages.clear()
  const { client, store, ledgerPath, a, b, keyOf, urnA, urnB } = await twoAccountsSignedIn("loader")
  const of = await OfficeAceAuthPlugin({ client }, { fetch: b.fetcher, ledgerPath })
  // both accounts went through the loader (a request)
  await of.auth.loader(async () => store.get(keyOf("officeace", urnA)))
  await of.auth.loader(async () => store.get(keyOf("officeace", urnB)))
  store.delete(keyOf("officeace", urnA))
  const ca2 = await CodeArtsAuthPlugin({ client }, { fetch: a.fetcher, ledgerPath })
  await ca2.auth.refresh(store.get(keyOf("codearts", urnA)))
  assert.equal(store.has(keyOf("officeace", urnA)), false, "a used-but-removed record must stay removed")
})

test("a removed OfficeAce record is not written back when no restart separates the removal from the renewal", async () => {
  oa.seenProviderAccounts.clear()
  oa.renewalGates.clear()
  oa.refreshLineages.clear()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codearts-oneremove-"))
  const ledgerPath = path.join(dir, "checkins.json")
  const { client, store } = storeClient()
  const urn = "iam::d1:user:hwOne"
  const caSts = oneShotSts(urn, "CA")
  const oaSts = oneShotSts(urn, "OA")
  await signInCodeArts(client, { fetch: caSts.fetcher, ledgerPath })
  await signInOfficeAce(client, { fetch: oaSts.fetcher, ledgerPath })
  const keyOf = (provider) => `${provider}#${oa.accountKeySuffix(urn)}`
  const of = await OfficeAceAuthPlugin({ client }, { fetch: oaSts.fetcher, ledgerPath })
  await of.provider.models({ models: {} }, { auth: store.get(keyOf("officeace")) })
  store.delete(keyOf("officeace"))
  // no restart, and no listing between the removal and the renewal
  const ca2 = await CodeArtsAuthPlugin({ client }, { fetch: caSts.fetcher, ledgerPath })
  await ca2.auth.refresh(store.get(keyOf("codearts")))
  assert.equal(store.has(keyOf("officeace")), false, "a single removed record must stay removed without a restart")
})

// plugins#930: a streamed reply folded into one for a client that asked for
// it whole. Two calls with their own ids at one index are two calls, not
// one with {"a"}{"b"} arguments; fragments with no id, or the same id, go on
// with the open call.
test("folding a stream keeps two ids at one index as two calls", () => {
  const ev = (call) => ({ id: "c1", model: "GLM-5.2", choices: [{ index: 0, delta: { tool_calls: [call] }, finish_reason: null }] })
  const A = { index: 0, id: "call_fixture_A", type: "function", function: { name: "fixture_alpha", arguments: '{"key":"A"}' } }
  const B = (index) => ({ index, id: "call_fixture_B", type: "function", function: { name: "fixture_beta", arguments: '{"key":"B"}' } })
  const fold = (calls) => x.completionFromChunks([...calls.map(ev), { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }])
    .choices[0].message.tool_calls.map((c) => [c.id, c.function.name, c.function.arguments])
  const both = [["call_fixture_A", "fixture_alpha", '{"key":"A"}'], ["call_fixture_B", "fixture_beta", '{"key":"B"}']]
  assert.deepEqual(fold([A, B(0)]), both)
  assert.deepEqual(fold([A, B(1)]), both)
  assert.deepEqual(fold([
    { index: 0, id: "call_fixture_A", type: "function", function: { name: "fixture_alpha", arguments: '{"ke' } },
    { index: 0, function: { arguments: 'y":' } },
    { index: 0, id: "call_fixture_A", function: { arguments: '"A"}' } },
  ]), [["call_fixture_A", "fixture_alpha", '{"key":"A"}']])
})

// ---- the international station and the CodeArts Agent sign-in (#998) -------

const INTL = "https://snap-access.ap-southeast-1.myhuaweicloud.com"
const intlCred = { access_key_id: "IAK", secret_access_key: "ISK", security_token: "IST", domain_id: "dom1", station: "international", source: x.IDE_SOURCE, session_id: "s1" }

test("the international snap-access host is signed; lookalikes and other regions are not", () => {
  assert.equal(x.isSignedHostUrl(`${INTL}/snap-manager/v1/statistics/plugin`), true)
  assert.equal(x.isSignedHostUrl(`${INTL}/snap-manager/v1/statistics/plugin`, intlCred), true)
  for (const other of [
    "https://snap-access.ap-southeast-1.myhuaweicloud.com.evil.com/api",
    "https://evil-snap-access.ap-southeast-1.myhuaweicloud.com/api",
    "https://snap-access.ap-southeast-2.myhuaweicloud.com/api",
    "https://snap-access.ap-southeast-3.myhuaweicloud.com/api",
    "https://snap-access.af-south-1.myhuaweicloud.com/api",
    "https://console-intl.huaweicloud.com/devcloud/",
    "http://snap-access.ap-southeast-1.myhuaweicloud.com/api",
    "https://snap-access.ap-southeast-1.myhuaweicloud.com:8443/api",
  ]) {
    assert.equal(x.isSignedHostUrl(other), false, other)
    assert.equal(x.isSignedHostUrl(other, intlCred), false, other)
  }
})

test("a credential is signed only for its own station's hosts", async () => {
  // international: not the mainland's snap-access, nor opengw
  for (const url of [CHAT_URL, x.BENEFIT_CLAIM_URL, x.OPENGW_GATEWAY_CONFIG_URL]) {
    assert.equal(x.isSignedHostUrl(url, intlCred), false, url)
    await assert.rejects(x.signFor(intlCred, "GET", url, new Uint8Array()), /refusing to sign/)
  }
  // mainland (no station said): not the international host
  assert.equal(x.isSignedHostUrl(`${INTL}/api/v2/chat/completions`, signedCred), false)
  await assert.rejects(x.signFor(signedCred, "GET", `${INTL}/x`, new Uint8Array()), /refusing to sign a request to snap-access\.ap-southeast-1/)
  const ok = await x.signFor(intlCred, "GET", `${INTL}/x`, new Uint8Array())
  assert.match(ok.get("authorization"), /^SDK-HMAC-SHA256 Access=IAK,/)
})

test("onStation takes the plugin's mainland snap URLs to the credential's station, and nothing else", () => {
  assert.equal(x.onStation(x.SNAP_STATISTICS_URL, intlCred), `${INTL}/snap-manager/v1/statistics/plugin`)
  assert.equal(x.onStation(CHAT_URL, intlCred), `${INTL}/api/v2/chat/completions`)
  assert.equal(x.onStation(CHAT_URL, signedCred), CHAT_URL)
  // a lookalike stays itself (and is then refused)
  const look = "https://snap-access.cn-north-4.myhuaweicloud.com.evil.com/api"
  assert.equal(x.onStation(look, intlCred), look)
  assert.equal(x.onStation(x.BENEFIT_CLAIM_URL, intlCred), x.BENEFIT_CLAIM_URL)
  assert.equal(x.chatBaseOf(intlCred), `${INTL}/api/v2`)
  assert.equal(x.chatBaseOf(signedCred), x.CHAT_API_BASE)
  assert.equal(x.stationOf({ station: "elsewhere" }), x.STATIONS.mainland)
})

// The issue's own statistics/plugin answer, as the international host gave it.
const intlStatistics = {
  metrics: [
    { name: "usageDataChatMessages", value: -1, usage_token_num: 0, package_token_amount: 0, show: false },
    { name: "usageTokenChatMessages", value: 0, usage_token_num: 131, package_token_amount: 5000000, show: true },
  ],
  start_date: "2026-11-11",
  end_date: "2026-12-12",
  package: {
    spec_code: "codearts.agent.trial",
    status: "normal",
    package_name_en: "Free",
    package_name_cn: "体验版",
    package_url: "https://console-intl.huaweicloud.com/devcloud/?region=ap-southeast-1&locale=zh-cn#/change-new/apply?",
    is_token_package: true,
    is_credit_package: false,
  },
  is_teadmin: true,
  is_white_list: false,
}

test("usageFromStatistics: a token package is a token window, used of package_token_amount, to end_date", () => {
  const u = x.usageFromStatistics(intlStatistics, undefined, { station: x.STATIONS.international, batches: [] })
  assert.equal(u.plan, "Free")
  assert.equal(u.signIn, "renewed")
  assert.equal(u.error, undefined)
  assert.equal(u.windows.length, 1)
  const [w] = u.windows
  assert.equal(w.name, "Tokens")
  assert.equal(w.amount, 131)
  assert.equal(w.limit, 5000000)
  assert.equal(w.unit, "tokens")
  assert.equal(w.display, "131 / 5.0M")
  assert.ok(Math.abs(w.used - 0.00262) < 1e-9)
  assert.equal(w.resetsAt, "2026-12-11T16:00:00.000Z")
  assert.equal(w.span, 31 * 86400)
  assert.equal(w.aside, undefined, "the token allowance gates the account")
  // the mainland names the same plan in Chinese
  assert.equal(x.usageFromStatistics(intlStatistics, undefined, { batches: [] }).plan, "体验版")
  // not a token package: no token window
  const credit = { ...intlStatistics, package: { ...intlStatistics.package, is_token_package: false } }
  assert.equal(x.usageFromStatistics(credit, undefined, { batches: [] }).windows.length, 0)
  // a spent allowance is 100%
  const spent = { ...intlStatistics, metrics: [{ name: "usageTokenChatMessages", usage_token_num: 6e6, package_token_amount: 5e6 }] }
  assert.equal(x.usageFromStatistics(spent, undefined, { station: x.STATIONS.international, batches: [] }).windows[0].used, 100)
})

// One statement, finalized: Bun keeps a file open while a statement lives.
function sqlRun(db, sql, ...params) {
  const stmt = db.prepare(sql)
  try {
    stmt.run(...params)
  } finally {
    stmt.finalize?.()
  }
}

// A state.vscdb as the CodeArts Agent writes it, in a folder of the test's own.
async function ideFixture({ value, wal = false, raw } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codearts-ide-test-"))
  test.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, "state.vscdb")
  if (raw !== undefined) {
    fs.writeFileSync(file, raw)
    return { file, dir }
  }
  const db = await x.openSqlite(file)
  if (wal) db.exec("PRAGMA journal_mode=WAL")
  db.exec("CREATE TABLE IF NOT EXISTS ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)")
  sqlRun(db, "INSERT INTO ItemTable (key, value) VALUES (?, ?)", "workbench.other", "{}")
  if (value !== undefined) sqlRun(db, "INSERT INTO ItemTable (key, value) VALUES (?, ?)", x.IDE_STATE_KEY, value)
  // with WAL the connection stays open, so the row is still only in the -wal
  if (!wal) db.close()
  return { file, dir, db }
}

const ideValue = (origin, { asString = false } = {}) => JSON.stringify({ userInfoKey: { originData: asString ? JSON.stringify(origin) : origin, other: 1 } })
const ideOrigin = (over = {}) => ({
  accessKey: "IDEAK1", secretKey: "IDESECRET1", securityToken: "IDETOKEN1", domainId: "dom1",
  expiresAt: Date.parse("2030-01-01T00:00:00Z"), loginType: "codearts", stationType: "international", ...over,
})
const SECRETS = /IDEAK|IDESECRET|IDETOKEN/

test("ideStatePath: each system's own place for the CodeArts Agent's state.vscdb", () => {
  assert.equal(
    x.ideStatePath("win32", { APPDATA: "C:\\Users\\a\\AppData\\Roaming" }, "C:\\Users\\a"),
    "C:\\Users\\a\\AppData\\Roaming\\codearts-agent\\User\\globalStorage\\state.vscdb",
  )
  assert.equal(x.ideStatePath("win32", {}, "C:\\Users\\a"), "C:\\Users\\a\\AppData\\Roaming\\codearts-agent\\User\\globalStorage\\state.vscdb")
  assert.equal(x.ideStatePath("darwin", { XDG_CONFIG_HOME: "/x" }, "/Users/a"), "/Users/a/Library/Application Support/codearts-agent/User/globalStorage/state.vscdb")
  assert.equal(x.ideStatePath("linux", {}, "/home/a"), "/home/a/.config/codearts-agent/User/globalStorage/state.vscdb")
  assert.equal(x.ideStatePath("linux", { XDG_CONFIG_HOME: "/xdg" }, "/home/a"), "/xdg/codearts-agent/User/globalStorage/state.vscdb")
  assert.equal(x.ideStatePath("linux", { XDG_CONFIG_HOME: "rel" }, "/home/a"), "/home/a/.config/codearts-agent/User/globalStorage/state.vscdb")
  assert.equal(x.ideStatePath("linux", {}, ""), "")
  assert.equal(x.ideStatePath("win32", {}, ""), "")
})

test("ideStatePath on this system is where this system keeps it", () => {
  const got = x.ideStatePath()
  if (process.platform === "win32") {
    assert.equal(got, path.join(process.env.APPDATA, "codearts-agent", "User", "globalStorage", "state.vscdb"))
  } else if (process.platform === "darwin") {
    assert.equal(got, path.join(os.homedir(), "Library", "Application Support", "codearts-agent", "User", "globalStorage", "state.vscdb"))
  } else {
    const xdg = process.env.XDG_CONFIG_HOME
    const base = xdg && path.isAbsolute(xdg) ? xdg : path.join(os.homedir(), ".config")
    assert.equal(got, path.join(base, "codearts-agent", "User", "globalStorage", "state.vscdb"))
  }
})

test("readIdeCredential reads the IDE's sign-in from a copy, never touching its file", async () => {
  for (const asString of [false, true]) {
    const { file, dir } = await ideFixture({ value: ideValue(ideOrigin(), { asString }) })
    const before = fs.readFileSync(file)
    const mtime = fs.statSync(file).mtimeMs
    const r = await x.readIdeCredential(file)
    assert.deepEqual(r.cred, {
      access_key_id: "IDEAK1", secret_access_key: "IDESECRET1", security_token: "IDETOKEN1",
      expires_at: "2030-01-01T00:00:00.000Z", domain_id: "dom1", station: "international", source: x.IDE_SOURCE,
    })
    assert.deepEqual(fs.readFileSync(file), before, "the IDE's file is unchanged")
    assert.equal(fs.statSync(file).mtimeMs, mtime)
    assert.deepEqual(fs.readdirSync(dir), ["state.vscdb"], "no journal, -wal or -shm made beside it")
  }
  // a value stored as bytes, and a mainland one (no stationType)
  const { file } = await ideFixture({ value: Buffer.from(ideValue(ideOrigin({ stationType: undefined, expiresAt: "2030-01-01T00:00:00Z" }))) })
  const r = await x.readIdeCredential(file)
  assert.equal(r.cred.station, "mainland")
  assert.equal(r.cred.expires_at, "2030-01-01T00:00:00.000Z")
})

test("readIdeCredential leaves no copy of the sign-in behind, read or not", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "codearts-ide-tmp-"))
  test.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const good = await x.readIdeCredential((await ideFixture({ value: ideValue(ideOrigin()) })).file, { tmp })
  assert.equal(good.cred?.access_key_id, "IDEAK1", good.reason)
  await x.readIdeCredential((await ideFixture({ raw: "not a database" })).file, { tmp })
  await x.readIdeCredential((await ideFixture({})).file, { tmp })
  assert.deepEqual(fs.readdirSync(tmp), [])
})

test("readIdeCredential reads a row still in the IDE's write-ahead log", async () => {
  const { file, db } = await ideFixture({ value: ideValue(ideOrigin()), wal: true })
  try {
    assert.ok(fs.existsSync(`${file}-wal`))
    const r = await x.readIdeCredential(file)
    assert.equal(r.cred?.access_key_id, "IDEAK1")
  } finally {
    db.close()
  }
})

test("readIdeCredential reads while the IDE holds its database locked: it reads a copy, never the IDE's file", async () => {
  const { file } = await ideFixture({ value: ideValue(ideOrigin()) })
  const ide = await x.openSqlite(file)
  try {
    ide.exec("BEGIN EXCLUSIVE")
    const r = await x.readIdeCredential(file)
    assert.equal(r.cred?.access_key_id, "IDEAK1", r.reason)
  } finally {
    ide.exec("ROLLBACK")
    ide.close()
  }
})

function assertNoIdeCredential(result) {
  assert.equal(result.cred, undefined)
  assert.equal(typeof result.reason, "string")
  assert.ok(result.reason.length > 0)
  assert.doesNotMatch(result.reason, SECRETS)
}

test("readIdeCredential: missing file is marked as missing", async () => {
  const result = await x.readIdeCredential(path.join(ledgerDir, "missing.vscdb"))
  assertNoIdeCredential(result)
  assert.equal(result.missing, true)
})

for (const [name, makePath] of [
  ["no path", () => ""],
  ["not sqlite", async () => (await ideFixture({ raw: "IDEAK1 IDESECRET1 garbage" })).file],
  ["empty file", async () => (await ideFixture({ raw: "" })).file],
  ["half-written file", async () => {
    const { file } = await ideFixture({ value: ideValue(ideOrigin()) })
    const whole = fs.readFileSync(file)
    return (await ideFixture({ raw: whole.subarray(0, Math.floor(whole.length / 2)) })).file
  }],
  ["a folder", async () => (await ideFixture({ value: ideValue(ideOrigin()) })).dir],
  ["no row", async () => (await ideFixture()).file],
  ["not json", async () => (await ideFixture({ value: '{"userInfoKey": IDEAK1' })).file],
  ["no token", async () => (await ideFixture({ value: ideValue(ideOrigin({ securityToken: "" })) })).file],
  ["no secret", async () => (await ideFixture({ value: ideValue(ideOrigin({ secretKey: undefined })) })).file],
  ["no domain", async () => (await ideFixture({ value: ideValue(ideOrigin({ domainId: "" })) })).file],
  ["signed out", async () => (await ideFixture({ value: JSON.stringify({ userInfoKey: {} }) })).file],
]) {
  test(`readIdeCredential: ${name} returns a reason without secrets`, async () => {
    assertNoIdeCredential(await x.readIdeCredential(await makePath()))
  })
}

test("readIdeCredential: unknown station is named in the reason", async () => {
  const { file } = await ideFixture({ value: ideValue(ideOrigin({ stationType: "mars" })) })
  const result = await x.readIdeCredential(file)
  assertNoIdeCredential(result)
  assert.match(result.reason, /mars/)
})

test("readIdeCredential: unreadable file returns a read error", {
  skip: process.platform === "win32" || process.getuid?.() === 0,
}, async () => {
  const { file } = await ideFixture({ value: ideValue(ideOrigin()) })
  fs.chmodSync(file, 0o000)
  try {
    const result = await x.readIdeCredential(file)
    assertNoIdeCredential(result)
    assert.match(result.reason, /could not be read/)
  } finally {
    fs.chmodSync(file, 0o600)
  }
})

test("the CodeArts Agent sign-in is offered only while its state file is there", async () => {
  // The Desktop's store is pinned to a place that is not there: this test
  // counts the IDE's method alone, on every machine.
  const noDesktop = { desktopStateDir: path.join(os.tmpdir(), `no-desktop-${process.pid}`) }
  const none = await CodeArtsAuthPlugin({ client: {} }, { ...noDesktop, ideStateFile: path.join(os.tmpdir(), `no-ide-${process.pid}`, "state.vscdb") })
  assert.equal(none.auth.methods.length, 2)
  assert.match(none.auth.methods[1].label, /International/)
  const { file } = await ideFixture({ value: ideValue(ideOrigin()) })
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { ...noDesktop, ideStateFile: file })
  assert.equal(plugin.auth.methods.length, 3)
  assert.equal(plugin.auth.methods[0].label, "Sign in with Huawei Cloud", "the browser one keeps its place")
  assert.match(plugin.auth.methods[2].label, /International/)
  assert.equal(plugin.auth.methods[1].type, "oauth")
  assert.match(plugin.auth.methods[1].label, /CodeArts Agent/)
  fs.rmSync(file)
  assert.equal(plugin.auth.methods.length, 2, "read again each time")
})

async function ideSignIn(plugin) {
  const flow = await plugin.auth.methods[1].authorize()
  assert.equal(flow.url, "")
  assert.equal(flow.method, "auto")
  return flow.callback()
}

test("signing in from the CodeArts Agent: checked with its station, the account its domainId", async () => {
  const { file } = await ideFixture({ value: ideValue(ideOrigin()) })
  const calls = []
  const fetcher = async (url, init) => {
    calls.push({ url: String(url), auth: new Headers(init?.headers).get("authorization") })
    return new Response(JSON.stringify({ domain_id: "dom1", user_id: "u1", user_name: "alice" }), { status: 200 })
  }
  const plugin = await CodeArtsAuthPlugin({ client: { auth: { set: async () => assert.fail("nothing is written") } } }, { fetch: fetcher, ideStateFile: file })
  const r = await ideSignIn(plugin)
  assert.equal(r.type, "success", r.error)
  assert.equal(r.accountId, "dom1")
  assert.equal(r.uid, "dom1")
  // a host keeps an OAuth sign-in only when "refresh" is in the result (#998)
  assert.ok("refresh" in r, "kept by the host")
  assert.equal(r.refresh, "", "no refresh token: renewed from the IDE's file")
  assert.equal(r.expires, Date.parse("2030-01-01T00:00:00Z"))
  const cred = JSON.parse(r.access)
  assert.equal(cred.station, "international")
  assert.equal(cred.source, x.IDE_SOURCE)
  assert.equal(cred.user_name, "alice")
  assert.match(cred.session_id, /^[0-9a-f]{32}$/)
  assert.deepEqual(calls.map((c) => c.url), [`${INTL}/snap-manager/v1/current/user`])
  assert.match(calls[0].auth, /^SDK-HMAC-SHA256 Access=IDEAK1,/)
})

test("signing in from the CodeArts Agent fails, without a secret, when there is nothing good to sign in with", async () => {
  // turned away by the station
  {
    const { file } = await ideFixture({ value: ideValue(ideOrigin()) })
    const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: async () => new Response('{"error_code":"APIG.0301"}', { status: 401 }), ideStateFile: file })
    const r = await ideSignIn(plugin)
    assert.equal(r.type, "failed")
    assert.match(r.error, /401/)
    assert.doesNotMatch(r.error, SECRETS)
  }
  // expired: not even asked
  {
    const { file } = await ideFixture({ value: ideValue(ideOrigin({ expiresAt: Date.parse("2020-01-01T00:00:00Z") })) })
    const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: async () => assert.fail("no request"), ideStateFile: file })
    const r = await ideSignIn(plugin)
    assert.equal(r.type, "failed")
    assert.match(r.error, /expired/)
  }
  // gone between the listing and the sign-in
  {
    const { file } = await ideFixture({ value: ideValue(ideOrigin()) })
    const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: async () => assert.fail("no request"), ideStateFile: file })
    const flow = await plugin.auth.methods[1].authorize()
    fs.rmSync(file)
    const r = await flow.callback()
    assert.equal(r.type, "failed")
    assert.doesNotMatch(r.error, SECRETS)
  }
  // a vendor that can't be reached still signs in (the check is for a refusal)
  {
    const { file } = await ideFixture({ value: ideValue(ideOrigin()) })
    const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: async () => { throw new Error("offline") }, ideStateFile: file })
    assert.equal((await ideSignIn(plugin)).type, "success")
  }
})

test("an IDE sign-in is renewed by reading the IDE's file again, never by STS", async () => {
  const fx = await ideFixture({ value: ideValue(ideOrigin()) })
  const fetcher = async (url) => {
    assert.notEqual(String(url), x.STS_TOKEN_ENDPOINT, "no STS for an IDE sign-in")
    return new Response("{}", { status: 200 })
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher, ideStateFile: fx.file })
  const signed = await ideSignIn(plugin)
  const cred = JSON.parse(signed.access)
  const auth = { type: "oauth", access: signed.access, expires: signed.expires, accountId: signed.accountId }
  // the IDE hasn't renewed yet: for now, not for good
  const unchanged = await plugin.auth.refresh(auth).then(() => null, (e) => e)
  assert.ok(unchanged, "an unchanged file is no renewal")
  assert.notEqual(unchanged.signIn, "expired")
  assert.equal(x.isPermanentRefreshFailure(unchanged), false)
  assert.doesNotMatch(unchanged.message, SECRETS)
  // the IDE renewed: the new triple, the same account and session
  await rewriteIde(fx.file, ideValue(ideOrigin({ accessKey: "IDEAK2", securityToken: "IDETOKEN2", expiresAt: Date.parse("2031-01-01T00:00:00Z") })))
  const r = await plugin.auth.refresh(auth)
  const next = JSON.parse(r.access)
  assert.equal(next.access_key_id, "IDEAK2")
  assert.equal(next.security_token, "IDETOKEN2")
  assert.equal(next.session_id, cred.session_id)
  assert.equal(next.source, x.IDE_SOURCE)
  assert.equal(r.expires, Date.parse("2031-01-01T00:00:00Z"))
  assert.equal(r.uid, "dom1")
  assert.equal(r.refresh, undefined)
  // another account in the IDE now, or the file gone: for now, never for good
  await rewriteIde(fx.file, ideValue(ideOrigin({ accessKey: "IDEAK3", domainId: "dom2" })))
  const other = await plugin.auth.refresh({ ...auth, access: r.access }).then(() => null, (e) => e)
  assert.match(other?.message ?? "", /another account/)
  assert.notEqual(other.signIn, "expired")
  fs.rmSync(fx.file)
  const gone = await plugin.auth.refresh({ ...auth, access: r.access }).then(() => null, (e) => e)
  assert.ok(gone)
  assert.notEqual(gone.signIn, "expired")
  assert.doesNotMatch(gone.message, SECRETS)
})

// The IDE writes its file again: a new state.vscdb in the same place.
async function rewriteIde(file, value) {
  const db = await x.openSqlite(file)
  sqlRun(db, "INSERT INTO ItemTable (key, value) VALUES (?, ?)", x.IDE_STATE_KEY, value)
  db.close()
  // each rewrite strictly later than the one before: two within one
  // millisecond would otherwise share an mtime
  lastIdeWrite = Math.max(Date.now() + 5000, lastIdeWrite + 1000)
  const t = new Date(lastIdeWrite)
  fs.utimesSync(file, t, t)
}
let lastIdeWrite = 0

test("the IDE's file rewritten in one clock tick, at the same size, is read again", async () => {
  const fx = await ideFixture({ value: ideValue(ideOrigin()) })
  // a clock that gives every write the same time
  const t = new Date(2000000000000)
  fs.utimesSync(fx.file, t, t)
  const before = fs.statSync(fx.file)
  const read = x.ideReader(fx.file)
  assert.equal((await read()).cred?.access_key_id, "IDEAK1")
  // the same file, the same time: no read
  assert.equal((await read()).cred?.access_key_id, "IDEAK1")
  // the IDE writes a key of the same length into the same page
  const db = await x.openSqlite(fx.file)
  sqlRun(db, "INSERT INTO ItemTable (key, value) VALUES (?, ?)", x.IDE_STATE_KEY, ideValue(ideOrigin({ accessKey: "IDEAK2" })))
  db.close()
  fs.utimesSync(fx.file, t, t)
  const after = fs.statSync(fx.file)
  assert.equal(after.size, before.size)
  assert.equal(after.mtimeMs, before.mtimeMs)
  assert.equal(after.ino, before.ino)
  assert.equal((await read()).cred?.access_key_id, "IDEAK2")
  // a file that can't be read is unknown, never the last read
  fs.rmSync(fx.file)
  assert.equal((await read()).cred, undefined)
})

test("the IDE's write-ahead log rewritten in one clock tick is read again", async () => {
  const first = await ideFixture({ value: ideValue(ideOrigin()), wal: true })
  const second = await ideFixture({ value: ideValue(ideOrigin({ accessKey: "IDEAK2" })), wal: true })
  try {
    const t = new Date(2000000000000)
    fs.utimesSync(first.file, t, t)
    fs.utimesSync(`${first.file}-wal`, t, t)
    const mainBefore = fs.readFileSync(first.file)
    const walBefore = fs.statSync(`${first.file}-wal`)
    const read = x.ideReader(first.file)
    assert.equal((await read()).cred?.access_key_id, "IDEAK1")

    fs.copyFileSync(`${second.file}-wal`, `${first.file}-wal`)
    fs.utimesSync(`${first.file}-wal`, walBefore.atime, walBefore.mtime)
    assert.deepEqual(fs.readFileSync(first.file), mainBefore, "the main database is unchanged")
    assert.equal(fs.statSync(`${first.file}-wal`).size, walBefore.size)
    assert.equal(fs.statSync(`${first.file}-wal`).mtimeMs, walBefore.mtimeMs)
    assert.equal((await read()).cred?.access_key_id, "IDEAK2")
  } finally {
    first.db.close()
    second.db.close()
  }
})

test("an international account chats, reads and renews on its own station only", async () => {
  const fx = await ideFixture({ value: ideValue(ideOrigin()) })
  const urls = []
  let chats = 0
  const fetcher = async (url, init) => {
    const u = String(url)
    urls.push(u)
    assert.ok(u.startsWith(`${INTL}/`), `only the international host: ${u}`)
    if (u.endsWith("/current/user")) return new Response("{}", { status: 200 })
    if (u.endsWith("/chat/completions")) {
      chats++
      const auth = new Headers(init.headers).get("authorization")
      // the first goes with a credential the vendor calls expired
      if (chats === 1) return new Response(JSON.stringify({ error_code: "APIG.0602", error_msg: "the security token has expired" }), { status: 400 })
      assert.match(auth, /Access=IDEAK2,/)
      // the station's own shape of stop: a list (#998)
      assert.deepEqual(JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body)).stop, ["zzz"])
      return sseResponse(okStream)
    }
    if (u.includes("/statistics/plugin")) return new Response(JSON.stringify(intlStatistics), { status: 200 })
    return new Response('{"error_code":"APIG.0101"}', { status: 404 })
  }
  const sets = []
  const plugin = await CodeArtsAuthPlugin({ client: { auth: { set: async (o) => sets.push(o) } } }, { fetch: fetcher, ideStateFile: fx.file })
  const signed = await ideSignIn(plugin)
  const auth = { type: "oauth", access: signed.access, expires: signed.expires, accountId: signed.accountId }
  const loaded = await plugin.auth.loader(async () => auth)
  assert.equal(loaded.baseURL, `${INTL}/api/v2`)
  await rewriteIde(fx.file, ideValue(ideOrigin({ accessKey: "IDEAK2", securityToken: "IDETOKEN2" })))
  // the config's mainland `api` is taken to the account's station
  const res = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [], stream: true, stop: "zzz" }))
  assert.equal(res.status, 200)
  assert.equal(chats, 2)
  assert.equal(JSON.parse(sets.at(-1).body.access).access_key_id, "IDEAK2")
  // opengw is no host of this account
  const refused = await loaded.fetch(x.OPENGW_GATEWAY_CONFIG_URL, { method: "GET" })
  assert.equal(refused.status, 400)

  const usage = await plugin.auth.usage(async () => auth)
  assert.equal(usage.plan, "Free")
  assert.equal(usage.windows.length, 1)
  assert.equal(usage.windows[0].limit, 5000000)
  assert.equal(usage.user, undefined, "a hw/id name is no name")
  // its models: whatever the station answers, nothing asked of opengw
  await plugin.provider.models({ models: {} }, { auth })
  const checkin = await plugin.auth.checkin(async () => auth)
  assert.equal(checkin.outcome, "inactive")
  assert.ok(!urls.some((u) => u.includes("opengw") || u.includes("cn-north-4")))
})

test("a mainland account's loader keeps the mainland chat base", async () => {
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: async () => sseResponse(okStream) })
  const loaded = await plugin.auth.loader(async () => makeAuth(await makeCred()))
  assert.equal(loaded.baseURL, x.CHAT_API_BASE)
})

// ---- the CodeArts Desktop on this machine -----------------------------------

// The Desktop's store: Electron's safeStorage. `Local State` holds the
// DPAPI-sealed AES key, `secretStorage\*.enc` the base64 of
// `v10` + nonce(12) + AES-256-GCM ciphertext and tag. The tests build the
// same shapes with a key of their own, and replace the DPAPI step, so they
// run on any system (the real one is Windows-only).

const DESKTOP_SECRETS = /DESKAK|DESKSECRET|DESKTOKEN/
const desktopKey = Buffer.from("0123456789abcdef0123456789abcdef")

/** The Desktop's `Local State`: the sealed key, DPAPI-shaped. */
function desktopLocalState(key = desktopKey) {
  return JSON.stringify({ os_crypt: { encrypted_key: Buffer.concat([Buffer.from("DPAPI"), key]).toString("base64") } })
}

/** One `secretStorage\*.enc`: the base64 of the v10 blob holding `session`. */
function desktopEnc(session, key = desktopKey) {
  const nonce = Buffer.from("123456789012")
  const cipher = createCipheriv("aes-256-gcm", key, nonce)
  const body = Buffer.concat([cipher.update(JSON.stringify({ session })), cipher.final()])
  const blob = Buffer.concat([Buffer.from("v10"), nonce, body, cipher.getAuthTag()])
  return blob.toString("base64")
}

/** A Desktop store on disk: `Local State` and one `.enc` holding `session`. */
async function desktopFixture({ session, key = desktopKey, name = "s.enc", extra = {} } = {}) {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "codearts-desktop-"))
  await fs.promises.mkdir(path.join(dir, "secretStorage"), { recursive: true })
  await fs.promises.writeFile(path.join(dir, "Local State"), desktopLocalState(key))
  await fs.promises.writeFile(path.join(dir, "secretStorage", name), desktopEnc(session, key))
  for (const [file, body] of Object.entries(extra)) {
    await fs.promises.writeFile(path.join(dir, file), body)
  }
  return dir
}

const desktopSession = (over = {}) => ({
  accessKey: "DESKAK1", secretKey: "DESKSECRET1", securityToken: "DESKTOKEN1",
  domainId: "dom1", expiresAt: Date.parse("2030-01-01T00:00:00Z"), stationType: "HC", ...over,
})

/** The DPAPI step, replaced: the fixture's own key, whatever was sealed. */
const desktopUnprotect = async () => desktopKey

test("desktopStateDir: the Desktop's own place, and nowhere else but Windows", () => {
  assert.equal(
    x.desktopStateDir("win32", { APPDATA: "C:\\Users\\a\\AppData\\Roaming" }, "C:\\Users\\a"),
    "C:\\Users\\a\\AppData\\Roaming\\codearts",
  )
  assert.equal(x.desktopStateDir("win32", {}, "C:\\Users\\a"), "C:\\Users\\a\\AppData\\Roaming\\codearts")
  assert.equal(x.desktopStateDir("win32", {}, ""), "")
  // the store's key is DPAPI's: the other systems' is not read here
  assert.equal(x.desktopStateDir("darwin", {}, "/Users/a"), "")
  assert.equal(x.desktopStateDir("linux", { XDG_CONFIG_HOME: "/x" }, "/home/a"), "")
})

test("desktopStationOf: HC is the mainland station, the IDE's own words read too", () => {
  assert.equal(x.desktopStationOf("HC").id, "mainland")
  assert.equal(x.desktopStationOf("hc").id, "mainland")
  assert.equal(x.desktopStationOf("international").id, "international")
  assert.equal(x.desktopStationOf(undefined).id, "mainland")
  assert.equal(x.desktopStationOf("mars"), null)
})

test("desktopCredentialFromSession: the Desktop's session is the STS triple, its account and its expiry", () => {
  const got = x.desktopCredentialFromSession({ session: desktopSession() })
  assert.deepEqual(got.cred, {
    access_key_id: "DESKAK1", secret_access_key: "DESKSECRET1", security_token: "DESKTOKEN1",
    expires_at: "2030-01-01T00:00:00.000Z", domain_id: "dom1", station: "mainland", source: x.DESKTOP_SOURCE,
  })
  // the refresh token the Desktop holds is deliberately not taken: spending it
  // would sign the Desktop itself out
  assert.equal(got.cred.refresh_token, undefined)
  assert.equal(x.desktopCredentialFromSession({ session: desktopSession({ securityToken: "" }) }).cred, undefined)
  assert.equal(x.desktopCredentialFromSession({ session: desktopSession({ secretKey: undefined }) }).cred, undefined)
  assert.equal(x.desktopCredentialFromSession({ session: desktopSession({ domainId: "" }) }).cred, undefined)
  assert.equal(x.desktopCredentialFromSession({}).cred, undefined)
  const unknown = x.desktopCredentialFromSession({ session: desktopSession({ stationType: "mars" }) })
  assert.equal(unknown.cred, undefined)
  assert.match(unknown.reason, /mars/)
})

test("readDesktopCredential reads the Desktop's sign-in, and never writes to its store", async () => {
  const dir = await desktopFixture({ session: desktopSession() })
  const before = fs.readFileSync(path.join(dir, "secretStorage", "s.enc"))
  const r = await x.readDesktopCredential(dir, { unprotect: desktopUnprotect })
  assert.equal(r.cred.access_key_id, "DESKAK1")
  assert.equal(r.cred.source, x.DESKTOP_SOURCE)
  assert.deepEqual(fs.readFileSync(path.join(dir, "secretStorage", "s.enc")), before, "the Desktop's file is unchanged")
  assert.deepEqual(fs.readdirSync(path.join(dir, "secretStorage")), ["s.enc"], "nothing written beside it")
})

test("readDesktopCredential: missing, unreadable, half-written or empty is unknown, and says no secret", async () => {
  const cases = []
  cases.push(["missing", await x.readDesktopCredential(path.join(os.tmpdir(), `no-desktop-${process.pid}`), { unprotect: desktopUnprotect })])
  cases.push(["no dir", await x.readDesktopCredential("", { unprotect: desktopUnprotect })])
  const noState = await fs.promises.mkdtemp(path.join(os.tmpdir(), "codearts-desktop-"))
  cases.push(["no Local State", await x.readDesktopCredential(noState, { unprotect: desktopUnprotect })])
  const badState = await desktopFixture({ session: desktopSession(), extra: { "Local State": "not json" } })
  cases.push(["bad Local State", await x.readDesktopCredential(badState, { unprotect: desktopUnprotect })])
  const notDpapi = await desktopFixture({ session: desktopSession(), extra: { "Local State": JSON.stringify({ os_crypt: { encrypted_key: "AAAA" } }) } })
  cases.push(["not DPAPI", await x.readDesktopCredential(notDpapi, { unprotect: desktopUnprotect })])
  const dpapiFails = await desktopFixture({ session: desktopSession() })
  cases.push(["DPAPI fails", await x.readDesktopCredential(dpapiFails, { unprotect: async () => { throw new Error("no") } })])
  const wrongKey = await desktopFixture({ session: desktopSession() })
  cases.push(["wrong key", await x.readDesktopCredential(wrongKey, { unprotect: async () => Buffer.from("ffffffffffffffffffffffffffffffff") })])
  const notABlob = await desktopFixture({ session: desktopSession() })
  fs.writeFileSync(path.join(notABlob, "secretStorage", "s.enc"), "AAAA")
  cases.push(["not a blob", await x.readDesktopCredential(notABlob, { unprotect: desktopUnprotect })])
  const half = await desktopFixture({ session: desktopSession() })
  const whole = fs.readFileSync(path.join(half, "secretStorage", "s.enc"))
  fs.writeFileSync(path.join(half, "secretStorage", "s.enc"), whole.subarray(0, Math.floor(whole.length / 2)))
  cases.push(["half-written", await x.readDesktopCredential(half, { unprotect: desktopUnprotect })])
  const noSession = await desktopFixture({ session: {}, name: "empty.enc" })
  cases.push(["no session", await x.readDesktopCredential(noSession, { unprotect: desktopUnprotect })])
  for (const [name, r] of cases) {
    assert.equal(r.cred, undefined, name)
    assert.equal(typeof r.reason, "string", name)
    assert.ok(r.reason.length > 0, name)
    assert.doesNotMatch(r.reason, DESKTOP_SECRETS, name)
  }
  assert.equal(cases[0][1].missing, true)
})

test("readDesktopCredential takes the store the Desktop wrote last", async () => {
  const dir = await desktopFixture({ session: desktopSession() })
  // Two stores: the Desktop's own entry is the one it rewrites when it
  // renews, so the newer file wins. The times are set, not the write order.
  fs.writeFileSync(
    path.join(dir, "secretStorage", "older.enc"),
    desktopEnc(desktopSession({ accessKey: "DESKAK0", expiresAt: Date.parse("2031-01-01T00:00:00Z") })),
  )
  const at = (file, seconds) => {
    const t = new Date(seconds * 1000)
    fs.utimesSync(file, t, t)
  }
  at(path.join(dir, "secretStorage", "s.enc"), 1000)
  at(path.join(dir, "secretStorage", "older.enc"), 2000)
  const r = await x.readDesktopCredential(dir, { unprotect: desktopUnprotect })
  assert.equal(r.cred.access_key_id, "DESKAK0", "the one written last wins")
})

test("readDesktopCredential skips a store that holds no credential, and reads on", async () => {
  const dir = await desktopFixture({ session: desktopSession() })
  // A file that is not a session store at all, written last.
  fs.writeFileSync(path.join(dir, "secretStorage", "other.enc"), "AAAA")
  const at = (file, seconds) => {
    const t = new Date(seconds * 1000)
    fs.utimesSync(file, t, t)
  }
  at(path.join(dir, "secretStorage", "other.enc"), 2000)
  at(path.join(dir, "secretStorage", "s.enc"), 1000)
  const r = await x.readDesktopCredential(dir, { unprotect: desktopUnprotect })
  assert.equal(r.cred.access_key_id, "DESKAK1", "the session is still found")
})

test("the order of the stores is by write time, not by expiry: a store with no expiry is read like any other", async () => {
  const dir = await desktopFixture({ session: desktopSession({ expiresAt: undefined }) })
  // A second store, with an expiry, written before the one without: the one
  // written last wins, and an expiry is no part of the order (nothing in it
  // can come out as NaN).
  fs.writeFileSync(
    path.join(dir, "secretStorage", "dated.enc"),
    desktopEnc(desktopSession({ accessKey: "DESKAK9", expiresAt: Date.parse("2031-01-01T00:00:00Z") })),
  )
  const at = (file, seconds) => {
    const t = new Date(seconds * 1000)
    fs.utimesSync(file, t, t)
  }
  at(path.join(dir, "secretStorage", "dated.enc"), 1000)
  at(path.join(dir, "secretStorage", "s.enc"), 2000)
  const r = await x.readDesktopCredential(dir, { unprotect: desktopUnprotect })
  assert.equal(r.cred.access_key_id, "DESKAK1", "the one written last wins, expiry or not")
  assert.equal(r.cred.expires_at, undefined, "a store with no expiry has none")
})

test("stores written in the same tick are ordered by their name, not by the directory's", async () => {
  const dir = await desktopFixture({ session: desktopSession() })
  // Two stores, the same write time: the name decides, so the order never
  // depends on how the directory lists them.
  fs.writeFileSync(path.join(dir, "secretStorage", "aaa.enc"), desktopEnc(desktopSession({ accessKey: "DESKAK8" })))
  const at = (file, seconds) => {
    const t = new Date(seconds * 1000)
    fs.utimesSync(file, t, t)
  }
  at(path.join(dir, "secretStorage", "s.enc"), 1000)
  at(path.join(dir, "secretStorage", "aaa.enc"), 1000)
  const r = await x.readDesktopCredential(dir, { unprotect: desktopUnprotect })
  assert.equal(r.cred.access_key_id, "DESKAK8", "the name that comes first wins")
})

test("the Desktop's sign-in is offered only while its store is there", async () => {
  // The IDE's state file is pinned to a place that is not there: what this
  // test counts is the Desktop's method alone, on every machine.
  const noIde = { ideStateFile: path.join(os.tmpdir(), `no-ide-${process.pid}`, "state.vscdb") }
  const none = await CodeArtsAuthPlugin({ client: {} }, { ...noIde, desktopStateDir: path.join(os.tmpdir(), `no-desktop-${process.pid}`) })
  assert.equal(none.auth.methods.length, 2, "no Desktop store, no Desktop method")
  // A folder that is there but holds no store is not a store: the Desktop's
  // own `Local State` and `secretStorage` are what say so.
  const empty = await fs.promises.mkdtemp(path.join(os.tmpdir(), "codearts-desktop-"))
  const bare = await CodeArtsAuthPlugin({ client: {} }, { ...noIde, desktopStateDir: empty })
  assert.equal(bare.auth.methods.length, 2, "an empty folder is not the Desktop's store")
  const dir = await desktopFixture({ session: desktopSession() })
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { ...noIde, desktopStateDir: dir })
  assert.equal(plugin.auth.methods.length, 3)
  assert.equal(plugin.auth.methods[0].label, "Sign in with Huawei Cloud", "the browser one keeps its place")
  assert.equal(plugin.auth.methods[1].label, "Sign in with Huawei Cloud (International)")
  assert.equal(plugin.auth.methods[2].label, "Use the CodeArts Desktop on this machine")
  assert.equal(plugin.auth.methods[2].type, "oauth")
  fs.rmSync(dir, { recursive: true, force: true })
  assert.equal(plugin.auth.methods.length, 2, "read again each time")
})

// The Desktop's method is found by its label: its place depends on whether
// the IDE's state file is there too, and this test is about the Desktop.
async function desktopSignIn(plugin) {
  const method = plugin.auth.methods.find((m) => m.label === "Use the CodeArts Desktop on this machine")
  assert.ok(method, "the Desktop's method is offered")
  const flow = await method.authorize()
  assert.equal(flow.url, "")
  assert.equal(flow.method, "auto")
  return flow.callback()
}

test("signing in from the CodeArts Desktop: checked with its station, the account its domainId", async () => {
  const dir = await desktopFixture({ session: desktopSession() })
  const calls = []
  const fetcher = async (url, init) => {
    calls.push({ url: String(url), auth: new Headers(init?.headers).get("authorization") })
    return new Response(JSON.stringify({ domain_id: "dom1", user_id: "u1", user_name: "alice" }), { status: 200 })
  }
  const plugin = await CodeArtsAuthPlugin({ client: { auth: { set: async () => assert.fail("nothing is written") } } }, { fetch: fetcher, desktopStateDir: dir, desktopUnprotect })
  const r = await desktopSignIn(plugin)
  assert.equal(r.type, "success", r.error)
  assert.equal(r.accountId, "dom1")
  assert.equal(r.uid, "dom1")
  // a host keeps an OAuth sign-in only when "refresh" is in the result (#998)
  assert.ok("refresh" in r, "kept by the host")
  assert.equal(r.refresh, "", "no refresh token: renewed from the Desktop's store")
  assert.equal(r.expires, Date.parse("2030-01-01T00:00:00Z"))
  const cred = JSON.parse(r.access)
  assert.equal(cred.station, "mainland")
  assert.equal(cred.source, x.DESKTOP_SOURCE)
  assert.equal(cred.user_name, "alice")
  assert.match(cred.session_id, /^[0-9a-f]{32}$/)
  assert.deepEqual(calls.map((c) => c.url), [`${x.SNAP_MODEL_BUILTIN_URL.replace("/v1/model/builtin", "")}/snap-manager/v1/current/user`])
  assert.match(calls[0].auth, /^SDK-HMAC-SHA256 Access=DESKAK1,/)
})

test("signing in from the CodeArts Desktop fails, without a secret, when there is nothing good to sign in with", async () => {
  // turned away by the station
  {
    const dir = await desktopFixture({ session: desktopSession() })
    const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: async () => new Response('{"error_code":"APIG.0301"}', { status: 401 }), desktopStateDir: dir, desktopUnprotect })
    const r = await desktopSignIn(plugin)
    assert.equal(r.type, "failed")
    assert.match(r.error, /401/)
    assert.doesNotMatch(r.error, DESKTOP_SECRETS)
  }
  // expired: not even asked
  {
    const dir = await desktopFixture({ session: desktopSession({ expiresAt: Date.parse("2020-01-01T00:00:00Z") }) })
    const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: async () => assert.fail("no request"), desktopStateDir: dir, desktopUnprotect })
    const r = await desktopSignIn(plugin)
    assert.equal(r.type, "failed")
    assert.match(r.error, /expired/)
  }
  // gone between the listing and the sign-in
  {
    const dir = await desktopFixture({ session: desktopSession() })
    const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: async () => assert.fail("no request"), desktopStateDir: dir, desktopUnprotect })
    const flow = await plugin.auth.methods.find((m) => m.label === "Use the CodeArts Desktop on this machine").authorize()
    fs.rmSync(dir, { recursive: true, force: true })
    const r = await flow.callback()
    assert.equal(r.type, "failed")
    assert.doesNotMatch(r.error, DESKTOP_SECRETS)
  }
  // a vendor that can't be reached still signs in (the check is for a refusal)
  {
    const dir = await desktopFixture({ session: desktopSession() })
    const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: async () => { throw new Error("offline") }, desktopStateDir: dir, desktopUnprotect })
    assert.equal((await desktopSignIn(plugin)).type, "success")
  }
})

test("a Desktop sign-in is renewed by reading the Desktop's files again, never by STS", async () => {
  const dir = await desktopFixture({ session: desktopSession() })
  const fetcher = async (url) => {
    assert.notEqual(String(url), x.STS_TOKEN_ENDPOINT, "no STS for a Desktop sign-in")
    return new Response("{}", { status: 200 })
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher, desktopStateDir: dir, desktopUnprotect })
  const signed = await desktopSignIn(plugin)
  const cred = JSON.parse(signed.access)
  const auth = { type: "oauth", access: signed.access, expires: signed.expires, accountId: signed.accountId }
  // the Desktop hasn't renewed yet: for now, not for good
  const unchanged = await plugin.auth.refresh(auth).then(() => null, (e) => e)
  assert.ok(unchanged, "an unchanged store is no renewal")
  assert.notEqual(unchanged.signIn, "expired")
  assert.equal(x.isPermanentRefreshFailure(unchanged), false)
  assert.doesNotMatch(unchanged.message, DESKTOP_SECRETS)
  // the Desktop renewed: the new triple, the same account and session
  fs.writeFileSync(path.join(dir, "secretStorage", "s.enc"), desktopEnc(desktopSession({ accessKey: "DESKAK2", securityToken: "DESKTOKEN2", expiresAt: Date.parse("2031-01-01T00:00:00Z") })))
  const r = await plugin.auth.refresh(auth)
  const next = JSON.parse(r.access)
  assert.equal(next.access_key_id, "DESKAK2")
  assert.equal(next.security_token, "DESKTOKEN2")
  assert.equal(next.session_id, cred.session_id)
  assert.equal(next.source, x.DESKTOP_SOURCE)
  assert.equal(r.expires, Date.parse("2031-01-01T00:00:00Z"))
  assert.equal(r.uid, "dom1")
  assert.equal(r.refresh, undefined)
  // another account in the Desktop now, or the store gone: for now, never for good
  fs.writeFileSync(path.join(dir, "secretStorage", "s.enc"), desktopEnc(desktopSession({ accessKey: "DESKAK3", domainId: "dom2" })))
  const other = await plugin.auth.refresh({ ...auth, access: r.access }).then(() => null, (e) => e)
  assert.match(other?.message ?? "", /another account/)
  assert.notEqual(other.signIn, "expired")
  fs.rmSync(path.join(dir, "secretStorage", "s.enc"))
  const gone = await plugin.auth.refresh({ ...auth, access: r.access }).then(() => null, (e) => e)
  assert.ok(gone)
  assert.notEqual(gone.signIn, "expired")
  assert.doesNotMatch(gone.message, DESKTOP_SECRETS)
})

test("the Desktop's store is read again only when it changed", async () => {
  const dir = await desktopFixture({ session: desktopSession() })
  // The unseal is counted: the store must not be opened again while nothing
  // in it changed (without the cache this test would stay green).
  let unsealed = 0
  const counted = async () => {
    unsealed++
    return desktopKey
  }
  const read = x.desktopReader(dir, { unprotect: counted })
  assert.equal((await read()).cred?.access_key_id, "DESKAK1")
  assert.equal(unsealed, 1, "the store is opened once")
  // the same bytes: no read again
  assert.equal((await read()).cred?.access_key_id, "DESKAK1")
  assert.equal(unsealed, 1, "an unchanged store is not opened again")
  // the Desktop wrote a new triple into the same file
  fs.writeFileSync(path.join(dir, "secretStorage", "s.enc"), desktopEnc(desktopSession({ accessKey: "DESKAK2" })))
  assert.equal((await read()).cred?.access_key_id, "DESKAK2")
  assert.equal(unsealed, 2, "the changed store is opened again")
  // a store that can't be read is unknown, never the last read
  fs.rmSync(path.join(dir, "secretStorage", "s.enc"))
  assert.equal((await read()).cred, undefined)
})

test("the Node branch's import is spelled at run time, so a Bun that loads this file as an entry point resolves it", async () => {
  // Bun resolves every import() in a file it loads as an entry point — which
  // is how magpie's plugin host runs plugins — and a Bun without node:sqlite
  // (1.3.9 answers `No such built-in module`) then fails the whole load with
  // `Could not resolve: "node:sqlite"`, before any of it runs: the IDE file
  // is opened with bun:sqlite above and the branch is never reached. A name
  // that is only a name at run time keeps Bun from resolving it, and Node,
  // the only engine that reaches the branch, resolves it all the same.
  const source = fs.readFileSync(new URL("./index.mjs", import.meta.url), "utf8")
  assert.doesNotMatch(
    source,
    /import\s*\(\s*["'`]node:sqlite["'`]\s*\)/,
    "a literal node:sqlite import fails the load on a Bun without it; build the name at run time",
  )
})

// ---- official per-request credits (usage.credit) ------------------------------

const creditTail = sse(
  { id: "c1", model: "GLM-5.2", choices: [{ index: 0, delta: { content: "你好" } }] },
  { id: "c1", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1709, completion_tokens: 7715, total_tokens: 9424, prompt_tokens_details: { cached_tokens: 0 } } },
  "[DONE]",
)

function creditBody(overrides = {}) {
  return JSON.stringify({
    code: 0,
    message: "ok",
    data: { id: "msg_x", type: "msg", creditCost: 0.52, promptTokenUsed: 1709, completionTokenUsed: 7715, cachedTokenUsed: 0, totalTokenUsed: 9424, requestCount: 1, ...overrides },
  })
}

const isCreditUrl = (u) => String(u).includes(x.SNAP_CREDIT_USAGE_PATH)

test("streamed chat carries the official creditCost in usage.credit, queried by the turn's own user-msg-id", async () => {
  const cred = await makeCred()
  const creditCalls = []
  let userMsgId = ""
  const fetcher = async (url, init = {}) => {
    if (isCreditUrl(url)) {
      creditCalls.push({ url: String(url), init })
      const q = new URL(String(url)).searchParams
      return new Response(q.get("id") === userMsgId ? creditBody() : JSON.stringify({ code: 0, data: null }), { status: 200 })
    }
    userMsgId = new Headers(init.headers).get("user-msg-id")
    return sseResponse(creditTail)
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher, officialCredit: true })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const res = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [{ role: "user", content: "hi" }], stream: true }))
  assert.equal(res.status, 200)
  const text = await res.text()
  const events = x.parseSseEvents(text)
  const usage = events.filter((ev) => ev.usage).at(-1).usage
  assert.equal(usage.credit, 0.52)
  assert.equal(usage.prompt_tokens, 1709)
  assert.ok(text.includes("[DONE]"))
  assert.match(text, /你好/)
  assert.match(userMsgId, /^msg_/)
  assert.ok(creditCalls.length >= 1)
  const ch = new Headers(creditCalls[0].init.headers)
  assert.equal(ch.get("Agent-Type"), "PromptCenter")
  assert.equal(ch.get("X-Language"), "zh-cn")
  assert.match(ch.get("authorization"), /^SDK-HMAC-SHA256 Access=AK,/)
  // Agent-Type is not part of SignedHeaders (APIG refuses it when signed)
  assert.equal(ch.get("authorization").includes("agent-type"), false)
  assert.equal(new URL(creditCalls[0].url).searchParams.get("type"), "msg")
})

test("content chunks stream out before the official credit read settles", async () => {
  const cred = await makeCred()
  let releaseCredit
  const gate = new Promise((resolve) => { releaseCredit = resolve })
  let sawContentBeforeRelease = false
  const fetcher = async (url) => {
    if (isCreditUrl(url)) {
      await gate
      return new Response(creditBody(), { status: 200 })
    }
    return sseResponse(creditTail)
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher, officialCredit: true })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const res = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [{ role: "user", content: "hi" }], stream: true }))
  const reader = res.body.getReader()
  const dec = new TextDecoder()
  let got = ""
  // Pull until the content chunk is in hand, without releasing the credit answer.
  for (let i = 0; i < 5 && !got.includes("你好"); i += 1) {
    const { done, value } = await reader.read()
    if (done) break
    got += dec.decode(value, { stream: true })
  }
  sawContentBeforeRelease = got.includes("你好")
  releaseCredit()
  const rest = await new Response(new ReadableStream({
    async pull(c) { const r = await reader.read(); if (r.done) c.close(); else c.enqueue(r.value) },
  })).text()
  assert.equal(sawContentBeforeRelease, true)
  assert.ok(x.parseSseEvents(got + rest).filter((ev) => ev.usage).at(-1).usage.credit === 0.52)
})

test("folded (non-stream) chat also gets usage.credit from the official read", async () => {
  const cred = await makeCred()
  let creditReads = 0
  const fetcher = async (url) => {
    if (isCreditUrl(url)) {
      creditReads += 1
      return new Response(creditBody(), { status: 200 })
    }
    return sseResponse(creditTail)
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher, officialCredit: true })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const res = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [{ role: "user", content: "hi" }], stream: false }))
  assert.equal(res.status, 200)
  const j = await res.json()
  assert.equal(j.usage.credit, 0.52)
  assert.equal(creditReads, 1)
})

test("official credit retries while the record is not billed yet, then stops", async () => {
  const cred = await makeCred()
  const stamps = []
  const fetcher = async (url) => {
    if (isCreditUrl(url)) {
      stamps.push(Date.now())
      return new Response(stamps.length < 3 ? JSON.stringify({ code: 0, data: { id: "msg_x", requestCount: 0 } }) : creditBody({ creditCost: 1.25 }), { status: 200 })
    }
    return sseResponse(creditTail)
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher, officialCredit: true, creditIntervalsMs: [25, 25] })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const res = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [{ role: "user", content: "hi" }], stream: true }))
  const usage = x.parseSseEvents(await res.text()).filter((ev) => ev.usage).at(-1).usage
  assert.equal(usage.credit, 1.25)
  assert.equal(stamps.length, 3)
  assert.ok(stamps[2] - stamps[0] >= 20)
})

test("an unreadable or slow official credit lookup never fails or drops a chat's reply", async () => {
  const cred = await makeCred()
  for (const mode of ["http500", "budget"]) {
    const slowFetcher = async (url, init = {}) => {
      if (isCreditUrl(url)) {
        if (mode === "http500") return new Response("no", { status: 500 })
        await new Promise((resolve) => {
          const t = setTimeout(resolve, 2_000)
          init.signal?.addEventListener("abort", () => { clearTimeout(t); resolve() }, { once: true })
        })
        if (init.signal?.aborted) throw new Error("aborted")
        return new Response(creditBody({ creditCost: 9.99 }), { status: 200 })
      }
      return sseResponse(creditTail)
    }
    const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: slowFetcher, officialCredit: true, creditBudgetMs: 120, creditIntervalsMs: [30] })
    const loaded = await plugin.auth.loader(async () => makeAuth(cred))
    const res = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [{ role: "user", content: "hi" }], stream: true }))
    assert.equal(res.status, 200)
    const text = await res.text()
    const usage = x.parseSseEvents(text).filter((ev) => ev.usage).at(-1).usage
    assert.equal("credit" in usage, false)
    assert.ok(text.includes("[DONE]") && text.includes("你好"))
  }
})

test("unless officialCredit is switched on, usage is left as it came and the credit endpoint is never asked", async () => {
  const cred = await makeCred()
  let creditCalls = 0
  const fetcher = async (url) => {
    if (isCreditUrl(url)) { creditCalls += 1; return new Response(creditBody(), { status: 200 }) }
    return sseResponse(creditTail)
  }
  const plugin = await CodeArtsAuthPlugin({ client: {} }, { fetch: fetcher })
  const loaded = await plugin.auth.loader(async () => makeAuth(cred))
  const res = await loaded.fetch(CHAT_URL, chatInit({ model: "GLM-5.2", messages: [{ role: "user", content: "hi" }], stream: true }))
  const usage = x.parseSseEvents(await res.text()).filter((ev) => ev.usage).at(-1).usage
  assert.equal("credit" in usage, false)
  assert.equal(creditCalls, 0)
})
