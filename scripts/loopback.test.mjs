import { expect, test } from "bun:test"
import { ipv6Words, loopback, loopbackURL } from "./loopback.mjs"

// Each spelling as a caller writes it (net.connect, dns.lookup) and as
// new URL() writes the hostname (fetch, http.request with a URL).
const local = [
  "localhost", "LOCALHOST", undefined,
  "127.0.0.1", "127.0.0.2", "127.255.255.254",
  "::1", "[::1]", "0:0:0:0:0:0:0:1", "0000:0000:0000:0000:0000:0000:0000:0001",
  // 127.0.0.0/8 mapped into IPv6 (plugins#2061)
  "[::FFFF:7F00:1]", "::ffff:7f00:1", "::FFFF:7F00:0001", "::ffff:127.0.0.1", "[::FFFF:127.0.0.1]",
  "0:0:0:0:0:ffff:7f00:1", "0000:0000:0000:0000:0000:FFFF:7F00:0001", "0:0:0:0:0:ffff:127.0.0.1",
  "::0:ffff:7f00:1", "::ffff:7fff:ffff", "::ffff:127.255.255.255",
]
const network = [
  "", "0.0.0.0", "10.0.0.1", "128.0.0.1", "126.255.255.255", "localhost.", "localhost.example.com", "example.com",
  "::", "::2", "[::]", "fe80::1", "::1%lo0",
  // mapped, but not 127/8
  "::ffff:10.0.0.1", "::ffff:a00:1", "[::FFFF:A00:1]", "::ffff:0.0.0.0", "::ffff:8000:1", "::ffff:7e00:1",
  // 127/8 under a prefix other than ::ffff:0:0/96
  "1::ffff:7f00:1", "::fffe:7f00:1", "::1:ffff:7f00:1", "::127.0.0.1", "::7f00:1", "64:ff9b::7f00:1",
  "ffff::7f00:1", "::ffff:0:7f00:1",
  // not an address
  "::ffff:127.1", "::ffff:7f00:1:", ":::1", "::ffff::1", "[::1", "127.0.0.1:80",
]

test("loopback takes every spelling of this machine's own address", () => {
  for (const h of local) expect([h, loopback(h)]).toEqual([h, true])
})

test("loopback refuses everything else, mapped addresses outside 127/8 included", () => {
  for (const h of network) expect([h, loopback(h)]).toEqual([h, false])
})

test("loopbackURL judges the host new URL() writes", () => {
  const ok = [
    "http://[::FFFF:7F00:1]:52600/probe", "http://[0:0:0:0:0:FFFF:7F00:0001]:1/", "http://[::ffff:127.0.0.1]/",
    "https://LOCALHOST:443/x", "http://127.1:8080/", "http://2130706433/", "http://0x7f.0.0.1/", "http://[::1]/",
    new URL("http://[::FFFF:7F00:1]:1/"), new Request("http://[::ffff:7f00:1]:1/"),
  ]
  const no = [
    "http://[::FFFF:A00:1]/", "http://[1::ffff:7f00:1]/", "http://[::fffe:7f00:1]/", "http://0.0.0.0:80/",
    "http://127.0.0.1@example.com/", "http://example.com/?127.0.0.1", "ftp://127.0.0.1/", "ws://127.0.0.1/",
    "file:///etc/hosts", "not a url", "",
  ]
  for (const u of ok) expect([String(u.url ?? u), loopbackURL(u)]).toEqual([String(u.url ?? u), true])
  for (const u of no) expect([u, loopbackURL(u)]).toEqual([u, false])
})

test("ipv6Words reads every form to the same eight words", () => {
  const words = [0, 0, 0, 0, 0, 0xffff, 0x7f00, 1]
  for (const t of ["::ffff:7f00:1", "::FFFF:7F00:0001", "::ffff:127.0.0.1", "0:0:0:0:0:ffff:7f00:1", "::0:0:ffff:7f00:1"]) {
    expect([t, ipv6Words(t)]).toEqual([t, words])
  }
  expect(ipv6Words("::")).toEqual([0, 0, 0, 0, 0, 0, 0, 0])
  expect(ipv6Words("127.0.0.1")).toBeNull()
})
