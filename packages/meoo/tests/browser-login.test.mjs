import test from "node:test"
import { createServer } from "node:http"
import assert from "node:assert/strict"
import { win32 } from "node:path"

const { browserCandidates, chromiumLogin, findBrowser, selectCookies } = await import("../src/browser-login.mjs")

const chromium = ["1", "true"].includes(process.env.BROWSER_TEST)
  ? findBrowser()?.path : process.env.BROWSER_TEST

test("Meoo returns the verified HttpOnly login cookie from Chromium", { skip: !chromium }, async () => {
  const verified = Promise.withResolvers()
  const server = createServer(async (req, res) => {
    if (req.url === "/") {
      res.setHeader("Content-Type", "text/html")
      res.setHeader("Set-Cookie", ["sid=pending; HttpOnly", "other=ignored"])
      return res.end('<script>fetch("/login")</script>')
    }
    if (req.url === "/login") {
      await verified.promise
      res.setHeader("Set-Cookie", "sid=abc; HttpOnly")
    }
    res.end()
  })
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve))
  try {
    const result = await chromiumLogin({
      browser: { name: "Chromium", path: chromium },
      url: `http://127.0.0.1:${server.address().port}/`,
      headless: true,
      timeoutMs: 6000,
      cookieNames: ["sid"],
      until: async (cookies, found) => {
        verified.resolve()
        return found.sid === "abc" && cookies.some(cookie => cookie.name === "sid" && cookie.httpOnly)
      },
    })
    assert.deepEqual(result, { browser: "Chromium", cookie: "sid=abc", found: { sid: "abc" } })
  } finally {
    server.close()
  }
})

test("Linux lists system Chromium alongside per-user installations", () => {
  const list = browserCandidates({ platform: "linux", env: { HOME: "/home/user" } })
  assert.ok(list.some(b => b.name === "Chromium" && b.path === "/usr/bin/chromium"))
  assert.ok(list.some(b => b.name === "Chromium" && b.path === "/home/user/.config/chromium/chrome"))
})

test("Windows 候选：注册表命中优先，Chrome 在 Edge 前，国产浏览器在列", () => {
  const env = {
    LOCALAPPDATA: "C:\\Users\\x\\AppData\\Local",
    APPDATA: "C:\\Users\\x\\AppData\\Roaming",
    PROGRAMFILES: "C:\\Program Files",
    "PROGRAMFILES(X86)": "C:\\Program Files (x86)",
  }
  const lookup = (exe) => (exe === "360ChromeX.exe" ? "C:\\360\\360ChromeX.exe" : "")
  const list = browserCandidates({ platform: "win32", env, lookup })
  const names = list.map((b) => b.name)
  assert.equal(list[0].path, "C:\\360\\360ChromeX.exe", "注册表命中的 360 极速应排最前")
  assert.ok(names.indexOf("Chrome") < names.indexOf("Edge"), "Chrome 在 Edge 之前")
  assert.ok(list.some(b => b.name === "Chromium" && b.path === win32.join(env.LOCALAPPDATA, "Chromium/Application/chrome.exe")))
  assert.ok(names.some((n) => n.includes("QQ")), "QQ 浏览器在候选里")
  assert.ok(list.every((b) => b.path), "候选不应有空路径")
})

test("Windows keeps a portable default browser ahead of conventional installs", () => {
  const list = browserCandidates({
    platform: "win32", env: { PROGRAMFILES: "C:\\PF" },
    defaultBrowser: '"D:\\Portable\\msedge.exe" --single-argument %1',
  })
  assert.deepEqual(list[0], { name: "Edge", path: "D:\\Portable\\msedge.exe" })
})

test("findBrowser 只返回真实存在的候选；找不到返回 null", () => {
  const env = { PROGRAMFILES: "C:\\PF", LOCALAPPDATA: "C:\\L" }
  const chrome = win32.join("C:\\PF", "Google", "Chrome", "Application", "chrome.exe")
  const found = findBrowser({
    platform: "win32",
    env,
    lookup: () => "",
    exists: (p) => p === chrome,
  })
  assert.equal(found.name, "Chrome")
  assert.equal(findBrowser({ platform: "win32", env, lookup: () => "", exists: () => false }), null)
})

test("selectCookies 只取需要的名字，忽略空值，拼成 Cookie header", () => {
  const cookies = [
    { name: "sid", value: "abc" },
    { name: "uid", value: "42" },
    { name: "other", value: "no" },
    { name: "empty", value: "" },
  ]
  assert.deepEqual(selectCookies(cookies, ["sid", "uid", "empty"]), {
    header: "sid=abc; uid=42",
    found: { sid: "abc", uid: "42" },
  })
  assert.deepEqual(selectCookies(null, ["sid"]), { header: "", found: {} })
})
