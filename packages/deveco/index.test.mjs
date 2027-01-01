import { describe, expect, test } from "bun:test"
import { mkdtemp, mkdir, writeFile, rm, readFile, readdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DevEcoCodePlugin, _internal } from "./index.mjs"

const { createPlugin, idFrom, freshId, sessionOf, openingOf, taskOf, modelsOf, agreementsAccepted, europeanTimezone, decodeJwt, suspensionOf, listenLoopback, ENDPOINTS, CLIENT_VERSION } = _internal
const STUDIO = ENDPOINTS.studio
const MAAS = `${STUDIO}/sse/codeGenie/maas/v2`

const b64url = (o) => Buffer.from(JSON.stringify(o)).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
const JWT = `${b64url({ alg: "HS256" })}.${b64url({ userId: "1234567", userName: "alice", exp: 1999999999 })}.sig`

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

// fakeStudio answers the endpoints DevEco Code calls, recording each call.
function fakeStudio(over = {}) {
  const calls = []
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input))
    const headers = new Headers(init.headers ?? {})
    calls.push({ url, init, headers })
    const route = `${init.method ?? "GET"} ${url.pathname}`
    if (over[route]) return over[route]({ url, init, headers, calls })
    switch (route) {
      case "GET /authrouter/auth/api/temptoken/check":
        return new Response(JWT, { status: 200 })
      case "GET /authrouter/auth/api/jwToken/check":
        return json(200, {
          status: true,
          userInfo: { accessToken: headers.get("refresh") === "true" ? "at-2" : "at-1", refreshToken: "rt", nationalCode: "cn ", realName: "true" },
        })
      case "GET /codeGenie/modelConfig":
        return json(200, MODEL_CONFIG)
      default:
        return json(200, { choices: [] })
    }
  }
  return { calls, fetchImpl }
}

const MODEL_CONFIG = {
  code: 200,
  body: {
    inner_models: [
      {
        protocol: "openai",
        group_name: "DeepSeek",
        group_name_cn: "深度求索",
        model_configs: [
          {
            id: 1,
            model_id: "deepseek-v4",
            thinking_mode: "on",
            input_modalities: ["text", "image", "sound"],
            context_window: 131072,
            output: "16384",
            tool_call_mode: "tool_calls",
            reasoning_effort: '{"level":["low","high"],"default":"high"}',
          },
          { id: 2, model_id: "old-model", thinking_mode: "off", tool_call_mode: "tool_calls" },
        ],
      },
      {
        protocol: "openai",
        group_name: "GLM",
        model_configs: [{ id: 3, model_id: "glm-lite", thinking_mode: "off", tool_call_mode: "xml", reasoning_effort: '["low"]' }],
        task_default_model_map: { blacklist: "old-model, gone" },
      },
    ],
  },
}

async function signIn(plugin, send) {
  const flow = await plugin.auth.methods[0].authorize({}, {})
  const u = new URL(flow.url)
  expect(u.origin + u.pathname).toBe(`${STUDIO}/console/DevEcoIDE/apply`)
  expect(u.searchParams.get("appid")).toBe("1008")
  const state = u.searchParams.get("code")
  expect(state).toMatch(/^[0-9a-f]{32}$/)
  const port = u.searchParams.get("port")
  const pending = flow.callback()
  const replies = await send(`http://127.0.0.1:${port}/callback`, state)
  return { result: await pending, replies }
}

const plugin = (studio, extra = {}) =>
  createPlugin({ fetchImpl: studio.fetchImpl, listen: () => listenLoopback([0]), accepted: async () => true, timezone: () => "Asia/Shanghai", ...extra })

describe("config", () => {
  test("declares the deveco provider with no invented models and keeps a configured one", async () => {
    const p = await DevEcoCodePlugin()
    const cfg = {}
    await p.config(cfg)
    expect(cfg.provider.deveco).toEqual({ name: "DevEco Code", npm: "@ai-sdk/openai-compatible", api: MAAS, models: {} })
    const mine = { provider: { deveco: { name: "Mine" } } }
    await p.config(mine)
    expect(mine.provider.deveco).toEqual({ name: "Mine" })
    expect(p.auth.provider).toBe("deveco")
    expect(p.provider.id).toBe("deveco")
  })
})

describe("sign-in", () => {
  test("a callback for another state is turned away, this one's is traded for the account", async () => {
    const studio = fakeStudio()
    const p = plugin(studio, { now: () => 1_000 })
    const { result, replies } = await signIn(p, async (url, state) => {
      const wrong = await fetch(`${url}?code=nope&tempToken=x&siteId=1`, { redirect: "manual" })
      // a form POST, as the login page may send it
      const right = await fetch(url, {
        method: "POST",
        redirect: "manual",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ code: state, tempToken: "tt-1&extra=1", siteId: "1" }).toString(),
      })
      return [wrong.status, right.status, right.headers.get("location")]
    })
    expect(replies).toEqual([400, 302, `${STUDIO}/console/DevEcoCode/loginSuccess`])
    expect(result).toEqual({ type: "success", access: "at-1", refresh: JWT, expires: 1_000 + 30 * 60 * 1000, accountId: "1234567", username: "alice" })
    const temp = studio.calls.find((c) => c.url.pathname.endsWith("/temptoken/check"))
    expect(Object.fromEntries(temp.url.searchParams)).toEqual({ tempToken: "tt-1", site: "CN", version: "1.0.0", appid: "1008" })
    expect(temp.headers.get("accept-language")).toBe("zh-CN")
    const check = studio.calls.find((c) => c.url.pathname.endsWith("/jwToken/check"))
    expect(check.headers.get("jwtToken")).toBe(JWT)
    expect(check.headers.get("refresh")).toBe("false")
  })

  const fails = async (studio, query, extra) => {
    const p = plugin(studio, extra)
    const { result, replies } = await signIn(p, async (url, state) => {
      const r = await fetch(`${url}?code=${state}&${query}`, { redirect: "manual" })
      return [r.status, r.headers.get("location")]
    })
    return { result, replies }
  }

  test("a cancel in the browser fails the sign-in", async () => {
    const { result, replies } = await fails(fakeStudio(), "quit=access_denied")
    expect(replies).toEqual([302, `${STUDIO}/console/DevEcoCode/loginFailed`])
    expect(result).toEqual({ type: "failed", error: "Sign-in cancelled in the browser" })
  })

  test("a site other than China fails, as DevEco Code serves only that one", async () => {
    const { result } = await fails(fakeStudio(), "tempToken=t&siteId=7")
    expect(result.type).toBe("failed")
    expect(result.error).toContain("mainland China")
  })

  test("an account without real-name verification or outside CN fails", async () => {
    const unverified = fakeStudio({
      "GET /authrouter/auth/api/jwToken/check": () => json(200, { status: true, userInfo: { accessToken: "a", nationalCode: "CN", realName: "false" } }),
    })
    expect((await fails(unverified, "tempToken=t&siteId=1")).result.error).toContain("real-name")
    const abroad = fakeStudio({
      "GET /authrouter/auth/api/jwToken/check": () => json(200, { status: true, userInfo: { accessToken: "a", nationalCode: "HK", realName: "true" } }),
    })
    expect((await fails(abroad, "tempToken=t&siteId=1")).result.error).toContain("mainland China")
  })

  test("a real-name check that says no is asked again with refresh, as DevEco Code asks", async () => {
    const studio = fakeStudio({
      "GET /authrouter/auth/api/jwToken/check": ({ headers }) =>
        headers.get("refresh") === "true"
          ? json(200, { status: true, userInfo: { accessToken: "fresh", nationalCode: "CN", realName: "true" } })
          : json(200, { status: true, userInfo: { accessToken: "stale", nationalCode: "CN", realName: "false" } }),
    })
    const { result } = await fails(studio, "tempToken=t&siteId=1")
    expect(result.type).toBe("success")
    expect(result.access).toBe("fresh")
  })

  test("a token exchange without a JWT fails", async () => {
    const studio = fakeStudio({ "GET /authrouter/auth/api/temptoken/check": () => new Response("<html>", { status: 200 }) })
    expect((await fails(studio, "tempToken=t&siteId=1")).result.error).toContain("no JWT")
  })

  test("no sign-in starts before DevEco Code's agreements are accepted", async () => {
    const p = plugin(fakeStudio(), { accepted: async () => false })
    await expect(p.auth.methods[0].authorize({}, {})).rejects.toThrow("product agreements")
    // DevEco Code's own sign-in writes no record: the command that does is named (plugins#2886)
    await expect(p.auth.methods[0].authorize({}, {})).rejects.toThrow("`deveco auth consent --accept`")
  })

  test("the agreement record is read from DevEco Code's state folder", async () => {
    const dir = await mkdtemp(join(tmpdir(), "deveco-"))
    const home = join(dir, "h")
    // every path the plugin reads is written down, so the test can hold that
    // it read nothing outside its own folder. Without a home, the studio
    // cache folder on Windows is the real %LOCALAPPDATA%\Huawei of this
    // machine (studioCaches), which the test must not walk.
    const seen = []
    const read = async (path, encoding) => {
      seen.push(path)
      return readFile(path, encoding)
    }
    const list = async (path) => {
      seen.push(path)
      return readdir(path)
    }
    try {
      expect(await agreementsAccepted({ env: { XDG_STATE_HOME: dir }, home, read, list })).toBe(false)
      await mkdir(join(dir, "deveco"))
      await writeFile(join(dir, "deveco", "product-agreement.json"), "{half")
      expect(await agreementsAccepted({ env: { XDG_STATE_HOME: dir }, home, read, list })).toBe(false)
      await writeFile(join(dir, "deveco", "product-agreement.json"), JSON.stringify({ version: "1", acceptedAt: 1 }))
      expect(await agreementsAccepted({ env: { XDG_STATE_HOME: dir }, home, read, list })).toBe(true)
      await mkdir(join(dir, "h", ".local", "state", "deveco"), { recursive: true })
      await writeFile(join(dir, "h", ".local", "state", "deveco", "product-agreement.json"), JSON.stringify({ version: "1" }))
      expect(await agreementsAccepted({ env: {}, home, read, list })).toBe(true)
      // the real machine was not read: every path the plugin touched is
      // inside this test's own folder
      expect(seen.filter((path) => !path.startsWith(dir))).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  // 煮酒: the sign-in never opened. DevEco Studio signs the agreements
  // itself and writes no product-agreement.json; its DevEco Code keeps its
  // files in <Studio's system path>/deveco-code/v1.
  test("DevEco Code used inside DevEco Studio counts as agreed, on every system", async () => {
    const dir = await mkdtemp(join(tmpdir(), "deveco-"))
    try {
      const cases = [
        ["darwin", {}, join(dir, "Library", "Caches", "Huawei")],
        ["win32", { LOCALAPPDATA: join(dir, "Local") }, join(dir, "Local", "Huawei")],
        ["linux", {}, join(dir, ".cache", "Huawei")],
        ["linux", { XDG_CACHE_HOME: join(dir, "xc") }, join(dir, "xc", "Huawei")],
      ]
      for (const [platform, env, caches] of cases) {
        const ask = () => agreementsAccepted({ env: { XDG_STATE_HOME: join(dir, "none"), ...env }, home: dir, platform })
        expect(await ask()).toBe(false)
        // Studio installed, DevEco Code never opened in it
        await mkdir(join(caches, "DevEcoStudio6.0", "deveco-code", "v1"), { recursive: true })
        expect(await ask()).toBe(false)
        await writeFile(join(caches, "DevEcoStudio6.0", "deveco-code", "v1", "x"), "")
        expect(await ask()).toBe(true)
        await rm(caches, { recursive: true, force: true })
        // another product's folder under Huawei's isn't Studio
        await mkdir(join(caches, "Other", "deveco-code", "v1", "state"), { recursive: true })
        expect(await ask()).toBe(false)
        await rm(caches, { recursive: true, force: true })
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe("refresh", () => {
  test("renews the access token and keeps the JWT", async () => {
    const studio = fakeStudio()
    const p = plugin(studio, { now: () => 5_000 })
    const next = await p.auth.refresh({ type: "oauth", access: "at-1", refresh: JWT, expires: 0 })
    expect(next).toEqual({ access: "at-2", refresh: JWT, expires: 5_000 + 30 * 60 * 1000 })
    expect(studio.calls[0].headers.get("refresh")).toBe("true")
  })

  test("a JWT HUAWEI ID no longer takes is an ended sign-in, a server error is not", async () => {
    const ended = fakeStudio({ "GET /authrouter/auth/api/jwToken/check": () => json(200, { status: false }) })
    const e1 = await plugin(ended).auth.refresh({ type: "oauth", refresh: JWT }).catch((e) => e)
    expect(e1.signIn).toBe("expired")
    const down = fakeStudio({ "GET /authrouter/auth/api/jwToken/check": () => new Response("busy", { status: 503 }) })
    const e2 = await plugin(down).auth.refresh({ type: "oauth", refresh: JWT }).catch((e) => e)
    expect(e2.message).toContain("503")
    expect(e2.signIn).toBeUndefined()
  })
})

describe("models", () => {
  test("maps modelConfig as DevEco Code does and leaves out the excluded ids", () => {
    const rows = modelsOf(MODEL_CONFIG)
    expect(Object.keys(rows)).toEqual(["deepseek-v4", "glm-lite"])
    const ds = rows["deepseek-v4"]
    expect(ds.limit).toEqual({ context: 131072, output: 16384 })
    expect(ds.reasoning).toBe(true)
    expect(ds.tool_call).toBe(true)
    expect(ds.modalities.input).toEqual(["text", "image"])
    expect(ds.variants).toEqual({ low: { reasoningEffort: "low" }, high: { reasoningEffort: "high" } })
    expect(ds.options).toEqual({ reasoningEffort: "high" })
    expect(ds.family).toBe("深度求索")
    const glm = rows["glm-lite"]
    expect(glm.limit).toEqual({ context: 32768, output: 8192 })
    expect(glm.tool_call).toBe(false)
    expect(glm.variants).toBeUndefined()
    expect(() => modelsOf({ code: 500 })).toThrow("no model list")
  })

  test("asks with the account's token, and a refusal ends the sign-in", async () => {
    const studio = fakeStudio()
    const p = plugin(studio, { now: () => 0 })
    const auth = { type: "oauth", access: "at-1", refresh: JWT, expires: 60 * 60 * 1000 }
    const rows = await p.provider.models({ models: {} }, { auth })
    expect(Object.keys(rows)).toEqual(["deepseek-v4", "glm-lite"])
    const call = studio.calls.find((c) => c.url.pathname === "/codeGenie/modelConfig")
    expect(call.headers.get("Authorization")).toBe("Bearer at-1")
    expect(call.url.searchParams.get("pluginVersion")).toBe(`CLI.${CLIENT_VERSION}`)
    const refused = fakeStudio({ "GET /codeGenie/modelConfig": () => json(401, {}) })
    const e = await plugin(refused, { now: () => 0 }).provider.models({ models: {} }, { auth }).catch((x) => x)
    expect(e.signIn).toBe("expired")
    expect(await p.provider.models({ models: { kept: {} } }, {})).toEqual({ kept: {} })
  })
})

describe("chat", () => {
  const auth = { type: "oauth", access: "at-1", refresh: JWT, expires: 60 * 60 * 1000 }

  test("sends DevEco Code's headers, a reasoning model's thinking, and leaves the queue when the reply ends", async () => {
    const studio = fakeStudio({
      [`POST /sse/codeGenie/maas/v2/chat/completions`]: () => new Response("data: {}\n\ndata: [DONE]\n\n", { status: 200 }),
    })
    const p = plugin(studio, { now: () => 0 })
    await p.provider.models({ models: {} }, { auth })
    const loaded = await p.auth.loader(async () => auth)
    expect(loaded.baseURL).toBe(MAAS)
    const res = await loaded.fetch(`${MAAS}/chat/completions`, {
      method: "POST",
      headers: { authorization: "Bearer deveco-oauth", "x-session-affinity": "ses_1", "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ model: "deepseek-v4", stream: true, messages: [] }),
    })
    const sent = studio.calls.find((c) => c.url.pathname.endsWith("/chat/completions"))
    expect(sent.headers.get("authorization")).toBe("Bearer at-1")
    expect(sent.headers.get("Session-Id")).toBe(idFrom("ses", "ses_1"))
    expect(sent.headers.get("x-deveco-session")).toBe(idFrom("ses", "ses_1"))
    expect(sent.headers.get("x-session-affinity")).toBeNull()
    expect(sent.headers.get("x-deveco-agent")).toBeNull()
    expect(sent.headers.get("accept")).toBe("text/event-stream")
    expect(sent.headers.get("Chat-Id")).toMatch(/^[0-9a-f]{32}$/)
    expect(sent.headers.get("lang")).toBe("en")
    expect(sent.headers.get("User-Agent")).toBe(`deveco/${CLIENT_VERSION}`)
    expect(sent.headers.get("x-deveco-client")).toBe(`deveco-code@${CLIENT_VERSION}`)
    expect(sent.headers.get("X-DevEco-Improvement-Enabled")).toBe("false")
    expect(JSON.parse(sent.init.body)).toEqual({ model: "deepseek-v4", stream: true, messages: [], thinking: { type: "enabled" }, reasoning_effort: "high" })
    // the queue is left only once the reply has been read
    expect(studio.calls.some((c) => c.url.pathname.endsWith("/exitSessionQueue"))).toBe(false)
    expect(await res.text()).toContain("[DONE]")
    await Promise.resolve()
    const exit = studio.calls.find((c) => c.url.pathname.endsWith("/exitSessionQueue"))
    expect(exit.url.searchParams.get("modelId")).toBe("deepseek-v4")
    expect(exit.headers.get("Chat-Id")).toBe(sent.headers.get("Chat-Id"))
    expect(exit.headers.get("x-deveco-task")).toBe(sent.headers.get("x-deveco-task"))
    expect(exit.headers.get("Session-Id")).toBe(sent.headers.get("Session-Id"))
    expect(exit.headers.get("authorization")).toBe("Bearer at-1")

    // the same session keeps its Chat-Id; a non-streamed call goes to no-stream
    await loaded.fetch(`${MAAS}/chat/completions`, {
      method: "POST",
      headers: { "x-session-affinity": "ses_1" },
      body: JSON.stringify({ model: "glm-lite", messages: [] }),
    })
    const second = studio.calls.filter((c) => c.url.pathname.includes("chat/completions")).at(-1)
    expect(second.url.pathname).toBe("/sse/codeGenie/maas/v2/no-stream/chat/completions")
    expect(second.headers.get("accept")).toBe("application/json")
    expect(second.headers.get("Chat-Id")).toBe(sent.headers.get("Chat-Id"))
    expect(JSON.parse(second.init.body).thinking).toBeUndefined()
  })

  // plugins#2425, #2441, #2448: Huawei answers 400 "SSE request header
  // X-DevEco-Task is too long", then "Session-Id is too long", to anything
  // over 32 characters. DevEco Code 0.3.1 sends 30-character ids there.
  const SHAPE = (p) => new RegExp(`^${p}_[0-9a-f]{12}[0-9A-Za-z]{14}$`)
  const chatOnce = async (headers, messages = [{ role: "user", content: "hi" }], extra = {}) => {
    const studio = fakeStudio()
    const p = plugin(studio)
    const loaded = await p.auth.loader(async () => auth)
    await loaded.fetch(`${MAAS}/chat/completions`, { method: "POST", headers, body: JSON.stringify({ model: "m", stream: true, messages, ...extra }) })
    return studio.calls.find((c) => c.url.pathname.endsWith("/chat/completions")).headers
  }

  test("every id goes to Huawei in DevEco Code's 30-character shape, whatever the caller's session", async () => {
    const dsh = "session-0f7d9c2e-4b1a-4c3e-9d2f-8a6b5c4d3e2f"
    expect(dsh.length).toBe(44)
    for (const headers of [{}, { "x-session-affinity": dsh }, { "x-magpie-session": dsh }, { "x-deveco-session": "x".repeat(200) }, { "x-session-affinity": "ses_1" }]) {
      const sent = await chatOnce(headers)
      for (const k of ["Session-Id", "x-deveco-session", "x-deveco-task", "Chat-Id"]) expect(sent.get(k).length).toBeLessThanOrEqual(32)
      expect(sent.get("Session-Id")).toMatch(SHAPE("ses"))
      expect(sent.get("x-deveco-session")).toBe(sent.get("Session-Id"))
      expect(sent.get("x-deveco-task")).toMatch(SHAPE("msg"))
      expect(sent.get("x-session-affinity")).toBeNull()
    }
    // DevEco Code's own session is sent as it came
    const own = freshId("ses")
    expect((await chatOnce({ "x-deveco-session": own })).get("Session-Id")).toBe(own)
  })

  // #2467 (YOLOvsoar): the ids DevEco Code 0.3.1-stable really sent.
  test("DevEco Code 0.3.1-stable's real ids fit, and its session goes as it came", async () => {
    const session = "ses_d903c5b5effey0JRVEysH60QDT"
    const task = "msg_26fc2b2d3001tsvA8b9HM1tahK"
    expect([session.length, task.length]).toEqual([30, 30])
    const sent = await chatOnce({ "x-deveco-session": session, "x-deveco-task": task })
    expect(sent.get("Session-Id")).toBe(session)
    expect(sent.get("x-deveco-session")).toBe(session)
    expect(sent.get("x-deveco-task")).toMatch(SHAPE("msg"))
    for (const k of ["Session-Id", "x-deveco-session", "x-deveco-task"]) expect(sent.get(k).length).toBeLessThanOrEqual(32)
  })

  test("x-session-id maps to a stable Session-Id and is stripped before forwarding", async () => {
    const h1 = await chatOnce({ "x-session-id": "client-sess-42" })
    const h2 = await chatOnce({ "x-session-id": "client-sess-42" })
    expect(h1.get("Session-Id")).toBe(idFrom("ses", "client-sess-42"))
    expect(h2.get("Session-Id")).toBe(h1.get("Session-Id"))
    expect(h1.get("x-session-id")).toBeNull()
  })

  test("one conversation keeps one session; long ids are hashed, not cut into the same one", async () => {
    const a = "session-0f7d9c2e-4b1a-4c3e-9d2f-8a6b5c4d3e2f"
    const b = "session-0f7d9c2e-4b1a-4c3e-9d2f-8a6b5c4d3e30"
    expect(a.slice(0, 32)).toBe(b.slice(0, 32))
    const first = (await chatOnce({ "x-magpie-session": a })).get("Session-Id")
    expect((await chatOnce({ "x-magpie-session": a })).get("Session-Id")).toBe(first)
    expect((await chatOnce({ "x-magpie-session": b })).get("Session-Id")).not.toBe(first)
    expect(sessionOf(a)).toBe(first)
    // no session from the caller: a new one each call, as no conversation is named
    expect(sessionOf("")).not.toBe(sessionOf(""))
  })

  test("a conversation that names no session keeps one, by its opening", async () => {
    const opening = [{ role: "system", content: "You are a helper." }, { role: "user", content: "fix the build" }]
    const step1 = await chatOnce({}, opening)
    const step2 = await chatOnce({}, [...opening, { role: "assistant", tool_calls: [{ id: "c1" }] }, { role: "tool", content: "ok" }])
    const step3 = await chatOnce({}, [...opening, { role: "assistant", content: "done" }, { role: "user", content: "thanks" }])
    expect(step1.get("Session-Id")).toMatch(SHAPE("ses"))
    expect(step2.get("Session-Id")).toBe(step1.get("Session-Id"))
    expect(step3.get("Session-Id")).toBe(step1.get("Session-Id"))
    expect(step3.get("x-deveco-task")).not.toBe(step1.get("x-deveco-task"))
    // another conversation, or another account, is another session
    expect((await chatOnce({}, [opening[0], { role: "user", content: "write a test" }])).get("Session-Id")).not.toBe(step1.get("Session-Id"))
    expect(sessionOf(openingOf(opening, "other-jwt"))).not.toBe(step1.get("Session-Id"))
    // nothing to keep: no user message is a new session each call
    expect(openingOf([{ role: "system", content: "x" }], JWT)).toBe("")
    expect(openingOf(undefined, JWT)).toBe("")
    // a session the caller names still wins over the opening
    expect((await chatOnce({ "x-magpie-session": "s" }, opening)).get("Session-Id")).toBe(sessionOf("s"))
  })

  test("one plugin keeps one Chat-Id for a conversation that names no session", async () => {
    const studio = fakeStudio()
    const p = plugin(studio)
    const loaded = await p.auth.loader(async () => auth)
    const turn = [{ role: "user", content: "hi" }]
    for (const messages of [turn, [...turn, { role: "assistant", content: "yo" }, { role: "user", content: "more" }]]) {
      await loaded.fetch(`${MAAS}/chat/completions`, { method: "POST", headers: {}, body: JSON.stringify({ model: "m", stream: true, messages }) })
    }
    const ids = studio.calls.filter((c) => c.url.pathname.endsWith("/chat/completions")).map((c) => c.headers.get("Chat-Id"))
    expect(ids.length).toBe(2)
    expect(ids[1]).toBe(ids[0])
  })

  test("x-deveco-task is one per user message, kept across that turn's tool steps", async () => {
    const turn = [{ role: "user", content: "fix it" }]
    const step1 = (await chatOnce({ "x-magpie-session": "s" }, turn)).get("x-deveco-task")
    const step2 = (await chatOnce({ "x-magpie-session": "s" }, [...turn, { role: "assistant", tool_calls: [] }, { role: "tool", content: "ok" }])).get("x-deveco-task")
    expect(step2).toBe(step1)
    const next = (await chatOnce({ "x-magpie-session": "s" }, [...turn, { role: "assistant", content: "done" }, { role: "user", content: "thanks" }])).get("x-deveco-task")
    expect(next).not.toBe(step1)
    expect((await chatOnce({ "x-magpie-session": "other" }, turn)).get("x-deveco-task")).not.toBe(step1)
    expect(taskOf("s", undefined)).toMatch(SHAPE("msg"))
  })

  test("a non-streamed call asks for JSON, a streamed one for the event stream, whatever the caller asked", async () => {
    expect((await chatOnce({ accept: "text/event-stream" }, undefined, { stream: false })).get("accept")).toBe("application/json")
    expect((await chatOnce({ accept: "application/json" })).get("accept")).toBe("text/event-stream")
  })

  test("renews a due token before the call", async () => {
    const studio = fakeStudio()
    const p = plugin(studio, { now: () => 10 * 60 * 60 * 1000 })
    const loaded = await p.auth.loader(async () => auth)
    await loaded.fetch(`${MAAS}/chat/completions`, { method: "POST", body: JSON.stringify({ model: "m", stream: true }) })
    const sent = studio.calls.find((c) => c.url.pathname.endsWith("/chat/completions"))
    expect(sent.headers.get("authorization")).toBe("Bearer at-2")
  })

  test("a European time zone is refused before anything is sent, as DevEco Code refuses it", async () => {
    expect(europeanTimezone("Europe/Berlin")).toBe(true)
    expect(europeanTimezone("Asia/Tbilisi")).toBe(true)
    expect(europeanTimezone("Asia/Shanghai")).toBe(false)
    const studio = fakeStudio()
    const p = plugin(studio, { timezone: () => "Europe/Paris" })
    const loaded = await p.auth.loader(async () => auth)
    const res = await loaded.fetch(`${MAAS}/chat/completions`, { method: "POST", body: "{}" })
    expect(res.status).toBe(451)
    expect(studio.calls).toEqual([])
  })

  test("no account loads nothing", async () => {
    const p = plugin(fakeStudio())
    expect(await p.auth.loader(async () => undefined)).toEqual({})
  })
})

describe("usage", () => {
  const auth = { type: "oauth", access: "at-1", refresh: JWT, expires: 60 * 60 * 1000, username: "alice" }

  test("reads the credit balance", async () => {
    const studio = fakeStudio({
      "POST /codeGenie/credit/query": () => json(200, { code: 200, data: { availableCredit: "70", totalUsedCredit: 30, totalGrantedCredit: 100 } }),
    })
    const u = await plugin(studio, { now: () => 0 }).auth.usage(async () => auth)
    expect(u).toEqual({ windows: [{ name: "Credits", balance: 70, unit: "credits", display: "30 / 100 used · 70 left" }], user: "alice" })
    expect(studio.calls[0].headers.get("Content-Type")).toBe("application/json;charset=UTF-8")
  })

  test("falls back to the quota windows where credits are off", async () => {
    const studio = fakeStudio({
      "POST /codeGenie/credit/query": () => json(200, { code: 409 }),
      "POST /sse/codeGenie/queryUsageQuota": () =>
        json(200, {
          data: {
            userHourly: { enabled: true, nextResetTime: "2026-12-04T10:00:00Z", usage: { tokens: { total: 200, used: 50, remaining: 150 } } },
            userWeekly: { enabled: false },
          },
        }),
    })
    const u = await plugin(studio, { now: () => 0 }).auth.usage(async () => auth)
    expect(u.windows).toEqual([{ name: "Hourly", used: 25, amount: 50, limit: 200, resetsAt: "2026-12-04T10:00:00.000Z" }])
  })

  test("an unauthenticated answer ends the sign-in, other failures keep it", async () => {
    const refused = fakeStudio({ "POST /codeGenie/credit/query": () => json(200, { code: 401 }) })
    expect((await plugin(refused, { now: () => 0 }).auth.usage(async () => auth)).signIn).toBe("expired")
    const down = fakeStudio({ "POST /codeGenie/credit/query": () => json(500, { code: 500, message: "busy" }) })
    const u = await plugin(down, { now: () => 0 }).auth.usage(async () => auth)
    expect(u).toEqual({ error: "busy", windows: [], signIn: "kept" })
  })
})

test("decodeJwt reads the account from the JWT", () => {
  expect(decodeJwt(JWT).userName).toBe("alice")
  expect(decodeJwt("garbage")).toEqual({})
})

describe("chat refusals", () => {
  const auth = { type: "oauth", access: "at-1", refresh: JWT, expires: 60 * 60 * 1000 }
  const loader = (studio) => plugin(studio).auth.loader(async () => auth)
  const sent = async (studio, body) => {
    const l = await loader(studio)
    const res = await l.fetch(`${MAAS}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-session-affinity": "ses_refuse" },
      body: JSON.stringify(body),
    })
    await new Promise((r) => setTimeout(r, 0))
    return res
  }

  test("a body that names its status is answered with that status", async () => {
    const refused = { error: { message: "Model access forbidden.", type: "Forbidden", code: "403" } }
    const studio = fakeStudio({ "POST /sse/codeGenie/maas/v2/no-stream/chat/completions": () => json(200, refused) })
    const res = await sent(studio, { model: "deepseek-v4", stream: false, messages: [] })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual(refused)
    // the call's turn is over either way: DevEco Code leaves the queue on a refusal too
    expect(studio.calls.some((c) => c.url.pathname.endsWith("/exitSessionQueue"))).toBe(true)
  })

  test("UserSessionLimitExceeded is mapped to 429 in 200 JSON, SSE first frame, and direct 403 responses (plugins#2784)", async () => {
    const wrapped = { error: { message: "New session request rate exceeded. Please retry later.", type: "UserSessionLimitExceeded", code: "403" } }
    const s1 = fakeStudio({ "POST /sse/codeGenie/maas/v2/no-stream/chat/completions": () => json(200, wrapped) })
    const r1 = await sent(s1, { model: "deepseek-v4", stream: false, messages: [] })
    expect(r1.status).toBe(429)
    expect(await r1.json()).toEqual(wrapped)
    expect(s1.calls.some((c) => c.url.pathname.endsWith("/exitSessionQueue"))).toBe(true)

    const s2 = fakeStudio({
      "POST /sse/codeGenie/maas/v2/chat/completions": () =>
        new Response(`data: ${JSON.stringify(wrapped)}\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } }),
    })
    const r2 = await sent(s2, { model: "deepseek-v4", stream: true, messages: [] })
    expect(r2.status).toBe(429)
    expect(await r2.json()).toEqual(wrapped)
    expect(s2.calls.some((c) => c.url.pathname.endsWith("/exitSessionQueue"))).toBe(true)

    const flat = { message: "New session request rate exceeded. Please retry later.", type: "UserSessionLimitExceeded", code: "403" }
    const s3 = fakeStudio({
      "POST /sse/codeGenie/maas/v2/chat/completions": () =>
        new Response(JSON.stringify(flat), { status: 403, headers: { "content-type": "application/json", "retry-after": "5" } }),
    })
    const r3 = await sent(s3, { model: "deepseek-v4", stream: true, messages: [] })
    expect(r3.status).toBe(429)
    expect(r3.headers.get("retry-after")).toBe("5")
    expect(await r3.json()).toEqual(flat)
    expect(s3.calls.some((c) => c.url.pathname.endsWith("/exitSessionQueue"))).toBe(true)

    // Non-rate-limit HTTP 403 stays 403
    const other403 = { error: { message: "Forbidden", type: "Forbidden" } }
    const s4 = fakeStudio({ "POST /sse/codeGenie/maas/v2/chat/completions": () => json(403, other403) })
    const r4 = await sent(s4, { model: "deepseek-v4", stream: true, messages: [] })
    expect(r4.status).toBe(403)
    expect(await r4.json()).toEqual(other403)
  })

  test("a streamed call refused with JSON is answered with that status", async () => {
    const refused = { error: { message: "The model is currently under high demand.", type: "WaitingInLine", code: "429" } }
    const studio = fakeStudio({ "POST /sse/codeGenie/maas/v2/chat/completions": () => json(200, refused) })
    const res = await sent(studio, { model: "deepseek-v4", stream: true, messages: [] })
    expect(res.status).toBe(429)
    expect(await res.json()).toEqual(refused)
  })

  test("an answer is handed on as it came, its body intact", async () => {
    const answer = { id: "chatcmpl-1", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "hi" } }] }
    const studio = fakeStudio({ "POST /sse/codeGenie/maas/v2/no-stream/chat/completions": () => json(200, answer) })
    const res = await sent(studio, { model: "deepseek-v4", stream: false, messages: [] })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(answer)
  })

  test("a stream is handed on as it came", async () => {
    const studio = fakeStudio({ "POST /sse/codeGenie/maas/v2/chat/completions": () => new Response("data: {}\n\ndata: [DONE]\n\n", { status: 200, headers: { "content-type": "text/event-stream" } }) })
    const res = await sent(studio, { model: "deepseek-v4", stream: true, messages: [] })
    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toBe("text/event-stream")
    expect(await res.text()).toContain("[DONE]")
  })

  test("a stream whose first frame is a refusal is answered with that status", async () => {
    const refused = { error: { message: "The model is currently under high demand. You are now in position 2 of the queue.", type: "WaitingInLine", code: "429" } }
    const studio = fakeStudio({
      "POST /sse/codeGenie/maas/v2/chat/completions": () =>
        new Response(`data: ${JSON.stringify(refused)}\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } }),
    })
    const res = await sent(studio, { model: "deepseek-v4", stream: true, messages: [] })
    expect(res.status).toBe(429)
    expect((await res.json()).error.type).toBe("WaitingInLine")
    expect(studio.calls.some((c) => c.url.pathname.endsWith("/exitSessionQueue"))).toBe(true)
  })

  test("a first frame refused over CRLF is answered with that status", async () => {
    const refused = { error: { message: "The model is currently under high demand.", type: "WaitingInLine", code: "429" } }
    const studio = fakeStudio({
      "POST /sse/codeGenie/maas/v2/chat/completions": () =>
        // CRLF line endings, and the frame closed by a blank line: "\r\n\r\n\r\n"
        new Response(`data: ${JSON.stringify(refused)}\r\n\r\n\r\ndata: {"id":"late"}\r\n\r\n`, { status: 200, headers: { "content-type": "text/event-stream" } }),
    })
    const res = await sent(studio, { model: "deepseek-v4", stream: true, messages: [] })
    // read as a frame, not scanned past to PROBE_MAX and handed on as an answer
    expect(res.status).toBe(429)
    expect((await res.json()).error.type).toBe("WaitingInLine")
  })

  test("a stream that answers over CRLF keeps every frame", async () => {
    const frames = [
      `data: ${JSON.stringify({ id: "chunk-1", choices: [{ index: 0, delta: { content: "he" } }] })}\r\n\r\n`,
      `data: ${JSON.stringify({ id: "chunk-2", choices: [{ index: 0, delta: { content: "llo" } }] })}\r\n\r\n`,
      "data: [DONE]\r\n\r\n",
    ].join("")
    const studio = fakeStudio({
      "POST /sse/codeGenie/maas/v2/chat/completions": () => new Response(frames, { status: 200, headers: { "content-type": "text/event-stream" } }),
    })
    const res = await sent(studio, { model: "deepseek-v4", stream: true, messages: [] })
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).toContain("chunk-1")
    expect(text).toContain("chunk-2")
    expect(text).toContain("[DONE]")
  })

  test("a refusal cancels the rest of the stream it will not read", async () => {
    const refused = { error: { message: "The model is currently under high demand.", type: "WaitingInLine", code: "429" } }
    let cancelled = false
    const studio = fakeStudio({
      "POST /sse/codeGenie/maas/v2/chat/completions": () =>
        new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(refused)}\n\n`))
            },
            cancel() {
              cancelled = true
            },
          }),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        ),
    })
    const res = await sent(studio, { model: "deepseek-v4", stream: true, messages: [] })
    expect(res.status).toBe(429)
    // both branches of the tee are cancelled, so the body is closed at once
    await new Promise((r) => setTimeout(r, 10))
    expect(cancelled).toBe(true)
  })

  test("a stream that answers keeps every frame, the probed ones too", async () => {
    const frames = [
      `data: ${JSON.stringify({ id: "chunk-1", choices: [{ index: 0, delta: { content: "he" } }] })}\n\n`,
      `data: ${JSON.stringify({ id: "chunk-2", choices: [{ index: 0, delta: { content: "llo" } }] })}\n\n`,
      "data: [DONE]\n\n",
    ].join("")
    const studio = fakeStudio({
      "POST /sse/codeGenie/maas/v2/chat/completions": () => new Response(frames, { status: 200, headers: { "content-type": "text/event-stream" } }),
    })
    const res = await sent(studio, { model: "deepseek-v4", stream: true, messages: [] })
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).toContain("chunk-1")
    expect(text).toContain("chunk-2")
    expect(text).toContain("[DONE]")
  })

  const sseError = (text) => {
    const lines = text
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trim())
      .filter((p) => p && p !== "[DONE]")
    return JSON.parse(lines.at(-1)).error
  }

  test("HTTP 413 HTML is answered as 413 request_too_large, not context overflow", async () => {
    const html = "<html><head><title>413 Request Entity Too Large</title></head><body><center><h1>413 Request Entity Too Large</h1></center><hr><center>openresty</center></body></html>"
    const studio = fakeStudio({
      "POST /sse/codeGenie/maas/v2/no-stream/chat/completions": () => new Response(html, { status: 413, headers: { "content-type": "text/html" } }),
    })
    const res = await sent(studio, { model: "deepseek-v4", stream: false, messages: [] })
    expect(res.status).toBe(413)
    const body = await res.json()
    expect(body.error.type).toBe("request_too_large")
    expect(body.error.code).toBe("request_too_large")
    expect(body.error.message).toContain("HTTP 413: Request Entity Too Large")
    expect(body.error.message).not.toContain("context_length_exceeded")
    expect(studio.calls.some((c) => c.url.pathname.endsWith("/exitSessionQueue"))).toBe(true)
  })

  test("HTTP 413 with an empty body is answered as 413 request_too_large", async () => {
    const studio = fakeStudio({
      "POST /sse/codeGenie/maas/v2/no-stream/chat/completions": () => new Response("", { status: 413 }),
    })
    const res = await sent(studio, { model: "deepseek-v4", stream: false, messages: [] })
    expect(res.status).toBe(413)
    const body = await res.json()
    expect(body.error.type).toBe("request_too_large")
    expect(body.error.code).toBe("request_too_large")
  })

  test("a generic proxy 413 page keeps no CSS or duplicate error text", async () => {
    const html = `<html><head><title>Error</title><style>body { width: 35em; margin: 0 auto; font-family: Tahoma, Verdana, Arial, sans-serif; }</style></head><body><h1>An error occurred.</h1><p>An error occurred.</p></body></html>`
    const studio = fakeStudio({
      "POST /sse/codeGenie/maas/v2/no-stream/chat/completions": () => new Response(html, { status: 413, headers: { "content-type": "text/html" } }),
    })
    const res = await sent(studio, { model: "deepseek-v4", stream: false, messages: [] })
    expect(res.status).toBe(413)
    const body = await res.json()
    expect(body.error.type).toBe("request_too_large")
    expect(body.error.message).toContain("HTTP 413")
    expect(body.error.message).not.toMatch(/width: 35em|font-family|An error occurred/i)
  })

  test("HTTP 413 that names OverLimitRequestBody stays a 400 context_length_exceeded", async () => {
    const studio = fakeStudio({
      "POST /sse/codeGenie/maas/v2/no-stream/chat/completions": () => json(413, { code: "OverLimitRequestBody", message: "request body is too large" }),
    })
    const res = await sent(studio, { model: "deepseek-v4", stream: false, messages: [] })
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error.type).toBe("invalid_request_error")
    expect(body.error.code).toBe("context_length_exceeded")
    expect(body.error.message).toContain("OverLimitRequestBody")
  })

  test("HTTP 400 OverLimitRequestBody is rewritten to a 400 context_length_exceeded", async () => {
    const studio = fakeStudio({
      "POST /sse/codeGenie/maas/v2/no-stream/chat/completions": () => json(400, { code: "OverLimitRequestBody", message: "request body is too large" }),
    })
    const res = await sent(studio, { model: "deepseek-v4", stream: false, messages: [] })
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error.code).toBe("context_length_exceeded")
    expect(body.error.message).toContain("OverLimitRequestBody")
  })

  test("HTTP 422 plain-text prompt is too long is rewritten", async () => {
    const studio = fakeStudio({
      "POST /sse/codeGenie/maas/v2/no-stream/chat/completions": () => new Response("prompt is too long: maximum input length exceeded", { status: 422, headers: { "content-type": "text/plain" } }),
    })
    const res = await sent(studio, { model: "deepseek-v4", stream: false, messages: [] })
    expect(res.status).toBe(400)
    expect((await res.json()).error.code).toBe("context_length_exceeded")
  })

  test("HTTP 200 JSON naming OverLimitRequestBody is rewritten to 400", async () => {
    const studio = fakeStudio({
      "POST /sse/codeGenie/maas/v2/no-stream/chat/completions": () => json(200, { error: { message: "OverLimitRequestBody", type: "OverLimitRequestBody" } }),
    })
    const res = await sent(studio, { model: "deepseek-v4", stream: false, messages: [] })
    expect(res.status).toBe(400)
    expect((await res.json()).error.code).toBe("context_length_exceeded")
  })

  test("an SSE overflow error in the first frame is answered 400 context_length_exceeded", async () => {
    const studio = fakeStudio({
      "POST /sse/codeGenie/maas/v2/chat/completions": () =>
        new Response(`data: ${JSON.stringify({ error: { message: "OverLimitRequestBody: too long", code: "OverLimitRequestBody" } })}\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } }),
    })
    const res = await sent(studio, { model: "deepseek-v4", stream: true, messages: [] })
    expect(res.status).toBe(400)
    expect((await res.json()).error.code).toBe("context_length_exceeded")
  })

  test("an SSE overflow error after a delta is rewritten and ends the stream", async () => {
    const chunk = `data: ${JSON.stringify({ id: "c1", choices: [{ index: 0, delta: { content: "he" } }] })}\n\n`
    const overflow = `data: ${JSON.stringify({ error: { message: "OverLimitRequestBody", type: "OverLimitRequestBody" } })}\n\n`
    const tail = `data: ${JSON.stringify({ id: "c2", choices: [{ index: 0, delta: { content: "llo" } }] })}\n\n`
    const studio = fakeStudio({
      "POST /sse/codeGenie/maas/v2/chat/completions": () => new Response(chunk + overflow + tail, { status: 200, headers: { "content-type": "text/event-stream" } }),
    })
    const res = await sent(studio, { model: "deepseek-v4", stream: true, messages: [] })
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).toContain("he")
    expect(text).not.toContain("c2")
    const error = sseError(text)
    expect(error.type).toBe("invalid_request_error")
    expect(error.code).toBe("context_length_exceeded")
    await new Promise((r) => setTimeout(r, 0))
    expect(studio.calls.some((c) => c.url.pathname.endsWith("/exitSessionQueue"))).toBe(true)
  })

  test("401, 429, 500 and a non-overflow 400 are not rewritten", async () => {
    for (const [status, body] of [
      [401, { error: { message: "unauthorized" } }],
      [429, { error: { message: "too many requests" } }],
      [500, { error: { message: "upstream error" } }],
      [400, { error: { message: "model not found" } }],
    ]) {
      const studio = fakeStudio({
        "POST /sse/codeGenie/maas/v2/no-stream/chat/completions": () => json(status, body),
      })
      const res = await sent(studio, { model: "deepseek-v4", stream: false, messages: [] })
      expect(res.status).toBe(status)
      expect(await res.json()).toEqual(body)
    }
  })

  test("a normal completion that mentions context length is not rewritten", async () => {
    const answer = { id: "chatcmpl-1", choices: [{ index: 0, message: { role: "assistant", content: "context length exceeded is a common error" } }] }
    const studio = fakeStudio({ "POST /sse/codeGenie/maas/v2/no-stream/chat/completions": () => json(200, answer) })
    const res = await sent(studio, { model: "deepseek-v4", stream: false, messages: [] })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(answer)
  })

  test("a stream that mentions context length in a delta is not rewritten", async () => {
    const frames = [
      `data: ${JSON.stringify({ id: "c1", choices: [{ index: 0, delta: { content: "context length exceeded" } }] })}\n\n`,
      "data: [DONE]\n\n",
    ].join("")
    const studio = fakeStudio({
      "POST /sse/codeGenie/maas/v2/chat/completions": () => new Response(frames, { status: 200, headers: { "content-type": "text/event-stream" } }),
    })
    const res = await sent(studio, { model: "deepseek-v4", stream: true, messages: [] })
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).toContain("context length exceeded")
    expect(text).toContain("[DONE]")
  })
})

describe("paste-a-JWT sign-in", () => {
  test("the api method signs in from a pasted JWT and from a JWT.json blob", async () => {
    const studio = fakeStudio()
    const p = plugin(studio, { now: () => 1_000 })
    const api = p.auth.methods.find((m) => m.type === "api")
    expect(api).toBeTruthy()
    const r1 = await api.authorize({ jwt: JWT })
    expect(r1.type).toBe("success")
    expect(r1.refresh).toBe(JWT)
    expect(r1.username).toBe("alice")
    expect(r1.accountId).toBe("1234567")
    expect(r1.expires).toBe(1_000 + 30 * 60 * 1000)
    const r2 = await api.authorize({ jwt: JSON.stringify({ jwtToken: JWT, savedAt: 1 }) })
    expect(r2.type).toBe("success")
    expect(r2.refresh).toBe(JWT)
  })

  test("a non-JWT input fails without signing in", async () => {
    const studio = fakeStudio()
    const p = plugin(studio, { now: () => 1_000 })
    const api = p.auth.methods.find((m) => m.type === "api")
    const r = await api.authorize({ jwt: "not-a-jwt" })
    expect(r.type).toBe("failed")
    expect(r.error).toBe("Not a valid JWT token")
    expect(studio.calls).toEqual([])
  })

  test("a JWT for an unverified account fails with the real-name message", async () => {
    const studio = fakeStudio({ "GET /authrouter/auth/api/jwToken/check": () => json(200, { status: true, userInfo: { accessToken: "a", nationalCode: "CN", realName: "false" } }) })
    const p = plugin(studio, { now: () => 1_000 })
    const api = p.auth.methods.find((m) => m.type === "api")
    const r = await api.authorize({ jwt: JWT })
    expect(r.type).toBe("failed")
    expect(r.error).toMatch(/real-name/i)
  })
})

describe("paste-a-JWT input edge cases", () => {
  test("malformed JSON starting with { is not treated as a token", async () => {
    const studio = fakeStudio()
    const p = plugin(studio, { now: () => 1_000 })
    const api = p.auth.methods.find((m) => m.type === "api")
    const r = await api.authorize({ jwt: "{bad" })
    expect(r.type).toBe("failed")
    expect(r.error).toBe("Not a valid JWT token")
    expect(api.prompts[0].validate("{bad")).toBeTruthy()
    expect(studio.calls).toEqual([])
  })

  test("a JSON object with a non-string jwtToken is not treated as a token", async () => {
    const studio = fakeStudio()
    const p = plugin(studio, { now: () => 1_000 })
    const api = p.auth.methods.find((m) => m.type === "api")
    const r = await api.authorize({ jwt: JSON.stringify({ jwtToken: 123 }) })
    expect(r.type).toBe("failed")
    expect(api.prompts[0].validate(JSON.stringify({ jwtToken: 123 }))).toBeTruthy()
    expect(studio.calls).toEqual([])
  })

  test("a non-string jwtToken holding dot-separated text is still not a token", async () => {
    const studio = fakeStudio()
    const p = plugin(studio, { now: () => 1_000 })
    const api = p.auth.methods.find((m) => m.type === "api")
    const input = JSON.stringify({ jwtToken: ["a.b.c"] })
    const r = await api.authorize({ jwt: input })
    expect(r.type).toBe("failed")
    expect(api.prompts[0].validate(input)).toBeTruthy()
    expect(studio.calls).toEqual([])
  })
})

// plugins#2822: Huawei's words as three users' screenshots show them; the status
// and the fields around them aren't known, so every shape a refusal comes in.
describe("a suspended account", () => {
  const SAID = "Your account has been temporarily suspended due to multiple anomalous usage records. Access will be restored at 2027-01-04 12:24."
  const UNTIL = Date.UTC(2027, 0, 4, 4, 24) // 12:24 in Beijing
  const NOW = Date.UTC(2026, 11, 21, 8, 0)
  const auth = { type: "oauth", access: "at-1", refresh: JWT, expires: NOW + 365 * 24 * 60 * 60 * 1000, username: "alice" }
  const CHAT = "POST /sse/codeGenie/maas/v2/chat/completions"
  const call = async (p, a = auth) =>
    (await p.auth.loader(async () => a)).fetch(`${MAAS}/chat/completions`, { method: "POST", body: JSON.stringify({ model: "deepseek-v4", stream: true, messages: [] }) })
  const chats = (studio) => studio.calls.filter((c) => c.url.pathname.endsWith("/chat/completions")).length
  const withFile = async (run) => {
    const dir = await mkdtemp(join(tmpdir(), "deveco-"))
    try {
      await run(() => join(dir, "state", "suspended.json"))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
  const sse = (body) => new Response(`data: ${JSON.stringify(body)}\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } })
  const shapes = {
    "200 JSON with a status": () => json(200, { error: { message: SAID, type: "Forbidden", code: "403" } }),
    "200 JSON with a code of its own": () => json(200, { error: { message: SAID, code: "AccountSuspended" } }),
    "a stream's first frame": () => sse({ error: { message: SAID, code: "403" } }),
    "a stream's first frame with a code of its own": () => sse({ error: { message: SAID, code: "AccountSuspended" } }),
    "a 403's JSON": () => json(403, { message: SAID }),
    "a 429's plain text": () => new Response(SAID, { status: 429, headers: { "content-type": "text/plain" } }),
  }
  for (const [name, reply] of Object.entries(shapes))
    test(`${name}: answered 403 with Huawei's words, and not asked again until then`, () =>
      withFile(async (suspendedAt) => {
        const studio = fakeStudio({ [CHAT]: reply })
        let t = NOW
        const p = plugin(studio, { now: () => t, suspendedAt })
        const first = await call(p)
        expect(first.status).toBe(403)
        const { error } = await first.json()
        expect(error.message).toStartWith(SAID)
        expect(error.message).toContain("until 2027-01-04 12:24 (Beijing time)")
        expect(studio.calls.some((c) => c.url.pathname.endsWith("/exitSessionQueue"))).toBe(true)
        expect(chats(studio)).toBe(1)

        // the next one, and one after a restart, answer the same without Huawei
        t = UNTIL - 60_000
        const again = plugin(studio, { now: () => t, suspendedAt })
        for (const q of [p, again]) {
          const res = await call(q)
          expect(res.status).toBe(403)
          expect((await res.json()).error.message).toBe(error.message)
        }
        expect(chats(studio)).toBe(1)

        // its card says why, and its list stays, neither asking Huawei
        const before = studio.calls.length
        expect(await again.auth.usage(async () => auth)).toEqual({ error: error.message, windows: [], signIn: "kept", user: "alice" })
        const kept = { "deepseek-v4": { id: "deepseek-v4" } }
        expect(await again.provider.models({ models: kept }, { auth })).toBe(kept)
        expect(studio.calls.length).toBe(before)

        // at the time Huawei gave it is asked again
        t = UNTIL
        await call(again)
        expect(chats(studio)).toBe(2)
      }))

  test("another account, and a new sign-in of this one, are asked at once", () =>
    withFile(async (suspendedAt) => {
      let refuse = true
      const studio = fakeStudio({ [CHAT]: () => (refuse ? json(403, { message: SAID }) : sse({ choices: [{ delta: { content: "hi" } }] })) })
      const p = plugin(studio, { now: () => NOW, suspendedAt })
      expect((await call(p)).status).toBe(403)
      refuse = false
      const again = `${b64url({ alg: "HS256" })}.${b64url({ userId: "1234567", userName: "alice", exp: 2000000000 })}.sig2`
      expect((await call(p, { ...auth, refresh: again })).status).toBe(200)
      expect((await call(p)).status).toBe(403)
      expect(chats(studio)).toBe(2)
    }))

  test("the model list's 403 with those words is no ended sign-in", () =>
    withFile(async (suspendedAt) => {
      const studio = fakeStudio({ "GET /codeGenie/modelConfig": () => json(403, { message: SAID }) })
      const p = plugin(studio, { now: () => NOW, suspendedAt })
      const kept = {}
      expect(await p.provider.models({ models: kept }, { auth })).toBe(kept)
      expect((await call(p)).status).toBe(403)
      expect(chats(studio)).toBe(0)
      const other = plugin(fakeStudio({ "GET /codeGenie/modelConfig": () => json(403, { message: "no" }) }), { now: () => NOW, suspendedAt: () => "/nowhere/x.json" })
      await expect(other.provider.models({ models: {} }, { auth })).rejects.toThrow("sign in again")
    }))

  test("the time is Beijing's, a day without one, and other refusals and answers are not read so", () => {
    const at = (said) => suspensionOf(JSON.stringify({ error: { message: said } }), NOW)?.until
    expect(at(SAID)).toBe(UNTIL)
    expect(at("您的账号因多次异常使用记录已被临时封禁，将于 2027-01-04 12:13 恢复")).toBe(Date.UTC(2027, 0, 4, 4, 13))
    expect(at("Your account has been suspended.")).toBe(NOW + 24 * 60 * 60 * 1000)
    expect(at("Your account has been temporarily suspended. Access will be restored at 2026-12-21 15:59.")).toBe(NOW + 10 * 60 * 1000)
    expect(at("Your account has been temporarily suspended. Access will be restored at 2099-01-01 00:00.")).toBe(NOW + 60 * 24 * 60 * 60 * 1000)
    for (const said of ["New session request rate exceeded. Please retry later.", "Model access forbidden.", "The model is currently under high demand."]) expect(at(said)).toBeUndefined()
  })

  test("a model that writes those words is answered as it came", () =>
    withFile(async (suspendedAt) => {
      const answer = { choices: [{ index: 0, message: { role: "assistant", content: SAID } }] }
      const studio = fakeStudio({ "POST /sse/codeGenie/maas/v2/no-stream/chat/completions": () => json(200, answer) })
      const p = plugin(studio, { now: () => NOW, suspendedAt })
      const res = await (await p.auth.loader(async () => auth)).fetch(`${MAAS}/chat/completions`, { method: "POST", body: JSON.stringify({ model: "deepseek-v4", stream: false, messages: [] }) })
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual(answer)
    }))
})
