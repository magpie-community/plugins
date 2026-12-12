/**
 * 公网地址守卫。
 *
 * 附件地址是请求里来的字符串，插件会替请求去下载它。地址如果落在本机或内网
 * （127.0.0.1、169.254.169.254、10.x、路由器后台……），就等于让一个 HTTP
 * 请求去读本机的东西再传回豆包账号。所以这里做三件事：
 *
 *   1. 协议、凭据、主机名、地址段逐项过一遍，只放行公网 http(s) 地址；
 *   2. DNS 结果逐个判，只要有一个不是公网就整次拒绝（防 DNS rebinding，
 *      也防「一个公网一个私网」的双栈记录）；
 *   3. 把通过校验的地址钉给 socket 用——连接建在判过的那个 IP 上，
 *      不让第二次解析有机会换答案。
 *
 * 不引依赖。IP 解析交给 `new URL()`（WHATWG）：2130706433、0x7f.1、0177.0.0.1、
 * 127.1 都会被它归一成 127.0.0.1，自己写解析器只会漏掉这些写法。
 */
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { lookup as dnsLookup } from 'node:dns/promises'

/** 守卫拒绝时抛的错：code 与 status 一一对应 */
export class FetchGuardError extends Error {
  constructor(message, code, status, extra = {}) {
    super(message)
    this.name = 'FetchGuardError'
    this.code = code
    this.status = status
    Object.assign(this, extra)
  }
}

const STATUS_BY_CODE = {
  blocked_address: 400,
  invalid_url: 400,
  too_large: 400,
  too_many_redirects: 502,
  download_failed: 502,
  timeout: 504,
  aborted: 499,
}

/** IPv4 拒绝列表：[网络地址, 前缀长度]，按 32 位无符号比较 */
const BLOCKED_IPV4 = [
  ['0.0.0.0', 8],          // 「本网络」
  ['10.0.0.0', 8],         // 私网
  ['100.64.0.0', 10],      // CGNAT
  ['127.0.0.0', 8],        // 环回
  ['169.254.0.0', 16],     // 链路本地（含云元数据 169.254.169.254）
  ['172.16.0.0', 12],      // 私网
  ['192.0.0.0', 24],       // IETF 协议分配
  ['192.0.2.0', 24],       // TEST-NET-1
  ['192.31.196.0', 24],    // AS112
  ['192.52.193.0', 24],    // AMT
  ['192.88.99.0', 24],     // 6to4 relay anycast
  ['192.168.0.0', 16],     // 私网
  ['192.175.48.0', 24],    // AS112 直连委派
  ['198.18.0.0', 15],      // 基准测试
  ['198.51.100.0', 24],    // TEST-NET-2
  ['203.0.113.0', 24],     // TEST-NET-3
  ['224.0.0.0', 4],        // 组播
  ['240.0.0.0', 4],        // 保留（含 255.255.255.255）
  ['255.255.255.255', 32], // 受限广播
].map(([cidr, bits]) => {
  const [a, b, c, d] = cidr.split('.').map(Number)
  return { base: (((a << 24) | (b << 16) | (c << 8) | d) >>> 0), mask: (0xffffffff << (32 - bits)) >>> 0 }
})

/**
 * IPv6 里额外拒绝的段（都落在 2000::/3 内，所以先过 2000::/3 这道门）。
 * 2002::/16（6to4）不在这张表里：它按内嵌的 IPv4 判，见 isPublicAddress。
 */
const BLOCKED_IPV6 = [
  ['2001::', 32],        // Teredo
  ['2001:20::', 28],     // ORCHIDv2
  ['2001:db8::', 32],    // 文档示例
  ['2620:4f:8000::', 48], // AS112
  ['3fff::', 20],        // 文档示例
].map(([cidr, bits]) => {
  const [hi, lo] = parseIpv6Literal(cidr)
  return { hi, lo, bits }
})

/** IPv4 点分十进制 → 32 位无符号；不是合法 IPv4 返回 undefined */
function ipv4ToInt(text) {
  const parts = String(text).split('.')
  if (parts.length !== 4) return undefined
  let value = 0
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return undefined
    const n = Number(part)
    if (n > 255) return undefined
    value = value * 256 + n
  }
  return value >>> 0
}

function isPublicIpv4Int(value) {
  return !BLOCKED_IPV4.some((net) => ((value & net.mask) >>> 0) === net.base)
}

/**
 * IPv6 字面量 → [高 64 位, 低 64 位]（BigInt）；不是合法 IPv6 返回 undefined。
 *
 * 先剥方括号和 zone id（`[fe80::1%eth0]`），再按 `::` 展开。
 */
function parseIpv6Literal(text) {
  let raw = String(text).trim()
  if (raw.startsWith('[') && raw.endsWith(']')) raw = raw.slice(1, -1)
  const percent = raw.indexOf('%')
  if (percent >= 0) raw = raw.slice(0, percent)
  if (!raw.includes(':')) return undefined

  // 尾巴上可能挂着点分 IPv4：::ffff:127.0.0.1 / 2002:7f00:1::1.2.3.4
  const lastColon = raw.lastIndexOf(':')
  if (raw.slice(lastColon + 1).includes('.')) {
    const v4 = ipv4ToInt(raw.slice(lastColon + 1))
    if (v4 === undefined) return undefined
    raw = `${raw.slice(0, lastColon + 1)}${(v4 >>> 16).toString(16)}:${(v4 & 0xffff).toString(16)}`
  }

  const halves = raw.split('::')
  if (halves.length > 2) return undefined
  const head = halves[0] ? halves[0].split(':') : []
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  let groups
  if (halves.length === 2) {
    if (head.length + rest.length > 7) return undefined
    groups = [...head, ...new Array(8 - head.length - rest.length).fill('0'), ...rest]
  } else {
    groups = head
    if (groups.length !== 8) return undefined
  }
  let value = 0n
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(group)) return undefined
    value = (value << 16n) | BigInt(parseInt(group, 16))
  }
  return [value >> 64n, value & 0xffffffffffffffffn]
}

function inIpv6Net([hi, lo], net) {
  if (net.bits <= 64) {
    const shift = BigInt(64 - net.bits)
    return (hi >> shift) === (net.hi >> shift)
  }
  const shift = BigInt(128 - net.bits)
  return hi === net.hi && (lo >> shift) === (net.lo >> shift)
}

/**
 * 这个地址是不是公网可路由地址。
 *
 * IPv6 只接受 2000::/3（全球单播），其余（::1、::、fc00::/7、fe80::/10、
 * ff00::/8、IPv4-mapped、NAT64……）一律拒绝；落在 2000::/3 里的再查上面
 * 那张拒绝表。6to4（2002::/16）按第 16-47 位内嵌的 IPv4 判断。
 *
 * @param {string} address 地址字面量
 * @param {number|string} [family] 4 或 6；不给就按字面量猜
 */
export function isPublicAddress(address, family) {
  const text = String(address ?? '').trim()
  if (!text) return false

  if (family === 4 || family === 'IPv4') {
    const value = ipv4ToInt(text)
    return value !== undefined && isPublicIpv4Int(value)
  }

  const parsed = parseIpv6Literal(text)
  if (!parsed) {
    if (family === 6 || family === 'IPv6') return false
    const value = ipv4ToInt(text)
    return value !== undefined && isPublicIpv4Int(value)
  }

  // 6to4：第 16-47 位是内嵌的 IPv4，按 IPv4 规则判
  if ((parsed[0] >> 48n) === 0x2002n) {
    return isPublicIpv4Int(Number((parsed[0] >> 16n) & 0xffffffffn) >>> 0)
  }

  if ((parsed[0] >> 61n) !== 0x1n) return false // 不在 2000::/3
  return !BLOCKED_IPV6.some((net) => inIpv6Net(parsed, net))
}

/**
 * 给 `http.request` 用的 lookup：解析出的地址逐个过守卫。
 *
 * 任一结果不是公网就整次拒绝（不回调任何地址）；全通过时按 `options.all`
 * 的约定返回——`all: true` 回 `[{ address, family }]`，否则回单个
 * `(address, family)`。Node 20 的 Happy Eyeballs（autoSelectFamily 默认开）
 * 会用 `all: true` 调它，两种都要对。
 *
 * @param {(hostname: string, options: object) => Promise<Array<{address: string, family: number}>>} [resolve]
 */
export function makeGuardedLookup(resolve = (hostname, options) => dnsLookup(hostname, options)) {
  return function guardedLookup(hostname, options, callback) {
    const done = typeof options === 'function' ? options : callback
    const opts = typeof options === 'function' ? {} : (options ?? {})
    Promise.resolve()
      .then(() => resolve(hostname, { all: true, verbatim: true }))
      .then((results) => {
        const list = (Array.isArray(results) ? results : [results])
          .filter((entry) => entry && typeof entry.address === 'string')
        if (!list.length) {
          const error = new Error(`ENOTFOUND ${hostname}`)
          error.code = 'ENOTFOUND'
          done(error)
          return
        }
        const blocked = list.find((entry) => !isPublicAddress(entry.address, entry.family))
        if (blocked) {
          done(new FetchGuardError(`地址 ${blocked.address} 不是公网地址，拒绝连接。`, 'blocked_address', STATUS_BY_CODE.blocked_address))
          return
        }
        const normalized = list.map(({ address, family }) => ({ address, family: Number(family) || (parseIpv6Literal(address) ? 6 : 4) }))
        if (opts.all) done(null, normalized)
        else done(null, normalized[0].address, normalized[0].family)
      })
      .catch((error) => done(error))
  }
}

/** 主机名层面的拒绝：localhost 与常见的内网后缀 */
function isBlockedHostname(hostname) {
  const name = String(hostname || '').toLowerCase().replace(/\.+$/, '')
  return name === 'localhost'
    || name.endsWith('.localhost')
    || name.endsWith('.local')
    || name.endsWith('.internal')
    || name.endsWith('.home.arpa')
}

/**
 * 主机名与地址的校验。
 *
 * IPv6 字面量在 `new URL()` 里带方括号（`[::1]`），剥掉再判；其余情况
 * `new URL()` 已经把各种十进制/八进制/缩写写法归一成点分十进制了，直接判。
 */
function assertPublicUrl(url) {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new FetchGuardError(`只接受 http(s) 地址，收到的是 ${url.protocol}`, 'invalid_url', STATUS_BY_CODE.invalid_url)
  }
  if (url.username || url.password) {
    throw new FetchGuardError('地址里不能带用户名密码。', 'invalid_url', STATUS_BY_CODE.invalid_url)
  }
  const host = url.hostname
  if (!host) {
    throw new FetchGuardError('地址缺少主机名。', 'invalid_url', STATUS_BY_CODE.invalid_url)
  }
  if (isBlockedHostname(host)) {
    throw new FetchGuardError(`主机名 ${host} 不是公网主机名，拒绝连接。`, 'blocked_address', STATUS_BY_CODE.blocked_address)
  }
  const literal = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
  if (literal.includes(':') || /^[\d.]+$/.test(literal)) {
    if (!isPublicAddress(literal)) {
      throw new FetchGuardError(`地址 ${literal} 不是公网地址，拒绝连接。`, 'blocked_address', STATUS_BY_CODE.blocked_address)
    }
  }
}

/** 发一次请求。3xx 交给调用方处理，响应体按 maxBytes 流式计。 */
function requestOnce(url, { maxBytes, signal, timeoutMs, resolve, connectLookup, ca }) {
  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false
    let timer
    let request
    const fail = (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      try { request?.destroy() } catch { /* 还没建好 */ }
      rejectPromise(error)
    }
    const onAbort = () => fail(new FetchGuardError('下载已取消。', 'aborted', STATUS_BY_CODE.aborted))

    if (signal?.aborted) {
      onAbort()
      return
    }

    const transport = url.protocol === 'https:' ? httpsRequest : httpRequest
    const options = {
      method: 'GET',
      // 生产路径：地址在这一步之前判过并钉住，不会第二次解析。
      // connectLookup 只给测试用（把假主机名指到本机测试服务器）。
      lookup: connectLookup ?? makeGuardedLookup(resolve),
      headers: { Accept: '*/*' },
      // 只给测试的本地自签服务器用；生产不传
      ...(ca ? { ca } : {}),
    }

    try {
      request = transport(url, options, (response) => {
        const status = response.statusCode ?? 0
        const location = response.headers.location
        if (status >= 300 && status < 400 && location) {
          response.resume()
          fail({ redirect: true, location })
          return
        }
        if (status < 200 || status >= 300) {
          response.resume()
          fail(new FetchGuardError(`下载失败（HTTP ${status}）。`, 'download_failed', STATUS_BY_CODE.download_failed, { httpStatus: status }))
          return
        }
        const contentLength = Number(response.headers['content-length'])
        if (Number.isFinite(contentLength) && contentLength > maxBytes) {
          response.destroy()
          fail(new FetchGuardError(`内容超过大小上限（${maxBytes} 字节）。`, 'too_large', STATUS_BY_CODE.too_large))
          return
        }

        const chunks = []
        let received = 0
        response.on('data', (chunk) => {
          if (settled) return
          received += chunk.length
          if (received > maxBytes) {
            // 先把连接掐掉再抛：超限的字节不该继续流进来，也不该先读完整个响应
            response.destroy()
            fail(new FetchGuardError(`内容超过大小上限（${maxBytes} 字节）。`, 'too_large', STATUS_BY_CODE.too_large))
            return
          }
          chunks.push(chunk)
        })
        response.on('end', () => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          signal?.removeEventListener('abort', onAbort)
          resolvePromise({
            data: Buffer.concat(chunks, received),
            contentType: response.headers['content-type'] || '',
          })
        })
        response.on('error', (error) => fail(error))
      })
    } catch (error) {
      fail(error)
      return
    }

    request.on('error', fail)
    timer = setTimeout(() => {
      fail(new FetchGuardError(`下载超时（${timeoutMs} 毫秒）。`, 'timeout', STATUS_BY_CODE.timeout))
    }, timeoutMs)
    signal?.addEventListener('abort', onAbort, { once: true })
    request.end()
  })
}

/**
 * 下载一个公网 http(s) 地址的字节。
 *
 * 每一跳（重定向之后也一样）都重新走一遍全部校验，地址钉在守卫判过的结果上。
 *
 * @param {string|URL} url
 * @param {object} [options]
 * @param {number} [options.maxBytes] 响应体上限，超过立刻断开
 * @param {AbortSignal} [options.signal]
 * @param {number} [options.timeoutMs=60000] 单跳超时
 * @param {number} [options.maxRedirects=3]
 * @param {Function} [options.resolve] 替换 DNS 解析（测试用）
 * @param {Function} [options.connectLookup] 替换连接用的 lookup（测试用：把假主机名指到本机）
 * @param {string|Buffer} [options.ca] 附加的 CA 证书（测试用：本地自签服务器；生产不传）
 * @returns {Promise<{ data: Buffer, contentType: string, finalUrl: string }>}
 */
export async function fetchPublicBytes(url, { maxBytes = 0, signal, timeoutMs = 60_000, maxRedirects = 3, resolve, connectLookup, ca } = {}) {
  const limit = maxBytes > 0 ? maxBytes : Infinity
  let current
  try {
    current = url instanceof URL ? url : new URL(String(url))
  } catch {
    throw new FetchGuardError('地址不是合法的 URL。', 'invalid_url', STATUS_BY_CODE.invalid_url)
  }

  for (let hop = 0; ; hop++) {
    assertPublicUrl(current)
    let result
    try {
      result = await requestOnce(current, { maxBytes: limit, signal, timeoutMs, resolve, connectLookup, ca })
    } catch (error) {
      if (error?.redirect) {
        if (hop >= maxRedirects) {
          throw new FetchGuardError(`重定向超过 ${maxRedirects} 跳，拒绝继续。`, 'too_many_redirects', STATUS_BY_CODE.too_many_redirects)
        }
        let next
        try {
          next = new URL(error.location, current)
        } catch {
          throw new FetchGuardError('重定向地址不是合法的 URL。', 'invalid_url', STATUS_BY_CODE.invalid_url)
        }
        if (current.protocol === 'https:' && next.protocol === 'http:') {
          throw new FetchGuardError('拒绝从 https 降级到 http。', 'invalid_url', STATUS_BY_CODE.invalid_url)
        }
        current = next
        continue
      }
      if (error instanceof FetchGuardError) throw error
      if (error?.code === 'blocked_address') {
        // 守卫抛在 lookup 回调里时，会被 http 客户端包一层，code 仍保留
        throw new FetchGuardError(error.message, 'blocked_address', STATUS_BY_CODE.blocked_address)
      }
      throw new FetchGuardError(`下载失败：${error?.message || error}`, 'download_failed', STATUS_BY_CODE.download_failed)
    }
    return { data: result.data, contentType: result.contentType, finalUrl: current.href }
  }
}