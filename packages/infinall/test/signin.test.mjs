import { test } from 'node:test'
import assert from 'node:assert/strict'
import { InfinallAuthPlugin } from '../index.mjs'

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

test('email-code sign-in sends the code then accepts the pasted code once', async () => {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    const u = String(url)
    calls.push({ url: u, init })
    if (u.endsWith('/auth/identify')) {
      assert.deepEqual(JSON.parse(init.body), { email: 'user@example.com' })
      return json({ data: { sessionId: '11111111-2222-4333-8444-555555555555', maskedTarget: 'u***@example.com' } })
    }
    if (u.endsWith('/auth/verify')) {
      assert.deepEqual(JSON.parse(init.body), { sessionId: '11111111-2222-4333-8444-555555555555', code: '123456' })
      return json({ data: { accessToken: 'access-login' } })
    }
    if (u.endsWith('/workspaces')) return json({ data: [{ id: 'ws-1', is_default: true }] })
    if (u.endsWith('/users/me')) return json({ data: { id: 'u1', email: 'user@example.com', plan: 'free' } })
    return json({}, 404)
  }
  const hooks = await InfinallAuthPlugin({}, { apiOrigin: 'https://api.example.test', fetchImpl })
  const method = hooks.auth.methods.find((m) => /邮箱验证码/.test(m.label))
  assert.match(method.label, /邮箱验证码/)
  const start = await method.authorize({ email: 'user@example.com' })
  assert.equal(start.method, 'code')
  assert.match(start.instructions, /u\*\*\*@example\.com/)
  const done = await start.callback('123456')
  assert.equal(done.type, 'success')
  assert.equal(done.accountId, 'user@example.com')
  assert.equal(done.metadata.login, 'email-code')
  assert.equal(done.metadata.token, 'access-login')
  assert.equal(done.metadata.workspaceId, 'ws-1')
  assert.deepEqual(calls.map((c) => c.url.split('/').pop()), ['identify', 'verify', 'workspaces', 'me'])
})

test('handoff paste sign-in accepts the browser address after login', async () => {
  const calls = []
  const fetchImpl = async (url) => {
    const u = String(url)
    calls.push(u)
    if (u.endsWith('/workspaces')) return json({ data: [{ id: 'ws-1', is_default: true }] })
    if (u.endsWith('/users/me')) return json({ data: { id: 'u1', email: 'user@example.com' } })
    return json({}, 404)
  }
  const hooks = await InfinallAuthPlugin({}, { apiOrigin: 'https://api.example.test', appOrigin: 'https://app.example.test', fetchImpl, openInfinall: false })
  const method = hooks.auth.methods.find((m) => /粘贴地址/.test(m.label))
  assert.equal(method, hooks.auth.methods[0])
  const start = await method.authorize({ workspaceId: '' })
  assert.equal(start.method, 'code')
  assert.equal(start.opened, true)
  assert.match(start.instructions, /handoff=/)
  const done = await start.callback('https://app.infinall.ai/home?handoff=pasted-access-token')
  assert.equal(done.type, 'success')
  assert.equal(done.accountId, 'user@example.com')
  assert.equal(done.metadata.mode, 'token')
  assert.equal(done.metadata.login, 'handoff')
  assert.equal(done.metadata.token, 'pasted-access-token')
  assert.equal(done.metadata.workspaceId, 'ws-1')
  assert.deepEqual(calls.map((u) => u.split('/').pop()), ['workspaces', 'me'])
})

test('email-code sign-in prefers a verify-set session cookie over a temporary accessToken', async () => {
  const fetchImpl = async (url) => {
    const u = String(url)
    if (u.endsWith('/auth/identify')) return json({ data: { sessionId: '11111111-2222-4333-8444-555555555555' } })
    if (u.endsWith('/auth/verify')) {
      return json({ data: { accessToken: 'access-login' } }, 200, {
        'set-cookie': 'infinall_session=session-cookie; Path=/; HttpOnly; Secure',
      })
    }
    if (u.endsWith('/auth/refresh')) return json({ data: { accessToken: 'fresh-access' } })
    if (u.endsWith('/workspaces')) return json({ data: [{ id: 'ws-1', is_default: true }] })
    if (u.endsWith('/users/me')) return json({ data: { id: 'u1', email: 'user@example.com' } })
    return json({}, 404)
  }
  const hooks = await InfinallAuthPlugin({}, { apiOrigin: 'https://api.example.test', fetchImpl })
  const start = await hooks.auth.methods.find((m) => /邮箱验证码/.test(m.label)).authorize({ email: 'user@example.com' })
  const done = await start.callback('123456')
  assert.equal(done.type, 'success')
  assert.equal(done.metadata.mode, 'cookie')
  assert.match(done.metadata.cookie, /infinall_session=session-cookie/)
  assert.equal(done.metadata.token, undefined)
})
