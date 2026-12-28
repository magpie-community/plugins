// Offline A/B evidence for one request. No prompt content is kept: only
// counts, percentages and prefix lengths are shown. The paste-in form is
// parsed and measured in this frame, never stored or sent anywhere.
//
// The report cards render from report.js/live.js data alone. The paste-in
// A/B needs the middleware itself, which loads on demand and degrades to
// a friendly note when the page is opened where plugin files beyond the
// page folder are not served (e.g. straight from the filesystem).
//
// In magpie's window the page loads _magpie/bridge.js first and waits for
// the window's answer (magpie.ready) before it draws: a page that never
// says hello is replaced after 10s (plugins#1722). The answer's theme
// gives the language (i18n.js) and the --magpie-* colours (style.css).
(async () => {
  const $ = (id) => document.getElementById(id)
  const nf = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 })
  const fmt = (n) => nf.format(Math.round(n))
  const pct = (n) => `${Math.round(n * 100)}%`
  const Text = globalThis.FoveaText

  // magpie's window answers the bridge's hello with its theme: the
  // language, dark or light, and the --magpie-* colours style.css uses.
  // Opened outside magpie (no bridge), the browser's language is used.
  const theme = globalThis.magpie ? await magpie.ready : { lang: navigator.language }
  let lang = theme.lang
  let summary = null // the numbers on the cards: the report's, or a pasted request's
  let pasted = false
  let error = "" // a key of Text's words, shown under the form
  let unavailable = null // the note that says the form is off here

  function paintBar(fill, value, max, output) {
    fill.style.width = `${Math.max(1.5, Math.round((value / (max || 1)) * 100))}%`
    output.textContent = fmt(value)
  }

  function paintSummary(t, m) {
    $("before").textContent = fmt(m.before)
    $("after").textContent = fmt(m.after)
    $("saved").textContent = fmt(m.saved)
    $("changed").textContent = t.changed(fmt(m.changed), fmt(m.messages))
    $("ratio").textContent = t.ratio(pct(Math.min(1, m.after / m.before)))
    $("strip-note").textContent = t.stripNote(fmt(m.messages), fmt(m.messages - m.changed))
    paintBar(document.querySelector(".fill.raw"), m.before, m.before, $("raw-bar"))
    paintBar($("slim-fill"), m.after, m.before, $("slim-bar"))
  }

  const report = globalThis.FoveaReport
  const live = globalThis.FoveaLive
  if (report) summary = report.request

  function paintReport(t) {
    const c = report.consecutive
    const maxPrefix = Math.max(c.baseline_prefix_share, c.fovea_prefix_share)
    paintBar($("baseline-prefix-fill"), c.baseline_prefix_share * 100, maxPrefix * 100, $("baseline-prefix"))
    paintBar($("fovea-prefix-fill"), c.fovea_prefix_share * 100, maxPrefix * 100, $("fovea-prefix"))
    $("baseline-prefix").textContent = pct(c.baseline_prefix_share)
    $("fovea-prefix").textContent = pct(c.fovea_prefix_share)
    const badge = $("prefix-badge")
    badge.textContent = c.stable_cut_prefix ? t.stable(fmt(c.stable_cut_messages)) : t.unstable
    badge.classList.toggle("bad", !c.stable_cut_prefix)
    if (report.limits) $("limits").textContent = t.limits
  }

  function paintLive(t) {
    $("live-source").textContent = live.same_model ? `${live.model} · ${live.measured_at}` : t.notSameModel
    const warm = [live.samples[3], live.samples[2]] // ABBA: raw2, fovea2
    $("live-summary").replaceChildren(...warm.map((sample, i) => {
      const card = document.createElement("div")
      card.className = "live-card"
      const title = document.createElement("h3")
      title.textContent = t.liveLabels[i]
      card.append(title)
      for (const [label, value] of [
        [t.inputTokens, sample.input_tokens],
        [t.cacheReadTokens, sample.cache_read_tokens],
        [t.elapsed, sample.elapsed_ms],
      ]) {
        const row = document.createElement("div")
        const key = document.createElement("span")
        key.textContent = label
        const num = document.createElement("strong")
        num.textContent = value == null ? t.notGiven : fmt(value)
        row.append(key, num)
        card.append(row)
      }
      return card
    }))
  }

  // every word on the page, in the window's language; again on each
  // change of it
  function paint() {
    const t = Text.text(lang)
    if (!globalThis.magpie) document.documentElement.lang = Text.pick(lang)
    document.title = t.docTitle
    for (const n of document.querySelectorAll("[data-t]")) n.textContent = t[n.dataset.t]
    for (const n of document.querySelectorAll("[data-t-label]")) n.setAttribute("aria-label", t[n.dataset.tLabel])
    if (report) paintReport(t)
    if (live?.samples?.length === 4) paintLive(t)
    if (summary) paintSummary(t, summary)
    $("source").textContent = pasted ? t.pasted : report ? (t.source[report.source] || report.source || t.source.synthetic) : "—"
    $("error").textContent = error ? t[error] : ""
    if (unavailable) {
      unavailable.textContent = t.unavailable
      $("analyze").textContent = t.unavailableButton
    }
  }

  $("clear").addEventListener("click", () => { $("input").value = ""; error = ""; paint() })

  let onRequest = globalThis.FoveaOnRequest
  if (!onRequest) {
    try { ({ onRequest } = await import("../fovea.middleware.js")) } catch { /* page folder only, as in magpie's sandbox */ }
  }
  try {
    if (!onRequest) throw new Error("no middleware")
    const measure = (raw, options) => {
      const list = Array.isArray(raw.messages) ? raw.messages : raw.input
      if (!list) throw new Error("shape")
      const before = JSON.stringify(raw).length
      const body = JSON.parse(JSON.stringify(raw))
      onRequest(body, { options })
      const after = JSON.stringify(body).length
      const out = Array.isArray(body.messages) ? body.messages : body.input
      const changed = list.reduce((n, m, i) => n + (JSON.stringify(m) !== JSON.stringify(out[i]) ? 1 : 0), 0)
      return { before, after, saved: before - after, changed, messages: list.length }
    }
    $("analyze").addEventListener("click", () => {
      error = ""
      try {
        const raw = JSON.parse($("input").value)
        const options = {
          threshold: 0,
          keep_recent: Number($("keep").value) || 0,
          cut_step: Math.max(1, Number($("step").value) || 4),
          saccade: $("mode").value,
          tool_head: 80, tool_tail: 40, text_head: 120, text_tail: 60,
        }
        summary = measure(raw, options)
        pasted = true
      } catch (e) {
        error = e.message === "shape" ? "noList" : "unreadable"
      }
      paint()
    })
  } catch {
    unavailable = document.createElement("p")
    unavailable.className = "cap"
    $("try-title")?.closest("section")?.append(unavailable)
    $("analyze").disabled = true
    $("analyze").removeAttribute("data-t")
  }

  paint()
  globalThis.magpie?.onTheme((t) => { lang = t.lang; paint() })
})()
