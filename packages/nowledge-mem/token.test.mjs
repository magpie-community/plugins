// plugins#1813: after a host swap the connection test page holds a token the
// service no longer has. It loads itself again once for the new one and runs
// the test it was asked for, and doesn't loop on a token that stays refused.
// The page's own script runs, in a frame whose storage throws as Magpie's
// sandboxed one does, against two copies of the service on one port, each
// its own module instance with its own token, as each host's process is.
import { expect, test } from "bun:test"
import { request } from "node:http"
import { openPage } from "../../scripts/fake-page.mjs"

// the page's calls go over plain HTTP, so the Mem server the service asks
// can be a stand-in on globalThis.fetch
function httpFetch(answers) {
  return (url, init = {}) => new Promise((resolve, reject) => {
    const u = new URL(url)
    const outgoing = request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method: init.method || "GET", agent: false, headers: { host: u.host, origin: "null", ...(init.headers || {}) } }, (response) => {
      let data = ""
      response.on("data", (chunk) => { data += chunk })
      response.on("end", () => {
        if (u.pathname === "/api/test") answers.push(response.statusCode)
        resolve(new Response(data, { status: response.statusCode, headers: { "content-type": String(response.headers["content-type"] || ""), "content-security-policy": String(response.headers["content-security-policy"] || "") } }))
      })
    })
    outgoing.on("error", reject)
    outgoing.end()
  })
}

test("a page served by a copy that went away loads itself again for the new token", async () => {
  const allocator = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() })
  const port = allocator.port
  allocator.stop(true)
  const realFetch = globalThis.fetch
  globalThis.fetch = async () => Response.json({ version: "test" })
  const answers = []
  const fetchPage = httpFetch(answers)
  const copy = async (name) => {
    const mod = await import(`./service.mjs?copy=${name}`)
    await mod.default.server(undefined, { port })
    return mod._internal
  }
  const open = async (url, token) => {
    const answer = await fetchPage(url)
    // only magpie's window may put the page, token and all, in a frame
    expect(answer.headers.get("content-security-policy")).toBe(`frame-ancestors 'self' http://127.0.0.1:* http://localhost:* ${process.platform === "win32" ? "http://wails.localhost:*" : "wails:"}`)
    const html = await answer.text()
    const script = /<script>([\s\S]*)<\/script>/.exec(html)[1]
    token ??= /name="nm-token" content="([0-9a-f]{64})"/.exec(html)[1]
    const page = openPage({ url, scripts: [script], meta: { "nm-token": token }, fetch: fetchPage })
    await page.until(new Promise((resolve) => setTimeout(resolve, 50)))
    expect(page.errors).toEqual([])
    return page
  }
  let first, second
  try {
    first = await copy("a")
    const url = `http://127.0.0.1:${port}/test?lang=en`
    const page = await open(url)
    await page.fire("run")
    expect(answers).toEqual([200])

    first.stop()
    second = await copy("b")
    await page.fire("run")
    expect(answers).toEqual([200, 403])
    expect(page.replaced).toHaveLength(1)
    expect(page.reloads).toBe(0)
    const next = new URL(page.replaced[0])
    expect(next.searchParams.get("lang")).toBe("en")
    expect(next.searchParams.has("reauth")).toBe(true)

    // the new document runs the test the click asked for, with the new token
    const again = await open(next.href)
    expect(answers).toEqual([200, 403, 200])
    expect(again.replaced).toEqual([])

    // a document from such a reload whose token is refused anyway stays put
    answers.length = 0
    const stuck = await open(`${url}&reauth=1`, "0".repeat(64))
    await stuck.fire("run")
    expect(answers).toEqual([403, 403])
    expect(stuck.replaced).toEqual([])
    expect(stuck.reloads).toBe(0)
  } finally {
    first?.stop()
    second?.stop()
    globalThis.fetch = realFetch
  }
})
