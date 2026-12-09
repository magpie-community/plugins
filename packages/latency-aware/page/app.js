(function () {
  "use strict"

  var i18n = globalThis.LatencyAwareI18n
  var t = function (text) { return i18n ? i18n.t(text) : text }
  var byId = function (id) { return document.getElementById(id) }

  var form = byId("settings")
  var factorEl = byId("factor")
  var slowEl = byId("slowMs")
  var exampleEl = byId("example")
  var saveButton = byId("save")
  var message = byId("message")
  var recordEl = byId("record")
  var whereEl = byId("where")
  var chips = document.querySelectorAll("[data-preset]")
  var fastEl = byId("preferFast")
  var presetRow = byId("presetRow")
  var cutoffRow = byId("cutoffRow")

  // The panel's starting points, in the units the fields show. The routing
  // itself reads only the numbers the panel saves.
  var PRESETS = {
    relaxed: { factor: 3, minMs: 5, slowMs: 30 },
    balanced: { factor: 2, minMs: 5, slowMs: 15 },
    strict: { factor: 1.5, minMs: 3, slowMs: 8 },
  }
  var DEFAULTS = { factor: 2, minMs: 5, slowMs: 15 }

  var current = {}
  var saved = ""
  var loaded = false
  var saving = false
  var lastMessage = ["Loading…", false]

  function positive(value, fallback) {
    var n = Number(value)
    return Number.isFinite(n) && n > 0 ? n : fallback
  }

  function asSeconds(ms, fallbackSeconds) {
    return String(positive(ms, fallbackSeconds * 1000) / 1000)
  }

  function state() {
    return JSON.stringify({
      preferFast: fastEl.checked,
      factor: factorEl.value,
      slowMs: slowEl.value,
    })
  }

  function dirty() { return loaded && !saving && state() !== saved }

  function trim(value) { return String(Math.round(value * 10) / 10) }

  // Where the record of decisions is. magpie web proxies a page's service on
  // magpie's own address (magpie.service, set once the bridge has said
  // hello); a desktop window has none and reaches it on loopback at the port
  // the service was started with — the same option, so they can't disagree.
  // the record is another origin (the service's, or magpie's own through
  // magpie web), so the way back is this page's whole address, not its path
  function recordURL(options) {
    var base = "http://127.0.0.1:" + positive(options.port, 3488) + "/"
    var service = globalThis.magpie && globalThis.magpie.service
    if (typeof service === "string" && service) base = service
    var back = typeof location === "undefined" ? "" : String(location.href).split("#")[0].split("?")[0]
    return base + (base.indexOf("?") >= 0 ? "&" : "?") +
      "lang=" + (i18n ? i18n.lang : "en") + (back ? "&back=" + encodeURIComponent(back) : "")
  }

  function updateRecord() {
    if (recordEl) recordEl.href = recordURL(current)
  }

  // Turns the fields into one sentence. The floor the routing carries (5 s,
  // not shown here) keeps a fast pool from splitting over a few hundred ms;
  // the earlier line of the two is the one that counts.
  function renderExample() {
    if (!fastEl.checked) {
      exampleEl.textContent = t("Speed is off: the allowance alone decides.")
      return
    }
    var factor = positive(factorEl.value, DEFAULTS.factor)
    var slow = positive(slowEl.value, DEFAULTS.slowMs)
    var floor = positive(current.minMs, DEFAULTS.minMs * 1000) / 1000
    var cutoff = Math.min(Math.max(floor, factor * 3), slow)
    exampleEl.textContent = t("Either line counts as slow. With the fastest at 3 s, anything above {n} s is slow.").replace("{n}", trim(cutoff))
  }

  function setMessage(text, isError) {
    lastMessage = [text, isError === true]
    message.textContent = t(text)
    message.className = "message" + (isError ? " error" : "")
  }

  function update() {
    saveButton.disabled = !dirty()
    saveButton.textContent = t(saving ? "Saving…" : "Save")
  }

  function fill(options) {
    current = options && typeof options === "object" ? options : {}
    if (recordEl) recordEl.href = recordURL(current)
    if (whereEl) whereEl.textContent = t("Read-only, from magpie's own record of its requests. Nothing here is sent anywhere.")
    fastEl.checked = current.prefer !== "pace"
    factorEl.value = String(positive(current.factor, DEFAULTS.factor))
    slowEl.value = asSeconds(current.slowMs, DEFAULTS.slowMs)
    renderExample()
    applyEnabled()
    markPreset()
    saved = state()
    update()
  }

  // Puts a chip in its pressed state when the three numbers already are that
  // preset, so the segmented control reads back what the form holds.
  // Off, the speed side is not used: the two numbers and the presets are
  // disabled, and the panel says so.
  function applyEnabled() {
    var on = fastEl.checked
    for (var i = 0; i < chips.length; i++) {
      chips[i].disabled = !on
      if (!on) chips[i].setAttribute("aria-pressed", "false")
    }
    factorEl.disabled = !on
    slowEl.disabled = !on
    presetRow.className = "row" + (on ? "" : " off")
    cutoffRow.className = "row" + (on ? "" : " off")
  }

  function markPreset() {
    if (!fastEl.checked) return
    var factor = positive(factorEl.value, DEFAULTS.factor)
    var slow = positive(slowEl.value, DEFAULTS.slowMs)
    for (var i = 0; i < chips.length; i++) {
      var preset = PRESETS[chips[i].getAttribute("data-preset")]
      var on = !!preset && factor === preset.factor && slow === preset.slowMs
      chips[i].setAttribute("aria-pressed", on ? "true" : "false")
    }
  }

  function applyPreset(chip) {
    var preset = PRESETS[chip.getAttribute("data-preset")]
    if (!preset) return
    factorEl.value = String(preset.factor)
    slowEl.value = String(preset.slowMs)
    renderExample()
    markPreset()
    setMessage("Filled in. Press Save to apply.")
    update()
  }

  function save(event) {
    if (event) event.preventDefault()
    if (!loaded || saving) return
    var next = Object.assign({}, current)
    next.prefer = fastEl.checked ? "fast" : "pace"
    next.factor = positive(factorEl.value, DEFAULTS.factor)
    next.slowMs = Math.round(positive(slowEl.value, DEFAULTS.slowMs) * 1000)
    saving = true
    setMessage("Saving…")
    update()
    Promise.resolve()
      .then(function () { return globalThis.magpie.options.set(next) })
      .then(function (applied) {
        fill(applied && typeof applied === "object" ? applied : next)
        setMessage("Saved.")
      })
      .catch(function () { setMessage("Could not save. Nothing was written; try again.", true) })
      .then(function () {
        saving = false
        update()
      })
  }

  // The sandboxed frame has CSP form-action 'none'; call save directly.
  saveButton.addEventListener("click", save)
  form.addEventListener("submit", save)

  for (var c = 0; c < chips.length; c++) {
    ;(function (chip) {
      chip.addEventListener("click", function () { applyPreset(chip) })
    })(chips[c])
  }

  fastEl.addEventListener("change", function () {
    renderExample()
    applyEnabled()
    markPreset()
    setMessage("")
    update()
  })

  ;[factorEl, slowEl].forEach(function (el) {
    el.addEventListener("input", function () {
      renderExample()
      markPreset()
      setMessage("")
      update()
    })
  })

  if (i18n) i18n.onChange(function () {
    renderExample()
    setMessage(lastMessage[0], lastMessage[1])
    updateRecord()
    update()
  })

  renderExample()
  updateRecord()

  var host = globalThis.magpie
  if (!host || !host.options || typeof host.options.get !== "function" || typeof host.options.set !== "function") {
    setMessage("This page can't reach the plugin settings (view only).", true)
    return
  }
  Promise.resolve()
    .then(function () { return host.options.get() })
    .then(function (options) {
      loaded = true
      fill(options)
      setMessage("Pick a preset or type the numbers, then save.")
    })
    .catch(function () {
      loaded = false
      setMessage("Could not read the settings. Close and reopen this page.", true)
      update()
    })
})()