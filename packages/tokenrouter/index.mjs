// TokenRouter provider plugin for magpie: the provider's config, the live model
// list, the signed request wrapper, the API-key / management-key sign-in and
// the wallet / key-quota usage card with its console button.

import { fallbackWindows, findKey, walletFrom, walletWindows } from "./billing.mjs"
import { modelsFrom } from "./pricing.mjs"
import {
  BASE, V1, maskKey, normalizeKey, readBody, scrub, vendorMessage,
} from "./util.mjs"

const ID = "tokenrouter"
const NAME = "TokenRouter"
const WEBSITE = "https://www.tokenrouter.com"
const NPM = "@ai-sdk/openai-compatible"

// The fallback card is the key's own quota, never the account wallet, so its
// plan is labelled apart from the wallet card's.
const KEY_PLAN = NAME + " Key"

// 20 s for the sign-in's and the model list's reads; the management key list
// is read at most 10 pages of 100 while the sign-in verifies the account.
// The usage card may read the slower billing and wallet endpoints: 30 s.
const REQUEST_TIMEOUT = 20_000
const USAGE_TIMEOUT = 30_000
const PRICING_TTL = 10 * 60_000
const KEY_PAGE_SIZE = 100
const KEY_MAX_PAGES = 10

const MISSING_API_KEY = "请填写 TokenRouter API Key"
const ACCOUNT_MISMATCH = "API Key 不在该管理密钥的账号下，或管理密钥无权查看它"
const KEY_LIST_INCOMPLETE = `未能读完密钥列表（已检查前 ${KEY_MAX_PAGES * KEY_PAGE_SIZE} 个 Key）`

const isDenied = (status) => status === 401 || status === 403

// A caller's cancel counts for more than the deadline: both stop the read.
function signalWithTimeout(signal, timeout = REQUEST_TIMEOUT) {
  const deadline = AbortSignal.timeout(timeout)
  return signal ? AbortSignal.any([signal, deadline]) : deadline
}

// signedFetch keeps what the AI SDK set (x-api-key for Anthropic, x-goog-api-key
// for Gemini) and adds the Authorization header TokenRouter's gateway reads.
// It handles a Request as well as a URL plus init, and never retries.
export function signedFetch(key, fetchImpl = globalThis.fetch) {
  return async (input, init = {}) => {
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
    headers.set("authorization", "Bearer " + key)
    return fetchImpl(input, { ...init, headers })
  }
}

export function createPlugin({ fetchImpl = globalThis.fetch, now = () => Date.now() } = {}) {
  // /api/pricing is public and changes slowly; a failed read keeps the last one.
  const pricing = { at: 0, body: null }

  async function get(path, { key, signal, timeout } = {}) {
    const headers = { accept: "application/json" }
    if (key) headers.authorization = "Bearer " + key
    return fetchImpl(BASE + path, {
      method: "GET", headers, signal: signalWithTimeout(signal, timeout),
    })
  }

  // A read whose 401/403 is the credential's own refusal — a revoked API key or
  // a bad management key — while every other failure is transient.
  async function authedRead(path, key, signal, timeout) {
    try {
      const res = await get(path, { key, signal, timeout })
      const body = await readBody(res)
      return { status: res.status, ok: res.ok, denied: isDenied(res.status), body }
    } catch {
      return { status: 0, ok: false, denied: false, body: null }
    }
  }

  async function pricingBody(signal) {
    if (pricing.body && now() - pricing.at < PRICING_TTL) return pricing.body
    try {
      const res = await get("/api/pricing", { signal })
      if (!res.ok) return pricing.body
      const body = await readBody(res)
      if (!body || typeof body !== "object") return pricing.body
      pricing.body = body
      pricing.at = now()
      return body
    } catch {
      return pricing.body
    }
  }

  async function catalogBody(key, signal, secrets) {
    let res
    let body
    try {
      res = await get("/v1/models", { key, signal })
      body = await readBody(res)
    } catch (e) {
      throw new Error(scrub(`无法连接 TokenRouter：${e?.message ?? e}`, secrets))
    }
    if (res.ok) {
      // A 200 without a model array would otherwise read as "zero models".
      if (!body || typeof body !== "object" || !Array.isArray(body.data)) {
        throw new Error(scrub("TokenRouter 的模型列表格式异常：缺少 data 数组", secrets))
      }
      return body
    }
    const said = scrub(vendorMessage(body, `TokenRouter 返回了 ${res.status}`), secrets)
    if (isDenied(res.status)) throw Object.assign(new Error(said), { signIn: "expired" })
    throw new Error(said)
  }

  // The management key's key list, up to KEY_MAX_PAGES pages: a key the list
  // does not hold is not the management key's account (or is hidden from it).
  async function accountKey(managementKey, apiKey, signal, timeout) {
    for (let page = 1; page <= KEY_MAX_PAGES; page++) {
      const r = await authedRead(
        `/api/management/api-keys?page=${page}&page_size=${KEY_PAGE_SIZE}`,
        managementKey,
        signal,
        timeout,
      )
      if (r.denied) return { state: "denied", body: r.body }
      if (!r.ok) return { state: "unavailable" }
      const items = Array.isArray(r.body?.data?.items) ? r.body.data.items
        : Array.isArray(r.body?.items) ? r.body.items : null
      if (!items) return { state: "unavailable" }
      const hit = findKey(items, apiKey)
      if (hit) return { state: "found", item: hit }
      const total = Number(r.body?.data?.total ?? r.body?.total)
      const last = items.length < KEY_PAGE_SIZE || (Number.isFinite(total) && page * KEY_PAGE_SIZE >= total)
      if (last) return { state: "none" }
    }
    // The key may still be on a page past the cap: say so instead of blaming
    // the account.
    return { state: "capped" }
  }

  async function authorize(inputs = {}, { signal } = {}) {
    const apiKey = normalizeKey(inputs?.apiKey)
    const managementKey = normalizeKey(inputs?.managementKey)
    const secrets = [inputs?.apiKey, apiKey, inputs?.managementKey, managementKey]
    if (!apiKey) return { type: "failed", error: MISSING_API_KEY }

    let res
    let body
    try {
      res = await get("/v1/models", { key: apiKey, signal })
      body = await readBody(res)
    } catch (e) {
      return { type: "failed", error: scrub(`无法连接 TokenRouter：${e?.message ?? e}`, secrets) }
    }
    if (!res.ok) {
      return {
        type: "failed",
        error: scrub(vendorMessage(body, `TokenRouter 拒绝了该 API Key（${res.status}）`), secrets),
      }
    }

    let keyName = ""
    let keyExpiresAt
    // The management key is only kept once the key list proved it sees this
    // API key: a stored but unverified key could describe another account.
    let verified = false
    if (managementKey) {
      const wallet = await authedRead("/api/management/self/wallet", managementKey, signal)
      if (wallet.denied) {
        return {
          type: "failed",
          error: scrub(vendorMessage(wallet.body, "管理密钥无效或已过期"), secrets),
        }
      }
      // A transient wallet failure does not fail a valid API key; the card
      // reports it later (Task 5).
      const found = await accountKey(managementKey, apiKey, signal)
      if (found.state === "denied") {
        return {
          type: "failed",
          error: scrub(vendorMessage(found.body, "管理密钥无权查看 API Key 列表"), secrets),
        }
      }
      if (found.state === "none") return { type: "failed", error: ACCOUNT_MISMATCH }
      if (found.state === "capped") return { type: "failed", error: KEY_LIST_INCOMPLETE }
      if (found.state === "found") {
        verified = true
        if (typeof found.item.name === "string") keyName = found.item.name.trim()
        const expires = Number(found.item.expired_time)
        if (Number.isFinite(expires) && expires > 0) keyExpiresAt = expires
      }
      // "unavailable": the list could not be read, so sign in without a name
      // and without the management key (the card falls back to the key quota).
    }

    const maskedKey = maskKey(apiKey)
    return {
      type: "success",
      key: apiKey,
      metadata: {
        ...(verified ? { managementKey } : {}),
        ...(keyName ? { keyName } : {}),
        maskedKey,
        email: keyName || maskedKey,
        ...(keyExpiresAt ? { keyExpiresAt } : {}),
      },
    }
  }

  const loader = async (getAuth) => {
    const auth = await getAuth().catch(() => null)
    const key = normalizeKey(auth?.key)
    if (!key) return {}
    return { apiKey: key, fetch: signedFetch(key, fetchImpl) }
  }

  const config = async (cfg) => {
    cfg.provider ??= {}
    const had = cfg.provider[ID]
    // A hand-configured provider's plain key and any auth block are dropped;
    // the rest of the user's settings (headers, proxy, models, …) are kept.
    const { key: _key, auth: _auth, ...safe } = had && typeof had === "object" ? had : {}
    cfg.provider[ID] = {
      ...safe,
      name: NAME,
      api: V1,
      npm: NPM,
      website: WEBSITE,
    }
  }

  const models = async (provider, { auth, signal } = {}) => {
    const key = normalizeKey(auth?.key)
    // Before sign-in there is nothing to read: hand back what magpie already
    // has rather than failing and logging an error for a normal state.
    if (!key) return provider?.models && typeof provider.models === "object" ? provider.models : {}
    const [catalog, priced] = await Promise.all([
      catalogBody(key, signal, [key]),
      pricingBody(signal),
    ])
    return modelsFrom(catalog, priced)
  }

  return async (input) => {
    // magpie's own switch: true only where the usage card draws and runs its
    // buttons.
    const cardActions = Boolean(input?.magpie?.cardActions)

    // The fields every card shares: its plan label, who is signed in, and the
    // console button wherever magpie draws one.
    const card = (plan, user, rest) => ({
      plan,
      user,
      signIn: "kept",
      ...(cardActions
        ? {
          actions: [{
            id: "console",
            label: "Open TokenRouter console",
            labels: { zh: "打开 TokenRouter 控制台" },
          }],
        }
        : {}),
      ...rest,
    })

    // A read that never got an answer (status 0) reads as a connection
    // failure, not as a vendor status.
    const readFailure = (read) => vendorMessage(
      read.body,
      read.status ? `TokenRouter 返回了 ${read.status}` : "无法连接 TokenRouter",
    )

    // Without a management key the key's own OpenAI-compatible billing reads
    // describe its quota; the card is labelled apart from the account wallet.
    async function keyCard(apiKey, user, secrets) {
      const day = new Date(now()).toISOString().slice(0, 10)
      const [subscription, billing] = await Promise.all([
        authedRead("/v1/dashboard/billing/subscription", apiKey, undefined, USAGE_TIMEOUT),
        authedRead(
          `/v1/dashboard/billing/usage?start_date=${day}&end_date=${day}`,
          apiKey,
          undefined,
          USAGE_TIMEOUT,
        ),
      ])
      // A refused key has to be re-entered; anything else is worth a retry.
      const denied = [subscription, billing].find((r) => r.denied)
      if (denied) {
        return card(KEY_PLAN, user, {
          windows: [],
          error: scrub(
            vendorMessage(denied.body, `TokenRouter 拒绝了该 API Key（${denied.status}）`),
            secrets,
          ),
          signIn: "expired",
        })
      }
      const failed = [subscription, billing].find((r) => !r.ok)
      if (failed) {
        return card(KEY_PLAN, user, {
          windows: [],
          error: scrub(`读不到 Key 额度：${readFailure(failed)}`, secrets),
        })
      }
      const quota = fallbackWindows(subscription.body, billing.body)
      const until = Number(subscription.body?.access_until)
      return card(KEY_PLAN, user, {
        windows: quota.windows,
        ...(quota.error ? { error: scrub(quota.error, secrets) } : {}),
        ...(Number.isFinite(until) && until > 0 ? { until } : {}),
      })
    }

    // With a management key the card shows the account wallet plus the
    // signed-in key's own quota; reading the key list is best effort, since a
    // card without the key window is still the wallet the user asked for.
    async function walletCard(apiKey, managementKey, user, secrets) {
      const wallet = await authedRead(
        "/api/management/self/wallet",
        managementKey,
        undefined,
        USAGE_TIMEOUT,
      )
      if (!wallet.ok) {
        // Only the management key failed here: the API key still serves
        // requests, so the sign-in is kept and the user can fix the key.
        const said = wallet.denied ? "管理密钥无效或已过期" : "读不到钱包余额"
        return card(NAME, user, {
          windows: [],
          error: scrub(`${said}：${readFailure(wallet)}`, secrets),
        })
      }
      // A 200 whose body reports failure is an error, not an empty wallet: a
      // "$0.00" balance would be a fiction the user could act on.
      if (wallet.body && wallet.body.success === false) {
        return card(NAME, user, {
          windows: [],
          error: scrub(
            `读不到钱包余额：${vendorMessage(wallet.body, "TokenRouter 返回了失败状态")}`,
            secrets,
          ),
        })
      }
      const found = await accountKey(managementKey, apiKey, undefined, USAGE_TIMEOUT)
      const item = found.state === "found" ? found.item : null
      const until = Number(item?.expired_time)
      return card(NAME, user, {
        windows: walletWindows(walletFrom(wallet.body), item),
        ...(Number.isFinite(until) && until > 0 ? { until } : {}),
      })
    }

    const usage = async (getAuth) => {
      const auth = await getAuth().catch(() => null)
      const apiKey = normalizeKey(auth?.key)
      const metadata = auth?.metadata && typeof auth.metadata === "object" ? auth.metadata : {}
      const managementKey = normalizeKey(metadata.managementKey)
      const secrets = [apiKey, managementKey]
      const user = [metadata.email, metadata.maskedKey, maskKey(apiKey)]
        .find((value) => typeof value === "string" && value.trim()) ?? ""
      // Without a key there is nothing to read; that is not evidence the key
      // is dead, so the sign-in is left alone.
      if (!apiKey) {
        return card(KEY_PLAN, user, {
          windows: [],
          error: "未登录：没有可用的 TokenRouter API Key",
        })
      }
      return managementKey
        ? walletCard(apiKey, managementKey, user, secrets)
        : keyCard(apiKey, user, secrets)
    }

    // The console button only opens the site: no read, nothing spent.
    const action = async (_getAuth, _provider, { id } = {}) => {
      if (id === "console") return { url: WEBSITE + "/console" }
      throw new Error(scrub(`TokenRouter 不支持的操作：${id ?? ""}`))
    }

    return {
      config,
      provider: { id: ID, models },
      auth: {
        provider: ID,
        methods: [
          {
            type: "api",
            label: "TokenRouter API key + Management Key",
            labels: { zh: "TokenRouter API Key + 管理密钥" },
            prompts: [
              {
                type: "password",
                key: "apiKey",
                message: "TokenRouter API key",
                messages: { zh: "TokenRouter API Key" },
                placeholder: "sk-… or tr-…",
                required: true,
                validate: (value) => (normalizeKey(value) ? undefined : MISSING_API_KEY),
              },
              {
                type: "password",
                key: "managementKey",
                message: "Management Key (optional, for the wallet card)",
                messages: { zh: "管理密钥（可选，用于钱包额度卡）" },
                required: false,
              },
            ],
            authorize,
          },
        ],
        loader,
        usage,
        action,
      },
    }
  }
}

// The package entry exports only the plugin function: magpie calls every
// function an entry module exports as a plugin.
export const TokenRouterAuthPlugin = createPlugin()
