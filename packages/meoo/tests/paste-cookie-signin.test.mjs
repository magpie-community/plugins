// 粘贴网页 Cookie 登录（plugins#3156）：宿主对 oauth 方法先调 authorize()，
// 再调它返回的 callback() 收账号。网络全部打桩，HOME 由运行命令换成临时目录。
import test from "node:test"
import assert from "node:assert/strict"

import { MeooAuthPlugin } from "../index.mjs"

function serve(routes) {
  const calls = []
  const fetch = async (url, init = {}) => {
    const u = String(url)
    calls.push({ url: u, init })
    for (const [match, handler] of routes) {
      if (u.includes(match)) return handler(u, init)
    }
    return new Response("not found", { status: 404 })
  }
  return { calls, fetch }
}

const usableProject = (urlId, patch = {}) => ({
  url_id: urlId,
  creator_user_id: "u-7",
  custom_conf: { service_access: { enabled: true, ak_status: "active" } },
  ...patch,
})

async function withEnv(name, value, fn) {
  const prev = process.env[name]
  if (value === undefined) delete process.env[name]
  else process.env[name] = value
  try {
    return await fn()
  } finally {
    if (prev === undefined) delete process.env[name]
    else process.env[name] = prev
  }
}

const cookieRoutes = () => [
  ["/api/v1/user/me", () => Response.json({ success: true, data: { userId: "u-7", username: "cookielover" } })],
  ["/api/v1/user/api-keys", () => Response.json({ success: true, data: { apiKey: "meoo_ak_from_cookie" } })],
  ["/projects?page=1", () =>
    Response.json({ success: true, data: { list: [usableProject("proj-cookie", { name: "Cookie 项目" })] } })],
  ["/projects/proj-cookie/cloud/environment", () =>
    Response.json({ success: true, data: { meooProjectApiKey: "meoo_project_cookie" } })],
]

const pasteMethod = (plugin) => {
  const method = plugin.auth.methods.find((m) => /粘贴网页 Cookie/.test(m.label))
  assert.ok(method, "插件里应有粘贴网页 Cookie 入口")
  return method
}

// 宿主完成一次 oauth 登录的方式：authorize 给出 callback，callback 给出账号。
async function finishAsHost(started) {
  assert.equal(typeof started?.callback, "function", "oauth 登录开始后宿主需要 callback 才能收账号")
  return started.callback(undefined, { signal: AbortSignal.timeout(5000) })
}

test("粘贴网页 Cookie：登录开始后给出 callback，callback 交回带 Cookie 与项目 AK 的账号", async () => {
  const net = serve(cookieRoutes())
  const plugin = await MeooAuthPlugin({ magpie: {} }, { fetchImpl: net.fetch })
  const method = pasteMethod(plugin)
  assert.equal(method.type, "oauth")

  const started = await withEnv("MEOO_PROJECT_ID", undefined, () =>
    method.authorize({ cookie: "  SESSION=abcdefgh; acw_tc=1  " }))
  assert.equal(started.method, "auto")
  const done = await finishAsHost(started)

  assert.equal(done.type, "success")
  assert.equal(done.refresh, "")
  const access = JSON.parse(done.access)
  assert.equal(access.apiKey, "meoo_ak_from_cookie")
  assert.equal(access.cookie, "SESSION=abcdefgh; acw_tc=1")
  assert.equal(access.userId, "u-7")
  assert.equal(access.projectAk, "meoo_project_cookie")
  assert.equal(access.project, "proj-cookie")
  assert.equal(done.accountId, "cookielover")
})

test("粘贴网页 Cookie：项目 AK 拿不到时仍登录成功（与原来一致）", async () => {
  const net = serve(cookieRoutes().slice(0, 2))
  const plugin = await MeooAuthPlugin({ magpie: {} }, { fetchImpl: net.fetch })
  const started = await withEnv("MEOO_PROJECT_ID", undefined, () =>
    pasteMethod(plugin).authorize({ cookie: "SESSION=abcdefgh" }))
  const done = await finishAsHost(started)

  assert.equal(done.type, "success")
  const access = JSON.parse(done.access)
  assert.equal(access.apiKey, "meoo_ak_from_cookie")
  assert.equal(access.cookie, "SESSION=abcdefgh")
  assert.equal(access.projectAk, undefined)
})

test("粘贴网页 Cookie：没有输入 Cookie 时直接失败，不发请求", async () => {
  const net = serve(cookieRoutes())
  const plugin = await MeooAuthPlugin({ magpie: {} }, { fetchImpl: net.fetch })
  const out = await pasteMethod(plugin).authorize({ cookie: "   " })
  assert.equal(out.type, "failed")
  assert.match(out.error, /没有输入 Cookie/)
  assert.equal(out.callback, undefined)
  assert.equal(net.calls.length, 0)
})

test("粘贴网页 Cookie：Cookie 被拒时直接返回失败原因", async () => {
  const net = serve([
    ["/api/v1/user/me", () => Response.json({ success: false, message: "unauthorized" }, { status: 401 })],
  ])
  const plugin = await MeooAuthPlugin({ magpie: {} }, { fetchImpl: net.fetch })
  const out = await pasteMethod(plugin).authorize({ cookie: "SESSION=expired" })
  assert.equal(out.type, "failed")
  assert.ok(out.error)
  assert.equal(out.callback, undefined)
})

test("粘贴网页 Cookie：MEOO_PROJECT_ID 指定的项目失败时仍直接返回 failed", async () => {
  const net = serve(cookieRoutes().slice(0, 2))
  const plugin = await MeooAuthPlugin({ magpie: {} }, { fetchImpl: net.fetch })
  const out = await withEnv("MEOO_PROJECT_ID", "proj-missing", () =>
    pasteMethod(plugin).authorize({ cookie: "SESSION=abcdefgh" }))
  assert.equal(out.type, "failed")
  assert.match(out.error, /MEOO_PROJECT_ID=proj-missing/)
})

test("相邻登录方式不变：设备授权仍由 callback 收账号，个人 AK 粘贴仍直接返回账号", async () => {
  const net = serve([
    ["/open/v1/cli-compat/account/identity", () =>
      Response.json({ success: true, data: { userId: "u-1", username: "tester" } })],
  ])
  const plugin = await MeooAuthPlugin({ magpie: {} }, { fetchImpl: net.fetch })
  const device = plugin.auth.methods.find((m) => /设备授权/.test(m.label))
  assert.equal(device.type, "oauth")
  const ak = plugin.auth.methods.find((m) => /个人 AK/.test(m.label))
  assert.equal(ak.type, "api")
  const out = await withEnv("MEOO_PROJECT_ID", undefined, () => ak.authorize({ value: "meoo_ak_personal" }))
  assert.equal(out.type, "success")
  assert.equal(out.callback, undefined)
})
