import { expect, test } from "bun:test"
import { fileURLToPath } from "node:url"
import { topKeys, unhosted } from "./fake-hosts.mjs"

const root = fileURLToPath(new URL("..", import.meta.url))

// plugins#2155, #2473, #2543, #2544: a fake on every address lost its
// requests to a neighbour bound to 127.0.0.1 on the same port (macOS).
test("every Bun.serve in the repo names its hostname", () => {
  expect(unhosted(root)).toEqual([])
})

test("a fake bound to 127.0.0.1 keeps its requests when a neighbour binds its port", async () => {
  const fake = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("fake") })
  let neighbour = null
  try {
    // what a neighbour that freed this port and listens on it again does
    expect(() => {
      neighbour = Bun.listen({ hostname: "127.0.0.1", port: fake.port, socket: { data(s) { s.end("not http\r\n") } } })
    }).toThrow()
    const res = await fetch(`http://127.0.0.1:${fake.port}/`)
    expect(await res.text()).toBe("fake")
  } finally {
    neighbour?.stop(true)
    fake.stop(true)
  }
})

test("topKeys reads only the options' own keys", () => {
  const keys = (src) => topKeys(src, src.indexOf("{"))
  expect(keys(`{ port: 0, fetch(req) { return u.hostname } }`)).toEqual(["port", "fetch"])
  expect(keys(`{ hostname, port: requestedPort, ...(tls ? { tls } : {}) }`)).toEqual(["hostname", "port", "..."])
  expect(keys(`{\n  port: 0, // hostname: "127.0.0.1"\n  async fetch() { const hostname = "x"; return "{ hostname: 1 }" },\n}`)).toEqual(["port", "fetch"])
  expect(keys(`{ unix: sock, fetch: () => new Response(\`\${a}\`) }`)).toEqual(["unix", "fetch"])
  expect(keys(`{ "port": 0, 'hostname': "127.0.0.1" }`)).toEqual(["port", "hostname"])
})
