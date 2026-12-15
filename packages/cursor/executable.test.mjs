import "./nonet.mjs"
import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { _internal } from "./index.mjs"

const { cursorExecutable, isGrokAgentHost } = _internal

function tempTree() {
  const root = mkdtempSync(join(tmpdir(), "cursor-exe-"))
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

test("skips cursor-agent/agent symlinks redirected to Grok Build agent-host and falls back to newest cursor-agent version (#2555)", async () => {
  const { root, cleanup } = tempTree()
  try {
    const home = join(root, "home")
    const localBin = join(home, ".local", "bin")
    const grokBin = join(home, ".grok", "bin")
    const grokDl = join(home, ".grok", "downloads")
    const oldVer = join(home, ".local", "share", "cursor-agent", "versions", "2026.09.10-aaaa111")
    const newVer = join(home, ".local", "share", "cursor-agent", "versions", "2026.11.02-bbbb222")
    for (const d of [localBin, grokBin, grokDl, oldVer, newVer]) mkdirSync(d, { recursive: true })

    const hostBin = join(grokDl, "agent-host-2.0.1-darwin-arm64")
    writeFileSync(hostBin, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00]))
    symlinkSync(hostBin, join(grokBin, "agent-host"))
    symlinkSync(join(grokBin, "agent-host"), join(localBin, "cursor-agent"))
    symlinkSync(join(grokBin, "agent-host"), join(localBin, "agent"))

    writeFileSync(join(oldVer, "cursor-agent"), "#!/bin/sh\necho old\n")
    writeFileSync(join(newVer, "cursor-agent"), "#!/bin/sh\necho new\n")

    expect(await isGrokAgentHost(join(localBin, "cursor-agent"))).toBe(true)
    expect(await isGrokAgentHost(join(newVer, "cursor-agent"))).toBe(false)

    const found = await cursorExecutable({ env: { PATH: localBin }, home, os: "darwin" })
    expect(found).toBe(join(newVer, "cursor-agent"))
  } finally {
    cleanup()
  }
})

test("skips Windows .cmd wrapper naming agent-host.exe and falls back to versioned cursor-agent (#2555)", async () => {
  const { root, cleanup } = tempTree()
  try {
    const home = join(root, "home")
    const localApp = join(root, "localapp")
    const shimDir = join(localApp, "cursor-agent")
    const verDir = join(localApp, "cursor-agent", "versions", "2026.11.05-cccc333")
    for (const d of [home, shimDir, verDir]) mkdirSync(d, { recursive: true })

    const cmdShim = join(shimDir, "cursor-agent.cmd")
    writeFileSync(cmdShim, '@echo off\r\n"%USERPROFILE%\\.grok\\bin\\agent-host.exe" %*\r\n')
    const realExe = join(verDir, "cursor-agent.exe")
    writeFileSync(realExe, Buffer.from([0x4d, 0x5a, 0x00, 0x00]))

    expect(await isGrokAgentHost(cmdShim)).toBe(true)
    expect(await isGrokAgentHost(realExe)).toBe(false)

    const found = await cursorExecutable({
      env: { PATH: shimDir, LOCALAPPDATA: localApp },
      home,
      os: "windows",
    })
    expect(found).toBe(realExe)
  } finally {
    cleanup()
  }
})

test("does not falsely skip a native cursor-agent binary containing the ASCII text agent-host (#2555)", async () => {
  const { root, cleanup } = tempTree()
  try {
    const bin = join(root, "bin")
    mkdirSync(bin, { recursive: true })
    const nativeExe = join(bin, "cursor-agent")
    writeFileSync(nativeExe, Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00]), Buffer.from("agent-host")]))
    expect(await isGrokAgentHost(nativeExe)).toBe(false)
    expect(await cursorExecutable({ env: { PATH: bin }, home: root, os: "linux" })).toBe(nativeExe)
  } finally {
    cleanup()
  }
})

test("returns empty string when only Grok agent-host is installed and no cursor-agent versions exist (#2555)", async () => {
  const { root, cleanup } = tempTree()
  try {
    const home = join(root, "home")
    const localBin = join(home, ".local", "bin")
    const grokDl = join(home, ".grok", "downloads")
    mkdirSync(localBin, { recursive: true })
    mkdirSync(grokDl, { recursive: true })
    const hostBin = join(grokDl, "agent-host-2.0.1-linux-x64")
    writeFileSync(hostBin, "#!/bin/sh\n")
    symlinkSync(hostBin, join(localBin, "cursor-agent"))

    // Pass os: "windows" with empty LOCALAPPDATA so system /usr/local/bin isn't consulted on host Mac,
    // or test symlink directly on linux when host has no /usr/local/bin/cursor-agent.
    const found = await cursorExecutable({ env: { PATH: localBin }, home, os: "windows" })
    expect(found).toBe("")
  } finally {
    cleanup()
  }
})
