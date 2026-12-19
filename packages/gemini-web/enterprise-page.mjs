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

export async function enterprisePage(prompt, { account, profile, browser, signal, onUpdate, launch = openBrowser, wait = sleep } = {}) {
  if (!account?.includes("@")) throw fail("Gemini account identity unavailable.")
  if (!profile) throw fail("Gemini Enterprise accounts need a local browser profile.")
  if (prompt.length > MAX_PROMPT) throw fail("Prompt exceeds Gemini Web limit.", "context_length_exceeded", 413)
  signal?.throwIfAborted()
  while (active) await waitFor(active, signal)
  signal?.throwIfAborted()
  const task = run(prompt, { account, profile, browser, signal, onUpdate, launch, wait })
  active = task.then(() => {}, () => {})
  try { return await task } finally { active = null }
}

async function run(prompt, { account, profile, browser, signal, onUpdate, launch, wait: pause }) {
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
