import { setTimeout as sleep } from "node:timers/promises"
import { openBrowser } from "./browser-runtime.mjs"
import { GeminiError, MAX_PROMPT, waitFor } from "./gemini.mjs"

// Workspace accounts sign in to enterprise.gemini.google.com. That app has its own
// UI and its own streaming API; a chat request is typed into its composer in a
// headless Chrome that holds the account profile, and the answer is read back from
// the conversation DOM.
const ENTERPRISE = "https://enterprise.gemini.google.com/"
const ANSWER_WAIT = 300_000
const fail = (message, code = "gemini_enterprise", status = 502) => new GeminiError(message, { code, status })
const debug = (...a) => { if (process.env.GEMINI_WEB_ENTERPRISE_DEBUG) console.error("[gemini-web enterprise]", ...a) }
// The picker ids are the app's own model names; Auto is spelled "Auto" there.
const slugOf = (id) => { const s = String(id ?? "").toLowerCase(); return !s ? "" : s === "auto" ? "gemini-auto" : s.startsWith("gemini-") ? s : "gemini-" + s }
const nameOf = (label) => String(label ?? "").replace(/^Gemini\s+/i, "").trim()

// The functions below run inside the Gemini Enterprise tab.
function focusComposer() {
  const el = [...document.querySelectorAll('textarea,[contenteditable="true"],[role="textbox"]')].find(e => e.offsetWidth)
  if (!el) return false
  el.focus()
  return document.activeElement === el
}

function composerState() {
  const el = [...document.querySelectorAll('textarea,[contenteditable="true"],[role="textbox"]')].find(e => e.offsetWidth)
  const text = el ? (el.value ?? el.textContent ?? "") : ""
  return { present: !!el, length: text.length, head: text.slice(0, 60) }
}

function submit() {
  const button = [...document.querySelectorAll("button")].find(el => /^(Submit|Send|Send message|发送|提交)$/i.test((el.getAttribute("aria-label") ?? "").trim()))
  if (!button || button.disabled) return false
  button.click()
  return true
}

function turns() {
  return document.querySelectorAll("app-chat-turns-agent").length
}

// The model picker is a menu of radio items; each carries its model id base64-encoded in jslog.
function modelItems() {
  const items = [...document.querySelectorAll("button[role=menuitemradio]")]
  if (!items.length) return null
  return items.map((b) => {
    let id = ""
    try { const m = /xFZKLc:([A-Za-z0-9+/=]+)/.exec(b.getAttribute("jslog") || ""); if (m) id = String(JSON.parse(atob(m[1]))[1] ?? "") } catch {}
    return { id, label: (b.querySelector(".composer-model-row__label")?.innerText || "").trim(), checked: b.getAttribute("aria-checked") === "true" }
  })
}

function openModelMenu() {
  const b = document.querySelector("button.composer-model-btn")
  if (!b) return false
  b.click()
  return true
}

function chooseModel(slug) {
  const toSlug = (id) => { const s = String(id || "").toLowerCase(); return !s ? "" : s === "auto" ? "gemini-auto" : s.startsWith("gemini-") ? s : "gemini-" + s }
  const b = [...document.querySelectorAll("button[role=menuitemradio]")].find((el) => {
    let id = ""
    try { const m = /xFZKLc:([A-Za-z0-9+/=]+)/.exec(el.getAttribute("jslog") || ""); if (m) id = String(JSON.parse(atob(m[1]))[1] ?? "") } catch {}
    return toSlug(id) === slug
  })
  if (!b) return null
  b.click()
  return (b.querySelector(".composer-model-row__label")?.innerText || "").trim()
}

function modelButton() {
  return document.querySelector("button.composer-model-btn")?.getAttribute("aria-label") ?? ""
}

function answer() {
  const all = [...document.querySelectorAll("app-chat-turns-agent")]
  const last = all[all.length - 1]
  // .msg-text is the answer itself; the surrounding .agent-response also holds the action bar.
  const text = (last?.querySelector(".agent-response .msg-text")?.innerText ?? "").trim()
  // While a reply is being produced the page shows a "Stop response" button and aria-busy may already read false.
  const busy = !!last?.querySelector('[aria-busy="true"]') || [...document.querySelectorAll("button")].some(el => /^(stop response|stop|停止回答|停止回复)$/i.test((el.getAttribute("aria-label") ?? "").trim()))
  return { text, busy, thinking: /^(Thinking it through|Working through that problem|正在思考|思考中|正在处理)/i.test(text) }
}

let active = null

export async function enterprisePage(prompt, { account, profile, browser, model, signal, onUpdate, launch = openBrowser, wait = sleep } = {}) {
  if (!account?.includes("@")) throw fail("Gemini account identity unavailable.")
  if (!profile) throw fail("Gemini Enterprise accounts need a local browser profile.")
  if (prompt.length > MAX_PROMPT) throw fail("Prompt exceeds Gemini Web limit.", "context_length_exceeded", 413)
  signal?.throwIfAborted()
  while (active) await waitFor(active, signal)
  signal?.throwIfAborted()
  const task = run(prompt, { account, profile, browser, model, signal, onUpdate, launch, wait })
  active = task.then(() => {}, () => {})
  try { return await task } finally { active = null }
}

async function run(prompt, { account, profile, browser, model, signal, onUpdate, launch, wait: pause }) {
  const wait = (ms) => waitFor(Promise.resolve(pause(ms)), signal)
  const win = await launch({ browser, profile, transport: "port", headless: true, url: "about:blank", timeout: 30_000 })
  let page
  try {
    page = await win.newPage()
    await page.goto(ENTERPRISE)
    debug("page opened")
    let focused = false
    const boot = Date.now() + 60_000
    while (Date.now() < boot) {
      await wait(400)
      try { focused = await page.evaluate(focusComposer) } catch {}
      if (focused) break
    }
    if (!focused) throw fail("Gemini Enterprise 的输入框没有出现。", "gemini_enterprise_page")
    debug("composer focused after", Date.now() - (boot - 60_000), "ms")
    if (model) {
      let opened = false
      for (let i = 0; i < 25 && !opened; i++) { try { opened = await page.evaluate(openModelMenu) } catch {}; if (!opened) await wait(300) }
      if (!opened) throw fail("Gemini Enterprise 的模型选择器没有出现。", "gemini_enterprise_page")
      let items = null
      for (let i = 0; i < 30 && !items; i++) { await wait(300); try { items = await page.evaluate(modelItems) } catch {} }
      if (!items?.length) throw fail("Gemini Enterprise 的模型列表读不到。", "gemini_enterprise_page")
      if (!items.some((it) => slugOf(it.id) === model))
        throw fail(`Gemini Enterprise 没有模型 ${model}。这个账号的模型有：${items.map((it) => slugOf(it.id)).join("、")}。`, "model_not_found", 404)
      const label = await page.evaluate(chooseModel, model)
      if (!label) throw fail(`没能选中模型 ${model}。`, "gemini_enterprise_page")
      let shown = ""
      for (let i = 0; i < 25; i++) { await wait(200); try { shown = await page.evaluate(modelButton) } catch {}; if (shown === "Switch model: " + label) break }
      if (shown !== "Switch model: " + label) throw fail(`Gemini Enterprise 没有切换到模型 ${label}。`, "gemini_enterprise_page")
      debug("model", model)
      // Choosing a model moves focus out of the composer; put it back.
      focused = false
      for (let i = 0; i < 25 && !focused; i++) { await wait(200); try { focused = await page.evaluate(focusComposer) } catch {} }
      if (!focused) throw fail("Gemini Enterprise 的输入框无法聚焦。", "gemini_enterprise_page")
    }
    await page.send("Input.insertText", { text: prompt })
    await wait(500)
    const want = prompt.slice(0, 40)
    let state = null
    for (let i = 0; i < 20; i++) {
      try { state = await page.evaluate(composerState) } catch {}
      if (state?.present && state.head === want && state.length === prompt.length) break
      if (!(await page.evaluate(focusComposer).catch(() => false))) { debug("focus lost before insert"); }
      else if (state?.length === 0) await page.send("Input.insertText", { text: prompt }).catch(() => {})
      await wait(300)
    }
    debug("composer state", JSON.stringify({ ...state, head: state?.head?.slice(0, 30) }))
    if (!state || state.length === 0) throw fail("Gemini Enterprise 的输入框没有接受这条消息。", "gemini_enterprise_page")
    await page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
    let started = false
    for (let i = 0; i < 20 && !started; i++) {
      await wait(300)
      try { started = (await page.evaluate(turns)) > 0 } catch {}
    }
    if (!started) {
      debug("Enter did not send; clicking Submit")
      try { await page.evaluate(submit) } catch {}
      for (let i = 0; i < 20 && !started; i++) {
        await wait(300)
        try { started = (await page.evaluate(turns)) > 0 } catch {}
      }
    }
    if (!started) throw fail("Gemini Enterprise 没有开始回答这条消息。", "gemini_enterprise_page")
    debug("turn started")
    const end = Date.now() + ANSWER_WAIT
    let shown = "", stable = 0
    while (Date.now() < end) {
      await wait(500)
      let s
      try { s = await page.evaluate(answer) } catch { continue }
      if (!s) continue
      if (s.busy || !s.text || s.thinking) { stable = 0; continue }
      if (s.text !== shown) { shown = s.text; stable = 1; onUpdate?.({ text: s.text, reasoning: "" }); continue }
      if (++stable >= 2) { debug("answer after", Math.round(ANSWER_WAIT - (end - Date.now())), "ms"); return { text: s.text, reasoning: "" } }
    }
    throw fail("Gemini Enterprise 回复超时。", "gemini_timeout", 504)
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof GeminiError) throw error
    throw fail("Gemini Enterprise 页面请求失败：" + String(error?.message ?? error).slice(0, 200))
  } finally {
    if (page) await Promise.resolve().then(() => page.close()).catch(() => {})
    await Promise.resolve().then(() => win.close()).catch(() => {})
  }
}

// The account's own model picker on the Enterprise page: Auto, Helium, Neon, Hydrogen, Carbon, or
// whatever the plan shows. Read with the same headless profile the requests use.
export async function enterpriseModels({ account, profile, browser, signal, launch = openBrowser, wait = sleep } = {}) {
  if (!account?.includes("@")) throw fail("Gemini account identity unavailable.")
  if (!profile) throw fail("Gemini Enterprise accounts need a local browser profile.")
  if (!browser) throw fail("没有可用的 Chromium，读不到 Enterprise 的模型列表。请重新登录并选择一个本机可用的浏览器。", "browser_missing", 400)
  signal?.throwIfAborted()
  while (active) await waitFor(active, signal)
  signal?.throwIfAborted()
  const task = runModels({ profile, browser, signal, launch, wait })
  active = task.then(() => {}, () => {})
  try { return await task } finally { active = null }
}

async function runModels({ profile, browser, signal, launch, wait: pause }) {
  const wait = (ms) => waitFor(Promise.resolve(pause(ms)), signal)
  const win = await launch({ browser, profile, transport: "port", headless: true, url: "about:blank", timeout: 30_000 })
  let page
  try {
    page = await win.newPage()
    await page.goto(ENTERPRISE)
    let opened = false
    for (let i = 0; i < 150 && !opened; i++) {
      await wait(400)
      try { opened = await page.evaluate(openModelMenu) } catch {}
    }
    if (!opened) throw fail("Gemini Enterprise 的模型选择器没有出现。", "gemini_enterprise_page")
    let items = null
    for (let i = 0; i < 30 && !items; i++) {
      await wait(300)
      try { items = await page.evaluate(modelItems) } catch {}
    }
    if (!items?.length) throw fail("Gemini Enterprise 的模型列表读不到。", "gemini_enterprise_page")
    const table = {}
    for (const it of items) { const slug = slugOf(it.id); if (slug) table[slug] = { name: nameOf(it.label) } }
    debug("models", Object.keys(table).join(","))
    return table
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof GeminiError) throw error
    throw fail("Gemini Enterprise 模型列表读取失败：" + String(error?.message ?? error).slice(0, 200))
  } finally {
    if (page) await Promise.resolve().then(() => page.close()).catch(() => {})
    await Promise.resolve().then(() => win.close()).catch(() => {})
  }
}

