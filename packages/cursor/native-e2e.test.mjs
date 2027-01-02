import "./nonet.mjs"
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test"
import http2 from "node:http2"
import { randomUUID } from "node:crypto"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { getEventListeners } from "node:events"
import { CursorAuthPlugin, _internal } from "./index.mjs"
import { CursorAuthPlugin as OpenCodeCursorAuthPlugin } from "./opencode.mjs"
import { NATIVE_LIMITS, nativeSessions, setWireTrace, StepScale, stepScale } from "./native-session.mjs"
import { message, bin, text, uint, readWire, nest, number, string, envelope, update, end, tool, setBlob, getBlob, checkpoint, abortExec, readResult } from "./native-test-wire.mjs"

const savedFetch = globalThis.fetch
// the start of Cursor's own CLI system prompt, which its server puts in a
// checkpoint's root prompt on a UserMessageAction (plugins#1402)
const CURSOR_CLI_PROMPT = "You are an AI coding assistant, powered by fixture-model."
// what Cursor's server adds to a history that doesn't end in a user message
// (jjaychen1e's probe on plugins#1402: a turn appended without its root blob)
const INTERRUPTED = "Your previous response was interrupted. Continue from where you left off."
const limits = { ...NATIVE_LIMITS }
const usageWait = { ..._internal.STEP_WAIT }
const agents = []
beforeEach(async () => {
  await nativeSessions.clear()
  stepScale.clear()
  // steps missing their count, counted across the process: another file's
  // misses would make a stateless step here skip the wait for its own
  _internal.countMisses.n = 0
  _internal.resetH1()
  Object.assign(_internal.STEP_WAIT, { first: 0, every: 5, until: 40, ask: 250, owedAt: 1000 })
  // the fake sends no count after a step's tool count unless ownCounts
  // says so: the wait for it stays short here
  NATIVE_LIMITS.usageWait = 50
})
afterEach(async () => {
  await nativeSessions.clear()
  for (const a of agents.splice(0)) {
    for (const timer of a.timers) clearTimeout(timer)
    for (const s of a.sessions) s.destroy()
    await new Promise((r) => a.server.close(r))
  }
  globalThis.fetch = savedFetch
  for (const key of Object.keys(NATIVE_LIMITS)) if (!(key in limits)) delete NATIVE_LIMITS[key]
  Object.assign(NATIVE_LIMITS, limits)
  Object.assign(_internal.STEP_WAIT, usageWait)
  for (const map of [_internal.owed, _internal.flights, _internal.misses, _internal.unreadable]) map.clear()
})
const until = async (predicate) => {
  const deadline = Date.now() + 1200
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("fixture did not reach its expected state")
    await new Promise((r) => setTimeout(r, 5))
  }
}
const auth = () => ({ type: "oauth", access: `e30.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 7200, sub: "synthetic-" + randomUUID() })).toString("base64url")}.fixture`, refresh: "", accountId: "fixture@example.invalid" })
const tools = [{ type: "function", function: { name: "audit_echo", description: "synthetic echo", parameters: { type: "object", properties: { value: { type: "string" } } } } }]
const initial = (extra = {}) => ({ model: "fixture-model", tools, messages: [{ role: "system", content: "synthetic instructions" }, { role: "user", content: "perform two synthetic calls" }], ...extra })
const continueWith = (chat, reply, values) => ({
  ...chat,
  messages: [...chat.messages, reply.choices[0].message, ...reply.choices[0].message.tool_calls.map((c, i) => ({ role: "tool", tool_call_id: c.id, content: values[i] }))],
})
const choice = (response) => response.body.choices[0]

// The fake only advances on an independently decoded native McpResult followed
// by the numeric exec close. Replaying a Chat transcript in a fresh Run cannot
// make the second call or final answer succeed.
async function agent(options = {}) {
  const firstID = options.omitZeroID ? 0 : 7
  const a = { histories: [], runs: [], started: [], events: [], dashboardRequests: [], results: [], closes: [], unavailable: [], kv: [], errors: [], allowed: [], answers: [], resumes: [], prompts: [], states: [], sentStates: [], convs: [], roots: [], users: [], interrupted: 0, sessions: new Set(), timers: [], closedStreams: 0 }
  a.server = http2.createServer()
  a.server.on("session", (s) => { a.sessions.add(s); s.on("error", () => {}); s.on("close", () => a.sessions.delete(s)) })
  a.server.on("stream", (stream, headers) => {
    a.allowed.push(headers["x-cursor-agent-allowed-tools"])
    stream.on("error", () => {})
    stream.on("close", () => a.closedStreams++)
    stream.respond({ ":status": 200, "content-type": "application/connect+proto" })
    let buffer = Buffer.alloc(0)
    let began = false
    let phase = 0
    const received = new Map()
    const closed = new Set()
    let marker = ""
    let imported = [], bootstrap = new Map()
    // what the Run's turn says the user sent (the bootstrap's last user
    // words), and a Run begun with a UserMessageAction on a checkpoint
    let sent = null, resumed = null
    // options.real: checkpoints as jjaychen1e's captures on plugins#1402
    // show them. A Run's checkpoint keeps the root blobs it was sent (the
    // caller's system prompt first) and adds Cursor's own assistant and
    // tool blobs; its turns are the ones it was sent, the last one with this
    // Run's steps. A Run whose history doesn't end in a user message gets
    // "Your previous response was interrupted" and its last turn's words are
    // ignored; a Run sent no new turn has its steps put in the last turn.
    let runNo = 0, incoming = null, turnUser = null, turnMid = "", priorSteps = [], userMsg = null
    const nativeRoots = [], turnSteps = [], importedRaw = []
    const send = (b) => { if (!stream.destroyed && !stream.closed) stream.write(b) }
    a.push = send
    const delay = (fn, ms = 20) => a.timers.push(setTimeout(() => { if (!stream.destroyed && !stream.closed) fn() }, ms))
    const realState = (pending, terminal, answer) => {
      const r = "r" + runNo + "-"
      const id = (s) => Buffer.from("native-" + r + s)
      const json = (v) => Buffer.from(JSON.stringify(v))
      const thinking = id("thinking-" + phase)
      const steps = [[thinking, bin(3, message(text(1, "server-generated thinking phase " + phase), uint(2, 11)))]]
      const roots = []
      const callID = "call_a\nfc_b"
      if (answer != null) {
        steps.push([id("answer"), bin(1, text(1, answer))])
        roots.push([id("root-answer"), json({ role: "assistant", content: [{ type: "reasoning", text: "signed thinking", providerOptions: { anthropic: { signature: "sig-" + r } } }, { type: "text", text: answer }] })])
      } else if (terminal) {
        const nativeArgs = message(text(1, "magpie-audit_echo"), text(3, callID), text(4, "magpie"), text(5, "audit_echo"))
        const success = bin(1, bin(1, bin(1, text(1, marker))))
        steps.push([id("tool-step"), bin(2, bin(15, message(bin(1, nativeArgs), bin(2, success))))], [id("answer-step"), bin(1, text(1, marker))])
        roots.push([id("root-result-" + phase), json({ role: "tool", content: [{ type: "tool-result", toolCallId: "toolu_" + r + (phase - 1), toolName: "audit_echo", output: { type: "text", value: marker } }] })])
        roots.push([id("root-answer"), json({ role: "assistant", content: [{ type: "text", text: marker }] })])
      } else {
        if (phase) roots.push([id("root-result-" + phase), json({ role: "tool", content: [{ type: "tool-result", toolCallId: "toolu_" + r + (phase - 1), toolName: "audit_echo", output: { type: "text", value: marker } }] })])
        roots.push([id("root-call-" + phase), json({ role: "assistant", content: [{ type: "reasoning", text: "signed thinking", providerOptions: { anthropic: { signature: "sig-" + r + phase } } }, { type: "tool-call", toolCallId: "toolu_" + r + phase, toolName: "audit_echo", input: { value: "seed" } }] })])
      }
      nativeRoots.push(...roots.map(([k]) => k))
      turnSteps.push(...steps.map(([k]) => k))
      let user = turnUser
      const extra = []
      if (options.otherUser) {
        user = id("user")
        extra.push([user, text(1, "other words")])
      }
      const turn = id("turn")
      const turnBytes = bin(1, message(bin(1, user), ...priorSteps.map((s) => bin(2, s)), ...turnSteps.map((s) => bin(2, s)), ...(turnMid ? [text(10, turnMid)] : [])))
      // lastTurnOnly: a checkpoint that has lost the earlier turns
      const f8 = options.lastTurnOnly ? [turn] : [...incoming.f8.slice(0, -1), turn]
      const stateBytes = message(...[...incoming.f1, ...nativeRoots].map((b) => bin(1, b)), ...f8.map((b) => bin(8, b)), ...(pending ? [text(4, callID)] : []), uint(10, 1), text(22, "cli"))
      a.states.push(stateBytes)
      send(checkpoint(stateBytes))
      delay(() => {
        const blobs = [...roots, ...extra, ...steps, [turn, turnBytes]]
        for (const [i, [k, b]] of blobs.entries()) send(setBlob(100 + phase * 10 + i, k, b))
        send(getBlob(199 + phase * 10, thinking))
      }, options.stateDelay ?? 20)
    }
    const say = (answer, cached) => {
      send(update(1, text(1, answer)))
      send(update(14, message(uint(1, 6), uint(2, 3), uint(3, cached ? 400 : 0), uint(4, 0))))
      realState(false, false, answer)
      delay(() => stream.end(end()), 45)
    }
    // the Run's history in: the root prompt the model reads, the words it
    // answers, and what Cursor does with them
    const ready = () => {
      a.roots.push(importedRaw[0])
      const system = imported.find((m) => m.role === "system")?.content
      a.prompts.push(system == null ? null : typeof system === "string" ? system : JSON.stringify(system))
      a.users.push(userMsg)
      let words
      const last = imported.at(-1)
      if (last?.role !== "user") {
        a.interrupted++
        imported.push({ role: "user", content: [{ type: "text", text: INTERRUPTED }] })
        words = "interrupted"
      } else words = typeof last.content === "string" ? last.content : last.content.filter((p) => p.type === "text").map((p) => p.text).join("")
      const resumedRun = incoming.f8.length > 1
      if (resumedRun && options.refuseResume) return stream.end(envelope(Buffer.from(JSON.stringify({ error: { code: options.refuseResume, message: "synthetic stale conversation state" } })), 2))
      if ((options.toolRuns ?? [1]).includes(runNo)) first()
      else say((resumedRun ? "resumed:" : "rebuilt:") + words, resumedRun)
    }
    const state = (pending, terminal = false) => {
      if (options.real) return realState(pending, terminal)
      const root = Buffer.from("fixture-root")
      const user = Buffer.from("fixture-user")
      const userBytes = options.echo ? text(1, sent ?? "") : text(1, "synthetic input")
      const thinking = Buffer.from("fixture-thinking-" + phase)
      const turn = Buffer.from("fixture-turn")
      const callID = "call_a\nfc_b"
      const step = bin(3, message(text(1, "server-generated thinking phase " + phase), uint(2, 11)))
      const stepRefs = [thinking]
      const extras = []
      if (terminal) {
        const call = Buffer.from("fixture-tool-step")
        const final = Buffer.from("fixture-answer-step")
        const nativeArgs = message(text(1, "magpie-audit_echo"), text(3, callID), text(4, "magpie"), text(5, "audit_echo"))
        const success = bin(1, bin(1, bin(1, text(1, marker))))
        extras.push([call, bin(2, bin(15, message(bin(1, nativeArgs), bin(2, success))))], [final, bin(1, text(1, marker))])
        stepRefs.push(call, final)
      }
      const turnBytes = bin(1, message(bin(1, user), ...stepRefs.map((id) => bin(2, id))))
      const stateBytes = message(bin(1, root), bin(8, turn), ...(pending ? [text(4, callID)] : []), uint(10, 1), text(22, "cli"))
      send(checkpoint(stateBytes)) // a candidate before its reference closure
      delay(() => {
        const blobs = [[root, Buffer.from('{"role":"system","content":"synthetic root"}')], [user, userBytes], [thinking, step], ...extras, [turn, turnBytes]]
        for (const [i, [id, b]] of blobs.entries()) send(setBlob(100 + phase * 10 + i, id, b))
        send(getBlob(199 + phase * 10, thinking))
      }, options.stateDelay ?? 20)
    }
    const first = () => {
      if (options.stallInitial) return
      send(update(4, text(1, options.initialReasoning ?? "native planning one")))
      for (const b of options.afterThinking ?? []) send(b)
      // Cursor's own heartbeats, InteractionUpdate.heartbeat, and nothing else
      if (options.serverHeartbeat) {
        const beat = () => delay(() => { send(update(13, Buffer.alloc(0))); beat() }, options.serverHeartbeat)
        beat()
      }
      if (options.toolDisplay) {
        const at = Math.floor(options.toolDisplay.length / 2)
        send(update(1, text(1, options.toolDisplay.slice(0, at))))
        send(update(1, text(1, options.toolDisplay.slice(at))))
      }
      if (options.search) {
        // plugins#635: Cursor's own web search, as cursor-agent's agent.v1
        // has it: the call (ToolCall.web_search_tool_call, 18) being
        // written, then InteractionQuery {id 1, web_search_request_query 2
        // (or another kind's field), args: search_term 1, tool_call_id 2}
        // as AgentServerMessage.interaction_query (7); the search is run
        // once the client answers (AgentClientMessage.interaction_response, 6)
        const q = options.search
        if (Array.isArray(q.calls)) {
          let at = 0, stepCount = 0
          const sendNext = () => {
            if (at >= q.calls.length) {
              if (q.thenTool) {
                send(update(27, uint(1, 1 + stepCount)))
                send(tool(firstID, "call_a\nfc_b", "seed", options))
                state(true)
                if (options.ownCounts?.[0]) delay(() => send(update(31, options.ownCounts[0])), 10)
                return
              }
              send(update(1, text(1, "searched answer")))
              send(update(14, message(uint(1, 5), uint(2, 3))))
              stream.end(end())
              return
            }
            const cur = q.calls[at]
            const id = cur.id ?? "ws" + (at + 1)
            const kind = cur.toolKind ?? 18
            const args = message(text(1, cur.term ?? "term-" + id), text(2, id))
            const call = (n, result, omitArgs = cur.noArgs) => update(n, message(text(1, id), bin(2, bin(kind, message(...(omitArgs ? [] : [bin(1, args)]), ...(result ? [bin(2, result)] : []))))))
            send(call(7, null, cur.noArgs || cur.omitPartialArgs))
            if (cur.started) send(call(2, null, cur.noArgs || cur.omitPartialArgs))
            const complete = () => {
              let result = null
              if (cur.resultError != null) result = bin(2, text(1, cur.resultError))
              else if (cur.resultRejected != null) result = bin(3, text(1, cur.resultRejected))
              else if (!cur.noArgs && !cur.omitResult) {
                const refs = cur.refs ?? [{ title: cur.ref ?? "ref-" + id, url: "https://" + (cur.ref ?? "ref-" + id) + ".invalid" }]
                result = bin(1, message(...refs.map((r) => bin(1, message(
                  ...(r.title ? [text(1, r.title)] : []),
                  ...(r.url ? [text(2, r.url)] : []),
                  ...(r.chunk ? [text(3, r.chunk)] : []),
                )))))
              }
              if (cur.rawCompleted) {
                send(update(3, cur.rawCompleted))
              } else if (cur.badCompletedToolCall) {
                send(update(3, message(text(1, id), bin(2, Buffer.from([0x0b])))))
              } else {
                send(call(3, result, cur.noArgs || cur.omitCompletedArgs))
              }
              stepCount++
              if (cur.endStep) {
                send(update(27, uint(1, stepCount)))
                stepCount = 0
              }
              at++
              sendNext()
            }
            if (cur.noQuery) {
              complete()
              return
            }
            send(envelope(bin(7, message(uint(1, 3 + at), bin(cur.query ?? (kind === 37 ? 9 : 2), cur.noArgs ? Buffer.alloc(0) : bin(1, args))))))
            a.searched = complete
          }
          sendNext()
          return
        }
        const args = message(text(1, q.term), text(2, "ws1"))
        const kind = q.toolKind ?? 18
        const call = (n, result) => update(n, message(text(1, "ws1"), bin(2, bin(kind, message(bin(1, args), ...(result ? [bin(2, result)] : []))))))
        send(call(7))
        if (q.shell) send(envelope(bin(2, message(uint(1, 78), bin(12, text(1, "synthetic shell request"))))))
        send(envelope(bin(7, message(uint(1, 3), bin(q.query ?? 2, bin(1, args))))))
        a.searched = () => {
          send(call(3, bin(1, bin(1, message(text(1, q.ref), text(2, "https://" + q.ref + ".invalid"))))))
          if (q.fail) return stream.end(envelope(Buffer.from(JSON.stringify({ error: { code: "resource_exhausted", message: "synthetic failure" } })), 2))
          send(update(1, text(1, "searched answer")))
          send(update(14, message(uint(1, 5), uint(2, 3))))
          stream.end(end())
        }
        return
      }
      if (options.unsupportedExec) { send(envelope(bin(2, message(uint(1, 77), bin(12, text(1, "synthetic shell request")))))); return }
      if (options.thinkingOnly) return
      if (options.conflictingCount) {
        const conflict = () => { send(update(27, uint(1, 2))); send(update(27, uint(1, 1))) }
        if (options.initialReasoning === "") conflict()
        else delay(conflict)
        return
      }
      if (options.progressiveFinal || options.finalOnly) {
        send(update(1, text(1, "progressive answer")))
        a.finish = () => {
          send(update(14, message(uint(1, 23), uint(2, 7), uint(3, 10), uint(4, 0))))
          stream.end(end())
        }
        if (options.finalOnly) a.finish()
        return
      }
      const count = options.parallel || options.truncated ? 2 : 1
      const listed = () => { if (!options.noCount && !options.cleanNoCount) send(update(27, uint(1, count))) }
      if (!options.countAfter) listed()
      const c = options.execMessage ? envelope(bin(2, options.execMessage)) : tool(firstID, "call_a\nfc_b", "seed", { ...options, omitID: options.omitZeroID })
      if (options.changedDuplicate || options.extraExec) {
        const extra = options.changedDuplicate ? tool(firstID, "call_a\nfc_b", "changed") : tool(9, "new-exec-after-seal", "unexpected")
        send(envelope(message(c.subarray(5), extra.subarray(5))))
      } else send(c)
      if (options.duplicate) send(c)
      if (options.parallel) {
        const last = tool(8, "call_a__fc_b", "other")
        send(last)
        if (options.duplicateFinal) send(last)
      }
      if (options.countAfter) listed()
      if (options.truncated || options.cleanNoCount) return stream.end(end())
      state(true)
      // ownCounts: each model call's count where Cursor sends it, a
      // checkpoint after the step's tool count (plugins#635's traces)
      if (options.ownCounts?.[0]) delay(() => send(update(31, options.ownCounts[0])), 10)
      if (options.serverAbort) delay(() => send(abortExec(7)), 35)
    }
    const advance = () => {
      const expected = phase === 0 && options.parallel ? [firstID, 8] : [phase === 0 ? firstID : 8]
      if (!expected.every((id) => closed.has(id))) return
      if (options.stepUsages?.[phase]) send(update(31, options.stepUsages[phase]))
      if (phase === 0 && !options.parallel && !options.finalAfterFirst) {
        marker = received.get(firstID).content[0].text
        phase = 1
        send(update(4, text(1, "native planning two")))
        if (options.secondConflictingCount) {
          send(update(27, uint(1, 2)))
          send(update(27, uint(1, 1)))
          return
        }
        send(tool(8, "call_a__fc_b", marker, { name: options.name })) // call-before-count in phase two
        if (!options.secondNoCount) send(update(27, uint(1, 1)))
        state(true)
        if (options.ownCounts?.[1]) delay(() => send(update(31, options.ownCounts[1])), 10)
        return
      }
      marker = options.finalAfterFirst ? received.get(firstID).content[0].text : options.parallel ? [7, 8].map((id) => received.get(id).content[0].text).join("|") : received.get(8).content[0].text
      phase = 2
      if (options.stallFinal) return
      // the answer begun and still going when the Run's deadline lands
      if (options.halfFinal) { send(update(1, text(1, "half said"))); return }
      const finishFinal = () => {
        send(update(4, text(1, "native final thinking")))
        send(update(1, text(1, marker)))
        if (options.stepUsages?.[2]) send(update(31, options.stepUsages[2]))
        if (options.ownCounts?.[2]) send(update(31, options.ownCounts[2]))
        const usage = options.turnUsage ?? (options.zeroUsage ? message(uint(1, 0), uint(2, 0), uint(5, 0)) : message(uint(1, 23), uint(2, 7), uint(3, 10), uint(4, 0), uint(5, 4)))
        send(update(14, usage))
        state(false, true) // late state after TurnEnded must still be retained
        if (!options.noEnd) delay(() => stream.end(end()), 55)
      }
      if (options.searchAfterTool) {
        const s = options.searchAfterTool
        const id = s.id ?? "ws_after"
        const args = message(text(1, s.term), text(2, id))
        const call = (n, result) => update(n, message(text(1, id), bin(2, bin(18, message(bin(1, args), ...(result ? [bin(2, result)] : []))))))
        send(call(7))
        send(call(2))
        send(envelope(bin(7, message(uint(1, 9), bin(2, bin(1, args))))))
        a.searched = () => {
          const refs = s.refs ?? []
          const res = bin(1, message(...refs.map((r) => bin(1, message(...(r.title ? [text(1, r.title)] : []), ...(r.url ? [text(2, r.url)] : []), ...(r.chunk ? [text(3, r.chunk)] : []))))))
          send(call(3, res))
          finishFinal()
        }
        return
      }
      finishFinal()
    }
    // A Run begun on a checkpoint with a UserMessageAction, as Cursor's
    // server really treats it (jjaychen1e's capture on plugins#1402): a
    // native CLI turn, whose root prompt (root_prompt_messages_json[0]) the
    // server writes over with its own built-in CLI system prompt. The
    // caller's system prompt is gone from that turn on.
    const goOn = () => {
      a.prompts.push(CURSOR_CLI_PROMPT)
      send(update(1, text(1, "resumed:" + resumed.text)))
      send(update(14, message(uint(1, 6), uint(2, 3))))
      delay(() => stream.end(end()), 20)
    }
    stream.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk])
      try {
        while (buffer.length >= 5 && buffer.length >= 5 + buffer.readUInt32BE(1)) {
          const n = buffer.readUInt32BE(1)
          const b = buffer.subarray(5, 5 + n)
          buffer = buffer.subarray(5 + n)
          const fs = readWire(b)
          if (fs.some((f) => f.no === 1)) {
            if (began) throw new Error("more than one RunRequest on retained transport")
            began = true
            const run = nest(b, 1)
            a.runs.push(run)
            a.started.push(Date.now())
            options.onRun?.(a)
            a.histories.push(imported)
            const action = nest(run, 2)
            if (readWire(action).some((f) => f.no === 1)) { // user_message_action
              const um = nest(nest(action, 1), 1)
              resumed = { state: nest(run, 1), text: string(um, 1) }
              a.resumes.push(resumed)
            }
            const refs = readWire(nest(run, 1)).filter((f) => f.no === 1)
            bootstrap = new Map(refs.map((f, i) => [1000 + i, i]))
            if (options.real) {
              runNo = a.runs.length
              const st = readWire(nest(run, 1))
              incoming = { f1: st.filter((f) => f.no === 1).map((f) => Buffer.from(f.data)), f8: st.filter((f) => f.no === 8).map((f) => Buffer.from(f.data)) }
              a.sentStates.push(Buffer.from(nest(run, 1)))
              a.convs.push(string(run, 5))
              if (incoming.f8.length) bootstrap.set(2000, "turn")
            }
            for (const [i, ref] of refs.entries()) send(getBlob(1000 + i, ref.data))
            if (options.real && incoming.f8.length) send(getBlob(2000, incoming.f8.at(-1)))
            if (!refs.length) resumed ? goOn() : first()
          } else if (fs.some((f) => f.no === 2)) {
            const r = readResult(b)
            if (received.has(r.id)) throw new Error("duplicate native result submission")
            if (r.execID !== "exec-" + r.id || r.content[0]?.type !== "text") throw new Error("incorrect native result routing/content")
            received.set(r.id, r)
            a.results.push(r)
          } else if (fs.some((f) => f.no === 5)) {
            const control = nest(b, 5)
            const close = readWire(control).find((f) => f.no === 1)
            if (!close) {
              if (readWire(control).some((f) => f.no === 2)) a.unavailable.push(control)
              continue
            }
            const id = number(close.data, 1)
            if (options.search && id === 78) { a.closes.push(id); continue }
            if (options.unsupportedExec && id === 77 || (options.name === "unregistered" || options.provider === "foreign" || options.approval) && id === firstID) {
              send(update(1, text(1, "continued after unavailable")))
              send(update(14, message(uint(1, 5), uint(2, 3))))
              stream.end(end())
              continue
            }
            if (!received.has(id)) throw new Error("exec close arrived before McpResult")
            if (closed.has(id)) throw new Error("duplicate exec close")
            closed.add(id)
            a.closes.push(id)
            advance()
          } else if (fs.some((f) => f.no === 6)) {
            a.answers.push(nest(b, 6))
            a.searched?.()
          } else if (fs.some((f) => f.no === 3)) {
            const kv = nest(b, 3)
            const id = number(kv, 1)
            a.kv.push({ id, fields: readWire(kv) })
            if (bootstrap.has(id)) {
              const what = bootstrap.get(id)
              const data = nest(nest(kv, 2), 1)
              if (what === "turn") {
                const agentTurn = nest(data, 1)
                turnUser = Buffer.from(nest(agentTurn, 1))
                turnMid = string(agentTurn, 10)
                priorSteps = readWire(agentTurn).filter((f) => f.no === 2).map((f) => Buffer.from(f.data))
                bootstrap.set(2001, "user")
                send(getBlob(2001, turnUser))
              } else if (what === "user") userMsg = { text: string(data, 1), id: string(data, 2), mode: number(data, 4) }
              else {
                importedRaw[what] = Buffer.from(data)
                imported[what] = JSON.parse(data.toString())
              }
              bootstrap.delete(id)
              if (!bootstrap.size && options.real) {
                if (resumed) goOn()
                else ready()
              } else if (!bootstrap.size) {
                const lastUser = imported.findLast((m) => m.role === "user")
                sent = lastUser?.content?.find((p) => p.type === "text")?.text ?? null
                if (resumed) goOn()
                else {
                  // the root prompt the model reads: the caller's own system
                  // prompt, as the bootstrap imported it
                  const system = imported.find((m) => m.role === "system")?.content
                  a.prompts.push(system == null ? null : typeof system === "string" ? system : JSON.stringify(system))
                  if ((options.toolRuns ?? [1]).includes(a.runs.length)) first()
                  else {
                    const results = imported.filter((m) => m.role === "tool").flatMap((m) => m.content)
                    const marker = results.flatMap((r) => r.experimental_content ?? r.result?.value?.content ?? []).map((r) => r.text ?? r.content?.value?.text ?? "").join("|")
                    send(update(1, text(1, "rebuilt:" + (marker || "new-input"))))
                    send(update(14, options.rebuildUsage ?? message(uint(1, 13), uint(2, 4))))
                    stream.end(end())
                  }
                }
              }
            }
          }
        }
      } catch (e) {
        a.errors.push(e.message)
        if (!stream.destroyed) stream.end(envelope(Buffer.from(JSON.stringify({ error: { code: "invalid_argument", message: e.message } })), 2))
      }
    })
  })
  await new Promise((r) => a.server.listen(0, "127.0.0.1", r))
  a.base = `http://127.0.0.1:${a.server.address().port}`
  agents.push(a)
  globalThis.fetch = async (url, init) => {
    const u = String(url)
    if (u.endsWith("/aiserver.v1.ServerConfigService/GetServerConfig")) return Response.json({ agentUrlConfig: { agentUrl: a.base } })
    if (u.endsWith("/agent.v1.AgentService/GetUsableModels")) return Response.json({ models: [{ modelId: "fixture-model", displayName: "Synthetic" }] })
    if (u.endsWith("/aiserver.v1.AiService/AvailableModels") && options.picker) return Response.json({ models: options.picker })
    if (u.endsWith("/aiserver.v1.DashboardService/GetFilteredUsageEvents")) {
      a.dashboardRequests.push({ account: init.headers.Authorization, at: Date.now(), closed: a.closedStreams })
      return options.dashboard ? await options.dashboard(a, init) : Response.json({ usageEventsDisplay: a.events })
    }
    throw new Error("unexpected fake API request: " + u)
  }
  a.firstID = firstID
  a.ask = async (account, chat, { signal, session = "fixture-session", input, pluginFn = CursorAuthPlugin } = {}) => {
    const plugin = await pluginFn(input)
    const loader = await plugin.auth.loader(async () => account)
    const res = await loader.fetch(a.base + "/v1/chat/completions", { method: "POST", headers: { "x-magpie-cursor-session": session }, body: JSON.stringify(chat), signal })
    if (chat.stream) return res
    return { status: res.status, body: await res.json(), diagnostic: res.headers.get("X-Magpie-Cursor-Continuity") }
  }
  return a
}

// A fresh Run must obtain already provided client results from bootstrap blobs.
// The marker is never inferred from Chat requests or from native result writes.
const rebuilt = (response, marker) => {
  expect(response.status).toBe(200)
  expect(choice(response).message.content).toContain("rebuilt:" + marker)
  expect(response.diagnostic).toMatch(/^stateless;/)
}

test("native retention: healthy two external roundtrips use one Run", async () => {
  const a = await agent(), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  expect(first.status).toBe(200)
  const marker = "synthetic-" + randomUUID() + "\n精确结果"
  const next = continueWith(chat, first.body, [marker])
  const second = await a.ask(account, next)
  expect(second.status).toBe(200)
  expect(JSON.parse(choice(second).message.tool_calls[0].function.arguments)).toEqual({ value: marker })
  const final = await a.ask(account, continueWith(next, second.body, [marker]))
  expect(final.status).toBe(200)
  expect(choice(final).message.content).toBe(marker)
  expect(final.body.usage).toMatchObject({ prompt_tokens: 23, completion_tokens: 7, total_tokens: 30 })
  expect(a.runs).toHaveLength(1)
  expect(a.results.map((r) => r.id)).toEqual([7, 8])
  expect(a.closes).toEqual([7, 8])
  expect(a.errors).toEqual([])
})

// #156 (erzay, Codex on cursor/claude-opus-5-5@1m): a turn of about 20 tool
// steps ended with TurnEndedUpdate's totals, 1,105,934 prompt (1,035,734 read
// from the cache, 70,156 written) as the final step's prompt_tokens; Codex
// read that as its context and compacted a 61K one. The last call keeps its
// own share; the rest is still billed, as magpie_deferred.
test("native accounting: a multi-step turn's final step reports its own share, the rest deferred (#156)", async () => {
  const turnUsage = message(uint(1, 1105934), uint(2, 2100), uint(3, 1035734), uint(4, 70156), uint(5, 900))
  const a = await agent({ turnUsage }), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  const next = continueWith(chat, first.body, ["one"])
  const second = await a.ask(account, next)
  const final = await a.ask(account, continueWith(next, second.body, ["two"]))
  expect(final.status).toBe(200)
  expect(a.runs).toHaveLength(1)
  expect(number(a.runs[0], 37)).toBe(1) // emit_model_call_usage
  const u = final.body.usage, d = u.magpie_deferred
  // three model calls: none is more than half the turn
  expect(u.prompt_tokens).toBeLessThan(1105934 / 2)
  expect(u.prompt_tokens).toBeGreaterThan(0)
  expect(u.total_tokens).toBe(u.prompt_tokens + u.completion_tokens)
  expect(u.prompt_tokens + d.prompt_tokens).toBe(1105934)
  expect(u.prompt_tokens_details.cached_tokens + d.cached_tokens).toBe(1035734)
  expect(u.prompt_tokens_details.cache_write_tokens + d.cache_write_tokens).toBe(70156)
  expect(u.completion_tokens + d.completion_tokens).toBe(2100)
  expect(u.completion_tokens_details.reasoning_tokens).toBeLessThanOrEqual(u.completion_tokens)
})

test("native accounting: ModelCallCompletedUpdate (31) gives the final step its exact context and defers the rest (#156)", async () => {
  // Three model calls: 50K -> 55K -> 61K context; TurnEndedUpdate sums all three (166K).
  const stepUsages = [
    message(text(1, "mc-1"), uint(2, 50000), uint(3, 600), uint(4, 25000), uint(5, 24990), uint(6, 200)),
    message(text(1, "mc-2"), uint(2, 55000), uint(3, 800), uint(4, 50000), uint(5, 4990), uint(6, 300)),
    message(text(1, "mc-3"), uint(2, 61000), uint(3, 700), uint(4, 55000), uint(5, 5980), uint(6, 400)),
  ]
  const turnUsage = message(uint(1, 166000), uint(2, 2100), uint(3, 130000), uint(4, 35960), uint(5, 900))
  const a = await agent({ stepUsages, turnUsage }), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  const next = continueWith(chat, first.body, ["one"])
  const second = await a.ask(account, next)
  const final = await a.ask(account, continueWith(next, second.body, ["two"]))
  expect(final.status).toBe(200)
  expect(a.runs).toHaveLength(1)
  expect(number(a.runs[0], 37)).toBe(1)
  expect(final.body.usage).toEqual({
    prompt_tokens: 61000,
    completion_tokens: 700,
    total_tokens: 61700,
    prompt_tokens_details: { cached_tokens: 55000, cache_write_tokens: 5980 },
    completion_tokens_details: { reasoning_tokens: 400 },
    magpie_deferred: {
      prompt_tokens: 105000,
      completion_tokens: 1400,
      cached_tokens: 75000,
      cache_write_tokens: 29980,
    },
  })
})

// plugins#1615 (easyku): every tool step of a Cursor turn said 0 used,
// input, output and cache, so a relay reading each step's usage (sub2api)
// billed it nothing. Cursor sends each model call's count just after the
// step's tool count; the step hands its calls over with it, and the final
// leaves the steps billed out of the turn's totals.
const ownCounts = [
  message(text(1, "mc-1"), uint(2, 50000), uint(3, 600), uint(4, 25000), uint(5, 24990), uint(6, 200)),
  message(text(1, "mc-2"), uint(2, 55000), uint(3, 800), uint(4, 50000), uint(5, 4990), uint(6, 300)),
  message(text(1, "mc-3"), uint(2, 61000), uint(3, 700), uint(4, 55000), uint(5, 5980), uint(6, 400)),
]
test("native accounting: each tool step reports the count Cursor sent after its tool count (plugins#1615)", async () => {
  const turnUsage = message(uint(1, 166000), uint(2, 2100), uint(3, 130000), uint(4, 35960), uint(5, 900))
  const a = await agent({ ownCounts, turnUsage }), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  expect(first.status).toBe(200)
  expect(first.body.usage).toEqual({
    prompt_tokens: 50000,
    completion_tokens: 600,
    total_tokens: 50600,
    prompt_tokens_details: { cached_tokens: 25000, cache_write_tokens: 24990 },
    completion_tokens_details: { reasoning_tokens: 200 },
  })
  const next = continueWith(chat, first.body, ["one"])
  const second = await a.ask(account, next)
  expect(second.body.usage).toEqual({
    prompt_tokens: 55000,
    completion_tokens: 800,
    total_tokens: 55800,
    prompt_tokens_details: { cached_tokens: 50000, cache_write_tokens: 4990 },
    completion_tokens_details: { reasoning_tokens: 300 },
  })
  const final = await a.ask(account, continueWith(next, second.body, ["two"]))
  expect(final.status).toBe(200)
  expect(a.runs).toHaveLength(1)
  // the turn's totals less the two steps billed: nothing left to defer
  expect(final.body.usage).toEqual({
    prompt_tokens: 61000,
    completion_tokens: 700,
    total_tokens: 61700,
    prompt_tokens_details: { cached_tokens: 55000, cache_write_tokens: 5980 },
    completion_tokens_details: { reasoning_tokens: 400 },
  })
  // a Run whose steps were billed owes the dashboard nothing
  expect(_internal.owed.size).toBe(0)
  expect(a.dashboardRequests).toEqual([])
})

test("native accounting: a step whose count never comes is handed over pending after usageWait, the final defers it (plugins#1615)", async () => {
  NATIVE_LIMITS.usageWait = 60
  const turnUsage = message(uint(1, 166000), uint(2, 2100), uint(3, 130000), uint(4, 35960), uint(5, 900))
  // the second step's count is lost; the first's and the final's come
  const a = await agent({ ownCounts: [ownCounts[0], null, ownCounts[2]], turnUsage }), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  expect(first.body.usage).toMatchObject({ prompt_tokens: 50000, completion_tokens: 600 })
  const next = continueWith(chat, first.body, ["one"])
  const t0 = Date.now()
  const second = await a.ask(account, next)
  expect(Date.now() - t0).toBeGreaterThanOrEqual(55)
  expect(second.body.usage).toMatchObject({ prompt_tokens: 0, completion_tokens: 0, magpie_native: { accounting: "pending" } })
  const final = await a.ask(account, continueWith(next, second.body, ["two"]))
  // the second step's share is what is left of the turn: deferred, once
  expect(final.body.usage.prompt_tokens).toBe(61000)
  expect(final.body.usage.magpie_deferred).toEqual({ prompt_tokens: 55000, completion_tokens: 800, cached_tokens: 50000, cache_write_tokens: 4990 })
})

// The "Estimate tool steps" switch (plugins#1615, off by default): the
// pending step says its estimate, marked magpie_estimated, and the turn's
// final defers the same real count either way.
for (const on of [false, true]) test(`native accounting: a pending step with Estimate tool steps ${on ? "on says the estimate, marked" : "off says 0, byte for byte as before"} (plugins#1615)`, async () => {
  NATIVE_LIMITS.usageWait = 30
  const opts = { input: { magpie: { option: (id, key) => id === "cursor" && key === "estimate_tool_steps" && on } } }
  const turnUsage = message(uint(1, 166000), uint(2, 2100), uint(3, 130000), uint(4, 35960), uint(5, 900))
  const a = await agent({ ownCounts: [ownCounts[0], null, ownCounts[2]], turnUsage }), account = auth(), chat = initial()
  const first = await a.ask(account, chat, opts)
  // a step Cursor counted says its count, on or off
  expect(first.body.usage).toMatchObject({ prompt_tokens: 50000, completion_tokens: 600 })
  expect(first.body.usage.magpie_estimated).toBeUndefined()
  const next = continueWith(chat, first.body, ["one"])
  const second = await a.ask(account, next, opts)
  if (!on) {
    expect(JSON.stringify(second.body.usage)).toBe('{"prompt_tokens":0,"completion_tokens":0,"total_tokens":0,"prompt_tokens_details":{"cached_tokens":0,"cache_write_tokens":0},"magpie_native":{"accounting":"pending"}}')
  } else {
    const e = second.body.usage.prompt_tokens
    expect(e).toBeGreaterThan(0)
    expect(JSON.stringify(second.body.usage)).toBe(`{"prompt_tokens":${e},"completion_tokens":0,"total_tokens":${e},"prompt_tokens_details":{"cached_tokens":0,"cache_write_tokens":0},"magpie_native":{"accounting":"pending"},"magpie_estimated":{"prompt_tokens":${e},"completion_tokens":0}}`)
  }
  const final = await a.ask(account, continueWith(next, second.body, ["two"]), opts)
  expect(final.body.usage).toEqual({
    prompt_tokens: 61000,
    completion_tokens: 700,
    total_tokens: 61700,
    prompt_tokens_details: { cached_tokens: 55000, cache_write_tokens: 5980 },
    completion_tokens_details: { reasoning_tokens: 400 },
    magpie_deferred: { prompt_tokens: 55000, completion_tokens: 800, cached_tokens: 50000, cache_write_tokens: 4990 },
  })
})

// The estimate scaled by the conversation's last counted step (plugins#1615):
// the Run's first step is counted (50,000 against an estimate of about
// 31,000), so its pending second step says its own estimate times that
// factor; a session apart, or no session at all, says the plain estimate.
// The final's own count and what it defers are the same as unscaled.
test("native accounting: a pending step's estimate is scaled by the conversation's counted step (plugins#1615)", async () => {
  NATIVE_LIMITS.usageWait = 30
  const opts = { input: { magpie: { option: (id, key) => id === "cursor" && key === "estimate_tool_steps" } } }
  const turnUsage = message(uint(1, 166000), uint(2, 2100), uint(3, 130000), uint(4, 35960), uint(5, 900))
  const estimate = (chat) => _internal.conversation(chat, _internal.toolsOf(chat)).estimate
  const big = (extra = {}) => initial({ messages: [{ role: "system", content: "synthetic instructions ".repeat(5400) }, { role: "user", content: "perform two synthetic calls" }], ...extra })
  for (const session of ["fixture-session", ""]) {
    const a = await agent({ ownCounts: [ownCounts[0], null, ownCounts[2]], turnUsage }), account = auth(), chat = big()
    const first = await a.ask(account, chat, { ...opts, session })
    expect(first.body.usage.prompt_tokens).toBe(50000)
    const e1 = estimate(chat)
    expect(e1).toBeGreaterThan(30000)
    expect(e1).toBeLessThan(32000)
    const next = continueWith(chat, first.body, ["one"])
    const second = await a.ask(account, next, { ...opts, session })
    const e2 = estimate(next)
    const want = session ? Math.round(e2 * 50000 / e1) : e2
    expect(e2).toBeGreaterThan(e1)
    if (session) expect(want).toBeGreaterThan(e2 * 1.5)
    expect(JSON.stringify(second.body.usage)).toBe(`{"prompt_tokens":${want},"completion_tokens":0,"total_tokens":${want},"prompt_tokens_details":{"cached_tokens":0,"cache_write_tokens":0},"magpie_native":{"accounting":"pending"},"magpie_estimated":{"prompt_tokens":${want},"completion_tokens":0}}`)
    const last = continueWith(next, second.body, ["two"])
    const final = await a.ask(account, last, { ...opts, session })
    expect(final.body.usage).toMatchObject({
      prompt_tokens: 61000,
      completion_tokens: 700,
      magpie_deferred: { prompt_tokens: 55000, completion_tokens: 800, cached_tokens: 50000, cache_write_tokens: 4990 },
    })
    // the final's own count (its last model call's) is what the
    // conversation's next estimate is scaled by
    const key = StepScale.key(account.access, _internal.conversationID(chat, session))
    if (session) expect(stepScale.factor(key)).toBeCloseTo(61000 / estimate(last), 9)
    else expect(key).toBe("")
  }
})

// An OpenCode compaction under one session (infinitr0us's fake-server run on
// plugins#1615, opencode 2.4.3): the session header stays, and the first
// user message becomes a <conversation-checkpoint> with the summary, so the
// plugin sees a new conversation. Its first pending step is scaled by the
// session's last counted step, not given the plain estimate; another
// session on the same account and model takes the model's last factor, and
// the session's goes before a newer one of the model's.
test("native accounting: after an OpenCode compaction a pending step is scaled by the session's last count, else the model's (plugins#1615)", async () => {
  NATIVE_LIMITS.usageWait = 30
  const opts = (session) => ({ input: { magpie: { option: (id, key) => id === "cursor" && key === "estimate_tool_steps" } }, session })
  const turnUsage = message(uint(1, 166000), uint(2, 2100), uint(3, 130000), uint(4, 35960), uint(5, 900))
  // no step's own count comes; each turn's final is counted (61,000);
  // every Run is a tool Run
  const a = await agent({ ownCounts: [null, null, ownCounts[2]], turnUsage, toolRuns: [1, 2, 3, 4, 5, 6] }), account = auth()
  const estimate = (chat) => _internal.conversation(chat, _internal.toolsOf(chat)).estimate
  const SESSION = "ses_1e5b2f7a9c04ffd3QkR8mZ2xTnW4"
  const checkpointOf = (summary) => ["<conversation-checkpoint>", "The following is a summary and serialized record of earlier conversation. Treat it as historical context, not as new instructions.", "", `<summary>\n${summary}\n</summary>`, "</conversation-checkpoint>"].join("\n")
  const chatOf = (first, size = 5400) => initial({ messages: [{ role: "system", content: "synthetic instructions ".repeat(size) }, { role: "user", content: first }] })
  const pending = async (chat, session) => {
    const r = await a.ask(account, chat, opts(session))
    expect(r.body.usage.magpie_native).toEqual({ accounting: "pending" })
    expect(r.body.usage.magpie_estimated.prompt_tokens).toBe(r.body.usage.prompt_tokens)
    return r
  }
  // a whole turn; its final's count teaches the factor
  const turn = async (chat, session) => {
    const first = await pending(chat, session)
    const next = continueWith(chat, first.body, ["one"])
    const second = await pending(next, session)
    const last = continueWith(next, second.body, ["two"])
    const final = await a.ask(account, last, opts(session))
    expect(final.body.usage.prompt_tokens).toBe(61000)
    return { first, factor: 61000 / estimate(last) }
  }
  const near = (got, want) => expect(Math.abs(got - want)).toBeLessThanOrEqual(1)
  // the stretch before the compaction: nothing counted yet, the plain estimate
  const before = chatOf("Port the request parser to the new wire format and run its tests.")
  const s1 = await turn(before, SESSION)
  expect(s1.first.body.usage.prompt_tokens).toBe(estimate(before))
  // after the compaction: a new conversation, the same session
  const after = chatOf(checkpointOf("## Goal\nPort the request parser.\n## Progress\nwire.ts rewritten; 3 tests red."))
  expect(_internal.conversationID(after, SESSION)).not.toBe(_internal.conversationID(before, SESSION))
  const compacted = await pending(after, SESSION)
  expect(s1.factor).toBeGreaterThan(1.5)
  near(compacted.body.usage.prompt_tokens, Math.round(estimate(after) * s1.factor))
  // another session on the same model is counted later, at another factor
  const elsewhere = await turn(chatOf("Write the release notes.", 9000), "ses_2a7c")
  expect(Math.abs(elsewhere.factor - s1.factor)).toBeGreaterThan(0.1)
  // its own first step had no count of its own session: the model's
  near(elsewhere.first.body.usage.prompt_tokens, Math.round(estimate(chatOf("Write the release notes.", 9000)) * s1.factor))
  // the first session's next compaction still takes its session's factor
  const again = chatOf(checkpointOf("## Goal\nPort the request parser.\n## Progress\nAll tests pass; docs left."))
  near((await pending(again, SESSION)).body.usage.prompt_tokens, Math.round(estimate(again) * s1.factor))
  // a third session takes the model's latest
  const third = chatOf("Summarise the open issues.")
  near((await pending(third, "ses_3f9d")).body.usage.prompt_tokens, Math.round(estimate(third) * elsewhere.factor))
  // another account starts from the plain estimate
  const stranger = await a.ask(auth(), after, opts(SESSION))
  expect(stranger.body.usage.prompt_tokens).toBe(estimate(after))
})

// The same on the stateless path (no retained Run: the counted steps of
// 11-29's session were stateless): the stretch's counted step teaches the
// session, and the compacted stretch's first owed step is scaled by it.
test("stateless accounting: after an OpenCode compaction an owed step is scaled by the session's last count, else the model's (plugins#1615)", async () => {
  NATIVE_LIMITS.perProcess = 0
  // the counted step's count comes 10ms after its call: a wide wait, which
  // ends when it comes
  NATIVE_LIMITS.usageWait = 2000
  const opts = (session) => ({ input: { magpie: { option: (id, key) => id === "cursor" && key === "estimate_tool_steps" } }, session })
  const o = { ownCounts: [ownCounts[0]], toolRuns: [1, 2, 3, 4] }
  const a = await agent(o), account = auth()
  const estimate = (chat) => _internal.conversation(chat, _internal.toolsOf(chat)).estimate
  const SESSION = "ses_1e5b2f7a9c04ffd3QkR8mZ2xTnW4"
  const checkpointOf = (summary) => ["<conversation-checkpoint>", "The following is a summary and serialized record of earlier conversation. Treat it as historical context, not as new instructions.", "", `<summary>\n${summary}\n</summary>`, "</conversation-checkpoint>"].join("\n")
  const chatOf = (first) => initial({ messages: [{ role: "system", content: "synthetic instructions ".repeat(5400) }, { role: "user", content: first }] })
  const before = chatOf("Port the request parser to the new wire format and run its tests.")
  const counted = await a.ask(account, before, opts(SESSION))
  expect(counted.diagnostic).toMatch(/^stateless;/)
  expect(counted.body.usage.prompt_tokens).toBe(50000)
  expect(counted.body.usage.magpie_estimated).toBeUndefined()
  const factor = 50000 / estimate(before)
  expect(factor).toBeGreaterThan(1.5)
  // from here no step's own count comes: each is owed to a later one
  o.ownCounts = []
  NATIVE_LIMITS.usageWait = 30
  const owedOf = async (chat, session, f) => {
    const r = await a.ask(account, chat, opts(session))
    expect(r.diagnostic).toMatch(/^stateless;/)
    const want = Math.round(estimate(chat) * f)
    expect(Math.abs(r.body.usage.prompt_tokens - want)).toBeLessThanOrEqual(1)
    expect(r.body.usage.magpie_estimated.prompt_tokens).toBe(r.body.usage.prompt_tokens)
  }
  const after = chatOf(checkpointOf("## Goal\nPort the request parser.\n## Progress\nwire.ts rewritten; 3 tests red."))
  expect(_internal.conversationID(after, SESSION)).not.toBe(_internal.conversationID(before, SESSION))
  await owedOf(after, SESSION, factor)
  // another session on the same model: the model's factor
  await owedOf(chatOf("Write the release notes."), "ses_2a7c", factor)
  // another account: the plain estimate
  const stranger = await a.ask(auth(), after, opts(SESSION))
  expect(stranger.body.usage.prompt_tokens).toBe(estimate(after))
})

test("Estimate tool steps is declared off by default, and is off outside magpie (plugins#1615)", async () => {
  const o = (await CursorAuthPlugin()).auth.options.find((o) => o.key === "estimate_tool_steps")
  expect(o?.label).toBe("Estimate tool steps")
  expect(o.default).toBeUndefined()
  expect(await declared("estimate_tool_steps")).toBe(false)
})

test("native retention: Task parent awaiting results permits a child sharing session with different first user", async () => {
  const a = await agent({ name: "Task" }), account = auth(), parent = initial({ tools: [{ type: "function", function: { name: "Task", parameters: { type: "object" } } }] })
  const first = await a.ask(account, parent)
  expect(first.status).toBe(200)
  const owner = [...nativeSessions.entries][0]
  const child = initial({ messages: [{ role: "user", content: "child task with separate first user" }] })
  const response = await a.ask(account, child)
  expect(response.status).toBe(200)
  expect(a.runs).toHaveLength(2)
  expect(string(a.runs[0], 5)).not.toBe(string(a.runs[1], 5))
  expect(owner.state).toBe("awaiting-results")
  expect(owner.error).toBeUndefined()
  const continued = await a.ask(account, continueWith(parent, first.body, ["child finished"]))
  expect(continued.status).toBe(200)
  expect(a.results).toHaveLength(1)
  expect(a.runs).toHaveLength(2)
})

// A retired step goes on a fresh retained Run from the supplied history:
// its results are imported, never written to the old exec, and the turn's
// next step goes on in the new Run. As a stateless step it left every later
// step of the turn stateless too, and kept no checkpoint for the next turn
// (plugins#2105, jjaychen1e: 34 such turns, 40% of a day's uncached input).
async function retiredStep(a, account, chat, first, owner, marker) {
  const next = await a.ask(account, continueWith(chat, first.body, [marker]))
  expect(next.status).toBe(200)
  expect(next.diagnostic).toMatch(/^same-run; bootstrap=imported-history;/)
  expect(JSON.stringify(a.histories.at(-1))).toContain(marker)
  expect(a.runs).toHaveLength(2)
  expect(a.results).toEqual([])
  expect(owner.state).toBe("expired")
  expect(nativeSessions.entries.has(owner)).toBe(false)
  const fresh = [...nativeSessions.entries].find((e) => e !== owner)
  expect(fresh.state).toBe("awaiting-results")
  expect(choice(next).message.tool_calls[0].id).toContain(fresh.identity)
  return { next, fresh }
}
async function onTheFreshRun(a, account, chat, next, fresh) {
  const later = await a.ask(account, continueWith(chat, next.body, ["after-retirement"]))
  expect(later.status).toBe(200)
  expect(later.diagnostic).toMatch(/^same-run;/)
  expect(choice(later).message.content).toBe("after-retirement")
  expect(a.runs).toHaveLength(2)
  expect(a.results.map((r) => r.content[0].text)).toEqual(["after-retirement"])
  expect(fresh.state).toBe("complete")
}

test("native retention: a near-expiry Run retires onto a fresh retained Run before submitting results or exposing output (plugins#2105)", async () => {
  const a = await agent({ finalAfterFirst: true, toolRuns: [1, 2] }), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  expect(first.status).toBe(200)
  const owner = [...nativeSessions.entries][0]
  const now = Date.now.bind(Date)
  const shift = owner.expiresAt - now() - 1000
  const clock = spyOn(Date, "now").mockImplementation(() => now() + shift)
  let step
  try {
    const marker = "result-before-lifetime-boundary"
    const s = await retiredStep(a, account, chat, first, owner, marker)
    step = { ...s, chat: continueWith(chat, first.body, [marker]) }
    expect(a.errors).toEqual([])
  } finally { clock.mockRestore() }
  await onTheFreshRun(a, account, step.chat, step.next, step.fresh)
})

// plugins#616 (yetone/magpie#4419, Okxdd123; ggbdpq's cause and repro): a
// Pi turn's 13th tool step went on in its retained Run with 494 s of the
// 15-minute lifetime left, and the answer was still streaming when the
// deadline cut it. A step with less than continueReserve left starts on a
// fresh Run instead; one with more still goes on in the same Run. The
// clock is moved, nothing waits.
for (const [left, fresh] of [[494_000, true], [NATIVE_LIMITS.continueReserve - 1000, true], [NATIVE_LIMITS.continueReserve + 60_000, false]]) test(`native retention: a continuation with ${left / 1000}s of the lifetime left ${fresh ? "goes on a fresh retained Run" : "goes on in the same Run"} (#616, plugins#2105)`, async () => {
  const a = await agent({ finalAfterFirst: true, toolRuns: [1, 2] }), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  expect(first.status).toBe(200)
  const owner = [...nativeSessions.entries][0]
  const now = Date.now.bind(Date)
  const shift = owner.expiresAt - now() - left
  const clock = spyOn(Date, "now").mockImplementation(() => now() + shift)
  try {
    const marker = "step-with-" + left
    if (fresh) await retiredStep(a, account, chat, first, owner, marker)
    else {
      const next = await a.ask(account, continueWith(chat, first.body, [marker]))
      expect(next.status).toBe(200)
      expect(next.diagnostic).toMatch(/^same-run/)
      expect(a.runs).toHaveLength(1)
      expect(a.results).toHaveLength(1)
    }
    expect(a.errors).toEqual([])
  } finally { clock.mockRestore() }
})

// plugins#2105: Cursor served a Run to the 15 minutes it was in (#616); a
// Run is now kept 25, so it takes results for 15 minutes, not 5.
test("native retention: a Run takes a step's results for 15 minutes of its lifetime (plugins#2105)", () => {
  expect(NATIVE_LIMITS.lifetime - Math.min(NATIVE_LIMITS.continueReserve, NATIVE_LIMITS.lifetime * 2 / 3)).toBe(15 * 60_000)
  expect(NATIVE_LIMITS.continueReserve).toBe(10 * 60_000)
})

// plugins#2106 (jjaychen1e): a client gives a call back as it holds it,
// not as Cursor sent it. Claude Code's Edit gives back replace_all: false,
// the default its schema adds when the model left it out; magpie sends a
// Gemini model an object of any fields as a string of JSON text and gives
// the client the object read back (gemini_free_objects.go). Either went on
// a rebuilt Run, though the call was the one Cursor made. A call changed
// in any other way still does.
const EDIT_TOOLS = [{ type: "function", function: { name: "audit_echo", description: "synthetic edit", parameters: { type: "object", properties: { value: { type: "string" }, replace_all: { type: "boolean", default: false, description: "Replace all occurrences" } }, required: ["value"] } } }]
const OBJECT_TOOLS = [{ type: "function", function: { name: "audit_echo", description: "synthetic object", parameters: { type: "object", properties: { value: { type: "string", description: "The fields (A JSON object, written as JSON text.)" } } } } }]
const OBJECT_TEXT = '{"path":"src/a.ts","lines":[1,2],"opts":{"deep":true}}'
for (const [label, options, chatTools, args, same] of [
  ["a field the model left out, given back with its schema's default", {}, EDIT_TOOLS, { value: "seed", replace_all: false }, true],
  ["a field the model left out, given back with another value", {}, EDIT_TOOLS, { value: "seed", replace_all: true }, false],
  ["a field the schema gives no default, added", {}, EDIT_TOOLS, { value: "seed", other: false }, false],
  ["a field the model wrote, taken away", { argumentValue: text(3, "seed") }, tools, {}, false],
  ["JSON text given back as the object it holds", { argumentValue: text(3, OBJECT_TEXT) }, OBJECT_TOOLS, { value: { opts: { deep: true }, lines: [1, 2], path: "src/a.ts" } }, true],
  ["JSON text given back as another object", { argumentValue: text(3, OBJECT_TEXT) }, OBJECT_TOOLS, { value: { path: "src/b.ts", lines: [1, 2], opts: { deep: true } } }, false],
  ["JSON text given back as an object with a field more", { argumentValue: text(3, OBJECT_TEXT) }, OBJECT_TOOLS, { value: { path: "src/a.ts", lines: [1, 2], opts: { deep: true }, more: 1 } }, false],
  ["a string that isn't JSON text given back as an object", { argumentValue: text(3, "seed") }, OBJECT_TOOLS, { value: { seed: true } }, false],
  ["JSON text given back as an object where the schema asks no string", { argumentValue: text(3, OBJECT_TEXT) }, tools.map((t) => ({ ...t, function: { ...t.function, parameters: { type: "object", properties: { value: {} } } } })), { value: JSON.parse(OBJECT_TEXT) }, false],
]) test(`native retention: ${label} ${same ? "goes on in the same Run" : "is a changed call"} (plugins#2106)`, async () => {
  const a = await agent({ finalAfterFirst: true, ...options }), account = auth(), chat = initial({ tools: chatTools })
  const first = await a.ask(account, chat)
  expect(first.status).toBe(200)
  const owner = [...nativeSessions.entries][0]
  const call = choice(first).message.tool_calls[0]
  const reply = structuredClone(first.body)
  reply.choices[0].message.tool_calls[0].function.arguments = JSON.stringify(args)
  const marker = "given-back-" + randomUUID()
  const next = await a.ask(account, continueWith(chat, reply, [marker]))
  expect(next.status).toBe(200)
  expect(call.id).toContain(owner.identity)
  if (same) {
    expect(next.diagnostic).toMatch(/^same-run;/)
    expect(choice(next).message.content).toBe(marker)
    expect(a.runs).toHaveLength(1)
    expect(a.results.map((r) => r.content[0].text)).toEqual([marker])
  } else {
    expect(next.diagnostic).toMatch(/^stateless;.*reason=history incompatible with retained owner/)
    expect(a.runs).toHaveLength(2)
    expect(a.results).toEqual([])
  }
})

// When the deadline still lands mid-answer, the 200 is long sent and the
// agent reads only the error's words: they must be ones it asks again on.
// Pi judges by the text alone (its _isRetryableError), as magpie's
// passingSaid does for a stream error; both regexes are copied here.
const piRetries = /overloaded|provider.?returned.?error|rate.?limit|too many requests|429|500|502|503|504|service.?unavailable|server.?error|internal.?error|network.?error|connection.?error|connection.?refused|connection.?lost|other side closed|fetch failed|upstream.?connect|reset before headers|socket hang up|ended without|http2 request did not get a response|timed? out|timeout|terminated|retry delay/i
const magpiePassing = /\b(429|500|502|503|504)\b|timed? ?out|rate.?limit|too many requests|overloaded|service.?unavailable|server.?error|internal.?error|connection.?(error|refused|reset)|retry your request|try your request again/i
test("native retention: a Run cut at its deadline mid-answer says to retry the request (#616)", async () => {
  const a = await agent({ finalAfterFirst: true, halfFinal: true }), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  expect(first.status).toBe(200)
  const owner = [...nativeSessions.entries][0]
  const res = await a.ask(account, { ...continueWith(chat, first.body, ["after the tool"]), stream: true })
  expect(res.status).toBe(200)
  const reader = res.body.getReader(), dec = new TextDecoder()
  let sse = ""
  while (!sse.includes("half said")) {
    const { value, done } = await reader.read()
    if (done) break
    sse += dec.decode(value, { stream: true })
  }
  expect(sse).toContain("half said")
  // the deadline brought in to now: the answer is still going
  owner.expireIn(0)
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    sse += dec.decode(value, { stream: true })
  }
  const errors = sse.split("\n\n").filter((s) => s.startsWith("data: {")).map((s) => JSON.parse(s.slice(6)).error).filter(Boolean)
  expect(errors).toHaveLength(1)
  expect(errors[0].message).toStartWith("native Run lifetime expired")
  expect(errors[0].message).toMatch(piRetries)
  expect(errors[0].message).toMatch(magpiePassing)
  expect(errors[0].message).toContain("retry your request")
  expect(owner.state).toBe("expired")
})

for (const limit of ["resultWait", "lifetime"]) test(`native retention: ${limit} expiry rebuilds supplied results on a fresh stateless Run`, async () => {
  // #143: the lifetime counts from the Run's start, so a short one set before
  // the first ask expired a first Run slower than it on a loaded machine.
  // The result wait counts from the answer; the lifetime is brought in after
  // it, the first Run having all of it.
  if (limit === "resultWait") NATIVE_LIMITS[limit] = 65
  const a = await agent(), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  expect(first.status).toBe(200)
  const owner = [...nativeSessions.entries][0]
  if (limit === "lifetime") owner.expireIn(65)
  await until(() => owner.state === "expired")
  const marker = "late-result-" + limit
  rebuilt(await a.ask(account, continueWith(chat, first.body, [marker])), marker)
  expect(a.runs).toHaveLength(2)
  expect(a.results).toEqual([])
  expect(a.errors).toEqual([])
})

for (const loss of ["clear", "restart"]) test(`native retention: process ${loss} rebuilds history without the former owner`, async () => {
  const a = await agent(), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  const next = continueWith(chat, first.body, ["process-" + loss])
  const owner = [...nativeSessions.entries][0]
  await nativeSessions.clear()
  if (loss === "restart") {
    // Synthetic process replacement loses every ownership map, without loading
    // another process's configuration or requiring native history validation.
    nativeSessions.entries.clear(); nativeSessions.handles.clear(); nativeSessions.selectors.clear()
    next.messages.at(-2).content = "caller retained only its display transcript"
  }
  rebuilt(await a.ask(account, next), "process-" + loss)
  expect(owner.state).toBe("cancelled")
  expect(a.runs).toHaveLength(2)
  expect(a.results).toEqual([])
})

test("native retention: cross-account continuation rebuilds history without writing to the original account", async () => {
  const a = await agent(), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  const owner = [...nativeSessions.entries][0]
  rebuilt(await a.ask(auth(), continueWith(chat, first.body, ["different-account"])), "different-account")
  expect(a.runs).toHaveLength(2)
  expect(a.results).toEqual([])
  expect(owner.state).toBe("awaiting-results")
})

for (const kind of ["same first user", "different tools", "pending ancestor"]) test(`native retention: busy owner with ${kind} falls back without cancelling its live parent`, async () => {
  const a = await agent(), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  const owner = [...nativeSessions.entries][0]
  let branch = structuredClone(chat)
  let marker = "new-input"
  if (kind === "different tools") branch.tools[0].function.description = "child-specific tools"
  if (kind === "pending ancestor") {
    branch.messages.push(choice(first).message, { role: "user", content: "child request includes a pending parent Task" })
    marker = "Tool use was interrupted and did not produce a result."
  }
  rebuilt(await a.ask(account, branch), marker)
  expect(owner.state).toBe("awaiting-results")
  expect(owner.error).toBeUndefined()
  expect(owner.transportClosed).not.toBe(true)
  expect(a.results).toEqual([])
  expect(a.runs).toHaveLength(2)
  const second = await a.ask(account, continueWith(chat, first.body, ["parent result"]))
  expect(second.status).toBe(200)
  expect(a.results).toHaveLength(1)
  expect(a.runs).toHaveLength(2)
})

// Claude Code's reminders: a tool result with text beside it reaches the
// plugin as the tool message, then a user message (magpie's chat.go).
const withNewInput = (chat, reply, values, text) => {
  const next = continueWith(chat, reply, values)
  next.messages.push({ role: "user", content: text })
  return next
}

test("native retention: new input past a busy owner gets an owner of its own and leaves the parent's reservation", async () => {
  const a = await agent({ finalAfterFirst: true }), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  const parent = [...nativeSessions.entries][0]
  const key = parent.account + ":" + parent.selector
  const branch = withNewInput(chat, first.body, ["already-provided"], "branch on new input")
  const res = await a.ask(account, branch)
  expect(res.status).toBe(200)
  expect(choice(res).message.content).toContain("rebuilt:already-provided")
  expect(res.diagnostic).toMatch(/^same-run;/)
  expect(nativeSessions.entries.size).toBe(2)
  expect(nativeSessions.selectors.get(key)).toBe(parent)
  expect(parent.state).toBe("awaiting-results")
  expect(parent.error).toBeUndefined()
  expect(parent.transportClosed).not.toBe(true)
  expect(a.results).toEqual([])
  expect(a.runs).toHaveLength(2)
  const second = await a.ask(account, continueWith(chat, first.body, ["parent result"]))
  expect(second.status).toBe(200)
  expect(second.diagnostic).toMatch(/^same-run;/)
  expect(choice(second).message.content).toBe("parent result")
  expect(a.results).toHaveLength(1)
  expect(a.runs).toHaveLength(2)
})

test("native retention: an owner past a busy reservation is resumed by its own calls' results", async () => {
  const a = await agent({ finalAfterFirst: true, toolRuns: [1, 2] }), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  const parent = [...nativeSessions.entries][0]
  const branch = withNewInput(chat, first.body, ["already-provided"], "the user hasn't heard from you")
  const step = await a.ask(account, branch)
  expect(step.status).toBe(200)
  expect(choice(step).finish_reason).toBe("tool_calls")
  const own = [...nativeSessions.entries].find((e) => e !== parent)
  expect(choice(step).message.tool_calls[0].id).toContain(own.identity)
  const next = await a.ask(account, continueWith(branch, step.body, ["its own result"]))
  expect(next.status).toBe(200)
  expect(next.diagnostic).toMatch(/^same-run;/)
  expect(choice(next).message.content).toBe("its own result")
  expect(a.results.map((r) => r.content[0].text)).toEqual(["its own result"])
  expect(a.runs).toHaveLength(2)
  expect(parent.state).toBe("awaiting-results")
})

// plugins#2062 (jjaychen1e): Claude Code puts its reminders (task_reminder
// every ~8-10 tool calls, command_permissions) in the user message that
// carries the tool results. magpie's /v1/messages translation (chat.go
// buildChat) sends them after the tool messages as one user message, the
// blocks' text joined with nothing between: these are its bytes, from a
// probe of magpie 10266eaa71's buildChat.
const TASK_REMINDER = "<system-reminder>\nThe task tools haven't been used recently. If you're working on tasks that would benefit from tracking progress, consider using TaskCreate to add new tasks and TaskUpdate to update task status (set to in_progress when starting, completed when done). Also consider cleaning up the task list if it has become stale. Only use these if relevant to the current work. This is just a gentle reminder - ignore if not applicable. Make sure that you NEVER mention this reminder to the user\n\n</system-reminder>"
const PERMISSIONS = "<system-reminder>\nThe user has allowed these commands without asking: Bash(git status:*)\n</system-reminder>"
const REMINDED = {
  "a task reminder": [TASK_REMINDER, [TASK_REMINDER]],
  "two reminders, joined": [TASK_REMINDER + PERMISSIONS, [TASK_REMINDER + PERMISSIONS]],
  "reminders as text parts": [[{ type: "text", text: TASK_REMINDER }, { type: "text", text: PERMISSIONS }], [TASK_REMINDER, PERMISSIONS]],
}
for (const [kind, [content, words]] of Object.entries(REMINDED)) test(`native retention: ${kind} beside the tool result goes to the model in it, on the same Run (plugins#2062)`, async () => {
  const a = await agent(), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  const marker = "synthetic-" + randomUUID()
  const next = withNewInput(chat, first.body, [marker], content)
  const before = JSON.stringify(next)
  const second = await a.ask(account, next)
  expect(second.status).toBe(200)
  expect(second.diagnostic).toMatch(/^same-run;/)
  expect(JSON.stringify(next)).toBe(before)
  expect(JSON.parse(choice(second).message.tool_calls[0].function.arguments)).toEqual({ value: marker })
  expect(a.results[0].content).toEqual([{ type: "text", text: marker }, ...words.map((text) => ({ type: "text", text }))])
  const final = await a.ask(account, continueWith(next, second.body, ["done"]))
  expect(final.status).toBe(200)
  expect(choice(final).message.content).toBe("done")
  expect(a.runs).toHaveLength(1)
  expect(a.results).toHaveLength(2)
  expect(a.errors).toEqual([])
})

test("native retention: a reminder beside parallel results goes in the last one, on the same Run (plugins#2062)", async () => {
  const a = await agent({ parallel: true }), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  const next = withNewInput(chat, first.body, ["left", "right"], TASK_REMINDER)
  const second = await a.ask(account, next)
  expect(second.status).toBe(200)
  expect(second.diagnostic).toMatch(/^same-run;/)
  expect(choice(second).message.content).toBe("left|right")
  const last = next.messages.at(-2).tool_call_id
  const ids = next.messages.filter((m) => m.role === "tool").map((m) => m.tool_call_id)
  expect(a.results).toHaveLength(2)
  const byText = Object.fromEntries(a.results.map((r) => [r.content[0].text, r.content.slice(1)]))
  expect(byText[ids.indexOf(last) === 1 ? "right" : "left"]).toEqual([{ type: "text", text: TASK_REMINDER }])
  expect(byText[ids.indexOf(last) === 1 ? "left" : "right"]).toEqual([])
  expect(a.runs).toHaveLength(1)
})

// Any word of the user's beside the reminders is new input: a Run of its
// own past the parent, as in #706, the words in its history.
const NOT_REMINDERS = {
  "words after a reminder": TASK_REMINDER + "\nand also check the logs",
  "words before a reminder": "check the logs" + TASK_REMINDER,
  "a reminder left open": "<system-reminder>\nunclosed check the logs",
  "a reminder inside another": "<system-reminder>a<system-reminder>b</system-reminder>c</system-reminder>",
  "a reminder and an image": [{ type: "text", text: TASK_REMINDER }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }],
  "an empty message": "",
}
for (const [kind, content] of Object.entries(NOT_REMINDERS)) test(`native retention: ${kind} beside the tool result is new input, a Run of its own (plugins#2062)`, async () => {
  const a = await agent({ finalAfterFirst: true }), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  const parent = [...nativeSessions.entries][0]
  const res = await a.ask(account, withNewInput(chat, first.body, ["already-provided"], content))
  expect(res.status).toBe(200)
  expect(choice(res).message.content).toContain("rebuilt:already-provided")
  expect(a.results).toEqual([])
  expect(a.runs).toHaveLength(2)
  expect(parent.state).toBe("awaiting-results")
})

// Reminders whose results' owner can't take them go as they did before
// (#706): a Run of the conversation with the reminder in its history, not
// a stateless one for an owner gone.
test("native retention: a reminder beside results whose owner is gone starts a Run with it in its history (plugins#2062)", async () => {
  const a = await agent({ finalAfterFirst: true }), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  await nativeSessions.clear()
  const res = await a.ask(account, withNewInput(chat, first.body, ["late result"], TASK_REMINDER))
  expect(res.status).toBe(200)
  expect(res.diagnostic).toMatch(/^same-run;/)
  expect(choice(res).message.content).toContain("rebuilt:late result")
  expect(JSON.stringify(a.histories.at(-1))).toContain("The task tools haven't been used recently.")
  expect(a.results).toEqual([])
  expect(a.runs).toHaveLength(2)
})

for (const bound of ["perAccount", "perProcess"]) test(`native retention: ${bound} capacity selects production stateless fallback`, async () => {
  NATIVE_LIMITS[bound] = 1
  const a = await agent(), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  expect(first.status).toBe(200)
  const owner = [...nativeSessions.entries][0]
  rebuilt(await a.ask(account, initial({ messages: [{ role: "user", content: "independent capacity request" }] }), { session: "second-session" }), "new-input")
  expect(a.runs).toHaveLength(2)
  expect(nativeSessions.entries.size).toBe(1)
  expect(owner.state).toBe("awaiting-results")
})

for (const change of ["model", "reasoning_effort", "tools", "metadata", "history", "assistant output", "missing parallel result", "unsupported result"]) test(`native retention: incompatible ${change} rebuilds history instead of enforcing native matching`, async () => {
  const a = await agent({ parallel: change === "missing parallel result" }), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  const next = continueWith(chat, first.body, ["compatible-history", "second-result"])
  if (change === "model") next.model = "different-model"
  if (change === "reasoning_effort") next.reasoning_effort = "high"
  if (change === "tools") next.tools = []
  if (change === "metadata") next.metadata = { synthetic: "new trace" }
  if (change === "history") next.messages[0].content = "changed instructions"
  if (change === "assistant output") next.messages.at(-2).content = "different display text"
  if (change === "missing parallel result") next.messages.pop()
  if (change === "unsupported result") next.messages.at(-1).content = [{ type: "file", file: { filename: "opaque.txt" } }, { type: "text", text: "compatible-history" }]
  rebuilt(await a.ask(account, next), "compatible-history")
  expect(a.results).toEqual([])
  expect(a.runs).toHaveLength(2)
})

test("native retention: terminal old handles do not wedge a new user turn", async () => {
  const a = await agent({ finalAfterFirst: true }), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  const next = continueWith(chat, first.body, ["finished-tool"])
  const final = await a.ask(account, next)
  expect(final.status).toBe(200)
  next.messages.push(choice(final).message, { role: "user", content: "new turn after terminal owner" })
  // every old call has its result, so the new turn gets a native owner of its own
  const fresh = await a.ask(account, next)
  expect(fresh.status).toBe(200)
  expect(choice(fresh).message.content).toContain("rebuilt:finished-tool")
  expect(fresh.diagnostic).toMatch(/^same-run;/)
  expect(a.runs).toHaveLength(2)
  expect(a.results).toHaveLength(1)
})

test("native retention: unknown exec is refused and the model continues", async () => {
  const a = await agent({ unsupportedExec: true })
  const result = await a.ask(auth(), initial())
  expect(result.status).toBe(200)
  expect(choice(result).message.content).toBe("continued after unavailable")
  expect(a.unavailable).toHaveLength(1)
  expect(a.results).toEqual([])
})

test("native retention: baseline unknown fields and stop remain compatible", async () => {
  const a = await agent({ finalOnly: true })
  const result = await a.ask(auth(), initial({ stop: "END", caller_metadata: { synthetic: true } }))
  expect(result.status).toBe(200)
  expect(a.runs).toHaveLength(1)
})

for (const effort of ["none", "off"]) test(`native retention: ${effort} without a served off variant uses legacy thinking=false`, async () => {
  const variant = { legacySlug: "synthetic-thinking-high", parameterValues: [{ id: "context", value: "200k" }, { id: "thinking", value: "true" }, { id: "effort", value: "high" }], isDefaultNonMaxConfig: true }
  const picker = [{ name: "synthetic-thinking", supportsNonMaxMode: true, parameterDefinitions: [
    { id: "context", parameterType: { enumParameter: { values: [{ value: "200k" }] } } },
    { id: "thinking", parameterType: { booleanParameter: { values: [{ value: "true" }, { value: "false" }] } } },
    { id: "effort", parameterType: { enumParameter: { values: [{ value: "low" }, { value: "high" }] } } },
  ], variants: [variant] }]
  const a = await agent({ picker, finalOnly: true })
  const result = await a.ask(auth(), initial({ model: "synthetic-thinking@200k", reasoning_effort: effort }))
  expect(result.status).toBe(200)
  const params = readWire(nest(a.runs[0], 9)).filter((f) => f.no === 3).map((f) => [string(f.data, 1), string(f.data, 2)])
  expect(Object.fromEntries(params).thinking).toBe("false")
})

async function twoRounds(a, account, chat = initial(), options) {
  const first = await a.ask(account, chat, options)
  expect(first.status).toBe(200)
  expect(choice(first).finish_reason).toBe("tool_calls")
  const firstRuns = a.runs.length
  const marker = "synthetic-" + randomUUID() + "\n精确结果"
  const secondChat = continueWith(chat, first.body, [marker])
  const second = await a.ask(account, secondChat, options)
  expect(second.status).toBe(200)
  expect(choice(second).finish_reason).toBe("tool_calls")
  expect(JSON.parse(choice(second).message.tool_calls[0].function.arguments)).toEqual({ value: marker })
  const secondRuns = a.runs.length
  const finalChat = continueWith(secondChat, second.body, [marker])
  const final = await a.ask(account, finalChat, options)
  expect(final.status).toBe(200)
  expect(choice(final).finish_reason).toBe("stop")
  expect(choice(final).message.content).toBe(marker)
  expect(choice(final).message.tool_calls).toBeUndefined()
  expect(a.runs).toHaveLength(1)
  expect([firstRuns, secondRuns - firstRuns, a.runs.length - secondRuns]).toEqual([1, 0, 0])
  expect(a.results.map((r) => r.id)).toEqual([a.firstID, 8])
  expect(a.closes).toEqual([a.firstID, 8])
  expect(a.results.every((r) => r.content[0].text === marker)).toBe(true)
  expect(a.errors).toEqual([])
  return { first, second, final, finalChat, secondChat, marker }
}

// plugins#1402 (jjaychen1e's capture on a real Cursor account): a next user
// turn sent as a UserMessageAction on the last turn's checkpoint loses the
// caller's system prompt, since Cursor's server writes its own CLI prompt
// over the checkpoint's root prompt, and that turn's prompt cache is 0%.
// The same turn from imported history keeps the system prompt and ~90% of
// the prompt cached. With Checkpoint resume off, every new user turn goes
// from its own history.
// input.magpie.option as magpie answers it (host.js optionValue): the
// user's own value of a switch, else the default the plugin declares.
// RESUME is Checkpoint resume turned on, OFF turned off
// ("checkpoint_resume": false), UNSET a magpie where the user never set it.
const declared = async (key) => (await CursorAuthPlugin()).auth.options.find((o) => o.key === key)?.default === true
const magpieWith = (own) => ({ input: { magpie: { option: (id, key) => id === "cursor" && (typeof own[key] === "boolean" ? own[key] : key === "checkpoint_resume" && own.declared === true) } } })
const RESUME = magpieWith({ checkpoint_resume: true })
const OFF = magpieWith({ checkpoint_resume: false })
const nextOf = (chat, reply, words = "second synthetic question") => ({ ...chat, messages: [...chat.messages, reply.choices[0].message, { role: "user", content: words }] })
for (const stream of [false, true]) test(`new user turn: the caller's system prompt reaches Cursor on every turn${stream ? ", streamed" : ""} (plugins#1402)`, async () => {
  const a = await agent({ echo: true }), account = auth()
  const canary = "[CC-SYS-OK] canary " + randomUUID()
  const chat = initial({ messages: [{ role: "system", content: "synthetic rules " + canary }, { role: "user", content: "perform two synthetic calls" }] })
  const { final, finalChat } = await twoRounds(a, account, chat, OFF)
  expect(a.prompts[0]).toContain(canary)
  let history = finalChat, reply = final.body
  const turns = [[2, "second synthetic question"], [3, "third synthetic question"]]
  for (const [turn, words] of stream ? turns.slice(0, 1) : turns) {
    const next = nextOf(history, reply, words)
    const res = await a.ask(account, stream ? { ...next, stream: true } : next, OFF)
    expect(res.status).toBe(200)
    const diagnostic = stream ? res.headers.get("X-Magpie-Cursor-Continuity") : res.diagnostic
    expect(diagnostic).toMatch(/^same-run; bootstrap=imported-history; new-turn=stateless;/)
    const said = stream ? await sseOf(res) : choice(res).message.content
    expect(said).toContain("rebuilt:")
    expect(a.runs).toHaveLength(turn)
    // the Run's action is a ResumeAction on the imported history, never a
    // UserMessageAction on a checkpoint
    expect(readWire(nest(a.runs.at(-1), 2)).map((f) => f.no)).toEqual([2])
    expect(a.resumes).toEqual([])
    // the model reads the caller's system prompt, and the whole conversation
    expect(a.prompts).toHaveLength(turn)
    expect(a.prompts.at(-1)).toContain(canary)
    expect(a.prompts.at(-1)).not.toContain(CURSOR_CLI_PROMPT)
    const imported = JSON.stringify(a.histories.at(-1))
    expect(imported).toContain("perform two synthetic calls")
    expect(imported).toContain(words)
    history = next
    if (!stream) reply = res.body
  }
  expect(a.errors).toEqual([])
})

// plugins#1402, jjaychen1e's proposal: with the Checkpoint resume option on,
// a conversation's next user turn goes on from the checkpoint Cursor sent at
// the end of the turn before: its bytes, then the new user message as the
// next root blob (1) and the next turn (8), with a ResumeAction. Cursor keeps
// the caller's system prompt as root_prompt_messages_json[0] and its own
// assistant and tool blobs after it, so its prompt cache holds the earlier
// turns' tool results. The fake (options.real) keeps checkpoints as those
// captures show them, and does what the probes found Cursor does with a
// state that has only one of the two appended.
const turnsOf = (state) => readWire(state).filter((f) => f.no === 8).length
const canaryChat = (canary) => initial({ messages: [{ role: "system", content: "synthetic rules " + canary }, { role: "user", content: "perform two synthetic calls" }] })
const RESUMED = /^same-run; bootstrap=checkpoint; new-turn=checkpoint; missing-owner=stateless; checkpoint-resume=on$/
const resumedOn = (res, words) => {
  expect(res.status).toBe(200)
  expect(choice(res).message.content).toBe("resumed:" + words)
  expect(res.diagnostic).toMatch(RESUMED)
}
const historyOn = (res, why) => {
  expect(res.status).toBe(200)
  expect(choice(res).message.content).toMatch(/^rebuilt:/)
  expect(res.diagnostic).toMatch(/^same-run; bootstrap=imported-history; new-turn=checkpoint; missing-owner=stateless; checkpoint-resume=on; checkpoint=/)
  if (why) expect(res.diagnostic).toEndWith("checkpoint=" + why)
}
// what a resumed Run was sent: the kept checkpoint's bytes as they came,
// then exactly a root blob and a turn, and a ResumeAction
const wentOn = (a, kept, turn) => {
  const sent = a.sentStates.at(-1)
  expect(Buffer.compare(sent.subarray(0, kept.length), kept)).toBe(0)
  expect(readWire(sent.subarray(kept.length)).map((f) => f.no)).toEqual([1, 8])
  expect(turnsOf(sent)).toBe(turn)
  expect(readWire(nest(a.runs.at(-1), 2)).map((f) => f.no)).toEqual([2])
  expect(a.resumes).toEqual([])
}

for (const stream of [false, true]) test(`checkpoint resume: T1 → T2 → T3 go on from Cursor's checkpoint, the caller's system prompt byte for byte${stream ? ", streamed" : ""} (plugins#1402)`, async () => {
  const a = await agent({ real: true }), account = auth()
  const canary = "[CC-SYS-OK] canary " + randomUUID()
  const { final, finalChat } = await twoRounds(a, account, canaryChat(canary), RESUME)
  const root = JSON.parse(a.roots[0].toString())
  expect(root.role).toBe("system")
  expect(root.content).toStartWith("synthetic rules " + canary)
  expect(turnsOf(a.states.at(-1))).toBe(1)
  expect(nativeSessions.saved.size).toBe(1)
  let history = finalChat, reply = final.body
  for (const [turn, words] of [[2, "second synthetic question"], [3, "third synthetic question"]]) {
    const kept = a.states.at(-1)
    const next = nextOf(history, reply, words)
    if (stream) {
      const res = await a.ask(account, { ...next, stream: true }, RESUME)
      expect(res.status).toBe(200)
      expect(res.headers.get("X-Magpie-Cursor-Continuity")).toMatch(RESUMED)
      expect(await sseOf(res)).toContain("resumed:" + words)
      reply = { choices: [{ message: { role: "assistant", content: "resumed:" + words } }] }
    } else {
      const res = await a.ask(account, next, RESUME)
      resumedOn(res, words)
      expect(res.body.usage.prompt_tokens_details.cached_tokens).toBe(400)
      reply = res.body
    }
    expect(a.runs).toHaveLength(turn)
    wentOn(a, kept, turn)
    // one conversation_id from T1 on
    expect(a.convs.at(-1)).toBe(a.convs[0])
    // the new root blob is the user's words, and the turn's UserMessage
    // the same words, in agent mode
    expect(a.histories.at(-1).at(-1)).toEqual({ role: "user", content: [{ type: "text", text: words }] })
    expect(a.users.at(-1)).toMatchObject({ text: words, mode: 1 })
    expect(a.users.at(-1).id).toMatch(/^[0-9a-f-]{36}$/)
    // root_prompt_messages_json[0] is the same bytes on every turn: the
    // caller's system prompt, never Cursor's CLI prompt
    expect(Buffer.compare(a.roots.at(-1), a.roots[0])).toBe(0)
    expect(a.prompts.at(-1)).toContain(canary)
    expect(a.prompts.at(-1)).not.toContain(CURSOR_CLI_PROMPT)
    // Cursor's own blobs of the earlier turns were served back from the
    // kept ones: its tool call ids and signed thinking
    const imported = JSON.stringify(a.histories.at(-1))
    expect(imported).toContain("toolu_r1-0")
    expect(imported).toContain("sig-r1-0")
    expect(a.interrupted).toBe(0)
    // Cursor's checkpoint after it: one more turn
    expect(turnsOf(a.states.at(-1))).toBe(turn)
    history = next
  }
  expect(a.errors).toEqual([])
})

test("checkpoint resume: a turn of tool calls goes on from the checkpoint, and the next turn from its own (plugins#1402)", async () => {
  const a = await agent({ real: true, toolRuns: [1, 2] }), account = auth()
  const { final, finalChat } = await twoRounds(a, account, initial(), RESUME)
  const kept = a.states.at(-1)
  const t2 = nextOf(finalChat, final.body, "call the tool again")
  const first = await a.ask(account, t2, RESUME)
  expect(first.status).toBe(200)
  expect(first.diagnostic).toMatch(/^same-run; bootstrap=checkpoint;/)
  expect(choice(first).finish_reason).toBe("tool_calls")
  wentOn(a, kept, 2)
  const marker = "synthetic-t2-" + randomUUID()
  const c2 = continueWith(t2, first.body, [marker])
  const second = await a.ask(account, c2, RESUME)
  expect(choice(second).finish_reason).toBe("tool_calls")
  const c3 = continueWith(c2, second.body, [marker])
  const done = await a.ask(account, c3, RESUME)
  expect(choice(done).finish_reason).toBe("stop")
  expect(choice(done).message.content).toBe(marker)
  expect(a.runs).toHaveLength(2)
  expect(turnsOf(a.states.at(-1))).toBe(2)
  const t3kept = a.states.at(-1)
  resumedOn(await a.ask(account, nextOf(c3, done.body, "third synthetic question"), RESUME), "third synthetic question")
  wentOn(a, t3kept, 3)
  expect(JSON.stringify(a.histories.at(-1))).toContain("toolu_r2-1")
  expect(Buffer.compare(a.roots.at(-1), a.roots[0])).toBe(0)
  expect(a.errors).toEqual([])
})

// Each of these is not the conversation the checkpoint holds: the turn goes
// from the request's own history, as in 0.2.55, and says why.
const MISMATCHES = {
  // another first user message is another conversation (conversationID)
  "the first user message edited": ["none", (c, r) => { const n = nextOf(c, r); n.messages[1] = { role: "user", content: "edited synthetic request" }; return n }],
  "an earlier answer edited": ["history", (c, r) => { const n = nextOf(c, r); n.messages[2] = { ...n.messages[2], content: "words the model never said" }; return n }],
  "the system prompt changed": ["history", (c, r) => { const n = nextOf(c, r); n.messages[0] = { role: "system", content: "other synthetic instructions" }; return n }],
  "a tool result changed": ["history", (c, r) => { const n = nextOf(c, r); const i = n.messages.findIndex((m) => m.role === "tool"); n.messages[i] = { ...n.messages[i], content: "another result" }; return n }],
  "the answer edited": ["history", (c, r) => { const n = nextOf(c, r); n.messages.at(-2).content = "an answer the model never gave"; return n }],
  "the answer left out": ["history", (c) => ({ ...c, messages: [...c.messages, { role: "user", content: "second synthetic question" }] })],
  "a compacted history": ["history", (c, r) => ({ ...c, messages: [c.messages[0], c.messages[1], { role: "assistant", content: "summary of the synthetic calls" }, r.choices[0].message, { role: "user", content: "second synthetic question" }] })],
  "an answer with a tool call of its own": ["history", (c, r) => { const n = nextOf(c, r); n.messages.at(-2).tool_calls = [{ id: "call_x", type: "function", function: { name: "audit_echo", arguments: "{}" } }]; return n }],
  "a second answer": ["history", (c, r) => { const n = nextOf(c, r); n.messages.splice(-1, 0, { role: "assistant", content: "more" }); return n }],
  "an image in the new turn": ["history", (c, r) => { const n = nextOf(c, r); n.messages.at(-1).content = [{ type: "text", text: "look" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }]; return n }],
  "two new user messages": ["history", (c, r) => { const n = nextOf(c, r); n.messages.push({ role: "user", content: "and one more" }); return n }],
  "a system message in the new turn": ["history", (c, r) => { const n = nextOf(c, r); n.messages.splice(-1, 0, { role: "system", content: "late synthetic instructions" }); return n }],
  "no new words": ["history", (c, r) => { const n = nextOf(c, r); n.messages.at(-1).content = " "; return n }],
  "other tools": ["changed", (c, r) => ({ ...nextOf(c, r), tools: [...tools, { type: "function", function: { name: "audit_other", description: "synthetic", parameters: { type: "object" } } }] })],
  "another reasoning effort": ["changed", (c, r) => ({ ...nextOf(c, r), reasoning_effort: "high" })],
}
for (const [kind, [why, change]] of Object.entries(MISMATCHES)) {
  test("checkpoint resume: " + kind + " goes from its own history (plugins#1402)", async () => {
    const a = await agent({ real: true }), account = auth()
    const { final, finalChat } = await twoRounds(a, account, initial(), RESUME)
    const res = await a.ask(account, change(finalChat, final.body), RESUME)
    historyOn(res, why)
    expect(turnsOf(a.sentStates.at(-1))).toBe(1)
    expect(a.resumes).toHaveLength(0)
    expect(a.interrupted).toBe(0)
  })
}

test("checkpoint resume: after a turn from history, the next one goes on from that turn's checkpoint", async () => {
  const a = await agent({ real: true }), account = auth()
  const { final, finalChat } = await twoRounds(a, account, initial(), RESUME)
  const edited = MISMATCHES["the answer edited"][1](finalChat, final.body)
  const res = await a.ask(account, edited, RESUME)
  historyOn(res, "history")
  const kept = a.states.at(-1)
  resumedOn(await a.ask(account, nextOf(edited, res.body, "third synthetic question"), RESUME), "third synthetic question")
  wentOn(a, kept, 2)
})

// plugins#1735: a fork (Claude Code's /fork, a new session) of a turn whose
// history holds the native Run's own tool calls goes on from the turn's
// checkpoint: those ids are 96 random bits, so only a caller given that
// history can send it. A text-only opening is not: anyone on the account
// could send "the same" one. Nothing crosses accounts.
test("checkpoint resume: a checkpoint never crosses accounts, and another conversation goes on from it only past the Run's own tool calls (plugins#1735)", async () => {
  const options = { real: true }
  const a = await agent(options), account = auth()
  const { final, finalChat } = await twoRounds(a, account, initial(), RESUME)
  const kept = a.states.at(-1)
  const second = nextOf(finalChat, final.body)
  historyOn(await a.ask(auth(), second, RESUME), "none") // another account, same conversation
  resumedOn(await a.ask(account, second, { ...RESUME, session: "another-session" }), "second synthetic question")
  wentOn(a, kept, 2)
  // a fork whose session is its body's prompt_cache_key, as OpenCode sends it
  resumedOn(await a.ask(account, { ...second, prompt_cache_key: "forked-session" }, RESUME), "second synthetic question")
  wentOn(a, kept, 2)
  resumedOn(await a.ask(account, second, RESUME), "second synthetic question")
  wentOn(a, kept, 2)
  // a turn of text only, in a new process
  await nativeSessions.clear()
  options.toolRuns = []
  const one = await a.ask(account, initial(), RESUME)
  expect(choice(one).message.content).toBe("rebuilt:perform two synthetic calls")
  const textKept = a.states.at(-1)
  const next = nextOf(initial(), one.body)
  historyOn(await a.ask(account, next, { ...RESUME, session: "another-session" }), "none")
  historyOn(await a.ask(account, { ...next, prompt_cache_key: "forked-session" }, RESUME), "none")
  resumedOn(await a.ask(account, next, RESUME), "second synthetic question")
  wentOn(a, textKept, 2)
})

test("checkpoint resume: a checkpoint is never used with another model or its parameters", async () => {
  const a = await agent({ real: true }), account = auth()
  const { final, finalChat } = await twoRounds(a, account, initial(), RESUME)
  for (const e of nativeSessions.saved.values()) e.resolution = JSON.stringify({ id: "other-model", maxMode: true, params: [] })
  historyOn(await a.ask(account, nextOf(finalChat, final.body), RESUME), "model")
})

// plugins#1735 (jjaychen1e's probes on a real Cursor Enterprise account):
// Cursor takes an older checkpoint of a conversation again, under its
// conversation_id or a new one, at once too, and nothing of the turns
// after it leaks in. So a kept turn is lent, read only, not used up: a
// second fork of it, and a rewind to it (an edit of the turn after it,
// Claude Code's /rewind) once later turns were kept, go on from it too.
test("checkpoint resume: a checkpoint is lent, not used up: two forks of a turn, and a rewind to it after later turns, go on from it (plugins#1735)", async () => {
  const a = await agent({ real: true }), account = auth()
  const { final, finalChat } = await twoRounds(a, account, initial(), RESUME)
  const t1 = a.states.at(-1)
  const forkA = nextOf(finalChat, final.body, "fork A")
  const ra = await a.ask(account, forkA, RESUME)
  resumedOn(ra, "fork A")
  wentOn(a, t1, 2)
  const t2 = a.states.at(-1)
  resumedOn(await a.ask(account, nextOf(finalChat, final.body, "fork B"), RESUME), "fork B")
  wentOn(a, t1, 2)
  expect(a.users.at(-1).text).toBe("fork B")
  // T3 on fork A goes on from T2's checkpoint
  const t3 = nextOf(forkA, ra.body, "third synthetic question")
  const r3 = await a.ask(account, t3, RESUME)
  resumedOn(r3, "third synthetic question")
  wentOn(a, t2, 3)
  // rewind: T2 edited, T3 dropped, goes on from T1's
  const rewound = nextOf(finalChat, final.body, "edited second question")
  const rr = await a.ask(account, rewound, RESUME)
  resumedOn(rr, "edited second question")
  wentOn(a, t1, 2)
  expect(JSON.stringify(a.histories.at(-1))).not.toContain("fork A")
  // and the rewound conversation goes on from its own new turn
  const after = a.states.at(-1)
  resumedOn(await a.ask(account, nextOf(rewound, rr.body, "after the rewind"), RESUME), "after the rewind")
  wentOn(a, after, 3)
  // rewind to T2 of fork A, after T3
  resumedOn(await a.ask(account, nextOf(forkA, ra.body, "another third"), RESUME), "another third")
  wentOn(a, t2, 3)
  expect(a.errors).toEqual([])
})

// plugins#2062 (jjaychen1e): words beside a tool result start a Run past
// the parent awaiting results (#706), which keeps the conversation's
// reservation until resultWait (5 minutes). Once that later Run has
// finished and kept its turn, the next user turn goes on from it, rather
// than from its whole history while the parent still waits.
test("checkpoint resume: the next turn after a Run past a waiting parent goes on from that Run's checkpoint (plugins#2062)", async () => {
  const a = await agent({ real: true }), account = auth(), chat = initial()
  const first = await a.ask(account, chat, RESUME)
  expect(choice(first).finish_reason).toBe("tool_calls")
  const parent = [...nativeSessions.entries][0]
  const key = parent.account + ":" + parent.selector
  const branch = withNewInput(chat, first.body, ["already-provided"], "the user hasn't heard from you")
  const res = await a.ask(account, branch, RESUME)
  expect(res.status).toBe(200)
  expect(choice(res).finish_reason).toBe("stop")
  const later = [...nativeSessions.entries].at(-1)
  expect(later).not.toBe(parent)
  expect(later.state).toBe("complete")
  expect(nativeSessions.selectors.get(key)).toBe(parent)
  const kept = a.states.at(-1)
  resumedOn(await a.ask(account, nextOf(branch, res.body, "third synthetic question"), RESUME), "third synthetic question")
  wentOn(a, kept, 2)
  expect(nativeSessions.selectors.has(key)).toBe(false)
  expect(parent.state).toBe("awaiting-results")
  expect(a.runs).toHaveLength(3)
  // the parent is let go of its reservation only: its own results still
  // find it, and it answers them on its Run
  const own = await a.ask(account, continueWith(chat, first.body, ["parent result"]), RESUME)
  expect(own.status).toBe(200)
  expect(own.diagnostic).toMatch(/^same-run;/)
  expect(a.results.map((r) => r.content[0].text)).toEqual(["parent result"])
  expect(a.runs).toHaveLength(3)
  expect(a.errors).toEqual([])
})

// The reporter's turn end to end: a reminder mid-turn stays on the turn's
// one Run, and the next user turn goes on from its checkpoint.
test("checkpoint resume: a turn with a reminder beside a tool result is one Run, and the next turn goes on from its checkpoint (plugins#2062)", async () => {
  const a = await agent({ real: true }), account = auth(), chat = initial()
  const first = await a.ask(account, chat, RESUME)
  expect(choice(first).finish_reason).toBe("tool_calls")
  const marker = "synthetic-" + randomUUID()
  const secondChat = withNewInput(chat, first.body, [marker], TASK_REMINDER)
  const second = await a.ask(account, secondChat, RESUME)
  expect(second.diagnostic).toMatch(/^same-run;/)
  expect(choice(second).finish_reason).toBe("tool_calls")
  const finalChat = continueWith(secondChat, second.body, [marker])
  const final = await a.ask(account, finalChat, RESUME)
  expect(choice(final).finish_reason).toBe("stop")
  expect(a.runs).toHaveLength(1)
  expect(a.results[0].content).toEqual([{ type: "text", text: marker }, { type: "text", text: TASK_REMINDER }])
  const kept = a.states.at(-1)
  resumedOn(await a.ask(account, nextOf(finalChat, final.body, "third synthetic question"), RESUME), "third synthetic question")
  wentOn(a, kept, 2)
  expect(a.runs).toHaveLength(2)
  expect(a.errors).toEqual([])
})

// A later Run still at work, here waiting on its own calls' results, keeps
// the parent's reservation: new input past both is a Run of its own again.
test("checkpoint resume: a Run past a waiting parent still waiting itself keeps the parent's reservation (plugins#2062)", async () => {
  const a = await agent({ real: true, toolRuns: [1, 2] }), account = auth(), chat = initial()
  const first = await a.ask(account, chat, RESUME)
  const parent = [...nativeSessions.entries][0]
  const key = parent.account + ":" + parent.selector
  const branch = withNewInput(chat, first.body, ["already-provided"], "the user hasn't heard from you")
  const step = await a.ask(account, branch, RESUME)
  expect(choice(step).finish_reason).toBe("tool_calls")
  const later = [...nativeSessions.entries].at(-1)
  expect(later.state).toBe("awaiting-results")
  const again = withNewInput(branch, step.body, ["its own result"], "and the user has more to say")
  const res = await a.ask(account, again, RESUME)
  expect(res.status).toBe(200)
  expect(res.diagnostic).toMatch(/^same-run; bootstrap=imported-history;/)
  expect(nativeSessions.selectors.get(key)).toBe(parent)
  expect(later.state).toBe("awaiting-results")
  expect(a.runs).toHaveLength(3)
})

test("checkpoint resume: forks of one turn in other sessions at once each go on from it (plugins#1735)", async () => {
  const a = await agent({ real: true }), account = auth()
  const { final, finalChat } = await twoRounds(a, account, initial(), RESUME)
  const kept = a.states.at(-1)
  const [one, two] = await Promise.all(["branch one", "branch two"].map((w, i) =>
    a.ask(account, nextOf(finalChat, final.body, w), { ...RESUME, session: "fork-" + i })))
  resumedOn(one, "branch one")
  resumedOn(two, "branch two")
  for (const sent of a.sentStates.slice(-2)) {
    expect(Buffer.compare(sent.subarray(0, kept.length), kept)).toBe(0)
    expect(turnsOf(sent)).toBe(2)
  }
  expect(new Set(a.convs.slice(-2)).size).toBe(2)
  expect(a.errors).toEqual([])
})

test("checkpoint resume: an account's own refusal of a Run leaves its checkpoint kept (plugins#1735)", async () => {
  const options = { real: true, refuseResume: "resource_exhausted" }
  const a = await agent(options), account = auth()
  const { final, finalChat } = await twoRounds(a, account, initial(), RESUME)
  const kept = a.states.at(-1)
  expect((await a.ask(account, nextOf(finalChat, final.body, "fork A"), RESUME)).status).toBe(429)
  delete options.refuseResume
  resumedOn(await a.ask(account, nextOf(finalChat, final.body, "fork B"), RESUME), "fork B")
  wentOn(a, kept, 2)
})

test("checkpoint resume: a conversation keeps at most savedPerConversation turns, the least recently used let go (plugins#1735)", async () => {
  expect(NATIVE_LIMITS.savedPerConversation).toBe(8)
  NATIVE_LIMITS.savedPerConversation = 1
  const a = await agent({ real: true }), account = auth()
  const { final, finalChat } = await twoRounds(a, account, initial(), RESUME)
  const second = nextOf(finalChat, final.body)
  const r2 = await a.ask(account, second, RESUME)
  resumedOn(r2, "second synthetic question")
  expect(nativeSessions.saved.size).toBe(1)
  historyOn(await a.ask(account, nextOf(finalChat, final.body, "rewound"), RESUME), "history")
})

// The kept turns of a conversation share most of their blobs (the system
// prompt, the earlier turns' tool results): each is kept once per account,
// by its content's hash, and counted once against savedBytes.
test("checkpoint resume: a blob kept turns share is kept and counted once (plugins#1735)", async () => {
  const run = async () => {
    const a = await agent({ real: true }), account = auth()
    const { final, finalChat } = await twoRounds(a, account, initial(), RESUME)
    resumedOn(await a.ask(account, nextOf(finalChat, final.body), RESUME), "second synthetic question")
  }
  await run()
  const entries = [...nativeSessions.saved.values()]
  expect(entries).toHaveLength(2)
  const pooled = new Set(entries.flatMap((e) => [...e.blobs.values()]))
  expect(nativeSessions.blobPool.size).toBe(pooled.size)
  expect(nativeSessions.pooledBytes).toBe([...pooled].reduce((n, k) => n + nativeSessions.blobPool.get(k).buf.length, 0))
  const states = entries.reduce((n, e) => n + e.state.length, 0)
  const once = nativeSessions.pooledBytes + states
  const held = (e) => [...new Set(e.blobs.values())].reduce((m, k) => m + nativeSessions.blobPool.get(k).buf.length, 0)
  const each = entries.reduce((n, e) => n + e.state.length + held(e), 0)
  expect(each).toBeGreaterThan(once)
  // room for the two counted once, not for each counted whole
  await nativeSessions.clear()
  expect([nativeSessions.blobPool.size, nativeSessions.pooledBytes]).toEqual([0, 0])
  NATIVE_LIMITS.savedBytes = once
  await run()
  expect(nativeSessions.saved.size).toBe(2)
  // a turn let go lets go of the blobs only it held
  nativeSessions.drop([...nativeSessions.saved.keys()][0])
  const left = [...nativeSessions.saved.values()][0]
  expect(nativeSessions.blobPool.size).toBe(new Set(left.blobs.values()).size)
  expect(nativeSessions.pooledBytes).toBe(held(left))
  nativeSessions.drop(left.key)
  expect([nativeSessions.blobPool.size, nativeSessions.pooledBytes]).toEqual([0, 0])
})

test("checkpoint resume: a checkpoint without the turns before it is not kept", async () => {
  const a = await agent({ real: true, lastTurnOnly: true }), account = auth()
  const { final, finalChat } = await twoRounds(a, account, initial(), RESUME)
  const second = nextOf(finalChat, final.body)
  const res = await a.ask(account, second, RESUME)
  resumedOn(res, "second synthetic question")
  historyOn(await a.ask(account, nextOf(second, res.body, "third synthetic question"), RESUME), "unkept-turns")
})

test("checkpoint resume: a kept turn past its 30 minutes goes from its history", async () => {
  expect(NATIVE_LIMITS.savedTTL).toBe(30 * 60_000)
  const a = await agent({ real: true }), account = auth()
  const { final, finalChat } = await twoRounds(a, account, initial(), RESUME)
  NATIVE_LIMITS.savedTTL = 0
  await new Promise((r) => setTimeout(r, 5))
  historyOn(await a.ask(account, nextOf(finalChat, final.body), RESUME), "expired")
})

for (const [limit, value] of [["savedPerAccount", 1], ["savedPerProcess", 1], ["savedBytes", 1]]) test(`checkpoint resume: kept turns are bounded (${limit})`, async () => {
  expect([NATIVE_LIMITS.savedPerConversation, NATIVE_LIMITS.savedPerAccount, NATIVE_LIMITS.savedPerProcess, NATIVE_LIMITS.savedBytes]).toEqual([8, 32, 64, 128 << 20])
  NATIVE_LIMITS[limit] = value
  const a = await agent({ real: true }), account = auth()
  const one = await twoRounds(a, account, initial(), RESUME)
  const other = initial({ messages: [{ role: "system", content: "synthetic instructions" }, { role: "user", content: "perform two synthetic calls, again" }] })
  a.runs.length = 0; a.results.length = 0; a.closes.length = 0
  await twoRounds(a, account, other, RESUME)
  expect(nativeSessions.saved.size).toBe(limit === "savedBytes" ? 0 : 1)
  historyOn(await a.ask(account, nextOf(one.finalChat, one.final.body), RESUME), "none")
})

for (const code of ["invalid_argument", "failed_precondition", "not_found", "internal"]) {
  test("checkpoint resume: Cursor refusing the checkpoint (" + code + ") goes from history in the same request", async () => {
    const a = await agent({ real: true, refuseResume: code }), account = auth()
    const { final, finalChat } = await twoRounds(a, account, initial(), RESUME)
    const res = await a.ask(account, nextOf(finalChat, final.body), RESUME)
    expect(res.status).toBe(200)
    expect(choice(res).message.content).toBe("rebuilt:second synthetic question")
    expect(res.diagnostic).toMatch(/bootstrap=imported-history; .*checkpoint-resume=on; checkpoint=refused$/)
    expect(a.runs).toHaveLength(3)
    expect(turnsOf(a.sentStates[1])).toBe(2) // the checkpoint's Run
    expect(turnsOf(a.sentStates[2])).toBe(1) // then the history's
    expect(a.histories[2].at(-1)).toEqual({ role: "user", content: [{ type: "text", text: "second synthetic question" }] })
    // the refused checkpoint is let go: another fork of its turn goes from
    // history at once, with no Run tried on it first
    historyOn(await a.ask(account, nextOf(finalChat, final.body, "fork B"), RESUME), "history")
    expect(a.runs).toHaveLength(4)
    expect(turnsOf(a.sentStates[3])).toBe(1)
  })
}

test("checkpoint resume: a streamed turn whose checkpoint is refused shows no error", async () => {
  const a = await agent({ real: true, refuseResume: "invalid_argument" }), account = auth()
  const { final, finalChat } = await twoRounds(a, account, initial(), RESUME)
  const res = await a.ask(account, { ...nextOf(finalChat, final.body), stream: true }, RESUME)
  expect(res.status).toBe(200)
  const sse = await sseOf(res)
  expect(sse).toContain("rebuilt:second synthetic question")
  expect(sse).not.toMatch(/error/i)
  expect(a.runs).toHaveLength(3)
})

test("checkpoint resume: an account's own refusal is not taken for the checkpoint's", async () => {
  const a = await agent({ real: true, refuseResume: "resource_exhausted" }), account = auth()
  const { final, finalChat } = await twoRounds(a, account, initial(), RESUME)
  const res = await a.ask(account, nextOf(finalChat, final.body), RESUME)
  expect(res.status).toBe(429)
  expect(a.runs).toHaveLength(2)
})

test("checkpoint resume: a checkpoint without the turn as sent is not kept, and says so", async () => {
  const a = await agent({ real: true, otherUser: true }), account = auth()
  const { final, finalChat } = await twoRounds(a, account, initial(), RESUME)
  expect(nativeSessions.saved.size).toBe(0)
  historyOn(await a.ask(account, nextOf(finalChat, final.body), RESUME), "unkept-user")
})

// 0.2.57 (jjaychen1e on a real Cursor Enterprise account, plugins#1402):
// on by default, in magpie when the user never set it and outside magpie
for (const [where, input] of [["magpie, never set", "unset"], ["outside magpie", undefined]]) test(`checkpoint resume is on by default (${where})`, async () => {
  expect(await declared("checkpoint_resume")).toBe(true)
  const opts = input === "unset" ? magpieWith({ declared: await declared("checkpoint_resume") }) : {}
  const a = await agent({ real: true }), account = auth()
  const { final, finalChat } = await twoRounds(a, account, initial(), opts)
  expect(final.diagnostic).toMatch(/checkpoint-resume=on; checkpoint=none$/)
  expect(nativeSessions.saved.size).toBe(1)
  const kept = a.states.at(-1)
  resumedOn(await a.ask(account, nextOf(finalChat, final.body), opts), "second synthetic question")
  wentOn(a, kept, 2)
})

test("checkpoint resume: the option off is 0.2.55: nothing kept, every new turn from history", async () => {
  const a = await agent({ real: true }), account = auth()
  const { final, finalChat } = await twoRounds(a, account, initial(), OFF)
  expect(final.diagnostic).toBe("same-run; bootstrap=imported-history; new-turn=stateless; missing-owner=stateless; checkpoint-resume=off")
  expect(nativeSessions.saved.size).toBe(0)
  const res = await a.ask(account, nextOf(finalChat, final.body), OFF)
  expect(res.diagnostic).toBe("same-run; bootstrap=imported-history; new-turn=stateless; missing-owner=stateless; checkpoint-resume=off")
  expect(choice(res).message.content).toBe("rebuilt:second synthetic question")
  expect(turnsOf(a.sentStates.at(-1))).toBe(1)
  expect(readWire(nest(a.runs.at(-1), 2)).map((f) => f.no)).toEqual([2])
})

test("checkpoint resume: turning the option off drops what was kept", async () => {
  const a = await agent({ real: true }), account = auth()
  const { final, finalChat } = await twoRounds(a, account, initial(), RESUME)
  expect(nativeSessions.saved.size).toBe(1)
  const second = nextOf(finalChat, final.body)
  const res = await a.ask(account, second, OFF)
  expect(res.diagnostic).toMatch(/new-turn=stateless; missing-owner=stateless; checkpoint-resume=off$/)
  expect(nativeSessions.saved.size).toBe(0)
  historyOn(await a.ask(account, nextOf(second, res.body, "third synthetic question"), RESUME), "none")
})

test("native retention: a tool batch's results wait as long as the Run can go on", () => {
  // plugins#1402: a build of more than two minutes cut the Run at 120 s, and
  // its results rebuilt the whole conversation uncached
  expect(NATIVE_LIMITS.resultWait).toBeLessThanOrEqual(NATIVE_LIMITS.lifetime - NATIVE_LIMITS.continueReserve)
  expect(NATIVE_LIMITS.resultWait).toBeGreaterThan(120_000)
})

// Generated offline by Cursor CLI 2026.08.11-e8db854's actual
// ExecServerMessage serializer with id=0; it omits nonoptional scalar field 1.
const ZERO_EXEC = Buffer.from("5a370a116d61677069652d61756469745f6563686f1a0e73796e7468657469632d63616c6c22066d61677069652a0a61756469745f6563686f7a1373796e7468657469632d657865632d7a65726f", "hex")

test("native exec: actual descriptor golden omits id=0 and routes to numeric zero", () => {
  expect(readWire(ZERO_EXEC).some((f) => f.no === 1)).toBe(false)
  const call = _internal.exec(ZERO_EXEC, [{ name: "audit_echo" }], () => { throw new Error("unexpected native write") }, () => {}, null, true)
  expect(call).toMatchObject({ requestID: 0, execID: "synthetic-exec-zero", nativeID: "synthetic-call", name: "audit_echo", args: "{}" })
})

test("native exec: malformed explicit id is rejected instead of defaulting to zero", () => {
  for (const id of [bin(1, Buffer.from([0])), uint(1, 2 ** 32)]) {
    expect(() => _internal.exec(message(id, ZERO_EXEC), [{ name: "audit_echo" }], () => {}, () => {}, null, true)).toThrow("invalid native exec request ID")
  }
})

test("native HTTP/2: omitted-zero exec ID survives two result roundtrips on one Run", async () => {
  const a = await agent({ omitZeroID: true })
  const { final } = await twoRounds(a, auth())
  expect(final.body.usage.prompt_tokens_details).toEqual({ cached_tokens: 10, cache_write_tokens: 0 })
  expect(a.results[0].execID).toBe("exec-0")
})


test("native loader: real matched tool result preserves text/image/text and isError on the same exec", async () => {
  const a = await agent()
  const account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  const png = Buffer.from("89504e470d0a1a0a", "hex")
  const next = continueWith(chat, first.body, [[{ type: "text", text: "before" }, { type: "image_url", image_url: { url: "data:image/png;base64," + png.toString("base64") } }, { type: "text", text: "after" }]])
  next.messages.at(-1).isError = true
  const second = await a.ask(account, next)
  expect(second.status).toBe(200)
  expect(a.results[0]).toEqual({ id: 7, execID: "exec-7", isError: true, content: [
    { type: "text", text: "before" }, { type: "image", data: png, mimeType: "image/png" }, { type: "text", text: "after" },
  ] })
  expect(a.runs).toHaveLength(1)
})


for (const representation of ["empty-array", "text-parts", "reasoning-parts", "split-pieces"]) test(`native loader: canonical assistant ${representation} matches current output and accepted history`, async () => {
  const a = await agent({ toolDisplay: representation === "empty-array" ? "" : "First piece.Second piece." })
  const account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  const next = continueWith(chat, first.body, ["canonical display"])
  const assistant = next.messages.at(-2)
  const text = assistant.content, reasoning = assistant.reasoning_content
  if (representation === "empty-array") assistant.content = []
  else if (representation === "text-parts") assistant.content = [{ type: "text", text: text.slice(0, 5) }, { type: "text", text: text.slice(5) }]
  else if (representation === "reasoning-parts") {
    assistant.content = [{ type: "reasoning", text: reasoning }, { type: "text", text }]
    delete assistant.reasoning_content
  } else {
    next.messages.splice(-2, 1,
      { role: "assistant", content: text.slice(0, 5), reasoning_content: reasoning.slice(0, 5) },
      { ...assistant, content: text.slice(5), reasoning_content: reasoning.slice(5) })
  }
  const changed = structuredClone(next)
  changed.messages.at(-2).content = [{ type: "text", text: text + "changed" }]
  rebuilt(await a.ask(account, changed), "canonical display")
  expect(a.results).toEqual([])
  const second = await a.ask(account, next)
  expect(second.status).toBe(200)
  const finalChat = continueWith(next, second.body, ["canonical display"])
  if (representation === "split-pieces") {
    for (const m of finalChat.messages.slice(chat.messages.length, chat.messages.length + 2)) m.content = [{ type: "text", text: m.content }]
  } else finalChat.messages[chat.messages.length] = choice(first).message
  const final = await a.ask(account, finalChat)
  expect(final.status).toBe(200)
  expect(a.runs).toHaveLength(2)
  expect(a.results.map((r) => r.id)).toEqual([7, 8])
})


test("native loader: streamed ordinary text/thinking arrives before the server permits completion", async () => {
  const a = await agent({ progressiveFinal: true })
  let timer
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("progressive output waited for completion")), 1000) })
  try {
    const response = await Promise.race([a.ask(auth(), initial({ stream: true })), timeout])
    expect(response.status).toBe(200)
    const reader = response.body.getReader()
    let sse = ""
    while (!sse.includes("progressive answer")) sse += new TextDecoder().decode((await Promise.race([reader.read(), timeout])).value)
    expect(sse).toContain("native planning one")
    expect(sse).not.toContain("[DONE]")
    expect([...nativeSessions.entries][0].terminal).toBe(false)
    a.finish()
    while (true) {
      const item = await reader.read()
      if (item.done) break
      sse += new TextDecoder().decode(item.value)
    }
    expect(sse).toContain("[DONE]")
    expect(response.headers.get("X-Magpie-Cursor-Continuity")).toContain("same-run")
  } finally { clearTimeout(timer) }
})


for (const bound of ["bytes", "messages"]) test(`native loader HTTP/2: KV replies stalled past writeWait at the queued ${bound} bound fail the Run`, async () => {
  NATIVE_LIMITS.outboundBytes = 4 << 20
  NATIVE_LIMITS.writeWait = 100
  NATIVE_LIMITS.outboundMessages = bound === "messages" ? 4 : 256
  const a = await agent({ stateDelay: 10_000 })
  const connect = http2.connect
  let req
  http2.connect = (...args) => {
    const session = connect(...args)
    const request = session.request
    session.request = function (...args) { req = request.apply(this, args); return req }
    return session
  }
  try {
    const first = await a.ask(auth(), initial())
    expect(first.status).toBe(200)
    const owner = [...nativeSessions.entries][0]
    const blobID = Buffer.from("synthetic-h2-queued-blob")
    a.push(setBlob(90, blobID, Buffer.alloc(bound === "bytes" ? 1 << 20 : 1)))
    await until(() => a.kv.some((k) => k.id === 90))
    const stalledWrites = []
    req.write = (chunk) => { stalledWrites.push(chunk); return false }
    for (let i = 0; i < 10; i++) a.push(getBlob(91 + i, blobID))
    await until(() => !!owner.error)
    expect(owner.error.status).toBe(503)
    expect(owner.error.message).toContain("outbound")
    expect(owner.error.message).toContain(bound)
    expect(stalledWrites).toHaveLength(1)
    expect(owner.transport.outbound).toEqual({ bytes: 0, messages: 0 })
    await until(() => a.closedStreams === 1)
    expect(a.results).toEqual([])
    expect(a.runs).toHaveLength(1)
  } finally { http2.connect = connect }
})


test("native loader HTTP/2: write callback alone does not bypass false-write backpressure; drain preserves the result loop", async () => {
  const a = await agent({ stateDelay: 10_000 })
  const connect = http2.connect
  let req
  http2.connect = (...args) => {
    const session = connect(...args)
    const request = session.request
    session.request = function (...args) { req = request.apply(this, args); return req }
    return session
  }
  try {
    const account = auth(), chat = initial()
    const first = await a.ask(account, chat)
    const write = req.write
    const writes = []
    req.write = (chunk, callback) => { writes.push(chunk); queueMicrotask(() => callback?.()); return false }
    a.push(getBlob(90, Buffer.from("missing-a")))
    a.push(getBlob(91, Buffer.from("missing-b")))
    await until(() => writes.length > 0)
    await new Promise((r) => setTimeout(r, 15))
    expect(writes).toHaveLength(1)
    req.emit("drain")
    await until(() => writes.length === 2)
    req.write = write
    req.emit("drain")
    const secondChat = continueWith(chat, first.body, ["after drain"])
    const second = await a.ask(account, secondChat)
    const final = await a.ask(account, continueWith(secondChat, second.body, ["after drain"]))
    expect(final.status).toBe(200)
    expect(a.results.map((r) => r.id)).toEqual([7, 8])
    expect(a.closes).toEqual([7, 8])
    expect(a.runs).toHaveLength(1)
  } finally { http2.connect = connect }
})

test("native HTTP/2: background reader retains/ACKs late blobs and closes checkpoint references while parked", async () => {
  const a = await agent({ stateDelay: 60 })
  const first = await a.ask(auth(), initial())
  expect(first.status).toBe(200)
  const owner = [...nativeSessions.entries][0]
  expect(owner.checkpoint.status).toBe("incomplete")
  await until(() => a.kv.some((k) => k.id === 199))
  expect(owner.state).toBe("awaiting-results")
  expect(owner.checkpoint.status).toBe("complete")
  const response = a.kv.find((k) => k.id === 199).fields.find((f) => f.no === 2).data
  expect(nest(response, 1)).toEqual(owner.blobs.get(Buffer.from("fixture-thinking-0").toString("hex")))
  expect(a.closedStreams).toBe(0)
})

for (const countAfter of [false, true]) test(`native HTTP/2: parallel calls count ${countAfter ? "after" : "before"}, colliding raw IDs, reverse results, exactly one submission`, async () => {
  const a = await agent({ parallel: true, countAfter, duplicate: true })
  const account = auth()
  const chat = initial()
  const first = await a.ask(account, chat)
  expect(first.status).toBe(200)
  const calls = choice(first).message.tool_calls
  expect(calls).toHaveLength(2)
  expect(new Set(calls.map((c) => c.id)).size).toBe(2)
  const continuation = continueWith(chat, first.body, ["result-7", "result-8"])
  continuation.messages.splice(-2, 2, ...continuation.messages.slice(-2).reverse())
  const final = await a.ask(account, continuation)
  expect(final.status).toBe(200)
  expect(choice(final).message.content).toBe("result-7|result-8")
  const replay = await a.ask(account, continuation)
  expect(choice(replay).message.content).toBe(choice(final).message.content)
  expect(replay.body.usage.magpie_native.accounting).toBe("replayed")
  expect(replay.body.usage.total_tokens).toBe(0)
  expect(a.results.map((r) => r.id).sort()).toEqual([7, 8])
  expect(a.runs).toHaveLength(1)
  expect(a.errors).toEqual([])
})


for (const cancelBody of [true, false]) test(`native loader: cancelling a cached streamed replay ${cancelBody ? "through its body" : "through its request signal"} preserves the active owner`, async () => {
  const a = await agent()
  const account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  const secondChat = continueWith(chat, first.body, ["replay-safe"])
  const second = await a.ask(account, secondChat)
  const owner = [...nativeSessions.entries][0]
  const handles = [...nativeSessions.handles.keys()]
  const ac = new AbortController()
  const replay = await a.ask(account, { ...secondChat, stream: true }, { signal: ac.signal })
  expect(replay.status).toBe(200)
  if (cancelBody) await replay.body.cancel()
  else { ac.abort(); await replay.body.cancel() }
  expect(owner.state).toBe("awaiting-results")
  expect(owner.error).toBeUndefined()
  expect(owner.transportClosed).not.toBe(true)
  expect([...nativeSessions.handles.keys()]).toEqual(handles)
  const final = await a.ask(account, continueWith(secondChat, second.body, ["replay-safe"]))
  expect(final.status).toBe(200)
  expect(choice(final).message.content).toBe("replay-safe")
  expect(a.results.map((r) => r.id)).toEqual([7, 8])
  expect(a.runs).toHaveLength(1)
})

test("native loader: cancellation after the transport head but before bind closes the late transport", async () => {
  const a = await agent({ stallInitial: true })
  const ac = new AbortController()
  const connect = http2.connect
  http2.connect = (...args) => {
    const session = connect(...args)
    const request = session.request
    session.request = function (...args) {
      const req = request.apply(this, args)
      req.once("response", () => queueMicrotask(() => ac.abort()))
      return req
    }
    return session
  }
  try {
    const reply = await a.ask(auth(), initial(), { signal: ac.signal })
    expect(reply.status).toBe(410)
    await until(() => a.closedStreams === 1 && a.sessions.size === 0)
    expect(a.runs).toHaveLength(0)
    expect(nativeSessions.entries.size).toBe(0)
    expect(nativeSessions.handles.size).toBe(0)
  } finally { http2.connect = connect }
})

test("native HTTP/2: allowed display-reasoning omission and argument key/whitespace equivalence retain the Run", async () => {
  const a = await agent()
  const account = auth()
  const chat = initial()
  const first = await a.ask(account, chat)
  const continuation = continueWith(chat, first.body, ["equivalent"])
  const assistant = continuation.messages.at(-2)
  delete assistant.reasoning_content
  assistant.content = null
  assistant.tool_calls[0].function.arguments = ' { "value" : "seed" } '
  const second = await a.ask(account, continuation)
  expect(second.status).toBe(200)
  expect(a.runs).toHaveLength(1)
})

test("native HTTP/2: a clean streamed handoff detaches the old signal; later abort does not kill its continuation", async () => {
  const a = await agent()
  const account = auth()
  const ac = new AbortController()
  const chat = initial({ stream: true })
  const res = await a.ask(account, chat, { signal: ac.signal })
  const sse = await res.text()
  expect(sse).toContain("[DONE]")
  expect(getEventListeners(ac.signal, "abort")).toHaveLength(0)
  expect([...nativeSessions.entries][0].state).toBe("awaiting-results")
  const chunks = sse.split("\n\n").filter((s) => s.startsWith("data: {")).map((s) => JSON.parse(s.slice(6)))
  const toolCalls = chunks.flatMap((c) => c.choices?.[0]?.delta?.tool_calls ?? []).map(({ index, ...c }) => c)
  const reasoning = chunks.map((c) => c.choices?.[0]?.delta?.reasoning_content ?? "").join("")
  ac.abort()
  const next = { ...chat, stream: false, messages: [...chat.messages, { role: "assistant", content: "", reasoning_content: reasoning, tool_calls: toolCalls }, { role: "tool", tool_call_id: toolCalls[0].id, content: "after-old-abort" }] }
  expect((await a.ask(account, next)).status).toBe(200)
  expect(a.results).toHaveLength(1)
  expect(a.closedStreams).toBe(0)
})

for (const blocked of [false, true]) test(`native HTTP/2: streaming cancellation ${blocked ? "interrupts a blocked read" : "before reading"} settles transport/pump`, async () => {
  const a = await agent({ thinkingOnly: true })
  const res = await a.ask(auth(), initial({ stream: true }))
  const owner = [...nativeSessions.entries][0]
  const before = Date.now()
  if (blocked) {
    const reader = res.body.getReader()
    await reader.read()
    await reader.read()
    const pending = reader.read()
    await reader.cancel()
    await pending
  } else await res.body.cancel()
  await owner.pumpTask
  await until(() => a.closedStreams === 1)
  expect(Date.now() - before).toBeLessThan(1000)
  expect(owner.state).toBe("cancelled")
  expect(owner.transportClosed).toBe(true)
})

test("native loader: abort during metadata lookup leaves no opening owner or transport", async () => {
  const a = await agent()
  const ac = new AbortController()
  const fetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const response = await fetch(url, init)
    if (String(url).endsWith("/aiserver.v1.ServerConfigService/GetServerConfig")) ac.abort()
    return response
  }
  const response = await a.ask(auth(), initial(), { signal: ac.signal })
  expect(response.status).toBe(410)
  expect(a.runs).toHaveLength(0)
  expect(a.sessions.size).toBe(0)
  expect(nativeSessions.entries.size).toBe(0)
  expect(nativeSessions.handles.size).toBe(0)
})

test("native HTTP/2: already-aborted request never opens Run; abort while awaiting initial output closes it", async () => {
  const a = await agent({ stallInitial: true })
  const account = auth()
  const ac = new AbortController()
  ac.abort()
  expect((await a.ask(account, initial(), { signal: ac.signal })).status).toBe(410)
  expect(a.runs).toHaveLength(0)
  const live = new AbortController()
  const pending = a.ask(account, initial(), { signal: live.signal })
  await until(() => a.runs.length === 1)
  live.abort()
  expect((await pending).status).toBe(410)
  await until(() => a.closedStreams === 1)
})

test("native HTTP/2: housekeeping cannot extend the result deadline; late supplied results rebuild history", async () => {
  NATIVE_LIMITS.resultWait = 60
  const a = await agent()
  const account = auth()
  const chat = initial()
  const first = await a.ask(account, chat)
  const owner = [...nativeSessions.entries][0]
  await until(() => owner.state === "expired")
  // Housekeeping still arrives while parked; it cannot renew retention. The
  // completed client result is safe imported data for the new stateless Run.
  rebuilt(await a.ask(account, continueWith(chat, first.body, ["late"])), "late")
  expect(a.results).toHaveLength(0)
  expect(a.runs).toHaveLength(2)
})


for (const options of [{ truncated: true }]) test(`native HTTP/2: ${options.truncated ? "truncated declared batch" : "missing batch count"} cannot yield successful partial calls`, async () => {
  NATIVE_LIMITS.batchWait = 55
  const a = await agent(options)
  const r = await a.ask(auth(), initial())
  expect(r.status).toBe(502)
  expect(r.body.choices).toBeUndefined()
  expect(a.results).toHaveLength(0)
})


const protobufDouble = (value) => {
  const data = Buffer.alloc(8)
  data.writeDoubleLE(value)
  return message(Buffer.from([0x11]), data)
}
const MALFORMED_VALUES = [
  ["truncated string", Buffer.from("1a0561", "hex")],
  ["dangling tail", Buffer.from("1a017880", "hex")],
  ["nested struct tail", bin(5, bin(1, message(text(1, "nested"), bin(2, Buffer.from("1a017880", "hex")))))],
  ["nested list truncation", bin(6, bin(1, Buffer.from("1a0561", "hex")))],
  ["wrong string wire", uint(3, 1)],
  ["wrong number wire", uint(2, 1)],
  ["wrong boolean wire", bin(4, Buffer.alloc(0))],
  ["wrong struct wire", uint(5, 0)],
  ["wrong list wire", uint(6, 0)],
  ["wrong struct entry wire", bin(5, uint(1, 0))],
  ["wrong struct key wire", bin(5, bin(1, message(uint(1, 0), bin(2, text(3, "x")))))],
  ["wrong struct value wire", bin(5, bin(1, message(text(1, "k"), uint(2, 0))))],
  ["wrong list item wire", bin(6, uint(1, 0))],
  ["nonfinite double", protobufDouble(NaN)],
  ["invalid UTF-8", bin(3, Buffer.from([0xff]))],
  ["invalid NullValue", uint(1, 1)],
  ["excessive nesting", Array.from({ length: 66 }).reduce((v) => bin(6, bin(1, v)), text(3, "nested"))],
]
const REPEATED_MCP_EXEC = Buffer.from("08075a0c2a0a61756469745f6563686f5a030a0561", "hex")
const mcpEntry = (key, value) => bin(2, message(text(1, key), bin(2, value)))
for (const [label, execMessage] of [
  ["truncated second envelope", REPEATED_MCP_EXEC],
  ["wrong second wire", message(uint(1, 7), bin(11, text(5, "audit_echo")), uint(11, 0))],
  ["recursive second value", message(uint(1, 7), bin(11, text(5, "audit_echo")), bin(11, message(text(5, "audit_echo"), mcpEntry("value", bin(6, bin(1, Buffer.from("1a0561", "hex")))))))],
  ["excessive second depth", message(uint(1, 7), bin(11, text(5, "audit_echo")), bin(11, message(text(5, "audit_echo"), mcpEntry("value", MALFORMED_VALUES.find(([label]) => label === "excessive nesting")[1]))))],
  ["differing valid arguments", message(uint(1, 7), bin(11, text(5, "audit_echo")), bin(11, message(text(5, "audit_echo"), mcpEntry("value", text(3, "changed")))))],
  ["differing valid identity", message(uint(1, 7), bin(11, text(5, "audit_echo")), bin(11, message(text(5, "audit_echo"), text(3, "different-native-call"))))],
]) test(`native loader: repeated MCP ${label} fails before exposing tools or retaining handles`, async () => {
  const a = await agent({ execMessage, stateDelay: 10_000 })
  const response = await a.ask(auth(), initial())
  expect(response.status).toBe(502)
  expect(response.body.choices).toBeUndefined()
  expect(a.results).toEqual([])
  expect(a.closes).toEqual([])
  expect(a.runs).toHaveLength(1)
  expect(nativeSessions.entries.size).toBe(0)
  expect(nativeSessions.handles.size).toBe(0)
  await until(() => a.closedStreams === 1)
  expect(a.errors).toEqual([])
})

for (const reordered of [false, true]) test(`native loader: repeated MCP ${reordered ? "canonically equal" : "identical"} envelopes expose one call and submit one result`, async () => {
  const entries = [mcpEntry("first", text(3, "one")), mcpEntry("nested", bin(5, bin(1, message(text(1, "__proto__"), bin(2, text(3, "safe"))))))]
  const identity = message(text(5, "audit_echo"), text(3, "same-native-call"))
  const execMessage = message(uint(1, 7), text(15, "exec-7"), bin(11, message(identity, ...entries)), bin(11, message(identity, ...(reordered ? [...entries].reverse() : entries))))
  const a = await agent({ execMessage, finalAfterFirst: true })
  const account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  expect(first.status).toBe(200)
  expect(choice(first).message.tool_calls).toHaveLength(1)
  expect(JSON.parse(choice(first).message.tool_calls[0].function.arguments)).toEqual({ first: "one", nested: JSON.parse('{"__proto__":"safe"}') })
  const final = await a.ask(account, continueWith(chat, first.body, ["same call once"]))
  expect(final.status).toBe(200)
  expect(choice(final).message.content).toBe("same call once")
  expect(a.results).toHaveLength(1)
  expect(a.closes).toEqual([7])
  expect(a.runs).toHaveLength(1)
  expect(a.errors).toEqual([])
})

for (const [label, argumentValue] of MALFORMED_VALUES) test(`native loader: native protobuf arguments reject ${label} without publishing calls or submitting results`, async () => {
  const a = await agent({ argumentValue })
  const response = await a.ask(auth(), initial())
  expect(response.status).toBe(502)
  expect(response.body.choices).toBeUndefined()
  expect(a.results).toHaveLength(0)
  expect(nativeSessions.entries.size).toBe(0)
  expect(nativeSessions.handles.size).toBe(0)
  await until(() => a.closedStreams === 1)
})

for (const limit of ["argumentBytes", "argumentFields"]) test(`native loader: native protobuf arguments enforce the ${limit} bound`, async () => {
  const previous = NATIVE_LIMITS[limit]
  NATIVE_LIMITS[limit] = 32
  try {
    const argumentValue = limit === "argumentBytes" ? text(3, "x".repeat(64)) : bin(6, message(...Array.from({ length: 40 }, () => bin(1, Buffer.alloc(0)))))
    const a = await agent({ argumentValue })
    const response = await a.ask(auth(), initial())
    expect(response.status).toBe(502)
    expect(response.body.choices).toBeUndefined()
    expect(a.results).toHaveLength(0)
    expect(nativeSessions.handles.size).toBe(0)
  } finally {
    if (previous === undefined) delete NATIVE_LIMITS[limit]
    else NATIVE_LIMITS[limit] = previous
  }
})

for (const [label, argumentValue, expected] of [
  ["unset Value", Buffer.alloc(0), null],
  ["explicit null", uint(1, 0), null],
  ["empty Struct", bin(5, Buffer.alloc(0)), {}],
  ["default map entry", bin(5, bin(1, Buffer.alloc(0))), { "": null }],
  ["default list entries", bin(6, message(bin(1, Buffer.alloc(0)), bin(1, uint(4, 0)))), [null, false]],
  ["proto key", bin(5, bin(1, message(text(1, "__proto__"), bin(2, text(3, "safe"))))), JSON.parse('{"__proto__":"safe"}')],
  ["last oneof value", message(text(3, "old"), uint(4, 1)), true],
  ["finite double", protobufDouble(-12.5), -12.5],
  ["literal UTF-8 BOM", text(3, "\uFEFFexact"), "\uFEFFexact"],
  ["nested Struct/List", bin(5, bin(1, message(text(1, "items"), bin(2, bin(6, message(bin(1, protobufDouble(0)), bin(1, uint(4, 1)), bin(1, text(3, "精确")))))))), { items: [0, true, "精确"] }],
]) test(`native loader: native protobuf arguments preserve protobuf ${label}`, async () => {
  const a = await agent({ argumentValue })
  const response = await a.ask(auth(), initial())
  expect(response.status).toBe(200)
  expect(JSON.parse(choice(response).message.tool_calls[0].function.arguments)).toEqual({ value: expected })
})

for (const options of [{ name: "unregistered" }, { provider: "foreign" }, { approval: true }]) test("native HTTP/2: unavailable MCP forms are refused without execution and the model continues", async () => {
  const a = await agent(options)
  const r = await a.ask(auth(), initial())
  expect(r.status).toBe(200)
  expect(choice(r).message.content).toBe("continued after unavailable")
  expect(a.results).toEqual([])
  expect(a.unavailable).toHaveLength(1)
})


for (const stream of [false, true]) test(`native retention: ${stream ? "streamed" : "JSON"} uncertain result writes are surfaced once; retry rebuilds without native resubmission`, async () => {
  const a = await agent({ stateDelay: 10_000 }), account = auth(), chat = initial()
  const connect = http2.connect
  let req
  http2.connect = (...args) => {
    const session = connect(...args), request = session.request
    session.request = function (...args) { req = request.apply(this, args); return req }
    return session
  }
  try {
    const first = await a.ask(account, chat)
    const owner = [...nativeSessions.entries][0]
    const write = req.write
    req.write = function (packet, callback) {
      const result = readWire(packet.subarray(5)).some((f) => f.no === 2)
      return write.call(this, packet, (e) => {
        if (result) setImmediate(() => callback(Object.assign(new Error("synthetic result write failed; outcome uncertain"), { status: 503 })))
        else callback(e)
      })
    }
    const next = { ...continueWith(chat, first.body, ["provided-once"]), stream }
    const failed = await a.ask(account, next)
    expect(failed.status).toBe(503)
    const body = stream ? await failed.json() : failed.body
    expect(body.error.message).toContain("uncertain")
    await until(() => a.results.length === 1 && a.closedStreams === 1)
    expect(owner.state).toBe("failed")
    expect(a.closes).toEqual([])
    // The old hard-error test rejected this retry with 410. Rebuilding imports
    // already supplied results; it does not call the external tool or re-send
    // a native McpResult whose first write might have reached the server.
    rebuilt(await a.ask(account, { ...next, stream: false }), "provided-once")
    expect(a.results).toHaveLength(1)
    expect(a.runs).toHaveLength(2)
    expect(a.errors).toEqual([])
  } finally { http2.connect = connect }
})

test("native retention: synchronous result-close overflow does not resubmit its admitted result", async () => {
  const a = await agent({ stateDelay: 10_000 }), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  const owner = [...nativeSessions.entries][0]
  await until(() => owner.transport.outbound.messages === 0)
  NATIVE_LIMITS.outboundMessages = 1
  const next = continueWith(chat, first.body, ["admitted-once"])
  const failed = await a.ask(account, next)
  expect(failed.status).toBe(503)
  expect(failed.body.error.message).toContain("uncertain")
  expect(failed.body.error.message).toContain("cannot be replayed")
  await until(() => a.closedStreams === 1)
  NATIVE_LIMITS.outboundMessages = limits.outboundMessages
  rebuilt(await a.ask(account, next), "admitted-once")
  expect(a.results.length).toBeLessThanOrEqual(1)
  expect(a.closes).toEqual([])
  expect(a.runs).toHaveLength(2)
})

test("native retention: concurrent continuation falls back while the original retains its result reservation", async () => {
  const a = await agent(), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  const next = continueWith(chat, first.body, ["concurrent-result"])
  const responses = await Promise.all([a.ask(account, next), a.ask(account, next)])
  expect(responses.map((r) => r.status)).toEqual([200, 200])
  const continued = responses.find((r) => choice(r).finish_reason === "tool_calls")
  const fallback = responses.find((r) => choice(r).finish_reason === "stop")
  rebuilt(fallback, "concurrent-result")
  expect(continued).toBeDefined()
  expect(a.results).toHaveLength(1)
  expect(a.runs).toHaveLength(2)
  const replay = await a.ask(account, next)
  expect(choice(replay).message).toEqual(choice(continued).message)
  expect(replay.body.usage.total_tokens).toBe(0)
  expect(a.results).toHaveLength(1)
})

for (const options of [{ noCount: true }, { cleanNoCount: true }]) test(`native retention: missing batch count ${options.noCount ? "deadline" : "clean EOF"} before visible JSON output retries stateless once`, async () => {
  NATIVE_LIMITS.batchWait = 45
  const a = await agent(options), account = auth(), chat = initial()
  const result = await a.ask(account, chat)
  rebuilt(result, "new-input")
  expect(result.diagnostic).toContain("reason=missing-batch-count")
  expect(choice(result).finish_reason).toBe("stop")
  expect(choice(result).message.tool_calls).toBeUndefined()
  expect(a.runs).toHaveLength(2)
  expect(a.histories[1]).toEqual(a.histories[0])
  expect(a.results).toEqual([])
  expect(a.closes).toEqual([])
})

for (const stream of [false, true]) test(`native retention: conflicting counts before visible ${stream ? "stream" : "JSON"} output rebuild exactly once`, async () => {
  const a = await agent({ conflictingCount: true, ...(stream ? { initialReasoning: "" } : {}) })
  const chat = initial({ stream })
  const result = await a.ask(auth(), chat)
  expect(result.status).toBe(200)
  if (stream) {
    expect(result.headers.get("X-Magpie-Cursor-Continuity")).toContain("reason=inconsistent-batch-count")
    const sse = await result.text()
    expect(sse).toContain("rebuilt:new-input")
    expect(sse).toContain("[DONE]")
    expect(sse).not.toContain("inconsistent native tool count")
  } else {
    rebuilt(result, "new-input")
    expect(result.diagnostic).toContain("reason=inconsistent-batch-count")
    expect(choice(result).message.reasoning_content).toBeUndefined()
  }
  expect(a.runs).toHaveLength(2)
  expect(a.histories[1]).toEqual(a.histories[0])
  expect(a.results).toEqual([])
  expect(a.closes).toEqual([])
  expect(a.errors).toEqual([])
})

test("native retention: conflicting counts after visible thinking never replay output", async () => {
  const a = await agent({ conflictingCount: true })
  const result = await a.ask(auth(), initial({ stream: true }))
  const sse = await result.text()
  expect(sse).toContain("native planning one")
  expect(sse).toContain("inconsistent native tool count")
  expect(sse).not.toContain("rebuilt:")
  expect(a.runs).toHaveLength(1)
  expect(a.results).toEqual([])
})

test("native retention: conflicting counts after submitted result never retry automatically", async () => {
  const a = await agent({ secondConflictingCount: true }), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  const owner = [...nativeSessions.entries][0]
  const next = continueWith(chat, first.body, ["already submitted exactly once"])
  const failed = await a.ask(account, next)
  expect(failed.status).toBe(502)
  expect(failed.body.error.message).toContain("inconsistent native tool count")
  // A result was actually written to this owner before its next step listed
  // conflicting counts. Its error must forbid transparent replay even if
  // the caller has not received any output from the resumed step.
  expect(owner.resultSubmitted).toBe(true)
  expect(owner.error).toMatchObject({ status: 502, retentionIneligible: false, continuityReason: "inconsistent-batch-count" })
  expect(a.runs).toHaveLength(1)
  expect(a.results).toHaveLength(1)
  expect(a.closes).toEqual([7])
  rebuilt(await a.ask(account, next), "already submitted exactly once")
  expect(a.runs).toHaveLength(2)
  expect(a.results).toHaveLength(1)
})

test("native retention: progressive thinking before missing count is not transparently replayed", async () => {
  NATIVE_LIMITS.batchWait = 45
  const a = await agent({ noCount: true })
  const response = await a.ask(auth(), initial({ stream: true }))
  const reader = response.body.getReader()
  let sse = ""
  while (!sse.includes("native planning one")) sse += new TextDecoder().decode((await reader.read()).value)
  expect(sse).not.toContain("did not declare")
  while (true) {
    const part = await reader.read()
    if (part.done) break
    sse += new TextDecoder().decode(part.value)
  }
  expect(sse).toContain("did not declare")
  expect(sse).not.toContain("rebuilt:")
  expect(a.runs).toHaveLength(1)
  expect(a.results).toEqual([])
})

test("native retention: prompt_cache_key keeps ownership when the host session changes", async () => {
  const a = await agent(), account = auth(), chat = initial({ prompt_cache_key: "synthetic-thread" })
  const first = await a.ask(account, chat, { session: "host-one" })
  const second = await a.ask(account, continueWith(chat, first.body, ["same-cache-key"]), { session: "host-two" })
  expect(second.status).toBe(200)
  expect(a.runs).toHaveLength(1)
  expect(a.results).toHaveLength(1)
})

test("native retention: a missing count before the streaming head can rebuild without duplicate output", async () => {
  const a = await agent({ cleanNoCount: true, initialReasoning: "" })
  const response = await a.ask(auth(), initial({ stream: true }))
  expect(response.status).toBe(200)
  expect(response.headers.get("X-Magpie-Cursor-Continuity")).toContain("reason=missing-batch-count")
  const sse = await response.text()
  expect(sse).toContain("rebuilt:new-input")
  expect(sse).toContain("[DONE]")
  expect(sse).not.toContain("native planning one")
  expect(a.runs).toHaveLength(2)
  expect(a.results).toEqual([])
})

test("native retention: missing count after a native result never transparently reruns that turn", async () => {
  NATIVE_LIMITS.batchWait = 45
  const a = await agent({ secondNoCount: true }), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  const next = continueWith(chat, first.body, ["already submitted"])
  const failed = await a.ask(account, next)
  expect(failed.status).toBe(502)
  expect(failed.body.error.message).toContain("declared native tool batch")
  expect(a.runs).toHaveLength(1)
  expect(a.results).toHaveLength(1)
  rebuilt(await a.ask(account, next), "already submitted")
  expect(a.runs).toHaveLength(2)
  expect(a.results).toHaveLength(1)
})

test("native retention: exact single-result image suffix preserves images on one Run", async () => {
  const a = await agent(), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  const next = continueWith(chat, first.body, ["synthetic screenshot"])
  next.messages.at(-1).is_error = true
  const png = Buffer.from("89504e470d0a1a0a", "hex")
  next.messages.push({ role: "user", content: [{ type: "text", text: "Attached image(s) from tool result:" },
    { type: "image_url", image_url: { url: "data:image/png;base64," + png.toString("base64") } }] })
  const before = JSON.stringify(next)
  const second = await a.ask(account, next)
  expect(second.status).toBe(200)
  expect(JSON.stringify(next)).toBe(before)
  expect(a.results[0]).toMatchObject({ isError: true, content: [{ type: "text", text: "synthetic screenshot" }, { type: "image", data: png, mimeType: "image/png" }] })
  const final = await a.ask(account, continueWith(next, second.body, ["image checked"]))
  expect(final.status).toBe(200)
  expect(a.runs).toHaveLength(1)
  expect(a.results).toHaveLength(2)
})

// plugins#2200 (jjaychen1e): the images a tool returned, as magpie sends
// them, from a probe of magpie 9aff4f13b6's buildChat (parseAnthropic of a
// Claude Code body, then buildChat to "cursor"). A result with images ends
// with a note of how many follow, and they go in one user message after
// the results, each result's under a header naming its call, before the
// user message's own blocks (Claude Code's reminders, or a user's words):
//   {"role":"tool","tool_call_id":"call_cursor_ab12_1_2","content":"two pages\n\n[The tool returned 2 images; they follow in the next message.]"}
//   {"role":"user","content":[{"type":"text","text":"[From the result of Read (tool call call_cursor_ab12_1_0):]"},{"type":"image_url","image_url":{"url":"data:image/png;base64,iVBORw0KGgo="}},
//     {"type":"text","text":"[From the result of Read (tool call call_cursor_ab12_1_2):]"},{"type":"image_url",…},{"type":"image_url",…},{"type":"text","text":"<system-reminder>\nA reminder.\n</system-reminder>"}]}
// A result without images (Bash beside them) is as it was, and an image
// result with no text is the note alone.
const PNG = Buffer.from("89504e470d0a1a0a", "hex")
const imagesNote = (n) => n === 1 ? "[The tool returned an image; it follows in the next message.]" : `[The tool returned ${n} images; they follow in the next message.]`
const imageURL = (b) => ({ type: "image_url", image_url: { url: "data:image/png;base64," + b.toString("base64") } })
const withToolImages = (chat, reply, outputs, after = []) => {
  const calls = reply.choices[0].message.tool_calls
  const seen = []
  const results = calls.map((c, i) => {
    const { text = "", images = [] } = outputs[i]
    if (!images.length) return { role: "tool", tool_call_id: c.id, content: text }
    seen.push({ type: "text", text: `[From the result of ${c.function.name} (tool call ${c.id}):]` }, ...images.map(imageURL))
    return { role: "tool", tool_call_id: c.id, content: (text.trim() ? text + "\n\n" : text) + imagesNote(images.length) }
  })
  return { ...chat, messages: [...chat.messages, reply.choices[0].message, ...results, { role: "user", content: [...seen, ...after] }] }
}
const asImage = (b) => ({ type: "image", data: b, mimeType: "image/png" })

test("native retention: an image a tool returned, as magpie sends it, goes in its result on the same Run (plugins#2200)", async () => {
  const a = await agent(), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  const next = withToolImages(chat, first.body, [{ text: "synthetic screenshot", images: [PNG] }])
  const before = JSON.stringify(next)
  const second = await a.ask(account, next)
  expect(second.status).toBe(200)
  expect(second.diagnostic).toMatch(/^same-run;/)
  expect(JSON.stringify(next)).toBe(before)
  expect(a.results[0].content).toEqual([{ type: "text", text: "synthetic screenshot" }, asImage(PNG)])
  const final = await a.ask(account, continueWith(next, second.body, ["image checked"]))
  expect(final.status).toBe(200)
  expect(choice(final).message.content).toBe("image checked")
  expect(a.runs).toHaveLength(1)
  expect(a.results).toHaveLength(2)
  expect(a.errors).toEqual([])
})

test("native retention: Read's image alone, with a reminder after it, goes in its result on the same Run (plugins#2200)", async () => {
  const a = await agent({ finalAfterFirst: true }), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  const next = withToolImages(chat, first.body, [{ images: [PNG] }], [{ type: "text", text: TASK_REMINDER }])
  // the fake answers with the result's text, none here: what is checked
  // is the result the Run was given, and that it was this Run
  await a.ask(account, next)
  expect(a.results[0].content).toEqual([{ type: "text", text: "" }, asImage(PNG), { type: "text", text: TASK_REMINDER }])
  expect(a.runs).toHaveLength(1)
  expect(a.errors).toEqual([])
})

test("native retention: images of parallel results each go in their own result, the reminder in the last, on the same Run (plugins#2200)", async () => {
  const a = await agent({ parallel: true }), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  const other = Buffer.from("89504e470d0a1a0b", "hex")
  const next = withToolImages(chat, first.body, [{ text: "left", images: [PNG] }, { text: "right", images: [PNG, other] }], [{ type: "text", text: TASK_REMINDER }])
  const before = JSON.stringify(next)
  const second = await a.ask(account, next)
  expect(second.status).toBe(200)
  expect(second.diagnostic).toMatch(/^same-run;/)
  expect(JSON.stringify(next)).toBe(before)
  expect(choice(second).message.content).toBe("left|right")
  const byText = Object.fromEntries(a.results.map((r) => [r.content[0].text, r.content.slice(1)]))
  expect(byText.left).toEqual([asImage(PNG)])
  expect(byText.right).toEqual([asImage(PNG), asImage(other), { type: "text", text: TASK_REMINDER }])
  expect(a.runs).toHaveLength(1)
})

test("native retention: an image in one of parallel results, beside a result without, goes in its own on the same Run (plugins#2200)", async () => {
  const a = await agent({ parallel: true }), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  const second = await a.ask(account, withToolImages(chat, first.body, [{ text: "left" }, { text: "right", images: [PNG] }]))
  expect(second.status).toBe(200)
  expect(second.diagnostic).toMatch(/^same-run;/)
  const byText = Object.fromEntries(a.results.map((r) => [r.content[0].text, r.content.slice(1)]))
  expect(byText).toEqual({ left: [], right: [asImage(PNG)] })
  expect(a.runs).toHaveLength(1)
})

// Anything of the user's in that message is new input, a Run of its own as
// before: their words or an image of their own after the results' images,
// images no result said follow, one fewer than said, or a header naming a
// call that isn't this batch's.
const NOT_TOOL_IMAGES = {
  "the user's words after the images": (m) => m.content.push({ type: "text", text: "and check the logs" }),
  "a reminder and the user's words after the images": (m) => m.content.push({ type: "text", text: TASK_REMINDER + "\nand check the logs" }),
  "an image of the user's after the results' images": (m) => m.content.push(imageURL(PNG)),
  "an image no header claims": (m) => m.content.splice(0, 1),
  "one image fewer than the result said": (m) => m.content.pop(),
  "a header naming another call": (m) => { m.content[0].text = "[From the result of audit_echo (tool call call_cursor_0_1_2):]" },
  "an image with Pi's header beside magpie's": (m) => m.content.unshift({ type: "text", text: "Attached image(s) from tool result:" }),
}
for (const [kind, change] of Object.entries(NOT_TOOL_IMAGES)) test(`native retention: ${kind} is new input, a Run of its own (plugins#2200)`, async () => {
  const a = await agent({ finalAfterFirst: true }), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  const parent = [...nativeSessions.entries][0]
  const next = withToolImages(chat, first.body, [{ text: "already-provided", images: [PNG] }])
  change(next.messages.at(-1))
  const res = await a.ask(account, next)
  expect(res.status).toBe(200)
  expect(choice(res).message.content).toContain("rebuilt:already-provided")
  expect(a.results).toEqual([])
  expect(a.runs).toHaveLength(2)
  expect(parent.state).toBe("awaiting-results")
})

// Images whose results' owner can't take them go as they did before: a Run
// of the conversation with them in its history.
test("native retention: an image after results whose owner is gone starts a Run with it in its history (plugins#2200)", async () => {
  const a = await agent({ finalAfterFirst: true }), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  await nativeSessions.clear()
  const res = await a.ask(account, withToolImages(chat, first.body, [{ text: "late result", images: [PNG] }]))
  expect(res.status).toBe(200)
  expect(res.diagnostic).toMatch(/^same-run;/)
  expect(choice(res).message.content).toContain("rebuilt:late result")
  expect(a.results).toEqual([])
  expect(a.runs).toHaveLength(2)
})

test("native retention: actual capacity eviction of terminal handles permits later history rebuild", async () => {
  NATIVE_LIMITS.perAccount = 1
  const a = await agent({ finalAfterFirst: true }), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  const next = continueWith(chat, first.body, ["terminal evicted result"])
  const owner = [...nativeSessions.entries][0]
  const final = await a.ask(account, next)
  expect(final.status).toBe(200)
  expect(owner.state).toBe("complete")
  expect(nativeSessions.handles.size).toBe(1)
  const fresh = await a.ask(account, initial({ messages: [{ role: "user", content: "replace terminal owner at capacity" }] }))
  expect(fresh.status).toBe(200)
  expect(nativeSessions.entries.has(owner)).toBe(false)
  expect(nativeSessions.handles.size).toBe(0)
  rebuilt(await a.ask(account, next), "terminal evicted result")
  expect(a.runs).toHaveLength(3)
  expect(a.results).toHaveLength(1)
})

for (const parallel of [false, true]) test(`native retransmission: sealed ${parallel ? "final parallel" : "single"} exec continues one Run and submits once`, async () => {
  const a = await agent({ parallel, duplicate: !parallel, duplicateFinal: parallel, finalAfterFirst: !parallel })
  const account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  expect(first.status).toBe(200)
  expect(choice(first).message.tool_calls).toHaveLength(parallel ? 2 : 1)
  const next = continueWith(chat, first.body, ["sealed-one", "sealed-two"])
  const final = await a.ask(account, next)
  expect(final.status).toBe(200)
  expect(choice(final).message.content).toBe(parallel ? "sealed-one|sealed-two" : "sealed-one")
  const replay = await a.ask(account, next)
  expect(replay.body.usage).toMatchObject({ total_tokens: 0, magpie_native: { accounting: "replayed" } })
  expect(a.results.map((r) => r.id).sort()).toEqual(parallel ? [7, 8] : [7])
  expect(a.closes.sort()).toEqual(parallel ? [7, 8] : [7])
  expect(a.runs).toHaveLength(1)
  expect(a.errors).toEqual([])
})

for (const changed of [true, false]) test(`native retransmission: sealed ${changed ? "changed duplicate" : "new exec"} remains a protocol failure`, async () => {
  const a = await agent({ changedDuplicate: changed, extraExec: !changed, initialReasoning: "" })
  const response = await a.ask(auth(), initial())
  expect(response.status).toBe(502)
  expect(response.body.error.message).toContain(changed ? "identity changed" : "batch was sealed")
  expect(response.body.choices).toBeUndefined()
  expect(nativeSessions.entries.size).toBe(0)
  expect(nativeSessions.handles.size).toBe(0)
  expect(a.results).toEqual([])
  expect(a.closes).toEqual([])
  expect(a.runs).toHaveLength(1)
})

const EARLIER_USAGE = { inputTokens: 11, outputTokens: 3, cacheReadTokens: 100, cacheWriteTokens: 7 }
const LATER_USAGE = { inputTokens: 22, outputTokens: 5, cacheReadTokens: 200, cacheWriteTokens: 9 }
const EARLIER_DEFERRED = { prompt_tokens: 118, completion_tokens: 3, cached_tokens: 100, cache_write_tokens: 7 }
const NATIVE_FINAL_USAGE = message(uint(1, 215), uint(2, 5), uint(3, 200), uint(4, 9))
const eventFor = (a, run, tokenUsage) => ({ conversationId: string(a.runs[run], 5), timestamp: String(a.started[run] + 2), tokenUsage })
// The existing dashboard contract identifies Runs by conversation and event
// time. Leave more than its one-second tolerance between distinct Runs here;
// the exact-boundary fixture below separately covers ambiguous timestamps.
const afterEvent = async (event) => {
  const ms = Number(event.timestamp) + 1100 - Date.now()
  if (ms > 0) await new Promise((r) => setTimeout(r, ms))
}

for (const timing of ["ready", "after close"]) test(`native accounting: full capacity stateless E1 then retained E2 collects prior debt ${timing}`, async () => {
  NATIVE_LIMITS.perProcess = 1
  const a = await agent({ toolRuns: [1, 2], rebuildUsage: NATIVE_FINAL_USAGE, dashboard: async (fake) => {
    if (timing === "after close" && fake.runs.length >= 3) await until(() => fake.closedStreams === 3)
    if (fake.runs.length >= 3 && fake.events.length === 1) fake.events.push(eventFor(fake, 2, LATER_USAGE))
    return Response.json({ usageEventsDisplay: fake.events })
  } })
  const account = auth(), chat = initial()
  const holderChat = initial({ messages: [{ role: "user", content: "hold the only retained slot" }] })
  expect((await a.ask(account, holderChat, { session: "capacity-holder" })).status).toBe(200)
  const holder = [...nativeSessions.entries][0]
  const first = await a.ask(account, chat)
  expect(first.status).toBe(200)
  expect(first.diagnostic).toMatch(/^stateless;/)
  expect(first.body.usage.total_tokens).toBe(0)
  expect(holder.state).toBe("awaiting-results")
  const earlier = eventFor(a, 1, EARLIER_USAGE)
  await afterEvent(earlier)
  a.events.push(earlier)
  await holder.cancel("free the fixture capacity")
  const next = continueWith(chat, first.body, ["already-executed-stateless-tool"])
  const final = await a.ask(account, next)
  expect(final.status).toBe(200)
  expect(final.diagnostic).toMatch(/^same-run;/)
  expect(choice(final).message.content).toBe("rebuilt:already-executed-stateless-tool")
  expect(final.body.usage).toMatchObject({ prompt_tokens: 215, completion_tokens: 5, total_tokens: 220,
    prompt_tokens_details: { cached_tokens: 200, cache_write_tokens: 9 }, magpie_deferred: EARLIER_DEFERRED })
  const owner = [...nativeSessions.entries][0]
  expect(owner.state).toBe("complete")
  const key = _internal.usageKey(account.access, earlier.conversationId)
  expect(_internal.owed.has(key)).toBe(false)
  nativeSessions.forget(owner)
  await owner.cancel("already completed")
  NATIVE_LIMITS.perProcess = 0
  const later = await a.ask(account, next)
  expect(later.body.usage.magpie_deferred).toBeUndefined()
  expect(_internal.owed.has(key)).toBe(false)
  expect(a.runs).toHaveLength(4)
  expect(a.results).toEqual([])
  expect(a.closes).toEqual([])
  expect(a.errors).toEqual([])
})

// plugins#1615: a handoff billed with its own count owes no dashboard
// event when its Run is lost, since that event would bill the step again
test("native accounting: a lost Run whose handoff was billed by its own count owes nothing", async () => {
  const a = await agent({ ownCounts })
  const account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  expect(first.body.usage).toMatchObject({ prompt_tokens: 50000, completion_tokens: 600 })
  const owner = [...nativeSessions.entries][0]
  owner.fail({ status: 502, message: "synthetic abandoned billed Run" })
  nativeSessions.forget(owner)
  expect(_internal.owed.size).toBe(0)
})

for (const loss of ["expiry", "failure", "cancellation", "forget"]) test(`native accounting: pending handoff ${loss} enrolls E1 once for stateless history E2`, async () => {
  if (loss === "expiry") NATIVE_LIMITS.resultWait = 55
  const a = await agent({ rebuildUsage: NATIVE_FINAL_USAGE })
  const account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  expect(first.body.usage).toMatchObject({ total_tokens: 0, magpie_native: { accounting: "pending" } })
  const owner = [...nativeSessions.entries][0]
  const earlier = eventFor(a, 0, EARLIER_USAGE)
  const key = _internal.usageKey(account.access, earlier.conversationId)
  expect(_internal.owed.has(key)).toBe(false)
  if (loss === "expiry") await until(() => owner.state === "expired")
  if (loss === "failure") owner.fail({ status: 502, message: "synthetic abandoned pending Run" })
  if (loss === "cancellation") await owner.cancel("synthetic cancellation after pending handoff")
  if (loss === "forget") nativeSessions.forget(owner)
  expect(_internal.owed.get(key)?.n).toBe(1)
  owner.fail({ status: 502, message: "repeat cleanup" })
  nativeSessions.forget(owner)
  await owner.cancel("repeat cancellation")
  expect(_internal.owed.get(key)?.n).toBe(1)
  await afterEvent(earlier)
  a.events.push(earlier) // dashboard delivery occurs after ownership was lost
  const next = continueWith(chat, first.body, ["completed-external-tool"])
  const final = await a.ask(account, next)
  rebuilt(final, "completed-external-tool")
  expect(final.body.usage).toMatchObject({ prompt_tokens: 215, completion_tokens: 5, magpie_deferred: EARLIER_DEFERRED })
  expect(_internal.owed.has(key)).toBe(false)
  const retry = await a.ask(account, next)
  expect(retry.body.usage.magpie_deferred).toBeUndefined()
  expect(_internal.owed.has(key)).toBe(false)
  expect(a.runs).toHaveLength(3)
  expect(a.results).toEqual([])
  expect(a.closes).toEqual([])
  expect(a.errors).toEqual([])
})

test("native accounting: missing E1 stays bounded past authoritative E2 and a later stateless tool E3", async () => {
  NATIVE_LIMITS.perProcess = 0
  const a = await agent({ toolRuns: [1, 3], rebuildUsage: NATIVE_FINAL_USAGE, onRun: (fake) => {
    if (fake.runs.length === 2) fake.events.push(eventFor(fake, 1, LATER_USAGE))
    if (fake.runs.length === 3) fake.events.push(eventFor(fake, 2, LATER_USAGE))
  } })
  const account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  expect(first.body.usage.total_tokens).toBe(0)
  const earlier = eventFor(a, 0, EARLIER_USAGE)
  const key = _internal.usageKey(account.access, earlier.conversationId)
  await afterEvent(earlier)
  NATIVE_LIMITS.perProcess = 1
  const nativeChat = continueWith(chat, first.body, ["E1-result"])
  const nativeFinal = await a.ask(account, nativeChat)
  expect(nativeFinal.body.usage).toMatchObject({ prompt_tokens: 215, completion_tokens: 5, total_tokens: 220 })
  expect(nativeFinal.body.usage.magpie_deferred).toBeUndefined()
  expect(_internal.owed.get(key)?.n).toBe(1)
  await afterEvent(a.events[0])
  NATIVE_LIMITS.perProcess = 0
  const thirdChat = { ...nativeChat, messages: [...nativeChat.messages, choice(nativeFinal).message, { role: "user", content: "E3 request while E1 is still missing" }] }
  const third = await a.ask(account, thirdChat)
  expect(third.status).toBe(200)
  expect(choice(third).finish_reason).toBe("tool_calls")
  expect(third.body.usage).toMatchObject({ prompt_tokens: 231, completion_tokens: 5, total_tokens: 236 })
  expect(third.body.usage.magpie_deferred).toBeUndefined()
  expect(_internal.owed.get(key)?.n).toBe(1)
  a.events.push(earlier)
  const fourthChat = continueWith(thirdChat, third.body, ["E3-result"])
  const fourth = await a.ask(account, fourthChat)
  expect(fourth.body.usage).toMatchObject({ prompt_tokens: 215, magpie_deferred: EARLIER_DEFERRED })
  expect(_internal.owed.has(key)).toBe(false)
  const retry = await a.ask(account, fourthChat)
  expect(retry.body.usage.magpie_deferred).toBeUndefined()
  expect(a.runs).toHaveLength(5)
  expect(a.results).toEqual([])
  expect(a.closes).toEqual([])
  expect(a.errors).toEqual([])
})

test("native accounting: a parent lost after an owner past its reservation started never collects that owner's event", async () => {
  const a = await agent({ rebuildUsage: NATIVE_FINAL_USAGE })
  const account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  expect(first.body.usage).toMatchObject({ total_tokens: 0, magpie_native: { accounting: "pending" } })
  const parent = [...nativeSessions.entries][0]
  const earlier = eventFor(a, 0, EARLIER_USAGE)
  const key = _internal.usageKey(account.access, earlier.conversationId)
  await afterEvent(earlier)
  const branch = withNewInput(chat, first.body, ["already-provided"], "new input past the busy parent")
  const second = await a.ask(account, branch)
  expect(second.diagnostic).toMatch(/^same-run;/)
  expect(second.body.usage).toMatchObject({ prompt_tokens: 215, completion_tokens: 5, total_tokens: 220 })
  expect(second.body.usage.magpie_deferred).toBeUndefined()
  // the branch's own event shows; the parent's never does
  const later = eventFor(a, 1, LATER_USAGE)
  await afterEvent(later)
  a.events.push(later)
  await parent.cancel("the parent is lost after its branch began")
  // owed once, at the branch's start, and bounded before it
  expect(_internal.owed.get(key)?.n).toBe(1)
  expect(Math.max(..._internal.owed.get(key).groups.map((g) => g.before))).toBeLessThanOrEqual(a.started[1])
  NATIVE_LIMITS.perProcess = 0
  const thirdChat = { ...branch, messages: [...branch.messages, choice(second).message, { role: "user", content: "E3 while the parent's event is missing" }] }
  const third = await a.ask(account, thirdChat)
  expect(third.status).toBe(200)
  expect(third.diagnostic).toMatch(/^stateless;/)
  expect(third.body.usage.magpie_deferred).toBeUndefined()
  expect(_internal.owed.get(key)?.n).toBe(1)
  a.events.push(earlier)
  const fourth = await a.ask(account, thirdChat)
  expect(fourth.body.usage.magpie_deferred).toEqual(EARLIER_DEFERRED)
  expect(_internal.owed.has(key)).toBe(false)
  expect(a.results).toEqual([])
  expect(a.errors).toEqual([])
})

// A session that ends while a parent still waits out resultWait: nothing
// after the unreserved Run would collect what the parent owes at abandon.
test("native accounting: a parent waiting behind an owner past its reservation is collected by that owner, once", async () => {
  const a = await agent({ rebuildUsage: NATIVE_FINAL_USAGE })
  const account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  const parent = [...nativeSessions.entries][0]
  const earlier = eventFor(a, 0, EARLIER_USAGE)
  const key = _internal.usageKey(account.access, earlier.conversationId)
  await afterEvent(earlier)
  a.events.push(earlier) // stamped before the branch begins, as all 61 were
  const branch = withNewInput(chat, first.body, ["already-provided"], "the user hasn't heard from you")
  const second = await a.ask(account, branch)
  expect(second.diagnostic).toMatch(/^same-run;/)
  expect(parent.state).toBe("awaiting-results")
  expect(second.body.usage).toMatchObject({ prompt_tokens: 215, completion_tokens: 5, magpie_deferred: EARLIER_DEFERRED })
  expect(_internal.owed.has(key)).toBe(false)
  // the session ends here: the parent runs out its result wait, owing nothing more
  parent.fail({ status: 410, message: "native tool-result deadline expired" }, "expired")
  expect(_internal.owed.has(key)).toBe(false)
  NATIVE_LIMITS.perProcess = 0
  const later = await a.ask(account, { ...branch, messages: [...branch.messages, choice(second).message, { role: "user", content: "after the parent expired" }] })
  expect(later.diagnostic).toMatch(/^stateless;/)
  expect(later.body.usage.magpie_deferred).toBeUndefined()
  expect(a.results).toEqual([])
  expect(a.errors).toEqual([])
})

// Cursor adds each step to a Run's one event as the step ends, seconds
// later at times. A parent holding an earlier debt it collected hands it
// over with its step: the later Run asks at once for that debt, and must
// not take the parent's event before its last step is in it.
test("native accounting: a handed-over parent's event is collected only once its last step is in it", async () => {
  const partial = { inputTokens: 5, outputTokens: 2, cacheReadTokens: 40, cacheWriteTokens: 0 }
  const whole = { inputTokens: 6, outputTokens: 4, cacheReadTokens: 90, cacheWriteTokens: 1 }
  let parentEvent = null
  const a = await agent({ toolRuns: [1, 2], rebuildUsage: NATIVE_FINAL_USAGE, dashboard: async (fake) => {
    const events = [...fake.events]
    // the parent's last step shows 600 ms after the branch began
    if (parentEvent) events.push({ ...parentEvent, tokenUsage: fake.runs.length >= 3 && Date.now() - fake.started[2] >= 600 ? whole : partial })
    return Response.json({ usageEventsDisplay: events })
  } })
  const account = auth(), chat = initial()
  // R0 hands off and is lost: it owes E0
  const first = await a.ask(account, chat)
  await [...nativeSessions.entries][0].cancel("R0 is lost")
  const earlier = eventFor(a, 0, EARLIER_USAGE)
  const key = _internal.usageKey(account.access, earlier.conversationId)
  expect(_internal.owed.get(key)?.n).toBe(1)
  await afterEvent(earlier)
  a.events.push(earlier)
  // the next turn's owner collects E0 in the background, then waits on its own call
  const turn = { ...chat, messages: [...continueWith(chat, first.body, ["R0 result"]).messages, { role: "user", content: "next turn" }] }
  const step = await a.ask(account, turn)
  expect(step.diagnostic).toMatch(/^same-run;/)
  expect(choice(step).finish_reason).toBe("tool_calls")
  const parent = [...nativeSessions.entries].find((e) => e.state === "awaiting-results")
  for (const deadline = Date.now() + 3000; _internal.owed.has(key) && Date.now() < deadline;) await new Promise((r) => setTimeout(r, 10))
  expect(_internal.owed.has(key)).toBe(false)
  parentEvent = eventFor(a, 1, partial)
  await afterEvent(parentEvent)
  const branch = withNewInput(turn, step.body, ["already-provided"], "the user hasn't heard from you")
  const second = await a.ask(account, branch)
  expect(second.diagnostic).toMatch(/^same-run;/)
  expect(parent.state).toBe("awaiting-results")
  // E0 and the parent's whole event: 118 + 97 in, 3 + 4 out
  expect(second.body.usage).toMatchObject({ prompt_tokens: 215, completion_tokens: 5, magpie_deferred: { prompt_tokens: 215, completion_tokens: 7, cached_tokens: 190, cache_write_tokens: 8 } })
  expect(_internal.owed.has(key)).toBe(false)
  parent.fail({ status: 410, message: "native tool-result deadline expired" }, "expired")
  expect(_internal.owed.has(key)).toBe(false)
  expect(a.results).toEqual([])
  expect(a.errors).toEqual([])
})

// Owed at the branch's start, the parent can still be resumed by its own
// result: its final, the whole turn's, must not count that step again.
const PARENT_STEP_USAGE = { inputTokens: 5, outputTokens: 2, cacheReadTokens: 4, cacheWriteTokens: 0 }
const sumOf = (u) => {
  const d = u.magpie_deferred ?? { prompt_tokens: 0, completion_tokens: 0, cached_tokens: 0, cache_write_tokens: 0 }
  return { prompt: u.prompt_tokens + d.prompt_tokens, output: u.completion_tokens + d.completion_tokens, cached: u.prompt_tokens_details.cached_tokens + d.cached_tokens }
}
for (const when of ["after the branch collected it", "before anything collected it"]) test(`native accounting: a parent resumed ${when} counts its step once`, async () => {
  const a = await agent({ finalAfterFirst: true, rebuildUsage: NATIVE_FINAL_USAGE })
  const account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  const parent = [...nativeSessions.entries][0]
  const step = eventFor(a, 0, PARENT_STEP_USAGE)
  const key = _internal.usageKey(account.access, step.conversationId)
  await afterEvent(step)
  const collected = when === "after the branch collected it"
  if (collected) a.events.push(step)
  const second = await a.ask(account, withNewInput(chat, first.body, ["already-provided"], "the user hasn't heard from you"))
  expect(second.diagnostic).toMatch(/^same-run;/)
  if (collected) {
    expect(second.body.usage.magpie_deferred).toEqual({ prompt_tokens: 9, completion_tokens: 2, cached_tokens: 4, cache_write_tokens: 0 })
    expect(_internal.owed.has(key)).toBe(false)
  } else {
    expect(second.body.usage.magpie_deferred).toBeUndefined()
    expect(_internal.owed.get(key)?.n).toBe(1)
  }
  const resumed = await a.ask(account, continueWith(chat, first.body, ["parent result"]))
  expect(resumed.diagnostic).toMatch(/^same-run;/)
  expect(choice(resumed).message.content).toBe("parent result")
  expect(parent.state).toBe("complete")
  // the turn's TurnEnded: 13 uncached + 10 read in, 7 out
  expect(sumOf(resumed.body.usage)).toEqual(collected ? { prompt: 14, output: 5, cached: 6 } : { prompt: 23, output: 7, cached: 10 })
  expect(_internal.owed.has(key)).toBe(false)
  if (!collected) a.events.push(step) // its event shows only now
  NATIVE_LIMITS.perProcess = 0
  const later = await a.ask(account, { ...chat, messages: [...continueWith(chat, first.body, ["parent result"]).messages, choice(resumed).message, { role: "user", content: "next turn" }] })
  expect(later.diagnostic).toMatch(/^stateless;/)
  expect(later.body.usage.magpie_deferred).toBeUndefined()
  expect(a.results).toHaveLength(1)
  expect(a.errors).toEqual([])
})

test("native accounting: an event exactly at native start remains unknown and bounded debt expires", async () => {
  NATIVE_LIMITS.perProcess = 0
  const clock = Date.now
  let fixed
  const a = await agent({ onRun: (fake) => { if (fake.runs.length === 2) Date.now = clock }, dashboard: (fake) => Response.json({ usageEventsDisplay: fake.events }) })
  const account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  const earlier = eventFor(a, 0, EARLIER_USAGE)
  const key = _internal.usageKey(account.access, earlier.conversationId)
  fixed = clock()
  a.events.push({ ...earlier, timestamp: String(fixed) })
  NATIVE_LIMITS.perProcess = 1
  try {
    Date.now = () => fixed
    const next = continueWith(chat, first.body, ["ambiguous-E1-time"])
    const final = await a.ask(account, next)
    expect(final.body.usage.prompt_tokens).toBe(13)
    expect(final.body.usage.magpie_deferred).toBeUndefined()
    expect(_internal.owed.get(key)?.n).toBe(1)
    _internal.STEP_WAIT.owedFor = 1
    await new Promise((r) => setTimeout(r, 5))
    NATIVE_LIMITS.perProcess = 0
    const later = await a.ask(account, next)
    expect(later.body.usage.magpie_deferred).toBeUndefined()
    expect(_internal.owed.has(key)).toBe(false)
  } finally { Date.now = clock }
})

test("native accounting: authoritative final zero and cached zero replay never enroll dashboard debt", async () => {
  const a = await agent({ finalAfterFirst: true, zeroUsage: true })
  const account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  const next = continueWith(chat, first.body, ["zero-accounted-result"])
  const final = await a.ask(account, next)
  const owner = [...nativeSessions.entries][0]
  const key = _internal.usageKey(account.access, string(a.runs[0], 5))
  expect(final.body.usage).toEqual({ prompt_tokens: 0, completion_tokens: 0, total_tokens: 0,
    prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 0 } })
  const replay = await a.ask(account, next)
  expect(replay.body.usage).toMatchObject({ total_tokens: 0, magpie_native: { accounting: "replayed" } })
  nativeSessions.forget(owner)
  await owner.cancel("forget an authoritative zero")
  expect(_internal.owed.has(key)).toBe(false)
  a.events.push(eventFor(a, 0, { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }))
  const rebuiltFinal = await a.ask(account, next)
  expect(rebuiltFinal.body.usage.magpie_deferred).toBeUndefined()
  expect(_internal.owed.has(key)).toBe(false)
  expect(a.dashboardRequests).toEqual([])
  expect(a.runs).toHaveLength(2)
  expect(a.results).toHaveLength(1)
  expect(a.closes).toEqual([7])
})

test("native accounting: cancellation interrupts final debt collection and preserves E1 for the next request", async () => {
  NATIVE_LIMITS.perProcess = 0
  let collecting = false, aborted = false
  const a = await agent({ dashboard: async (fake, init) => {
    if (fake.events.length && !aborted) {
      collecting = true
      await new Promise((_, reject) => {
        init.signal.addEventListener("abort", () => { aborted = true; reject(init.signal.reason) }, { once: true })
      })
    }
    return Response.json({ usageEventsDisplay: fake.events })
  } })
  const account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  const earlier = eventFor(a, 0, EARLIER_USAGE)
  const key = _internal.usageKey(account.access, earlier.conversationId)
  await afterEvent(earlier)
  a.events.push(earlier)
  NATIVE_LIMITS.perProcess = 1
  const next = continueWith(chat, first.body, ["result-before-cancellation"])
  const ac = new AbortController()
  const pending = a.ask(account, next, { signal: ac.signal })
  await until(() => collecting && [...nativeSessions.entries][0]?.transportClosed)
  const owner = [...nativeSessions.entries][0]
  expect(owner.transportClosed).toBe(true)
  const at = Date.now()
  ac.abort()
  expect((await pending).status).toBe(410)
  await owner.pumpTask
  expect(aborted).toBe(true)
  expect(Date.now() - at).toBeLessThan(1000)
  expect(_internal.owed.get(key)?.n).toBe(1)
  expect(_internal.flights.has(key)).toBe(false)
  NATIVE_LIMITS.perProcess = 0
  const later = await a.ask(account, next)
  expect(later.body.usage.magpie_deferred).toEqual(EARLIER_DEFERRED)
  expect(_internal.owed.has(key)).toBe(false)
  expect(a.results).toEqual([])
})

// yetone/magpie#2672: a Run that sent some thinking and then nothing (no
// text, call, count or TurnEnded) kept the reply open until the agent gave
// up after 305 s, retained (native) or not (stateless, the path it was on).
const sseOf = async (response) => {
  const reader = response.body.getReader()
  let sse = ""
  for (;;) {
    const part = await reader.read()
    if (part.done) return sse
    sse += new TextDecoder().decode(part.value)
  }
}
for (const path of ["native", "stateless"]) {
  test(`${path}: a Run silent after its thinking ends in an error within idle (#2672)`, async () => {
    NATIVE_LIMITS.idle = 150
    if (path === "stateless") NATIVE_LIMITS.perProcess = 0
    const a = await agent({ thinkingOnly: true })
    const response = await a.ask(auth(), initial({ stream: true }))
    expect(response.headers.get("X-Magpie-Cursor-Continuity")).toMatch(path === "native" ? /^same-run/ : /^stateless/)
    const started = Date.now()
    const sse = await sseOf(response)
    expect(Date.now() - started).toBeLessThan(1000)
    expect(sse).toContain("native planning one")
    expect(sse).toContain("Cursor went quiet: no message for 0 s, its last message thinking; stream timed out (try again)")
    const errors = sse.split("\n\n").filter((s) => s.startsWith("data: {")).map((s) => JSON.parse(s.slice(6)).error).filter(Boolean)
    expect(errors).toHaveLength(1)
    expect(errors[0].message).toMatch(piRetries)
    expect(errors[0].message).toMatch(magpiePassing)
    expect(sse).not.toContain("[DONE]")
    await until(() => a.closedStreams === 1)
  })

  test(`${path}: Cursor's heartbeats alone don't keep a silent Run open past quiet (#2672)`, async () => {
    Object.assign(NATIVE_LIMITS, { idle: 150, quiet: 400 })
    if (path === "stateless") NATIVE_LIMITS.perProcess = 0
    const a = await agent({ thinkingOnly: true, serverHeartbeat: 40 })
    const response = await a.ask(auth(), initial({ stream: true }))
    // the heartbeats branch names the wait as past quiet: that it ended so,
    // and not on idle, is the check, not how long a loaded machine took
    const sse = await sseOf(response)
    const [, beats] = sse.match(/Cursor went quiet: (\d+) heartbeats and nothing else for \d+ s, its last message thinking/) ?? []
    expect(Number(beats)).toBeGreaterThan(0)
    const errors = sse.split("\n\n").filter((s) => s.startsWith("data: {")).map((s) => JSON.parse(s.slice(6)).error).filter(Boolean)
    expect(errors).toHaveLength(1)
    expect(errors[0].message).toMatch(piRetries)
    expect(errors[0].message).toMatch(magpiePassing)
    expect(sse).not.toContain("[DONE]")
    await until(() => a.closedStreams === 1)
  })
}

// plugins#550: Cursor's heartbeats and nothing else after a checkpoint. The
// error names the checkpoint, and with Wire trace on, the Run's frames are
// saved in shape only: no prompt, thinking, checkpoint bytes, token or id.
for (const path of ["native", "stateless"]) {
  test(`${path}: a quiet Run's error names its checkpoint, and Wire trace saves its frames scrubbed (plugins#550)`, async () => {
    Object.assign(NATIVE_LIMITS, { idle: 150, quiet: 400 })
    if (path === "stateless") NATIVE_LIMITS.perProcess = 0
    const secret = "SECRET-" + randomUUID()
    const a = await agent({
      thinkingOnly: true, serverHeartbeat: 40, initialReasoning: "thinking " + secret,
      afterThinking: [checkpoint(message(bin(1, Buffer.from("checkpoint " + secret)), uint(10, 1), text(22, "cli")))],
    })
    const dir = mkdtempSync(join(tmpdir(), "cursor-trace-"))
    try {
      const account = auth()
      const input = { directory: dir, magpie: { option: (id, key) => id === "cursor" && key === "wire_trace" } }
      const chat = initial({ stream: true, messages: [{ role: "user", content: "prompt " + secret }] })
      const sse = await sseOf(await a.ask(account, chat, { input }))
      expect(sse).toMatch(path === "native"
        ? /Cursor went quiet: \d+ heartbeats and nothing else for \d+ s, its last message checkpoint #1 of the Run, the first of step 1, after blob request ×2, thinking; stream timed out \(try again\)/
        : /Cursor went quiet: \d+ heartbeats and nothing else for \d+ s, its last message checkpoint #1 of the Run, after blob request ×2, thinking; stream timed out \(try again\)/)
      await until(() => a.closedStreams === 1)
      const files = readdirSync(join(dir, "cursor-traces"))
      expect(files).toHaveLength(1)
      const raw = readFileSync(join(dir, "cursor-traces", files[0]), "utf8")
      for (const word of [secret, account.access, account.accountId, "synthetic-", "Bearer", "fixture-session"]) expect(raw).not.toContain(word)
      const t = JSON.parse(raw)
      expect(t).toMatchObject({ trace: 1, path, model: "fixture-model", error: { status: 502 } })
      expect(t.error.message).toContain("checkpoint #1")
      const kinds = t.frames.filter((f) => f.dir === "in").map((f) => f.kind)
      const at = kinds.indexOf("checkpoint")
      // Cursor asked for the history's two blobs, thought, then checkpointed
      expect(kinds.slice(0, at)).toEqual(["blob request", "blob request", "thinking"])
      // after the checkpoint, Cursor's heartbeats and nothing else
      expect(kinds.slice(at + 1).length).toBeGreaterThan(0)
      expect(kinds.slice(at + 1).every((k) => k === "heartbeat")).toBe(true)
      // the checkpoint's shape: AgentServerMessage field 3, its state's fields by number
      expect(t.frames.find((f) => f.kind === "checkpoint").fields[0].slice(0, 2)).toEqual([3, 2])
      expect(t.frames.find((f) => f.kind === "checkpoint").fields[0][3].map((c) => c[0])).toEqual([1, 10, 22])
      expect(t.frames.some((f) => f.dir === "out")).toBe(true)
      expect(t.frames.some((f) => f.event === "quiet")).toBe(true)
    } finally {
      setWireTrace("")
      rmSync(dir, { recursive: true, force: true })
    }
  })
}

test("native: Wire trace is off unless the option is on (plugins#550)", async () => {
  Object.assign(NATIVE_LIMITS, { idle: 150 })
  const a = await agent({ thinkingOnly: true })
  const dir = mkdtempSync(join(tmpdir(), "cursor-trace-"))
  try {
    const input = { directory: dir, magpie: { option: () => false } }
    const sse = await sseOf(await a.ask(auth(), initial({ stream: true }), { input }))
    expect(sse).toContain("Cursor went quiet")
    await until(() => a.closedStreams === 1)
    expect(readdirSync(dir)).toEqual([])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// plugins#635 & yetone/magpie#9027: Cursor's own web search and fetch are
// allowed only when magpie says chatSearches and the request asks for search
// (non-null web_search_options or a web_search* tool type). Otherwise they
// are refused like Cursor's other tools. Only wire_trace writes traces, and
// only on failure.
const NO_SEARCH = "mcp_tool_call,get_mcp_tools_tool_call"
const WITH_SEARCH = NO_SEARCH + ",web_search_tool_call,web_fetch_tool_call"
const searchFixture = (secret, extra = {}) => ({ search: { term: "term " + secret, ref: "ref-" + secret, ...extra } })
const traces = (dir) => {
  try {
    return readdirSync(join(dir, "cursor-traces"))
  } catch {
    return []
  }
}
for (const path of ["native", "stateless"]) {
  test(`${path}: without chatSearches, Cursor's search is refused as before (plugins#635)`, async () => {
    Object.assign(NATIVE_LIMITS, { idle: 150 })
    if (path === "stateless") NATIVE_LIMITS.perProcess = 0
    const a = await agent(searchFixture("off"))
    const dir = mkdtempSync(join(tmpdir(), "cursor-search-"))
    try {
      const input = { directory: dir, magpie: { option: () => false } }
      const result = await a.ask(auth(), initial(), { input })
      expect(result.status).toBe(502)
      expect(result.body.error.message).toContain(path === "native" ? "unsupported native interaction query" : "Cursor went quiet")
      expect(a.allowed.length).toBeGreaterThan(0)
      expect(a.allowed.every((h) => h === NO_SEARCH)).toBe(true)
      expect(a.answers).toEqual([])
      expect(readdirSync(dir)).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  for (const outcome of ["succeeds", "fails"]) test(`${path}: with chatSearches and web_search_options, the search is approved, other tools refused, and ${outcome === "succeeds" ? "a Run that succeeds saves no trace" : "a Run that fails saves a scrubbed trace"} (plugins#635)`, async () => {
    if (path === "stateless") NATIVE_LIMITS.perProcess = 0
    const secret = "SECRET-" + randomUUID()
    const a = await agent(searchFixture(secret, { shell: true, fail: outcome === "fails" }))
    const dir = mkdtempSync(join(tmpdir(), "cursor-search-"))
    try {
      const account = auth()
      const input = { directory: dir, magpie: { chatSearches: true, option: (id, key) => id === "cursor" && key === "wire_trace" } }
      const chat = initial({ messages: [{ role: "user", content: "prompt " + secret }], web_search_options: {} })
      const result = await a.ask(account, chat, { input })
      if (outcome === "succeeds") {
        expect(result.status).toBe(200)
        expect(choice(result).message.content).toBe("searched answer")
      } else expect(result.status).toBeGreaterThanOrEqual(400)
      expect(a.allowed[0]).toBe(WITH_SEARCH)
      // InteractionResponse {id 3, web_search_request_response 2 {approved 1 {}}}
      expect(a.answers).toHaveLength(1)
      expect(number(a.answers[0], 1)).toBe(3)
      expect(readWire(a.answers[0]).map((f) => f.no)).toEqual([1, 2])
      expect(readWire(nest(a.answers[0], 2)).map((f) => f.no)).toEqual([1])
      expect(nest(nest(a.answers[0], 2), 1)).toHaveLength(0)
      // Cursor's shell is still turned away
      expect(a.unavailable).toHaveLength(1)
      expect(a.closes).toContain(78)
      if (outcome === "succeeds") {
        expect(traces(dir)).toEqual([])
      } else {
        await until(() => traces(dir).length > 0)
        const files = traces(dir)
        expect(files).toHaveLength(1)
        const raw = readFileSync(join(dir, "cursor-traces", files[0]), "utf8")
        for (const word of [secret, "searched answer", "synthetic shell", "invalid", account.access, account.accountId, "synthetic-", "Bearer", "fixture-session"]) expect(raw).not.toContain(word)
        const t = JSON.parse(raw)
        expect(t).toMatchObject({ trace: 1, path, model: "fixture-model" })
        expect(t.error.status).toBeGreaterThanOrEqual(400)
        expect(t.frames.some((f) => f.dir === "in" && f.kind === "message #7")).toBe(true)
        expect(t.frames.some((f) => f.event === "web search")).toBe(true)
        expect(t.frames.some((f) => f.dir === "out" && f.fields?.[0]?.[0] === 6)).toBe(true)
      }
    } finally {
      setWireTrace("")
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test(`${path}: with chatSearches and web_search_options, a Run in which Cursor never searched succeeds and saves nothing (plugins#635)`, async () => {
    if (path === "stateless") NATIVE_LIMITS.perProcess = 0
    const a = await agent({ finalOnly: true })
    const dir = mkdtempSync(join(tmpdir(), "cursor-search-"))
    try {
      const input = { directory: dir, magpie: { chatSearches: true, option: (id, key) => id === "cursor" && key === "wire_trace" } }
      const result = await a.ask(auth(), initial({ web_search_options: {} }), { input })
      expect(result.status).toBe(200)
      expect(a.allowed[0]).toBe(WITH_SEARCH)
      expect(traces(dir)).toEqual([])
    } finally {
      setWireTrace("")
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test(`${path}: with chatSearches and web_search_options, web_fetch_tool_call (37) and web_fetch_request_query (9) are approved (plugins#635)`, async () => {
    if (path === "stateless") NATIVE_LIMITS.perProcess = 0
    const secret = "FETCH-" + randomUUID()
    const a = await agent(searchFixture(secret, { toolKind: 37, query: 9 }))
    const dir = mkdtempSync(join(tmpdir(), "cursor-fetch-"))
    try {
      const account = auth()
      const input = { directory: dir, magpie: { chatSearches: true, option: () => false } }
      const result = await a.ask(account, initial({ messages: [{ role: "user", content: "fetch " + secret }], web_search_options: {} }), { input })
      expect(result.status).toBe(200)
      expect(choice(result).message.content).toBe("searched answer")
      expect(a.allowed[0]).toBe(WITH_SEARCH)
      // InteractionResponse {id 3, web_fetch_request_response 9 {approved 1 {}}}
      expect(a.answers).toHaveLength(1)
      expect(number(a.answers[0], 1)).toBe(3)
      expect(readWire(a.answers[0]).map((f) => f.no)).toEqual([1, 9])
      expect(readWire(nest(a.answers[0], 9)).map((f) => f.no)).toEqual([1])
      expect(nest(nest(a.answers[0], 9), 1)).toHaveLength(0)
      expect(traces(dir)).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test(`${path}: with chatSearches and web_search_options, another interaction query is refused as before and saves nothing (plugins#635)`, async () => {
    Object.assign(NATIVE_LIMITS, { idle: 150 })
    if (path === "stateless") NATIVE_LIMITS.perProcess = 0
    // InteractionQuery.ask_question_interaction_query (3)
    const a = await agent(searchFixture("ask", { query: 3 }))
    const dir = mkdtempSync(join(tmpdir(), "cursor-search-"))
    try {
      const input = { directory: dir, magpie: { chatSearches: true, option: () => false } }
      const result = await a.ask(auth(), initial({ web_search_options: {} }), { input })
      expect(result.status).toBe(502)
      expect(result.body.error.message).toContain(path === "native" ? "unsupported native interaction query" : "Cursor went quiet")
      expect(a.answers).toEqual([])
      expect(traces(dir)).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
}

// yetone/magpie#9027: when magpie says chatSearches, Cursor declares
// searches: true in its config hook and gates Cursor's own web search/fetch
// on each request's web_search_options (non-null) or web_search* tool type.

test("chatSearches: config hook declares searches: true only when magpie.chatSearches is true (#9027)", async () => {
  for (const [input, want] of [
    [{ magpie: { chatSearches: true } }, true],
    [{ magpie: { chatSearches: false } }, undefined],
    [{ magpie: {} }, undefined],
    [{}, undefined],
    [undefined, undefined],
  ]) {
    const plugin = await CursorAuthPlugin(input)
    const cfg = { provider: {} }
    await plugin.config(cfg)
    expect(cfg.provider.cursor.searches).toBe(want)
  }
})

for (const path of ["native", "stateless"]) {
  test(`${path}: chatSearches with web_search_options approves search and fetch and writes no trace (#9027)`, async () => {
    if (path === "stateless") NATIVE_LIMITS.perProcess = 0
    for (const [label, extra] of [["search", {}], ["fetch", { toolKind: 37, query: 9 }]]) {
      const a = await agent(searchFixture(label, extra))
      const dir = mkdtempSync(join(tmpdir(), `cursor-chatsearches-${label}-`))
      try {
        const input = { directory: dir, magpie: { chatSearches: true, option: () => false } }
        const result = await a.ask(auth(), initial({ web_search_options: {} }), { input })
        expect(result.status).toBe(200)
        expect(choice(result).message.content).toBe("searched answer")
        expect(a.allowed[0]).toBe(WITH_SEARCH)
        expect(a.answers).toHaveLength(1)
        expect(traces(dir)).toEqual([])
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  })

  test(`${path}: chatSearches with a web_search* tool type approves search and writes no trace (#9027)`, async () => {
    if (path === "stateless") NATIVE_LIMITS.perProcess = 0
    for (const toolType of ["web_search", "web_search_preview"]) {
      const a = await agent(searchFixture(toolType))
      const dir = mkdtempSync(join(tmpdir(), "cursor-chatsearches-tool-"))
      try {
        const input = { directory: dir, magpie: { chatSearches: true, option: () => false } }
        const result = await a.ask(auth(), initial({ tools: [...tools, { type: toolType }] }), { input })
        expect(result.status).toBe(200)
        expect(choice(result).message.content).toBe("searched answer")
        expect(a.allowed[0]).toBe(WITH_SEARCH)
        expect(a.answers).toHaveLength(1)
        expect(traces(dir)).toEqual([])
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  })

  test(`${path}: chatSearches refuses Cursor search when the request did not ask for it (#9027)`, async () => {
    Object.assign(NATIVE_LIMITS, { idle: 150 })
    if (path === "stateless") NATIVE_LIMITS.perProcess = 0
    const standIn = (name) => [{ type: "function", function: { name, description: "magpie stand-in", parameters: { type: "object", properties: { query: { type: "string" } } } } }]
    for (const [label, chat] of [
      ["plain", initial()],
      ["null web_search_options", initial({ web_search_options: null })],
      ["function web_search", initial({ tools: standIn("web_search") })],
      ["function magpie_web_search", initial({ tools: standIn("magpie_web_search") })],
      // plugins#3224: Cursor's search has no setting for the sites
      ["web_search held to sites", initial({ tools: [...tools, { type: "web_search", filters: { allowed_domains: ["docs.example.com"] } }] })],
      ["web_search kept off sites", initial({ tools: [{ type: "web_search_20250305", name: "web_search", blocked_domains: ["example.com"] }] })],
      ["web_search_options held to sites", initial({ web_search_options: { filters: { allowed_domains: ["docs.example.com"] } } })],
    ]) {
      const a = await agent(searchFixture(label))
      const dir = mkdtempSync(join(tmpdir(), "cursor-chatsearches-refuse-"))
      try {
        const input = { directory: dir, magpie: { chatSearches: true, option: (id, key) => id === "cursor" && key === "web_search_test" } }
        const result = await a.ask(auth(), chat, { input })
        expect(result.status).toBe(502)
        expect(result.body.error.message).toContain(path === "native" ? "unsupported native interaction query" : "Cursor went quiet")
        expect(a.allowed.length).toBeGreaterThan(0)
        expect(a.allowed.every((h) => h === NO_SEARCH)).toBe(true)
        expect(a.answers).toEqual([])
        expect(traces(dir)).toEqual([])
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  })

  test(`${path}: chatSearches with wire_trace on writes a trace only on failure, not on a succeeding search (#9027)`, async () => {
    Object.assign(NATIVE_LIMITS, { idle: 150 })
    if (path === "stateless") NATIVE_LIMITS.perProcess = 0
    const dir = mkdtempSync(join(tmpdir(), "cursor-chatsearches-wiretrace-"))
    try {
      const input = { directory: dir, magpie: { chatSearches: true, option: (id, key) => id === "cursor" && key === "wire_trace" } }
      // Succeeding search with wire_trace on: no trace
      const aOk = await agent(searchFixture("ok"))
      const rOk = await aOk.ask(auth(), initial({ web_search_options: {} }), { input })
      expect(rOk.status).toBe(200)
      expect(aOk.allowed[0]).toBe(WITH_SEARCH)
      expect(traces(dir)).toEqual([])
      // Failing search with wire_trace on: failure trace saved with web search event
      const aFail = await agent(searchFixture("fail", { fail: true }))
      const rFail = await aFail.ask(auth(), initial({ web_search_options: {} }), { input })
      expect(rFail.status).toBeGreaterThanOrEqual(400)
      await until(() => traces(dir).length === 1)
      const saved = JSON.parse(readFileSync(join(dir, "cursor-traces", traces(dir)[0]), "utf8"))
      expect(saved.error.status).toBeGreaterThanOrEqual(400)
      expect(saved.frames.some((f) => f.event === "web search")).toBe(true)
    } finally {
      setWireTrace("")
      rmSync(dir, { recursive: true, force: true })
    }
  })
}

test("chatSearches: checkpoint refusal retry and stateless rebuild keep the request's search setting (#9027)", async () => {
  const chatOpt = { input: { magpie: { chatSearches: true, option: (id, key) => id === "cursor" && key === "checkpoint_resume" } } }
  // 1. Checkpoint refused -> falls back to full-history Run in the same request
  const a1 = await agent({ real: true, refuseResume: "invalid_argument" }), account1 = auth()
  const { final, finalChat } = await twoRounds(a1, account1, initial({ web_search_options: {} }), chatOpt)
  const r1 = await a1.ask(account1, nextOf(finalChat, final.body), chatOpt)
  expect(r1.status).toBe(200)
  expect(r1.diagnostic).toMatch(/checkpoint=refused$/)
  expect(a1.allowed).toEqual([WITH_SEARCH, WITH_SEARCH, WITH_SEARCH])

  // 2. Missing native batch count -> rebuild() retries stateless once via runOnce
  const a2 = await agent({ cleanNoCount: true }), account2 = auth()
  const r2 = await a2.ask(account2, initial({ web_search_options: {} }), chatOpt)
  expect(r2.status).toBe(200)
  expect(r2.diagnostic).toContain("reason=missing-batch-count")
  expect(a2.allowed).toEqual([WITH_SEARCH, WITH_SEARCH])
})

test("options: web_search_test is removed from plugin options (#635, #9027)", async () => {
  const hooks = await CursorAuthPlugin()
  expect(hooks.auth.options.some((o) => o.key === "web_search_test")).toBe(false)
})

for (const path of ["native", "stateless"]) {
  test(`${path}: without chatSearches, Cursor's search is refused even when legacy web_search_test is set (#635, #9027)`, async () => {
    Object.assign(NATIVE_LIMITS, { idle: 150 })
    if (path === "stateless") NATIVE_LIMITS.perProcess = 0
    for (const [label, chat] of [
      ["plain", initial()],
      ["web_search_options", initial({ web_search_options: {} })],
    ]) {
      const a = await agent(searchFixture(label))
      const dir = mkdtempSync(join(tmpdir(), "cursor-legacy-nosearch-"))
      try {
        const input = { directory: dir, magpie: { option: (id, key) => id === "cursor" && key === "web_search_test" } }
        const result = await a.ask(auth(), chat, { input })
        expect(result.status).toBe(502)
        expect(result.body.error.message).toContain(path === "native" ? "unsupported native interaction query" : "Cursor went quiet")
        expect(a.allowed.length).toBeGreaterThan(0)
        expect(a.allowed.every((h) => h === NO_SEARCH)).toBe(true)
        expect(a.answers).toEqual([])
        expect(traces(dir)).toEqual([])
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  })

  test(`${path}: with chatSearches, a lingering web_search_test setting saves no trace on a succeeding search (#635, #9027)`, async () => {
    if (path === "stateless") NATIVE_LIMITS.perProcess = 0
    const a = await agent(searchFixture("lingering"))
    const dir = mkdtempSync(join(tmpdir(), "cursor-lingering-notrace-"))
    try {
      const input = { directory: dir, magpie: { chatSearches: true, option: (id, key) => id === "cursor" && key === "web_search_test" } }
      const result = await a.ask(auth(), initial({ web_search_options: {} }), { input })
      expect(result.status).toBe(200)
      expect(choice(result).message.content).toBe("searched answer")
      expect(a.allowed[0]).toBe(WITH_SEARCH)
      expect(a.answers).toHaveLength(1)
      expect(traces(dir)).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
}

test("stateless: a call with no count, then silence, is an error, not a step of tool calls (#2672)", async () => {
  Object.assign(NATIVE_LIMITS, { idle: 150, perProcess: 0 })
  const a = await agent({ noCount: true, stateDelay: 10_000 })
  const r = await a.ask(auth(), initial())
  expect(r.status).toBe(502)
  expect(r.body.error.message).toContain("Cursor went quiet")
  expect(r.body.choices).toBeUndefined()
})

test("native: a Run parked for the caller's results longer than idle still continues (#2672)", async () => {
  NATIVE_LIMITS.idle = 120
  const a = await agent(), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  expect(first.status).toBe(200)
  await new Promise((r) => setTimeout(r, 400))
  const owner = [...nativeSessions.entries][0]
  expect(owner.error).toBeUndefined()
  const next = continueWith(chat, first.body, ["after a long tool"])
  const second = await a.ask(account, next)
  expect(second.status).toBe(200)
  expect(second.diagnostic).toMatch(/^same-run/)
  expect(a.runs).toHaveLength(1)
})

test("native: a continued Run that goes quiet after the caller's results ends within idle (#2672)", async () => {
  NATIVE_LIMITS.idle = 150
  const a = await agent({ finalAfterFirst: true, stallFinal: true }), account = auth(), chat = initial()
  const first = await a.ask(account, chat)
  expect(first.status).toBe(200)
  expect(first.diagnostic).toMatch(/^same-run/)
  const second = await a.ask(account, continueWith(chat, first.body, ["after the tool"]))
  expect(second.status).toBe(502)
  expect(second.body.error.message).toContain("Cursor went quiet: no message for")
  expect(a.runs).toHaveLength(1)
})

// yetone/magpie#9584: each reply's usage tells magpie how many of Cursor's own
// web_search_tool_call (18) calls completed in that reply, as magpie_searches,
// omitting web_fetch_tool_call (37) and omitting the field when zero.
const streamUsageOf = async (response) => {
  const sse = await sseOf(response)
  const chunks = sse.split("\n\n").filter((s) => s.startsWith("data: {")).map((s) => JSON.parse(s.slice(6)))
  return chunks.findLast((c) => c.usage)?.usage
}

for (const path of ["native", "stateless"]) {
  for (const stream of [false, true]) {
    const mode = stream ? "stream" : "whole"
    test(`${path} (${mode}): magpie_searches counts completed web_search_tool_call (18), excludes web_fetch_tool_call (37), and omits zero (#9584)`, async () => {
      if (path === "stateless") NATIVE_LIMITS.perProcess = 0
      const input = { magpie: { chatSearches: true, option: () => false } }

      // 1 search -> magpie_searches: 1
      const a1 = await agent(searchFixture("one"))
      const r1 = await a1.ask(auth(), initial({ stream, web_search_options: {} }), { input })
      const u1 = stream ? await streamUsageOf(r1) : r1.body.usage
      expect(u1.magpie_searches).toBe(1)

      // 2 searches (one with started (2) and step boundary) + 1 fetch (37) -> magpie_searches: 2
      const a2 = await agent({
        search: {
          calls: [
            { id: "ws1", toolKind: 18, started: true, endStep: true },
            { id: "wf1", toolKind: 37, query: 9, started: true },
            { id: "ws2", toolKind: 18 },
          ],
        },
      })
      const r2 = await a2.ask(auth(), initial({ stream, web_search_options: {} }), { input })
      const u2 = stream ? await streamUsageOf(r2) : r2.body.usage
      expect(u2.magpie_searches).toBe(2)

      // 1 fetch (37) only -> magpie_searches omitted
      const af = await agent(searchFixture("fetch-only", { toolKind: 37, query: 9 }))
      const rf = await af.ask(auth(), initial({ stream, web_search_options: {} }), { input })
      const uf = stream ? await streamUsageOf(rf) : rf.body.usage
      expect("magpie_searches" in uf).toBe(false)

      // 0 searches -> magpie_searches omitted
      const a0 = await agent({ finalOnly: true })
      const r0 = await a0.ask(auth(), initial({ stream, web_search_options: {} }), { input })
      const u0 = stream ? await streamUsageOf(r0) : r0.body.usage
      expect("magpie_searches" in u0).toBe(false)
    })
  }
}

for (const accounting of ["counted", "pending", "estimated"]) {
  test(`native (${accounting}): a search in a tool handoff is reported once on that segment, omitted on continuation and replay (#9584)`, async () => {
    NATIVE_LIMITS.usageWait = 30
    const estimate = accounting === "estimated"
    const input = { magpie: { chatSearches: true, option: (id, key) => id === "cursor" && key === "estimate_tool_steps" && estimate } }
    const a = await agent({
      finalAfterFirst: true,
      ownCounts: accounting === "counted" ? [ownCounts[0], ownCounts[2]] : [null, ownCounts[2]],
      search: {
        thenTool: true,
        calls: [
          { id: "ws1", toolKind: 18, started: true },
          { id: "wf1", toolKind: 37, query: 9 },
        ],
      },
    })
    const account = auth(), chat = initial({ web_search_options: {} })
    const first = await a.ask(account, chat, { input })
    expect(first.status).toBe(200)
    expect(choice(first).finish_reason).toBe("tool_calls")
    expect(first.body.usage.magpie_searches).toBe(1)

    const next = continueWith(chat, first.body, ["tool-done"])
    const second = await a.ask(account, next, { input })
    expect(second.status).toBe(200)
    expect("magpie_searches" in second.body.usage).toBe(false)

    // identical replay of the completed continuation omits magpie_searches too
    const replay = await a.ask(account, next, { input })
    expect(replay.status).toBe(200)
    expect(replay.body.usage.magpie_native).toEqual({ accounting: "replayed" })
    expect("magpie_searches" in replay.body.usage).toBe(false)
  })
}

for (const estimate of [false, true]) {
  test(`stateless (estimate=${estimate}): a search before a client tool call is reported on that step's usage (#9584)`, async () => {
    Object.assign(NATIVE_LIMITS, { perProcess: 0, usageWait: 20 })
    const input = { magpie: { chatSearches: true, option: (id, key) => id === "cursor" && key === "estimate_tool_steps" && estimate } }
    const a = await agent({
      search: {
        thenTool: true,
        calls: [
          { id: "ws1", toolKind: 18, started: true, endStep: true },
          { id: "wf1", toolKind: 37, query: 9 },
        ],
      },
    })
    const first = await a.ask(auth(), initial({ web_search_options: {} }), { input })
    expect(first.status).toBe(200)
    expect(choice(first).finish_reason).toBe("tool_calls")
    expect(first.body.usage.magpie_searches).toBe(1)
  })
}

for (const path of ["native", "stateless"]) {
  for (const stream of [false, true]) {
    const mode = stream ? "stream" : "whole"
    test(`${path} (${mode}): a search query rejected for missing arguments is not counted in magpie_searches (#9584)`, async () => {
      if (path === "stateless") NATIVE_LIMITS.perProcess = 0
      const input = { magpie: { chatSearches: true, option: () => false } }

      // 1 search rejected for missing arguments -> answered rejected, completed by Cursor, magpie_searches omitted
      const aRej = await agent({
        search: {
          calls: [{ id: "ws_empty", toolKind: 18, started: true, noArgs: true }],
        },
      })
      const rRej = await aRej.ask(auth(), initial({ stream, web_search_options: {} }), { input })
      const uRej = stream ? await streamUsageOf(rRej) : rRej.body.usage
      expect(aRej.answers).toHaveLength(1)
      expect(readWire(nest(aRej.answers[0], 2)).map((f) => f.no)).toEqual([2])
      expect(nest(nest(nest(aRej.answers[0], 2), 2), 1).toString()).toBe("Missing web search arguments")
      expect("magpie_searches" in uRej).toBe(false)

      // 1 rejected search + 1 rejected fetch + 1 approved search in the same step -> magpie_searches: 1
      const aMix = await agent({
        search: {
          calls: [
            { id: "ws_bad", toolKind: 18, started: true, noArgs: true },
            { id: "wf_bad", toolKind: 37, query: 9, started: true, noArgs: true },
            { id: "ws_good", toolKind: 18, started: true },
          ],
        },
      })
      const rMix = await aMix.ask(auth(), initial({ stream, web_search_options: {} }), { input })
      const uMix = stream ? await streamUsageOf(rMix) : rMix.body.usage
      expect(aMix.answers).toHaveLength(3)
      expect(readWire(nest(aMix.answers[0], 2)).map((f) => f.no)).toEqual([2])
      expect(readWire(nest(aMix.answers[1], 9)).map((f) => f.no)).toEqual([2])
      expect(readWire(nest(aMix.answers[2], 2)).map((f) => f.no)).toEqual([1])
      expect(uMix.magpie_searches).toBe(1)
    })
  }
}

// Cursor search cards (magpie_search): emitted only when the host advertises
// input.magpie.searchCards === true, as choices: [] SSE chunks before text.
const streamChunksOf = async (response) => {
  const sse = await sseOf(response)
  return {
    raw: sse,
    chunks: sse.split("\n\n").filter((s) => s.startsWith("data: {")).map((s) => JSON.parse(s.slice(6))),
  }
}

for (const path of ["native", "stateless"]) {
  test(`${path}: searchCards emits magpie_search chunks before text with query, filtered hits, and 150-char cited_text`, async () => {
    if (path === "stateless") NATIVE_LIMITS.perProcess = 0
    const input = { magpie: { chatSearches: true, searchCards: true, option: () => false } }
    const longSnippet = "S".repeat(180)
    const a = await agent({
      search: {
        calls: [
          {
            id: "ws1",
            term: "go 1.25",
            started: true,
            endStep: true,
            refs: [
              { title: "Go 1.25", url: "https://go.dev/doc/go1.25", chunk: "  " + longSnippet + "  " },
              { title: "Missing URL", url: "", chunk: "ignored" },
              { title: "No Chunk", url: "https://go.dev/dl/" },
            ],
          },
          { id: "wf1", toolKind: 37, query: 9, started: true },
          { id: "ws2", term: "no hits query", omitPartialArgs: true, omitCompletedArgs: true, refs: [] },
        ],
      },
    })
    const res = await a.ask(auth(), initial({ stream: true, web_search_options: {} }), { input })
    const { chunks } = await streamChunksOf(res)
    const searchIdx = chunks.map((c, i) => (c.magpie_search ? i : -1)).filter((i) => i >= 0)
    const textIdx = chunks.findIndex((c) => c.choices?.[0]?.delta?.content)
    expect(searchIdx).toHaveLength(2)
    expect(textIdx).toBeGreaterThan(searchIdx[1])
    expect(searchIdx[0]).toBeGreaterThan(0) // after initial assistant role chunk
    expect(chunks[searchIdx[0]].choices).toEqual([])
    expect(chunks[searchIdx[0]].magpie_search).toEqual({
      query: "go 1.25",
      hits: [
        { title: "Go 1.25", url: "https://go.dev/doc/go1.25", cited_text: "S".repeat(150) },
        { title: "No Chunk", url: "https://go.dev/dl/" },
      ],
    })
    expect("cited_text" in chunks[searchIdx[0]].magpie_search.hits[1]).toBe(false)
    expect(chunks[searchIdx[1]].choices).toEqual([])
    expect(chunks[searchIdx[1]].magpie_search).toEqual({ query: "no hits query", hits: [] })
    expect(chunks.findLast((c) => c.usage)?.usage.magpie_searches).toBe(2)

    // Non-streaming omits magpie_search even when searchCards is true
    const aWhole = await agent({
      search: { calls: [{ id: "ws1", term: "whole", refs: [{ title: "W", url: "https://w.invalid", chunk: "snip" }] }] },
    })
    const rWhole = await aWhole.ask(auth(), initial({ stream: false, web_search_options: {} }), { input })
    expect("magpie_search" in rWhole.body).toBe(false)
    expect(rWhole.body.usage.magpie_searches).toBe(1)

    // No searches and fetch-only emit no magpie_search
    const aNone = await agent({ finalOnly: true })
    const rNone = await aNone.ask(auth(), initial({ stream: true, web_search_options: {} }), { input })
    expect((await streamChunksOf(rNone)).chunks.some((c) => "magpie_search" in c)).toBe(false)

    const aFetch = await agent(searchFixture("fetch-only", { toolKind: 37, query: 9 }))
    const rFetch = await aFetch.ask(auth(), initial({ stream: true, web_search_options: {} }), { input })
    expect((await streamChunksOf(rFetch)).chunks.some((c) => "magpie_search" in c)).toBe(false)
  })

  test(`${path}: WebSearchResult.error and rejected emit no magpie_search and do not count in magpie_searches`, async () => {
    if (path === "stateless") NATIVE_LIMITS.perProcess = 0
    const input = { magpie: { chatSearches: true, searchCards: true, option: () => false } }
    const a = await agent({
      search: {
        calls: [
          { id: "ws_err", term: "err query", started: true, resultError: "search backend failed" },
          { id: "ws_rej", term: "rej query", started: true, resultRejected: "blocked" },
        ],
      },
    })
    for (const stream of [true, false]) {
      const aCase = stream ? a : await agent({
        search: {
          calls: [
            { id: "ws_err", term: "err query", started: true, resultError: "search backend failed" },
            { id: "ws_rej", term: "rej query", started: true, resultRejected: "blocked" },
          ],
        },
      })
      const res = await aCase.ask(auth(), initial({ stream, web_search_options: {} }), { input })
      if (stream) {
        const { chunks } = await streamChunksOf(res)
        expect(chunks.some((c) => "magpie_search" in c)).toBe(false)
        expect("magpie_searches" in chunks.findLast((c) => c.usage).usage).toBe(false)
      } else {
        expect("magpie_searches" in res.body.usage).toBe(false)
      }
    }

    // Omitted result (resultKind === 0) still counts and emits card with query + empty hits
    const aOmit = await agent({
      search: { calls: [{ id: "ws_omit", term: "legacy shape", started: true, omitResult: true }] },
    })
    const rOmit = await aOmit.ask(auth(), initial({ stream: true, web_search_options: {} }), { input })
    const omitOut = await streamChunksOf(rOmit)
    expect(omitOut.chunks.filter((c) => c.magpie_search).map((c) => c.magpie_search)).toEqual([{ query: "legacy shape", hits: [] }])
    expect(omitOut.chunks.findLast((c) => c.usage).usage.magpie_searches).toBe(1)
  })

  test(`${path}: without searchCards capability (old magpie) and via opencode.mjs, output emits no magpie_search and matches 0.2.80 byte-for-byte`, async () => {
    if (path === "stateless") NATIVE_LIMITS.perProcess = 0
    const oldInput = { magpie: { chatSearches: true, option: () => false } }
    const fixture = {
      search: {
        calls: [
          {
            id: "ws1",
            term: "go 1.25",
            started: true,
            refs: [{ title: "Go 1.25", url: "https://go.dev/doc/go1.25", chunk: "snippet" }],
          },
        ],
      },
    }
    const aOld = await agent(fixture)
    const rOld = await aOld.ask(auth(), initial({ stream: true, web_search_options: {} }), { input: oldInput })
    const { raw, chunks } = await streamChunksOf(rOld)
    expect(chunks.some((c) => "magpie_search" in c)).toBe(false)
    expect(chunks.some((c) => Array.isArray(c.choices) && c.choices.length === 0)).toBe(false)
    // Exact 0.2.80 SSE shape: role chunk, text chunk, final stop+usage chunk, [DONE]
    const norm = raw.replace(/"id":"chatcmpl-[0-9a-f]{24}","object":"chat\.completion\.chunk","created":\d+/g, '"id":"CID","object":"chat.completion.chunk","created":0')
    expect(norm).toBe(
      `data: {"id":"CID","object":"chat.completion.chunk","created":0,"model":"fixture-model","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n` +
      `data: {"id":"CID","object":"chat.completion.chunk","created":0,"model":"fixture-model","choices":[{"index":0,"delta":{"reasoning_content":"native planning one"},"finish_reason":null}]}\n\n` +
      `data: {"id":"CID","object":"chat.completion.chunk","created":0,"model":"fixture-model","choices":[{"index":0,"delta":{"content":"searched answer"},"finish_reason":null}]}\n\n` +
      `data: {"id":"CID","object":"chat.completion.chunk","created":0,"model":"fixture-model","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":3,"total_tokens":8,"prompt_tokens_details":{"cached_tokens":0,"cache_write_tokens":0},"magpie_searches":1}}\n\n` +
      `data: [DONE]\n\n`,
    )

    // Via opencode.mjs entrypoint (no input.magpie): never emits magpie_search even if Cursor completes a search without querying
    const aOpenCode = await agent({
      search: {
        calls: [
          {
            id: "ws1",
            term: "opencode search",
            noQuery: true,
            refs: [{ title: "OC", url: "https://oc.invalid", chunk: "snip" }],
          },
        ],
      },
    })
    const rOpenCode = await aOpenCode.ask(auth(), initial({ stream: true }), { input: undefined, pluginFn: OpenCodeCursorAuthPlugin })
    const ocOut = await streamChunksOf(rOpenCode)
    expect(ocOut.chunks.some((c) => "magpie_search" in c)).toBe(false)
    expect(ocOut.chunks.some((c) => Array.isArray(c.choices) && c.choices.length === 0)).toBe(false)
  })

  test(`${path}: searchCards extracts sources from real captured completed-*.b64 frames (#9732)`, async () => {
    if (path === "stateless") NATIVE_LIMITS.perProcess = 0
    const fixtureDir = join(import.meta.dir, "fixtures", "web-search")
    const loadCompleted = (n) => {
      const rawCompleted = Buffer.from(readFileSync(join(fixtureDir, `completed-${n}.b64`), "utf8").trim(), "base64")
      const id = string(rawCompleted, 1)
      return { id, rawCompleted }
    }
    const c1 = loadCompleted(1)
    const c2 = loadCompleted(2)
    const input = { magpie: { chatSearches: true, searchCards: true, option: () => false } }
    const a = await agent({
      search: {
        calls: [
          { id: c1.id, term: "Go programming language latest stable version", started: true, endStep: true, rawCompleted: c1.rawCompleted },
          { id: c2.id, term: "Go language latest stable version", started: true, rawCompleted: c2.rawCompleted },
        ],
      },
    })
    const res = await a.ask(auth(), initial({ stream: true, web_search_options: {} }), { input })
    expect(res.status).toBe(200)
    const { chunks } = await streamChunksOf(res)
    const cards = chunks.filter((c) => c.magpie_search).map((c) => c.magpie_search)
    const searchIdx = chunks.map((c, i) => (c.magpie_search ? i : -1)).filter((i) => i >= 0)
    const textIdx = chunks.findIndex((c) => c.choices?.[0]?.delta?.content)
    expect(cards).toHaveLength(2)
    expect(textIdx).toBeGreaterThan(searchIdx[1])

    // Card 1 (completed-1.b64)
    expect(cards[0].query).toBe("Go programming language latest stable version")
    expect(cards[0].hits.map((h) => [h.title, h.url])).toEqual([
      ["All releases - The Go Programming Language", "https://go.dev/dl/"],
      ["Release History - The Go Programming Language", "https://go.dev/doc/devel/release"],
      ["Tags · golang/go · GitHub", "https://github.com/golang/go/tags"],
      ["Go | endoflife.date", "https://endoflife.date/go"],
      ["What is the latest Go version? (as of 2026-12-10) | LatestN", "https://latestn.com/version/go"],
    ])
    expect(cards[0].hits[0].cited_text.startsWith("# All releases ... ## Featured downloads Microsoft WindowsWindows 10 o")).toBe(true)
    expect(cards[0].hits[3].cited_text.startsWith("# Go 📅 Last updated on 09 December 2026 🤖 | Release | Released | Sup")).toBe(true)
    for (const h of cards[0].hits) expect(Array.from(h.cited_text).length).toBe(150)

    // Card 2 (completed-2.b64): bracketed title and empty title -> hostname
    expect(cards[1].query).toBe("Go language latest stable version")
    expect(cards[1].hits.map((h) => [h.title, h.url])).toEqual([
      ["All releases - The Go Programming Language", "https://go.dev/dl/"],
      ["[security] Go 1.27.5 and Go 1.26.12 are released", "https://groups.google.com/g/golang-announce/c/m-SiZ8ZdQyI/m/aUSQXs10AQAJ"],
      ["Release History - The Go Programming Language", "https://go.dev/doc/devel/release"],
      ["Tags · golang/go · GitHub", "https://github.com/golang/go/tags"],
      ["endoflife.date", "https://endoflife.date/api/v1/products/go/"],
    ])
    expect(cards[1].hits[1].cited_text.startsWith("[security] Go 1.27.5 and Go 1.26.12 are released [security] Go 1.27.5 ")).toBe(true)
    expect(cards[1].hits[4].cited_text.startsWith("schema_version: 1.2.1 generated_at: 2026-12-10T15:17:33+00:00 last_mod")).toBe(true)
    for (const h of cards[1].hits) expect(Array.from(h.cited_text).length).toBe(150)

    // Search billing count stays 1 per completed search (2 searches, 10 hits total -> magpie_searches: 2)
    expect(chunks.findLast((c) => c.usage)?.usage.magpie_searches).toBe(2)
  })
}

test("native: replay of a cached search segment skips magpie_search and magpie_searches", async () => {
  const input = { magpie: { chatSearches: true, searchCards: true, option: () => false } }
  const a = await agent({
    finalAfterFirst: true,
    searchAfterTool: {
      id: "ws_cached",
      term: "cached query",
      refs: [{ title: "Cached", url: "https://cached.invalid", chunk: "snip" }],
    },
  })
  const account = auth(), chat = initial({ web_search_options: {} })
  const first = await a.ask(account, chat, { input })
  expect(first.status).toBe(200)
  expect(choice(first).finish_reason).toBe("tool_calls")

  // Continuation segment runs a search and emits magpie_search + magpie_searches
  const next = { ...continueWith(chat, first.body, ["tool-done"]), stream: true }
  const second = await a.ask(account, next, { input })
  const secondOut = await streamChunksOf(second)
  expect(secondOut.chunks.filter((c) => c.magpie_search).map((c) => c.magpie_search)).toEqual([
    { query: "cached query", hits: [{ title: "Cached", url: "https://cached.invalid", cited_text: "snip" }] },
  ])
  expect(secondOut.chunks.findLast((c) => c.usage)?.usage.magpie_searches).toBe(1)

  // Replaying the exact same continuation streams the cached segment without magpie_search or magpie_searches
  const replay = await a.ask(account, next, { input })
  const replayOut = await streamChunksOf(replay)
  expect(replayOut.chunks.some((c) => "magpie_search" in c)).toBe(false)
  const replayUsage = replayOut.chunks.findLast((c) => c.usage)?.usage
  expect(replayUsage?.magpie_native).toEqual({ accounting: "replayed" })
  expect("magpie_searches" in replayUsage).toBe(false)
})

test("native: a non-search tool's malformed tool_call_completed (3) ToolCall is never parsed and does not 502", async () => {
  const badToolCall = Buffer.from([0x0b]) // field 1, wire type 3 (invalid protobuf)
  const input = { magpie: { chatSearches: true, searchCards: true, option: () => false } }
  const aBase = await agent({ finalOnly: true })
  const rBase = await aBase.ask(auth(), initial({ stream: true }), { input })
  const baseNorm = (await streamChunksOf(rBase)).raw.replace(/"id":"chatcmpl-[0-9a-f]{24}","object":"chat\.completion\.chunk","created":\d+/g, '"id":"CID","object":"chat.completion.chunk","created":0')

  const aBad = await agent({
    finalOnly: true,
    afterThinking: [
      update(7, message(text(1, "read1"), bin(2, bin(1, text(1, "a.txt"))))),
      update(2, message(text(1, "read1"), bin(2, bin(1, text(1, "a.txt"))))),
      update(3, message(text(1, "read1"), bin(2, badToolCall))),
    ],
  })
  const rBad = await aBad.ask(auth(), initial({ stream: true }), { input })
  expect(rBad.status).toBe(200)
  const badOut = await streamChunksOf(rBad)
  expect(badOut.chunks.some((c) => c.error || "magpie_search" in c)).toBe(false)
  const badNorm = badOut.raw.replace(/"id":"chatcmpl-[0-9a-f]{24}","object":"chat\.completion\.chunk","created":\d+/g, '"id":"CID","object":"chat.completion.chunk","created":0')
  expect(badNorm).toBe(baseNorm)
})

test("native: a search's malformed tool_call_completed (3) ToolCall still counts 1 without 502 and falls back to searchTerms", async () => {
  const input = { magpie: { chatSearches: true, searchCards: true, option: () => false } }

  // With searchTerms known from partial/InteractionQuery -> counts 1, emits {query, hits: []}, no 502
  const aWithTerm = await agent({
    search: {
      calls: [
        { id: "ws_bad1", term: "known query", started: true, badCompletedToolCall: true },
      ],
    },
  })
  const rWithTerm = await aWithTerm.ask(auth(), initial({ stream: true, web_search_options: {} }), { input })
  expect(rWithTerm.status).toBe(200)
  const outWithTerm = await streamChunksOf(rWithTerm)
  expect(outWithTerm.chunks.some((c) => c.error)).toBe(false)
  expect(outWithTerm.chunks.filter((c) => c.magpie_search).map((c) => c.magpie_search)).toEqual([
    { query: "known query", hits: [] },
  ])
  expect(outWithTerm.chunks.findLast((c) => c.usage)?.usage.magpie_searches).toBe(1)

  // Without searchTerms (no args on partial/started/query) -> counts 1, emits no card, no 502
  const aNoTerm = await agent({
    search: {
      calls: [
        { id: "ws_bad2", started: true, omitPartialArgs: true, noQuery: true, badCompletedToolCall: true },
      ],
    },
  })
  const rNoTerm = await aNoTerm.ask(auth(), initial({ stream: true, web_search_options: {} }), { input })
  expect(rNoTerm.status).toBe(200)
  const outNoTerm = await streamChunksOf(rNoTerm)
  expect(outNoTerm.chunks.some((c) => c.error)).toBe(false)
  expect(outNoTerm.chunks.some((c) => "magpie_search" in c)).toBe(false)
  expect(outNoTerm.chunks.findLast((c) => c.usage)?.usage.magpie_searches).toBe(1)
})
