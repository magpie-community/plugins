import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import vm from "node:vm"
import { fileURLToPath } from "node:url"
import { pageAuthToken } from "../lib/service.mjs"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const PAGE = path.join(ROOT, "page")
const UI = path.join(ROOT, "ui")
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"))
const pageHtml = fs.readFileSync(path.join(PAGE, "index.html"), "utf8")
const bootSrc = fs.readFileSync(path.join(PAGE, "boot.js"), "utf8")
const uiHtml = fs.readFileSync(path.join(UI, "index.html"), "utf8")
const uiApp = fs.readFileSync(path.join(UI, "app.js"), "utf8")
const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8")

function runBoot({ magpie, href = "http://127.0.0.1:3489/_magpie/plugin/ssh-agents/page/index.html", hostname } = {}) {
  const els = {
    title: { textContent: "" },
    status: { textContent: "" },
    fallback: { hidden: true },
    "service-url": {
      value: "",
      selected: false,
      select() {
        this.selected = true
      },
      onclick: null,
    },
  }
  const replaced = []
  let reloads = 0
  const timers = []
  let onTheme = null
  const loc = new URL(href)
  const sandbox = {
    URL,
    TextEncoder,
    setTimeout: (fn, ms) => {
      timers.push({ fn, ms })
      return timers.length
    },
    location: {
      hostname: hostname ?? loc.hostname,
      href,
      replace: (url) => replaced.push(String(url)),
      reload: () => {
        reloads++
      },
    },
    document: {
      documentElement: { lang: "en" },
      title: "",
      getElementById: (id) => els[id] || null,
    },
  }
  sandbox.window = sandbox
  if (magpie !== undefined) {
    sandbox.magpie = magpie
    sandbox.window.magpie = magpie
  }
  if (magpie && typeof magpie.onTheme !== "function") {
    const original = magpie
    const wrapped = { ...original, onTheme: (fn) => (onTheme = fn) }
    sandbox.magpie = wrapped
    sandbox.window.magpie = wrapped
  }
  vm.runInNewContext(bootSrc, sandbox, { filename: "page/boot.js" })
  return {
    els,
    replaced,
    timers,
    get reloads() {
      return reloads
    },
    sandbox,
    get onTheme() {
      return onTheme
    },
    async flush() {
      await new Promise((resolve) => setTimeout(resolve, 10))
    },
  }
}

describe("page package metadata and PR page rules", () => {
  test("package metadata is complete for the community page listing", () => {
    expect(pkg.type).toBe("module")
    expect(pkg.license).toBe("MIT")
    expect(typeof pkg.description).toBe("string")
    expect(pkg.description.length).toBeGreaterThan(20)
    expect(pkg.keywords).toContain("magpie")
    expect(pkg.keywords).toContain("magpie-plugin")
    expect(pkg.keywords).toContain("magpie-page")
    expect(typeof pkg.main).toBe("string")
    expect(pkg.magpie?.name).toBeTruthy()
    expect(pkg.magpie?.summary?.en).toBeTruthy()
    expect(pkg.magpie?.summary?.zh).toBeTruthy()
    expect(pkg.magpie.summary.zh).toMatch(/SSH/)
    expect(pkg.magpie.page.file).toBe("page/index.html")
    expect(pkg.magpie.page.icon).toBe("page/icon.svg")
    expect(pkg.magpie.page.title).toBe("SSH Agents")
    expect(pkg.magpie.page.titles.zh).toBe("SSH 远端 Agent")
    expect(pkg.magpie.page.titles["zh-TW"]).toBe("SSH 遠端 Agent")
    expect(pkg.magpie.permissions).toEqual(["providers:list"])
    expect(pkg.magpie.page.service).toEqual({ port: 3489, option: "port" })
    expect(pkg.magpie.options.port).toBe(3489)
  })

  test("package identity matches the repository it lives in", () => {
    if (String(pkg.name).startsWith("@magpie-community/")) {
      expect(pkg.name).toBe("@magpie-community/page-ssh-agents")
      expect(pkg.repository).toEqual({
        type: "git",
        url: "git+https://github.com/magpie-community/plugins.git",
        directory: "packages/ssh-agents",
      })
      expect(pkg.homepage).toBe("https://github.com/magpie-community/plugins/tree/main/packages/ssh-agents")
      expect(pkg.bugs).toEqual({ url: "https://github.com/magpie-community/plugins/issues" })
      expect(pkg.engines.magpie).toBeTruthy()
    } else {
      expect(pkg.name).toBe("magpie-ssh-agents")
      expect(pkg.repository.url).toContain("nlroel/magpie-ssh-agents")
      expect(pkg.engines.magpie).toBeTruthy()
    }
  })

  test("every runtime file ships and documentation files exist", () => {
    for (const entry of ["index.mjs", "lib", "page", "ui", "README.md", "LICENSE", "THIRD_PARTY_NOTICES.md"]) {
      expect(pkg.files).toContain(entry)
      expect(fs.existsSync(path.join(ROOT, entry))).toBe(true)
    }
    const notices = fs.readFileSync(path.join(ROOT, "THIRD_PARTY_NOTICES.md"), "utf8")
    expect(notices).toMatch(/yetone\/magpie/)
    expect(notices).toMatch(/MIT License/)
    expect(readme).toContain("## English")
    expect(readme).toContain("## 中文说明")
    expect(readme).toContain("magpie plugin add .")
    expect(readme).toContain("gatewayKey")
    expect(readme).toContain("THIRD_PARTY_NOTICES.md")
    expect(readme).toMatch(/What it reads and writes/)
    expect(readme).not.toContain("�")
  })

  test("host service port matches the page service and launcher defaults", () => {
    expect(bootSrc).toMatch(/config\.port\s*\?\?\s*3489/)
    expect(fs.readFileSync(path.join(ROOT, "lib", "service.mjs"), "utf8")).toMatch(/MAGPIE_SSH_AGENTS_PORT\s*\?\?\s*3489/)
  })

  test("the sandboxed page has no inline scripts, inline handlers or remote assets", () => {
    expect(pageHtml).toContain('<script src="_magpie/bridge.js"></script>')
    expect(pageHtml).toContain('<script src="boot.js"></script>')
    expect(pageHtml).not.toMatch(/type\s*=\s*["']module["']/i)
    expect(pageHtml).not.toMatch(/\son[a-z]+\s*=\s*["']/i)
    const scripts = [...pageHtml.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
    expect(scripts.length).toBe(2)
    for (const [, attrs, body] of scripts) {
      expect(attrs).toMatch(/\ssrc\s*=/)
      expect(body.trim()).toBe("")
    }
    for (const [, ref] of pageHtml.matchAll(/(?:src|href)\s*=\s*"([^"]+)"/g)) {
      if (ref.startsWith("_magpie/")) continue
      expect(ref).not.toMatch(/^(?:[a-z]+:|\/|\.\.)/i)
      expect(fs.existsSync(path.join(PAGE, ref))).toBe(true)
    }
    expect(fs.readFileSync(path.join(PAGE, "icon.svg"), "utf8")).toContain("<svg")
  })

  test("page scripts read no undeclared permissions and reach no network", () => {
    expect(pkg.magpie.permissions).toEqual(["providers:list"])
    for (const file of fs.readdirSync(PAGE).filter((f) => f.endsWith(".js"))) {
      const src = fs.readFileSync(path.join(PAGE, file), "utf8")
      expect(src).not.toMatch(/\bmagpie\s*\??\.\s*read\s*\(/)
      expect(src).not.toMatch(/\b(fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts|window\.open)\b/)
      for (const [raw] of src.matchAll(/https?:\/\/[^\s"'`]+/g)) {
        expect(raw.startsWith("http://127.0.0.1:")).toBe(true)
      }
    }
    expect(bootSrc).toMatch(/location\.replace\(/)
    expect(bootSrc).toMatch(/window\.magpie\?\.service/)
    expect(bootSrc).toMatch(/window\.magpie\?\.options\?\.get\?\.\(\)/)
  })

  test("launcher asks for the gatewayKey option before opening the UI", async () => {
    const ctx = runBoot({
      magpie: {
        ready: Promise.resolve({ dark: false, lang: "zh-CN" }),
        options: { get: async () => ({}) },
      },
    })
    await ctx.flush()
    expect(ctx.replaced).toEqual([])
    expect(ctx.els.status.textContent).toContain("gatewayKey")
    expect(ctx.sandbox.document.title).toBe("SSH 远端 Agent")
  })

  test("launcher creates pageKey through Magpie options.set and reloads the hosted page", async () => {
    let saved = null
    const ctx = runBoot({
      magpie: {
        ready: Promise.resolve({ dark: false, lang: "en" }),
        options: {
          get: async () => ({ port: 3489 }),
          set: async (opts) => {
            saved = opts
            return opts
          },
        },
      },
    })
    await ctx.flush()
    expect(saved).toMatchObject({ port: 3489 })
    expect(saved.pageKey).toMatch(/^[a-f0-9]{48}$/)
    expect(ctx.reloads).toBe(1)
    expect(ctx.replaced).toEqual([])
  })

  test("launcher defaults to 127.0.0.1:3489 with a page capability derived from gatewayKey", async () => {
    const ctx = runBoot({
      magpie: {
        ready: Promise.resolve(undefined),
        options: { get: async () => ({ gatewayKey: "sk-page" }) },
      },
    })
    await ctx.flush()
    expect(ctx.replaced).toHaveLength(1)
    const url = new URL(ctx.replaced[0])
    expect(url.origin).toBe("http://127.0.0.1:3489")
    expect(url.pathname).toBe("/setup")
    expect(url.searchParams.get("t")).toBe(pageAuthToken("sk-page"))
    expect(url.searchParams.get("uiOrigin")).toBeNull()
    expect(ctx.sandbox.document.title).toBe("SSH Agents")
    expect(ctx.sandbox.document.documentElement.lang).toBe("en")
    expect(ctx.els.title.textContent).toBe("SSH Agents")
  })

  test("launcher honors port, dark/light theme and language from Magpie", async () => {
    const ctx = runBoot({
      magpie: {
        ready: Promise.resolve({ dark: true, lang: "zh-CN" }),
        options: { get: async () => ({ port: 4123, gatewayKey: "sk-page" }) },
      },
    })
    await ctx.flush()
    expect(ctx.replaced).toHaveLength(1)
    const url = new URL(ctx.replaced[0])
    expect(url.origin).toBe("http://127.0.0.1:4123")
    expect(url.searchParams.get("t")).toBe(pageAuthToken("sk-page"))
    expect(url.searchParams.get("uiOrigin")).toBeNull()
    expect(url.searchParams.get("theme")).toBe("dark")
    expect(url.searchParams.get("lang")).toBe("zh-CN")
    expect(ctx.sandbox.document.title).toBe("SSH 远端 Agent")
    expect(ctx.sandbox.document.documentElement.lang).toBe("zh-CN")
    expect(ctx.els.status.textContent).toBe("正在连接 SSH 远端 Agent…")
  })

  test("launcher supports traditional Chinese and theme updates from Magpie", async () => {
    const ctx = runBoot({
      magpie: {
        ready: Promise.resolve({ dark: false, lang: "zh-TW" }),
        options: { get: async () => ({ gatewayKey: "sk-page" }) },
      },
    })
    await ctx.flush()
    const url = new URL(ctx.replaced[0])
    expect(url.searchParams.get("theme")).toBe("light")
    expect(url.searchParams.get("lang")).toBe("zh-TW")
    expect(ctx.sandbox.document.title).toBe("SSH 遠端 Agent")
    expect(ctx.els.status.textContent).toBe("正在連線到 SSH 遠端 Agent…")
    expect(typeof ctx.onTheme).toBe("function")
    ctx.onTheme({ dark: true, lang: "en-US" })
    expect(ctx.sandbox.document.title).toBe("SSH Agents")
    expect(ctx.els.status.textContent).toBe("Connecting to SSH Agents…")
  })

  test("launcher prefers window.magpie.service for Magpie web", async () => {
    const ctx = runBoot({
      href: "https://magpie.example/_magpie/plugin/abc/page/index.html",
      magpie: {
        ready: Promise.resolve({ dark: true, lang: "en" }),
        options: { get: async () => ({ port: 4123, gatewayKey: "sk-page" }) },
        service: "/_magpie/plugin/abc/_magpie/service/",
      },
    })
    await ctx.flush()
    expect(ctx.replaced).toHaveLength(1)
    const url = new URL(ctx.replaced[0])
    expect(url.origin).toBe("https://magpie.example")
    expect(url.pathname).toBe("/_magpie/plugin/abc/_magpie/service/setup")
    expect(url.searchParams.get("t")).toBe(pageAuthToken("sk-page"))
    expect(url.searchParams.get("theme")).toBe("dark")
    expect(url.searchParams.get("lang")).toBe("en")
  })

  test("launcher refuses remote hostnames without a Magpie service URL", async () => {
    const ctx = runBoot({
      href: "https://magpie.example/_magpie/plugin/abc/page/index.html",
      magpie: {
        ready: Promise.resolve({ dark: true, lang: "zh-CN" }),
        options: { get: async () => ({ gatewayKey: "sk-page" }) },
      },
    })
    await ctx.flush()
    expect(ctx.replaced).toEqual([])
    expect(ctx.els.status.textContent).toBe("请在运行插件的电脑上通过 Magpie 打开此页面。")
  })

  test("launcher rejects invalid configured ports and reports the error", async () => {
    for (const port of [0, 70000, "abc", 1.5]) {
      const ctx = runBoot({
        magpie: {
          ready: Promise.resolve({ dark: false, lang: "en" }),
          options: { get: async () => ({ port, gatewayKey: "sk-page" }) },
        },
      })
      await ctx.flush()
      expect(ctx.replaced).toEqual([])
      expect(ctx.els.status.textContent).toContain("Invalid SSH Agents service port.")
    }
  })

  test("local fallback shows the copyable service URL after four seconds", async () => {
    const ctx = runBoot({
      magpie: {
        ready: Promise.resolve(undefined),
        options: { get: async () => ({ gatewayKey: "sk-page" }) },
      },
    })
    await ctx.flush()
    expect(ctx.timers).toHaveLength(1)
    expect(ctx.timers[0].ms).toBe(4000)
    ctx.timers[0].fn()
    expect(ctx.els.status.textContent).toBe("If the page does not open, copy this address into a browser on this computer:")
    expect(ctx.els.fallback.hidden).toBe(false)
    expect(ctx.els["service-url"].value).toBe("http://127.0.0.1:3489/")
    expect(typeof ctx.els["service-url"].onclick).toBe("function")
    ctx.els["service-url"].onclick()
    expect(ctx.els["service-url"].selected).toBe(true)
  })
})

describe("host-served UI static safety", () => {
  test("ui/index.html loads only local classic scripts and styles", () => {
    expect(uiHtml).not.toMatch(/type\s*=\s*["']module["']/i)
    expect(uiHtml).not.toMatch(/\son[a-z]+\s*=\s*["']/i)
    const scripts = [...uiHtml.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
    expect(scripts.length).toBe(1)
    expect(scripts[0][1]).toMatch(/\ssrc\s*=\s*"\.\/app\.js"/)
    expect(scripts[0][2].trim()).toBe("")
    for (const [, ref] of uiHtml.matchAll(/(?:src|href)\s*=\s*"([^"]+)"/g)) {
      expect(ref).not.toMatch(/^(?:[a-z]+:|\/\/|\/|\.\.)/i)
      expect(fs.existsSync(path.join(UI, ref.replace(/^\.\//, "")))).toBe(true)
    }
  })

  test("ui/app.js authenticates every API call with the injected token and calls only local API paths", () => {
    expect(uiApp).toContain('"x-magpie-ssh-token": CFG.token')
    expect(uiApp).toContain('"x-magpie-lang": state.lang || "zh"')
    // provider icons come from Magpie's own library through the declared read
    expect(uiApp).toContain('magpie.read("providers:list")')
    // the page shows only key availability and rotation, never key text
    expect(uiApp).not.toContain("key.masked")
    expect(uiApp).not.toContain("key-mask")
    expect(uiApp.match(/\bfetch\s*\(/g)).toHaveLength(1)
    expect(uiApp).not.toMatch(/XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts/)
    expect(uiApp).not.toMatch(/window\.open/)
    for (const [, raw] of uiApp.matchAll(/\bapi\(\s*"([^"]+)"/g)) {
      expect(raw.startsWith("api/")).toBe(true)
      expect(raw).not.toContain("://")
      expect(raw).not.toContain("..")
    }
    for (const [raw] of uiApp.matchAll(/https?:\/\/[^\s"'`)]+/g)) {
      expect(raw).toBe("http://192.168.1.10:3425")
    }
  })

  test("sidebar icons exist for every exposed agent kind and bridge asset is present", () => {
    expect(fs.existsSync(path.join(ROOT, "assets"))).toBe(false)
    expect(fs.existsSync(path.join(UI, "icons"))).toBe(false)
    for (const marker of ["claude", "codex", "opencode", "grok", "dsh"]) {
      expect(uiApp.includes(`${marker}:`) || uiApp.includes(`{ viewBox: "`)).toBe(true)
    }
    expect(fs.existsSync(path.join(UI, "bridge.js"))).toBe(true)
    expect(fs.existsSync(path.join(UI, "style.css"))).toBe(true)
    expect(fs.existsSync(path.join(UI, "icon.svg"))).toBe(true)
    expect(fs.existsSync(path.join(UI, "setup.html"))).toBe(true)
    expect(fs.existsSync(path.join(UI, "setup.js"))).toBe(true)
    const setupJs = fs.readFileSync(path.join(UI, "setup.js"), "utf8")
    expect(setupJs).toContain('api("api/setup/status")')
    expect(setupJs.match(/\bfetch\s*\(/g)).toHaveLength(1)
    expect(setupJs).not.toMatch(/XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts|window\.open/)
    // Magpie hosts plugin pages in an iframe without allow-forms: the setup
    // page must not depend on native form submission to add a server.
    expect(setupJs).toContain('data-action="add-server"')
    expect(setupJs).not.toContain('type="submit"')
    expect(setupJs).not.toMatch(/<form\b/)
    for (const [raw] of setupJs.matchAll(/https?:\/\/[^\s"'`)]+/g)) expect(raw).toBe("http://192.168.1.10:3425")
  })

  test("model list carries Magpie's vendor knowledge and embedded maker logos", () => {
    for (const icon of ["claude-color", "openai", "gemini-color", "deepseek-color", "xai", "qwen-color", "kimi", "zhipu-color", "minimax-color", "mistral-color", "mimocode", "stepfun"]) {
      expect(uiApp.includes(`${icon}:`) || uiApp.includes(`"${icon}"`)).toBe(true)
    }
    expect(uiApp).toContain("data:image/svg+xml;base64,")
    for (const marker of ["const MAKERS", "const BY_FAMILY", "function modelMaker", "function visGroups", "function popLay", "function relayoutOpenPopover", "const MONO_SVG", "const COLOR_SVG", "function pickerLay", "function renderPickerRail", "function pickerScore", "function renderSetupGuide", "api(\"api/ui-state\"", "api(\"api/setup/status\""]) {
      expect(uiApp).toContain(marker)
    }
    expect(uiApp).not.toContain("ROUTING_PROVIDER")
    expect(uiApp).not.toContain("api/providers")
    expect(uiApp).toContain('data-by="maker"')
    expect(uiApp).toContain('data-action="vis-by"')
    expect(uiApp).toContain('data-action="pick-filter"')
    expect(uiApp).toContain('data-action="toggle-favorite"')
    expect(uiApp).toContain('class="picker-rail"')
  })
})
