'use strict'

const fs = require('node:fs')

const mode = process.argv[2] === 'probe' ? 'probe' : 'token'
const sdkDir = (process.env.TURING_SDK_DIR || '').trim()
const outFile = (process.env.TURING_OUT_FILE || '').trim()
const timeoutMs = Number.parseInt(process.env.TURING_TIMEOUT_MS || '', 10) || 15000

let done = false
function finish(code, payload) {
  if (done) return
  done = true
  clearTimeout(watchdog)
  const line = `${JSON.stringify(payload)}\n`
  if (outFile) {
    try {
      const tmpFile = `${outFile}.tmp`
      fs.writeFileSync(tmpFile, line, { encoding: 'utf8', mode: 0o600 })
      fs.renameSync(tmpFile, outFile)
    } catch {}
    setTimeout(() => process.exit(code), 200)
    return
  }
  process.stdout.write(line, () => process.exit(code))
}

const watchdog = setTimeout(() => {
  finish(3, { ok: false, reason: 'timeout', message: `no answer within ${timeoutMs}ms` })
}, timeoutMs)
if (typeof watchdog.unref === 'function') watchdog.unref()

if (!sdkDir) {
  finish(1, { ok: false, reason: 'no-dir', message: 'TURING_SDK_DIR is not set' })
  return
}

let sdk
try {
  // Wine 和 WSL 也运行 Windows Node，只有原生 Windows 宿主会传入已校验的文件路径。
  sdk = process.platform === 'win32' && process.env.TURING_NATIVE_FILE
    ? require('./shim/windows.cjs')
    : require(sdkDir)
} catch (error) {
  finish(1, { ok: false, reason: 'load-failed', message: String((error && error.message) || error) })
  return
}

if (!sdk || typeof sdk !== 'object' || typeof sdk.fetchDeviceToken !== 'function') {
  finish(1, { ok: false, reason: 'bad-sdk', message: 'loaded module has no fetchDeviceToken()' })
  return
}

const supported = (() => {
  try {
    return typeof sdk.isSupported === 'function' ? sdk.isSupported() === true : true
  } catch {
    return false
  }
})()

if (mode === 'probe') {
  finish(0, {
    ok: true,
    supported,
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
  })
  return
}

if (!supported) {
  finish(1, { ok: false, reason: 'unsupported', message: `unsupported platform ${process.platform}` })
  return
}

const channelId = Number.parseInt(process.env.TURING_CHANNEL_ID || '109144', 10)
const productName = process.env.TURING_PRODUCT_NAME || 'WorkBuddy'
const productVersion = process.env.TURING_PRODUCT_VERSION || '5.13.2'
const keychainStorageEnabled = /^(?:1|true)$/i.test((process.env.TURING_KEYCHAIN_STORAGE || '').trim())

const startedAt = Date.now()
try {
  if (typeof sdk.configure === 'function') {
    sdk.configure(channelId, productName, productVersion, keychainStorageEnabled)
  }
} catch (error) {
  finish(2, { ok: false, reason: 'configure-failed', message: String((error && error.message) || error), ms: Date.now() - startedAt })
  return
}

Promise.resolve().then(() => sdk.fetchDeviceToken({
  usingCachedMessage: true,
  includesOutdatedMessage: true,
  includesDeviceInfo: true,
  timeoutMs: Math.max(1000, timeoutMs - 2000),
}))
  .then((value) => {
    const token = String(value == null ? '' : value).trim()
    if (!token) {
      finish(2, { ok: false, reason: 'empty', message: 'sdk returned empty token', ms: Date.now() - startedAt })
      return
    }
    finish(0, { ok: true, token, ms: Date.now() - startedAt })
  })
  .catch((error) => {
    finish(2, { ok: false, reason: 'fetch-failed', message: String((error && error.message) || error), ms: Date.now() - startedAt })
  })
