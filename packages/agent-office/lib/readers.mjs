// What each agent is really doing, read from the session files the agents
// themselves write, as they write them: Claude Code's, Codex's, DeepSeek
// Harness's, Gemini CLI's, Qwen Code's, Pi's and omp's, GitHub Copilot CLI's,
// Kimi Code's, Grok Build's, Cursor's (editor and CLI), and any agent that keeps Claude Code's format
// (Qoder, WorkBuddy, CodeBuddy). Every agent's own record, whatever model it
// talks to: one that never passes magpie's gateway is seen as well as one
// that does.
//
// Pure: a reader takes a file's text or JSONL line iterator and gives a session's facts.
// No I/O of its own; lib/scan.mjs finds and reads the files and knows today.
//
// A session's facts: { agent, id, cwd, title, query, model, started, updated,
//   phase, step, reply, pending, error, turns,
//   messages, tokensToday, turnsToday, context, contextWindow,
//   subagent, parent, profile }
// messages: the last MESSAGES_MAX things said or done, oldest first, each
//   { role: "user"|"assistant"|"tool", text, name?, at }. A tool entry's text
//   is only the tool's name: its arguments may carry secrets.
// tokensToday/turnsToday: local-calendar-day counts from what the file records.
// context/contextWindow: the latest prompt's size and its model window, 0 when
//   the agent's file does not say.
// subagent/parent/profile: a child session and the session (or agent profile)
//   it belongs to.
//
// The Kimi, Grok and Copilot readers adapt the file formats described by
// whatsmyagentdoing (https://github.com/Charonyuu/whatsmyagentdoing, MIT);
// its parser is the reference for their event shapes.
// phase is what its own record last said:
//   "thinking"  a turn is under way, the model has the word
//   "tool"      a tool call it made has no result yet
//   "approval"  it asked to run something and waits for the user's yes
//   "ask"       it asked the user a question and waits for the answer
//   "done"      its turn ended
//   "aborted"   the user stopped it
//   "error"     its turn ended on an error

export const TEXT_MAX = 280
export const QUERY_MAX = 200
export const TITLE_MAX = 48
export const MESSAGES_MAX = 8
export const MESSAGE_TEXT_MAX = 500
export const INTER_MAX = 12
export const RESPONSES_KEPT = 256

export function clip(s, n) {
  s = String(s ?? "").replace(/\s+/g, " ").trim()
  return s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s
}

const ASK_TOOLS = /^(?:askuserquestion|ask_?user(?:_?question)?|request_?user_?input|ask_?followup_?question|ask_?human|exitplanmode|exit_plan_mode|user_?input|ask_user_question|ask_question)$/i

function parseArgs(a) {
  if (a && typeof a === "object") return a
  try { return JSON.parse(a) } catch { return typeof a === "string" ? { input: a } : {} }
}

const INTER_TOOLS = /^(?:delegate_work|note_bot|ask_back|answer_work|cancel_work)$/i
function peerForTool(name, a) {
  const n = String(name || "").split(/__|[.:/]/).filter(Boolean).pop() || ""
  if (n === "answer_work" || n === "ask_back") return ""
  if (n === "cancel_work") { const t = String(a.target || "").trim(); return /^#?W\d+$/i.test(t) ? "" : t }
  return a.to || a.target || ""
}
function isInterTool(name) {
  const n = String(name || "").split(/__|[.:/]/).filter(Boolean).pop() || ""
  return INTER_TOOLS.test(n)
}
function workRef(v) {
  const m = /#?\bW(\d+)\b/i.exec(String(v ?? ""))
  return m ? `#W${m[1]}` : ""
}
function interEvent(s, dir, kind, peer, ref, t, peerKey, toKey) {
  if (!Array.isArray(s.inter)) s.inter = []
  const e = { dir, kind: String(kind || ""), peer: clip(peer, 80), workRef: ref || "", at: t || 0 }
  if (peerKey) e.peerKey = String(peerKey).slice(0, 80)
  if (toKey) e.toKey = String(toKey).slice(0, 80)
  s.inter.push(e)
  while (s.inter.length > INTER_MAX) s.inter.shift()
  return e
}
function completeInter(s, pending, content, t) {
  if (!pending?.inter) return
  const ref = workRef(content)
  if (ref) pending.inter.workRef = ref
  if (t) pending.inter.at = t
}

// a tool call as a person reads it: "Bash · npm test"
export function toolLine(name, args) {
  const a = parseArgs(args)
  const cmd = Array.isArray(a.command) ? a.command.join(" ") : a.command ?? a.cmd
  const target = isInterTool(name) ? (a.to || a.target || a.work || a.workId || a.work_id || "") : ""
  let what = cmd ?? (target || null) ?? a.file_path ?? a.path ?? a.filePath ?? a.pattern ?? a.query ?? a.url ?? a.description ?? a.title ?? a.prompt ?? a.code ?? a.input ?? ""
  if (typeof what !== "string") what = JSON.stringify(what)
  // Codex's code mode wraps a command in JS: show the command
  const inner = /exec_command\(\{\s*cmd:\s*"((?:[^"\\]|\\.)*)"/.exec(what)
  if (inner) what = inner[1].replace(/\\"/g, '"')
  const s = clip(what, 90)
  return s ? `${name} · ${s}` : String(name)
}

function* lines(text) {
  // The scanner supplies complete appended JSONL lines. Consume each batch
  // immediately without retaining raw text or parsed events between updates.
  const input = typeof text === "string" ? text.split("\n") : text || []
  for (const l of input) {
    const line = typeof l === "string" ? l.trimStart() : ""
    if (!line || line[0] !== "{") continue
    try { yield JSON.parse(line) } catch {}
  }
}

function ms(t) {
  if (typeof t === "number") return t < 1e12 ? t * 1000 : t
  const n = Date.parse(t)
  return Number.isFinite(n) ? n : 0
}

// Local calendar day, like the wall clock a person reading the dashboard sees.
function dayKey(t) {
  const d = new Date(t)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}

// Per-day usage lives off the session object: it never travels to the page.
const BUCKETS = new WeakMap() // session -> Map(day -> { turns, tokens })
function bucket(s, t) {
  if (!t) return null
  let days = BUCKETS.get(s)
  if (!days) BUCKETS.set(s, (days = new Map()))
  const k = dayKey(t)
  let b = days.get(k)
  if (!b) days.set(k, (b = { turns: 0, tokens: 0 }))
  return b
}
function countTurn(s, t) {
  const b = bucket(s, t)
  if (b) b.turns++
}
function adjustTokens(s, t, n) {
  if (!Number.isFinite(n) || n === 0) return
  const b = bucket(s, t)
  if (b) b.tokens += n
}
function addTokens(s, t, n) {
  if (!Number.isFinite(n) || n <= 0) return
  const b = bucket(s, t)
  if (b) b.tokens += n
}
export function finalizeUsage(s, now) {
  const b = BUCKETS.get(s)?.get(dayKey(now))
  s.tokensToday = b ? Math.round(b.tokens) : 0
  s.turnsToday = b ? b.turns : 0
}

// Preserve a trailing separator until the next chunk, but normalize runs so
// whitespace-only chunks cannot consume the whole bounded text buffer.
function appendChunk(text, chunk, max) {
  return (text + String(chunk ?? "")).replace(/\s+/g, " ").trimStart().slice(0, max + 2)
}

// A tool's arguments can hold secrets; a message keeps only its name.
const STREAMS = new WeakMap() // session -> { role, text, msg }
function streamMsg(s, role, chunk, t) {
  let st = STREAMS.get(s)
  if (!st && !chunk) return
  if (!st || st.role !== role) {
    st = { role, text: "", msg: { role, text: "", at: t || 0 } }
    s.messages.push(st.msg)
    STREAMS.set(s, st)
    while (s.messages.length > MESSAGES_MAX) s.messages.shift()
  }
  // Keep raw, bounded text between chunks; clip only the displayed value.
  // Trimming each chunk turns ["hello ", "world"] into "helloworld".
  st.text = appendChunk(st.text, chunk, MESSAGE_TEXT_MAX)
  st.msg.text = clip(st.text, MESSAGE_TEXT_MAX)
}
function endStream(s) { STREAMS.delete(s) }

function message(s, role, text, t, name, stream = false) {
  if (!text) return
  if (stream) { streamMsg(s, role, text, t); return }
  endStream(s)
  const m = { role, text: clip(text, MESSAGE_TEXT_MAX), at: t || 0 }
  if (name) m.name = String(name)
  s.messages.push(m)
  while (s.messages.length > MESSAGES_MAX) s.messages.shift()
}

function textOf(content) {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content.map((c) => (typeof c === "string" ? c : c && (c.type === "text" || c.type === "input_text" || c.type === "output_text") ? c.text || "" : "")).filter(Boolean).join("\n")
}

// what a person typed, not what the agent's harness wraps around it
function realPrompt(t) {
  t = String(t ?? "").trim()
  if (!t) return ""
  // what the agent put in itself: the environment, instructions, AGENTS.md
  if (t.startsWith("<") || t.startsWith("# AGENTS.md") || t.startsWith("# Files mentioned by the user")) return ""
  if (/^\[Request interrupted/.test(t)) return ""
  if (/^Caveat: The messages below/.test(t)) return ""
  return t
}

function base(p) {
  const s = String(p ?? "").replace(/[\\/]+$/, "")
  return s.slice(Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\")) + 1)
}

function fresh(agent, id) {
  return { agent, id, cwd: "", project: "", title: "", query: "", model: "", started: 0, updated: 0,
    phase: "", step: "", stepName: "", reply: "", pending: [], error: "", turns: 0,
    messages: [], tokensToday: 0, turnsToday: 0, context: 0, contextWindow: 0,
    subagent: false, parent: "", profile: "", inter: [] }
}

function touch(s, t) {
  if (!t) return
  if (!s.started || t < s.started) s.started = t
  if (t > s.updated) s.updated = t
}

function prompted(s, text, t) {
  const q = realPrompt(text)
  if (!q) return false
  s.query = clip(q, QUERY_MAX)
  if (!s.title) s.title = clip(q, TITLE_MAX)
  s.turns++
  countTurn(s, t)
  s.phase = "thinking"
  s.reply = ""
  s.error = ""
  s.pending = []
  message(s, "user", q, t)
  touch(s, t)
  return true
}

function called(s, id, name, args, t) {
  const line = toolLine(name, args)
  const a = parseArgs(args)
  const pending = { id: String(id || line), name: String(name), line, at: t }
  if (isInterTool(name)) pending.inter = interEvent(s, "out", name, peerForTool(name, a), workRef(a.work || a.workId || a.work_id || a.target), t)
  s.pending.push(pending)
  s.step = line
  s.stepName = String(name)
  s.phase = ASK_TOOLS.test(name) ? "ask" : "tool"
  message(s, "tool", String(name || "tool"), t, String(name || "tool"))
  touch(s, t)
}

function answered(s, id, t) {
  const i = s.pending.findIndex((p) => p.id === String(id))
  if (i >= 0) s.pending.splice(i, 1)
  else if (!id) s.pending.shift()
  if (!s.pending.length && (s.phase === "tool" || s.phase === "approval" || s.phase === "ask")) s.phase = "thinking"
  touch(s, t)
}

// ---- WorkBuddy / CodeBuddy -------------------------------------------------
// <home>/projects/<folder>/<session>.jsonl beside Claude Code's ai-title and
// file-history-snapshot records, but each message and tool call is an OpenAI
// Agents item: { type: "message", role, content: [input_text|output_text],
// status }, { type: "reasoning" }, { type: "function_call", callId, name,
// arguments } and { type: "function_call_result", callId, status }. What the
// user typed sits in <user_query> after the harness's <system-reminder>. A
// stop is an assistant message with status "incomplete" and the error
// "Request was aborted."; any other incomplete one ended on an error.
const ITEM_TYPES = new Set(["message", "reasoning", "function_call", "function_call_result"])
const USER_QUERY = /<user_query>([\s\S]*?)<\/user_query>/g

function buddyItem(s, d, t, counted) {
  const pd = d.providerData && typeof d.providerData === "object" ? d.providerData : {}
  if (d.type === "message" && d.role === "user") {
    // history put back into a session (a fork, a resend) runs nothing
    if (pd.skipRun) return
    const txt = textOf(d.content)
    const asked = [...txt.matchAll(USER_QUERY)].map((x) => x[1].trim()).filter(Boolean).join("\n")
    if (prompted(s, asked || txt, t)) return
    // only the harness's own words (a reminder, "please continue"): the
    // agent still runs on them
    if (txt.trim()) { s.phase = "thinking"; s.error = ""; touch(s, t) }
    return
  }
  if (pd.model) s.model = String(pd.model)
  const u = pd.usage
  if (u && typeof u === "object") {
    const n = (k) => (Number.isFinite(u[k]) ? u[k] : 0)
    const cached = (Array.isArray(u.inputTokensDetails) ? u.inputTokensDetails : [u.inputTokensDetails])
      .reduce((a, x) => a + (Number.isFinite(x?.cached_tokens) ? x.cached_tokens : 0), 0)
    const prompt = n("inputTokens"), out = n("outputTokens")
    if (prompt + out > 0) s.context = prompt + out
    // one response's usage rides on each item it made: count it once
    const key = pd.messageId || pd.conversationRequestId || ""
    if (!key || !counted.has(key)) {
      if (key) counted.add(key)
      addTokens(s, t, Math.max(0, prompt - cached) + out)
    }
  }
  if (d.type === "reasoning") {
    if (s.phase !== "tool" && s.phase !== "ask") s.phase = "thinking"
    touch(s, t)
    return
  }
  if (d.type === "function_call") { called(s, d.callId || d.id, d.name, d.arguments, t); return }
  if (d.type === "function_call_result") {
    // a streaming tool rewrites its result while it runs
    if (d.status === "in_progress") { touch(s, t); return }
    answered(s, d.callId || d.id, t)
    return
  }
  if (d.type !== "message" || d.role !== "assistant") return
  const txt = textOf(d.content).trim()
  if (d.status === "incomplete") {
    const why = String(pd.error?.message || "")
    if (/^Request was aborted/i.test(why) || /^Interrupted by user$/i.test(txt)) s.phase = "aborted"
    else { s.phase = "error"; s.error = clip(why || txt, 160) }
    s.pending = []
    touch(s, t)
    return
  }
  if (txt) { s.reply = clip(txt, TEXT_MAX); message(s, "assistant", txt, t) }
  // a reply with calls of its own still waiting is not the turn's end
  if (d.status === "in_progress") s.phase = "thinking"
  else if (!s.pending.length) s.phase = "done"
  touch(s, t)
}

// ---- Claude Code (and the agents that keep its format) ---------------------
// ~/.claude/projects/<folder>/<session>.jsonl: one line per message; an
// assistant message with tool_use blocks, then a user message whose
// tool_result blocks answer them; stop_reason "end_turn" ends the turn.
function claudeEvents(s, opts) {
  if (opts.subagent) s.subagent = true
  // kept on the reader's state, not in this closure, so a checkpoint
  // (createSessionReader's snapshot) carries them
  const responseUsage = (opts.responseUsage ||= new Map())
  const buddyUsage = (opts.buddyUsage ||= new Set())
  return (d) => {
    const t = ms(d.timestamp)
    if (d.sessionId && !s.id) s.id = d.sessionId
    if (d.cwd) { s.cwd = d.cwd; s.project = base(d.cwd) }
    if (d.type === "custom-title" && d.customTitle) { s.title = clip(d.customTitle, TITLE_MAX); s.named = true }
    else if (d.type === "ai-title" && d.aiTitle && !s.named) s.title = clip(d.aiTitle, TITLE_MAX)
    if (d.isSidechain && !s.subagent) return
    // WorkBuddy and CodeBuddy write the same folders and title records, but
    // their messages and tool calls as OpenAI Agents items (#2444)
    if (ITEM_TYPES.has(d.type)) { buddyItem(s, d, t, buddyUsage); return }
    const m = d.message
    if (!m) return
    if (d.type === "user" && m.role === "user") {
      if (Array.isArray(m.content)) {
        let results = 0
        for (const b of m.content) if (b?.type === "tool_result") { answered(s, b.tool_use_id, t); results++ }
        if (results) return
        const txt = textOf(m.content)
        if (/^\[Request interrupted/.test(txt.trim())) { s.phase = "aborted"; s.pending = []; touch(s, t); return }
        if (!d.isMeta) prompted(s, txt, t)
      } else if (!d.isMeta) {
        if (/^\[Request interrupted/.test(String(m.content).trim())) { s.phase = "aborted"; s.pending = []; touch(s, t); return }
        prompted(s, m.content, t)
      }
      return
    }
    if (d.type === "assistant" && m.role === "assistant") {
      if (m.model && m.model !== "<synthetic>") s.model = m.model
      // A response can appear once per content block, with a later block
      // updating its output usage. Count its final record once, even if other
      // responses were interleaved between its blocks.
      const u = m.usage
      if (u && typeof u === "object") {
        const n = (k) => (Number.isFinite(u[k]) ? u[k] : 0)
        const prompt = n("input_tokens") + n("cache_creation_input_tokens") + n("cache_read_input_tokens")
        const out = n("output_tokens")
        if (prompt + out > 0) {
          s.context = prompt + out
          // A prompt past 200k is the long-context window; Claude does not
          // record the window itself.
          s.contextWindow = s.context > 200_000 ? 1_000_000 : 200_000
        }
        const tokens = n("input_tokens") + n("cache_creation_input_tokens") + out
        if (m.id != null) {
          const old = responseUsage.get(m.id)
          if (old) { adjustTokens(s, old.t, -old.tokens); responseUsage.delete(m.id) }
          responseUsage.set(m.id, { t, tokens })
          // A response's blocks are written together; a long session made
          // hundreds of thousands of responses, kept here for good (34 MB
          // of a checkpoint, most of the reader's heap). Keep the latest.
          if (responseUsage.size > RESPONSES_KEPT) responseUsage.delete(responseUsage.keys().next().value)
          addTokens(s, t, tokens)
        }
        else addTokens(s, t, tokens)
      }
      const blocks = Array.isArray(m.content) ? m.content : []
      const txt = blocks.filter((b) => b?.type === "text").map((b) => b.text).join("\n").trim()
      if (txt) { s.reply = clip(txt, TEXT_MAX); message(s, "assistant", txt, t) }
      for (const b of blocks) if (b?.type === "tool_use") called(s, b.id, b.name, b.input, t)
      if (d.isApiErrorMessage) { s.phase = "error"; s.error = clip(txt, 160); s.pending = [] }
      else if (m.stop_reason === "end_turn" || m.stop_reason === "stop_sequence") { s.phase = "done"; s.pending = [] }
      else if (!blocks.some((b) => b?.type === "tool_use") && s.phase !== "tool") s.phase = "thinking"
      touch(s, t)
    }
  }
}

// ---- Codex ----------------------------------------------------------------
// ~/.codex/sessions/YYYY/MM/DD/rollout-…-<thread>.jsonl: session_meta, then
// response_items (messages, function_call / custom_tool_call and their
// outputs) and event_msgs (task_started, task_complete, turn_aborted,
// *_approval_request, error).
function codexEvents(s, opts) {
  return (d) => {
    const t = ms(d.timestamp)
    const p = d.payload || {}
    if (d.type === "session_meta") {
      s.id = p.id || p.session_id || s.id
      if (p.cwd) { s.cwd = p.cwd; s.project = base(p.cwd) }
      touch(s, ms(p.timestamp) || t)
      return
    }
    if (d.type === "turn_context" && p.cwd) { s.cwd = p.cwd; s.project = base(p.cwd); if (p.model) s.model = p.model }
    if (d.type === "event_msg") {
      switch (p.type) {
        case "thread_settings_applied": if (p.thread_settings?.model) s.model = p.thread_settings.model; break
        case "thread_name_updated": if (p.thread_name) s.title = clip(p.thread_name, TITLE_MAX); break
        case "task_started": s.phase = "thinking"; s.pending = []; s.error = ""; touch(s, t); break
        case "user_message": prompted(s, p.message, t); break
        case "item_completed":
          if (p.item?.type === "UserMessage") prompted(s, textOf(p.item.content), t)
          break
        case "exec_approval_request": case "apply_patch_approval_request": case "request_permissions":
          s.phase = "approval"
          s.stepName = p.command ? "shell" : p.type === "apply_patch_approval_request" ? "apply_patch" : "request_permissions"
          s.step = p.command ? toolLine("shell", { command: p.command }) : s.stepName
          touch(s, t)
          break
        case "request_user_input": s.phase = "ask"; touch(s, t); break
        case "token_count": {
          const last = p.info?.last_token_usage
          if (last && typeof last === "object") {
            const n = (k) => (Number.isFinite(last[k]) ? last[k] : 0)
            s.context = n("input_tokens") + n("output_tokens")
            if (Number.isFinite(p.info?.model_context_window) && p.info.model_context_window > 0) s.contextWindow = p.info.model_context_window
            addTokens(s, t, n("input_tokens") - n("cached_input_tokens") + n("output_tokens"))
          }
          break
        }
        case "agent_message": if (p.message) { s.reply = clip(p.message, TEXT_MAX); message(s, "assistant", p.message, t) } touch(s, t); break
        case "task_complete":
          s.phase = "done"; s.pending = []
          if (p.last_agent_message) { s.reply = clip(p.last_agent_message, TEXT_MAX); message(s, "assistant", p.last_agent_message, ms(p.completed_at) || t) }
          touch(s, ms(p.completed_at) || t)
          break
        case "turn_aborted": s.phase = "aborted"; s.pending = []; touch(s, ms(p.completed_at) || t); break
        case "error": s.phase = "error"; s.error = clip(p.message, 160); s.pending = []; touch(s, t); break
      }
      return
    }
    if (d.type === "response_item") {
      switch (p.type) {
        case "function_call": called(s, p.call_id, p.name, p.arguments, t); break
        case "custom_tool_call": called(s, p.call_id, p.name, p.input, t); break
        case "local_shell_call": called(s, p.call_id, "shell", { command: p.action?.command }, t); break
        case "function_call_output": case "custom_tool_call_output": case "local_shell_call_output": answered(s, p.call_id, t); break
        case "message":
          if (p.role === "assistant") { const x = textOf(p.content).trim(); if (x) { s.reply = clip(x, TEXT_MAX); message(s, "assistant", x, t) } }
          touch(s, t)
          break
        case "reasoning": if (s.phase !== "tool" && s.phase !== "approval") s.phase = s.phase === "done" ? "done" : "thinking"; touch(s, t); break
      }
    }
  }
}

// ---- DeepSeek Harness -----------------------------------------------------
// ~/.dsh/sessions/<folder>/<session>/session.v4.jsonl.zstd: typed events —
// session, turn/start, tool/call, approval/asked, approval/decided,
// tool/result, assistant/message, turn/end {reason: completed|aborted|error}.
function dshEvents(s, opts) {
  return (d) => {
    const t = ms(d.time || d.createdAt)
    const x = d.data || {}
    switch (d.type) {
      case "session": s.id = d.id || s.id; if (d.cwd) { s.cwd = d.cwd; s.project = base(d.cwd) } touch(s, ms(d.createdAt)); break
      case "session/title": if (x.title) s.title = clip(x.title, TITLE_MAX); break
      case "working-directory/change": if (x.cwd || x.to) { s.cwd = x.cwd || x.to; s.project = base(s.cwd) } break
      case "model/selection": if (x.model) s.model = x.model; break
      case "user/message":
        if (x.source?.kind === "bot") {
          {
            const src = x.source
            const ref = workRef(src.workRef || "") || workRef(textOf(x.content))
            const role = String(src.role || "bot")
            if (role === "post") {
              const routeKind = String(src.route?.kind || "visible")
              const kind = routeKind === "result" ? "reply" : routeKind === "request" ? "request" : "post"
              const rawTo = Array.isArray(src.route?.to) ? src.route.to.filter((v) => typeof v === "string" && v) : []
              const targets = rawTo.length ? rawTo.slice(0, 8) : [""]
              for (const toKey of targets) {
                const e = interEvent(s, "in", kind, src.senderName || "", ref, t, src.senderSessionId || "", toKey || undefined)
                if (src.senderSessionId) e.fromKey = String(src.senderSessionId).slice(0, 80)
              }
            } else {
              interEvent(s, "in", role, src.senderName || "", ref, t, src.senderSessionId || "")
            }
          }
          touch(s, t)
        } else if (x.source?.kind === "user") prompted(s, textOf(x.content), t)
        break
      case "turn/start": s.phase = "thinking"; s.pending = []; s.error = ""; touch(s, t); break
      case "tool/call": called(s, x.callId, x.name, x.arguments, t); break
      case "tool/ptc-dispatch-start": called(s, x.subCallId, x.name, x.arguments, t); break
      case "approval/asked": s.phase = "approval"; touch(s, t); break
      case "approval/decided": if (s.phase === "approval") s.phase = s.pending.length ? "tool" : "thinking"; touch(s, t); break
      case "tool/result": {
        const id = x.message?.toolCallId || x.message?.source?.callId
        const pending = s.pending.find((p) => p.id === String(id))
        answered(s, id, t)
        completeInter(s, pending, textOf(x.message?.content || x.content), t)
        break
      }
      case "tool/ptc-dispatch": {
        const pending = s.pending.find((p) => p.id === String(x.subCallId))
        answered(s, x.subCallId, t)
        completeInter(s, pending, textOf(x.content), t)
        break
      }
      case "assistant/message": {
        const c = x.message?.content
        const txt = Array.isArray(c) ? c.filter((b) => b?.type === "text").map((b) => b.text).join("\n").trim() : ""
        if (txt) { s.reply = clip(txt, TEXT_MAX); message(s, "assistant", txt, t) }
        touch(s, t)
        break
      }
      case "turn/end": {
        const k = x.reason?.kind
        s.pending = []
        if (k === "aborted") s.phase = "aborted"
        else if (k === "error") { s.phase = "error"; s.error = clip(x.reason?.error?.message, 160) }
        else s.phase = "done"
        touch(s, t)
        break
      }
    }
  }
}

// ---- Gemini CLI / Qwen Code -----------------------------------------------
// ~/.gemini/tmp/<project>/chats/session-*.json(l): messages, the model's
// with toolCalls each carrying a status (scheduled, awaiting_approval,
// executing, success, error, cancelled).
function geminiEvents(s, opts) {
  const seenTools = new Set()
  return (m) => {
    const t = ms(m.timestamp)
    if (m.type === "user") {
      const txt = typeof m.content === "string" ? m.content : textOf(m.content)
      if (!/functionResponse/.test(JSON.stringify(m.content || ""))) prompted(s, txt, t)
      return
    }
    if (m.type === "gemini" || m.type === "model" || m.type === "assistant") {
      if (m.model) s.model = m.model
      const txt = typeof m.content === "string" ? m.content : textOf(m.content)
      if (txt.trim()) { s.reply = clip(txt, TEXT_MAX); message(s, "assistant", txt, t) }
      const calls = Array.isArray(m.toolCalls) ? m.toolCalls : []
      s.pending = []
      s.phase = "thinking"
      for (const c of calls) {
        const st = String(c.status || "").toLowerCase()
        if (c.name) s.stepName = String(c.name)
        if (c.name && !seenTools.has(c.id || c.name)) { seenTools.add(c.id || c.name); message(s, "tool", String(c.name), t, String(c.name)) }
        if (st === "awaiting_approval") { s.phase = "approval"; s.step = toolLine(c.name, c.args) }
        else if (st === "scheduled" || st === "executing" || st === "validating") { s.pending.push({ id: c.id, name: c.name, line: toolLine(c.name, c.args), at: t }); s.step = toolLine(c.name, c.args) }
        else if (c.name) s.step = toolLine(c.name, c.args)
      }
      if (s.phase !== "approval") s.phase = s.pending.length ? "tool" : calls.length ? "thinking" : "done"
      touch(s, t)
    }
    if (m.type === "error") { s.phase = "error"; s.error = clip(m.content, 160); touch(s, t) }
    if (m.type === "info" && /cancel/i.test(String(m.content))) { s.phase = "aborted"; touch(s, t) }
  }
}

// ---- Pi / omp ----------------------------------------------------------------
// ~/.pi/agent/sessions/<folder>/<time>_<id>.jsonl: a session header, then
// message lines whose message has a role (user, assistant, toolResult) and,
// for the assistant, a stopReason (stop, toolUse, aborted, error).
function piEvents(s, opts) {
  if (opts.subagent) s.subagent = true
  return (d) => {
    const t = ms(d.timestamp)
    if (d.type === "session") {
      s.id = d.id || s.id
      if (d.cwd) { s.cwd = d.cwd; s.project = base(d.cwd) }
      if (typeof d.parentSession === "string" && d.parentSession) {
        s.subagent = true
        if (!s.parent) s.parent = base(d.parentSession).replace(/\.jsonl?$/, "").replace(/^\d{4}-\d{2}-\d{2}T[^_]+_/, "")
      }
      touch(s, t)
      return
    }
    if (d.type === "session_info" && d.name) s.title = clip(d.name, TITLE_MAX)
    if ((d.type === "title" || d.type === "title_change") && typeof d.title === "string" && d.title.trim()) s.title = clip(d.title, TITLE_MAX)
    if (d.type === "model_change") s.model = d.modelId || d.model || s.model
    const m = d.message
    if (d.type !== "message" || !m) return
    if (m.role === "user") { prompted(s, textOf(m.content), t); return }
    if (m.role === "toolResult") { answered(s, m.toolCallId, t); return }
    if (m.role === "assistant") {
      if (m.model) s.model = m.model
      const u = m.usage
      if (u && typeof u === "object") {
        const n = (k) => (Number.isFinite(u[k]) && u[k] > 0 ? u[k] : 0)
        const input = n("input")
        const cacheRead = n("cacheRead")
        const cacheWrite = n("cacheWrite")
        const out = n("output")
        const prompt = input + cacheRead + cacheWrite
        if (prompt > 0) s.context = prompt
        // totalTokens includes cacheRead. Daily usage bills input, cache
        // writes, and output — the same split Claude uses for cache creation.
        // A missing total falls back to those parts; a missing cacheRead
        // subtracts nothing.
        const total = n("totalTokens")
        addTokens(s, t, total > 0 ? Math.max(0, total - cacheRead) : input + cacheWrite + out)
      }
      const parts = Array.isArray(m.content) ? m.content : []
      const txt = parts.filter((p) => p?.type === "text").map((p) => p.text).join("\n").trim()
      if (txt) { s.reply = clip(txt, TEXT_MAX); message(s, "assistant", txt, t) }
      for (const p of parts) if (p?.type === "toolCall") called(s, p.id, p.name, p.arguments, t)
      if (m.stopReason === "stop" || m.stopReason === "length") { s.phase = "done"; s.pending = [] }
      else if (m.stopReason === "aborted") { s.phase = "aborted"; s.pending = [] }
      else if (m.stopReason === "error") { s.phase = "error"; s.error = clip(m.errorMessage, 160); s.pending = [] }
      touch(s, t)
    }
  }
}

// ---- GitHub Copilot CLI ----------------------------------------------------
// ~/.copilot/session-state/<session>/events.jsonl: session.start, user.message,
// assistant.message, tool.execution_start / _complete / _error, session.end.
// The event shapes follow whatsmyagentdoing's Copilot parser (MIT).
function extractCopilotText(value, depth = 0) {
  if (value == null || depth > 4) return ""
  if (typeof value === "string") return value
  if (Array.isArray(value)) return value.map((v) => extractCopilotText(v, depth + 1)).join("\n")
  if (typeof value === "object") {
    if (typeof value.text === "string") return value.text
    if (typeof value.content === "string") return value.content
    if (Array.isArray(value.content)) return extractCopilotText(value.content, depth + 1)
    if (typeof value.message === "string") return value.message
  }
  return ""
}

function copilotEvents(s, opts) {
  return (d) => {
    if (!d || typeof d !== "object") return
    const data = d.data || d
    const t = ms(d.timestamp) || ms(data.startTime) || ms(data.timestamp)
    switch (d.type) {
      case "session.start":
        if (data.context?.cwd) { s.cwd = data.context.cwd; s.project = base(s.cwd) }
        else if (data.context?.gitRoot) { s.cwd = data.context.gitRoot; s.project = base(s.cwd) }
        if (data.selectedModel) s.model = data.selectedModel
        touch(s, ms(data.startTime) || t)
        break
      case "user.message":
        prompted(s, extractCopilotText(data.content ?? data.transformedContent ?? data.prompt), t)
        break
      case "assistant.message": {
        const txt = extractCopilotText(data.content ?? data.message)
        if (txt) { s.reply = clip(txt, TEXT_MAX); message(s, "assistant", txt, t) }
        if (data.model) s.model = data.model
        if (s.phase !== "tool" && s.phase !== "approval" && s.phase !== "ask") s.phase = "thinking"
        touch(s, t)
        break
      }
      case "tool.execution_start": {
        const name = data.toolName || data.tool_name || "tool"
        const callId = data.toolCallId || data.callId || data.id
        // The message keeps the name only; arguments may hold secrets.
        called(s, callId, name, {}, t)
        break
      }
      case "tool.execution_complete":
        answered(s, data.toolCallId || data.callId || data.id, t)
        if (data.model) s.model = data.model
        break
      case "tool.execution_error":
        s.phase = "error"; s.error = clip(data.message || "Tool error", 160); touch(s, t)
        break
      case "session.end": s.phase = "done"; s.pending = []; touch(s, t); break
      case "session.error": s.phase = "error"; s.error = clip(data.message || data.error, 160); touch(s, t); break
    }
  }
}

// ---- Kimi Code --------------------------------------------------------------
// ~/.kimi-code/sessions/<project>/<session>/agents/<agent>/wire.jsonl, with
// <session>/state.json for cwd/title. A child agent is a session of its own:
// id "<session>/<agent>", parent "<session>". Event names and shapes follow
// whatsmyagentdoing's Kimi reader (MIT).
function kimiEvents(s, opts) {
  const rawId = String(s.id || "")
  if (rawId.includes("/")) { s.subagent = true; s.parent = rawId.slice(0, rawId.lastIndexOf("/")) }
  const approvals = new Map() // id -> "approval" | "ask"
  const sync = () => {
    if (approvals.size) { s.phase = approvals.values().next().value; return }
    s.phase = s.pending.length ? "tool" : "thinking"
  }
  const ended = (reason, t, err) => {
    endStream(s)
    s.pending = []; approvals.clear()
    const k = String(reason || "").toLowerCase()
    if (["cancelled", "canceled", "aborted", "interrupted", "max-tokens", "max_tokens"].includes(k)) s.phase = "aborted"
    else if (["error", "failed", "failure"].includes(k)) { s.phase = "error"; s.error = clip(err || "Turn failed", 160) }
    else s.phase = "done"
    touch(s, t)
  }
  return (d) => {
    const t = ms(d.time)
    const e = d.event || {}
    switch (d.type) {
      case "profile.bind":
        if (d.modelAlias) s.model = d.modelAlias
        if (d.environmentDisclosure?.cwd) { s.cwd = d.environmentDisclosure.cwd; s.project = base(s.cwd) }
        break
      case "turn.prompt":
        endStream(s)
        s.pending = []; approvals.clear()
        if (!prompted(s, textOf(d.input), t)) { s.phase = "thinking"; s.reply = ""; touch(s, t) }
        break
      case "agent.turn.started":
        endStream(s)
        s.pending = []; approvals.clear(); s.reply = ""; s.phase = "thinking"; s.error = ""
        touch(s, t)
        break
      case "llm.request":
        if (d.modelAlias || d.model) s.model = d.modelAlias || d.model
        if (s.phase !== "tool" && s.phase !== "approval" && s.phase !== "ask") s.phase = "thinking"
        break
      case "interaction.request":
        approvals.set(String(d.id || ""), d.kind === "question" ? "ask" : "approval")
        s.stepName = d.kind === "question" ? "Question" : "Approval"
        s.step = s.stepName
        s.phase = approvals.get(String(d.id || ""))
        touch(s, t)
        break
      case "interaction.resolved":
        approvals.delete(String(d.id || "")); sync(); touch(s, t)
        break
      case "turn.cancel": case "prompt.aborted":
        ended("cancelled", t)
        break
      case "turn.ended":
        ended(d.reason, t, d.error?.message || d.error)
        break
      case "agent.turn.ended":
        ended(d.outcome, t, d.error?.message || d.error)
        break
      case "forked":
        endStream(s)
        s.pending = []; approvals.clear(); s.reply = ""; s.query = ""; s.phase = "thinking"; touch(s, t)
        break
      case "context.append_loop_event":
        switch (e.type) {
          case "step.begin": s.reply = ""; endStream(s); sync(); touch(s, t); break
          case "tool.call": called(s, e.toolCallId, e.name, e.arguments || e.args, t); if (approvals.size) sync(); break
          case "tool.result": answered(s, e.toolCallId, t); if (approvals.size) sync(); break
          case "content.part":
            if (e.part?.type === "text" && e.part.text) {
              message(s, "assistant", e.part.text, t, undefined, true)
              s.reply = clip(STREAMS.get(s).text, TEXT_MAX)
              if (s.phase !== "tool" && s.phase !== "approval" && s.phase !== "ask") s.phase = "thinking"
              touch(s, t)
            } else if (e.part?.type === "think") {
              if (s.phase !== "tool" && s.phase !== "approval" && s.phase !== "ask") s.phase = "thinking"
            }
            break
          // step.end and usage.record end a model call, not the turn
        }
        break
      case "usage.record": {
        const u = d.usage || d.data?.usage || e.usage
        if (u && typeof u === "object") {
          const n = (k) => (Number.isFinite(u[k]) ? u[k] : 0)
          const add = n("inputTokens") + n("outputTokens") || n("input_tokens") + n("output_tokens")
          addTokens(s, t, add)
        }
        break
      }
    }
  }
}

// ---- Grok Build -------------------------------------------------------------
// ~/.grok/sessions/<project>/<session>/updates.jsonl, with summary.json for
// cwd/title/model and an explicit subagent kind. Each line is
// { timestamp (seconds), params: { update: { sessionUpdate, ... } } }; ACP
// chunk types follow whatsmyagentdoing's Grok reader (MIT).
function grokEvents(s, opts) {
  let previous = ""
  let userBuf = ""
  let userTurn = null
  let userPrompted = false
  let replyStream = null
  let replyBuf = ""
  const completeTool = (callId, title) => {
    const i = s.pending.findIndex((p) => p.id === String(callId))
    if (i >= 0) {
      if (title) { s.pending[i].name = String(title); s.pending[i].line = String(title) }
      s.pending.splice(i, 1)
    }
    if (!s.pending.length && s.phase === "tool") s.phase = "thinking"
  }
  return (d) => {
    const p = d.params || {}
    const e = p.update || {}
    const type = e.sessionUpdate
    const t = ms(d.timestamp)
    const tm = p._meta || {}
    const start = Number.isFinite(tm.turnStartMs) ? tm.turnStartMs : t
    switch (type) {
      case "user_message_chunk": {
        if (previous !== type || (Number.isFinite(tm.turnStartMs) && tm.turnStartMs !== userTurn)) {
          endStream(s)
          replyStream = null
          replyBuf = ""
          userBuf = ""
          userPrompted = false
          userTurn = start
        }
        userBuf = appendChunk(userBuf, e.content?.text, MESSAGE_TEXT_MAX)
        if (!userPrompted) userPrompted = prompted(s, userBuf, start)
        if (userPrompted) {
          s.query = clip(userBuf, QUERY_MAX)
          if (s.turns === 1) s.title = clip(userBuf, TITLE_MAX)
          const last = s.messages[s.messages.length - 1]
          if (last?.role === "user") last.text = clip(userBuf, MESSAGE_TEXT_MAX)
        }
        if (e._meta?.modelId || tm.modelId) s.model = e._meta?.modelId || tm.modelId
        if (s.phase !== "tool" && s.phase !== "approval" && s.phase !== "ask") s.phase = "thinking"
        touch(s, start)
        break
      }
      case "agent_thought_chunk":
        if (s.phase !== "tool" && s.phase !== "approval" && s.phase !== "ask") s.phase = "thinking"
        touch(s, t)
        break
      case "agent_message_chunk": {
        const streamStart = tm.streamStartMs
        if ((streamStart != null && streamStart !== replyStream) || (streamStart == null && previous !== type)) {
          replyStream = streamStart ?? null
          replyBuf = ""
          endStream(s)
        }
        replyBuf = appendChunk(replyBuf, e.content?.text, TEXT_MAX)
        if (replyBuf) s.reply = clip(replyBuf, TEXT_MAX)
        message(s, "assistant", e.content?.text || "", t, undefined, true)
        if (s.phase !== "tool" && s.phase !== "approval" && s.phase !== "ask") s.phase = "thinking"
        touch(s, t)
        break
      }
      case "tool_call":
      case "tool_call_update": {
        const callId = e.toolCallId || e.id
        const title = e.title || e._meta?.["x.ai/tool"]?.name || tm?.updateParams?.title
        const status = String(e.status || tm.updateParams?.status || "").toLowerCase()
        const done = ["completed", "complete", "failed"].includes(status)
        if (done) completeTool(callId, title)
        else if (callId) {
          const existing = s.pending.find((x) => x.id === String(callId))
          if (existing) {
            if (title) { existing.name = String(title); existing.line = String(title); s.stepName = String(title); s.step = String(title) }
          } else {
            called(s, callId, title || "Tool", {}, t)
          }
          if (s.phase !== "approval" && s.phase !== "ask") s.phase = "tool"
        }
        touch(s, t)
        break
      }
      case "turn_completed": {
        s.pending = []
        const reason = String(e.stop_reason || "").toLowerCase()
        if (reason === "rate_limit") { s.phase = "error"; s.error = "Rate limited" }
        else if (["max_tokens", "refusal", "cancelled", "canceled", "interrupted", "aborted"].includes(reason)) s.phase = "aborted"
        else if (["error", "failed"].includes(reason)) { s.phase = "error"; s.error = "Turn failed" }
        else s.phase = "done"
        touch(s, t)
        break
      }
      case "retry_state":
        if (s.phase !== "tool" && s.phase !== "approval" && s.phase !== "ask") s.phase = "thinking"
        break
    }
    if (type) previous = type
  }
}

// ---- Cursor (cursor-agent and the editor's agent) --------------------------
// <CURSOR_DATA_DIR or ~/.cursor>/projects/<cwd as a slug>/agent-transcripts/
// <chat>/<chat>.jsonl (older builds: agent-transcripts/<chat>.jsonl). One
// line a message, {role, message: {content: [{type: "text"|"tool_use", …}]}},
// with no time of its own and no tool results: the next assistant line is
// the tool answered. A user line wraps what was typed in <user_query>, after
// a <timestamp> ("Tuesday, Nov 10, 2026, 1:18 PM (UTC+8)"). cursor-agent ends
// each turn with {type: "turn_ended", status: "success"|"error", error}.
// The requests go to Cursor's servers, which keep the tokens: none here.
const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 }
export function cursorStamp(text) {
  const m = /<timestamp>[^<]*?([A-Z][a-z]{2})[a-z]* (\d{1,2}), (\d{4}),? (\d{1,2}):(\d{2})(?::(\d{2}))? ?([AP]M)?\s*\((?:UTC|GMT)(?:([+-])(\d{1,2})(?::?(\d{2}))?)?\)/.exec(String(text ?? ""))
  if (!m) return 0
  const month = MONTHS[m[1].toLowerCase()]
  if (month === undefined) return 0
  let h = Number(m[4]) % (m[7] ? 12 : 24)
  if (m[7] === "PM") h += 12
  const off = m[8] ? (m[8] === "-" ? -1 : 1) * (Number(m[9]) * 60 + Number(m[10] || 0)) : 0
  return Date.UTC(Number(m[3]), month, Number(m[2]), h, Number(m[5]), Number(m[6] || 0)) - off * 60e3
}
// what was typed: the <user_query> blocks, else the words outside Cursor's
// own tags; "" for a line Cursor wrote itself
export function cursorTyped(text) {
  const all = String(text ?? "")
  const qs = [...all.matchAll(/<user_query>([\s\S]*?)<\/user_query>/g)].map((m) => m[1].trim()).filter(Boolean)
  if (qs.length) return qs.join("\n")
  const rest = all.replace(/<(timestamp|user_info|rules|system_reminder|attached_files|open_and_recently_viewed_files|git_status|project_layout)>[\s\S]*?<\/\1>/g, "").trim()
  if (rest.startsWith("<") || /^Your previous response was interrupted/.test(rest)) return ""
  return rest
}
function cursorEvents(s, opts) {
  return (d) => {
    // the file's own time when this part of it was read: lines carry none
    const t = opts.at || 0
    if (d.type === "turn_ended") {
      s.cursorEnds = true
      const st = String(d.status || "")
      if (st === "success") s.phase = "done"
      else if (st === "error") { s.phase = "error"; s.error = clip(d.error, 160) }
      else s.phase = "aborted"
      s.pending = []
      touch(s, t)
      return
    }
    const m = d.message
    if (!m || (d.role !== "user" && d.role !== "assistant")) return
    const blocks = typeof m.content === "string" ? [{ type: "text", text: m.content }] : Array.isArray(m.content) ? m.content : []
    const txt = blocks.filter((b) => b?.type === "text").map((b) => b.text || "").join("\n")
    if (d.role === "user") {
      const at = cursorStamp(txt) || t
      const typed = cursorTyped(txt)
      if (typed) { prompted(s, typed, at); s.cursorLast = "user" }
      else { s.phase = "thinking"; touch(s, at) }
      return
    }
    // an assistant line after a tool call: the call has been answered
    if (s.pending.length) answered(s, "", t)
    s.pending = []
    const said = txt.trim()
    if (said) { s.reply = clip(said, TEXT_MAX); message(s, "assistant", said, t) }
    const tools = blocks.filter((b) => b?.type === "tool_use")
    for (const b of tools) called(s, b.id, b.name, b.input, t)
    if (!tools.length) s.phase = "thinking"
    s.cursorLast = tools.length ? "tool" : "text"
    touch(s, t)
  }
}

// ---- Antigravity CLI (agy) -------------------------------------------------
// ~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl:
// USER_INPUT, PLANNER_RESPONSE (with thinking, tool_calls, content, tokens),
// GENERIC (tool execution RUNNING/DONE), ERROR_MESSAGE.
function agyUserText(raw) {
  const s = String(raw ?? "")
  const m = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/.exec(s)
  if (m) return m[1].trim()
  return s
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, "")
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/g, "")
    .replace(/<CONTEXT_SUMMARY>[\s\S]*?<\/CONTEXT_SUMMARY>/g, "")
    .trim()
}

function unwrapAgyArgs(args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) return args
  const out = {}
  for (const [k, v] of Object.entries(args)) {
    if (typeof v === "string" && v.length >= 2 && v[0] === '"' && v[v.length - 1] === '"') {
      try {
        const parsed = JSON.parse(v)
        out[k] = typeof parsed === "string" ? parsed : v
        continue
      } catch {}
    }
    out[k] = v
  }
  if (out.command === undefined && out.CommandLine !== undefined) out.command = out.CommandLine
  if (out.path === undefined && out.Path !== undefined) out.path = out.Path
  return out
}

function agyEvents(s, opts) {
  if (opts.subagent) s.subagent = true
  return (d) => {
    if (!d || typeof d !== "object") return
    const t = ms(d.created_at)
    switch (d.type) {
      case "USER_INPUT": {
        const txt = agyUserText(d.content)
        if (txt) prompted(s, txt, t)
        else touch(s, t)
        break
      }
      case "PLANNER_RESPONSE": {
        if (d.model) s.model = d.model
        const inTok = Number.isFinite(d.input_tokens) && d.input_tokens > 0 ? d.input_tokens : 0
        const cacheTok = Number.isFinite(d.cache_read_tokens) && d.cache_read_tokens > 0 ? d.cache_read_tokens : 0
        const outTok = Number.isFinite(d.output_tokens) && d.output_tokens > 0 ? d.output_tokens : 0
        if (inTok + cacheTok > 0) s.context = inTok + cacheTok
        // input_tokens already excludes cache_read_tokens. Daily usage matches
        // the other readers: bill input and output, keep cache reads in context.
        addTokens(s, t, inTok + outTok)
        const calls = Array.isArray(d.tool_calls) ? d.tool_calls : []
        for (let i = 0; i < calls.length; i++) {
          const tc = calls[i]
          if (!tc?.name) continue
          called(s, `${d.step_index ?? t}:${i}`, tc.name, unwrapAgyArgs(tc.args), t)
        }
        const txt = typeof d.content === "string" ? d.content.trim() : ""
        const thinking = typeof d.thinking === "string" && d.thinking.trim()
        // A later planner step means the retry recovered. An empty event is
        // not a recovery, so a terminal ERROR_MESSAGE stays until one lands.
        if (txt || thinking || calls.some((tc) => tc?.name)) s.error = ""
        if (txt) { s.reply = clip(txt, TEXT_MAX); message(s, "assistant", txt, t) }
        if (!calls.length) {
          // A completed blank reply ends a thinking turn, but not one still
          // waiting for tool results or already marked as failed.
          if (d.status === "DONE" && (txt || (!thinking && s.phase === "thinking" && !s.pending.length))) { s.phase = "done"; s.pending = [] }
          else if (thinking) s.phase = "thinking"
        }
        touch(s, t)
        break
      }
      case "GENERIC":
        if (d.source === "MODEL" && d.status === "DONE" && s.pending.length > 0) {
          answered(s, s.pending[0].id, t)
        } else {
          touch(s, t)
        }
        break
      case "ERROR_MESSAGE":
        s.phase = "error"
        s.error = clip(d.error || d.content, 160)
        s.pending = []
        touch(s, t)
        break
      case "SYSTEM_MESSAGE":
      case "CHECKPOINT":
        touch(s, t)
        break
    }
  }
}

// A reader owns only its live parsing state, bounded text, and usage/dedupe
// indexes. update receives newly appended complete lines, never a replay.
const PROCESSORS = { claude: claudeEvents, codex: codexEvents, dsh: dshEvents,
  gemini: geminiEvents, pi: piEvents, copilot: copilotEvents, kimi: kimiEvents, grok: grokEvents,
  cursor: cursorEvents, agy: agyEvents }

function refreshMetadata(s, kind, meta) {
  if (!meta || typeof meta !== "object") return
  if (kind === "kimi") {
    const cwd = typeof meta.cwd === "string" && meta.cwd ? meta.cwd : meta.workDir
    if (!s.cwd && typeof cwd === "string" && cwd) { s.cwd = cwd; s.project = base(cwd) }
    const title = typeof meta.title === "string" && meta.title ? meta.title : meta.customTitle
    if (typeof title === "string" && title) s.title = clip(title, TITLE_MAX)
    const model = typeof meta.model === "string" && meta.model ? meta.model : meta.modelAlias
    if (!s.model && typeof model === "string" && model) s.model = model
    touch(s, ms(meta.createdAt))
  } else if (kind === "grok") {
    const cwd = meta.info?.cwd
    if (!s.cwd && typeof cwd === "string" && cwd) { s.cwd = cwd; s.project = base(cwd) }
    const title = meta.generated_title || meta.session_summary || meta.title
    if (typeof title === "string" && title) s.title = clip(title, TITLE_MAX)
    if (!s.model && typeof meta.current_model_id === "string" && meta.current_model_id) s.model = meta.current_model_id
    touch(s, ms(meta.created_at))
    if (typeof meta.session_kind === "string") {
      s.subagent = meta.session_kind.startsWith("subagent")
      s.parent = s.subagent && meta.parent_session_id ? String(meta.parent_session_id) : ""
    }
  } else if (kind === "cursor") {
    // cursor-agent's chats/<md5 of cwd>/<chat>/meta.json: the chat is the
    // CLI's, not the editor's, and it names its folder and title
    s.agent = "cursor"
    if (typeof meta.cwd === "string" && meta.cwd) { s.cwd = meta.cwd; s.project = base(meta.cwd) }
    if (typeof meta.title === "string" && meta.title.trim() && meta.title !== "New Agent") s.title = clip(meta.title.trim(), TITLE_MAX)
    touch(s, ms(meta.createdAtMs))
  } else if (kind === "agy") {
    if (typeof meta.cwd === "string" && meta.cwd) { s.cwd = meta.cwd; s.project = base(meta.cwd) }
    if (typeof meta.title === "string" && meta.title.trim()) s.title = clip(meta.title.trim(), TITLE_MAX)
    if (meta.subagent) s.subagent = true
    if (typeof meta.parent === "string" && meta.parent) s.parent = meta.parent
  }
}

// kinds whose reader state createSessionReader's snapshot holds whole:
// their processors keep no closure state of their own (kimi and grok do),
// and they are append-only logs (gemini and agy are documents)
const CHECKPOINTS = new Set(["claude", "codex", "pi", "dsh", "copilot", "cursor"])

export function createSessionReader(kind, agent = kind, id = "", opts = {}) {
  const processor = PROCESSORS[kind]
  if (!processor) throw new TypeError(`Unknown session reader: ${kind}`)
  const session = fresh(agent, id)
  // Sidecars describe the current snapshot, not events. Keep their values out
  // of parser state so removing them restores facts already read from the log.
  const exposed = kind === "kimi" || kind === "grok" || kind === "cursor" || kind === "agy" ? fresh(agent, id) : session
  const days = new Map()
  BUCKETS.set(session, days)
  BUCKETS.set(exposed, days) // cached scans finalize usage on the exposed object
  let metadata = opts.meta
  const defaultNow = opts.now
  // A snapshot restores the parser's whole state: the session, its days,
  // an open streamed message and the processor's own state, as one graph
  // so the objects they share stay shared.
  const restore = opts.restore
  const state = restore ? restore.state : { subagent: opts.subagent }
  if (restore) {
    Object.assign(session, restore.session)
    for (const [k, v] of restore.days) days.set(k, v)
    if (restore.stream) STREAMS.set(session, restore.stream)
  }
  const consume = processor(session, state)
  const publish = (now) => {
    if (exposed !== session) {
      Object.assign(exposed, session)
      refreshMetadata(exposed, kind, metadata)
    }
    finalizeUsage(exposed, now)
    return exposed
  }
  let usageDays = new Map()
  // Grok's usage sidecar is a replacement snapshot. Keep only totals per
  // calendar day so corrections and removal never double count prior usage.
  // Its session total and modelUsage repeat turn deltas, not extra charges.
  const refreshUsage = (usage) => {
    const next = new Map()
    for (const turn of Array.isArray(usage?.turns) ? usage.turns : []) {
      if (!turn || typeof turn !== "object") continue
      const t = ms(turn.endedAt)
      if (!t) continue
      const n = (k) => Number.isFinite(turn[k]) && turn[k] > 0 ? turn[k] : 0
      const key = dayKey(t)
      const day = next.get(key) || { t, tokens: 0 }
      day.tokens += Math.max(0, n("inputTokens") - n("cachedReadTokens")) + n("outputTokens")
      next.set(key, day)
    }
    for (const day of usageDays.values()) adjustTokens(session, day.t, -day.tokens)
    for (const day of next.values()) addTokens(session, day.t, day.tokens)
    usageDays = next
  }
  if (kind === "grok" && opts.usage !== undefined) refreshUsage(opts.usage)
  function update(input, changes = {}) {
    const { usage, now } = changes
    if (Object.hasOwn(changes, "meta")) metadata = changes.meta
    // the file's time for this read, for a format whose lines carry none
    if (changes.mtime) state.at = changes.mtime
    for (const d of lines(input)) {
      if (kind === "gemini") {
        if (d.sessionId && !session.id) session.id = d.sessionId
        if (d.startTime) touch(session, ms(d.startTime))
        if (Array.isArray(d.messages)) { for (const m of d.messages) consume(m) }
        else if (d.type) consume(d)
      } else consume(d)
    }
    if (kind === "grok" && usage !== undefined) refreshUsage(usage)
    return publish(now ?? defaultNow ?? Date.now())
  }
  publish(opts.now ?? Date.now())
  // only the kinds whose parser keeps nothing outside session, days,
  // STREAMS and state can be checkpointed
  const snapshot = CHECKPOINTS.has(kind) ? () => ({ session, days, stream: STREAMS.get(session) || null, state }) : null
  return { session: exposed, update, snapshot, kind, agent, id, subagent: !!opts.subagent }
}

export function readClaude(text, agent = "claude", id = "", opts = {}) {
  return createSessionReader("claude", agent, id, opts).update(text)
}
export function readCodex(text, id = "", opts = {}) {
  return createSessionReader("codex", "codex", id, opts).update(text)
}
export function readDsh(text, id = "", opts = {}) {
  return createSessionReader("dsh", "dsh", id, opts).update(text)
}
export function readGemini(text, agent = "gemini", id = "", opts = {}) {
  // Gemini also writes a whole JSON document rather than JSONL.
  if (typeof text === "string") {
    try {
      const document = JSON.parse(text)
      if (document && Array.isArray(document.messages)) {
        id = document.sessionId || id
        text = [JSON.stringify(document)]
      }
    } catch {}
  }
  return createSessionReader("gemini", agent, id, opts).update(text)
}
export function readPi(text, agent = "pi", id = "", opts = {}) {
  return createSessionReader("pi", agent, id, opts).update(text)
}
export function readCopilot(text, id = "", opts = {}) {
  return createSessionReader("copilot", "copilot", id, opts).update(text)
}
export function readKimi(text, id = "", meta = {}, opts = {}) {
  return createSessionReader("kimi", "kimi", id, { ...opts, meta }).update(text)
}
export function readGrok(text, id = "", meta = {}, opts = {}) {
  return createSessionReader("grok", "grok", id, { ...opts, meta }).update(text)
}

export function readCursor(text, id = "", meta = null, opts = {}) {
  return createSessionReader("cursor", "cursor-app", id, { ...opts, meta }).update(text, { mtime: opts.mtime })
}
export function readAgy(text, id = "", meta = null, opts = {}) {
  return createSessionReader("agy", "agy", id, { ...opts, meta }).update(text)
}

export const READERS = { cursor: readCursor, claude: readClaude, codex: readCodex, dsh: readDsh, gemini: readGemini, pi: readPi,
  copilot: readCopilot, kimi: readKimi, grok: readGrok, agy: readAgy }
