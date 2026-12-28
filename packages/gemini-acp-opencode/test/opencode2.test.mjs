import { describe, it } from "node:test"
import assert from "node:assert/strict"
import opencode2Default, {
  authOfValue,
  credentialOf,
  fieldsOf,
  internalOf,
  modelOf,
  packageOf,
  pluginsOf,
  setup,
  wrapFetch,
} from "../opencode2.mjs"

describe("opencode2.mjs OpenCode 1.x -> 2.x adapter", () => {
  it("maps package names, plugin module exports, and prompt form fields accurately", () => {
    assert.equal(opencode2Default.id, "@magpie-community/opencode-gemini-acp-auth")
    assert.equal(typeof opencode2Default.setup, "function")

    assert.equal(packageOf(""), "aisdk:@ai-sdk/openai-compatible@2.0.41")
    assert.equal(packageOf("@ai-sdk/openai-compatible"), "aisdk:@ai-sdk/openai-compatible@2.0.41")
    assert.equal(packageOf("@ai-sdk/anthropic"), "aisdk:@ai-sdk/anthropic@ai-v6")
    assert.equal(packageOf("@ai-sdk/google@1.2.3"), "aisdk:@ai-sdk/google@1.2.3")
    assert.equal(packageOf("custom-provider-pkg"), "aisdk:custom-provider-pkg")

    const fnA = async () => ({})
    const fnB = async () => ({})
    assert.deepEqual(pluginsOf({ default: { id: "p", server: fnA }, extra: fnB }), [fnA])
    assert.deepEqual(pluginsOf({ default: { id: "tui-only", tui: true } }), [])
    assert.deepEqual(pluginsOf({ a: fnA, b: { server: fnB }, dup: fnA, ignore: 42 }), [fnA, fnB])
    assert.deepEqual(pluginsOf(null), [])

    assert.equal(fieldsOf(null), undefined)
    assert.equal(fieldsOf([{ message: "missing key" }]), undefined)
    const fields = fieldsOf([
      { key: "apiKey", message: "API Key", placeholder: "sk-..." },
      {
        key: "region",
        type: "select",
        required: false,
        options: [
          { value: "us", label: "US East", hint: "Default region" },
          { value: "eu" },
        ],
      },
      { key: "conditionalField", message: "Optional", condition: () => true },
    ])
    assert.deepEqual(fields, [
      { key: "apiKey", type: "string", title: "API Key", placeholder: "sk-...", required: true },
      {
        key: "region",
        type: "string",
        title: "region",
        options: [
          { value: "us", label: "US East", description: "Default region" },
          { value: "eu", label: "eu" },
        ],
      },
      { key: "conditionalField", type: "string", title: "Optional" },
    ])
  })

  it("converts v1 sign-in outcomes to v2 credentials and back via credentialOf / authOfValue", () => {
    assert.throws(() => credentialOf("v1-0", null), /sign-in failed/)
    assert.throws(() => credentialOf("v1-0", { type: "failed", error: "Denied by user" }), /Denied by user/)

    const apiCred = credentialOf("v1-0", {
      type: "success",
      provider: "demo",
      key: "secret-api-key",
      metadata: { email: "dev@example.com" },
    })
    assert.equal(apiCred.type, "oauth")
    assert.equal(apiCred.methodID, "v1-0")
    assert.equal(apiCred.access, "secret-api-key")
    assert.deepEqual(authOfValue(apiCred), {
      type: "api",
      key: "secret-api-key",
      metadata: { email: "dev@example.com" },
    })

    const oauthCred = credentialOf("v1-1", {
      type: "success",
      access: "acc-1",
      refresh: "ref-1",
      expires: 1790000000.9,
      account: "acct-7",
    })
    assert.equal(oauthCred.expires, 1790000000)
    assert.deepEqual(authOfValue(oauthCred), {
      type: "oauth",
      access: "acc-1",
      refresh: "ref-1",
      expires: 1790000000.9,
      account: "acct-7",
    })

    // Raw 2.x oauth credential without metadata.v1
    assert.deepEqual(
      authOfValue({ type: "oauth", access: "raw-a", refresh: "raw-r", expires: 123 }),
      { type: "oauth", access: "raw-a", refresh: "raw-r", expires: 123 },
    )
    // Raw 2.x key credential with and without metadata
    assert.deepEqual(authOfValue({ type: "key", key: "k1", metadata: {} }), { type: "api", key: "k1" })
    assert.deepEqual(
      authOfValue({ type: "key", key: "k2", metadata: { org: "acme" } }),
      { type: "api", key: "k2", metadata: { org: "acme" } },
    )
    assert.equal(authOfValue(null), null)
    assert.equal(authOfValue({ type: "unknown" }), null)
  })

  it("transforms config/internal model specs through internalOf and modelOf", () => {
    const conf = {
      npm: "@ai-sdk/anthropic",
      options: { baseURL: "https://api.example.com/v1" },
    }
    const internal = internalOf("demo-prov", conf, "m-1", {
      name: "Model One",
      status: "beta",
      temperature: true,
      reasoning: true,
      attachment: true,
      tool_call: false,
      modalities: { input: ["text", "image", "pdf"], output: ["text", "audio"] },
      cost: { input: 1.5, output: 6, cache_read: 0.15, cache_write: -5 },
      limit: { context: 200000, input: 180000, output: 16384 },
      release_date: "2026-05-01",
      headers: { "X-Custom": "yes", BadNum: 123 },
      options: { anthropicBeta: ["interleaved-thinking"] },
      variants: {
        low: { budget: 1024 },
        high: {},
        off: { disabled: true, budget: 0 },
      },
    })
    assert.equal(internal.providerID, "demo-prov")
    assert.equal(internal.capabilities.input.image, true)
    assert.equal(internal.capabilities.input.video, false)
    assert.equal(internal.capabilities.output.audio, true)
    assert.equal(internal.cost.cache.write, 0)

    const v2Model = modelOf(
      "demo-prov",
      { baseURL: "https://other.example.com", npm: "@ai-sdk/openai-compatible" },
      "m-1",
      internal,
    )
    assert.equal(v2Model.id, "m-1")
    assert.equal(v2Model.status, "beta")
    assert.equal(v2Model.package, "aisdk:@ai-sdk/anthropic@ai-v6")
    assert.equal(v2Model.settings.baseURL, "https://api.example.com/v1")
    assert.deepEqual(v2Model.settings.anthropicBeta, ["interleaved-thinking"])
    assert.deepEqual(v2Model.headers, { "X-Custom": "yes" })
    assert.equal(v2Model.limit.input, 180000)
    assert.deepEqual(v2Model.variants, [
      { id: "low", settings: { budget: 1024 } },
      { id: "high" },
    ])
    assert.equal(v2Model.capabilities.tools, false)
    assert.equal(v2Model.capabilities.temperature, true)
    assert.deepEqual(v2Model.capabilities.input, ["text", "image", "pdf"])
    assert.deepEqual(v2Model.capabilities.output, ["text", "audio"])

    // Fallback defaults when fields are omitted or invalid
    const minimal = modelOf("demo-prov", { baseURL: "", npm: "@ai-sdk/anthropic" }, "m-min", {
      status: "invalid-status",
      modalities: { input: ["text"] },
    })
    assert.equal(minimal.status, "active")
    assert.deepEqual(minimal.limit, { context: 128000, output: 8192 })
    assert.deepEqual(minimal.capabilities.input, ["text"])
    assert.deepEqual(minimal.capabilities.output, ["text"])
  })

  it("rewrites baseURL, swaps or deletes placeholder keys, merges headers, and handles Request/URL inputs in wrapFetch", async () => {
    const calls = []
    const customSend = async (url, init) => {
      calls.push({ url, init })
      return new Response("ok", { status: 200 })
    }

    let currentKey = "real-token-123"
    const wrapped = wrapFetch(null, "https://placeholder.invalid/v1/", async () => ({
      baseURL: "https://live.gateway.local/api/",
      key: currentKey,
      headers: { "X-Extra": "added", IgnoredNonString: 99 },
      fetch: customSend,
    }))

    // 1. URL instance + placeholder bearer header replacement
    await wrapped(new URL("https://placeholder.invalid/v1/messages?beta=1"), {
      method: "POST",
      headers: { Authorization: "Bearer opencode2-v1-key" },
      body: "{\"hi\":1}",
    })
    assert.equal(calls[0].url, "https://live.gateway.local/api/messages?beta=1")
    assert.equal(calls[0].init.headers.get("authorization"), "Bearer real-token-123")
    assert.equal(calls[0].init.headers.get("x-extra"), "added")
    assert.equal(calls[0].init.headers.get("ignorednonstring"), null)

    // 2. Request object input with no key -> placeholder header is deleted, POST body forwarded
    currentKey = undefined
    const reqPost = new Request("https://placeholder.invalid/v1/chat", {
      method: "POST",
      headers: { "x-api-key": "opencode2-v1-key", "content-type": "application/json" },
      body: JSON.stringify({ ping: true }),
    })
    await wrapped(reqPost)
    assert.equal(calls[1].url, "https://live.gateway.local/api/chat")
    assert.equal(calls[1].init.headers.get("x-api-key"), null)
    assert.equal(calls[1].init.body, "{\"ping\":true}")

    // 3. GET Request object -> body stays undefined and falls back to `next` when loader has no custom fetch
    const nextCalls = []
    const fallbackWrapped = wrapFetch(
      async (url, init) => {
        nextCalls.push({ url, init })
        return new Response("next-ok")
      },
      "https://a.test",
      async () => ({}),
    )
    await fallbackWrapped(new Request("https://a.test/status", { method: "GET" }))
    assert.equal(nextCalls[0].url, "https://a.test/status")
    assert.equal(nextCalls[0].init.body, undefined)
  })

  it("orchestrates full setup() lifecycle: OAuth code/auto, API key, token renewal storage, events, warming, model cache fallback, and plugin error isolation", async () => {
    const storageMap = new Map()
    const integrationMethods = []
    const integrationUpdates = []
    const providerEditors = []
    const sdkHooks = new Map()
    const eventSubscribers = new Set()
    const pushEvent = ev => {
      for (const sub of eventSubscribers) {
        if (sub.resolve) {
          const r = sub.resolve
          sub.resolve = null
          r(ev)
        } else {
          sub.queue.push(ev)
        }
      }
    }
    let providerReloads = 0
    let modelReloads = 0

    let activeConn = { type: "credential", id: "cred-1" }
    let activeCred = credentialOf("v1-1", {
      type: "success",
      access: "initial-access",
      refresh: "initial-refresh",
      expires: 1800000000,
      email: "alice@example.com",
    })

    let failModelsProbe = false
    let resolveWarming = null
    const warmingPromise = new Promise(resolve => { resolveWarming = resolve })
    let pluginClient = null

    const failingPlugin = async () => {
      throw new Error("Simulated broken sibling plugin")
    }

    const fullFeaturePlugin = async ({ client }) => {
      pluginClient = client
      return {
        config: async cfg => {
          cfg.provider["demo-acp"] = {
            name: "Demo ACP Provider",
            npm: "@ai-sdk/anthropic",
            headers: { "X-Config": "1" },
            options: { headers: { "X-Opt": "2" }, customSetting: true },
            models: {
              "bundled-m": { name: "Bundled Model", limit: { context: 64000, output: 4096 } },
            },
          }
          // Non-model sign-in-only entry (no npm, no models) should be skipped
          cfg.provider["empty-entry"] = { name: "Ignored" }
        },
        auth: {
          provider: "demo-acp",
          methods: [
            // 0: Prompt-only API key method (and duplicate prompt-only key method skipped via `keyed`)
            {
              type: "api",
              label: "Direct API Key",
              prompts: [{ key: "key", message: "Enter Key" }],
            },
            {
              type: "api",
              label: "Duplicate Direct API Key",
            },
            // 2: API key method with custom authorize()
            {
              type: "api",
              label: "Validated API Key",
              authorize: async inputs => ({
                type: "success",
                key: `validated-${inputs.token}`,
              }),
            },
            // 3: OAuth code flow
            {
              type: "oauth",
              label: "OAuth Code Flow",
              authorize: async () => ({
                method: "code",
                url: "https://auth.example.com/code",
                instructions: "Paste code",
                callback: async code => ({
                  type: "success",
                  access: `code-access-${code}`,
                  refresh: "code-refresh",
                  expires: 1900000000,
                }),
              }),
            },
            // 4: OAuth auto flow
            {
              type: "oauth",
              label: "OAuth Auto Flow",
              authorize: async () => {
                // Saving during sign-in must be ignored (signingIn > 0)
                await client.auth.set({
                  path: { id: "demo-acp" },
                  body: { type: "oauth", access: "ignored-during-signin" },
                })
                return {
                  method: "auto",
                  url: "",
                  instructions: "Auto login",
                  callback: async () => ({
                    type: "success",
                    access: "auto-access",
                    refresh: "auto-refresh",
                    expires: 1950000000,
                  }),
                }
              },
            },
          ],
          loader: async getAuth => {
            const auth = await getAuth()
            return {
              baseURL: "https://runtime.demo-acp.local/v1",
              apiKey: `token:${auth.access}`,
              headers: { "X-Account": auth.email || "none" },
              fetch: async (url, init) =>
                new Response(
                  JSON.stringify({
                    url,
                    authHeader: init.headers.get("authorization"),
                    accountHeader: init.headers.get("x-account"),
                  }),
                  { status: 200, headers: { "Content-Type": "application/json" } },
                ),
            }
          },
        },
        provider: {
          id: "demo-acp",
          warming: () => warmingPromise,
          models: async (_prov, { auth }) => {
            if (failModelsProbe) throw new Error("503 temporary workspace error")
            return {
              "dynamic-m": {
                id: "dynamic-m",
                name: `Dynamic (${auth.access})`,
                limit: { context: 1000000, output: 65536 },
              },
            }
          },
        },
      }
    }

    // Also include an unlisted built-in provider plugin (only auth.loader, no cfg.provider entry)
    const unlistedBuiltinPlugin = async () => ({
      auth: {
        provider: "builtin-prov",
        methods: [],
        loader: async () => ({
          baseURL: "https://custom-builtin.local",
          apiKey: "builtin-override",
        }),
      },
    })

    const ctx = {
      location: { directory: process.cwd() },
      storage: {
        get: async k => storageMap.get(k),
        set: async (k, v) => { storageMap.set(k, v) },
      },
      integration: {
        transform: async fn => {
          fn({
            update: (id, mut) => {
              const obj = { id, name: id }
              mut(obj)
              integrationUpdates.push(obj)
            },
            method: {
              update: spec => integrationMethods.push(spec),
            },
          })
        },
        connection: {
          active: async id => (id === "demo-acp" ? activeConn : id === "builtin-prov" ? { type: "credential", id: "b-1" } : undefined),
          resolve: async conn => {
            if (conn.id === "cred-1" || conn.id === "cred-2") return activeCred
            if (conn.id === "b-1") return { type: "key", key: "native-user-key" } // not `ours`
            return undefined
          },
        },
      },
      provider: {
        transform: async fn => {
          providerEditors.push(fn)
        },
        reload: async () => {
          providerReloads++
        },
      },
      model: {
        reload: async () => {
          modelReloads++
        },
      },
      aisdk: {
        hook: async (type, fn, opts) => {
          if (type === "sdk") sdkHooks.set(opts.providerID, fn)
        },
      },
      event: {
        subscribe: async function* () {
          const sub = { queue: [], resolve: null }
          eventSubscribers.add(sub)
          try {
            while (true) {
              if (sub.queue.length) {
                const ev = sub.queue.shift()
                if (ev === null) return
                yield ev
                continue
              }
              const next = await new Promise(resolve => { sub.resolve = resolve })
              if (next === null) return
              yield next
            }
          } finally {
            eventSubscribers.delete(sub)
          }
        },
      },
    }

    // Silence expected console.error from failingPlugin
    const origError = console.error
    const loggedErrors = []
    console.error = (...args) => loggedErrors.push(args.join(" "))
    let teardown
    try {
      teardown = await setup(ctx, {
        broken: failingPlugin,
        main: fullFeaturePlugin,
        builtin: unlistedBuiltinPlugin,
      })
    } finally {
      console.error = origError
    }

    try {
      assert.equal(loggedErrors.some(e => e.includes("Simulated broken sibling plugin")), true)
      assert.equal(integrationUpdates[0].name, "Demo ACP Provider")
      // 1 direct key + 1 validated api + 1 code oauth + 1 auto oauth = 4 registered methods
      assert.equal(integrationMethods.length, 4)
      assert.equal(integrationMethods[0].method.type, "key")

      // Exercise label() helper & all 3 authorize() flows
      const oauthSpec = integrationMethods[2]
      assert.equal(oauthSpec.label(activeCred), "alice@example.com")

      const apiAuthRes = await integrationMethods[1].authorize({ token: "xyz" })
      assert.equal(apiAuthRes.mode, "auto")
      const apiSavedCred = await apiAuthRes.callback
      assert.equal(apiSavedCred.access, "validated-xyz")

      const codeAuthRes = await integrationMethods[2].authorize({})
      assert.equal(codeAuthRes.mode, "code")
      const codeSavedCred = await codeAuthRes.callback("999")
      assert.equal(codeSavedCred.access, "code-access-999")

      const autoAuthRes = await integrationMethods[3].authorize({})
      assert.equal(autoAuthRes.mode, "auto")
      const autoSavedCred = await autoAuthRes.callback
      assert.equal(autoSavedCred.access, "auto-access")

      // Resolve warmingPromise so initial refresh + warmed refresh both complete
      resolveWarming()
      await new Promise(r => setTimeout(r, 40))
      assert.equal(providerReloads >= 1, true)
      assert.equal(modelReloads >= 1, true)

      // Inspect transformed provider list
      const added = []
      for (const runEditor of providerEditors) {
        runEditor({ add: spec => added.push(spec) })
      }
      assert.equal(added.length, 1)
      assert.equal(added[0].info.id, "demo-acp")
      assert.deepEqual(added[0].info.headers, { "X-Config": "1", "X-Opt": "2" })
      assert.equal(added[0].models[0].name, "Dynamic (initial-access)")

      // Exercise aisdk hook & wrapFetch request routing
      const demoHook = sdkHooks.get("demo-acp")
      const sdkOpts = { baseURL: "https://demo-acp.opencode2-v1.invalid", apiKey: "old" }
      await demoHook({ options: sdkOpts })
      assert.equal(sdkOpts.apiKey, "opencode2-v1-key")
      // Calling hook twice on same options object is idempotent
      await demoHook({ options: sdkOpts })

      const resp = await sdkOpts.fetch("https://demo-acp.opencode2-v1.invalid/messages", {
        method: "POST",
        headers: { Authorization: "Bearer opencode2-v1-key" },
        body: "{}",
      })
      const payload = await resp.json()
      assert.equal(payload.url, "https://runtime.demo-acp.local/v1/messages")
      assert.equal(payload.authHeader, "Bearer token:initial-access")
      assert.equal(payload.accountHeader, "alice@example.com")

      // Unlisted built-in provider with non-plugin credential (`ours === false`) leaves SDK options untouched
      const builtinHook = sdkHooks.get("builtin-prov")
      const builtinOpts = { apiKey: "keep-me" }
      await builtinHook({ options: builtinOpts })
      assert.equal(builtinOpts.apiKey, "keep-me")

      // Token renewal via client.auth.set persists in ctx.storage and updates subsequent requests
      await pluginClient.auth.get()
      await pluginClient.app.log()
      await pluginClient.auth.set({
        path: { id: "demo-acp" },
        body: {
          type: "oauth",
          access: "renewed-access",
          refresh: "initial-refresh",
          expires: 1850000000,
          email: "alice@example.com",
        },
      })
      assert.equal(storageMap.size, 1)

      const respRenewed = await sdkOpts.fetch("https://demo-acp.opencode2-v1.invalid/messages", {
        method: "POST",
        headers: { Authorization: "Bearer opencode2-v1-key" },
        body: "{}",
      })
      const renewedPayload = await respRenewed.json()
      assert.equal(renewedPayload.authHeader, "Bearer token:renewed-access")

      // Refresh once for renewed fingerprint, then verify a failing probe preserves that account's cached dynamic list
      pushEvent?.({ type: "credential.updated" })
      await new Promise(r => setTimeout(r, 40))

      failModelsProbe = true
      pushEvent?.({ type: "credential.switched", data: { integrationID: "demo-acp" } })
      await new Promise(r => setTimeout(r, 40))

      const afterFail = []
      providerEditors[0]({ add: spec => afterFail.push(spec) })
      assert.equal(afterFail[0].models[0].id, "dynamic-m")
      assert.equal(afterFail[0].models[0].name, "Dynamic (renewed-access)")

      // Switching to a brand-new account + credential.updated refreshes models for the new account
      failModelsProbe = false
      activeConn = { type: "credential", id: "cred-2" }
      activeCred = credentialOf("v1-1", {
        type: "success",
        access: "bob-access",
        refresh: "bob-refresh",
        expires: 1990000000,
        email: "bob@example.com",
      })
      pushEvent?.({ type: "credential.updated" })
      await new Promise(r => setTimeout(r, 40))

      const afterBob = []
      providerEditors[0]({ add: spec => afterBob.push(spec) })
      assert.equal(afterBob[0].models[0].name, "Dynamic (bob-access)")
    } finally {
      teardown?.()
      pushEvent?.(null)
    }
  })
})
