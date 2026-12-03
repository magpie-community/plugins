import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseCookieInput, cookieValue, parseAuthSuccess, parseHandoffInput, createInfinallSession } from '../lib/auth.mjs'

test('parseCookieInput accepts raw cookie header forms', () => {
  assert.equal(parseCookieInput('infinall_session=abc; other=x'), 'infinall_session=abc; other=x')
  assert.equal(parseCookieInput('Cookie: infinall_session=abc'), 'infinall_session=abc')
  assert.equal(parseCookieInput('not-a-cookie'), '')
})

test('cookieValue extracts one cookie', () => {
  assert.equal(cookieValue('a=1; infinall_session=s3cr3t; b=2', 'infinall_session'), 's3cr3t')
  assert.equal(cookieValue('a=1;infinall_session=s3cr3t;b=2', 'infinall_session'), 's3cr3t')
})

test('parseAuthSuccess accepts several accessToken shapes', () => {
  assert.equal(parseAuthSuccess('{"accessToken":"tok"}'), 'tok')
  assert.equal(parseAuthSuccess('prefix {"data":{"access_token":"tok2"}}'), 'tok2')
  assert.equal(parseAuthSuccess('{"refreshToken":"x"}'), null)
})

test('parseHandoffInput accepts full URLs, query strings, JSON, and raw tokens', () => {
  assert.equal(parseHandoffInput('https://app.infinall.ai/home?handoff=tok-123'), 'tok-123')
  assert.equal(parseHandoffInput('https://app.infinall.ai/home?x=1&handoff=tok%20abc#frag'), 'tok abc')
  assert.equal(parseHandoffInput('?handoff=tok-query'), 'tok-query')
  assert.equal(parseHandoffInput('handoff=tok-plain'), 'tok-plain')
  assert.equal(parseHandoffInput('{"accessToken":"tok-json"}'), 'tok-json')
  assert.equal(parseHandoffInput('Bearer tok-bearer'), 'tok-bearer')
  assert.equal(parseHandoffInput('tok-raw'), 'tok-raw')
})

test('session refreshes cookie to access token', async () => {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    if (String(url).endsWith('/auth/refresh')) {
      assert.equal(init.method, 'POST')
      assert.match(String(init.headers.Cookie), /infinall_session=s1/)
      return new Response(JSON.stringify({ accessToken: 'access-1' }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const session = createInfinallSession({
    auth: { type: 'api', key: 'cookie-x', metadata: { mode: 'cookie', cookie: 'infinall_session=s1' } },
    options: { fetchImpl },
  })
  assert.equal(await session.token(), 'access-1')
})

test('cookie-backed api auth does not mistake the account key for a bearer token', async () => {
  const calls = []
  const session = createInfinallSession({
    auth: { type: 'api', key: 'cookie-fp123', metadata: { mode: 'cookie', cookie: 'infinall_session=s2' } },
    options: {
      fetchImpl: async (url, init = {}) => {
        calls.push(String(url))
        if (String(url).endsWith('/auth/refresh')) return new Response(JSON.stringify({ accessToken: 'fresh-token' }), { status: 200, headers: { 'content-type': 'application/json' } })
        return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
      },
    },
  })
  assert.equal(session.state.accessToken, '')
  assert.equal(await session.token(), 'fresh-token')
})
