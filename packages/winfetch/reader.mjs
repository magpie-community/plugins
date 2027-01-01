import { lookup } from 'node:dns/promises'
import { isIPv4 } from 'node:net'
import { readSettings, proxyFor, request } from './windows.mjs'

const asInt = ip => ip.split('.').reduce((v, octet) => (v << 8) | Number(octet), 0)
const reserved = [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
  '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24', '192.168.0.0/16',
  '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/3',
].map(cidr => {
  const [ip, bits] = cidr.split('/')
  return { shift: 32 - bits, prefix: asInt(ip) >>> (32 - bits) }
})

export function publicIPv4(ip) {
  if (!isIPv4(ip)) return false
  const value = asInt(ip)
  return !reserved.some(({ shift, prefix }) => (value >>> shift) === prefix)
}

function target(raw, base) {
  if (typeof raw !== 'string' || !raw || raw.length > 4096 || /[\x00-\x20\\]/.test(raw)) throw new Error('Invalid URL.')
  let u
  try { u = new URL(raw, base) } catch { throw new Error('Invalid URL.') }
  const h = u.hostname
  if (u.protocol !== 'https:' || u.port || !u.href.startsWith(u.origin + '/') || u.href.length > 4096 ||
      h.length > 253 || !h.includes('.') || isIPv4(h) ||
      !h.split('.').every(s => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s)) ||
      /\.(localhost|internal|local|lan|home|arpa|onion|invalid|test|example)$/.test(h)) {
    throw new Error('Only public HTTPS DNS names on port 443 without credentials are allowed.')
  }
  u.hash = ''
  return u
}

function decodeEntities(s) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
  return s.replace(/&(amp|lt|gt|quot|apos|nbsp|#\d{1,7}|#x[0-9a-fA-F]{1,6});/g, (entity, key) => {
    if (key in named) return named[key]
    const n = key.startsWith('#x') ? parseInt(key.slice(2), 16) : Number(key.slice(1))
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : entity
  })
}

function pageText({ headers, body }) {
  const type = headers.get('content-type') ?? ''
  const mime = type.split(';')[0].trim().toLowerCase()
  if (!['text/html', 'text/plain', 'text/markdown', 'application/json', 'application/xhtml+xml'].includes(mime)) {
    throw new Error('Expected HTML, plain text, Markdown or JSON.')
  }
  const charset = /charset\s*=\s*["']?([\w.-]+)/i.exec(type)?.[1] ?? 'utf-8'
  const source = new TextDecoder(charset).decode(body)
  if (!mime.includes('html')) return source.trim()
  // Use the HTML parser provided by Magpie's Bun host, never execute the page.
  const parts = []
  let hidden = 0
  const newline = () => { if (!hidden) parts.push('\n') }
  new HTMLRewriter()
    .on('script,style,noscript,template,svg', { element(el) {
      if (el.canHaveContent) { hidden++; el.onEndTag(() => hidden--) }
    } })
    .on('title,p,div,li,section,article,br,h1,h2,h3,h4,h5,h6,pre,tr,td', { element(el) {
      newline()
      if (el.canHaveContent) el.onEndTag(newline)
    } })
    .onDocument({ text(t) { if (!hidden) parts.push(t.text) } })
    .transform(source)
  return decodeEntities(parts.join('')).replace(/[ \t\r\f]+/g, ' ').replace(/ *\n[ \n]*/g, '\n').trim()
}

function bounded(promise, signal) {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const cancel = () => reject(signal.reason)
    signal.addEventListener('abort', cancel, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel))
  })
}

export function makeReader(options = {}, deps = {}) {
  const { settings = readSettings, resolve = lookup, send = request } = deps
  const trusted = new Set(Array.isArray(options?.proxyDnsHosts) ? options.proxyDnsHosts : [])
  return async function read({ url, max_chars = 12000, offset = 0 }, { abort } = {}) {
    if (!Number.isSafeInteger(max_chars) || max_chars < 1 || max_chars > 40000 ||
        !Number.isSafeInteger(offset) || offset < 0 || offset > 4194304) throw new Error('Invalid max_chars or offset.')
    const timeout = AbortSignal.timeout(25000)
    const signal = abort ? AbortSignal.any([abort, timeout]) : timeout
    let u = target(url)
    const visited = new Set()
    for (let hops = 0; hops <= 4; hops++) {
      signal.throwIfAborted()
      if (visited.has(u.href)) throw new Error('Redirect loop.')
      visited.add(u.href)
      const proxy = proxyFor(await settings(signal), u.hostname)
      // Only a local administrator/user choice, never a tool argument. The
      // proxy becomes responsible for DNS and address policy for these names.
      const proxyDNS = Boolean(proxy && trusted.has(u.hostname))
      let ip
      if (!proxyDNS) {
        let answers
        try { answers = await bounded(resolve(u.hostname, { family: 4, all: true }), signal) }
        catch {
          signal.throwIfAborted()
          throw new Error(`Local IPv4 lookup failed for ${u.hostname}. Check DNS or the plugin's proxyDnsHosts policy.`)
        }
        if (!answers.length || !answers.every(a => publicIPv4(a.address))) throw new Error('Expected only public IPv4 addresses.')
        ip = answers[0].address
      }
      signal.throwIfAborted()
      const response = await send({ url: u, proxy, ip }, signal)
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        u = target(response.headers.get('location'), u)
        continue
      }
      if (response.status < 200 || response.status >= 300) throw new Error(`HTTP ${response.status}`)
      const text = pageText(response)
      const end = offset + max_chars
      return {
        source: u.href, route: proxy ? 'system-proxy' : 'direct', dns: proxyDNS ? 'proxy' : 'local',
        text: text.slice(offset, end), next_offset: end < text.length ? end : null,
      }
    }
    throw new Error('Too many redirects.')
  }
}
