import { describe, expect, test } from 'bun:test'
import { WinFetch } from '../index.mjs'
import { makeReader, publicIPv4 } from '../reader.mjs'
import { curlArgs, parseSettings, proxyFor, responseFrom } from '../windows.mjs'

const url = 'https://example.com/docs'
const on = parseSettings('  ProxyEnable    REG_DWORD    0x1\r\n  ProxyServer    REG_SZ    127.0.0.1:8123\r\n  ProxyOverride    REG_SZ    *.example.org;localhost;<local>')
const off = { ...on, enabled: false }
const address = '93.184.216.34'
const resolve = async () => [{ address }]
const page = (html = '<p>OK</p>') => ({ status: 200, headers: new Headers({ 'content-type': 'text/html; charset=UTF-8' }), body: Buffer.from(html) })
const redirect = location => ({ status: 302, headers: new Headers({ location }) })
const readWith = deps => makeReader({}, { settings: async () => on, resolve, send: async () => page(), ...deps })

describe('Windows routing', () => {
  test('entry exposes one tool with JSON Schema', async () => {
    const { tool } = await WinFetch({})
    expect(Object.keys(tool)).toEqual(['read'])
    expect(tool.read.args.required).toEqual(['url'])
    expect(tool.read.args.additionalProperties).toBe(false)
  })
  test('same reader sees on, off with stale port, exit and new port', async () => {
    const states = [on, off, parseSettings(''), { ...on, server: 'http=localhost:7777;https=127.0.0.1:8124' }]
    const sent = []
    const read = makeReader({ proxyDnsHosts: ['example.com'] }, {
      settings: async () => states.shift(), resolve,
      send: async ({ proxy, ip }) => { sent.push([proxy, ip]); return page() },
    })
    for (let i = 0; i < 4; i++) await read({ url })
    expect(sent).toEqual([['http://127.0.0.1:8123', undefined], [null, address], [null, address], ['http://127.0.0.1:8124', undefined]])
  })
  test('honors host exceptions, not sibling suffixes', () => {
    expect(proxyFor(on, 'www.example.org')).toBeNull()
    expect(proxyFor(on, 'www.otherexample.org')).toBe('http://127.0.0.1:8123')
    expect(proxyFor({ ...on, bypass: 'https://example.com:443' }, 'example.com')).toBeNull()
  })
  test('never guesses a direct route for unsupported proxies or PAC', () => {
    for (const server of ['', 'proxy.example.com:8090', '127.0.0.1:0', 'socks5://localhost:7890', 'http=localhost:3456']) {
      expect(() => proxyFor({ ...on, server }, 'example.com')).toThrow()
    }
    expect(() => proxyFor({ ...off, pac: true }, 'example.com')).toThrow('PAC')
  })
  test('no direct retry when the proxy fails', async () => {
    const routes = []
    const read = readWith({ send: async r => { routes.push(r.proxy); throw new Error('offline') } })
    await expect(read({ url })).rejects.toThrow('offline')
    expect(routes).toEqual(['http://127.0.0.1:8123'])
  })
  test('trusted name uses proxy DNS, redirected host requires its own policy', async () => {
    const calls = []
    const read = makeReader({ proxyDnsHosts: ['example.com'] }, {
      settings: async () => on, resolve: async name => { calls.push(name); throw new Error('DNS') },
      send: async r => { calls.push(r.url.href); return redirect('https://www.example.com/') },
    })
    await expect(read({ url })).rejects.toThrow('Local IPv4 lookup failed')
    expect(calls).toEqual([url, 'www.example.com'])
  })
  test('argument cannot elevate trust or send private addresses', async () => {
    let sent = false
    const read = readWith({ resolve: async () => [{ address }, { address: '10.0.0.1' }], send: async () => { sent = true } })
    await expect(read({ url, proxyDnsHosts: ['example.com'] })).rejects.toThrow('public IPv4')
    expect(sent).toBe(false)
  })
  test('direct and default proxy modes pin addresses without following redirects', () => {
    for (const proxy of [null, 'http://127.0.0.1:8123']) {
      const args = curlArgs({ url: new URL(url), ip: address, proxy })
      expect(args[0]).toBe('--disable')
      expect(args).toContain(`example.com:443:${address}:443`)
      expect(args).not.toContain('--location')
      expect(args).toContain(proxy ? '--proxy' : '--noproxy')
    }
    expect(() => curlArgs({ url: new URL(url) })).toThrow('validated')
  })
})

describe('page restrictions and output', () => {
  test('non-public IPv4 ranges are refused', () => {
    for (const ip of ['0.0.0.0', '10.0.0.8', '127.0.0.1', '169.254.1.1', '100.64.0.1', '172.31.2.1', '192.168.1.1', '192.0.2.5', '198.18.1.2', '203.0.113.1', '224.0.0.1', '255.255.255.255', '::1']) expect(publicIPv4(ip)).toBe(false)
    expect(publicIPv4(address)).toBe(true)
  })
  test('checks initial URLs and redirect targets', async () => {
    for (const bad of ['http://example.com/', 'https://localhost/', 'https://a.local', 'https://127.0.0.1/', 'https://[::1]/', 'https://user@example.com/', 'https://example.com:9000/']) {
      const read = readWith({ send: async () => redirect(bad) })
      await expect(read({ url: bad })).rejects.toThrow('public HTTPS')
      await expect(read({ url })).rejects.toThrow('public HTTPS')
    }
  })
  test('redirects are bounded and loops are detected', async () => {
    const read = readWith({ send: async () => redirect('/docs#fragment') })
    await expect(read({ url })).rejects.toThrow('loop')
    let n = 0
    await expect(readWith({ send: async () => redirect('/' + ++n) })({ url })).rejects.toThrow('many redirects')
    expect(n).toBe(5)
  })
  test('HTML is text only, with pagination and entities', async () => {
    const read = readWith({ send: async () => page('<title>A &amp; B</title><style>hide</style><script>ignore</script><p>正文</p>') })
    const part = await read({ url, max_chars: 5 })
    expect(part.text).toBe('A & B')
    expect(part.next_offset).toBe(5)
    expect((await read({ url, offset: 5 })).text).toBe('\n正文')
    await expect(read({ url, max_chars: -1 })).rejects.toThrow('Invalid')
  })
  test('informational headers are not parsed as the final response', () => {
    const result = responseFrom(Buffer.from('HTTP/1.1 103 Early Hints\r\n\r\nHTTP/2 200\r\nContent-Type: text/plain\r\n\r\nhello'))
    expect(result.status).toBe(200)
    expect(result.body.toString()).toBe('hello')
  })
  test('rejects oversized or binary responses, propagates cancellation', async () => {
    expect(() => responseFrom(Buffer.concat([Buffer.from('HTTP/2 200\r\n\r\n'), Buffer.alloc(2097153)]))).toThrow('2 MiB')
    const read = readWith({ send: async () => ({ ...page(), headers: new Headers({ 'content-type': 'image/png' }) }) })
    await expect(read({ url })).rejects.toThrow('Expected HTML')
    await expect(read({ url }, { abort: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled')
  })
})
