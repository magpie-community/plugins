// OpenCode 2.x adapter lifecycle for MClaw's lazy browser-selection prompt.
//
// OpenCode 2.x's State.transform runs a transform callback synchronously when
// it is registered (packages/core/src/state.ts: transform → changed → notify →
// get → transform.run), and the shared adapter reads m.prompts inside that
// callback. So plugin setup reads the prompt list at load, before any sign-in
// UI. These tests drive the real adapter (./opencode2.mjs) and the real
// MclawAuthPlugin getter with a fake 2.x context, and require that this early
// read never asks the shared Runtime for the Windows default-browser registry
// probe (the only synchronous execFileSync(PowerShell) path).
import './nonet.mjs'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, test } from 'bun:test'
import { setup } from './opencode2.mjs'
import { MclawAuthPlugin, _internal } from './index.mjs'
import { fakeBrowserModule } from './fake-browser.mjs'
import { fakeUpstream, TICKET_A } from './fake.mjs'

// POSIX 上选择列表与续期都要求 X_OK；writeFileSync 默认 0644。
function writeExecutableFixture(path) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, '', { mode: 0o755 })
  if (process.platform !== 'win32') chmodSync(path, 0o755)
}

// The part of 2.x's promise plugin context the adapter uses. integration
// transform runs the callback on registration, as the host does.
function fakeContext() {
  const methods = []
  const providers = []
  const transforms = []
  const storage = new Map()
  const ctx = {
    location: { directory: '/nowhere' },
    integration: {
      transform: async (fn) => {
        transforms.push(fn)
        fn({ method: { update: (m) => methods.push(m) } })
      },
      connection: { active: async () => undefined, resolve: async () => undefined },
    },
    provider: { transform: async (fn) => fn({ add: (p) => providers.push(p) }), reload: async () => {} },
    model: { reload: async () => {} },
    aisdk: { hook: async () => {} },
    storage: { get: async (k) => storage.get(k), set: async (k, v) => void storage.set(k, v) },
    event: {
      async *subscribe() {
        return
      },
    },
  }
  // 2.x rebuilds the integration list from its transforms (a reload).
  const rebuild = () => {
    const out = []
    for (const fn of transforms) fn({ method: { update: (m) => out.push(m) } })
    return out
  }
  return { ctx, methods, providers, rebuild }
}

// setupMclaw wraps the real plugin so the test can inject MClaw's test seams
// (the adapter itself calls every 1.x plugin with empty options).
async function setupMclaw(seams) {
  const f = fakeContext()
  const discoveries = []
  const plugin = (input, options) => MclawAuthPlugin(input, {
    ...options,
    ...seams,
    browserDiscovery: (opts) => {
      discoveries.push(opts)
      return seams.candidates ?? []
    },
  })
  const stop = await setup(f.ctx, { default: { server: plugin } })
  return { ...f, discoveries, stop }
}

const oauthMethod = (methods) => methods.find((m) => m.method?.type === 'oauth')

test('OpenCode 2.x setup reads prompts once, but never asks for the Windows default-browser probe', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mclaw-adapter-'))
  const edge = join(root, 'edge', 'msedge.exe')
  const chrome = join(root, 'chrome', 'chrome.exe')
  writeExecutableFixture(edge)
  writeExecutableFixture(chrome)
  try {
    const fb = fakeBrowserModule({ ticket: TICKET_A })
    const f = await setupMclaw({
      // Represent the risky host even when the suite runs elsewhere.
      signinPlatform: 'win32',
      signinEnv: { DISPLAY: ':0' },
      browserModule: fb.module,
      candidates: [edge, chrome],
      signinAbortMs: 60_000,
    })
    try {
      // The adapter read the getter during setup (this is the host behaviour
      // that made a lazy getter insufficient), exactly once and memoized.
      expect(f.discoveries.length).toBe(1)
      // defaultBrowser === undefined is the only value that triggers the
      // shared Runtime's synchronous PowerShell registry probe. null means
      // "use the static install paths only"; Auto/authorize still do the full
      // discovery.
      expect(f.discoveries[0].defaultBrowser).toBeNull()
      expect(f.discoveries[0].platform).toBe('win32')

      const method = oauthMethod(f.methods)
      expect(method).toBeDefined()
      const options = method.method.form[0].options.map((o) => o.value)
      expect(options[0]).toBe(_internal.AUTO_BROWSER)
      expect(options).toContain(edge)
      expect(options).toContain(chrome)

      // A 2.x reload runs the integration transform again; the plugin keeps
      // its memoized prompt and does not discover a second time.
      f.rebuild()
      expect(f.discoveries.length).toBe(1)
    } finally {
      f.stop()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('Magpie host keeps the full discovery, including the default browser, and stays lazy', async () => {
  const calls = []
  const fb = fakeBrowserModule({ ticket: TICKET_A })
  const plugin = await MclawAuthPlugin(
    { magpie: {}, project: { id: 'magpie' }, directory: '/nowhere' },
    {
      browserModule: fb.module,
      signinPlatform: 'win32',
      signinEnv: { DISPLAY: ':0' },
      // undefined means the shared Runtime may probe the Windows registry.
      browserDiscovery: (opts) => {
        calls.push(opts)
        return []
      },
    },
  )
  const count = _internal.promptDiscoveryCount(plugin)
  expect(count()).toBe(0)
  expect(plugin.auth.methods[0].prompts).toBeUndefined()
  expect(count()).toBe(1)
  expect(calls.length).toBe(1)
  expect(calls[0].defaultBrowser).toBeUndefined()
  // memoized
  expect(plugin.auth.methods[0].prompts).toBeUndefined()
  expect(count()).toBe(1)
})

test('MCLAW_CHROME_PATH still suppresses the form and skips discovery under the OpenCode 2.x adapter', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mclaw-adapter-authority-'))
  const chrome = join(root, 'chrome', 'chrome.exe')
  writeExecutableFixture(chrome)
  try {
    const fb = fakeBrowserModule({ ticket: TICKET_A })
    const f = await setupMclaw({
      signinPlatform: 'linux',
      signinEnv: { DISPLAY: ':0', MCLAW_CHROME_PATH: chrome },
      browserModule: fb.module,
      candidates: [chrome, join(root, 'other', 'chrome.exe')],
      signinAbortMs: 60_000,
    })
    try {
      // The adapter read prompts during setup, but the authority override
      // wins: no form and no discovery at all.
      expect(f.discoveries.length).toBe(0)
      const method = oauthMethod(f.methods)
      expect(method).toBeDefined()
      expect(method.method.form).toBeUndefined()
    } finally {
      f.stop()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a browser picked in the adapter form is the executable launched and saved', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mclaw-adapter-pick-'))
  const edge = join(root, 'edge', 'msedge.exe')
  const chrome = join(root, 'chrome', 'chrome.exe')
  writeExecutableFixture(edge)
  writeExecutableFixture(chrome)
  const upstream = fakeUpstream()
  const fb = fakeBrowserModule({ ticket: TICKET_A })
  try {
    const f = await setupMclaw({
      signinPlatform: 'win32',
      signinEnv: { DISPLAY: ':0' },
      browserModule: fb.module,
      candidates: [edge, chrome],
      signinPrerequisites: async ({ explicit } = {}) => explicit,
      signinAbortMs: 60_000,
    })
    try {
      const method = oauthMethod(f.methods)
      const flow = await method.authorize({ browser: edge })
      fb.module.deliverHarvest()
      // adapter's auto mode hands callback as a promise that already awaits r.callback()
      const credential = await flow.callback
      // The exact form value reached the real harvest seam and the saved
      // account metadata: no substitution by automatic discovery.
      expect(fb.state.selectedBrowsers).toEqual([edge])
      expect(credential.type).toBe('oauth')
      expect(credential.metadata.v1.metadata.browser).toBe(edge)
    } finally {
      f.stop()
    }
  } finally {
    upstream.close()
    rmSync(root, { recursive: true, force: true })
  }
})
