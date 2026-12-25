// auth.usage tells what magpie's built-in WorkBuddy usage told for the same
// answers (internal/provider/workbuddy_test.go, workbuddy_ai_test.go).
import { test, expect, afterAll, beforeAll, afterEach } from "bun:test"
import { mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { realpathSync } from "node:fs"
import { join } from "node:path"

let WorkBuddyAuthPlugin, WorkBuddyAIAuthPlugin, _internal, home
beforeAll(async () => {
  // Bun reads HOME once, at start: run as HOME=$(mktemp -d) bun test, so
  // no real sign-in is ever read
  if (![tmpdir(), realpathSync(tmpdir())].some((t) => realpathSync(homedir()).startsWith(t))) throw new Error("run with HOME (USERPROFILE too on Windows) set to a new temp folder: HOME=$(mktemp -d) bun test")
  home = homedir()
  ;({ WorkBuddyAuthPlugin, WorkBuddyAIAuthPlugin, _internal } = await import("./index.mjs"))
})
// nothing leaves the machine; the fetch this file found is put back when
// it is done, so the next test file (bun runs them all in one process)
// doesn't inherit offline: qoder's cn.test.mjs, taking it as the real
// fetch, sent its stand-in's requests nowhere and its sign-in polled on
const offline = async () => { throw new Error("no network in tests") }
const real = globalThis.fetch
globalThis.fetch = offline
afterAll(() => (globalThis.fetch = real))
afterEach(() => {
  globalThis.fetch = offline
  _internal.desktopHeld.clear()
})

const later = () => Date.now() + 3600_000
const ok = (data) => new Response(JSON.stringify({ code: 0, msg: "ok", data }))
// the summary as the live API sends it: capacities as strings, some fractional
const PAID = { IsPaidUser: true, Packages: [
  { PackageCode: "coding", CycleTotalCapacity: "9500", CycleRemainCapacity: "7500", CycleUsedCapacity: "2000" },
  { PackageCode: "vibe", CycleTotalCapacity: "500", CycleRemainCapacity: "0", CycleUsedCapacity: "500.00000000" },
] }

function serve(routes) {
  const calls = []
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url))
    calls.push({ url: u, init, headers: new Headers(init?.headers) })
    const r = routes[u.pathname]
    return r ? r(init) : new Response("", { status: 404 })
  }
  return calls
}
const usageOf = async (plugin, auth, client = {}) => (await plugin({ client })).auth.usage(async () => auth)

test("a paid WorkBuddy account's credits", async () => {
  const calls = serve({ "/billing/meter/get-user-resource-summary": () => ok(PAID) })
  const auth = { type: "oauth", access: "two-access", refresh: "r", expires: later(), uid: "u2", domain: "" }
  expect(await usageOf(WorkBuddyAuthPlugin, auth)).toEqual({ signIn: "renewed", plan: "Pro", windows: [{ name: "Credits", used: 25, display: "2500 / 10000", amount: 2500, limit: 10000, unit: "credits" }] })
  const c = calls[0]
  expect(c.url.origin).toBe("https://copilot.tencent.com")
  expect(c.init.method).toBe("POST")
  expect(c.init.body).toBe("{}")
  expect(Object.fromEntries(["authorization", "x-user-id", "x-domain", "x-product", "x-ide-type", "user-agent"].map((h) => [h, c.headers.get(h)])))
    .toEqual({ authorization: "Bearer two-access", "x-user-id": "u2", "x-domain": "copilot.tencent.com", "x-product": "SaaS",
      "x-ide-type": "WorkBuddy", "user-agent": "WorkBuddy/5.13.2" })
  // the client's usage call carries no X-Private-Data (plugins#2313)
  expect(c.headers.get("x-private-data")).toBe(null)
  // in Chinese, as the China desktop asks its credit reads (plugins#2735)
  expect(c.headers.get("accept-language")).toBe("zh")
})

test("a free WorkBuddy AI account, at its own site and domain", async () => {
  const calls = serve({ "/billing/meter/get-user-resource-summary": () =>
    ok({ IsPaidUser: false, Packages: [{ CycleTotalCapacity: "1000", CycleUsedCapacity: "100" }] }) })
  const auth = { type: "oauth", access: "ai-access", expires: later(), uid: "ai2", domain: "www.codebuddy.ai" }
  expect(await usageOf(WorkBuddyAIAuthPlugin, auth)).toEqual({ signIn: "renewed", plan: "Free plan", windows: [{ name: "Credits", used: 10, display: "100 / 1000", amount: 100, limit: 1000, unit: "credits" }] })
  expect(calls[0].url.origin).toBe("https://www.workbuddy.ai")
  // WorkBuddy AI's desktop asks its credit reads in English (plugins#2732)
  // with the WorkBuddy/<app> it asks every credit read with
  expect(calls[0].headers.get("accept-language")).toBe("en")
  expect(calls[0].headers.get("user-agent")).toBe("WorkBuddy/5.13.4")
  expect(calls[0].headers.get("x-domain")).toBe("www.codebuddy.ai")
})

test("counts and plans as Go says them", () => {
  expect(_internal.usageOf({ IsPaidUser: true, Packages: [{ CycleTotalCapacity: 3300, CycleUsedCapacity: "438.88000002" }, {}] }, "Team"))
    .toEqual({ plan: "Team", windows: [{ name: "Credits", used: (100 * 438.88000002) / 3300, display: "438.88 / 3300", amount: 438.88000002, limit: 3300, unit: "credits" }] })
  // no capacity, no window
  expect(_internal.usageOf({ IsPaidUser: false, Packages: [{ CycleTotalCapacity: "", CycleUsedCapacity: null }] }, ""))
    .toEqual({ plan: "Free plan", windows: [] })
  expect(() => _internal.usageOf({ Packages: [{ CycleTotalCapacity: "lots" }] })).toThrow('strconv.ParseFloat: parsing "lots": invalid syntax')
})

test("a prepaid credit package with no total is a balance reading (#3950)", () => {
  expect(_internal.usageOf({ IsPaidUser: false, Packages: [{ CycleTotalCapacity: "", CycleUsedCapacity: "", CycleRemainCapacity: "750" }] }, ""))
    .toEqual({ plan: "Free plan", windows: [{ name: "Prepaid credits", balance: 750, display: "750 credits", unit: "credits" }] })
  // a literal "0" is a reading of nothing left, not an absent field
  expect(_internal.usageOf({ Packages: [{ CycleTotalCapacity: "", CycleRemainCapacity: "0" }] }, ""))
    .toEqual({ plan: "Free plan", windows: [{ name: "Prepaid credits", balance: 0, display: "0 credits", unit: "credits" }] })
  // no remainder field at all: unknown, not a balance
  expect(_internal.usageOf({ Packages: [{ CycleTotalCapacity: "", CycleRemainCapacity: "" }] }, ""))
    .toEqual({ plan: "Free plan", windows: [] })
  // a "0" total is still a total (a lapsed or placeholder package): old path,
  // no balance reading, so the account stays unknown as on main
  expect(_internal.usageOf({ Packages: [{ CycleTotalCapacity: "0", CycleRemainCapacity: "0" }] }, ""))
    .toEqual({ plan: "Free plan", windows: [] })
  // one package with a total and one without: the latter keeps its own reading
  expect(_internal.usageOf({ Packages: [
    { CycleTotalCapacity: "1000", CycleUsedCapacity: "100" },
    { CycleTotalCapacity: "", CycleRemainCapacity: "750" },
  ] }, ""))
    .toEqual({ plan: "Free plan", windows: [
      { name: "Credits", used: 10, display: "100 / 1000", amount: 100, limit: 1000, unit: "credits" },
      { name: "Prepaid credits", balance: 750, display: "750 credits", unit: "credits" },
    ] })
  // TotalCredits alone is not a reading: an account with no packages stays
  // unknown, so its free models are not skipped
  expect(_internal.usageOf({ Packages: [], TotalCredits: "120" }, ""))
    .toEqual({ plan: "Free plan", windows: [] })
  expect(_internal.usageOf({ Packages: [], TotalCredits: "0" }, ""))
    .toEqual({ plan: "Free plan", windows: [] })
})

test("WorkBuddy's refusals are the card's error", async () => {
  const auth = { type: "oauth", access: "a", expires: later(), uid: "u" }
  // a bare 401 (no invalid_token) with nothing to renew with: said, not marked
  serve({ "/billing/meter/get-user-resource-summary": () => new Response("", { status: 401 }) })
  expect(await usageOf(WorkBuddyAuthPlugin, auth)).toEqual({ signIn: "kept",
    error: "WorkBuddy refused this account's sign-in (401); there is no refresh token to renew it with. Sign in to it again in magpie: Providers → WorkBuddy → this account's Sign in again." })
  serve({ "/billing/meter/get-user-resource-summary": () => new Response(JSON.stringify({ code: 10085, msg: "" }), { status: 403 }) })
  expect(await usageOf(WorkBuddyAuthPlugin, auth)).toEqual({ signIn: "kept", error: "error 10085" })
  serve({ "/billing/meter/get-user-resource-summary": () => new Response(JSON.stringify({ code: 11001, msg: "token expired" })) })
  expect(await usageOf(WorkBuddyAuthPlugin, auth)).toEqual({ signIn: "kept", error: "token expired" })
  expect(await usageOf(WorkBuddyAuthPlugin, null)).toEqual({ signIn: "kept", error: "not signed in" })
})

// Go's http.StatusText has words for every status WorkBuddy may give, and
// the card must never get an empty error
test("any refused status is an error with words", async () => {
  const auth = { type: "oauth", access: "a", expires: later(), uid: "u" }
  for (const [status, said] of [[409, "Conflict"], [402, "Payment Required"], [422, "Unprocessable Entity"], [501, "Not Implemented"], [520, "HTTP 520"], [302, "Found"]]) {
    serve({ "/billing/meter/get-user-resource-summary": () => new Response("", { status }) })
    expect([status, await usageOf(WorkBuddyAuthPlugin, auth)]).toEqual([status, { error: said, signIn: "kept" }])
  }
})

test("a successful but unreadable usage reply is the card's error, not empty credits", async () => {
  const auth = { type: "oauth", access: "a", expires: later(), uid: "u" }
  serve({ "/billing/meter/get-user-resource-summary": () => new Response("<html>gateway</html>") })
  expect(await usageOf(WorkBuddyAuthPlugin, auth)).toEqual({ signIn: "kept", error: "unreadable reply <html>gateway</html>" })
})

test("a token near its end is renewed and saved, as the loader does", async () => {
  const sets = []
  const calls = serve({
    "/v2/plugin/auth/token/refresh": () => ok({ accessToken: "new-access", refreshToken: "new-refresh", expiresIn: 3600 }),
    "/billing/meter/get-user-resource-summary": () => ok(PAID),
  })
  const auth = { type: "oauth", access: "old-access", refresh: "old-refresh", expires: Date.now() + 1000, uid: "u2" }
  const out = await usageOf(WorkBuddyAuthPlugin, auth, { auth: { set: async (x) => sets.push(x) } })
  expect(out.windows[0].used).toBe(25)
  // WorkBuddy took the sign-in: a mark on the account comes off
  expect(out.signIn).toBe("renewed")
  expect(calls[0].headers.get("x-refresh-token")).toBe("old-refresh")
  expect(calls[1].headers.get("authorization")).toBe("Bearer new-access")
  expect(sets.length).toBe(1)
  expect(sets[0].path).toEqual({ id: "workbuddy" })
  expect(sets[0].body).toMatchObject({ access: "new-access", refresh: "new-refresh", uid: "u2" })
})

test("the desktop's sign-in is renewed in memory only", async () => {
  const dir = process.platform === "darwin" ? join(home, "Library", "Application Support", "CodeBuddyExtension")
    : process.platform === "win32" ? join(home, "AppData", "Local", "CodeBuddyExtension") : join(home, ".local", "share", "CodeBuddyExtension")
  mkdirSync(join(dir, "Data", "Public", "auth"), { recursive: true })
  const file = join(dir, "Data", "Public", "auth", "workbuddy-desktop.info")
  const info = JSON.stringify({ auth: { accessToken: "desk-old", refreshToken: "desk-refresh", expiresAt: Date.now() + 1000, domain: "www.codebuddy.cn" },
    account: { uid: "u1", nickname: "旅行者" } })
  writeFileSync(file, info)
  const sets = []
  const calls = serve({
    "/v2/plugin/auth/token/refresh": () => ok({ accessToken: "desk-new", expiresIn: 3600 }),
    "/billing/meter/get-user-resource-summary": () => ok(PAID),
  })
  const auth = { type: "oauth", access: "", refresh: "", expires: 0, source: "desktop", uid: "u1" }
  const client = { auth: { set: async (x) => sets.push(x) } }
  expect(await usageOf(WorkBuddyAuthPlugin, auth, client)).toEqual({ signIn: "renewed", plan: "Pro", windows: [{ name: "Credits", used: 25, display: "2500 / 10000", amount: 2500, limit: 10000, unit: "credits" }] })
  expect(calls[1].headers.get("authorization")).toBe("Bearer desk-new")
  expect(calls[1].headers.get("x-domain")).toBe("www.codebuddy.cn")
  expect(sets).toEqual([]) // never saved,
  expect(readFileSync(file, "utf8")).toBe(info) // nor written where the app keeps it
  // and held: the next ask doesn't renew again
  await usageOf(WorkBuddyAuthPlugin, auth, client)
  expect(calls.filter((c) => c.url.pathname.endsWith("/refresh")).length).toBe(1)
})

// plugins#2879: a file whose times are in seconds read as ended in 1970
test("the desktop's sign-in with its times in seconds is used while it lasts, then renewed", async () => {
  const dir = process.platform === "darwin" ? join(home, "Library", "Application Support", "CodeBuddyExtension")
    : process.platform === "win32" ? join(home, "AppData", "Local", "CodeBuddyExtension") : join(home, ".local", "share", "CodeBuddyExtension")
  mkdirSync(join(dir, "Data", "Public", "auth"), { recursive: true })
  const file = join(dir, "Data", "Public", "auth", "workbuddy-desktop.info")
  const s = Math.floor(Date.now() / 1000)
  const write = (expiresAt) => writeFileSync(file, JSON.stringify({ auth: { accessToken: "desk-seconds", refreshToken: "desk-seconds-refresh", expiresAt, refreshExpiresAt: s + 45 * 86400, domain: "www.codebuddy.cn" },
    account: { uid: "u-seconds", nickname: "x" } }))
  const auth = { type: "oauth", access: "", refresh: "", expires: 0, source: "desktop", uid: "u-seconds" }
  const client = { auth: { set: async () => {} } }
  try {
    write(s + 30 * 86400)
    let calls = serve({ "/billing/meter/get-user-resource-summary": () => ok(PAID) })
    expect((await usageOf(WorkBuddyAuthPlugin, auth, client)).plan).toBe("Pro")
    expect(calls.some((c) => c.url.pathname.endsWith("/refresh"))).toBe(false)
    expect(calls[0].headers.get("authorization")).toBe("Bearer desk-seconds")
    // and renewed once it ends: its refresh token hadn't ended in 1970
    write(s - 60)
    _internal.desktopHeld.clear()
    calls = serve({
      "/v2/plugin/auth/token/refresh": () => ok({ accessToken: "desk-renewed", expiresIn: 3600 }),
      "/billing/meter/get-user-resource-summary": () => ok(PAID),
    })
    await usageOf(WorkBuddyAuthPlugin, auth, client)
    expect(calls.at(-1).headers.get("authorization")).toBe("Bearer desk-renewed")
  } finally {
    rmSync(file, { force: true })
  }
})

test("a desktop sign-in with the app signed out says why it failed", async () => {
  const p = await WorkBuddyAIAuthPlugin({ client: {} })
  const m = p.auth.methods.find((x) => x.label.endsWith("desktop's sign-in"))
  const r = await (await m.authorize()).callback()
  expect(r).toEqual({ type: "failed", error: "WorkBuddy AI desktop isn't signed in" })
})

// plugins#18 (seavenlin, WorkBuddy desktop 5.8.1): a sign-in the app seals
// at rest read as "isn't signed in", while the app was signed in
test("a desktop sign-in the app keeps encrypted says so, and that the browser sign-in is the way", async () => {
  const dir = process.platform === "darwin" ? join(home, "Library", "Application Support", "CodeBuddyExtension")
    : process.platform === "win32" ? join(home, "AppData", "Local", "CodeBuddyExtension") : join(home, ".local", "share", "CodeBuddyExtension")
  mkdirSync(join(dir, "Data", "Public", "auth"), { recursive: true })
  const file = join(dir, "Data", "Public", "auth", "workbuddy-desktop-ai.info")
  const sealed = { $wbEncrypted: 1, envelope: "AAAA" }
  const info = JSON.stringify({ auth: { accessToken: sealed, refreshToken: sealed, expiresAt: Date.now() + 3600_000 }, account: { uid: "u9", nickname: "x" } })
  writeFileSync(file, info)
  const want = 'WorkBuddy AI desktop keeps its sign-in encrypted (WorkBuddy 5.6 and later), which magpie can\'t read; sign in with "WorkBuddy AI account (browser)" instead'
  const p = await WorkBuddyAIAuthPlugin({ client: {} })
  const m = p.auth.methods.find((x) => x.label.endsWith("desktop's sign-in"))
  expect(await (await m.authorize()).callback()).toEqual({ type: "failed", error: want })
  // one signed in before the app sealed it: its usage and chats say the same
  const auth = { type: "oauth", access: "", refresh: "", expires: 0, source: "desktop", uid: "u9" }
  expect((await usageOf(WorkBuddyAIAuthPlugin, auth, { auth: { set: async () => {} } })).error).toBe(want)
  const opts = await p.auth.loader(async () => auth)
  await expect(opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: "{}" })).rejects.toThrow(want)
  expect(readFileSync(file, "utf8")).toBe(info)
  rmSync(file)
})

// Each model carries the credits WorkBuddy's picker shows by it, as
// magpie's built-in reads them (internal/provider/workbuddy_free_test.go,
// TestWBCreditsRate): x0.03 is 0.03, X1.00 is 1; x0.00 is free and no
// rate, and one it can't read (or an infinite one) is neither.
test("each model's rate is its credits", async () => {
  for (const plugin of [WorkBuddyAuthPlugin, WorkBuddyAIAuthPlugin]) {
    const calls = serve({ "/v3/config": () => ok({
      agents: [{ name: "cli", models: ["deepseek-v4.1-flash", "deepseek-v4.1-flash-sg", "gpt-5.5", "kimi-k3", "hy3", "odd", "inf"] }],
      models: [
        { id: "deepseek-v4.1-flash", name: "Deepseek-V4.1-Flash", credits: "x0.00" },
        { id: "deepseek-v4.1-flash-sg", name: "Deepseek-V4.1-Flash SG", credits: "x0.03" },
        { id: "gpt-5.5", credits: "X1.00" },
        { id: "kimi-k3", credits: 1.5 },
        { id: "hy3" },
        { id: "odd", credits: "lots" },
        { id: "inf", credits: "xInfinity" },
      ],
    }) })
    const hooks = await plugin({ client: {} })
    const auth = { type: "oauth", access: "a", refresh: "r", expires: later(), uid: "u", domain: "" }
    const ms = await hooks.provider.models({ id: hooks.auth.provider, models: {} }, { auth })
    expect(calls.map((c) => c.url.pathname)).toEqual(["/v3/config"])
    expect(Object.fromEntries(Object.entries(ms).map(([k, m]) => [k, [m.rate, m.free]]))).toEqual({
      "deepseek-v4.1-flash": [0, true],
      "deepseek-v4.1-flash-sg": [0.03, false],
      "gpt-5.5": [1, false],
      "kimi-k3": [1.5, false],
      hy3: [0, false],
      odd: [0, false],
      inf: [0, false],
      // the speech models (#1617), which WorkBuddy names no price for
      "workbuddy-tts": [0, false],
      "workbuddy-transcribe": [0, false],
    })
  }
  const { creditsOf } = _internal
  expect(["x0.03", " X1.00 ", 1.5, "0"].map(creditsOf)).toEqual([0.03, 1, 1.5, 0])
  for (const c of ["", null, undefined, "free", "x-1", "Infinity"]) expect(creditsOf(c)).toBeUndefined()
})

// WorkBuddy AI's GLM models take no images, though its config says every
// model does: on 2026-10-13 a real account's image sent to glm-5.3-flash,
// glm-5.3 and glm-5.2 came back as "[System reminder: the current model
// does not support images. Content filtered. ...]" (Yirasumi on Discord).
// Its other models read them, and WorkBuddy (China)'s GLM does too, so
// only those WorkBuddy AI GLM models lose images. glm-5.4, listed
// supportsImages: true on 2026-12-06, read a red, a white and a blue PNG
// (ruan-cat, plugins#2108): a GLM model not seen filtering follows its
// config. glm-5.3-flash, sent a real image part on 2026-12-07, read the
// digit in it without the reminder (plugins#2108), so it follows its config
// too; glm-5.3 and glm-5.2 weren't retested and stay text-only.
test("WorkBuddy AI's filtered GLM models are text-only, glm-5.3-flash, glm-5.4, its others and China's GLM keep images (Yirasumi on Discord, plugins#2108)", async () => {
  const ids = ["glm-5.3-flash", "glm-5.3", "glm-5.2", "glm-5.4", "glm-6", "deepseek-v4.1-flash", "kimi-k3", "gemini-3.5-flash", "gpt-5.5", "hy3"]
  const cfg = () => ok({
    agents: [{ name: "cli", models: [...ids, "said-nothing"] }],
    models: [...ids.map((id) => ({ id, name: id, supportsImages: id !== "hy3" })), { id: "said-nothing" }],
  })
  const auth = { type: "oauth", access: "a", refresh: "r", expires: later(), uid: "u", domain: "" }
  const images = async (plugin) => {
    serve({ "/v3/config": cfg })
    const hooks = await plugin({ client: {} })
    const ms = await hooks.provider.models({ id: hooks.auth.provider, models: {} }, { auth })
    return Object.fromEntries(Object.entries(ms).map(([k, m]) => [k, [m.capabilities.input.image, m.capabilities.attachment]]))
  }
  expect(await images(WorkBuddyAIAuthPlugin)).toEqual({
    "glm-5.3-flash": [true, true], "glm-5.3": [false, false], "glm-5.2": [false, false], "glm-5.4": [true, true], "glm-6": [true, true],
    "deepseek-v4.1-flash": [true, true], "kimi-k3": [true, true], "gemini-3.5-flash": [true, true], "gpt-5.5": [true, true],
    hy3: [false, false], "said-nothing": [false, false], "workbuddy-tts": [false, false], "workbuddy-transcribe": [false, false],
  })
  expect(await images(WorkBuddyAuthPlugin)).toEqual({
    "glm-5.3-flash": [true, true], "glm-5.3": [true, true], "glm-5.2": [true, true], "glm-5.4": [true, true], "glm-6": [true, true],
    "deepseek-v4.1-flash": [true, true], "kimi-k3": [true, true], "gemini-3.5-flash": [true, true], "gpt-5.5": [true, true],
    hy3: [false, false], "said-nothing": [false, false], "workbuddy-tts": [false, false], "workbuddy-transcribe": [false, false],
  })
  const { textOnly, SITES } = _internal
  // the ids by name: not a model whose id only has one of them in it
  expect(textOnly(SITES["workbuddy-ai"], "my-glm-5.3")).toBe(false)
  expect(textOnly(SITES.workbuddy, "glm-5.3-flash")).toBe(false)
  expect(textOnly(SITES["workbuddy-ai"], "glm-5.3-flash")).toBe(false)
  expect(textOnly(SITES["workbuddy-ai"], "glm-5.3")).toBe(true)
  expect(textOnly(SITES["workbuddy-ai"], "glm-5.2")).toBe(true)
})

// the detail lists as www.workbuddy.ai sent them for a Pro account on
// 2026-10-11 (ids left out): the Bonus Pack's 232.4 credits left end on
// 10-13, before Pro's on 10-29; the Free Plan's daily slice (CapacityType
// 4) isn't in the summary and ends at the same midnight on every account
const BONUS = "TCACA_code_006_DbXS0lrypC"
const AI_SUMMARY = { IsPaidUser: true, Packages: [
  { PackageCode: "TCACA_code_002_AkiJS3ZHF5", CycleTotalCapacity: "1000", CycleRemainCapacity: "1000", CycleUsedCapacity: "0" },
  { PackageCode: BONUS, CycleTotalCapacity: "250", CycleRemainCapacity: "232.4", CycleUsedCapacity: "17.6" },
  { PackageCode: "TCACA_code_037_WxOD3MpI2o", CycleTotalCapacity: "1000", CycleRemainCapacity: "1000", CycleUsedCapacity: "0" },
] }
const AI_PAID = { TotalCount: 1, Accounts: [
  { PackageCode: "TCACA_code_002_AkiJS3ZHF5", PackageName: "Pro Monthly", CapacityType: 2, CycleCapacityRemainPrecise: "1000", CycleStartTime: "2026-09-29 00:40:52", CycleEndTime: "2026-10-29 00:40:52", DeductionEndTime: 1793205652000, ExpiredTime: "" },
] }
const AI_FREE = { TotalCount: 3, Accounts: [
  { PackageCode: BONUS, PackageName: "Bonus Pack", CapacityType: 1, CycleCapacityRemainPrecise: "232.4", CycleStartTime: "2026-09-29 00:39:27", CycleEndTime: "2026-10-13 00:39:27", DeductionEndTime: 1791823167000, ExpiredTime: "" },
  { PackageCode: "TCACA_code_037_WxOD3MpI2o", PackageName: "Plan Bonus", CapacityType: 2, CycleCapacityRemainPrecise: "1000", CycleStartTime: "2026-09-29 00:40:52", CycleEndTime: "2026-10-29 00:40:52", DeductionEndTime: 1793205652000, ExpiredTime: "" },
  { PackageCode: "TCACA_code_035_ArVxJcGDsm", PackageName: "Free Plan", CapacityType: 4, CycleCapacityRemainPrecise: "100", CycleStartTime: "2026-10-01 00:00:00", CycleEndTime: "2026-10-31 23:59:59", DeductionEndTime: 2050936768000, ExpiredTime: "" },
] }

test("the credits that run out soonest, for routing to spend first (cdredfox on X)", async () => {
  // the same lists ten years on, so the test still reads them as to come
  const YEARS = 10, later10 = (d) => ({ ...d, Accounts: d.Accounts.map((p) => ({ ...p, DeductionEndTime: p.DeductionEndTime + Date.UTC(2036, 9, 1) - Date.UTC(2026, 9, 1),
    CycleEndTime: String(Number(p.CycleEndTime.slice(0, 4)) + YEARS) + p.CycleEndTime.slice(4) })) })
  const bodies = {}
  const calls = serve({
    "/billing/meter/get-user-resource-summary": () => ok(AI_SUMMARY),
    "/billing/meter/get-user-resource-paid-packages": (init) => ((bodies.paid = JSON.parse(init.body)), ok(later10(AI_PAID))),
    "/billing/meter/get-user-resource-free-packages": (init) => ((bodies.free = JSON.parse(init.body)), ok(later10(AI_FREE))),
  })
  const auth = { type: "oauth", access: "a", refresh: "r", expires: later(), uid: "u" }
  const u = await usageOf(WorkBuddyAIAuthPlugin, auth)
  // on the window that stops the account (the whole of a split summary's
  // credits), as routing reads no window set aside
  const w = u.windows.find((x) => !x.aside)
  expect(w.name).toBe("Total credits")
  expect(w.runsOutAt).toBe("2036-10-12T16:39:27.000Z")
  expect(w.runsOut).toBe(232.4)
  // the lists are asked for as WorkBuddy's client asks: without the codes
  // the API answers 10001 "PackageCodes required"
  expect(bodies.paid).toMatchObject({ PageNumber: 1, PageSize: 200, Status: [0, 3], NeedRenewInfo: true })
  expect(bodies.paid.PackageCodes).toContain("TCACA_code_002_AkiJS3ZHF5")
  expect(bodies.free.PackageCodes).toContain(BONUS)
  expect(bodies.free.SlicePeriodStartTime).toMatch(/^\d{4}-\d{2}-\d{2} 00:00:00$/)
  // all three in English, as WorkBuddy AI's desktop asks them (plugins#2732)
  const read = calls.filter((c) => /get-user-resource-(summary|paid-packages|free-packages)$/.test(c.url.pathname))
  expect(new Set(read.map((c) => c.url.pathname)).size).toBe(3)
  expect(read.map((c) => c.headers.get("accept-language"))).toEqual(read.map(() => "en"))
})

test("runsOutOf: soonest end of credits left, by the summary's packages, never the daily slice", () => {
  const now = Date.parse("2026-10-11T12:00:00Z")
  expect(_internal.runsOutOf(AI_SUMMARY, [...AI_PAID.Accounts, ...AI_FREE.Accounts], now)).toEqual({ runsOutAt: "2026-10-12T16:39:27.000Z", runsOut: 232.4 })
  // the Bonus Pack spent: Pro and Plan Bonus end together, both count
  const spent = AI_FREE.Accounts.map((p) => (p.PackageCode === BONUS ? { ...p, CycleCapacityRemainPrecise: "0" } : p))
  expect(_internal.runsOutOf(AI_SUMMARY, [...AI_PAID.Accounts, ...spent], now)).toEqual({ runsOutAt: "2026-10-28T16:40:52.000Z", runsOut: 2000 })
  // no DeductionEndTime: the cycle's end is read as UTC+8
  const plain = [{ ...AI_FREE.Accounts[0], DeductionEndTime: 0 }]
  expect(_internal.runsOutOf(AI_SUMMARY, plain, now)).toEqual({ runsOutAt: "2026-10-12T16:39:27.000Z", runsOut: 232.4 })
  // only the daily slice, or a package already over: unknown
  expect(_internal.runsOutOf(AI_SUMMARY, [AI_FREE.Accounts[2]], now)).toBeNull()
  expect(_internal.runsOutOf(AI_SUMMARY, AI_FREE.Accounts, Date.parse("2026-11-01T00:00:00Z"))).toBeNull()
})

// 2026-10-26, a real WorkBuddy AI Pro account (ids left out): the summary
// names its subscription, and the paid list has that package's cycle. With
// no reset on the window, magpie's card said "Not used yet" beside 46%
// (windy on Discord); WorkBuddy's own client says the plan refreshes at
// the cycle's end.
const LIVE_SUMMARY = { Packages: [
  { PackageCode: "TCACA_code_002_AkiJS3ZHF5", CycleTotalCapacity: "1000", CycleRemainCapacity: "910.80000003", CycleUsedCapacity: "89.19999997", CycleFrozenCapacity: "0", CapacityUnit: "credit", TotalCount: 1 },
  { PackageCode: "TCACA_code_037_WxOD3MpI2o", CycleTotalCapacity: "1000", CycleRemainCapacity: "1000", CycleUsedCapacity: "0", CycleFrozenCapacity: "0", CapacityUnit: "credits", TotalCount: 1 },
], TotalCredits: "1910.80000003", SubscriptionPackageCode: "TCACA_code_002_AkiJS3ZHF5", SubscriptionPackageName: "Pro Monthly", IsPaidUser: true }
const LIVE_PAID = { TotalCount: 1, Accounts: [
  { PackageCode: "TCACA_code_002_AkiJS3ZHF5", PackageName: "Pro Plan Monthly Subscription", CapacityType: 2, CycleStartTime: "2026-09-29 00:40:53", CycleEndTime: "2026-10-29 00:40:52",
    DeductionStartTime: 1790613653000, DeductionEndTime: 1793205652000, ExpiredTime: "", CycleCapacitySizePrecise: "1000", CycleCapacityRemainPrecise: "910.80000003", CycleCapacityUsedPrecise: "89.19999997", Status: 0 },
] }
const LIVE_FREE = { TotalCount: 1, Accounts: [
  { PackageCode: "TCACA_code_037_WxOD3MpI2o", PackageName: "Plan Bonus Quota", CapacityType: 2, CycleStartTime: "2026-09-29 00:40:53", CycleEndTime: "2026-10-29 00:40:52",
    DeductionStartTime: 1790613653000, DeductionEndTime: 1793205652000, ExpiredTime: "", CycleCapacitySizePrecise: "1000", CycleCapacityRemainPrecise: "1000", CycleCapacityUsedPrecise: "0", Status: 0 },
] }

test("used credits say when the plan's cycle starts again, as WorkBuddy's client does (windy on Discord)", async () => {
  // the same lists ten years on, so the cycle is still to come
  const on = (d) => ({ ...d, Accounts: d.Accounts.map((p) => ({ ...p, DeductionEndTime: p.DeductionEndTime + Date.UTC(2036, 9, 1) - Date.UTC(2026, 9, 1),
    CycleStartTime: "2036" + p.CycleStartTime.slice(4), CycleEndTime: "2036" + p.CycleEndTime.slice(4) })) })
  serve({
    "/billing/meter/get-user-resource-summary": () => ok(LIVE_SUMMARY),
    "/billing/meter/get-user-resource-paid-packages": () => ok(on(LIVE_PAID)),
    "/billing/meter/get-user-resource-free-packages": () => ok(on(LIVE_FREE)),
  })
  const u = await usageOf(WorkBuddyAIAuthPlugin, { type: "oauth", access: "a", refresh: "r", expires: later(), uid: "u" })
  const w = u.windows.find((x) => x.name === "Credits")
  expect(w.amount).toBeCloseTo(89.2, 5)
  expect(w.resetsAt).toBe("2036-10-28T16:40:52.000Z")
  expect(w.span).toBe(30 * 86400 - 1)
})

// 2026-10-26, a real WorkBuddy China-site free account (copilot.tencent.com,
// ids left out): the summary names no subscription at all — its
// SubscriptionPackageCode is "" — and the plan's own credits are the month's
// plan_base (500), which packagesOf's free list returns as the slice
// (CapacityType 4), 00:00:00 to 23:59:59 UTC+8. Eight CN accounts and one
// international one answered alike, so a free account's cycle is knowable
// though nothing names it.
const CN_FREE_SUMMARY = { IsPaidUser: false, SubscriptionPackageCode: "", SubscriptionPackageName: "体验版", Packages: [
  { PackageCode: "TCACA_code_007_nzdH5h4Nl0", CycleTotalCapacity: "2900", CycleRemainCapacity: "2618.0000035", CycleUsedCapacity: "281.9999965" },
  { PackageCode: "TCACA_code_008_cfWoLwvjU4", CycleTotalCapacity: "500", CycleRemainCapacity: "500", CycleUsedCapacity: "0" },
] }
const CN_FREE = { TotalCount: 2, Accounts: [
  // a day's grant that lapses on its own: this is runsOutOf's, not the plan's
  { PackageCode: "TCACA_code_007_nzdH5h4Nl0", PackageName: "赠送积分", CapacityType: 1, CycleCapacityRemainPrecise: "18.4400035",
    CycleStartTime: "2026-09-30 01:34:43", CycleEndTime: "2026-10-30 01:34:42", DeductionEndTime: Date.parse("2026-10-29T17:34:42Z"), ExpiredTime: "" },
  // the plan's own, a month, and the same cycle on every account
  { PackageCode: "TCACA_code_008_cfWoLwvjU4", PackageName: "套餐基础积分", CapacityType: 4, CycleCapacityRemainPrecise: "500",
    CycleStartTime: "2026-10-01 00:00:00", CycleEndTime: "2026-10-31 23:59:59", DeductionEndTime: Date.parse("2035-01-01T00:00:00Z"), ExpiredTime: "" },
] }

test("a free account's cycle: the plan_base slice, since nothing names a subscription", () => {
  const now = Date.parse("2026-10-26T06:00:00Z")
  expect(_internal.cycleOf(CN_FREE_SUMMARY, CN_FREE.Accounts, now)).toEqual({ resetsAt: "2026-10-31T15:59:59.000Z", span: 31 * 86400 - 1 })
  // the two answers live on one window: when the plan refills, and when what
  // is left lapses. The page words them apart ("Resets …" against
  // "{n} expire …"), so a free account's card says both.
  expect(_internal.runsOutOf(CN_FREE_SUMMARY, CN_FREE.Accounts, now)).toEqual({ runsOutAt: "2026-10-29T17:34:42.000Z", runsOut: 18.4400035 })
  // a paid account still goes by the subscription its summary names
  expect(_internal.cycleOf(LIVE_SUMMARY, LIVE_PAID.Accounts, now)).toEqual({ resetsAt: "2026-10-28T16:40:52.000Z", span: 30 * 86400 - 1 })
  // a slice whose cycle is over is unknown, as any other package's is
  expect(_internal.cycleOf(CN_FREE_SUMMARY, CN_FREE.Accounts, Date.parse("2026-11-01T00:00:00Z"))).toBeNull()
  // a slice tells no account apart, so it still never decides who is spent first
  expect(_internal.runsOutOf({ Packages: [{ PackageCode: "TCACA_code_008_cfWoLwvjU4" }] }, CN_FREE.Accounts, now)).toBeNull()
  // the slice is only the answer when nothing is named: a summary that names
  // a subscription the lists don't carry is unknown, as it always was — a
  // paid plan's cycle is its subscription's, not the free slice's (yetone, #415)
  expect(_internal.cycleOf({ ...CN_FREE_SUMMARY, SubscriptionPackageCode: "PAID_CODE" }, CN_FREE.Accounts, now)).toBeNull()
})

test("cycleOf: the subscription's cycle end in UTC+8; none named, not listed or over is unknown", () => {
  const now = Date.parse("2026-10-26T06:00:00Z")
  expect(_internal.cycleOf(LIVE_SUMMARY, LIVE_PAID.Accounts, now)).toEqual({ resetsAt: "2026-10-28T16:40:52.000Z", span: 30 * 86400 - 1 })
  expect(_internal.cycleOf({ ...LIVE_SUMMARY, SubscriptionPackageCode: "" }, LIVE_PAID.Accounts, now)).toBeNull()
  expect(_internal.cycleOf(LIVE_SUMMARY, LIVE_FREE.Accounts, now)).toBeNull()
  expect(_internal.cycleOf(LIVE_SUMMARY, LIVE_PAID.Accounts, Date.parse("2026-11-01T00:00:00Z"))).toBeNull()
  // a start it can't read leaves the span out, the reset stays
  expect(_internal.cycleOf(LIVE_SUMMARY, [{ ...LIVE_PAID.Accounts[0], CycleStartTime: "" }], now)).toEqual({ resetsAt: "2026-10-28T16:40:52.000Z" })
})

test("a detail list that can't be read leaves the card as it was", async () => {
  serve({
    "/billing/meter/get-user-resource-summary": () => ok(AI_SUMMARY),
    "/billing/meter/get-user-resource-paid-packages": () => new Response(JSON.stringify({ code: 10001, msg: "PackageCodes required" }), { status: 400 }),
  })
  const u = await usageOf(WorkBuddyAIAuthPlugin, { type: "oauth", access: "a", refresh: "r", expires: later(), uid: "u" })
  expect(u.error).toBeUndefined()
  // the plan's base (Pro) apart from its Plan Bonus and the Bonus Pack, as usageOf says them
  expect(u.windows.slice(0, 3)).toEqual([
    { name: "Credits", used: 0, display: "0 / 1000", amount: 0, limit: 1000, unit: "credits", aside: true },
    { name: "Extra credits", used: 100 * 17.6 / 1250, display: "17.6 / 1250", amount: 17.6, limit: 1250, unit: "credits", aside: true },
    { name: "Total credits", used: 100 * 17.6 / 2250, display: "17.6 / 2250", amount: 17.6, limit: 2250, unit: "credits" },
  ])
})

// akic404 on Discord: "workbuddy 积分总量可否分离套餐内的总量和赠送的总量？…
// 算上那些已用过的赠送积分，每月第一天就看起来用了一大半了". The plan's own
// credits are the packages WorkBuddy's client refreshes each cycle (its
// onlyRefreshCodes), the rest only lapse; summed, CN_FREE_SUMMARY read
// 281.99 / 3400 on a month whose plan credits were untouched.
test("the plan's credits and the gifted ones are two windows, the plan's with its own cycle (akic404 on Discord)", () => {
  const { SITES } = _internal
  // the China build: the activity package (007, 赠送积分) apart from the
  // month's plan base (008, 套餐基础积分)
  expect(_internal.usageOf(CN_FREE_SUMMARY, "", SITES.workbuddy).windows).toEqual([
    { name: "Credits", used: 0, display: "0 / 500", amount: 0, limit: 500, unit: "credits", aside: true },
    { name: "Extra credits", used: (100 * 281.9999965) / 2900, display: "282 / 2900", amount: 281.9999965, limit: 2900, unit: "credits", aside: true },
    { name: "Total credits", used: (100 * 281.9999965) / 3400, display: "282 / 3400", amount: 281.9999965, limit: 3400, unit: "credits" },
  ])
  // WorkBuddy AI: Pro is the plan's base; its Plan Bonus (037) and the
  // Bonus Pack (006) are extra, as WorkBuddy's usage panel groups them
  expect(_internal.usageOf(AI_SUMMARY, "", SITES["workbuddy-ai"]).windows.map((w) => [w.name, w.display, !!w.aside]))
    .toEqual([["Credits", "0 / 1000", true], ["Extra credits", "17.6 / 1250", true], ["Total credits", "17.6 / 2250", false]])
  // a summary of the plan's base alone keeps the one window, as before
  expect(_internal.usageOf({ ...LIVE_SUMMARY, Packages: LIVE_SUMMARY.Packages.slice(0, 1) }, "", SITES["workbuddy-ai"]).windows.map((w) => w.name)).toEqual(["Credits"])
  // and one of packages the client names nothing for (or none at all) too
  expect(_internal.usageOf(PAID, "", SITES.workbuddy).windows.map((w) => [w.name, w.display])).toEqual([["Credits", "2500 / 10000"]])
  // the plan's spent with extra ones left: those keep the account going, so
  // the whole is what stops it, whichever kind is spent (ferock on Discord)
  const spent = { ...CN_FREE_SUMMARY, Packages: [CN_FREE_SUMMARY.Packages[0], { ...CN_FREE_SUMMARY.Packages[1], CycleRemainCapacity: "0", CycleUsedCapacity: "500" }] }
  expect(_internal.usageOf(spent, "", SITES.workbuddy).windows.map((w) => [w.name, w.display, !!w.aside]))
    .toEqual([["Credits", "500 / 500", true], ["Extra credits", "282 / 2900", true], ["Total credits", "782 / 3400", false]])
  // both spent: the whole stops it at 100%, as the summed window did
  const all = { ...spent, Packages: [{ ...spent.Packages[0], CycleUsedCapacity: "2900" }, spent.Packages[1]] }
  expect(_internal.usageOf(all, "", SITES.workbuddy).windows.map((w) => [w.name, w.used, !!w.aside])).toEqual([["Credits", 100, true], ["Extra credits", 100, true], ["Total credits", 100, false]])
  // the free plan's monthly base (008) is the plan's on the China build only;
  // WorkBuddy AI's client lists it among the packages that only lapse
  expect(_internal.planCodes(CN_FREE_SUMMARY, SITES.workbuddy)("TCACA_code_008_cfWoLwvjU4")).toBe(true)
  expect(_internal.planCodes(CN_FREE_SUMMARY, SITES["workbuddy-ai"])("TCACA_code_008_cfWoLwvjU4")).toBe(false)
  // the subscription the summary names is the plan's, whatever its code
  expect(_internal.planCodes({ SubscriptionPackageCode: "NEW_PLAN" }, SITES.workbuddy)("NEW_PLAN")).toBe(true)
  expect(_internal.planCodes({ SubscriptionPackageCode: "" }, SITES.workbuddy)("")).toBe(false)
})

// Jiabubu on Discord (magpie 0.1.2738): a WorkBuddy account's card showed
// the plan's credits only; its extra ones (a plan's bonus, bought, promo)
// were nowhere. WorkBuddy's own usage panel (WorkBuddy AI 5.9.4,
// resolveCreditGroup) has four kinds: the plan's base, the plan's bonus
// (bonus28, bonusIntl), top-ups (009, 036, 038) and platform rewards
// (activity, bonus29/30; gift and freeMon on WorkBuddy AI). The summary
// says the same four as CreditGroups. Its bytes below are a real WorkBuddy
// AI free account's, 2026-11-03 (ids left out).
const GROUPS_SUMMARY = { Packages: [
  { PackageCode: "TCACA_code_035_ArVxJcGDsm", CycleTotalCapacity: "100", CycleRemainCapacity: "99.81", CycleUsedCapacity: "0.19", CycleFrozenCapacity: "0", CapacityUnit: "credits", TotalCount: 1 },
], TotalCredits: "99.81", SubscriptionPackageCode: "", SubscriptionPackageName: "Free", IsPaidUser: false, IsProtectedPriceUser: false, ProTrialStatus: 1, CreditGroups: [
  { Kind: "plan_base", Name: "Plan Base Credits", CycleTotalCapacity: "100", CycleRemainCapacity: "99.81", CycleUsedCapacity: "0.19", CycleFrozenCapacity: "0", CapacityUnit: "credits", TotalCount: 1 },
  { Kind: "plan_bonus", Name: "Plan Bonus Credits", CycleTotalCapacity: "0", CycleRemainCapacity: "0", CycleUsedCapacity: "0", CycleFrozenCapacity: "0", CapacityUnit: "credits", TotalCount: 0 },
  { Kind: "addon", Name: "Top-up Credits", CycleTotalCapacity: "0", CycleRemainCapacity: "0", CycleUsedCapacity: "0", CycleFrozenCapacity: "0", CapacityUnit: "credits", TotalCount: 0 },
  { Kind: "benefit", Name: "Platform Reward Credits", CycleTotalCapacity: "0", CycleRemainCapacity: "0", CycleUsedCapacity: "0", CycleFrozenCapacity: "0", CapacityUnit: "credits", TotalCount: 0 },
] }

test("extra credits are every kind but the plan's base, as WorkBuddy's own panel and CreditGroups say (Jiabubu on Discord)", () => {
  const { SITES } = _internal
  // the real free account: only the plan's base, one window as before
  expect(_internal.usageOf(GROUPS_SUMMARY, "", SITES["workbuddy-ai"]).windows.map((w) => [w.name, w.display])).toEqual([["Credits", "0.19 / 100"]])
  // a Pro account (LIVE_SUMMARY) with the four kinds filled in (not real
  // bytes; the shape is the free account's): the plan's bonus, a top-up the
  // summary's Packages doesn't list, and a reward are all extra, by the
  // groups, not by the codes the Packages happen to list
  const group = (Kind, total, used) => ({ ...GROUPS_SUMMARY.CreditGroups.find((g) => g.Kind === Kind), CycleTotalCapacity: String(total), CycleUsedCapacity: String(used), CycleRemainCapacity: String(total - used) })
  const pro = { ...LIVE_SUMMARY, CreditGroups: [group("plan_base", 1000, 89.2), group("plan_bonus", 1000, 0), group("addon", 500, 120), group("benefit", 300, 30)] }
  expect(_internal.usageOf(pro, "", SITES["workbuddy-ai"]).windows.map((w) => [w.name, w.display, w.limit, !!w.aside]))
    .toEqual([["Credits", "89.2 / 1000", 1000, true], ["Extra credits", "150 / 1800", 1800, true], ["Total credits", "239.2 / 2800", 2800, false]])
  // a kind the client doesn't know yet is extra too, never the plan's
  const odd = { ...pro, CreditGroups: [...pro.CreditGroups, { ...group("addon", 50, 5), Kind: "something_new" }] }
  expect(_internal.usageOf(odd, "", SITES["workbuddy-ai"]).windows[1].display).toBe("155 / 1850")
  // without CreditGroups the codes split as the client's panel does: the
  // plan's bonus (037) is extra, not the plan's
  expect(_internal.usageOf(LIVE_SUMMARY, "", SITES["workbuddy-ai"]).windows.map((w) => [w.name, w.display, !!w.aside]))
    .toEqual([["Credits", "89.2 / 1000", true], ["Extra credits", "0 / 1000", true], ["Total credits", "89.2 / 2000", false]])
  for (const code of ["TCACA_code_028_NtpWi0jzXs", "TCACA_code_037_WxOD3MpI2o", "TCACA_code_009_0XmEQc2xOf", "TCACA_code_036_lupO5WgNdG", "TCACA_code_038_OhvqZtiPKr", "TCACA_code_007_nzdH5h4Nl0"])
    expect(_internal.planCodes({}, SITES.workbuddy)(code)).toBe(false)
  // buddyOneVip is a plan's base on both builds
  expect(_internal.planCodes({}, SITES.workbuddy)("TCACA_code_043_6oIkxT7Z0S")).toBe(true)
  // and the prepaid balance still comes from the Packages, beside the groups
  const bag = { ...GROUPS_SUMMARY, Packages: [...GROUPS_SUMMARY.Packages, { PackageCode: "WALLET", CycleRemainCapacity: "42" }] }
  expect(_internal.usageOf(bag, "", SITES["workbuddy-ai"]).windows.map((w) => w.name)).toEqual(["Credits", "Prepaid credits"])
})

test("split, the plan's window keeps its cycle and each says what lapses", async () => {
  // CN_FREE's lists a year on, so the cycle is still to come
  const on = (d) => ({ ...d, Accounts: d.Accounts.map((p) => ({ ...p, DeductionEndTime: p.DeductionEndTime + Date.UTC(2036, 9, 1) - Date.UTC(2026, 9, 1),
    CycleStartTime: "2036" + p.CycleStartTime.slice(4), CycleEndTime: "2036" + p.CycleEndTime.slice(4) })) })
  const calls = serve({
    "/billing/meter/get-user-resource-summary": () => ok(CN_FREE_SUMMARY),
    "/billing/meter/get-user-resource-paid-packages": () => ok({ TotalCount: 0, Accounts: [] }),
    "/billing/meter/get-user-resource-free-packages": () => ok(on(CN_FREE)),
  })
  const u = await usageOf(WorkBuddyAuthPlugin, { type: "oauth", access: "a", refresh: "r", expires: later(), uid: "u" })
  // the China build's three credit reads ask in Chinese, as its desktop
  // does (plugins#2735); its other calls carry no language
  const read = calls.filter((c) => /get-user-resource-(summary|paid-packages|free-packages)$/.test(c.url.pathname))
  expect(new Set(read.map((c) => c.url.pathname)).size).toBe(3)
  expect(read.map((c) => c.headers.get("accept-language"))).toEqual(read.map(() => "zh"))
  expect(calls.filter((c) => !read.includes(c)).map((c) => c.headers.get("accept-language"))).toEqual(calls.filter((c) => !read.includes(c)).map(() => null))
  const [credits, extra, total] = u.windows
  expect(credits.name).toBe("Credits")
  expect(credits.display).toBe("0 / 500")
  // the plan base's month, so the pace line is the month's
  expect(credits.resetsAt).toBe("2036-10-31T15:59:59.000Z")
  expect(credits.span).toBe(31 * 86400 - 1)
  expect(extra).toMatchObject({ name: "Extra credits", display: "282 / 2900", aside: true, runsOut: 18.4400035 })
  expect(extra.resetsAt).toBeUndefined()
  expect(extra.span).toBeUndefined()
  // the plan's own credits (the day's slice) lapse at no time of their own
  expect(credits.runsOutAt).toBeUndefined()
  // the whole stops the account: it renews with the plan's and carries the
  // account's soonest lapse, as routing reads no window set aside
  // (cdredfox on X)
  expect(total).toMatchObject({ name: "Total credits", display: "282 / 3400", resetsAt: credits.resetsAt, span: credits.span, runsOut: 18.4400035, runsOutAt: extra.runsOutAt })
  expect(total.aside).toBeUndefined()
})

// jiabubu on Discord (magpie 0.1.2774, workbuddy 0.2.16, a China-site free
// account): the card read "Free plan · 0 / 500" and nothing else. WorkBuddy's
// own usage panel (WorkBuddy 5.5.6, buildCreditGroups) groups the packages
// of the detail lists, not the summary's, so extra credits only those lists
// have show there and were nowhere in magpie. The summary below is the plan's
// base alone (CN_FREE_SUMMARY's 008); the lists' packages are CN_FREE's
// shapes with a total, not the reporter's bytes (not seen).
test("extra credits only the detail lists have are a window of their own, set aside (jiabubu on Discord)", async () => {
  const { SITES } = _internal
  const year = Date.UTC(2036, 9, 1) - Date.UTC(2026, 9, 1)
  const on = (p) => ({ ...p, DeductionEndTime: p.DeductionEndTime + year, CycleStartTime: "2036" + p.CycleStartTime.slice(4), CycleEndTime: "2036" + p.CycleEndTime.slice(4) })
  const base = { ...CN_FREE.Accounts[1], CycleCapacitySizePrecise: "500", CycleCapacityRemainPrecise: "500", SlicePeriodUsageDetails: [{ SlicePeriodCapacitySizePrecise: "500", SlicePeriodCapacityRemainPrecise: "500" }] }
  const gift = { ...CN_FREE.Accounts[0], CycleCapacitySizePrecise: "300", CycleCapacityRemainPrecise: "280" }
  const topup = { PackageCode: "TCACA_code_009_0XmEQc2xOf", PackageName: "加量包", CapacityType: 1, CycleCapacitySizePrecise: "1000", CycleCapacityRemainPrecise: "1000",
    CycleStartTime: "2026-10-02 10:00:00", CycleEndTime: "2027-10-02 09:59:59", DeductionEndTime: Date.parse("2027-10-02T01:59:59Z"), ExpiredTime: "", Status: 0 }
  const summary = { ...CN_FREE_SUMMARY, Packages: [CN_FREE_SUMMARY.Packages[1]] }
  serve({
    "/billing/meter/get-user-resource-summary": () => ok(summary),
    "/billing/meter/get-user-resource-paid-packages": () => ok({ TotalCount: 1, Accounts: [on(topup)] }),
    "/billing/meter/get-user-resource-free-packages": () => ok({ TotalCount: 2, Accounts: [on(gift), on(base)] }),
  })
  const u = await usageOf(WorkBuddyAuthPlugin, { type: "oauth", access: "a", refresh: "r", expires: later(), uid: "u" })
  expect(u.windows.slice(0, 3).map((w) => [w.name, w.display, !!w.aside]))
    .toEqual([["Credits", "0 / 500", true], ["Extra credits", "20 / 1300", true], ["Total credits", "20 / 1800", false]])
  // the soonest to lapse is the activity's, on the window that says them
  expect(u.windows[1]).toMatchObject({ amount: 20, limit: 1300, runsOut: 280, runsOutAt: new Date(on(gift).DeductionEndTime).toISOString() })
  // and the window that stops the account says it too, as routing reads
  // none set aside: an account whose extra credits lapse first is spent
  // first (Kayphoon on Discord)
  expect(u.windows[2]).toMatchObject({ runsOut: 280, runsOutAt: u.windows[1].runsOutAt })
  // the plan's window keeps its cycle, and the whole renews with it
  expect(u.windows[0].resetsAt).toBe("2036-10-31T15:59:59.000Z")
  expect(u.windows[2].resetsAt).toBe("2036-10-31T15:59:59.000Z")

  const now = Date.parse("2026-11-03T00:00:00Z")
  // past its end, a package is not counted, as the panel leaves it out
  expect(_internal.listedExtra(summary, [gift, topup], SITES.workbuddy, now)).toEqual({ total: 1000, used: 0, runsOutAt: "2027-10-02T01:59:59.000Z", runsOut: 1000 })
  // one the summary lists is the summary's, never counted twice
  expect(_internal.listedExtra(CN_FREE_SUMMARY, [on(gift)], SITES.workbuddy, now)).toBeNull()
  // the plan's base is never extra; nor, on the China build, a gift (006)
  const giftPack = { ...topup, PackageCode: "TCACA_code_006_DbXS0lrypC" }
  expect(_internal.listedExtra(summary, [base, giftPack], SITES.workbuddy, now)).toBeNull()
  // WorkBuddy AI's panel counts gift and the free month among the rewards
  expect(_internal.listedExtra(GROUPS_SUMMARY, [giftPack, { ...topup, PackageCode: "TCACA_code_008_cfWoLwvjU4" }], SITES["workbuddy-ai"], now)?.total).toBe(2000)
  // a package with no total adds nothing
  expect(_internal.listedExtra(summary, [{ ...topup, CycleCapacitySizePrecise: "" }], SITES.workbuddy, now)).toBeNull()
})

// ferock on Discord (2026-11-05, a China-site account): "额外积分不计算在内，
// 基础积分用完 magpie 就切换账号了，其实账号还能用额外积分". The card read
// "500 / 500" on the plan's window alone, and that window stopped the
// account while extra credits only the detail lists carry were left.
// After 0.2.22 the extra window stopped it once the plan's were spent, and
// magpie's Routing page, which says the window that stops an account, read
// "500 / 500" on accounts with their plan's untouched and the extra
// credits on those with it spent. The whole of both stops it now, the same
// on every account, and both kinds are set aside for the card.
test("plan credits and extra ones from the detail lists: the whole stops the account, spent or not (ferock on Discord)", async () => {
  const year = Date.UTC(2036, 9, 1) - Date.UTC(2026, 9, 1)
  const on = (p) => ({ ...p, DeductionEndTime: p.DeductionEndTime + year, CycleStartTime: "2036" + p.CycleStartTime.slice(4), CycleEndTime: "2036" + p.CycleEndTime.slice(4) })
  const base = { ...CN_FREE.Accounts[1], CycleCapacitySizePrecise: "500", CycleCapacityRemainPrecise: "0", SlicePeriodUsageDetails: [{ SlicePeriodCapacitySizePrecise: "500", SlicePeriodCapacityRemainPrecise: "0" }] }
  const gift = { ...CN_FREE.Accounts[0], CycleCapacitySizePrecise: "300", CycleCapacityRemainPrecise: "280" }
  const topup = { PackageCode: "TCACA_code_009_0XmEQc2xOf", PackageName: "加量包", CapacityType: 1, CycleCapacitySizePrecise: "1000", CycleCapacityRemainPrecise: "1000",
    CycleStartTime: "2026-10-02 10:00:00", CycleEndTime: "2027-10-02 09:59:59", DeductionEndTime: Date.parse("2027-10-02T01:59:59Z"), ExpiredTime: "", Status: 0 }
  const plan = { ...CN_FREE_SUMMARY.Packages[1], CycleRemainCapacity: "0", CycleUsedCapacity: "500" }
  const lists = (accounts) => serve({
    "/billing/meter/get-user-resource-summary": () => ok({ ...CN_FREE_SUMMARY, Packages: [plan] }),
    "/billing/meter/get-user-resource-paid-packages": () => ok({ TotalCount: 1, Accounts: [on(topup)] }),
    "/billing/meter/get-user-resource-free-packages": () => ok({ TotalCount: accounts.length, Accounts: accounts.map(on) }),
  })
  const auth = { type: "oauth", access: "a", refresh: "r", expires: later(), uid: "u" }
  lists([gift, base])
  let u = await usageOf(WorkBuddyAuthPlugin, auth)
  expect(u.windows.slice(0, 3).map((w) => [w.name, w.display, w.used, !!w.aside]))
    .toEqual([["Credits", "500 / 500", 100, true], ["Extra credits", "20 / 1300", (100 * 20) / 1300, true], ["Total credits", "520 / 1800", (100 * 520) / 1800, false]])
  // the window that stops the account says the soonest lapse, as routing
  // reads none set aside; the plan's keeps its cycle
  expect(u.windows[2]).toMatchObject({ runsOut: 280, runsOutAt: new Date(on(gift).DeductionEndTime).toISOString(), resetsAt: "2036-10-31T15:59:59.000Z" })
  expect(u.windows[0].resetsAt).toBe("2036-10-31T15:59:59.000Z")
  // both spent: the plan's stops it again, at 100%
  serve({
    "/billing/meter/get-user-resource-summary": () => ok({ ...CN_FREE_SUMMARY, Packages: [plan] }),
    "/billing/meter/get-user-resource-paid-packages": () => ok({ TotalCount: 1, Accounts: [on({ ...topup, CycleCapacityRemainPrecise: "0" })] }),
    "/billing/meter/get-user-resource-free-packages": () => ok({ TotalCount: 2, Accounts: [on({ ...gift, CycleCapacityRemainPrecise: "0" }), on(base)] }),
  })
  u = await usageOf(WorkBuddyAuthPlugin, auth)
  expect(u.windows.slice(0, 3).map((w) => [w.name, w.used, !!w.aside])).toEqual([["Credits", 100, true], ["Extra credits", 100, true], ["Total credits", 100, false]])
  // the plan's untouched: the same three, the whole stopping it, so an
  // account says its credits the same way whichever kind is being spent
  const fresh = { ...base, CycleCapacityRemainPrecise: "500", SlicePeriodUsageDetails: [{ SlicePeriodCapacitySizePrecise: "500", SlicePeriodCapacityRemainPrecise: "500" }] }
  serve({
    "/billing/meter/get-user-resource-summary": () => ok({ ...CN_FREE_SUMMARY, Packages: [{ ...plan, CycleRemainCapacity: "500", CycleUsedCapacity: "0" }] }),
    "/billing/meter/get-user-resource-paid-packages": () => ok({ TotalCount: 1, Accounts: [on(topup)] }),
    "/billing/meter/get-user-resource-free-packages": () => ok({ TotalCount: 2, Accounts: [on(gift), on(fresh)] }),
  })
  u = await usageOf(WorkBuddyAuthPlugin, auth)
  expect(u.windows.slice(0, 3).map((w) => [w.name, w.display, !!w.aside])).toEqual([["Credits", "0 / 500", true], ["Extra credits", "20 / 1300", true], ["Total credits", "20 / 1800", false]])
})

// yegetables (#1731, 2026-11-30 00:09 UTC+8, a China-site free account,
// workbuddy 0.2.47): "Credits" 500 / 500 renewing 2026-11-30T15:59:59Z,
// "Extra credits" 862.17 / 3000, the soonest 37.83 ending
// 2026-12-08T16:00:01Z, and "Total credits" 1362.17 / 3500 renewing with
// the plan's. magpie's Use before expiry spread the whole 61% left over the
// 25 hours to that reset and sent the account first all day, though none
// of the extra credits ends there. The Total says how many outlast it.
// The windows are the reporter's; the packages behind them weren't shown,
// so the extra credits left are split here into the 37.83 and 2,100 more
// ending later, and the dates moved ten years on for Date.now().
test("the extra credits that outlast the plan's reset are said on the whole (yegetables, #1731)", async () => {
  const on = (iso) => iso.replace(/^2026/, "2036")
  const plan = { ...CN_FREE.Accounts[1], CycleCapacityRemainPrecise: "0", CycleStartTime: "2036-11-01 00:00:00", CycleEndTime: "2036-11-30 23:59:59" }
  const gift = (left, end) => ({ ...CN_FREE.Accounts[0], CycleCapacityRemainPrecise: String(left), CycleStartTime: "2036-11-08 10:00:00", CycleEndTime: "2037-01-01 00:00:00",
    DeductionEndTime: Date.parse(on(end)) })
  const summary = { ...CN_FREE_SUMMARY, Packages: [
    { ...CN_FREE_SUMMARY.Packages[0], CycleTotalCapacity: "3000", CycleRemainCapacity: "2137.83", CycleUsedCapacity: "862.17" },
    { ...CN_FREE_SUMMARY.Packages[1], CycleRemainCapacity: "0", CycleUsedCapacity: "500" },
  ] }
  const lists = (gifts) => serve({
    "/billing/meter/get-user-resource-summary": () => ok(summary),
    "/billing/meter/get-user-resource-paid-packages": () => ok({ TotalCount: 0, Accounts: [] }),
    "/billing/meter/get-user-resource-free-packages": () => ok({ TotalCount: gifts.length + 1, Accounts: [...gifts, plan] }),
  })
  const auth = { type: "oauth", access: "a", refresh: "r", expires: later(), uid: "u" }
  lists([gift(37.83, "2026-12-08T16:00:01Z"), gift(2100, "2026-12-28T16:00:01Z")])
  let [credits, extra, total] = (await usageOf(WorkBuddyAuthPlugin, auth)).windows
  expect([credits.display, extra.display, total.display]).toEqual(["500 / 500", "862.17 / 3000", "1362.17 / 3500"])
  expect(credits.resetsAt).toBe(on("2026-11-30T15:59:59.000Z"))
  expect(total).toMatchObject({ resetsAt: credits.resetsAt, runsOut: 37.83, runsOutAt: on("2026-12-08T16:00:01.000Z") })
  // all 2,137.83 left are extra credits that end after the reset
  expect(total.outlasts).toBeCloseTo(2137.83, 6)
  // and only the whole says it: the two set aside are as before
  expect(credits.outlasts).toBeUndefined()
  expect(extra.outlasts).toBeUndefined()

  // 50 of them end the day before the reset: those are lost by then
  lists([gift(50, "2026-11-29T16:00:00Z"), gift(37.83, "2026-12-08T16:00:01Z"), gift(2050, "2026-12-28T16:00:01Z")])
  ;[, , total] = (await usageOf(WorkBuddyAuthPlugin, auth)).windows
  expect(total).toMatchObject({ runsOut: 50, runsOutAt: on("2026-11-29T16:00:00.000Z") })
  expect(total.outlasts).toBeCloseTo(2087.83, 6)
  // lists showing more than the summary has left say no more than it
  lists([gift(37.83, "2026-12-08T16:00:01Z"), gift(5000, "2026-12-28T16:00:01Z")])
  ;[, , total] = (await usageOf(WorkBuddyAuthPlugin, auth)).windows
  expect(total.outlasts).toBeCloseTo(2137.83, 6)
  // none ending after the reset, or no reset known: none is said, and
  // magpie takes all that is left as lost at the reset, as before
  lists([gift(2137.83, "2026-11-29T16:00:00Z")])
  ;[, , total] = (await usageOf(WorkBuddyAuthPlugin, auth)).windows
  expect(total.outlasts).toBeUndefined()
  serve({
    "/billing/meter/get-user-resource-summary": () => ok(summary),
    "/billing/meter/get-user-resource-paid-packages": () => ok({ TotalCount: 0, Accounts: [] }),
    "/billing/meter/get-user-resource-free-packages": () => ok({ TotalCount: 1, Accounts: [gift(2137.83, "2026-12-28T16:00:01Z")] }),
  })
  ;[, , total] = (await usageOf(WorkBuddyAuthPlugin, auth)).windows
  expect(total.resetsAt).toBeUndefined()
  expect(total.outlasts).toBeUndefined()

  // the plan's credits only in the summary, the extra ones only in the
  // lists (listedExtra, ferock's shape): the same
  const top = { PackageCode: "TCACA_code_009_0XmEQc2xOf", PackageName: "加量包", CapacityType: 1, CycleCapacitySizePrecise: "1000", CycleCapacityRemainPrecise: "900",
    CycleStartTime: "2036-10-02 10:00:00", CycleEndTime: "2037-10-02 09:59:59", DeductionEndTime: Date.parse("2037-10-02T01:59:59Z"), ExpiredTime: "", Status: 0 }
  serve({
    "/billing/meter/get-user-resource-summary": () => ok({ ...summary, Packages: [summary.Packages[1]] }),
    "/billing/meter/get-user-resource-paid-packages": () => ok({ TotalCount: 1, Accounts: [top] }),
    "/billing/meter/get-user-resource-free-packages": () => ok({ TotalCount: 1, Accounts: [plan] }),
  })
  ;[credits, extra, total] = (await usageOf(WorkBuddyAuthPlugin, auth)).windows
  expect([credits.display, extra.display, total.display]).toEqual(["500 / 500", "100 / 1000", "600 / 1500"])
  expect(total.resetsAt).toBe(credits.resetsAt)
  expect(total.outlasts).toBe(900)

  // outlastsOf: a package whose end can't be read is taken as lost
  const by = Date.parse("2036-11-30T15:59:59Z")
  expect(_internal.outlastsOf(summary, [gift(10, "2026-12-08T16:00:01Z"), { ...gift(20, "2026-12-08T16:00:01Z"), DeductionEndTime: 0, CycleEndTime: "", ExpiredTime: "" }], by)).toBe(10)
  expect(_internal.outlastsOf(summary, [gift(10, "2026-12-08T16:00:01Z")], NaN)).toBe(0)
})

test("a summary that already splits the credits, or lists with no extra ones, keep the card as it was", async () => {
  const empty = () => ok({ TotalCount: 0, Accounts: [] })
  serve({
    "/billing/meter/get-user-resource-summary": () => ok(GROUPS_SUMMARY),
    "/billing/meter/get-user-resource-paid-packages": empty,
    "/billing/meter/get-user-resource-free-packages": empty,
  })
  const u = await usageOf(WorkBuddyAIAuthPlugin, { type: "oauth", access: "a", refresh: "r", expires: later(), uid: "u" })
  expect(u.windows.map((w) => [w.name, w.display])).toEqual([["Credits", "0.19 / 100"]])
})

// magpie #1904 (CnsMaple): an enterprise account's resource summary has no
// packages, and its credits are the enterprise meter's, which WorkBuddy's
// own usage page reads. The two answers below are the reporter's, byte for
// byte, from one token at one moment.
const ENT_SUMMARY = `{
  "code": 0,
  "msg": "OK",
  "data": {
    "Packages": [],
    "SubscriptionPackageCode": "",
    "SubscriptionPackageName": "",
    "IsPaidUser": false,
    "IsProtectedPriceUser": false
  }
}`
const ENT_USAGE = `{
  "code": 0,
  "msg": "OK",
  "data": {
    "credit": 196.13,
    "cycleStartTime": "2026-10-08 00:00:00",
    "cycleEndTime": "2026-11-08 23:59:59",
    "limitNum": 2000,
    "cycleResetTime": "2026-11-09 00:00:00"
  }
}`
// and a personal account's answer to the enterprise meter, from a real
// WorkBuddy AI Pro account on 2026-10-13
const PERSONAL_ENT = `{"code":10001,"msg":"uid or enterpriseID is empty","requestId":"36dd0f64-cb93-41e1-a964-9e3c87fea235"}`

test("an enterprise account's credits are the enterprise meter's, as WorkBuddy's usage page reads them (magpie #1904)", async () => {
  const calls = serve({
    "/billing/meter/get-user-resource-summary": () => new Response(ENT_SUMMARY),
    "/billing/meter/get-enterprise-user-usage": () => new Response(ENT_USAGE),
  })
  const auth = { type: "oauth", access: "ent-access", refresh: "r", expires: later(), uid: "u9", domain: "www.workbuddy.cn", enterpriseId: "ent-1" }
  expect(await usageOf(WorkBuddyAuthPlugin, auth)).toEqual({ signIn: "renewed", plan: "Enterprise", windows: [{
    name: "Credits", used: (100 * 196.13) / 2000, display: "196.13 / 2000", amount: 196.13, limit: 2000, unit: "credits",
    resetsAt: "2026-11-08T16:00:00.000Z", span: 32 * 86400 }] })
  const ent = calls.find((c) => c.url.pathname === "/billing/meter/get-enterprise-user-usage")
  expect(ent.init.method).toBe("POST")
  expect(ent.init.body).toBe("{}")
  expect(Object.fromEntries(["authorization", "x-user-id", "x-domain", "x-enterprise-id"].map((h) => [h, ent.headers.get(h)])))
    .toEqual({ authorization: "Bearer ent-access", "x-user-id": "u9", "x-domain": "www.workbuddy.cn", "x-enterprise-id": "ent-1" })
})

test("a personal account with no credits isn't given the enterprise's, and its refusal isn't the card's error", async () => {
  serve({
    "/billing/meter/get-user-resource-summary": () => new Response(ENT_SUMMARY),
    "/billing/meter/get-enterprise-user-usage": () => new Response(PERSONAL_ENT, { status: 400 }),
  })
  const auth = { type: "oauth", access: "a", refresh: "r", expires: later(), uid: "u" }
  expect(await usageOf(WorkBuddyAuthPlugin, auth)).toEqual({ signIn: "renewed", plan: "Free plan", windows: [] })
})

test("a personal account with credits never asks the enterprise meter", async () => {
  const calls = serve({ "/billing/meter/get-user-resource-summary": () => ok(PAID) })
  const auth = { type: "oauth", access: "a", refresh: "r", expires: later(), uid: "u" }
  expect((await usageOf(WorkBuddyAuthPlugin, auth)).windows[0].display).toBe("2500 / 10000")
  expect(calls.some((c) => c.url.pathname === "/billing/meter/get-enterprise-user-usage")).toBe(false)
})

test("enterpriseUsageOf: no limit, no window; times it can't read are left out", () => {
  expect(_internal.enterpriseUsageOf({ credit: 3, limitNum: 0 })).toBe(null)
  expect(_internal.enterpriseUsageOf(null)).toBe(null)
  expect(_internal.enterpriseUsageOf({ credit: "12.5", limitNum: "100", cycleResetTime: "soon" }))
    .toEqual({ name: "Credits", used: 12.5, display: "12.5 / 100", amount: 12.5, limit: 100, unit: "credits" })
})

// A model at x0.00 draws no credits, and with the credits used up
// WorkBuddy still serves it: hheei's account at 560 / 560 was served
// deepseek-v4.1-flash (magpie-community/plugins#138). The credits window
// leaves those models out (notModels), so magpie doesn't put the account
// last for them. One free only at night (a daily promotion) still counts.
const FREE_CFG = () => ok({
  agents: [{ name: "cli", models: ["deepseek-v4.1-flash", "deepseek-v4.1-flash-sg", "gpt-5.5", "hy4"] }],
  models: [
    { id: "deepseek-v4.1-flash", name: "Deepseek-V4.1-Flash", credits: "x0.00" },
    { id: "deepseek-v4.1-flash-sg", name: "Deepseek-V4.1-Flash", credits: "x0.03" },
    { id: "gpt-5.5", credits: "x1.00" },
    { id: "hy4", credits: "x0.50" },
  ],
  modelPromotions: [{ kind: "discount", modelIds: ["hy4"], discount: { discountedCredits: "0.00x" }, schedule: { daily: [{ start: "23:00", end: "08:00" }] } }],
})
const SPENT = { IsPaidUser: false, Packages: [{ CycleTotalCapacity: "560", CycleUsedCapacity: "560" }] }

test("credits used up don't count the free models (plugins#138, hheei)", async () => {
  for (const plugin of [WorkBuddyAuthPlugin, WorkBuddyAIAuthPlugin]) {
    serve({ "/billing/meter/get-user-resource-summary": () => ok(SPENT), "/v3/config": FREE_CFG })
    const auth = { type: "oauth", access: "a", refresh: "r", expires: later(), uid: "u", domain: "" }
    expect(await usageOf(plugin, auth)).toEqual({ signIn: "renewed", plan: "Free plan", windows: [{
      name: "Credits", used: 100, display: "560 / 560", amount: 560, limit: 560, unit: "credits", notModels: ["deepseek-v4.1-flash"] }] })
  }
})

test("an enterprise account's credits don't count the free models either", async () => {
  serve({
    "/billing/meter/get-user-resource-summary": () => new Response(ENT_SUMMARY),
    "/billing/meter/get-enterprise-user-usage": () => new Response(ENT_USAGE),
    "/v3/config": FREE_CFG,
  })
  const auth = { type: "oauth", access: "ent-access", refresh: "r", expires: later(), uid: "u9", domain: "www.workbuddy.cn", enterpriseId: "ent-1" }
  expect((await usageOf(WorkBuddyAuthPlugin, auth)).windows[0].notModels).toEqual(["deepseek-v4.1-flash"])
})

test("a model list that can't be read leaves the credits counting every model", async () => {
  serve({ "/billing/meter/get-user-resource-summary": () => ok(SPENT), "/v3/config": () => new Response("busy", { status: 503 }) })
  const auth = { type: "oauth", access: "a", refresh: "r", expires: later(), uid: "u", domain: "" }
  const w = (await usageOf(WorkBuddyAuthPlugin, auth)).windows[0]
  expect(w.used).toBe(100)
  expect(w.notModels).toBeUndefined()
})

// chen on Discord (v0.1.7009): refreshing WorkBuddy AI with 4 accounts made
// one account intermittently show credit bars for deepseek-v4.1-flash because
// spareFree fetched /v3/config uncached on every poll and silently dropped
// notModels when that config request transiently failed.
test("a transient /v3/config failure keeps the last known free-model notModels for that account", async () => {
  let failConfig = false
  let configCalls = 0
  serve({
    "/billing/meter/get-user-resource-summary": () => ok(SPENT),
    "/v3/config": () => {
      configCalls++
      return failConfig ? new Response("busy", { status: 503 }) : FREE_CFG()
    },
  })
  const hooks = await WorkBuddyAIAuthPlugin({ client: {} })
  const auth = { type: "oauth", access: "a", refresh: "r", expires: later(), uid: "u-cache", domain: "www.workbuddy.ai" }
  const first = await hooks.auth.usage(async () => auth)
  expect(first.windows[0].notModels).toEqual(["deepseek-v4.1-flash"])
  expect(configCalls).toBe(1)

  // Within PRICE_TTL, a quick refresh reuses the cached list without hitting /v3/config again.
  failConfig = true
  const second = await hooks.auth.usage(async () => auth)
  expect(second.windows[0].notModels).toEqual(["deepseek-v4.1-flash"])
  expect(configCalls).toBe(1)

  // Past PRICE_TTL, /v3/config is retried; when it transiently fails, the
  // last known list for this account still preserves notModels.
  const realNow = Date.now
  try {
    Date.now = () => realNow() + 120_000
    const third = await hooks.auth.usage(async () => auth)
    expect(configCalls).toBe(2)
    expect(third.windows[0].notModels).toEqual(["deepseek-v4.1-flash"])

    // Once /v3/config recovers with updated pricing, the fresh list replaces it.
    failConfig = false
    serve({
      "/billing/meter/get-user-resource-summary": () => ok(SPENT),
      "/v3/config": () => {
        configCalls++
        return ok({
          agents: [{ name: "cli", models: ["deepseek-v4.1-flash"] }],
          models: [{ id: "deepseek-v4.1-flash", credits: "x0.03" }],
        })
      },
    })
    Date.now = () => realNow() + 240_000
    const fourth = await hooks.auth.usage(async () => auth)
    expect(configCalls).toBe(3)
    expect(fourth.windows[0].notModels).toBeUndefined()
  } finally {
    Date.now = realNow
  }
})

// #299: the free model's window, read from magpie's usage ledger, reaches
// the WorkBuddy AI card beside Credits. Both builds carry it now: the China
// build refused at about 2e8 on 2026-11-02, and its card counts its own
// ledger rows against 2e8 — one phone number signed in to
// both must see its spending twice apart, not summed (see freeWindowOf)
test("a WorkBuddy AI card carries the free model's window from the ledger", async () => {
  const dir = join(home, ".config", "magpie")
  mkdirSync(dir, { recursive: true })
  const ledger = join(dir, "usage.jsonl")
  const t = new Date(Date.now() - 3600_000).toISOString()
  writeFileSync(
    ledger,
    [
      JSON.stringify({ provider: "workbuddy-ai", providerAccount: "me@example.com", model: "deepseek-v4.1-flash", t, status: 200, in: 30_000_000, cache_read: 0, out: 0 }),
      JSON.stringify({ provider: "workbuddy", providerAccount: "me@example.com", model: "deepseek-v4.1-flash", t, status: 200, in: 90_000_000, cache_read: 0, out: 0 }),
    ].join("\n") + "\n",
  )
  try {
    serve({ "/billing/meter/get-user-resource-summary": () =>
      ok({ IsPaidUser: false, Packages: [{ CycleTotalCapacity: "160", CycleUsedCapacity: "0" }] }) })
    const auth = { type: "oauth", access: "ai-access", expires: later(), uid: "ai3", accountId: "me@example.com", domain: "www.codebuddy.ai" }
    const out = await usageOf(WorkBuddyAIAuthPlugin, auth)
    // the card names its model and says its cap is an estimate, as the
    // China build's does: not "Free model tokens" (plugins#1567)
    expect(out.windows.map((w) => w.name)).toEqual(["Credits", "deepseek-v4.1-flash tokens (est.)"])
    // the ledger's sum is set aside: shown, never the allowance (plugins#641)
    expect(out.windows[1]).toMatchObject({ amount: 30_000_000, limit: 5e7, unit: "", aside: true })
    serve({ "/billing/meter/get-user-resource-summary": () =>
      ok({ IsPaidUser: false, Packages: [{ CycleTotalCapacity: "500", CycleUsedCapacity: "0" }] }) })
    const cn = await usageOf(WorkBuddyAuthPlugin, { ...auth, domain: "" })
    // the China build's sum is no card: only WorkBuddy's refusal is one
    // (CN_WINDOWS, Dazzle_sys on X)
    expect(cn.windows.map((w) => w.name)).toEqual(["Credits"])
  } finally {
    rmSync(ledger, { force: true })
  }
})

// issenn on Discord: with no window open the card went away, and a routing
// group that spends free quota first was told of no free tokens, so the
// first requests of the day went to -sg, on the credits.
test("a WorkBuddy AI window that has ended reads 0 until the next request opens one", async () => {
  const dir = join(home, ".config", "magpie")
  mkdirSync(dir, { recursive: true })
  const ledger = join(dir, "usage.jsonl")
  const row = (hours, providerAccount, model, provider = "workbuddy-ai") =>
    JSON.stringify({ provider, providerAccount, model, t: new Date(Date.now() - hours * 3600_000).toISOString(), status: 200, in: 9_000_000, cache_read: 0, out: 0 })
  const cards = async (who, plugin = WorkBuddyAIAuthPlugin, domain = "www.codebuddy.ai") =>
    (await usageOf(plugin, { type: "oauth", access: `idle-${who}`, expires: later(), uid: `idle-${who}`, accountId: who, domain })).windows.slice(1)
  try {
    // two days' rows of another account's, so the read has a way back to go
    writeFileSync(
      ledger,
      [
        row(50, "busy@example.com", "deepseek-v4.1-flash"),
        row(30, "gone@example.com", "deepseek-v4.1-flash"),
        row(25, "me@example.com", "deepseek-v4.1-flash"),
        row(20, "me@example.com", "deepseek-v4.1-flash-sg"),
        row(20, "cn@example.com", "deepseek-v4.1-flash", "workbuddy"),
        row(6, "me@example.com", "kimi-k3.2-flash"),
        row(6, "kimi@example.com", "kimi-k3.2-flash"),
      ].join("\n") + "\n",
    )
    serve({ "/billing/meter/get-user-resource-summary": () =>
      ok({ IsPaidUser: false, Packages: [{ CycleTotalCapacity: "160", CycleUsedCapacity: "0" }] }) })
    const mine = await cards("me@example.com")
    expect(mine.map((w) => w.name)).toEqual(["deepseek-v4.1-flash tokens (est.)", "kimi-k3.2-flash tokens (est.)"])
    for (const w of mine) expect(w).toMatchObject({ used: 0, amount: 0, aside: true })
    // no end is made up: the next request opens the window
    expect(mine.map((w) => w.resetsAt)).toEqual([undefined, undefined])
    expect(mine.map((w) => w.span)).toEqual([86400, 18000])
    // a model the account hasn't asked in the last day gets no card
    expect((await cards("kimi@example.com")).map((w) => w.name)).toEqual(["kimi-k3.2-flash tokens (est.)"])
    expect(await cards("gone@example.com")).toEqual([])
    expect(await cards("never@example.com")).toEqual([])
    // and the China build has none, as before
    expect(await cards("cn@example.com", WorkBuddyAuthPlugin, "")).toEqual([])
  } finally {
    rmSync(ledger, { force: true })
  }
})

// kimi-k3.2-flash has a 5-hour window of its own (measured 2026-12-24): its
// card comes beside Credits and the deepseek one, and counts only its rows.
test("a WorkBuddy AI card carries kimi-k3.2-flash's 5-hour window too", async () => {
  const dir = join(home, ".config", "magpie")
  mkdirSync(dir, { recursive: true })
  const ledger = join(dir, "usage.jsonl")
  const t = new Date(Date.now() - 3600_000).toISOString()
  writeFileSync(
    ledger,
    JSON.stringify({ provider: "workbuddy-ai", providerAccount: "me@example.com", model: "kimi-k3.2-flash", t, status: 200, in: 1_000_000, cache_read: 23_000_000, out: 50_000 }) + "\n",
  )
  try {
    serve({ "/billing/meter/get-user-resource-summary": () =>
      ok({ IsPaidUser: false, Packages: [{ CycleTotalCapacity: "160", CycleUsedCapacity: "0" }] }) })
    const auth = { type: "oauth", access: "ai-access", expires: later(), uid: "ai-kimi", accountId: "me@example.com", domain: "www.codebuddy.ai" }
    const out = await usageOf(WorkBuddyAIAuthPlugin, auth)
    expect(out.windows.map((w) => w.name)).toEqual(["Credits", "kimi-k3.2-flash tokens (est.)"])
    expect(out.windows[1]).toMatchObject({ amount: 24_050_000, limit: 25e6, span: 18000, unit: "", aside: true })
  } finally {
    rmSync(ledger, { force: true })
  }
})

// Dazzle_sys on X (2026-11-30): a China account with every credit spent
// read "deepseek-v4.1-flash token（估算）" with 40% left beside it, for a
// model the China build charges credits for. The China card is WorkBuddy's
// refusal alone: none from the ledger's sum, the refusal's while in force.
test("a China account's card has no token estimate, only WorkBuddy's refusal (Dazzle_sys on X)", async () => {
  const dir = join(home, ".config", "magpie")
  mkdirSync(dir, { recursive: true })
  const ledger = join(dir, "usage.jsonl")
  const t = new Date(Date.now() - 3600_000).toISOString()
  const spent = JSON.stringify({ provider: "workbuddy", providerAccount: "me@example.com", model: "deepseek-v4.1-flash", t, status: 200, in: 1_200_000, cache_read: 117_000_000, out: 771_664 })
  // the reset two hours ahead, as the China build says it (UTC+8)
  const reset = new Date(Date.now() + 2 * 3600_000 + 8 * 3600_000).toISOString().slice(0, 19).replace("T", " ")
  const denied = JSON.stringify({ provider: "workbuddy", providerAccount: "me@example.com", model: "deepseek-v4.1-flash", t: new Date(Date.now() - 60_000).toISOString(), status: 429,
    err: `WorkBuddy: 您的使用量已超出频率限制，将在 ${reset} UTC+8 重置，您也可以切换其他模型继续使用。` })
  const auth = { type: "oauth", access: "cn-access", expires: later(), uid: "cn7", accountId: "me@example.com", domain: "" }
  try {
    writeFileSync(ledger, spent + "\n")
    serve({ "/billing/meter/get-user-resource-summary": () =>
      ok({ IsPaidUser: false, Packages: [{ CycleTotalCapacity: "1000", CycleUsedCapacity: "1000" }] }) })
    const out = await usageOf(WorkBuddyAuthPlugin, auth)
    expect(out.windows.map((w) => w.name)).toEqual(["Credits"])
    expect(out.windows[0]).toMatchObject({ used: 100, amount: 1000, limit: 1000 })
    writeFileSync(ledger, spent + "\n" + denied + "\n")
    const refused = await usageOf(WorkBuddyAuthPlugin, { ...auth, uid: "cn8" })
    expect(refused.windows.map((w) => w.name)).toEqual(["Credits", "deepseek-v4.1-flash tokens"])
    expect(refused.windows[1]).toMatchObject({ used: 100, refused: true, display: "" })
    expect(refused.windows[1].amount).toBeUndefined()
  } finally {
    rmSync(ledger, { force: true })
  }
})

// plugins#1567: the deepseek window is WorkBuddy AI's while deepseek is
// free there. Once the account's list prices it, or lists it no longer,
// the estimate is retired and no other model inherits its count or cap.
// The list is the one the poll already reads for the credits' free models
// (spareFree): no second config request.
test("WorkBuddy AI's deepseek window goes once its list no longer has deepseek free", async () => {
  const dir = join(home, ".config", "magpie")
  mkdirSync(dir, { recursive: true })
  const ledger = join(dir, "usage.jsonl")
  const t = new Date(Date.now() - 3600_000).toISOString()
  writeFileSync(ledger, JSON.stringify({ provider: "workbuddy-ai", providerAccount: "me@example.com", model: "deepseek-v4.1-flash", t, status: 200, in: 30_000_000, cache_read: 0, out: 0 }) + "\n")
  const summary = () => ok({ IsPaidUser: false, Packages: [{ CycleTotalCapacity: "160", CycleUsedCapacity: "0" }] })
  const config = (models) => () => ok({ agents: [{ name: "cli", models: models.map((m) => m.id) }], models })
  const auth = { type: "oauth", access: "ai-access", expires: later(), uid: "ai4", accountId: "me@example.com", domain: "www.codebuddy.ai" }
  try {
    for (const [models, want] of [
      [[{ id: "deepseek-v4.1-flash", credits: "x0.00" }, { id: "hy4free", credits: "x0.00" }], ["Credits", "deepseek-v4.1-flash tokens (est.)"]],
      [[{ id: "deepseek-v4.1-flash", credits: "x0.03" }, { id: "hy4free", credits: "x0.00" }], ["Credits"]],
      [[{ id: "hy4free", credits: "x0.00" }], ["Credits"]],
    ]) {
      const calls = serve({ "/v3/config": config(models), "/billing/meter/get-user-resource-summary": summary })
      const out = await usageOf(WorkBuddyAIAuthPlugin, auth)
      expect(out.windows.map((w) => w.name)).toEqual(want)
      expect(calls.filter((c) => c.url.pathname === "/v3/config").length).toBe(1)
    }
    // a list that can't be read: shown, named for its model
    serve({ "/billing/meter/get-user-resource-summary": summary })
    const out = await usageOf(WorkBuddyAIAuthPlugin, auth)
    expect(out.windows.map((w) => w.name)).toEqual(["Credits", "deepseek-v4.1-flash tokens (est.)"])
  } finally {
    rmSync(ledger, { force: true })
  }
})

test("aiWindowApplies reads only the window's own model", () => {
  const { aiWindowApplies } = _internal
  expect(aiWindowApplies(null)).toBe(true)
  expect(aiWindowApplies([{ id: "deepseek-v4.1-flash", free: true }])).toBe(true)
  // a price it couldn't read is no sign the promotion ended
  expect(aiWindowApplies([{ id: "deepseek-v4.1-flash" }])).toBe(true)
  expect(aiWindowApplies([{ id: "deepseek-v4.1-flash", free: false, rate: 0.03 }])).toBe(false)
  // the paid -sg id, or a similar prefix, is not the free model
  expect(aiWindowApplies([{ id: "deepseek-v4.1-flash-sg", free: true }])).toBe(false)
  expect(aiWindowApplies([{ id: "deepseek-v4.1-flash-x", free: true }])).toBe(false)
  expect(aiWindowApplies([])).toBe(false)
  // kimi-k3.2-flash's window is its own, and only for the free id
  expect(aiWindowApplies([{ id: "kimi-k3.2-flash", free: true }], _internal.KIMI_WINDOW_AI)).toBe(true)
  expect(aiWindowApplies([{ id: "kimi-k3.2-flash", free: false, rate: 0.1 }], _internal.KIMI_WINDOW_AI)).toBe(false)
  expect(aiWindowApplies([{ id: "kimi-k3.2-flash-paid", free: true }], _internal.KIMI_WINDOW_AI)).toBe(false)
})

// cdredfox on X (2026-11-11): the Credits card said only the plan's end,
// while each daily check-in reward ends on its own day. A reward the
// summary doesn't list, beside extra credits it does, was in no window
// and in no expiry. Shapes as the 2026-10-26 China-site free account's
// (CN_FREE: 赠送积分, code 007, one month after the day it was given).
test("check-in rewards the summary doesn't list still say when they lapse (cdredfox on X)", async () => {
  const { SITES } = _internal
  const year = Date.UTC(2036, 9, 1) - Date.UTC(2026, 9, 1)
  const on = (p) => ({ ...p, DeductionEndTime: p.DeductionEndTime + year, CycleStartTime: "2036" + p.CycleStartTime.slice(4), CycleEndTime: "2036" + p.CycleEndTime.slice(4) })
  const grant = (day, left) => ({ PackageCode: "TCACA_code_007_nzdH5h4Nl0", PackageName: "赠送积分", CapacityType: 1, CycleCapacitySizePrecise: "100", CycleCapacityRemainPrecise: left,
    CycleStartTime: `2036-09-${day} 01:34:43`, CycleEndTime: `2036-10-${day} 01:34:42`, DeductionEndTime: Date.parse(`2036-10-${day}T01:34:42+08:00`), ExpiredTime: "", Status: 0 })
  // the summary lists the plan and a bonus; the detail's rewards are in neither
  const sum = LIVE_SUMMARY
  const paid = on(LIVE_PAID.Accounts[0]), bonus = on(LIVE_FREE.Accounts[0])
  const early = grant("05", "40"), later_ = grant("20", "100")
  const now = Date.parse("2036-09-25T00:00:00Z")
  // one soonest, whatever order the lists come in
  expect(_internal.runsOutOf(sum, [paid, bonus, later_, early], now, (c) => !_internal.planCodes(sum, SITES.workbuddy)(c), SITES.workbuddy))
    .toEqual({ runsOutAt: "2036-10-04T17:34:42.000Z", runsOut: 40 })
  // without the site, as before: only what the summary lists
  expect(_internal.runsOutOf(sum, [paid, bonus, later_, early], now)).toEqual({ runsOutAt: new Date(bonus.DeductionEndTime).toISOString(), runsOut: 1910.8000000299999 })
  // a spent reward, or one past its end, is not what lapses
  expect(_internal.runsOutOf(sum, [paid, bonus, grant("05", "0")], now, () => true, SITES.workbuddy)?.runsOut).toBe(1910.8000000299999)

  serve({
    "/billing/meter/get-user-resource-summary": () => ok(sum),
    "/billing/meter/get-user-resource-paid-packages": () => ok({ TotalCount: 1, Accounts: [paid] }),
    "/billing/meter/get-user-resource-free-packages": () => ok({ TotalCount: 3, Accounts: [bonus, later_, early] }),
  })
  const u = await usageOf(WorkBuddyAuthPlugin, { type: "oauth", access: "a", refresh: "r", expires: later(), uid: "u" })
  const total = u.windows.find((w) => w.name === "Total credits")
  const extra = u.windows.find((w) => w.name === "Extra credits")
  const lapse = new Date(early.DeductionEndTime).toISOString()
  expect(Date.parse(lapse)).toBeLessThan(bonus.DeductionEndTime)
  expect(extra.runsOut).toBe(40)
  expect(extra.runsOutAt).toBe(lapse)
  expect(total.runsOut).toBe(40)
  expect(total.runsOutAt).toBe(lapse)
})

// plugins#3096: WorkBuddy AI's own switch, through the usage read magpie makes.
// Off, both windows are set aside as they were; on, each is routed.
test("the WorkBuddy AI switch reaches the usage read: off sets both windows aside, on routes them (plugins#3096)", async () => {
  const dir = join(home, ".config", "magpie")
  mkdirSync(dir, { recursive: true })
  const ledger = join(dir, "usage.jsonl")
  const row = (model, ago, n) => JSON.stringify({ provider: "workbuddy-ai", providerAccount: "ai3096@example.com", model, t: new Date(Date.now() - ago).toISOString(), status: 200, in: n / 4, cache_read: n / 2, out: n / 4 })
  const auth = { type: "oauth", access: "ai-access", expires: later(), uid: "ai3096", accountId: "ai3096@example.com", domain: "" }
  const asked = []
  const withSwitch = async (on) => {
    const magpie = { option: (id, key) => (asked.push([id, key]), key === "ai_flash_estimate" ? on : false) }
    const u = await (await WorkBuddyAIAuthPlugin({ client: {}, magpie })).auth.usage(async () => auth)
    return u.windows.filter((w) => w.name.endsWith("tokens (est.)"))
  }
  try {
    writeFileSync(ledger, row("deepseek-v4.1-flash", 3600_000, 20_000_000) + "\n" + row("kimi-k3.2-flash", 1800_000, 5_000_000) + "\n")
    serve({ "/billing/meter/get-user-resource-summary": () => ok({ IsPaidUser: false, Packages: [{ CycleTotalCapacity: "1000", CycleUsedCapacity: "100" }] }) })
    const off = await withSwitch(false)
    expect(off.map((w) => [w.name, w.used, w.aside])).toEqual([
      ["deepseek-v4.1-flash tokens (est.)", 40, true],
      ["kimi-k3.2-flash tokens (est.)", 20, true],
    ])
    expect(asked).toContainEqual(["workbuddy-ai", "ai_flash_estimate"])
    // on: the same cards, only no longer set aside
    expect(await withSwitch(true)).toEqual(off.map(({ aside, ...w }) => w))
    // a ledger that can't be read is unknown, never 0% used
    rmSync(ledger, { force: true })
    expect((await withSwitch(true)).map((w) => [w.display, w.used, w.aside])).toEqual([["?", undefined, true], ["?", undefined, true]])
  } finally {
    rmSync(ledger, { force: true })
  }
})

// Bluesea80 (#2890): WorkBuddy hands the day's credits out as packs — a
// check-in grant ending at 03:02, two ending at 12:30 — and the totals
// folded them into one line, so the card said neither which pack ends when
// nor how much of each is left. Each is a window of its own, set aside
// (the totals already count them), and it says what the pack holds now: a
// pack spent to nothing says that and no expiry, and the soonest pack that
// still holds something is the one a lapse names.
test("the day's credit packs are told apart, each with what is left of it (#2890)", async () => {
  const now = Date.now()
  const at = (h) => now + h * 3600_000
  const end9 = at(9)
  const DAILY = "TCACA_code_001_PqouKr6QWV"
  const pack = (size, left, end, status = 0) => ({ PackageCode: DAILY, PackageName: "每日签到", CapacityType: 1, Status: status,
    CycleCapacitySizePrecise: String(size), CycleCapacityRemainPrecise: String(left),
    CycleStartTime: "2036-12-01 00:00:00", CycleEndTime: "2036-12-31 23:59:59", DeductionEndTime: end, ExpiredTime: "" })
  // the plan's credits, the totals the packs sit inside
  const summary = { IsPaidUser: true, Packages: [
    { PackageCode: "TCACA_code_002_AkiJS3ZHF5", CycleTotalCapacity: "1000", CycleRemainCapacity: "1000", CycleUsedCapacity: "0" },
    { PackageCode: "TCACA_code_037_WxOD3MpI2o", CycleTotalCapacity: "1000", CycleRemainCapacity: "1000", CycleUsedCapacity: "0" },
  ] }
  // spent at 03:02, 100 left at 06:02, and two that end together at 12:30
  const spent = pack(40, 0, at(3))
  const hundred = pack(100, 100, end9)
  const nine = pack(9, 7, end9)
  const gone = pack(5, 5, at(-1))
  // the day's slice has the plan's line already, and no end of its own
  const slice = { ...pack(500, 500, at(22)), PackageCode: "TCACA_code_008_cfWoLwvjU4", CapacityType: 4, CycleCapacitySizePrecise: "500",
    SlicePeriodUsageDetails: [{ SlicePeriodCapacitySizePrecise: "500", SlicePeriodCapacityRemainPrecise: "500" }] }
  serve({
    "/billing/meter/get-user-resource-summary": () => ok(summary),
    "/billing/meter/get-user-resource-paid-packages": () => ok({ TotalCount: 0, Accounts: [] }),
    "/billing/meter/get-user-resource-free-packages": () => ok({ TotalCount: 5, Accounts: [spent, hundred, nine, gone, slice] }),
  })
  const u = await usageOf(WorkBuddyAuthPlugin, { type: "oauth", access: "a", refresh: "r", expires: later(), uid: "u" })
  const packs = u.windows.filter((w) => /^Day pack \d{2}-\d{2} \d{2}:\d{2}/.test(w.name))
  // one line each, in the order they end, saying what the pack holds now —
  // not what it granted (astudio's batch, #2076)
  expect(packs.map((w) => w.display)).toEqual(["40 / 40", "0 / 100", "2 / 9"])
  // the pack's own end, and what is still in it
  expect(packs[1].runsOutAt).toBe(new Date(end9).toISOString())
  expect(packs[1].runsOut).toBe(100)
  expect(packs[2].runsOutAt).toBe(new Date(end9).toISOString())
  expect(packs[2].runsOut).toBe(7)
  // spent: nothing left, and no expiry it can't back — the soonest pack
  // that still holds something is the one named (raccoon's #1776)
  expect(packs[0].runsOutAt).toBeUndefined()
  expect(packs[0].runsOut).toBeUndefined()
  expect(Math.min(...packs.filter((w) => w.runsOutAt).map((w) => Date.parse(w.runsOutAt)))).toBe(end9)
  // told apart even ending at the same moment (the same name twice would be
  // one line and one history series for two packs)
  expect(new Set(packs.map((w) => w.name)).size).toBe(3)
  expect(packs[1].name.endsWith(" · 100")).toBe(true)
  expect(packs[2].name.endsWith(" · 9")).toBe(true)
  // set aside: the totals count them already, and routing goes by those
  expect(packs.every((w) => w.aside === true)).toBe(true)
  expect(u.windows.find((w) => w.name === "Total credits").runsOutAt).toBeUndefined()
  // a pack past its end, or the day's slice, is no line of its own
  expect(packs.length).toBe(3)
})

// plugins#1806 (zane668): the China build's switch, off unless the user
// turns it on. Off, the card is 0.2.49's to the byte; on, the
// deepseek-v4.1-flash window is a routed card from the ledger's sum against
// the measured 2e8, and unknown when the ledger can't be read.
test("the China switch: off is 0.2.49's card, on is the ledger's count, routed (plugins#1806)", async () => {
  const dir = join(home, ".config", "magpie")
  mkdirSync(dir, { recursive: true })
  const ledger = join(dir, "usage.jsonl")
  const first = new Date(Date.now() - 5 * 3600_000)
  const row = (t, n) => JSON.stringify({ provider: "workbuddy", providerAccount: "me@example.com", model: "deepseek-v4.1-flash", t: t.toISOString(), status: 200, in: n / 4, cache_read: n / 2, out: n / 4 })
  const summary = () => ok({ IsPaidUser: false, Packages: [{ CycleTotalCapacity: "1000", CycleUsedCapacity: "100" }] })
  const auth = { type: "oauth", access: "cn-access", expires: later(), uid: "cn1806", accountId: "me@example.com", domain: "" }
  const asked = []
  const magpie = (on) => ({ option: (id, key) => (asked.push([id, key]), key === "cn_flash_estimate" ? on : false) })
  const withSwitch = async (on) => (await WorkBuddyAuthPlugin({ client: {}, magpie: magpie(on) })).auth.usage(async () => auth)
  try {
    writeFileSync(ledger, row(first, 100_000_000) + "\n" + row(new Date(Date.now() - 3600_000), 50_000_000) + "\n")
    serve({ "/billing/meter/get-user-resource-summary": summary })
    const none = await usageOf(WorkBuddyAuthPlugin, auth)
    const off = await withSwitch(false)
    expect(off).toEqual(none)
    expect(off.windows.map((w) => w.name)).toEqual(["Credits"])
    expect(asked).toContainEqual(["workbuddy", "cn_flash_estimate"])

    const on = await withSwitch(true)
    expect(on.windows.map((w) => w.name)).toEqual(["Credits", "deepseek-v4.1-flash tokens (est.)"])
    const w = on.windows[1]
    expect(w).toMatchObject({ used: 75, amount: 150_000_000, limit: 2e8, display: "150.0M / ~200M", models: ["deepseek-v4.1-flash", "deepseek-v4.1-flash-sg"] })
    // the window starts at its first request and lasts 24h
    expect(w.resetsAt).toBe(new Date(first.getTime() + 86400_000).toISOString())
    expect(w.aside).toBeUndefined()

    // a ledger that can't be read is unknown with the switch on, not 0
    rmSync(ledger, { force: true })
    const unread = await withSwitch(true)
    expect(unread.windows[1]).toEqual({ name: "deepseek-v4.1-flash tokens (est.)", display: "?", models: ["deepseek-v4.1-flash", "deepseek-v4.1-flash-sg"], aside: true })
    // and with it off, as before: no card
    expect((await withSwitch(false)).windows.map((w) => w.name)).toEqual(["Credits"])
  } finally {
    rmSync(ledger, { force: true })
  }
})

test("only the China build declares the deepseek switch, off by default", async () => {
  const cn = (await WorkBuddyAuthPlugin({ client: {} })).auth.options
  const ai = (await WorkBuddyAIAuthPlugin({ client: {} })).auth.options
  const o = cn.find((x) => x.key === "cn_flash_estimate")
  expect(o).toBeDefined()
  expect(o.default).toBeUndefined()
  expect(o.label.length).toBeLessThanOrEqual(60)
  // it says whom it is for: accounts used through this magpie alone
  expect(o.description).toContain("only through this magpie")
  expect(o.descriptions.zh).toContain("仅通过本机 magpie")
  for (const d of [o.description, ...Object.values(o.descriptions)]) expect(d.length).toBeLessThanOrEqual(300)
  for (const l of Object.values(o.labels)) expect(l.length).toBeLessThanOrEqual(60)
  expect(ai.some((x) => x.key === "cn_flash_estimate")).toBe(false)
})

// plugins#3096: the WorkBuddy AI build's own switch, off by default, and the
// China build doesn't offer it (each build declares only its own).
test("only the WorkBuddy AI build declares the free-window switch, off by default", async () => {
  const cn = (await WorkBuddyAuthPlugin({ client: {} })).auth.options
  const ai = (await WorkBuddyAIAuthPlugin({ client: {} })).auth.options
  const o = ai.find((x) => x.key === "ai_flash_estimate")
  expect(o).toBeDefined()
  expect(o.default).toBeUndefined()
  expect(o.description).toContain("only through this magpie")
  expect(o.descriptions.zh).toContain("仅通过本机 magpie")
  // the two windows it counts, at the sizes they were measured at
  expect(o.description).toContain("50M")
  expect(o.description).toContain("25M")
  for (const d of [o.description, ...Object.values(o.descriptions)]) expect(d.length).toBeLessThanOrEqual(300)
  for (const l of Object.values(o.labels)) expect(l.length).toBeLessThanOrEqual(60)
  expect(o.label.length).toBeLessThanOrEqual(60)
  expect(cn.some((x) => x.key === "ai_flash_estimate")).toBe(false)
})
