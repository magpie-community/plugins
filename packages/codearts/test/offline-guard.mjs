// OAuth callback tests need loopback HTTP. Everything else must be mocked.
import http from "node:http"
import https from "node:https"
import net from "node:net"
import { syncBuiltinESMExports } from "node:module"

const local = (host) => ["127.0.0.1", "localhost", "::1", "[::1]"].includes(host)
const originalFetch = globalThis.fetch
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input))
  if (url.protocol !== "http:" || !local(url.hostname)) throw new Error("Offline tests forbid external fetch")
  return originalFetch(input, { ...init, redirect: init?.redirect ?? "manual" })
}
for (const mod of [http, https]) {
  const original = mod.request
  mod.request = function (input, ...args) {
    const host = input instanceof URL || typeof input === "string"
      ? new URL(input).hostname : input?.hostname ?? input?.host ?? "localhost"
    if (mod === https || !local(host)) throw new Error("Offline tests forbid external HTTP")
    return original.call(this, input, ...args)
  }
  mod.get = function (...args) { const request = mod.request(...args); request.end(); return request }
}
const connect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0]
  const host = typeof options === "object" ? options.host ?? "localhost" : args[1] ?? "localhost"
  if (typeof host === "string" && !local(host)) throw new Error("Offline tests forbid external sockets")
  return connect.apply(this, args)
}
syncBuiltinESMExports()
