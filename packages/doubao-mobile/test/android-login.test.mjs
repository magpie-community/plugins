import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, writeFile, rename, rm, lstat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { androidLogin, androidLoginDirectory } from '../lib/android-login.mjs'
import pluginFactory from '../index.mjs'

async function fixture(run) {
  const dir = await mkdtemp(join(tmpdir(), 'doubao-android-'))
  try { await run(dir) } finally { await rm(dir, { recursive: true, force: true }) }
}
async function pending(dir) {
  for (let n = 0; n < 300; n++) {
    for (const name of await readdir(dir)) {
      const folder = join(dir, name)
      try { return { folder, request: JSON.parse(await readFile(join(folder, 'request.json'), 'utf8')) } } catch {}
    }
    await delay(5)
  }
  throw new Error('Native request did not appear')
}
async function reply(folder, data) {
  await writeFile(join(folder, 'reply.tmp'), JSON.stringify(data), { mode: 0o600 })
  await rename(join(folder, 'reply.tmp'), join(folder, 'response.json'))
}

test('The host must explicitly advertise an absolute private IPC path', () => {
  assert.equal(androidLoginDirectory({}), undefined)
  assert.equal(androidLoginDirectory({ MAGPIE_ANDROID_DOUBAO_LOGIN_V1: 'relative' }), undefined)
  assert.equal(androidLoginDirectory({ MAGPIE_ANDROID_DOUBAO_LOGIN_V1: '/private/app/login' }), '/private/app/login')
})
test('Explicit completion transfers only the selected session and removes the IPC files', async () => fixture(async dir => {
  const result = androidLogin({ directory: dir, interval: 5 })
  const { folder, request } = await pending(dir)
  assert.match(request.state, /^[a-f0-9]{64}$/)
  assert.equal(request.version, 1)
  assert.equal(request.expiresAt - request.createdAt, 300_000)
  assert.equal((await lstat(join(folder, 'request.json'))).mode & 0o777, 0o600)
  await reply(folder, { version: 1, state: request.state, status: 'success', cookie: 'sessionid=test-session; ttwid=test' })
  assert.equal(await result, 'sessionid=test-session; ttwid=test')
  assert.deepEqual(await readdir(dir), [])
}))
test('Cancellation, wrong state, missing login and malformed replies all fail and clean up', async () => {
  for (const variant of ['cancel', 'state', 'missing', 'newline', 'invalid']) await fixture(async dir => {
    const result = androidLogin({ directory: dir, interval: 5 })
    const rejected = assert.rejects(result)
    const { folder, request } = await pending(dir)
    if (variant === 'invalid') await writeFile(join(folder, 'response.json'), '{broken')
    else await reply(folder, {
      version: 1, state: variant === 'state' ? 'wrong' : request.state,
      status: variant === 'cancel' ? 'cancelled' : 'success',
      cookie: variant === 'missing' ? 'ttwid=no-session' : variant === 'newline' ? 'sessionid=test\r\nX: injected' : 'sessionid=test',
    })
    await rejected
    assert.deepEqual(await readdir(dir), [])
  })
})
test('Abort and timeout remove pending requests without sending any network traffic', async () => {
  await fixture(async dir => {
    const controller = new AbortController()
    const result = androidLogin({ directory: dir, signal: controller.signal, interval: 5 })
    const rejected = assert.rejects(result, { name: 'AbortError' })
    await pending(dir); controller.abort(); await rejected
    assert.deepEqual(await readdir(dir), [])
  })
  await fixture(async dir => {
    await assert.rejects(androidLogin({ directory: dir, timeout: 25, interval: 5 }), /超时/)
    assert.deepEqual(await readdir(dir), [])
  })
})
test('Phone sign-in verifies upstream identity, persists the encrypted account and lists live models', async () => fixture(async dir => {
  const previous = { bridge: process.env.MAGPIE_ANDROID_DOUBAO_LOGIN_V1, vault: process.env.DOUBAO_WORK_VAULT, fetch: globalThis.fetch }
  process.env.MAGPIE_ANDROID_DOUBAO_LOGIN_V1 = join(dir, 'ipc')
  process.env.DOUBAO_WORK_VAULT = join(dir, 'vault')
  globalThis.fetch = async url => {
    const path = new URL(url).pathname
    if (path.includes('/passport/account/info')) return Response.json({ code: 0, data: { user_id_str: 'android-test', screen_name: 'Android Test' } })
    if (path.includes('/alice/user/launch')) return Response.json({ code: 0, data: { assistant_bot_id: '777', config: { web_id: '9', ttwid: 'tt' } } })
    if (path.includes('brief_list')) return Response.json({ code: 0, data: { modeSelectData: { menuConfV2: { mode_list: { item_list: [{
      mode_id: '3', agent_mode: 1, default_conversation_mode: 'office', model_list: { item_list: [{
        model_item_key: 'person-kimi-k3-261111', name: 'Kimi K3', item_id: 10001, agent_mode: 1,
        conversation_mode_list: ['office'], model_extra_params: { total_window_size: '300000' }, tag_list: [{ text: '1.48x' }],
      }] },
    }] } } } } })
    if (path === '/chat') return new Response('<html></html>')
    return Response.json({ code: 0, data: {} })
  }
  try {
    const plugin = await pluginFactory({})
    const method = plugin.auth.methods.find(m => m.android)
    assert.equal(method.keyless, true)
    const result = method.authorize()
    // androidLogin creates the root asynchronously.
    for (let n = 0; n < 100; n++) { try { await lstat(process.env.MAGPIE_ANDROID_DOUBAO_LOGIN_V1); break } catch { await delay(5) } }
    const { folder, request } = await pending(process.env.MAGPIE_ANDROID_DOUBAO_LOGIN_V1)
    await reply(folder, { version: 1, state: request.state, status: 'success', cookie: 'sessionid=test-android-session' })
    const signed = await result
    assert.equal(signed.type, 'success')
    assert.equal(signed.accountId, 'android-test')
    assert.ok(!JSON.stringify(signed).includes('test-android-session'))
    const { loadAccount } = await import('../lib/vault.mjs')
    const account = await loadAccount('android-test')
    assert.equal(account.cookies.find(c => c.name === 'sessionid').value, 'test-android-session')
    const models = await plugin.provider.models({ models: {} }, { auth: { type: 'api', key: signed.key } })
    assert.ok(models['kimi-k3'])
    assert.deepEqual(await readdir(process.env.MAGPIE_ANDROID_DOUBAO_LOGIN_V1), [])
  } finally {
    globalThis.fetch = previous.fetch
    if (previous.bridge === undefined) delete process.env.MAGPIE_ANDROID_DOUBAO_LOGIN_V1; else process.env.MAGPIE_ANDROID_DOUBAO_LOGIN_V1 = previous.bridge
    if (previous.vault === undefined) delete process.env.DOUBAO_WORK_VAULT; else process.env.DOUBAO_WORK_VAULT = previous.vault
  }
}))
