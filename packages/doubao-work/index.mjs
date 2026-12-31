// 豆包工作 (Doubao Work) as a model provider. Doubao Work runs its agent
// loop in ByteDance's cloud and has no API, so this plugin uses the app
// the way a person does: it opens 豆包工作 (or 豆包) from a profile of
// its own, starts a new 工作任务 per request on 云电脑, writes the whole
// request into the input, and reads the reply as Doubao renders it. The
// client's tools are asked for as <tool_call> text blocks and given back
// as OpenAI tool_calls. See README.md for what that costs.
//
// An account can be signed in through ByteDance's own Doubao CLI instead:
// its requests go through that (cli.mjs), asked and answered the same way.
// Each account goes only the way it was signed in.
import fs from "node:fs"
import { DoubaoCli } from "./cli.mjs"
import { CLI_ACCOUNT, cliSignIn } from "./cli-login.mjs"
import { Doubao, DoubaoError, MODELS, choose, effortOf, lookup, maySpend, quotaOf, usageOf } from "./doubao.mjs"
import { completion, errorOf, sse } from "./openai.mjs"
import { brokenToolRetryMessage, flatten, heldFrom, parse, toolsOn } from "./prompt.mjs"

// Retry once (unseen if nothing streamed yet) when a tool-enabled reply writes
// a tool call that cannot be read after bounded repair (plugins#2790).
async function askOnce(ask, prompt, { tools, toolList, toolChoice, onUpdate, signal } = {}) {
  if (!tools) return ask(prompt, { onUpdate, signal })
  let shown = false
  const hold = (r) => {
    const t = r.text ?? ""
    if (!shown && heldFrom(t) === 0) {
      if (r.reasoning) onUpdate?.({ text: "", reasoning: r.reasoning })
      return
    }
    shown = true
    onUpdate?.(r)
  }
  const first = await ask(prompt, { onUpdate: hold, signal })
  if (shown) return first
  const parsed = parse(first?.text ?? "", undefined, { tools: toolList, toolChoice })
  if (!parsed.calls.length && parsed.broken) {
    return ask(prompt + "\n\n" + brokenToolRetryMessage(toolChoice, toolList), { onUpdate, signal })
  }
  return first
}

const ID = "doubao-work"
const BASE = "https://doubao-work.invalid/v1"

const BUSY = (name) => `${name}正在运行。${name}同时只能开一个，插件要用自己的${name}窗口：请先退出${name}（⌘Q）再试。`

// STALE is a window this version did not start: macOS attributes its TCC
// checks (辅助功能, so 划词) to whatever started it, which is not the app,
// so reusing it would leave 划词 broken.
const STALE = (name) => `${name}现在开着的窗口不是本版本启动的：macOS 把它的辅助功能判给启动它的那个程序，划词因此用不了。请退出${name}（⌘Q）再试。`

const json = (status, message, type) =>
  new Response(JSON.stringify({ error: { message, type } }), { status, headers: { "Content-Type": "application/json" } })

// spent is the answer for Doubao's spent allowance (doubao_quota): a 429
// with Doubao's words and, when the notice said, when it is back, as
// resets_at in the error and as Retry-After, for magpie to rest the
// account that long.
const spent = (e) => {
  const headers = { "Content-Type": "application/json" }
  const at = Number(e?.resetsAt)
  if (at > Date.now()) headers["Retry-After"] = String(Math.ceil((at - Date.now()) / 1000))
  return new Response(JSON.stringify({ error: errorOf(e) }), { status: 429, headers })
}

// variantsOf offers a model's 推理强度 levels as reasoning efforts
// (低 low, 中 medium, 高 high, 极高 xhigh, 最高 max). A build of Doubao that
// renamed them (较快, 均衡, 深度) offers the same levels (#2618).
function variantsOf(m) {
  const out = {}
  for (const name of m?.efforts ?? []) {
    const e = effortOf(name)
    if (e) out[e] = { reasoningEffort: e }
  }
  return Object.keys(out).length ? out : null
}

// IMAGE is the model that draws: a task asked to draw with Doubao's own
// image tool (Seedream), served at /images/generations. It gives images
// and no text, so magpie offers it in Settings › Models › Images.
const IMAGE = "seedream"
const imageModel = {
  name: "Seedream",
  reasoning: false,
  tool_call: false,
  attachment: false,
  modalities: { input: ["text"], output: ["image"] },
  limit: { context: 0, output: 0 },
}

// models are named as Doubao's menu names them: magpie adds the
// provider's name. Each says it takes text only, or magpie would ask
// models.dev about another vendor's model of the same id ("auto").
function models(table = MODELS) {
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
  out[IMAGE] = imageModel
  return out
}

// modelTable is the list the plugin offers: Doubao's menu as discover read
// it (never opening the app here), or the built-in fallback.
const modelTable = (doubao) => (typeof doubao?.modelList === "function" ? doubao.modelList() : MODELS)

// pick says which app the plugin drives (doubao.mjs choose): its name goes
// in the messages, and no binary at all means Linux. cli is the Doubao CLI
// (cli.mjs), which serves the accounts signed in through it and is asked
// nothing for the others.
export function createPlugin({ doubao = new Doubao(), cli = null, newId, pick = choose, exists = fs.existsSync } = {}) {
  // isCli tells an account signed in through the CLI from one of the app's.
  const isCli = (auth) => !!cli && auth?.access === CLI_ACCOUNT

  const windowSignIn = {
    type: "oauth",
    label: "在豆包窗口中登录",
    authorize: async () => ({
      url: "",
      method: "auto",
      instructions:
        "将打开一个单独的豆包工作窗口（不影响你平时用的豆包工作或豆包）。请在其中登录，登录后回到这里。" +
        (cli?.file ? "也可以不用窗口，改选“用豆包 CLI 扫码登录”。" : ""),
      callback: async () => {
        const { app, binary } = pick()
        if (!binary)
          return {
            type: "failed",
            error: "豆包工作插件只支持 macOS 和 Windows：豆包工作和豆包都没有 Linux 版。" + (cli ? "Linux 上请安装豆包 CLI（doubao 命令），再到这里扫码登录。" : ""),
          }
        let s
        try {
          s = await doubao.waitSignedIn()
        } catch (e) {
          if (e?.code === "app_missing") return { type: "failed", error: `没有找到${app.name}，请先安装：${app.download}` }
          if (e?.code === "app_busy") return { type: "failed", error: BUSY(app.name) }
          if (e?.code === "app_stale") return { type: "failed", error: STALE(app.name) }
          return { type: "failed", error: "打开豆包失败：" + String(e?.message ?? e) }
        }
        if (!s) return { type: "failed", error: "五分钟内没有在豆包窗口里登录，请再试一次。" }
        // read the model menu now that the window is open and signed
        // in, so the models it shows are listed at once
        if (typeof doubao.discover === "function") {
          try { await doubao.discover({ signal: AbortSignal.timeout(20000) }) } catch {}
        }
        return { type: "success", access: "doubao-desktop", refresh: "", expires: 0, accountId: "豆包工作 · " + s.name, name: s.name }
      },
    }),
  }
  const qrSignIn = { type: "oauth", label: "用豆包 CLI 扫码登录", authorize: (_, { signal } = {}) => cliSignIn(cli, { signal }) }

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
      // the list comes from Doubao's menu, so it is merged in on every load
      // instead of being frozen in the declaration; a model the user
      // declared themselves keeps their settings
      cfg.provider[ID] ??= { name: "豆包工作", npm: "@ai-sdk/openai-compatible", api: BASE }
      cfg.provider[ID].models = { ...models(modelTable(doubao)), ...(cfg.provider[ID].models ?? {}) }
    },
    // each account is offered the models its own menu shows (the cache
    // discover() writes; no app is opened from here)
    provider: {
      id: ID,
      async models(_, { auth, refresh } = {}) {
        if (isCli(auth)) {
          await cli.ensure({ force: !!refresh, signal: AbortSignal.timeout(25000) }).catch(() => {})
          const out = models(cli.table() ?? MODELS)
          delete out[IMAGE] // drawn by the app only
          if (!cli.table()) out[Symbol.for("magpie.fellBack")] = true
          return out
        }
        // a list never read from the menu is read now, so an account that
        // signed in before the plugin read menus isn't left with three
        if (typeof doubao?.ensureList === "function") await doubao.ensureList({ signal: AbortSignal.timeout(25000) })
        const out = models(modelTable(doubao))
        // a menu still never read (Doubao closed, or the read failed) gives
        // the built-in three or an older cache: not the account's list, so
        // magpie keeps the one it had and the models picked from it
        if (typeof doubao?.modelList !== "function" || doubao.tableAt === 0) out[Symbol.for("magpie.fellBack")] = true
        return out
      },
    },
    auth: {
      provider: ID,
      maxConcurrency: 1,
      // the plan's allowance, read through the app's own page
      usage: async (getAuth) => {
        const fail = (error) => ({ plan: "", windows: [], error, signIn: "kept" })
        if (isCli(await getAuth?.())) return fail("豆包 CLI 不提供额度数据，请在豆包里看。")
        let read
        try {
          read = await doubao.quota({ signal: AbortSignal.timeout(25000) })
        } catch (e) {
          return fail(e?.code === "app_busy" ? BUSY(pick().app.name) : String(e?.message ?? e))
        }
        if (read?.error) return fail("读取豆包额度失败：" + read.error)
        if (read?.status === 401 || read?.status === 403) return fail("豆包登录已过期，请重新登录豆包工作窗口。")
        const u = quotaOf(read)
        if (!u) return fail("豆包额度回复里没有额度数据（HTTP " + (read?.status ?? "?") + "）")
        if (!u.windows.length) return fail("当前套餐没有额度限制数据")
        return u
      },
      // Doubao's daily 签到, pressed through the app's page (doubao.mjs
      // checkinOf) once a day by magpie, or by Check in now. A closed
      // window is not opened for it (#1117): it fails, and magpie asks
      // again later.
      checkin: async (getAuth) => {
        if (isCli(await getAuth?.())) return { outcome: "ineligible", message: "签到只在用豆包工作窗口登录的账号上进行。" }
        try {
          return await doubao.checkin({ signal: AbortSignal.timeout(25000) })
        } catch (e) {
          const code = String(e?.code ?? "")
          if (code === "app_busy") return { outcome: "failed", message: BUSY(pick().app.name) }
          if (code === "app_closed") return { outcome: "failed", message: "豆包工作窗口没有打开：签到在它打开时进行，magpie 稍后再试。" }
          // the app or its window, not a request: said as it is; a request
          // nothing answered is thrown
          if (code.startsWith("app_") || (code.startsWith("doubao_") && code !== "doubao_network")) return { outcome: "failed", message: String(e?.message ?? e) }
          throw e
        }
      },
      // the app's window, and the CLI's QR code when that is installed; with
      // the CLI and no app, only the latter
      get methods() {
        if (!cli?.file) return [windowSignIn]
        return doubao?.app?.binary && exists(doubao.app.binary) ? [windowSignIn, qrSignIn] : [qrSignIn]
      },
      loader: async (getAuth) => ({
        baseURL: BASE,
        apiKey: "doubao-desktop",
        async fetch(input, init = {}) {
          const request = input instanceof Request ? new Request(input, init) : null
          const url = new URL(request ? request.url : String(input))
          const method = request ? request.method : init.method ?? "GET"
          const ours = url.origin === new URL(BASE).origin && method === "POST"
          if (ours && url.pathname.endsWith("/images/edits"))
            return json(400, "豆包工作的 Seedream 只能按文字生成图片，不能改图。", "invalid_request_error")
          const drawing = ours && url.pathname.endsWith("/images/generations")
          if (!drawing && (!ours || !url.pathname.endsWith("/chat/completions")))
            return json(404, "豆包工作只提供 chat/completions 和 images/generations。", "not_found")
          const signal = request ? request.signal : init.signal
          let body
          try {
            body = JSON.parse(request ? await request.text() : typeof init.body === "string" ? init.body : await new Response(init.body).text())
          } catch {
            return json(400, "请求不是 JSON。", "invalid_request_error")
          }
          const model = String(body.model ?? (drawing ? IMAGE : "auto")).replace(/^doubao-work\//, "")
          const own = isCli(await getAuth?.())
          if (drawing) {
            if (own) return json(400, "豆包 CLI 的账号不能生图：请用豆包工作窗口登录的账号。", "invalid_request_error")
            if (model !== IMAGE) return json(404, `没有生图模型 ${model}。豆包工作生图用 ${IMAGE}。`, "model_not_found")
            if (!String(body.prompt ?? "").trim()) return json(400, "生图要有描述（prompt）。", "invalid_request_error")
            try {
              const r = await doubao.draw({ prompt: body.prompt, n: body.n, size: body.size, signal })
              return Response.json({ created: Math.floor(Date.now() / 1000), data: r.images.map((u) => ({ url: u })) })
            } catch (e) {
              return failed(e)
            }
          }
          if (model === IMAGE) return json(400, `${IMAGE} 是生图模型，只在 images/generations 上用。`, "invalid_request_error")
          let row
          if (own) {
            try { row = await cli.model(model, { signal }) } catch (e) { return failed(e) }
          }
          const known = row || lookup(modelTable(doubao), model) || (typeof doubao?.known === "function" && (await doubao.known(model, { signal })))
          if (!known) return json(404, `没有模型 ${model}。豆包工作的模型有：${Object.keys(modelTable(doubao)).join("、")}。`, "model_not_found")
          // the client's reasoning effort, as OpenAI's chat completions or
          // the Responses API write it
          const effort = String(body.reasoning_effort ?? body.reasoning?.effort ?? "")
          const prompt = flatten(body)
          const id = "chatcmpl-" + Math.random().toString(36).slice(2)
          const promptTokens = (r) => usageOf(r?.usage) || Math.ceil(prompt.length / 3)
          const tools = toolsOn(body)
          const toolList = tools ? body.tools : undefined
          const toolChoice = tools ? body.tool_choice : undefined
          const ask = (p, o) => (own ? cli : doubao).ask(p, { model: row ?? model, effort, signal: o?.signal, onUpdate: o?.onUpdate })
          try {
            if (body.stream)
              return await sse({ id, model, signal, newId, promptTokens, hold: maySpend, tools: toolList, toolChoice, ask: (onUpdate, sig) => askOnce(ask, prompt, { tools, toolList, toolChoice, onUpdate, signal: sig }) })
            const final = await askOnce(ask, prompt, { tools, toolList, toolChoice, signal })
            return Response.json(completion({ id, model, final, promptTokens: promptTokens(final), newId, tools: toolList, toolChoice }))
          } catch (e) {
            return failed(e)
          }
        },
      }),
    },
  }
}

export default async function DoubaoWorkProvider() {
  return createPlugin({ cli: new DoubaoCli() })
}

export const _internal = { createPlugin, models, BASE, ID, IMAGE, DoubaoError }
