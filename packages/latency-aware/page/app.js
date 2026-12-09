(function () {
  "use strict"

  var i18n = globalThis.LatencyAwareI18n
  var t = function (text) { return i18n ? i18n.t(text) : text }
  var byId = function (id) { return document.getElementById(id) }

  var form = byId("settings")
  var factorEl = byId("factor")
  var minEl = byId("minMs")
  var slowEl = byId("slowMs")
  var ttlEl = byId("ttlMin")
  var debugEl = byId("debug")
  var seedsEl = byId("seeds")
  var exampleEl = byId("example")
  var saveButton = byId("save")
  var message = byId("message")
  var chips = document.querySelectorAll("[data-preset]")

  // The panel's starting points, in the units the fields show. The routing
  // itself reads only the numbers the panel saves.
  var PRESETS = {
    relaxed: { factor: 3, minMs: 5, slowMs: 30 },
    balanced: { factor: 2, minMs: 5, slowMs: 15 },
    strict: { factor: 1.5, minMs: 3, slowMs: 8 },
  }
  var DEFAULTS = { factor: 2, minMs: 5, slowMs: 15, ttlMin: 60 }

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

  function secondsText(ms) {
    return String(Math.round(ms / 10) / 100)
  }

  // Shown in seconds, the unit every field here uses.
  function seedsToText(seeds) {
    if (!seeds || typeof seeds !== "object" || Array.isArray(seeds)) return ""
    return Object.keys(seeds).sort().map(function (key) {
      return key + "=" + secondsText(seeds[key]) + "s"
    }).join("\n")
  }

  // A value in ms. A number from the logged JSON is ms; a number a person
  // types is seconds, unless it says ms. Each format keeps the unit its
  // source uses, so neither has to be converted by hand.
  function valueMs(value, bareIsMs) {
    if (typeof value === "number") {
      if (!Number.isFinite(value) || value <= 0) return 0
      return Math.round(bareIsMs ? value : value * 1000)
    }
    var s = String(value || "").trim().toLowerCase()
    var mult = bareIsMs ? 1 : 1000
    if (s.slice(-2) === "ms") {
      s = s.slice(0, -2)
      mult = 1
    } else if (s.slice(-1) === "s") {
      s = s.slice(0, -1)
      mult = 1000
    }
    var n = Number(s)
    return Number.isFinite(n) && n > 0 ? Math.round(n * mult) : 0
  }

  // Either the whole "latency-aware seeds: {...}" line the plugin logs, or
  // one provider=3.2s per line.
  function textToSeeds(text) {
    var s = String(text || "").trim()
    if (!s) return {}
    var out = {}
    var at = s.indexOf("{")
    if (at >= 0) {
      var pasted = null
      try { pasted = JSON.parse(s.slice(at)) } catch (e) { pasted = null }
      if (pasted && typeof pasted === "object" && !Array.isArray(pasted)) {
        Object.keys(pasted).forEach(function (key) {
          var ms = valueMs(pasted[key], true)
          if (key && ms) out[key] = ms
        })
        return out
      }
    }
    s.split("\n").forEach(function (line) {
      var i = line.indexOf("=")
      if (i < 0) return
      var key = line.slice(0, i).trim()
      var ms = valueMs(line.slice(i + 1), false)
      if (key && ms) out[key] = ms
    })
    return out
  }

  function state() {
    return JSON.stringify({
      factor: factorEl.value,
      minMs: minEl.value,
      slowMs: slowEl.value,
      ttlMin: ttlEl.value,
      debug: debugEl.checked,
      seeds: seedsEl.value.trim(),
    })
  }

  function dirty() { return loaded && !saving && state() !== saved }

  function trim(value) { return String(Math.round(value * 10) / 10) }

  // Turns the three numbers into one sentence, so the fields read back as
  // the rule they make. 3 s is stated as the example baseline, not a default.
  function renderExample() {
    var factor = positive(factorEl.value, DEFAULTS.factor)
    var floor = positive(minEl.value, DEFAULTS.minMs)
    var cutoff = Math.max(floor, factor * 3)
    exampleEl.textContent = t("With the fastest at 3 s, anything above {n} s counts as slow.").replace("{n}", trim(cutoff))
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
    factorEl.value = String(positive(current.factor, DEFAULTS.factor))
    minEl.value = asSeconds(current.minMs, DEFAULTS.minMs)
    slowEl.value = asSeconds(current.slowMs, DEFAULTS.slowMs)
    ttlEl.value = String(positive(current.ttlMs, DEFAULTS.ttlMin * 60000) / 60000)
    debugEl.checked = Boolean(current.debug)
    seedsEl.value = seedsToText(current.seeds)
    renderExample()
    markPreset()
    saved = state()
    update()
  }

  // Puts a chip in its pressed state when the three numbers already are that
  // preset, so the segmented control reads back what the form holds.
  function markPreset() {
    var factor = positive(factorEl.value, DEFAULTS.factor)
    var floor = positive(minEl.value, DEFAULTS.minMs)
    var slow = positive(slowEl.value, DEFAULTS.slowMs)
    for (var i = 0; i < chips.length; i++) {
      var preset = PRESETS[chips[i].getAttribute("data-preset")]
      var on = !!preset && positive(factor, -1) === preset.factor && floor === preset.minMs && slow === preset.slowMs
      chips[i].setAttribute("aria-pressed", on ? "true" : "false")
    }
  }

  function applyPreset(chip) {
    var preset = PRESETS[chip.getAttribute("data-preset")]
    if (!preset) return
    factorEl.value = String(preset.factor)
    minEl.value = String(preset.minMs)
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
    next.factor = positive(factorEl.value, DEFAULTS.factor)
    next.minMs = Math.round(positive(minEl.value, DEFAULTS.minMs) * 1000)
    next.slowMs = Math.round(positive(slowEl.value, DEFAULTS.slowMs) * 1000)
    next.ttlMs = Math.round(positive(ttlEl.value, DEFAULTS.ttlMin) * 60000)
    next.debug = debugEl.checked ? 1 : 0
    var seedsText = seedsEl.value.trim()
    var seeds = textToSeeds(seedsText)
    if (seedsText && !Object.keys(seeds).length) {
      setMessage("Could not read the starting values; check the lines.", true)
      return
    }
    if (Object.keys(seeds).length) next.seeds = seeds
    else delete next.seeds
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

  ;[factorEl, minEl, slowEl, ttlEl, seedsEl].forEach(function (el) {
    el.addEventListener("input", function () {
      renderExample()
      markPreset()
      setMessage("")
      update()
    })
  })
  debugEl.addEventListener("change", function () {
    setMessage("")
    update()
  })

  if (i18n) i18n.onChange(function () {
    renderExample()
    setMessage(lastMessage[0], lastMessage[1])
    update()
  })

  renderExample()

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