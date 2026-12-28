// agy-cli and agy-tui keep one copy of agy in one folder. Two updates at
// once downloaded the same ~300 MB release twice, and what an install left
// when magpie quit half way through it stayed there for good: 950 MB in
// five weeks on one machine (Purfeather, #2912). A local server stands in
// for Antigravity's.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { gzipSync } from "node:zlib"
import * as cli from "../agy-cli/install.mjs"
import * as tui from "../agy-tui/install.mjs"

const unix = process.platform !== "win32"
const platform = "linux_amd64"

// archive is a release's tar.gz: a ustar header and the program, which
// says its version.
function archive(version) {
  const data = Buffer.from(`#!/bin/sh\nif [ "$1" = "--version" ]; then echo "agy ${version}"; fi\n`)
  const header = Buffer.alloc(512)
  header.write("antigravity", 0)
  header.write("0000755\0", 100)
  header.write(data.length.toString(8).padStart(11, "0") + "\0", 124)
  header.write("        0ustar\0", 148)
  header.write("00", 263)
  header.write(header.reduce((sum, b) => sum + b, 0).toString(8).padStart(6, "0") + "\0 ", 148)
  return gzipSync(Buffer.concat([header, data, Buffer.alloc(1536 - data.length)]))
}

let server
let manifest
let body
let downloads = 0
let holdMs = 0
let root
let bin

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      if (new URL(req.url).pathname.startsWith("/manifests/")) return Response.json(manifest)
      downloads++
      const bytes = body
      return new Response(new ReadableStream({
        async start(c) {
          c.enqueue(bytes.subarray(0, 10))
          await Bun.sleep(holdMs)
          c.enqueue(bytes.subarray(10))
          c.close()
        },
      }))
    },
  })
  process.env.AGY_BRIDGE_INSTALL_BASE = `http://127.0.0.1:${server.port}/manifests/`
})

afterAll(() => {
  server.stop(true)
  delete process.env.AGY_BRIDGE_INSTALL_BASE
})

function release(version) {
  body = archive(version)
  manifest = { version, url: `http://127.0.0.1:${server.port}/agy.tar.gz`, sha512: createHash("sha512").update(body).digest("hex") }
}

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "agy-lock-"))
  bin = path.join(root, "agy")
  holdMs = 0
  release("1.6.2")
  await tui.installAgy({ bin, platform })
  downloads = 0
})

const update = (plugin) => plugin.updateOwnAgy({ bin, used: bin, platform, env: {} })
const ago = (name, ms, text = "x") => {
  const file = path.join(root, name)
  fs.writeFileSync(file, text)
  const at = new Date(Date.now() - ms)
  fs.utimesSync(file, at, at)
}
const HOUR = 3_600_000
const installed = ["agy", "agy.version"]

for (const [name, plugin] of [["agy-cli", cli], ["agy-tui", tui]]) {
  test.if(unix)(`${name}: what an install that never finished left is removed, with no new release to install`, async () => {
    for (const left of [".download-0a1b2c3d4e5f", ".agy-0a1b2c3d4e5f.exe", ".agy-0a1b2c3d4e5f"]) ago(left, 2 * HOUR)
    ago(".old-0a1b2c3d4e5f.exe", 2 * HOUR)
    // a download still going, and files that aren't an install's
    ago(".download-ffffffffffff", 60_000)
    ago(".agy-notes", 2 * HOUR)
    expect(await update(plugin)).toBe("current")
    expect(downloads).toBe(0)
    expect(fs.readdirSync(root).sort()).toEqual([".agy-notes", ".download-ffffffffffff", ...installed])
  })

  test.if(unix)(`${name}: a lock whose install ended without letting go doesn't stop the next one`, async () => {
    ago(".install.lock", 5 * 60_000, JSON.stringify({ id: "gone" }))
    release("1.6.3")
    expect(await update(plugin)).toBe("updated")
    expect(plugin.installedVersion(bin)).toBe("1.6.3")
    expect(fs.readdirSync(root).sort()).toEqual(installed)
  })
}

test.if(unix)("both plugins updating at once download the release once", async () => {
  release("1.6.3")
  holdMs = 300
  const got = await Promise.all([update(cli), update(tui)])
  expect(downloads).toBe(1)
  expect(got.sort()).toEqual(["busy", "updated"])
  expect(tui.installedVersion(bin)).toBe("1.6.3")
  expect(fs.readdirSync(root).sort()).toEqual(installed)
})

test.if(unix)("a sign-in's install waits for the update under way and uses what it brought", async () => {
  release("1.6.3")
  holdMs = 1500
  const first = update(cli)
  while (!downloads) await Bun.sleep(5)
  expect(await tui.installAgy({ bin, platform })).toBe("1.6.3")
  expect(await first).toBe("updated")
  expect(downloads).toBe(1)
})

test.if(unix)("a sign-in's install says how far the one it waits for is, and downloads the release itself where that one didn't bring it", async () => {
  release("1.6.3")
  ago(".install.lock", 0, JSON.stringify({ id: "another", done: 40, total: 100 }))
  const seen = []
  const done = tui.installAgy({ bin, platform, progress: (done, total) => seen.push([done, total]) })
  await Bun.sleep(100)
  expect(downloads).toBe(0)
  expect(seen).toEqual([[40, 100]])
  fs.rmSync(path.join(root, ".install.lock"))
  expect(await done).toBe("1.6.3")
  expect(downloads).toBe(1)
})

test.if(unix)("a sign-in given up while it waits leaves the other install its lock", async () => {
  ago(".install.lock", 0, JSON.stringify({ id: "another" }))
  const ctl = new AbortController()
  const done = tui.installAgy({ bin, platform, signal: ctl.signal })
  await Bun.sleep(100)
  ctl.abort()
  await expect(done).rejects.toThrow("cancelled")
  expect(downloads).toBe(0)
  expect(JSON.parse(fs.readFileSync(path.join(root, ".install.lock"), "utf8")).id).toBe("another")
})

test.if(unix)("an install writes to its lock how far its download is", async () => {
  release("1.6.3")
  holdMs = 1500
  const first = update(cli)
  while (!downloads) await Bun.sleep(5)
  await Bun.sleep(300)
  const lock = JSON.parse(fs.readFileSync(path.join(root, ".install.lock"), "utf8"))
  expect(lock).toEqual({ id: expect.any(String), done: 0, total: 0 })
  expect(await first).toBe("updated")
})
