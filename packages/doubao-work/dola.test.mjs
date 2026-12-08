// Dola Work is a provider of the same package as 豆包工作, and these are the
// things that differ: its app, its site, its data dir and env vars, its
// English mode label, and the endpoints it does not serve. The shared driver
// is covered by doubao-work.test.mjs.
import { test, expect } from "bun:test"
import vm from "node:vm"
import { DOLA, Doubao, PROVIDERS, choose, dataDir, hintsWin, isChat, isChatOf, local, owns, CLOUD, EFFORT, STATE, LIST, QUOTA, ALICE } from "./doubao.mjs"
import { _internal as I, DolaWorkProvider } from "./index.mjs"

// withEnv runs fn with the given environment, putting every key back after.
function withEnv(vars, fn) {
  const old = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]))
  try {
    for (const [k, v] of Object.entries(vars)) v === undefined ? delete process.env[k] : (process.env[k] = v)
    return fn()
  } finally {
    for (const [k, v] of Object.entries(old)) v === undefined ? delete process.env[k] : (process.env[k] = v)
  }
}

// ---- the provider table -------------------------------------------------

test("Dola is a provider of its own: one app, its own data dir and site", () => {
  expect(PROVIDERS["dola-work"].apps).toEqual([DOLA])
  expect(PROVIDERS["doubao-work"].apps).not.toContain(DOLA)
  expect(PROVIDERS["dola-work"].dataDir).toBe("magpie-dola-work")
  expect(PROVIDERS["doubao-work"].dataDir).toBe("magpie-doubao-work")
  expect(PROVIDERS["dola-work"].name).toBe("Dola Work")
  expect(dataDir("darwin", "/Users/u", "dola-work")).toBe("/Users/u/Library/Application Support/magpie-dola-work")
  expect(dataDir("darwin", "/Users/u")).toBe("/Users/u/Library/Application Support/magpie-doubao-work")
  expect(dataDir("win32", "C:\\Users\\u", "dola-work")).toBe("C:\\Users\\u\\AppData\\Local\\magpie-dola-work")
})

test("DOLA_WORK_HOME is Dola's own: DOUBAO_WORK_HOME cannot move it, nor the other way", () =>
  withEnv({ DOLA_WORK_HOME: undefined, DOUBAO_WORK_HOME: undefined }, () => {
    process.env.DOUBAO_WORK_HOME = "/doubao-home"
    expect(dataDir("darwin", "/Users/u", "dola-work")).toBe("/Users/u/Library/Application Support/magpie-dola-work")
    process.env.DOLA_WORK_HOME = "/dola-home"
    expect(dataDir("darwin", "/Users/u", "dola-work")).toBe("/dola-home")
    expect(dataDir("darwin", "/Users/u", "doubao-work")).toBe("/doubao-home")
  }))

test("DOUBAO_WORK_APP cannot make Dola drive Doubao, nor the other way", () =>
  withEnv({ DOLA_WORK_APP: undefined, DOUBAO_WORK_APP: undefined }, () => {
    process.env.DOUBAO_WORK_APP = "/Applications/DoubaoWork.app/Contents/MacOS/DoubaoWork"
    expect(choose("darwin", "/Users/u", () => false).app.name).toBe("豆包工作")
    const dola = choose("darwin", "/Users/u", () => false, () => [], "dola-work")
    expect(dola.app.name).toBe("Dola")
    expect(dola.binary).toBe("/Applications/Cici.app/Contents/MacOS/Cici")
    process.env.DOLA_WORK_APP = "/Applications/Cici.app/Contents/MacOS/Cici"
    expect(choose("darwin", "/Users/u", () => false, () => [], "dola-work").binary).toBe("/Applications/Cici.app/Contents/MacOS/Cici")
    // and Dola's variable says nothing about 豆包工作
    expect(choose("darwin", "/Users/u", () => false, (p) => (p === "doubao-work" ? [] : [])).app.name).toBe("豆包工作")
  }))

test("Windows is searched for Cici for Dola, and for Doubao never", () => {
  const script = (provider) => {
    let out = ""
    hintsWin(provider, (cmd, args) => ((out = args[args.length - 1]), "[]"))
    return out
  }
  const dola = script("dola-work")
  expect(dola).toContain("Cici.exe")
  expect(dola).not.toContain("Doubao")
  const doubao = script("doubao-work")
  expect(doubao).toContain("DoubaoWork.exe")
  expect(doubao).not.toContain("Cici")
})

test("the two windows are told apart by their own scheme", () => {
  expect(isChatOf("dola-work", "dola://dola-chat/chat/")).toBe(true)
  expect(isChatOf("doubao-work", "dola://dola-chat/chat/")).toBe(false)
  expect(isChatOf("dola-work", "doubao://doubao-chat/chat")).toBe(false)
  expect(isChat("dola://dola-chat/chat/")).toBe(true)
  expect(isChat("doubaowork://doubaowork-chat/chat")).toBe(true)
  expect(owns([{ url: "doubao://doubao-chat/chat" }], "dola-work")).toBe(false)
  expect(owns([{ url: "dola://dola-chat/chat" }], "dola-work")).toBe(true)
})

// ---- one driver, one window each ---------------------------------------

// pagesOf is a fake DevTools list and the openPage a driver is given: it
// says which targets the driver's own match takes, and gives back the one
// that matched (a driver whose match takes none has no window, and says so).
function pagesOf(urls) {
  const pages = urls.map((url) => ({ url }))
  const page = { closed: false }
  const opened = []
  const openPage = async (port, match) => {
    opened.push(pages.map((p) => match(p)))
    return pages.some((p) => match(p)) ? page : null
  }
  return { opened, openPage, page }
}

test("a Dola driver takes Dola's window and leaves a 豆包 one alone", async () => {
  const { opened, openPage, page } = pagesOf(["doubao://doubao-chat/chat", "dola://dola-chat/chat", "https://www.dola.com/chat"])
  const d = new Doubao({ provider: "dola-work", app: { start: async () => 9000, dataDir: "" }, openPage })
  expect(await d.connect()).toBe(page)
  expect(opened[0]).toEqual([false, true, false])
})

test("and a 豆包工作 driver takes its own window, not Dola's", async () => {
  const { opened, openPage, page } = pagesOf(["dola://dola-chat/chat", "doubaowork://doubaowork-chat/chat", "doubao://doubao-chat/chat"])
  const d = new Doubao({ app: { start: async () => 9000, dataDir: "" }, openPage })
  expect(await d.connect()).toBe(page)
  expect(opened[0]).toEqual([false, true, true])
  // a window of the other provider alone is no window: the plugin says so
  const only = pagesOf(["dola://dola-chat/chat"])
  const other = new Doubao({ app: { start: async () => 9000, dataDir: "" }, openPage: only.openPage })
  await expect(other.connect()).rejects.toMatchObject({ code: "doubao_no_window" })
})

test("each provider's own copy of the app owns only its own window", () => {
  // the App a provider picks is given its own match: a Dola window counts
  // as this copy's, 豆包's does not, and the other way round
  const dola = new Doubao({ provider: "dola-work", pick: () => ({ binary: "/Applications/Cici.app/Contents/MacOS/Cici", dataDir: "/tmp/dola-work" }) })
  expect(dola.app.owns([{ url: "dola://dola-chat/chat" }])).toBe(true)
  expect(dola.app.owns([{ url: "doubao://doubao-chat/chat" }])).toBe(false)
  const work = new Doubao({ provider: "doubao-work", pick: () => ({ binary: "/Applications/DoubaoWork.app/Contents/MacOS/DoubaoWork", dataDir: "/tmp/doubao-work" }) })
  expect(work.app.owns([{ url: "doubaowork://doubaowork-chat/chat" }])).toBe(true)
  expect(work.app.owns([{ url: "dola://dola-chat/chat" }])).toBe(false)
})

test("the app is picked on first use, not when the provider is created", () => {
  // loading the plugin reads the list (config, models): an app the user
  // never asked for is not looked up in the system for that
  let asked = 0
  const d = new Doubao({ provider: "dola-work", pick: () => (asked++, { binary: "/Applications/Cici.app/Contents/MacOS/Cici", dataDir: "/tmp/dola-work" }) })
  expect(asked).toBe(0)
  d.modelList()
  expect(asked).toBe(0)
  expect(d.app.binary).toBe("/Applications/Cici.app/Contents/MacOS/Cici")
  expect(asked).toBe(1)
  // once is enough: the app is kept for every later use
  expect(d.app.dataDir).toBe("/tmp/dola-work")
  expect(asked).toBe(1)
})

// ---- the page -----------------------------------------------------------

// fakeModeDom is the mode button and its menu as CLOUD presses them: the
// button reads labels in turn until the cloud label is picked.
function fakeModeDom({ labels, cloud }) {
  let reads = 0, open = false, picked = false
  const button = {
    isConnected: true,
    get innerText() { return picked ? cloud : labels[Math.min(reads++, labels.length - 1)] },
    dispatchEvent(e) { if (e.type === "pointerdown") open = true },
  }
  const item = (t) => ({ innerText: t, dispatchEvent(e) { if (e.type === "pointerdown" && open && t === cloud) { picked = true; open = false } } })
  const items = [item("本地电脑"), item(cloud)]
  const all = { "[data-testid=chat_input_action_mode]": [button], "[role=menuitem]": items }
  const document = {
    querySelectorAll: (s) => (s === "[role=menuitem]" && !open ? [] : all[s] ?? []),
    querySelector: (s) => (s === "[role=menuitem]" && !open ? null : all[s]?.[0] ?? null),
    body: {},
  }
  class MouseEvent { constructor(type) { this.type = type } }
  const run = (expr) =>
    vm.runInNewContext(expr, {
      document, window: {}, MouseEvent, PointerEvent: MouseEvent, setTimeout, Promise, JSON, String, Object, Set, Array,
      location: { origin: "https://www.dola.com", href: "https://www.dola.com/chat/" },
      performance: { getEntriesByType: () => [] }, localStorage: { getItem: () => null },
    })
  return { run, picked: () => picked }
}

test("Dola's English mode label is the cloud too, and its English menu item is pressed", async () => {
  const dom = fakeModeDom({ labels: ["Local Computer"], cloud: "Cloud Computer" })
  expect(await dom.run(CLOUD)).toBe("")
  expect(dom.picked()).toBe(true)
  // a task already on Cloud Computer is left alone
  const there = fakeModeDom({ labels: ["Cloud Computer"], cloud: "Cloud Computer" })
  expect(await there.run(CLOUD)).toBe("")
  expect(there.picked()).toBe(false)
})

test("a task on Dola's Local Computer is this computer, on Cloud Computer it is not", () => {
  expect(local("Local Computer")).toBe(true)
  expect(local("Cloud Computer")).toBe(false)
  expect(local("本地电脑")).toBe(true)
  expect(local("云电脑")).toBe(false)
  expect(local("")).toBe(false)
})

// stateDom is the sidebar STATE reads: its bottom row and the buttons in it.
function stateDom(bottom, buttons) {
  const sb = { innerText: bottom, querySelectorAll: () => buttons.map((t) => ({ innerText: t })) }
  const document = {
    querySelector: (s) => (s === "[data-testid=sidebar_bottom]" ? sb : s === ".ProseMirror" ? { editor: {} } : null),
    querySelectorAll: () => [],
  }
  return (expr) =>
    vm.runInNewContext(expr, {
      document, window: {}, MouseEvent: class {}, setTimeout, Promise, JSON, String, Object, Set, Array,
      location: { origin: "https://www.dola.com", href: "https://www.dola.com/chat/" },
      performance: { getEntriesByType: () => [] }, localStorage: { getItem: () => null },
    })
}

test("an English sidebar is read too: Sign in is signed out, a name is signed in", async () => {
  expect(await stateDom("Sign in", ["Sign in"])(STATE)).toMatchObject({ signedIn: false })
  expect(await stateDom("Hunk\nFree", ["Settings"])(STATE)).toMatchObject({ signedIn: true, name: "Hunk" })
})

// effortDom is the model button and its 推理强度/reasoning submenu, in either
// language: pressing the row opens the level menu, pressing a level sets it.
function effortDom({ shows, levels }) {
  let opened = false
  const button = { innerText: shows.join("\n"), dispatchEvent() {} }
  const row = { innerText: "Reasoning\n", getAttribute: (k) => (k === "aria-haspopup" ? "menu" : null), dispatchEvent() { opened = true } }
  const items = levels.map((l) => ({ innerText: l, dispatchEvent(e) { if (e.type === "pointerdown") button.innerText = l } }))
  const menu = { contains: () => false, querySelectorAll: (s) => (s === "[role=menuitem]" ? items : []) }
  const document = {
    querySelector: (s) => (s === "[data-testid=chat_input_action_model]" ? button : null),
    querySelectorAll: (s) => (s === "[role=menu] [role=menuitem]" ? [row] : s === "[role=menu]" ? (opened ? [menu] : []) : []),
    body: { dispatchEvent() {} },
  }
  return (expr) =>
    vm.runInNewContext(expr, {
      document, window: {}, MouseEvent: class { constructor(t) { this.type = t } }, PointerEvent: class { constructor(t) { this.type = t } }, KeyboardEvent: class { constructor(t) { this.type = t } },
      setTimeout, Promise, JSON, String, Object, Set, Array,
      performance: { getEntriesByType: () => [] }, localStorage: { getItem: () => null }, location: { origin: "https://www.dola.com", href: "https://www.dola.com/chat/" },
    })
}

test("a level Dola's English window names is read and set as well", async () => {
  // High is where the button already is: nothing is pressed
  const there = effortDom({ shows: ["High"], levels: ["Low", "High"] })
  expect(await there(EFFORT("高"))).toBe("")
  // Low is not: its English row is pressed, and the button reads it back
  const alone = effortDom({ shows: ["High"], levels: ["Low", "High"] })
  expect(await alone(EFFORT("低"))).toBe("")
})


// ---- the site -----------------------------------------------------------

test("a page's own calls go to the provider's site, not to the page's", () => {
  // the page runs on the app's own scheme (dola://dola-chat/chat), where
  // location.origin is null: the site has to be the provider's own
  expect(PROVIDERS["dola-work"].site).toBe("https://www.dola.com")
  expect(PROVIDERS["doubao-work"].site).toBe("https://www.doubao.com")
  expect(LIST("https://www.dola.com")).toContain('const SITE = "https://www.dola.com"')
  expect(LIST("https://www.dola.com")).toContain("brief_list")
  expect(QUOTA("https://www.dola.com")).toContain("quota/summary")
  expect(ALICE("/alice/ug/campaign/landing/get", {}, "https://www.dola.com")).toContain('const SITE = "https://www.dola.com"')
  // and the default is 豆包工作's own site
  expect(LIST()).toContain('const SITE = "https://www.doubao.com"')
})

// ---- the plugin ---------------------------------------------------------

test("a Dola 404 allowance is an account without windows, not a failed read", async () => {
  const p = I.createPlugin({ provider: "dola-work", doubao: { quota: async () => ({ status: 404, body: null }) } })
  expect(await p.auth.usage()).toEqual({ plan: "", windows: [] })
})

test("Dola has no check-in: inactive, and the app is never opened for it", async () => {
  let opened = 0
  const p = I.createPlugin({ provider: "dola-work", doubao: { checkin: async () => ((opened++), {}) } })
  expect(await p.auth.checkin()).toMatchObject({ outcome: "inactive" })
  expect(opened).toBe(0)
})

test("Dola lists its own fallback models, and Seedream drawing is Doubao's alone", async () => {
  const dola = I.createPlugin({ provider: "dola-work", doubao: { modelList: () => PROVIDERS["dola-work"].models } })
  const cfg = {}
  await dola.config(cfg)
  expect(Object.keys(cfg.provider["dola-work"].models)).toContain("dola-2.1-lite")
  expect(Object.keys(cfg.provider["dola-work"].models)).not.toContain("seedream")
  expect(cfg.provider["dola-work"].name).toBe("Dola Work")
  const doubao = I.createPlugin({ doubao: { modelList: () => PROVIDERS["doubao-work"].models } })
  const cfg2 = {}
  await doubao.config(cfg2)
  expect(Object.keys(cfg2.provider["doubao-work"].models)).toContain("seedream")
})

test("one package registers Dola on its own provider id and base URL", async () => {
  const p = await DolaWorkProvider()
  const cfg = {}
  await p.config(cfg)
  expect(Object.keys(cfg.provider)).toEqual(["dola-work"])
  expect(p.auth.provider).toBe("dola-work")
  expect(p.provider.id).toBe("dola-work")
  const loader = await p.auth.loader()
  expect(loader.baseURL).toBe("https://dola-work.invalid/v1")
  expect(p.auth.maxConcurrency).toBe(1)
})

test("Dola's loader takes dola-work/ ids and refuses Doubao's images route", async () => {
  const p = I.createPlugin({
    provider: "dola-work",
    doubao: { modelList: () => ({ auto: { label: "Auto", name: "Auto" } }), ask: async () => ({ text: "ok", reasoning: "" }) },
    newId: () => "call_1",
  })
  const loader = await p.auth.loader()
  const chat = new Request("https://dola-work.invalid/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: "dola-work/auto", messages: [{ role: "user", content: "hi" }] }),
  })
  const ok = await loader.fetch(chat)
  expect(ok.status).toBe(200)
  const images = new Request("https://dola-work.invalid/v1/images/generations", { method: "POST", body: JSON.stringify({ prompt: "x" }) })
  expect((await loader.fetch(images)).status).toBe(404)
})
