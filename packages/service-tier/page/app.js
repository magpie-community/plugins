(function () {
  "use strict"

  var i18n = globalThis.ServiceTierI18n
  var t = function (text) { return i18n ? i18n.t(text) : text }
  var byId = function (id) { return document.getElementById(id) }
  var form = byId("policyForm")
  var fieldset = byId("policyFieldset")
  var list = byId("policyList")
  var messageRow = byId("messageRow")
  var messageInput = byId("blockMessage")
  var modelInput = byId("requestedModel")
  var providerInput = byId("providerID")
  var saveButton = byId("saveButton")
  var message = byId("formMessage")
  var currentLabel = byId("currentPolicy")
  var currentScope = byId("currentScope")

  // POLICIES are the whole option's values, each with what it does and what
  // it costs; pass is the default and changes nothing.
  var POLICIES = [
    {
      id: "pass",
      label: "Pass through",
      description: "Leave the request as it came. magpie has already read Codex's fast word as priority.",
    },
    {
      id: "filter",
      label: "Filter out",
      description: "Remove service_tier from matching requests.",
    },
    {
      id: "block",
      label: "Block Fast/Flex",
      description: "Turn a request asking priority, fast, flex or ultrafast away with 403. A request asking no tier, or a standard one (default, auto), goes on.",
    },
    {
      id: "force_default",
      label: "Force standard",
      description: "Remove the field, as filter does.",
    },
    {
      id: "force_priority",
      label: "Force Fast (priority)",
      description: "Set priority on matching requests. About 2× OpenAI's standard rate. Can also apply to other providers.",
    },
    {
      id: "force_flex",
      label: "Force Flex",
      description: "Set flex on matching requests. About half of OpenAI's standard rate, but slower and subject to capacity.",
    },
    {
      id: "force_ultrafast",
      label: "Force Ultrafast",
      description: "Set ultrafast on matching requests. About 6× OpenAI's standard rate.",
    },
  ]

  var options = {}
  var loaded = false
  var saving = false
  var dirty = false
  var lastMessage = ["Reading settings…", false]
  var selected = "pass"
  var savedPolicy = "pass"
  var savedMessage = ""

  function policyOf(value) {
    var id = String(value || "").trim().toLowerCase()
    for (var i = 0; i < POLICIES.length; i++) if (POLICIES[i].id === id) return id
    return "pass"
  }

  function policyById(id) {
    for (var i = 0; i < POLICIES.length; i++) if (POLICIES[i].id === id) return POLICIES[i]
    return POLICIES[0]
  }

  function element(tag, className, text) {
    var node = document.createElement(tag)
    if (className) node.className = className
    if (text != null) node.textContent = text
    return node
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild)
  }

  function setMessage(text, isError) {
    lastMessage = [text, isError === true]
    renderMessage()
  }

  function renderMessage() {
    var invalid = invalidScope()
    message.textContent = t(invalid ? "Clear the provider ID to use Block." : lastMessage[0])
    message.className = "form-message" + (invalid || lastMessage[1] ? " error" : "")
  }

  function currentBlockMessage() {
    return messageInput.value.trim()
  }

  function textOption(value) {
    return typeof value === "string" ? value.trim() : ""
  }

  function invalidScope() {
    return selected === "block" && providerInput.value.trim() !== ""
  }

  function recomputeDirty() {
    dirty = selected !== savedPolicy ||
      (selected === "block" && currentBlockMessage() !== savedMessage) ||
      modelInput.value.trim() !== textOption(options.model) ||
      providerInput.value.trim() !== textOption(options.provider)
  }

  function edited() {
    recomputeDirty()
    setMessage(dirty ? "Unsaved changes." : "No unsaved changes.")
    updateControls()
  }

  function updateCurrent() {
    currentLabel.textContent = t(loaded ? policyById(savedPolicy).label : "Unavailable")
    var model = textOption(options.model)
    var provider = textOption(options.provider)
    currentScope.textContent = [model && t("Requested model") + " · " + model,
      provider && t("Routed provider ID") + " · " + provider].filter(Boolean).join(" / ")
  }

  function translateStatic() {
    document.querySelectorAll("[data-i18n]").forEach(function (node) {
      node.textContent = t(node.getAttribute("data-i18n"))
    })
    messageInput.placeholder = messageInput.getAttribute("data-i18n-placeholder")
  }

  function updateControls() {
    var unavailable = !loaded || saving
    fieldset.disabled = unavailable
    messageInput.disabled = unavailable || selected !== "block"
    saveButton.disabled = unavailable || !dirty || invalidScope()
    saveButton.textContent = t(saving ? "Saving…" : "Save changes")
    renderMessage()
    updateCurrent()
  }

  function renderList() {
    clear(list)
    POLICIES.forEach(function (policy) {
      var input = element("input")
      var copy = element("span", "policy-copy")
      var row = element("label", "policy-row")
      input.type = "radio"
      input.id = "policy-" + policy.id
      input.name = "policy"
      input.value = policy.id
      input.checked = selected === policy.id
      input.addEventListener("change", function () {
        selected = policy.id
        messageRow.hidden = selected !== "block"
        edited()
      })
      copy.append(
        element("span", "policy-name", t(policy.label)),
        element("span", "policy-description", t(policy.description)),
      )
      row.setAttribute("for", input.id)
      row.append(copy, input)
      list.append(row)
    })
    messageRow.hidden = selected !== "block"
    updateCurrent()
    updateControls()
  }

  function applyOptions(next) {
    options = next && typeof next === "object" ? next : {}
    savedPolicy = policyOf(options.policy)
    savedMessage = typeof options.message === "string" ? options.message.trim() : ""
    selected = savedPolicy
    messageInput.value = savedMessage
    modelInput.value = textOption(options.model)
    providerInput.value = textOption(options.provider)
    dirty = false
    renderList()
    updateControls()
  }

  function save(event) {
    if (event && typeof event.preventDefault === "function") event.preventDefault()
    if (!loaded || saving || !dirty || invalidScope()) return
    var next = Object.assign({}, options, { policy: selected })
    if (selected === "block" && currentBlockMessage()) next.message = currentBlockMessage()
    else delete next.message
    if (modelInput.value.trim()) next.model = modelInput.value.trim()
    else delete next.model
    if (providerInput.value.trim()) next.provider = providerInput.value.trim()
    else delete next.provider
    saving = true
    setMessage("Saving…")
    updateControls()
    Promise.resolve()
      .then(function () { return globalThis.magpie.options.set(next) })
      .then(function (saved) {
        applyOptions(saved && typeof saved === "object" ? saved : next)
        setMessage("Saved.")
      })
      .catch(function () { setMessage("Could not save settings. Try again.", true) })
      .then(function () {
        saving = false
        updateControls()
      })
  }

  // The sandboxed frame has CSP form-action 'none'; call save directly.
  saveButton.addEventListener("click", save)
  form.addEventListener("submit", save)
  messageInput.addEventListener("input", edited)
  modelInput.addEventListener("input", edited)
  providerInput.addEventListener("input", edited)
  translateStatic()
  renderList()
  if (i18n) i18n.onChange(function () {
    translateStatic()
    renderList()
  })

  var host = globalThis.magpie
  if (!host || !host.options || typeof host.options.get !== "function" || typeof host.options.set !== "function") {
    setMessage("Configuration bridge unavailable; view only.", true)
    updateControls()
    return
  }

  Promise.resolve()
    .then(function () { return host.options.get() })
    .then(function (current) {
      loaded = true
      applyOptions(current)
      setMessage("Pick a policy and save.")
    })
    .catch(function () {
      loaded = false
      setMessage("Could not read settings; reopen the page.", true)
      updateControls()
    })
})()
