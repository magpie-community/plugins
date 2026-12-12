/**
 * 插件入口 index.mjs 的接线测试。
 *
 * 入口此前一条测试都没有：bindingOf 的三种拒绝、会话按 uid 复用、额度接口的
 * settle 重试、provider.models 的回退、Linux 上的登录方式过滤，全靠读代码保证。
 *
 * 全部走插件对外的接口（auth / loader / provider），不碰真实网络：上游一律由
 * 测试里的假 fetch 应答，凭据落在临时目录的保管库里。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = await mkdtemp(join(tmpdir(), 'doubao-index-'))
process.env.DOUBAO_WORK_VAULT = join(dir, 'vault')
const { saveAccount } = await import('../lib/vault.mjs')
const { default: pluginFactory } = await import('../index.mjs')

const AUTH = { type: 'api', key: JSON.stringify({ version: 1, uid: '900', bot: '777' }) }
const getAuth = async () => AUTH

/** 身份 + launch 的最小应答；其余路径由每个用例自己补 */
function stubFetch(routes, { log = [] } = {}) {
  return async (url, init) => {
    const href = String(url)
    const path = new URL(href).pathname
    log.push(path)
    for (const [match, handler] of routes) {
      if (path === match) return handler(href, init)
    }
    return Response.json({ code: 0, data: {} })
  }
}

const json = (data) => () => Response.json({ code: 0, data })
const text = (body, status = 200, type = 'text/html') =>
  () => new Response(body, { status, headers: { 'content-type': type } })

const identity = json({ user_id_str: '900', screen_name: '测试号' })
const launch = json({ assistant_bot_id: '777', country: 'CN', config: { web_id: '123', ttwid: 'tt' } })

async function withFetch(fetcher, run) {
  const original = globalThis.fetch
  globalThis.fetch = fetcher
  try { return await run() } finally { globalThis.fetch = original }
}

async function seedAccount() {
  await saveAccount({
    uid: '900',
    name: '测试号',
    profile: 'pasted',
    clientInfo: { deviceId: 'd1', webId: '123', teaUuid: 't1' },
    clientVersion: '2.35.15',
    bot: '777',
    cookies: [{ name: 'sessionid', value: 'session-900', domain: 'doubao.com', path: '/', expires: 0, secure: true }],
  })
}
await seedAccount()

// ------------------------------------------------------------------ bindingOf

test('bindingOf：没登录、类型不对、key 不是 JSON、缺 uid 都按 401 sign_in_required / invalid_binding 拒绝', async () => {
  const plugin = await pluginFactory({})
  const cases = [
    { value: undefined, code: 'sign_in_required' },
    { value: null, code: 'sign_in_required' },
    { value: { type: 'oauth', key: 'x' }, code: 'sign_in_required' },
    { value: { type: 'api', key: 42 }, code: 'sign_in_required' },
    { value: { type: 'api', key: '{not json' }, code: 'invalid_binding' },
    { value: { type: 'api', key: JSON.stringify({ version: 1 }) }, code: 'invalid_binding' },
  ]
  for (const { value, code } of cases) {
    await assert.rejects(
      () => plugin.auth.usage(async () => value),
      (error) => {
        assert.equal(error.status, 401, `${JSON.stringify(value)} 应是 401`)
        assert.equal(error.code, code)
        assert.equal(error.signIn, 'expired', 'magpie 要靠 signIn 标记账号失效')
        return true
      },
    )
  }
})

// ------------------------------------------------------- sessionFor 的 uid 缓存

test('sessionFor：同一个 uid 复用同一个会话，第二个入口不再重复打身份与 launch', async () => {
  const log = []
  const fetcher = stubFetch([
    ['/passport/account/info/v2/', identity],
    ['/alice/user/launch', launch],
    ['/alice/slot/action_bar_v3/brief_list', json({})],
  ], { log })
  const plugin = await pluginFactory({})

  await withFetch(fetcher, async () => {
    const provider = await plugin.provider.models({ models: {} }, { auth: AUTH })
    assert.ok(provider['auto'], '目录应已换成真实模型')
    const firstReady = log.filter((p) => p === '/passport/account/info/v2/').length
    assert.equal(firstReady, 1, '首次取目录应初始化一次会话')

    // 第二个入口（loader.catalog）拿同一个 auth：会话已缓存，不该再初始化。
    const loader = await plugin.auth.loader(getAuth)
    const before = log.filter((p) => p === '/passport/account/info/v2/').length
    await loader.catalog()
    assert.equal(log.filter((p) => p === '/passport/account/info/v2/').length, before, '同一 uid 的 loader.catalog 不该再初始化会话')
  })
})

test('sessionFor：不同 uid 各建一个会话，互不串号', async () => {
  const log = []
  // 身份接口按当前 uid 应答，模拟两个账号各自的登录态
  let currentUid = '900'
  const fetcher = stubFetch([
    ['/passport/account/info/v2/', () => Response.json({ code: 0, data: { user_id_str: currentUid, screen_name: `号${currentUid}` } })],
    ['/alice/user/launch', launch],
    ['/alice/slot/action_bar_v3/brief_list', json({})],
  ], { log })
  await saveAccount({
    uid: '901', name: '小号', profile: 'pasted', clientInfo: {}, clientVersion: '2.35.15', bot: '777',
    cookies: [{ name: 'sessionid', value: 'session-901', domain: 'doubao.com', path: '/', expires: 0, secure: true }],
  })
  const plugin = await pluginFactory({})
  const other = { type: 'api', key: JSON.stringify({ version: 1, uid: '901', bot: '777' }) }

  await withFetch(fetcher, async () => {
    await plugin.provider.models({ models: {} }, { auth: AUTH })
    assert.equal(log.filter((p) => p === '/passport/account/info/v2/').length, 1)

    currentUid = '901'
    await plugin.provider.models({ models: {} }, { auth: other })
    assert.equal(log.filter((p) => p === '/passport/account/info/v2/').length, 2, '另一个 uid 必须有自己的会话，重新初始化一次')

    // 回到 900：会话还在，不该再初始化（这就是 uid 缓存）
    currentUid = '900'
    await plugin.auth.usage(getAuth)
    assert.equal(log.filter((p) => p === '/passport/account/info/v2/').length, 2, '已缓存的 uid 不该重新初始化')
  })
})

// -------------------------------------------------------------- usage 的 settle

test('usage：单个接口瞬时失败会重试一次，重试成功就照常出额度（不整块变成取不到）', async () => {
  let summaryCalls = 0
  const fetcher = stubFetch([
    ['/passport/account/info/v2/', identity],
    ['/alice/user/launch', launch],
    ['/alice/commerce/sale/subscription/quota/summary/', () => {
      summaryCalls++
      if (summaryCalls === 1) return new Response('boom', { status: 500, headers: { 'content-type': 'text/plain' } })
      return Response.json({
        code: 0,
        data: {
          window_limit_section: {
            window_limit_groups: [{ feature_group_name: '订阅额度', window_limits: [{ used_amount: 3, total_amount: 10 }] }],
          },
        },
      })
    }],
    ['/alice/commerce/sale/subscription/overview/', json({ current_subscription: { display: { short_name: '专业版' } } })],
    ['/alice/commerce/marketing/card/list/', json({ cards: [] })],
    ['/alice/ug/campaign/v3/detail/', json({ tasks: [] })],
  ])
  const plugin = await pluginFactory({})

  await withFetch(fetcher, async () => {
    const usage = await plugin.auth.usage(getAuth)
    assert.equal(summaryCalls, 2, '失败一次后应重试一次')
    assert.equal(usage.error, undefined, '重试成功就不该报错')
    assert.equal(usage.plan, '专业版')
    assert.equal(usage.windows.length, 1)
    assert.equal(usage.windows[0].display, '3 / 10 积分')
  })
})

test('usage：汇总两次都失败才报「暂时取不到」，且不再往下打其它接口', async () => {
  let summaryCalls = 0
  const log = []
  const fetcher = stubFetch([
    ['/passport/account/info/v2/', identity],
    ['/alice/user/launch', launch],
    ['/alice/commerce/sale/subscription/quota/summary/', () => {
      summaryCalls++
      return new Response('boom', { status: 500, headers: { 'content-type': 'text/plain' } })
    }],
  ], { log })
  const plugin = await pluginFactory({})

  await withFetch(fetcher, async () => {
    const usage = await plugin.auth.usage(getAuth)
    assert.equal(summaryCalls, 2)
    assert.match(usage.error, /额度汇总暂时取不到/)
    assert.deepEqual(usage.windows, [])
    assert.ok(!log.includes('/alice/commerce/sale/subscription/overview/'), '汇总失败后不该继续打 overview')
  })
})

test('usage：登录失效（signIn）直接带出去，不当成瞬时失败重试', async () => {
  let identityCalls = 0
  // 身份接口回业务错误码：upstreamError 把 710012000 判成 sign_in_required 并打上 signIn
  const fetcher = stubFetch([
    ['/passport/account/info/v2/', () => {
      identityCalls++
      return Response.json({ code: 710012000, message: 'login invalid' })
    }],
    ['/alice/user/launch', launch],
  ])
  const plugin = await pluginFactory({})

  await withFetch(fetcher, async () => {
    const usage = await plugin.auth.usage(getAuth)
    // ready() 抛错这一路只把信息带出来，signIn 由 magpie 用来标记账号
    assert.equal(usage.signIn, 'expired')
    assert.deepEqual(usage.windows, [])
    assert.match(usage.error, /login invalid/)
    assert.equal(identityCalls, 1, '身份请求只该打一次')
  })
})

test('usage：签到状态按 10 分钟缓存，第二次刷新不再打签到接口', async () => {
  const log = []
  const fetcher = stubFetch([
    ['/passport/account/info/v2/', identity],
    ['/alice/user/launch', launch],
    ['/alice/commerce/sale/subscription/quota/summary/', json({
      window_limit_section: { window_limit_groups: [{ feature_group_name: '订阅额度', window_limits: [{ used_amount: 1, total_amount: 2 }] }] },
    })],
    ['/alice/commerce/sale/subscription/overview/', json({ current_subscription: { display: { short_name: '专业版' } } })],
    ['/alice/commerce/marketing/card/list/', json({ cards: [] })],
    ['/alice/ug/campaign/v3/detail/', json({
      tasks: [{
        campaign_code: 'daily_checkin_web',
        daily_checkin: { checked_in_today: true, continuous_days: 4, reward: { reward_amount: 200 } },
        task_status: 2,
        campaign_group_code: 'g',
      }],
    })],
  ], { log })
  const plugin = await pluginFactory({})

  await withFetch(fetcher, async () => {
    const first = await plugin.auth.usage(getAuth)
    const detailCalls = log.filter((p) => p === '/alice/ug/campaign/v3/detail/').length
    assert.equal(detailCalls, 1)
    assert.ok(first.windows.some((w) => /每日签到/.test(w.name)), '签到窗口应出现在额度里')

    await plugin.auth.usage(getAuth)
    assert.equal(log.filter((p) => p === '/alice/ug/campaign/v3/detail/').length, 1, '10 分钟内不该再打签到接口')
  })
})

// ------------------------------------------------- provider.models 的回退

test('provider.models：没 auth 直接把 provider.models 原样返回', async () => {
  const plugin = await pluginFactory({})
  const models = { only: { id: 'only' } }
  assert.equal(await plugin.provider.models({ models }, {}), models)
  assert.equal(await plugin.provider.models({ models }, undefined), models)
})

test('provider.models：在线目录全挂时退回内置基线（不是 provider.models）', async () => {
  const plugin = await pluginFactory({})
  const fetcher = stubFetch([
    ['/passport/account/info/v2/', identity],
    ['/alice/user/launch', launch],
    ['/alice/slot/action_bar_v3/brief_list', text('nope', 500, 'text/plain')],
    ['/chat', text('nope', 500, 'text/plain')],
  ])
  const models = { only: { id: 'only' } }
  await withFetch(fetcher, async () => {
    const out = await plugin.provider.models({ models }, { auth: AUTH })
    // session.models 内部已经用 fallbackModels 兜底，所以这里拿到的是基线目录，
    // 不是 provider.models。provider.models 只在会话本身就起不来时才回退。
    assert.notEqual(out, models)
    assert.ok(out['auto'], '应当给出内置基线的模型')
  })
})

test('provider.models：会话初始化失败就回退 provider.models；登录失效则抛出', async () => {
  // 初始化阶段网络直接炸：ready() 抛非 signIn 错误 → 回退 provider.models
  const brokenPlugin = await pluginFactory({})
  const broken = async () => { throw new TypeError('fetch failed') }
  await withFetch(broken, async () => {
    const models = { only: { id: 'only' } }
    assert.equal(await brokenPlugin.provider.models({ models }, { auth: AUTH }), models)
  })

  // 登录失效 → 必须抛（magpie 要据此标记账号）。
  // 会话在构造时就把 fetch 记下来了，所以这里要一个全新的插件实例。
  const expiredPlugin = await pluginFactory({})
  const expired = stubFetch([
    ['/passport/account/info/v2/', () => Response.json({ code: 710012000, message: 'login invalid' })],
    ['/alice/user/launch', launch],
  ])
  await withFetch(expired, async () => {
    await assert.rejects(
      () => expiredPlugin.provider.models({ models: {} }, { auth: AUTH }),
      (error) => error.signIn === 'expired',
    )
  })
})

// --------------------------------------------------- 登录方式按平台过滤

test('Linux 上的登录方式只留粘贴 Cookie；其它平台才放出浏览器与客户端两条', async () => {
  const plugin = await pluginFactory({})
  const labels = plugin.auth.methods.map((method) => method.label)

  assert.ok(labels.some((label) => /粘贴豆包 Cookie/.test(label)), '粘贴 Cookie 必须在')
  assert.ok(!labels.some((label) => /浏览器|客户端/.test(label)), 'Linux 上不该出现依赖 Windows/macOS 的方式')
  assert.ok(plugin.auth.methods.every((method) => !method.keyless), '留下的都不能是 keyless')

  // 换到 win32 再取一次：两条 keyless 方式应当回来（只读 process.platform，不引副作用）
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  try {
    const win32 = (await pluginFactory({})).auth.methods.map((method) => method.label)
    assert.equal(win32.length, 3)
    assert.equal(win32.filter((label) => /浏览器|客户端/.test(label)).length, 2)
  } finally {
    Object.defineProperty(process, 'platform', descriptor)
  }
})

test('清理', async () => {
  await rm(dir, { recursive: true, force: true })
})