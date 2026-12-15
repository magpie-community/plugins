import './nonet.mjs'
import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { browserCandidates, connectCDP, openBrowser } from './browser-runtime.mjs'
import { browserCdpRefreshHarvest, cdpConfig, startCdpHarvest } from './browser.mjs'
import { MclawAuthPlugin } from './index.mjs'
import { fakeUpstream, json, PHONE_A, TICKET_A } from './fake.mjs'

const chromium = process.env.BROWSER_TEST === '1' ? browserCandidates()[0] : process.env.BROWSER_TEST
// Same phone as TICKET_A, different signature: the page rotates the saved ticket.
const fresh = ticket => {
  const raw = Buffer.from(ticket.replace(/^Basic\s+/i, ''), 'base64').toString('utf8')
  return 'Basic ' + Buffer.from(raw.replace(/\|sig$/, '|rotated'), 'utf8').toString('base64')
}
// The two synthetic accounts have identical display names.
const other = 'Basic ' + Buffer.from(`pc:13199999239:y|1|RCS|${Date.now() + 30 * 86400e3}|sig`).toString('base64')
const TICKET_A_FRESH = fresh(TICKET_A), OTHER_FRESH = fresh(other)

async function withBrowser(run) {
  const dir = mkdtempSync(join(tmpdir(), 'mclaw-cdp-'))
  const upstream = fakeUpstream()
  let site, runtime, ctl, endpoint
  try {
    const key = join(dir, 'key.pem'), cert = join(dir, 'cert.pem')
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=yun.139.com', '-keyout', key, '-out', cert], { stdio: 'ignore' })
    let issue
    const visits = []
    const rotated = new Map([[TICKET_A, TICKET_A_FRESH], [other, OTHER_FRESH]])
    site = Bun.serve({
      hostname: '127.0.0.1', port: 0, tls: { key: readFileSync(key), cert: readFileSync(cert) },
      routes: { '/': req => {
        const cookie = req.headers.get('cookie') ?? ''
        visits.push(cookie)
        const current = /(?:^|; )authorization=([^;]*)/.exec(cookie)?.[1]
        const next = issue ?? rotated.get(current)
        const headers = next ? { 'set-cookie': `authorization=${next}; Path=/; Secure; HttpOnly; SameSite=Lax` } : {}
        return new Response('Sign in', { headers })
      } },
    })
    const profile = join(dir, 'profile')
    const launch = async () => {
      await ctl?.close()
      await runtime?.close()
      runtime = await openBrowser({ browser: chromium, profile, headless: true, args: [
        ...(process.env.BROWSER_TEST_ARGS ?? '').split(' ').filter(Boolean),
        '--no-proxy-server', '--ignore-certificate-errors',
        `--host-resolver-rules=MAP yun.139.com 127.0.0.1:${site.port}, MAP * ~NOTFOUND`,
      ] })
      endpoint = 'http://127.0.0.1:' + readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split(/\r?\n/)[0]
      ctl = await connectCDP(endpoint)
      await ctl.send('Storage.setCookies', { cookies: [{ name: 'authorization', value: 'unrelated', domain: 'yun.139.com', path: '/', secure: true }] })
      return MclawAuthPlugin({}, { signinEnv: { MCLAW_BROWSER_CDP: endpoint, MCLAW_CHROME_PATH: '/absent' }, base: upstream.origin })
    }
    const contexts = async () => (await ctl.send('Target.getBrowserContexts')).browserContextIds.sort()
    const cookies = async browserContextId => (await ctl.send('Storage.getCookies', { browserContextId })).cookies
    const signIn = async (ticket, plugin) => {
      issue = ticket
      const method = plugin.auth.methods[0]
      expect(method.prompts).toBeUndefined()
      const flow = await method.authorize({ browser: '/absent' })
      expect(flow).toMatchObject({ opened: true, method: 'auto' })
      const result = await flow.callback()
      issue = undefined
      return result.type === 'success' ? { ...result, type: 'oauth' } : result
    }
    const plugin = await launch()
    await run({ signIn: ticket => signIn(ticket, plugin), plugin, contexts, cookies, visits, upstream, launch, endpoint: () => endpoint })
    expect(ctl.exited).toBe(false)
    expect(await cookies()).toMatchObject([{ name: 'authorization', value: 'unrelated' }])
  } finally {
    await ctl?.close()
    await runtime?.close()
    site?.stop(true)
    upstream.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

test('MCLAW_BROWSER_CDP accepts HTTP(S)/WS(S) endpoints without credentials only', () => {
  expect(cdpConfig('http://127.0.0.1:9222')).toEqual({ cdp: 'http://127.0.0.1:9222/' })
  expect(cdpConfig('wss://chromium.example/ws')).toEqual({ cdp: 'wss://chromium.example/ws' })
  expect(cdpConfig('ftp://chromium.example')).toMatchObject({ cdp: '', error: expect.stringContaining('MCLAW_BROWSER_CDP') })
  expect(cdpConfig('http://user:pass@chromium.example:9222')).toMatchObject({ cdp: '', error: expect.stringContaining('MCLAW_BROWSER_CDP') })
  expect(cdpConfig('')).toEqual({ cdp: '' })
})

test.skipIf(!chromium)('CDP sign-in keeps two accounts isolated and chat credentials out of metadata', async () => {
  await withBrowser(async ({ signIn, plugin, contexts, cookies, visits, upstream }) => {
    const a = await signIn(TICKET_A), b = await signIn(other)
    expect(visits.length).toBeGreaterThanOrEqual(2)
    expect(visits.every(cookie => !cookie.includes('authorization'))).toBe(true)
    expect(await contexts()).toHaveLength(2)
    for (const [auth, ticket] of [[a, TICKET_A], [b, other]]) {
      expect(auth).toMatchObject({ type: 'oauth', metadata: { email: PHONE_A } })
      expect(typeof auth.metadata.browserContextId).toBe('string')
      expect(await cookies(auth.metadata.browserContextId)).toMatchObject([{ value: ticket }])
      expect(JSON.stringify(auth.metadata)).not.toMatch(/na-test-key|Basic |127\.0\.0\.1|profile|\/absent/)
      const loader = await plugin.auth.loader(async () => auth)
      upstream.route('POST /v1/chat/completions', r => new Response(r.headers.get('authorization')))
      const response = await loader.fetch(`${loader.baseURL}/chat/completions`, { method: 'POST' })
      expect(await response.text()).toBe('Bearer na-test-key')
    }
    expect(a.metadata.browserContextId).not.toBe(b.metadata.browserContextId)
  })
}, 30_000)

test.skipIf(!chromium)('a restarted remote Chromium recovers each account from its own saved session into a new isolated context', async () => {
  await withBrowser(async ({ signIn, launch, contexts, cookies, upstream, visits }) => {
    const a = await signIn(TICKET_A), b = await signIn(other)
    const oldA = a.metadata.browserContextId, oldB = b.metadata.browserContextId
    const seen = visits.length
    const plugin = await launch()
    expect(await contexts()).toHaveLength(0)
    const [renewedA, concurrent] = await Promise.all([plugin.auth.refresh(a), plugin.auth.refresh({ ...a })])
    expect(concurrent).toEqual(renewedA)
    const renewedB = await plugin.auth.refresh(b)
    expect(renewedA.metadata.browserContextId).not.toBe(oldA)
    expect(renewedB.metadata.browserContextId).not.toBe(oldB)
    expect(renewedA.metadata.browserContextId).not.toBe(renewedB.metadata.browserContextId)
    expect(await contexts()).toHaveLength(2)
    expect(await cookies(renewedA.metadata.browserContextId)).toMatchObject([{ value: TICKET_A_FRESH }])
    expect(await cookies(renewedB.metadata.browserContextId)).toMatchObject([{ value: OTHER_FRESH }])
    // The page only rotates a ticket it actually received: both saved tickets reached it.
    expect(visits.slice(seen).some(cookie => cookie?.includes(TICKET_A))).toBe(true)
    expect(visits.slice(seen).some(cookie => cookie?.includes(other))).toBe(true)
    const verifications = upstream.seen.filter(r => r.path === '/api/llm/apikey/get').map(r => r.headers.get('authorization'))
    expect(verifications.slice(-2)).toEqual([TICKET_A_FRESH, OTHER_FRESH])
    expect(JSON.stringify(renewedA.metadata)).not.toMatch(/Basic |na-test-key|profile|\/absent/)
  })
}, 60_000)

test.skipIf(!chromium)('recovery rejects another account and leaves its context untouched', async () => {
  await withBrowser(async ({ signIn, plugin, contexts, cookies }) => {
    const a = await signIn(TICKET_A), b = await signIn(other)
    const before = await contexts()
    let caught
    try {
      await plugin.auth.refresh({ ...a, metadata: { ...a.metadata, browserContextId: b.metadata.browserContextId } })
    } catch (error) { caught = error }
    expect(caught?.signIn).toBe('expired')
    expect(await contexts()).toEqual(before)
    expect(await cookies(b.metadata.browserContextId)).toMatchObject([{ value: OTHER_FRESH }])
  })
}, 30_000)

test.skipIf(!chromium)('aborting a CDP sign-in removes its context', async () => {
  await withBrowser(async ({ contexts, endpoint }) => {
    const session = startCdpHarvest({ cdpURL: endpoint(), deadlineMs: 10_000 })
    for (let i = 0; i < 100 && (await contexts()).length === 0; i++) await new Promise(resolve => setTimeout(resolve, 20))
    expect(await contexts()).toHaveLength(1)
    await session.abort()
    let caught
    try { await session.promise } catch (error) { caught = error }
    expect(caught?.message).toBe('登录已取消')
    expect(await contexts()).toHaveLength(0)
  })
}, 30_000)

test.skipIf(!chromium)('a restoration that cannot harvest disposes the context it created', async () => {
  await withBrowser(async ({ contexts, endpoint }) => {
    let caught
    try { await browserCdpRefreshHarvest({ cdpURL: endpoint(), settleMs: 0 }) } catch (error) { caught = error }
    expect(caught?.message).toContain('没有移动云登录态')
    expect(await contexts()).toHaveLength(0)
  })
}, 30_000)

test.skipIf(!chromium)('a recovery the server rejects leaves no new context behind', async () => {
  await withBrowser(async ({ signIn, launch, contexts, upstream }) => {
    const a = await signIn(TICKET_A)
    const plugin = await launch()
    upstream.route('POST /api/llm/apikey/get', () => json({ success: false, code: '01000002', message: 'invalid' }, 401))
    let caught
    try { await plugin.auth.refresh(a) } catch (error) { caught = error }
    expect(caught?.signIn).toBe('expired')
    expect(await contexts()).toHaveLength(0)
  })
}, 60_000)
