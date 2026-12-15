import test from "node:test"
import assert from "node:assert/strict"
import { _internal } from "../index.mjs"

const {
  buildMessage, speedTierOf, truncateMiddle, parseSse, modelEntry, fallbackModelMap, errorResponse, fingerprintOf,
  normalizeCookieInput, hasRequiredWebCookies, hasDailyLoginGrantToday, checkinResultOf, FREE_PLAN_MODELS,
} = _internal

test("Free 套餐可见模型 = 网页选择器里没打锁的 5 个", () => {
  assert.deepEqual([...FREE_PLAN_MODELS].sort(), [
    "MiniMax/MiniMax-M3.1-Flash", "auto", "bigmodel/glm-5.3-flash", "deepseek-v4.1-flash-1017", "qwen3.8-flash",
  ].sort())
})

test("Cookie 规范化与必需字段", () => {
  const raw = 'Cookie: oneday_sid=abc; login_oneday_ticket=xyz; other=1\r\n'
  assert.equal(normalizeCookieInput(raw), "oneday_sid=abc; login_oneday_ticket=xyz; other=1")
  assert.equal(hasRequiredWebCookies("oneday_sid=abc; login_oneday_ticket=xyz"), true)
  assert.equal(hasRequiredWebCookies("oneday_sid=abc"), false)
})

test("每日登录发放判定：北京日 + DAILY_LOGIN", () => {
  const now = Date.parse("2026-12-15T20:00:00+08:00")
  const grants = [{ sourceType: "DAILY_LOGIN", sourceTypeName: "登录赠送积分", grantDetails: [{ remainingAmount: 304, effectiveDate: "2026-12-15T17:55:33.057" }] }]
  assert.equal(hasDailyLoginGrantToday(grants, now), true)
  assert.equal(hasDailyLoginGrantToday(grants, Date.parse("2026-12-16T08:00:00+08:00")), false)
  assert.equal(hasDailyLoginGrantToday([{ sourceType: "SUBSCRIPTION", grantDetails: [{ effectiveDate: "2026-12-15T00:00:00" }] }], now), false)
})

test("checkin 结果映射：claimed / done / 未确认", () => {
  assert.deepEqual(checkinResultOf({ dailyLoginGranted: true, dailyLoginGrantAmount: 500 }), { outcome: "claimed", credit: 500, message: "每日登录已到账 500 积分" })
  assert.equal(checkinResultOf({ dailyLoginGranted: false, dailyLoginSkipReason: "ALREADY_GRANTED_TODAY" }).outcome, "done")
  assert.equal(checkinResultOf({ dailyLoginGranted: false }), null)
})

test("账号指纹稳定且不暴露 API key", () => {
  const fp = fingerprintOf("meoo_ak_test_secret")
  assert.equal(fp, fingerprintOf("meoo_ak_test_secret"))
  assert.match(fp, /^[0-9a-f]{16}$/)
  assert.ok(!fp.includes("meoo_ak"))
})

test("单条 user 文本原样转发", () => {
  assert.equal(buildMessage([{ role: "user", content: "你好" }]), "你好")
})

test("多轮消息带角色标记，数组内容拼文本，图片变占位符", () => {
  const out = buildMessage([
    { role: "system", content: "遵守规则" },
    { role: "user", content: [{ type: "text", text: "看图" }, { type: "image_url", image_url: { url: "data:image/png;base64,xx" } }] },
    { role: "assistant", content: "好的" },
    { role: "user", content: "继续" },
  ])
  assert.ok(out.includes("【系统提示】\n遵守规则"))
  assert.ok(out.includes("【用户】\n看图\n[图片：Meoo 插件目前只转发文本，图片未上传]"))
  assert.ok(out.includes("【助手】\n好的"))
  assert.ok(out.endsWith("【用户】\n继续"))
})

test("assistant tool_calls 与 tool 结果保留在上下文中", () => {
  const out = buildMessage([
    { role: "user", content: "查一下" },
    { role: "assistant", content: null, tool_calls: [{ type: "function", function: { name: "search", arguments: "{\"q\":\"x\"}" } }] },
    { role: "tool", name: "search", content: "结果" },
    { role: "user", content: "总结" },
  ])
  assert.ok(out.includes("[工具调用 search] {\"q\":\"x\"}"))
  assert.ok(out.includes("【工具结果】\n[search]\n结果"))
})

test("空/无文本消息返回空串", () => {
  assert.equal(buildMessage([]), "")
  assert.equal(buildMessage([{ role: "user", content: "" }]), "")
  assert.equal(buildMessage([{ role: "user", content: [{ type: "image_url", image_url: { url: "x" } }] }]).startsWith("[图片"), true)
})

test("超长内容截断到 100000 字符以内并带省略标记", () => {
  const long = "a".repeat(150000)
  const out = truncateMiddle(long)
  assert.ok(out.length <= 100000)
  assert.ok(out.includes("前文过长"))
  assert.ok(out.startsWith("a"))
  assert.ok(out.endsWith("a"))
})

test("speed_tier 映射", () => {
  assert.equal(speedTierOf({}), "standard")
  assert.equal(speedTierOf({ speed_tier: "fast" }), "fast")
  assert.equal(speedTierOf({ reasoning_effort: "high" }), "deep")
  assert.equal(speedTierOf({ reasoning_effort: "low" }), "fast")
  assert.equal(speedTierOf({ reasoning_effort: "medium" }), "standard")
  assert.equal(speedTierOf({ providerOptions: { "meoo-agent": { speedTier: "deep" } } }), "deep")
  assert.equal(speedTierOf({ reasoning_effort: "unknown" }), "standard")
})

test("模型条目声明 reasoning 三档与 tool_call=false", () => {
  const m = modelEntry({}, { id: "qwen4-max", name: "Qwen4-Max" })
  assert.equal(m.tool_call, false)
  assert.equal(m.reasoning, true)
  assert.deepEqual(Object.keys(m.variants), ["fast", "standard", "deep"])
  assert.ok(Object.keys(fallbackModelMap()).includes("deepseek-v4.1-flash-1017"))
})

test("parseSse 解析多帧、跨 chunk、注释与无尾空行", async () => {
  const raw = [
    ": heartbeat\n\n",
    "id: 1\nevent: run.working\ndata: {\"a\":1}\n\n",
    "event: message.delta\ndata: {\"delta\":\"你\"}\n\n",
    "event: message.delta\ndata: {\"delta\":\"好\"}",
  ].join("")
  const enc = new TextEncoder()
  const stream = new ReadableStream({
    start(c) {
      // 按 5 字节切 chunk，制造跨 chunk 的行
      for (let i = 0; i < raw.length; i += 5) c.enqueue(enc.encode(raw.slice(i, i + 5)))
      c.close()
    },
  })
  const events = []
  for await (const ev of parseSse(new Response(stream))) events.push(ev)
  assert.deepEqual(events.map((e) => e.event), ["run.working", "message.delta", "message.delta"])
  assert.equal(JSON.parse(events[1].data).delta, "你")
  assert.equal(JSON.parse(events[2].data).delta, "好")
})

test("错误响应：401 带 X-Magpie-Sign-In: expired", () => {
  const err = Object.assign(new Error("Meoo：invalid token"), { status: 401, code: "invalid_token" })
  const res = errorResponse(err)
  assert.equal(res.status, 401)
  assert.equal(res.headers.get("X-Magpie-Sign-In"), "expired")
})
