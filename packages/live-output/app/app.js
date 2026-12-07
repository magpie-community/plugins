/* Live Output — the page. Plain classic script on purpose: the page lives in
   magpie's opaque-origin sandbox, where module scripts need CORS.

   It holds one EventSource to the local service (/api/stream), which sends the
   whole wall as one JSON frame whenever anything changed. Each conversation
   becomes a card that shows everything it produced — the user's prompt, the
   model's thinking, the answer, and every tool call with its output — and
   follows the newest line: the last line is always the one in view, and the
   top of the text fades out, so a fast model's output reads like a terminal
   rather than jumping around. */
;(function () {
  "use strict"

  // ---------------------------------------------------------------- setup --
  const q = new URLSearchParams(location.search)
  const meta = document.querySelector('meta[name="lo-token"]')
  const TOKEN = meta ? meta.getAttribute("content") : ""
  const rawLang = String(q.get("lang") || navigator.language || "en").toLowerCase()
  const zh = /^zh(?:-|$)/.test(rawLang) && !/^zh-(tw|hk|mo|hant)\b/.test(rawLang)
  const zhTw = /^zh-(tw|hk|mo|hant)\b/.test(rawLang)
  const ja = /^ja(?:-|$)/.test(rawLang)
  const theme = q.get("theme") === "dark" ? "dark" : q.get("theme") === "light" ? "light" : null
  if (theme) document.documentElement.setAttribute("data-theme", theme)

  const L = (en, zhS, zhT, jaS) => (zh ? zhS : zhTw ? zhT || zhS : ja ? jaS || en : en)

  const T = {
    title: L("Live Output", "实时输出", "即時輸出", "ライブ出力"),
    sub: L("Waiting for the first conversation…", "等待第一个对话开始输出…", "等待第一個對話開始輸出…", "最初の会話を待っています…"),
    live: L("live", "进行中", "進行中", "実行中"),
    recent: L("just finished", "刚刚结束", "剛剛結束", "終了直後"),
    all: L("All", "全部", "全部", "すべて"),
    tail: L("Last", "最后", "最後", "末尾"),
    chars: L("chars", "字", "字", "文字"),
    connecting: L("connecting", "连接中", "連線中", "接続中"),
    connected: L("live", "已连接", "已連線", "接続済み"),
    offline: L("offline", "已断开", "已斷線", "切断"),
    emptyTitle: L("No conversation is producing output", "没有对话正在输出", "沒有對話正在輸出", "出力中の会話はありません"),
    emptyBody: L(
      "When an agent writes, its conversation appears here with everything it produces. Start one in OpenCode and it shows up on its own.",
      "有 agent 开始输出时，它的对话会出现在这里，完整显示它产生的全部内容。在 OpenCode 里发一条消息，它自己就会出现。",
      "有 agent 開始輸出時，它的對話會出現在這裡，完整顯示它產生的全部內容。在 OpenCode 裡送一則訊息，它自己就會出現。",
      "エージェントが書き始めると、その会話がここに現れ、生成したすべてを表示します。OpenCode で送信すれば自動で表示されます。"
    ),
    writing: L("writing", "输出中", "輸出中", "出力中"),
    thinking: L("thinking", "思考中", "思考中", "思考中"),
    tool: L("running a tool", "运行工具", "執行工具", "ツール実行中"),
    status: L("status", "状态", "狀態", "状態"),
    waiting: L("starting", "启动中", "啟動中", "開始中"),
    done: L("done", "已完成", "已完成", "完了"),
    error: L("error", "出错", "出錯", "エラー"),
    pause: L("Pause", "暂停", "暫停", "一時停止"),
    resume: L("Resume", "继续", "繼續", "再開"),
    you: L("you", "你", "你", "あなた"),
    thinkingLabel: L("thinking", "思考", "思考", "思考"),
    changed: L("changed", "变动", "變動", "更新"),
    lastChange: L("last change", "最后变动", "最後變動", "最終更新"),
    allText: L("Show everything", "显示全部", "顯示全部", "すべて表示"),
    tailText: L("Only the end of each conversation", "只看每段对话的结尾", "只看每段對話的結尾", "各会話の末尾だけ表示"),
    bannerOffline: L(
      "The local service is not reachable. It may still be starting; retrying.",
      "连不上本地服务。它可能还在启动，正在重试。",
      "連不上本機服務。它可能還在啟動，正在重試。",
      "ローカルサービスに接続できません。起動中かもしれません。再試行しています。"
    ),
    charsN: (n) => L(`${n} chars`, `${n} 字`, `${n} 字`, `${n} 文字`),
    agoS: (n) => L(`${n}s ago`, `${n} 秒前`, `${n} 秒前`, `${n} 秒前`),
    agoM: (n) => L(`${n}m ago`, `${n} 分钟前`, `${n} 分鐘前`, `${n} 分前`),
    agoH: (n) => L(`${n}h ago`, `${n} 小时前`, `${n} 小時前`, `${n} 時間前`),
    justNow: L("just now", "刚刚", "剛剛", "たった今"),
    running: L("running", "运行中", "執行中", "実行中")
  }

  const $ = (id) => document.getElementById(id)
  const el = (tag, cls, text) => {
    const e = document.createElement(tag)
    if (cls) e.className = cls
    if (text !== undefined) e.textContent = text
    return e
  }

  // The icons a card's kind gets: what is being written.
  const ICON = {
    text: '<svg viewBox="0 0 24 24" fill="none"><path d="M5 6.5h14M5 11.5h14M5 16.5h8" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
    reasoning: '<svg viewBox="0 0 24 24" fill="none"><path d="M9.5 18.5a6.5 6.5 0 1 1 5.4-2.9l.1 2.4-2.6-.9a6.4 6.4 0 0 1-2.9 1.4Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M9 10h.01M12 10h.01M15 10h.01" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    tool: '<svg viewBox="0 0 24 24" fill="none"><path d="M14.7 6.3a3.6 3.6 0 0 0 4.7 4.7l-8 8a2.6 2.6 0 0 1-3.7-3.7l8-8Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>',
    user: '<svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="8.5" r="3.4" stroke="currentColor" stroke-width="1.5"/><path d="M5.5 19.5c.9-3.2 3.4-5 6.5-5s5.6 1.8 6.5 5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
    info: '<svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="8.5" stroke="currentColor" stroke-width="1.5"/><path d="M12 11v5M12 7.8v.1" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    error: '<svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="8.5" stroke="currentColor" stroke-width="1.5"/><path d="M12 7.5v5.2M12 16.2v.1" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>'
  }

  // --------------------------------------------------------------- state ---
  const S = {
    wall: null,
    paused: false,
    truncate: 0,
    cards: new Map(), // id → {root, els, lastText, lastSig}
    es: null,
    retry: 0,
    lastFrameAt: 0,
    offline: false,
    pending: null
  }

  // Apply the words once the DOM is there.
  function words() {
    document.documentElement.lang = zh ? "zh-CN" : zhTw ? "zh-TW" : ja ? "ja" : "en"
    document.querySelectorAll("[data-t]").forEach((e) => {
      const v = T[e.dataset.t]
      if (typeof v === "string") e.textContent = v
    })
    const sub = $("sub")
    if (sub && !S.wall) sub.textContent = T.sub
    const trunc = $("truncate")
    if (trunc) trunc.setAttribute("aria-label", T.chars)
    paintTruncate()
    const connText = $("conn-text")
    if (connText && !S.wall) connText.textContent = T.connecting
  }

  function paintTruncate() {
    const all = S.truncate === 0
    const out = $("truncate-n")
    if (out) out.textContent = all ? T.all : String(S.truncate)
    const range = $("truncate")
    if (range) range.value = String(all ? range.max : S.truncate)
    // "Last [all] chars" reads wrong; at the top of the range the words go.
    const pre = $("truncate-pre")
    const post = $("truncate-post")
    if (pre) pre.hidden = all
    if (post) post.hidden = all
    const label = $("truncate-label")
    if (label) label.title = all ? T.allText : T.tailText
  }

  // ------------------------------------------------------------- relative --
  function age(ms) {
    const s = Math.max(0, Math.round(ms / 1000))
    if (s < 1) return T.justNow
    if (s < 60) return T.agoS(s)
    const m = Math.round(s / 60)
    if (m < 60) return T.agoM(m)
    return T.agoH(Math.round(m / 60))
  }

  function phaseLabel(row) {
    const last = row.parts[row.parts.length - 1]
    if (!row.live) {
      if (row.outcome === "failed" || row.parts.some((p) => p.kind === "error")) return { text: T.error, cls: "t-error" }
      return { text: T.done, cls: "t-done" }
    }
    const kind = last ? last.kind : "text"
    // A tool that came back with an error is the thing to notice, not the fact
    // that a tool ran.
    if (kind === "tool" && last.status === "error") return { text: T.error, cls: "t-error" }
    if (kind === "tool") return { text: T.tool, cls: "t-tool" }
    if (kind === "reasoning") return { text: T.thinking, cls: "t-thinking" }
    if (kind === "info") return { text: T.status, cls: "t-info" }
    if (kind === "error") return { text: T.error, cls: "t-error" }
    if (!last) return { text: T.waiting, cls: "" }
    return { text: T.writing, cls: "t-writing" }
  }

  // A cheap fingerprint of what a card would show, so a frame that changed
  // nothing else does not rebuild the DOM.
  function textSig(row) {
    let h = row.truncated ? 1 : 0
    for (const p of row.parts) {
      h = (h * 31 + (p.text ? p.text.length : 0) + (p.kind ? p.kind.charCodeAt(0) : 0)) | 0
      if (p.output) h = (h * 31 + p.output.length) | 0
      if (p.status) h = (h * 31 + (p.status === "running" ? 7 : p.status === "error" ? 11 : 13)) | 0
      // `at` moves whenever the tracker touches a part, so a part replaced with
      // text of the same length still reads as changed.
      if (p.at) h = (h * 31 + (p.at % 100000)) | 0
    }
    return h + ":" + row.parts.length + ":" + (row.parts[row.parts.length - 1]?.text.length || 0)
  }

  // "shell · ls -la" → "ls -la": the tool's own name is shown separately.
  function stripToolName(text, name) {
    const s = String(text || "")
    const n = String(name || "")
    if (n && s.startsWith(n)) return s.slice(n.length).replace(/^\s*·\s*/, "")
    return s
  }

  function kindOf(row) {
    if (!row.live && (row.outcome === "failed" || row.parts.some((p) => p.kind === "error"))) return "error"
    const last = row.parts[row.parts.length - 1]
    return last ? last.kind : "text"
  }

  // One part's element. Built once per part and then only updated in place:
  // a conversation that has produced a hundred blocks should not be rebuilt
  // from scratch because the newest one grew by a word.
  function makeBlock(p) {
    const block = el("div", "part p-" + (p.kind || "text"))
    const refs = {}
    if (p.kind === "tool") {
      refs.head = el("div", "tool-head")
      refs.name = el("span", "tool-name")
      refs.rest = el("span", "")
      refs.status = el("span", "tool-status")
      refs.head.append(refs.name, refs.rest, refs.status)
      refs.out = el("pre", "tool-out")
      block.append(refs.head, refs.out)
    } else if (p.kind === "user" || p.kind === "reasoning") {
      refs.label = el("span", "p-label", p.kind === "user" ? T.you : T.thinkingLabel)
      refs.body = el("span", "p-body")
      block.append(refs.label, refs.body)
    }
    block._refs = refs
    block._kind = p.kind || ""
    block._name = p.name || ""
    return block
  }

  function fillBlock(block, p, row, isLast) {
    const refs = block._refs
    if (p.kind === "tool") {
      if (refs.name.textContent !== (p.name || "tool")) refs.name.textContent = p.name || "tool"
      const rest = stripToolName(p.text, p.name)
      const restText = rest ? " · " + rest : ""
      if (refs.rest.textContent !== restText) refs.rest.textContent = restText
      const running = p.status === "running" || (row.live && isLast && !p.output)
      const statusText = p.status === "error" ? T.error : running ? T.running : ""
      if (refs.status.textContent !== statusText) refs.status.textContent = statusText
      refs.status.hidden = !statusText
      refs.status.className = "tool-status" + (p.status === "error" ? " bad" : running ? " running" : "")
      const out = p.output || ""
      if (refs.out.textContent !== out) refs.out.textContent = out
      refs.out.hidden = !out
    } else if (refs.body) {
      if (refs.body.textContent !== p.text) refs.body.textContent = p.text
    } else if (block.textContent !== p.text) {
      block.textContent = p.text
    }
  }

  // Reconcile the parts box with the row: same kind and tool name at the same
  // position is the same block, updated in place; anything else is replaced.
  function paintParts(card, row) {
    const box = card.els.lines
    const shown = row.parts.filter((p) => p.text || p.output)
    let lead = box.querySelector(".lead")
    if (row.truncated && !lead) {
      lead = el("div", "lead", "…")
      box.insertBefore(lead, box.firstChild)
    } else if (!row.truncated && lead) {
      lead.remove()
      lead = null
    }
    let block = lead ? lead.nextElementSibling : box.firstElementChild
    shown.forEach((p, i) => {
      const isLast = i === shown.length - 1
      let want = block
      if (!want || want._kind !== (p.kind || "") || want._name !== (p.name || "")) {
        const fresh = makeBlock(p)
        if (want) box.replaceChild(fresh, want)
        else box.appendChild(fresh)
        want = fresh
      }
      fillBlock(want, p, row, isLast)
      block = want.nextElementSibling
    })
    // parts that are gone
    while (block) {
      const next = block.nextElementSibling
      block.remove()
      block = next
    }
  }

  // ---------------------------------------------------------------- cards --
  function makeCard(row) {
    const tpl = $("card-tpl")
    const root = tpl.content.firstElementChild.cloneNode(true)
    const els = {
      kind: root.querySelector('[data-role="kind"]'),
      title: root.querySelector('[data-role="title"]'),
      meta: root.querySelector('[data-role="meta"]'),
      state: root.querySelector('[data-role="state"]'),
      text: root.querySelector('[data-role="text"]'),
      lines: root.querySelector('[data-role="lines"]'),
      phase: root.querySelector('[data-role="phase"]'),
      chars: root.querySelector('[data-role="chars"]'),
      changed: root.querySelector('[data-role="changed"]')
    }
    const card = { root, els, sig: "", stuck: false, userAt: 0 }
    root.classList.add("entering")
    setTimeout(() => root.classList.remove("entering"), 320)
    // Only a reader's own scrolling holds a card still: follow() moves the box
    // too, and its scroll events must not be mistaken for the reader's.
    const markUser = () => {
      card.userAt = Date.now()
    }
    els.text.addEventListener("wheel", markUser, { passive: true })
    els.text.addEventListener("touchmove", markUser, { passive: true })
    els.text.addEventListener("keydown", markUser)
    els.text.addEventListener(
      "scroll",
      () => {
        if (Date.now() - card.userAt > 500) return
        const box = els.text
        card.stuck = box.scrollHeight - box.clientHeight - box.scrollTop > 24
      },
      { passive: true }
    )
    S.wall.appendChild(root)
    S.cards.set(row.id, card)
    return card
  }

  // Keep the newest line visible. Scrolling is deferred a frame because the
  // height is only final after layout, and skipped when the reader has scrolled
  // up on purpose — a wall that yanks the text away is worse than one that
  // pauses.
  function follow(card) {
    const box = card.els.text
    if (card.stuck) return
    const toEnd = () => {
      box.scrollTop = box.scrollHeight
    }
    toEnd()
    requestAnimationFrame(toEnd)
  }

  function paint(card, row) {
    const { root, els } = card
    const kind = kindOf(row)
    const live = !!row.live
    root.classList.toggle("live", live)
    root.classList.toggle("done", !live && !(row.outcome === "failed"))
    root.classList.toggle("failed", !live && (row.outcome === "failed" || kind === "error"))

    // kind icon + class
    els.kind.className = "card-kind k-" + kind
    els.kind.innerHTML = ICON[kind] || ICON.text

    // title and the line under it: folder, model, agent
    els.title.textContent = row.title || row.dirName || row.id
    const metaBits = []
    if (row.dirName) metaBits.push(row.dirName)
    if (row.model) metaBits.push(row.model)
    if (row.agent) metaBits.push(row.agent)
    if (row.parent) metaBits.push(L("sub-agent", "子 agent", "子 agent", "サブエージェント"))
    els.meta.textContent = metaBits.join("  ·  ")
    els.meta.title = [row.directory, row.model, row.agent].filter(Boolean).join("\n")

    // the state dot and word in the header
    els.state.className = "card-state"
    els.state.innerHTML = ""
    const dot = el("span", "dot")
    const stText = el("span", "", live ? T.live : row.outcome === "failed" ? T.error : T.done)
    els.state.append(dot, stText)

    // the text: newest last; the card scrolls to it
    const sig = textSig(row)
    if (sig !== card.sig) {
      card.sig = sig
      paintParts(card, row)
      follow(card)
    }

    // footer: phase tag, characters kept, and when the conversation last changed
    const ph = phaseLabel(row)
    els.phase.className = "tag " + ph.cls
    els.phase.textContent = ph.text
    els.chars.textContent = row.chars ? T.charsN(row.chars) : ""
    const changedAt = row.lastChangeAt || row.updatedAt || row.startedAt || 0
    card.root.dataset.at = String(changedAt || 0)
    card.root.dataset.live = live ? "1" : ""
    if (els.changed) {
      els.changed.textContent = changedAt ? `${T.changed} ${age(Date.now() - changedAt)}` : ""
      els.changed.title = changedAt
        ? `${T.lastChange} · ${new Date(changedAt).toLocaleString()}`
        : ""
    }
  }

  // Reconcile the wall with a snapshot: add new cards, paint changed ones, and
  // drop the ones that are gone.
  function render(snap) {
    S.lastFrameAt = Date.now()
    const rows = Array.isArray(snap.sessions) ? snap.sessions : []
    const seen = new Set()
    let liveN = 0
    let idleN = 0

    rows.forEach((row, index) => {
      seen.add(row.id)
      if (row.live) liveN++
      else idleN++
      let card = S.cards.get(row.id)
      if (!card) card = makeCard(row)
      paint(card, row)
      // keep the DOM order the snapshot gives (live first, newest first)
      const want = index
      const have = [...S.wall.children].indexOf(card.root)
      if (have !== -1 && have !== want) S.wall.insertBefore(card.root, S.wall.children[want] || null)
    })

    for (const [id, card] of S.cards) {
      if (!seen.has(id)) {
        card.root.remove()
        S.cards.delete(id)
      }
    }

    // header counts and empty state
    const counts = $("counts")
    if (counts) counts.hidden = rows.length === 0
    $("live-n").textContent = String(liveN)
    $("idle-n").textContent = String(idleN)
    $("idle-count").hidden = idleN === 0
    $("empty").hidden = rows.length > 0
    S.wall.hidden = rows.length === 0

    // the sub line says what is happening, in one sentence
    const sub = $("sub")
    if (sub) {
      if (snap.error) sub.textContent = snap.error
      else if (!snap.connected) sub.textContent = T.connecting
      else if (liveN === 0) sub.textContent = T.emptyTitle
      else sub.textContent = L(
        `${liveN} conversation${liveN === 1 ? "" : "s"} writing`,
        `${liveN} 个对话正在输出`,
        `${liveN} 個對話正在輸出`,
        `${liveN} 件の会話が出力中`
      )
    }

    // connection chip
    const conn = $("conn")
    if (conn) {
      conn.className = "conn " + (snap.connected ? "on" : "off")
      $("conn-text").textContent = snap.connected ? T.connected : T.offline
    }

    // a banner only when the service is not reachable
    const banner = $("banner")
    if (banner) {
      if (snap.connected) {
        banner.hidden = true
      } else {
        banner.hidden = false
        $("banner-text").textContent = snap.error || T.bannerOffline
      }
    }
    S.offline = !snap.connected
  }

  // --------------------------------------------------------------- stream --
  function url(path) {
    // relative to the page, which is served by the same service
    return new URL(String(path).replace(/^\/+/, ""), document.baseURI).toString()
  }

  function connect() {
    if (S.es) {
      try {
        S.es.close()
      } catch {}
      S.es = null
    }
    const src = url("api/stream") + "?k=" + encodeURIComponent(TOKEN)
    let es
    try {
      es = new EventSource(src)
    } catch {
      scheduleRetry()
      return
    }
    S.es = es
    es.onmessage = (ev) => {
      S.retry = 0
      let snap
      try {
        snap = JSON.parse(ev.data)
      } catch {
        return
      }
      if (S.paused) {
        // keep the connection alive, but hold the picture still
        S.pending = snap
        return
      }
      render(snap)
    }
    es.onerror = () => {
      // EventSource retries on its own; if it closed for good, make a new one
      if (es.readyState === EventSource.CLOSED) {
        S.es = null
        scheduleRetry()
      }
    }
  }

  function scheduleRetry() {
    S.retry = Math.min(S.retry + 1, 6)
    const wait = Math.min(500 * 2 ** S.retry, 8000)
    setTimeout(connect, wait)
  }

  // A frame every second keeps the ages ("3s ago") moving while nothing writes.
  setInterval(() => {
    if (S.paused) return
    for (const [, card] of S.cards) {
      const at = Number(card.root.dataset.at || 0)
      if (at && card.els.changed) card.els.changed.textContent = `${T.changed} ${age(Date.now() - at)}`
    }
  }, 1000)

  // ------------------------------------------------------------ settings ---
  function bindControls() {
    const range = $("truncate")
    range.value = String(S.truncate === 0 ? range.max : S.truncate)
    paintTruncate()
    range.addEventListener("input", () => {
      // the top of the range is "all"
      S.truncate = Number(range.value) >= Number(range.max) ? 0 : Number(range.value)
      paintTruncate()
    })
    range.addEventListener("change", () => {
      fetch(url("api/settings"), {
        method: "POST",
        headers: { "content-type": "application/json", "x-lo-token": TOKEN },
        body: JSON.stringify({ truncate: S.truncate })
      }).catch(() => {})
    })

    const pause = $("pause")
    pause.addEventListener("click", () => {
      S.paused = !S.paused
      $("wall").classList.toggle("paused", S.paused)
      pause.querySelector(".i-pause").hidden = S.paused
      pause.querySelector(".i-play").hidden = !S.paused
      pause.title = S.paused ? T.resume : T.pause
      pause.setAttribute("aria-label", pause.title)
      if (!S.paused && S.pending) {
        const snap = S.pending
        S.pending = null
        render(snap)
      }
    })
  }

  // ---------------------------------------------------------------- boot ---
  async function boot() {
    // the window's theme and language, when magpie's bridge is there
    try {
      const t = await (window.magpie?.ready || Promise.resolve(null))
      if (t) {
        if (!theme && typeof t.dark === "boolean") document.documentElement.setAttribute("data-theme", t.dark ? "dark" : "light")
        if (!q.get("lang") && t.lang) {
          const l = String(t.lang).toLowerCase()
          if (/^zh-(tw|hk|mo|hant)/.test(l) !== zhTw) location.reload()
        }
      }
    } catch {}

    words()
    const app = $("app")
    const boot = $("boot")
    boot.hidden = true
    app.hidden = false
    S.wall = $("wall")
    bindControls()

    // an initial state, in case the stream's first frame is a moment away
    try {
      const res = await fetch(url("api/state") + "?k=" + encodeURIComponent(TOKEN), {
        headers: { "x-lo-token": TOKEN }
      })
      if (res.ok) {
        const snap = await res.json()
        if (snap.prefs && snap.prefs.truncate !== undefined) {
          S.truncate = snap.prefs.truncate
          paintTruncate()
        }
        render(snap)
      }
    } catch {}

    connect()
  }

  boot()
})()
