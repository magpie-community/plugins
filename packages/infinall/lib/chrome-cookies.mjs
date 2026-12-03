import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFile } from 'node:child_process'

const SESSION_COOKIE = 'infinall_session'
const SESSION_NAMES = [SESSION_COOKIE, 'infinall_auth_flag', 'auth_status']
const HOSTS = ['app.infinall.ai', 'infinall.ai', 'www.infinall.ai']
const CHROME_SAFE_STORAGE = 'Chrome Safe Storage'

function requireSqlite() {
  const sqlite = globalThis.process?.getBuiltinModule?.('node:sqlite')
  if (!sqlite?.DatabaseSync) throw new Error('读取 Chrome Cookie 需要 Node 22 或更高版本（node:sqlite）')
  return sqlite
}

export function chromeRoots(env = process.env, home = os.homedir(), platform = process.platform) {
  if (env.INFINALL_CHROME_PROFILE_ROOT) return [env.INFINALL_CHROME_PROFILE_ROOT]
  if (platform === 'darwin') {
    return [
      path.join(home, 'Library', 'Application Support', 'Google', 'Chrome'),
      path.join(home, 'Library', 'Application Support', 'Chromium'),
      path.join(home, 'Library', 'Application Support', 'Microsoft Edge'),
      path.join(home, 'Library', 'Application Support', 'BraveSoftware', 'Brave-Browser'),
    ]
  }
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local')
    return [
      path.join(local, 'Google', 'Chrome', 'User Data'),
      path.join(local, 'Chromium', 'User Data'),
      path.join(local, 'Microsoft', 'Edge', 'User Data'),
    ]
  }
  const config = env.XDG_CONFIG_HOME || path.join(home, '.config')
  return [path.join(config, 'google-chrome'), path.join(config, 'chromium'), path.join(config, 'microsoft-edge')]
}

function profilesInRoot(root) {
  const names = ['Default', 'Profile 1', 'Profile 2', 'Profile 3', 'Profile 4', 'Profile 5', 'Guest Profile']
  let entries = []
  try { entries = fs.readdirSync(root, { withFileTypes: true }) } catch {}
  for (const entry of entries) {
    if (entry.isDirectory() && entry.name.startsWith('Profile ') && !names.includes(entry.name)) names.push(entry.name)
  }
  return names.map((name) => path.join(root, name))
}

export function chromeCookieStores({ roots = chromeRoots(), exists = fs.existsSync } = {}) {
  const stores = []
  for (const root of roots) {
    for (const profile of profilesInRoot(root)) {
      for (const rel of [path.join('Network', 'Cookies'), 'Cookies']) {
        const file = path.join(profile, rel)
        if (exists(file)) {
          stores.push(file)
          break
        }
      }
    }
  }
  return [...new Set(stores)]
}

export function copyCookieStore(file, tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'magpie-infinall-cookies-'))) {
  const copy = path.join(tmp, 'Cookies')
  fs.copyFileSync(file, copy)
  for (const suffix of ['-wal', '-shm']) {
    if (fs.existsSync(file + suffix)) fs.copyFileSync(file + suffix, copy + suffix)
  }
  return copy
}

export function runSecurity(args, { timeout = 120_000 } = {}) {
  return new Promise((resolve) => {
    execFile('security', args, { encoding: 'utf8', timeout, maxBuffer: 1 << 20 }, (error, stdout, stderr) => {
      resolve({
        status: error ? (typeof error.code === 'number' ? error.code : null) : 0,
        timedOut: Boolean(error?.killed),
        stdout: String(stdout ?? ''),
        stderr: String(stderr ?? '').trim(),
        error: error && typeof error.code !== 'number' && !error.killed ? String(error.message ?? error) : '',
      })
    })
  })
}

const NOT_FOUND = 44
const CANCELED = 128
const AUTH_FAILED = 51
const NO_UI = 36

export async function chromeSafeStoragePassword({ names = [CHROME_SAFE_STORAGE, 'Chromium Safe Storage', 'Microsoft Edge Safe Storage', 'Brave Safe Storage'], run = runSecurity } = {}) {
  for (const service of names) {
    const result = await run(['find-generic-password', '-s', service, '-w'])
    if (result.status === 0) {
      const password = String(result.stdout).replace(/\r?\n$/, '')
      if (password) return password
      continue
    }
    if (result.status === NOT_FOUND) continue
    if (result.timedOut) throw new Error(`macOS 询问「${service}」钥匙串权限时超时；请重试并点允许`)
    if (result.status === CANCELED || result.status === AUTH_FAILED) throw new Error(`macOS 钥匙串访问「${service}」被拒绝；请重试并点允许/始终允许`)
    if (result.status === NO_UI) throw new Error('登录钥匙串当前锁定，macOS 无法弹出授权；请先解锁钥匙串')
    const why = result.stderr || result.error || `security exited with ${result.status}`
    throw new Error(`读取「${service}」钥匙串失败：${why}`)
  }
  throw new Error('没有找到 Chrome Safe Storage 钥匙串项；请确认本机安装并打开过 Chrome')
}

export function decryptChromiumValue(blob, { password, host } = {}) {
  const buffer = Buffer.isBuffer(blob) ? blob : Buffer.from(blob ?? [])
  if (!buffer.length) return ''
  const prefix = buffer.subarray(0, 3).toString('latin1')
  if (prefix !== 'v10' && prefix !== 'v11') throw new Error(`unsupported Chromium cookie encryption (${prefix || 'empty'})`)
  if (!password) throw new Error('missing Chromium cookie password')
  const key = crypto.pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1')
  const decipher = crypto.createDecipheriv('aes-128-cbc', key, Buffer.alloc(16, 0x20))
  decipher.setAutoPadding(false)
  let plain = Buffer.concat([decipher.update(buffer.subarray(3)), decipher.final()])
  const pad = plain[plain.length - 1]
  if (pad > 0 && pad <= 16 && pad <= plain.length) plain = plain.subarray(0, plain.length - pad)
  if (host) {
    const hostHash = crypto.createHash('sha256').update(host).digest()
    if (plain.length > 32 && plain.subarray(0, 32).equals(hostHash)) plain = plain.subarray(32)
  } else if (plain.length > 32) {
    plain = plain.subarray(32)
  }
  return plain.toString('utf8')
}

function readCookieRows(store) {
  const { DatabaseSync } = requireSqlite()
  const db = new DatabaseSync(store, { readOnly: true })
  try {
    return db.prepare("select host_key, name, value, encrypted_value from cookies where name in (?, ?, ?) and (host_key like ? or host_key like ? or host_key like ?)")
      .all(SESSION_COOKIE, 'infinall_auth_flag', 'auth_status', '%infinall.ai', '%.infinall.ai', 'infinall.ai')
  } finally {
    db.close()
  }
}

function rankHost(host) {
  const normalized = String(host ?? '').replace(/^\./, '').toLowerCase()
  if (normalized === 'app.infinall.ai') return 4
  if (normalized === 'infinall.ai') return 3
  if (normalized.endsWith('.infinall.ai')) return 2
  return 1
}

function rowValue(row, password) {
  if (row.value) return String(row.value)
  if (!row.encrypted_value?.length) return ''
  const host = String(row.host_key ?? '').replace(/^\./, '')
  try {
    return decryptChromiumValue(row.encrypted_value, { password, host })
  } catch {
    try { return decryptChromiumValue(row.encrypted_value, { password }) } catch { return '' }
  }
}

function cookieHeaderFromRows(rows, password) {
  const best = new Map()
  for (const row of rows) {
    const name = String(row.name ?? '')
    if (!SESSION_NAMES.includes(name)) continue
    const value = rowValue(row, password)
    if (!value) continue
    const rank = rankHost(row.host_key)
    const old = best.get(name)
    if (!old || rank >= old.rank) best.set(name, { value, rank })
  }
  if (!best.get(SESSION_COOKIE)?.value) return ''
  return SESSION_NAMES.map((name) => best.get(name)?.value ? `${name}=${best.get(name).value}` : '').filter(Boolean).join('; ')
}

function permissionHint(error) {
  const message = String(error?.message ?? error)
  if (/Operation not permitted|EPERM|EACCES|permission denied/i.test(message)) {
    return 'macOS 阻止读取 Chrome Cookie 数据库。请在系统弹窗里允许终端/Codex 访问 Chrome 数据；如果没有弹窗，到 系统设置 → 隐私与安全性 → 完全磁盘访问权限/文件与文件夹 给运行 magpie 的终端或 Codex 授权后重试。'
  }
  return message
}

export async function readChromeInfinallCookie({ stores, password, run, platform = process.platform, tmpParent } = {}) {
  if (platform !== 'darwin') throw new Error(`当前只支持 macOS 直接读取本机 Chrome Cookie；${platform} 请用浏览器登录窗口或粘贴 Cookie`)
  const files = stores?.length ? stores : chromeCookieStores()
  if (!files.length) throw new Error('没有找到 Chrome Cookie 数据库；请确认你在本机 Chrome 登录过 Infinall')
  const failures = []
  for (const file of files) {
    const dir = fs.mkdtempSync(path.join(tmpParent ?? os.tmpdir(), 'magpie-infinall-cookies-'))
    try {
      const copy = copyCookieStore(file, dir)
      let rows = []
      try { rows = readCookieRows(copy) } catch (error) { failures.push(permissionHint(error)); continue }
      if (!rows.length) continue
      let secret = password
      if (!secret) {
        try { secret = await chromeSafeStoragePassword({ run }) } catch (error) { failures.push(String(error?.message ?? error)); continue }
      }
      const cookie = cookieHeaderFromRows(rows, secret)
      if (cookie) return { cookie, store: file }
    } catch (error) {
      failures.push(permissionHint(error))
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
  const detail = [...new Set(failures.filter(Boolean))][0]
  if (detail) throw new Error(detail)
  throw new Error('本机 Chrome 里没有找到 Infinall 登录态；请先在你日常使用的 Chrome profile 打开并登录 https://app.infinall.ai')
}

export const _internal = { SESSION_NAMES, HOSTS, profilesInRoot, readCookieRows, cookieHeaderFromRows }
