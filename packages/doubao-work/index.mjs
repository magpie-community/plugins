// 豆包工作 (Doubao Work) and Dola Work (Dola) as model providers. Both run
// their agent loop in ByteDance's cloud and have no API, so this plugin uses
// each app the way a person does: it opens it from a profile of its own,
// starts a new 工作任务 per request on 云电脑, writes the whole request into
// the input, and reads the reply as the app renders it. The client's tools
// are asked for as <tool_call> text blocks and given back as OpenAI
// tool_calls. See README.md for what that costs.
//
// The two are separate services with separate accounts — www.doubao.com and
// www.dola.com — so they are two providers of one package: one driver
// (doubao.mjs), one app table, data dir and env vars per provider
// (PROVIDERS), so a fix here reaches both and neither can drive the other's
// app or read its profile. trae does the same for its CN and Global sites.
import os from "node:os"
import fs from "node:fs"
import { Doubao, DoubaoError, EFFORTS, PROVIDERS, choose, lookup, maySpend, quotaOf, usageOf } from "./doubao.mjs"
import { completion, errorOf, sse } from "./openai.mjs"
import { flatten } from "./prompt.mjs"

const targetOf = (provider) => PROVIDERS[provider] ?? PROVIDERS["doubao-work"]

// BUSY is said when the user's own copy of the app is open: macOS runs one
// copy of an app per bundle id, so the plugin's own copy (its own profile,
// its own debugging port) cannot start beside it. That copy can't be driven
// either — Chromium allows remote debugging only off the default profile —
// so the user's window has to be quit first. The plugin never touches that
// window: it is the user's, and what is running it is not the plugin's to
// stop.
const BUSY = (name) =>
  `${name}正在运行，而且 macOS 上同一个 App 只能开一个：插件要用自己的${name}窗口（独立配置、独立账号），所以得先把你现在这个${name}彻底退出。` +
  `请在${name}里按 ⌘Q 退出（不是只关窗口），再点一次重试。插件不会去动你正在用的这个窗口。`

// STALE is a window this version did not start: macOS attributes its TCC
// checks (辅助功能, so 划词) to whatever started it, which is not the app,
// so reusing it would leave 划词 broken.
const STALE = (name) => `${name}现在开着的窗口不是本版本启动的：macOS 把它的辅助功能判给启动它的那个程序，划词因此用不了。请退出${name}（⌘Q）再试。`

const json = (status, message, type) =>
  new Response(JSON.stringify({ error: { message, type } }), { status, headers: { "Content-Type": "application/json" } })

// spent is the answer for a spent allowance (doubao_quota): a 429 with the
// app's words and, when the notice said, when it is back, as resets_at in
// the error and as Retry-After, for magpie to rest the account that long.
const spent = (e) => {
  const headers = { "Content-Type": "application/json" }
  const at = Number(e?.resetsAt)
  if (at > Date.now()) headers["Retry-After"] = String(Math.ceil((at - Date.now()) / 1000))
  return new Response(JSON.stringify({ error: errorOf(e) }), { status: 429, headers })
}

// variantsOf offers a model's 推理强度 levels as reasoning efforts
// (低 low, 中 medium, 高 high, 极高 xhigh, 最高 max).
function variantsOf(m) {
  const out = {}
  for (const name of m?.efforts ?? []) {
    const e = EFFORTS.find(([n]) => n === name)
    if (e) out[e[1]] = { reasoningEffort: e[1] }
  }
  return Object.keys(out).length ? out : null
}

// IMAGE is the model that draws through Doubao's own image tool (Seedream),
// served at /images/generations. It gives images and no text, so magpie
// offers it in Settings › Models › Images. A provider that draws none (Dola,
// no such endpoint seen) gets no such model.
const IMAGE = "seedream"
const imageModel = {
  name: "Seedream",
  reasoning: false,
  tool_call: false,
  attachment: false,
  modalities: { input: ["text"], output: ["image"] },
  limit: { context: 0, output: 0 },
}

// models are named as the app's menu names them: magpie adds the provider's
// name. Each says it takes text only, or magpie would ask models.dev about
// another vendor's model of the same id ("auto").
function models(table, image = IMAGE) {
  const out = {}
  for (const [id, m] of Object.entries(table))
    out[id] = {
      name: m.name,
      limit: { context: 256000, output: 32768 },
      tool_call: true,
      reasoning: true,
      attachment: false,
      modalities: { input: ["text"], output: ["text"] },
      // the multiple of the plan's allowance a request costs, as the menu
      // writes it next to the model (none when it says none)
      ...(m.rate > 0 ? { rate: m.rate } : {}),
      ...(variantsOf(m) ? { variants: variantsOf(m) } : {}),
    }
  if (image) out[image] = imageModel
  return out
}

// createPlugin is one provider of the package. provider picks the row of
// PROVIDERS: its app, site, data dir, env vars and fallback models.
export function createPlugin({ provider = "doubao-work", doubao, newId, pick } = {}) {
  const target = targetOf(provider)
  const ID = target.id
  const BASE = `https://${ID}.invalid/v1`
  const image = target.images
  doubao ??= new Doubao({ provider: ID })
  pick ??= () => choose(process.platform, os.homedir(), fs.existsSync, undefined, ID)
  // modelTable is the list the plugin offers: the app's menu as discover read
  // it (never opening the app here), or the provider's built-in fallback.
  const modelTable = () => (typeof doubao?.modelList === "function" ? doubao.modelList() : target.models)
  const failed = (e) => {
    if (e?.signIn) throw e
    if (e?.name === "AbortError" || e?.name === "TimeoutError") throw e
    if (e?.code === "doubao_quota") return spent(e)
    const status = String(e?.code ?? "").startsWith("app_") ? 503 : e?.status ?? 502
    return json(status, e?.code === "app_busy" ? BUSY(pick().app.name) : e?.code === "app_stale" ? STALE(pick().app.name) : String(e?.message ?? e), e?.code ?? "doubao_error")
  }
  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      // the list comes from the app's menu, so it is merged in on every load
      // instead of being frozen in the declaration; a model the user
      // declared themselves keeps their settings
      cfg.provider[ID] ??= { name: target.name, npm: "@ai-sdk/openai-compatible", api: BASE }
      cfg.provider[ID].models = { ...models(modelTable(), image), ...(cfg.provider[ID].models ?? {}) }
    },
    // each account is offered the models its own menu shows (the cache
    // discover() writes; no app is opened from here)
    provider: {
      id: ID,
      async models() {
        // a list never read from the menu is read now, so an account that
        // signed in before the plugin read menus isn't left with the fallback
        if (typeof doubao?.ensureList === "function") await doubao.ensureList({ signal: AbortSignal.timeout(25000) })
        const out = models(modelTable(), image)
        // a menu still never read (the app closed, or the read failed) gives
        // the built-in fallback or an older cache: not the account's list, so
        // magpie keeps the one it had and the models picked from it
        if (typeof doubao?.modelList !== "function" || doubao.tableAt === 0) out[Symbol.for("magpie.fellBack")] = true
        return out
      },
    },
    auth: {
      provider: ID,
      maxConcurrency: 1,
      // the plan's allowance, read through the app's own page. A site that
      // serves no such endpoint (Dola's answers 404) is an account without
      // windows, not a failed read.
      usage: async () => {
        const fail = (error) => ({ plan: "", windows: [], error, signIn: "kept" })
        let read
        try {
          read = await doubao.quota({ signal: AbortSignal.timeout(25000) })
        } catch (e) {
          return fail(e?.code === "app_busy" ? BUSY(pick().app.name) : String(e?.message ?? e))
        }
        if (read?.error) return fail(`读取${target.app}额度失败：` + read.error)
        if (read?.status === 401 || read?.status === 403) return fail(`${target.app}登录已过期，请重新登录${target.name}窗口。`)
        if (read?.status === 404) return { plan: "", windows: [] }
        const u = quotaOf(read)
        if (!u) return fail(`${target.app}额度回复里没有额度数据（HTTP ` + (read?.status ?? "?") + "）")
        if (!u.windows.length) return fail("当前套餐没有额度限制数据")
        return u
      },
      // the daily 签到, pressed through the app's page (doubao.mjs checkinOf)
      // once a day by magpie, or by Check in now. A closed window is not
      // opened for it (#1117): it fails, and magpie asks again later. A site
      // with no campaign (Dola's checkin answers 404) says inactive, so
      // magpie keeps no failing task for it.
      checkin: async () => {
        if (!target.checkin)
          return { outcome: "inactive", message: `${target.name} 没有每日签到：上游没有 checkin 接口（404），签到活动只在豆包国内版有。` }
        try {
          return await doubao.checkin({ signal: AbortSignal.timeout(25000) })
        } catch (e) {
          const code = String(e?.code ?? "")
          if (code === "app_busy") return { outcome: "failed", message: BUSY(pick().app.name) }
          if (code === "app_closed") return { outcome: "failed", message: `${target.name}窗口没有打开：签到在它打开时进行，magpie 稍后再试。` }
          // the app or its window, not a request: said as it is; a request
          // nothing answered is thrown
          if (code.startsWith("app_") || (code.startsWith("doubao_") && code !== "doubao_network")) return { outcome: "failed", message: String(e?.message ?? e) }
          throw e
        }
      },
      methods: [
        {
          type: "oauth",
          label: `在${target.app}窗口中登录`,
          authorize: async () => ({
            url: "",
            method: "auto",
            instructions: `将打开一个单独的${target.name}窗口（不影响你平时用的${target.app}）。请在其中登录，登录后回到这里。`,
            callback: async () => {
              const { app, binary } = pick()
              if (!binary) return { type: "failed", error: `${target.name}插件只支持 macOS 和 Windows：${target.apps.map((a) => a.name).join("和")}都没有 Linux 版。` }
              let s
              try {
                s = await doubao.waitSignedIn()
              } catch (e) {
                if (e?.code === "app_missing") return { type: "failed", error: `没有找到${app.name}，请先安装：${app.download}` }
                if (e?.code === "app_busy") return { type: "failed", error: BUSY(app.name) }
                if (e?.code === "app_stale") return { type: "failed", error: STALE(app.name) }
                return { type: "failed", error: `打开${target.app}失败：` + String(e?.message ?? e) }
              }
              if (!s) return { type: "failed", error: `五分钟内没有在${target.app}窗口里登录，请再试一次。` }
              // read the model menu now that the window is open and signed
              // in, so the models it shows are listed at once
              if (typeof doubao.discover === "function") {
                try { await doubao.discover({ signal: AbortSignal.timeout(20000) }) } catch {}
              }
              return { type: "success", access: "doubao-desktop", refresh: "", expires: 0, accountId: `${target.name} · ` + s.name, name: s.name }
            },
          }),
        },
      ],
      loader: async () => ({
        baseURL: BASE,
        apiKey: "doubao-desktop",
        async fetch(input, init = {}) {
          const request = input instanceof Request ? new Request(input, init) : null
          const url = new URL(request ? request.url : String(input))
          const method = request ? request.method : init.method ?? "GET"
          const ours = url.origin === new URL(BASE).origin && method === "POST"
          if (image && ours && url.pathname.endsWith("/images/edits"))
            return json(400, `${target.name}的 ${image} 只能按文字生成图片，不能改图。`, "invalid_request_error")
          const drawing = !!image && ours && url.pathname.endsWith("/images/generations")
          if (!drawing && (!ours || !url.pathname.endsWith("/chat/completions")))
            return json(404, image ? `${target.name}只提供 chat/completions 和 images/generations。` : `${target.name}只提供 chat/completions。`, "not_found")
          const signal = request ? request.signal : init.signal
          let body
          try {
            body = JSON.parse(request ? await request.text() : typeof init.body === "string" ? init.body : await new Response(init.body).text())
          } catch {
            return json(400, "请求不是 JSON。", "invalid_request_error")
          }
          const model = String(body.model ?? (drawing ? image : "auto")).replace(new RegExp("^" + ID + "\\/"), "")
          if (drawing) {
            if (model !== image) return json(404, `没有生图模型 ${model}。${target.name}生图用 ${image}。`, "model_not_found")
            if (!String(body.prompt ?? "").trim()) return json(400, "生图要有描述（prompt）。", "invalid_request_error")
            try {
              const r = await doubao.draw({ prompt: body.prompt, n: body.n, size: body.size, signal })
              return Response.json({ created: Math.floor(Date.now() / 1000), data: r.images.map((u) => ({ url: u })) })
            } catch (e) {
              return failed(e)
            }
          }
          if (image && model === image) return json(400, `${image} 是生图模型，只在 images/generations 上用。`, "invalid_request_error")
          const known = lookup(modelTable(), model) || (typeof doubao?.known === "function" && (await doubao.known(model, { signal })))
          if (!known) return json(404, `没有模型 ${model}。${target.name}的模型有：${Object.keys(modelTable()).join("、")}。`, "model_not_found")
          // the client's reasoning effort, as OpenAI's chat completions or
          // the Responses API write it
          const effort = String(body.reasoning_effort ?? body.reasoning?.effort ?? "")
          const prompt = flatten(body)
          const id = "chatcmpl-" + Math.random().toString(36).slice(2)
          const promptTokens = (r) => usageOf(r?.usage) || Math.ceil(prompt.length / 3)
          try {
            if (body.stream)
              return await sse({ id, model, signal, newId, promptTokens, hold: maySpend, ask: (onUpdate, sig) => doubao.ask(prompt, { model, effort, signal: sig, onUpdate }) })
            const final = await doubao.ask(prompt, { model, effort, signal })
            return Response.json(completion({ id, model, final, promptTokens: promptTokens(final), newId }))
          } catch (e) {
            return failed(e)
          }
        },
      }),
    },
  }
}

export async function DoubaoWorkProvider() {
  return createPlugin({ provider: "doubao-work" })
}

export async function DolaWorkProvider() {
  return createPlugin({ provider: "dola-work" })
}

export default DoubaoWorkProvider

export const _internal = { createPlugin, models, BASE: "https://doubao-work.invalid/v1", ID: "doubao-work", IMAGE, DoubaoError, PROVIDERS }
