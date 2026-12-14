import test from "node:test"
import assert from "node:assert/strict"
import { createCipheriv, randomBytes } from "node:crypto"
import { join as pjoin } from "node:path"
import { AgnesPlugin, AgnesCNPlugin, SITES, _internal } from "./index.mjs"

const {
  createPlugin,
  rowFromCatalogEntry,
  bootstrapRows,
  parseEncryptedKey,
  decryptSessionWithKey,
  readDesktopCredential,
  isExpiredJwt,
  dpapiUnprotect,
  OFFICIAL_SITE,
  DESKTOP_WAIT_MS,
  CHAT_GATEWAY_BASE,
  MODELS_URL,
  ID,
} = _internal

const desktopMethod = (plugin) => plugin.auth.methods.find((m) => m.label.includes("桌面端"))
const pasteMethod = (plugin) => plugin.auth.methods.find((m) => m.label.includes("粘贴"))

const MODEL_ENTRY = {  id: "agnes-3.0-flash",
  object: "model",
  max_input_tokens: 512000,
  max_output_tokens: 65536,
  model_type: "text",
  is_member_only: false,
  thinking_toggle: { default_enabled: true },
  supported_endpoint_types: ["openai"],
}

test("rowFromCatalogEntry maps the agnes catalog shape", () => {
  const m = rowFromCatalogEntry(MODEL_ENTRY)
  assert.equal(m.id, "agnes-3.0-flash")
  assert.deepEqual(m.limit, { context: 512000, output: 65536 })
  assert.equal(m.reasoning, true)
  assert.equal(m.tool_call, true)
  assert.equal(m.capabilities.reasoning, true)
  assert.equal(m.capabilities.input.image, false)

  const plain = rowFromCatalogEntry({ id: "glm-5.3", max_input_tokens: 1000000, max_output_tokens: 131072 })
  assert.equal(plain.reasoning, false)
  assert.deepEqual(plain.limit, { context: 1000000, output: 131072 })
})

test("bootstrap table covers the observed catalog", () => {
  const rows = bootstrapRows()
  assert.equal(Object.keys(rows).length, 11)
  for (const id of ["agnes-3.0-flash", "claude-opus-5-5", "kimi-k3", "deepseek-v4-pro"]) {
    assert.ok(rows[id], `missing ${id}`)
  }
  assert.equal(rows["agnes-3.0-flash"].limit.context, 512000)
  assert.equal(rows["kimi-k3"].limit.context, 1048576)
})

test("parseEncryptedKey strips the DPAPI prefix and rejects other shapes", () => {
  const key = randomBytes(32)
  const blob = Buffer.concat([Buffer.from("DPAPI", "latin1"), key])
  assert.deepEqual(parseEncryptedKey(blob.toString("base64")), key)
  assert.throws(() => parseEncryptedKey(Buffer.from("hello").toString("base64")), /DPAPI/)
})

function frame(key, obj) {
  const nonce = Buffer.alloc(12, 7)
  const cipher = createCipheriv("aes-256-gcm", key, nonce)
  const ct = Buffer.concat([cipher.update(JSON.stringify(obj), "utf8"), cipher.final()])
  return Buffer.concat([Buffer.from("v10", "latin1"), nonce, ct, cipher.getAuthTag()])
}

test("decryptSessionWithKey round-trips the v10 safeStorage frame", () => {
  const key = randomBytes(32)
  const session = { accessToken: "jwt.abc", userInfo: { username: "tester" }, bffPublicBaseUrl: "https://api-agnes-code.agnes-ai.com" }
  const out = decryptSessionWithKey(key, frame(key, session))
  assert.deepEqual(out, session)

  assert.throws(() => decryptSessionWithKey(key, Buffer.from("v01-not-a-frame")), /v10/)
  assert.throws(() => decryptSessionWithKey(randomBytes(32), frame(key, session)), /auth|tag|state/i)
})

test("isExpiredJwt reads the exp claim", () => {
  const make = (claims) => `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`
  assert.equal(isExpiredJwt(make({ exp: Math.floor(Date.now() / 1000) - 10 })), true)
  assert.equal(isExpiredJwt(make({ exp: Math.floor(Date.now() / 1000) + 3600 })), false)
  assert.equal(isExpiredJwt("not-a-jwt"), false)
})

function fixtureFs(files) {
  const norm = (x) => pjoin(...x.split(/[\/]+/))
  const byNorm = new Map(Object.entries(files).map(([k, v]) => [norm(k), v]))
  return (path) => {
    if (byNorm.has(norm(path))) return byNorm.get(norm(path))
    throw Object.assign(new Error("ENOENT"), { code: "ENOENT" })
  }
}

test("readDesktopCredential decrypts the desktop session and reports the username", async () => {
  const key = randomBytes(32)
  const keyBlob = Buffer.concat([Buffer.from("DPAPI", "latin1"), key])
  const session = { accessToken: "jwt.def", userInfo: { username: "jy960815", id: "uuid-1" }, bffPublicBaseUrl: "https://api-agnes-code.agnes-ai.com" }
  const cred = await readDesktopCredential({
    platform: "win32",
    env: { APPDATA: "/w/Roaming" },
    homedir: "/home/t",
    readFileImpl: fixtureFs({
      [pjoin("/w/Roaming", "AgnesCode", "Local State")]: Buffer.from(JSON.stringify({ os_crypt: { encrypted_key: keyBlob.toString("base64") } })),
      [pjoin("/w/Roaming", "AgnesCode", "code-auth-session.v1")]: frame(key, session),
    }),
    dpapiImpl: async (blob) => blob,
  })
  assert.equal(cred.key, "jwt.def")
  assert.equal(cred.accountId, "jy960815")
  assert.equal(cred.username, "jy960815")
  assert.match(cred.source, /code-auth-session\.v1$/)
})

test("readDesktopCredential rejects expired logins with an actionable message", async () => {
  const key = randomBytes(32)
  const keyBlob = Buffer.concat([Buffer.from("DPAPI", "latin1"), key])
  const expired = `h.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) - 100 })).toString("base64url")}.s`
  await assert.rejects(
    readDesktopCredential({
      platform: "win32",
      env: { APPDATA: "/w/Roaming" },
      homedir: "/home/t",
      readFileImpl: fixtureFs({
        [pjoin("/w/Roaming", "AgnesCode", "Local State")]: Buffer.from(JSON.stringify({ os_crypt: { encrypted_key: keyBlob.toString("base64") } })),
        [pjoin("/w/Roaming", "AgnesCode", "code-auth-session.v1")]: frame(key, { accessToken: expired, userInfo: { username: "x" }, bffPublicBaseUrl: "https://api-agnes-code.agnes-ai.com" }),
      }),
      dpapiImpl: async (blob) => blob,
    }),
    /重新登录/,
  )
})

test("readDesktopCredential tells an empty machine from an unreadable one", async () => {
  // 什么都没有 = missing（新机器），不该把「这台机器上没有」说成读不出来
  await assert.rejects(
    readDesktopCredential({ platform: "win32", env: { APPDATA: "/w/Roaming" }, homedir: "/home/t", readFileImpl: fixtureFs({}) }),
    (e) => e.code === "missing" && !/AgnesCode（/.test(e.message),
  )
  // 有文件但读不出来 = unreadable，原因要留在 message 里给用户看
  await assert.rejects(
    readDesktopCredential({
      platform: "win32",
      env: { APPDATA: "/w/Roaming" },
      homedir: "/home/t",
      readFileImpl: fixtureFs({ [pjoin("/w/Roaming", "AgnesCode", "Local State")]: Buffer.from("{ 不是 JSON") }),
    }),
    (e) => e.code === "unreadable" && /不是有效|Unexpected|JSON/i.test(e.message),
  )
})

test("readDesktopCredential refuses non-Windows with a clear pointer before touching disk", async () => {
  let reads = 0
  await assert.rejects(
    readDesktopCredential({
      platform: "darwin",
      homedir: "/home/t",
      readFileImpl: () => {
        reads += 1
        return Buffer.from("{}")
      },
    }),
    /仅支持 Windows/,
  )
  assert.equal(reads, 0)
})

test("paste login method stores the access token and optional username", async () => {
  const plugin = createPlugin(SITES.intl)
  const method = pasteMethod(plugin)
  assert.match(method.label, /粘贴/)
  const out = await method.authorize({ accessToken: "jwt.paste", username: "u9" })
  // 结果里还会带站点与来源信息，这里只钉住 0.1.x 就承诺过的字段。
  assert.equal(out.type, "success")
  assert.equal(out.key, "jwt.paste")
  assert.equal(out.accountId, "u9")
  assert.equal(out.metadata.username, "u9")
  assert.equal(out.metadata.source, "paste")
  assert.equal(out.metadata.method, "paste")

  const bare = await method.authorize({ accessToken: "jwt.paste" })
  assert.equal(bare.type, "success")
  assert.equal(bare.metadata.username, undefined)

  const missing = await method.authorize({ username: "u9" })
  assert.equal(missing.type, "failed")
  assert.match(missing.error, /必填/)
})

const WIN_ENV = { APPDATA: "D:/AgnesTest" }

function winFiles(key, session) {
  const keyBlob = Buffer.concat([Buffer.from("DPAPI", "latin1"), key])
  return {
    [pjoin(WIN_ENV.APPDATA, "AgnesCode", "Local State")]: Buffer.from(
      JSON.stringify({ os_crypt: { encrypted_key: keyBlob.toString("base64") } }),
    ),
    [pjoin(WIN_ENV.APPDATA, "AgnesCode", "code-auth-session.v1")]: frame(key, session),
  }
}

test("desktop login method is oauth, so magpie shows no key input box", async () => {
  const plugin = await AgnesPlugin()
  // type:"api" 在 magpie 里就是一个 key 输入框 —— 本方法自己解磁盘，不该要用户输入。
  assert.equal(desktopMethod(plugin).type, "oauth")
  assert.equal(desktopMethod(plugin).prompts, undefined)
})

test("desktop login method decrypts the session and finishes right away", async () => {
  const key = randomBytes(32)
  const plugin = createPlugin(SITES.intl, {
    platform: "win32",
    env: WIN_ENV,
    dpapiImpl: async (blob) => blob,
    readFileImpl: fixtureFs(winFiles(key, { accessToken: "jwt.desk", userInfo: { username: "tester", id: "uuid-1" } })),
  })
  const out = await desktopMethod(plugin).authorize()
  assert.equal(out.url, "")
  assert.match(out.instructions, /已读取本机 Agnes Code 登录态（tester）/)
  const result = await out.callback()
  assert.equal(result.type, "success")
  assert.equal(result.key, "jwt.desk")
  assert.equal(result.accountId, "tester")
  assert.equal(result.metadata.username, "tester")
  assert.match(result.metadata.source, /code-auth-session\.v1$/)
})

test("desktop login method points at the official site and waits when the session is missing", async () => {
  let clock = 0
  const slept = []
  const plugin = createPlugin(SITES.intl, {
    platform: "win32",
    env: WIN_ENV,
    dpapiImpl: async (blob) => blob,
    readFileImpl: fixtureFs({}),
    sleepImpl: async (ms) => {
      slept.push(ms)
      if (slept.length > 400) throw new Error("轮询没有封顶")
      clock += ms
    },
    nowMsImpl: () => clock,
  })
  const out = await desktopMethod(plugin).authorize()
  assert.equal(out.url, OFFICIAL_SITE)
  assert.equal(out.method, "auto")
  assert.match(out.instructions, /没有读到 Agnes Code 桌面端登录态/)
  // 等不到就是 failed，并告诉他登录后重试
  const failed = await out.callback()
  assert.equal(failed.type, "failed")
  assert.match(failed.error, /重试|重新点一次/)
  // 轮询被 DESKTOP_WAIT_MS 封顶，不会无限等下去
  assert.equal(slept.length, DESKTOP_WAIT_MS / 2000)
})

test("desktop login method completes on its own once the desktop logs in", async () => {
  const key = randomBytes(32)
  const base = fixtureFs(winFiles(key, { accessToken: "jwt.late", userInfo: { username: "late" } }))
  const sessionPath = pjoin(WIN_ENV.APPDATA, "AgnesCode", "code-auth-session.v1")
  let sessionReads = 0
  const plugin = createPlugin(SITES.intl, {
    platform: "win32",
    env: WIN_ENV,
    dpapiImpl: async (blob) => blob,
    sleepImpl: async () => {},
    readFileImpl: (path) => {
      if (pjoin(path) === pjoin(sessionPath)) {
        sessionReads += 1
        if (sessionReads < 3) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" })
      }
      return base(path)
    },
  })
  const out = await desktopMethod(plugin).authorize()
  assert.equal(out.url, OFFICIAL_SITE)
  assert.equal((await out.callback()).key, "jwt.late")
  assert.equal(sessionReads, 3)
})

test("desktop login method refuses to poll on non-Windows", async () => {
  const plugin = createPlugin(SITES.intl, { platform: "linux", homedir: "/home/t", readFileImpl: fixtureFs({}) })
  // 宿主 host.js 不看 oauth authorize 结果里的 type，只看抛出的 message / callback；
  // 抛错在任何宿主版本上都把原因原样交给用户。
  await assert.rejects(() => desktopMethod(plugin).authorize({}, {}), /粘贴 accessToken/)
})

test("readDesktopCredential keeps a read error instead of calling the machine empty", async () => {
  await assert.rejects(
    readDesktopCredential({
      platform: "win32",
      env: WIN_ENV,
      readFileImpl: () => {
        throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" })
      },
    }),
    (e) => e.code === "unreadable" && /读取失败|EACCES/.test(e.message),
  )
})

test("desktop login method explains an expired or unreadable session", async () => {
  const key = randomBytes(32)
  const expired = `h.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) - 60 })).toString("base64url")}.s`
  const plugin = createPlugin(SITES.intl, {
    platform: "win32",
    env: WIN_ENV,
    dpapiImpl: async (blob) => blob,
    readFileImpl: fixtureFs(winFiles(key, { accessToken: expired, userInfo: { username: "tester" } })),
  })
  const out = await desktopMethod(plugin).authorize({}, {})
  assert.equal(out.url, OFFICIAL_SITE)
  assert.match(out.instructions, /登录已过期/)
  assert.doesNotMatch(out.instructions, /本机没有读到/)
})

test("desktop login method reports the last reason when it times out", async () => {
  const key = randomBytes(32)
  // 假时钟从「现在」起步：JWT 才算过期，deadline 也还能走到
  let clock = Date.now()
  const slept = []
  const expired = `h.${Buffer.from(JSON.stringify({ exp: Math.floor(clock / 1000) - 60 })).toString("base64url")}.s`
  const plugin = createPlugin(SITES.intl, {
    platform: "win32",
    env: WIN_ENV,
    dpapiImpl: async (blob) => blob,
    readFileImpl: fixtureFs(winFiles(key, { accessToken: expired, userInfo: { username: "t" } })),
    sleepImpl: async (ms) => {
      slept.push(ms)
      if (slept.length > 400) throw new Error("轮询没有封顶")
      clock += ms
    },
    nowMsImpl: () => clock,
  })
  const out = await desktopMethod(plugin).authorize({}, {})
  const failed = await out.callback(undefined, {})
  assert.equal(failed.type, "failed")
  assert.match(failed.error, /登录已过期/)
})

test("desktop login method stops polling when the sign-in is cancelled", async () => {
  let clock = 0
  const slept = []
  const controller = new AbortController()
  const plugin = createPlugin(SITES.intl, {
    platform: "win32",
    env: WIN_ENV,
    dpapiImpl: async (blob) => blob,
    readFileImpl: fixtureFs({}),
    sleepImpl: async (ms) => {
      slept.push(ms)
      clock += ms
      controller.abort()
    },
    nowMsImpl: () => clock,
  })
  const out = await desktopMethod(plugin).authorize({}, { signal: controller.signal })
  const failed = await out.callback(undefined, { signal: controller.signal })
  assert.equal(failed.type, "failed")
  assert.match(failed.error, /取消/)
  assert.equal(slept.length, 1)
})

test("the desktop master key is decrypted once per sign-in, not once per poll", async () => {
  const key = randomBytes(32)
  // 会话读得出来、但 JWT 已过期 ⇒ 每次轮询都会走到解密那一步，缓存与不缓存能分开
  let clock = Date.now()
  const slept = []
  const expired = `h.${Buffer.from(JSON.stringify({ exp: Math.floor(clock / 1000) - 60 })).toString("base64url")}.s`
  let dpapiCalls = 0
  const plugin = createPlugin(SITES.intl, {
    platform: "win32",
    env: WIN_ENV,
    dpapiImpl: async (blob) => {
      dpapiCalls += 1
      return blob
    },
    sleepImpl: async (ms) => {
      slept.push(ms)
      if (slept.length > 400) throw new Error("轮询没有封顶")
      clock += ms
    },
    nowMsImpl: () => clock,
    readFileImpl: fixtureFs(winFiles(key, { accessToken: expired, userInfo: { username: "late" } })),
  })
  const out = await desktopMethod(plugin).authorize({}, {})
  assert.equal((await out.callback(undefined, {})).type, "failed")
  assert.ok(slept.length > 1, "应该轮询了不止一次")
  assert.equal(dpapiCalls, 1) // 轮询再多次，主密钥也只解一次
})

test("dpapiUnprotect kills a stuck PowerShell instead of waiting forever", async () => {
  const { EventEmitter } = await import("node:events")
  const fakeSpawn = () => {
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.kill = () => child.emit("close", null)
    return child
  }
  const plugin = createPlugin(SITES.intl, { platform: "win32" })
  // 万一超时保护被删掉，这里也不能挂死：guard 先报红
  const guard = new Promise((_, reject) => setTimeout(() => reject(new Error("dpapiUnprotect 挂住了：子进程没被杀掉")), 300))
  // platform 显式传 win32：这条测的是超时，不该跟着跑测试的机器变
  await assert.rejects(Promise.race([dpapiUnprotect(Buffer.from("blob"), fakeSpawn, { timeoutMs: 0, platform: "win32" }), guard]), /DPAPI 解密超时/)
  assert.equal(plugin.auth.provider, ID) // 顺手确认插件实例仍然可建
})

test("dpapiUnprotect refuses a machine that is not Windows, before spawning anything", async () => {
  let spawned = 0
  const spawnImpl = () => {
    spawned += 1
    throw new Error("不该起子进程")
  }
  await assert.rejects(dpapiUnprotect(Buffer.from("blob"), spawnImpl, { platform: "darwin" }), /仅支持 Windows/)
  assert.equal(spawned, 0)
})

test("config hook declares the chat-completions provider without clobbering user config", async () => {
  const plugin = createPlugin(SITES.intl)
  const cfg = {}
  await plugin.config(cfg)
  assert.equal(cfg.provider[ID].npm, "@ai-sdk/openai-compatible")
  assert.equal(cfg.provider[ID].api, CHAT_GATEWAY_BASE)
  assert.ok(cfg.provider[ID].models["agnes-3.0-flash"])

  const existing = { provider: { [ID]: { name: "mine" } } }
  await plugin.config(existing)
  assert.deepEqual(existing.provider[ID], { name: "mine" })
})

test("loader hands the token to the openai-compatible provider; no auth yields empty", async () => {
  const plugin = createPlugin(SITES.intl)
  assert.deepEqual(await plugin.auth.loader(async () => undefined), {})
  assert.deepEqual(await plugin.auth.loader(async () => ({ type: "api", key: "k" })), { baseURL: CHAT_GATEWAY_BASE, apiKey: "k" })
})

const jsonRes = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body })

test("models hook maps the live catalog and keeps the old list on network failure", async () => {
  const plugin = createPlugin(SITES.intl, {
    fetchImpl: async (url) => {
      assert.equal(String(url), MODELS_URL)
      return jsonRes({ data: [MODEL_ENTRY, { id: "kimi-k3", max_input_tokens: 1048576, max_output_tokens: 131072 }] })
    },
  })
  const rows = await plugin.provider.models({ models: {} }, { auth: { type: "api", key: "k" } })
  assert.deepEqual(Object.keys(rows), ["agnes-3.0-flash", "kimi-k3"])
  assert.equal(rows["kimi-k3"].reasoning, false)

  const keep = createPlugin(SITES.intl, { fetchImpl: async () => { throw new Error("down") } })
  const previousProvider = { models: { kept: true } }
  assert.deepEqual(
    await keep.provider.models(previousProvider, { auth: { type: "api", key: "k" } }),
    previousProvider.models,
  )

  const expired = createPlugin(SITES.intl, { fetchImpl: async () => jsonRes({}, 401) })
  await assert.rejects(
    expired.provider.models({ models: {} }, { auth: { type: "api", key: "k" } }),
    (e) => e.signIn === "expired",
  )

  const malformed = createPlugin(SITES.intl, { fetchImpl: async () => jsonRes({ data: {} }) })
  await assert.rejects(malformed.provider.models({ models: {} }, { auth: { type: "api", key: "k" } }))
})

const BALANCE = { total_balance: 600, time_sensitive_balance: 600, permanent_balance: 0, level: 0, level_name: "" }

test("usage maps the balance into quota windows", async () => {
  const plugin = createPlugin(SITES.intl, { fetchImpl: async (url) => {
    assert.match(String(url), /credits-balance/)
    return jsonRes({ code: "000000", message: "success", data: BALANCE })
  } })
  const out = await plugin.auth.usage(async () => ({ type: "api", key: "k" }))
  assert.equal(out.plan, "Free")
  assert.deepEqual(out.windows[0], { name: "积分", balance: 600, aside: false })
  assert.deepEqual(out.windows[1], { name: "限时积分", balance: 600, aside: true })

  const named = createPlugin(SITES.intl, { fetchImpl: async () => jsonRes({ code: "000000", data: { ...BALANCE, level_name: "Plus", permanent_balance: 50, time_sensitive_balance: 0 } }) })
  const out2 = await named.auth.usage(async () => ({ type: "api", key: "k" }))
  assert.equal(out2.plan, "Plus")
  assert.deepEqual(out2.windows.map((w) => w.name), ["积分", "永久积分"])

  const expired = createPlugin(SITES.intl, { fetchImpl: async () => jsonRes({}, 401) })
  const err = await expired.auth.usage(async () => ({ type: "api", key: "k" }))
  assert.equal(err.signIn, "expired")
})

const checkinFetch = (balanceSequence) => {
  let calls = 0
  return async (input) => {
    const url = String(input)
    if (url.includes("credits-balance")) {
      calls += 1
      return jsonRes({ code: "000000", data: { ...BALANCE, total_balance: balanceSequence[Math.min(calls - 1, balanceSequence.length - 1)] } })
    }
    if (url.includes("/v1/models")) return jsonRes({ data: [] })
    throw new Error(`unexpected ${url}`)
  }
}

test("check-in observes the balance delta around the session touch", async () => {
  const claimed = createPlugin(SITES.intl, { fetchImpl: checkinFetch([600, 1200]), sleepImpl: async () => {} })
  const out = await claimed.auth.checkin(async () => ({ type: "api", key: "k" }))
  assert.deepEqual(out, { outcome: "claimed", credit: 600, message: "每日登录积分 +600" })

  const unobserved = createPlugin(SITES.intl, { fetchImpl: checkinFetch([600, 600]), sleepImpl: async () => {} })
  const out2 = await unobserved.auth.checkin(async () => ({ type: "api", key: "k" }))
  // 余额没涨不谎称 done（宿主渲染成「今日已签到」）：inactive + 实情 message。
  assert.equal(out2.outcome, "inactive")
  assert.match(out2.message, /未观测到新发放/)
})

test("check-in propagates dead sessions as signIn expired", async () => {
  const dead = createPlugin(SITES.intl, { fetchImpl: async () => jsonRes({}, 401), sleepImpl: async () => {} })
  await assert.rejects(
    dead.auth.checkin(async () => ({ type: "api", key: "k" })),
    (e) => e.signIn === "expired",
  )
})

test("check-in stops polling as soon as the balance moves", async () => {
  let sleeps = 0
  let balanceReads = 0
  const plugin = createPlugin(SITES.intl, {
    fetchImpl: async (url) => {
      const text = String(url)
      if (text.includes("credits-balance")) {
        balanceReads += 1
        return jsonRes({ code: "000000", data: { ...BALANCE, total_balance: balanceReads >= 3 ? 1200 : 600 } })
      }
      if (text.includes("/v1/models")) return jsonRes({ data: [] })
      throw new Error(`unexpected ${text}`)
    },
    sleepImpl: async () => { sleeps += 1 },
  })
  const out = await plugin.auth.checkin(async () => ({ type: "api", key: "k" }))
  assert.equal(out.outcome, "claimed")
  assert.equal(out.credit, 600)
  // 签到前 1 次 + 第 2 次轮询涨了 → 读 3 次、等 2 次就收工。
  assert.equal(balanceReads, 3)
  assert.equal(sleeps, 2)
})

test("check-in spends the whole poll budget when the balance never moves", async () => {
  let sleeps = 0
  let balanceReads = 0
  const plugin = createPlugin(SITES.intl, {
    fetchImpl: async (url) => {
      const text = String(url)
      if (text.includes("credits-balance")) {
        balanceReads += 1
        return jsonRes({ code: "000000", data: BALANCE })
      }
      if (text.includes("/v1/models")) return jsonRes({ data: [] })
      throw new Error(`unexpected ${text}`)
    },
    sleepImpl: async () => { sleeps += 1 },
  })
  const out = await plugin.auth.checkin(async () => ({ type: "api", key: "k" }))
  assert.equal(out.outcome, "inactive")
  // 签到前 1 次 + 3 次轮询。
  assert.equal(balanceReads, 4)
  assert.equal(sleeps, 3)
})

// 上游 #2071：读失败/解析失败 = 未知，不是「登录失效」。只有明确鉴权答复才让用户重登。
test("a 5xx or a cut-off body is an error, not a dead sign-in", async () => {
  const gatewayDown = createPlugin(SITES.intl, { fetchImpl: async () => ({ ok: false, status: 502, json: async () => { throw new SyntaxError("Unexpected token <") } }) })
  const out = await gatewayDown.auth.usage(async () => ({ type: "api", key: "k" }))
  assert.equal(out.signIn, undefined)
  assert.match(out.error, /HTTP 502/)
  assert.deepEqual(out.windows, [])

  const cutOff = createPlugin(SITES.intl, { fetchImpl: async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError("Unexpected end of JSON input") } }) })
  const out2 = await cutOff.auth.usage(async () => ({ type: "api", key: "k" }))
  assert.equal(out2.signIn, undefined)
  assert.ok(out2.error)
})

// plugins#2342：失败应答的 body 以前从不读，卡片和日志里只剩一个状态码。
// 应答自己说的话要带上；空 body、没有报错字段的 JSON、401/403 一律和以前一字不差。
test("a failed balance read says what the reply's body said", async () => {
  const textRes = (text, status) => ({ ok: false, status, text: async () => text })
  const key = "k-1234567890"

  // JSON：取它的报错字段。
  const jsonSaid = createPlugin(SITES.intl, { fetchImpl: async () => textRes(JSON.stringify({ code: "500001", message: "上游积分服务不可用" }), 502) })
  const out = await jsonSaid.auth.usage(async () => ({ type: "api", key }))
  assert.equal(out.signIn, undefined)
  assert.match(out.error, /HTTP 502/)
  assert.match(out.error, /上游积分服务不可用/)

  // 签到走的是同一条读余额的路：失败消息里也要有 body 的话。
  const checkinOut = await jsonSaid.auth.checkin(async () => ({ type: "api", key }))
  assert.equal(checkinOut.outcome, "failed")
  assert.match(checkinOut.message, /上游积分服务不可用/)

  // 不是 JSON：正文开头约 200 字，HTML 标签去掉、空白折叠。
  const html = `<html><head><title>502</title></head><body>\n  <p>网关超时，请稍后再试</p>\n</body></html>`
  const htmlSaid = createPlugin(SITES.intl, { fetchImpl: async () => textRes(html, 502) })
  const out2 = await htmlSaid.auth.usage(async () => ({ type: "api", key }))
  assert.match(out2.error, /网关超时，请稍后再试/)
  assert.doesNotMatch(out2.error, /<p>/)

  const long = createPlugin(SITES.intl, { fetchImpl: async () => textRes("x".repeat(500), 502) })
  const out3 = await long.auth.usage(async () => ({ type: "api", key }))
  assert.match(out3.error, /x{200}…/)

  // 空 body 与没有报错字段的 JSON：消息和以前完全一样。
  const empty = createPlugin(SITES.intl, { fetchImpl: async () => textRes("", 502) })
  assert.equal((await empty.auth.usage(async () => ({ type: "api", key }))).error, "积分余额读取失败（HTTP 502）")
  const bare = createPlugin(SITES.intl, { fetchImpl: async () => textRes(JSON.stringify({ data: null }), 502) })
  assert.equal((await bare.auth.usage(async () => ({ type: "api", key }))).error, "积分余额读取失败（HTTP 502）")

  // 应答里像令牌的一串要打码，请求里的凭据更不能回显。
  const jwt = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", "c2lnbmF0dXJl"].join(".")
  const leaky = createPlugin(SITES.intl, { fetchImpl: async () => textRes(`拒绝：${jwt} / ${key}`, 500) })
  const out4 = await leaky.auth.usage(async () => ({ type: "api", key }))
  assert.doesNotMatch(out4.error, /eyJhbGci/)
  assert.doesNotMatch(out4.error, new RegExp(key))
  assert.match(out4.error, /拒绝/)

  // 401/403 仍是登录失效分支，不读 body。
  const dead = createPlugin(SITES.intl, { fetchImpl: async () => ({ ok: false, status: 401, text: async () => { throw new Error("不该读 body") } }) })
  const out5 = await dead.auth.usage(async () => ({ type: "api", key }))
  assert.equal(out5.signIn, "expired")
})

test("outbound requests pin redirect:error, a timeout signal and the bearer header", async () => {
  const seen = []
  const plugin = createPlugin(SITES.intl, { fetchImpl: async (url, init) => {
    seen.push({ url: String(url), init })
    return String(url).includes("credits-balance")
      ? jsonRes({ code: "000000", message: "success", data: BALANCE })
      : jsonRes({ data: [MODEL_ENTRY] })
  } })
  await plugin.provider.models({ models: {} }, { auth: { type: "api", key: "k" } })
  await plugin.auth.usage(async () => ({ type: "api", key: "k" }))
  assert.equal(seen.length, 2)
  for (const { url, init } of seen) {
    assert.equal(init.redirect, "error", url)
    assert.ok(init.signal, `${url} 缺少超时 signal`)
    assert.equal(init.headers.authorization, "Bearer k", url)
    assert.match(String(init.headers.accept), /json/, url)
  }
})

// 2.x（爱思办公）：主密钥在 electron/Local State，账号记录是 agh/account/*.enc。
function modernStore({ key, records }) {
  const root = pjoin("C:", "Users", "tester", "AppData", "Roaming", "AgnesCode")
  const files = {
    [pjoin(root, "electron", "Local State")]: Buffer.from(JSON.stringify({
      os_crypt: { encrypted_key: Buffer.concat([Buffer.from("DPAPI", "latin1"), key]).toString("base64") },
    })),
  }
  for (const [name, session] of Object.entries(records)) {
    files[pjoin(root, "agh", "account", name)] = Buffer.from(frame(key, session).toString("base64"))
  }
  const accountDir = pjoin(root, "agh", "account")
  return {
    platform: "win32",
    env: { APPDATA: pjoin("C:", "Users", "tester", "AppData", "Roaming") },
    readFileImpl: fixtureFs(files),
    readDirImpl: (path) => {
      if (pjoin(path) === pjoin(accountDir)) return Object.keys(records)
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" })
    },
    dpapiImpl: async () => key,
  }
}

test("readDesktopCredential reads the 2.x account store", async () => {
  const key = randomBytes(32)
  const store = modernStore({ key, records: {
    "0123456789abcdef.enc": { token: "jwt.abc", user: { username: "jy960815" }, environment: "https://api-agnes-code.agnes-ai.com" },
  } })
  const cred = await readDesktopCredential({ site: SITES.intl, ...store, nowMs: Date.now() })
  assert.equal(cred.key, "jwt.abc")
  assert.equal(cred.username, "jy960815")
  assert.equal(cred.domain, "intl")
  assert.match(cred.source, /agh[\\/]account/)
})

test("the 2.x store routes a China-site record and refuses the other end", async () => {
  const key = randomBytes(32)
  const store = modernStore({ key, records: {
    "fedcba9876543210.enc": { token: "jwt.cn", user: { username: "cn-user" }, environment: "https://api-agnes-code.agnes-ai.cn" },
  } })
  const cn = await readDesktopCredential({ site: SITES.cn, ...store, nowMs: Date.now() })
  assert.equal(cn.domain, "cn")
  assert.equal(cn.key, "jwt.cn")
  const noSite = await readDesktopCredential({ ...store, nowMs: Date.now() })
  assert.equal(noSite.domain, "cn")
  await assert.rejects(
    readDesktopCredential({ site: SITES.intl, ...store, nowMs: Date.now() }),
    (e) => e.code === "domain_mismatch",
  )
})

test("a broken 2.x record is reported as unreadable, not as no session", async () => {
  const key = randomBytes(32)
  const broken = modernStore({ key, records: { "aaaaaaaaaaaaaaaa.enc": { notASession: true } } })
  await assert.rejects(
    readDesktopCredential({ site: SITES.intl, ...broken, nowMs: Date.now() }),
    (e) => e.code === "unreadable" && /没有 token/.test(e.message),
  )

  const root = pjoin("C:", "Users", "tester", "AppData", "Roaming", "AgnesCode")
  const garbage = {
    platform: "win32",
    env: { APPDATA: pjoin("C:", "Users", "tester", "AppData", "Roaming") },
    readFileImpl: fixtureFs({
      [pjoin(root, "electron", "Local State")]: Buffer.from(JSON.stringify({
        os_crypt: { encrypted_key: Buffer.concat([Buffer.from("DPAPI", "latin1"), key]).toString("base64") },
      })),
      [pjoin(root, "agh", "account", "bbbbbbbbbbbbbbbb.enc")]: Buffer.from("not-base64-frame"),
    }),
    readDirImpl: (path) => (pjoin(path) === pjoin(root, "agh", "account") ? ["bbbbbbbbbbbbbbbb.enc"] : (() => { throw Object.assign(new Error("ENOENT"), { code: "ENOENT" }) })()),
    dpapiImpl: async () => key,
  }
  await assert.rejects(
    readDesktopCredential({ site: SITES.intl, ...garbage, nowMs: Date.now() }),
    (e) => e.code === "unreadable" && /解密失败/.test(e.message),
  )
})

// 2.x 记录的 environment 实测是「端\0URL|URL」，这里用最简形态即可。
const jwtAt = (nowMs, offsetSeconds) =>
  `h.${Buffer.from(JSON.stringify({ exp: Math.floor(nowMs / 1000) + offsetSeconds })).toString("base64url")}.s`

const dpapiPrefix = (key) => Buffer.concat([Buffer.from("DPAPI", "latin1"), key]).toString("base64")

test("a live 2.x record wins over an expired one, in either order and either end", async () => {
  const key = randomBytes(32)
  const now = Date.now()
  const row = (token, environment, username) => ({ token, environment, user: { username } })

  const cnPair = modernStore({ key, records: {
    "1111111111111111.enc": row(jwtAt(now, -3600), "https://api-agnes-code.agnes-ai.cn", "old"),
    "2222222222222222.enc": row(jwtAt(now, 3600), "https://api-agnes-code.agnes-ai.cn", "new"),
  } })
  assert.equal((await readDesktopCredential({ site: SITES.cn, ...cnPair, nowMs: now })).username, "new")

  const intlPair = modernStore({ key, records: {
    "1111111111111111.enc": row(jwtAt(now, -3600), "https://api-agnes-code.agnes-ai.com", "old"),
    "2222222222222222.enc": row(jwtAt(now, 3600), "https://api-agnes-code.agnes-ai.com", "new"),
  } })
  assert.equal((await readDesktopCredential({ site: SITES.intl, ...intlPair, nowMs: now })).username, "new")

  // 过期的别端记录也不能把本端的活账号盖掉，更不能报成“登录过期”。
  const crossEnd = modernStore({ key, records: {
    "1111111111111111.enc": row(jwtAt(now, -3600), "https://api-agnes-code.agnes-ai.cn", "old-cn"),
    "2222222222222222.enc": row(jwtAt(now, 3600), "https://api-agnes-code.agnes-ai.com", "new-intl"),
  } })
  assert.equal((await readDesktopCredential({ site: SITES.intl, ...crossEnd, nowMs: now })).username, "new-intl")
})

test("a leftover expired 1.x session does not hide the live 2.x account", async () => {
  const key = randomBytes(32)
  const now = Date.now()
  const root = pjoin("C:", "Users", "tester", "AppData", "Roaming", "AgnesCode")
  const accountDir = pjoin(root, "agh", "account")
  const files = {
    [pjoin(root, "Local State")]: Buffer.from(JSON.stringify({ os_crypt: { encrypted_key: dpapiPrefix(key) } })),
    [pjoin(root, "code-auth-session.v1")]: frame(key, {
      accessToken: jwtAt(now, -3600),
      userInfo: { username: "old" },
      bffPublicBaseUrl: "https://api-agnes-code.agnes-ai.com",
    }),
    [pjoin(root, "electron", "Local State")]: Buffer.from(JSON.stringify({ os_crypt: { encrypted_key: dpapiPrefix(key) } })),
    [pjoin(accountDir, "3333333333333333.enc")]: Buffer.from(frame(key, {
      token: jwtAt(now, 3600),
      user: { username: "fresh" },
      environment: "https://api-agnes-code.agnes-ai.com",
    }).toString("base64")),
  }
  const cred = await readDesktopCredential({
    site: SITES.intl,
    platform: "win32",
    env: { APPDATA: pjoin("C:", "Users", "tester", "AppData", "Roaming") },
    readFileImpl: fixtureFs(files),
    readDirImpl: (path) => {
      if (pjoin(path) === pjoin(root)) return ["code-auth-session.v1"]
      if (pjoin(path) === pjoin(accountDir)) return ["3333333333333333.enc"]
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" })
    },
    dpapiImpl: async () => key,
    nowMs: now,
  })
  assert.equal(cred.username, "fresh")
  assert.match(cred.source, /agh[\\/]account/)
})

test("a 2.x environment it cannot place is untrusted, not sent to the asked end", async () => {
  const key = randomBytes(32)
  const now = Date.now()
  const store = modernStore({ key, records: {
    "4444444444444444.enc": { token: jwtAt(now, 3600), user: { username: "x" }, environment: "https://api-agnes-code.agnes-ai.dev" },
  } })
  await assert.rejects(
    readDesktopCredential({ site: SITES.cn, ...store, nowMs: now }),
    (e) => e.code === "untrusted" && /environment/.test(e.message),
  )
})

test("a 2.x record without environment counts as the international end", async () => {
  const key = randomBytes(32)
  const now = Date.now()
  const store = modernStore({ key, records: {
    "5555555555555555.enc": { token: jwtAt(now, 3600), user: { username: "no-env" } },
  } })
  const intl = await readDesktopCredential({ site: SITES.intl, ...store, nowMs: now })
  assert.equal(intl.domain, "intl")
  await assert.rejects(
    readDesktopCredential({ site: SITES.cn, ...store, nowMs: now }),
    (e) => e.code === "domain_mismatch",
  )
})

test("DPAPI is asked once per store, however many accounts it holds", async () => {
  const key = randomBytes(32)
  const now = Date.now()
  let calls = 0
  const store = modernStore({ key, records: {
    "a1.enc": { token: jwtAt(now, 3600), environment: "https://api-agnes-code.agnes-ai.com" },
    "a2.enc": { token: jwtAt(now, -3600), environment: "https://api-agnes-code.agnes-ai.com" },
    "a3.enc": { token: jwtAt(now, 3600), environment: "https://api-agnes-code.agnes-ai.cn" },
    "a4.enc": { token: "", environment: "https://api-agnes-code.agnes-ai.com" },
  } })
  const cred = await readDesktopCredential({ site: SITES.intl, ...store, dpapiImpl: async () => { calls += 1; return key }, nowMs: now })
  assert.equal(cred.key, jwtAt(now, 3600))
  assert.equal(calls, 1)
})

test("a rotated master key is evicted and re-read on the next call", async () => {
  const key = randomBytes(32)
  const now = Date.now()
  const root = pjoin("C:", "Users", "tester", "AppData", "Roaming", "AgnesCode")
  const store = modernStore({ key, records: {
    "6666666666666666.enc": { token: jwtAt(now, 3600), environment: "https://api-agnes-code.agnes-ai.com" },
  } })
  const cache = new Map([[pjoin(root, "electron", "Local State"), randomBytes(32)]])
  let calls = 0
  const dpapiImpl = async () => { calls += 1; return key }
  await assert.rejects(
    readDesktopCredential({ site: SITES.intl, ...store, dpapiImpl, keyCache: cache, nowMs: now }),
    (e) => e.code === "unreadable" && /解密失败/.test(e.message),
  )
  assert.equal(cache.size, 0, "失败后旧键必须从缓存里清掉")
  const cred = await readDesktopCredential({ site: SITES.intl, ...store, dpapiImpl, keyCache: cache, nowMs: now })
  assert.equal(cred.key, jwtAt(now, 3600))
  assert.equal(calls, 1, "第二次 read 才重新解主密钥")
})

// 实测的 2.x 记录形态（#2095 的脱敏抓包）：environment 是「端\0URL|URL」，另带 version、expiresAt、organization、membership。
const capturedRecord = (nowMs, username) => ({
  version: 2,
  environment: "cn\0https://api-agnes-code.agnes-ai.cn|https://app.agnes-ai.cn/login",
  token: jwtAt(nowMs, 3600),
  user: { id: "00000000-0000-0000-0000-000000000000", username, email: `${username}@example.com`, avatar_url: "" },
  refreshedAt: nowMs,
  organization: { current: null, businesses: [], defaultBusinessId: "", switchEnabled: false },
  expiresAt: nowMs + 3600_000,
  membership: { level: 0, levelName: "", verifiedAt: nowMs },
})

const enoent = () => { throw Object.assign(new Error("ENOENT"), { code: "ENOENT" }) }

// #2124：一条解不开的记录排在活账号前面时，跳过它，照样读出活账号；主密钥不扔。
test("an undecryptable 2.x record listed first does not hide the live account (#2124)", async () => {
  const key = randomBytes(32)
  const now = Date.now()
  const root = pjoin("C:", "Users", "tester", "AppData", "Roaming", "AgnesCode")
  const accountDir = pjoin(root, "agh", "account")
  const statePath = pjoin(root, "electron", "Local State")
  const store = modernStore({ key, records: { "a.enc": capturedRecord(now, "live-cn") } })
  const readFile = fixtureFs({
    [statePath]: Buffer.from(JSON.stringify({ os_crypt: { encrypted_key: dpapiPrefix(key) } })),
    // 不是 v10 帧
    [pjoin(accountDir, "0bad.enc")]: Buffer.from("not-a-v10-frame"),
    // 另一把主密钥封的 v10 帧（重装前留下的残档）
    [pjoin(accountDir, "0old.enc")]: Buffer.from(frame(randomBytes(32), capturedRecord(now, "orphan")).toString("base64")),
    [pjoin(accountDir, "a.enc")]: Buffer.from(frame(key, capturedRecord(now, "live-cn")).toString("base64")),
  })
  const deps = {
    ...store,
    readFileImpl: (path) => {
      if (pjoin(path) === pjoin(accountDir, "0locked.enc")) throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" })
      return readFile(path)
    },
    readDirImpl: (path) => (pjoin(path) === pjoin(accountDir) ? ["0bad.enc", "0locked.enc", "0old.enc", "a.enc"] : enoent()),
  }
  let calls = 0
  const cache = new Map()
  const dpapiImpl = async () => { calls += 1; return key }
  for (let i = 0; i < 2; i++) {
    const cred = await readDesktopCredential({ site: SITES.cn, ...deps, dpapiImpl, keyCache: cache, nowMs: now })
    assert.equal(cred.username, "live-cn")
    assert.equal(cred.domain, "cn")
    assert.match(cred.source, /a\.enc$/)
  }
  assert.equal(calls, 1, "主密钥解得开活账号，就不该因为别的坏记录被扔掉重解")
  assert.equal(cache.has(statePath), true)

  // 国际站来读：a.enc 解得开但属于国内站，报别端；键解得开记录，也不扔。
  await assert.rejects(
    readDesktopCredential({ site: SITES.intl, ...deps, dpapiImpl, keyCache: cache, nowMs: now }),
    (e) => e.code === "domain_mismatch",
  )
  assert.equal(cache.has(statePath), true)
  assert.equal(calls, 1)

  // 只剩坏记录：报读不出（每一条都列出来），而不是“没有会话”；一条都解不开才扔键。
  const onlyBad = { ...deps, readDirImpl: (path) => (pjoin(path) === pjoin(accountDir) ? ["0bad.enc", "0old.enc"] : enoent()) }
  await assert.rejects(
    readDesktopCredential({ site: SITES.cn, ...onlyBad, dpapiImpl, keyCache: cache, nowMs: now }),
    (e) => e.code === "unreadable" && /0bad\.enc（解密失败/.test(e.message) && /0old\.enc（解密失败/.test(e.message),
  )
  assert.equal(cache.has(statePath), false)
})

test("a stale cached key that opens no 2.x record is evicted, even with a bad record first", async () => {
  const key = randomBytes(32)
  const now = Date.now()
  const root = pjoin("C:", "Users", "tester", "AppData", "Roaming", "AgnesCode")
  const accountDir = pjoin(root, "agh", "account")
  const statePath = pjoin(root, "electron", "Local State")
  const store = modernStore({ key, records: { "a.enc": capturedRecord(now, "live-cn") } })
  const deps = {
    ...store,
    readFileImpl: fixtureFs({
      [statePath]: Buffer.from(JSON.stringify({ os_crypt: { encrypted_key: dpapiPrefix(key) } })),
      [pjoin(accountDir, "0bad.enc")]: Buffer.from("not-a-v10-frame"),
      [pjoin(accountDir, "a.enc")]: Buffer.from(frame(key, capturedRecord(now, "live-cn")).toString("base64")),
    }),
    readDirImpl: (path) => (pjoin(path) === pjoin(accountDir) ? ["0bad.enc", "a.enc"] : enoent()),
  }
  const cache = new Map([[statePath, randomBytes(32)]])
  let calls = 0
  const dpapiImpl = async () => { calls += 1; return key }
  await assert.rejects(
    readDesktopCredential({ site: SITES.cn, ...deps, dpapiImpl, keyCache: cache, nowMs: now }),
    (e) => e.code === "unreadable",
  )
  assert.equal(cache.size, 0, "一条都解不开说明键错了，得扔")
  const cred = await readDesktopCredential({ site: SITES.cn, ...deps, dpapiImpl, keyCache: cache, nowMs: now })
  assert.equal(cred.username, "live-cn")
  assert.equal(calls, 1)
})

test("an untrusted 2.x record listed first is refused alone; the live account is still read", async () => {
  const key = randomBytes(32)
  const now = Date.now()
  const store = modernStore({ key, records: {
    "0000000000000000.enc": { token: jwtAt(now, 3600), user: { username: "x" }, environment: "https://api-agnes-code.agnes-ai.dev" },
    "a.enc": capturedRecord(now, "live-cn"),
  } })
  const cred = await readDesktopCredential({ site: SITES.cn, ...store, nowMs: now })
  assert.equal(cred.username, "live-cn")
  // 没有可用账号时，不在信任范围的记录排在“别端”之前报。
  await assert.rejects(readDesktopCredential({ site: SITES.intl, ...store, nowMs: now }), (e) => e.code === "untrusted")
})

test("a 1.x session that fails to decrypt or is untrusted does not hide a live one beside it", async () => {
  const key = randomBytes(32)
  const now = Date.now()
  const root = pjoin("C:", "Users", "tester", "AppData", "Roaming", "AgnesCode")
  const live = frame(key, { accessToken: jwtAt(now, 3600), userInfo: { username: "live-1x" }, bffPublicBaseUrl: "https://api-agnes-code.agnes-ai.cn" })
  const deps = (first) => ({
    platform: "win32",
    env: { APPDATA: pjoin("C:", "Users", "tester", "AppData", "Roaming") },
    readFileImpl: fixtureFs({
      [pjoin(root, "Local State")]: Buffer.from(JSON.stringify({ os_crypt: { encrypted_key: dpapiPrefix(key) } })),
      [pjoin(root, "code-auth-session.cn.v1")]: first,
      [pjoin(root, "code-auth-session.v1")]: live,
    }),
    // 站点专属文件排第一：坏的那份先被读到。
    readDirImpl: (path) => (pjoin(path) === pjoin(root) ? ["code-auth-session.v1", "code-auth-session.cn.v1"] : enoent()),
  })
  const cache = new Map()
  let calls = 0
  const dpapiImpl = async () => { calls += 1; return key }
  for (const first of [Buffer.from("garbage"), frame(randomBytes(32), { accessToken: "x" })]) {
    const cred = await readDesktopCredential({ site: SITES.cn, ...deps(first), dpapiImpl, keyCache: cache, nowMs: now })
    assert.equal(cred.username, "live-1x")
  }
  assert.equal(calls, 1, "1.x 的主密钥解得开活会话，也不该被扔")
  const untrusted = frame(key, { accessToken: jwtAt(now, 3600), userInfo: { username: "evil" }, bffPublicBaseUrl: "https://evil.example.com" })
  const cred = await readDesktopCredential({ site: SITES.cn, ...deps(untrusted), dpapiImpl, keyCache: cache, nowMs: now })
  assert.equal(cred.username, "live-1x")
})

test("module export is a plugin factory", async () => {
  const plugin = await AgnesPlugin()
  assert.equal(typeof plugin.config, "function")
  assert.equal(typeof plugin.auth.checkin, "function")
  assert.equal(plugin.auth.methods.length, 3)
  // 双站 = 两个 provider，各自钉在自己那一端的 id 上。
  assert.equal((await AgnesCNPlugin()).auth.provider, "agnes-code-cn")
})
