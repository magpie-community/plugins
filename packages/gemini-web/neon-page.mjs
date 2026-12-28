import { setTimeout as sleep } from "node:timers/promises"
import { cdpConfig, connectCDP } from "./browser.mjs"
import { failureText, GeminiError, MAX_PROMPT, waitFor } from "./gemini.mjs"

const fail = (message, code = "gemini_browser", status = 502) => new GeminiError(message, { code, status })

// Only inspect a fresh tab we create. The website handles sign-in and generation.
function ui({ action, account }) {
  if (location.origin !== "https://gemini.google.com") return false
  const visible = (selector) => [...document.querySelectorAll(selector)].filter((el) => el.offsetWidth && !el.disabled)
  const button = (pattern, scope = "") => visible(scope + "button").find((el) => pattern.test(el.ariaLabel || ""))
  const click = (el) => {
    if (!el) return false
    el.click()
    return true
  }
  const signedIn = [...document.querySelectorAll("a[aria-label],button[aria-label]")].some((el) =>
    el.ariaLabel.toLowerCase().includes("(" + account + ")"),
  )
  const temporary = button(/^(關閉臨時對話|关闭临时对话|Close temporary chat|Turn off temporary chat)$/i)
  const picker = document.querySelector('[data-test-id="bard-mode-menu-button"]')
  const neon = /\bNeon\b/i.test(picker?.innerText || "")
  if (action === "start")
    return signedIn && !!picker && (!!temporary || click(button(/^(開啟臨時對話|开启临时对话|Open temporary chat|Start temporary chat)$/i)))
  if (action === "picker") return !!temporary && (neon ? "selected" : click(picker))
  if (action === "choose") return click(visible('[data-test-id^="bard-mode-option-"]').find((el) => /\b4 Neon\b/.test(el.innerText)))
  if (action === "focus") {
    const input = visible("[contenteditable=true]")[0]
    if (!signedIn || !temporary || !neon || !input || input.innerText.trim()) return false
    input.focus()
    return document.activeElement === input
  }
  if (action === "send") return signedIn && !!temporary && neon && click(button(/^(傳送訊息|发送消息|Send message|Submit)$/i))
  if (action === "more") return click(button(/^(顯示更多選項|显示更多选项|更多选项|Show more options|More options)$/i, "model-response "))
  if (action === "details")
    return click(
      visible("model-response button,model-response [role=menuitem], [role=menu] [role=menuitem], .cdk-overlay-pane button").find((el) =>
        /^(查看回覆詳細資料|查看回复详情|查看回复详细信息|View response details)$/i.test(el.innerText.trim()),
      ),
    )
  if (action === "answer") {
    if (
      !visible("div").some(
        (el) =>
          /^(回覆詳細資料|回复详情|回复详细信息|Response details)$/i.test(el.innerText.trim()) && !el.closest("model-response,user-query,[contenteditable]"),
      )
    )
      return false
    const label = visible("span").find(
      (el) => !el.closest("model-response,user-query,[contenteditable]") && /^(使用「.+」|使用了 .+|Used .+)$/i.test(el.innerText.trim()),
    )
    if (!label) return false
    return { label: label.innerText.trim(), text: document.querySelector("model-response message-content")?.innerText?.trim() }
  }
}

export function verifiedAnswer({ label, text }) {
  if (!/^(使用「4 Neon」|使用了 4 Neon|Used 4 Neon)$/i.test(label)) throw fail("Gemini did not confirm 4 Neon.", "gemini_model_mismatch")
  if (!text || failureText(text)) throw fail("Neon returned no usable answer.", "gemini_failed")
  return { text, reasoning: "", model: "4 Neon" }
}

let active

export async function neonPage(prompt, account, options) {
  const { endpoint, signal } = options
  if (!account?.includes("@")) throw fail("Gemini account identity unavailable.")
  if (prompt.length > MAX_PROMPT) throw fail("Prompt exceeds Gemini Web limit.", "context_length_exceeded", 413)
  signal?.throwIfAborted()
  const { cdp } = cdpConfig(endpoint)
  if (!cdp || !/^http:\/\/(127\.0\.0\.1|\[::1\]):[0-9]+\/?$/.test(endpoint) || new URL(cdp).port === "0")
    throw fail("GEMINI_WEB_NEON_CDP requires a loopback HTTP endpoint with a port.")
  while (active) await waitFor(active, signal)
  signal?.throwIfAborted()
  const task = runTab(prompt, account, cdp, options)
  active = task.then(() => {}, () => {})
  try { return await task } finally { active = null }
}

async function runTab(prompt, account, endpoint, { signal, onUpdate, connect = connectCDP, wait = sleep }) {
  let conn, targetId
  async function send(method, params, session) {
    const timeout = new AbortController()
    const timer = setTimeout(() => timeout.abort(), 5000)
    const cancel = signal && method !== "Target.closeTarget" ? AbortSignal.any([signal, timeout.signal]) : timeout.signal
    try {
      return await waitFor(conn.send(method, params, session), cancel)
    } finally { clearTimeout(timer) }
  }
  try {
    conn = await connect(endpoint, { timeout: 5000 })
    signal?.throwIfAborted()
    ;({ targetId } = await send("Target.createTarget", { url: "https://gemini.google.com/app" }))
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true })
    async function step(action, ms = 7500) {
      const end = Date.now() + ms
      const expression = "(" + ui.toString() + ")(" + JSON.stringify({ action, account: account.toLowerCase() }) + ")"
      do {
        signal?.throwIfAborted()
        const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, returnByValue: true }, sessionId)
        if (exceptionDetails) throw fail("Gemini page error at " + action)
        if (result.value) return result.value
        await wait(action === "more" ? 500 : 200, undefined, { signal })
      } while (Date.now() < end)
      if (action === "start") throw fail("Check the dedicated Gemini profile, signed-in account and Temporary Chat availability.")
      throw fail("Gemini Temporary Chat timed out at " + action)
    }
    await step("start", 15000)
    await wait(1200, undefined, { signal })
    if ((await step("picker")) !== "selected") await step("choose")
    await step("focus")
    signal?.throwIfAborted()
    await send("Input.insertText", { text: prompt }, sessionId)
    await wait(500, undefined, { signal })
    await step("send")
    await step("more", 145000)
    await step("details")
    const result = verifiedAnswer(await step("answer"))
    signal?.throwIfAborted()
    onUpdate?.(result)
    return result
  } catch (error) {
    signal?.throwIfAborted()
    if (error?.code === "cdp_unreachable") throw fail("Cannot connect to Gemini browser.", error.code)
    if (error instanceof GeminiError) throw error
    throw fail("Gemini browser request failed.")
  } finally {
    if (targetId) await send("Target.closeTarget", { targetId }).catch(() => {})
    if (conn) await Promise.resolve().then(() => conn.close()).catch(() => {})
  }
}
