// Trae CN's agent-v3 task: POST /api/agent/v3/create_agent_task, the
// channel Trae CN's own client chats on as a SOLO agent (plugins#2204).
//
// From 2026-12-21 Trae CN answers 4011 to every llm_utils_chat of some
// accounts, on every model, device shape and function, while the same
// token and device answer this task with 200 and the model's reply
// (@gougedeyebaihe-hub on six accounts, confirmed by @changjun-zheng on
// two more; both on 0.2.82). The wire format is the one
// shuishuipingan/trae2api-hub (MIT, trae_agent_v3.py) reads off the client:
//
//   * the body is AES-256-GCM sealed: the client's key with its first 8
//     bytes XORed with a random 8-byte salt (sent hex as x-request-pin),
//     a 12-byte nonce, x-requested-at (unix seconds) as the AAD, and
//     base64(nonce ‖ ciphertext ‖ tag) as the body;
//   * the conversation goes as one prompt (user_input), the system's
//     words as an always-applied rule, the tools as an MCP server named
//     "client" (mcp_tool_name a map, a list is a 400), and a call comes
//     back as run_mcp {server_name, tool_name, args}, unwrapped here;
//   * config_name and model_name are the base model, never its -max id
//     (4001 "config item is empty").
//
// The task is an agent of Trae's own: its server gives the model Trae's
// built-in tools beside ours, and the model may call one the request never
// declared (Task, riciruci40885 on X). So the prompt ends with the tools
// that can be run here (toolNote), and a call to another name is read back
// as the declared tool it plainly is (declaredCall).
//
// What this file doesn't do: upload an image. A request whose last user
// turn carries one is left to llm_utils_chat (v3Body says null); images
// of earlier turns go as a placeholder, as the client sends them.

import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto"

export const V3_PATH = "/api/agent/v3/create_agent_task"
// the client this task is asked as: the version both reporters' captures
// name, and the one the task answered them under
export const V3_CLIENT = { version: "3.4.38", code: "20261124" }
// Trae CN's client's own key (also in trae2api-hub, from the client)
const BASE_KEY = Buffer.from("6195f24ca4d430f8a4833de7db8dac37d148a084e7464a351ffa68585c16b955", "hex")
const OLD_IMAGE = "[历史图片（早前轮次已发过，本轮未重新附上）]"

// seal is the body the client sends: {body, pin, at}, pin and at going as
// x-request-pin and x-requested-at
export function seal(plain, { salt = randomBytes(8), nonce = randomBytes(12), at = Math.floor(Date.now() / 1000) } = {}) {
  const key = Buffer.from(BASE_KEY)
  for (let i = 0; i < 8; i++) key[i] ^= salt[i]
  const c = createCipheriv("aes-256-gcm", key, nonce)
  c.setAAD(Buffer.from(String(at), "ascii"))
  const ct = Buffer.concat([c.update(Buffer.from(plain, "utf8")), c.final()])
  return { body: Buffer.concat([nonce, ct, c.getAuthTag()]).toString("base64"), pin: Buffer.from(salt).toString("hex"), at: String(at) }
}

// unseal is seal undone, for tests and debugging
export function unseal(body, pin, at) {
  const key = Buffer.from(BASE_KEY)
  const salt = Buffer.from(pin, "hex")
  for (let i = 0; i < 8; i++) key[i] ^= salt[i]
  const b = Buffer.from(body, "base64")
  const d = createDecipheriv("aes-256-gcm", key, b.subarray(0, 12))
  d.setAAD(Buffer.from(String(at), "ascii"))
  d.setAuthTag(b.subarray(b.length - 16))
  return Buffer.concat([d.update(b.subarray(12, b.length - 16)), d.final()]).toString("utf8")
}

// v3Headers are the client's for the account a and its device, with the
// sealed body's pin and time
export function v3Headers(a, site, sealed) {
  const trace = randomBytes(16).toString("hex")
  const span = randomBytes(8).toString("hex")
  return {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
    "User-Agent": "TraeClient/TTNet",
    Authorization: `Cloud-IDE-JWT ${a.token}`,
    "X-Cloudide-Token": a.token,
    "X-Ide-Token": a.token,
    "X-Uid": String(a.uid ?? ""),
    "X-App-Id": site.appId,
    "App-Version": V3_CLIENT.version,
    "X-App-Version": V3_CLIENT.version,
    "X-Ide-Version": V3_CLIENT.version,
    "X-Ide-Version-Code": V3_CLIENT.code,
    "X-App-Version-Code": V3_CLIENT.code,
    "X-Ide-Version-Type": "stable",
    "X-Plugin-Channel": "stable_cn",
    "Package-Type": "stable_cn",
    "X-Device-Id": String(a.deviceId ?? ""),
    "X-Machine-Id": String(a.machineId ?? ""),
    "X-Device-Type": "windows",
    "X-Device-Cpu": "Intel",
    "X-OS-Version": "Windows 11 Pro",
    "X-Device-Brand": encodeURIComponent(site.brand || "All Series"),
    "Request-Traffic-Type": "prod",
    "X-User-Region": "CN",
    "X-Harness": "1",
    "X-Bridge-Transport": "aha",
    "X-Agent-Host-Type": "0",
    "X-Lgw-Req-Sdk-Type": "3",
    "X-Custom-Trace-Id": trace,
    Traceparent: `00-${trace}-${span}-01`,
    "X-Flow-Traceparent": `04-${trace}-${span}-01`,
    "X-Request-Id": "req_" + randomUUID(),
    "X-Trae-Request-Id": randomUUID(),
    "X-Request-Pin": sealed.pin,
    "X-Requested-At": sealed.at,
    "X-Requested-At-Ms": String(Date.now()),
  }
}

const isImage = (p) => !!p && typeof p === "object" && (p.type === "image_url" || p.type === "image" || p.type === "input_image" || p.image_url != null)
const textOf = (p) => {
  if (typeof p === "string") return p
  if (!p || typeof p !== "object") return ""
  if (["text", "input_text", "output_text"].includes(p.type) || (!p.type && "text" in p)) return String(p.text ?? p.content ?? "")
  return ""
}
const partsOf = (c) => c == null ? [] : typeof c === "string" ? [c] : Array.isArray(c) ? c : [c]
const said = (c) => partsOf(c).map((p) => isImage(p) ? OLD_IMAGE : textOf(p)).filter(Boolean).join("\n").trim()

// flatten is the conversation as the one prompt the task takes, and the
// system's words apart; null when the turn being asked carries an image
// (the task takes one only uploaded, which this file doesn't do)
export function flatten(messages) {
  if (!Array.isArray(messages)) return null
  let turn = messages.length
  while (turn > 0 && messages[turn - 1]?.role === "user") turn--
  for (let i = turn; i < messages.length; i++) if (partsOf(messages[i]?.content).some(isImage)) return null
  const names = new Map()
  for (const m of messages) for (const c of Array.isArray(m?.tool_calls) ? m.tool_calls : []) if (c?.id && c.function?.name) names.set(String(c.id), String(c.function.name))
  const blocks = []
  const system = []
  for (const m of messages) {
    if (!m || typeof m !== "object") continue
    const role = String(m.role ?? "user").toLowerCase()
    if (role === "system" || role === "developer") {
      const t = said(m.content)
      if (t) system.push(t)
      continue
    }
    if (role === "user") blocks.push("User: " + said(m.content))
    else if (role === "assistant") {
      const t = said(m.content)
      let out = t ? "Assistant: " + t : "Assistant:"
      for (const c of Array.isArray(m.tool_calls) ? m.tool_calls : []) {
        const name = String(c?.function?.name ?? c?.name ?? "").trim()
        let args = c?.function?.arguments
        if (args && typeof args === "object") args = JSON.stringify(args)
        out += `\n[Assistant called tool ${name} (call_id=${c?.id ?? ""}) with arguments: ${args ?? ""}]`
      }
      blocks.push(out)
    } else if (role === "tool" || role === "function") {
      const id = String(m.tool_call_id ?? "")
      const name = String(m.name ?? names.get(id) ?? "").trim()
      blocks.push(`Tool result (call_id=${id}${name ? ", name=" + name : ""}):\n` + said(m.content))
    } else blocks.push(`${role}: ${said(m.content)}`)
  }
  if (!blocks.length) return null
  return { prompt: blocks.join("\n\n"), system: system.join("\n\n") }
}

// offeredOf are the request's tools the model may call, each its function:
// none for tool_choice "none", the one it names for a named choice
export function offeredOf(req) {
  const choice = req.tool_choice
  if (choice === "none" || !Array.isArray(req.tools)) return []
  const only = typeof choice === "object" && choice ? String(choice.function?.name ?? choice.name ?? "") : typeof choice === "string" && !["auto", "required", "any", ""].includes(choice) ? choice : ""
  const out = new Map()
  for (const t of req.tools) {
    const fn = t?.function && typeof t.function === "object" ? t.function : t
    const name = String(fn?.name ?? "").trim()
    if (!name || out.has(name) || (only && name !== only)) continue
    out.set(name, { ...fn, name })
  }
  return [...out.values()]
}

// toolsOf are the request's tools as the task's MCP server "client":
// {list, names}, names the map mcp_tool_name takes
export function toolsOf(req) {
  const tools = offeredOf(req).map((fn) => {
    let schema = fn.parameters ?? { type: "object", properties: {} }
    if (typeof schema !== "string") schema = JSON.stringify(schema)
    return { name: fn.name, full_label: "client_" + fn.name, description: String(fn.description ?? ""), input_schema: schema }
  })
  if (!tools.length) return { list: [], names: {} }
  return { list: [{ server_name: "client", defer_loading_server_name: "client", tools }], names: { client: tools.map((t) => t.name) } }
}

// toolNote is what the prompt ends with when the request has tools: which
// there are and how one is called. It comes last, after any call to a tool
// that isn't there that the conversation already holds, and is the same for
// the same tools, so what comes before it is the same prompt turn to turn.
export function toolNote(names) {
  if (!names?.length) return ""
  return `Available tools: ${names.join(", ")}.\nOnly these can be run in this conversation. Call one through run_mcp, with server_name "client" and tool_name exactly as written here. A call to any other name fails, even if an earlier turn made one.`
}

// dayOf is the date and weekday in Beijing time: the rendered prompt's
// clock, held to the day so it doesn't change the prompt every second
function dayOf(now) {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit", weekday: "long" })
  const p = Object.fromEntries(f.formatToParts(now).map((x) => [x.type, x.value]))
  return { date: `${p.year}-${p.month}-${p.day}`, stamp: `${p.year}${p.month}${p.day} 00:00:00, ${p.weekday}` }
}

function variablesOf(a, model, prompt, system, now) {
  const d = dayOf(now)
  return {
    agent_name: "Agent", agent_type: "solo_agent", is_solo_mode: true, is_in_chat_mode: false, is_in_plan_v2: true,
    finish_tool_name: "finish", response_can_be_text: true, native_function_call: true, is_auto_mode: false,
    powered_by: model, date: d.date, current_time: d.stamp, user_timezone: "Asia/Shanghai",
    workspace_folder: "", workspace_folders: "", workspace_rule: "", global_rule: "", left_turns: null,
    enable_multi_agent_reader: false, sub_agents: null, parent_agent_instruction: null, user_auto_run_prompt: null,
    custom_agent_prompt: system || null, system_type: "Windows", locale: "zh-cn", language_settings: "zh-cn",
    environment_context: "", os_version: "Windows 11 Pro", available_commands: null, actived_environments: "",
    supported_environments: "", init_env_enabled: "true", has_terminal_info: true, max_terminals_count: 5,
    available_terminals_count: 0,
    available_terminals: "<available_terminal>\nNo available terminals. Running command will automatically create a new terminal.\n</available_terminal>",
    terminal_shell_type: "powershell7+", memory_info: null, project_chat_memory_folder: "", chat_memory_folder: "",
    project_id_for_chat_memory: "", enable_chat_memory_with_history: false, enable_todo_list: true, empty_todo_list: true,
    current_filename: "", brand: "Trae", hash_workspace: false, hash_code: 0, hash_file: 0, hash_folder: 0,
    is_command: false, identifier: "", is_inline_chat: false, badge_clickable: true, workspace_path: "", file_path: null,
    is_workspace_folder_changed: false, is_worktree: false, home_dir: "", unique_user_id: String(a.deviceId || a.uid || ""),
    workspace_id: "", user_data_dir: "", skills_dir: null, vm_session_base_dir: null, work_dir: null, upload_dir: null,
    design_libraries_dir: null, enable_terminal_tool: null, enable_plan_mode: null, language: "", raw_input: prompt,
    input: prompt, doc_type: "", sandbox_mode_enabled: "true", sandbox_filesystem_config: "", sandbox_network_config: null,
    ralph_loop_context: null, is_scheduled_task: null,
  }
}

// v3Body is the task for the chat req, asked of model (the base model,
// never a -max id) by the account a in the conversation conv; effort the
// level its list spells, or "". null when the task can't carry it.
export function v3Body(req, a, model, { conv = "", effort = "", now = new Date() } = {}) {
  const flat = flatten(req.messages)
  if (!flat) return null
  const tools = toolsOf(req)
  const prompt = [flat.prompt, toolNote(tools.names.client)].filter(Boolean).join("\n\n")
  const query = JSON.stringify([{ type: "text", data: { content: prompt } }])
  const body = {
    agent_id: null, tunnel_id: null, is_custom_model: false, provider: "",
    conversation_id: conv || randomUUID(),
    session_id: randomBytes(12).toString("hex"),
    user_id: String(a.uid ?? ""), device_id: String(a.deviceId ?? ""),
    ide_version: V3_CLIENT.version, plugin_channel: "stable_cn",
    agent_type: "solo_agent", function: "solo_agent", config_name: model, model_name: model, config_source: 1,
    agent_version: "v3", mode_type: 2, is_solo_mode: true, session_type: "side_chat", permission_profile_id: "auto_approval",
    extra: { auth_token: a.token, user_scope: "marscode" },
    query,
    user_input: { id: randomBytes(12).toString("hex"), messages: [{ type: "text", text_content: prompt }], query },
    history_id_list: [], missing_history: null, available_tool_list: [],
    mcp_tool_list: tools.list, mcp_tool_name: tools.names,
    render_context: { variables: JSON.stringify(variablesOf(a, model, prompt, flat.system, now)), references: {} },
    request_seq: 1, queue_id: null, custom_agent_list: [], custom_subagent_info: {},
    extra_config: {
      disable_parallel_agent: true, enable_todo_list: true, enable_core_memory: false,
      enable_ask_user_question_tool_user_config: true, enable_init_command_user_config: false,
      enable_chat_memory_user_config: false, enable_cloud_memory_client_config: false,
      disable_exit_plan_mode_tool: true, visible_session_ids: null, hooks_configured: false,
    },
    skill_list: [], skill_list_changed: false, access_type: 0, is_remote_req: false, mcp_folder_base_path: "",
    enable_decouple_model_extra_config: true, history_message_limit: 600,
    raw_rules: flat.system ? [{ file_path: "SYSTEM_INSTRUCTIONS.md", content: flat.system, rule_type: "always_apply" }] : [],
  }
  if (effort) body.reasoning_effort_level = String(effort)
  return body
}

// mergeArgs puts a call's argument pieces together: Trae sends each key's
// string either whole so far or a piece of it, and any other value whole
export function mergeArgs(pieces) {
  const keys = new Map()
  for (const p of pieces) {
    let o = p
    if (typeof o === "string") {
      try {
        o = JSON.parse(o)
      } catch {
        continue
      }
    }
    if (!o || typeof o !== "object" || Array.isArray(o)) continue
    for (const [k, v] of Object.entries(o)) {
      const s = keys.get(k) ?? { s: "", raw: undefined, str: false }
      keys.set(k, s)
      if (typeof v === "string") {
        if (!v) continue
        s.str = true
        s.s = s.s && v.startsWith(s.s) ? v : s.s + v
      } else s.raw = v
    }
  }
  const out = {}
  for (const [k, s] of keys) {
    if (s.str) out[k] = s.s
    else if (s.raw !== undefined) out[k] = s.raw
  }
  return out
}

// unwrapCall is run_mcp's own call: the tool the model called (its label
// "client_<name>" read back as the name) and its arguments
export function unwrapCall(name, args, declared) {
  if (name !== "run_mcp" || !args || typeof args !== "object") return { name, args: args && typeof args === "object" ? args : {} }
  let inner = String(args.tool_name ?? args.name ?? "").trim()
  if (!inner) return { name, args }
  if (!declared.has(inner) && inner.startsWith("client_") && declared.has(inner.slice(7))) inner = inner.slice(7)
  let a = args.args ?? args.arguments
  if (typeof a === "string") {
    try {
      a = JSON.parse(a)
    } catch {
      a = { arguments: a }
    }
  }
  return { name: inner, args: a && typeof a === "object" && !Array.isArray(a) ? a : {} }
}

const plain = (name) => String(name).toLowerCase().replace(/[\s_.-]+/g, "")

// shapeOf is a declared tool's parameters: {props, required}
function shapeOf(fn) {
  let p = fn.parameters
  if (typeof p === "string") {
    try {
      p = JSON.parse(p)
    } catch {
      p = null
    }
  }
  return { props: p?.properties && typeof p.properties === "object" ? p.properties : {}, required: Array.isArray(p?.required) ? p.required : [] }
}

// takes says whether a parameter's own type and values allow v
function takes(p, v) {
  const type = v === null ? "null" : Array.isArray(v) ? "array" : typeof v
  const types = p?.type == null ? [] : [p.type].flat()
  if (types.length && !types.includes(type) && !(type === "number" && Number.isInteger(v) && types.includes("integer"))) return false
  return !Array.isArray(p?.enum) || p.enum.includes(v)
}

// fits says whether a tool takes these arguments as they are: nothing it
// requires missing, nothing it doesn't know
const fits = (args, { props, required }) =>
  required.every((k) => args[k] !== undefined) && Object.entries(args).every(([k, v]) => Object.hasOwn(props, k) && takes(props[k], v))

// a tool that starts an agent, by its name (an MCP server's own among them)
const STARTS_AGENT = /(?:^|__)(?:task|(?:(?:spawn|run|start|launch)[_-]?)?(?:sub[_-]?)?agent)$/i
// and the words that say the agent carries the conversation along
const CARRIES = /(?<!\b(?:not|never|without) |n't )(?:\bfork|\binherit|\balready sees)/i

// startsFresh says whether a declared tool starts an agent that knows only
// its prompt, as Trae's Task does: not a fork (DeepSeek Harness's
// subagent_fork), nor a tool that can fork by an argument (fork_turns) or
// when no agent type is given
function startsFresh(fn) {
  const { props } = shapeOf(fn)
  const { prompt } = props
  if (!STARTS_AGENT.test(fn.name) || !prompt || !takes({ type: prompt.type }, "") || Object.keys(props).some((k) => /fork/i.test(k))) return false
  const about = String(fn.description ?? "")
  return !CARRIES.test(about.split(/[.\n]/, 1)[0]) && !CARRIES.test(String(prompt.description ?? "")) && !/\bomit[^.\n]*\bfork/i.test(about)
}

// the agents Trae's Task starts, which are no other agent's
const TRAE_AGENTS = new Set(["search", "generalpurposetask", "linuxoperationexpert"])
const AGENT_TYPE = ["subagent_type", "agent_type", "agent_preset", "agent"]

// freshAgent is Trae's Task {description, query, subagent_type,
// response_language} as the one declared tool that starts a fresh agent, or
// null. The words are the call's own: the work goes from query to prompt,
// a language the tool has no place for is left out, and so is an agent type
// that isn't one of the tool's. Anything else the tool doesn't take, or a
// value it needs and the call hasn't, and the call isn't that tool's.
function freshAgent(args, offered) {
  const tools = offered.filter(startsFresh)
  if (tools.length !== 1 || tools[0].name.includes("__")) return null
  const shape = shapeOf(tools[0])
  const { query, prompt, subagent_type: kind, response_language: language, ...rest } = args
  const work = [...new Set([query, prompt].filter((v) => v != null && v !== ""))]
  if (work.length !== 1 || typeof work[0] !== "string" || !work[0].trim()) return null
  const out = Object.fromEntries(Object.entries(rest).filter(([, v]) => v != null && v !== ""))
  out.prompt = work[0]
  if (language && shape.props.response_language) out.response_language = language
  const field = AGENT_TYPE.find((k) => Object.hasOwn(shape.props, k))
  if (kind && field && !(field in out)) {
    const allowed = shape.props[field]?.enum
    if (Array.isArray(allowed) ? allowed.includes(kind) : field === "subagent_type" && !TRAE_AGENTS.has(plain(kind))) out[field] = kind
  }
  return fits(out, shape) ? { name: tools[0].name, args: out } : null
}

// declaredCall is a call to a name the request didn't declare, as the
// declared tool it plainly is: the one whose name differs in case or
// punctuation alone and which takes the very same arguments (Read for
// read), or for Trae's own Task the one that starts a fresh agent. Any
// other goes on as it was called, for the agent to refuse.
export function declaredCall(call, declared, offered) {
  if (declared.has(call.name)) return call
  const name = plain(call.name)
  const same = offered.filter((fn) => plain(fn.name) === name)
  if (same.length === 1 && fits(call.args, shapeOf(same[0]))) return { name: same[0].name, args: call.args }
  return (name === "task" && freshAgent(call.args, offered)) || call
}

const FINISH = { end_turn: "stop", tool_use: "tool_calls", max_tokens: "length", stop: "stop", tool_calls: "tool_calls", length: "length", content_filter: "content_filter" }

// turnUsage is the usage of a turn the task answered with several calls to
// the model, each with a token_usage of its own (seen on a long prompt,
// plugins#2860: 198631 in and 5377 out, then 204168 in and 10901 out). A
// later call's prompt is the first's with what the turn has written since,
// so the turn's prompt, and what the cache read of it, are the first
// call's, and what it wrote and thought is all of theirs together. With the
// last call's taken alone, a turn lost most of its reply and its prompt
// looked longer than the one that was sent. A count for the same prompt as
// the one before it is that call's count again, not another call.
export function turnUsage(calls) {
  const each = calls.filter((u, i) => u.prompt_tokens !== calls[i + 1]?.prompt_tokens)
  if (each.length < 2) return each[0] ?? null
  const sum = (of) => each.reduce((n, u) => n + (Number(of(u)) || 0), 0)
  const { completion_tokens_details: _, ...first } = each[0]
  const written = sum((u) => u.completion_tokens)
  const thought = sum((u) => u.completion_tokens_details?.reasoning_tokens)
  return {
    ...first,
    completion_tokens: written,
    total_tokens: first.prompt_tokens + written,
    ...(thought ? { completion_tokens_details: { reasoning_tokens: thought } } : {}),
  }
}

// v3Parts reads the task's events (sse's {event, data}) as the parts the
// plugin's answer is made of: {reasoning}, {text}, {call}, {usage},
// {finish}, or {error, code}. The calls come at the end, their pieces put
// together; a stream that ends before turn_completion, or with nothing
// said, is an error, as is the task's own error event. offered are the
// tools the model could call (offeredOf), all of them unless told.
export async function* v3Parts(events, tools, { tokensOf, callId, offered = offeredOf({ tools }) }) {
  const declared = new Set((Array.isArray(tools) ? tools : []).map((t) => String(t?.function?.name ?? t?.name ?? "")).filter(Boolean))
  const calls = new Map()
  const counts = []
  let finish = ""
  let done = false
  let text = false
  let completed = null
  for await (const { event, data } of events) {
    const d = data && typeof data === "object" ? data : {}
    if (event === "error" || (!event && (d.code != null || d.error != null) && !d.thought && !d.content)) {
      const e = d.error && typeof d.error === "object" ? d.error : {}
      yield { error: String(d.message ?? d.msg ?? e.message ?? (typeof data === "string" ? data : "") ?? "") || "Trae's agent task returned an error", code: d.code ?? e.code ?? null }
      return
    }
    if (event === "thought" || event === "output" || event === "message") {
      const r = d.reasoning_content
      if (typeof r === "string" && r) yield { reasoning: r }
      const t = event === "thought" ? d.thought : d.response ?? d.content
      if (typeof t === "string" && t) {
        text = true
        yield { text: t }
      }
      continue
    }
    if (event === "tool_call") {
      const id = String(d.toolcall_id ?? d.tool_call_id ?? d.toolCallId ?? "").trim()
      const name = String(d.tool_name ?? d.name ?? "").trim()
      if (!id && !name) continue
      const key = id || "name:" + name
      const c = calls.get(key) ?? { id: id || callId(), name, pieces: [] }
      calls.set(key, c)
      if (name) c.name = name
      const args = d.arguments ?? d.args
      if (args != null && args !== "") c.pieces.push(args)
      continue
    }
    if (event === "token_usage") {
      const u = tokensOf(d.usage && typeof d.usage === "object" ? d.usage : d)
      if (u) counts.push(u)
      continue
    }
    if (event === "turn_completion" || event === "done" || event === "chat_done") {
      done = true
      if ("task_completion" in d) completed = !!d.task_completion
      const f = FINISH[String(d.finish_reason ?? d.stop_reason ?? "").trim().toLowerCase()]
      if (f) finish = f
      continue
    }
    // task_created, model_config, agent_status, context_usage and the
    // rest are the task's bookkeeping
  }
  if (!done) {
    yield { error: "Trae's agent task ended before its turn did", code: null }
    return
  }
  const out = []
  for (const c of calls.values()) {
    const u = declaredCall(unwrapCall(c.name, mergeArgs(c.pieces), declared), declared, offered)
    if (u.name) out.push({ id: c.id, name: u.name, arguments: JSON.stringify(u.args) })
  }
  if (!out.length && !text) {
    yield { error: completed === false ? "Trae's agent task ended its turn unfinished, with nothing said" : "Trae's agent task answered nothing", code: null }
    return
  }
  for (const c of out) yield { call: c }
  const usage = turnUsage(counts)
  if (usage) yield { usage }
  yield { finish: out.length && finish !== "length" ? "tool_calls" : finish || "stop" }
}
