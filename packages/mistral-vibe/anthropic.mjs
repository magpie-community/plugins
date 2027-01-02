// The Anthropic Messages side of the bridge: what a request says (its
// system, messages and tools, rendered as the text Vibe is prompted with)
// and the response written back, streamed (SSE) or whole.
import { createHash, randomUUID } from "node:crypto"

export const NO_RETRY = { "x-should-retry": "false" }

export function jsonError(status, message, { headers, noRetry = false, code } = {}) {
  const type = status === 400 ? "invalid_request_error"
    : status === 401 ? "authentication_error"
    : status === 403 ? "permission_error"
    : status === 429 ? "rate_limit_error"
    : "api_error"
  return new Response(
    JSON.stringify({ type: "error", error: { type, ...(code ? { code } : {}), message: String(message || "unknown error") } }),
    { status, headers: { "Content-Type": "application/json", ...(noRetry ? NO_RETRY : {}), ...(headers ?? {}) } },
  )
}

export function blocksOf(content) {
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : []
  return Array.isArray(content) ? content.filter((b) => b && typeof b === "object") : []
}

// systemText is the request's system prompt as one text, without the line
// Claude Code puts first that changes with every request.
export function systemText(body) {
  const parts = typeof body.system === "string" ? [body.system] : blocksOf(body.system).filter((b) => b.type === "text").map((b) => String(b.text ?? ""))
  return parts
    .map((t) => t.split("\n").filter((l) => !/^x-anthropic-billing-header:/i.test(l.trim())).join("\n"))
    .filter((t) => t.trim())
    .join("\n\n")
}

// canonical is a message as far as it is the conversation: no
// cache_control, no thinking (clients drop or keep it at will).
function canonical(m) {
  const content = blocksOf(m?.content)
    .filter((b) => b.type !== "thinking" && b.type !== "redacted_thinking")
    .map((b) => {
      switch (b.type) {
        case "text": return { t: "text", x: String(b.text ?? "") }
        case "tool_use": return { t: "tool_use", id: b.id, n: b.name, i: b.input ?? {} }
        case "tool_result": return { t: "tool_result", id: b.tool_use_id, c: blocksOf(b.content).map((c) => c.type === "text" ? c.text : c.type), e: !!b.is_error }
        case "image": return { t: "image", d: hash(JSON.stringify(b.source ?? {})) }
        default: return { t: String(b.type) }
      }
    })
  return { r: m?.role, c: content }
}

export function hash(text) {
  return createHash("sha256").update(text).digest("hex")
}

// prefixHashes are the hashes of a conversation's first 0, 1, … n
// messages, each the one before it and the next message hashed together,
// so a request's every prefix is hashed in one pass.
export function prefixHashes(messages) {
  const out = [hash("")]
  for (const m of messages) out.push(hash(out[out.length - 1] + "\n" + JSON.stringify(canonical(m))))
  return out
}

export function hashMessages(messages) {
  return prefixHashes(messages).at(-1)
}

// sessionOf is the client's own session id in a scope (index.mjs scopeOf:
// the session, a newline, the subagent), "" when it sent none.
export function sessionOf(scope = "") {
  return scope.split("\n")[0]
}

// conversationKey is which of the account's conversations a request is
// of. A client that names its session says so itself: the session, its
// subagent and the system prompt, whatever the first message is (Claude
// Code's auto mode classifier sends the whole transcript as its first
// message, and so had a conversation, a vibe-acp and an x-affinity of its
// own each time). Without one, the system prompt and the first message.
export function conversationKey(body, scope = "") {
  if (sessionOf(scope)) return hash(scope + "\n" + systemText(body) + "\n=session=")
  const first = body.messages?.[0]
  return hash(scope + "\n" + systemText(body) + "\n===\n" + JSON.stringify(first ? canonical(first) : null))
}

// openingOf is how a conversation starts, as far as telling two kinds
// apart takes: its first message as rendered text, the first 32
// characters (Claude Code's classifier: "<transcript>", then the session's
// first user message, every time).
export function openingOf(messages) {
  const m = messages?.[0]
  return m ? `[${m.role}]\n${renderMessage(m)}`.slice(0, 32) : ""
}

function resultText(b) {
  const parts = blocksOf(b.content).map((c) => c.type === "text" ? String(c.text ?? "") : `[${c.type}]`)
  return (b.is_error ? "(error) " : "") + parts.join("\n")
}

// renderHistory is a message as text, for a conversation Vibe hasn't seen.
export function renderMessage(m) {
  const out = []
  for (const b of blocksOf(m?.content)) {
    switch (b.type) {
      case "text":
        if (String(b.text ?? "").trim()) out.push(String(b.text))
        break
      case "tool_use":
        out.push(`[tool call ${b.name} (${b.id}): ${JSON.stringify(b.input ?? {})}]`)
        break
      case "tool_result":
        out.push(`[tool result (${b.tool_use_id}): ${resultText(b)}]`)
        break
      case "image":
        out.push("[image]")
        break
      case "document":
        out.push("[document]")
        break
      default:
        break
    }
  }
  return out.join("\n")
}

// lines a client sends beside tool results that say nothing to the model:
// a hook's bare success line and token or budget counts (agy-cli's isNoise)
const NOISE = /^(?:[A-Za-z][A-Za-z0-9_.-]*(?::\S+)? hook success:\s*(?:Success)?|<total_tokens>[^<]*<\/total_tokens>|Token usage: \S+; \S+ remaining|USD budget: \$\S+; \$\S+ remaining|Output tokens \u2014 turn: .+)\s*$/
const noise = (text) => String(text ?? "").replace(/<\/?system-reminder>/g, "").split("\n").every((l) => !l.trim() || NOISE.test(l.trim()))

// sideOf is what a user message holds beside its tool results, as a user
// message of its own, or null when that says nothing
export function sideOf(m) {
  const content = blocksOf(m?.content).filter((b) => b.type !== "tool_result")
  const said = content.some((b) => b.type === "image" || b.type === "document" || (b.type === "text" && !noise(b.text)))
  return said ? { role: "user", content } : null
}

// imagesOf renders a message's images, including tool results, as ACP blocks.
export function imagesOf(m) {
  const out = []
  const content = blocksOf(m?.content).flatMap((b) => b.type === "tool_result" ? blocksOf(b.content) : [b])
  for (const b of content) {
    if (b.type === "image" && b.source?.type === "base64" && b.source.data) {
      out.push({ type: "image", mimeType: b.source.media_type || "image/png", data: b.source.data })
    }
  }
  return out
}

// A prompt that starts with a slash is a Vibe command; text from the
// client never is.
export function guardSlash(text) {
  return /^\s*\//.test(text) ? `<message>\n${text}\n</message>` : text
}

// safeToolName is a tool's name as Vibe can call it from a program: Vibe
// turns every character other than a letter, digit, _ or $ into _, so the
// bridge names each tool that way itself and keeps the client's name. Vibe
// takes no tool_choice: under none it is given no tool, and under one that
// names a tool only that tool.
export function toolsOf(body) {
  const choice = body.tool_choice
  const one = choice?.type === "tool" ? choice.name : ""
  const list = []
  const toSafe = new Map()
  const fromSafe = new Map()
  for (const t of Array.isArray(body.tools) ? body.tools : []) {
    if (!t || typeof t.name !== "string" || !t.name) continue
    if (choice?.type === "none" || (one && t.name !== one)) continue
    if (t.type && t.type !== "custom" && !t.input_schema) continue // a server tool
    let safe = t.name.replace(/[^A-Za-z0-9_$]/g, "_")
    if (/^[0-9]/.test(safe)) safe = "_" + safe
    let n = 2
    const base = safe
    while (fromSafe.has(safe)) safe = `${base}_${n++}`
    toSafe.set(t.name, safe)
    fromSafe.set(safe, t.name)
    list.push({ name: safe, description: String(t.description ?? ""), inputSchema: t.input_schema && typeof t.input_schema === "object" ? t.input_schema : { type: "object" } })
  }
  return { list, toSafe, fromSafe, fingerprint: list.length ? hash(JSON.stringify(list)) : "" }
}

// Vibe's own tools for files and commands. Vibe 3.2 always puts the first
// four in the model's function list (no setting takes them out) and refuses
// every call, since only the client's tools are enabled. `client` is what
// clients call their tool for the same job.
export const VIBE_BUILTINS = [
  { name: "bash", tool: "file_system.bash", client: /^(bash|shell|run_command|execute_command|run_shell_command|exec_command|run_terminal_cmd|terminal)$/i },
  { name: "read_file", tool: "file_system.read_file", client: /^(read|read_file|readfile|view|view_file)$/i },
  { name: "write_file", tool: "file_system.write_file", client: /^(write|write_file|writefile|write_to_file|create_file)$/i },
  { name: "edit", tool: "file_system.edit", client: /^(edit|edit_file|str_replace|search_replace|replace|replace_in_file|multiedit|apply_patch|patch)$/i },
  { name: "process_start", tool: "process.start", client: /^(bash|shell|run_command|execute_command|run_shell_command|exec_command|run_terminal_cmd|terminal)$/i },
]

// clientToolFor is the client's tool that does a built-in's job, if it has one.
function clientToolFor(builtin, tools) {
  return tools.list.find((t) => t.name.toLowerCase() === builtin.name) ?? tools.list.find((t) => builtin.client.test(t.name))
}

const short = (text, n) => {
  const s = String(text ?? "").replace(/\s+/g, " ").trim()
  // a character of two halves is never cut in two
  return s.length > n ? s.slice(0, n - 1).replace(/[\ud800-\udbff]$/, "").trimEnd() + "…" : s
}

// refusal is what a call of Vibe's own tool gives the model: which of the
// client's tools does that job and what arguments it takes. Vibe itself says
// only "Tool execution denied by approval policy", and a model that lost the
// opening instructions to a compaction tried again and again (Fei on Discord).
// `about` false leaves the arguments' descriptions out.
export function refusal(builtin, tools, host = "host", about = true) {
  const namespace = "tools.mcp_" + host
  const head = `\`${builtin.name}\` is turned off in this conversation and was not run; calling it again gives this same answer.`
  if (!tools?.list.length) return head + " This conversation has no tools: answer in text."
  const t = clientToolFor(builtin, tools)
  if (!t) {
    const names = tools.list.slice(0, 40).map((x) => x.name).join(", ")
    return head + ` Your tools are the functions under \`${namespace}\`, called from run_typescript: ${names}${tools.list.length > 40 ? ", …" : ""}.`
  }
  const props = t.inputSchema?.properties && typeof t.inputSchema.properties === "object" ? Object.entries(t.inputSchema.properties) : []
  const required = new Set(Array.isArray(t.inputSchema?.required) ? t.inputSchema.required : [])
  const args = props.slice(0, 20).map(([name, v]) => {
    const kind = [typeof v?.type === "string" ? v.type : "", required.has(name) ? "required" : ""].filter(Boolean).join(", ")
    return `- \`${name}\`${kind ? ` (${kind})` : ""}${about && v?.description ? ": " + short(v.description, 160) : ""}`
  })
  return head + ` Call \`${namespace}.${t.name}\` from run_typescript instead: \`return await ${namespace}.${t.name}({ /* arguments */ })\`.` +
    (args.length ? ` Its arguments, which are not the built-in's:\n${args.join("\n")}` : "")
}

export function toolsDoc(tools, host = "host") {
  const namespace = "tools.mcp_" + host
  if (!tools.list.length) return ""
  const shellTool = tools.list.find((t) => /^(bash|shell|run_command|execute_command|terminal)$/i.test(t.name))
  const example = shellTool ?? tools.list[0]
  const shadowed = VIBE_BUILTINS.filter((b) => b.name !== "process_start").map((b) => [b.name, clientToolFor(b, tools)]).filter(([, t]) => t)
  const lines = [
    "Your tools for this conversation are the functions under `" + namespace + "` in run_typescript. Call one by running a short program that awaits it and returns what it gives, for example:",
    "```ts",
    `return await ${namespace}.${example.name}({ /* arguments */ })`,
    "```",
    "Calls that don't depend on each other can go together in one program with Promise.all. Return each result as it is.",
    "Never call Vibe's own top-level built-in tools (`bash`, `read_file`, `write_file`, `edit`): they are still in your function list, but every call of one is refused, even when the user granted full access. `tools.file_system.*` and `tools.process.*` are refused the same way. Always act through `" + namespace + ".*` inside `run_typescript`" +
      (shadowed.length
        ? `: ${shadowed.map(([name, t]) => `\`${namespace}.${t.name}\` instead of \`${name}\``).join(", ")}. Their arguments are the ones listed below, not the built-in tools'.`
        : "."),
    "They run on the user's computer, as the instructions above describe it, which can be another system than the one bash's description names: give them that computer's paths, commands and shell.",
    "",
  ]
  for (const t of tools.list) {
    lines.push(`### ${namespace}.${t.name}`)
    if (t.description.trim()) lines.push(t.description.trim())
    lines.push("Arguments (JSON Schema): " + JSON.stringify(t.inputSchema))
    lines.push("")
  }
  return lines.join("\n")
}

// freshPrompt is the whole request as one prompt, for a session that has
// seen none of it.
export function freshPrompt(body, tools, host) {
  const messages = Array.isArray(body.messages) ? body.messages : []
  const last = messages[messages.length - 1]
  const parts = []
  const system = systemText(body)
  if (system) parts.push(`<instructions>\n${system}\n</instructions>`)
  const doc = toolsDoc(tools, host)
  if (doc) parts.push(`<tools>\n${doc}\n</tools>`)
  const history = messages.slice(0, -1).map((m) => `[${m.role}]\n${renderMessage(m)}`).filter((t) => t.trim())
  if (history.length) parts.push(`<conversation>\n${history.join("\n\n")}\n</conversation>`)
  const text = last ? renderMessage(last) : ""
  parts.push(parts.length ? text : guardSlash(text))
  return [{ type: "text", text: parts.join("\n\n") }, ...imagesOf(last)]
}

// nextPrompt is what is new since the turn Vibe answered: the user's
// messages after it.
export function nextPrompt(messages) {
  const text = messages.map(renderMessage).filter((t) => t.trim()).join("\n\n")
  return [{ type: "text", text: guardSlash(text) }, ...messages.flatMap(imagesOf)]
}

export function estimateTokens(body) {
  return Math.ceil(JSON.stringify([body.system ?? "", body.messages ?? [], body.tools ?? []]).length / 4)
}

// Writer is one HTTP response. Its ready is the Response, given at the
// first thing to say (or startMs, for a stream, so a slow first step
// doesn't keep the client waiting on headers), or an error's.
export class Writer {
  constructor({ stream, model, thinking = false, startMs = 20_000, pingMs = 10_000, onCancel }) {
    this.stream = !!stream
    this.model = model
    this.thinkingOK = thinking
    this.id = "msg_" + randomUUID().replace(/-/g, "").slice(0, 24)
    this.content = []
    this.open = null // the block being streamed: {index, type}
    this.index = -1
    this.started = false
    this.finished = false
    this.onCancel = onCancel
    this.ready = new Promise((resolve) => { this.resolve = resolve })
    if (this.stream) {
      this.body = new ReadableStream({
        start: (controller) => { this.controller = controller },
        cancel: () => {
          this.#stopTimers()
          if (!this.finished) {
            this.onCancel?.()
            this.finished = true
          }
        },
      })
      this.startTimer = setTimeout(() => this.#start(), startMs)
      this.startTimer.unref?.()
      this.pingMs = pingMs
    }
  }

  #stopTimers() {
    clearTimeout(this.startTimer)
    clearInterval(this.pinger)
  }

  #send(event, data) {
    if (!this.controller || this.finished) return
    try {
      this.controller.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))
    } catch {}
  }

  #start() {
    if (this.started || this.finished) return
    this.started = true
    clearTimeout(this.startTimer)
    if (!this.stream) return
    this.resolve(new Response(this.body, { status: 200, headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" } }))
    this.#send("message_start", { type: "message_start", message: { id: this.id, type: "message", role: "assistant", model: this.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } } })
    this.pinger = setInterval(() => this.#send("ping", { type: "ping" }), this.pingMs)
    this.pinger.unref?.()
  }

  #close() {
    if (!this.open) return
    this.#send("content_block_stop", { type: "content_block_stop", index: this.open.index })
    this.open = null
  }

  #block(type, startBlock) {
    if (this.open?.type === type && type !== "tool_use") return this.content[this.open.index]
    this.#close()
    this.index++
    const block = JSON.parse(JSON.stringify(startBlock))
    this.content.push(block)
    this.open = { index: this.index, type }
    this.#send("content_block_start", { type: "content_block_start", index: this.index, content_block: startBlock })
    return block
  }

  text(t) {
    if (this.finished || !t) return
    this.#start()
    const block = this.#block("text", { type: "text", text: "" })
    block.text += t
    this.#send("content_block_delta", { type: "content_block_delta", index: this.index, delta: { type: "text_delta", text: t } })
  }

  // split starts the next text in a block of its own
  split() {
    if (!this.finished) this.#close()
  }

  thinking(t) {
    if (this.finished || !t || !this.thinkingOK) return
    this.#start()
    const block = this.#block("thinking", { type: "thinking", thinking: "", signature: "" })
    block.thinking += t
    this.#send("content_block_delta", { type: "content_block_delta", index: this.index, delta: { type: "thinking_delta", thinking: t } })
  }

  toolUse(id, name, input) {
    if (this.finished) return
    this.#start()
    this.#block("tool_use", { type: "tool_use", id, name, input: {} })
    this.content[this.index].input = input ?? {}
    this.#send("content_block_delta", { type: "content_block_delta", index: this.index, delta: { type: "input_json_delta", partial_json: JSON.stringify(input ?? {}) } })
    this.#close()
  }

  end(stopReason, usage = {}) {
    if (this.finished) return
    this.#start()
    this.#close()
    // Mistral counts a cache hit inside input_tokens; Anthropic reports it
    // apart, so take it out or the client bills the prompt twice.
    const total = Math.max(0, usage.input ?? 0)
    const cachedRead = Math.min(Math.max(0, usage.cachedRead ?? 0), total)
    const cachedWrite = Math.min(Math.max(0, usage.cachedWrite ?? 0), total - cachedRead)
    const u = {
      input_tokens: total - cachedRead - cachedWrite,
      output_tokens: usage.output ?? 0,
      cache_read_input_tokens: cachedRead,
      cache_creation_input_tokens: cachedWrite,
    }
    if (this.stream) {
      this.#send("message_delta", { type: "message_delta", delta: { stop_reason: stopReason, stop_sequence: null }, usage: u })
      this.#send("message_stop", { type: "message_stop" })
      this.finished = true
      this.#stopTimers()
      try { this.controller.close() } catch {}
    } else {
      this.finished = true
      this.resolve(new Response(JSON.stringify({ id: this.id, type: "message", role: "assistant", model: this.model, content: this.content, stop_reason: stopReason, stop_sequence: null, usage: u }), { status: 200, headers: { "Content-Type": "application/json" } }))
    }
  }

  fail(status, message, opts = {}) {
    if (this.finished) return
    if (!this.started || !this.stream) {
      this.finished = true
      this.#stopTimers()
      this.resolve(jsonError(status, message, opts))
      return
    }
    this.#close()
    const type = status === 429 ? "rate_limit_error" : status === 400 ? "invalid_request_error" : status === 401 ? "authentication_error" : "api_error"
    this.#send("error", { type: "error", error: { type, message: String(message) } })
    this.finished = true
    this.#stopTimers()
    try { this.controller.close() } catch {}
  }
}
