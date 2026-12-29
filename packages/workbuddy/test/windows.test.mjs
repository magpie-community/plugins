import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const repo = fileURLToPath(new URL("../", import.meta.url))
const windows = process.platform === "win32" ? test : test.skip
const realpath = realpathSync.native || realpathSync

function tempDir(t) {
  const raw = mkdtempSync(join(tmpdir(), "wb-win-"))
  const root = realpath(raw)
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

function write(path, contents) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, contents)
}

function fixture(t) {
  const root = tempDir(t)
  const app = join(root, "测试 WorkBuddy")
  const sdk = join(app, "resources", "app.asar.unpacked", "native", "turing-sdk")
  const release = join(sdk, "build", "Release")
  const shim = join(root, "自定义 shim")
  const link = join(shim, "build", "Release")
  const system = join(process.env.SystemRoot, "System32")
  const ps = join(system, "WindowsPowerShell", "v1.0")
  // 仅允许临时目录里的 Magpie 替身，避免测试触及真实用户配置。
  const env = {
    SystemRoot: process.env.SystemRoot,
    WINDIR: process.env.WINDIR || process.env.SystemRoot,
    SystemDrive: process.env.SystemDrive || "C:",
    ...(process.env.ComSpec ? { ComSpec: process.env.ComSpec } : {}),
    ...(process.env.ProgramData ? { ProgramData: process.env.ProgramData } : {}),
    TEMP: root,
    TMP: root,
    USERPROFILE: root,
    APPDATA: join(root, "appdata"),
    LOCALAPPDATA: join(root, "local"),
    ProgramFiles: join(root, "programs"),
    POWERSHELL_TELEMETRY_OPTOUT: "1",
    POWERSHELL_UPDATECHECK: "Off",
    PATH: [root, ps, system].join(";"),
    PATHEXT: ".COM;.EXE;.BAT;.CMD",
    WORKBUDDY_APP_PATH: app,
    WORKBUDDY_TURING_SHIM_DIR: shim,
    NODE_ENV: "test",
  }
  mkdirSync(join(root, "appdata"), { recursive: true })
  mkdirSync(join(root, "local"), { recursive: true })
  write(join(root, "node.cmd"), '@"' + process.execPath + '" %*\r\n')
  write(join(release, "turing_sdk.node"), "offline placeholder")
  write(join(release, "turing-sdk-variant.json"), '{"variant":"domestic"}')
  write(join(sdk, "package.json"), '{"main":"index.cjs"}')
  write(join(sdk, "index.cjs"), 'module.exports = { isSupported: () => true, fetchDeviceToken() { throw Error("probe only") } }')

  function run(bin, args, expected) {
    const child = spawnSync(bin, args, { cwd: repo, env, encoding: "utf8", timeout: 90000, windowsHide: true })
    if (child.error) throw child.error
    assert.equal(child.status, expected, child.stdout + child.stderr)
    return child.stdout
  }
  function script(file, expected, ...args) {
    return run(join(ps, "powershell.exe"), ["-NoLogo", "-NonInteractive", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file, ...args], expected)
  }
  const setup = (expected = 0) => script("scripts/setup-shim.ps1", expected, "-SkipCompile")
  const uninstall = (expected = 0) => script("scripts/uninstall-shim.ps1", expected)
  const probe = (expected = 0) => {
    env.TURING_NATIVE_FILE ||= realpath(join(release, "turing_sdk.node"))
    return JSON.parse(run(process.execPath, ["turing-worker.cjs", "probe"], expected))
  }
  const resolveSdk = () => run(process.execPath, ["--input-type=module", "-e",
    'import { _test } from "./turing-token.mjs"; console.log(_test.resolveSdkDir())'], 0).trim()
  return { root, app, sdk, release, shim, link, env, run, script, setup, uninstall, probe, resolveSdk }
}

windows("custom shim, reinstall, probe and uninstall preserve unrelated files and the SDK", t => {
  const { shim, link, release, sdk, env, setup, uninstall, probe, resolveSdk } = fixture(t)
  setup()
  setup()
  assert.equal(realpath(link), realpath(release))
  assert.equal(resolveSdk(), shim)
  env.TURING_SDK_DIR = shim
  assert.equal(probe().supported, true)
  write(join(sdk, "turing-sdk-variant.json"), '{"variant":"international"}')
  assert.equal(probe(1).reason, "load-failed")
  setup(1)
  write(join(shim, "keep.txt"), "keep")
  uninstall()
  assert.equal(readFileSync(join(shim, "keep.txt"), "utf8"), "keep")
  assert.equal(existsSync(link), false)
  assert.equal(existsSync(join(shim, "index.cjs")), false)
  assert.equal(existsSync(join(release, "turing_sdk.node")), true)
})

windows("setup and uninstall refuse unowned directories, linked roots and ordinary Release folders", t => {
  const { root, shim, link, env, setup, uninstall } = fixture(t)
  const file = join(shim, "index.cjs")
  write(file, "user file")
  setup(1)
  uninstall(1)
  assert.equal(readFileSync(file, "utf8"), "user file")
  unlinkSync(file)
  setup()
  unlinkSync(link)
  write(join(link, "keep.txt"), "keep")
  setup(1)
  uninstall(1)
  assert.equal(readFileSync(join(link, "keep.txt"), "utf8"), "keep")
  const other = join(root, "other")
  mkdirSync(other)
  const alias = join(root, "alias")
  symlinkSync(other, alias, "junction")
  env.WORKBUDDY_TURING_SHIM_DIR = alias
  setup(1)
  uninstall(1)
  assert.equal(existsSync(join(other, "index.cjs")), false)
})

windows("SDK selection honors explicit paths and never reselects a different installation inside the shim", t => {
  const { root, shim, env, setup, uninstall, probe, resolveSdk } = fixture(t)
  setup()
  const other = join(root, "other")
  write(join(other, "turing_sdk.node"), "placeholder")
  write(join(other, "turing-sdk-variant.json"), '{"variant":"international"}')
  write(join(other, "index.cjs"), 'module.exports = { isSupported: () => false, fetchDeviceToken() {} }')
  env.WORKBUDDY_SDK_PATH = other
  assert.equal(resolveSdk(), other)
  env.TURING_SDK_DIR = other
  env.TURING_NATIVE_FILE = realpath(join(other, "turing_sdk.node"))
  assert.match(probe(1).message, /non-domestic/)
  delete env.TURING_NATIVE_FILE
  env.WORKBUDDY_TURING_SDK_DIR = shim
  assert.equal(resolveSdk(), shim)
  env.TURING_SDK_DIR = shim
  assert.equal(probe().supported, true)
  env.TURING_NATIVE_FILE = join(other, "turing_sdk.node")
  assert.match(probe(1).message, /changed after validation/)
  env.WORKBUDDY_TURING_SDK_DIR = join(root, "absent")
  assert.equal(resolveSdk(), "")
  uninstall()
  uninstall()
})

windows("versioned Windows installs work directly and through the installed junction", t => {
  const { env, run, resolveSdk, setup, uninstall, link } = fixture(t)
  delete env.WORKBUDDY_APP_PATH
  const sdk = join(env.LOCALAPPDATA, "Programs", "WorkBuddy", "versions", "5.13.2",
    "resources", "app.asar.unpacked", "native", "turing-sdk")
  write(join(sdk, "build", "Release", "turing_sdk.node"), "placeholder")
  write(join(sdk, "index.cjs"), 'module.exports = { fetchDeviceToken: async () => "v3:" + "x".repeat(1030) }')
  const shim = env.WORKBUDDY_TURING_SHIM_DIR
  delete env.WORKBUDDY_TURING_SHIM_DIR
  assert.equal(resolveSdk(), sdk)
  const check = () => {
    const report = JSON.parse(run(process.execPath, ["scripts/live-turing.mjs"], 0))
    assert.equal(report.mode, "native")
    assert.equal(report.tokenLen, 1033)
    assert.equal(report.ok, true)
    assert.equal("tokenPrefix" in report || "sdkDir" in report, false)
  }
  check()
  env.WORKBUDDY_TURING_SHIM_DIR = shim
  setup()
  assert.equal(realpath(link), realpath(join(sdk, "build", "Release")))
  assert.equal(resolveSdk(), shim)
  check()
  uninstall()
})

