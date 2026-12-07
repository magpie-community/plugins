// The field tables behind every form, and the validation the server runs
// before anything reaches cloudflared.
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  DEFAULT_ORIGIN,
  DEFAULT_RUN,
  defaultsOrigin,
  defaultsRun,
  originToConfig,
  runToArgs,
  schemaForPage,
  validateOrigin,
  validateRouteInput,
  validateRun
} from "../lib/schema.mjs"

test("every field has a key, a type, a default and both labels", () => {
  const schema = schemaForPage()
  for (const f of [...schema.run, ...schema.origin]) {
    assert.ok(f.key, "key")
    assert.ok(["bool", "int", "enum", "duration", "list", "map", "path", "string"].includes(f.type), `type of ${f.key}`)
    assert.ok(f.label.en && f.label.zh, `labels of ${f.key}`)
    assert.ok(f.key in DEFAULT_RUN || f.key in DEFAULT_ORIGIN, `${f.key} has a default`)
    if (f.type === "enum") assert.ok(Array.isArray(f.values) && f.values.length, `${f.key} lists its values`)
  }
})

test("the page schema is JSON-serialisable, as the API sends it", () => {
  const text = JSON.stringify(schemaForPage())
  assert.ok(text.length > 1000)
  assert.doesNotThrow(() => JSON.parse(text))
})

test("run settings accept their defaults and reject nonsense", () => {
  assert.deepEqual(validateRun({}), defaultsRun())
  assert.throws(() => validateRun({ protocol: "smoke-signals" }), /protocol/)
  assert.throws(() => validateRun({ retries: -1 }), /retries/)
  assert.throws(() => validateRun({ gracePeriod: "30 seconds" }), /gracePeriod/)
  assert.throws(() => validateRun({ metrics: "not-a-host" }), /metrics/)
  assert.equal(validateRun({ gracePeriod: "1m30s" }).gracePeriod, "1m30s")
  assert.equal(validateRun({ retries: "7" }).retries, 7)
  assert.equal(validateRun({ noAutoupdate: "false" }).noAutoupdate, false)
})

test("list and map fields take text or JSON", () => {
  assert.deepEqual(validateRun({ dnsResolverAddrs: "1.1.1.1:53\n8.8.8.8:53" }).dnsResolverAddrs, ["1.1.1.1:53", "8.8.8.8:53"])
  assert.deepEqual(validateRun({ dnsResolverAddrs: ["1.1.1.1:53"] }).dnsResolverAddrs, ["1.1.1.1:53"])
  assert.deepEqual(validateRun({ tags: ["a=1", "b=2"] }).tags, { a: "1", b: "2" })
  assert.deepEqual(validateRun({ tags: { a: 1 } }).tags, { a: "1" })
  assert.throws(() => validateRun({ tags: ["nope"] }), /tags/)
})

test("origin settings validate durations and ports", () => {
  assert.equal(validateOrigin({ connectTimeout: "1m" }).connectTimeout, "1m")
  assert.throws(() => validateOrigin({ connectTimeout: "soon" }), /connectTimeout/)
  assert.throws(() => validateOrigin({ keepAliveConnections: -5 }), /keepAliveConnections/)
  assert.throws(() => validateOrigin({ proxyPort: 70000 }), /proxyPort/)
})

test("only changed origin values reach the config file, with access nested", () => {
  const cfg = originToConfig({ ...defaultsOrigin(), noTLSVerify: true, accessRequired: true, accessTeamName: "team", accessAudTags: ["a", "b"] })
  assert.equal(cfg.noTLSVerify, true)
  assert.deepEqual(cfg.access, { required: true, teamName: "team", audTag: ["a", "b"] })
  assert.equal(cfg.connectTimeout, undefined)
})

test("run arguments carry only what differs from cloudflared's own defaults", () => {
  assert.deepEqual(runToArgs({}), ["--no-autoupdate"])
  const args = runToArgs({ ...defaultsRun(), protocol: "http2", region: "us", retries: 9, loglevel: "debug" })
  assert.ok(args.includes("--protocol") && args.includes("http2"))
  assert.ok(args.includes("--region") && args.includes("us"))
  assert.ok(args.includes("--retries") && args.includes("9"))
  assert.ok(args.includes("--loglevel") && args.includes("debug"))
})

test("a route needs a real hostname, a valid path and a service", () => {
  const ok = validateRouteInput({ hostname: "demo.example.com", path: "^/api", service: "8088" })
  assert.equal(ok.hostname, "demo.example.com")
  assert.equal(ok.service, "http://127.0.0.1:8088")
  assert.throws(() => validateRouteInput({ hostname: "not a host", service: "8088" }), /hostname/)
  assert.throws(() => validateRouteInput({ hostname: "demo.example.com", path: "([", service: "8088" }), /path/)
  assert.throws(() => validateRouteInput({ hostname: "demo.example.com", service: "" }), /service/)
  assert.throws(() => validateRouteInput({ hostname: "demo.example.com", service: "ftp://x" }), /service/)
})

test("wildcards are allowed where cloudflared allows them", () => {
  assert.equal(validateRouteInput({ hostname: "*.example.com", service: "hello_world" }).hostname, "*.example.com")
  // a bare * is cloudflared's catch-all hostname
  assert.equal(validateRouteInput({ hostname: "*", service: "hello_world" }).hostname, "*")
  // an asterisk anywhere but the leftmost label is not a DNS name
  assert.throws(() => validateRouteInput({ hostname: "a.*.example.com", service: "hello_world" }), /hostname/)
  assert.throws(() => validateRouteInput({ hostname: "exa*mple.com", service: "hello_world" }), /hostname/)
})

test("the built-in services cloudflared understands are accepted", () => {
  for (const service of ["hello_world", "http_status:404", "tcp://localhost:22", "ssh://localhost:22", "rdp://localhost:3389", "unix:/tmp/app.sock", "https://example.com"]) {
    assert.equal(validateRouteInput({ hostname: "a.example.com", service }).service, service)
  }
})
