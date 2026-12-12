import { randomBytes } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

// Private file IPC advertised by an Android host. No HTTP listener, callback URL,
// browser debugging port or credentials are exposed to the LAN.
export function androidLoginDirectory(env = process.env) {
  const root = env.MAGPIE_ANDROID_DOUBAO_LOGIN_V1
  return typeof root === 'string' && isAbsolute(root) ? root : undefined
}

export async function androidLogin({ directory = androidLoginDirectory(), signal, timeout = 300_000, interval = 250 } = {}) {
  if (!directory) throw new Error('请先更新支持豆包登录窗口的 Magpie Android。')
  signal?.throwIfAborted()
  await mkdir(directory, { recursive: true, mode: 0o700 })
  if ((await lstat(directory)).isSymbolicLink()) throw new Error('登录目录无效。')
  const folder = await mkdtemp(join(directory, 'login-'))
  const state = randomBytes(32).toString('hex')
  const createdAt = Date.now()
  try {
    await writeFile(join(folder, 'request.tmp'), JSON.stringify({ version: 1, state, createdAt, expiresAt: createdAt + timeout }), { mode: 0o600, flag: 'wx' })
    await rename(join(folder, 'request.tmp'), join(folder, 'request.json'))
    while (Date.now() < createdAt + timeout) {
      signal?.throwIfAborted()
      const file = join(folder, 'response.json')
      let response
      try {
        const stat = await lstat(file)
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536) throw new Error('登录响应无效。')
        response = JSON.parse(await readFile(file, 'utf8'))
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
      if (response) {
        if (response.version !== 1 || response.state !== state) throw new Error('登录会话已变化，请重试。')
        if (response.status === 'cancelled') throw Object.assign(new Error('已取消豆包登录。'), { code: 'android_cancelled' })
        if (response.status !== 'success' || typeof response.cookie !== 'string' || /[\r\n]/.test(response.cookie) || !/(?:^|;\s*)sessionid(?:_ss)?=[^;\s]+/.test(response.cookie)) throw new Error('未找到已登录的豆包账号，请重新登录。')
        return response.cookie
      }
      await delay(Math.min(interval, Math.max(1, createdAt + timeout - Date.now())), undefined, { signal })
    }
    throw Object.assign(new Error('豆包登录已超时，请重试。'), { code: 'android_timeout' })
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}
