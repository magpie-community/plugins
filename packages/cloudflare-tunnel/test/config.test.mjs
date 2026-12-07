// The YAML the plugin hands cloudflared. It has to be something cloudflared
// parses: an ingress list whose last rule has no hostname, originRequest keys
// spelled the way the docs spell them.
import { test } from "node:test"
import assert from "node:assert/strict"
import { buildIngress, buildTunnelConfig, toYaml } from "../lib/config.mjs"
import { defaultsOrigin } from "../lib/schema.mjs"

function tunnel(over = {}) {
  return {
    id: "t_1",
    name: "demo",
    credentialsFile: "/tmp/demo.json",
    routes: [],
    originRequest: defaultsOrigin(),
    ...over
  }
}

test("an empty tunnel still gets a catch-all, which cloudflared requires", () => {
  const rules = buildIngress(tunnel())
  assert.equal(rules.length, 1)
  assert.equal(rules[0].service, "http_status:404")
  assert.equal(rules[0].hostname, undefined)
})

test("routes keep their order, then the catch-all goes last", () => {
  const t = tunnel({
    routes: [
      { id: "a", hostname: "one.example.com", service: "http://127.0.0.1:1", enabled: true },
      { id: "b", hostname: "two.example.com", path: "^/api", service: "http://127.0.0.1:2", enabled: true },
      { id: "c", hostname: "off.example.com", service: "http://127.0.0.1:3", enabled: false }
    ]
  })
  const rules = buildIngress(t)
  assert.deepEqual(
    rules.map((r) => r.hostname || "(catch-all)"),
    ["one.example.com", "two.example.com", "(catch-all)"]
  )
  assert.equal(rules[1].path, "^/api")
})

test("a share's rule can be put in front of the tunnel's own routes", () => {
  const t = tunnel({ routes: [{ id: "a", hostname: "one.example.com", service: "http://127.0.0.1:1", enabled: true }] })
  const rules = buildIngress(t, [{ hostname: "share.example.com", service: "http://127.0.0.1:9" }])
  assert.deepEqual(
    rules.map((r) => r.hostname || "(catch-all)"),
    ["share.example.com", "one.example.com", "(catch-all)"]
  )
})

test("a custom catch-all is kept, still last", () => {
  const t = tunnel({ catchAll: { service: "hello_world" } })
  const rules = buildIngress(t)
  assert.equal(rules.at(-1).service, "hello_world")
})

test("originRequest only carries values that differ from the defaults", () => {
  const origin = { ...defaultsOrigin(), connectTimeout: "45s", httpHostHeader: "app.internal" }
  const rules = buildIngress(
    tunnel({
      routes: [{ id: "a", hostname: "a.example.com", service: "http://127.0.0.1:1", enabled: true, originRequest: origin }]
    })
  )
  assert.equal(rules[0].originRequest.connectTimeout, "45s")
  assert.equal(rules[0].originRequest.httpHostHeader, "app.internal")
  assert.equal(rules[0].originRequest.tlsTimeout, undefined)
})

test("the YAML quotes values that would otherwise change meaning", () => {
  const yaml = toYaml({ a: "true", b: "8088", c: "hello world", d: "x: y", e: "ok", f: 3, g: true })
  assert.match(yaml, /a: "true"/)
  assert.match(yaml, /b: "8088"/)
  assert.match(yaml, /c: hello world/)
  assert.match(yaml, /d: "x: y"/)
  assert.match(yaml, /e: ok/)
  assert.match(yaml, /f: 3/)
  assert.match(yaml, /g: true/)
})

test("the config names the tunnel and its credentials file", () => {
  const yaml = buildTunnelConfig({ tunnel: tunnel(), credentialsFile: "/tmp/demo.json", ingress: buildIngress(tunnel()), originRequest: defaultsOrigin() })
  assert.match(yaml, /^tunnel: t_1$/m)
  assert.match(yaml, /^credentials-file: \/tmp\/demo\.json$/m)
  assert.match(yaml, /^ingress:$/m)
  assert.match(yaml, /service: http_status:404/)
  // an all-default originRequest block is noise, so it is left out
  assert.ok(!/originRequest:/.test(yaml))
})

test("a non-default origin block appears once, at the top level", () => {
  const origin = { ...defaultsOrigin(), keepAliveConnections: 12 }
  const yaml = buildTunnelConfig({ tunnel: tunnel(), credentialsFile: "/tmp/demo.json", ingress: buildIngress(tunnel()), originRequest: origin })
  assert.match(yaml, /originRequest:/)
  assert.match(yaml, /keepAliveConnections: 12/)
})
