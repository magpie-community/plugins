// Amazon Quick (Quick Suite) as an OpenCode provider plugin, for magpie
// and OpenCode. Signs in with the account's own Quick sign-in, serves the
// account's Quick agent modes over Quick's desktop WebSocket, and shows
// the plan's monthly and session quota windows. Not official; AWS may
// treat a client it did not make as outside its terms.
import {
  ID, CATALOG, OIDC_SCOPE, QuickError, readUsage, startSignIn, refreshAccess,
  collectCompletion, streamCompletion, errorResponse, redact,
} from "./quick.mjs"

const NPM = "@ai-sdk/openai-compatible"
const BASE = "https://quick.aws.com/v1"
const RENEW_LEAD = 10 * 60 * 1000

function configModel(m) {
  return {
    name: m.name,
    limit: { context: m.context, output: m.output },
    attachment: false,
    modalities: { input: ["text"], output: ["text"] },
    tool_call: true,
    ...(m.reasoning
      ? {
          reasoning: true,
          variants: {
            off: { reasoningEffort: "off" },
            low: { reasoningEffort: "low" },
            medium: { reasoningEffort: "medium" },
            high: { reasoningEffort: "high" },
            max: { reasoningEffort: "max" },
          },
        }
      : {}),
  }
}

function runtimeModel(m) {
  return {
    id: m.id,
    providerID: ID,
    name: m.name,
    api: { id: m.id, url: BASE, npm: NPM },
    status: "active",
    headers: {},
    options: {},
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: m.context, output: m.output },
    capabilities: {
      temperature: true,
      reasoning: m.reasoning,
      attachment: false,
      toolcall: true,
    },
    metadata: { owned_by: "amazon-quick" },
  }
}

let authSink = null
const renewing = new Map()

async function save(next) {
  if (!authSink) return
  try { await authSink(next) } catch {}
}

async function fresh(getAuth) {
  const auth = await getAuth()
  if (auth?.type !== "oauth" || !auth.access) throw new QuickError("Not signed in to Amazon Quick", { status: 401, code: "signed_out", signIn: "expired" })
  if (auth.expires && auth.expires - Date.now() > RENEW_LEAD) return auth
  const key = auth.access
  let pending = renewing.get(key)
  if (!pending) {
    pending = refreshAccess({
      region: auth.region,
      clientId: auth.clientId,
      clientSecret: auth.clientSecret,
      refresh: auth.refresh,
    }).then(async (next) => {
      const stored = await getAuth()
      if (stored?.type === "oauth" && stored.access === auth.access) {
        const merged = { ...auth, ...next, expires: next.expires, lapsed: undefined }
        await save(merged)
        return merged
      }
      return stored
    }).finally(() => renewing.delete(key))
    renewing.set(key, pending)
  }
  return pending
}

export async function AmazonQuickAuthPlugin({ client } = {}) {
  authSink = client?.auth?.set
    ? async (next) => { try { await client.auth.set({ path: { id: ID }, body: next }) } catch {} }
    : null

  return {
    auth: {
      provider: ID,
      usage: readUsage,
      refreshLead: RENEW_LEAD,
      async refresh(auth) {
        if (auth?.type !== "oauth" || !auth.refresh) return undefined
        if (auth.expires && auth.expires - Date.now() > RENEW_LEAD) return undefined
        const next = await refreshAccess({
          region: auth.region,
          clientId: auth.clientId,
          clientSecret: auth.clientSecret,
          refresh: auth.refresh,
        }).catch((e) => {
          if (e?.signIn === "expired") throw Object.assign(new Error(e.message), { signIn: "expired" })
          throw e
        })
        return { ...auth, ...next, lapsed: undefined }
      },
      async loader(getAuth) {
        const auth = await getAuth()
        if (auth?.type !== "oauth") return {}
        return {
          baseURL: BASE,
          apiKey: "quick-plugin",
          async fetch(input, init = {}) {
            const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
            let pathname
            try { pathname = new URL(url).pathname } catch { return errorResponse(new QuickError("a request that isn't a URL", { status: 400, code: "bad_request" })) }
            if (!/\/chat\/completions$/.test(pathname))
              return errorResponse(new QuickError("this plugin serves chat completions only", { status: 404, code: "not_served" }))
            let body
            try { body = JSON.parse(await bodyText(input, init)) } catch { return errorResponse(new QuickError("a request that isn't JSON", { status: 400, code: "bad_request" })) }
            if (!body || typeof body !== "object")
              return errorResponse(new QuickError("a request with no body", { status: 400, code: "bad_request" }))
            let cred
            try { cred = await fresh(getAuth) } catch (e) { return errorResponse(e) }
            try {
              const signal = init.signal ?? (input instanceof Request ? input.signal : undefined)
              if (body.stream) return streamCompletion({ auth: cred, body, signal })
              return Response.json(await collectCompletion({ auth: cred, body, signal }), { headers: { "cache-control": "no-store" } })
            } catch (e) {
              return errorResponse(e)
            }
          },
        }
      },
      methods: [
        {
          type: "oauth",
          label: "Sign in with Amazon Quick (browser on this computer)",
          authorize: () => startSignIn(),
        },
        {
          type: "oauth",
          label: "Paste a Quick sign-in callback URL (magpie on another computer)",
          prompts: [
            {
              type: "text",
              key: "discovery",
              message: "The full 127.0.0.1 address your browser landed on after signing in at quick.aws.com",
              validate: (v) => (String(v ?? "").trim() ? undefined : "Required"),
            },
          ],
          authorize: (inputs) => startSignIn({ discovery: inputs?.discovery }),
        },
      ],
    },
    async config(config) {
      config.provider ??= {}
      const was = config.provider[ID] ?? {}
      config.provider[ID] = {
        name: "Amazon Quick",
        npm: NPM,
        api: BASE,
        ...was,
        models: {
          ...Object.fromEntries(CATALOG.map((m) => [m.id, configModel(m)])),
          ...(was.models ?? {}),
        },
      }
    },
    provider: {
      id: ID,
      async models(provider) {
        return provider.models
      },
    },
  }
}

async function bodyText(input, init) {
  if (typeof input === "string" || input instanceof URL) return init?.body ?? ""
  if (input instanceof Request) return input.clone().text()
  return typeof init?.body === "string" ? init.body : ""
}

export const _internal = { configModel, runtimeModel, fresh, bodyText, OIDC_SCOPE, redact, readUsageForTest: readUsage }
