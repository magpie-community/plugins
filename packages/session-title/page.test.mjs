import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import vm from "node:vm"

const pageDir = resolve(import.meta.dir, "page")
const htmlSource = readFileSync(resolve(pageDir, "index.html"), "utf8")
const cssSource = readFileSync(resolve(pageDir, "style.css"), "utf8")
const i18nSource = readFileSync(resolve(pageDir, "i18n.js"), "utf8")
const appSource = readFileSync(resolve(pageDir, "app.js"), "utf8")

class FakeElement {
  constructor(tagName, id = "") {
    this.tagName = tagName.toUpperCase()
    this.nodeType = 1
    this.id = id
    this.children = []
    this.parentNode = null
    this.attributes = {}
    this.listeners = {}
    this.className = ""
    this.disabled = false
    this.hidden = false
    this.checked = false
    this.value = ""
    this.placeholder = ""
    this.options = []
    this._textContent = ""
  }
  appendChild(node) {
    node.parentNode = this
    this.children.push(node)
    if (this.tagName === "SELECT" && node.tagName === "OPTION") this.options.push(node)
    return node
  }
  get firstChild() { return this.children[0] || null }
  get nextSibling() {
    const siblings = this.parentNode ? this.parentNode.children : []
    return siblings[siblings.indexOf(this) + 1] || null
  }
  set textContent(value) {
    this._textContent = String(value)
    this.children = []
  }
  get textContent() { return this._textContent + this.children.map((c) => c.textContent).join("") }
  setAttribute(name, value) { this.attributes[name] = String(value) }
  addEventListener(type, listener) {
    if (!this.listeners[type]) this.listeners[type] = []
    this.listeners[type].push(listener)
  }
  dispatch(type) {
    const event = { preventDefault() { this.defaultPrevented = true }, defaultPrevented: false }
    for (const listener of this.listeners[type] || []) listener(event)
    return event
  }
}

class FakeDocument {
  constructor() {
    this.nodes = {}
    this.documentElement = { lang: "en" }
    this.title = "Session Title"
    this.body = new FakeElement("body")
    const ids = [
      "settingsForm", "settingsFieldset", "enabledToggle", "enabledLabel",
      "previewBadge", "customPromptNotice", "previewTitle1", "previewTitle2",
      "previewBranchRow", "previewBranch1",
      "preset-zh-dated", "preset-en-dated", "preset-compact", "preset-clean-zh", "preset-clean-en",
      "targetDesktopCode", "targetClaudeCode", "targetCodex", "targetDsh", "targetDesktopChat",
      "chipDate", "chipVerb", "chipTopic", "chipBar",
      "ruleInput", "dateFormatInput", "timezoneOffsetInput", "topicLanguageSelect", "topicMaxCharsInput",
      "verbsField", "verbsInput", "verbsCount",
      "branchToggle", "branchPrefixInput", "sanitizeToggle",
      "shortPromptFallbackToggle", "shortPromptThresholdInput",
      "agentsInput", "modelsInput", "todayInput", "systemIncludesInput", "promptIncludesInput", "promptInput",
      "preservedNote", "formMessage", "resetButton", "saveButton",
    ]
    for (const id of ids) {
      const tag = id === "topicLanguageSelect" ? "select" : "div"
      this.nodes[id] = new FakeElement(tag, id)
    }
    for (const v of ["zh", "auto", "en", "Japanese", "Korean"]) {
      const opt = new FakeElement("option")
      opt.value = v
      opt.textContent = v
      this.nodes.topicLanguageSelect.appendChild(opt)
    }
  }
  getElementById(id) { return this.nodes[id] || null }
  createElement(tagName) { return new FakeElement(tagName) }
}

async function settle() {
  await new Promise((r) => setTimeout(r, 0))
  await new Promise((r) => setTimeout(r, 0))
}

async function boot({ current = {}, lang = "en", failGet = false, failSet = false, noBridge = false } = {}) {
  const document = new FakeDocument()
  const writes = []
  let onTheme = () => {}
  const refuseStorage = () => { throw new Error("SecurityError: opaque origin") }
  const sandbox = {
    console,
    document,
    Date,
    Object,
    Array,
    JSON,
    Promise,
    String,
    Number,
    Math,
    WeakMap,
  }
  Object.defineProperty(sandbox, "localStorage", { get: refuseStorage })
  Object.defineProperty(sandbox, "sessionStorage", { get: refuseStorage })
  if (!noBridge) {
    sandbox.magpie = {
      theme: { lang },
      ready: Promise.resolve({ lang }),
      onTheme(cb) { onTheme = cb },
      options: {
        get() { return failGet ? Promise.reject(new Error("read failed")) : Promise.resolve(current) },
        set(value) {
          if (failSet) return Promise.reject(new Error("write failed"))
          writes.push(value)
          return Promise.resolve(value)
        },
      },
    }
  }
  vm.createContext(sandbox)
  vm.runInContext(i18nSource, sandbox, { filename: "page/i18n.js" })
  vm.runInContext(appSource, sandbox, { filename: "page/app.js" })
  await settle()
  return { document, writes, setLang(value) { onTheme({ lang: value }) } }
}

describe("settings page sandbox & static audit", () => {
  test("ships English HTML, zero inline scripts/styles, zero network or storage calls, and opt-in checkboxes unticked", () => {
    expect(htmlSource).toContain('<html lang="en">')
    const scripts = [...htmlSource.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
    expect(scripts.length).toBeGreaterThan(0)
    for (const [, attrs, body] of scripts) {
      expect(attrs).toMatch(/\bsrc\s*=\s*"[^"]+"/i)
      expect(body.trim()).toBe("")
    }
    expect(htmlSource).not.toMatch(/<style[\s>]/i)
    expect(htmlSource).not.toMatch(/\son[a-z]+\s*=/i)

    // Only Claude Desktop Code is checked by default in index.html
    expect(htmlSource).toMatch(/<input id="targetDesktopCode"[^>]*checked/i)
    for (const id of ["targetClaudeCode", "targetCodex", "targetDsh", "targetDesktopChat", "sanitizeToggle", "shortPromptFallbackToggle"]) {
      const m = new RegExp(`<input id="${id}"[^>]*>`, "i").exec(htmlSource)
      expect(m).not.toBeNull()
      expect(m[0]).not.toMatch(/\bchecked\b/i)
    }

    for (const src of [i18nSource, appSource]) {
      expect(src).not.toMatch(/\bfetch\s*\(/)
      expect(src).not.toMatch(/\bXMLHttpRequest\b/)
      expect(src).not.toMatch(/\bWebSocket\b/)
      expect(src).not.toMatch(/\blocalStorage\b/)
      expect(src).not.toMatch(/\bsessionStorage\b/)
    }

    const opens = (cssSource.match(/\{/g) || []).length
    const closes = (cssSource.match(/\}/g) || []).length
    expect(closes).toBe(opens)
  })
})

describe("settings page interactions", () => {
  test("loads 0.1.0 defaults (desktop code only, sanitize off), preserves unknown keys, and saves edits cleanly", async () => {
    const current = {
      today: "12.3",
      matchers: [{ protocol: "chat", systemIncludes: "Name chat" }],
      customExtra: "keep-me",
    }
    const { document, writes } = await boot({ current })
    expect(document.nodes.settingsFieldset.disabled).toBe(false)
    expect(document.nodes.saveButton.disabled).toBe(true)
    expect(document.nodes.preservedNote.hidden).toBe(false)
    expect(document.nodes.targetDesktopCode.checked).toBe(true)
    expect(document.nodes.targetClaudeCode.checked).toBe(false)
    expect(document.nodes.targetCodex.checked).toBe(false)
    expect(document.nodes.targetDsh.checked).toBe(false)
    expect(document.nodes.targetDesktopChat.checked).toBe(false)
    expect(document.nodes.sanitizeToggle.checked).toBe(false)
    expect(document.nodes.previewTitle1.textContent).toBe("12.3 | 排查丨移动端登录按钮失效")
    expect(document.nodes.previewBranch1.textContent).toBe("claude/mobile-login-button-bug")

    document.nodes.targetCodex.checked = true
    document.nodes.targetCodex.dispatch("change")
    document.nodes.targetDesktopChat.checked = true
    document.nodes.targetDesktopChat.dispatch("change")
    expect(document.nodes.saveButton.disabled).toBe(false)
    expect(document.nodes.formMessage.textContent).toBe("Unsaved changes.")

    const ev = document.nodes.settingsForm.dispatch("submit")
    await settle()
    expect(ev.defaultPrevented).toBe(true)
    expect(writes).toHaveLength(1)
    expect(writes[0].customExtra).toBe("keep-me")
    expect(writes[0].matchers).toEqual(current.matchers)
    expect(writes[0].targets).toEqual(["claude-desktop-code", "codex", "claude-desktop-chat"])
    expect(writes[0].sanitizeResponse).toBe(false)
    expect(document.nodes.formMessage.textContent).toBe("Saved.")
    expect(document.nodes.saveButton.disabled).toBe(true)
  })

  test("switching preset updates preview and drops stale saved examples", async () => {
    const current = {
      today: "12.3",
      examples: [{ description: "old", title: "old" }],
    }
    const { document, writes } = await boot({ current })
    document.nodes["preset-en-dated"].dispatch("click")
    expect(document.nodes.previewBadge.textContent).toBe("en-dated")
    expect(document.nodes.previewTitle1.textContent).toBe("12.3 | Debug: Mobile login button")
    expect(document.nodes.saveButton.disabled).toBe(false)

    document.nodes.saveButton.dispatch("click")
    await settle()
    expect(writes).toHaveLength(1)
    expect(writes[0].preset).toBe("en-dated")
    expect(writes[0].rule).toBe("{date} | {verb}: {topic}")
    expect(writes[0].topicLanguage).toBe("en")
    expect(writes[0].examples).toBeUndefined()
  })

  test("token chip inserts placeholder and branch toggle controls prefix input", async () => {
    const { document } = await boot({ current: { today: "12.3", rule: "{topic}" } })
    document.nodes.chipDate.dispatch("click")
    expect(document.nodes.ruleInput.value).toBe("{topic}{date}")

    document.nodes.branchToggle.checked = false
    document.nodes.branchToggle.dispatch("change")
    expect(document.nodes.branchPrefixInput.disabled).toBe(true)
    expect(document.nodes.previewBranchRow.hidden).toBe(true)
  })

  test("reset defaults restores 0.1.0 defaults (desktop code only, sanitize off) as unsaved", async () => {
    const { document } = await boot({
      current: {
        preset: "compact",
        rule: "[{verb}] {topic}",
        targets: ["claude-desktop-code", "claude-code", "codex", "dsh"],
        sanitizeResponse: true,
        branch: false,
      },
    })
    expect(document.nodes.previewBadge.textContent).toBe("compact")
    document.nodes.resetButton.dispatch("click")
    expect(document.nodes.ruleInput.value).toBe("{date} | {verb}丨{topic}")
    expect(document.nodes.targetDesktopCode.checked).toBe(true)
    expect(document.nodes.targetClaudeCode.checked).toBe(false)
    expect(document.nodes.targetCodex.checked).toBe(false)
    expect(document.nodes.targetDsh.checked).toBe(false)
    expect(document.nodes.sanitizeToggle.checked).toBe(false)
    expect(document.nodes.shortPromptFallbackToggle.checked).toBe(false)
    expect(document.nodes.shortPromptThresholdInput.value).toBe("10")
    expect(document.nodes.shortPromptThresholdInput.disabled).toBe(true)
    expect(document.nodes.branchToggle.checked).toBe(true)
    expect(document.nodes.saveButton.disabled).toBe(false)
    expect(document.nodes.formMessage.textContent).toBe("Reset to defaults (unsaved).")
  })

  test("fails closed when bridge is missing or options.get fails", async () => {
    const missing = await boot({ noBridge: true })
    expect(missing.document.nodes.settingsFieldset.disabled).toBe(true)
    expect(missing.document.nodes.saveButton.disabled).toBe(true)
    expect(missing.document.nodes.formMessage.textContent).toBe("Configuration bridge unavailable; view only.")

    const failed = await boot({ failGet: true })
    expect(failed.document.nodes.settingsFieldset.disabled).toBe(true)
    expect(failed.document.nodes.saveButton.disabled).toBe(true)
    expect(failed.document.nodes.formMessage.textContent).toBe("Could not read settings; reopen the page.")
  })

  test("handles save error gracefully and keeps edits dirty", async () => {
    const { document } = await boot({ current: { today: "12.3" }, failSet: true })
    document.nodes.targetDesktopChat.checked = true
    document.nodes.targetDesktopChat.dispatch("change")
    document.nodes.saveButton.dispatch("click")
    await settle()
    expect(document.nodes.formMessage.textContent).toBe("Could not save. Nothing was written; try again.")
    expect(document.nodes.saveButton.disabled).toBe(false)
  })

  test("follows magpie.theme.lang between EN and ZH while preserving unsaved edits", async () => {
    const { document, setLang } = await boot({ current: { today: "12.3" }, lang: "zh-CN" })
    expect(document.documentElement.lang).toBe("zh-CN")
    expect(document.title).toBe("会话命名")
    expect(document.nodes.saveButton.textContent).toBe("保存更改")
    expect(document.nodes.formMessage.textContent).toBe("已就绪。调整规则后点击保存。")

    document.nodes.targetDesktopChat.checked = true
    document.nodes.targetDesktopChat.dispatch("change")
    expect(document.nodes.formMessage.textContent).toBe("有未保存的更改。")

    setLang("en")
    expect(document.documentElement.lang).toBe("en")
    expect(document.title).toBe("Session Title")
    expect(document.nodes.saveButton.textContent).toBe("Save changes")
    expect(document.nodes.formMessage.textContent).toBe("Unsaved changes.")
    expect(document.nodes.targetDesktopChat.checked).toBe(true)
  })

  test("toggles short-prompt fallback and threshold and saves them", async () => {
    const { document, writes } = await boot({ current: { today: "12.7" } })
    expect(document.nodes.shortPromptFallbackToggle.checked).toBe(false)
    expect(document.nodes.shortPromptThresholdInput.disabled).toBe(true)

    document.nodes.shortPromptFallbackToggle.checked = true
    document.nodes.shortPromptFallbackToggle.dispatch("change")
    expect(document.nodes.shortPromptThresholdInput.disabled).toBe(false)

    document.nodes.shortPromptThresholdInput.value = "12"
    document.nodes.shortPromptThresholdInput.dispatch("input")
    document.nodes.saveButton.dispatch("click")
    await settle()

    expect(writes.length).toBe(1)
    expect(writes[0].shortPromptFallback).toBe(true)
    expect(writes[0].shortPromptThreshold).toBe(12)
  })
})
