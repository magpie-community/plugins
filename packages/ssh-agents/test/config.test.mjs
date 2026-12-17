import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { parseSshConfig, readSshConfigHosts } from "../lib/sshconfig.mjs"
import { Store, normalizeServer } from "../lib/store.mjs"

function withEnv(patch, fn) {
  const prev = {}
  for (const key of Object.keys(patch)) {
    prev[key] = process.env[key]
    if (patch[key] === undefined) delete process.env[key]
    else process.env[key] = patch[key]
  }
  try {
    return fn()
  } finally {
    for (const key of Object.keys(patch)) {
      if (prev[key] === undefined) delete process.env[key]
      else process.env[key] = prev[key]
    }
  }
}

describe("ssh config parsing", () => {
  test("first value wins, quotes and = syntax work, options before Host are ignored", () => {
    const hosts = parseSshConfig(`
User ignored
Host "quoted-box"
  HostName = "quoted.example.com"
  HostName second.example.com
  User alice
  Port 2200
  IdentityFile "~/.ssh/id_quoted"
  ProxyJump bastion
Host *
  User wildcard-user
Host after-wildcard
  HostName after.example
`)
    expect(hosts.map((h) => h.alias)).toEqual(["quoted-box", "after-wildcard"])
    expect(hosts[0]).toMatchObject({
      alias: "quoted-box",
      hostname: "quoted.example.com",
      user: "alice",
      port: "2200",
      identityFile: "~/.ssh/id_quoted",
      proxyJump: "bastion",
    })
    // the wildcard Host resets options, so the next concrete host starts clean
    expect(hosts[1]).toMatchObject({ alias: "after-wildcard", hostname: "after.example", user: "" })
  })

  test("Include follows files and globs one level deep", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "sshcfg-"))
    try {
      fs.mkdirSync(path.join(home, ".ssh", "conf.d"), { recursive: true })
      fs.writeFileSync(path.join(home, ".ssh", "conf.d", "a.conf"), "Host alpha\n  HostName a.example\n  Include deep.inc\n")
      fs.writeFileSync(path.join(home, ".ssh", "conf.d", "b.conf"), "Host beta\n  HostName b.example\n")
      fs.writeFileSync(path.join(home, ".ssh", "conf.d", "deep.inc"), "Host hidden\n  HostName hidden.example\n")
      fs.writeFileSync(
        path.join(home, ".ssh", "config"),
        "Include conf.d/*.conf\nInclude ~/.ssh/missing.conf\nHost main\n  HostName main.example\n"
      )
      const hosts = parseSshConfig(fs.readFileSync(path.join(home, ".ssh", "config"), "utf8"), { home })
      expect(hosts.map((h) => h.alias)).toEqual(["alpha", "beta", "main"])
      // nested Include at depth 1 is not followed
      expect(hosts.map((h) => h.alias)).not.toContain("hidden")
      expect(hosts.find((h) => h.alias === "alpha")).toMatchObject({ hostname: "a.example" })
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })

  test("readSshConfigHosts reads the configured path, defaults hostname to alias and drops duplicates", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sshcfg-"))
    try {
      const file = path.join(tmp, "config")
      fs.writeFileSync(
        file,
        `Host gpu
  HostName 10.0.0.5
  User alice
  Port 2222
  IdentityFile ~/.ssh/id_gpu
  ProxyJump bastion

Host gpu
  HostName 10.0.0.6

Host plain
`
      )
      withEnv({ MAGPIE_SSH_AGENTS_SSH_CONFIG: file }, () => {
        expect(readSshConfigHosts()).toEqual([
          {
            alias: "gpu",
            hostname: "10.0.0.5",
            user: "alice",
            port: "2222",
            identityFile: "~/.ssh/id_gpu",
            proxyJump: "bastion",
          },
          { alias: "plain", hostname: "plain", user: "", port: "", identityFile: "", proxyJump: "" },
        ])
      })
      withEnv({ MAGPIE_SSH_AGENTS_SSH_CONFIG: path.join(tmp, "missing") }, () => {
        expect(readSshConfigHosts()).toEqual([])
      })
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})

describe("server normalization and store persistence", () => {
  test("normalizeServer validates fields and preserves identity on edits", () => {
    const longName = "x".repeat(120)
    const s = normalizeServer({
      id: "aaaaaaaa",
      name: longName,
      host: "[::1]",
      user: "alice",
      port: "22",
      identityFile: "~/.ssh/id_ed25519",
      gatewayUrl: "http://192.168.1.10:3425/",
    })
    expect(s.id).toBe("aaaaaaaa")
    expect(s.name).toHaveLength(80)
    expect(s.port).toBe(22)
    expect(s.gatewayUrl).toBe("http://192.168.1.10:3425")
    expect(s.user).toBe("alice")

    const created = normalizeServer({ host: "gpu-box" })
    expect(created.name).toBe("gpu-box")
    expect(created.port).toBeNull()
    expect(created.id).toMatch(/^[a-f0-9]{8}$/)
    const edited = normalizeServer({ id: created.id, host: "gpu-box", name: "Renamed" }, created)
    expect(edited.id).toBe(created.id)
    expect(edited.createdAt).toBe(created.createdAt)
    expect(edited.name).toBe("Renamed")

    expect(() => normalizeServer(null)).toThrow()
    expect(() => normalizeServer({ host: "" })).toThrow()
    expect(() => normalizeServer({ host: "-oProxyCommand=evil" })).toThrow()
    expect(() => normalizeServer({ host: "a b" })).toThrow()
    expect(() => normalizeServer({ host: "ok", user: "-oProxy" })).toThrow()
    expect(() => normalizeServer({ host: "ok", user: "bad\nuser" })).toThrow()
    expect(() => normalizeServer({ host: "ok", port: "0" })).toThrow()
    expect(() => normalizeServer({ host: "ok", port: "22.5" })).toThrow()
    expect(() => normalizeServer({ host: "ok", identityFile: "-i" })).toThrow()
    expect(() => normalizeServer({ host: "ok", identityFile: "a\nb" })).toThrow()
    expect(() => normalizeServer({ host: "ok", gatewayUrl: "ftp://x" })).toThrow()
    expect(() => normalizeServer({ host: "ok", gatewayUrl: "http://x/" + "a".repeat(300) })).toThrow()
  })

  test("a new server gets an id, duplicates are rejected and the list is capped", () => {
    expect(() => normalizeServer({ host: "ok", id: "not-hex" })).not.toThrow()
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "store-"))
    try {
      const store = new Store(tmp)
      expect(store.listServers()).toEqual([])
      const saved = store.replaceServers([{ name: "Box A", host: "a.example" }, { host: "b.example" }])
      expect(saved).toHaveLength(2)
      expect(saved[0].host).toBe("a.example")
      expect(saved[1].name).toBe("b.example")
      const firstId = saved[0].id
      expect(() => store.replaceServers([{ id: "same", host: "a" }, { id: "same", host: "b" }])).not.toThrow() // invalid hex ids get random ids
      expect(() => {
        const fixed = saved[0].id
        store.replaceServers([{ id: fixed, host: "a" }, { id: fixed, host: "b" }])
      }).toThrow()
      expect(() => store.replaceServers("nope")).toThrow()
      const tooMany = Array.from({ length: 101 }, (_, i) => ({ host: `host-${i}.example` }))
      expect(() => store.replaceServers(tooMany)).toThrow()

      // round trip and edit preserving id/createdAt
      const updated = store.replaceServers([{ ...saved[0], name: "Box A Renamed" }, saved[1]])
      expect(updated[0].id).toBe(firstId)
      expect(updated[0].createdAt).toBe(saved[0].createdAt)
      const reloaded = new Store(tmp)
      expect(reloaded.listServers().map((s) => s.name)).toEqual(["Box A Renamed", "b.example"])
      if (process.platform !== "win32") {
        expect(fs.statSync(path.join(tmp, "servers.json")).mode & 0o777).toBe(0o600)
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  test("Store re-validates servers read from disk", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "store-"))
    try {
      fs.writeFileSync(
        path.join(tmp, "servers.json"),
        JSON.stringify({
          servers: [
            { id: "aaaaaaaa", host: "-oProxyCommand=evil" },
            { id: "bbbbbbbb", host: "ok-box", port: "2222" },
            { host: "ok-two" },
            { host: "bad-port", port: 70000 },
          ],
        })
      )
      const store = new Store(tmp)
      expect(store.listServers().map((s) => s.host)).toEqual(["ok-box", "ok-two"])
      expect(store.listServers()[0]).toMatchObject({ id: "bbbbbbbb", port: 2222 })
      expect(store.listServers()[1].id).toMatch(/^[a-f0-9]{8}$/)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  test("servers read from disk are re-validated", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "store-"))
    try {
      fs.writeFileSync(
        path.join(tmp, "servers.json"),
        JSON.stringify({
          servers: [
            { id: "aaaaaaaa", host: "-oProxyCommand=evil", name: "bad host" },
            { id: "bbbbbbbb", host: "ok-box", user: "-oProxy", name: "bad user" },
            { id: "cccccccc", host: "good-box", port: 2222, name: "good" },
          ],
        })
      )
      const store = new Store(tmp)
      expect(store.listServers().map((s) => s.host)).toEqual(["good-box"])
      expect(store.listServers()[0]).toMatchObject({ id: "cccccccc", port: 2222 })
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  test("probe cache persists, drops removed servers and tolerates corrupt files", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "store-"))
    try {
      const store = new Store(tmp)
      fs.writeFileSync(path.join(tmp, "cache.json"), "{bad json")
      const again = new Store(tmp)
      expect(again.getProbe("missing")).toBeNull()
      const saved = again.replaceServers([{ host: "a.example" }, { host: "b.example" }])
      again.setProbe(saved[0].id, { ok: true, probedAt: "2026-01-01T00:00:00.000Z" })
      again.setProbe(saved[1].id, { ok: true, probedAt: "2026-01-01T00:00:00.000Z" })
      const reloaded = new Store(tmp)
      expect(reloaded.getProbe(saved[0].id)?.ok).toBe(true)
      if (process.platform !== "win32") {
        expect(fs.statSync(path.join(tmp, "cache.json")).mode & 0o777).toBe(0o600)
      }
      reloaded.replaceServers([saved[0]])
      expect(reloaded.getProbe(saved[0].id)?.ok).toBe(true)
      expect(reloaded.getProbe(saved[1].id)).toBeNull()
      reloaded.clearProbe(saved[0].id)
      expect(reloaded.getProbe(saved[0].id)).toBeNull()
      reloaded.clearProbe("never")
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
