import dns from "node:dns"
import http from "node:http"
import https from "node:https"
import net from "node:net"
import tls from "node:tls"
import { syncBuiltinESMExports } from "node:module"

// Import first: tests never reach Google or Colab. Loopback (including
// IPv4-mapped 127.0.0.1) is allowed so a fake engine can serve /v1.
const unexpected = []
function refuse(kind, target) {
  const message = `Unexpected network ${kind} in test: ${target}`
  unexpected.push(message)
  throw new Error(message)
}

const V4 = /^127(?:\.(?:\d{1,3})){3}$/
const local = (host) => {
  const value = String(host ?? "localhost").replace(/^\[|\]$/g, "").toLowerCase()
  if (value === "localhost" || value === "::1") return true
  if (V4.test(value)) return true
  if (value.startsWith("::ffff:") && V4.test(value.slice(7))) return true
  return false
}

const realFetch = globalThis.fetch
globalThis.fetch = (input, init) => {
  const target = input?.url ?? input
  let host
  try { host = new URL(String(target)).hostname } catch {}
  if (host === undefined || !local(host)) refuse("fetch", target)
  return realFetch(input, init)
}
function check(kind, host) {
  if (!local(host)) refuse(kind, host)
}
function connectionHost(args) {
  const first = args[0]
  if (typeof first === "object") {
    if (first.path) return undefined
    return first.host ?? first.hostname
  }
  if (typeof first === "string" && !/^\d+$/.test(first)) return undefined
  return typeof args[1] === "string" ? args[1] : undefined
}
for (const [owner, key] of [[net, "connect"], [net, "createConnection"], [net.Socket.prototype, "connect"], [tls, "connect"]]) {
  const original = owner[key]
  owner[key] = function (...args) {
    check(key, connectionHost(Array.isArray(args[0]) ? args[0] : args))
    return original.apply(this, args)
  }
}
for (const owner of [http, https]) {
  for (const key of ["request", "get"]) {
    const original = owner[key]
    owner[key] = function (...args) {
      const first = args[0]
      const url = typeof first === "string" || first instanceof URL ? new URL(first) : undefined
      const options = url ? (typeof args[1] === "object" ? args[1] : {}) : first ?? {}
      if (!options.socketPath) check(key, options.hostname ?? options.host ?? url?.hostname)
      return original.apply(this, args)
    }
  }
}
for (const owner of [dns, dns.promises]) {
  const original = owner.lookup
  owner.lookup = function (host, ...args) {
    check("dns.lookup", host)
    return original.call(this, host, ...args)
  }
}
syncBuiltinESMExports()
process.on("exit", () => {
  if (unexpected.length) {
    console.error(unexpected.join("\n"))
    process.exitCode = 1
  }
})
