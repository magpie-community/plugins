// Runs a page's own scripts the way a frame in magpie would, without a
// browser: a document where every element is a stand-in that takes any
// property and any call, a location that records where the page sends
// itself, and storage that throws as it does in magpie's sandboxed frame
// (an opaque origin). A test hands it a fetch, presses buttons by id and
// reads what the page did. Used by the pages' token tests (plugins#1813).
import vm from "node:vm"

const EMPTY = new Set(["firstChild", "lastChild", "firstElementChild", "lastElementChild", "nextSibling", "previousSibling", "nextElementSibling", "previousElementSibling", "offsetParent"])

export function openPage({ url, scripts, meta = {}, fetch, globals = {} }) {
  const here = new URL(url)
  const replaced = []
  const assigned = []
  let reloads = 0
  // the page's requests still waiting for an answer
  let inflight = 0
  const errors = []
  const handlers = new Map()
  const elements = new Map()
  const on = (name, type, fn) => {
    if (typeof fn !== "function") return
    const key = `${name}:${type}`
    if (!handlers.has(key)) handlers.set(key, [])
    handlers.get(key).push(fn)
  }
  const stub = (name) => {
    const own = new Map()
    return new Proxy(function () {}, {
      get(_, key) {
        if (key === Symbol.iterator) return function* () {}
        if (key === Symbol.toPrimitive) return () => ""
        if (key === "then") return undefined
        if (own.has(key)) return own.get(key)
        if (key === "addEventListener") return (type, fn) => on(name, type, fn)
        if (key === "length" || key === "childElementCount") return 0
        // an empty element: a page's "while (box.firstChild) remove it" ends
        if (EMPTY.has(key)) return null
        const child = stub(`${name}.${String(key)}`)
        own.set(key, child)
        return child
      },
      set(_, key, value) {
        own.set(key, value)
        if (typeof key === "string" && key.startsWith("on")) on(name, key.slice(2), value)
        return true
      },
      apply: () => stub(`${name}()`),
      construct: () => stub(`new ${name}`),
    })
  }
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, stub(`#${id}`))
    return elements.get(id)
  }
  const metaTag = (name) =>
    name in meta ? { content: meta[name], getAttribute: (a) => (a === "content" ? meta[name] : null) } : null
  const select = (selector) => {
    const m = /^meta\[name=["']?([^"'\]]+)["']?\]$/.exec(String(selector))
    if (m) return metaTag(m[1])
    const id = /^#([\w-]+)$/.exec(String(selector))
    return id ? element(id[1]) : stub(selector)
  }
  const document = stub("document")
  Object.assign(document, {
    hidden: false,
    visibilityState: "visible",
    readyState: "complete",
    baseURI: here.href,
    getElementById: element,
    querySelector: select,
    querySelectorAll: () => [],
    documentElement: element("<html>"),
    body: element("<body>"),
    head: element("<head>"),
  })
  const location = {
    get href() { return here.href },
    get search() { return here.search },
    get hash() { return here.hash },
    set hash(v) { here.hash = v },
    get pathname() { return here.pathname },
    get origin() { return here.origin },
    get protocol() { return here.protocol },
    get host() { return here.host },
    get hostname() { return here.hostname },
    get port() { return here.port },
    replace(next) { replaced.push(new URL(next, here).href) },
    assign(next) { assigned.push(new URL(next, here).href) },
    reload() { reloads++ },
    toString() { return here.href },
  }
  const refuse = () => {
    throw new DOMException("The operation is insecure.", "SecurityError")
  }
  const storage = { getItem: refuse, setItem: refuse, removeItem: refuse, clear: refuse, key: refuse }
  const timers = { setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {} }
  const ctx = {
    console, URL, URLSearchParams, Response, Request, Headers, AbortController, AbortSignal,
    TextEncoder, TextDecoder, DOMException, Event, EventTarget, structuredClone, queueMicrotask,
    atob, btoa, Intl,
    ...timers,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
    document,
    location,
    history: { state: null, replaceState() {}, pushState() {}, back() {} },
    navigator: { language: "en", languages: ["en"], userAgent: "fake-page", clipboard: stub("clipboard") },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {} }),
    getComputedStyle: () => stub("style"),
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
    MutationObserver: class { observe() {} disconnect() {} },
    fetch: async (resource, init) => {
      inflight++
      try {
        return await fetch(new URL(String(resource?.url ?? resource), here).href, init ?? {})
      } finally {
        inflight--
      }
    },
    addEventListener: (type, fn) => on("window", type, fn),
    removeEventListener() {},
    postMessage() {},
    innerWidth: 1200,
    innerHeight: 800,
    devicePixelRatio: 1,
    ...globals,
  }
  Object.defineProperty(ctx, "localStorage", { get: refuse })
  Object.defineProperty(ctx, "sessionStorage", { get: refuse })
  ctx.window = ctx
  ctx.self = ctx
  ctx.parent = ctx
  ctx.top = ctx
  ctx.globalThis = ctx
  vm.createContext(ctx)
  for (const source of scripts) {
    try {
      vm.runInContext(source, ctx)
    } catch (error) {
      errors.push(error)
    }
  }
  // Lets what the page started run out: its promise chains, and each request
  // it is waiting on, however long the service takes to answer.
  const idle = async () => {
    const end = Date.now() + 15000
    while (Date.now() < end) {
      await settle()
      if (inflight === 0) {
        await settle()
        if (inflight === 0) return
      } else await new Promise((resolve) => setTimeout(resolve, 5))
    }
  }
  return {
    ctx,
    replaced,
    assigned,
    errors,
    get reloads() { return reloads },
    element,
    // Runs the element's handlers and waits until they are done or the page
    // sends itself somewhere: a page that reloads leaves its call pending.
    async fire(id, type = "click", event = {}) {
      const runs = []
      for (const fn of handlers.get(`#${id}:${type}`) || []) {
        try {
          runs.push(Promise.resolve(fn({ type, preventDefault() {}, stopPropagation() {}, target: element(id), currentTarget: element(id), ...event })).catch((error) => errors.push(error)))
        } catch (error) {
          errors.push(error)
        }
      }
      await this.until(Promise.all(runs))
    },
    // Waits for `work`, or for the page to send itself somewhere, whichever
    // comes first, then lets what follows run out. Work still pending with no
    // request of the page's in flight waits on nothing (a page that is going
    // away leaves its call pending), so that ends the wait too.
    async until(work) {
      const moves = () => replaced.length + assigned.length + reloads
      const before = moves()
      let done = false
      Promise.resolve(work).then(() => { done = true }, () => { done = true })
      const end = Date.now() + 15000
      while (!done && moves() === before && Date.now() < end) {
        if (inflight === 0) {
          await settle()
          if (!done && inflight === 0) break
        } else await new Promise((resolve) => setTimeout(resolve, 5))
      }
      await idle()
    },
    settle: idle,
  }
}

// Lets the page's promise chains run out: each fetch the page makes is
// answered at once, so a few turns of the event loop are enough.
export async function settle(turns = 30) {
  for (let i = 0; i < turns; i++) await new Promise((resolve) => setImmediate(resolve))
}

// A fetch for a service whose token changes: requests to /api/ answer as
// the service does when the token is wrong, otherwise with ok(). `token`
// is read on every request, so a test can turn the service over.
export function tokenService({ header, refuse, ok, documents = () => null }) {
  const service = { token: "A", calls: [], api: 0 }
  service.fetch = async (url, init = {}) => {
    const u = new URL(url)
    const headers = new Headers(init.headers || {})
    service.calls.push({ url: u.href, token: headers.get(header) })
    const doc = documents(u)
    if (doc) return doc
    service.api++
    const got = header === "authorization" ? String(headers.get(header) || "").replace(/^Bearer /, "") : headers.get(header)
    if (got !== service.token) return refuse()
    return ok(u, init)
  }
  return service
}
