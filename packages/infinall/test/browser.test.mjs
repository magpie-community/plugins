import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { infinallCookieHeader, browserSignIn } from '../lib/browser.mjs'
import { InfinallAuthPlugin } from '../index.mjs'

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

test('infinallCookieHeader keeps only Infinall session cookies', () => {
  const header = infinallCookieHeader([
    { name: 'infinall_session', value: 'session-1', domain: '.infinall.ai', path: '/' },
    { name: 'infinall_auth_flag', value: '1', domain: 'app.infinall.ai', path: '/' },
    { name: 'auth_status', value: 'ok', domain: 'infinall.ai', path: '/' },
    { name: 'other', value: 'x', domain: 'infinall.ai', path: '/' },
    { name: 'infinall_session', value: 'wrong-site', domain: 'example.com', path: '/' },
  ])
  assert.equal(header, 'infinall_session=session-1; infinall_auth_flag=1; auth_status=ok')
})

test('browser sign-in harvests the session cookie without manual copying', async () => {
  let opened = 0
  const fakeOpener = async () => {
    opened++
    let reads = 0
    return {
      exited: false,
      async cookies() {
        reads++
        return reads < 2
          ? []
          : [{ name: 'infinall_session', value: 'session-1', domain: '.infinall.ai', path: '/' }]
      },
      async close() {},
    }
  }
  const started = await browserSignIn({ opener: fakeOpener, poll: 1, settle: 1, timeout: 1000, profile: '/tmp/magpie-infinall-test-profile' })
  const signed = await started.promise
  assert.equal(opened, 1)
  assert.equal(signed.cookie, 'infinall_session=session-1')
})

test('browser sign-in plugin method validates the harvested cookie', async () => {
  const fakeOpener = async () => ({
    exited: false,
    async cookies() {
      return [{ name: 'infinall_session', value: 'session-1', domain: '.infinall.ai', path: '/' }]
    },
    async close() {},
  })
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    const u = String(url)
    calls.push({ url: u, init })
    if (u.endsWith('/auth/refresh')) {
      assert.match(String(init.headers.Cookie), /infinall_session=session-1/)
      return json({ data: { accessToken: 'fresh-access' } })
    }
    if (u.endsWith('/workspaces')) return json({ data: [{ id: 'ws-1', is_default: true }] })
    if (u.endsWith('/users/me')) return json({ data: { id: 'u1', email: 'user@example.com' } })
    return json({}, 404)
  }
  const hooks = await InfinallAuthPlugin({}, { apiOrigin: 'https://api.example.test', fetchImpl, browserSignInOpen: fakeOpener })
  const method = hooks.auth.methods.find((m) => /独立浏览器登录/.test(m.label))
  assert.match(method.label, /独立浏览器登录/)
  const start = await method.authorize({})
  assert.equal(start.method, 'auto')
  const done = await start.callback()
  assert.equal(done.type, 'success')
  assert.equal(done.metadata.mode, 'cookie')
  assert.equal(done.metadata.login, 'browser')
  assert.equal(done.metadata.cookie, 'infinall_session=session-1')
  assert.equal(done.metadata.workspaceId, 'ws-1')
  assert.deepEqual(calls.map((c) => c.url.split('/').pop()), ['refresh', 'workspaces', 'me'])
})

test('current Chrome method waits for a sign-in to appear in the browser profile', async () => {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    const u = String(url)
    calls.push({ url: u, init })
    if (u.endsWith('/auth/refresh')) return json({ data: { accessToken: 'fresh-access' } })
    if (u.endsWith('/workspaces')) return json({ data: [{ id: 'ws-1', is_default: true }] })
    if (u.endsWith('/users/me')) return json({ data: { id: 'u1', email: 'user@example.com' } })
    return json({}, 404)
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'magpie-infinall-current-chrome-'))
  const store = path.join(root, 'Cookies')
  try {
    const { DatabaseSync } = globalThis.process.getBuiltinModule('node:sqlite')
    const db = new DatabaseSync(store)
    db.exec('create table cookies(host_key text, name text, value text, encrypted_value blob)')
    db.close()
    const hooks = await InfinallAuthPlugin({}, {
      apiOrigin: 'https://api.example.test',
      fetchImpl,
      chromeCookieStores: [store],
      chromeSafeStoragePassword: 'unused',
      openInfinall: false,
      chromeSignInTimeoutMs: 2000,
    })
    const method = hooks.auth.methods.find((m) => /当前 Chrome/.test(m.label))
    const start = await method.authorize({})
    setTimeout(() => {
      const writable = new DatabaseSync(store)
      writable.prepare('insert into cookies values (?,?,?,?)').run('app.infinall.ai', 'infinall_session', 'session-1', Buffer.alloc(0))
      writable.close()
    }, 30)
    const done = await start.callback()
    assert.equal(done.type, 'success')
    assert.equal(done.metadata.login, 'chrome')
    assert.equal(done.metadata.cookie, 'infinall_session=session-1')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
