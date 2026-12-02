// plugins#1813: after a host swap the connection test page holds a token the
// service no longer has. It loads itself again once for the new one and runs
// the test it was asked for, and doesn't loop on a token that stays refused.
// The page's own script runs, in a frame whose storage throws as Magpie's
// sandboxed one does, against the real service started twice on one port.
import { expect, test } from "bun:test"
import { request } from "node:http"
import service, { _internal } from "./service.mjs"
import { openPage } from "../../scripts/fake-page.mjs"

// the page's calls go over plain HTTP, so the Aelios server the service asks
// can be a stand-in on globalThis.fetch
function httpFetch(answers) {
  return (url, init = {}) => new Promise((resolve, reject) => {
    const u = new URL(url)
    const outgoing = request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method: init.method || "GET", agent: false, headers: { host: u.host, origin: "null", ...(init.headers || {}) } }, (response) => {
      let data = ""
      response.on("data", (chunk) => { data += chunk })
      response.on("end", () => {
        if (u.pathname === "/api/test") answers.push(response.statusCode)
        resolve(new Response(data, { status: response.statusCode, headers: { "content-type": String(response.headers["content-type"] || "") } }))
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
  globalThis.fetch = async (_url, init) => init.method === "GET"
    ? Response.json({ identities: [], selection: "first_matching_main_model", unmatched: "memory_off" })
    : Response.json({ memory: "skipped", patch: "", recall_id: null, remember: "none" })
  const options = { port, serverUrl: "https://saved.example", apiKey: "saved-secret-key" }
  const answers = []
  const fetchPage = httpFetch(answers)
  const open = async (url, token) => {
    const html = await (await fetchPage(url)).text()
    const script = /<script>([\s\S]*)<\/script>/.exec(html)[1]
    token ??= /name="aelios-token" content="([0-9a-f]{64})"/.exec(html)[1]
    const page = openPage({ url, scripts: [script], meta: { "aelios-token": token }, fetch: fetchPage })
    await page.until(new Promise((resolve) => setTimeout(resolve, 50)))
    expect(page.errors).toEqual([])
    return page
  }
  try {
    await service.server(undefined, options)
    const url = `http://127.0.0.1:${port}/test?lang=en`
    const page = await open(url)
    await page.fire("run")
    expect(answers).toEqual([200])

    _internal.stop()
    await service.server(undefined, options)
    await page.fire("run")
    expect(answers).toEqual([200, 403])
    expect(page.replaced).toHaveLength(1)
    expect(page.reloads).toBe(0)
    const next = new URL(page.replaced[0])
    expect(next.searchParams.get("lang")).toBe("en")
    expect(next.searchParams.get("auto")).toBe("1")
    expect(next.searchParams.has("reauth")).toBe(true)

    // the new document runs the test the click asked for, with the new token
    const again = await open(next.href)
    expect(answers).toEqual([200, 403, 200])
    expect(again.replaced).toEqual([])

    // a document from such a reload whose token is refused anyway stays put
    answers.length = 0
    const stuck = await open(`${url}&reauth=1`, "0".repeat(64))
    await stuck.fire("run")
    await stuck.fire("run")
    expect(answers).toEqual([403, 403])
    expect(stuck.replaced).toEqual([])
    expect(stuck.reloads).toBe(0)
  } finally {
    _internal.stop()
    globalThis.fetch = realFetch
  }
})
