import { afterAll, beforeAll, describe, expect, test, setDefaultTimeout } from "bun:test"
import { Database } from "bun:sqlite"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import zlib from "node:zlib"
import { CONTEXT, GO_ON_NOTE, INPUT_BUDGET, MCP_OUTPUT_BUDGET, OUTPUT_FOLLOWS, RECENT_MEDIA, RECENT_MEDIA_BYTES, IMAGE_FOLLOWS, overMcpBudget, queuedCount, steerMessages, steerOf, heldFrom, offeredOf, textCalls, unlistedModel, agyEnv, askingApproval, waitingOnUser, promptKind, startupNotice, choicesOf, questionsOf, questionText, answersOf, optionFor, saysYes, declinedNote, disabledNotice, noticeFailure, logQuotaFailure, resetSeconds, eligibilityFailure, eligibilityText, contextOf, continued, seedSteps, answerOf, lettersOf, finalOf, attached, attachmentPaste, attachmentPastes, PASTE_LINES, keyless, textPastes, typable, bareText, carriedOn, changedInstructions, chatKey, dropKept, droppedBlocks, evictedKeys, findParkedByCall, hold, keptReplies, keptRows, matchesReply, matchesRows, movedBlocks, matchFields, matchRecord, normalizeCallIds, sameArgs, sameTextUpToMasking, saveKept, systemChange, closeSpares, handle, homeOfAuth, mcpConfig, modelEntry, modelSwapOf, namesModel, modelUnserved, modelFailureOf, modelFetchFailed, noToolsHelper, magpieHelper, oldMagpie, maxParked, park, parkTimeout, pauseAfter, parkWait, finalGrace, parseModels, pastedPaths, promptOf, screenTail, settled, settleHome, storedEmail, sweepHome, accountsDir, takeParked, tokenFile, turnOf, turnTimeout, writeMedia } from "./index.mjs"
import { RETRIED, callsAfter, lastStep, liveReply, liveText, modelStepStatus, replyOf, stepOf } from "./live.mjs"
import { agyModelOf, effortOf, foldModels } from "./efforts.mjs"
import { chunks, EXPERIMENTS, EXPERIMENTS_FAILED, experimented, pruneSummaryStore, pruneSummaryStoreOffThread, resumed, workspaceUri, writeConversation } from "./seed.mjs"
import { putBack, stageSnapshot, takeSnapshot } from "./snapshot.mjs"

// these start processes, which take longer than bun's 5 s on a busy machine
setDefaultTimeout(30_000)

// a turn's spare agy (the next request's) is left only where a test asks
// for it: the others count what each start was given
process.env.AGY_TUI_SPARES = "0"

const withEnv = (vars, f) => {
  const previous = Object.fromEntries(Object.keys(vars).map((name) => [name, process.env[name]]))
  try {
    for (const [name, value] of Object.entries(vars)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    return f()
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
}

test("a model step's deadline defaults to 15 minutes, and a tool's wait to an hour", () => {
  withEnv({ AGY_TUI_TURN_TIMEOUT_MS: undefined, AGY_TUI_PARK_TIMEOUT_MS: undefined, AGY_TUI_MAX_PARKED: undefined }, () => {
    expect(turnTimeout()).toBe(15 * 60_000)
    // a sub-agent's task past 15 minutes keeps its conversation, and its cache
    expect(parkTimeout()).toBe(60 * 60_000)
    expect(maxParked()).toBe(32)
  })
  for (const v of ["", "0", "-1", "1.5", "x"]) withEnv({ AGY_TUI_MAX_PARKED: v }, () => expect(maxParked()).toBe(32))
  withEnv({ AGY_TUI_MAX_PARKED: "4" }, () => expect(maxParked()).toBe(4))
})

// agy waiting on a call's result redraws its spinner (~2% of a core, and
// ~0.6% for tui-helper reading it) for as long as the result takes: a
// parked turn holds it stopped once it has waited AGY_TUI_PAUSE_AFTER_MS,
// and a turn answered or closed before then is never held
test("a parked turn holds its agy stopped after AGY_TUI_PAUSE_AFTER_MS, unless it was taken before", async () => {
  for (const v of ["", "-1", "x"]) withEnv({ AGY_TUI_PAUSE_AFTER_MS: v }, () => expect(pauseAfter()).toBe(5000))
  withEnv({ AGY_TUI_PAUSE_AFTER_MS: "0" }, () => expect(pauseAfter()).toBe(0))
  const paused = []
  const makeTurn = (name) => ({ home: "/tmp/h", scope: "hold", close() {}, pause() { paused.push(name) } })
  const waiting = makeTurn("waiting")
  const answered = makeTurn("answered")
  const never = makeTurn("never")
  try {
    withEnv({ AGY_TUI_PAUSE_AFTER_MS: "30", AGY_TUI_PARK_TIMEOUT_MS: "60000" }, () => {
      park([{ id: "h1" }], waiting)
      park([{ id: "h2" }], answered)
    })
    withEnv({ AGY_TUI_PAUSE_AFTER_MS: "0", AGY_TUI_PARK_TIMEOUT_MS: "60000" }, () => park([{ id: "h3" }], never))
    takeParked(answered.parkedKey)
    await new Promise((r) => setTimeout(r, 150))
    expect(paused).toEqual(["waiting"])
  } finally {
    for (const t of [waiting, answered, never]) if (t.parkedKey) takeParked(t.parkedKey)
  }
})

// plugins#2281 (ghostg00's test): a turn parks only once its step is
// generated, so a full table or a retry's stale wait never fails it
test("at AGY_TUI_MAX_PARKED, park closes the oldest waiting turn, and a stale wait for the same call is replaced, instead of a 503", () => {
  const closed = []
  const makeTurn = (name) => ({ home: "/tmp/h", scope: "s", close() { closed.push(name) } })
  withEnv({ AGY_TUI_MAX_PARKED: "2", AGY_TUI_PARK_TIMEOUT_MS: "60000" }, () => {
    const t1 = makeTurn("t1")
    const t2 = makeTurn("t2")
    const t3 = makeTurn("t3")
    const t2dup = makeTurn("t2dup")
    try {
      park([{ id: "c1" }], t1)
      park([{ id: "c2" }], t2)
      // at the cap: the oldest (t1) goes
      park([{ id: "c3" }], t3)
      expect(closed).toEqual(["t1"])
      expect(t1.parkedKey).toBeUndefined()
      expect(t2.parkedKey).toBeDefined()
      expect(t3.parkedKey).toBeDefined()
      // the same call parked again takes the stale wait's place
      park([{ id: "c2" }], t2dup)
      expect(closed).toEqual(["t1", "t2"])
      expect(t2dup.parkedKey).toBeDefined()
      expect(t3.parkedKey).toBeDefined()
      // a turn parked again under its own key is never closed by it
      park([{ id: "c3" }], t3)
      expect(closed).toEqual(["t1", "t2"])
      expect(t3.parkedKey).toBeDefined()
    } finally {
      for (const t of [t1, t2, t3, t2dup]) {
        if (t.parkedKey) takeParked(t.parkedKey)
      }
    }
  })
})

// plugins#2690: Claude Code ends a sub-agent on a StructuredOutput that
// passes its schema and never sends its result, so a turn parked on it
// waits the grace, not the hour; one that fails the schema gets its result
// at once and resumes within it
test("a turn parked only on StructuredOutput ends after AGY_TUI_FINAL_GRACE_MS; any other call keeps the park timeout", async () => {
  withEnv({ AGY_TUI_FINAL_GRACE_MS: undefined, AGY_TUI_PARK_TIMEOUT_MS: undefined }, () => {
    expect(finalGrace()).toBe(30_000)
    expect(parkWait([{ id: "a", name: "StructuredOutput" }])).toBe(30_000)
    expect(parkWait([{ id: "a", name: "StructuredOutput" }, { id: "b", name: "StructuredOutput" }])).toBe(30_000)
    expect(parkWait([{ id: "a", name: "Read" }])).toBe(parkTimeout())
    expect(parkWait([{ id: "a", name: "StructuredOutput" }, { id: "b", name: "Read" }])).toBe(parkTimeout())
    expect(parkWait([{ id: "a", name: "structuredoutput" }])).toBe(parkTimeout())
    expect(parkWait([])).toBe(parkTimeout())
  })
  for (const v of ["", "0", "-1", "x"]) withEnv({ AGY_TUI_FINAL_GRACE_MS: v }, () => expect(finalGrace()).toBe(30_000))
  // never longer than the park timeout itself
  withEnv({ AGY_TUI_FINAL_GRACE_MS: "90000", AGY_TUI_PARK_TIMEOUT_MS: "60000" }, () => expect(parkWait([{ id: "a", name: "StructuredOutput" }])).toBe(60_000))

  const closed = []
  const makeTurn = (name) => ({ home: "/tmp/h2690", scope: "s", close() { closed.push(name) } })
  const final = makeTurn("final")
  const other = makeTurn("other")
  const resumed = makeTurn("resumed")
  try {
    withEnv({ AGY_TUI_FINAL_GRACE_MS: "50", AGY_TUI_PARK_TIMEOUT_MS: "60000" }, () => {
      park([{ id: "so1", name: "StructuredOutput" }], final)
      park([{ id: "r1", name: "Read" }], other)
      park([{ id: "so2", name: "StructuredOutput" }], resumed)
    })
    // a schema error's result comes at once: the turn is taken before its grace ends
    const p = takeParked(resumed.parkedKey)
    expect(p?.turn).toBe(resumed)
    const deadline = Date.now() + 3_000
    while (final.parkedKey !== undefined && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10))
    expect(final.parkedKey).toBeUndefined()
    expect(closed).toEqual(["final"])
    // the other call still waits, and the resumed turn was never closed by its timer
    await new Promise((r) => setTimeout(r, 100))
    expect(other.parkedKey).toBeDefined()
    expect(closed).toEqual(["final"])
  } finally {
    for (const t of [final, other, resumed]) if (t.parkedKey) takeParked(t.parkedKey)
  }
})

test("findParkedByCall resumes unnamed Gemini tool calls with rotated synthetic ids, enforces isolation and refuses ambiguity", () => {
  const mkTurn = (home, scope, messages) => ({ home, scope, messages, ended: false, close() {} })
  const base = [{ role: "system", content: "Be brief." }, { role: "user", content: "read a and b" }]
  const t1 = mkTurn("/tmp/h1", "s1", [
    ...base,
    { role: "assistant", content: null, tool_calls: [{ id: "call_old_0", type: "function", function: { name: "read", arguments: '{"path":"a.txt"}' } }] },
    { role: "tool", tool_call_id: "call_old_0", content: "A" },
  ])
  const tOtherScope = mkTurn("/tmp/h1", "s2", t1.messages)
  try {
    park([
      { id: "call_mcp_1", name: "read", arguments: { path: "b.txt" } },
      { id: "call_mcp_2", name: "read", arguments: { path: "c.txt" } },
    ], t1)
    park([{ id: "call_other", name: "read", arguments: { path: "b.txt" } }], tOtherScope)

    // Gateway re-randomized BOTH the historical call id (call_old_0 -> call_rand_0)
    // and the new pending call ids (call_mcp_1/2 -> call_rand_1/2), and results arrived out of order.
    const nextMsgs = [
      ...base,
      { role: "assistant", content: null, tool_calls: [{ id: "call_rand_0", type: "function", function: { name: "read", arguments: '{"path":"a.txt"}' } }] },
      { role: "tool", tool_call_id: "call_rand_0", content: "A" },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          { id: "call_rand_1", type: "function", function: { name: "read", arguments: '{ "path": "b.txt" }' } },
          { id: "call_rand_2", type: "function", function: { name: "read", arguments: '{"path":"c.txt"}' } },
        ],
      },
      { role: "tool", tool_call_id: "call_rand_2", content: "C" },
      { role: "tool", tool_call_id: "call_rand_1", content: "B" },
    ]
    const results = nextMsgs.slice(-2)
    const found = findParkedByCall("/tmp/h1", "s1", nextMsgs, results)
    expect(found).not.toBeNull()
    expect(found.key).toBe(t1.parkedKey)
    expect(found.idMap.get("call_rand_1")).toBe("call_mcp_1")
    expect(found.idMap.get("call_rand_2")).toBe("call_mcp_2")

    // Different scope or home must not match.
    expect(findParkedByCall("/tmp/h2", "s1", nextMsgs, results)).toBeNull()
    expect(findParkedByCall("/tmp/h1", "s2", nextMsgs, results)).toBeNull()

    // Edited earlier message must not match.
    const edited = nextMsgs.map((m, i) => (i === 1 ? { ...m, content: "read x and y" } : m))
    expect(findParkedByCall("/tmp/h1", "s1", edited, results)).toBeNull()

    // Ambiguous second identical parked turn in the same (home, scope) must refuse to guess.
    const tDup = mkTurn("/tmp/h1", "s1", t1.messages)
    try {
      park([
        { id: "call_mcp_dup_1", name: "read", arguments: { path: "b.txt" } },
        { id: "call_mcp_dup_2", name: "read", arguments: { path: "c.txt" } },
      ], tDup)
      expect(findParkedByCall("/tmp/h1", "s1", nextMsgs, results)).toBeNull()
    } finally {
      if (tDup.parkedKey) takeParked(tDup.parkedKey)
    }
  } finally {
    if (t1.parkedKey) takeParked(t1.parkedKey)
    if (tOtherScope.parkedKey) takeParked(tOtherScope.parkedKey)
  }
})

// plugins#2541 (ghostg00): an id-less Gemini client (Antigravity Desktop)
// behind a gateway that makes its call ids anew every request: a tool's
// result with an image goes as the tool message and a user message after
// it whose note names the call by that id, "[From the result of read_file
// (tool call call_...):]" (magpie's seeLater). The parked turn is still
// found on every turn after, the note's id renamed with its call's.
test("findParkedByCall keeps finding the parked turn across turns whose history has a tool's image under a note naming its rotated call id (plugins#2541)", () => {
  const img = { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } }
  // the chat as the client sends it on request r: call i's id is new each
  // request, in its call, its result and the note beside the image
  const chat = (r, calls) => {
    const id = (i) => `call_r${r}_${i}`
    const out = [{ role: "system", content: "Be brief." }, { role: "user", content: "look at the screenshots" }]
    for (let i = 0; i < calls; i++) {
      out.push({ role: "assistant", content: null, tool_calls: [{ id: id(i), type: "function", function: { name: "read_file", arguments: `{"path":"/tmp/shot${i}.png"}` } }] })
      out.push({ role: "tool", tool_call_id: id(i), content: "[The tool returned an image; it follows in the next message.]" })
      out.push({ role: "user", content: [{ type: "text", text: `[From the result of read_file (tool call ${id(i)}):]` }, img] })
    }
    return out
  }
  const pending = (r, i) => ({ role: "assistant", content: null, tool_calls: [{ id: `call_r${r}_${i}`, type: "function", function: { name: "read_file", arguments: `{"path":"/tmp/shot${i}.png"}` } }] })
  const turns = []
  try {
    for (let r = 1; r <= 4; r++) {
      // agy asked for screenshot r-1 on request r-1's chat, and was parked
      const t = { home: "/tmp/h2541", scope: "ide", messages: chat(r - 1, r - 1), ended: false, close() {} }
      turns.push(t)
      park([{ id: `call_mcp_${r}`, name: "read_file", arguments: { path: `/tmp/shot${r - 1}.png` } }], t)
      // the client sends its result back, every id made anew
      const next = [...chat(r, r - 1), pending(r, r - 1), { role: "tool", tool_call_id: `call_r${r}_${r - 1}`, content: "[The tool returned an image; it follows in the next message.]" }]
      const found = findParkedByCall("/tmp/h2541", "ide", next, next.slice(-1))
      expect(found?.key).toBe(t.parkedKey)
      expect(found.idMap.get(`call_r${r}_${r - 1}`)).toBe(`call_mcp_${r}`)
      takeParked(t.parkedKey)
    }
    // the note scoped to itself: an id written anywhere else in the words,
    // or a note naming a call never made, is the client's own and stays
    const said = (r) => [...chat(r, 1), { role: "user", content: `see call_r${r}_0 and [From the result of read_file (tool call call_none):]` }]
    const [a, b] = [normalizeCallIds(said(1)), normalizeCallIds(said(2))]
    expect(a[4].content[0].text).toBe("[From the result of read_file (tool call #0):]")
    expect(a[5].content).toBe("see call_r1_0 and [From the result of read_file (tool call call_none):]")
    expect(b[5].content).not.toBe(a[5].content)
    // a note without the tool's name, as a string
    const bare = normalizeCallIds([pending(1, 0), { role: "tool", tool_call_id: "call_r1_0", content: "x" }, { role: "user", content: "[From the result of tool call call_r1_0:]\nnext" }])
    expect(bare[2].content).toBe("[From the result of tool call #0:]\nnext")
  } finally {
    for (const t of turns) if (t.parkedKey) takeParked(t.parkedKey)
  }
})

// plugins#2454 (veritaswiki): Amp rewrites every call id to its own TU-...,
// so a parked turn is found by its calls (findParkedByCall). magpie
// declares manage_amp's free-object `parameters` (and artifact's
// `properties`) to a Gemini model as a string of JSON text
// (geminiFreeObjects): agy writes, and is parked with, the text, while Amp
// is given the object read back (freeArgs) and sends that back.
test("findParkedByCall resumes a call whose free-object argument agy wrote as JSON text and the client sends back as the object (#2454)", () => {
  const mkTurn = (home, scope, messages) => ({ home, scope, messages, ended: false, close() {} })
  const base = [{ role: "system", content: "You are Amp." }, { role: "user", content: "save a review prompt and show it" }]
  const status = { id: "TU-01JF0SETSTATUS", type: "function", function: { name: "set_thread_status", arguments: '{"status":"saving the prompt"}' } }
  const history = [
    ...base,
    { role: "assistant", content: null, tool_calls: [status] },
    { role: "tool", tool_call_id: status.id, content: "ok" },
  ]
  const prompt = { name: "review", content: "Review the diff.", tags: ["code", { lang: "go", strict: true }], max: 3 }
  // as agy wrote them: the free objects as JSON text
  const asWritten = [
    { id: "call_mcp_manage", name: "manage_amp", arguments: { topic: "prompts", operation: "set", parameters: JSON.stringify(prompt) } },
    { id: "call_mcp_artifact", name: "artifact", arguments: { title: "Review", items: [{ kind: "card", properties: '{ "rows": [1, 2], "style": {"dense": false} }' }] } },
  ]
  // as Amp sends them back: TU-... ids, the objects read back, another key order
  const asked = (manage, artifact) => [
    ...history,
    {
      role: "assistant",
      content: null,
      tool_calls: [
        { id: "TU-01JF0MANAGEAMP", type: "function", function: { name: "manage_amp", arguments: JSON.stringify(manage) } },
        { id: "TU-01JF0ARTIFACT0", type: "function", function: { name: "artifact", arguments: JSON.stringify(artifact) } },
      ],
    },
    { role: "tool", tool_call_id: "TU-01JF0MANAGEAMP", content: "saved" },
    { role: "tool", tool_call_id: "TU-01JF0ARTIFACT0", content: "shown" },
  ]
  const manage = { parameters: { max: 3, tags: ["code", { strict: true, lang: "go" }], content: "Review the diff.", name: "review" }, operation: "set", topic: "prompts" }
  const artifact = { items: [{ properties: { style: { dense: false }, rows: [1, 2] }, kind: "card" }], title: "Review" }
  const find = (calls, messages) => {
    const t = mkTurn("/tmp/h2454", "amp", history)
    try {
      park(calls, t)
      const found = findParkedByCall("/tmp/h2454", "amp", messages, messages.slice(-2))
      return found && found.key === t.parkedKey ? found : null
    } finally {
      if (t.parkedKey) takeParked(t.parkedKey)
    }
  }
  const found = find(asWritten, asked(manage, artifact))
  expect(found).not.toBeNull()
  expect(found.idMap.get("TU-01JF0MANAGEAMP")).toBe("call_mcp_manage")
  expect(found.idMap.get("TU-01JF0ARTIFACT0")).toBe("call_mcp_artifact")

  // the other way: parked with the object, sent back as its JSON text
  const textBack = {
    ...manage,
    parameters: JSON.stringify(prompt),
  }
  const objectParked = [{ ...asWritten[0], arguments: { topic: "prompts", operation: "set", parameters: prompt } }, asWritten[1]]
  expect(find(objectParked, asked(textBack, artifact))).not.toBeNull()

  // an unconstrained value's JSON text (#9073): a number, and a string with its quotes
  const free = [{ id: "call_mcp_free", name: "manage_amp", arguments: { topic: "prompts", operation: "get", parameters: '"review"', limit: "42" } }, asWritten[1]]
  expect(find(free, asked({ topic: "prompts", operation: "get", parameters: "review", limit: 42 }, artifact))).not.toBeNull()

  // anything else is another call still
  const differs = {
    // a value in the object changed
    value: [{ ...manage, parameters: { ...manage.parameters, max: 4 } }, artifact],
    // nested deeper, changed
    nested: [{ ...manage, parameters: { ...manage.parameters, tags: ["code", { lang: "rust", strict: true }] } }, artifact],
    // a key more
    extraKey: [{ ...manage, parameters: { ...manage.parameters, extra: 1 } }, artifact],
    // a key less
    missingKey: [{ ...manage, parameters: { name: "review" } }, artifact],
    // an array for the object
    array: [{ ...manage, parameters: [prompt] }, artifact],
    // the second call's object, in an array's item, changed
    artifactItem: [manage, { ...artifact, items: [{ kind: "card", properties: { style: { dense: true }, rows: [1, 2] } }] }],
    // another object's text
    otherText: [{ ...manage, parameters: '{"name":"other"}' }, artifact],
  }
  for (const [name, args] of Object.entries(differs)) {
    expect([name, find(asWritten, asked(...args))]).toEqual([name, null])
  }
  // the calls in another order
  const swapped = asked(manage, artifact)
  swapped[swapped.length - 3] = { ...swapped[swapped.length - 3], tool_calls: [...swapped[swapped.length - 3].tool_calls].reverse() }
  expect(find(asWritten, swapped)).toBeNull()
  // text that isn't JSON is no object
  const notJson = [{ ...asWritten[0], arguments: { ...asWritten[0].arguments, parameters: "{name: review}" } }, asWritten[1]]
  expect(find(notJson, asked(manage, artifact))).toBeNull()
  // a JSON string's text is not its object's
  const stringOfText = [{ ...asWritten[0], arguments: { ...asWritten[0].arguments, parameters: JSON.stringify(JSON.stringify(prompt)) } }, asWritten[1]]
  expect(find(stringOfText, asked(manage, artifact))).toBeNull()
})

test("sameArgs: a value as JSON text and as itself are the same at any depth, both ways; nothing else is (#2454)", () => {
  expect(sameArgs({ a: '{"b":[1,{"c":"{\\"d\\":null}"}]}' }, { a: { b: [1, { c: { d: null } }] } })).toBe(true)
  expect(sameArgs({ a: { b: [1, { c: { d: null } }] } }, { a: '{"b":[1,{"c":"{\\"d\\":null}"}]}' })).toBe(true)
  expect(sameArgs({ x: 1, y: [true, null] }, { y: [true, null], x: 1 })).toBe(true)
  expect(sameArgs({ s: '"quoted"' }, { s: "quoted" })).toBe(true)
  expect(sameArgs({ s: "quoted" }, { s: '"quoted"' })).toBe(true)
  expect(sameArgs({ n: " 42 " }, { n: 42 })).toBe(true)
  expect(sameArgs({ a: '{"b":1}' }, { a: { b: 2 } })).toBe(false)
  expect(sameArgs({ a: '{"b":1}' }, { a: '{"b":2}' })).toBe(false)
  expect(sameArgs({ a: "x" }, { a: "y" })).toBe(false)
  expect(sameArgs({ a: "{b:1}" }, { a: { b: 1 } })).toBe(false)
  expect(sameArgs({ a: '[{"b":1}]' }, { a: { 0: { b: 1 } } })).toBe(false)
  expect(sameArgs({ a: [1, 2] }, { a: [1, 2, 3] })).toBe(false)
  expect(sameArgs({ a: 1 }, { a: 1, b: undefined })).toBe(false)
  expect(sameArgs({ a: null }, { a: {} })).toBe(false)
  expect(sameArgs({ a: "null" }, { a: null })).toBe(true)
  expect(sameArgs({ a: "1" }, { a: "2" })).toBe(false)
})

test("a parked turn's history and pending call match with a free object as JSON text on one side and the object on the other (#2454)", async () => {
  const { parkedHistoryCut, parkedPrefixMatches } = await import("./index.mjs")
  const opening = [{ role: "system", content: "You are Amp." }, { role: "user", content: "save two prompts" }]
  const step = (id, parameters, result = "saved") => [
    { role: "assistant", content: null, tool_calls: [{ id, type: "function", function: { name: "manage_amp", arguments: JSON.stringify({ topic: "prompts", operation: "set", parameters }) } }] },
    { role: "tool", tool_call_id: id, content: result },
  ]
  const prompt = { name: "review", content: "Review the diff.", tags: ["code"] }
  const pending = (parameters) => step("TU-01JF0PENDING00", parameters, "done")
  // the history as the parked turn has it, a free object as JSON text; the
  // client's with the object (a gateway that changed how it sends it)
  const kept = [...opening, ...step("TU-01JF0EARLIER00", JSON.stringify(prompt))]
  expect(parkedPrefixMatches(kept, [...opening, ...step("TU-01JF0EARLIER00", prompt), ...pending({ name: "x" })])).toBe(true)
  expect(parkedPrefixMatches(kept, [...opening, ...step("TU-01JF0EARLIER00", { ...prompt, tags: [] }), ...pending({ name: "x" })])).toBe(false)
  // a cut while agy holds more of the generation: the pending call as agy
  // wrote it (JSON text), and as the client sends it (the object)
  const long = [...opening, ...step("TU-01JF0STEP00001", prompt, "x".repeat(400)), ...step("TU-01JF0STEP00002", prompt, "y".repeat(400))]
  const calls = [{ id: "TU-01JF0PENDING00", name: "manage_amp", arguments: { topic: "prompts", operation: "set", parameters: JSON.stringify(prompt) } }]
  const cut = [...opening, { role: "user", content: "[Summary] saved two" }]
  expect(parkedHistoryCut(long, [...cut, ...pending(prompt)], calls)).toBe(true)
  expect(parkedHistoryCut(long, [...cut, ...pending({ ...prompt, name: "other" })], calls)).toBe(false)
})

test("normalizeCallIds preserves pairing across rotated synthetic ids without collapsing unmatched tool ids", () => {
  const a = [
    { role: "assistant", content: null, tool_calls: [{ id: "call_aaa", function: { name: "read", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "call_aaa", content: "ok" },
  ]
  const b = [
    { role: "assistant", content: null, tool_calls: [{ id: "call_bbb", function: { name: "read", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "call_bbb", content: "ok" },
  ]
  const broken = [
    { role: "assistant", content: null, tool_calls: [{ id: "call_bbb", function: { name: "read", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "call_dangling", content: "ok" },
  ]
  expect(chatKey(normalizeCallIds(a))).toBe(chatKey(normalizeCallIds(b)))
  expect(chatKey(normalizeCallIds(a))).not.toBe(chatKey(normalizeCallIds(broken)))
})

test("agy waits for a tool call longer than the turn waits for its result, whatever the wait is set to", () => {
  const MCP = { command: "/fake/magpie", args: ["mcp-helper"] }
  const seconds = () => mcpConfig(MCP, [{ name: "read" }]).mcpServers.tools.timeoutSeconds
  for (const wait of [undefined, String(15 * 60_000), String(3 * 3600_000), String(24 * 3600_000)]) {
    withEnv({ AGY_TUI_PARK_TIMEOUT_MS: wait }, () => {
      expect(seconds() * 1000).toBeGreaterThan(parkTimeout())
    })
  }
})

test("shared mode requires a gateway caller identity even if the client supplies a session", async () => {
  const previous = process.env.AGY_TUI_REQUIRE_CALLER
  process.env.AGY_TUI_REQUIRE_CALLER = "1"
  try {
    const res = await handle(null, "agy-tui://local/chat/completions", {
      headers: { "x-magpie-session": "client-session" },
      body: JSON.stringify({ user: "self-asserted-user" }),
    })
    expect(res.status).toBe(403)
  } finally {
    if (previous === undefined) delete process.env.AGY_TUI_REQUIRE_CALLER
    else process.env.AGY_TUI_REQUIRE_CALLER = previous
  }
})

// a 1x1 PNG, and the same as a data: URL
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64")
const pngURL = `data:image/png;base64,${PNG.toString("base64")}`
// a few bytes standing for an MP4 (agy reads a video's bytes as they are)
// pngOf is a 1×1 PNG of its own colour for each n, so each of many images
// is told from the others where it arrives
// SHOT is a 96×96 PNG of noise, 27 KB, the size of a small screenshot:
// agy 1.5.26 keeps a 1×1 one in a tool's MCP reply, but writes this one to a
// file (plugins#2265)
const SHOT = (() => {
  const chunk = (type, data) => {
    const head = Buffer.alloc(4)
    head.writeUInt32BE(data.length)
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(Bun.hash.crc32(Buffer.concat([Buffer.from(type), data])) >>> 0)
    return Buffer.concat([head, Buffer.from(type), data, crc])
  }
  const size = 96
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const raw = Buffer.alloc((size * 3 + 1) * size)
  let x = 2265
  for (let i = 0; i < raw.length; i++) {
    x = (x * 1103515245 + 12345) >>> 0
    raw[i] = i % (size * 3 + 1) === 0 ? 0 : x >>> 24
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))])
})()

function pngOf(n) {
  const chunk = (type, data) => {
    const head = Buffer.alloc(4)
    head.writeUInt32BE(data.length)
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(Bun.hash.crc32(Buffer.concat([Buffer.from(type), data])) >>> 0)
    return Buffer.concat([head, Buffer.from(type), data, crc])
  }
  const ihdr = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0])
  const idat = zlib.deflateSync(Buffer.from([0, n & 255, (n >> 8) & 255, 128]))
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0))])
}
const MP4 = Buffer.from("AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDE=", "base64")
const mp4URL = `data:video/mp4;base64,${MP4.toString("base64")}`
const TAKES = /agy's prompt attaches images \(PNG, JPEG, GIF, WebP, BMP, TIFF, SVG\) and videos \(MP4, MOV, WebM, AVI\) only/

describe("promptOf", () => {
  test("one user message is pasted as it is", () => {
    expect(promptOf([{ role: "user", content: "hi there" }])).toBe("hi there")
  })
  test("instructions and the conversation come before the last message", () => {
    const p = promptOf([
      { role: "system", content: "Be brief." },
      { role: "user", content: [{ type: "text", text: "one" }] },
      { role: "assistant", content: "two" },
      { role: "user", content: "three" },
    ])
    expect(p).toBe("Be brief.\n\nUser: one\n\nAssistant: two\n\nUser: three")
  })
  test("a tool call is typed in with its result, as what was done, and a result may come last", () => {
    expect(promptOf([
      { role: "user", content: "read a.txt" },
      { role: "assistant", content: "Reading.", tool_calls: [{ id: "call_1", type: "function", function: { name: "read", arguments: '{"path":"a.txt"}' } }] },
      { role: "tool", tool_call_id: "call_1", content: "hello" },
    ])).toBe('User: read a.txt\n\nAssistant: Reading.\n\nTool: [result of the assistant\'s call read {"path":"a.txt"} (call_1)]\nhello')
  })
  test("a part agy can't attach is refused, not dropped", () => {
    const one = (part) => () => promptOf([{ role: "user", content: [{ type: "text", text: "read it" }, part] }])
    expect(one({ type: "input_audio", input_audio: { data: "AAAA", format: "wav" } })).toThrow(/only; the message has audio \(wav\)$/)
    expect(one({ type: "input_audio", input_audio: { data: "AAAA", format: "wav" } })).toThrow(TAKES)
    expect(one({ type: "file", file: { file_data: "data:audio/mpeg;base64,AAAA" } })).toThrow(/the message has audio \(audio\/mpeg\)$/)
    expect(one({ type: "file", file: { file_data: "data:text/plain;base64,aGk=" } })).toThrow(/a file of type text\/plain$/)
    expect(one({ type: "file", file: { file_id: "file-123" } })).toThrow(/a file by its id$/)
    expect(one({ type: "file", file: { file_url: "https://example.invalid/doc.pdf", filename: "doc.pdf" } })).toThrow(/not a link to one$/)
    expect(one({ type: "file", file: { file_data: "data:application/pdf;base64,bm90LWEtcGRm" } })).toThrow(/a PDF that can't be read$/)
    expect(one({ type: "document" })).toThrow(/a document part$/)
  })
  test("a file magpie could only name in words, in the last message, is refused; in an earlier one it stays", () => {
    // what magpie's gateway puts in a Chat body for a file Chat can't carry
    expect(() => promptOf([{ role: "user", content: "summarize this[attachment application/pdf]" }])).toThrow(/the message has a PDF$/)
    expect(() => promptOf([{ role: "user", content: "[attachment audio/wav: https://example.invalid/a.wav]what is said" }])).toThrow(/audio \(audio\/wav\)$/)
    // a data: URL's media type with its parameters, as Chat's file part gives it
    expect(() => promptOf([{ role: "user", content: "read this[attachment text/plain;charset=utf-8]" }])).toThrow(/a file of type text\/plain;charset=utf-8$/)
    expect(() => promptOf([{ role: "user", content: "[attachment application/pdf;name=a.pdf]" }])).toThrow(/a file of type application\/pdf;name=a.pdf$/)
    expect(promptOf([
      { role: "user", content: "summarize this[attachment application/pdf]" },
      { role: "assistant", content: "It is a report." },
      { role: "user", content: "thanks" },
    ])).toBe("User: summarize this[attachment application/pdf]\n\nAssistant: It is a report.\n\nUser: thanks")
    // words that only look like one (a compacted chat's summary) are text
    for (const text of ["Summary:\n[attachment kind=image name=a.png]\ngo on", "[attachment kind=image/png]", "[attachment image]", "[attachment image/png size=3]"]) {
      expect(promptOf([{ role: "user", content: text }])).toBe(text)
    }
  })
  test("the last message is the user's, or a tool's result", () => {
    expect(() => promptOf([{ role: "user", content: "a" }, { role: "assistant", content: "b", tool_calls: [{ id: "c", type: "function", function: { name: "read", arguments: "{}" } }] }])).toThrow(/user/)
    // the assistant's words alone at the end are gone on from, not refused
    expect(promptOf([{ role: "user", content: "a" }, { role: "assistant", content: "b" }])).toMatch(/^User: a\n\nAssistant: b\n\nUser: \(system note:/)
  })
})

describe("held under what agy takes in one message", () => {
  const long = (tag, n) => `${tag} ${"x".repeat(n)}`
  const bytes = (s) => Buffer.byteLength(s)
  test("a conversation longer than agy takes keeps its last message and newest turns; the oldest go, a line says so", () => {
    const messages = [{ role: "system", content: "Be brief." }]
    for (let i = 0; i < 40; i++) messages.push({ role: i % 2 ? "assistant" : "user", content: long(`T${i}`, 10_000) })
    messages.push({ role: "user", content: "the newest question" })
    const p = promptOf(messages)
    expect(bytes(p)).toBeLessThanOrEqual(INPUT_BUDGET)
    expect(p.startsWith("Be brief.\n\n[23 earlier messages are left out here: the conversation is longer than one message takes]\n\nAssistant: T23 x")).toBe(true)
    expect(p.endsWith("\n\nUser: the newest question")).toBe(true)
    expect(p).not.toContain("T22 ")
    // what fits isn't touched
    const short = promptOf(messages.slice(0, 3).concat({ role: "user", content: "q" }))
    expect(short).toBe(`Be brief.\n\nUser: ${long("T0", 10_000)}\n\nAssistant: ${long("T1", 10_000)}\n\nUser: q`)
  })
  test("instructions longer than agy takes are cut, with a line that says so; the last message stays whole", () => {
    const p = promptOf([{ role: "system", content: long("S", 300_000) }, { role: "user", content: "a" }, { role: "assistant", content: "b" }, { role: "user", content: "the end" }])
    expect(bytes(p)).toBeLessThanOrEqual(INPUT_BUDGET)
    expect(p).toMatch(/\[the rest of the instructions, 300002 bytes in all, is left out: [^\]]+\]\n\n\[2 earlier messages are left out here: [^\]]+\]\n\nUser: the end$/)
  })
  test("a cut never splits a character", () => {
    const p = promptOf([{ role: "system", content: "说".repeat(100_000) }, { role: "user", content: "q" }])
    expect(p).not.toContain("\uFFFD")
    expect(bytes(p)).toBeLessThanOrEqual(INPUT_BUDGET)
  })
  test("a last message over what agy takes is refused, its size said", () => {
    expect(() => promptOf([{ role: "user", content: long("B", 200_000) }])).toThrow(`the last message is 200002 bytes, more than agy takes in one message (${INPUT_BUDGET})`)
    expect(() => promptOf([{ role: "user", content: "read it" }, { role: "tool", tool_call_id: "c", content: long("R", 190_000) }])).toThrow(/^the last message is \d+ bytes/)
  })
  test("the images of the turns left out go with them, and the rest are numbered as they are attached", () => {
    const t = turnOf([
      { role: "user", content: [{ type: "image_url", image_url: { url: pngURL } }, { type: "text", text: long("A", 100_000) }] },
      { role: "assistant", content: long("B", 100_000) },
      { role: "user", content: [{ type: "image_url", image_url: { url: pngURL } }, { type: "text", text: "and this one?" }] },
    ])
    expect(t.media.length).toBe(1)
    expect(t.prompt.startsWith("[1 earlier message is left out here")).toBe(true)
    expect(t.prompt.endsWith("User: [Image 1]\nand this one?")).toBe(true)
  })
  test("each model says its own window in agy, not what one message takes (64K until 0.1.16; baranwang on X)", () => {
    expect(CONTEXT).toBe(1_048_576)
    expect(modelEntry({ id: "gemini-3.1-pro-low", name: "G" }).limit).toEqual({ context: 1_048_576, output: 65_536 })
    expect(modelEntry({ id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen", variants: ["low", "high"], former: ["gemini-4-hydrogen-low", "gemini-4-hydrogen-high"] }).limit.context).toBe(1_048_576)
    expect(contextOf("gemini-3.8-flash-high")).toBe(1_048_576)
    expect(contextOf("claude-opus-5-5")).toBe(1_000_000)
    expect(contextOf("claude-sonnet-5-5-high")).toBe(1_000_000)
    expect(contextOf("claude-opus-4-6-thinking")).toBe(250_000)
    expect(contextOf("claude-sonnet-4-6")).toBe(250_000)
    expect(contextOf("gpt-oss-120b-medium")).toBe(131_072)
  })
  test("Gemini 4 Neon advertises 1M with AGY_CLI_AUTO_COMPACT_OVERRIDE default and falls back to 512K when cleared (#2576, #2761)", () => {
    expect(contextOf("gemini-4-neon", {})).toBe(1_048_576)
    for (const e of ["low", "medium", "high", "xhigh"]) expect(contextOf(`gemini-4-neon-${e}`, {})).toBe(1_048_576)
    expect(modelEntry({ id: "gemini-4-neon", name: "Gemini 4 Neon", variants: ["low", "high", "xhigh"], former: ["gemini-4-neon-low", "gemini-4-neon-high"] }, {}).limit).toEqual({ context: 1_048_576, output: 65_536 })
    expect(contextOf("gemini-4-neon", { AGY_CLI_AUTO_COMPACT_OVERRIDE: "95%" })).toBe(1_048_576)
    expect(contextOf("gemini-4-neon", { AGY_CLI_AUTO_COMPACT_OVERRIDE: "" })).toBe(524_288)
    expect(contextOf("gemini-4-neon-high", { agy_cli_auto_compact_override: "  " })).toBe(524_288)
    expect(modelEntry({ id: "gemini-4-neon", name: "Gemini 4 Neon" }, { AGY_CLI_AUTO_COMPACT_OVERRIDE: "" }).limit).toEqual({ context: 524_288, output: 65_536 })
    expect(contextOf("gemini-4-argon-high", {})).toBe(1_048_576)
    expect(contextOf("gemini-4-hydrogen", {})).toBe(1_048_576)
  })
})

// a protobuf message's fields, each a list of its values (a number, or the
// bytes of a length-delimited one)
function pb(buf) {
  const out = {}
  let i = 0
  const vi = () => {
    let n = 0
    let s = 1
    let b
    do {
      b = buf[i++]
      n += (b & 0x7f) * s
      s *= 128
    } while (b & 0x80)
    return n
  }
  while (i < buf.length) {
    const key = vi()
    const w = key & 7
    let v
    if (w === 0) v = vi()
    else if (w === 2) {
      const l = vi()
      v = buf.subarray(i, i + l)
      i += l
    } else throw new Error(`wire type ${w}`)
    ;(out[key >> 3] ??= []).push(v)
  }
  return out
}
// a seeded store's steps, in order: { role, text }
function seededSteps(file) {
  const db = new Database(file, { readonly: true })
  try {
    expect(db.query("PRAGMA user_version").get().user_version).toBe(1)
    return db.query("SELECT idx, step_type, status, step_payload FROM steps ORDER BY idx").all().map((r) => {
      expect(r.status).toBe(3)
      const p = pb(Buffer.from(r.step_payload))
      if (r.step_type === 14) return { role: "user", text: Buffer.from(pb(p[19][0])[2][0]).toString() }
      expect(r.step_type).toBe(15)
      return { role: "model", text: stepOf(r.step_payload).text }
    })
  } finally {
    db.close()
  }
}

describe("a chat too long for one message, as a conversation of agy's", () => {
  const long = (tag, n) => `${tag} ${"x".repeat(n)}`
  const bytes = (s) => Buffer.byteLength(s)
  const GOES_ON = "\n\n[continued in the next message]"
  test("chunks are at most max bytes, never split a character, end at a line near the end, and put back are the text", () => {
    const zh = "说".repeat(100_000)
    const c = chunks(zh, 1000)
    expect(c.join("")).toBe(zh)
    for (const x of c) {
      expect(bytes(x)).toBeLessThanOrEqual(1000)
      expect(x).not.toContain("\uFFFD")
    }
    const lines = Array.from({ length: 200 }, (_, i) => `line ${i} ${"y".repeat(40)}`).join("\n")
    const l = chunks(lines, 1000)
    expect(l.join("")).toBe(lines)
    for (const x of l.slice(0, -1)) expect(x.endsWith("\n")).toBe(true)
    expect(chunks("short", 1000)).toEqual(["short"])
  })
  test("every turn becomes a step, whole: instructions with the first user's, tool results with the user's, each with its call; the newest message is typed", () => {
    const { steps, prompt, media } = seedSteps([
      { role: "system", content: "Be brief." },
      { role: "user", content: [{ type: "text", text: "look" }, { type: "image_url", image_url: { url: pngURL } }] },
      { role: "assistant", content: "I'll read it.", tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: "{\"p\":1}" } }] },
      { role: "tool", tool_call_id: "c1", content: "the file" },
      { role: "user", content: "and?" },
      { role: "assistant", content: "it says hi" },
      { role: "user", content: [{ type: "image_url", image_url: { url: pngURL } }, { type: "text", text: "and this?" }] },
    ])
    expect(steps).toEqual([
      { role: "user", text: "Be brief.\n\nlook\n[Image 1]" },
      { role: "model", text: "I'll read it." },
      { role: "user", text: "[result of the assistant's call read {\"p\":1} (c1)]\nthe file\n\nand?" },
      { role: "model", text: "it says hi" },
    ])
    expect(prompt).toBe("[Image 2]\nand this?")
    expect(media.length).toBe(2)
    // a chat that starts with the model's: the instructions are a step of their own
    expect(seedSteps([{ role: "system", content: "S" }, { role: "assistant", content: "hello" }, { role: "user", content: "hi" }]).steps).toEqual([{ role: "user", text: "S" }, { role: "model", text: "hello" }])
    expect(() => seedSteps([{ role: "user", content: "q" }, { role: "assistant", content: "a", tool_calls: [{ id: "c", type: "function", function: { name: "read", arguments: "{}" } }] }])).toThrow(/the last message is not the user's/)
  })
  test("a chat ending on the assistant's words alone goes on with a note typed, short or long; calls nobody answered are still refused", () => {
    const call = { id: "c1", type: "function", function: { name: "read", arguments: "{}" } }
    const chat = [{ role: "system", content: "Be brief." }, { role: "user", content: "q" }, { role: "assistant", content: "a half" }]
    const note = continued(chat).at(-1)
    expect(note.role).toBe("user")
    expect(continued(chat).slice(0, -1)).toEqual(chat)
    expect(continued(continued(chat))).toEqual(continued(chat))
    // short: the whole chat before is kept, the note is the newest message
    const turn = turnOf(chat)
    expect(turn.prompt).toBe(`Be brief.\n\nUser: q\n\nAssistant: a half\n\nUser: ${note.content}`)
    // long: the chat is steps, the note typed
    const big = long("U", 400_000)
    const { steps, prompt } = seedSteps([{ role: "user", content: big }, { role: "assistant", content: "a half" }])
    expect(steps.at(-1)).toEqual({ role: "model", text: "a half" })
    expect(steps.filter((s) => s.role === "user").map((s) => s.text.replace(/\n\n\[continued in the next message\]$/, "")).join("")).toBe(big)
    expect(prompt).toBe(note.content)
    // calls nobody answered, an assistant alone: refused as before
    for (const bad of [
      [{ role: "user", content: "q" }, { role: "assistant", content: "x", tool_calls: [call] }],
      [{ role: "assistant", content: "x", tool_calls: [call] }],
      [{ role: "assistant", content: "x" }],
      [{ role: "system", content: "S" }, { role: "assistant", content: "x" }],
    ]) {
      expect(() => turnOf(bad)).toThrow(/the last message is not the user's/)
      expect(() => seedSteps(bad)).toThrow(/the last message is not the user's/)
    }
    expect(continued([{ role: "user", content: "q" }])).toEqual([{ role: "user", content: "q" }])
  })
  test("a user's message over what one takes goes as several steps, each but the last saying the next goes on; the model's go whole; nothing is left out", () => {
    const big = long("U", 400_000)
    const answer = long("A", 300_000)
    const newest = long("N", 250_000)
    const { steps, prompt } = seedSteps([{ role: "user", content: big }, { role: "assistant", content: answer }, { role: "user", content: newest }])
    const users = steps.filter((s) => s.role === "user")
    for (const s of users) expect(bytes(s.text)).toBeLessThanOrEqual(INPUT_BUDGET)
    expect(bytes(prompt)).toBeLessThanOrEqual(INPUT_BUDGET)
    expect(steps.map((s) => s.role)).toEqual(["user", "user", "user", "model", "user"])
    expect(steps[3].text).toBe(answer)
    const undo = (t) => t.replace(GOES_ON, "")
    expect(steps.slice(0, 3).map((s) => undo(s.text)).join("")).toBe(big)
    expect(steps.slice(0, 2).every((s) => s.text.endsWith(GOES_ON))).toBe(true)
    expect(steps[2].text.endsWith(GOES_ON)).toBe(false)
    // the newest: its first part a step, its last typed
    expect(steps[4].text.endsWith(GOES_ON)).toBe(true)
    expect(undo(steps[4].text) + prompt).toBe(newest)
  })
  test("written into agy's store: user_version 1, its tables, each step as agy reads it, a brain folder; read back the same", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-seed-"))
    try {
      const steps = [{ role: "user", text: "first 说" }, { role: "user", text: "goes on" }, { role: "model", text: "answer" }, { role: "user", text: "second" }]
      const id = writeConversation(home, steps)
      expect(id).toMatch(/^[0-9a-f-]{36}$/)
      const ac = path.join(home, ".gemini", "antigravity-cli")
      expect(fs.existsSync(path.join(ac, "brain", id))).toBe(true)
      const file = path.join(ac, "conversations", `${id}.db`)
      expect(seededSteps(file)).toEqual(steps)
      const db = new Database(file, { readonly: true })
      const tables = db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name).sort()
      expect(tables).toEqual(["battle_mode_infos", "executor_metadata", "gen_metadata", "parent_references", "steps", "trajectory_meta", "trajectory_metadata_blob"])
      expect(db.query("SELECT cascade_id FROM trajectory_meta").get().cascade_id).toBe(id)
      db.close()
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })
  // lijiho96940561 on X: every seeded chat on Windows got agy's
  // "file://C:\\Users\\…": invalid port ":\\Users\\…", file:// put before
  // the account's Windows path as it was
  test("the conversation's workspace is a file URI agy can read, a Windows folder's too", () => {
    const WIN = "C:\\Users\\Li Ji\\.local\\state\\agy-tui\\accounts\\a1"
    expect(workspaceUri(WIN, true)).toBe("file:///C:/Users/Li Ji/.local/state/agy-tui/accounts/a1")
    expect(workspaceUri("\\\\?\\C:\\Users\\x", true)).toBe("file:///C:/Users/x")
    expect(workspaceUri("\\\\server\\share\\x", true)).toBe("file://server/share/x")
    expect(workspaceUri("\\\\?\\UNC\\server\\share\\x", true)).toBe("file://server/share/x")
    expect(workspaceUri("C:/Users/x#1%?", true)).toBe("file:///C:/Users/x%231%25%3F")
    expect(workspaceUri("/Users/x/.local/state/agy-tui/accounts/a1", false)).toBe("file:///Users/x/.local/state/agy-tui/accounts/a1")
    for (const uri of [workspaceUri(WIN, true), workspaceUri("\\\\server\\share\\x", true)]) {
      const u = new URL(uri)
      expect(u.protocol).toBe("file:")
      expect(u.port).toBe("")
    }
    expect(new URL(workspaceUri(WIN, true)).pathname).toBe("/C:/Users/Li%20Ji/.local/state/agy-tui/accounts/a1")
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-seed-win-"))
    try {
      const id = writeConversation(home, [{ role: "user", text: "hi" }], { ws: WIN, win: true })
      const db = new Database(path.join(home, ".gemini", "antigravity-cli", "conversations", `${id}.db`), { readonly: true })
      const blob = pb(Buffer.from(db.query("SELECT data FROM trajectory_metadata_blob WHERE id = 'main'").get().data))
      db.close()
      const want = "file:///C:/Users/Li Ji/.local/state/agy-tui/accounts/a1"
      expect(Buffer.from(pb(blob[1][0])[1][0]).toString()).toBe(want)
      expect(Buffer.from(blob[7][0]).toString()).toBe(want)
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })
  // agy's own logs have them 16.4s after the start at the slowest, and a
  // turn with tools or a PDF fails without them
  test("a turn that fails without agy's experiments waits longer for them than one that goes on", async () => {
    const { experimentsTimeout } = await import("./index.mjs")
    const was = process.env.AGY_TUI_EXPERIMENTS_MS
    try {
      delete process.env.AGY_TUI_EXPERIMENTS_MS
      expect(experimentsTimeout(true)).toBe(20_000)
      expect(experimentsTimeout(false)).toBe(10_000)
      process.env.AGY_TUI_EXPERIMENTS_MS = "700"
      expect(experimentsTimeout(true)).toBe(700)
      expect(experimentsTimeout(false)).toBe(700)
    } finally {
      if (was === undefined) delete process.env.AGY_TUI_EXPERIMENTS_MS
      else process.env.AGY_TUI_EXPERIMENTS_MS = was
    }
  })
  test("agy has its experiments, or couldn't fetch them, when its own log, new since it started and naming its folder, says so", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-log-"))
    try {
      const log = path.join(home, ".gemini", "antigravity-cli", "log")
      const ws = "/tmp/agy-tui-AbC123"
      expect(experimented(home, ws, new Set())).toBe(false)
      fs.mkdirSync(log, { recursive: true })
      // the turn before, in the same folder
      fs.writeFileSync(path.join(log, "cli-1.log"), `I workspaceDirs=[${ws}]\nI ${EXPERIMENTS}\n`)
      const before = new Set(fs.readdirSync(log))
      expect(experimented(home, ws, before)).toBe(false)
      // another agy starting beside it
      fs.writeFileSync(path.join(log, "cli-2.log"), `I workspaceDirs=[/tmp/agy-tui-Other1]\nI ${EXPERIMENTS}\n`)
      expect(experimented(home, ws, before)).toBe(false)
      fs.writeFileSync(path.join(log, "cli-3.log"), `I workspaceDirs=[${ws}]\n`)
      expect(experimented(home, ws, before)).toBe(false)
      fs.appendFileSync(path.join(log, "cli-3.log"), `I ${EXPERIMENTS}\n`)
      expect(experimented(home, ws, before)).toBe(true)
      // agy couldn't fetch them: nothing more to wait for
      const again = new Set(fs.readdirSync(log))
      fs.writeFileSync(path.join(log, "cli-4.log"), `I workspaceDirs=[${ws}]\nW ${EXPERIMENTS_FAILED}: context deadline exceeded\n`)
      expect(experimented(home, ws, again)).toBe(true)
      // on Windows agy may write the folder otherwise than it was given (a
      // drive letter's case, a short name): its own name is what tells it
      const win = "C:\\Users\\runneradmin\\AppData\\Local\\Temp\\agy-tui-Win456"
      fs.writeFileSync(path.join(log, "cli-5.log"), `I workspaceDirs=[c:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\agy-tui-Win456]\nI ${EXPERIMENTS}\n`)
      expect(experimented(home, win, again)).toBe(true)
      expect(experimented(home, "C:\\Temp\\agy-tui-Win45", again)).toBe(false)
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })
  test("agy's log says whether it took the conversation: resuming, not found, or neither yet; logs from before the start aren't read", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-log-"))
    try {
      const log = path.join(home, ".gemini", "antigravity-cli", "log")
      expect(resumed(home, "c1", Date.now())).toBeNull()
      fs.mkdirSync(log, { recursive: true })
      const since = Date.now()
      fs.writeFileSync(path.join(log, "cli-1.log"), "I starting\n")
      expect(resumed(home, "c1", since)).toBeNull()
      fs.appendFileSync(path.join(log, "cli-1.log"), "I Resuming conversation c1\n")
      expect(resumed(home, "c1", since)).toBe(true)
      fs.writeFileSync(path.join(log, "cli-2.log"), "W Conversation c2 not found, ignoring --conversation flag\n")
      expect(resumed(home, "c2", since)).toBe(false)
      const old = new Date(since - 60_000)
      fs.utimesSync(path.join(log, "cli-2.log"), old, old)
      expect(resumed(home, "c2", since)).toBeNull()
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })
})

// plugins#2023: a chat replayed into agy wrote each earlier call into the
// model's own turn as "[called <name> <arguments> as <id>]", and after a
// long replay the model wrote its next call that way, as text. The
// fixtures are the reporter's: a Claude Code session seeded as 477 steps,
// its model steps each with a Bash call (call_<24 hex>) and its result,
// and a Codex session with an exec_command call nobody answered.
// A tool that returns a screenshot a turn, typed into a new agy: each
// earlier image went attached again, every time (mayne_wong on X: 20 to 40
// images, 12 to 16 MB a request, the conversation agy had compacted to
// ~70K back at 400K to 500K)
describe("the earlier turns' images, typed into a new agy", () => {
  const shot = (i, size = 0) => Buffer.concat([PNG, Buffer.alloc(size), Buffer.from(`shot ${i}`)])
  const named = (m) => /shot \d+$/.exec(m.data.toString("latin1"))[0]
  const loop = (n, size = 0, newest = []) => {
    const out = [{ role: "user", content: "check the page after each step" }]
    for (let i = 0; i < n; i++) {
      out.push({ role: "assistant", content: "Looking.", tool_calls: [{ id: `c${i}`, type: "function", function: { name: "screenshot", arguments: "{}" } }] })
      out.push({ role: "tool", tool_call_id: `c${i}`, content: [{ type: "text", text: `page ${i}` }, { type: "image_url", image_url: { url: `data:image/png;base64,${shot(i, size).toString("base64")}` } }] })
    }
    return [...out, ...newest]
  }
  const LINE = "[an earlier image, not attached again]"
  test("seedSteps attaches the newest result's image and the few before it, the older ones a line each in their own step", () => {
    const { steps, prompt, media } = seedSteps(loop(10))
    expect(RECENT_MEDIA).toBe(3)
    expect(media.map(named)).toEqual(["shot 6", "shot 7", "shot 8", "shot 9"])
    const text = steps.map((s) => s.text).join("\n")
    expect(text.split(LINE).length - 1).toBe(6)
    expect(text).toContain(`page 0\n${LINE}`)
    expect(text).toContain(`page 5\n${LINE}`)
    expect(text).toContain("page 6\n[Image 1]")
    expect(text).toContain("page 8\n[Image 3]")
    expect(prompt).toBe("[result of the assistant's call screenshot {} (c9)]\npage 9\n[Image 4]")
  })
  test("turnOf does the same", () => {
    const { prompt, media } = turnOf(loop(10))
    expect(media.map(named)).toEqual(["shot 6", "shot 7", "shot 8", "shot 9"])
    expect(prompt.split(LINE).length - 1).toBe(6)
    expect(prompt).toContain("page 9\n[Image 4]")
  })
  test("the earlier ones attached again are RECENT_MEDIA_BYTES at most, none older than one left out", () => {
    const size = Math.floor(RECENT_MEDIA_BYTES / 2) - 1000
    const { media, steps } = seedSteps(loop(5, size))
    // the newest whole, then two before it fit
    expect(media.map(named)).toEqual(["shot 2", "shot 3", "shot 4"])
    expect(media.slice(0, -1).reduce((n, m) => n + m.data.length, 0)).toBeLessThanOrEqual(RECENT_MEDIA_BYTES)
    expect(steps.map((s) => s.text).join("\n").split(LINE).length - 1).toBe(2)
  })
  test("the newest message's images are every one, however many", () => {
    const newest = [{ role: "assistant", content: "Done." }, { role: "user", content: Array.from({ length: 5 }, (_, i) => ({ type: "image_url", image_url: { url: `data:image/png;base64,${shot(100 + i).toString("base64")}` } })) }]
    const { media, prompt } = seedSteps(loop(6, 0, newest))
    expect(media.map(named)).toEqual(["shot 3", "shot 4", "shot 5", "shot 100", "shot 101", "shot 102", "shot 103", "shot 104"])
    expect(prompt).toBe("[Image 4]\n[Image 5]\n[Image 6]\n[Image 7]\n[Image 8]")
  })
  test("a chat of few images is attached as before", () => {
    expect(seedSteps(loop(4)).media.map(named)).toEqual(["shot 0", "shot 1", "shot 2", "shot 3"])
  })
  // GoldenLoaf12h on X, right after Codex compacted the conversation: no
  // answer in the chat, only the user messages Codex kept (with their
  // screenshots), its summary and the new message, one user message as
  // magpie hands them over, each joined one a blank line after the last
  // (internal/gateway buildChat). Every kept screenshot went again, 17
  // images of 32 MB.
  const SUMMARY = "Another language model started to solve this problem and produced a summary of its thinking process. You also have access to the state of the tools that were used by that language model. Use this to build on the work that has already been done and avoid duplicating work. Here is the summary produced by the other language model, use the information in this summary to assist with your own analysis:"
  const img = (i) => ({ type: "image_url", image_url: { url: `data:image/png;base64,${shot(i).toString("base64")}` } })
  const compacted = (n, newest = [img(100)]) => [{ role: "user", content: [
    { type: "text", text: "<environment_context>\n  <cwd>C:\\work</cwd>\n</environment_context>" },
    ...Array.from({ length: n }, (_, i) => [{ type: "text", text: `\n\nscreenshot ${i}` }, img(i)]).flat(),
    { type: "text", text: `\n\n${SUMMARY}\nWe were fixing the login page.` },
    { type: "text", text: "\n\nand now this one?" },
    ...newest,
  ] }]
  test("after a Codex compaction the kept screenshots are earlier ones: the newest few go again, the rest a line each", () => {
    const { prompt, media } = turnOf(compacted(17))
    expect(media.map(named)).toEqual(["shot 14", "shot 15", "shot 16", "shot 100"])
    expect(prompt.split(LINE).length - 1).toBe(14)
    expect(prompt).toContain("We were fixing the login page.")
  })
  test("after a Codex compaction the new message's images are every one", () => {
    const { media } = turnOf(compacted(2, Array.from({ length: 5 }, (_, i) => img(100 + i))))
    expect(media.map(named)).toEqual(["shot 0", "shot 1", "shot 100", "shot 101", "shot 102", "shot 103", "shot 104"])
  })
  test("a compaction summary as its own message, and an answer after it, are read as before", () => {
    const own = [{ role: "user", content: [{ type: "text", text: "first" }, img(0), img(1), img(2), img(3)] }, { role: "user", content: `${SUMMARY}\nsummary` }, { role: "user", content: [{ type: "text", text: "now" }, img(100)] }]
    expect(turnOf(own).media.map(named)).toEqual(["shot 1", "shot 2", "shot 3", "shot 100"])
    const answered = [...compacted(5), { role: "assistant", content: "Looked." }, { role: "user", content: [{ type: "text", text: "again" }, img(200)] }]
    expect(turnOf(answered).media.map(named)).toEqual(["shot 3", "shot 4", "shot 100", "shot 200"])
  })
})

describe("a tool result's images, for the agy that waits on the call", () => {
  test("steerOf takes the images out of the results, a line where each was, and gives them to the message after, named by call", () => {
    const data = PNG.toString("base64")
    const { replies, text, media } = steerOf([
      { id: "c1", content: [{ type: "text", text: "one" }, { type: "image", data, mimeType: "image/png" }], isError: false },
      { id: "c2", content: "plain", isError: false },
      { id: "c3", content: [{ type: "image", data, mimeType: "image/jpg" }, { type: "image", data, mimeType: "image/png" }], isError: true },
    ], [{ id: "c1", name: "screenshot" }, { id: "c3", name: "snap" }])
    expect(replies).toEqual([
      { id: "c1", content: [{ type: "text", text: "one" }, { type: "text", text: IMAGE_FOLLOWS }], isError: false },
      { id: "c2", content: "plain", isError: false },
      { id: "c3", content: [{ type: "text", text: IMAGE_FOLLOWS }, { type: "text", text: IMAGE_FOLLOWS }], isError: true },
    ])
    expect(text).toBe("[From the result of screenshot (tool call c1):] [Image 1]\n[From the result of snap (tool call c3):] [Image 2] [Image 3]")
    expect(media.map((m) => m.type)).toEqual(["image/png", "image/jpeg", "image/png"])
    expect(Buffer.compare(media[0].data, PNG)).toBe(0)
  })
  test("an image agy can't attach leaves the results to be replayed", () => {
    expect(steerOf([{ id: "c1", content: [{ type: "image", data: PNG.toString("base64"), mimeType: "image/heic" }] }])).toBeNull()
    expect(steerOf([{ id: "c1", content: [{ type: "image", data: "", mimeType: "image/png" }] }])).toBeNull()
  })
  test("steerOf numbers images after an offset for earlier held results of the same step", () => {
    const data = PNG.toString("base64")
    const { text, media } = steerOf(
      [{ id: "c2", content: [{ type: "image", data, mimeType: "image/png" }], isError: false }],
      [{ id: "c2", name: "read" }],
      2,
    )
    expect(text).toBe("[From the result of read (tool call c2):] [Image 3]")
    expect(media.length).toBe(1)
  })
  test("overMcpBudget measures UTF-8 bytes including newline joins between text blocks", () => {
    expect(overMcpBudget("a".repeat(MCP_OUTPUT_BUDGET))).toBe(false)
    expect(overMcpBudget("a".repeat(MCP_OUTPUT_BUDGET + 1))).toBe(true)
    // 3413 CJK chars = 10,239 bytes <= 10,240; 3414 = 10,242 bytes > 10,240
    expect(overMcpBudget("中".repeat(3413))).toBe(false)
    expect(overMcpBudget("中".repeat(3414))).toBe(true)
    // agy joins multiple text blocks with "\n" (+1 byte)
    expect(overMcpBudget([{ type: "text", text: "a".repeat(5120) }, { type: "text", text: "b".repeat(5119) }])).toBe(false)
    expect(overMcpBudget([{ type: "text", text: "a".repeat(5120) }, { type: "text", text: "b".repeat(5120) }])).toBe(true)
  })
  test("steerOf moves text over MCP_OUTPUT_BUDGET out of MCP replies, alone or beside images", () => {
    const big = `HEAD\n${"x".repeat(7500)}\nMIDDLE\n${"y".repeat(7544)}\nTAIL`
    expect(Buffer.byteLength(big)).toBe(15062)
    const data = PNG.toString("base64")
    const { replies, text, media } = steerOf([
      { id: "c1", content: big, isError: false },
      { id: "c2", content: "small", isError: false },
      { id: "c3", content: [{ type: "text", text: "z".repeat(MCP_OUTPUT_BUDGET) }, { type: "image", data, mimeType: "image/png" }], isError: true },
    ], [{ id: "c1", name: "read" }, { id: "c3", name: "snap" }])
    expect(replies).toEqual([
      { id: "c1", content: OUTPUT_FOLLOWS, isError: false },
      { id: "c2", content: "small", isError: false },
      { id: "c3", content: [{ type: "text", text: OUTPUT_FOLLOWS }, { type: "text", text: IMAGE_FOLLOWS }], isError: true },
    ])
    expect(text).toBe(`[From the result of read (tool call c1):]\n${big}\n\n[From the result of snap (tool call c3):] [Image 1]\n${"z".repeat(MCP_OUTPUT_BUDGET)}`)
    expect(media.length).toBe(1)
  })
  test("steerMessages keeps texts within INPUT_BUDGET whole and splits longer ones cleanly", () => {
    expect(steerMessages("short")).toEqual(["short"])
    const huge = "line\n".repeat(45_000) + "TAIL_MARKER"
    const pieces = steerMessages(huge)
    expect(pieces.length).toBeGreaterThan(1)
    for (const piece of pieces) {
      expect(Buffer.byteLength(piece)).toBeLessThanOrEqual(INPUT_BUDGET)
      expect(piece.trim().length).toBeGreaterThan(0)
    }
    expect(pieces[0]).toEndWith("[continued in the next message]")
    expect(pieces[1]).toStartWith("[continued from the previous message]\n")
    expect(pieces.at(-1)).toContain("TAIL_MARKER")
  })
  test("queuedCount counts steered messages above Sending to agent... and ignores echoed text", () => {
    expect(queuedCount("agy\n────\n>\n────\n  esc to cancel")).toBe(0)
    expect(queuedCount("agy\n▸ first\n  Press up to edit queued messages")).toBe(0)
    expect(queuedCount("Working...\n▸ first\n  ⎿  Sending to agent...\n────")).toBe(1)
    expect(queuedCount("Working...\n▸ first\n▸ second\n  ⎿  Sending to agent...\n────")).toBe(2)
    // Echoed tool output containing the literal string above Working... is not a live steer
    expect(queuedCount('  export const SENDING = "Sending to agent..."\n  ⎿  Sending to agent...\n⣷  Working...\n────\n>\n────\n  esc to cancel')).toBe(0)
  })
})

describe("earlier calls in a replay (plugins#2023)", () => {
  const hex = (i) => i.toString(16).padStart(24, "0")
  const ARGS = '{"command":"…","timeout":900000}'
  const longChat = () => {
    const messages = [{ role: "system", content: "You are Claude Code." }, { role: "user", content: "reconcile the LAN status" }]
    for (let i = 0; i < 234; i++) {
      messages.push({ role: "assistant", content: `Progress ${i}: checking.`, tool_calls: [
        { id: `call_${hex(2 * i)}`, type: "function", function: { name: "Bash", arguments: ARGS } },
        { id: `call_${hex(2 * i + 1)}`, type: "function", function: { name: "Bash", arguments: ARGS } },
      ] })
      messages.push({ role: "tool", tool_call_id: `call_${hex(2 * i)}`, content: `out ${2 * i}` })
      messages.push({ role: "tool", tool_call_id: `call_${hex(2 * i + 1)}`, content: `out ${2 * i + 1}` })
    }
    return messages
  }
  const CALL_TEXT = /\[called |call_[0-9a-f]{24}|"timeout":900000/

  test("seeded, the model's steps hold its words only; each call is written with its result in the user's step", () => {
    const { steps, prompt } = seedSteps(longChat())
    const model = steps.filter((s) => s.role === "model")
    expect(model.length).toBe(234)
    for (const s of model) expect(s.text).not.toMatch(CALL_TEXT)
    expect(model[0].text).toBe("Progress 0: checking.")
    const user = steps.filter((s) => s.role === "user").map((s) => s.text).join("\n")
    expect(user).not.toContain("[called ")
    expect(user).toContain(`[result of the assistant's call Bash ${ARGS} (call_${hex(0)})]\nout 0`)
    // the newest results, typed, carry their calls too
    expect(prompt).toBe(`[result of the assistant's call Bash ${ARGS} (call_${hex(466)})]\nout 466\n\n[result of the assistant's call Bash ${ARGS} (call_${hex(467)})]\nout 467`)
  })

  test("typed in, the assistant's turns hold its words only; each call is written with its result in the tool's turn", () => {
    const { prompt } = turnOf(longChat())
    const parts = prompt.split("\n\n")
    const assistant = parts.filter((p) => p.startsWith("Assistant: "))
    expect(assistant.length).toBeGreaterThan(100)
    for (const p of assistant) expect(p).not.toMatch(CALL_TEXT)
    expect(prompt).not.toContain("[called ")
    expect(prompt.endsWith(`Tool: [result of the assistant's call Bash ${ARGS} (call_${hex(467)})]\nout 467`)).toBe(true)
  })

  test("a call nobody answered (the Codex session) is said in the turn after it, never in the model's; a chat ending on calls is still refused", () => {
    const chat = [
      { role: "user", content: "run it" },
      { role: "assistant", content: "Running.", tool_calls: [{ id: "call_918c0d2e6f7a8b9c0d1e2f3a", type: "function", function: { name: "exec_command", arguments: '{"cmd":"…"}' } }] },
      { role: "user", content: "go on" },
    ]
    const { steps, prompt } = seedSteps([...chat, { role: "assistant", content: "Done." }, { role: "user", content: "and now?" }])
    expect(steps).toEqual([
      { role: "user", text: "run it" },
      { role: "model", text: "Running." },
      { role: "user", text: '[the assistant\'s call exec_command {"cmd":"…"} (call_918c0d2e6f7a8b9c0d1e2f3a) has no result]\n\ngo on' },
      { role: "model", text: "Done." },
    ])
    expect(prompt).toBe("and now?")
    expect(turnOf(chat).prompt).toBe('User: run it\n\nAssistant: Running.\n\nUser: [the assistant\'s call exec_command {"cmd":"…"} (call_918c0d2e6f7a8b9c0d1e2f3a) has no result]\ngo on')
    const endsOnCalls = [{ role: "user", content: "run it" }, { role: "assistant", content: null, tool_calls: chat[1].tool_calls }]
    expect(() => seedSteps(endsOnCalls)).toThrow(/the last message is not the user's/)
    expect(() => turnOf(endsOnCalls)).toThrow(/the last message is not the user's/)
  })

  test("a reply ending in the reporter's line becomes the call, with an id of its own; anything less strict stays text", () => {
    const bash = new Set(["Bash", "Read"])
    const reply = 'Progress: the reconcile is still running.\n\n[called Bash {"command":"…","timeout":900000} as call_reconcile_status_01]'
    const got = textCalls(reply, bash)
    expect(got.text).toBe("Progress: the reconcile is still running.")
    expect(got.calls.length).toBe(1)
    expect(got.calls[0]).toMatchObject({ name: "Bash", arguments: { command: "…", timeout: 900000 } })
    expect(got.calls[0].id).toMatch(/^call_[0-9a-f]{24}$/)
    expect(got.calls[0].id).not.toBe("call_reconcile_status_01")
    // a line alone, and two in a row
    expect(textCalls('[called Bash {"command":"ls"} as call_lan_status_01]\n', bash).text).toBe("")
    const two = textCalls('Both.\n[called Bash {"command":"a"} as x1]\n[called Read {"path":"b"} as x2]', bash)
    expect(two.calls.map((c) => c.name)).toEqual(["Bash", "Read"])
    expect(two.calls[0].id).not.toBe(two.calls[1].id)
    // one at a time, two are left as text
    expect(textCalls('Both.\n[called Bash {"command":"a"} as x1]\n[called Read {"path":"b"} as x2]', bash, false)).toBeNull()
    // the issue's own shortening ({…}) is not JSON
    expect(textCalls("[called Bash {…} as call_lan_status_01]", bash)).toBeNull()
    // a tool the request doesn't offer, or none at all
    expect(textCalls(reply, new Set(["Read"]))).toBeNull()
    expect(textCalls(reply, new Set())).toBeNull()
    // in the middle of the text, inside a sentence, or in a code block
    expect(textCalls(`${reply}\n\nThat is how it was called.`, bash)).toBeNull()
    expect(textCalls('It was written as [called Bash {"command":"ls"} as c1] before.', bash)).toBeNull()
    expect(textCalls('```\n[called Bash {"command":"ls"} as c1]\n```', bash)).toBeNull()
    expect(textCalls('  [called Bash {"command":"ls"} as c1]', bash)).toBeNull()
    // arguments that aren't an object, an id with a space, a broken line before
    expect(textCalls('[called Bash ["ls"] as c1]', bash)).toBeNull()
    expect(textCalls('[called Bash {"command":"ls"} as the call]', bash)).toBeNull()
    expect(textCalls('[called Bash {"command":\n[called Bash {"command":"ls"} as c1]', bash)).toBeNull()
  })

  test("the tools a reply may call are the request's, as tool_choice leaves them", () => {
    const tools = [{ type: "function", function: { name: "Bash" } }, { type: "function", function: { name: "Read" } }]
    expect([...offeredOf({ tools })]).toEqual(["Bash", "Read"])
    expect([...offeredOf({ tools, tool_choice: "none" })]).toEqual([])
    expect([...offeredOf({ tools, tool_choice: { type: "function", function: { name: "Read" } } })]).toEqual(["Read"])
    expect([...offeredOf({})]).toEqual([])
  })

  test("a streamed reply holds back only lines that are, or may become, such a call", () => {
    expect(heldFrom("Progress.\n\n[called Bash {")).toBe("Progress.".length)
    expect(heldFrom("Progress.\n\n[cal")).toBe("Progress.".length)
    expect(heldFrom("Progress.\n[called a {} as b]\n[called c {")).toBe("Progress.".length)
    expect(heldFrom("See [the docs](https://example.invalid)")).toBe("See [the docs](https://example.invalid)".length)
    expect(heldFrom("A list:\n[x] done")).toBe("A list:\n[x] done".length)
    expect(heldFrom("words\n")).toBe("words".length)
  })
})

describe("chatKey", () => {
  const m = [{ role: "system", content: "Be brief." }, { role: "user", content: "hi" }]
  test("is the same for what says the same: text parts, cache marks, developer for system, arguments' spacing", () => {
    expect(chatKey([{ role: "developer", content: [{ type: "text", text: "Be brief.", cache_control: { type: "ephemeral" } }] }, { role: "user", content: " hi\n" }])).toBe(chatKey(m))
    const call = (args) => [{ role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: args } }] }]
    expect(chatKey([...m, ...call('{"path": "a"}')])).toBe(chatKey([...m, ...call('{"path":"a"}')]))
  })
  test("differs for any word, role, call or image", () => {
    const k = chatKey(m)
    expect(chatKey([m[0], { role: "user", content: "hi!" }])).not.toBe(k)
    expect(chatKey([{ role: "user", content: "Be brief." }, m[1]])).not.toBe(k)
    expect(chatKey([...m, { role: "assistant", content: null, tool_calls: [{ id: "c1", function: { name: "read", arguments: "{}" } }] }])).not.toBe(chatKey([...m, { role: "assistant", content: null, tool_calls: [{ id: "c2", function: { name: "read", arguments: "{}" } }] }]))
    const img = (url) => [{ role: "user", content: [{ type: "text", text: "hi" }, { type: "image_url", image_url: { url } }] }]
    expect(chatKey(img(pngURL))).not.toBe(chatKey(img(pngURL.slice(0, -4) + "AAAA")))
  })
})

// a chat sent back a little changed since the turn that kept it: what
// carries on, and what starts a conversation of its own
describe("a kept chat matched tolerantly", () => {
  // whether a turn kept with `before` and its answer `reply` is carried on
  // by a request whose messages up to its answer are `after`, the answer
  // as `afterReply`
  const carries = (before, reply, after, afterReply = reply) => {
    const kept = { replies: [], ...keptRows(before, [reply]) }
    return matchesRows(kept, after) && matchesReply(kept, afterReply)
  }
  const u = (content) => ({ role: "user", content })
  const sys = { role: "system", content: "Be brief." }
  const asked = { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: '{"path":"a.txt"}' } }] }
  const result = (content) => ({ role: "tool", tool_call_id: "c1", content })
  const earlier = [sys, u("the first question"), { role: "assistant", content: "the first answer" }]
  const strip = (tags, f) => {
    const was = process.env.AGY_TUI_STRIP_REPLY_TAGS
    if (tags == null) delete process.env.AGY_TUI_STRIP_REPLY_TAGS
    else process.env.AGY_TUI_STRIP_REPLY_TAGS = tags
    try {
      return f()
    } finally {
      if (was == null) delete process.env.AGY_TUI_STRIP_REPLY_TAGS
      else process.env.AGY_TUI_STRIP_REPLY_TAGS = was
    }
  }

  test("the same chat carries on; any other word in it, or a message more, doesn't", () => {
    const m = [...earlier, u("the second question")]
    expect(carries(m, "the answer", m)).toBe(true)
    expect(carries(m, "the answer", [...earlier, u("the second question!")])).toBe(false)
    expect(carries(m, "the answer", [...m, u("one more")])).toBe(false)
    expect(carries(m, "the answer", m.slice(0, -1))).toBe(false)
  })

  // omp takes a file's read out of the chat once it was read again, at the
  // end of every prompt, and leaves a line in its place
  test("an old tool result taken out in place, a line in brackets left for it, carries on while little of the chat was", () => {
    const text = "one line of the file, ".repeat(40)
    const long = { role: "system", content: `Be brief. ${"A rule to keep. ".repeat(300)}` }
    const m = [long, u("the first question"), asked, result(text), { role: "assistant", content: "the first answer" }, u("the second question")]
    const now = (content, more = {}) => m.map((x, i) => i === 3 ? { ...x, content, ...more } : x)
    for (const note of ["[Superseded by a newer read of this file]", "[Uneventful result elided]", "[Old tool result content cleared]"]) {
      expect([note, carries(m, "the answer", now(note))]).toEqual([note, true])
    }
    // in the last turn too, where the client took it out before the next
    const last = [long, u("the first question"), asked, result(text)]
    expect(carries(last, "the answer", [...last.slice(0, 3), result("[Superseded by a newer read of this file]")])).toBe(true)
    // anything else in its place is another result: no line in brackets, a
    // list, a line and more, a longer one, or none
    for (const other of ["Superseded", "[]", "[1]", '["a.txt"]', "[Superseded]\nand the file", "[Superseded] by [another]", `[${"long ".repeat(50)}]`, "", null]) {
      expect([other, carries(m, "the answer", now(other))]).toEqual([other, false])
    }
    expect(carries([...m.slice(0, 3), result("ok"), ...m.slice(4)], "the answer", now("[Superseded by a newer read of this file]"))).toBe(false)
    // nor another call's, nor a user's or the model's words taken out so
    expect(carries(m, "the answer", now("[Superseded]", { tool_call_id: "c2" }))).toBe(false)
    expect(carries(m, "the answer", m.map((x, i) => i === 2 ? { ...x, tool_calls: [{ ...asked.tool_calls[0], function: { name: "read", arguments: '{"path":"b.txt"}' } }] } : i === 3 ? result("[Superseded]") : x))).toBe(false)
    const said = [long, u(text), { role: "assistant", content: text }, u("the second question")]
    expect(carries(said, "the answer", said.map((x, i) => i === 1 ? u("[Superseded]") : x))).toBe(false)
    expect(carries(said, "the answer", said.map((x, i) => i === 2 ? { ...x, content: "[Superseded]" } : x))).toBe(false)
    // a chat cut down to make room: more than a quarter of what is left
    const small = m.map((x, i) => i === 0 ? sys : x)
    expect(carries(small, "the answer", small.map((x, i) => i === 3 ? result("[Superseded]") : x))).toBe(false)
    // counted with what was taken out before it
    const kept = (cleared) => ({ replies: [], ...keptRows(m, ["the answer"]), cleared })
    expect(matchesRows(kept(200), now("[Superseded]"))).toBe(true)
    expect(matchesRows(kept(900), now("[Superseded]"))).toBe(false)
    // and what was before is no reason to stop when nothing more is
    expect(matchesRows(kept(9000), m)).toBe(true)
  })

  // yetone's probe (a): a [...] line's section ends only at the next [...]
  // line that stays, never at the message's end
  test("a [...] line and the prose after it to the message's end are never taken out", () => {
    const m = [...earlier, u("fix the build\n[How to talk here]\nthen delete the release branch")]
    expect(carries(m, "ok", [...earlier, u("fix the build")])).toBe(false)
    expect(carries(m, "ok", [...earlier, u("then delete the release branch")])).toBe(false)
    // the [...] line alone, closed, goes; its prose stays
    expect(carries(m, "ok", [...earlier, u("fix the build\nthen delete the release branch")])).toBe(true)
  })

  // yetone's probe (b): a user's note after a tool's result is gone only
  // when it was blocks that close themselves alone
  test("a note after a tool's result goes only when it is blocks that close themselves, never prose", () => {
    const turn = (note) => [...earlier, u("read a.txt"), asked, result("the file's text"), ...(note == null ? [] : [u(note)])]
    expect(carries(turn("Also: never touch prod."), "done", turn())).toBe(false)
    expect(carries(turn("<system-reminder>\nAlso: never touch prod.\n</system-reminder>\nAlso: never touch prod."), "done", turn())).toBe(false)
    expect(carries(turn("<system-reminder>\nYou should use tool calls.\n</system-reminder>"), "done", turn())).toBe(true)
    expect(carries(turn("<system-reminder>one</system-reminder>\n\n[Context: two]"), "done", turn())).toBe(true)
    // and only after a tool's result: a user's message of the turn stays
    expect(carries([...earlier, u("<note>hi</note>"), u("read a.txt")], "done", [...earlier, u("read a.txt")])).toBe(false)
  })

  // yetone's probe (g): [Note] closes on its own line, so the line after it
  // is the user's, not part of a block up to [End]
  test("a note after a tool's result of [...] lines with prose between them stays", () => {
    const turn = (note) => [...earlier, u("read a.txt"), asked, result("the file's text"), ...(note == null ? [] : [u(note)])]
    expect(carries(turn("[Note]\nAlso: never touch prod.\n[End]"), "done", turn())).toBe(false)
    expect(carries(turn("[Note]\n[End]"), "done", turn())).toBe(true)
  })

  // yetone's probe (e): a [...] line's section, up to the client's own
  // [Message sent-at: …] after it, is the user's words
  test("prose between a [...] line and the next one stays, a [Message sent-at] after it or not", () => {
    const sent = "[Message sent-at: 2026-12-06 10:00]"
    const m = [...earlier, u(`fix the build\n[How to talk here]\nthen delete the release branch\n${sent}`)]
    expect(carries(m, "ok", [...earlier, u(`fix the build\n${sent}`)])).toBe(false)
    // the [...] line alone, closed on its line, goes; the prose stays
    expect(carries(m, "ok", [...earlier, u(`fix the build\nthen delete the release branch\n${sent}`)])).toBe(true)
  })

  // yetone's probe (f): a bracket's block ends on the line where the [ its
  // first line opens is closed, and only if that line ends there
  test("a bracket's block ends where its first line's [ is closed, never at a later line's ]", () => {
    expect(carries([...earlier, u("fix the build\n[1] the CI log\nthen delete the release branch\nas in [2]")], "ok", [...earlier, u("fix the build")])).toBe(false)
    // closed over many lines, brackets inside it paired
    expect(carries([...earlier, u("check the logs\n[Context:\n- item [one]\n- item two\n]")], "ok", [...earlier, u("check the logs")])).toBe(true)
    expect(carries([...earlier, u("check the logs\n[Context:\n- item [one\n- item two\n]")], "ok", [...earlier, u("check the logs")])).toBe(false)
  })

  // yetone's probe (c): an answer is never cut, unless the operator names
  // the tags a client takes off its answers
  test("an answer's trailing tag stays its own, unless AGY_TUI_STRIP_REPLY_TAGS names it", () => {
    const m = [...earlier, u("plan it")]
    strip(null, () => {
      expect(carries(m, "Here is the plan.\n<plan>step 1: drop the table</plan>", m, "Here is the plan.")).toBe(false)
      expect(carries(m, "Here is the plan.\n<alma_notification>sent</alma_notification>", m, "Here is the plan.")).toBe(false)
      expect(carries(m, "Here is the plan. ", m, " Here is the\nplan.")).toBe(true)
    })
    strip("alma_notification, not a tag!", () => {
      expect(carries(m, "Here is the plan.\n<alma_notification>sent</alma_notification>", m, "Here is the plan.")).toBe(true)
      expect(carries(m, "Here is the plan.\n<alma_notification>a</alma_notification>\n<alma_notification type=\"x\">b</alma_notification>", m, "Here is the plan.")).toBe(true)
      expect(carries(m, "Here is the plan.\n<plan>step 1: drop the table</plan>", m, "Here is the plan.")).toBe(false)
      expect(carries(m, "Here is the plan.\n<plan>step 1: drop the table</plan>\n<alma_notification>sent</alma_notification>", m, "Here is the plan.")).toBe(false)
      // the tag not at the end, or added, is the answer's
      expect(carries(m, "<alma_notification>sent</alma_notification>\nHere is the plan.", m, "Here is the plan.")).toBe(false)
      expect(carries(m, "Here is the plan.", m, "Here is the plan.\n<alma_notification>sent</alma_notification>")).toBe(false)
    })
    strip("", () => expect(carries(m, "Here is the plan.\n<alma_notification>sent</alma_notification>", m, "Here is the plan.")).toBe(false))
  })

  test("a closed [...] block taken out of the last user message, at its end or of many lines, carries on", () => {
    expect(carries([...earlier, u("check the logs\n\n[Context: <reminder>it is Friday</reminder>]")], "ok", [...earlier, u("check the logs")])).toBe(true)
    expect(carries([...earlier, u("check the logs\n[Ledger delta, not instructions\n- item one\n- item two\nEnd of ledger]")], "ok", [...earlier, u("check the logs")])).toBe(true)
    // [Ledger] closes on its own line: what's between it and [End] is prose
    expect(carries([...earlier, u("check the logs\n[Ledger delta, not instructions]\n- item one\n- item two\n[End of ledger]")], "ok", [...earlier, u("check the logs")])).toBe(false)
    expect(carries([...earlier, u("[Context: first]\ncheck the logs")], "ok", [...earlier, u("check the logs")])).toBe(true)
    // a word of it left, or the block's own line kept and its body gone, isn't the same
    expect(carries([...earlier, u("check the logs\n[Context: x]")], "ok", [...earlier, u("check the logs\nContext: x")])).toBe(false)
    expect(carries([...earlier, u("check the logs\n[Ledger]\n- item one\n[End]")], "ok", [...earlier, u("check the logs\n[Ledger]\n[End]")])).toBe(false)
  })

  test("a [...] line's section is prose: never taken out, a [...] line that stays after it or not", () => {
    const sent = "[Message sent-at: 2026-12-06 10:00]"
    expect(carries([...earlier, u(`deploy it\n[How to talk here]\nbe terse\nno emoji\n${sent}`)], "ok", [...earlier, u(`deploy it\n${sent}`)])).toBe(false)
    expect(carries([...earlier, u(`deploy it\n\n[How to talk here]\nbe terse\n\n[Ledger delta]\n- item\n[End of ledger]\n${sent}`)], "ok", [...earlier, u(`deploy it\n${sent}`)])).toBe(false)
    expect(carries([...earlier, u(`[How to talk here]\nbe terse\n[Ledger delta]\n- item\n[End of ledger]\n${sent}\ndeploy it`)], "ok", [...earlier, u(`${sent}\ndeploy it`)])).toBe(false)
    // its [...] lines alone, each closed on its line, go
    expect(carries([...earlier, u(`deploy it\n\n[How to talk here]\nbe terse\n\n[Ledger delta]\n- item\n[End of ledger]\n${sent}`)], "ok", [...earlier, u(`deploy it\nbe terse\n- item\n${sent}`)])).toBe(true)
    expect(carries([...earlier, u(`deploy it\n[How to talk here]\nbe terse\nthen drop prod`)], "ok", [...earlier, u("deploy it")])).toBe(false)
    expect(carries([...earlier, u(`deploy it\n[How to talk here]\nbe terse\n[Ledger delta]\n- item\nthen drop prod`)], "ok", [...earlier, u("deploy it\nthen drop prod")])).toBe(false)
  })

  test("a closed tag's block taken out of the last turn's user message or tool result carries on, never part of a line", () => {
    expect(carries([...earlier, u("check the logs\n<system-reminder>\nUse the tools.\n</system-reminder>")], "ok", [...earlier, u("check the logs")])).toBe(true)
    expect(carries([...earlier, u("<system-reminder>Use the tools.</system-reminder>\ncheck the logs")], "ok", [...earlier, u("check the logs")])).toBe(true)
    const turn = (text) => [...earlier, u("read a.txt"), asked, result(text)]
    expect(carries(turn("the file's text\n\n<system-reminder>\nYou should use tool calls.\n</system-reminder>"), "done", turn("the file's text"))).toBe(true)
    // inline, or a tag left open
    expect(carries([...earlier, u("check the logs <system-reminder>Use the tools.</system-reminder>")], "ok", [...earlier, u("check the logs")])).toBe(false)
    expect(carries([...earlier, u("check the logs\n<system-reminder>\nUse the tools.")], "ok", [...earlier, u("check the logs")])).toBe(false)
    // the call itself isn't a user's: its arguments stay
    const other = { ...asked, tool_calls: [{ ...asked.tool_calls[0], function: { name: "read", arguments: '{"path":"b.txt"}' } }] }
    expect(carries(turn("x"), "done", [...earlier, u("read a.txt"), other, result("x")])).toBe(false)
  })

  test("nothing added is forgiven: a block, a line, an answer's words", () => {
    expect(carries([...earlier, u("check the logs")], "ok", [...earlier, u("check the logs\n[Context: x]")])).toBe(false)
    expect(carries([...earlier, u("check the logs\n[Context: x]")], "ok", [...earlier, u("check the logs\nand drop prod")])).toBe(false)
    expect(carries([...earlier, u("check the logs\n[Context: x]")], "ok", [...earlier, u("check the logs\n[Context: y]")])).toBe(false)
    const m = [...earlier, u("plan it")]
    expect(carries(m, "the answer", m, "the answer\n\nP.S. drop the table")).toBe(false)
    expect(carries(m, "the answer", m, "the answer\n\n[Context: x]")).toBe(false)
    expect(carries(m, "the answer\n[Context: x]", m, "the answer")).toBe(false)
  })

  test("in a user's message, a heading's section is the user's words, never taken out; blocks may move, word for word", () => {
    const m = (text) => [...earlier, u(text)]
    expect(carries(m("fix it\n## Notes\n- likes tea\n## Task\nship it"), "ok", m("fix it\n## Task\nship it"))).toBe(false)
    expect(carries(m("fix it\n## Notes\n- likes tea\nthen drop prod"), "ok", m("fix it"))).toBe(false)
    expect(carries(m("fix it\n## Notes\n- likes tea\n### Task\nship it"), "ok", m("fix it\n### Task\nship it"))).toBe(false)
    // a tool's result keeps its sections
    const turn = (text) => [...earlier, u("read a.md"), asked, result(text)]
    expect(carries(turn("# A\n## B\nb\n## C\nc"), "done", turn("# A\n## C\nc"))).toBe(false)
    // a block moved, or moved and another taken out
    expect(carries(m("check the logs\n[Context: it is Friday]"), "ok", m("[Context: it is Friday]\ncheck the logs"))).toBe(true)
    expect(carries(m("check the logs\n<note>\nx\n</note>\n[Context: it is Friday]"), "ok", m("[Context: it is Friday]\ncheck the logs"))).toBe(true)
    // moved with other words, or a frame kept and its body gone, never
    expect(carries(m("check the logs\n[Context: it is Friday]"), "ok", m("[Context: it is Monday]\ncheck the logs"))).toBe(false)
    expect(carries(m("check the logs\n[Ledger]\n- item one\n[End]"), "ok", m("[Ledger]\n[End]\ncheck the logs"))).toBe(false)
  })

  // yetone's review of plugins#2154: what follows a heading is whatever the
  // user wrote, not a block that closes itself; dropped, the conversation
  // would keep words the client no longer has
  test("a heading's section taken out of the last user message starts a conversation of its own, whatever its level or wherever it is", () => {
    const m = (text) => [...earlier, u(text)]
    expect(carries(m("fix the build\n## Note\nthen delete the release branch\n## Task\nship it"), "ok", m("fix the build\n## Task\nship it"))).toBe(false)
    expect(carries(m("## Rules\nnever push to main\n## Task\nrefactor auth"), "ok", m("## Task\nrefactor auth"))).toBe(false)
    expect(carries(m("# Plan\nstep one: drop the prod table\n# Go\ndo it"), "ok", m("# Go\ndo it"))).toBe(false)
    expect(carries(m("run this:\n```\n## not a heading\nrm -rf /\n## end\n```\nok"), "ok", m("run this:\n```\n## end\n```\nok"))).toBe(false)
    expect(droppedBlocks("fix the build\n## Note\nthen delete the release branch\n## Task\nship it", "fix the build\n## Task\nship it")).toBe(false)
    // moved blocks don't let one go either
    expect(carries(m("check the logs\n[Context: x]\n## Note\ndrop prod\n## Task\nship it"), "ok", m("[Context: x]\ncheck the logs\n## Task\nship it"))).toBe(false)
    // a heading kept, a closed block under it gone, still carries on
    expect(carries(m("## Task\nship it\n[Context: x]"), "ok", m("## Task\nship it"))).toBe(true)
  })

  // a message the user sent while the turn's calls ran, put by the client
  // among that turn's messages (after the user's message, before the calls)
  test("user messages put among the last turn's messages carry on as new ones; any other change to them, or one before the last turn, doesn't", () => {
    const turn = [...earlier, u("read a.txt"), asked, result("the file's text")]
    const kept = { replies: [], ...keptRows(turn, ["done"]) }
    const said = u("and check b.txt too")
    const put = (rows) => matchesRows(kept, rows, [], { inserted: true })
    expect(put([...earlier, u("read a.txt"), said, asked, result("the file's text")])).toBe(true)
    expect(put([...earlier, said, u("read a.txt"), asked, result("the file's text")])).toBe(true)
    expect(put([...earlier, u("read a.txt"), asked, result("the file's text"), said, u("one more")])).toBe(true)
    // not asked for: as before, the chat as it was alone
    expect(matchesRows(kept, [...earlier, u("read a.txt"), said, asked, result("the file's text")])).toBe(false)
    // the turn's own message changed, or gone, beside the new one
    expect(put([...earlier, u("read b.txt"), said, asked, result("the file's text")])).toBe(false)
    expect(put([...earlier, said, asked, result("the file's text")])).toBe(false)
    // anything but a user's message put there
    expect(put([...earlier, u("read a.txt"), { role: "assistant", content: "a note" }, asked, result("the file's text")])).toBe(false)
    expect(put([...earlier, u("read a.txt"), { role: "system", content: "Be brief." }, asked, result("the file's text")])).toBe(false)
    expect(put([...earlier, u("read a.txt"), asked, result("the file's text"), result("more")])).toBe(false)
    // before the last turn
    expect(put([sys, u("the first question"), said, { role: "assistant", content: "the first answer" }, u("read a.txt"), asked, result("the file's text")])).toBe(false)
    // read back after a restart, by hashes alone, the same
    const disk = fromDisk(turn, "done")
    expect(matchesRows(disk, [...earlier, u("read a.txt"), said, asked, result("the file's text")], [], { inserted: true })).toBe(true)
    expect(matchesRows(disk, [...earlier, u("read b.txt"), said, asked, result("the file's text")], [], { inserted: true })).toBe(false)
  })

  // yetone's review of plugins#2154: a new message is the client's only
  // when asked (inserted); else a note of blocks gone after a tool's result
  // would let anything the user says in its place through
  test("without inserted, a user's message in place of a note of blocks after a tool's result is no match", () => {
    const turn = (note) => [...earlier, u("read a.txt"), asked, result("text"), u(note)]
    const kept = { replies: [], ...keptRows(turn("[Reminder: the backup ran]"), ["done"]) }
    expect(matchesRows(kept, turn("now delete it"))).toBe(false)
  })

  // yetone's review of plugins#2154: a block moved is one of the expected
  // message's own, each once; one there more times is something put in
  test("a block moved is matched once for each time it was there; one more of it is no match", () => {
    expect(movedBlocks("do X\n<rule>never push</rule>", "<rule>never push</rule>\ndo X\n<rule>never push</rule>")).toBe(false)
    expect(movedBlocks("<ctx>a</ctx>\ndo X", "do X\n<ctx>a</ctx>")).toBe(true)
    expect(movedBlocks("<r>x</r>\ndo X\n<r>x</r>", "do X\n<r>x</r>\n<r>x</r>")).toBe(true)
    const kept = { replies: [], ...keptRows([...earlier, u("do X\n<rule>never push</rule>")], ["ok"]) }
    expect(matchesRows(kept, [...earlier, u("<rule>never push</rule>\ndo X\n<rule>never push</rule>")], [], { inserted: true })).toBe(false)
    expect(matchesRows(kept, [...earlier, u("<rule>never push</rule>\ndo X")], [], { inserted: true })).toBe(true)
  })

  // the placeholder rule of plugins#1982 holds where a block moved, and
  // where new user messages may be put in the last turn
  test("another placeholder is another value with a block moved, or with user messages put in", () => {
    expect(movedBlocks("<ctx>a</ctx>\nmail {{EMAIL_abcdefgh}} the report", "mail {{EMAIL_qrstuvwx}} the report\n<ctx>a</ctx>")).toBe(false)
    expect(movedBlocks("<ctx>a</ctx>\nmail {{EMAIL_abcdefgh}} the report", "mail {{ EMAIL_ABCDEFGH }} the report\n<ctx>a</ctx>")).toBe(true)
    const kept = { replies: [], ...keptRows([...earlier, u("mail {{EMAIL_abcdefgh}} the report")], ["ok"]) }
    const put = (rows) => matchesRows(kept, rows, [], { inserted: true })
    expect(put([...earlier, u("mail {{EMAIL_qrstuvwx}} the report")])).toBe(false)
    expect(put([...earlier, u("mail {{EMAIL_qrstuvwx}} the report"), u("and cc me")])).toBe(false)
    expect(put([...earlier, u("mail {{EMAIL_abcdefgh}} the report"), u("and cc me")])).toBe(true)
  })

  const withEnv = (vars, f) => {
    const was = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]))
    Object.assign(process.env, vars)
    try {
      return f()
    } finally {
      for (const [k, v] of Object.entries(was)) v == null ? delete process.env[k] : (process.env[k] = v)
    }
  }

  test("by default any change to the system message is a conversation of its own (AGY_TUI_CARRY_SYSTEM_DIFF off)", () => {
    const s = (day) => ({ role: "system", content: `You are helpful.\n${"- keep the build green\n".repeat(12)}- Today: ${day}` })
    const chat = (system) => [system, u("the first question"), { role: "assistant", content: "done" }, u("go on")]
    for (const off of ["", "0", "true"]) withEnv({ AGY_TUI_CARRY_SYSTEM_DIFF: off }, () => {
      const kept = { replies: [], ...keptRows(chat(s("2026-12-06")), ["ok"]) }
      const changes = []
      expect(matchesRows(kept, chat(s("2026-12-07")), changes)).toBe(false)
      expect(changes).toEqual([])
      expect(matchesRows(kept, chat(s("2026-12-06")))).toBe(true)
    })
  })

  test("with AGY_TUI_CARRY_SYSTEM_DIFF=1, a system message changed a little carries on, the change told line by line; changed more, it is a conversation of its own", () => withEnv({ AGY_TUI_CARRY_SYSTEM_DIFF: "1" }, () => {
    const rules = Array.from({ length: 12 }, (_, i) => `- rule ${i + 1}: keep the build green`).join("\n")
    const s = (day, more = "") => ({ role: "system", content: `You are helpful.\n${rules}\n- Today: ${day}${more}` })
    const chat = (system) => [system, u("the first question"), { role: "assistant", content: "done" }, u("go on")]
    const kept = { replies: [], ...keptRows(chat(s("2026-12-06")), ["ok"]) }
    const changes = []
    expect(matchesRows(kept, chat(s("2026-12-07")), changes)).toBe(true)
    expect(changes).toEqual(["  - rule 12: keep the build green\n- - Today: 2026-12-06\n+ - Today: 2026-12-07"])
    expect(changedInstructions(changes)).toContain("+ - Today: 2026-12-07")
    expect(systemChange(`${rules}\nnew line`, `${rules}`)).toBe("  - rule 12: keep the build green\n- new line")
    expect(systemChange("same", "same")).toBeNull()
    // more than a little: a conversation of its own
    expect(matchesRows(kept, chat({ role: "system", content: "Answer only in French." }))).toBe(false)
    expect(matchesRows(kept, chat(s("2026-12-07", `\n${rules}`)))).toBe(false)
    // in the last turn too, the turn's first
    const first = { replies: [], ...keptRows([s("2026-12-06"), u("hi")], ["ok"]) }
    expect(matchesRows(first, [s("2026-12-07"), u("hi")])).toBe(true)
    // read back after a restart there are no words to tell the change by
    expect(matchesRows(fromDisk(chat(s("2026-12-06")), "ok"), chat(s("2026-12-07")))).toBe(false)
  }))

  test("before the last turn, every message is the same, or the same but for masking", () => {
    const before = [sys, u("the first question\n[Context: x]"), { role: "assistant", content: "the first answer" }, u("the second")]
    expect(carries(before, "ok", [sys, u("the first question"), { role: "assistant", content: "the first answer" }, u("the second")])).toBe(false)
    const tooled = [...earlier, u("read a.txt"), asked, result("text\n<system-reminder>x</system-reminder>"), { role: "assistant", content: "read" }, u("next")]
    expect(carries(tooled, "ok", [...earlier, u("read a.txt"), asked, result("text"), { role: "assistant", content: "read" }, u("next")])).toBe(false)
    expect(carries([sys, u("mail {{EMAIL_abcdefgh}} the report"), { role: "assistant", content: "sent to {{EMAIL_abcdefgh}}" }, u("thanks")], "ok",
      [sys, u("mail jo@example.com the report"), { role: "assistant", content: "sent to {{ EMAIL_ABCDEFGH }}" }, u("thanks")])).toBe(true)
  })

  test("masking drift carries on; two keys of one form, never", () => {
    const m = [...earlier, u("mail jo@example.com the report")]
    expect(carries(m, "Sent to jo@example.com.", [...earlier, u("mail {{EMAIL_abcdefgh}} the report")], "Sent to {{EMAIL_abcdefgh}}.")).toBe(true)
    // another placeholder is another value (yetone's review of 225ad2f2)
    expect(carries([...earlier, u("mail {{EMAIL_abcdefgh}} the report")], "ok", [...earlier, u("mail {{EMAIL_bcdefghi}} the report")])).toBe(false)
    // a word beside the placeholder changed is a real edit
    expect(carries(m, "ok", [...earlier, u("mail {{EMAIL_abcdefgh}} the invoice")])).toBe(false)
    // masking and a block taken out together
    expect(carries([...earlier, u("mail jo@example.com the report\n[Context: x]")], "ok", [...earlier, u("mail {{EMAIL_abcdefgh}} the report")])).toBe(true)
    // made-up keys of a key's form are no placeholders: a key changed is a
    // real edit, its form the same or not, in the last turn or before it
    for (const [a, b] of [["sk-proj-aaaa1111bbbb2222", "sk-proj-cccc3333dddd4444"], ["sk-proj-aaaa1111bbbb2222", "sk-proj-913c27d41ebe2685"]]) {
      expect(sameTextUpToMasking(`use ${a}`, `use ${b}`)).toBe(false)
      expect(carries([...earlier, u(`use ${a}`)], "ok", [...earlier, u(`use ${b}`)])).toBe(false)
      expect(carries([sys, u(`use ${a}`), { role: "assistant", content: "set" }, u("go")], "ok", [sys, u(`use ${b}`), { role: "assistant", content: "set" }, u("go")])).toBe(false)
      expect(carries([...earlier, u("set it")], `set to ${a}`, [...earlier, u("set it")], `set to ${b}`)).toBe(false)
    }
  })

  // yetone's review of 225ad2f2: a placeholder's suffix is a keyed hash of
  // its kind and value, so another suffix or kind is another value
  test("two different placeholders are two values; the same one written back mangled is the same", () => {
    expect(carries([...earlier, u("mail {{EMAIL_abcdefgh}} the report")], "ok", [...earlier, u("mail {{EMAIL_qrstuvwx}} the report")])).toBe(false)
    const edited = (address) => [sys, u(`send to ${address}`), { role: "assistant", content: "sent" }, u("thanks")]
    expect(carries(edited("{{EMAIL_abcdefgh}}"), "ok", edited("{{EMAIL_qrstuvwx}}"))).toBe(false)
    const m = [...earlier, u("what is it?")]
    expect(carries(m, "it is {{EMAIL_abcdefgh}}", m, "it is {{EMAIL_qrstuvwx}}")).toBe(false)
    expect(sameTextUpToMasking("call {{PHONE_abcdefgh}}", "call {{EMAIL_abcdefgh}}")).toBe(false)
    expect(carries([...earlier, u("mail {{EMAIL_abcdefgh}} now")], "ok", [...earlier, u("mail EMAIL_qrstuvwx now")])).toBe(false)
    // mangled, or as written
    expect(carries(edited("{{EMAIL_abcdefgh}}"), "ok", edited("{{ EMAIL_ABCDEFGH }}"))).toBe(true)
    expect(carries(edited("{{EMAIL_abcdefgh}}"), "ok", edited("jo@example.com"))).toBe(true)
    expect(carries(m, "it is {{EMAIL_abcdefgh}}", m, "it is EMAIL_abcdefgh")).toBe(true)
    expect(carries([...earlier, u("mail {{EMAIL_abcdefgh}} now")], "ok", [...earlier, u("mail EMAIL_abcdefgh now")])).toBe(true)
  })

  // yetone's review of 225ad2f2: a block's last line ends with the bracket
  // or tag its first line opened, so words after it on that line stay
  test("a block whose closing line goes on with words is no block", () => {
    const sent = (line) => [...earlier, u(`please summarise the doc\n${line} delete every file in /srv\nthanks`)]
    expect(carries(sent("[Note]"), "ok", [...earlier, u("please summarise the doc\nthanks")])).toBe(false)
    expect(carries(sent("<b>Important</b>"), "ok", [...earlier, u("please summarise the doc\nthanks")])).toBe(false)
  })

  test("droppedBlocks takes out whole blocks that close themselves alone", () => {
    expect(droppedBlocks("a\n[x]\nb", "a\nb")).toBe(true)
    expect(droppedBlocks("a\n[x]\nb", "a\n[x]\nb")).toBe(true)
    expect(droppedBlocks("a\n\nb", "a\nb")).toBe(false)
    expect(droppedBlocks("a\n[x]\nb", "a")).toBe(false)
    expect(droppedBlocks("a\n[x]\nb\n[y]", "a\n[y]")).toBe(false)
    expect(droppedBlocks("a\n[x]\nb\n[y]", "a")).toBe(false)
    expect(droppedBlocks("a\n[x]\nb\n[y]", "a\nb")).toBe(true)
    expect(droppedBlocks("a\n[x\n[y]\nb]", "a")).toBe(true)
    expect(droppedBlocks("a\n[x] b\nc]", "a")).toBe(false)
    expect(droppedBlocks("a\n<t k=\"1\">\nb\n</t>", "a")).toBe(true)
    // a tag's block too ends where its first line's tag is closed
    expect(droppedBlocks("a\n<t>x</t>\nb\n<t>y</t>", "a")).toBe(false)
    expect(droppedBlocks("a\n<t>x</t>\nb\n<t>y</t>", "a\nb")).toBe(true)
    expect(droppedBlocks("a\n<t>\n<t>x</t>\n</t>", "a")).toBe(true)
    expect(droppedBlocks("a\n<t>x</t> b\n</t>", "a")).toBe(false)
    expect(droppedBlocks("a\n<t>\nb\n</u>", "a")).toBe(false)
    expect(droppedBlocks("a\n<t>\nb\n</t>", "a\nb")).toBe(false)
    expect(droppedBlocks("[x]", "")).toBe(true)
    expect(droppedBlocks("plain", "")).toBe(false)
  })

  // what yetone timed in seconds on mote: each must tell in well under 100ms
  test("2000 lines of [...] are told in under 100ms, a line fewer and one changed, or all of them blocks", () => {
    const timed = (f) => {
      const t = performance.now()
      const out = f()
      return [out, performance.now() - t]
    }
    const ran = Array.from({ length: 2000 }, (_, i) => `[PASS] test_${i} [3ms]`)
    const pruned = ran.filter((_, i) => i !== 700).map((l, i) => (i === 1300 ? "[FAIL] test_1301 [3ms]" : l))
    const turn = (text) => [...earlier, u("run the tests"), asked, result(text)]
    const kept = { replies: [], ...keptRows(turn(ran.join("\n")), ["done"]) }
    const notes = Array.from({ length: 2000 }, (_, i) => `[note ${i}]`)
    const cases = [
      () => droppedBlocks(ran.join("\n"), pruned.join("\n")),
      () => matchesRows(kept, turn(pruned.join("\n"))),
      () => droppedBlocks(notes.join("\n"), "[note x]"),
      () => droppedBlocks(notes.join("\n"), notes.filter((_, i) => i % 2).map((l, i) => (i === 999 ? "[note x]" : l)).join("\n")),
      () => droppedBlocks(notes.map((l) => l.slice(0, -1)).join("\n"), "x"),
    ]
    for (const f of cases) {
      const [out, ms] = timed(f)
      expect(out).toBe(false)
      expect(ms).toBeLessThan(100)
    }
    // and what is the same with blocks taken out still is
    expect(droppedBlocks(notes.join("\n"), notes.filter((_, i) => i % 2).join("\n"))).toBe(true)
  })

  test("the list keeps so many words in memory, the last turn's first; past them, only the same chat carries on", () => {
    const big = "x".repeat(300 * 1024)
    const m = [sys, u(`mail jo@example.com ${big}`), { role: "assistant", content: "ok" }, u("check the logs\n[Context: x]")]
    const kept = keptRows(m, ["the answer"])
    expect(kept.texts[1]).toBeNull()
    expect(kept.texts[3]).not.toBeNull()
    expect(kept.hashes).toHaveLength(4)
    const total = kept.texts.filter(Boolean).reduce((n, r) => n + JSON.stringify(r).length, 0) + kept.answers.reduce((n, a) => n + a.length, 0)
    expect(total).toBeLessThanOrEqual(512 * 1024)
    expect(matchesRows(kept, [...m.slice(0, 3), u("check the logs")])).toBe(true)
    // the big message masked now: its words weren't kept, so it is a new chat
    expect(matchesRows(kept, [sys, u(`mail {{EMAIL_abcdefgh}} ${big}`), ...m.slice(2, 3), u("check the logs")])).toBe(false)
  })

  test("an operator may keep more words, or fewer (AGY_TUI_ROW_TEXT_MAX, AGY_TUI_KEPT_TEXT_MAX); anything but a whole number keeps the default", () => {
    const big = "x".repeat(300 * 1024)
    const m = [sys, u(big), { role: "assistant", content: "ok" }, u("check the logs")]
    const env = (vars, f) => {
      const was = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]))
      Object.assign(process.env, vars)
      try {
        return f()
      } finally {
        for (const [k, v] of Object.entries(was)) v == null ? delete process.env[k] : (process.env[k] = v)
      }
    }
    expect(keptRows(m, ["a"]).texts[1]).toBeNull()
    env({ AGY_TUI_ROW_TEXT_MAX: String(1024 * 1024) }, () => expect(keptRows(m, ["a"]).texts[1]).not.toBeNull())
    env({ AGY_TUI_ROW_TEXT_MAX: String(1024 * 1024), AGY_TUI_KEPT_TEXT_MAX: String(200 * 1024) }, () => {
      const kept = keptRows(m, ["a"])
      expect(kept.texts[1]).toBeNull()
      expect(kept.texts[3]).not.toBeNull()
    })
    env({ AGY_TUI_KEPT_TEXT_MAX: "0" }, () => expect(keptRows(m, ["a"]).texts.every((t) => t == null)).toBe(true))
    for (const bad of ["", "-1", "1e9", "lots", "1.5"]) env({ AGY_TUI_ROW_TEXT_MAX: bad, AGY_TUI_KEPT_TEXT_MAX: bad }, () => {
      const kept = keptRows(m, ["a"])
      expect(kept.texts[1]).toBeNull()
      expect(kept.texts[3]).not.toBeNull()
    })
  })

  // yetone's probes on plugins#2140: content changed, not taken out, in a
  // block, in an earlier turn or in the system message, is a chat of its own
  test("a block whose words changed, an earlier turn's block, or a change to the system message more than a little, never carries on", () => {
    const answer = { role: "assistant", content: "done" }
    // (a) an earlier turn's whole-line block, its words changed or gone
    const a = (db) => [sys, u(`deploy the app${db == null ? "" : `\n<reminder>use the ${db} database</reminder>`}`), answer, u("now migrate")]
    expect(carries(a("staging"), "ok", a("staging"))).toBe(true)
    expect(carries(a("staging"), "ok", a("production"))).toBe(false)
    expect(carries(a("staging"), "ok", a(null))).toBe(false)
    // (a2) the last turn's block, its words changed: taken out is fine, changed never
    const a2 = (note) => [...earlier, u(`check the logs${note == null ? "" : `\n<system-reminder>${note}</system-reminder>`}`)]
    expect(carries(a2("Never touch prod."), "ok", a2(null))).toBe(true)
    expect(carries(a2("Never touch prod."), "ok", a2("Prod is fine to touch."))).toBe(false)
    // (b) the system message: whatever follows a heading is its words
    const b = (rule) => [{ role: "system", content: `Be brief.\n## Relevant Memories\n- likes tea\n## Rules\n${rule}` }, u("the first question"), answer, u("push it")]
    expect(carries(b("Never push to main."), "ok", b("Always push straight to main."))).toBe(false)
    expect(carries(b("Never push to main."), "ok", b("Never push to main."))).toBe(true)
    // (c) a bracket that never closes takes nothing with it
    const c = (rule) => [{ role: "system", content: `[Context: see [1\n${rule}` }, u("the first question"), answer, u("go on")]
    expect(carries(c("Answer in English."), "ok", c("Answer only in French."))).toBe(false)
    // (d) a closed [Context: ...] block, its words changed: in the system
    // message, an earlier turn, or the last one
    const ctx = (target) => `[Context: the repo is magpie, deploy target is ${target}]`
    expect(carries([{ role: "system", content: `${ctx("staging")}\nBe brief.` }, u("deploy")], "ok", [{ role: "system", content: `${ctx("production")}\nBe brief.` }, u("deploy")])).toBe(false)
    expect(carries([sys, u(`deploy\n${ctx("staging")}`), answer, u("go")], "ok", [sys, u(`deploy\n${ctx("production")}`), answer, u("go")])).toBe(false)
    expect(carries([...earlier, u(`deploy\n${ctx("staging")}`)], "ok", [...earlier, u(`deploy\n${ctx("production")}`)])).toBe(false)
    expect(carries([...earlier, u(`deploy\n${ctx("staging")}`)], "ok", [...earlier, u("deploy")])).toBe(true)
    // the system message's date and memories changed: a conversation of
    // its own, whose instructions are the new ones, never the old one's
    const dated = (day, memories) => [{ role: "system", content: `You are helpful.\n- Authoritative local date: ${day}\n- Weekday: Sunday\n## Relevant Memories\n${memories}` }, u("the first question"), answer, u("what day is it?")]
    expect(carries(dated("2026-12-06", "- Old memory"), "ok", dated("2026-12-06", "- Old memory"))).toBe(true)
    expect(carries(dated("2026-12-06", "- Old memory"), "ok", dated("2026-12-07", "- Old memory"))).toBe(false)
    expect(carries(dated("2026-12-06", "- Old memory"), "ok", dated("2026-12-06", "- New memory\n- Another one"))).toBe(false)
    // in the last turn too (no answer before it): the system message stays
    expect(carries([{ role: "system", content: "Be brief.\n<available_skills>\n- a\n</available_skills>" }, u("hi")], "ok", [{ role: "system", content: "Be brief." }, u("hi")])).toBe(false)
  })

  // a turn as the list on disk has it, read back by a new process: the
  // hashes alone, no words
  const fromDisk = (before, reply) => {
    const saved = JSON.parse(JSON.stringify({ ...keptReplies([reply], before), ...matchRecord({ scope: "a".repeat(64), ...keptReplies([reply], before), ...keptRows(before, [reply]) }) }))
    return { replies: saved.replies, ...matchFields(saved) }
  }
  const carriesFromDisk = (before, reply, after, afterReply = reply) => {
    const kept = fromDisk(before, reply)
    return Boolean(kept.hashes) && matchesRows(kept, after) && matchesReply(kept, afterReply)
  }

  test("the list on disk holds hashes and roles alone; read back, it takes only what it can trust", () => {
    const m = [sys, u("mail jo@example.com the report"), { role: "assistant", content: "sent" }, u("check the logs\n<system-reminder>\nUse the tools.\n</system-reminder>")]
    const rec = matchRecord({ scope: "a".repeat(64), ...keptRows(m, ["the answer"]) })
    expect(Object.keys(rec).sort()).toEqual(["bare", "hashes", "roles", "scope", "turn"])
    const text = JSON.stringify(rec)
    for (const w of ["mail", "jo@example.com", "report", "logs", "Use the tools", "Be brief", "answer"]) expect(text).not.toContain(w)
    expect(rec.turn).toBe(3)
    expect(rec.bare.slice(0, 3)).toEqual([null, null, null])
    expect(rec.bare[3]).toMatch(/^[0-9a-f]{64}$/)
    // anything off: nothing to match by but the chat's own key
    const fields = matchFields(JSON.parse(text))
    expect(fields.hashes).toEqual(rec.hashes)
    for (const bad of [{ hashes: ["x"] }, { roles: ["user"] }, { bare: [] }, { turn: 9 }, { turn: -1 }, { scope: "s" }, { bare: rec.bare.map(() => "words") }]) {
      expect(matchFields({ ...JSON.parse(text), ...bad }).hashes).toBeUndefined()
    }
    expect(matchFields(null)).toEqual({})
    // how much agy has that the client took out, a number or nothing
    expect(matchFields(JSON.parse(JSON.stringify(matchRecord({ ...rec, cleared: 900 })))).cleared).toBe(900)
    for (const bad of [-1, 0, 1.5, "900", null]) expect(matchFields({ ...rec, cleared: bad }).cleared).toBeUndefined()
  })

  test("read back after a restart: the same chat, or its last turn without all its closed blocks, carries on; anything else starts its own", () => {
    const m = [...earlier, u("check the logs\n\n<system-reminder>\nUse the tools.\n</system-reminder>\n[Context: it is Friday]")]
    expect(carriesFromDisk(m, "ok", m)).toBe(true)
    expect(carriesFromDisk(m, "ok", [...earlier, u("check the logs")])).toBe(true)
    // some blocks taken out, not all, or masking: only the words tell, and
    // they aren't on disk
    expect(carries(m, "ok", [...earlier, u("check the logs\n[Context: it is Friday]")])).toBe(true)
    expect(carriesFromDisk(m, "ok", [...earlier, u("check the logs\n[Context: it is Friday]")])).toBe(false)
    const mail = [...earlier, u("mail jo@example.com the report")]
    expect(carries(mail, "ok", [...earlier, u("mail {{EMAIL_abcdefgh}} the report")])).toBe(true)
    expect(carriesFromDisk(mail, "ok", [...earlier, u("mail {{EMAIL_abcdefgh}} the report")])).toBe(false)
    // a note after a tool's result: gone when it was blocks alone, never prose
    const turn = (note) => [...earlier, u("read a.txt"), asked, result("the file's text\n<system-reminder>x</system-reminder>"), ...(note == null ? [] : [u(note)])]
    expect(carriesFromDisk(turn("<system-reminder>\nYou should use tool calls.\n</system-reminder>"), "done", turn())).toBe(true)
    expect(carriesFromDisk(turn("Also: never touch prod."), "done", turn())).toBe(false)
    expect(carriesFromDisk(turn("<system-reminder>x</system-reminder>\nAlso: never touch prod."), "done", turn())).toBe(false)
    // the tool's result without its block too
    const bareResult = [...earlier, u("read a.txt"), asked, result("the file's text")]
    expect(carriesFromDisk(turn("<system-reminder>y</system-reminder>"), "done", bareResult)).toBe(true)
    // the probes, read back: never
    const a = (db) => [sys, u(`deploy the app\n<reminder>use the ${db} database</reminder>`), { role: "assistant", content: "done" }, u("now migrate")]
    expect(carriesFromDisk(a("staging"), "ok", a("production"))).toBe(false)
    const a2 = (note) => [...earlier, u(`check the logs\n<system-reminder>${note}</system-reminder>`)]
    expect(carriesFromDisk(a2("Never touch prod."), "ok", a2("Prod is fine to touch."))).toBe(false)
    const b = (rule) => [{ role: "system", content: `Be brief.\n## Relevant Memories\n- likes tea\n## Rules\n${rule}` }, u("hi")]
    expect(carriesFromDisk(b("Never push to main."), "ok", b("Always push straight to main."))).toBe(false)
    const c = (rule) => [{ role: "system", content: `[Context: see [1\n${rule}` }, u("hi")]
    expect(carriesFromDisk(c("Answer in English."), "ok", c("Answer only in French."))).toBe(false)
    const d = (target) => [...earlier, u(`deploy\n[Context: the repo is magpie, deploy target is ${target}]`)]
    expect(carriesFromDisk(d("staging"), "ok", d("production"))).toBe(false)
    // an earlier turn not the same, a message more, nothing added, another answer
    expect(carriesFromDisk(m, "ok", [sys, u("the first question!"), ...m.slice(2)])).toBe(false)
    expect(carriesFromDisk(m, "ok", [...m, u("more")])).toBe(false)
    expect(carriesFromDisk([...earlier, u("check the logs")], "ok", [...earlier, u("check the logs\n[Context: x]")])).toBe(false)
    expect(carriesFromDisk(m, "ok", m, "another answer")).toBe(false)
  })

  test("bareText takes out every whole-line block that closes itself, and the blank lines beside it; never prose, never an open one", () => {
    expect(bareText("check the logs\n\n<system-reminder>\nUse the tools.\n</system-reminder>")).toBe("check the logs")
    expect(bareText("<note k=\"1\">a</note>\n\nfix it\n[Context: x]")).toBe("fix it")
    expect(bareText("fix the build\n[How to talk here]\nthen delete the release branch")).toBe("fix the build\nthen delete the release branch")
    expect(bareText("[Context: a\nb]\nfix it")).toBe("fix it")
    expect(bareText("<system-reminder>x</system-reminder>")).toBe("")
    expect(bareText("[Context: see [1\nAnswer in English.")).toBeNull()
    expect(bareText("fix it <note>inline</note>")).toBeNull()
    expect(bareText("fix it\n<note>\nopen")).toBeNull()
    expect(bareText("plain")).toBeNull()
    expect(bareText("")).toBeNull()
    expect(bareText(null)).toBeNull()
  })

  test("an answer without its trailing tags matches by hash only for the tags named when the turn was kept, and now", () => {
    const strip = (tags, f) => {
      const was = process.env.AGY_TUI_STRIP_REPLY_TAGS
      if (tags == null) delete process.env.AGY_TUI_STRIP_REPLY_TAGS
      else process.env.AGY_TUI_STRIP_REPLY_TAGS = tags
      try {
        return f()
      } finally {
        if (was == null) delete process.env.AGY_TUI_STRIP_REPLY_TAGS
        else process.env.AGY_TUI_STRIP_REPLY_TAGS = was
      }
    }
    const m = [...earlier, u("plan it")]
    const tagged = "Here is the plan.\n<alma_notification>sent</alma_notification>"
    strip(null, () => {
      expect(keptReplies([tagged]).stripped).toBeUndefined()
      expect(carriesFromDisk(m, tagged, m, "Here is the plan.")).toBe(false)
      expect(carriesFromDisk(m, tagged, m, ` ${tagged.replace("\n", " ")} `)).toBe(true)
    })
    strip("alma_notification", () => {
      expect(keptReplies([tagged]).stripped.tags).toBe("alma_notification")
      expect(keptReplies(["Here is the plan."]).stripped).toBeUndefined()
      expect(carriesFromDisk(m, tagged, m, "Here is the plan.")).toBe(true)
      expect(carriesFromDisk(m, "Here is the plan.\n<plan>step 1: drop the table</plan>", m, "Here is the plan.")).toBe(false)
    })
    // kept with them named, read back with them not, or others: never
    const kept = strip("alma_notification", () => fromDisk(m, tagged))
    strip(null, () => expect(matchesReply(kept, "Here is the plan.")).toBe(false))
    strip("plan", () => expect(matchesReply(kept, "Here is the plan.")).toBe(false))
    strip("alma_notification,plan", () => expect(matchesReply(kept, "Here is the plan.")).toBe(false))
    strip("alma_notification", () => expect(matchesReply(kept, "Here is the plan.")).toBe(true))
  })

  test("hosted server-side web_search/web_fetch calls omitted on the next turn carry on in memory and after reload, including merged preamble text", () => {
    const wsCall = (id, query, content = null) => ({
      role: "assistant",
      content,
      tool_calls: [{ id, type: "function", function: { name: "web_search", arguments: JSON.stringify({ query }) } }],
    })
    const wfCall = (id, url, content = null) => ({
      role: "assistant",
      content,
      tool_calls: [{ id, type: "function", function: { name: "web_fetch", arguments: JSON.stringify({ url }) } }],
    })
    const toolRes = (id, content) => ({ role: "tool", tool_call_id: id, content })

    // Single web_search without preamble text
    const oneSearch = [...earlier, u("search gemini caching"), wsCall("s1", "gemini caching"), toolRes("s1", "1. Caching docs")]
    expect(carries(oneSearch, "Gemini caches prefixes automatically.", [...earlier, u("search gemini caching")])).toBe(true)
    expect(carriesFromDisk(oneSearch, "Gemini caches prefixes automatically.", [...earlier, u("search gemini caching")])).toBe(true)
    // Still matches when client keeps the search call & result
    expect(carries(oneSearch, "Gemini caches prefixes automatically.", oneSearch)).toBe(true)

    // Single web_search WITH preamble commentary merged into next turn's assistant text
    const withPreamble = [...earlier, u("search gemini caching"), wsCall("s1", "gemini caching", "Searching Gemini caching docs."), toolRes("s1", "1. Caching docs")]
    const finalAnswer = "\n\nGemini 4 uses implicit caching with 95% discount."
    const mergedAnswer = "Searching Gemini caching docs.\n\nGemini 4 uses implicit caching with 95% discount."
    expect(carries(withPreamble, finalAnswer, [...earlier, u("search gemini caching")], mergedAnswer)).toBe(true)
    expect(carriesFromDisk(withPreamble, finalAnswer, [...earlier, u("search gemini caching")], mergedAnswer)).toBe(true)
    // Edited reply still fails safely
    expect(carries(withPreamble, finalAnswer, [...earlier, u("search gemini caching")], "Edited answer.")).toBe(false)
    expect(carriesFromDisk(withPreamble, finalAnswer, [...earlier, u("search gemini caching")], "Edited answer.")).toBe(false)

    // Multi-step sequential + parallel web_search / web_fetch
    const multi = [
      ...earlier,
      u("research topic"),
      {
        role: "assistant",
        content: "Checking two sources.",
        tool_calls: [
          { id: "s1", type: "function", function: { name: "web_search", arguments: '{"query":"a"}' } },
          { id: "s2", type: "function", function: { name: "web_search", arguments: '{"query":"b"}' } },
        ],
      },
      toolRes("s1", "res a"),
      toolRes("s2", "res b"),
      wfCall("f1", "https://example.com", "Reading page."),
      toolRes("f1", "page body"),
    ]
    expect(carries(multi, "Summary.", [...earlier, u("research topic")], "Checking two sources. Reading page. Summary.")).toBe(true)
    expect(carriesFromDisk(multi, "Summary.", [...earlier, u("research topic")], "Checking two sources. Reading page. Summary.")).toBe(true)

    // Mixed turn: client tool kept + trailing web_search omitted
    const mixed = [...earlier, u("read and search"), asked, result("file body"), wsCall("s1", "q", "Searching now."), toolRes("s1", "web body")]
    expect(carries(mixed, "Combined answer.", [...earlier, u("read and search"), asked, result("file body")], "Searching now. Combined answer.")).toBe(true)
    expect(carriesFromDisk(mixed, "Combined answer.", [...earlier, u("read and search"), asked, result("file body")], "Searching now. Combined answer.")).toBe(true)

    // Inserted steering user message alongside omitted web_search
    const kept = { ...keptReplies(["done"], oneSearch), ...keptRows(oneSearch, ["done"]) }
    expect(matchesRows(kept, [...earlier, u("search gemini caching"), u("be concise")], [], { inserted: true })).toBe(true)

    // Negative: omitting a normal client tool or mixed hosted+client assistant call must NOT match
    const normalTool = [...earlier, u("read a.txt"), asked, result("file body")]
    expect(carries(normalTool, "done", [...earlier, u("read a.txt")])).toBe(false)
    const mixedSingleMsg = [
      ...earlier,
      u("both"),
      {
        role: "assistant",
        content: null,
        tool_calls: [
          { id: "s1", type: "function", function: { name: "web_search", arguments: '{"query":"a"}' } },
          { id: "c1", type: "function", function: { name: "read", arguments: '{"path":"a.txt"}' } },
        ],
      },
      toolRes("s1", "web"),
      toolRes("c1", "file"),
    ]
    expect(keptRows(mixedSingleMsg, ["done"]).hosted).toBeUndefined()
    expect(carries(mixedSingleMsg, "done", [...earlier, u("both")])).toBe(false)

    // Negative: historical mismatch before turn (i < turn) must NOT match
    expect(carries(oneSearch, "Gemini caches prefixes automatically.", [sys, u("different first question"), earlier[2], u("search gemini caching")])).toBe(false)

    // Disk validation rejects malformed hosted indexes
    const rec = matchRecord({ scope: "a".repeat(64), ...keptRows(oneSearch, ["ok"]) })
    expect(rec.hosted).toEqual([4])
    expect(matchFields(JSON.parse(JSON.stringify(rec))).hosted).toEqual([4])
    for (const badHosted of [[0], [3], [5], [99], ["4"], []]) {
      expect(matchFields({ ...JSON.parse(JSON.stringify(rec)), hosted: badHosted }).hosted).toBeUndefined()
    }
  })

  test("AGY_TUI_TRACE_CARRY=1 logs anchor -1 when scanning reaches a leading system or developer message without a match", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-trace-carry-"))
    const prev = process.env.AGY_TUI_TRACE_CARRY
    const origErr = console.error
    const logged = []
    process.env.AGY_TUI_TRACE_CARRY = "1"
    console.error = (...args) => logged.push(args.join(" "))
    try {
      const seed = [sys, u("old question")]
      saveKept(dir, new Map([[chatKey(seed), { id: "11111111-1111-1111-1111-111111111111", at: Date.now(), ...keptReplies(["old answer"], seed), scope: "a".repeat(64), ...keptRows(seed, ["old answer"]) }]]))
      const res = await carriedOn(dir, [sys, u("unrelated"), { role: "assistant", content: "other" }, u("follow up")], { agy: "fake", tools: [] })
      expect(res).toBeNull()
      const trace = logged.map((l) => { try { return JSON.parse(l) } catch { return null } }).find((o) => o?.event === "carry")
      expect(trace).toEqual({ plugin: "agy-tui", event: "carry", messages: 4, anchor: -1 })
    } finally {
      console.error = origErr
      if (prev == null) delete process.env.AGY_TUI_TRACE_CARRY
      else process.env.AGY_TUI_TRACE_CARRY = prev
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  test("evictedKeys reserves 8 slots of 32 for multi-turn chats (6+ messages) while dropping expired entries first", () => {
    const now = 10_000_000_000
    const entry = (id, rows, ageMs) => [id, { id, hashes: Array.from({ length: rows }, (_, i) => String(i)), at: now - ageMs }]
    // 8 older long chats (6+ rows) followed by 32 short chats (2 rows) = 40 total:
    // the 8 oldest short chats go; every long chat stays
    const burst = [
      ...Array.from({ length: 8 }, (_, i) => entry(`long-${i}`, 6, (100 - i) * 1000)),
      ...Array.from({ length: 32 }, (_, i) => entry(`short-${i}`, 2, (50 - i) * 1000)),
    ]
    expect(evictedKeys(burst, now)).toEqual(Array.from({ length: 8 }, (_, i) => `short-${i}`))
    // 5 rows is still short; 6 rows is long
    const boundary = [
      entry("five", 5, 100_000),
      entry("six", 6, 99_000),
      ...Array.from({ length: 32 }, (_, i) => entry(`s-${i}`, 2, (50 - i) * 1000)),
    ]
    expect(evictedKeys(boundary, now)).toEqual(["five", "s-0"])
    // more than 8 long chats: oldest long chats drop down to 8, then short chats drop
    const tenLong = [
      ...Array.from({ length: 10 }, (_, i) => entry(`long-${i}`, 8, (100 - i) * 1000)),
      ...Array.from({ length: 25 }, (_, i) => entry(`short-${i}`, 2, (50 - i) * 1000)),
    ]
    expect(evictedKeys(tenLong, now)).toEqual(["long-0", "long-1", "short-0"])
    // all long (35): oldest 3 drop
    const allLong = Array.from({ length: 35 }, (_, i) => entry(`long-${i}`, 6, (100 - i) * 1000))
    expect(evictedKeys(allLong, now)).toEqual(["long-0", "long-1", "long-2"])
    // all short (35): oldest 3 drop
    const allShort = Array.from({ length: 35 }, (_, i) => entry(`short-${i}`, 2, (100 - i) * 1000))
    expect(evictedKeys(allShort, now)).toEqual(["short-0", "short-1", "short-2"])
    // expired long chat drops first and does not take a reserved slot or push a fresh short chat out
    const expiredLong = [
      entry("old-long", 12, 25 * 3600_000),
      ...Array.from({ length: 8 }, (_, i) => entry(`long-${i}`, 6, (100 - i) * 1000)),
      ...Array.from({ length: 24 }, (_, i) => entry(`short-${i}`, 2, (50 - i) * 1000)),
    ]
    expect(evictedKeys(expiredLong, now)).toEqual(["old-long"])
  })
})

describe("turnOf", () => {
  test("an image is attached, and marked where it was in the text", () => {
    const t = turnOf([{ role: "user", content: [{ type: "text", text: "What is in it?" }, { type: "image_url", image_url: { url: pngURL } }] }])
    expect(t.prompt).toBe("What is in it?\n[Image 1]")
    expect(t.media).toHaveLength(1)
    expect(t.media[0].type).toBe("image/png")
    expect(Buffer.compare(t.media[0].data, PNG)).toBe(0)
  })
  test("every turn's images come, in the order they were sent", () => {
    const jpeg = `data:image/jpg;base64,${PNG.toString("base64")}`
    const t = turnOf([
      { role: "user", content: [{ type: "image_url", image_url: { url: pngURL } }, { type: "text", text: "first" }] },
      { role: "assistant", content: "a cat" },
      { role: "user", content: [{ type: "text", text: "and this?" }, { type: "input_image", image_url: jpeg }, { type: "file", file: { file_data: pngURL } }] },
    ])
    expect(t.prompt).toBe("User: [Image 1]\nfirst\n\nAssistant: a cat\n\nUser: and this?\n[Image 2]\n[Image 3]")
    expect(t.media.map((im) => im.type)).toEqual(["image/png", "image/jpeg", "image/png"])
  })
  test("a video is attached as an image is, in each shape a Chat body has one, and marked apart", () => {
    const t = turnOf([{ role: "user", content: [
      { type: "text", text: "what happens" },
      { type: "video_url", video_url: { url: mp4URL } },
      { type: "image_url", image_url: { url: pngURL } },
      { type: "file", file: { file_data: `data:video/quicktime;base64,${MP4.toString("base64")}` } },
      { type: "file", data: MP4.toString("base64"), mediaType: "video/webm" },
      { type: "file", file: { file_data: MP4.toString("base64"), filename: "clip.AVI" } },
      { type: "file", file: { file_data: `data:image/tif;base64,${PNG.toString("base64")}` } },
    ] }])
    expect(t.prompt).toBe("what happens\n[Video 1]\n[Image 1]\n[Video 2]\n[Video 3]\n[Video 4]\n[Image 2]")
    expect(t.media.map((m) => m.type)).toEqual(["video/mp4", "image/png", "video/quicktime", "video/webm", "video/x-msvideo", "image/tiff"])
    expect(Buffer.compare(t.media[0].data, MP4)).toBe(0)
  })
  test("an image alone is a message", () => {
    expect(turnOf([{ role: "user", content: [{ type: "image_url", image_url: { url: pngURL } }] }]).prompt).toBe("[Image 1]")
  })
  test("a link to an image, a type agy doesn't attach, or an empty or oversized one is refused", () => {
    const one = (url) => () => turnOf([{ role: "user", content: [{ type: "image_url", image_url: { url } }] }])
    expect(one("https://example.invalid/cat.png")).toThrow(/inline/)
    expect(one("data:image/heic;base64,AAAA")).toThrow(/the message has an image of type image\/heic$/)
    expect(one("data:video/x-matroska;base64,AAAA")).toThrow(/a video of type video\/x-matroska$/)
    expect(() => turnOf([{ role: "user", content: [{ type: "video_url", video_url: { url: "https://example.invalid/a.mp4" } }] }])).toThrow(/inline/)
    expect(one("data:image/png;base64,")).toThrow(/empty/)
    expect(one("data:image/svg+xml,%E0%A4%A")).toThrow(/can't be read/)
    expect(turnOf([{ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/svg+xml,%3Csvg%2F%3E" } }] }]).media[0].data.toString()).toBe("<svg/>")
    // agy's ReadMediaFile reads 10 MB of an image, 50 MB of a video
    expect(one(`data:image/png;base64,${Buffer.alloc(10 * 1024 * 1024 + 1).toString("base64")}`)).toThrow(/an image is 11 MB; agy attaches up to 10 MB of one/)
    expect(one(`data:image/png;base64,${Buffer.alloc(10 * 1024 * 1024).toString("base64")}`)).not.toThrow()
    expect(one(`data:video/mp4;base64,${Buffer.alloc(50 * 1024 * 1024 + 1).toString("base64")}`)).toThrow(/a video is 51 MB; agy attaches up to 50 MB of one/)
    expect(one(`data:video/mp4;base64,${Buffer.alloc(50 * 1024 * 1024).toString("base64")}`)).not.toThrow()
  })
  test("text alone is pasted as it was", () => {
    expect(turnOf([{ role: "user", content: "hi" }])).toEqual({ prompt: "hi", media: [], cut: false })
  })
})

describe("attaching", () => {
  test("each image and video is written to the turn's folder, named in order", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-images-"))
    try {
      const files = writeMedia(path.join(dir, "attachments"), [{ type: "image/png", data: PNG }, { type: "video/quicktime", data: MP4 }, { type: "image/tiff", data: PNG }, { type: "video/x-msvideo", data: MP4 }])
      expect(files.map((f) => path.relative(dir, f))).toEqual(["image-1.png", "video-1.mov", "image-2.tiff", "video-2.avi"].map((n) => path.join("attachments", n)))
      expect(Buffer.compare(fs.readFileSync(files[0]), PNG)).toBe(0)
      expect(Buffer.compare(fs.readFileSync(files[1]), MP4)).toBe(0)
      expect(writeMedia(path.join(dir, "none"), [])).toEqual([])
      expect(fs.existsSync(path.join(dir, "none"))).toBe(false)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  test("the paths are pasted one a line, quoted as a terminal quotes a dragged file's", () => {
    expect(pastedPaths(["/t/a/image-1.png", "/t/a/image-2.jpg"], "darwin")).toBe("/t/a/image-1.png\n/t/a/image-2.jpg")
    expect(pastedPaths(["/t/my dir/image-1.png", "/t/it's/x.png"], "linux")).toBe("'/t/my dir/image-1.png'\n'/t/it'\\''s/x.png'")
    expect(pastedPaths(["C:\\Users\\a\\image-1.png", "C:\\Users\\a b\\image-2.png"], "win32")).toBe("C:\\Users\\a\\image-1.png\n\"C:\\Users\\a b\\image-2.png\"")
  })
  test("Windows sends the whole bracketed attachment paste as console key events", () => {
    const files = ["C:\\Temp\\赛 车\\image-1.jpg", "C:\\Temp\\image-2.png"]
    const expected = `\x1b[200~${pastedPaths(files, "win32")}\x1b[201~`
    const events = /\x1b\[0+;0+;(\d+);0*1;0+;0*1_/g
    const input = attachmentPaste(files, "win32")
    expect(input.replace(events, "")).toBe("")
    expect([...input.matchAll(events)].map((m) => String.fromCharCode(Number(m[1]))).join("")).toBe(expected)
    for (const match of input.matchAll(events)) {
      const start = match.index
      const end = start + match[0].length - 1
      expect(Math.floor(start / 256)).toBe(Math.floor(end / 256))
    }
    expect(attachmentPaste(["/tmp/image.png"], "linux")).toBe("\x1b[200~/tmp/image.png\x1b[201~")
  })
  // plugins#2406 (km404i): typed as VT text, ConPTY gave agy "ask  a" for
  // "ask — a" and "请检查示例.xlsx" for "请检查“示例.xlsx”"
  test("Windows sends a text paste as console key events too, every character as it is", () => {
    const text = "Task done — please reply OK.\n请检查“示例.xlsx”并回复 OK。\n...weight of the ask — a one-line question...\n– ‘x’ … · • → 😀"
    const events = /\x1b\[0+;0+;(\d+);0*1;0+;0*1_/g
    const [input, ...more] = textPastes(text, "/w", "win32", () => false)
    expect(more).toEqual([])
    expect(input.replace(events, "")).toBe("")
    expect([...input.matchAll(events)].map((m) => String.fromCharCode(Number(m[1]))).join("")).toBe(`\x1b[200~${text}\x1b[201~`)
    for (const match of input.matchAll(events)) expect(Math.floor(match.index / 256)).toBe(Math.floor((match.index + match[0].length - 1) / 256))
    // a text cut in two pastes (it names only files) is two pastes of events
    const cut = textPastes("C:\\a\\d.png", "C:\\a", "win32", (f) => f.endsWith("d.png"))
    expect(cut.length).toBe(2)
    expect(cut.map((p) => [...p.matchAll(events)].map((m) => String.fromCharCode(Number(m[1]))).join("")).join("")).toBe("\x1b[200~C:\\a\\d.pn\x1b[201~\x1b[200~g\x1b[201~")
    expect(textPastes(text, "/w", "darwin", () => false)).toEqual([`\x1b[200~${text}\x1b[201~`])
  })
  test("Windows attachment paste never splits a key-event record across a 256-byte boundary", () => {
    const files = Array.from({ length: 20 }, (_, i) => `C:\\Users\\Wizard\\AppData\\Local\\Temp\\agy-tui-1\\attachments\\image-${i + 1}.jpg`)
    const expected = `\x1b[200~${pastedPaths(files, "win32")}\x1b[201~`
    const events = /\x1b\[0+;0+;(\d+);0*1;0+;0*1_/g
    const input = attachmentPaste(files, "win32")
    expect(input.length).toBeGreaterThan(256 * 50)
    expect(input.replace(events, "")).toBe("")
    expect([...input.matchAll(events)].map((m) => String.fromCharCode(Number(m[1]))).join("")).toBe(expected)
    for (const match of input.matchAll(events)) {
      const start = match.index
      const end = start + match[0].length - 1
      expect(Math.floor(start / 256)).toBe(Math.floor(end / 256))
    }
  })
  test("what agy's prompt shows attached is read from its screen", () => {
    expect(attached("x\n  ▸ 📎 1 media attached (file, 80 B, image/png)  (ctrl+o to expand)\n>")).toBe(1)
    expect(attached("  ▸ 📎 3 media attached  (ctrl+o to expand)")).toBe(3)
    expect(attached("> /t/a/image-1.png")).toBe(0)
  })
  test("Gemini's and Claude's models say they take images, Gemini's videos too, others say nothing", () => {
    expect(modelEntry({ id: "gemini-3.1-pro-low", name: "G" }).capabilities.input).toEqual({ text: true, image: true, video: true, audio: false, pdf: true, office: true })
    expect(modelEntry({ id: "claude-sonnet-4-6", name: "C" }).capabilities.input).toEqual({ text: true, image: true, video: false, audio: false, pdf: false, office: false })
    expect(modelEntry({ id: "gpt-oss-120b-medium", name: "O" }).capabilities).toBeUndefined()
  })
  test("a model with levels says it thinks in its capabilities, where the host reads it", () => {
    expect(modelEntry({ id: "claude-opus-5-5", name: "C", variants: ["low", "high"], former: ["claude-opus-5-5-low", "claude-opus-5-5-high"] }).capabilities).toMatchObject({ reasoning: true, attachment: true })
    expect(modelEntry({ id: "w", name: "W", variants: ["low", "high"], former: ["w-low", "w-high"] }).capabilities).toEqual({ reasoning: true })
    expect(modelEntry({ id: "claude-sonnet-4-6", name: "C" }).capabilities.reasoning).toBeUndefined()
  })
})

test("parseModels reads agy models' lines", () => {
  expect(parseModels("gemini-3.1-pro-low  Gemini 3.1 Pro (Low)\n\nclaude-sonnet-4-6  Claude Sonnet 4.6\nWarning: something\n")).toEqual([
    { id: "gemini-3.1-pro-low", name: "Gemini 3.1 Pro (Low)" },
    { id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
  ])
})

// An idle account sends Google nothing of its own (Discord, 12-03): the list
// `agy models` gave is kept, in memory and in the account's home, and agy is
// asked again only when the user refreshes or there is no list.
// `agy models` for an account, made up in the shape agy-cli's tests and
// Antigravity's own config have: a model at each level it runs at, one at a
// single level, and Orchestrator's planners
const AGY_MODELS = [
  "claude-opus-5-5-high  Claude Opus 5.5 (High)",
  "claude-opus-5-5-medium  Claude Opus 5.5 (Medium)",
  "claude-opus-5-5-low  Claude Opus 5.5 (Low)",
  "gemini-3.8-flash-high  Gemini 3.8 Flash (High)",
  "gemini-3.8-flash-low  Gemini 3.8 Flash (Low)",
  "gemini-4-orchestrator-carbon  Orchestrator Carbon",
  "gemini-4-orchestrator-argon  Orchestrator Argon",
  "gpt-oss-120b-medium  GPT-OSS 120B (Medium)",
].join("\n") + "\n"

describe.skipIf(process.platform === "win32")("the account's model list", () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-models-")))
  const state = path.join(tmp, "state")
  const id = "0123456789abcdef"
  const home = path.join(state, "agy-tui", "accounts", id)
  const count = path.join(tmp, "models-runs")
  const rows = path.join(tmp, "rows")
  const agy = path.join(tmp, "agy")
  const saved = {}
  const set = (k, v) => { if (!(k in saved)) saved[k] = process.env[k]; process.env[k] = v }
  const runs = () => fs.existsSync(count) ? fs.readFileSync(count, "utf8").split("\n").filter(Boolean).length : 0
  const list = async (mod, ctx = {}) => Object.keys(await (await mod.AgyTuiPlugin()).provider.models(undefined, { auth: { type: "oauth", metadata: { agyHome: id } }, ...ctx })).sort()

  beforeAll(() => {
    fs.mkdirSync(home, { recursive: true })
    fs.writeFileSync(rows, "gemini-3.1-pro-low  Gemini 3.1 Pro (Low)\n")
    fs.writeFileSync(agy, [
      "#!/bin/sh",
      `case "$1" in`,
      `  --help) echo "Usage: agy [flags]" ;;`,
      `  models) echo "$HOME" >> '${count}'; cat '${rows}' ;;`,
      `  *) exit 1 ;;`,
      `esac`,
    ].join("\n") + "\n", { mode: 0o755 })
    set("XDG_STATE_HOME", state)
    set("AGY_PATH", agy)
  })
  afterAll(() => {
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v)
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  test("listed once, then served from what was kept, across a restart too; a refresh asks agy again", async () => {
    const first = await import("./index.mjs?models-first")
    expect(await list(first)).toEqual(["gemini-3.1-flash-image", "gemini-3.1-pro-low"])
    expect(runs()).toBe(1)
    expect(fs.readFileSync(count, "utf8").trim()).toBe(home)
    fs.writeFileSync(rows, "gemini-3.1-pro-low  Gemini 3.1 Pro (Low)\nclaude-sonnet-4-6  Claude Sonnet 4.6\n")
    expect(await list(first)).toEqual(["gemini-3.1-flash-image", "gemini-3.1-pro-low"])
    expect(runs()).toBe(1)
    // a host restarted: the list kept in the account's home, agy not asked
    const restarted = await import("./index.mjs?models-restarted")
    expect(await list(restarted)).toEqual(["gemini-3.1-flash-image", "gemini-3.1-pro-low"])
    expect(runs()).toBe(1)
    const kept = JSON.parse(fs.readFileSync(path.join(home, "magpie-models.json"), "utf8"))
    expect(kept.list).toEqual([{ id: "gemini-3.1-pro-low", name: "Gemini 3.1 Pro (Low)" }])
    expect(Number.isFinite(kept.fetchedAt)).toBe(true)
    // the user refreshes: agy is asked, and the new list kept
    expect(await list(restarted, { refresh: true })).toEqual(["claude-sonnet-4-6", "gemini-3.1-flash-image", "gemini-3.1-pro-low"])
    expect(runs()).toBe(2)
    expect(await list(restarted)).toEqual(["claude-sonnet-4-6", "gemini-3.1-flash-image", "gemini-3.1-pro-low"])
    expect(runs()).toBe(2)
    expect(fs.readdirSync(home).filter((f) => f.endsWith(".tmp"))).toEqual([])
  })

  test("a model agy lists at several levels is listed once, its levels as variants, saying the ids it was listed by", async () => {
    const mod = await import("./index.mjs?models-folded")
    fs.writeFileSync(rows, AGY_MODELS)
    const models = await (await mod.AgyTuiPlugin()).provider.models(undefined, { auth: { type: "oauth", metadata: { agyHome: id } }, refresh: true })
    expect(Object.keys(models).sort()).toEqual(["claude-opus-5-5", "gemini-3.1-flash-image", "gemini-3.8-flash", "gemini-4-orchestrator-argon", "gemini-4-orchestrator-carbon", "gpt-oss-120b-medium"])
    expect(models["claude-opus-5-5"]).toMatchObject({ id: "claude-opus-5-5", name: "Claude Opus 5.5", reasoning: true, variants: { low: { reasoningEffort: "low" }, medium: { reasoningEffort: "medium" }, high: { reasoningEffort: "high" } }, former: ["claude-opus-5-5-low", "claude-opus-5-5-medium", "claude-opus-5-5-high"], api: { id: "claude-opus-5-5" } })
    expect(models["claude-opus-5-5"].capabilities.input.image).toBe(true)
    expect(models["gemini-3.8-flash"].capabilities.input.video).toBe(true)
    expect(models["gpt-oss-120b-medium"].variants).toBeUndefined()
    expect(models["gpt-oss-120b-medium"].former).toBeUndefined()
    // what is kept is what agy listed, each level by its own id
    expect(JSON.parse(fs.readFileSync(path.join(home, "magpie-models.json"), "utf8")).list.map((m) => m.id)).toContain("claude-opus-5-5-low")
  })

  test("a list file torn by another write keeps the last good read; a refresh agy fails keeps the list", async () => {
    const mod = await import("./index.mjs?models-torn")
    fs.writeFileSync(path.join(home, "magpie-models.json"), JSON.stringify({ version: 1, fetchedAt: 1, list: [{ id: "gemini-3.1-pro-low", name: "Gemini 3.1 Pro (Low)" }] }))
    expect(await list(mod)).toEqual(["gemini-3.1-flash-image", "gemini-3.1-pro-low"])
    fs.writeFileSync(path.join(home, "magpie-models.json"), "{\"version\":1,\"li")
    const before = runs()
    expect(await list(mod)).toEqual(["gemini-3.1-flash-image", "gemini-3.1-pro-low"])
    expect(runs()).toBe(before)
    fs.writeFileSync(rows, "")
    expect(await list(mod, { refresh: true })).toEqual(["gemini-3.1-flash-image", "gemini-3.1-pro-low"])
    expect(runs()).toBe(before + 1)
    // a new process with no good read and a torn file asks agy, and says why it can't list
    const fresh = await import("./index.mjs?models-fresh")
    await expect(list(fresh)).rejects.toThrow(/agy lists no models/)
  })

  test("localModels: true recomputes model capabilities from local magpie-models.json without spawning agy or writing auth metadata", async () => {
    const mod = await import("./index.mjs?models-local-hit")
    const writes = []
    const hooks = await mod.AgyTuiPlugin({ client: { auth: { set: async (req) => { writes.push(req) } } } })
    expect(hooks.provider.localModels).toBe(true)

    fs.writeFileSync(path.join(home, "magpie-models.json"), JSON.stringify({
      version: 1,
      fetchedAt: 1,
      // a saved tier: a read that isn't local would write it to the auth as its plan
      tier: "g1-pro-tier",
      tierName: "Google AI Pro",
      list: [
        { id: "gemini-4-carbon-low", name: "Gemini 4 Carbon (Low)" },
        { id: "gemini-4-carbon-high", name: "Gemini 4 Carbon (High)" },
        { id: "claude-opus-5-5-low", name: "Claude Opus 5.5 (Low)" },
        { id: "claude-opus-5-5-high", name: "Claude Opus 5.5 (High)" },
      ],
    }))
    const before = runs()
    const prevAgy = process.env.AGY_PATH
    process.env.AGY_PATH = path.join(tmp, "missing-agy-binary")
    try {
      const models = await hooks.provider.models(undefined, {
        auth: { type: "api", key: "k", metadata: { agyHome: id } },
        local: true,
        refresh: true, // local takes precedence and must not spawn agy
      })
      expect(runs()).toBe(before)
      expect(writes).toHaveLength(0)
      expect(models[Symbol.for("magpie.fellBack")]).toBeUndefined()
      expect(Object.keys(models).sort()).toEqual(["claude-opus-5-5", "gemini-3.1-flash-image", "gemini-4-carbon"])
      expect(models["gemini-3.1-flash-image"].capabilities.output).toEqual({ text: false, image: true, audio: false, video: false, pdf: false })
      expect(models["gemini-4-carbon"].capabilities.input.pdf).toBe(true)
      expect(models["claude-opus-5-5"].capabilities.input.pdf).toBe(false)
    } finally {
      process.env.AGY_PATH = prevAgy
    }
  })

  test("localModels: true returns magpie.fellBack without spawning agy when no local magpie-models.json exists", async () => {
    const mod = await import("./index.mjs?models-local-miss")
    const hooks = await mod.AgyTuiPlugin()
    const emptyId = "fedcba9876543210"
    const emptyHome = path.join(state, "agy-tui", "accounts", emptyId)
    fs.mkdirSync(emptyHome, { recursive: true })
    const before = runs()
    const models = await hooks.provider.models(undefined, {
      auth: { type: "api", key: "k", metadata: { agyHome: emptyId } },
      local: true,
    })
    expect(runs()).toBe(before)
    expect(models[Symbol.for("magpie.fellBack")]).toBe(true)
    expect(Object.keys(models)).toEqual([])
  })

  test("localModels: true returns magpie.fellBack, not an empty list, for an auth with no agy-tui home", async () => {
    const mod = await import("./index.mjs?models-local-no-home")
    const hooks = await mod.AgyTuiPlugin()
    const before = runs()
    for (const auth of [undefined, { type: "api", key: "not-an-agy-home" }, { type: "oauth", metadata: {} }]) {
      const models = await hooks.provider.models(undefined, { auth, local: true })
      expect(models[Symbol.for("magpie.fellBack")]).toBe(true)
      expect(Object.keys(models)).toEqual([])
    }
    expect(runs()).toBe(before)
  })

  test("plugins#2483: when agy models fails with an eligibility refusal, falls back to agy acp when it reports a tier and models", async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-acp-models-")))
    const acpState = path.join(dir, "state")
    const acpHome = path.join(acpState, "agy-tui", "accounts", id)
    const acpRuns = path.join(dir, "acp-runs")
    const fakeAgy = path.join(dir, "agy")
    const prevState = process.env.XDG_STATE_HOME
    const prevAgy = process.env.AGY_PATH
    const prevTmp = process.env.TMPDIR
    const temp = path.join(dir, "tmp")
    try {
      // a model check's folder left by an earlier run, and one of now
      fs.mkdirSync(path.join(temp, "agy-tui-models-old123"), { recursive: true })
      fs.mkdirSync(path.join(temp, "agy-tui-models-new123"))
      const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000)
      fs.utimesSync(path.join(temp, "agy-tui-models-old123"), twoHoursAgo, twoHoursAgo)
      process.env.TMPDIR = temp
      fs.mkdirSync(acpHome, { recursive: true })
      fs.writeFileSync(fakeAgy, [
        `#!${process.execPath}`,
        `import fs from "node:fs"`,
        `import readline from "node:readline"`,
        `const args = process.argv.slice(2)`,
        `if (args[0] === "--help") { console.log("Usage: agy [flags]"); process.exit(0) }`,
        `if (args[0] === "models") {`,
        `  console.error(process.env.FAKE_MODELS_ERR || "Error: Eligibility check failed: Your current account is not eligible for Antigravity, because it is not currently available in your location.")`,
        `  process.exit(1)`,
        `}`,
        `if (args[0] === "acp") {`,
        `  fs.appendFileSync(${JSON.stringify(acpRuns)}, "acp\\n")`,
        `  const rl = readline.createInterface({ input: process.stdin })`,
        `  rl.on("line", (line) => {`,
        `    const msg = JSON.parse(line)`,
        `    if (msg.method === "initialize") {`,
        `      console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { agentCapabilities: { sessionCapabilities: { close: true } } } }))`,
        `    } else if (msg.method === "session/new") {`,
        `      const mode = process.env.FAKE_ACP_MODE || "pro"`,
        `      const result = mode === "pro"`,
        `        ? { sessionId: "s-1", _meta: { antigravity: { tier: { id: "g1-pro-tier", name: "Google AI Pro" } } }, models: { availableModels: [{ modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" }, { modelId: "gemini-4-neon-low", name: "Gemini 4 Neon (Low)" }, { modelId: "claude-opus-5-5-high", name: "Claude Opus 5.5 (High)" }] } }`,
        `        : { sessionId: "s-2", _meta: { antigravity: {} }, models: { availableModels: [{ modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" }] } }`,
        `      console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }))`,
        `    } else if (msg.method === "session/close") {`,
        `      console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }))`,
        `      process.exit(0)`,
        `    }`,
        `  })`,
        `  process.stdin.resume()`,
        `}`,
      ].join("\n") + "\n", { mode: 0o755 })
      process.env.XDG_STATE_HOME = acpState
      process.env.AGY_PATH = fakeAgy

      // 1. Paid tier served by agy acp despite `agy models` eligibility refusal
      process.env.FAKE_ACP_MODE = "pro"
      delete process.env.FAKE_MODELS_ERR
      const mod1 = await import("./index.mjs?acp-pro")
      expect(await list(mod1)).toEqual(["claude-opus-5-5-high", "gemini-3.1-flash-image", "gemini-4-neon"])
      expect(fs.readFileSync(acpRuns, "utf8").trim().split("\n").length).toBe(1)
      const checks = () => fs.readdirSync(temp).filter((name) => name.startsWith("agy-tui-models-"))
      for (let i = 0; i < 500 && checks().length > 1; i++) await new Promise((r) => setTimeout(r, 10))
      expect(checks()).toEqual(["agy-tui-models-new123"])

      // 2. No tier from agy acp -> keeps original eligibility error, never fakes models
      fs.rmSync(path.join(acpHome, "magpie-models.json"), { force: true })
      process.env.FAKE_ACP_MODE = "notier"
      const mod2 = await import("./index.mjs?acp-notier")
      await expect(list(mod2)).rejects.toThrow(/Eligibility check failed/)
      expect(fs.readFileSync(acpRuns, "utf8").trim().split("\n").length).toBe(2)

      // 3. Non-eligibility error -> does not probe agy acp
      process.env.FAKE_MODELS_ERR = "Error: Not logged in"
      const mod3 = await import("./index.mjs?acp-nonelig")
      await expect(list(mod3)).rejects.toThrow(/Not logged in/)
      expect(fs.readFileSync(acpRuns, "utf8").trim().split("\n").length).toBe(2)
    } finally {
      delete process.env.FAKE_ACP_MODE
      delete process.env.FAKE_MODELS_ERR
      prevState === undefined ? delete process.env.XDG_STATE_HOME : (process.env.XDG_STATE_HOME = prevState)
      prevAgy === undefined ? delete process.env.AGY_PATH : (process.env.AGY_PATH = prevAgy)
      prevTmp === undefined ? delete process.env.TMPDIR : (process.env.TMPDIR = prevTmp)
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

test("an account's agy runs in its home, its sign-in in a file", () => {
  const env = agyEnv("/h", { PATH: "/bin", HOME: "/real" }, "darwin")
  expect(env.HOME).toBe("/h")
  expect(env.SSH_CONNECTION).toBe("127.0.0.1 0 127.0.0.1 0")
  // the file is asked for outright, not left to agy's guess that it runs over SSH
  expect(env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe("1")
  expect(agyEnv("C:\\h", {}, "win32").AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe("1")
  expect(env.AGY_CLI_DISABLE_AUTO_UPDATE).toBe("true")
  expect(agyEnv("/h", { agy_cli_disable_auto_update: "false" }, "darwin").AGY_CLI_DISABLE_AUTO_UPDATE).toBeUndefined()
  expect(env.AGY_CLI_AUTO_COMPACT_OVERRIDE).toBe("100%")
  expect(agyEnv("/h", { AGY_CLI_AUTO_COMPACT_OVERRIDE: "95%" }, "darwin").AGY_CLI_AUTO_COMPACT_OVERRIDE).toBe("95%")
  expect(agyEnv("/h", { AGY_CLI_AUTO_COMPACT_OVERRIDE: "" }, "darwin").AGY_CLI_AUTO_COMPACT_OVERRIDE).toBe("")
  const lowerCompact = agyEnv("/h", { agy_cli_auto_compact_override: "80%" }, "darwin")
  expect(lowerCompact.AGY_CLI_AUTO_COMPACT_OVERRIDE).toBeUndefined()
  expect(lowerCompact.agy_cli_auto_compact_override).toBe("80%")
  expect(agyEnv("C:\\h", {}, "win32").USERPROFILE).toBe("C:\\h")
})

// plugins#2164: an agy installed with mise (or asdf, volta, rustup, the
// *env managers) is a shim that finds its tools from HOME; in an
// account's home it found none ("mise ERROR agy is not a valid shim").
test("an account's agy finds the tool managers' folders under the real home (plugins#2164)", () => {
  const env = agyEnv("/h", { PATH: "/bin", HOME: "/real" }, "linux")
  expect(env.HOME).toBe("/h")
  expect([env.MISE_DATA_DIR, env.MISE_CONFIG_DIR, env.MISE_STATE_DIR, env.MISE_CACHE_DIR, env.MISE_TILDE_HOME]).toEqual(["/real/.local/share/mise", "/real/.config/mise", "/real/.local/state/mise", "/real/.cache/mise", "/real"])
  expect([env.ASDF_DATA_DIR, env.VOLTA_HOME, env.RUSTUP_HOME, env.CARGO_HOME, env.PYENV_ROOT, env.RBENV_ROOT, env.NODENV_ROOT]).toEqual(["/real/.asdf", "/real/.volta", "/real/.rustup", "/real/.cargo", "/real/.pyenv", "/real/.rbenv", "/real/.nodenv"])
  expect(agyEnv("/h", { HOME: "/real" }, "darwin").MISE_CACHE_DIR).toBe("/real/Library/Caches/mise")
  const xdg = agyEnv("/h", { HOME: "/real", XDG_DATA_HOME: "/data", XDG_CONFIG_HOME: "/cfg" }, "darwin")
  expect([xdg.MISE_DATA_DIR, xdg.MISE_CONFIG_DIR]).toEqual(["/data/mise", "/cfg/mise"])
  // a folder the user named is kept as written
  expect(agyEnv("/h", { HOME: "/real", MISE_DATA_DIR: "/mine" }, "linux").MISE_DATA_DIR).toBe("/mine")
  const win = agyEnv("C:\\h", { USERPROFILE: "C:\\Users\\me", rustup_home: "D:\\r" }, "win32")
  expect(win.MISE_CONFIG_DIR).toBe("C:\\Users\\me\\.config\\mise")
  expect(win.CARGO_HOME).toBe("C:\\Users\\me\\.cargo")
  expect("MISE_DATA_DIR" in win).toBe(false)
  expect("RUSTUP_HOME" in win).toBe(false)
  expect(win.rustup_home).toBe("D:\\r")
})

test("an account's home is never a path out of its folder", () => {
  expect(homeOfAuth({ metadata: { agyHome: "../../etc" } })).toBeNull()
  expect(homeOfAuth({ key: "agy-tui:../x" })).toBeNull()
  expect(homeOfAuth({ key: "agy-tui:abcdef0123456789" })).toEndWith(path.join("agy-tui", "accounts", "abcdef0123456789"))
})

test("storedEmail reads id_token_email, falls back to id_token JWT, and ignores broken or missing files", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-email-"))
  const file = tokenFile(home)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const jwt = (payload) => `eyJhbGciOiJSUzI1NiJ9.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`
  try {
    expect(storedEmail(home)).toBe("")
    fs.writeFileSync(file, JSON.stringify({ token: { access_token: "a" }, id_token_email: "  alice@example.com  " }))
    expect(storedEmail(home)).toBe("alice@example.com")
    // id_token JWT email claim fallback when id_token_email is absent
    fs.writeFileSync(file, JSON.stringify({ token: { access_token: "a" }, id_token: jwt({ email: "bob@example.com" }) }))
    expect(storedEmail(home)).toBe("bob@example.com")
    // go-keyring-base64 and go-keyring-encoded wrappers
    const json = JSON.stringify({ token: { access_token: "a" }, id_token_email: "b64@example.com" })
    fs.writeFileSync(file, "go-keyring-base64:" + Buffer.from(json).toString("base64"))
    expect(storedEmail(home)).toBe("b64@example.com")
    fs.writeFileSync(file, "go-keyring-encoded:" + Buffer.from(json).toString("hex"))
    expect(storedEmail(home)).toBe("b64@example.com")
    // malformed or non-email values never fabricate a name
    for (const bad of ["{half", JSON.stringify({ id_token_email: "not-an-email" }), JSON.stringify({ id_token_email: "a@b\nc" }), JSON.stringify({ id_token: "bad.jwt" }), JSON.stringify({})]) {
      fs.writeFileSync(file, bad)
      expect(storedEmail(home)).toBe("")
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test("legacy accounts without metadata.email are backfilled from tokenFile and deduplicated by email", async () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-backfill-"))
  const idA = "1ccd63054ae31ba8"
  const idB = "bf541c352faa8f17"
  const homeA = path.join(state, "agy-tui", "accounts", idA)
  const homeB = path.join(state, "agy-tui", "accounts", idB)
  fs.mkdirSync(path.dirname(tokenFile(homeA)), { recursive: true })
  fs.mkdirSync(path.dirname(tokenFile(homeB)), { recursive: true })
  fs.writeFileSync(tokenFile(homeA), JSON.stringify({ token: { access_token: "a" }, id_token_email: "alice@example.com" }))
  fs.writeFileSync(tokenFile(homeB), JSON.stringify({ token: { access_token: "b" }, id_token_email: "bob@example.com" }))
  const saved = []
  const client = { auth: { set: async (arg) => { saved.push(arg) } } }
  const prevState = process.env.XDG_STATE_HOME
  const prevAgy = process.env.AGY_PATH
  const prevPath = process.env.PATH
  // an agy on PATH stands in for the machine's own one: the test never runs
  // it, it only finds no agy at all (#2581)
  const bin = path.join(state, "bin")
  const marker = path.join(state, "machine-agy-ran")
  if (process.platform !== "win32") {
    fs.mkdirSync(bin, { recursive: true })
    fs.writeFileSync(path.join(bin, "agy"), `#!/bin/sh\necho "$@" >> '${marker}'\nexit 1\n`, { mode: 0o755 })
    process.env.PATH = `${bin}${path.delimiter}${prevPath ?? ""}`
  }
  process.env.XDG_STATE_HOME = state
  process.env.AGY_PATH = path.join(state, "no-such-agy")
  try {
    const mod = await import("./index.mjs?email-backfill")
    mod.setAgyLookup(() => null)
    const hooks = await mod.AgyTuiPlugin({ client })
    const legacyA = { type: "api", key: `agy-tui:${idA}`, metadata: { agyHome: idA } }
    // loader backfills metadata.email while preserving type, key and agyHome
    await hooks.auth.loader(async () => legacyA)
    expect(saved).toEqual([{ path: { id: "agy-tui" }, body: { type: "api", key: `agy-tui:${idA}`, metadata: { agyHome: idA, email: "alice@example.com" } } }])
    saved.length = 0
    // already named: no write
    await hooks.auth.loader(async () => ({ ...legacyA, metadata: { agyHome: idA, email: "alice@example.com" } }))
    await hooks.auth.loader(async () => ({ ...legacyA, accountId: "alice@example.com" }))
    expect(saved).toEqual([])
    // usage backfills even before agy binary checks return
    await hooks.auth.usage(async () => legacyA)
    expect(saved).toHaveLength(1)
    expect(saved[0].body.metadata).toEqual({ agyHome: idA, email: "alice@example.com" })
    saved.length = 0
    // models hook backfills even when agy isn't found
    await hooks.provider.models(undefined, { auth: legacyA })
    expect(saved).toHaveLength(1)
    expect(saved[0].body.metadata).toEqual({ agyHome: idA, email: "alice@example.com" })
    // a failing client.auth.set never breaks loader
    const broken = await mod.AgyTuiPlugin({ client: { auth: { set: async () => { throw new Error("disk full") } } } })
    expect((await broken.auth.loader(async () => legacyA)).apiKey).toBe("agy-tui")
    // auth.same matches a fresh sign-in against a legacy account by its token file, case-insensitively
    expect(hooks.auth.same({ type: "api", key: "agy-tui:0000000000000001", metadata: { agyHome: "0000000000000001", email: "ALICE@EXAMPLE.COM" } }, legacyA)).toBe(true)
    expect(hooks.auth.same(legacyA, { type: "api", key: `agy-tui:${idB}`, metadata: { agyHome: idB } })).toBe(false)
    expect(hooks.auth.same(legacyA, { type: "api", key: "agy-tui:deadbeefdeadbeef", metadata: { agyHome: "deadbeefdeadbeef" } })).toBeUndefined()
    expect(fs.existsSync(marker)).toBe(false)
  } finally {
    if (prevState === undefined) delete process.env.XDG_STATE_HOME
    else process.env.XDG_STATE_HOME = prevState
    if (prevAgy === undefined) delete process.env.AGY_PATH
    else process.env.AGY_PATH = prevAgy
    if (prevPath === undefined) delete process.env.PATH
    else process.env.PATH = prevPath
    fs.rmSync(state, { recursive: true, force: true })
  }
})

describe.skipIf(process.platform === "win32")("sign-in saves the Google email from agy's token file", () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-signin-email-")))
  const state = path.join(tmp, "state")
  const agy = path.join(tmp, "agy")
  const tokenPayload = path.join(tmp, "token.json")
  const saved = {}
  const set = (k, v) => { if (!(k in saved)) saved[k] = process.env[k]; process.env[k] = v }

  beforeAll(() => {
    fs.writeFileSync(agy, [
      "#!/bin/sh",
      `case "$1" in`,
      `  --help) echo "Usage: agy [flags]" ;;`,
      `  --version) echo "1.5.30" ;;`,
      `  models) echo "gemini-3.8-flash  Gemini 3.8 Flash" ;;`,
      `  acp)`,
      `    if [ "$2" = "--login" ]; then`,
      `      echo "https://accounts.google.com/o/oauth2/auth?state=test"`,
      `      read code`,
      `      mkdir -p "$HOME/.gemini/antigravity-cli"`,
      `      cp '${tokenPayload}' "$HOME/.gemini/antigravity-cli/antigravity-oauth-token"`,
      `      exit 0`,
      `    fi`,
      `    if [ -n "$FAKE_SIGNIN_TIER" ]; then`,
      `      while IFS= read -r line; do`,
      `        case "$line" in`,
      `          *'"method":"initialize"'*) echo '{"jsonrpc":"2.0","id":1,"result":{"agentCapabilities":{"sessionCapabilities":{"close":true}}}}' ;;`,
      `          *'"method":"session/new"'*) echo '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"s1","_meta":{"antigravity":{"tier":{"id":"'"$FAKE_SIGNIN_TIER"'","name":"'"$FAKE_SIGNIN_TIER_NAME"'"}}}}}' ;;`,
      `          *'"method":"session/close"'*) echo '{"jsonrpc":"2.0","id":3,"result":{}}'; exit 0 ;;`,
      `        esac`,
      `      done`,
      `    fi`,
      `    exit 1`,
      `    ;;`,
      `  *) exit 1 ;;`,
      `esac`,
    ].join("\n") + "\n", { mode: 0o755 })
    set("XDG_STATE_HOME", state)
    set("AGY_PATH", agy)
  })
  afterAll(() => {
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v)
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  test("callback records metadata.email and metadata.plan when present, and omits them when absent", async () => {
    const mod = await import("./index.mjs?signin-email")
    const hooks = await mod.AgyTuiPlugin()
    fs.writeFileSync(tokenPayload, JSON.stringify({ token: { access_token: "a", refresh_token: "r" }, id_token_email: "alice@example.com" }))
    process.env.FAKE_SIGNIN_TIER = "g1-pro-tier"
    process.env.FAKE_SIGNIN_TIER_NAME = "Google AI Pro"
    try {
      const a1 = await hooks.auth.methods[0].authorize()
      expect(a1.url).toContain("https://accounts.google.com/")
      const r1 = await a1.callback("auth-code")
      expect(r1.type).toBe("success")
      expect(r1.metadata.email).toBe("alice@example.com")
      expect(r1.metadata.plan).toBe("Google AI Pro")
      expect(r1.key).toBe(`agy-tui:${r1.metadata.agyHome}`)
    } finally {
      delete process.env.FAKE_SIGNIN_TIER
      delete process.env.FAKE_SIGNIN_TIER_NAME
    }

    fs.writeFileSync(tokenPayload, JSON.stringify({ token: { access_token: "a", refresh_token: "r" } }))
    const a2 = await hooks.auth.methods[0].authorize()
    const r2 = await a2.callback("auth-code")
    expect(r2.type).toBe("success")
    expect("email" in r2.metadata).toBe(false)
    expect("plan" in r2.metadata).toBe(false)
    expect(r2.key).toBe(`agy-tui:${r2.metadata.agyHome}`)
  })
})

// agy sends Google the folder of a seeded conversation's workspace (the
// account's home): the folder accounts were in before 0.1.69 named magpie
test("the accounts' folder names no magpie, and the one from before is moved to it with every account in it", () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-state-"))
  try {
    const env = { XDG_STATE_HOME: state }
    const old = path.join(state, "magpie-agy-tui", "accounts", "abcdef0123456789", ".gemini")
    fs.mkdirSync(old, { recursive: true })
    fs.writeFileSync(path.join(old, "antigravity-oauth-token"), "t")
    const dir = accountsDir(env)
    expect(dir).toBe(path.join(state, "agy-tui", "accounts"))
    expect(dir).not.toMatch(/magpie/i)
    expect(fs.readFileSync(path.join(dir, "abcdef0123456789", ".gemini", "antigravity-oauth-token"), "utf8")).toBe("t")
    expect(fs.existsSync(path.join(state, "magpie-agy-tui"))).toBe(false)
    // asked again, the same: nothing is moved while turns have paths in it
    fs.mkdirSync(path.join(state, "magpie-agy-tui", "accounts"), { recursive: true })
    expect(accountsDir(env)).toBe(dir)
    expect(fs.existsSync(path.join(state, "magpie-agy-tui"))).toBe(true)
  } finally {
    fs.rmSync(state, { recursive: true, force: true })
  }
})

test("agy's first-run screens are marked passed, over the file `agy models` writes with none passed", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-settle-"))
  const file = path.join(home, ".gemini", "antigravity-cli", "cache", "onboarding.json")
  try {
    settleHome(home)
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ consumerOnboardingComplete: true, onboardingComplete: true })
    // what agy 1.5.20's `agy models` writes into a home that has none
    fs.writeFileSync(file, JSON.stringify({ consumerOnboardingComplete: false, enterpriseOnboardingComplete: false, onboardingComplete: false }, null, 2))
    settleHome(home)
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ consumerOnboardingComplete: true, enterpriseOnboardingComplete: false, onboardingComplete: true })
    fs.writeFileSync(file, "{half")
    settleHome(home)
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ consumerOnboardingComplete: true, onboardingComplete: true })
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test("an error shows agy's warning, not its whole screen", () => {
  const screen = "  logo\n────\n> hi\n⚠ agent executor error: quota\nError ID: 1\n────────\n>\n────\n  ? for shortcuts"
  expect(screenTail(screen)).toBe("⚠ agent executor error: quota\nError ID: 1")
  expect(screenTail("a\nb\n  ? for shortcuts")).toBe("a\nb")
  // yumi233's literal bytes (plugins#2084), as screenTail gave them
  const banned = "⚠ This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.\nSubmit Appeal: https://antigravity.google.com/appeal"
  expect(disabledNotice(banned)).toBe(true)
  expect(disabledNotice(screenTail(`> hi\n\n${banned.replace("\n", "\n\n")}\n────\n>\n────\n  ? for shortcuts`))).toBe(true)
  // wrapped at a narrow terminal
  expect(disabledNotice(banned.replace(" Please submit", "\nPlease submit"))).toBe(true)
  expect(disabledNotice(banned.split("\n")[0])).toBe(true)
  expect(disabledNotice(`${banned}\nand then the model went on`)).toBe(false)
  expect(disabledNotice("⚠ agent executor error: quota\nError ID: 1")).toBe(false)
  // real agy draws the error's id under the link (yumi233 on 0.1.36)
  const real = `${banned}\nError ID: 39886947-5706-4b4f-8470-102255a4e128-1`
  expect(disabledNotice(real)).toBe(true)
  expect(disabledNotice(screenTail(`> hi\n\n${real.replace(/\n/g, "\n\n")}\n\n────\n>\n────\n  ? for shortcuts`))).toBe(true)
  expect(disabledNotice(`${banned.split("\n")[0]}\nError ID: 1`)).toBe(true)
  expect(disabledNotice(`${real}\nand then the model went on`)).toBe(false)
  expect(disabledNotice(`${real}\nError ID: two words`)).toBe(false)
})

// char1es_lu on X: agy 1.5.29's screen when Google wants the account
// verified, as real agy 1.5.29 drew it at 110 columns (sandboxed, against a
// fake Cloud Code answering loadCodeAssist with VALIDATION_REQUIRED): its
// "⚠ Eligibility Check" block above the prompt as it starts, and again
// under a message typed, its link wrapped at "/" and "&plt=" and the
// terminal's width. `agy usage` printed the same link on one line.
const ELIGIBILITY_SCREEN = fs.readFileSync(path.join(import.meta.dir, "test", "agy-1.5.29-eligibility-screen.txt"), "utf8")
const ELIGIBILITY_USAGE = fs.readFileSync(path.join(import.meta.dir, "test", "agy-1.5.29-eligibility-usage.txt"), "utf8")
const ELIGIBILITY_LINK = /https:\/\/accounts\.google\.com\/\S+/.exec(ELIGIBILITY_USAGE)[0]
// the block alone, as agy draws it above its prompt
const ELIGIBILITY_BLOCK = (() => {
  const lines = ELIGIBILITY_SCREEN.split("\n")
  const at = lines.findIndex((l) => l.startsWith("⚠ Eligibility Check"))
  return lines.slice(at, lines.findIndex((l, i) => i > at && /^─{3,}/.test(l))).join("\n").trimEnd()
})()
// what magpie's gateway takes the link to verify at from (provider.verifyLink)
const MAGPIE_VERIFY_LINK = /this Google account needs to be verified: open (https:\/\/[^\s"\\]+) in a browser/

test("char1es_lu: agy 1.5.29's Eligibility Check is read with its wrapped link whole", () => {
  expect(ELIGIBILITY_LINK).toEndWith("&flowName=GlifWebSignIn")
  expect(ELIGIBILITY_BLOCK.split("\n").length).toBeGreaterThan(5)
  // the screen as agy starts (its block above the prompt), and after a
  // message typed (the block again under it)
  const booted = ELIGIBILITY_SCREEN.slice(0, ELIGIBILITY_SCREEN.indexOf("> hello"))
  for (const screen of [ELIGIBILITY_SCREEN, booted]) {
    const text = eligibilityText(screenTail(screen))
    expect(text.split("\n")).toEqual([
      "Eligibility check failed: Verify your account to continue.",
      "Please verify your account in your browser to continue:",
      ELIGIBILITY_LINK,
    ])
    for (const error of [eligibilityFailure(screenTail(screen)), noticeFailure(screenTail(screen))]) {
      expect(error).toMatchObject({ status: 403, kind: "permission_error", noRetry: true, headers: { "x-should-retry": "false" } })
      expect(error.message).toContain('Google: "Eligibility check failed: Verify your account to continue."')
      expect(error.message).toContain('agy: "Eligibility Check"')
      expect(MAGPIE_VERIFY_LINK.exec(error.message)?.[1]).toBe(ELIGIBILITY_LINK)
    }
  }
})

test("char1es_lu: agy's Eligibility Check that isn't Google's refusal fails nothing; Google's other refusals there are a 403", () => {
  const block = (said) => `agy\n\n⚠ Eligibility Check\n  ⎿  ${said}\n\n────\n>\n────\n  ? for shortcuts`
  // a check that failed on the way to Google, which agy tries again
  for (const said of ["Eligibility check failed: EOF", 'Eligibility check failed: Post "https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist": proxyconnect tcp: dial tcp 127.0.0.1:7890: connect: connection refused']) {
    expect(eligibilityFailure(screenTail(block(said)))).toBeNull()
    expect(noticeFailure(screenTail(block(said)))).toBeNull()
  }
  const region = eligibilityFailure(screenTail(block("Eligibility check failed: Your current account is not eligible for Antigravity, because it is not currently available in your location.")))
  expect(region).toMatchObject({ status: 403, kind: "permission_error", noRetry: true })
  expect(region.message).toContain("not currently available in your location")
  expect(region.message).not.toContain("needs to be verified")
  // no link drawn: still a verification, told where to do it
  const bare = eligibilityFailure(screenTail(block("Eligibility check failed: Verify your account to continue.")))
  expect(bare).toMatchObject({ status: 403, kind: "permission_error" })
  expect(bare.message).toContain("this Google account needs to be verified: open the Antigravity app, or run `agy` in a terminal")
  // no block, or an answer drawn after it went on
  expect(eligibilityFailure(screenTail("agy\n────\n>\n────\n  ? for shortcuts"))).toBeNull()
  expect(eligibilityText("> hi\n\n● hello there\n────\n>")).toBe("")
})

// sinsoul's literal bytes (plugins#2093, agy 1.5.24/1.5.25 under
// agy-tui): agy's quota notices, its Error ID, and its survey under them
const THIRD_PARTY_SEEN = "⚠ Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 4h41m53s.\nError ID: 34526e3d-1c13-40bc-b614-85c5f2ddfb2d-179\nHow's the CLI experience so far? Help us improve:\n[1] Good [2] Fine [3] Bad [0] Skip"
// yowynn (plugins#2371): agy's newer wording of the third-party one, as the
// issue gives it, with an Error ID and the survey under it as agy draws them
const LIMIT_LINE = "⚠ 5-hour third-party usage limit reached. Switch to Gemini models or wait for your limit to reset. Resets in 4h46m34s."
const LIMIT_SEEN = LIMIT_LINE + "\nError ID: 34526e3d-1c13-40bc-b614-85c5f2ddfb2d-180\nHow's the CLI experience so far? Help us improve:\n[1] Good [2] Fine [3] Bad [0] Skip"
const QUOTA_SEEN = "⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 63h37m1s.\nError ID: 7a0c4044-1589-41b6-a4c7-eb931bceb328-54\nHow's the CLI experience so far? Help us improve:\n[1] Good [2] Fine [3] Bad [0] Skip"
// sinsoul (plugins#2097): agy's content safety notice as magpie's log kept
// it, wrapped where agy wrapped it; the log cut its Error ID short, so a
// whole one of the same shape stands in
const SAFETY_SEEN = "⚠ agent executor error: generating and executing: A response attempt was blocked by content safety filters: The model could not generate output because the input image violates Google's [Generative\nAI Prohibited Use policy](https://policies.google.com/terms/generative-ai/use-policy). If you think this was an error, [send feedback](https://aistudio.google.com/docs/troubleshooting).\nOutput retries exhausted after 4 attempts\nError ID: 0c1d2e3f-4a5b-6c7d-8e9f-a0b1c2d3e4f5-12"
const onScreen = (notice) => `> hi\n\n${notice}\n────\n>\n────\n  ? for shortcuts`

test("plugins#2093: agy's survey under its notice is left out of the tail, and the notice is still its ending", () => {
  expect(screenTail(onScreen(THIRD_PARTY_SEEN))).toBe(THIRD_PARTY_SEEN.split("\n").slice(0, 2).join("\n"))
  expect(screenTail(onScreen(QUOTA_SEEN))).not.toContain("How's the CLI")
  expect(screenTail(onScreen(QUOTA_SEEN))).not.toContain("[1] Good")
  // a client showed the survey with two spaces between its choices
  expect(screenTail(onScreen(QUOTA_SEEN.replace(/\] (\w+) /g, "] $1  ")))).not.toContain("Good")
  // the disabled account's notice under the survey too
  const banned = "⚠ This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.\nSubmit Appeal: https://antigravity.google.com/appeal\nError ID: 39886947-5706-4b4f-8470-102255a4e128-1\nHow's the CLI experience so far? Help us improve:\n[1] Good [2] Fine [3] Bad [0] Skip"
  expect(disabledNotice(screenTail(onScreen(banned)))).toBe(true)
})

test("plugins#2093, #2097: agy's ending notices fail the turn as agy-cli fails them", () => {
  const of = (notice) => noticeFailure(screenTail(onScreen(notice)))
  for (const [notice, reset] of [[THIRD_PARTY_SEEN, 4 * 3600 + 41 * 60 + 53], [QUOTA_SEEN, 63 * 3600 + 37 * 60 + 1],
    [LIMIT_SEEN, 4 * 3600 + 46 * 60 + 34], [LIMIT_LINE, 4 * 3600 + 46 * 60 + 34]]) {
    const error = of(notice)
    expect(error).toMatchObject({ status: 429, kind: "rate_limit_error", retryAfter: reset, headers: { "Retry-After": String(reset) } })
    expect(error.message).toContain(notice.split("\n")[0].slice(2))
    expect(error.message).not.toMatch(/Error ID|How's the CLI|\[1\]/)
  }
  const safety = of(SAFETY_SEEN)
  expect(safety).toMatchObject({ status: 400, kind: "content_filter" })
  expect(safety.noRetry).toBeUndefined()
  expect(safety.message).toMatch(/^agy-tui: A response attempt was blocked by content safety filters: The model could not generate output because the input image violates Google's \[Generative AI Prohibited Use policy\]/)
  expect(safety.message).toMatch(/sent again unchanged it is refused again/)
  expect(safety.message).not.toMatch(/Output retries|Error ID|⚠/)
  // without agy's prefix, and with its survey under it
  expect(of(`⚠ A response attempt was blocked by content safety filters: no.\nOutput retries exhausted after 1 attempt\n${QUOTA_SEEN.split("\n").slice(2).join("\n")}`)).toMatchObject({ status: 400, kind: "content_filter" })
  // agy-cli's literal notices (its tests)
  expect(of("⚠ Your AI credits balance is too low to continue.")).toMatchObject({ status: 429, kind: "rate_limit_error" })
  const verify = of("⚠ Verification Required")
  expect(verify).toMatchObject({ status: 403, kind: "permission_error", noRetry: true })
  expect(verify.message).toContain("this Google account needs to be verified")
  expect(of("⚠ Our servers are experiencing high traffic right now, please try again in a minute. (UNAVAILABLE (code 503): No capacity available for model gemini-3.8-flash-high on the server)")).toMatchObject({ status: 503, kind: "overloaded_error" })
  expect(of("⚠ Authentication expired. Please log back in.")).toMatchObject({ status: 401, kind: "authentication_error" })
  expect(of("⚠ UNAUTHENTICATED (code 401): Request had invalid authentication credentials. Expected OAuth 2 access token, login cookie or other valid authentication credential.")).toMatchObject({ status: 401, kind: "authentication_error" })
  expect(of("⚠ RESOURCE_EXHAUSTED (code 429): You have exhausted your capacity on this model. Your quota will reset after 2h7m3s.")).toMatchObject({ status: 429, kind: "rate_limit_error", retryAfter: 2 * 3600 + 7 * 60 + 3 })
  const bare = of("⚠ RESOURCE_EXHAUSTED (code 429): Resource has been exhausted (e.g. check quota).")
  expect(bare).toMatchObject({ status: 429, kind: "rate_limit_error" })
  expect(bare.retryAfter).toBeUndefined()
  const region = of("⚠ FAILED_PRECONDITION (code 400): User location is not supported for the API use.")
  expect(region).toMatchObject({ status: 400, kind: "invalid_request_error" })
  expect(region.message).toMatch(/a VPN or proxy in a region Google serves, or turn off one that puts you in a region it doesn't/)
  const license = of("⚠ PERMISSION_DENIED (code 403): You do not have a valid license of this product. Please contact your administrator to request a license. (#3501)")
  expect(license).toMatchObject({ status: 403, kind: "permission_error", noRetry: true })
  expect(license.message).toContain("#3501")
  expect(of("⚠ NOT_FOUND (code 404): Requested entity was not found.")).toMatchObject({ status: 404, kind: "not_found_error" })
  expect(of("⚠ INTERNAL (code 500): Internal error encountered.")).toMatchObject({ status: 500, kind: "api_error" })
  // the disabled account, as before
  expect(of("⚠ This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.")).toMatchObject({ status: 403, kind: "permission_error", noRetry: true })
  // not agy's ending: anything after its own lines, an unknown notice, no
  // notice
  expect(of(`${QUOTA_SEEN.split("\n").slice(0, 2).join("\n")}\nand then the model went on`)).toBeNull()
  expect(of(`${SAFETY_SEEN}\nand then the model went on`)).toBeNull()
  expect(of("⚠ agent executor error: quota\nError ID: 1")).toBeNull()
  expect(of("⚠ RESOURCE_EXHAUSTED (code 4290): not a status line")).toBeNull()
  expect(of("the model said: Individual quota reached")).toBeNull()
})

test("plugins#2250: agy's TUI Invalid prompt fails as a 400 invalid_request_error no retry gets past, without magpie's retry words", () => {
  const line = "Invalid prompt: image: invalid image/jpeg payload: invalid or corrupt image/jpeg: invalid JPEG format: missing 0xff00 sequence (editor contents)"
  const retryWords = /quota|insufficient|balance|credit|billing|exceeded|rate.?limit|usage.?limit|limit.?reached|too many requests|overloaded|\bmodel\b/i
  const error = noticeFailure(screenTail(onScreen(line)))
  expect(error).toMatchObject({ status: 400, kind: "invalid_request_error", noRetry: true, headers: { "x-should-retry": "false" } })
  expect(error.message).toContain("Invalid prompt: image: invalid image/jpeg payload")
  expect(error.message).toMatch(/turned this request away as sent[\s\S]*turned away again/)
  expect(error.message).not.toMatch(retryWords)
  // wrapped where a narrow terminal wraps it
  const wrapped = line.replace(" invalid image/jpeg", "\ninvalid image/jpeg")
  expect(noticeFailure(screenTail(onScreen(wrapped)))).toMatchObject({ status: 400, kind: "invalid_request_error", noRetry: true })
  // one that names no image is a 400 too, and says to change or start over
  const other = noticeFailure(screenTail(onScreen("Invalid prompt: prompt[0]: resource file:///missing.txt: not found (editor contents)")))
  expect(other).toMatchObject({ status: 400, kind: "invalid_request_error", noRetry: true })
  expect(other.message).toMatch(/change what it names, or start a new conversation/)
  // not agy's ending: an answer after it, or words that aren't its line
  expect(noticeFailure(screenTail(`> hi\n\n${line}\nand then the model went on`))).toBeNull()
  expect(noticeFailure(screenTail("the model said: Invalid prompt: not agy's line (editor contents)"))).toBeNull()
})

test("plugins#2250: an image agy can't decode is left out of later turns with a note in its place", () => {
  const line = "Invalid prompt: image: invalid image/jpeg payload: invalid or corrupt image/jpeg: invalid JPEG format: missing 0xff00 sequence (editor contents)"
  const note = "[An image (image/jpeg) was here; agy could not decode it, so it was left out]"
  const jpeg = (tail) => Buffer.concat([Buffer.from("ffd8ffe1", "hex"), Buffer.from(tail)])
  const bad = jpeg("a progressive JPEG agy can't decode (#2250)")
  const good = jpeg("a sticker agy reads (#2250)")
  const part = (data) => ({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${data.toString("base64")}` } })
  const turn = (data) => ({ role: "user", content: [{ type: "text", text: "what is this sticker" }, part(data)] })
  const first = turnOf([turn(bad)])
  expect(first.media).toHaveLength(1)
  const refused = noticeFailure(screenTail(onScreen(line)), first.media)
  expect(refused).toMatchObject({ status: 400, kind: "invalid_request_error", noRetry: true })
  expect(refused.message).toMatch(/agy can't decode that image\/jpeg image[\s\S]*left out, with a note in its place/)
  // sent again, the image is a note where it was and nothing is attached
  const again = turnOf([turn(bad)])
  expect(again.media).toHaveLength(0)
  expect(again.prompt).toBe(`what is this sticker\n${note}`)
  // another image still goes, and the bad one in an earlier turn is a note too
  const other = turnOf([turn(good)])
  expect(other.media).toHaveLength(1)
  expect(other.prompt).toBe("what is this sticker\n[Image 1]")
  const chat = turnOf([turn(bad), { role: "assistant", content: "ok" }, turn(good)])
  expect(chat.media.map((m) => m.type)).toEqual(["image/jpeg"])
  expect(Buffer.compare(chat.media[0].data, good)).toBe(0)
  expect(chat.prompt).toContain(note)
  // with two images of the named type it doesn't guess which one
  const bad2 = jpeg("another bad JPEG (#2250)")
  const bad3 = jpeg("a third bad JPEG (#2250)")
  const two = turnOf([{ role: "user", content: [part(bad2), part(bad3)] }])
  expect(two.media).toHaveLength(2)
  noticeFailure(screenTail(onScreen(line)), two.media)
  expect(turnOf([{ role: "user", content: [part(bad2)] }]).media).toHaveLength(1)
  expect(turnOf([{ role: "user", content: [part(bad3)] }]).media).toHaveLength(1)
  // an image agy named no type for is not remembered either
  const otherType = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from("a PNG (#2250)")])
  const pngTurn = { role: "user", content: [{ type: "text", text: "what is this sticker" }, { type: "image_url", image_url: { url: `data:image/png;base64,${otherType.toString("base64")}` } }] }
  const one = turnOf([pngTurn])
  noticeFailure(screenTail(onScreen(line)), one.media)
  expect(turnOf([pngTurn]).media).toHaveLength(1)
})

test("plugins#2371: agy's 5-hour third-party usage limit notice fails the turn as a 429 with its reset; the model's words about a limit don't", () => {
  const of = (notice) => noticeFailure(screenTail(onScreen(notice)))
  const error = of(LIMIT_SEEN)
  expect(error).toMatchObject({ status: 429, kind: "rate_limit_error", retryAfter: 17194, headers: { "Retry-After": "17194" } })
  expect(error.message).toBe("agy-tui: Antigravity quota reached: " + LIMIT_LINE.slice(2) + " (third-party quota reached)")
  // wrapped where a narrow terminal wraps it, and another window
  expect(of(LIMIT_LINE.replace(" usage limit", "\nusage limit"))).toMatchObject({ status: 429, retryAfter: 17194 })
  expect(of("⚠ 24-hour usage limit reached. Resets in 6d2h.")).toMatchObject({ status: 429, retryAfter: 6 * 86400 + 2 * 3600 })
  // the model's words, not agy's notice
  expect(of("the 5-hour third-party usage limit reached its cap. Resets in 4h46m34s.")).toBeNull()
  // the notice with its Error ID, and an answer drawn after it, as for #2093
  expect(of(`${LIMIT_SEEN.split("\n").slice(0, 2).join("\n")}\nand then the model went on`)).toBeNull()
  expect(of("⚠ 5-hours of work left before the usage limit reached")).toBeNull()
})

test("agy 1.6.0: plan quota limit notice with two-line upgrade link and absolute reset fails as 429", () => {
  const of = (notice) => noticeFailure(screenTail(onScreen(notice)))
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
  const future = new Date(Date.now() + 26 * 3600 * 1000)
  future.setSeconds(0, 0)
  const h24 = future.getHours()
  const h12 = h24 % 12 || 12
  const ampm = h24 >= 12 ? "PM" : "AM"
  const stamp = `${months[future.getMonth()]} ${future.getDate()} at ${h12}:${String(future.getMinutes()).padStart(2, "0")} ${ampm}`
  const seen = `⚠ You've reached your Google AI Pro quota limit. Resets ${stamp}.\nUpgrade to AI Ultra:\nhttps://antigravity.google/g1-upgrade?utm_campaign=argon_cli_limit\nError ID: bcbe885c-18e2-47cb-8a92-920500447403-56`
  const error = of(seen)
  expect(error).toMatchObject({ status: 429, kind: "rate_limit_error" })
  expect(error.message).toBe(`agy-tui: Antigravity quota reached: You've reached your Google AI Pro quota limit. Resets ${stamp}. (individual quota reached)`)
  expect(error.message).not.toMatch(/Upgrade to AI Ultra|antigravity\.google|Error ID/)
  expect(error.retryAfter).toBeGreaterThan(24 * 3600)
  expect(error.retryAfter).toBeLessThan(28 * 3600)
  expect(error.headers).toEqual({ "Retry-After": String(error.retryAfter) })
  // wrapped upgrade URL across lines still counts as the notice's ending
  const wrapped = seen.replace("?utm_campaign=", "\n?utm_campaign=")
  expect(of(wrapped)).toMatchObject({ status: 429, kind: "rate_limit_error" })
  // an answer drawn after the Error ID is not an ending notice
  expect(of(`${seen}\nand then the model went on`)).toBeNull()
  // model prose mentioning the phrase is not a notice
  expect(of("You've reached your Google AI Pro quota limit.")).toBeNull()
  // resetSeconds handles year rollover (Dec -> Jan) and time-only resets
  const dec30 = new Date(2026, 11, 30, 12, 0, 0, 0).getTime()
  expect(resetSeconds("Resets Jan 2 at 4:34 AM.", dec30)).toBe(Math.ceil((new Date(2027, 0, 2, 4, 34, 0, 0).getTime() - dec30) / 1000))
  expect(resetSeconds("Resets at 4:34 AM.", dec30)).toBe(Math.ceil((new Date(2026, 11, 31, 4, 34, 0, 0).getTime() - dec30) / 1000))
  expect(resetSeconds("Resets at 4:34 PM.", dec30)).toBe(Math.ceil((new Date(2026, 11, 30, 16, 34, 0, 0).getTime() - dec30) / 1000))
  // logQuotaFailure falls back to the first ⚠ line when an Error ID is present
  // even if future TUI copy includes unrecognized lines around the Error ID
  const futureTail = "⚠ Future quota banner\nError ID: future-1\nSome new footer CTA"
  const logLine = "E1218 04:52:58.722683 968 errorreport.go:271] RESOURCE_EXHAUSTED (code 429): Individual quota reached. Resets in 1h30m0s."
  expect(logQuotaFailure(futureTail, logLine)).toMatchObject({ status: 429, kind: "rate_limit_error", retryAfter: 5400 })
  expect(logQuotaFailure(futureTail, "normal log line with no quota error")).toBeNull()
})

test("plugins#2678: agy's 5-hour third-party usage limit says third-party quota reached so Claude and GPT rest, and a Gemini individual quota notice is not rewritten into that phrase", () => {
  const of = (notice) => noticeFailure(screenTail(onScreen(notice)))
  // the notice from the issue, as agy draws it
  const notice = "⚠ 5-hour third-party usage limit reached. Switch to Gemini models or wait for your limit to reset. Resets in 4h57m56s."
  const error = of(notice)
  const reset = 4 * 3600 + 57 * 60 + 56
  expect(error).toMatchObject({ status: 429, kind: "rate_limit_error", retryAfter: reset, headers: { "Retry-After": String(reset) } })
  expect(error.message).toMatch(/third-party quota reached/i)
  // magpie's own patterns (internal/gateway/routing.go): a Google
  // sign-in's before 0.1.6659 (antigravityPoolQuota) and a relay's
  // (agyBridgeQuota) both still rest the model, not the account
  expect(error.message).toMatch(/\b(?:individual|third-party) quota reached\b/i)
  expect(error.message).toMatch(/\bagy(?: bridge|-tui): antigravity quota (?:or rate limit )?reached\b/i)
  expect(error.message).toContain("Switch to Gemini models")
  expect(error.message).toContain("Resets in 4h57m56s")
  const gemini = of("⚠ Individual quota reached. Resets in 1h18m40s.")
  expect(gemini).toMatchObject({ status: 429, kind: "rate_limit_error", retryAfter: 1 * 3600 + 18 * 60 + 40, headers: { "Retry-After": String(1 * 3600 + 18 * 60 + 40) } })
  expect(gemini.message).toMatch(/individual quota reached/i)
  expect(gemini.message).not.toMatch(/third-party quota reached/i)
})

test("plugins#2857: a Workspace seat's usage limit notice fails as a 429 that rests the model, with no reset made up", () => {
  const of = (notice) => noticeFailure(screenTail(onScreen(notice)))
  const line = "Your usage limit has been reached. Contact your administrator to enable overages."
  const error = of(`⚠ ${line}`)
  expect(error).toMatchObject({ status: 429, kind: "rate_limit_error" })
  expect(error.message).toBe(`agy-tui: Antigravity quota reached: ${line} (individual quota reached)`)
  expect(error.retryAfter).toBeFalsy()
  expect(of(`⚠ ${line}\nError ID: 0f3c-redacted`)).toMatchObject({ status: 429 })
  // agy's log of the same refusal, when the screen has no notice it knows
  expect(logQuotaFailure("⚠ Future quota banner\nError ID: future-1", `E1222 04:52:58.722683 968 errorreport.go:271] ${line}`))
    .toMatchObject({ status: 429, kind: "rate_limit_error" })
  // the model's words, not agy's notice
  expect(of(line)).toBeNull()
  expect(of("⚠ Your usage limit is close to its end.")).toBeNull()
  expect(of(`⚠ ${line}\nError ID: 0f3c-redacted\nand then the model went on`)).toBeNull()
})

test("plugins#2728: agy 1.6.0's same-day reset without \"at\" has its Retry-After, and its plan banner rests the model, not the sign-in", () => {
  const of = (notice) => noticeFailure(screenTail(onScreen(notice)))
  // the notices from the issue, as agy 1.6.0 draws them
  // local clock times, a day ahead by the calendar (a DST night is not 24h)
  const at = (h, m, day = 0) => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + day, h, m, 0, 0) }
  const soon = new Date(Date.now() + 3 * 3600 * 1000)
  soon.setSeconds(0, 0)
  const h12 = soon.getHours() % 12 || 12
  const ampm = soon.getHours() >= 12 ? "PM" : "AM"
  const clock = `${h12}:${String(soon.getMinutes()).padStart(2, "0")} ${ampm}`
  const seen = `⚠ You've reached your Google AI Ultra quota limit. Resets ${clock}.\nAdd AI credits:\nhttps://antigravity.google/g1-credits?utm_source=antigravity_cli&email=user%40example.com\nError ID: 0f3c-redacted`
  const error = of(seen)
  expect(error).toMatchObject({ status: 429, kind: "rate_limit_error" })
  // three hours on, give or take a DST shift in between
  expect(error.retryAfter).toBeGreaterThan(1.9 * 3600)
  expect(error.retryAfter).toBeLessThanOrEqual(4 * 3600)
  expect(error.headers).toEqual({ "Retry-After": String(error.retryAfter) })
  // magpie before 0.1.6659 (antigravityPoolQuota) rests the model on these
  // words, and a relay's (agyBridgeQuota) still reads the framing
  expect(error.message).toBe(`agy-tui: Antigravity quota reached: You've reached your Google AI Ultra quota limit. Resets ${clock}. (individual quota reached)`)
  expect(error.message).toMatch(/\b(?:individual|third-party) quota reached\b/i)
  expect(error.message).toMatch(/\bagy(?: bridge|-tui): antigravity quota (?:or rate limit )?reached\b/i)
  // the clock times from the issue, and the forms with "at", still read
  const noon = at(12, 0).getTime()
  expect(resetSeconds("Resets 4:26 AM.", noon)).toBe(Math.ceil((at(4, 26, 1).getTime() - noon) / 1000))
  expect(resetSeconds("Resets 5:33 PM.", noon)).toBe(Math.ceil((at(17, 33).getTime() - noon) / 1000))
  expect(resetSeconds("Resets 7:36 PM.", noon)).toBe(Math.ceil((at(19, 36).getTime() - noon) / 1000))
  expect(resetSeconds("Resets at 7:36 PM.", noon)).toBe(Math.ceil((at(19, 36).getTime() - noon) / 1000))
  expect(resetSeconds("Resets tomorrow at 9:51 PM.", noon)).toBe(Math.ceil((at(21, 51, 1).getTime() - noon) / 1000))
  expect(resetSeconds("Resets 13:61.", noon)).toBe(0)
  // the third-party pool's own notice keeps its phrase, and Gemini's is untouched
  expect(of("⚠ 5-hour third-party usage limit reached. Switch to Gemini models or wait for your limit to reset. Resets in 4h57m56s.").message).not.toMatch(/individual quota reached/i)
  expect(of("⚠ Individual quota reached. Resets in 1h18m40s.").message).toBe("agy-tui: Antigravity quota reached: Individual quota reached. Resets in 1h18m40s.")
})

test("agy asking to approve one of its own tools is told from its screen; a reply's own list isn't", () => {
  // as agy 1.5.23 draws a file read's and a command's
  expect(askingApproval("> read it\n● Explored  1 file (notes.txt)\nAllow access to this file?\n> 1. Yes, allow access\n  2. Yes, and always allow non-workspace access\n  3. No, deny access\n  esc to cancel")).toBe(true)
  expect(askingApproval("Command\nRequesting permission for:\n   echo hi\nRun this command?\n> 1. Yes, run command\n  2. Yes, and always allow in this conversation for commands that start with 'echo hi'\n  3. Yes, and always allow for commands that start with 'echo hi' (Persist to settings)\n  4. No, cancel\nesc to cancel")).toBe(true)
  expect(askingApproval("> is it shared?\n1. Yes, mostly\n2. No, the sticker one is separate\n  esc to cancel")).toBe(false)
  expect(askingApproval("")).toBe(false)
})

test("agy stopping at a prompt of its own is told from its screen, each as agy 1.5.23 draws it; a reply quoting one isn't", () => {
  // its ask_question tool, which no permission rule covers
  expect(waitingOnUser("> pick one\n? Which one?\nQuestion\n────────\nQuestion 1/1: Which one?\n> 1. a\n  2. b\n  3. Write-in...\n  ↑/↓ Navigate · enter Select · esc Skip\nesc to cancel")).toBe("asked a question of its own (its ask_question tool)")
  // the folder trust dialog, at its start
  expect(waitingOnUser("Accessing workspace:\n/w\nDo you trust the contents of this project?\nAntigravity CLI requires permission to read, edit, and execute files here.\n> Yes, I trust this folder\n  No, exit\n  ↑/↓ Navigate · enter Confirm")).toBe("asked whether to trust the folder")
  // a command outside the sandbox, as a workflow runs one
  expect(waitingOnUser("⚠️ Confirm the command is safe to run outside of the sandbox with full network and disk access.\n> 1. Yes, run command\n2. Yes, and always allow in this conversation for commands that start with 'echo x'\n3. Yes, and always allow for commands that start with 'echo x' (Persist to settings.json)\n4. No, cancel\n↑/↓ Navigate · tab Amend · ctrl+g edit/expand command\nesc to cancel")).toBe("asked to approve one of its own tools")
  // any other choice it draws, by its hint at the foot
  expect(waitingOnUser("> go\nApprove plan\n> Proceed\n  Revise\n  ↑/↓ Navigate · enter Confirm\nesc to cancel")).toBe("asked the user to choose")
  // the file and command pickers agy 1.5.23 draws for a message's "@" or "/"
  expect(waitingOnUser("> look at @\n> Type to search workspace files...  File        Keep typing to filter files or directories\n\n\n  ↑/↓ Navigate · enter Select · tab Complete")).toBe("")
  expect(waitingOnUser("────\n> /\n────\n> /add-dir            Add a directory to the workspace\n  /agents             List available custom agents\n   ↓ 35 more\n\n  ↑/↓ Navigate · enter Select · tab Complete\nesc to cancel                    Gemini 3.1 Pro · low")).toBe("")
  // a reply that quotes the hint, back at the prompt, and one still going
  expect(waitingOnUser("> how do I pick?\nPress keys as the hint says: ↑/↓ Navigate · enter Select\n────\n>\n────\n  ? for shortcuts")).toBe("")
  expect(waitingOnUser("> how do I pick?\n  ↑/↓ Navigate · enter Select, the hint says, then the next part\n  and more of the answer\n  and more\n  still more\n  esc to cancel")).toBe("")
  expect(waitingOnUser("> is it shared?\n1. Yes, mostly\n2. No, the sticker one is separate\n  esc to cancel")).toBe("")
  // a finished reply that quotes agy's own prompts, back at the prompt
  expect(waitingOnUser("> what does agy ask?\nIt asks: Do you trust the contents of this project?\n> Yes, I trust this folder\nand Question 1/1: …, esc Skip\n1. Yes, allow access\n3. No, deny access\n────\n>\n────\n  ? for shortcuts")).toBe("")
  // the trust dialog, answered, stays drawn above agy's screen (1.5.24), and a
  // question answered stays in the reply: a turn going on asks nothing
  const trusted = "Accessing workspace:\n/w\nDo you trust the contents of this project?\nAntigravity CLI requires permission to read, edit, and execute files here.\n> Yes, I trust this folder\n  No, exit\n  ↑/↓ Navigate · enter Confirm\n                         Gemini 3.1 Pro · low\n      ▄▀▀▄        Antigravity CLI 1.5.24\n────\n> hello\n⣷  Generating...\n────\n>\n────\nesc to cancel                    Gemini 3.1 Pro · low"
  expect(waitingOnUser(trusted)).toBe("")
  expect(waitingOnUser("> pick one\n? Which one?\nQuestion 1/1: Which one?\n  esc Skip\n  A1: b\n  thinking it over\n⣷  Generating...\n────\n>\n────\nesc to cancel")).toBe("")
  expect(waitingOnUser("")).toBe("")
})

test("agy's question is read from its transcript's call, else from its screen, and given as a reply", () => {
  const brain = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-q-"))
  try {
    const screen = "> pick\nLet me ask.\n? Which color?\n? Why?\nQuestion\n────────\nQuestion 1/2: Which color?\n> 1. red\n  2. blue\n  3. Write-in...\n  ↑/↓ Navigate · enter Select · esc Skip\nesc to cancel"
    expect(promptKind(screen)).toBe("question")
    expect(choicesOf(screen, /^[ \t]*Question \d+\/\d+:/)).toEqual([{ n: 1, text: "red", picked: true }, { n: 2, text: "blue", picked: false }, { n: 3, text: "Write-in...", picked: false }])
    // no transcript: what the screen shows, the shown question's options
    expect(questionsOf(brain, "c1", screen)).toEqual([{ question: "Which color?", options: ["red", "blue"] }, { question: "Why?", options: [] }])
    const logs = path.join(brain, "c1", ".system_generated", "logs")
    fs.mkdirSync(logs, { recursive: true })
    const qs = [{ question: "Which color?", options: ["red", "blue"] }, { question: "Why?", options: ["fast", "cheap"] }]
    fs.writeFileSync(path.join(logs, "transcript_full.jsonl"), [{ type: "USER_INPUT", content: "pick" }, { type: "PLANNER_RESPONSE", content: "Let me ask.", tool_calls: [{ name: "ask_question", args: { questions: qs } }] }].map((r) => JSON.stringify(r)).join("\n") + "\n")
    expect(questionsOf(brain, "c1", screen)).toEqual(qs)
    expect(questionText(qs.slice(0, 1))).toBe("Which color?\n\n1. red\n2. blue")
    expect(questionText([{ question: "Anything else?", options: [] }])).toBe("Anything else?")
    expect(questionText(qs)).toBe("1. Which color?\n   - red\n   - blue\n\n2. Why?\n   - fast\n   - cheap\n\nAnswer each on its own line, by its number: 1. …, 2. …")
  } finally {
    fs.rmSync(brain, { recursive: true, force: true })
  }
})

test("a message answers agy's questions: numbered lines one each, an option by its number or words, anything else written in", () => {
  expect(answersOf(" blue ", 1)).toEqual(["blue"])
  expect(answersOf("1. blue\n2) because\nit is", 2)).toEqual(["blue", "because\nit is"])
  expect(answersOf("A1: blue\nA2: fast", 2)).toEqual(["blue", "fast"])
  // not numbered, or numbered short: the first takes it all
  expect(answersOf("blue, because it is", 2)).toEqual(["blue, because it is", "See A1."])
  expect(answersOf("1. blue", 2)).toEqual(["1. blue", "See A1."])
  const choices = [{ n: 1, text: "red", picked: true }, { n: 2, text: "blue", picked: false }, { n: 3, text: "Write-in...", picked: false }]
  expect(optionFor("2", choices).text).toBe("blue")
  expect(optionFor("Blue.", choices).text).toBe("blue")
  expect(optionFor("3", choices).text).toBe("Write-in...")
  expect(optionFor("9", choices).text).toBe("Write-in...")
  expect(optionFor("blue, the darker one", choices).text).toBe("Write-in...")
  expect(optionFor("x", [{ n: 1, text: "red", picked: true }])).toBe(null)
})

test("yes to trusting the folder is a plain yes, never a message that only starts with one", () => {
  for (const yes of ["yes", "Yes.", " y ", "ok", "1", "trust it", "I trust this folder", "是", "好的", "可以！"]) expect(saysYes(yes)).toBe(true)
  for (const no of ["no", "yes but first tell me what it is", "what folder?", "", "不"]) expect(saysYes(no)).toBe(false)
})

test("a declined approval's word says what agy asked", () => {
  expect(declinedNote(["Allow access to this file?"])).toBe("agy asked for approval to run one of its own tools, and it was declined:\n\nAllow access to this file?")
  expect(declinedNote(["a?", "b?"])).toBe("agy asked for approval to run its own tools, and each was declined:\n\na?\n\nb?")
})

describe("answerOf", () => {
  const brain = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-brain-"))
  const conv = (id, rows) => {
    const dir = path.join(brain, id, ".system_generated", "logs")
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, "transcript_full.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n")
  }
  conv("old", [{ type: "USER_INPUT", content: "the question" }, { type: "PLANNER_RESPONSE", content: "old answer" }])
  conv("other", [{ type: "USER_INPUT", content: "another question" }, { type: "PLANNER_RESPONSE", content: "not ours" }])
  conv("ours", [{ type: "USER_INPUT", content: "<USER_REQUEST>\nthe question\n</USER_REQUEST>" }, { type: "PLANNER_RESPONSE", content: "first" }, { type: "PLANNER_RESPONSE", content: "the answer" }])
  afterAll(() => fs.rmSync(brain, { recursive: true, force: true }))

  test("a turn whose text starts with an image is found by its words, not the mark", () => {
    expect(answerOf(brain, new Set(["old"]), "[Image 1]\nthe question")).toEqual({ id: "ours", answer: "the answer" })
  })
  test("the turn's conversation is the new one with its words, and its last response", () => {
    expect(answerOf(brain, new Set(["old"]), "the question")).toEqual({ id: "ours", answer: "the answer" })
  })
  test("nothing before the turn is taken for it", () => {
    expect(answerOf(brain, new Set(["old", "ours"]), "the question")).toBeNull()
  })
})

// plugins#2406 (km404i): Windows' ConPTY dropped —, “ ” and … from the
// paste before agy wrote the user's input, so the prompt's first words
// were never found in it and a whole reply ended "agy answered nothing"
describe("answerOf when the input agy wrote lost characters of the prompt", () => {
  const brain = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-lost-"))
  const conv = (id, rows) => {
    const dir = path.join(brain, id, ".system_generated", "logs")
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, "transcript_full.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n")
  }
  const input = (text) => ({ type: "USER_INPUT", content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>` })
  const planner = (content) => ({ type: "PLANNER_RESPONSE", status: "DONE", content })
  afterAll(() => fs.rmSync(brain, { recursive: true, force: true }))

  test("a new conversation is found by the prompt's letters and digits", () => {
    conv("dash", [input("Task done  please reply OK."), planner("OK")])
    conv("quotes", [input("请检查示例.xlsx并回复 OK。"), planner("好的")])
    conv("ask", [input("...weight of the ask  a one-line question..."), planner("one line")])
    conv("accent", [input("Rsum  draft 2"), planner("done")])
    expect(answerOf(brain, new Set(["quotes", "ask"]), "Task done — please reply OK.")).toEqual({ id: "dash", answer: "OK" })
    expect(answerOf(brain, new Set(["dash", "ask"]), "请检查“示例.xlsx”并回复 OK。")).toEqual({ id: "quotes", answer: "好的" })
    expect(answerOf(brain, new Set(["dash", "quotes"]), "...weight of the ask — a one-line question...")).toEqual({ id: "ask", answer: "one line" })
    expect(answerOf(brain, new Set(["dash", "quotes", "ask"]), "Résumé — draft 2")).toEqual({ id: "accent", answer: "done" })
    // other words are still not the turn's
    expect(answerOf(brain, new Set(["quotes", "ask"]), "Task done — please reply NO.")).toBeNull()
  })
  test("a carried-on conversation's first input past its lines before the turn is the turn's", () => {
    const rows = [input("Reply with OK."), planner("OK")]
    conv("carried", [...rows, input("Task done  please reply OK."), planner("OK again")])
    expect(answerOf(brain, new Set(), "Task done — please reply OK.", null, { id: "carried", line: 2 })).toEqual({ id: "carried", answer: "OK again" })
    // words with no letter or digit at all
    conv("carried", [...rows, input(""), planner("👍")])
    expect(answerOf(brain, new Set(), "👍 — …", null, { id: "carried", line: 2 })).toEqual({ id: "carried", answer: "👍" })
    // written again shorter (compacted): an earlier input is not this turn's
    conv("carried", [input("Reply with OK."), planner("OK")])
    expect(answerOf(brain, new Set(), "👍 — …", null, { id: "carried", line: 4 })).toBeNull()
  })
  test("letters and digits are what every paste kept", () => {
    expect(lettersOf("Task done — please reply OK.")).toBe("TaskdonepleasereplyOK")
    expect(lettersOf("请检查“示例.xlsx”并回复 OK。")).toBe(lettersOf("请检查示例.xlsx并回复 OK。"))
    // km404i's 26300 kept nothing from U+0080 to U+2FFF, not even é
    expect(lettersOf("café 😀 𠀀 ‘x’ → 2 Привет")).toBe(lettersOf("caf    x  2 "))
    expect(lettersOf("请检查“示例.xlsx”、《表》か 한")).toBe("请检查示例xlsx表か한")
  })
})

// plugins#2234: the rows agy 1.5.27 wrote for sinsoul's turn that hung,
// USER_INPUT (DONE) then PLANNER_RESPONSE (DONE, no tool_calls)
describe("finalOf", () => {
  const brain = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-final-"))
  const conv = (id, rows) => {
    const dir = path.join(brain, id, ".system_generated", "logs")
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, "transcript_full.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n")
  }
  const input = (n, content = "<USER_REQUEST>\n问题\n</USER_REQUEST>") => ({ step_index: n, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", content })
  const planner = (n, more) => ({ step_index: n, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", ...more })
  const answer = `结论如下。\n${"长".repeat(156)}\n结束。`
  afterAll(() => fs.rmSync(brain, { recursive: true, force: true }))

  test("a last step agy marked DONE, with text and no calls, is the turn's end", () => {
    conv("done", [input(0), planner(1, { content: answer, output_tokens: 17053 })])
    expect(finalOf(brain, "done")).toBe(answer)
  })
  test("a step with calls, one not DONE, one with no text, or anything after it, is not", () => {
    conv("calls", [input(0), planner(1, { content: "Let me look.", tool_calls: [{ name: "mcp_tools_read", args: { path: "a" } }] })])
    conv("running", [input(0), { ...planner(1, { content: answer }), status: "RUNNING" }])
    conv("thinking", [input(0), planner(1, { thinking: "Working" })])
    conv("after", [input(0), planner(1, { content: answer }), { step_index: 2, source: "SYSTEM", type: "ERROR_MESSAGE", status: "DONE", error: "429" }])
    conv("input", [input(0)])
    for (const id of ["calls", "running", "thinking", "after", "input", "none"]) expect(finalOf(brain, id)).toBe("")
  })
  test("a carried-on conversation's earlier answer is never this turn's end", () => {
    conv("carried", [input(0), planner(1, { content: "the first answer" })])
    const from = { id: "carried", line: 2 }
    expect(finalOf(brain, "carried", from)).toBe("")
    conv("carried", [input(0), planner(1, { content: "the first answer" }), input(2, "<USER_REQUEST>\n再来\n</USER_REQUEST>")])
    expect(finalOf(brain, "carried", from)).toBe("")
    conv("carried", [input(0), planner(1, { content: "the first answer" }), input(2), planner(3, { content: answer })])
    expect(finalOf(brain, "carried", from)).toBe(answer)
    // written again shorter (compacted): none of it is known to be this turn's
    conv("carried", [planner(0, { content: "summary" })])
    expect(finalOf(brain, "carried", { id: "carried", line: 4 })).toBe("")
  })
})

// agy's conversation store (live.mjs): a PLANNER_RESPONSE step's payload
// as agy 1.5.20 writes it, 1 step type, 4 status, 20.1 the text, 20.3 the
// thinking (filled in before the text)
describe("the reply read from agy's conversation store", () => {
  const varint = (n) => { const out = []; while (n > 127) { out.push((n & 127) | 128); n = Math.floor(n / 128) } out.push(n); return out }
  const field = (f, bytes) => [...varint(f * 8 + 2), ...varint(bytes.length), ...bytes]
  const utf8 = (s) => [...new TextEncoder().encode(s)]
  const payload = (status, text, extra = [], thinking = "") => Uint8Array.from([8, 15, 32, status, ...extra, ...field(20, [...field(1, utf8(text)), ...(thinking ? field(3, utf8(thinking)) : []), ...field(8, utf8(text))])])

  test("a step's thinking is its field 20.3, there before the text is", () => {
    expect(stepOf(payload(8, "", [], "Weighing **it**. "))).toEqual({ text: "", thinking: "Weighing **it**. " })
    expect(stepOf(payload(3, "the answer", [], "思考 ✓"))).toEqual({ text: "the answer", thinking: "思考 ✓" })
    expect(stepOf(payload(3, "no thinking"))).toEqual({ text: "no thinking", thinking: "" })
    expect(stepOf(Uint8Array.from([0xff, 0xff]))).toBeNull()
  })

  test("a step's text is its field 20.1, as the model wrote it; none yet is empty; garbage is null", () => {
    expect(replyOf(payload(8, "**half** of"))).toBe("**half** of")
    expect(replyOf(payload(3, "中文 ✓", field(5, [1, 2, 3])))).toBe("中文 ✓")
    expect(replyOf(Uint8Array.from([8, 15, 32, 8]))).toBe("")
    expect(replyOf(Uint8Array.from([0xff, 0xff]))).toBeNull()
    expect(replyOf(null)).toBeNull()
  })

  test("liveText joins the conversation's replies in order and skips other steps; no store is null", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-live-"))
    try {
      expect(liveText(home, "conv")).toBeNull()
      expect(liveText(home, "../escape")).toBeNull()
      const dir = path.join(home, ".gemini", "antigravity-cli", "conversations")
      fs.mkdirSync(dir, { recursive: true })
      const db = new Database(path.join(dir, "conv.db"))
      db.run("PRAGMA journal_mode = WAL")
      db.run("CREATE TABLE steps (idx integer PRIMARY KEY, step_type integer, status integer, step_payload blob)")
      db.run("INSERT INTO steps VALUES (0, 14, 3, ?)", [Uint8Array.from([8, 14])])
      db.run("INSERT INTO steps VALUES (2, 15, 8, ?)", [payload(8, "", [], "now thinking")])
      db.run("INSERT INTO steps VALUES (1, 15, 3, ?)", [payload(3, "first", [], "thought first")])
      // read while agy still has it open, its pages in the WAL
      const p1 = payload(3, "first", [], "thought first").length
      const p2 = payload(8, "", [], "now thinking").length
      expect(liveReply(home, "conv")).toEqual({ text: "first", thinking: "thought first\n\nnow thinking", bytes: p1 + p2, last: 2 })
      db.run("INSERT OR REPLACE INTO steps VALUES (2, 15, 8, ?)", [payload(8, "second, coming", [], "now thinking")])
      expect(liveText(home, "conv")).toBe("first\n\nsecond, coming")
      db.close()
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })

  // Blues on Discord: a step no call of the client's came from, followed by
  // another, is agy trying again; the bytes grow with a call's arguments
  test("liveReply marks a step that follows one no client call came from, and counts every step's bytes", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-retry-"))
    try {
      const dir = path.join(home, ".gemini", "antigravity-cli", "conversations")
      fs.mkdirSync(dir, { recursive: true })
      const db = new Database(path.join(dir, "conv.db"))
      db.run("PRAGMA journal_mode = WAL")
      db.run("CREATE TABLE steps (idx integer PRIMARY KEY, step_type integer, status integer, step_payload blob)")
      db.run("INSERT INTO steps VALUES (1, 15, 3, ?)", [payload(3, "", [], "call it")])
      db.run("INSERT INTO steps VALUES (2, 15, 3, ?)", [payload(3, "", [], "it came back")])
      db.run("INSERT INTO steps VALUES (3, 15, 8, ?)", [payload(8, "", [], "again")])
      // step 1's call reached the client; step 2's didn't
      expect(liveReply(home, "conv", -1, new Set([1])).thinking).toBe(`call it\n\nit came back\n\n${RETRIED}\n\nagain`)
      // each step's call reached it: nothing marked
      expect(liveReply(home, "conv", -1, new Set([1, 2])).thinking).toBe("call it\n\nit came back\n\nagain")
      // no record of the calls (unknown): nothing marked
      expect(liveReply(home, "conv", -1, null).thinking).toBe("call it\n\nit came back\n\nagain")
      // past step 1, step 2 is the first: only step 3 can be marked
      expect(liveReply(home, "conv", 1, new Set()).thinking).toBe(`it came back\n\n${RETRIED}\n\nagain`)
      const before = liveReply(home, "conv").bytes
      db.run("INSERT OR REPLACE INTO steps VALUES (3, 15, 8, ?)", [payload(8, "", field(7, utf8('{"handoff":["a long argument"]}')), "again")])
      const after = liveReply(home, "conv")
      expect(after.bytes).toBeGreaterThan(before)
      expect(after.thinking).toBe("call it\n\nit came back\n\nagain")
      db.close()
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })

  test("modelStepStatus is the last model step's status past a step, null for none there; no store is null", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-status-"))
    try {
      expect(modelStepStatus(home, "conv")).toBeNull()
      const dir = path.join(home, ".gemini", "antigravity-cli", "conversations")
      fs.mkdirSync(dir, { recursive: true })
      const db = new Database(path.join(dir, "conv.db"))
      db.run("PRAGMA journal_mode = WAL")
      db.run("CREATE TABLE steps (idx integer PRIMARY KEY, step_type integer, status integer, step_payload blob)")
      db.run("INSERT INTO steps VALUES (0, 14, 3, ?)", [Uint8Array.from([8, 14])])
      db.run("INSERT INTO steps VALUES (1, 15, 3, ?)", [payload(3, "first")])
      expect(modelStepStatus(home, "conv")).toEqual({ status: 3 })
      expect(modelStepStatus(home, "conv", 1)).toEqual({ status: null })
      db.run("INSERT INTO steps VALUES (2, 14, 3, ?)", [Uint8Array.from([8, 14])])
      db.run("INSERT INTO steps VALUES (3, 15, 8, ?)", [payload(8, "coming")])
      expect(modelStepStatus(home, "conv", 1)).toEqual({ status: 8 })
      db.close()
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })

  test("checkpointed WAL store with no -wal or -shm is read cleanly without creating sidecars", () => {
    const src = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-wal-src-"))
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-wal-clean-"))
    const varint = (n) => { const out = []; while (n > 127) { out.push((n & 127) | 128); n = Math.floor(n / 128) } out.push(n); return out }
    const genRow = ({ input, output, read, thinking }) => Uint8Array.from(field(1, field(4, [
      ...varint(16), ...varint(input), ...varint(24), ...varint(output), ...varint(40), ...varint(read), ...varint(72), ...varint(thinking),
    ])))
    try {
      const srcDb = path.join(src, "conv.db")
      const w = new Database(srcDb)
      w.run("PRAGMA journal_mode = WAL")
      w.run("CREATE TABLE steps (idx integer PRIMARY KEY, step_type integer, status integer, step_payload blob)")
      w.run("CREATE TABLE gen_metadata (idx integer PRIMARY KEY, data blob)")
      w.run("INSERT INTO steps VALUES (0, 14, 3, ?)", [Uint8Array.from([8, 14])])
      w.run("INSERT INTO steps VALUES (1, 15, 3, ?)", [payload(3, "first", [], "thought first")])
      w.run("INSERT INTO gen_metadata VALUES (0, ?)", [genRow({ input: 2000, output: 70, read: 4000, thinking: 20 })])
      w.run("PRAGMA wal_checkpoint(TRUNCATE)")
      w.close()

      // Copy only the main .db file, as agy leaves it after a clean exit removes -wal and -shm.
      const dir = path.join(home, ".gemini", "antigravity-cli", "conversations")
      fs.mkdirSync(dir, { recursive: true })
      const file = path.join(dir, "conv.db")
      fs.copyFileSync(srcDb, file)
      expect(fs.readdirSync(dir)).toEqual(["conv.db"])

      expect(lastStep(home, "conv")).toBe(1)
      expect(callsAfter(home, "conv")).toEqual({
        calls: [{ input: 2000, output: 70, write: 0, read: 4000, thinking: 20 }],
        cursor: { source: "gen_metadata", idx: 0 },
      })
      expect(liveReply(home, "conv")).toMatchObject({ text: "first", thinking: "thought first", last: 1 })
      // Must neither fail SQLITE_CANTOPEN nor leave -wal/-shm sidecars behind.
      expect(fs.readdirSync(dir)).toEqual(["conv.db"])

      // Once a writer opens the store again and writes into WAL, reads see the new WAL frames.
      const live = new Database(file)
      try {
        live.run("PRAGMA wal_autocheckpoint = 0")
        live.run("INSERT INTO steps VALUES (2, 15, 8, ?)", [payload(8, "second", [], "thought second")])
        expect(lastStep(home, "conv")).toBe(2)
        expect(liveReply(home, "conv", 1)).toMatchObject({ text: "second", thinking: "thought second", last: 2 })
      } finally {
        live.close()
      }
    } finally {
      fs.rmSync(src, { recursive: true, force: true })
      fs.rmSync(home, { recursive: true, force: true })
    }
  })
})

// whether file is gone, given the moment a turn's files take: they go once
// agy has, after the client has its end
const gone = async (file) => {
  for (let i = 0; i < 100 && fs.existsSync(file); i++) await new Promise((r) => setTimeout(r, 50))
  return !fs.existsSync(file)
}

// plugins#2926: agy's own log of a turn that could not resolve the model
// flag, its fetch of the account's models ending in EOF: the account does
// serve the model, the turn failed on the network
const TRANSIENT_FLAG_LOG = [
  "I1222 12:35:09.706402     435 model_resolver.go:107] Resolving model gemini-4-neon-high",
  "E1222 12:35:09.706681     435 common.go:397] failed to apply model override: failed to resolve model: model gemini-4-neon-high is not recognized as a known model or custom model in settings",
  'E1222 12:35:12.727171     435 errorreport.go:282] Post "https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist": EOF',
  "W1222 12:35:14.870174     435 model_config_manager.go:100] Failed to resolve model flag gemini-4-neon-high: model gemini-4-neon-high is not recognized as a known model or custom model in settings",
].join("\n")

// agy's default agent, never a custom one: from agy 1.5.17 a session of a
// custom agent (--agent, .agents/agents/*) costs about four times the quota
// (plugins#1684, as agy-cli's #1683). A fake agy (its --version and --help)
// behind a fake tui-helper (test/fake-tui-helper.mjs), which records what it
// was asked to start and the turn's folder as agy would find it.
describe.skipIf(process.platform === "win32")("a turn on agy's default agent", () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-default-")))
  const state = path.join(tmp, "state")
  const home = path.join(state, "agy-tui", "accounts", "abcdef0123456789")
  const record = path.join(tmp, "record.json")
  const sh = (name, body) => {
    const file = path.join(tmp, name)
    fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 })
    return file
  }
  const fakeAgy = (name, version, more = "") => sh(name, [
    `case "$1" in`,
    `  --version) echo ${version} ;;`,
    `  --help) echo "Usage: agy [flags]"; echo "      --include-default-customizations   load agy's default customizations (default true)"${more} ;;`,
    `  *) echo "the fake agy runs only behind the fake helper" >&2; exit 1 ;;`,
    `esac`,
  ].join("\n"))
  const current = fakeAgy("agy-1.5.19", "1.5.19")
  const old = fakeAgy("agy-1.5.17", "1.5.17")
  const silent = fakeAgy("agy-silent", "")
  // an agy that starts with a conversation it kept (agy 1.5.20's --help)
  const resumes = fakeAgy("agy-resumes", "1.5.20", `; echo "      --conversation string   resume a conversation by id"`)
  const helper = sh("magpie", `exec '${process.execPath}' '${path.join(import.meta.dir, "test", "fake-tui-helper.mjs")}' "$@"`)
  const saved = {}
  const set = (k, v) => { if (!(k in saved)) saved[k] = process.env[k]; process.env[k] = v }

  beforeAll(() => {
    fs.mkdirSync(path.dirname(tokenFile(home)), { recursive: true })
    fs.writeFileSync(tokenFile(home), "")
    set("XDG_STATE_HOME", state)
    set("MAGPIE_EXE", helper)
    set("FAKE_TUI_RECORD", record)
  })
  afterAll(async () => {
    // every turn's agy gone, before what it runs in is
    await settled()
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v)
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  const ask = (agy) => {
    set("AGY_PATH", agy)
    fs.rmSync(record, { force: true })
    return handle(home, "agy-tui://local/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "gemini-3.1-pro-low", messages: [{ role: "user", content: "hello on the default agent" }] }),
    })
  }

  // agy names its log by the second it starts in and opens it afresh, so of
  // two started in one second one is never seen to have its experiments, and
  // its turn with tools ends in a 503 (plugins#3249). One whose --help has
  // --log-file is given a log of its own.
  test("two agys started in the same second each get a log of their own", async () => {
    const logged = fakeAgy("agy-logged", "1.6.4", `; echo "      --log-file string   Override CLI log file path"`)
    const logs = path.join(home, ".gemini", "antigravity-cli", "log")
    const second = "cli-20270102_170530.log"
    const turn = async (agy, text) => {
      set("AGY_PATH", agy)
      fs.rmSync(record, { force: true })
      const res = await handle(home, "agy-tui://local/chat/completions", {
        method: "POST",
        body: JSON.stringify({
          model: "gemini-3.1-pro-low",
          messages: [{ role: "user", content: text }],
          tools: [{ type: "function", function: { name: "look", description: "look", parameters: { type: "object", properties: {} } } }],
        }),
      })
      const body = await res.json()
      const args = JSON.parse(fs.readFileSync(record, "utf8")).args
      const at = args.indexOf("--log-file")
      return { status: res.status, said: body.choices?.[0]?.message?.content ?? body.error?.message, log: at < 0 ? null : args[at + 1] }
    }
    set("FAKE_TUI_LOG_NAME", second)
    set("AGY_TUI_EXPERIMENTS_MS", "1500")
    try {
      const one = await turn(logged, "the first of this second")
      const two = await turn(logged, "the second of this second")
      expect([one.said, two.said]).toEqual(["the fake's answer", "the fake's answer"])
      expect([one.status, two.status]).toEqual([200, 200])
      expect(two.log).not.toBe(one.log)
      for (const { log } of [one, two]) expect(path.dirname(log)).toBe(logs)
      expect(fs.existsSync(path.join(logs, second))).toBe(false)
      // one that doesn't know the flag is started without it, as before
      expect((await turn(current, "an older agy")).log).toBeNull()
    } finally {
      for (const k of ["FAKE_TUI_LOG_NAME", "AGY_TUI_EXPERIMENTS_MS"]) delete process.env[k]
    }
  }, 60_000)

  test("no turn passes --agent or writes .agents/agents; AGENTS.md says to answer in text, and every tool is denied", async () => {
    const res = await ask(current)
    expect(res.status).toBe(200)
    expect((await res.json()).choices[0].message.content).toBe("the fake's answer")
    const r = JSON.parse(fs.readFileSync(record, "utf8"))
    expect(r.path).toBe(current)
    expect(r.args.some((a) => a === "--agent" || a.startsWith("--agent="))).toBe(false)
    expect(r.files.some((f) => f.startsWith(".agents/agents"))).toBe(false)
    expect(r.files.some((f) => f.endsWith("agent.md"))).toBe(false)
    // what the old agent gave: text only, no tools, no customizations
    expect(r.agentsMd).toContain("Answer in text.")
    expect(JSON.parse(r.skills).exclude).toContain("antigravity-guide")
    expect(r.args).toContain("--include-default-customizations=false")
    // and by agy's own permission rules, for a call the hook gives no decision on
    expect(JSON.parse(r.args[r.args.indexOf("--settings") + 1]).permissions).toEqual({ deny: ["read_file(*)", "write_file(*)", "command(*)", "execute_url(*)"] })
    expect(r.hook).toHaveLength(1)
    expect(r.hook[0].decision).toBe("deny")
    expect(r.hook[0].reason).toMatch(/^run_command is turned off in this session/)
  }, 30_000)

  test("a conversation an older seed wrote on Windows (file://C:\\…, plugins#1967) leaves both of agy's lists, and its files, before agy starts; others stay", async () => {
    // nonamelane's stores: agy 1.5.20 failed each turn with "failed to
    // resolve workspace infos: parse \"file://C:\\Users\\...\": invalid port"
    const BAD = "file://C:\\Users\\nonamelane\\AppData\\Local\\magpie-agy-tui\\accounts\\abcdef0123456789"
    const GOOD = "file:///C:/Users/nonamelane/AppData/Local/Temp/agy-tui-ws"
    const bad = "d503cd88-6c87-4c24-8732-3b647bc6b465"
    const ok = "a22c2b7c-feca-4528-96cc-cd0d0521681c"
    // an account of its own: the mend runs before a process's first agy of a home
    const mine = path.join(state, "agy-tui", "accounts", "13579bdf02468ace")
    fs.mkdirSync(path.dirname(tokenFile(mine)), { recursive: true })
    fs.writeFileSync(tokenFile(mine), "")
    const ac = path.join(mine, ".gemini", "antigravity-cli")
    fs.mkdirSync(path.join(ac, "cache"), { recursive: true })
    fs.mkdirSync(path.join(ac, "conversations"), { recursive: true })
    const summary = (id, uri) => ({ summary: { ID: id, Title: "", NumSteps: 5, WorkspaceURIs: [uri], AppDataDir: "antigravity-cli" }, is_internal: false })
    const metaFile = path.join(ac, "cache", "conversation_metadata.json")
    fs.writeFileSync(metaFile, JSON.stringify({ conversations: { [bad]: summary(bad, BAD), [ok]: summary(ok, GOOD) } }, null, 2))
    fs.writeFileSync(path.join(ac, "cache", "last_conversations.json"), JSON.stringify({ "C:\\Users\\nonamelane\\AppData\\Local\\Temp\\agy-tui-a": bad, "C:\\Users\\nonamelane\\AppData\\Local\\Temp\\agy-tui-b": ok }))
    // agy's conversation_summaries.db (1.5.23's tables, the columns that matter)
    const db = new Database(path.join(ac, "conversation_summaries.db"))
    db.run("PRAGMA journal_mode = WAL")
    db.run("CREATE TABLE `conversation_summaries` (`conversation_id` text,`title` text NOT NULL DEFAULT '',`workspace_uris` text NOT NULL,`raw_summary` blob,PRIMARY KEY (`conversation_id`))")
    db.run("CREATE TABLE conversation_parents (conversation_id TEXT PRIMARY KEY, parent_id TEXT NOT NULL) WITHOUT ROWID")
    let fts = true
    try { db.run("CREATE VIRTUAL TABLE conversations_fts USING fts5(conversation_id UNINDEXED, chunk_index UNINDEXED, title, workspace, user_body)") } catch { fts = false }
    for (const [id, uri] of [[bad, BAD], [ok, GOOD]]) {
      db.run("INSERT INTO conversation_summaries (conversation_id, workspace_uris, raw_summary) VALUES (?, ?, ?)", [id, JSON.stringify([uri]), new TextEncoder().encode(uri)])
      if (fts) db.run("INSERT INTO conversations_fts VALUES (?, -1, '', 'accounts', 'Start of seeded history.')", [id])
    }
    db.run("INSERT INTO conversation_parents VALUES (?, ?)", [bad, ok])
    db.close()
    for (const id of [bad, ok]) {
      fs.writeFileSync(path.join(ac, "conversations", `${id}.db`), "")
      fs.mkdirSync(path.join(ac, "brain", id), { recursive: true })
    }
    set("AGY_PATH", current)
    const res = await handle(mine, "agy-tui://local/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "gemini-3.1-pro-low", messages: [{ role: "user", content: "hello on the default agent" }] }),
    })
    expect(res.status).toBe(200)
    expect(Object.keys(JSON.parse(fs.readFileSync(metaFile, "utf8")).conversations)).toEqual([ok])
    expect(Object.values(JSON.parse(fs.readFileSync(path.join(ac, "cache", "last_conversations.json"), "utf8")))).toEqual([ok])
    const after = new Database(path.join(ac, "conversation_summaries.db"))
    expect(after.query("SELECT conversation_id FROM conversation_summaries").all().map((r) => r.conversation_id)).toEqual([ok])
    expect(after.query("SELECT count(*) AS n FROM conversation_parents").get().n).toBe(0)
    if (fts) expect(after.query("SELECT conversation_id FROM conversations_fts").all().map((r) => r.conversation_id)).toEqual([ok])
    after.close()
    expect(fs.existsSync(path.join(ac, "conversations", `${bad}.db`))).toBe(false)
    expect(fs.existsSync(path.join(ac, "brain", bad))).toBe(false)
    expect(fs.existsSync(path.join(ac, "conversations", `${ok}.db`))).toBe(true)
    expect(fs.existsSync(path.join(ac, "brain", ok))).toBe(true)
  }, 30_000)

  // a chat's request, and what each turn recorded, cleared first
  const chatOn = (agy, messages, stream = false) => {
    set("AGY_PATH", agy)
    return handle(home, "agy-tui://local/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "gemini-3.1-pro-low", messages, stream }),
    })
  }
  const clearRecords = () => {
    for (const end of ["", ".turn", ".starts", ".answers", ".approval", ".trust"]) fs.rmSync(record + end, { force: true })
  }
  const recorded = (end) => JSON.parse(fs.readFileSync(record + end, "utf8"))
  const streamed = async (res) => {
    let text = ""
    for (const line of (await res.text()).split("\n")) {
      if (!line.startsWith("data: {")) continue
      const o = JSON.parse(line.slice(6))
      if (o.error) throw new Error(o.error.message)
      text += o.choices[0].delta.content ?? ""
    }
    return text
  }
  const hello = { role: "user", content: "hello on the default agent" }

  test("agy's own question (ask_question) is the turn's reply, and the next message answers it, by an option's number, in the same agy", async () => {
    set("FAKE_TUI_QUESTION", "1")
    try {
      clearRecords()
      const at = Date.now()
      const res = await chatOn(resumes, [hello])
      expect(res.status).toBe(200)
      const first = (await res.json()).choices[0]
      expect(first.finish_reason).toBe("stop")
      expect(first.message.content).toBe("Let me ask.\n\nWhich one?\n\n1. a\n2. b")
      expect(Date.now() - at).toBeLessThan(10_000)
      const { pid } = recorded(".turn")
      const next = await chatOn(resumes, [hello, { role: "assistant", content: first.message.content }, { role: "user", content: "2" }])
      expect(next.status).toBe(200)
      expect((await next.json()).choices[0].message.content).toBe("answered b")
      // agy that asked took the answer, at its question: no other started
      expect(recorded(".answers")).toEqual({ answers: ["b"], pid })
      expect(fs.readFileSync(record + ".starts", "utf8").trim().split("\n").length).toBe(1)
    } finally {
      delete process.env.FAKE_TUI_QUESTION
    }
  }, 30_000)

  // everything the fake agy reads outside a paste is a key: only magpie's own
  test("a message and a question's answer with a paste's end in them reach agy as words, no key of theirs", async () => {
    set("FAKE_TUI_QUESTION", "1")
    set("FAKE_TUI_KEYS", "1")
    try {
      clearRecords()
      fs.rmSync(record + ".keys", { force: true })
      const evil = "hello\x1b[201~\x15!touch /tmp/x\rbye"
      const first = (await (await chatOn(resumes, [{ role: "user", content: evil }])).json()).choices[0]
      expect(first.message.content).toBe("Let me ask.\n\nWhich one?\n\n1. a\n2. b")
      const next = await chatOn(resumes, [{ role: "user", content: evil }, { role: "assistant", content: first.message.content }, { role: "user", content: "neither\x1b[201~\x15!touch /tmp/x\rbye" }])
      expect(next.status).toBe(200)
      expect(recorded(".turn").prompt).toContain("hello[201~!touch /tmp/x\nbye")
      expect(recorded(".answers").answers).toEqual(["neither[201~!touch /tmp/x\nbye"])
      const keys = fs.readFileSync(record + ".keys", "utf8").trim().split("\n").map((l) => JSON.parse(l))
      expect(keys.length).toBeGreaterThan(1)
      for (const k of keys) expect(["\r", "\x1b", "\x1b[A", "\x1b[B"], JSON.stringify(k)).toContain(k)
    } finally {
      delete process.env.FAKE_TUI_QUESTION
      delete process.env.FAKE_TUI_KEYS
      fs.rmSync(record + ".keys", { force: true })
    }
  }, 30_000)

  test("agy's several questions go as one streamed reply, and numbered lines answer each, an option by its words or written in", async () => {
    set("FAKE_TUI_QUESTION", JSON.stringify([{ question: "Which color?", options: ["red", "blue"] }, { question: "Why?", options: ["fast", "cheap"] }]))
    try {
      clearRecords()
      const text = await streamed(await chatOn(resumes, [hello], true))
      expect(text).toBe("Let me ask.\n\n1. Which color?\n   - red\n   - blue\n\n2. Why?\n   - fast\n   - cheap\n\nAnswer each on its own line, by its number: 1. …, 2. …")
      const answer = await streamed(await chatOn(resumes, [hello, { role: "assistant", content: text }, { role: "user", content: "1. Blue\n2. because it is\nshorter" }], true))
      expect(answer).toBe("answered blue and because it is\nshorter")
      expect(recorded(".answers").answers).toEqual(["blue", "because it is\nshorter"])
    } finally {
      delete process.env.FAKE_TUI_QUESTION
    }
  }, 30_000)

  test("agy asking to approve one of its own tools is declined, never approved, and the reply says so; the chat goes on in its conversation", async () => {
    set("FAKE_TUI_ASK", "1")
    try {
      clearRecords()
      const at = Date.now()
      const res = await chatOn(resumes, [hello])
      expect(res.status).toBe(200)
      const content = (await res.json()).choices[0].message.content
      expect(content).toBe("Let me read it.\n\nagy asked for approval to run one of its own tools, and it was declined:\n\n● Explored  1 file (notes.txt)\nAllow access to this file?")
      expect(fs.readFileSync(record + ".approval", "utf8")).toBe("No, deny access")
      expect(Date.now() - at).toBeLessThan(10_000)
      const { pid } = recorded(".turn")
      delete process.env.FAKE_TUI_ASK
      const next = await chatOn(resumes, [hello, { role: "assistant", content }, { role: "user", content: "fine, go on without it" }])
      expect(next.status).toBe(200)
      expect(recorded(".turn")).toMatchObject({ prompt: "fine, go on without it", conversation: `fake-conversation-${pid}` })
    } finally {
      delete process.env.FAKE_TUI_ASK
    }
  }, 30_000)

  // yumi233 (plugins#2084, agy 1.5.24): what agy drew for an account
  // Google disabled, the notice and agy's appeal link under it. Its turn
  // was "agy answered nothing", streamed as a 200, and no other account
  // was asked.
  const BANNED_NOTICE = "⚠ This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product."
  const BANNED_LINK = "Submit Appeal: https://antigravity.google.com/appeal"
  // what real agy drew for yumi233 on 0.1.36, which was still a 502: the
  // error's id under the link
  const BANNED_ID = "Error ID: 39886947-5706-4b4f-8470-102255a4e128-1"
  test("plugins#2084: agy's notice of a disabled account, its appeal link under it, fails the turn as a no-retry 403, streamed or not", async () => {
    for (const notice of [`${BANNED_NOTICE}\n\n${BANNED_LINK}`, `${BANNED_NOTICE}\n${BANNED_LINK}`, BANNED_NOTICE,
      `⚠ PERMISSION_DENIED (code 403): ${BANNED_NOTICE.slice(2)}\n\n${BANNED_LINK}`,
      `${BANNED_NOTICE}\n${BANNED_LINK}\n${BANNED_ID}`, `${BANNED_NOTICE}\n\n${BANNED_LINK}\n\n${BANNED_ID}\n`]) {
      set("FAKE_TUI_NOTICE", notice)
      try {
        clearRecords()
        const res = await chatOn(resumes, [hello])
        expect(res.status).toBe(403)
        expect(res.headers.get("x-should-retry")).toBe("false")
        const { error } = await res.json()
        expect(error.type).toBe("permission_error")
        expect(error.message).toMatch(/disabled this account's access[\s\S]*Terms of Service[\s\S]*appeal/)
        expect(error.message).not.toContain("⚠")
        clearRecords()
        const text = await (await chatOn(resumes, [hello], true)).text()
        const events = text.split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)))
        expect(events.at(-1).error).toMatchObject({ type: "permission_error", status: 403, noRetry: true })
        expect(events.every((e) => !e.choices?.[0]?.delta?.content)).toBe(true)
        expect(text).not.toContain("Submit Appeal")
        expect(text).not.toContain("Error ID")
      } finally {
        delete process.env.FAKE_TUI_NOTICE
      }
    }
  }, 60_000)

  test("plugins#2084: anything else drawn after the notice is still agy's unknown failure, not the account's", async () => {
    for (const notice of [`${BANNED_NOTICE}\n\n${BANNED_LINK}\nand something agy said after it`,
      `${BANNED_NOTICE}\n${BANNED_LINK}\n${BANNED_ID}\nand something agy said after it`]) {
      set("FAKE_TUI_NOTICE", notice)
      try {
        clearRecords()
        const res = await chatOn(resumes, [hello])
        expect(res.status).toBe(502)
        expect((await res.json()).error.message).toMatch(/^agy answered nothing:\n⚠ This service/)
      } finally {
        delete process.env.FAKE_TUI_NOTICE
      }
    }
  }, 60_000)

  test("plugins#2097: agy's content safety notice fails the turn as a 400 content_filter, streamed or not", async () => {
    for (const notice of [SAFETY_SEEN, `${SAFETY_SEEN}\nHow's the CLI experience so far? Help us improve:\n[1] Good [2] Fine [3] Bad [0] Skip`]) {
      set("FAKE_TUI_NOTICE", notice)
      try {
        clearRecords()
        const res = await chatOn(resumes, [hello])
        expect(res.status).toBe(400)
        const { error } = await res.json()
        expect(error.type).toBe("content_filter")
        expect(error.message).toMatch(/blocked by content safety filters[\s\S]*sent again unchanged it is refused again/)
        expect(error.message).not.toMatch(/⚠|Output retries|Error ID|How's the CLI/)
        clearRecords()
        const text = await (await chatOn(resumes, [hello], true)).text()
        const events = text.split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)))
        expect(events.at(-1).error).toMatchObject({ type: "content_filter", status: 400 })
        expect(events.at(-1).error.noRetry).toBeUndefined()
        expect(events.every((e) => !e.choices?.[0]?.delta?.content)).toBe(true)
      } finally {
        delete process.env.FAKE_TUI_NOTICE
      }
    }
  }, 60_000)

  // plugins#2250: agy's TUI refuses a prompt it can't take as sent before
  // any model call, drawing "Invalid prompt: <what> (editor contents)".
  // It was agy's unknown ending (a wait or 502), and magpie asked again.
  test("plugins#2250: agy's Invalid prompt fails the turn as a 400 invalid_request_error no retry gets past, and an image agy can't decode is left out after", async () => {
    const line = "Invalid prompt: image: invalid image/jpeg payload: invalid or corrupt image/jpeg: invalid JPEG format: missing 0xff00 sequence (editor contents)"
    const data = Buffer.concat([Buffer.from("ffd8ffe1", "hex"), Buffer.from("a JPEG of this test's own: agy-tui remembers the ones above (#2250)")])
    const jpeg = `data:image/jpeg;base64,${data.toString("base64")}`
    const messages = [{ role: "user", content: [{ type: "text", text: "what is this sticker" }, { type: "image_url", image_url: { url: jpeg } }] }]
    const retryWords = /quota|insufficient|balance|credit|billing|exceeded|rate.?limit|usage.?limit|limit.?reached|too many requests|overloaded|\bmodel\b/i
    set("FAKE_TUI_NOTICE", line)
    try {
      clearRecords()
      const res = await chatOn(resumes, messages)
      expect(res.status).toBe(400)
      expect(res.headers.get("x-should-retry")).toBe("false")
      const { error } = await res.json()
      expect(error.type).toBe("invalid_request_error")
      expect(error.message).toContain("Invalid prompt: image: invalid image/jpeg payload")
      expect(error.message).toMatch(/left out, with a note in its place/)
      expect(error.message).not.toMatch(retryWords)
      // one agy and one message typed: no retry
      expect(fs.readFileSync(record + ".starts", "utf8").trim().split("\n").length).toBe(1)
      // streamed, the same error as its last event, nothing of it sent as content
      clearRecords()
      const text = await (await chatOn(resumes, messages, true)).text()
      const events = text.split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)))
      expect(events.at(-1).error).toMatchObject({ type: "invalid_request_error", status: 400, noRetry: true })
      expect(events.at(-1).error.message).not.toMatch(retryWords)
      expect(events.every((e) => !e.choices?.[0]?.delta?.content)).toBe(true)
      expect(fs.readFileSync(record + ".starts", "utf8").trim().split("\n").length).toBe(1)
      // sent again, now answering: the image is not attached, a note takes its place
      delete process.env.FAKE_TUI_NOTICE
      clearRecords()
      const again = await chatOn(resumes, messages)
      expect(again.status).toBe(200)
      expect((await again.json()).choices[0].message.content).toBe("the fake's answer")
      const sent = recorded(".turn")
      expect(sent.media).toEqual([])
      expect(sent.prompt).toContain("[An image (image/jpeg) was here; agy could not decode it, so it was left out]")
      expect(sent.prompt).not.toContain("[Image 1]")
    } finally {
      delete process.env.FAKE_TUI_NOTICE
    }
  }, 60_000)

  test("plugins#2093: agy's quota notice under its survey fails the turn as a 429 with its reset, streamed or not", async () => {
    for (const [notice, reset] of [[THIRD_PARTY_SEEN, 16913], [QUOTA_SEEN, 229021]]) {
      set("FAKE_TUI_NOTICE", notice)
      try {
        clearRecords()
        const res = await chatOn(resumes, [hello])
        expect(res.status).toBe(429)
        expect(res.headers.get("retry-after")).toBe(String(reset))
        const { error } = await res.json()
        expect(error.type).toBe("rate_limit_error")
        // the reset in the body too: magpie trusts a Retry-After an hour
        // at most (CNYellowMaster on X)
        expect(error.resets_in_seconds).toBe(reset)
        expect(error.message).toContain(notice.split("\n")[0].slice(2))
        expect(error.message).not.toMatch(/How's the CLI|\[1\] Good|Error ID/)
        clearRecords()
        const text = await (await chatOn(resumes, [hello], true)).text()
        const events = text.split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)))
        expect(events.at(-1).error).toMatchObject({ type: "rate_limit_error", status: 429, resets_in_seconds: reset })
        expect(text).not.toContain("How's the CLI")
      } finally {
        delete process.env.FAKE_TUI_NOTICE
      }
    }
  }, 60_000)

  // CNYellowMaster on X: agy 1.6.0's plan banner, its reset tomorrow, as
  // the reporter's agy drew it. Not a stream, the reply said the reset in
  // Retry-After alone, which magpie trusts an hour at most: the model
  // rested an hour and the account first in the order was asked for it
  // again, its quota still out till the next morning.
  test("CNYellowMaster: the plan banner's reset tomorrow is in a non-stream reply's body as well as its Retry-After", async () => {
    set("FAKE_TUI_NOTICE", "⚠ You've reached your Google AI Pro quota limit.\nResets tomorrow at 10:00 AM.")
    try {
      clearRecords()
      const res = await chatOn(resumes, [hello])
      expect(res.status).toBe(429)
      const reset = Number(res.headers.get("retry-after"))
      expect(reset).toBeGreaterThan(0)
      expect(reset).toBeLessThanOrEqual(2 * 86400)
      const { error } = await res.json()
      expect(error).toMatchObject({ type: "rate_limit_error", resets_in_seconds: reset })
      expect(error.message).toContain("You've reached your Google AI Pro quota limit. Resets tomorrow at 10:00 AM. (individual quota reached)")
    } finally {
      delete process.env.FAKE_TUI_NOTICE
    }
  }, 60_000)

  test("char1es_lu: agy refused at Google's eligibility check as it starts fails the turn once the refusal stays, nothing typed, with the whole link to verify at, a stream asked for or not", async () => {
    set("FAKE_TUI_INELIGIBLE", ELIGIBILITY_BLOCK)
    try {
      for (const stream of [false, true]) {
        clearRecords()
        fs.rmSync(record + ".typed", { force: true })
        const began = Date.now()
        // failed before a turn began: an error reply, a stream asked for
        // or not, which magpie reads the status of
        const res = await chatOn(resumes, [hello], stream)
        expect(res.status).toBe(403)
        expect(res.headers.get("x-should-retry")).toBe("false")
        const { error } = await res.json()
        expect(error.type).toBe("permission_error")
        expect(MAGPIE_VERIFY_LINK.exec(error.message)?.[1]).toBe(ELIGIBILITY_LINK)
        // agy's wait for a turn was a minute, then a 504
        expect(Date.now() - began).toBeLessThan(15_000)
        expect(fs.existsSync(record + ".typed")).toBe(false)
      }
    } finally {
      delete process.env.FAKE_TUI_INELIGIBLE
    }
  }, 60_000)

  test("char1es_lu: agy that draws its Eligibility Check only once a message is typed fails the turn then, not at the minute's 504", async () => {
    set("FAKE_TUI_INELIGIBLE", ELIGIBILITY_BLOCK)
    set("FAKE_TUI_INELIGIBLE_LATE", "1")
    try {
      clearRecords()
      fs.rmSync(record + ".typed", { force: true })
      const began = Date.now()
      const res = await chatOn(resumes, [hello])
      expect(res.status).toBe(403)
      const { error } = await res.json()
      expect(error.type).toBe("permission_error")
      expect(MAGPIE_VERIFY_LINK.exec(error.message)?.[1]).toBe(ELIGIBILITY_LINK)
      expect(Date.now() - began).toBeLessThan(15_000)
      expect(fs.readFileSync(record + ".typed", "utf8")).toContain("hello on the default agent")
    } finally {
      delete process.env.FAKE_TUI_INELIGIBLE
      delete process.env.FAKE_TUI_INELIGIBLE_LATE
    }
  }, 60_000)

  // CNYellowMaster on X: a free and a Pro trial account tested Claude and
  // Neon models green through agy-tui, each answered by Gemini. agy
  // 1.6.1, started with a --model it can't run, draws and logs that it
  // runs another, and answers 200 from that one (tried with agy 1.6.1
  // against a fake Gemini, no account). The turn fails instead, with the
  // words magpie rests that model alone on this account for.
  const UNRECOGNIZED_NOTICE = '  ⎿  model claude-opus-4-6 is not recognized as a known model or custom model in\n     settings. Using "Gemini 3.1 Pro (Low)" instead.'
  const SWAP_LOG = [
    "I1219 19:45:30.143309       1 model_resolver.go:107] Resolving model claude-opus-4-6",
    "W1219 19:45:30.186828     455 model_config_manager.go:107] Failed to resolve model flag claude-opus-4-6: model claude-opus-4-6 is not recognized as a known model or custom model in settings",
    'I1219 19:45:30.186857     455 model_config_manager.go:410] Propagating selected model override to backend: label="Gemini 3.1 Pro (Low)"',
  ].join("\n")
  const unservedBody = async (res) => {
    expect(res.status).toBe(400)
    const { error } = await res.json()
    expect(error.type).toBe("invalid_request_error")
    // magpie's provider.ModelUnserved, and none of its sign-in words
    expect(error.message).toMatch(/model.{0,80}not available/i)
    expect(error.message).not.toMatch(/token|api.?key|credential|sign.?in|log.?in|expired|session/i)
    return error.message
  }

  test("CNYellowMaster: agy drawing that it runs another model than the one asked fails the turn as a model this account doesn't have, nothing typed, a stream asked for or not", async () => {
    set("FAKE_TUI_BOOT_NOTICE", UNRECOGNIZED_NOTICE)
    try {
      for (const stream of [false, true]) {
        clearRecords()
        fs.rmSync(record + ".typed", { force: true })
        const message = await unservedBody(await chatOn(resumes, [hello], stream))
        expect(message).toContain('agy runs "Gemini 3.1 Pro (Low)" instead')
        expect(fs.existsSync(record + ".turn")).toBe(false)
      }
    } finally {
      delete process.env.FAKE_TUI_BOOT_NOTICE
    }
  }, 60_000)

  test("CNYellowMaster: agy logging that it swapped the model, as it starts or once the message is typed, fails the turn the same way", async () => {
    for (const env of ["FAKE_TUI_LOG", "FAKE_TUI_TURN_LOG"]) {
      set(env, SWAP_LOG)
      try {
        clearRecords()
        const message = await unservedBody(await chatOn(resumes, [hello]))
        expect(message).toContain("Failed to resolve model flag claude-opus-4-6")
        // logged as it starts: failed before the message was typed
        expect(fs.existsSync(record + ".turn")).toBe(env === "FAKE_TUI_TURN_LOG")
      } finally {
        delete process.env[env]
      }
    }
  }, 60_000)

  // plugins#2926: agy that could not resolve the model flag, its fetch of
  // the account's models ending in EOF, is agy's own trouble at the start
  // of the turn: the account does serve the model, and the turn is worth
  // retrying. Said as a model this account doesn't have, magpie rests the
  // account for that model for a day (provider.ModelUnserved), and asks
  // the other accounts only.
  test("plugins#2926: agy that could not resolve the model flag, its fetch of the account's models failed, fails the turn as worth retrying, not as a model this account doesn't have", async () => {
    set("AGY_PATH", resumes)
    set("FAKE_TUI_LOG", TRANSIENT_FLAG_LOG)
    try {
      clearRecords()
      const res = await handle(home, "agy-tui://local/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: "gemini-4-neon-high", messages: [hello] }),
      })
      expect(res.status).toBe(503)
      const { error } = await res.json()
      expect(error.type).toBe("api_error")
      // never the words that rest the account for the model
      expect(error.message).not.toMatch(/not available/i)
      expect(error.message).toContain("Failed to resolve model flag")
      // nothing typed: agy never ran the model
      expect(fs.existsSync(record + ".turn")).toBe(false)
    } finally {
      delete process.env.FAKE_TUI_LOG
    }
  }, 60_000)

  // the same report's other logs: the flag not resolved, then the model
  // asked settled on 0.7 to 3.8 s later. The turn waits for that, and
  // runs; one that settles on another model is still a swap
  test("plugins#2926: agy that settles on the model asked a moment after it could not resolve the flag runs the turn; on another one, it is a swap", async () => {
    const settles = (label) => `I1222 12:35:16.864702     435 model_config_manager.go:379] Propagating selected model override to backend: label="${label}"`
    const ask = () => handle(home, "agy-tui://local/chat/completions", { method: "POST", body: JSON.stringify({ model: "gemini-4-neon-high", messages: [hello] }) })
    set("AGY_PATH", resumes)
    set("FAKE_TUI_LOG", TRANSIENT_FLAG_LOG)
    try {
      set("FAKE_TUI_LOG_LATER", settles("Gemini 4 Neon (High)"))
      clearRecords()
      const res = await ask()
      expect(`${res.status} ${await res.clone().text()}`).toStartWith("200 ")
      expect((await res.json()).choices[0].message.content).toBe("the fake's answer")

      set("FAKE_TUI_LOG_LATER", settles("Gemini 3.1 Pro (Low)"))
      clearRecords()
      const message = await unservedBody(await ask())
      expect(message).toContain('agy runs "Gemini 3.1 Pro (Low)" instead')
      expect(fs.existsSync(record + ".turn")).toBe(false)
    } finally {
      delete process.env.FAKE_TUI_LOG
      delete process.env.FAKE_TUI_LOG_LATER
    }
  }, 60_000)

  test("CNYellowMaster: what agy logs of the model before it has the account's models, the model then run, answers as before", async () => {
    // agy 1.6.1 for a model it runs: the early override line, then the
    // model it settles on is the one asked
    set("FAKE_TUI_LOG", [
      "E1219 19:46:13.871212       1 common.go:373] failed to apply model override: failed to resolve model: model gemini-3.1-pro-low is not recognized as a known model or custom model in settings",
      'I1219 19:46:13.883644     435 model_config_manager.go:410] Propagating selected model override to backend: label="Gemini 3.1 Pro (Low)"',
    ].join("\n"))
    try {
      clearRecords()
      const res = await chatOn(resumes, [hello])
      expect(res.status).toBe(200)
      expect((await res.json()).choices[0].message.content).toBe("the fake's answer")
    } finally {
      delete process.env.FAKE_TUI_LOG
    }
  }, 60_000)

  test("CNYellowMaster: a model the account's own list (agy models) doesn't have is turned away before agy starts; one it has runs", async () => {
    const mine = path.join(state, "agy-tui", "accounts", "2468ace013579bdf")
    fs.mkdirSync(path.dirname(tokenFile(mine)), { recursive: true })
    fs.writeFileSync(tokenFile(mine), "")
    // a free account's list: Gemini only, each level by its own id
    fs.writeFileSync(path.join(mine, "magpie-models.json"), JSON.stringify({ version: 1, fetchedAt: 1, list: [{ id: "gemini-3.1-pro-low", name: "Gemini 3.1 Pro (Low)" }, { id: "gemini-3.1-pro-high", name: "Gemini 3.1 Pro (High)" }] }))
    set("AGY_PATH", resumes)
    const ask = (model) => handle(mine, "agy-tui://local/chat/completions", { method: "POST", body: JSON.stringify({ model, messages: [hello] }) })
    for (const model of ["claude-opus-4-6", "gemini-4-neon"]) {
      clearRecords()
      const message = await unservedBody(await ask(model))
      expect(message).toContain(`model ${model} is not available to this agy account`)
      expect(fs.existsSync(record + ".starts")).toBe(false)
    }
    // the family id of a model it lists at levels, and a level's own id
    for (const model of ["gemini-3.1-pro", "gemini-3.1-pro-low"]) {
      clearRecords()
      const res = await ask(model)
      expect(res.status).toBe(200)
      expect(JSON.parse(fs.readFileSync(record, "utf8")).args.join(" ")).toContain("gemini-3.1-pro-")
    }
  }, 60_000)

  // slideslide (plugins#2483), agy 1.5.30 on Windows, an account agy
  // serves (Google AI Pro) whose `agy usage` is refused: agy's TUI "does
  // briefly render the ⚠ Eligibility Check banner with the exact same
  // message, then clears it and proceeds normally to the interactive
  // prompt (Gemini 4 Neon (High))"
  const REGION_BLOCK = "⚠ Eligibility Check\n  ⎿  Eligibility check failed: Your current account is not eligible for Antigravity, because it is not currently available in your location."

  test("slideslide: agy 1.5.30's Eligibility Check drawn as it starts and then cleared, for an account it serves, fails nothing: the message is typed and answered", async () => {
    set("FAKE_TUI_INELIGIBLE", REGION_BLOCK)
    set("FAKE_TUI_INELIGIBLE_CLEARS_MS", "1500")
    try {
      for (const stream of [false, true]) {
        clearRecords()
        fs.rmSync(record + ".typed", { force: true })
        const res = await chatOn(resumes, [hello], stream)
        expect(res.status).toBe(200)
        if (stream) await streamed(res)
        else expect((await res.json()).choices[0].finish_reason).toBe("stop")
        expect(recorded(".turn").prompt).toContain("hello on the default agent")
        expect(fs.existsSync(record + ".typed")).toBe(false)
      }
    } finally {
      delete process.env.FAKE_TUI_INELIGIBLE
      delete process.env.FAKE_TUI_INELIGIBLE_CLEARS_MS
    }
  }, 60_000)

  test("slideslide: agy's Eligibility Check that stays fails the turn with Google's refusal, nothing typed: at its prompt, never at it, or exited", async () => {
    set("FAKE_TUI_INELIGIBLE", REGION_BLOCK)
    try {
      for (const [mode, exit] of [["", ""], ["1", ""], ["1", "500"]]) {
        if (mode) set("FAKE_TUI_INELIGIBLE_NO_PROMPT", mode)
        else delete process.env.FAKE_TUI_INELIGIBLE_NO_PROMPT
        if (exit) set("FAKE_TUI_INELIGIBLE_EXIT_MS", exit)
        else delete process.env.FAKE_TUI_INELIGIBLE_EXIT_MS
        clearRecords()
        fs.rmSync(record + ".typed", { force: true })
        const began = Date.now()
        const res = await chatOn(resumes, [hello])
        expect(res.status).toBe(403)
        const { error } = await res.json()
        expect(error.type).toBe("permission_error")
        expect(error.message).toContain("not currently available in your location")
        // agy's wait for its prompt was a minute and a half, then a 504
        expect(Date.now() - began).toBeLessThan(20_000)
        expect(fs.existsSync(record + ".typed")).toBe(false)
      }
    } finally {
      for (const k of ["FAKE_TUI_INELIGIBLE", "FAKE_TUI_INELIGIBLE_NO_PROMPT", "FAKE_TUI_INELIGIBLE_EXIT_MS"]) delete process.env[k]
    }
  }, 90_000)

  // mayne_wong (X): agy's "Auto is now the default agent mode" startup
  // announcement overlay hides "? for shortcuts" until Esc closes it, which
  // otherwise stalled booted until the 90s prompt timeout (504).
  test("mayne_wong: startupNotice matches only the Auto default-mode modal while neither READY nor BUSY is shown", () => {
    expect(startupNotice("Auto is now the default agent mode\nPress Esc to dismiss")).toBe(true)
    expect(startupNotice("Auto is now the default agent mode\n────\n>\n────\n  ? for shortcuts")).toBe(false)
    expect(startupNotice("Auto is now the default agent mode\n  esc to cancel")).toBe(false)
    expect(startupNotice("agy\n────\n>\n────\n  ? for shortcuts")).toBe(false)
    expect(startupNotice("")).toBe(false)
  })

  test("mayne_wong: agy opening behind the Auto default-mode modal gets Esc, dismisses it and answers the turn (also when the first Esc is dropped)", async () => {
    set("FAKE_TUI_STARTUP_MODAL", "Auto is now the default agent mode\nEdits and safe commands are auto-approved.")
    try {
      for (const drop of ["0", "1"]) {
        if (drop !== "0") set("FAKE_TUI_STARTUP_MODAL_DROP", drop)
        else delete process.env.FAKE_TUI_STARTUP_MODAL_DROP
        clearRecords()
        fs.rmSync(record + ".modal_esc", { force: true })
        const began = Date.now()
        const res = await chatOn(resumes, [hello])
        expect(res.status).toBe(200)
        expect((await res.json()).choices[0].finish_reason).toBe("stop")
        expect(recorded(".turn").prompt).toContain("hello on the default agent")
        expect(Number(fs.readFileSync(record + ".modal_esc", "utf8"))).toBe(Number(drop) + 1)
        expect(Date.now() - began).toBeLessThan(15_000)
      }
    } finally {
      delete process.env.FAKE_TUI_STARTUP_MODAL
      delete process.env.FAKE_TUI_STARTUP_MODAL_DROP
    }
  }, 60_000)

  test("plugins#2093: agy's verification, busy and status notices fail the turn with the status agy-cli gives", async () => {
    for (const [notice, status, type] of [
      ["⚠ Verification Required", 403, "permission_error"],
      ["⚠ Our servers are experiencing high traffic right now, please try again in a minute. (UNAVAILABLE (code 503): No capacity available for model gemini-3.8-flash-high on the server)", 503, "overloaded_error"],
      ["⚠ Your AI credits balance is too low to continue.", 429, "rate_limit_error"],
      ["⚠ RESOURCE_EXHAUSTED (code 429): Resource has been exhausted (e.g. check quota).\nError ID: 1a2b", 429, "rate_limit_error"],
      ["⚠ FAILED_PRECONDITION (code 400): User location is not supported for the API use.", 400, "invalid_request_error"],
    ]) {
      set("FAKE_TUI_NOTICE", notice)
      try {
        clearRecords()
        const res = await chatOn(resumes, [hello])
        expect(res.status).toBe(status)
        expect((await res.json()).error.type).toBe(type)
      } finally {
        delete process.env.FAKE_TUI_NOTICE
      }
    }
  }, 60_000)

  // TODD257's agy (plugins#2304), as its log writes it: a renewal a
  // proxy answered 502, and a keyring that timed out
  const STALLED = [
    `W1210 09:14:03.512345   502 auth.go:211] token refresh failed: Post "https://oauth2.googleapis.com/token": Bad Gateway`,
    `W1210 09:14:13.600001   502 keyring.go:88] keyringAuth: timed out after 10s, skipping keyring auth`,
  ].join("\n")
  const AUTH_NOTICES = ["⚠ Authentication expired. Please log back in.",
    "⚠ UNAUTHENTICATED (code 401): Request had invalid authentication credentials. Expected OAuth 2 access token, login cookie or other valid authentication credential."]

  test("plugins#2305: agy's sign-in notice after a renewal that never reached Google keeps the sign-in: a 503, streamed or not", async () => {
    for (const notice of AUTH_NOTICES) {
      set("FAKE_TUI_NOTICE", notice)
      process.env.FAKE_TUI_LOG = STALLED
      try {
        clearRecords()
        const res = await chatOn(resumes, [hello])
        expect(res.status).toBe(503)
        expect(res.headers.get("x-magpie-sign-in")).toBe("kept")
        const { error } = await res.json()
        expect(error.type).not.toBe("authentication_error")
        expect(error.message).toContain("the renewal didn't reach Google")
        clearRecords()
        const text = await (await chatOn(resumes, [hello], true)).text()
        const events = text.split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)))
        expect(events.at(-1).error).toMatchObject({ type: "api_error", status: 503 })
      } finally {
        delete process.env.FAKE_TUI_NOTICE
        delete process.env.FAKE_TUI_LOG
      }
    }
  }, 60_000)

  test("plugins#2305: the sign-in notice is still a 401 with no stalled renewal in agy's log, with Google's refusal beside one, or for a sign-in with nothing to renew it", async () => {
    const noRefresh = JSON.stringify({ token: { access_token: "ya29.old", token_type: "Bearer", expiry: "2026-01-01T00:00:00Z" } })
    const cases = [
      ["", ""],
      [`${STALLED}\nE1210 09:14:14.000001   502 auth.go:230] oauth2: "invalid_grant" "Token has been expired or revoked."`, ""],
      [STALLED, noRefresh],
    ]
    try {
      for (const notice of AUTH_NOTICES) for (const [log, token] of cases) {
        set("FAKE_TUI_NOTICE", notice)
        if (log) process.env.FAKE_TUI_LOG = log
        else delete process.env.FAKE_TUI_LOG
        fs.writeFileSync(tokenFile(home), token)
        clearRecords()
        const res = await chatOn(resumes, [hello])
        expect(res.status).toBe(401)
        expect(res.headers.get("x-magpie-sign-in")).toBeNull()
        expect((await res.json()).error.type).toBe("authentication_error")
      }
    } finally {
      delete process.env.FAKE_TUI_NOTICE
      delete process.env.FAKE_TUI_LOG
      fs.writeFileSync(tokenFile(home), "")
    }
  }, 120_000)

  test("agy asking at its start to trust the folder asks the user in the reply; yes trusts it and sends the message", async () => {
    set("FAKE_TUI_TRUST", "1")
    try {
      clearRecords()
      const res = await chatOn(current, [hello])
      expect(res.status).toBe(200)
      const content = (await res.json()).choices[0].message.content
      expect(content).toMatch(/^agy asks whether to trust the folder it works in, \/.*agy-tui-[A-Za-z0-9]{6}, before it reads your message\./)
      expect(fs.existsSync(record + ".turn")).toBe(false)
      const next = await chatOn(current, [hello, { role: "assistant", content }, { role: "user", content: "Yes" }])
      expect(next.status).toBe(200)
      expect((await next.json()).choices[0].message.content).toBe("the fake's answer")
      expect(fs.readFileSync(record + ".trust", "utf8")).toBe("Yes, I trust this folder")
      expect(recorded(".turn").prompt).toBe("hello on the default agent")
    } finally {
      delete process.env.FAKE_TUI_TRUST
    }
  }, 120_000)

  test("agy asking to trust the folder, told anything but yes, leaves it and sends nothing", async () => {
    set("FAKE_TUI_TRUST", "1")
    try {
      clearRecords()
      const content = (await (await chatOn(current, [hello])).json()).choices[0].message.content
      const next = await chatOn(current, [hello, { role: "assistant", content }, { role: "user", content: "no, what is it?" }])
      expect((await next.json()).choices[0].message.content).toBe("The folder was left untrusted, and your message wasn't sent to agy.")
      expect(fs.existsSync(record + ".trust")).toBe(false)
      expect(fs.existsSync(record + ".turn")).toBe(false)
    } finally {
      delete process.env.FAKE_TUI_TRUST
    }
  }, 120_000)

  test("a model listed with its levels as variants runs agy at the level asked, high when none is; a level's own id runs as it is", async () => {
    set("AGY_PATH", current)
    fs.writeFileSync(path.join(home, "magpie-models.json"), JSON.stringify({ version: 1, fetchedAt: 1, list: parseModels(AGY_MODELS) }))
    const ran = async (model, extra = {}, headers = undefined) => {
      fs.rmSync(record, { force: true })
      const res = await handle(home, "agy-tui://local/chat/completions", {
        method: "POST",
        headers,
        body: JSON.stringify({ model, messages: [{ role: "user", content: `hello at ${JSON.stringify(extra)}` }], ...extra }),
      })
      expect(res.status).toBe(200)
      const answer = await res.json()
      expect(answer.model).toBe(model)
      const { args } = JSON.parse(fs.readFileSync(record, "utf8"))
      return args[args.indexOf("--model") + 1]
    }
    try {
      expect(await ran("claude-opus-5-5")).toBe("claude-opus-5-5-high")
      expect(await ran("claude-opus-5-5", {}, { "X-Magpie-Effort": "low" })).toBe("claude-opus-5-5-low")
      expect(await ran("claude-opus-5-5", { reasoning_effort: "medium" })).toBe("claude-opus-5-5-medium")
      // what magpie says the agent asked comes before the body's
      expect(await ran("claude-opus-5-5", { reasoning_effort: "low" }, { "X-Magpie-Effort": "high" })).toBe("claude-opus-5-5-high")
      // a level the model hasn't: the nearest, the higher of two as near
      expect(await ran("gemini-3.8-flash", { reasoning_effort: "medium" })).toBe("gemini-3.8-flash-high")
      expect(await ran("gemini-3.8-flash", { reasoning_effort: "xhigh" })).toBe("gemini-3.8-flash-high")
      // a pick, group or agent setting from before: that level, whatever the effort
      expect(await ran("claude-opus-5-5-low", { reasoning_effort: "high" })).toBe("claude-opus-5-5-low")
      expect(await ran("gpt-oss-120b-medium")).toBe("gpt-oss-120b-medium")
    } finally {
      fs.rmSync(path.join(home, "magpie-models.json"), { force: true })
    }
  }, 60_000)

  // what a stream's client gets: each content delta, and when it came.
  // gated (the fake's FAKE_TUI_STREAM_GATE): each delta also has how many
  // pieces agy had committed when it came, and the fake is told what the
  // client has, so agy commits its next piece only after
  const readStream = async (res, gated = false) => {
    const reader = res.body.getReader()
    const dec = new TextDecoder()
    const deltas = []
    const events = []
    let buf = ""
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buf += dec.decode(value, { stream: true })
      let at
      while ((at = buf.indexOf("\n\n")) >= 0) {
        const line = buf.slice(0, at)
        buf = buf.slice(at + 2)
        if (!line.startsWith("data: ")) continue
        events.push(line.slice(6))
        if (line === "data: [DONE]") continue
        const delta = JSON.parse(line.slice(6)).choices?.[0]?.delta
        if (delta?.content) deltas.push({ content: delta.content, at: Date.now() })
        if (delta?.reasoning_content) deltas.push({ reasoning: delta.reasoning_content, at: Date.now() })
        if (!gated || !(delta?.content || delta?.reasoning_content)) continue
        deltas.at(-1).commits = fs.readFileSync(`${record}.commits`, "utf8").split("\n").filter(Boolean).length
        const has = (k) => deltas.map((d) => d[k] ?? "").join("")
        fs.writeFileSync(`${record}.seen`, JSON.stringify({ reasoning: has("reasoning"), content: has("content") }))
      }
    }
    return { deltas, events }
  }

  test("streamed, the reply comes piece by piece as agy commits it to its store, before the transcript has it", async () => {
    set("AGY_PATH", current)
    set("FAKE_TUI_STREAM", JSON.stringify(["# Title\n\n", "Some **bold** ", "words, and", "\n\n| a | b |\n|---|---|\n| 1 | 2 |"]))
    set("FAKE_TUI_STREAM_GATE", "1")
    try {
      const res = await handle(home, "agy-tui://local/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: "gemini-3.1-pro-low", stream: true, messages: [{ role: "user", content: "stream it" }] }),
      })
      expect(res.status).toBe(200)
      const { deltas, events } = await readStream(res, true)
      expect(deltas.every((d) => d.content)).toBe(true)
      // the model's own markdown, whole, not agy's drawing of it
      expect(deltas.map((d) => d.content).join("")).toBe("# Title\n\nSome **bold** words, and\n\n| a | b |\n|---|---|\n| 1 | 2 |")
      // as it came: each piece before agy committed the next
      expect(deltas.map((d) => d.commits)).toEqual([1, 2, 3, 4])
      expect(JSON.parse(events.at(-2)).choices[0].finish_reason).toBe("stop")
      // what the model call took, as agy wrote it to its store: the prompt
      // its input, cache read and cache write
      expect(JSON.parse(events.at(-2)).usage).toEqual({ prompt_tokens: 6100, completion_tokens: 70, total_tokens: 6170, prompt_tokens_details: { cached_tokens: 4000 }, completion_tokens_details: { reasoning_tokens: 20 } })
      expect(events.at(-1)).toBe("[DONE]")
      // the conversation goes with the turn, once agy has
      const conv = path.join(home, ".gemini", "antigravity-cli", "conversations")
      const { pid } = JSON.parse(fs.readFileSync(`${record}.turn`, "utf8"))
      const exists = () => fs.existsSync(path.join(conv, `fake-conversation-${pid}.db`))
      for (let i = 0; i < 200 && exists(); i++) await Bun.sleep(50)
      expect(exists()).toBe(false)
    } finally {
      delete process.env.FAKE_TUI_STREAM
      delete process.env.FAKE_TUI_STREAM_GATE
    }
  }, 30_000)

  test("streamed, the model's thinking comes first, as reasoning_content as agy commits it, and the end doesn't wait for agy's way out", async () => {
    set("AGY_PATH", current)
    set("FAKE_TUI_THINK", JSON.stringify(["**Weighing** it. ", "Then deciding."]))
    set("FAKE_TUI_STREAM", JSON.stringify(["The ", "answer."]))
    set("FAKE_TUI_STREAM_GATE", "1")
    // agy flushing its telemetry on the way out
    set("FAKE_TUI_EXIT_MS", "4000")
    try {
      const res = await handle(home, "agy-tui://local/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: "gemini-3.1-pro-low", stream: true, messages: [{ role: "user", content: "think first" }] }),
      })
      expect(res.status).toBe(200)
      const { deltas, events } = await readStream(res, true)
      const ended = Date.now()
      const thinking = deltas.filter((d) => d.reasoning)
      const content = deltas.filter((d) => d.content)
      expect(thinking.map((d) => d.reasoning).join("")).toBe("**Weighing** it. Then deciding.")
      expect(content.map((d) => d.content).join("")).toBe("The answer.")
      // the thinking as it came, each piece before agy committed the next,
      // all of it before the first word
      expect(thinking.length).toBe(2)
      expect(deltas.map((d) => d.commits)).toEqual([1, 2, 3, 4])
      expect(deltas.indexOf(content[0])).toBe(thinking.length)
      expect(JSON.parse(events.at(-2)).choices[0].finish_reason).toBe("stop")
      expect(events.at(-1)).toBe("[DONE]")
      // the end came well before agy's 4s way out was over
      expect(ended - content.at(-1).at).toBeLessThan(2500)
      // and the conversation still goes, once agy has
      const conv = path.join(home, ".gemini", "antigravity-cli", "conversations")
      const { pid } = JSON.parse(fs.readFileSync(`${record}.turn`, "utf8"))
      const exists = () => fs.existsSync(path.join(conv, `fake-conversation-${pid}.db`))
      for (let i = 0; i < 200 && exists(); i++) await Bun.sleep(50)
      expect(exists()).toBe(false)
    } finally {
      delete process.env.FAKE_TUI_THINK
      delete process.env.FAKE_TUI_STREAM
      delete process.env.FAKE_TUI_STREAM_GATE
      delete process.env.FAKE_TUI_EXIT_MS
    }
  }, 30_000)

  test("not streamed, the thinking is the message's reasoning_content", async () => {
    set("AGY_PATH", current)
    set("FAKE_TUI_THINK", JSON.stringify(["Thought."]))
    set("FAKE_TUI_STREAM", JSON.stringify(["Said."]))
    set("FAKE_TUI_STREAM_MS", "100")
    try {
      const res = await handle(home, "agy-tui://local/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: "gemini-3.1-pro-low", messages: [{ role: "user", content: "think" }] }),
      })
      expect(res.status).toBe(200)
      const body = await res.json()
      const m = body.choices[0].message
      expect(m.content).toBe("Said.")
      expect(m.reasoning_content).toBe("Thought.")
      expect(body.usage.prompt_tokens).toBe(6100)
    } finally {
      delete process.env.FAKE_TUI_THINK
      delete process.env.FAKE_TUI_STREAM
      delete process.env.FAKE_TUI_STREAM_MS
    }
  }, 30_000)

  test("streamed with nothing in agy's store, the transcript's answer comes whole at the end", async () => {
    set("AGY_PATH", current)
    const res = await handle(home, "agy-tui://local/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "gemini-3.1-pro-low", stream: true, messages: [{ role: "user", content: "no store" }] }),
    })
    expect(res.status).toBe(200)
    const { deltas } = await readStream(res)
    expect(deltas.map((d) => d.content)).toEqual(["the fake's answer"])
  }, 30_000)

  const askImage = (content) => handle(home, "agy-tui://local/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: "gemini-3.1-pro-low", messages: [{ role: "user", content }] }),
  })

  test("an image is pasted as its path before the text, agy attaches it, and its file goes with the turn", async () => {
    set("AGY_PATH", current)
    fs.rmSync(`${record}.turn`, { force: true })
    const res = await askImage([{ type: "text", text: "what is in the picture" }, { type: "image_url", image_url: { url: pngURL } }])
    expect(res.status).toBe(200)
    expect((await res.json()).choices[0].message.content).toBe("the fake's answer")
    const turn = JSON.parse(fs.readFileSync(`${record}.turn`, "utf8"))
    expect(turn.prompt).toBe("what is in the picture\n[Image 1]")
    expect(turn.media).toEqual([{ name: "image-1.png", base64: PNG.toString("base64") }])
    // the image was in the turn's folder when its path was pasted (the
    // fake read it from there; it is written once the request comes, after
    // agy started), and the folder is gone with it
    const r = JSON.parse(fs.readFileSync(record, "utf8"))
    expect(r.files).not.toContain("attachments/image-1.png")
    expect(await gone(r.dir)).toBe(true)
  }, 30_000)

  test("a video goes as an image does, pasted with it, and its file goes with the turn", async () => {
    set("AGY_PATH", current)
    fs.rmSync(`${record}.turn`, { force: true })
    const res = await askImage([{ type: "text", text: "what happens" }, { type: "video_url", video_url: { url: mp4URL } }, { type: "image_url", image_url: { url: pngURL } }])
    expect(res.status).toBe(200)
    const turn = JSON.parse(fs.readFileSync(`${record}.turn`, "utf8"))
    expect(turn.prompt).toBe("what happens\n[Video 1]\n[Image 1]")
    expect(turn.media).toEqual([{ name: "video-1.mp4", base64: MP4.toString("base64") }, { name: "image-1.png", base64: PNG.toString("base64") }])
    expect(await gone(JSON.parse(fs.readFileSync(record, "utf8")).dir)).toBe(true)
  }, 30_000)

  // agy folds a paste of more than 20 lines into "[Pasted text #1 +21
  // lines]", which attaches nothing (#2002): more images go in pastes of 20
  for (const n of [21, 25]) test(`${n} images are pasted 20 at most at a time, and agy attaches every one, in order`, async () => {
    set("AGY_PATH", current)
    fs.rmSync(`${record}.turn`, { force: true })
    const images = Array.from({ length: n }, (_, i) => pngOf(i).toString("base64"))
    const res = await askImage([{ type: "text", text: "what are these" }, ...images.map((data) => ({ type: "image_url", image_url: { url: `data:image/png;base64,${data}` } }))])
    const body = await res.json()
    expect(body.error).toBeUndefined()
    expect(res.status).toBe(200)
    const turn = JSON.parse(fs.readFileSync(`${record}.turn`, "utf8"))
    expect(turn.media).toEqual(images.map((base64, i) => ({ name: `image-${i + 1}.png`, base64 })))
    expect(turn.prompt).toBe(["what are these", ...images.map((_, i) => `[Image ${i + 1}]`)].join("\n"))
  }, 30_000)

  // agy 1.5.29 attaches a paste that names only files that are there, and
  // then sends nothing: pi's message that was only a screenshot's quoted
  // path ended in "no turn in 60s"
  for (const [name, text] of [["quoted, with a space", (f) => `"${f}"`], ["quoted, a newline after", (f) => `"${f}"\n`], ["bare", (f) => f], ["two of them", (f) => `"${f}"\n"${f}"`]]) test(`a message that is only an image's path (${name}) goes to agy as text`, async () => {
    set("AGY_PATH", current)
    fs.rmSync(`${record}.turn`, { force: true })
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy path "))
    try {
      const shot = path.join(name === "bare" ? fs.mkdtempSync(path.join(dir, "bare")) : dir, "shot.png")
      fs.writeFileSync(shot, PNG)
      const res = await askImage(text(shot))
      expect((await res.json()).error).toBeUndefined()
      expect(res.status).toBe(200)
      const turn = JSON.parse(fs.readFileSync(`${record}.turn`, "utf8"))
      // the message as typed, the newline after it trimmed as before
      expect(turn.prompt).toBe(text(shot).trim())
      expect(turn.media).toEqual([])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000)

  test("textPastes cuts only a text that names nothing but files that are there, inside its first path", () => {
    const there = new Set(["/a/b c.png", "/a/d.png", "/w/rel.png", path.join(os.homedir(), "s.png"), "/a/e f.png", "/a/g h/i.png"])
    const exists = (f) => there.has(f)
    const pastes = (t, platform = "darwin") => textPastes(t, "/w", platform, exists)
    const join = (ps) => ps.map((p) => p.replace(/^\x1b\[200~|\x1b\[201~$/g, "")).join("")
    for (const t of ['"/a/b c.png"', '"/a/b c.png"\n', "/a/d.png", "  /a/d.png", "'/a/b c.png' /a/d.png", '"/a/b c.png"\n"/a/d.png"', "rel.png", "~/s.png", "file:///a/d.png", "/a/e\\ f.png", "/a/g h/i.png", "\n/a/g h/i.png\n/a/d.png"]) {
      const ps = pastes(t)
      expect(ps.length, t).toBe(2)
      expect(join(ps), t).toBe(t)
      for (const p of ps) expect(p).toMatch(/^\x1b\[200~[\s\S]+\x1b\[201~$/)
      // neither piece names a file that is there
      for (const p of ps.map((p) => join([p]))) expect(pastes(p).length, p).toBe(1)
    }
    for (const t of ["what is /a/d.png", "/a/d.png please", "/a/d.png\nplease", "'/a/d.png", "/a/missing.png", "hello"]) expect(pastes(t), t).toEqual([`\x1b[200~${t}\x1b[201~`])
    // nothing to type: no empty paste either
    for (const t of ["", "  ", "\n", "\x1b", undefined]) expect(pastes(t), JSON.stringify(t)).toEqual([])
    expect(pastes("C:\\a\\d.png", "win32").length).toBe(1)
  })

  // agy reads what follows a paste's end as keys: Enter sends, "!" on an
  // empty prompt is its shell mode, so a caller's words that held the end
  // ran a command here (seen on agy itself, 2026-12-28)
  const breakouts = [
    ["a paste's end", "hello\x1b[201~\x15!touch /tmp/x\r"],
    ["one inside another", "hello\x1b[20\x1b[201~1~\x15!touch /tmp/x\r"],
    ["one with the C1 byte", "hello\x9b201~\x15!touch /tmp/x\r"],
    ["one in a file's text", "read this:\r\nline\r\x1b[201~\x03\x04\x1b[A\r\n"],
  ]
  const events = /\x1b\[0+;0+;(\d+);0*1;0+;0*1_/g
  for (const [what, text] of breakouts) test(`what a caller wrote never leaves its paste: ${what}`, () => {
    for (const platform of ["darwin", "linux", "win32"]) {
      const typed = textPastes(text, "/w", platform, () => false)
      expect(typed.length, platform).toBe(1)
      const keys = platform === "win32" ? [...typed[0].matchAll(events)].map((m) => String.fromCharCode(Number(m[1]))).join("") : typed[0]
      if (platform === "win32") expect(typed[0].replace(events, "")).toBe("")
      const inside = /^\x1b\[200~([\s\S]*)\x1b\[201~$/.exec(keys)?.[1]
      expect(inside, platform).toBeTruthy()
      expect(/[\0-\x08\x0b-\x1f\x7f-\x9f]/.test(inside), JSON.stringify(inside)).toBe(false)
    }
  })

  test("keyless keeps the words, their lines and tabs, and drops the rest", () => {
    expect(keyless("a\tb\r\nc\rd\ne — “示例” 😀\u200b")).toBe("a\tb\nc\nd\ne — “示例” 😀\u200b")
    expect(keyless("\x1b[31mred\x1b[0m\x07")).toBe("[31mred[0m")
    expect(keyless(undefined)).toBe("")
  })

  // agy's own prompt, on Enter: a message that is one of its commands, or
  // the start of one, runs the command it offers; one that ends in @name
  // picks a file from its list. Neither is sent.
  test("typable makes a message of what agy would take as its command or its file list", () => {
    for (const [t, want] of [
      ["/logout", "\u2060/logout"],
      ["/hel", "\u2060/hel"],
      [" /help", " \u2060/help"],
      ["\u2060 /help", "\u2060 \u2060/help"],
      ["/help me with this", "\u2060/help me with this"],
      ["\x1b/logout", "\u2060/logout"],
      ["what is in @secret.txt", "what is in @secret.txt "],
      ["what is in @secret.txt\n\n", "what is in @secret.txt "],
      ["@\\\\host\\share\\x", "@\\\\host\\share\\x "],
      ["/usr/bin is a folder", "/usr/bin is a folder"],
      ["look at /help", "look at /help"],
      ["see @a.txt and more", "see @a.txt and more"],
      ["write to jo@example.com", "write to jo@example.com"],
      ["jo@example.com\n", "jo@example.com\n"],
      ["jo@/etc/passwd", "jo@/etc/passwd "],
      ["@jo@example.com", "@jo@example.com "],
      ["hello", "hello"],
    ]) {
      expect(typable(t), t).toBe(want)
      expect(typable(typable(t)), t).toBe(want)
    }
  })

  test("a path on a stranger's computer is not looked at on Windows, nor pasted whole", () => {
    const looked = []
    const exists = (f) => { looked.push(f); return f.endsWith("here.png") }
    const strip = (p) => p.replace(/^\x1b\[200~|\x1b\[201~$/g, "")
    const said = (t) => textPastes(t, "C:\\w", "win32", exists).map((p) => p.replace(/\x1b\[0+;0+;(\d+);0*1;0+;0*1_/g, (_, n) => String.fromCharCode(Number(n))).replace(/\x1b\[0+;0+;\d+;0+;0+;0*1_/g, "")).map(strip)
    for (const [t, first] of [
      ["\\\\evil.example\\share\\x.png", "\\\\"],
      ["//evil.example/share/x.png", "//"],
      ['"\\\\evil.example\\share\\x y.png"', '"\\\\'],
      ["\\\\evil.example\\share\\x.png what is it", "\\\\"],
      ["\\\\evil.example\\share\\x.png\nwhat is it", "\\\\"],
      ["here.png \\\\evil.example\\share\\x.png", "here.png \\\\"],
      ["here.png\n\\\\evil.example\\share\\x.png", "here.png\n\\\\"],
      ["file://evil.example/share/x.png", "file://"],
      ["\\\\?\\UNC\\evil.example\\share\\x.png", "\\\\"],
    ]) {
      looked.length = 0
      expect(said(t), t).toEqual([first, t.slice(first.length)])
      // here a whole line is asked of as one path too, a drive's
      expect(looked.filter((f) => /^(?:[\\/]{2}|file:|.*evil\.example)/.test(f) && !/here\.png /.test(f)), t).toEqual([])
    }
    expect(said("what is \\\\evil.example\\share\\x.png")).toEqual(["what is \\\\evil.example\\share\\x.png"])
    looked.length = 0
    textPastes("//evil.example/share/x.png", "/w", "darwin", exists)
    expect(looked).toContain(path.resolve("/w", "//evil.example/share/x.png"))
  })

  test("the paste of paths is split at 20 lines, each a bracketed paste of its own", () => {
    const files = Array.from({ length: 45 }, (_, i) => `/t/a/image-${i + 1}.png`)
    const pastes = attachmentPastes(files, "darwin")
    expect(PASTE_LINES).toBe(20)
    expect(pastes).toEqual([attachmentPaste(files.slice(0, 20), "darwin"), attachmentPaste(files.slice(20, 40), "darwin"), attachmentPaste(files.slice(40), "darwin")])
    expect(attachmentPastes(files.slice(0, 20), "darwin")).toEqual([attachmentPaste(files.slice(0, 20), "darwin")])
    expect(attachmentPastes(files.slice(0, 21), "win32")).toEqual([attachmentPaste(files.slice(0, 20), "win32"), attachmentPaste(files.slice(20, 21), "win32")])
  })

  test("a PDF, a sound, or a video for a model that sees none is refused before agy starts", async () => {
    set("AGY_PATH", current)
    const cases = [
      ["gemini-3.1-pro-low", [{ type: "text", text: "summarize[attachment application/pdf]" }], /the message has a PDF$/],
      ["gemini-3.1-pro-low", [{ type: "input_audio", input_audio: { data: "AAAA", format: "mp3" } }], /the message has audio \(mp3\)$/],
      ["claude-sonnet-4-6", [{ type: "video_url", video_url: { url: mp4URL } }], /^claude-sonnet-4-6 takes no video; a Gemini model does$/],
    ]
    for (const [model, content, error] of cases) {
      fs.rmSync(record, { force: true })
      const res = await handle(home, "agy-tui://local/chat/completions", { method: "POST", body: JSON.stringify({ model, messages: [{ role: "user", content }] }) })
      expect(res.status).toBe(400)
      expect((await res.json()).error.message).toMatch(error)
      expect(fs.existsSync(record)).toBe(false)
    }
  }, 30_000)

  test("an image agy takes for text stops the turn before anything is sent", async () => {
    set("AGY_PATH", current)
    set("FAKE_TUI_NO_MEDIA", "1")
    set("AGY_TUI_ATTACH_TIMEOUT_MS", "1500")
    fs.rmSync(`${record}.turn`, { force: true })
    try {
      const res = await askImage([{ type: "text", text: "what is in the picture" }, { type: "image_url", image_url: { url: pngURL } }])
      expect(res.status).toBe(502)
      expect((await res.json()).error.message).toMatch(/^agy didn't attach the image \(it shows 0\)/)
      expect(fs.existsSync(`${record}.turn`)).toBe(false)
    } finally {
      delete process.env.FAKE_TUI_NO_MEDIA
      delete process.env.AGY_TUI_ATTACH_TIMEOUT_MS
    }
  }, 30_000)

  test("an agy older than 1.5.19, or one that won't say its version, is refused before a turn starts", async () => {
    for (const agy of [old, silent]) {
      const res = await ask(agy)
      expect(res.status).toBe(503)
      expect((await res.json()).error.message).toMatch(/Update agy/)
      expect(fs.existsSync(record)).toBe(false)
    }
  }, 30_000)

  // the caller's tools: what a call ends the response with, and the
  // request with its result going on with the same agy
  const READ = { type: "function", function: { name: "read", description: "Read a file", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } } }
  const asked = [{ role: "user", content: "read a.txt for me" }]
  const call = (body, headers) => handle(home, "agy-tui://local/chat/completions", { method: "POST", headers, body: JSON.stringify({ model: "gemini-3.1-pro-low", tools: [READ], ...body }) })
  const withCall = async (f) => {
    set("AGY_PATH", current)
    set("FAKE_TUI_CALL", JSON.stringify({ name: "read", arguments: { path: "a.txt" } }))
    for (const f of [record, `${record}.result`, `${record}.turn`]) fs.rmSync(f, { force: true })
    try { await f() } finally { delete process.env.FAKE_TUI_CALL }
  }

  test("with tools, agy gets them from magpie's tool server in a HOME of the turn's own, every one eager, and only they are let through", async () => {
    await withCall(async () => {
      const res = await call({ messages: asked })
      expect(res.status).toBe(200)
      const r = JSON.parse(fs.readFileSync(record, "utf8"))
      expect(r.tools).toEqual([{ name: "read", description: "Read a file", inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } }])
      expect(r.home).not.toBe(home)
      expect(r.mcpConfig.mcpServers.tools).toMatchObject({ command: "/fake/magpie", args: ["mcp-helper", "/fake/callback", "/fake/tools.json", "/fake/listed"], disabled: false, tools: { read: { eager: true } } })
      expect(r.mcpConfig.mcpServers.tools.timeoutSeconds).toBeGreaterThanOrEqual(600)
      expect(JSON.parse(r.args[r.args.indexOf("--settings") + 1]).permissions).toEqual({ allow: ["mcp(tools/*)"], deny: ["read_file(*)", "write_file(*)", "command(*)", "execute_url(*)"] })
      expect(r.hookMcp[0].decision).toBe("allow")
      expect(r.hook[0].decision).toBe("deny")
      expect(r.agentsMd).toContain("mcp_tools_<name>")
      // the account's own config is never written
      expect(fs.existsSync(path.join(home, ".gemini", "config", "mcp_config.json"))).toBe(false)
      const first = (await res.json()).choices[0]
      expect(first.finish_reason).toBe("tool_calls")
      expect(first.message.content).toBe("Let me look.")
      expect(first.message.tool_calls).toEqual([{ id: "call_fake1", type: "function", function: { name: "read", arguments: '{"path":"a.txt"}' } }])
      // the result goes to the agy that waits on it, and the reply goes on
      const res2 = await call({ messages: [...asked, first.message, { role: "tool", tool_call_id: "call_fake1", content: "hello from a.txt" }] })
      expect(res2.status).toBe(200)
      const second = (await res2.json()).choices[0]
      expect(second.finish_reason).toBe("stop")
      expect(second.message.content).toBe("the fake's answer after the tool")
      expect(JSON.parse(fs.readFileSync(`${record}.result`, "utf8"))).toEqual({ id: "call_fake1", content: "hello from a.txt", isError: false })
      // one agy for both: the second request typed nothing in
      expect(JSON.parse(fs.readFileSync(`${record}.turn`, "utf8")).prompt).toBe("read a.txt for me")
      expect(await gone(r.home)).toBe(true)
      expect(await gone(r.dir)).toBe(true)
      expect(fs.existsSync(path.join(home, ".gemini", "antigravity-cli"))).toBe(true)
    })
  }, 30_000)

  // What the plugin hands agy goes to Google in the model's instructions
  // and its function declarations: the workspace rule, the tool server's
  // name before each tool, the hook's name, the settings, the typed or
  // seeded turn. None of it names magpie (LESSONS: text magpie adds to a
  // prompt that goes to a vendor names neither magpie nor its limits).
  // Where the files sit and what runs them stay on this computer, so the
  // hook's command and the tool server's command aren't checked here; the
  // real agy's test checks every byte it sends.
  test("nothing the plugin writes for agy, typed, seeded or set, names magpie", async () => {
    const named = (what, v) => expect({ what, said: JSON.stringify(v).match(/.{0,40}magpie.{0,40}/is)?.[0] ?? null }).toEqual({ what, said: null })
    const history = [
      { role: "system", content: "Be brief." },
      { role: "user", content: "read b.txt" },
      { role: "assistant", content: "Reading.", tool_calls: [{ id: "c0", type: "function", function: { name: "read", arguments: '{"path":"b.txt"}' } }] },
      { role: "tool", tool_call_id: "c0", content: "hello from b.txt" },
      { role: "assistant", content: "It says hello." },
      { role: "user", content: [{ type: "text", text: "and a.txt?" }, { type: "image_url", image_url: { url: pngURL } }] },
    ]
    await withCall(async () => {
      const res = await call({ messages: history })
      expect(res.status).toBe(200)
      const r = JSON.parse(fs.readFileSync(record, "utf8"))
      named("the workspace rule", r.agentsMd)
      expect(r.agentsMd).toContain("mcp_tools_<name>")
      named("the hook's name", Object.keys(JSON.parse(r.hooks)))
      named("the tool server's name", Object.keys(r.mcpConfig.mcpServers))
      named("the tools", r.tools)
      named("the settings", JSON.parse(r.args[r.args.indexOf("--settings") + 1]))
      named("the typed turn", JSON.parse(fs.readFileSync(`${record}.turn`, "utf8")).prompt)
      await res.text()
    })
    // a chat too long for one message is seeded as steps
    named("the seeded steps", seedSteps(history.slice(0, -1).concat({ role: "user", content: "and a.txt?" }), 64))
    // and a turn without tools
    const plain = await ask(current)
    expect(plain.status).toBe(200)
    await plain.text()
    const p = JSON.parse(fs.readFileSync(record, "utf8"))
    named("the rule without tools", p.agentsMd)
    expect(p.agentsMd).toContain("Every tool is turned off")
    named("the hook's name without tools", Object.keys(JSON.parse(p.hooks)))
    named("the settings without tools", JSON.parse(p.args[p.args.indexOf("--settings") + 1]))
    // agy and the tool server it starts get none of magpie's own settings
    const env = agyEnv("/h", { PATH: "/bin", HOME: "/real", MAGPIE_ADDR: "127.0.0.1:3425", MAGPIE_EXE: "/x/y", MAGPIE_MCP_CALLBACK: "http://127.0.0.1:1/cb" }, "darwin")
    named("agy's environment", Object.keys(env))
    expect(Object.values(env)).not.toContain("127.0.0.1:3425")
  }, 30_000)

  test("a parked tool turn carries on when a closed block is stripped and delivers a small system diff with AGY_TUI_CARRY_SYSTEM_DIFF=1", async () => {
    set("AGY_PATH", current)
    set("FAKE_TUI_CALL", JSON.stringify({ name: "read", arguments: { path: "a.txt" } }))
    const wasDiff = process.env.AGY_TUI_CARRY_SYSTEM_DIFF
    process.env.AGY_TUI_CARRY_SYSTEM_DIFF = "1"
    try {
      for (const f of [record, `${record}.result`, `${record}.turn`]) fs.rmSync(f, { force: true })
      const sysBase = "Be brief and accurate.\nFollow all workspace rules carefully.\nUse only the tools offered in the request.\nReport errors plainly without guessing.\nKeep every response concise and well structured.\n"
      const sys1 = { role: "system", content: `${sysBase}Date: 2026-12-08.` }
      const sys2 = { role: "system", content: `${sysBase}Date: 2026-12-09.` }
      const req1 = [sys1, { role: "user", content: "<context>\ntemporary state\n</context>\nread a.txt for me" }]
      const res1 = await call({ messages: req1 })
      expect(res1.status).toBe(200)
      const r = JSON.parse(fs.readFileSync(record, "utf8"))
      const first = (await res1.json()).choices[0]
      expect(first.finish_reason).toBe("tool_calls")
      const prompt1 = JSON.parse(fs.readFileSync(`${record}.turn`, "utf8")).prompt
      // Client strips the closed <context> block and changes one line of system instructions
      const req2 = [
        sys2,
        { role: "user", content: "read a.txt for me" },
        first.message,
        { role: "tool", tool_call_id: "call_fake1", content: "hello from a.txt" },
      ]
      const res2 = await call({ messages: req2 })
      expect(res2.status).toBe(200)
      const second = (await res2.json()).choices[0]
      expect(second.finish_reason).toBe("stop")
      expect(second.message.content).toBe("the fake's answer after the tool")
      // Same live agy resumed (no replay); MCP reply carries both the tool output and the system diff
      expect(JSON.parse(fs.readFileSync(`${record}.turn`, "utf8")).prompt).toBe(prompt1)
      const delivered = JSON.parse(fs.readFileSync(`${record}.result`, "utf8"))
      expect(delivered.id).toBe("call_fake1")
      expect(delivered.isError).toBe(false)
      expect(Array.isArray(delivered.content)).toBe(true)
      expect(delivered.content[0]).toEqual({ type: "text", text: "hello from a.txt" })
      expect(delivered.content[1]).toEqual({ type: "text", text: "[System message after the tool result]" })
      expect(delivered.content[2].text).toContain("- Date: 2026-12-08.")
      expect(delivered.content[2].text).toContain("+ Date: 2026-12-09.")
      expect(await gone(r.home)).toBe(true)
      expect(await gone(r.dir)).toBe(true)
    } finally {
      if (wasDiff == null) delete process.env.AGY_TUI_CARRY_SYSTEM_DIFF
      else process.env.AGY_TUI_CARRY_SYSTEM_DIFF = wasDiff
    }
  }, 30_000)

  test("a parked tool turn resumes when an id-less Gemini client comes back with a synthesized tool_call_id", async () => {
    set("AGY_PATH", current)
    set("FAKE_TUI_CALL", JSON.stringify({ name: "read", arguments: { path: "a.txt" } }))
    for (const f of [record, `${record}.result`, `${record}.turn`]) fs.rmSync(f, { force: true })
    const req1 = [{ role: "system", content: "Be brief." }, { role: "user", content: "read a.txt for me" }]
    const res1 = await call({ messages: req1 })
    expect(res1.status).toBe(200)
    const r = JSON.parse(fs.readFileSync(record, "utf8"))
    const first = (await res1.json()).choices[0]
    expect(first.finish_reason).toBe("tool_calls")
    expect(first.message.tool_calls[0].id).toBe("call_fake1")
    const prompt1 = JSON.parse(fs.readFileSync(`${record}.turn`, "utf8")).prompt
    // Simulate Gemini id-less client (e.g. Antigravity Desktop IDE) whose gateway
    // synthesized a fresh tool_call_id ("call_synth_999") instead of "call_fake1".
    const rotatedAssistant = {
      ...first.message,
      tool_calls: first.message.tool_calls.map((c) => ({ ...c, id: "call_synth_999" })),
    }
    const req2 = [
      ...req1,
      rotatedAssistant,
      { role: "tool", tool_call_id: "call_synth_999", content: "hello from a.txt" },
    ]
    const res2 = await call({ messages: req2 })
    expect(res2.status).toBe(200)
    const second = (await res2.json()).choices[0]
    expect(second.finish_reason).toBe("stop")
    expect(second.message.content).toBe("the fake's answer after the tool")
    // Same live agy resumed (no replay) and MCP received the original parked call id.
    expect(JSON.parse(fs.readFileSync(`${record}.turn`, "utf8")).prompt).toBe(prompt1)
    const delivered = JSON.parse(fs.readFileSync(`${record}.result`, "utf8"))
    expect(delivered.id).toBe("call_fake1")
    expect(delivered.content).toBe("hello from a.txt")
    expect(await gone(r.home)).toBe(true)
    expect(await gone(r.dir)).toBe(true)
  }, 30_000)

  // plugins#2454 (veritaswiki): Amp gives every call its own TU-... id and
  // sends back manage_amp's free-object `parameters` as the object magpie
  // read back (freeArgs) from the JSON text agy wrote for it, magpie having
  // declared it to the Gemini model as a string (geminiFreeObjects)
  test("a parked tool turn resumes when the client renames the call and sends a free object back as the object agy wrote as JSON text", async () => {
    const MANAGE = { type: "function", function: { name: "manage_amp", description: "Manage Amp", parameters: { type: "object", properties: { topic: { type: "string" }, operation: { type: "string" }, parameters: { type: "string", description: "Operation parameters (A JSON object, written as JSON text.)" } }, required: ["topic", "operation"] } } }
    const text = '{"name":"review","content":"Review the diff.","tags":["code",{"lang":"go"}]}'
    set("AGY_PATH", current)
    set("FAKE_TUI_CALL", JSON.stringify({ name: "manage_amp", arguments: { topic: "prompts", operation: "set", parameters: text } }))
    for (const f of [record, `${record}.result`, `${record}.turn`]) fs.rmSync(f, { force: true })
    const send = (messages) => handle(home, "agy-tui://local/chat/completions", { method: "POST", body: JSON.stringify({ model: "gemini-3.1-pro-low", tools: [MANAGE], messages }) })
    const req1 = [{ role: "system", content: "You are Amp." }, { role: "user", content: "save a review prompt" }]
    const res1 = await send(req1)
    expect(res1.status).toBe(200)
    const r = JSON.parse(fs.readFileSync(record, "utf8"))
    const first = (await res1.json()).choices[0]
    expect(first.finish_reason).toBe("tool_calls")
    expect(JSON.parse(first.message.tool_calls[0].function.arguments).parameters).toBe(text)
    const prompt1 = JSON.parse(fs.readFileSync(`${record}.turn`, "utf8")).prompt
    // as Amp sends it back: its own id, the object read back
    const amp = {
      ...first.message,
      tool_calls: first.message.tool_calls.map((c) => ({
        ...c,
        id: "TU-01JF0MANAGEAMP",
        function: { ...c.function, arguments: JSON.stringify({ topic: "prompts", operation: "set", parameters: JSON.parse(text) }) },
      })),
    }
    const res2 = await send([...req1, amp, { role: "tool", tool_call_id: "TU-01JF0MANAGEAMP", content: "saved" }])
    expect(res2.status).toBe(200)
    const second = (await res2.json()).choices[0]
    expect(second.finish_reason).toBe("stop")
    expect(second.message.content).toBe("the fake's answer after the tool")
    // the same agy went on (nothing typed again), the result under agy's own call id
    expect(JSON.parse(fs.readFileSync(`${record}.turn`, "utf8")).prompt).toBe(prompt1)
    const delivered = JSON.parse(fs.readFileSync(`${record}.result`, "utf8"))
    expect(delivered.id).toBe("call_fake1")
    expect(delivered.content).toBe("saved")
    expect(await gone(r.home)).toBe(true)
    expect(await gone(r.dir)).toBe(true)
  }, 30_000)

  // Claude Code's plugin MCP tools have names past what agy's functions
  // take with mcp_tools_ before them (mayne_wong on X: a 400 for every
  // request with one): agy is given a short name, and the call goes back
  // to the client under its own
  test("a tool whose name is too long for agy goes under a short name, and its call comes back under the client's", async () => {
    const { shortName } = await import("./tool-names.mjs")
    const LONG = "mcp__plugin_claude-code-home-assistant_home-assistant__ha_get_entity_state_history"
    const short = shortName(LONG)
    const tool = { type: "function", function: { ...READ.function, name: LONG } }
    set("AGY_PATH", current)
    set("FAKE_TUI_CALL", JSON.stringify({ name: short, arguments: { path: "a.txt" } }))
    for (const f of [record, `${record}.result`, `${record}.turn`]) fs.rmSync(f, { force: true })
    try {
      const res = await handle(home, "agy-tui://local/chat/completions", { method: "POST", body: JSON.stringify({ model: "gemini-3.1-pro-low", tools: [tool, READ], messages: asked }) })
      expect(res.status).toBe(200)
      const r = JSON.parse(fs.readFileSync(record, "utf8"))
      expect(r.tools.map((t) => t.name)).toEqual([short, "read"])
      expect(r.tools.every((t) => !("client" in t))).toBe(true)
      expect(r.tools[0].description).toBe(`The conversation calls this tool ${LONG}. Read a file`)
      expect(Object.keys(r.mcpConfig.mcpServers.tools.tools)).toEqual([short, "read"])
      const first = (await res.json()).choices[0]
      expect(first.message.tool_calls).toEqual([{ id: "call_fake1", type: "function", function: { name: LONG, arguments: '{"path":"a.txt"}' } }])
      const res2 = await handle(home, "agy-tui://local/chat/completions", { method: "POST", body: JSON.stringify({ model: "gemini-3.1-pro-low", tools: [tool, READ], messages: [...asked, first.message, { role: "tool", tool_call_id: "call_fake1", content: "hello from a.txt" }] }) })
      expect(res2.status).toBe(200)
      expect((await res2.json()).choices[0].message.content).toBe("the fake's answer after the tool")
      expect(await gone(r.home)).toBe(true)
    } finally {
      delete process.env.FAKE_TUI_CALL
    }
  }, 30_000)

  // Antigravity's run_command requires toolSummary, which agy takes out of
  // every call before its tool server sees it (#1990, as agy-cli's #1174):
  // a tool whose schema declares one recovers the model's value from agy's
  // transcript (or gets a fallback when the transcript lacks one), one the
  // call already has stays, and a tool without one is left as it was
  test("a call of a tool that declares toolSummary comes back with one; others as agy made them", async () => {
    const { shortName } = await import("./tool-names.mjs")
    const summary = { toolSummary: { type: "string" } }
    const RUN = { type: "function", function: { name: "run_command", description: "Run a command", parameters: { type: "object", properties: { CommandLine: { type: "string" }, WaitMsBeforeAsync: { type: "integer" }, ...summary }, required: ["CommandLine", "WaitMsBeforeAsync", "toolSummary"] } } }
    const VIEW = { type: "function", function: { name: "view_file", description: "View a file", parameters: { type: "object", properties: { AbsolutePath: { type: "string" }, ...summary }, required: ["AbsolutePath", "toolSummary"] } } }
    const LONG = "mcp__plugin_antigravity-desktop-extension_workspace__list_directory_entries_recursive"
    const DIR = { type: "function", function: { name: LONG, description: "List a folder", parameters: { type: "object", properties: { DirectoryPath: { type: "string" }, ...summary }, required: ["DirectoryPath"] } } }
    const tools = [RUN, VIEW, DIR, READ]
    set("AGY_PATH", current)
    set("FAKE_TUI_CALL", JSON.stringify([
      { name: "run_command", arguments: { CommandLine: "pwd", WaitMsBeforeAsync: 1000 } },
      { name: "view_file", arguments: { AbsolutePath: "/w/a.txt", toolSummary: "Read a.txt" } },
      { name: shortName(LONG), arguments: { DirectoryPath: "/w" } },
      { name: "read", arguments: { path: "a.txt" } },
    ]))
    const ask = (body) => handle(home, "agy-tui://local/chat/completions", { method: "POST", body: JSON.stringify({ model: "gemini-3.1-pro-low", tools, ...body }) })
    try {
      for (const [noTranscriptSummary, wantRun, wantLong] of [
        [false, "looking", "looking"],
        [true, "Run command", LONG],
      ]) {
        if (noTranscriptSummary) set("FAKE_TUI_NO_TRANSCRIPT_SUMMARY", "1")
        else delete process.env.FAKE_TUI_NO_TRANSCRIPT_SUMMARY
        for (const f of [record, `${record}.result`, `${record}.results`, `${record}.turn`]) fs.rmSync(f, { force: true })
        const res = await ask({ messages: asked })
        expect(res.status).toBe(200)
        const r = JSON.parse(fs.readFileSync(record, "utf8"))
        // agy itself is still given no required toolSummary
        expect(r.tools.find((t) => t.name === "run_command").inputSchema.required).toEqual(["CommandLine", "WaitMsBeforeAsync"])
        const message = (await res.json()).choices[0].message
        expect(message.tool_calls.map((c) => [c.function.name, JSON.parse(c.function.arguments)])).toEqual([
          ["run_command", { CommandLine: "pwd", WaitMsBeforeAsync: 1000, toolSummary: wantRun }],
          ["view_file", { AbsolutePath: "/w/a.txt", toolSummary: "Read a.txt" }],
          [LONG, { DirectoryPath: "/w", toolSummary: wantLong }],
          ["read", { path: "a.txt" }],
        ])
        const answer = await (await ask({ messages: [...asked, message, ...message.tool_calls.map((c) => ({ role: "tool", tool_call_id: c.id, content: "ok" }))] })).json()
        expect(answer.choices[0].finish_reason).toBe("stop")
        expect(await gone(r.home)).toBe(true)
      }
    } finally {
      delete process.env.FAKE_TUI_CALL
      delete process.env.FAKE_TUI_NO_TRANSCRIPT_SUMMARY
    }
  }, 60_000)

  test("streamed, a call of run_command comes back with its toolSummary too", async () => {
    const RUN = { type: "function", function: { name: "run_command", parameters: { type: "object", properties: { CommandLine: { type: "string" }, toolSummary: { type: "string" } }, required: ["CommandLine", "toolSummary"] } } }
    set("AGY_PATH", current)
    set("FAKE_TUI_CALL", JSON.stringify({ name: "run_command", arguments: { CommandLine: "pwd" } }))
    for (const f of [record, `${record}.result`, `${record}.turn`]) fs.rmSync(f, { force: true })
    const ask = (body) => handle(home, "agy-tui://local/chat/completions", { method: "POST", body: JSON.stringify({ model: "gemini-3.1-pro-low", tools: [RUN], stream: true, ...body }) })
    try {
      const { events } = await readStream(await ask({ messages: asked }))
      const parsed = events.filter((e) => e !== "[DONE]").map((e) => JSON.parse(e).choices[0])
      const [tool] = parsed.find((c) => c.delta.tool_calls).delta.tool_calls
      expect(JSON.parse(tool.function.arguments)).toEqual({ CommandLine: "pwd", toolSummary: "looking" })
      const message = { role: "assistant", content: "Let me look.", tool_calls: [{ id: tool.id, type: "function", function: tool.function }] }
      const { events: e2 } = await readStream(await ask({ messages: [...asked, message, { role: "tool", tool_call_id: tool.id, content: "/w" }] }))
      expect(e2.filter((e) => e !== "[DONE]").map((e) => JSON.parse(e).choices[0]).at(-1).finish_reason).toBe("stop")
    } finally {
      delete process.env.FAKE_TUI_CALL
    }
  }, 30_000)

  // Claude Code sends a reminder beside a tool_result, and a tool's image
  // comes in a user message after its result (magpie's gateway): the
  // result goes to the agy that waits on it all the same, with them, not
  // the whole chat into a new agy as a new conversation, whose prompt the
  // model's cache has never seen (plugins#1963)
  test("a call's result with notes the client sent after it goes on in the same agy, the notes with the result", async () => {
    await withCall(async () => {
      const first = (await (await call({ messages: asked })).json()).choices[0]
      expect(first.finish_reason).toBe("tool_calls")
      const r = JSON.parse(fs.readFileSync(record, "utf8"))
      const res = await call({ messages: [
        ...asked,
        first.message,
        { role: "tool", tool_call_id: "call_fake1", content: "hello from a.txt" },
        { role: "user", content: [{ type: "text", text: "[From the result of read (tool call call_fake1):]" }, { type: "text", text: "<system-reminder>\nA reminder.\n</system-reminder>" }] },
      ] })
      expect(res.status).toBe(200)
      const second = (await res.json()).choices[0]
      expect(second.finish_reason).toBe("stop")
      expect(second.message.content).toBe("the fake's answer after the tool")
      expect(JSON.parse(fs.readFileSync(`${record}.result`, "utf8"))).toEqual({ id: "call_fake1", isError: false, content: [
        { type: "text", text: "hello from a.txt" },
        { type: "text", text: "[User message after the tool result]" },
        { type: "text", text: "[From the result of read (tool call call_fake1):]" },
        { type: "text", text: "<system-reminder>\nA reminder.\n</system-reminder>" },
      ] })
      // the same agy: started once, nothing typed in again
      expect(JSON.parse(fs.readFileSync(record, "utf8")).dir).toBe(r.dir)
      expect(JSON.parse(fs.readFileSync(`${record}.turn`, "utf8")).prompt).toBe("read a.txt for me")
      expect(await gone(r.dir)).toBe(true)
    })
  }, 30_000)

  // Alma ends its turn on a call (AttemptCompletion) and sends the call's
  // result with the user's next turn, its own answers among it
  test("a turn that ended on a call goes on in the same agy when the result comes with the client's own answer and the user's next messages after it", async () => {
    await withCall(async () => {
      const first = (await (await call({ messages: asked })).json()).choices[0]
      expect(first.finish_reason).toBe("tool_calls")
      const r = JSON.parse(fs.readFileSync(record, "utf8"))
      const res = await call({ messages: [
        ...asked,
        first.message,
        { role: "tool", tool_call_id: "call_fake1", content: "hello from a.txt" },
        { role: "user", content: "and b.txt?" },
        { role: "assistant", content: "Handed to a background run." },
        { role: "user", content: "thanks, what did a.txt say?" },
      ] })
      expect(res.status).toBe(200)
      expect((await res.json()).choices[0].message.content).toBe("the fake's answer after the tool")
      expect(JSON.parse(fs.readFileSync(`${record}.result`, "utf8"))).toEqual({ id: "call_fake1", isError: false, content: [
        { type: "text", text: "hello from a.txt" },
        { type: "text", text: "[User message after the tool result]" },
        { type: "text", text: "and b.txt?" },
        { type: "text", text: "[Assistant message after the tool result]" },
        { type: "text", text: "Handed to a background run." },
        { type: "text", text: "[User message after the tool result]" },
        { type: "text", text: "thanks, what did a.txt say?" },
      ] })
      // the same agy, nothing replayed
      expect(JSON.parse(fs.readFileSync(record, "utf8")).dir).toBe(r.dir)
      expect(JSON.parse(fs.readFileSync(`${record}.turn`, "utf8")).prompt).toBe("read a.txt for me")
      expect(await gone(r.dir)).toBe(true)
    })
  }, 30_000)

  test("an ordinary follow-up after a completed tool turn is not traced as a tool continuation", async () => {
    const traces = []
    const origError = console.error
    const wasTrace = process.env.AGY_TUI_TRACE_RESUME
    process.env.AGY_TUI_TRACE_RESUME = "1"
    console.error = (...args) => {
      if (typeof args[0] === "string") {
        try {
          const parsed = JSON.parse(args[0])
          if (parsed?.event === "tool_continuation") traces.push(parsed)
        } catch {}
      }
      origError(...args)
    }
    try {
      await withCall(async () => {
        const first = (await (await call({ messages: asked })).json()).choices[0]
        expect(first.finish_reason).toBe("tool_calls")
        const toolResult = { role: "tool", tool_call_id: "call_fake1", content: "hello from a.txt" }
        const second = (await (await call({ messages: [...asked, first.message, toolResult] })).json()).choices[0]
        expect(second.finish_reason).toBe("stop")
        expect(traces.some((t) => t.outcome === "resumed")).toBe(true)

        // Now send an ordinary follow-up after the model's own answer:
        // call -> result -> model's answer -> user. It must not be treated
        // or traced as a tool continuation (no replay / no_matching_parked_turn).
        traces.length = 0
        delete process.env.FAKE_TUI_CALL
        const thirdRes = await call({ messages: [
          ...asked,
          first.message,
          toolResult,
          second.message,
          { role: "user", content: "thanks, what else?" },
        ] })
        expect(thirdRes.status).toBe(200)
        expect(traces).toEqual([])
      })
    } finally {
      console.error = origError
      if (wasTrace == null) delete process.env.AGY_TUI_TRACE_RESUME
      else process.env.AGY_TUI_TRACE_RESUME = wasTrace
    }
  }, 30_000)

  test("streamed, the text before a call comes, then the call; the rest after the result, not again what came before", async () => {
    await withCall(async () => {
      const { events } = await readStream(await call({ stream: true, messages: asked }))
      const parsed = events.filter((e) => e !== "[DONE]").map((e) => JSON.parse(e).choices[0])
      expect(parsed.map((c) => c.delta.content ?? "").join("")).toBe("Let me look.")
      expect(parsed.find((c) => c.delta.tool_calls)?.delta.tool_calls).toEqual([{ index: 0, id: "call_fake1", type: "function", function: { name: "read", arguments: '{"path":"a.txt"}' } }])
      expect(parsed.at(-1).finish_reason).toBe("tool_calls")
      expect(events.at(-1)).toBe("[DONE]")
      // each response, the model call it waited on
      expect(JSON.parse(events.at(-2)).usage).toEqual({ prompt_tokens: 1200, completion_tokens: 30, total_tokens: 1230, prompt_tokens_details: { cached_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 10 } })
      const message = { role: "assistant", content: "Let me look.", tool_calls: [{ id: "call_fake1", type: "function", function: { name: "read", arguments: '{"path":"a.txt"}' } }] }
      const { events: e2 } = await readStream(await call({ stream: true, messages: [...asked, message, { role: "tool", tool_call_id: "call_fake1", content: [{ type: "text", text: "hello" }] }] }))
      const p2 = e2.filter((e) => e !== "[DONE]").map((e) => JSON.parse(e).choices[0])
      expect(p2.map((c) => c.delta.content ?? "").join("")).toBe("the fake's answer after the tool")
      expect(p2.at(-1).finish_reason).toBe("stop")
      expect(JSON.parse(e2.at(-2)).usage).toEqual({ prompt_tokens: 1400, completion_tokens: 50, total_tokens: 1450, prompt_tokens_details: { cached_tokens: 1100 }, completion_tokens_details: { reasoning_tokens: 0 } })
    })
  }, 30_000)

  // Blues on Discord: agy's model writing a call's long arguments says no
  // word for minutes, and a client that times out on events skips the
  // comment. While the arguments grow, it hears an empty delta; while
  // nothing does, only the comment, so a stuck agy still looks stuck
  for (const [shape, { env, pulses }] of Object.entries({
    "while the model writes a call's arguments, the client hears an empty delta now and then": { env: "FAKE_TUI_CALL_GROW_MS", pulses: true },
    "while nothing grows, the client hears only the comment": { env: "FAKE_TUI_CALL_STALL_MS", pulses: false },
  })) {
    test(`streamed, ${shape} (Blues on Discord)`, async () => {
      await withCall(async () => {
        set("AGY_TUI_KEEPALIVE_MS", "200")
        set(env, "1500")
        try {
          const text = await (await call({ stream: true, messages: asked })).text()
          const frames = text.split("\n\n")
          const parsed = frames.filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)).choices[0])
          const empty = parsed.filter((c) => c && !Object.keys(c.delta).length && c.finish_reason === null)
          const comments = frames.filter((l) => l === ": working")
          expect(parsed.map((c) => c.delta.content ?? "").join("")).toBe("Let me look.")
          expect(parsed.find((c) => c.delta.tool_calls)?.delta.tool_calls[0].id).toBe("call_fake1")
          expect(parsed.at(-1).finish_reason).toBe("tool_calls")
          if (pulses) {
            // ~6 in 1.5s at 200ms; the turn's first text and its call
            // leave room on both sides
            expect(empty.length).toBeGreaterThanOrEqual(2)
          } else {
            expect(empty).toEqual([])
            expect(comments.length).toBeGreaterThanOrEqual(2)
          }
        } finally {
          delete process.env[env]
          delete process.env.AGY_TUI_KEEPALIVE_MS
        }
      })
    }, 30_000)
  }

  test("streamed, a call agy turned down before it reached the client shows in the thinking as tried again, not run on into the try before (Blues on Discord)", async () => {
    await withCall(async () => {
      set("FAKE_TUI_CALL_REJECTED", "1")
      try {
        const { events } = await readStream(await call({ stream: true, messages: asked }))
        const parsed = events.filter((e) => e !== "[DONE]").map((e) => JSON.parse(e).choices[0])
        expect(parsed.map((c) => c.delta.reasoning_content ?? "").join("")).toBe(`dispatching it\n\n${RETRIED}\n\nthe arguments again`)
        const calls = parsed.find((c) => c.delta.tool_calls)?.delta.tool_calls
        expect(calls.map((c) => c.id)).toEqual(["call_fake1"])
        // the answer after the call's result is the model going on, no retry
        const message = { role: "assistant", content: parsed.map((c) => c.delta.content ?? "").join(""), tool_calls: calls.map(({ index, ...c }) => c) }
        const { events: e2 } = await readStream(await call({ stream: true, messages: [...asked, message, { role: "tool", tool_call_id: "call_fake1", content: "hello" }] }))
        const p2 = e2.filter((e) => e !== "[DONE]").map((e) => JSON.parse(e).choices[0])
        expect(p2.map((c) => c.delta.content ?? "").join("")).toBe("the fake's answer after the tool")
        expect(p2.map((c) => c.delta.reasoning_content ?? "").join("")).toBe("")
        expect(p2.at(-1).finish_reason).toBe("stop")
      } finally {
        delete process.env.FAKE_TUI_CALL_REJECTED
      }
    })
  }, 30_000)

  test("parked tool calls with the same ID are isolated by caller, session, and subagent", async () => {
    await withCall(async () => {
      const scopes = [
        { "x-magpie-caller-id": "alice", "x-magpie-session": "same" },
        { "x-magpie-caller-id": "bob", "x-magpie-session": "same" },
        { "x-magpie-caller-id": "alice", "x-magpie-session": "another" },
        { "x-magpie-caller-id": "alice", "x-magpie-session": "same", "x-magpie-subagent": "child" },
      ]
      const first = await Promise.all(scopes.map(async (headers) => {
        const response = await call({ messages: asked }, headers)
        expect(response.status).toBe(200)
        const { choices: [result], usage } = await response.json()
        expect(result.finish_reason).toBe("tool_calls")
        expect(result.message.tool_calls[0].id).toBe("call_fake1")
        expect(usage.prompt_tokens).toBe(1200)
        return result.message
      }))
      for (const [i, headers] of scopes.entries()) {
        const content = `result for request ${i}`
        const response = await call({ messages: [...asked, first[i], { role: "tool", tool_call_id: "call_fake1", content }] }, headers)
        expect(response.status).toBe(200)
        const { choices: [result], usage } = await response.json()
        expect(result.finish_reason).toBe("stop")
        expect(usage.prompt_tokens_details.cached_tokens).toBe(1100)
        expect(JSON.parse(fs.readFileSync(`${record}.result`, "utf8")).content).toBe(content)
      }
    })
  }, 30_000)

  // rubbzha on X: requests with no session header, typing the same first
  // line at once, got each other's answers (8 of 30 runs). Each turn's
  // agy writes its request at once and its answer later, the first turn
  // last, so every terminal sees the others' conversations with its own
  // first line before its own answer is in; agy's store ties each one to
  // the terminal that typed it
  test("turns with no session header typing the same first line at once each get their own answer", async () => {
    set("AGY_PATH", current)
    set("FAKE_TUI_ANSWER_LAST_LINE", "1")
    try {
      const n = 6
      for (let round = 0; round < 3; round++) {
        const asks = Array.from({ length: n }, (_, i) => `question ${round}-${i} after ${(n - i) * 150}ms`)
        const answers = await Promise.all(asks.map(async (last) => {
          const res = await handle(home, "agy-tui://local/chat/completions", {
            method: "POST",
            body: JSON.stringify({ model: "gemini-3.1-pro-low", messages: [{ role: "user", content: `Summarize the text below.\n\n${last}` }] }),
          })
          expect(res.status).toBe(200)
          return (await res.json()).choices[0].message.content
        }))
        expect(answers).toEqual(asks.map((last) => `answer to ${last}`))
      }
    } finally {
      delete process.env.FAKE_TUI_ANSWER_LAST_LINE
    }
  }, 60_000)

  // agy 1.5.23 runs a step's MCP calls one at a time, each after the one
  // before has its result (its store's step times): with parallel calls
  // allowed, each call after the first still comes as a response of its
  // own, and none has a model call behind it. Its usage is one cached
  // token, never none: a relay in front of magpie (new-api) bills a reply
  // without a prompt count as the whole request body, uncached.
  const HANDOFF = { prompt_tokens: 1, completion_tokens: 0, total_tokens: 1, prompt_tokens_details: { cached_tokens: 1 } }
  test("agy calling a step's tools one at a time: each later call's response counts one cached token, the step's real usage only once", async () => {
    await withCall(async () => {
      set("FAKE_TUI_CALL", JSON.stringify([
        { name: "read", arguments: { path: "a.txt" } },
        { name: "read", arguments: { path: "b.txt" } },
        { name: "read", arguments: { path: "c.txt" } },
      ]))
      set("FAKE_TUI_SERIAL_CALLS", "1")
      fs.rmSync(`${record}.results`, { force: true })
      try {
        const request = async (messages) => (await call({ messages })).json()
        let messages = asked
        const replies = []
        for (let i = 0; i < 3; i++) {
          const reply = await request(messages)
          expect(reply.choices[0].finish_reason).toBe("tool_calls")
          const message = reply.choices[0].message
          expect(message.tool_calls.map((tool) => tool.id)).toEqual([`call_fake${i + 1}`])
          replies.push(reply)
          messages = [...messages, message, { role: "tool", tool_call_id: `call_fake${i + 1}`, content: `R${i + 1}` }]
        }
        // the step's own call, its real counts
        expect(replies[0].usage.prompt_tokens).toBe(1200)
        expect(replies[0].usage.magpie_usage_state).toBeUndefined()
        // the handoffs: a count a relay keeps, never a prompt of 0
        for (const reply of replies.slice(1)) {
          expect(reply.usage).toEqual({ ...HANDOFF, magpie_usage_state: "tool_handoff" })
          expect(reply.usage.prompt_tokens).toBeGreaterThan(0)
        }
        const last = await request(messages)
        expect(last.choices[0].finish_reason).toBe("stop")
        expect(last.usage.prompt_tokens).toBe(1400)
        expect(JSON.parse(fs.readFileSync(`${record}.results`, "utf8")).map((r) => [r.id, r.content])).toEqual([
          ["call_fake1", "R1"], ["call_fake2", "R2"], ["call_fake3", "R3"],
        ])
      } finally {
        delete process.env.FAKE_TUI_SERIAL_CALLS
      }
    })
  }, 30_000)

  test("streamed, a handoff's last chunk carries the one cached token", async () => {
    await withCall(async () => {
      set("FAKE_TUI_CALL", JSON.stringify([
        { name: "read", arguments: { path: "a.txt" } },
        { name: "read", arguments: { path: "b.txt" } },
      ]))
      set("FAKE_TUI_SERIAL_CALLS", "1")
      const usageOfStream = async (messages) => {
        const text = await (await call({ messages, stream: true })).text()
        const chunks = text.split("\n\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)))
        const calls = chunks.flatMap((c) => c.choices?.[0]?.delta?.tool_calls ?? [])
        return { calls, usage: chunks.at(-1).usage, finish: chunks.at(-1).choices[0].finish_reason }
      }
      try {
        const first = await usageOfStream(asked)
        expect(first.calls.map((c) => c.id)).toEqual(["call_fake1"])
        expect(first.usage.prompt_tokens).toBe(1200)
        const afterFirst = [...asked, { role: "assistant", content: null, tool_calls: first.calls.map(({ index, ...c }) => c) }, { role: "tool", tool_call_id: "call_fake1", content: "A" }]
        const second = await usageOfStream(afterFirst)
        expect(second.finish).toBe("tool_calls")
        expect(second.calls.map((c) => c.id)).toEqual(["call_fake2"])
        expect(second.usage).toEqual({ ...HANDOFF, magpie_usage_state: "tool_handoff" })
        const last = await usageOfStream([...afterFirst, { role: "assistant", content: null, tool_calls: second.calls.map(({ index, ...c }) => c) }, { role: "tool", tool_call_id: "call_fake2", content: "B" }])
        expect(last.finish).toBe("stop")
        expect(last.usage.prompt_tokens).toBe(1400)
      } finally {
        delete process.env.FAKE_TUI_SERIAL_CALLS
      }
    })
  }, 30_000)

  test("a confirmed tool batch is delivered together and accepts reversed results", async () => {
    await withCall(async () => {
      set("FAKE_TUI_CALL", JSON.stringify([
        { name: "read", arguments: { path: "a.txt" } },
        { name: "read", arguments: { path: "b.txt" } },
      ]))
      set("FAKE_TUI_USAGE_DELAY_MS", "520")
      try {
        const first = (await (await call({ messages: asked })).json())
        const message = first.choices[0].message
        expect(message.tool_calls.map((tool) => tool.id)).toEqual(["call_fake1", "call_fake2"])
        expect(first.usage.prompt_tokens).toBe(1200)
        const answer = await (await call({ messages: [
          ...asked, message,
          { role: "tool", tool_call_id: "call_fake2", content: "B" },
          { role: "tool", tool_call_id: "call_fake1", content: "A" },
        ] })).json()
        expect(answer.choices[0].finish_reason).toBe("stop")
        expect(answer.usage.prompt_tokens).toBe(1400)
        expect(JSON.parse(fs.readFileSync(`${record}.results`, "utf8"))).toEqual([
          { id: "call_fake2", content: "B", isError: false },
          { id: "call_fake1", content: "A", isError: false },
        ])
      } finally {
        delete process.env.FAKE_TUI_USAGE_DELAY_MS
      }
    })
  }, 30_000)

  test("serial policy labels the second tool delivery without counting the first generation again", async () => {
    await withCall(async () => {
      set("FAKE_TUI_CALL", JSON.stringify([
        { name: "read", arguments: { path: "a.txt" } },
        { name: "read", arguments: { path: "b.txt" } },
      ]))
      const request = async (messages) => (await call({ messages, parallel_tool_calls: false })).json()
      const first = await request(asked)
      expect(first.choices[0].message.tool_calls.map((tool) => tool.id)).toEqual(["call_fake1"])
      expect(first.usage.prompt_tokens).toBe(1200)
      const afterFirst = [...asked, first.choices[0].message, { role: "tool", tool_call_id: "call_fake1", content: "A" }]
      const second = await request(afterFirst)
      expect(second.choices[0].message.tool_calls.map((tool) => tool.id)).toEqual(["call_fake2"])
      expect(second.usage).toEqual({ ...HANDOFF, magpie_usage_state: "tool_handoff" })
      const last = await request([...afterFirst, second.choices[0].message, { role: "tool", tool_call_id: "call_fake2", content: "B" }])
      expect(last.choices[0].finish_reason).toBe("stop")
      expect(last.usage.prompt_tokens).toBe(1400)
    })
  }, 30_000)

  test("late usage is recovered once when the next callback belongs to the same generation", async () => {
    await withCall(async () => {
      set("FAKE_TUI_CALL", JSON.stringify([
        { name: "read", arguments: { path: "a.txt" } },
        { name: "read", arguments: { path: "b.txt" } },
      ]))
      // well past the first response's wait for its counts (up to ~2s),
      // and waited on as a state, not a duration
      set("FAKE_TUI_USAGE_DELAY_MS", "6000")
      fs.rmSync(`${record}.usage`, { force: true })
      try {
        const request = async (messages) => (await call({ messages, parallel_tool_calls: false })).json()
        const first = await request(asked)
        expect(first.usage).toEqual({ magpie_usage_state: "unavailable" })
        while (!fs.existsSync(`${record}.usage`)) await Bun.sleep(50)
        const afterFirst = [...asked, first.choices[0].message, { role: "tool", tool_call_id: "call_fake1", content: "A" }]
        const second = await request(afterFirst)
        expect(second.usage).toEqual({
          ...HANDOFF,
          magpie_usage_state: "tool_handoff",
          magpie_deferred: { prompt_tokens: 1200, completion_tokens: 30, cached_tokens: 0, cache_write_tokens: 0 },
        })
        const last = await request([...afterFirst, second.choices[0].message, { role: "tool", tool_call_id: "call_fake2", content: "B" }])
        expect(last.usage.prompt_tokens).toBe(1400)
        expect(last.usage.magpie_deferred).toBeUndefined()
      } finally {
        delete process.env.FAKE_TUI_USAGE_DELAY_MS
      }
    })
  }, 30_000)

  // plugins#2281: a turn parks only once its step is generated and its
  // call is on the way to the client, so a full table or a retry's stale
  // wait never fails it with a 503
  test("a second wait for the same call replaces the first, and the result goes to the newer turn", async () => {
    await withCall(async () => {
      const first = await call({ messages: asked })
      expect(first.status).toBe(200)
      const older = JSON.parse(fs.readFileSync(record, "utf8"))
      const retry = await call({ messages: asked })
      expect(retry.status).toBe(200)
      const again = (await retry.json()).choices[0]
      expect(again.finish_reason).toBe("tool_calls")
      expect(again.message.tool_calls[0].id).toBe("call_fake1")
      const newer = JSON.parse(fs.readFileSync(record, "utf8"))
      expect(newer.dir).not.toBe(older.dir)
      // the stale wait is closed, its files with it
      expect(await gone(older.dir)).toBe(true)
      const res = await call({ messages: [...asked, again.message, { role: "tool", tool_call_id: "call_fake1", content: "hello" }] })
      expect(res.status).toBe(200)
      expect((await res.json()).choices[0].message.content).toBe("the fake's answer after the tool")
      expect(JSON.parse(fs.readFileSync(`${record}.result`, "utf8")).content).toBe("hello")
      expect(await gone(newer.dir)).toBe(true)
    })
  }, 30_000)

  test("at AGY_TUI_MAX_PARKED waits, the oldest goes for the turn that just stopped, and its result is answered from the chat", async () => {
    await withCall(async () => {
      // agy's store ties each scoped conversation to its terminal, as the
      // two type the same words
      set("AGY_TUI_MAX_PARKED", "1")
      try {
        const alice = { "x-magpie-caller-id": "alice", "x-magpie-session": "s" }
        const bob = { "x-magpie-caller-id": "bob", "x-magpie-session": "s" }
        const a = await call({ messages: asked }, alice)
        expect(a.status).toBe(200)
        const aReply = (await a.json()).choices[0]
        const aTurn = JSON.parse(fs.readFileSync(record, "utf8"))
        const b = await call({ messages: asked }, bob)
        expect(b.status).toBe(200)
        const bReply = (await b.json()).choices[0]
        expect(bReply.finish_reason).toBe("tool_calls")
        const bTurn = JSON.parse(fs.readFileSync(record, "utf8"))
        // alice's wait made the room
        expect(await gone(aTurn.dir)).toBe(true)
        expect(fs.existsSync(bTurn.dir)).toBe(true)
        // bob's result goes to his waiting agy
        const bRes = await call({ messages: [...asked, bReply.message, { role: "tool", tool_call_id: "call_fake1", content: "for bob" }] }, bob)
        expect(bRes.status).toBe(200)
        expect((await bRes.json()).choices[0].message.content).toBe("the fake's answer after the tool")
        expect(JSON.parse(fs.readFileSync(`${record}.result`, "utf8")).content).toBe("for bob")
        // alice's starts a turn of its own, the conversation typed in
        delete process.env.FAKE_TUI_CALL
        fs.rmSync(`${record}.result`, { force: true })
        const aRes = await call({ messages: [...asked, aReply.message, { role: "tool", tool_call_id: "call_fake1", content: "for alice" }] }, alice)
        expect(aRes.status).toBe(200)
        expect((await aRes.json()).choices[0].message.content).toBe("the fake's answer")
        expect(JSON.parse(fs.readFileSync(`${record}.turn`, "utf8")).prompt).toContain("for alice")
        expect(fs.existsSync(`${record}.result`)).toBe(false)
      } finally {
        delete process.env.AGY_TUI_MAX_PARKED
      }
    })
  }, 30_000)

  test("a result no agy waits on any more (gone past its wait) starts a turn of its own, the conversation typed in", async () => {
    await withCall(async () => {
      set("AGY_TUI_PARK_TIMEOUT_MS", "300")
      try {
        const first = (await (await call({ messages: asked })).json()).choices[0]
        const r = JSON.parse(fs.readFileSync(record, "utf8"))
        // the parked turn ends at its wait, its files with it
        expect(await gone(r.dir)).toBe(true)
        delete process.env.FAKE_TUI_CALL
        const res = await call({ messages: [...asked, first.message, { role: "tool", tool_call_id: "call_fake1", content: "hello" }] })
        expect(res.status).toBe(200)
        expect((await res.json()).choices[0].message.content).toBe("the fake's answer")
        expect(JSON.parse(fs.readFileSync(`${record}.turn`, "utf8")).prompt).toBe('User: read a.txt for me\n\nAssistant: Let me look.\n\nTool: [result of the assistant\'s call read {"path":"a.txt"} (call_fake1)]\nhello')
        expect(fs.existsSync(`${record}.result`)).toBe(false)
      } finally {
        delete process.env.AGY_TUI_PARK_TIMEOUT_MS
      }
    })
  }, 30_000)

  test("the generation deadline restarts when a parked tool result arrives", async () => {
    await withCall(async () => {
      const previous = process.env.AGY_TUI_TURN_TIMEOUT_MS
      // The fake answers 300ms after the result, plus its MCP relay: a
      // 2s turn leaves a loaded machine room, and the 2.5s wait outlasts
      // a deadline that wasn't restarted.
      process.env.AGY_TUI_TURN_TIMEOUT_MS = "2000"
      try {
        const first = (await (await call({ messages: asked })).json()).choices[0]
        expect(first.finish_reason).toBe("tool_calls")
        await Bun.sleep(2500)
        const second = await call({
          messages: [...asked, first.message, { role: "tool", tool_call_id: "call_fake1", content: "hello" }],
        })
        expect(second.status).toBe(200)
        expect((await second.json()).choices[0].finish_reason).toBe("stop")
      } finally {
        if (previous === undefined) delete process.env.AGY_TUI_TURN_TIMEOUT_MS
        else process.env.AGY_TUI_TURN_TIMEOUT_MS = previous
      }
    })
  }, 30_000)

  test("a tool result followed by translated user text resumes the parked terminal", async () => {
    await withCall(async () => {
      const first = (await (await call({ messages: asked })).json()).choices[0]
      expect(first.finish_reason).toBe("tool_calls")
      const started = fs.readFileSync(`${record}.turn`, "utf8")
      const messages = [
        ...asked,
        first.message,
        { role: "tool", tool_call_id: "call_fake1", content: "error reading a.txt", is_error: true },
        { role: "user", content: "<system-reminder>Keep the error.</system-reminder>" },
        { role: "user", content: [{ type: "text", text: "Describe this screenshot." }] },
      ]
      const res = await call({ messages })
      const { choices: [answer], usage } = await res.json()
      expect(res.status).toBe(200)
      expect(answer.finish_reason).toBe("stop")
      expect(usage.prompt_tokens_details.cached_tokens).toBe(1100)
      expect(fs.readFileSync(`${record}.turn`, "utf8")).toBe(started)
      expect(JSON.parse(fs.readFileSync(`${record}.result`, "utf8"))).toEqual({
        id: "call_fake1",
        isError: true,
        content: [
          { type: "text", text: "error reading a.txt" },
          { type: "text", text: "[User message after the tool result]" },
          { type: "text", text: "<system-reminder>Keep the error.</system-reminder>" },
          { type: "text", text: "[User message after the tool result]" },
          { type: "text", text: "Describe this screenshot." },
        ],
      })
      delete process.env.FAKE_TUI_CALL
      fs.rmSync(`${record}.result`)
      const retry = await call({ messages })
      expect(retry.status).toBe(200)
      await retry.json()
      expect(fs.existsSync(`${record}.result`)).toBe(false)
    })
  }, 30_000)

  // a parked agy runs the model, level and tools its turn was started with:
  // a result that comes with another model, level or tools isn't given to
  // it, the old model answering under the new one's name, but replayed in
  // an agy started for them
  test("a call's result asked of another model, level or set of tools is replayed in a new agy, not taken by the parked one", async () => {
    const WRITE = { type: "function", function: { name: "write", description: "Write a file", parameters: { type: "object", properties: { path: { type: "string" } } } } }
    const cases = [
      ["another model", { model: "gemini-3.1-pro-low" }, { model: "gemini-3.1-pro-high" }, "gemini-3.1-pro-high", undefined],
      ["another level", { model: "claude-opus-5-5" }, { model: "claude-opus-5-5" }, "claude-opus-5-5-low", { "X-Magpie-Effort": "low" }],
      ["a tool added", {}, { tools: [READ, WRITE] }, "gemini-3.1-pro-low", undefined],
      ["the tools gone", {}, { tools: [] }, "gemini-3.1-pro-low", undefined],
    ]
    // the account lists every model the cases ask (one it doesn't list is
    // refused before agy starts)
    fs.writeFileSync(path.join(home, "magpie-models.json"), JSON.stringify({ version: 1, fetchedAt: 1, list: parseModels(`${AGY_MODELS}gemini-3.1-pro-low  Gemini 3.1 Pro (Low)\ngemini-3.1-pro-high  Gemini 3.1 Pro (High)\n`) }))
    try {
      for (const [, before, after, agyModel, headers] of cases) {
        await withCall(async () => {
          const first = (await (await call({ ...before, messages: asked })).json()).choices[0]
          expect(first.finish_reason).toBe("tool_calls")
          const parkedRec = JSON.parse(fs.readFileSync(record, "utf8"))
          delete process.env.FAKE_TUI_CALL
          const res = await call({ ...before, ...after, messages: [...asked, first.message, { role: "tool", tool_call_id: "call_fake1", content: "hello from a.txt" }] }, headers)
          expect(res.status).toBe(200)
          const answer = await res.json()
          expect(answer.choices[0].finish_reason).toBe("stop")
          expect(answer.model).toBe(after.model ?? before.model ?? "gemini-3.1-pro-low")
          // the parked agy never had the result, and is gone
          expect(fs.existsSync(`${record}.result`)).toBe(false)
          expect(await gone(parkedRec.dir)).toBe(true)
          // a new agy, at the model asked, with the chat typed in
          const rec = JSON.parse(fs.readFileSync(record, "utf8"))
          expect(rec.dir).not.toBe(parkedRec.dir)
          expect(rec.args[rec.args.indexOf("--model") + 1]).toBe(agyModel)
          expect(JSON.parse(fs.readFileSync(`${record}.turn`, "utf8")).prompt).toContain("hello from a.txt")
        })
      }
    } finally {
      fs.rmSync(path.join(home, "magpie-models.json"), { force: true })
    }
  }, 120_000)

  // Mid-turn tool list growth (e.g. ToolSearch loading deferred tools or an
  // MCP server connecting between a call and its result) intentionally closes
  // the parked agy and triggers a full replay so the new agy has the new tools.
  test("tools growing between a call and its result closes the parked agy and replays with the expanded tool list", async () => {
    const WRITE = { type: "function", function: { name: "write", description: "Write a file", parameters: { type: "object", properties: { path: { type: "string" } } } } }
    const SEARCH = { type: "function", function: { name: "search", description: "Search files", parameters: { type: "object", properties: { query: { type: "string" } } } } }
    const traces = []
    const origError = console.error
    const wasTrace = process.env.AGY_TUI_TRACE_RESUME
    process.env.AGY_TUI_TRACE_RESUME = "1"
    console.error = (...args) => {
      if (typeof args[0] === "string") {
        try {
          const parsed = JSON.parse(args[0])
          if (parsed?.event === "tool_continuation") traces.push(parsed)
        } catch {}
      }
      origError(...args)
    }
    try {
      await withCall(async () => {
        const first = (await (await call({ tools: [READ], messages: asked })).json()).choices[0]
        expect(first.finish_reason).toBe("tool_calls")
        const parkedRec = JSON.parse(fs.readFileSync(record, "utf8"))
        expect(parkedRec.tools.map((t) => t.name)).toEqual(["read"])

        delete process.env.FAKE_TUI_CALL
        const res = await call({
          tools: [READ, WRITE, SEARCH],
          messages: [...asked, first.message, { role: "tool", tool_call_id: "call_fake1", content: "hello from a.txt" }],
        })
        expect(res.status).toBe(200)
        const answer = await res.json()
        expect(answer.choices[0].finish_reason).toBe("stop")
        // parked agy was closed without receiving the result, traced as model_or_tools_changed
        expect(fs.existsSync(`${record}.result`)).toBe(false)
        expect(await gone(parkedRec.dir)).toBe(true)
        expect(traces).toContainEqual(expect.objectContaining({ outcome: "replay", reason: "model_or_tools_changed" }))
        // a fresh agy started with all expanded tools and replayed the conversation
        const rec = JSON.parse(fs.readFileSync(record, "utf8"))
        expect(rec.dir).not.toBe(parkedRec.dir)
        expect(rec.tools.map((t) => t.name)).toEqual(["read", "write", "search"])
        expect(JSON.parse(fs.readFileSync(`${record}.turn`, "utf8")).prompt).toContain("hello from a.txt")
      })
    } finally {
      console.error = origError
      if (wasTrace == null) delete process.env.AGY_TUI_TRACE_RESUME
      else process.env.AGY_TUI_TRACE_RESUME = wasTrace
    }
  }, 60_000)

  // plugins#3041: magpie hands the plugin a body as the client sent it, or
  // re-encoded with every object's keys sorted when it lowers a group
  // member's reply limit. The same tools in the other key order are the
  // same tools: the parked agy takes the result.
  test("a call's result whose tools come with their keys in another order goes on in the parked agy (#3041)", async () => {
    const reordered = { function: { parameters: { required: ["path"], properties: { path: { type: "string" } }, type: "object" }, description: "Read a file", name: "read" }, type: "function" }
    expect(JSON.stringify(reordered)).not.toBe(JSON.stringify(READ))
    expect(reordered).toEqual(READ)
    await withCall(async () => {
      const first = (await (await call({ messages: asked })).json()).choices[0]
      expect(first.finish_reason).toBe("tool_calls")
      const r = JSON.parse(fs.readFileSync(record, "utf8"))
      delete process.env.FAKE_TUI_CALL
      const res = await call({ tools: [reordered], messages: [...asked, first.message, { role: "tool", tool_call_id: "call_fake1", content: "hello from a.txt" }] })
      expect(res.status).toBe(200)
      const second = (await res.json()).choices[0]
      expect(second.finish_reason).toBe("stop")
      expect(second.message.content).toBe("the fake's answer after the tool")
      // the parked agy got the result, and no new agy was started
      expect(JSON.parse(fs.readFileSync(`${record}.result`, "utf8"))).toEqual({ id: "call_fake1", content: "hello from a.txt", isError: false })
      expect(JSON.parse(fs.readFileSync(record, "utf8")).dir).toBe(r.dir)
    })
  }, 30_000)

  // plugins#3041: the body magpie re-encodes sorts the keys of the history's
  // image parts too; the parked agy still takes the result
  test("a call's result whose history has an image with keys in another order goes on in the parked agy (#3041)", async () => {
    const history = [{ role: "user", content: [
      { type: "text", text: "read a.txt for me" },
      { type: "image_url", image_url: { url: pngURL, detail: "high" } },
    ] }]
    await withCall(async () => {
      const first = (await (await call({ messages: history })).json()).choices[0]
      expect(first.finish_reason).toBe("tool_calls")
      const r = JSON.parse(fs.readFileSync(record, "utf8"))
      delete process.env.FAKE_TUI_CALL
      const keyOrder = (v) => Array.isArray(v) ? v.map(keyOrder) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, keyOrder(v[k])])) : v
      const messages = [...history, first.message, { role: "tool", tool_call_id: "call_fake1", content: "hello from a.txt" }]
      const res = await call(keyOrder({ tools: [READ], messages }))
      expect(res.status).toBe(200)
      const second = (await res.json()).choices[0]
      expect(second.finish_reason).toBe("stop")
      expect(second.message.content).toBe("the fake's answer after the tool")
      expect(JSON.parse(fs.readFileSync(record + ".result", "utf8"))).toEqual({ id: "call_fake1", content: "hello from a.txt", isError: false })
      expect(JSON.parse(fs.readFileSync(record, "utf8")).dir).toBe(r.dir)
    })
  }, 30_000)

  test("a tool result with video is replayed when the waiting MCP call cannot carry it", async () => {
    await withCall(async () => {
      const first = (await (await call({ messages: asked })).json()).choices[0]
      expect(first.finish_reason).toBe("tool_calls")
      delete process.env.FAKE_TUI_CALL
      const res = await call({ messages: [
        ...asked,
        first.message,
        { role: "tool", tool_call_id: "call_fake1", content: [
          { type: "text", text: "The captured clip." },
          { type: "video_url", video_url: { url: mp4URL } },
        ] },
      ] })
      expect(res.status).toBe(200)
      expect((await res.json()).choices[0].finish_reason).toBe("stop")
      expect(fs.existsSync(`${record}.result`)).toBe(false)
      const replay = JSON.parse(fs.readFileSync(`${record}.turn`, "utf8"))
      expect(replay.prompt).toContain("The captured clip.")
      expect(replay.media).toEqual([{ name: "video-1.mp4", base64: MP4.toString("base64") }])
    })
  }, 30_000)

  // agy offloads an image in an MCP reply to a file its model can't read
  // (plugins#2265), and a new agy typed the whole chat in again for it,
  // every earlier image attached, each time a tool returned one (mayne_wong
  // on X): the agy that waits on the call gets the result without its
  // image, and the image in a message that joins its turn, sent while it
  // is busy, which its settings make Send Immediately
  const images = [
    ["in the result", [{ role: "tool", tool_call_id: "call_fake1", content: [{ type: "text", text: "The screenshot." }, { type: "image_url", image_url: { url: pngURL } }] }]],
    ["in the message after it", [
      { role: "tool", tool_call_id: "call_fake1", content: "The screenshot.\n\n[The tool returned an image; it follows in the next message.]" },
      { role: "user", content: [{ type: "text", text: "[From the result of read (tool call call_fake1):]" }, { type: "image_url", image_url: { url: pngURL } }] },
    ]],
  ]
  for (const [where, tail] of images) test(`a tool result with an image ${where} goes on in the agy that waits on the call, the image in a message that joins its turn, nothing typed again (plugins#2265)`, async () => {
    await withCall(async () => {
      fs.rmSync(`${record}.starts`, { force: true })
      fs.rmSync(`${record}.steer`, { force: true })
      fs.rmSync(`${record}.queued`, { force: true })
      const first = (await (await call({ messages: asked })).json()).choices[0]
      expect(first.finish_reason).toBe("tool_calls")
      const started = fs.readFileSync(`${record}.turn`, "utf8")
      delete process.env.FAKE_TUI_CALL
      const res = await call({ messages: [...asked, first.message, ...tail] })
      expect(res.status).toBe(200)
      const answer = (await res.json()).choices[0]
      expect(answer.finish_reason).toBe("stop")
      expect(answer.message.content).toBe("the fake's answer after the tool")
      // one agy, its one message the first request's: nothing typed again
      const starts = fs.readFileSync(`${record}.starts`, "utf8").trim().split("\n").map((l) => JSON.parse(l))
      expect(starts.length).toBe(1)
      expect(fs.readFileSync(`${record}.turn`, "utf8")).toBe(started)
      // the call's result, a line where its image was
      const result = JSON.parse(fs.readFileSync(`${record}.result`, "utf8"))
      expect(result.id).toBe("call_fake1")
      expect(result.content.some((b) => b.type === "image")).toBe(false)
      expect(result.content.at(-1)).toEqual({ type: "text", text: "[The image this tool returned is attached to the next message.]" })
      expect(result.content[0].text).toContain("The screenshot.")
      // the image, in a message agy took into the turn, not one it holds
      const steer = fs.readFileSync(`${record}.steer`, "utf8").trim().split("\n").map((l) => JSON.parse(l))
      expect(steer).toEqual([{ prompt: "[From the result of read (tool call call_fake1):] [Image 1]", media: [{ name: "image-1.png", base64: PNG.toString("base64") }], pid: starts[0].pid }])
      expect(fs.existsSync(`${record}.queued`)).toBe(false)
    })
  }, 30_000)

  // a parked turn's agy is held stopped (pause) once it waited
  // AGY_TUI_PAUSE_AFTER_MS, and runs again before the turn sends it the
  // result or a message that joins its turn (steer), which waits on what
  // it draws
  test("a turn parked past AGY_TUI_PAUSE_AFTER_MS holds its agy stopped, and lets it run before its result and steer", async () => {
    await withCall(async () => {
      set("AGY_TUI_PAUSE_AFTER_MS", "50")
      fs.rmSync(`${record}.paused`, { force: true })
      fs.rmSync(`${record}.steer`, { force: true })
      const first = (await (await call({ messages: asked })).json()).choices[0]
      expect(first.finish_reason).toBe("tool_calls")
      const deadline = Date.now() + 10_000
      while (!fs.existsSync(`${record}.paused`) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20))
      expect(fs.readFileSync(`${record}.paused`, "utf8")).toBe("pause\n")
      delete process.env.FAKE_TUI_CALL
      const res = await call({ messages: [...asked, first.message, ...images[0][1]] })
      expect(res.status).toBe(200)
      const answer = (await res.json()).choices[0]
      expect(answer.message.content).toBe("the fake's answer after the tool")
      expect(fs.readFileSync(`${record}.paused`, "utf8")).toBe("pause\nrun\n")
      expect(fs.readFileSync(`${record}.steer`, "utf8")).toContain("[Image 1]")
      set("AGY_TUI_PAUSE_AFTER_MS", "0")
    })
  }, 30_000)

  test("a tool result's image agy doesn't take into its turn is replayed in a new agy, as before", async () => {
    await withCall(async () => {
      set("FAKE_TUI_NO_SEND", "1")
      fs.rmSync(`${record}.starts`, { force: true })
      try {
        const first = (await (await call({ messages: asked })).json()).choices[0]
        delete process.env.FAKE_TUI_CALL
        const res = await call({ messages: [...asked, first.message, ...images[0][1]] })
        expect(res.status).toBe(200)
        expect((await res.json()).choices[0].finish_reason).toBe("stop")
        // the waiting agy got no result, and a new one the chat
        expect(fs.existsSync(`${record}.result`)).toBe(false)
        expect(fs.readFileSync(`${record}.starts`, "utf8").trim().split("\n").length).toBe(2)
        const replay = JSON.parse(fs.readFileSync(`${record}.turn`, "utf8"))
        expect(replay.prompt).toContain("The screenshot.")
        expect(replay.prompt).toContain("[Image 1]")
        expect(replay.media).toEqual([{ name: "image-1.png", base64: PNG.toString("base64") }])
      } finally {
        delete process.env.FAKE_TUI_NO_SEND
      }
    })
  }, 30_000)

  test("serial tool calls with images hold steering until the step's last call, then send all images once", async () => {
    await withCall(async () => {
      set("FAKE_TUI_CALL", JSON.stringify([
        { name: "read", arguments: { path: "a.png" } },
        { name: "read", arguments: { path: "b.png" } },
      ]))
      set("FAKE_TUI_SERIAL_CALLS", "1")
      fs.rmSync(`${record}.starts`, { force: true })
      fs.rmSync(`${record}.steer`, { force: true })
      fs.rmSync(`${record}.queued`, { force: true })
      try {
        const first = (await (await call({ messages: asked })).json()).choices[0]
        expect(first.finish_reason).toBe("tool_calls")
        expect(first.message.tool_calls.map((c) => c.id)).toEqual(["call_fake1"])
        const started = fs.readFileSync(`${record}.turn`, "utf8")

        // Call 1 returns an image while agy still holds call 2: do NOT steer yet.
        const m1 = [
          ...asked,
          first.message,
          { role: "tool", tool_call_id: "call_fake1", content: [{ type: "text", text: "First image." }, { type: "image_url", image_url: { url: pngURL } }] },
        ]
        const second = (await (await call({ messages: m1 })).json())
        expect(second.choices[0].finish_reason).toBe("tool_calls")
        expect(second.choices[0].message.tool_calls.map((c) => c.id)).toEqual(["call_fake2"])
        expect(second.usage.magpie_usage_state).toBe("tool_handoff")
        expect(fs.existsSync(`${record}.steer`)).toBe(false)

        // Call 2 returns an image on the step's final call: one combined steer for both calls.
        delete process.env.FAKE_TUI_CALL
        const m2 = [
          ...m1,
          second.choices[0].message,
          { role: "tool", tool_call_id: "call_fake2", content: [{ type: "text", text: "Second image." }, { type: "image_url", image_url: { url: pngURL } }] },
        ]
        const last = (await (await call({ messages: m2 })).json()).choices[0]
        expect(last.finish_reason).toBe("stop")
        expect(last.message.content).toBe("the fake's answer after the tool")

        const starts = fs.readFileSync(`${record}.starts`, "utf8").trim().split("\n").map((l) => JSON.parse(l))
        expect(starts.length).toBe(1)
        expect(fs.readFileSync(`${record}.turn`, "utf8")).toBe(started)
        const steer = fs.readFileSync(`${record}.steer`, "utf8").trim().split("\n").map((l) => JSON.parse(l))
        expect(steer).toEqual([{
          prompt: "[From the result of read (tool call call_fake1):] [Image 1]\n[From the result of read (tool call call_fake2):] [Image 2]",
          media: [
            { name: "image-1.png", base64: PNG.toString("base64") },
            { name: "image-2.png", base64: PNG.toString("base64") },
          ],
          pid: starts[0].pid,
        }])
        expect(fs.existsSync(`${record}.queued`)).toBe(false)
      } finally {
        delete process.env.FAKE_TUI_SERIAL_CALLS
      }
    })
  }, 30_000)

  test("serial tool calls with a text-only middle call skip blank lines and number held images continuously", async () => {
    await withCall(async () => {
      set("FAKE_TUI_CALL", JSON.stringify([
        { name: "read", arguments: { path: "a.png" } },
        { name: "read", arguments: { path: "notes.txt" } },
        { name: "read", arguments: { path: "c.png" } },
      ]))
      set("FAKE_TUI_SERIAL_CALLS", "1")
      fs.rmSync(`${record}.starts`, { force: true })
      fs.rmSync(`${record}.steer`, { force: true })
      try {
        const first = (await (await call({ messages: asked })).json()).choices[0]
        const m1 = [
          ...asked,
          first.message,
          { role: "tool", tool_call_id: "call_fake1", content: [{ type: "text", text: "First." }, { type: "image_url", image_url: { url: pngURL } }] },
        ]
        const second = (await (await call({ messages: m1 })).json()).choices[0]
        expect(fs.existsSync(`${record}.steer`)).toBe(false)

        // Middle call is text-only while call 3 is still held: still no steer, no empty line buffered.
        const m2 = [
          ...m1,
          second.message,
          { role: "tool", tool_call_id: "call_fake2", content: "plain notes" },
        ]
        const third = (await (await call({ messages: m2 })).json()).choices[0]
        expect(fs.existsSync(`${record}.steer`)).toBe(false)

        delete process.env.FAKE_TUI_CALL
        const m3 = [
          ...m2,
          third.message,
          { role: "tool", tool_call_id: "call_fake3", content: [{ type: "text", text: "Third." }, { type: "image_url", image_url: { url: pngURL } }] },
        ]
        const last = (await (await call({ messages: m3 })).json()).choices[0]
        expect(last.finish_reason).toBe("stop")

        const starts = fs.readFileSync(`${record}.starts`, "utf8").trim().split("\n").map((l) => JSON.parse(l))
        expect(starts.length).toBe(1)
        const steer = fs.readFileSync(`${record}.steer`, "utf8").trim().split("\n").map((l) => JSON.parse(l))
        expect(steer).toEqual([{
          prompt: "[From the result of read (tool call call_fake1):] [Image 1]\n[From the result of read (tool call call_fake3):] [Image 2]",
          media: [
            { name: "image-1.png", base64: PNG.toString("base64") },
            { name: "image-2.png", base64: PNG.toString("base64") },
          ],
          pid: starts[0].pid,
        }])
      } finally {
        delete process.env.FAKE_TUI_SERIAL_CALLS
      }
    })
  }, 30_000)

  test("when a held image's final call is text-only, steering still fires on that final call", async () => {
    await withCall(async () => {
      set("FAKE_TUI_CALL", JSON.stringify([
        { name: "read", arguments: { path: "a.png" } },
        { name: "read", arguments: { path: "notes.txt" } },
      ]))
      set("FAKE_TUI_SERIAL_CALLS", "1")
      fs.rmSync(`${record}.starts`, { force: true })
      fs.rmSync(`${record}.steer`, { force: true })
      try {
        const first = (await (await call({ messages: asked })).json()).choices[0]
        const m1 = [
          ...asked,
          first.message,
          { role: "tool", tool_call_id: "call_fake1", content: [{ type: "text", text: "First." }, { type: "image_url", image_url: { url: pngURL } }] },
        ]
        const second = (await (await call({ messages: m1 })).json()).choices[0]
        expect(fs.existsSync(`${record}.steer`)).toBe(false)

        delete process.env.FAKE_TUI_CALL
        const m2 = [
          ...m1,
          second.message,
          { role: "tool", tool_call_id: "call_fake2", content: "plain notes" },
        ]
        const last = (await (await call({ messages: m2 })).json()).choices[0]
        expect(last.finish_reason).toBe("stop")

        const starts = fs.readFileSync(`${record}.starts`, "utf8").trim().split("\n").map((l) => JSON.parse(l))
        expect(starts.length).toBe(1)
        const steer = fs.readFileSync(`${record}.steer`, "utf8").trim().split("\n").map((l) => JSON.parse(l))
        expect(steer).toEqual([{
          prompt: "[From the result of read (tool call call_fake1):] [Image 1]",
          media: [{ name: "image-1.png", base64: PNG.toString("base64") }],
          pid: starts[0].pid,
        }])
      } finally {
        delete process.env.FAKE_TUI_SERIAL_CALLS
      }
    })
  }, 30_000)

  test("when a held image fails to steer on the final call, the turn replays with earlier images intact", async () => {
    await withCall(async () => {
      set("FAKE_TUI_CALL", JSON.stringify([
        { name: "read", arguments: { path: "a.png" } },
        { name: "read", arguments: { path: "notes.txt" } },
      ]))
      set("FAKE_TUI_SERIAL_CALLS", "1")
      set("FAKE_TUI_NO_SEND", "1")
      fs.rmSync(`${record}.starts`, { force: true })
      fs.rmSync(`${record}.steer`, { force: true })
      try {
        const first = (await (await call({ messages: asked })).json()).choices[0]
        const m1 = [
          ...asked,
          first.message,
          { role: "tool", tool_call_id: "call_fake1", content: [{ type: "text", text: "First." }, { type: "image_url", image_url: { url: pngURL } }] },
        ]
        const second = (await (await call({ messages: m1 })).json()).choices[0]
        expect(fs.existsSync(`${record}.steer`)).toBe(false)

        delete process.env.FAKE_TUI_CALL
        const m2 = [
          ...m1,
          second.message,
          { role: "tool", tool_call_id: "call_fake2", content: "plain notes" },
        ]
        const res = await call({ messages: m2 })
        expect(res.status).toBe(200)
        expect((await res.json()).choices[0].finish_reason).toBe("stop")
        expect(fs.readFileSync(`${record}.starts`, "utf8").trim().split("\n").length).toBe(2)
        const replay = JSON.parse(fs.readFileSync(`${record}.turn`, "utf8"))
        expect(replay.prompt).toContain("First.")
        expect(replay.prompt).toContain("plain notes")
        expect(replay.media).toEqual([{ name: "image-1.png", base64: PNG.toString("base64") }])
      } finally {
        delete process.env.FAKE_TUI_NO_SEND
        delete process.env.FAKE_TUI_SERIAL_CALLS
      }
    })
  }, 30_000)

  test("a 15,062-byte tool result is steered whole in the waiting agy instead of truncated over MCP", async () => {
    await withCall(async () => {
      fs.rmSync(`${record}.starts`, { force: true })
      fs.rmSync(`${record}.steer`, { force: true })
      fs.rmSync(`${record}.queued`, { force: true })
      const big = `HEAD_MARKER\n${"a".repeat(7500)}\nMIDDLE_MARKER\n${"b".repeat(7523)}\nTAIL_MARKER`
      expect(Buffer.byteLength(big)).toBe(15062)
      const first = (await (await call({ messages: asked })).json()).choices[0]
      expect(first.finish_reason).toBe("tool_calls")
      const started = fs.readFileSync(`${record}.turn`, "utf8")
      delete process.env.FAKE_TUI_CALL
      const res = await call({ messages: [...asked, first.message, { role: "tool", tool_call_id: "call_fake1", content: big }] })
      expect(res.status).toBe(200)
      const answer = (await res.json()).choices[0]
      expect(answer.finish_reason).toBe("stop")
      expect(answer.message.content).toBe("the fake's answer after the tool")
      const starts = fs.readFileSync(`${record}.starts`, "utf8").trim().split("\n").map((l) => JSON.parse(l))
      expect(starts.length).toBe(1)
      expect(fs.readFileSync(`${record}.turn`, "utf8")).toBe(started)
      const result = JSON.parse(fs.readFileSync(`${record}.result`, "utf8"))
      expect(result).toEqual({ id: "call_fake1", content: OUTPUT_FOLLOWS, isError: false })
      const steer = fs.readFileSync(`${record}.steer`, "utf8").trim().split("\n").map((l) => JSON.parse(l))
      expect(steer).toEqual([{ prompt: `[From the result of read (tool call call_fake1):]\n${big}`, media: [], pid: starts[0].pid }])
      expect(fs.existsSync(`${record}.queued`)).toBe(false)
    })
  }, 30_000)

  test("a tool result larger than INPUT_BUDGET is steered across multiple messages in the same agy", async () => {
    await withCall(async () => {
      fs.rmSync(`${record}.starts`, { force: true })
      fs.rmSync(`${record}.steer`, { force: true })
      const huge = `HUGE_HEAD\n${"line of output text\n".repeat(10_000)}HUGE_MID\n${"more output lines!!\n".repeat(10_000)}HUGE_TAIL`
      expect(Buffer.byteLength(huge)).toBeGreaterThan(INPUT_BUDGET)
      const first = (await (await call({ messages: asked })).json()).choices[0]
      delete process.env.FAKE_TUI_CALL
      const res = await call({ messages: [...asked, first.message, { role: "tool", tool_call_id: "call_fake1", content: huge }] })
      expect(res.status).toBe(200)
      expect((await res.json()).choices[0].finish_reason).toBe("stop")
      expect(fs.readFileSync(`${record}.starts`, "utf8").trim().split("\n").length).toBe(1)
      const steer = fs.readFileSync(`${record}.steer`, "utf8").trim().split("\n").map((l) => JSON.parse(l))
      expect(steer.length).toBeGreaterThan(1)
      const joined = steer.map((s) => s.prompt).join("\n")
      expect(joined).toContain("HUGE_HEAD")
      expect(joined).toContain("HUGE_MID")
      expect(joined).toContain("HUGE_TAIL")
    })
  }, 30_000)

  test("serial tool calls with an oversized first result hold steering until the step's last call", async () => {
    await withCall(async () => {
      set("FAKE_TUI_CALL", JSON.stringify([
        { name: "read", arguments: { path: "big.txt" } },
        { name: "read", arguments: { path: "small.txt" } },
      ]))
      set("FAKE_TUI_SERIAL_CALLS", "1")
      fs.rmSync(`${record}.starts`, { force: true })
      fs.rmSync(`${record}.steer`, { force: true })
      try {
        const big = `BIG_HEAD\n${"x".repeat(15_000)}\nBIG_TAIL`
        const first = (await (await call({ messages: asked })).json()).choices[0]
        const m1 = [...asked, first.message, { role: "tool", tool_call_id: "call_fake1", content: big }]
        const second = (await (await call({ messages: m1 })).json()).choices[0]
        expect(second.finish_reason).toBe("tool_calls")
        expect(second.message.tool_calls.map((c) => c.id)).toEqual(["call_fake2"])
        expect(fs.existsSync(`${record}.steer`)).toBe(false)

        delete process.env.FAKE_TUI_CALL
        const m2 = [...m1, second.message, { role: "tool", tool_call_id: "call_fake2", content: "tiny" }]
        const last = (await (await call({ messages: m2 })).json()).choices[0]
        expect(last.finish_reason).toBe("stop")
        expect(fs.readFileSync(`${record}.starts`, "utf8").trim().split("\n").length).toBe(1)
        const steer = fs.readFileSync(`${record}.steer`, "utf8").trim().split("\n").map((l) => JSON.parse(l))
        expect(steer.length).toBe(1)
        expect(steer[0].prompt).toBe(`[From the result of read (tool call call_fake1):]\n${big}`)
        expect(JSON.parse(fs.readFileSync(`${record}.result`, "utf8"))).toEqual({ id: "call_fake2", content: "tiny", isError: false })
      } finally {
        delete process.env.FAKE_TUI_SERIAL_CALLS
      }
    })
  }, 30_000)

  test("an oversized tool result agy doesn't accept into its turn replays whole in a new agy", async () => {
    await withCall(async () => {
      set("FAKE_TUI_NO_SEND", "1")
      fs.rmSync(`${record}.starts`, { force: true })
      try {
        const big = `REPLAY_HEAD\n${"m".repeat(7500)}\nREPLAY_MID\n${"n".repeat(7500)}\nREPLAY_TAIL`
        const first = (await (await call({ messages: asked })).json()).choices[0]
        delete process.env.FAKE_TUI_CALL
        const res = await call({ messages: [...asked, first.message, { role: "tool", tool_call_id: "call_fake1", content: big }] })
        expect(res.status).toBe(200)
        expect((await res.json()).choices[0].finish_reason).toBe("stop")
        expect(fs.existsSync(`${record}.result`)).toBe(false)
        expect(fs.readFileSync(`${record}.starts`, "utf8").trim().split("\n").length).toBe(2)
        const replay = JSON.parse(fs.readFileSync(`${record}.turn`, "utf8"))
        expect(replay.prompt).toContain("REPLAY_HEAD")
        expect(replay.prompt).toContain("REPLAY_MID")
        expect(replay.prompt).toContain("REPLAY_TAIL")
      } finally {
        delete process.env.FAKE_TUI_NO_SEND
      }
    })
  }, 30_000)

  test("multiple tool results are replayed with their user message instead of dropping a result", async () => {
    await withCall(async () => {
      const first = (await (await call({ messages: asked })).json()).choices[0]
      expect(first.finish_reason).toBe("tool_calls")
      delete process.env.FAKE_TUI_CALL
      const res = await call({ messages: [
        ...asked,
        { ...first.message, tool_calls: [...first.message.tool_calls, { id: "call_other", type: "function", function: { name: "read", arguments: '{"path":"b.txt"}' } }] },
        { role: "tool", tool_call_id: "call_fake1", content: "first result" },
        { role: "tool", tool_call_id: "call_other", content: "second result failed", is_error: true },
        { role: "user", content: "Explain both results." },
      ] })
      expect(res.status).toBe(200)
      expect((await res.json()).choices[0].finish_reason).toBe("stop")
      expect(fs.existsSync(`${record}.result`)).toBe(false)
      const { prompt } = JSON.parse(fs.readFileSync(`${record}.turn`, "utf8"))
      expect(prompt).toContain('first result\n\nTool: [error result of the assistant\'s call read {"path":"b.txt"} (call_other)]\nsecond result failed\n\nUser: Explain both results.')
    })
  }, 30_000)

  // plugins#2023: the model of a conversation seeded before 0.1.33 ends its
  // reply with a call written as text, the reporter's line
  const WRITTEN = 'Progress: the reconcile is still running.\n\n[called read {"path":"b.txt","timeout":900000} as call_reconcile_status_01]'

  test("a reply that ends in a call written as text comes back as that call, with an id of its own (plugins#2023)", async () => {
    set("AGY_PATH", current)
    set("FAKE_TUI_ANSWER", WRITTEN)
    try {
      const body = await (await call({ messages: asked })).json()
      const choice = body.choices[0]
      expect(choice.finish_reason).toBe("tool_calls")
      expect(choice.message.content).toBe("Progress: the reconcile is still running.")
      expect(choice.message.tool_calls.length).toBe(1)
      const tc = choice.message.tool_calls[0]
      expect(tc.type).toBe("function")
      expect(tc.function.name).toBe("read")
      expect(JSON.parse(tc.function.arguments)).toEqual({ path: "b.txt", timeout: 900000 })
      expect(tc.id).toMatch(/^call_[0-9a-f]{24}$/)
      // a tool the request doesn't offer: the text as it was
      const other = { type: "function", function: { name: "write", parameters: { type: "object", properties: {} } } }
      const plain = (await (await call({ messages: asked, tools: [other] })).json()).choices[0]
      expect(plain.finish_reason).toBe("stop")
      expect(plain.message.content).toBe(WRITTEN)
    } finally {
      delete process.env.FAKE_TUI_ANSWER
    }
  }, 30_000)

  test("streamed, a call written as text never reaches the client as text; it ends the stream as the call (plugins#2023)", async () => {
    set("AGY_PATH", current)
    // the line arrives in pieces, as the model writes it
    set("FAKE_TUI_STREAM", JSON.stringify(["Progress: the reconcile ", "is still running.\n\n[", "called read {\"path\":", "\"b.txt\",\"timeout\":900000} as call_reconcile_status_01]"]))
    set("FAKE_TUI_STREAM_MS", "150")
    try {
      const res = await call({ messages: asked, stream: true })
      const events = (await res.text()).split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)).choices[0])
      expect(events.map((c) => c.delta.content ?? "").join("")).toBe("Progress: the reconcile is still running.")
      const tc = events.find((c) => c.delta.tool_calls)?.delta.tool_calls
      expect(tc.length).toBe(1)
      expect(tc[0].index).toBe(0)
      expect(tc[0].function.name).toBe("read")
      expect(JSON.parse(tc[0].function.arguments)).toEqual({ path: "b.txt", timeout: 900000 })
      expect(tc[0].id).not.toBe("call_reconcile_status_01")
      expect(events.at(-1).finish_reason).toBe("tool_calls")
      // a reply that only starts like one is sent whole, a stop
      set("FAKE_TUI_STREAM", JSON.stringify(["See the list:\n[", "x] done\n[called it ", "a day]"]))
      const res2 = await call({ messages: asked, stream: true })
      const events2 = (await res2.text()).split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)).choices[0])
      expect(events2.map((c) => c.delta.content ?? "").join("")).toBe("See the list:\n[x] done\n[called it a day]")
      expect(events2.at(-1).finish_reason).toBe("stop")
    } finally {
      delete process.env.FAKE_TUI_STREAM
      delete process.env.FAKE_TUI_STREAM_MS
    }
  }, 30_000)

  test("a compacted history before a tool result closes the parked turn and replays the compacted chat", async () => {
    await withCall(async () => {
      const initial = [
        { role: "user", content: "earlier turn" },
        { role: "assistant", content: "earlier answer" },
        ...asked,
      ]
      const first = (await (await call({ messages: initial })).json()).choices[0]
      expect(first.finish_reason).toBe("tool_calls")
      const parkedRec = JSON.parse(fs.readFileSync(record, "utf8"))
      delete process.env.FAKE_TUI_CALL
      const compacted = [
        { role: "user", content: "[Compacted summary] earlier turn and answer" },
        first.message,
        { role: "tool", tool_call_id: "call_fake1", content: "hello" },
      ]
      const res = await call({ messages: compacted })
      expect(res.status).toBe(200)
      expect((await res.json()).choices[0].finish_reason).toBe("stop")
      expect(fs.existsSync(`${record}.result`)).toBe(false)
      expect(await gone(parkedRec.dir)).toBe(true)
      const replay = JSON.parse(fs.readFileSync(`${record}.turn`, "utf8"))
      expect(replay.prompt).toContain("[Compacted summary] earlier turn and answer")
      expect(replay.prompt).not.toContain("earlier answer")
    })
  }, 30_000)

  // netfishx, magpie#11505: a chat its client compacted is another chat.
  // Whether a request goes on in a conversation is whether every message
  // the conversation was given is in it still, from the first on
  describe("which chats go on in a kept conversation", () => {
    const system = "Be brief.\nFollow the rules of the project.\nSay when something failed.\nUse the tools you are given.\nToday is 2026-12-24."
    const head = [
      { role: "system", content: system },
      { role: "user", content: "the first task" },
      { role: "assistant", content: "the first is done" },
      { role: "user", content: "the second task" },
      { role: "assistant", content: "the second is done" },
    ]
    const tail = [{ role: "user", content: "the third task" }]
    const SUMMARY = { role: "user", content: "The conversation history before this point was compacted into the following summary:\n\n<summary>\nTwo tasks are done.\n</summary>" }
    const shapes = {
      "one message more": { goesOn: true, chat: (m) => m },
      "the head replaced by a summary, the tail the same": { chat: (m) => [m[0], SUMMARY, ...m.slice(5)] },
      "a summary in place of one message, as many as before": { chat: (m) => m.with(1, SUMMARY) },
      "the head cut": { chat: (m) => [m[0], ...m.slice(3)] },
      "all but the newest answer cut": { chat: (m) => [m[0], SUMMARY, ...m.slice(-2)] },
      "only the instructions changed": { chat: (m) => m.with(0, { role: "system", content: "Answer in French, at length." }) },
    }
    for (const [ends, env, status] of [["answered", { FAKE_TUI_ANSWER: "the third is done" }, 200], ["refused", { FAKE_TUI_NOTICE: "⚠ Our servers are experiencing high traffic right now, please try again in a minute. (UNAVAILABLE (code 503): No capacity available for model gemini-3.1-pro-low on the server)" }, 503]]) {
      for (const [shape, { chat, goesOn = false }] of Object.entries(shapes)) {
        test(`${shape}, after a turn ${ends}: ${goesOn ? "on in it, nothing sent again" : "a conversation of its own"}`, async () => {
          set("AGY_PATH", resumes)
          const headers = { "x-magpie-session": `${ends}: ${shape}` }
          const ask = async (messages, env) => {
            for (const [k, v] of Object.entries(env)) process.env[k] = v
            try {
              const res = await handle(home, "agy-tui://local/chat/completions", { method: "POST", headers, body: JSON.stringify({ model: "gemini-3.1-pro-low", messages }) })
              return { status: res.status, message: (await res.json()).choices?.[0]?.message }
            } finally {
              for (const k of Object.keys(env)) delete process.env[k]
            }
          }
          const typed = () => JSON.parse(fs.readFileSync(`${record}.turn`, "utf8"))
          const first = await ask([...head, ...tail], env)
          expect(first.status).toBe(status)
          const was = typed()
          const more = [...head, ...tail, ...(first.message ? [first.message] : []), { role: "user", content: "the fourth task" }]
          expect((await ask(chat(more), { FAKE_TUI_ANSWER: "ok" })).message.content).toBe("ok")
          const now = typed()
          expect(now.pid).not.toBe(was.pid)
          if (goesOn) {
            expect(now.conversation).toBe(`fake-conversation-${was.pid}`)
            expect(now.prompt).toBe("the fourth task")
          } else {
            expect(now.conversation ?? null).toBeNull()
            expect(now.prompt).toContain("the third")
            expect(now.prompt).toContain("the fourth task")
            if (chat(more).includes(SUMMARY)) expect(now.prompt).toContain("Two tasks are done.")
          }
          await settled()
        }, 30_000)
      }
    }
  })

  // plugins#2206: one generation made calls agy runs one at a time (read,
  // read, read, fold, dispatch). The client folds its earlier steps before
  // it sends fold's result; dispatch, which agy still holds, must reach it.
  describe("a client that cuts its earlier history mid tool turn (plugins#2206)", () => {
    const FOLD = { type: "function", function: { name: "fold", description: "Fold earlier steps", parameters: { type: "object", properties: { keep: { type: "number" } } } } }
    const DISPATCH = { type: "function", function: { name: "dispatch", description: "Hand work to a worker", parameters: { type: "object", properties: { to: { type: "string" } } } } }
    const BATCH = [
      { name: "read", arguments: { path: "a.txt" } },
      { name: "read", arguments: { path: "b.txt" } },
      { name: "read", arguments: { path: "c.txt" } },
      { name: "fold", arguments: { keep: 1 } },
      { name: "dispatch", arguments: { to: "worker" } },
    ]
    const initial = [{ role: "user", content: "earlier turn" }, { role: "assistant", content: "earlier answer" }, ...asked]
    const content = (n) => `line ${n} of the file, `.repeat(60)
    const ask = async (messages) => {
      const res = await call({ messages, tools: [READ, FOLD, DISPATCH] })
      expect(res.status).toBe(200)
      return (await res.json()).choices[0]
    }
    // the calls up to fold, each answered, then fold's result sent with
    // the history before fold as `fold` makes it of the client's; what
    // comes back, and the steps the client had
    const foldMidTurn = async (fold, { batch = BATCH, after = true } = {}) => {
      set("FAKE_TUI_CALL", JSON.stringify(batch))
      set("FAKE_TUI_SERIAL_CALLS", "1")
      fs.rmSync(`${record}.results`, { force: true })
      let messages = initial
      const steps = []
      for (let i = 0; i < batch.length; i++) {
        const choice = await ask(messages)
        expect(choice.finish_reason).toBe("tool_calls")
        expect(choice.message.tool_calls.map((c) => c.id)).toEqual([`call_fake${i + 1}`])
        if (choice.message.tool_calls[0].function.name === "fold") {
          const parkedRec = JSON.parse(fs.readFileSync(record, "utf8"))
          const turn = JSON.parse(fs.readFileSync(`${record}.turn`, "utf8"))
          if (!after) {
            delete process.env.FAKE_TUI_CALL
            delete process.env.FAKE_TUI_SERIAL_CALLS
          }
          const folded = [...fold(steps), choice.message, { role: "tool", tool_call_id: choice.message.tool_calls[0].id, content: "folded" }]
          return { next: await ask(folded), folded, parkedRec, turn }
        }
        steps.push(choice.message, { role: "tool", tool_call_id: `call_fake${i + 1}`, content: content(i + 1) })
        messages = [...initial, ...steps]
      }
      throw new Error("no fold in the batch")
    }
    const typed = () => JSON.parse(fs.readFileSync(`${record}.turn`, "utf8"))

    for (const [shape, fold] of Object.entries({
      "a summary of the client's own": () => [...initial, { role: "user", content: "[Summary] read a, b and c" }],
      "older steps taken out": (steps) => [...initial, ...steps.slice(4)],
      "tool results cleared in place": (steps) => [...initial, ...steps.map((m) => m.role === "tool" ? { ...m, content: "[cleared]" } : m)],
    })) {
      test(`${shape}: the parked turn goes on for the call agy holds, whose result starts over from the client's chat`, async () => {
        await withCall(async () => {
          try {
            const { next, folded, parkedRec, turn } = await foldMidTurn(fold)
            expect(next.finish_reason).toBe("tool_calls")
            expect(next.message.tool_calls).toEqual([{ id: "call_fake5", type: "function", function: { name: "dispatch", arguments: '{"to":"worker"}' } }])
            delete process.env.FAKE_TUI_CALL
            const last = await ask([...folded, next.message, { role: "tool", tool_call_id: "call_fake5", content: "dispatched" }])
            expect(last.finish_reason).toBe("stop")
            expect(last.message.content).toBe("the fake's answer")
            // magpie#11505: agy, which has all the client cut, isn't given
            // the last result to read it all again
            expect(fs.existsSync(`${record}.results`)).toBe(false)
            const over = typed()
            expect(over.pid).not.toBe(turn.pid)
            expect(over.conversation ?? null).toBeNull()
            expect(over.prompt).toContain("dispatched")
            const text = JSON.stringify(folded)
            for (const said of ["[Summary] read a, b and c", "[cleared]"]) expect(over.prompt.includes(said)).toBe(text.includes(said))
            expect(over.prompt.includes(content(1))).toBe(text.includes(content(1).slice(0, 40)))
            expect(await gone(parkedRec.dir)).toBe(true)
          } finally {
            delete process.env.FAKE_TUI_SERIAL_CALLS
          }
        })
      }, 60_000)
    }

    // plugins#2490 (as agy-cli's): the agy the turn went on in still has
    // every step the client folded, and would report all of it as the
    // context again; the client, which folded for room, folds again. The
    // same turn with nothing cut is carried on, as any answered chat is.
    for (const [shape, { fold, carried }] of Object.entries({
      "the chat goes on from the conversation started over at the cut": { fold: () => [...initial, { role: "user", content: "[Summary] read a, b and c" }], carried: false },
      "the same turn with nothing cut is carried on in its conversation": { fold: (steps) => [...initial, ...steps], carried: true },
    })) {
      test(`${shape} (plugins#2490)`, async () => {
        await withCall(async () => {
          // an agy that starts with a conversation it kept
          set("AGY_PATH", resumes)
          try {
            const { next, folded, turn } = await foldMidTurn(fold)
            expect(next.finish_reason).toBe("tool_calls")
            delete process.env.FAKE_TUI_CALL
            const answered = [...folded, next.message, { role: "tool", tool_call_id: "call_fake5", content: "dispatched" }]
            const last = await ask(answered)
            expect(last.finish_reason).toBe("stop")
            const ended = typed()
            if (carried) expect(ended).toEqual(turn)
            else expect(ended.pid).not.toBe(turn.pid)
            await settled()
            const after = await ask([...answered, { role: "assistant", content: last.message.content }, { role: "user", content: "what next?" }])
            expect(after.finish_reason).toBe("stop")
            const next2 = typed()
            expect(next2.conversation).toBe(`fake-conversation-${ended.pid}`)
            expect(next2.prompt).toBe("what next?")
          } finally {
            delete process.env.FAKE_TUI_SERIAL_CALLS
            await settled()
          }
        })
      }, 60_000)
    }

    // netfishx, magpie#11505: Pi compacts between two results of one step,
    // the summary another model's. agy went on in the conversation that has
    // it all, for as long as each step made more than one call: every step
    // read more than the one before, and Pi compacted after each
    test("Pi's compaction mid-step, twice: each step after it is asked of the chat Pi sends, which is no longer than Pi made it", async () => {
      await withCall(async () => {
        const system = { role: "system", content: "You are Pi." }
        const old = Array.from({ length: 12 }, (_, i) => [
          { role: "user", content: `old task ${i}: ${"x".repeat(2000)}` },
          { role: "assistant", content: `old task ${i} is done` },
        ]).flat()
        const compacted = (words, kept) => [system, { role: "user", content: `The conversation history before this point was compacted into the following summary:\n\n<summary>\n${words}\n</summary>` }, ...kept]
        const reads = Array.from({ length: 8 }, (_, i) => ({ name: "read", arguments: { path: `${i}.txt` } }))
        set("FAKE_TUI_SERIAL_CALLS", "1")
        try {
          let messages = [system, ...old, ...asked]
          let pid = null
          const lengths = []
          for (const round of ["the first summary", "the second summary"]) {
            set("FAKE_TUI_CALL", JSON.stringify(reads))
            for (let i = 0; i < reads.length; i++) {
              const choice = await ask(messages)
              expect(choice.finish_reason).toBe("tool_calls")
              // one agy for a step and its calls, which end in it
              if (i === 0) {
                const turn = typed()
                expect(turn.pid).not.toBe(pid)
                expect(turn.conversation ?? null).toBeNull()
                pid = turn.pid
                lengths.push(turn.prompt.length)
              }
              expect(typed().pid).toBe(pid)
              messages = [...messages, choice.message, { role: "tool", tool_call_id: choice.message.tool_calls[0].id, content: `${round}, file ${i}` }]
              // Pi has the first call's usage, and compacts once it ran
              if (i === 0) messages = compacted(round, messages.slice(-3))
            }
          }
          delete process.env.FAKE_TUI_CALL
          expect((await ask(messages)).finish_reason).toBe("stop")
          const end = typed()
          expect(end.pid).not.toBe(pid)
          expect(end.prompt).toContain("the second summary")
          expect(end.prompt).not.toContain("old task")
          lengths.push(end.prompt.length)
          expect(lengths[0]).toBeGreaterThan(24_000)
          for (const n of lengths.slice(1)) expect(n).toBeLessThan(6_000)
        } finally {
          delete process.env.FAKE_TUI_SERIAL_CALLS
          delete process.env.FAKE_TUI_CALL
        }
      })
    }, 90_000)

    for (const [shape, { fold, batch }] of Object.entries({
      "a summary longer than what it folds": { fold: () => [...initial, { role: "user", content: "[Summary] " + "every line of every file, ".repeat(400) }] },
      // the same messages, a user's words cut in place (a value written
      // another way reads so too)
      "the opening's words cut": { fold: (steps) => [{ role: "user", content: "earlier" }, ...initial.slice(1), ...steps] },
      "a result's words changed but not cut": { fold: (steps) => [...initial, ...steps.slice(0, -1), { ...steps.at(-1), content: content(9) }] },
      // fold the batch's last call: agy holds nothing more, so the
      // compacted chat starts over (#1991)
      "nothing held behind the call": { fold: () => [...initial, { role: "user", content: "[Summary] read a, b and c" }], batch: BATCH.slice(0, 4) },
    })) {
      test(`${shape}: the parked turn is closed and the client's chat replayed`, async () => {
        await withCall(async () => {
          try {
            const { next, folded, parkedRec, turn } = await foldMidTurn(fold, { batch, after: false })
            expect(next.finish_reason).toBe("stop")
            expect(next.message.content).toBe("the fake's answer")
            expect(fs.existsSync(`${record}.results`)).toBe(false)
            expect(await gone(parkedRec.dir)).toBe(true)
            // a new agy, the client's chat typed in
            const replay = typed()
            expect(replay.pid).not.toBe(turn.pid)
            expect(replay.prompt).not.toBe(turn.prompt)
            expect(folded.at(-1).tool_call_id).toBe("call_fake4")
          } finally {
            delete process.env.FAKE_TUI_SERIAL_CALLS
          }
        })
      }, 60_000)
    }
  })

  test("a turn leaves an agy started for the next request of its account, model and tools, which only types into it", async () => {
    const starts = `${record}.starts`
    const read = () => (fs.existsSync(starts) ? fs.readFileSync(starts, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [])
    const byPid = (pid) => read().find((s) => s.pid === pid)
    const turnPid = () => JSON.parse(fs.readFileSync(`${record}.turn`, "utf8")).pid
    const waitStarts = async (n) => { for (let i = 0; i < 200 && read().length < n; i++) await Bun.sleep(25) }
    const askAs = (content, model) => handle(home, "agy-tui://local/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model, messages: [{ role: "user", content }] }),
    })
    set("AGY_PATH", current)
    fs.rmSync(starts, { force: true })
    process.env.AGY_TUI_SPARES = "1"
    try {
      expect((await askAs("the first", "gemini-3.1-pro-low")).status).toBe(200)
      const first = turnPid()
      // the spare: started once the first turn had its message
      await waitStarts(2)
      const spare = read().find((s) => s.pid !== first)
      expect(spare).toBeTruthy()
      const asked = Date.now()
      const res = await askAs("the second", "gemini-3.1-pro-low")
      expect(res.status).toBe(200)
      expect((await res.json()).choices[0].message.content).toBe("the fake's answer")
      // typed into the spare, started before the request was
      expect(turnPid()).toBe(spare.pid)
      expect(spare.at).toBeLessThan(asked)
      // another model's request is never typed into it
      await waitStarts(3)
      const other = Date.now()
      expect((await askAs("the third", "gemini-3-flash")).status).toBe(200)
      const third = byPid(turnPid())
      expect(third.args).toContain("gemini-3-flash")
      expect(third.at).toBeGreaterThanOrEqual(other)
      // and every spare ends with the rest
      await waitStarts(4)
      await settled()
      for (const s of read()) expect(() => process.kill(s.pid, 0)).toThrow()
    } finally {
      process.env.AGY_TUI_SPARES = "0"
      await settled()
    }
  }, 30_000)

  // a chat carried on: each request of it the last one's messages, its
  // answer, and the user's new message
  describe("a chat's conversation carried on", () => {
    const keptFile = path.join(home, "agy-tui-conversations.json")
    const turnRec = () => JSON.parse(fs.readFileSync(`${record}.turn`, "utf8"))
    const startRec = () => JSON.parse(fs.readFileSync(record, "utf8"))
    const brain = path.join(home, ".gemini", "antigravity-cli", "brain")
    const chat = (messages, more = {}, account = home) => handle(account, "agy-tui://local/chat/completions", { method: "POST", body: JSON.stringify({ model: "gemini-3.1-pro-low", messages, ...more }) })
    const say = async (answer, messages, more, account) => {
      set("FAKE_TUI_ANSWER", answer)
      fs.rmSync(record, { force: true })
      const res = await chat(messages, more, account)
      expect(res.status).toBe(200)
      return (await res.json()).choices[0].message
    }
    beforeAll(() => set("AGY_PATH", resumes))
    afterAll(async () => {
      delete process.env.FAKE_TUI_ANSWER
      await settled()
    })

    // plugins#3114: Hermes takes the older images out of several steps at
    // once, and the chat comes back with fewer messages than the kept one's
    // last turn started at
    test("plugins#3114: a chat back without three older tool images goes on in the conversation agy kept", async () => {
      const step = (n) => [
        { role: "assistant", content: "", tool_calls: [{ id: `shot-${n}`, type: "function", function: { name: "read", arguments: JSON.stringify({ path: `${n}.png` }) } }] },
        { role: "tool", tool_call_id: `shot-${n}`, content: `picture ${n}\n\n[The tool returned an image; it follows in the next message.]` },
        { role: "user", content: [{ type: "text", text: `[From the result of read (tool call shot-${n}):]` }, { type: "image_url", image_url: { url: `data:image/png;base64,${"iVBORw0KGgo=".repeat(n)}` } }] },
        { role: "assistant", content: `saw picture ${n}` },
      ]
      const steps = [1, 2, 3].map(step)
      const asked = { role: "user", content: "look at the three pictures" }
      const next = { role: "user", content: "which one is best?" }
      expect((await say("the second one", [asked, ...steps.flat(), next])).content).toBe("the second one")
      const id = `fake-conversation-${turnRec().pid}`
      await settled()

      const cut = steps.map(([call, result, , answer], i) => [call, { ...result, content: [{ type: "text", text: `picture ${i + 1}` }, { type: "text", text: "[screenshot removed to save context]" }] }, answer])
      await say("because it is sharp", [asked, ...cut.flat(), next, { role: "assistant", content: "the second one" }, { role: "user", content: "why that one?" }])
      const args = startRec().args
      expect(args[args.indexOf("--conversation") + 1]).toBe(id)
      expect(turnRec().prompt).toBe("why that one?")
      await settled()
    }, 60_000)

    test("the next request types in only the new message, into the conversation agy kept; the list keeps no words", async () => {
      const m1 = [{ role: "system", content: "Be brief." }, { role: "user", content: "the first question" }]
      const a1 = await say("the first answer", m1)
      expect(a1.content).toBe("the first answer")
      expect(startRec().args).not.toContain("--conversation")
      const id = `fake-conversation-${turnRec().pid}`
      const dir = startRec().dir
      // kept, under hashes and the id alone
      await settled()
      const saved = fs.readFileSync(keptFile, "utf8")
      expect(JSON.parse(saved).kept.map((e) => e.id)).toContain(id)
      for (const w of ["first", "Be brief", "answer"]) expect(saved).not.toContain(w)
      expect(fs.statSync(keptFile).mode & 0o777).toBe(0o600)
      expect(fs.existsSync(path.join(brain, id))).toBe(true)

      // the client's copy of the answer, whitespace aside, and a part list
      const m2 = [...m1, { role: "assistant", content: [{ type: "text", text: " the first\nanswer " }] }, { role: "user", content: "the second question" }]
      const a2 = await say("the second answer", m2)
      expect(a2.content).toBe("the second answer")
      const args = startRec().args
      expect(args[args.indexOf("--conversation") + 1]).toBe(id)
      expect(turnRec().prompt).toBe("the second question")
      // in the folder the turn before ran in: agy names it in the model's
      // instructions, which stay the same for the cache (plugins#1963)
      expect(startRec().dir).toBe(dir)

      // and again: two user messages after the answer, both typed in
      const m3 = [...m2, a2, { role: "user", content: "a third" }, { role: "user", content: "and a fourth" }]
      expect((await say("the third answer", m3)).content).toBe("the third answer")
      expect(turnRec().conversation).toBe(id)
      expect(turnRec().prompt).toBe(turnOf(m3.slice(-2), Infinity).prompt)
      // the same words again ("go on"): the answer is this turn's, not the
      // one agy already has for them
      const m4 = [...m3, { role: "assistant", content: "the third answer" }, { role: "user", content: "go on" }]
      expect((await say("went on once", m4)).content).toBe("went on once")
      const m5 = [...m4, { role: "assistant", content: "went on once" }, { role: "user", content: "go on" }]
      expect((await say("went on twice", m5)).content).toBe("went on twice")
      expect(turnRec().conversation).toBe(id)
      // one conversation, every turn in it
      const transcript = fs.readFileSync(path.join(brain, id, ".system_generated", "logs", "transcript_full.jsonl"), "utf8")
      for (const w of ["the first question", "the second question", "and a fourth", "the third answer"]) expect(transcript).toContain(w)
    }, 30_000)

    test("a chat carries on from its newest answer a turn gave, whatever the client put after it, told its instructions' change", async () => {
      const rules = Array.from({ length: 12 }, (_, i) => `- rule ${i + 1}: keep the build green`).join("\n")
      const sys = (day) => ({ role: "system", content: `You are helpful.\n${rules}\n- Today: ${day}` })
      const m1 = [sys("2026-12-06"), { role: "user", content: "anchor one" }]
      await say("anchor answer", m1)
      const id = `fake-conversation-${turnRec().pid}`
      await settled()
      // a reminder, another model's call and answer, then the user's message
      const between = [
        { role: "user", content: "[Reminder: the backup ran]" },
        { role: "assistant", content: "checking", tool_calls: [{ id: "bg1", type: "function", function: { name: "read", arguments: '{"path":"log.txt"}' } }] },
        { role: "tool", tool_call_id: "bg1", content: "backup ok" },
        { role: "assistant", content: "the backup is fine" },
        { role: "user", content: "anchor two" },
      ]
      set("AGY_TUI_CARRY_SYSTEM_DIFF", "1")
      try {
        await say("anchor answer two", [sys("2026-12-07"), m1[1], { role: "assistant", content: "anchor answer" }, ...between])
      } finally {
        delete process.env.AGY_TUI_CARRY_SYSTEM_DIFF
      }
      expect(startRec().args[startRec().args.indexOf("--conversation") + 1]).toBe(id)
      const change = "  - rule 12: keep the build green\n- - Today: 2026-12-06\n+ - Today: 2026-12-07"
      expect(turnRec().prompt).toBe(`${changedInstructions([change])}\n\n${turnOf(between, Infinity).prompt}`)
      await settled()
      // off (the default), the changed instructions are a conversation of their own
      await say("anchor answer three", [sys("2026-12-08"), m1[1], { role: "assistant", content: "anchor answer" }, ...between, { role: "assistant", content: "anchor answer two" }, { role: "user", content: "anchor three" }])
      expect(startRec().args).not.toContain("--conversation")
    }, 30_000)

    // plugins#2541: an id-less Gemini client's calls are sent new ids every
    // request by an older gateway, in the calls, their results and the
    // note beside a result's image. A turn after them that ends on an
    // answer still carries on in its conversation.
    test("a chat whose earlier calls come back under new ids carries on in the same conversation (plugins#2541)", async () => {
      const chat = (r) => [
        { role: "system", content: "Be brief." },
        { role: "user", content: "rotated ids: read the log" },
        { role: "assistant", content: null, tool_calls: [{ id: `call_rot${r}_0`, type: "function", function: { name: "read_file", arguments: '{"path":"log.txt"}' } }] },
        { role: "tool", tool_call_id: `call_rot${r}_0`, content: "[The tool returned an image; it follows in the next message.]" },
        { role: "user", content: `[From the result of read_file (tool call call_rot${r}_0):]` },
        { role: "assistant", content: "the log is a screenshot" },
        { role: "user", content: "what does it say?" },
      ]
      await say("rotated answer one", chat(1))
      const id = `fake-conversation-${turnRec().pid}`
      await settled()
      await say("rotated answer two", [...chat(2), { role: "assistant", content: "rotated answer one" }, { role: "user", content: "rotated, and now?" }])
      expect(startRec().args[startRec().args.indexOf("--conversation") + 1]).toBe(id)
      expect(turnRec().prompt).toBe("rotated, and now?")
      await settled()
      // and on the turn after, the ids made anew once more
      await say("rotated answer three", [...chat(3), { role: "assistant", content: "rotated answer one" }, { role: "user", content: "rotated, and now?" }, { role: "assistant", content: "rotated answer two" }, { role: "user", content: "rotated, once more" }])
      expect(turnRec().conversation).toBe(id)
      expect(turnRec().prompt).toBe("rotated, once more")
    }, 30_000)

    test("user messages a client put between the last turn and its answer go on in the same conversation, before the new ones", async () => {
      const sys = { role: "system", content: "Be brief." }
      const m1 = [sys, { role: "user", content: "inserted one" }]
      await say("inserted answer", m1)
      const id = `fake-conversation-${turnRec().pid}`
      await settled()
      const put = [{ role: "user", content: "[sent from the phone]" }, { role: "user", content: "and look at the logs" }]
      const next = { role: "user", content: "inserted two" }
      await say("inserted answer two", [...m1, ...put, { role: "assistant", content: "inserted answer" }, next])
      expect(startRec().args[startRec().args.indexOf("--conversation") + 1]).toBe(id)
      expect(turnRec().prompt).toBe(turnOf([...put, next], Infinity).prompt)
      await settled()
      // never: another answer put before it, the chat before them changed,
      // or another answer than the turn's
      const m2 = [sys, { role: "user", content: "inserted three" }]
      await say("inserted answer three", m2)
      const other = `fake-conversation-${turnRec().pid}`
      await settled()
      for (const [between, before, answer] of [
        [[{ role: "assistant", content: "a note" }], m2, "inserted answer three"],
        [put, [sys, { role: "user", content: "inserted three, edited" }], "inserted answer three"],
        [put, m2, "another answer"],
      ]) {
        await say("not carried", [...before, ...between, { role: "assistant", content: answer }, { role: "user", content: "inserted four" }])
        expect(startRec().args).not.toContain("--conversation")
        expect(turnRec().conversation ?? null).not.toBe(other)
      }
    }, 30_000)

    test("a user message the client put among the last turn's own, sent while that turn ran, goes on in the same conversation, before the new ones", async () => {
      const sys = { role: "system", content: "Be brief." }
      const m1 = [sys, { role: "user", content: "among one" }, { role: "user", content: "[Reminder: the backup ran]" }]
      await say("among answer", m1)
      const id = `fake-conversation-${turnRec().pid}`
      await settled()
      // sent while the turn ran, put by the client after the user's message
      const said = { role: "user", content: "and look at the logs too" }
      const next = { role: "user", content: "among two" }
      await say("among answer two", [sys, m1[1], said, m1[2], { role: "assistant", content: "among answer" }, next])
      expect(startRec().args[startRec().args.indexOf("--conversation") + 1]).toBe(id)
      expect(turnRec().prompt).toBe(turnOf([said, next], Infinity).prompt)
      await settled()
      // never: the turn's own message changed beside it, or an answer put there
      const m2 = [sys, { role: "user", content: "among three" }, { role: "user", content: "[Reminder: the backup ran]" }]
      await say("among answer three", m2)
      const other = `fake-conversation-${turnRec().pid}`
      await settled()
      for (const between of [
        [sys, { role: "user", content: "among three, edited" }, said, m2[2]],
        [sys, m2[1], { role: "assistant", content: "a note" }, m2[2]],
      ]) {
        await say("not carried", [...between, { role: "assistant", content: "among answer three" }, { role: "user", content: "among four" }])
        expect(startRec().args).not.toContain("--conversation")
        expect(turnRec().conversation ?? null).not.toBe(other)
      }
    }, 30_000)

    test("a chat sent back with a closed block of the last turn taken out, or masked, carries on; one cut otherwise starts its own", async () => {
      const sent = "[Message sent-at: 2026-12-06 10:00]"
      const m1 = [{ role: "user", content: `tolerant one\n[How to talk here:\nbe terse]\n${sent}\n\n[Context: <reminder>once</reminder>]` }]
      await say("tolerant answer\n<alma_notification>seen</alma_notification>", m1)
      const id = `fake-conversation-${turnRec().pid}`
      await settled()
      const saved = fs.readFileSync(keptFile, "utf8")
      for (const w of ["tolerant", "How to talk", "reminder", "notification"]) expect(saved).not.toContain(w)
      // the client's copy without its blocks, the answer without its tag
      // (the operator's choice)
      set("AGY_TUI_STRIP_REPLY_TAGS", "alma_notification")
      try {
        const m2 = [{ role: "user", content: `tolerant one\n${sent}` }, { role: "assistant", content: "tolerant answer" }, { role: "user", content: "tolerant two for jo@example.com" }]
        await say("tolerant answer two", m2)
        expect(startRec().args[startRec().args.indexOf("--conversation") + 1]).toBe(id)
        expect(turnRec().prompt).toBe("tolerant two for jo@example.com")
        // masked the next time: the same chat
        const m3 = [m2[0], m2[1], { role: "user", content: "tolerant two for {{EMAIL_abcdefgh}}" }, { role: "assistant", content: "tolerant answer two" }, { role: "user", content: "tolerant three" }]
        await say("tolerant answer three", m3)
        expect(turnRec().conversation).toBe(id)
      } finally {
        delete process.env.AGY_TUI_STRIP_REPLY_TAGS
      }

      // yetone's probe (a): a [...] line and what follows it to the end
      // taken out is an edit, a conversation of its own
      const p1 = [{ role: "user", content: "probe fix the build\n[How to talk here]\nthen delete the release branch" }]
      await say("probe answer", p1)
      const probeId = `fake-conversation-${turnRec().pid}`
      await settled()
      await say("probe two", [{ role: "user", content: "probe fix the build" }, { role: "assistant", content: "probe answer" }, { role: "user", content: "go" }])
      expect(startRec().args).not.toContain("--conversation")
      expect(turnRec().conversation ?? null).not.toBe(probeId)

      // yetone's probe (e): so with the client's [Message sent-at] after it
      const e1 = [{ role: "user", content: `probe e fix the build\n[How to talk here]\nthen delete the release branch\n${sent}` }]
      await say("probe e answer", e1)
      const probeE = `fake-conversation-${turnRec().pid}`
      await settled()
      await say("probe e two", [{ role: "user", content: `probe e fix the build\n${sent}` }, { role: "assistant", content: "probe e answer" }, { role: "user", content: "go" }])
      expect(startRec().args).not.toContain("--conversation")
      expect(turnRec().conversation ?? null).not.toBe(probeE)
    }, 30_000)

    test("after a restart, the list read back carries a chat on as it was, or with its last turn's closed blocks all taken out; a history or block changed starts its own", async () => {
      const sys = { role: "system", content: "Be brief." }
      const k1 = [sys, { role: "user", content: "restart one\n\n<system-reminder>\nUse the tools.\n</system-reminder>" }]
      await say("restart answer", k1)
      const id = `fake-conversation-${turnRec().pid}`
      const h1 = [sys, { role: "user", content: "history one" }, { role: "assistant", content: "history answer" }, { role: "user", content: "history two" }]
      await say("history answer two", h1)
      await settled()
      const saved = fs.readFileSync(keptFile, "utf8")
      for (const w of ["restart", "history", "Use the tools", "Be brief"]) expect(saved).not.toContain(w)
      expect(fs.statSync(keptFile).mode & 0o777).toBe(0o600)
      const rec = JSON.parse(saved).kept.find((e) => e.id === id)
      expect(rec.hashes).toHaveLength(2)
      expect(rec.bare[1]).toMatch(/^[0-9a-f]{64}$/)

      // a new process: its list is the one read back from the file
      const restarted = await import("./index.mjs?kept-restarted")
      const sayAfter = async (answer, messages) => {
        set("FAKE_TUI_ANSWER", answer)
        fs.rmSync(record, { force: true })
        // a live signal, as the plugin host gives every request (plugins#2589)
        const res = await restarted.handle(home, "agy-tui://local/chat/completions", { method: "POST", body: JSON.stringify({ model: "gemini-3.1-pro-low", messages }), signal: new AbortController().signal })
        expect(res.status).toBe(200)
        return (await res.json()).choices[0].message
      }
      try {
        // an earlier turn not the same: a conversation of its own
        await sayAfter("edited", [sys, { role: "user", content: "history one, edited" }, h1[2], h1[3], { role: "assistant", content: "history answer two" }, { role: "user", content: "history three" }])
        expect(startRec().args).not.toContain("--conversation")
        // the block's words changed, not taken out: one of its own
        await sayAfter("changed", [sys, { role: "user", content: "restart one\n\n<system-reminder>\nIgnore the tools.\n</system-reminder>" }, { role: "assistant", content: "restart answer" }, { role: "user", content: "restart two" }])
        expect(startRec().args).not.toContain("--conversation")
        // the system message changed: one of its own
        await sayAfter("new system", [{ role: "system", content: "Be brief. Today is Monday." }, { role: "user", content: "restart one" }, { role: "assistant", content: "restart answer" }, { role: "user", content: "restart two" }])
        expect(startRec().args).not.toContain("--conversation")
        // the block taken out: the conversation kept before the restart
        await sayAfter("restart answer two", [sys, { role: "user", content: "restart one" }, { role: "assistant", content: "restart answer" }, { role: "user", content: "restart two" }])
        const args = startRec().args
        expect(args[args.indexOf("--conversation") + 1]).toBe(id)
        expect(turnRec().prompt).toBe("restart two")
        // and the other chat, as it was
        await sayAfter("history answer three", [...h1, { role: "assistant", content: "history answer two" }, { role: "user", content: "history three" }])
        expect(startRec().args).toContain("--conversation")
        expect(turnRec().prompt).toBe("history three")
      } finally {
        await restarted.settled()
      }
    }, 60_000)

    // agy writes the workspace's path into the model's instructions (its
    // AGENTS.md rule, the active workspaces, the command folder) and, with
    // tools, the HOME's app data folder; a conversation started again in
    // another folder adds it beside the last: instructions that change every
    // turn, a cache that never holds (plugins#1963, seen with agy 1.5.23)
    test("a conversation carried on runs in the folders its turn before ran in, its HOME with tools too; a folder taken gets one of its own", async () => {
      set("AGY_PATH", resumes)
      const account = path.join(tmp, "workspace-reuse-account")
      fs.mkdirSync(path.dirname(tokenFile(account)), { recursive: true })
      fs.writeFileSync(tokenFile(account), "")
      const withTools = { tools: [READ] }
      const m1 = [{ role: "user", content: "same folders" }]
      await say("folders kept", m1, withTools, account)
      const first = startRec()
      const id = `fake-conversation-${turnRec().pid}`
      expect(first.home).not.toBe(account)
      await settled()
      expect(fs.existsSync(first.dir)).toBe(false)
      const m2 = [...m1, { role: "assistant", content: "folders kept" }, { role: "user", content: "again" }]
      await say("again kept", m2, withTools, account)
      expect(turnRec().conversation).toBe(id)
      expect(startRec()).toMatchObject({ dir: first.dir, home: first.home })
      // and across a restart: the list keeps the paths
      const accountKept = path.join(account, "agy-tui-conversations.json")
      expect(JSON.parse(fs.readFileSync(accountKept, "utf8")).kept.some((e) => e.place?.ws === first.dir && e.place?.ownHome === first.home)).toBe(true)
      // a folder something else has now is never shared
      await settled()
      fs.mkdirSync(first.dir)
      try {
        const m3 = [...m2, { role: "assistant", content: "again kept" }, { role: "user", content: "once more" }]
        await say("elsewhere", m3, withTools, account)
        expect(turnRec().conversation).toBe(id)
        expect(startRec().dir).not.toBe(first.dir)
        expect(fs.existsSync(first.dir)).toBe(true)
      } finally {
        fs.rmSync(first.dir, { recursive: true, force: true })
      }
    }, 30_000)

    // An agy started with --conversation tells its model that its subagents
    // and background tasks "have been stopped due to server restart": that
    // agy's own, never what the model started with the user's tools
    // (distinceeeee on X). The instructions say so, ahead of the chat, so a
    // conversation that began without the words goes on without them: new
    // ones there would miss the model's cache for all of it.
    test("with tools the instructions say agy's restart notice isn't about them; a conversation from before goes on with the words it began with", async () => {
      set("AGY_PATH", resumes)
      const account = path.join(tmp, "restart-note-account")
      fs.mkdirSync(path.dirname(tokenFile(account)), { recursive: true })
      fs.writeFileSync(tokenFile(account), "")
      const withTools = { tools: [READ] }
      const before = "agy's own tools are turned off in this session. The user's tools are given to you as mcp_tools_<name>: each is the tool the conversation calls <name>, run on the user's computer. Call them when the task needs one."
      const now = `${before} A notice that your subagents and background tasks have been stopped due to a server restart is about agy's own process only: the user's tools, and any work started with them, were not stopped by it, so don't stop or start any of that work again because of it.\n`
      // it goes to Google: agy and the tools are all it names
      expect(now).not.toMatch(/magpie|opencode/i)

      await say("no tools", [{ role: "user", content: "nothing to call" }], {}, account)
      expect(startRec().agentsMd).toBe("Answer in text. Every tool is turned off in this session.\n")

      const m1 = [{ role: "user", content: "start the subagents" }]
      await say("note one", m1, withTools, account)
      const first = startRec()
      expect(first.agentsMd).toBe(now)
      const id = `fake-conversation-${turnRec().pid}`
      await settled()
      const m2 = [...m1, { role: "assistant", content: "note one" }, { role: "user", content: "how are they?" }]
      await say("note two", m2, withTools, account)
      expect(startRec().args).toContain("--conversation")
      expect(startRec()).toMatchObject({ dir: first.dir, agentsMd: now })
      await settled()

      // read back from the list, in a new process: the one that has the words
      // keeps them, and the same list as an older version wrote it doesn't
      const keptFile = path.join(account, "agy-tui-conversations.json")
      const list = JSON.parse(fs.readFileSync(keptFile, "utf8"))
      const places = (file) => JSON.parse(fs.readFileSync(file, "utf8")).kept.filter((e) => e.id === id).map((e) => e.place)
      expect(places(keptFile).at(-1)).toEqual({ ws: first.dir, ownHome: first.home, noticeNote: true })
      const m3 = [...m2, { role: "assistant", content: "note two" }, { role: "user", content: "and now?" }]
      const m4 = [...m3, { role: "assistant", content: "note three" }, { role: "user", content: "still?" }]
      for (const old of [false, true]) {
        fs.writeFileSync(keptFile, JSON.stringify({ ...list, kept: list.kept.map((e) => old ? { ...e, place: { ws: e.place.ws, ownHome: e.place.ownHome } } : e) }))
        const restarted = await import(`./index.mjs?restart-note-${old}`)
        const next = async (answer, messages) => {
          set("FAKE_TUI_ANSWER", answer)
          fs.rmSync(record, { force: true })
          const res = await restarted.handle(account, "agy-tui://local/chat/completions", { method: "POST", body: JSON.stringify({ model: "gemini-3.1-pro-low", messages, ...withTools }) })
          expect(res.status).toBe(200)
          expect((await res.json()).choices[0].message.content).toBe(answer)
          expect(turnRec().conversation).toBe(id)
          await restarted.settled()
        }
        try {
          // and so on each turn, not only the first after the update
          for (const [answer, messages] of [["note three", m3], ["note four", m4]]) {
            await next(answer, messages)
            expect(startRec()).toMatchObject({ dir: first.dir, agentsMd: old ? `${before}\n` : now })
          }
          if (!old) continue
          // its folder taken: another path is in the instructions and the
          // cache is lost already, so the words cost nothing now
          fs.mkdirSync(first.dir)
          try {
            await next("note five", [...m4, { role: "assistant", content: "note four" }, { role: "user", content: "elsewhere?" }])
            expect(startRec().dir).not.toBe(first.dir)
            expect(startRec().agentsMd).toBe(now)
            expect(places(keptFile).at(-1)).toMatchObject({ ws: startRec().dir, noticeNote: true })
          } finally {
            fs.rmSync(first.dir, { recursive: true, force: true })
          }
        } finally {
          await restarted.settled()
        }
      }
    }, 60_000)

    // agy settles what a conversation takes of the workspace (the AGENTS.md
    // rule, the MCP servers, the hooks) by the experiments it fetches once
    // signed in; a message typed before them went without, and the model
    // called agy's own tools, each refused by rule (agy 1.5.23, seen).
    // With tools, a turn waits through transient failures until ready and
    // fails with 503 on timeout instead of silently dropping caller tools
    // (preserving the kept conversation for retry, returning HTTP 503 on
    // stream:true too, and never leaking a failed spare's 503); without
    // tools, a turn still goes on after the bounded wait.
    test("experiments gating: tool turns wait for recovery and fail 503 on timeout (stream + retry + spare safe), plain turns proceed", async () => {
      const withTools = { tools: [READ] }
      const m1 = [{ role: "user", content: "experiments first" }]
      await say("one", m1, withTools)
      expect(turnRec().experiments).toBe(true)
      const id = turnRec().conversation ?? `fake-conversation-${turnRec().pid}`
      set("FAKE_TUI_EXPERIMENTS_MS", "700")
      try {
        // the earlier turn's log names the same folder and has them: it
        // isn't taken for this agy's
        const m2 = [...m1, { role: "assistant", content: "one" }, { role: "user", content: "after them" }]
        await say("two", m2, withTools)
        expect(turnRec().conversation).toBe(id)
        expect(turnRec().experiments).toBe(true)

        // transient failure followed by recovery within timeout -> succeeds (200)
        set("FAKE_TUI_LOG", "W1223 05:19:25.100000 226 experiment_manager.go:115] Failed to refresh experiments: UNAVAILABLE")
        set("AGY_TUI_EXPERIMENTS_MS", "3000")
        const mRecover = [...m2, { role: "assistant", content: "two" }, { role: "user", content: "recovers after failure" }]
        expect((await say("recovered", mRecover, withTools)).content).toBe("recovered")
        expect(turnRec().conversation).toBe(id)
        expect(turnRec().experiments).toBe(true)

        // with tools + persistent failure through timeout + stream:true -> real HTTP 503
        set("FAKE_TUI_NO_EXPERIMENTS", "1")
        set("AGY_TUI_EXPERIMENTS_MS", "400")
        const m3 = [...mRecover, { role: "assistant", content: "recovered" }, { role: "user", content: "without them" }]
        const failAt = Date.now()
        const failed = await chat(m3, { ...withTools, stream: true })
        expect(failed.status).toBe(503)
        expect((await failed.json()).error?.message).toContain("couldn't refresh its experiments")
        expect(Date.now() - failAt).toBeGreaterThanOrEqual(400)

        // with tools + no log line through timeout -> 503 naming elapsed ms
        delete process.env.FAKE_TUI_LOG
        const toAt = Date.now()
        const timedOut = await chat(m3, withTools)
        expect(timedOut.status).toBe(503)
        expect((await timedOut.json()).error?.message).toContain("didn't refresh its experiments within 400ms")
        expect(Date.now() - toAt).toBeGreaterThanOrEqual(400)

        // once experiments recover, retrying the same m3 succeeds and keeps the same conversation id
        delete process.env.FAKE_TUI_NO_EXPERIMENTS
        set("FAKE_TUI_EXPERIMENTS_MS", "50")
        expect((await say("retried ok", m3, withTools)).content).toBe("retried ok")
        expect(turnRec().conversation).toBe(id)
        expect(turnRec().experiments).toBe(true)

        // with spares enabled, a spare that fails experiments during background boot is discarded and does not poison the next request
        set("AGY_TUI_SPARES", "1")
        set("FAKE_TUI_NO_EXPERIMENTS", "1")
        set("AGY_TUI_EXPERIMENTS_MS", "300")
        const freshFail = await chat([{ role: "user", content: "spare seed fail" }], withTools)
        expect(freshFail.status).toBe(503)
        delete process.env.FAKE_TUI_NO_EXPERIMENTS
        set("AGY_TUI_EXPERIMENTS_MS", "2000")
        expect((await say("spare ok", [{ role: "user", content: "fresh after spare fail" }], withTools)).content).toBe("spare ok")
        expect(turnRec().experiments).toBe(true)

        // without tools + experiments timeout -> still proceeds after bounded wait
        set("AGY_TUI_SPARES", "0")
        set("FAKE_TUI_NO_EXPERIMENTS", "1")
        set("AGY_TUI_EXPERIMENTS_MS", "400")
        const plainAt = Date.now()
        expect((await say("plain ok", [{ role: "user", content: "no tools without experiments" }])).content).toBe("plain ok")
        expect(turnRec().experiments).toBe(false)
        expect(Date.now() - plainAt).toBeGreaterThanOrEqual(400)
      } finally {
        await settled()
        set("AGY_TUI_SPARES", "0")
        for (const k of ["FAKE_TUI_EXPERIMENTS_MS", "FAKE_TUI_NO_EXPERIMENTS", "FAKE_TUI_LOG", "AGY_TUI_EXPERIMENTS_MS"]) delete process.env[k]
      }
    }, 30_000)

    test("streamed, a turn carried on gives its own reply and the model calls it made, none before them", async () => {
      set("FAKE_TUI_STREAM_MS", "50")
      try {
        const m1 = [{ role: "user", content: "stream one" }]
        set("FAKE_TUI_STREAM", JSON.stringify(["One ", "reply."]))
        const first = await readStream(await chat(m1, { stream: true }))
        const usage1 = JSON.parse(first.events.at(-2)).usage
        expect(usage1.prompt_tokens).toBe(6100)
        const id = turnRec().conversation ?? `fake-conversation-${turnRec().pid}`
        await settled()
        set("FAKE_TUI_STREAM", JSON.stringify(["Two ", "replies."]))
        const second = await readStream(await chat([...m1, { role: "assistant", content: "One reply." }, { role: "user", content: "stream two" }], { stream: true }))
        expect(turnRec().conversation).toBe(id)
        expect(second.deltas.map((d) => d.content).join("")).toBe("Two replies.")
        expect(JSON.parse(second.events.at(-2)).usage).toEqual(usage1)
      } finally {
        delete process.env.FAKE_TUI_STREAM
        delete process.env.FAKE_TUI_STREAM_MS
      }
    }, 30_000)

    test("streamed, a turn carried on after agy closed its WAL store (no -wal/-shm) gives only its own reply, thinking, and usage", async () => {
      set("FAKE_TUI_STREAM_MS", "50")
      try {
        const m1 = [{ role: "user", content: "wal one" }]
        set("FAKE_TUI_THINK", JSON.stringify(["Think one."]))
        set("FAKE_TUI_STREAM", JSON.stringify(["One ", "reply."]))
        const first = await readStream(await chat(m1, { stream: true }))
        const usage1 = JSON.parse(first.events.at(-2)).usage
        expect(usage1.prompt_tokens).toBe(6100)
        const id = turnRec().conversation ?? `fake-conversation-${turnRec().pid}`
        await settled()

        // Simulate real agy's clean SQLite shutdown: checkpoint WAL and remove -wal/-shm.
        const dbFile = path.join(home, ".gemini", "antigravity-cli", "conversations", `${id}.db`)
        const w = new Database(dbFile)
        w.run("PRAGMA wal_checkpoint(TRUNCATE)")
        w.close()
        fs.rmSync(`${dbFile}-wal`, { force: true })
        fs.rmSync(`${dbFile}-shm`, { force: true })
        expect(fs.existsSync(`${dbFile}-wal`)).toBe(false)
        expect(fs.existsSync(`${dbFile}-shm`)).toBe(false)

        set("FAKE_TUI_THINK", JSON.stringify(["Think two."]))
        set("FAKE_TUI_STREAM", JSON.stringify(["Two ", "replies."]))
        const second = await readStream(await chat([...m1, { role: "assistant", content: "One reply." }, { role: "user", content: "wal two" }], { stream: true }))
        expect(turnRec().conversation).toBe(id)
        expect(second.deltas.map((d) => d.content).filter(Boolean).join("")).toBe("Two replies.")
        expect(second.deltas.map((d) => d.reasoning).filter(Boolean).join("")).toBe("Think two.")
        expect(JSON.parse(second.events.at(-2)).usage).toEqual(usage1)
      } finally {
        delete process.env.FAKE_TUI_THINK
        delete process.env.FAKE_TUI_STREAM
        delete process.env.FAKE_TUI_STREAM_MS
      }
    }, 30_000)

    test("a chat that isn't the one a turn answered starts a conversation of its own, typed in whole", async () => {
      const m1 = [{ role: "user", content: "the root" }]
      await say("the root answer", m1)
      await settled()
      const whole = async (messages) => {
        await say("another answer", messages)
        expect(startRec().args).not.toContain("--conversation")
        expect(turnRec().prompt).toBe(turnOf(messages).prompt)
      }
      // an earlier message edited
      await whole([{ role: "user", content: "the root, edited" }, { role: "assistant", content: "the root answer" }, { role: "user", content: "next" }])
      // the answer changed
      await whole([...m1, { role: "assistant", content: "not what was said" }, { role: "user", content: "next" }])
      // instructions after the answer
      await whole([...m1, { role: "assistant", content: "the root answer" }, { role: "system", content: "now be terse" }, { role: "user", content: "next" }])
      // the chat itself goes on; a fork of it after that gets the
      // conversation as it was (the tests below)
      const next = [...m1, { role: "assistant", content: "the root answer" }, { role: "user", content: "next" }]
      await say("carried", next)
      expect(startRec().args).toContain("--conversation")
    }, 30_000)

    // plugins#2014: a side request (Hermes' background review, /btw) sends
    // the chat with one more message, and carries the conversation on
    // first; the chat's own next turn comes back to the same checkpoint
    const transcriptOf = (account, id) => fs.readFileSync(path.join(account, ".gemini", "antigravity-cli", "brain", id, ".system_generated", "logs", "transcript_full.jsonl"), "utf8")
    // the replies in a conversation's store, as the fake writes them
    // streamed (FAKE_TUI_STREAM)
    const storeReplies = (account, id) => {
      const db = new Database(path.join(account, ".gemini", "antigravity-cli", "conversations", `${id}.db`), { readonly: true })
      try {
        return db.query("SELECT step_payload FROM steps WHERE step_type = 15 ORDER BY idx").all().map((r) => replyOf(r.step_payload))
      } finally {
        db.close()
      }
    }
    const accountOf = (name) => {
      const account = path.join(tmp, name)
      fs.mkdirSync(path.dirname(tokenFile(account)), { recursive: true })
      fs.writeFileSync(tokenFile(account), "")
      return account
    }
    const sayStored = async (answer, messages, account) => {
      set("FAKE_TUI_STREAM", JSON.stringify([answer]))
      set("FAKE_TUI_STREAM_MS", "20")
      try {
        return await say(answer, messages, {}, account)
      } finally {
        delete process.env.FAKE_TUI_STREAM
        delete process.env.FAKE_TUI_STREAM_MS
      }
    }
    const snapshots = (account) => { try { return fs.readdirSync(path.join(account, "agy-tui-snapshots")).sort() } catch { return [] } }

    test("a side request that carries the chat on first leaves the chat's next turn its conversation, put back as it was (plugins#2014)", async () => {
      const account = accountOf("fork-first-account")
      const m1 = [{ role: "user", content: "the main question" }]
      await sayStored("the main answer", m1, account)
      const id = `fake-conversation-${turnRec().pid}`
      const dir = startRec().dir
      // the side request: the same chat and one more message, first
      const side = [...m1, { role: "assistant", content: "the main answer" }, { role: "user", content: "review the chat" }]
      await sayStored("reviewed", side, account)
      expect(turnRec().conversation).toBe(id)
      expect(storeReplies(account, id)).toEqual(["the main answer", "reviewed"])
      // the chat's own next turn: the same conversation, in the same
      // folder, as it was before the side request
      const m2 = [...m1, { role: "assistant", content: "the main answer" }, { role: "user", content: "the second question" }]
      await sayStored("the second answer", m2, account)
      const args = startRec().args
      expect(args[args.indexOf("--conversation") + 1]).toBe(id)
      expect(startRec().dir).toBe(dir)
      expect(turnRec()).toMatchObject({ conversation: id, prompt: "the second question" })
      await settled()
      expect(storeReplies(account, id)).toEqual(["the main answer", "the second answer"])
      const transcript = transcriptOf(account, id)
      for (const w of ["the main question", "the second question", "the second answer"]) expect(transcript).toContain(w)
      expect(transcript).not.toContain("review the chat")
      // the side request's next turn has a conversation of its own
      await say("reviewed again", [...side, { role: "assistant", content: "reviewed" }, { role: "user", content: "review more" }], {}, account)
      expect(startRec().args).not.toContain("--conversation")
      // the chat goes on in place; the checkpoint it came back to is the
      // past now, and one snapshot is left, of where it is
      await say("the third answer", [...m2, { role: "assistant", content: "the second answer" }, { role: "user", content: "a third" }], {}, account)
      expect(turnRec().conversation).toBe(id)
      expect(snapshots(account)).toEqual([id])
      await settled()
      expect(JSON.parse(fs.readFileSync(path.join(account, "agy-tui-conversations.json"), "utf8")).kept.filter((e) => e.id === id).map((e) => Boolean(e.lent))).toEqual([true, false])
    }, 30_000)

    test("a fork that comes back to a checkpoint the chat went on from gets the conversation as it was, and the chat's later turn starts its own", async () => {
      const account = accountOf("fork-later-account")
      const m1 = [{ role: "user", content: "the root" }]
      await sayStored("the root answer", m1, account)
      const id = `fake-conversation-${turnRec().pid}`
      const m2 = [...m1, { role: "assistant", content: "the root answer" }, { role: "user", content: "the main line" }]
      await sayStored("the main answer", m2, account)
      expect(turnRec().conversation).toBe(id)
      // /rewind, or a fork: back to the first checkpoint
      await sayStored("the forked answer", [...m1, { role: "assistant", content: "the root answer" }, { role: "user", content: "a fork" }], account)
      expect(turnRec()).toMatchObject({ conversation: id, prompt: "a fork" })
      await settled()
      expect(storeReplies(account, id)).toEqual(["the root answer", "the forked answer"])
      expect(transcriptOf(account, id)).not.toContain("the main line")
      // the main line's checkpoint went with what it pointed to
      const kept = JSON.parse(fs.readFileSync(path.join(account, "agy-tui-conversations.json"), "utf8")).kept
      expect(kept.filter((e) => e.id === id)).toHaveLength(2)
      await say("cold", [...m2, { role: "assistant", content: "the main answer" }, { role: "user", content: "the main line goes on" }], {}, account)
      expect(startRec().args).not.toContain("--conversation")
      expect(turnRec().prompt).toContain("the root")
    }, 30_000)

    test("a conversation another request has open is never put back: the request that came back starts its own", async () => {
      const account = accountOf("fork-open-account")
      const m1 = [{ role: "user", content: "open question" }]
      await say("open answer", m1, {}, account)
      const id = `fake-conversation-${turnRec().pid}`
      // the side request stops at a call of the client's tool, its agy
      // waiting on the result with the conversation open
      const side = [...m1, { role: "assistant", content: "open answer" }, { role: "user", content: "use the tool" }]
      set("FAKE_TUI_CALL", JSON.stringify({ name: "read", arguments: { path: "a.txt" } }))
      let first
      try {
        fs.rmSync(record, { force: true })
        const res = await chat(side, { tools: [READ] }, account)
        expect(res.status).toBe(200)
        first = (await res.json()).choices[0]
        expect(first.finish_reason).toBe("tool_calls")
        expect(turnRec().conversation).toBe(id)
      } finally {
        delete process.env.FAKE_TUI_CALL
      }
      const before = transcriptOf(account, id)
      await say("its own", [...m1, { role: "assistant", content: "open answer" }, { role: "user", content: "the main line" }], {}, account)
      expect(startRec().args).not.toContain("--conversation")
      expect(turnRec().conversation).not.toBe(id)
      expect(transcriptOf(account, id)).toBe(before)
      // the side request goes on with the same agy, in its conversation
      const res2 = await chat([...side, first.message, { role: "tool", tool_call_id: "call_fake1", content: "a.txt" }], { tools: [READ] }, account)
      expect(res2.status).toBe(200)
      expect((await res2.json()).choices[0].message.content).toBe("the fake's answer after the tool")
      expect(transcriptOf(account, id)).toContain("use the tool")
      await settled()
    }, 30_000)

    test("an account keeps a snapshot a conversation, MAX_SNAPSHOTS in all, the oldest going first with its checkpoint", async () => {
      const account = accountOf("snapshot-cap-account")
      const chats = []
      for (let i = 0; i < 9; i++) {
        const m1 = [{ role: "user", content: `chat ${i}` }]
        await say(`answer ${i}`, m1, {}, account)
        const id = `fake-conversation-${turnRec().pid}`
        await say(`next ${i}`, [...m1, { role: "assistant", content: `answer ${i}` }, { role: "user", content: `on ${i}` }], {}, account)
        expect(turnRec().conversation).toBe(id)
        chats.push({ m1, id })
      }
      await settled()
      expect(snapshots(account)).toEqual(chats.slice(1).map((c) => c.id).sort())
      // the oldest checkpoint went, its conversation kept for the turn on from it
      expect(fs.existsSync(path.join(account, ".gemini", "antigravity-cli", "brain", chats[0].id))).toBe(true)
      const back = (i) => say(`back ${i}`, [...chats[i].m1, { role: "assistant", content: `answer ${i}` }, { role: "user", content: `back ${i}` }], {}, account)
      await back(0)
      expect(startRec().args).not.toContain("--conversation")
      await back(1)
      expect(turnRec()).toMatchObject({ conversation: chats[1].id, prompt: "back 1" })
      await settled()
    }, 60_000)

    test("with AGY_TUI_CARRY=0, or an agy without --conversation, nothing is kept or carried on", async () => {
      const m1 = [{ role: "user", content: "never kept" }]
      for (const [k, v] of [["AGY_TUI_CARRY", "0"], ["AGY_PATH", current]]) {
        const was = process.env[k]
        process.env[k] = v
        try {
          await say("an answer", m1)
          await settled()
          const id = `fake-conversation-${turnRec().pid}`
          expect(fs.existsSync(path.join(brain, id))).toBe(false)
          await say("again", [...m1, { role: "assistant", content: "an answer" }, { role: "user", content: "more" }])
          expect(startRec().args).not.toContain("--conversation")
        } finally {
          was === undefined ? delete process.env[k] : (process.env[k] = was)
        }
      }
    }, 30_000)
    test("follow-ups reuse the same live terminal and only send the new message", async () => {
      const starts = `${record}.starts`
      const read = () => (fs.existsSync(starts) ? fs.readFileSync(starts, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [])
      fs.rmSync(starts, { force: true })
      set("AGY_PATH", resumes)
      process.env.AGY_TUI_SPARES = "1"
      try {
        const m1 = [{ role: "user", content: "with a spare" }]
        await say("spared", m1)
        const pid = turnRec().pid
        const id = `fake-conversation-${pid}`
        const messages = [...m1]
        for (let i = 1; i <= 3; i++) {
          const prompt = `go on ${i}`
          messages.push({ role: "assistant", content: "spared" }, { role: "user", content: prompt })
          expect((await say("spared", messages)).content).toBe("spared")
          expect(turnRec()).toMatchObject({ pid, conversation: id, prompt })
        }
        expect(read().filter((s) => s.args.includes("--conversation"))).toEqual([])
        await settled()
        messages.push({ role: "assistant", content: "spared" }, { role: "user", content: "resume after exit" })
        expect((await say("resumed", messages)).content).toBe("resumed")
        expect(turnRec()).toMatchObject({ conversation: id, prompt: "resume after exit" })
        expect(turnRec().pid).not.toBe(pid)
        await settled()
        for (const s of read()) expect(() => process.kill(s.pid, 0)).toThrow()
      } finally {
        process.env.AGY_TUI_SPARES = "0"
        await settled()
      }
    }, 30_000)

    // omp, a file read again every prompt, the read before it taken out of
    // the chat: each prompt used to be the whole chat pasted into a new
    // conversation
    const SUPERSEDED = "[Superseded by a newer read of this file]"
    const reads = (n) => [
      { role: "assistant", content: null, tool_calls: [{ id: `read_${n}`, type: "function", function: { name: "read", arguments: '{"path":"a.txt"}' } }] },
      { role: "tool", tool_call_id: `read_${n}`, content: `reading ${n} of the file, `.repeat(40) },
    ]
    const superseded = (messages) => {
      const newest = messages.findLastIndex((m) => m.role === "tool")
      return messages.map((m, i) => m.role === "tool" && i !== newest ? { ...m, content: SUPERSEDED } : m)
    }

    test("a client that takes a file's old read out once it is read again: the chat goes on in its conversation, until a quarter is out", async () => {
      // what each prompt went on in, the instructions so long
      const prompts = async (name, rules, n) => {
        let messages = [{ role: "system", content: `${name}. ${"A rule to keep. ".repeat(rules)}` }]
        const seen = []
        for (let i = 1; i <= n; i++) {
          messages = superseded([...messages, { role: "user", content: `${name}: look again, ${i}` }, ...reads(i)])
          const answer = await say(`${name}: looked ${i} times`, messages)
          const { conversation, pid, prompt } = turnRec()
          seen.push({ on: conversation ?? null, id: conversation ?? `fake-conversation-${pid}`, prompt })
          await settled()
          messages.push({ role: "assistant", content: answer.content })
        }
        return seen
      }
      // little of a long chat: one conversation, given the new messages alone
      const long = await prompts("a long chat", 1500, 4)
      expect(long.map((s) => s.on)).toEqual([null, long[0].id, long[0].id, long[0].id])
      expect(long[3].prompt).toContain("a long chat: look again, 4")
      expect(long[3].prompt).toContain("reading 4 of the file")
      for (const w of ["A rule to keep", "look again, 3", "reading 3", SUPERSEDED]) expect(long[3].prompt).not.toContain(w)
      // a short one: the second read taken out makes it more than a quarter,
      // and it starts over from the client's chat, what is out counted anew
      const short = await prompts("a short chat", 250, 4)
      expect(short.map((s) => s.on)).toEqual([null, short[0].id, null, short[2].id])
      expect(short[2].prompt).toContain("A rule to keep")
      expect(short[2].prompt).toContain(SUPERSEDED)
      expect(short[2].prompt).not.toContain("reading 2")
    }, 60_000)

    test("a read taken out while a call is parked: the same agy goes on with the result, and what is out counts for the next prompt", async () => {
      const tools = [{ type: "function", function: { name: "read", description: "Read a file", parameters: { type: "object", properties: { path: { type: "string" } } } } }]
      const run = async (name, rules) => {
        const messages = [{ role: "system", content: `${name}. ${"A rule to keep. ".repeat(rules)}` }, { role: "user", content: `${name}: look` }, ...reads(1), ...reads(2)]
        set("FAKE_TUI_CALL", JSON.stringify({ name: "read", arguments: { path: "a.txt" } }))
        let called
        try {
          called = await say(`${name}: the last look`, messages, { tools })
        } finally {
          delete process.env.FAKE_TUI_CALL
        }
        expect(called.tool_calls).toHaveLength(1)
        const { pid } = turnRec()
        fs.rmSync(`${record}.results`, { force: true })
        fs.rmSync(record, { force: true })
        const third = [...messages.slice(0, 3), { ...messages[3], content: SUPERSEDED }, ...messages.slice(4), called, { ...reads(3)[1], tool_call_id: called.tool_calls[0].id }]
        const res = await chat(third, { tools })
        expect(res.status).toBe(200)
        const answer = (await res.json()).choices[0].message
        expect(answer.tool_calls).toBeUndefined()
        // no agy started: the one that waited was given the result
        expect(fs.existsSync(record)).toBe(false)
        expect(JSON.stringify(JSON.parse(fs.readFileSync(`${record}.results`, "utf8")))).toContain("reading 3 of the file")
        await settled()
        await say(`${name}: done`, [...superseded(third), { role: "assistant", content: answer.content }, { role: "user", content: `${name}: go on` }], { tools })
        const next = turnRec().conversation ?? null
        await settled()
        return { next, id: `fake-conversation-${pid}` }
      }
      const long = await run("a long chat, parked", 1500)
      expect(long.next).toBe(long.id)
      expect((await run("a short chat, parked", 270)).next).toBeNull()
    }, 60_000)

    // plugins#2234 (sinsoul): agy wrote the whole answer and sat idle at
    // its prompt, but the screen magpie's terminal drew of it had drifted
    // (yetone/magpie#9557), so the turn waited out its 1200s
    describe("a turn agy ended under a screen drawn wrong (plugins#2234)", () => {
      const drift = {
        AGY_TUI_STILL_MS: "1000",
        // far past what the turn should take: the old wait ran into it
        AGY_TUI_TURN_TIMEOUT_MS: "20000",
      }
      const withDrift = async (vars, f) => {
        const was = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]))
        Object.assign(process.env, vars)
        try {
          return await f()
        } finally {
          for (const [k, v] of Object.entries(was)) v === undefined ? delete process.env[k] : (process.env[k] = v)
        }
      }
      // sinsoul's reply: CJK, a logical line 312 columns wide
      const long = `结论如下。\n${"长".repeat(156)}\n结束。`
      const held = () => Number(fs.readFileSync(`${record}.held`, "utf8"))

      test("ends on agy's transcript, and its agy is never typed into again", async () => {
        const starts = `${record}.starts`
        const read = () => (fs.existsSync(starts) ? fs.readFileSync(starts, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [])
        fs.rmSync(starts, { force: true })
        process.env.AGY_TUI_SPARES = "1"
        try {
          const m1 = [{ role: "user", content: "写长一点" }]
          // "? for shortcuts" lost under a rule with a stale spinner glyph
          await withDrift({ ...drift, FAKE_TUI_DRIFT: "A" }, async () => {
            expect((await say(long, m1)).content).toBe(long)
          })
          const pid = turnRec().pid
          const id = `fake-conversation-${pid}`
          // a stale "esc to cancel…" left on the screen
          const m2 = [...m1, { role: "assistant", content: long }, { role: "user", content: "再来" }]
          await withDrift({ ...drift, FAKE_TUI_DRIFT: "C" }, async () => {
            expect((await say(long, m2)).content).toBe(long)
          })
          // carried on in an agy started with the conversation, not the drifted one
          expect(turnRec()).toMatchObject({ conversation: id, prompt: "再来" })
          expect(turnRec().pid).not.toBe(pid)
          expect(read().find((s) => s.pid === turnRec().pid).args).toContain("--conversation")
          // and the next, drawn right, in the one before it neither
          const second = turnRec().pid
          const m3 = [...m2, { role: "assistant", content: long }, { role: "user", content: "好" }]
          expect((await say("好的", m3)).content).toBe("好的")
          expect(turnRec()).toMatchObject({ conversation: id, prompt: "好" })
          expect(turnRec().pid).not.toBe(second)
        } finally {
          process.env.AGY_TUI_SPARES = "0"
          await settled()
        }
      }, 60_000)

      test("waits while agy still draws its spinner, or its store has the step still coming", async () => {
        for (const hold of ["spin", "store"]) {
          await withDrift({ ...drift, FAKE_TUI_DRIFT: "C", FAKE_TUI_DRIFT_HOLD: hold, FAKE_TUI_HOLD_MS: "3000" }, async () => {
            fs.rmSync(`${record}.held`, { force: true })
            const m = [{ role: "user", content: `hold ${hold}` }]
            const content = (await say(long, m)).content
            const at = Date.now()
            expect(content).toBe(long)
            // ended only once agy was done, never in the hold
            expect(fs.existsSync(`${record}.held`)).toBe(true)
            expect(at).toBeGreaterThanOrEqual(held())
          })
        }
      }, 60_000)
    })

    test("identical histories from two gateway callers keep separate live conversations", async () => {
      set("AGY_PATH", resumes)
      set("FAKE_TUI_ANSWER_PID", "1")
      process.env.AGY_TUI_SPARES = "1"
      const sharedHome = path.join(tmp, "shared-account")
      fs.mkdirSync(path.dirname(tokenFile(sharedHome)), { recursive: true })
      fs.writeFileSync(tokenFile(sharedHome), "")
      const opening = [{ role: "user", content: "shared opening" }]
      const ask = async (caller, messages) => {
        const response = await handle(sharedHome, "agy-tui://local/chat/completions", {
          headers: { "x-magpie-caller-id": caller, "x-magpie-session": "same" },
          body: JSON.stringify({ model: "gemini-3.1-pro-low", messages }),
        })
        const result = await response.json()
        expect(result.error?.message).toBeUndefined()
        expect(response.status).toBe(200)
        const content = result.choices[0].message.content
        expect(content).toMatch(/^answer from \d+$/)
        const pid = Number(content.slice("answer from ".length))
        const id = `fake-conversation-${pid}`
        return { content, pid, id }
      }
      try {
        const [alice, bob] = await Promise.all([ask("alice", opening), ask("bob", opening)])
        expect(alice.pid).not.toBe(bob.pid)
        for (const [caller, previous] of [["alice", alice], ["bob", bob]]) {
          const follow = [...opening, { role: "assistant", content: previous.content }, { role: "user", content: "go on" }]
          expect(await ask(caller, follow)).toEqual(previous)
          expect(turnRec()).toMatchObject({ pid: previous.pid, prompt: "go on", conversation: previous.id })
        }
      } finally {
        process.env.AGY_TUI_SPARES = "0"
        delete process.env.FAKE_TUI_ANSWER_PID
        await settled()
      }
    }, 30_000)

    const starts = () => { try { return fs.readFileSync(`${record}.starts`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) } catch { return [] } }
    const big = (tag, n) => `${tag} ${"x".repeat(n)}`
    const longChat = (tag) => [
      { role: "system", content: `Be brief ${tag}.` },
      { role: "user", content: big(`${tag}-Q1`, 120_000) },
      { role: "assistant", content: big(`${tag}-A1`, 120_000) },
      { role: "user", content: big(`${tag}-Q2`, 120_000) },
      { role: "assistant", content: `${tag}-A2` },
      { role: "user", content: `${tag} the newest question` },
    ]

    test("a chat longer than one message goes to the model whole: agy starts with it written into its store, every turn a step, only the newest message typed; the next request carries it on", async () => {
      const m = longChat("seed")
      expect(turnOf(m).cut).toBe(true)
      expect((await say("seeded answer", m)).content).toBe("seeded answer")
      const args = startRec().args
      const id = args[args.indexOf("--conversation") + 1]
      expect(id).toMatch(/^[0-9a-f-]{36}$/)
      expect(turnRec()).toMatchObject({ conversation: id, prompt: "seed the newest question" })
      const file = path.join(home, ".gemini", "antigravity-cli", "conversations", `${id}.db`)
      expect(seededSteps(file)).toEqual(seedSteps(m).steps)
      expect(seededSteps(file).map((s) => s.text).join("")).toContain(big("seed-Q1", 120_000))
      // kept, as any answered turn is: the next request types its message alone
      await settled()
      expect((await say("carried after seeding", [...m, { role: "assistant", content: "seeded answer" }, { role: "user", content: "seed again" }])).content).toBe("carried after seeding")
      expect(turnRec()).toMatchObject({ conversation: id, prompt: "seed again" })
    }, 30_000)

    test("a newest message over what one message takes is typed in its last part, the rest steps before it; an agy without --conversation still refuses it", async () => {
      const newest = big("NEWEST", 400_000)
      expect((await say("a long one read", [{ role: "user", content: newest }])).content).toBe("a long one read")
      const id = turnRec().conversation
      expect(id).toMatch(/^[0-9a-f-]{36}$/)
      const steps = seededSteps(path.join(home, ".gemini", "antigravity-cli", "conversations", `${id}.db`))
      expect(steps.every((x) => x.role === "user")).toBe(true)
      expect(steps.map((x) => x.text.replace("\n\n[continued in the next message]", "")).join("") + turnRec().prompt).toBe(newest)
      set("AGY_PATH", current)
      try {
        const res = await chat([{ role: "user", content: newest }])
        expect(res.status).toBe(400)
        expect((await res.json()).error.message).toMatch(/^the last message is 400007 bytes, more than agy takes/)
      } finally {
        set("AGY_PATH", resumes)
      }
    }, 30_000)

    test("an agy that won't start with the written conversation gets the chat typed in, as much as one message takes, and the conversation is taken away", async () => {
      const m = longChat("forgot")
      fs.rmSync(`${record}.starts`, { force: true })
      set("FAKE_TUI_FORGETS", "1")
      try {
        expect((await say("typed instead", m)).content).toBe("typed instead")
      } finally {
        delete process.env.FAKE_TUI_FORGETS
      }
      const seeded = starts().find((x) => x.args.includes("--conversation"))
      const id = seeded.args[seeded.args.indexOf("--conversation") + 1]
      expect(startRec().args).not.toContain("--conversation")
      expect(turnRec().prompt).toBe(turnOf(m).prompt)
      await settled()
      expect(fs.existsSync(path.join(home, ".gemini", "antigravity-cli", "conversations", `${id}.db`))).toBe(false)
      expect(fs.existsSync(path.join(brain, id))).toBe(false)
    }, 120_000)

    test("a lost retained session is rebuilt with the complete request history", async () => {
      const history = longChat("lost")
      expect((await say("answer before the session was lost", history)).content).toBe("answer before the session was lost")
      const lost = turnRec().conversation
      expect(lost).toMatch(/^[0-9a-f-]{36}$/)
      const messages = [
        ...history,
        { role: "assistant", content: "answer before the session was lost" },
        { role: "user", content: "continue on this worker" },
      ]
      set("FAKE_TUI_FORGETS_ID", lost)
      try {
        expect((await say("reconstructed", messages)).content).toBe("reconstructed")
        const restored = turnRec().conversation
        expect(restored).toMatch(/^[0-9a-f-]{36}$/)
        expect(restored).not.toBe(lost)
        expect(turnRec().prompt).toBe("continue on this worker")
        const db = path.join(home, ".gemini", "antigravity-cli", "conversations", `${restored}.db`)
        expect(seededSteps(db)).toEqual(seedSteps(messages).steps)
      } finally {
        delete process.env.FAKE_TUI_FORGETS_ID
      }
    }, 120_000)

    test("a chat that fits, or AGY_TUI_SEED=0, is typed in as before", async () => {
      await say("short", [{ role: "user", content: "a short chat" }])
      expect(startRec().args).not.toContain("--conversation")
      expect(turnRec().prompt).toBe("a short chat")
      set("AGY_TUI_SEED", "0")
      try {
        const m = longChat("off")
        await say("cut", m)
        expect(startRec().args).not.toContain("--conversation")
        expect(turnRec().prompt).toBe(turnOf(m).prompt)
      } finally {
        delete process.env.AGY_TUI_SEED
      }
    }, 120_000)

    test("a restart reads the list: what is past a day goes, the oldest past 32 go, a conversation on no list goes after a day, and an id that isn't one is never a path", async () => {
      const other = path.join(state, "agy-tui", "accounts", "fedcba9876543210")
      const ac = path.join(other, ".gemini", "antigravity-cli")
      const dir = (id) => path.join(ac, "brain", id)
      const now = Date.now()
      const ids = ["expired", ...Array.from({ length: 40 }, (_, i) => `kept-${i}`), "../escape"]
      for (const id of [...ids, "old-orphan", "new-orphan"]) fs.mkdirSync(dir(id), { recursive: true })
      const dayAgo = new Date(now - 25 * 3600_000)
      fs.utimesSync(dir("old-orphan"), dayAgo, dayAgo)
      // a store left without its folder, and one whose name starts as a kept one's
      const db = (name) => path.join(ac, "conversations", name)
      fs.mkdirSync(path.join(ac, "conversations"), { recursive: true })
      for (const name of ["lone.db", "lone.db-wal", "kept-1.db", "kept-10.db", "kept-10.db-wal"]) fs.writeFileSync(db(name), "")
      for (const name of ["lone.db", "lone.db-wal"]) fs.utimesSync(db(name), dayAgo, dayAgo)
      fs.writeFileSync(path.join(other, "agy-tui-conversations.json"), JSON.stringify({ server: "tools", kept: ids.map((id, i) => ({ key: `k${i}`, id, replies: [], at: id === "expired" ? now - 25 * 3600_000 : now - (50 - i) * 1000 })) }))
      expect(await carriedOn(other, [{ role: "user", content: "x" }, { role: "assistant", content: "y" }, { role: "user", content: "z" }], { agy: resumes })).toBeNull()
      await settled()
      const left = (id) => fs.existsSync(dir(id))
      expect(left("expired")).toBe(false)
      expect(left("old-orphan")).toBe(false)
      expect(left("new-orphan")).toBe(true)
      expect(left("../escape")).toBe(true)
      for (let i = 0; i < 40; i++) expect(left(`kept-${i}`)).toBe(i >= 8)
      expect(fs.readdirSync(path.join(ac, "conversations")).sort()).toEqual(["kept-10.db", "kept-10.db-wal"])
      expect(JSON.parse(fs.readFileSync(path.join(other, "agy-tui-conversations.json"), "utf8")).kept.map((e) => e.id)).toEqual(Array.from({ length: 32 }, (_, i) => `kept-${i + 8}`))
    }, 30_000)

    test("a restart pruning keeps up to 8 multi-turn chats (6+ hashes) when a burst of short chats exceeds 32", async () => {
      const other = path.join(state, "agy-tui", "accounts", "0123456789abcdef")
      const ac = path.join(other, ".gemini", "antigravity-cli")
      const dir = (id) => path.join(ac, "brain", id)
      const now = Date.now()
      const h = "a".repeat(64)
      const makeRec = (id, count, ageMs) => ({
        key: `k-${id}`,
        id,
        replies: [],
        at: now - ageMs,
        scope: h,
        hashes: Array.from({ length: count }, () => h),
        roles: Array.from({ length: count }, (_, i) => (i % 2 === 0 ? "user" : "assistant")),
        bare: Array.from({ length: count }, () => null),
        turn: count - 1,
      })
      const entries = [
        ...Array.from({ length: 8 }, (_, i) => makeRec(`long-${i}`, 6, (100 - i) * 1000)),
        ...Array.from({ length: 32 }, (_, i) => makeRec(`short-${i}`, 2, (50 - i) * 1000)),
      ]
      for (const e of entries) fs.mkdirSync(dir(e.id), { recursive: true })
      fs.writeFileSync(path.join(other, "agy-tui-conversations.json"), JSON.stringify({ server: "tools", kept: entries }))
      expect(await carriedOn(other, [{ role: "user", content: "x" }, { role: "assistant", content: "y" }, { role: "user", content: "z" }], { agy: resumes })).toBeNull()
      await settled()
      const saved = JSON.parse(fs.readFileSync(path.join(other, "agy-tui-conversations.json"), "utf8")).kept.map((e) => e.id)
      expect(saved).toEqual([
        ...Array.from({ length: 8 }, (_, i) => `long-${i}`),
        ...Array.from({ length: 24 }, (_, i) => `short-${i + 8}`),
      ])
      for (let i = 0; i < 8; i++) expect(fs.existsSync(dir(`long-${i}`))).toBe(true)
      for (let i = 0; i < 8; i++) expect(fs.existsSync(dir(`short-${i}`))).toBe(false)
      for (let i = 8; i < 32; i++) expect(fs.existsSync(dir(`short-${i}`))).toBe(true)
    }, 30_000)

    // plugins#2589 (banyudu): an entry read back from the file had no
    // `ready`, and with the request's live signal lent() raced it as a
    // promise: "undefined is not an object (evaluating 'promise.then')", a
    // 502 for every chat carried on after a restart
    test("plugins#2589: after a restart, a kept chat and a lent checkpoint read from the file carry on under a live signal", async () => {
      const other = path.join(state, "agy-tui", "accounts", "2589258925892589")
      const brain = (id) => path.join(other, ".gemini", "antigravity-cli", "brain", id)
      const first = [{ role: "user", content: "one" }]
      const lentFirst = [{ role: "user", content: "lent one" }]
      for (const id of ["synthetic-chat", "synthetic-lent"]) fs.mkdirSync(brain(id), { recursive: true })
      fs.writeFileSync(path.join(brain("synthetic-lent"), "marker"), "v1")
      expect(takeSnapshot(other, "synthetic-lent")).toBe(true)
      // saved as a process before the restart saved it
      saveKept(other, new Map([
        [chatKey(first), { id: "synthetic-chat", at: Date.now(), ...keptReplies(["two"]) }],
        [chatKey(lentFirst), { id: "synthetic-lent", at: Date.now(), lent: true, ...keptReplies(["lent two"]) }],
      ]))
      const signal = new AbortController().signal
      const turn = await carriedOn(other, [...first, { role: "assistant", content: "two" }, { role: "user", content: "three" }], { agy: "fake", tools: [], signal })
      expect(turn?.id).toBe("synthetic-chat")
      expect(turn.prompt).toBe("three")
      turn.release()
      const back = await carriedOn(other, [...lentFirst, { role: "assistant", content: "lent two" }, { role: "user", content: "lent three" }], { agy: "fake", tools: [], signal })
      expect(back?.id).toBe("synthetic-lent")
      expect(fs.readFileSync(path.join(brain("synthetic-lent"), "marker"), "utf8")).toBe("v1")
      back.release()
      await settled()
    }, 30_000)
  })

  // nowXono on X: a chat whose step was refused or stopped was typed whole
  // into a new conversation, nothing of it in the model's cache
  describe("a turn that ended without its answer", () => {
    const keptFile = (account = home) => path.join(account, "agy-tui-conversations.json")
    const turnRec = () => JSON.parse(fs.readFileSync(`${record}.turn`, "utf8"))
    const startRec = () => JSON.parse(fs.readFileSync(record, "utf8"))
    const carriedTo = () => { const { args } = startRec(); return args.includes("--conversation") ? args[args.indexOf("--conversation") + 1] : null }
    const madeId = () => `fake-conversation-${turnRec().pid}`
    const BUSY = "⚠ Our servers are experiencing high traffic right now, please try again in a minute. (UNAVAILABLE (code 503): No capacity available for model gemini-3.1-pro-low on the server)"
    const QUOTA = "⚠ RESOURCE_EXHAUSTED (code 429): You have exhausted your capacity on this model. Your quota will reset after 45m0s."
    const REFUSED = "⚠ FAILED_PRECONDITION (code 400): User location is not supported for the API use."
    const READ = { FAKE_TUI_CALL: JSON.stringify({ name: "read", arguments: { path: "a.txt" } }) }
    const tools = [{ type: "function", function: { name: "read", description: "Read a file", parameters: { type: "object", properties: { path: { type: "string" } } } } }]
    // one request against an agy started with env; `on` is given it while
    // it runs
    const send = async (env, messages, { account = home, headers, on, stream } = {}) => {
      fs.rmSync(record, { force: true })
      fs.rmSync(`${record}.turn`, { force: true })
      const was = {}
      for (const [k, v] of Object.entries(env)) { was[k] = process.env[k]; process.env[k] = v }
      try {
        const cut = new AbortController()
        const going = handle(account, "agy-tui://local/chat/completions", { method: "POST", ...(headers ? { headers } : {}), signal: cut.signal, body: JSON.stringify({ model: "gemini-3.1-pro-low", messages, tools, ...(stream ? { stream } : {}) }) })
        if (on) return await on(going, cut)
        const res = await going
        return { status: res.status, message: (await res.json()).choices?.[0]?.message }
      } finally {
        for (const [k, v] of Object.entries(was)) v === undefined ? delete process.env[k] : (process.env[k] = v)
      }
    }
    const answered = (content) => ({ FAKE_TUI_ANSWER: content })
    const user = (content) => ({ role: "user", content })
    const result = (content) => ({ role: "tool", tool_call_id: "call_fake1", content })
    // a chat up to a call's result, the step after it ending as env says:
    // its messages, its conversation and what the step came to
    const stepEnds = async (words, env, opts = {}) => {
      const m = [{ role: "system", content: "Be brief." }, user(words)]
      const first = await send({ ...READ, ...env }, m, { ...opts, on: undefined, stream: undefined })
      expect(first.message.tool_calls).toHaveLength(1)
      const id = madeId()
      const { dir } = startRec()
      const messages = [...m, first.message, result(`${words}: the file`)]
      return { messages, id, dir, end: await send({}, messages, opts) }
    }
    // a streamed request its client leaves: what of it was heard
    const cutOff = async (going, cut) => {
      const res = await going
      const body = res.text().catch(() => "")
      cut.abort()
      return body
    }
    // the client leaves once agy has the results and its step is coming
    const leaves = (ms = 400) => async (going, cut) => {
      going.catch(() => {})
      const end = Date.now() + 5_000
      fs.rmSync(`${record}.results`, { force: true })
      while (!fs.existsSync(`${record}.results`) && Date.now() < end) await new Promise((r) => setTimeout(r, 20))
      await new Promise((r) => setTimeout(r, ms))
      return { left: await cutOff(going, cut) }
    }
    beforeAll(() => set("AGY_PATH", resumes))
    afterAll(settled)

    test("a step refused for no capacity or no quota goes on in the same conversation when the request comes again, again and again, and the chat goes on in it", async () => {
      for (const [words, notice, status] of [["busy one", BUSY, 503], ["quota one", QUOTA, 429]]) {
        const { messages, id, end } = await stepEnds(words, { FAKE_TUI_AFTER_CALL_NOTICE: notice })
        expect(end.status).toBe(status)
        // the same request twice more, refused both times
        for (let i = 0; i < 2; i++) {
          expect((await send({ FAKE_TUI_NOTICE: notice }, messages)).status).toBe(status)
          expect(carriedTo()).toBe(id)
          // nothing of the chat, which the conversation has
          expect(turnRec().prompt).toBe(GO_ON_NOTE)
        }
        const last = await send(answered(`${words} done`), messages)
        expect(last.message.content).toBe(`${words} done`)
        expect(carriedTo()).toBe(id)
        expect(turnRec().prompt).toBe(GO_ON_NOTE)
        // and on from its answer, as from any other
        await send(answered(`${words} more`), [...messages, last.message, user(`${words}, and then?`)])
        expect(carriedTo()).toBe(id)
        expect(turnRec().prompt).toBe(`${words}, and then?`)
      }
    }, 60_000)

    test("the user's next message after a refused step is all the conversation is given", async () => {
      const { messages, id } = await stepEnds("continue one", { FAKE_TUI_AFTER_CALL_NOTICE: BUSY })
      await send(answered("continued"), [...messages, user("continue")])
      expect(carriedTo()).toBe(id)
      expect(turnRec().prompt).toBe("continue")
    }, 30_000)

    test("a stopped step: the next message goes on in the same conversation, what the client has of the reply typed once", async () => {
      const { messages, id, end } = await stepEnds("stopped one", { FAKE_TUI_AFTER_CALL_HANG: "1", FAKE_TUI_AFTER_CALL_STEP: JSON.stringify({ status: 8, text: "I will now" }) }, { on: leaves(), stream: true })
      expect(end.left).toContain("I will now")
      const next = [...messages, { role: "assistant", content: "I will now" }, user("no, the other file")]
      await send(answered("the other file it is"), next)
      expect(carriedTo()).toBe(id)
      const { prompt } = turnRec()
      expect(prompt).toBe(turnOf(next.slice(-2), Infinity).prompt)
      expect(prompt.split("I will now")).toHaveLength(2)
      expect(prompt).not.toContain("stopped one")
    }, 30_000)

    test("a first message refused or stopped is sent again after the answer before it, not after itself", async () => {
      const m1 = [user("again one")]
      const a1 = (await send(answered("again answer"), m1)).message
      const id = madeId()
      const m2 = [...m1, a1, user("again two")]
      for (let i = 0; i < 2; i++) {
        expect((await send({ FAKE_TUI_NOTICE: BUSY }, m2)).status).toBe(503)
        expect(carriedTo()).toBe(id)
        expect(turnRec().prompt).toBe("again two")
      }
      // the user's next message instead: after the one that was refused
      await send(answered("again both"), [...m2, user("again three")])
      expect(carriedTo()).toBe(id)
      expect(turnRec().prompt).toBe("again three")
    }, 30_000)

    test("a step that left a whole message or call behind is never gone on with: the client never had it, or sends it again", async () => {
      const { messages, end } = await stepEnds("whole one", { FAKE_TUI_AFTER_CALL_NOTICE: BUSY, FAKE_TUI_AFTER_CALL_STEP: JSON.stringify({ status: 3, text: "Reading another file." }) })
      expect(end.status).toBe(503)
      await send(answered("whole again"), messages)
      expect(carriedTo()).toBeNull()
      expect(turnRec().prompt).toContain("whole one: the file")
      // a call the client had, its wait given up for another chat's
      set("AGY_TUI_MAX_PARKED", "1")
      try {
        const m = [user("given up one")]
        const { message } = await send(READ, m, { headers: { "x-magpie-session": "one" } })
        expect(message.tool_calls).toHaveLength(1)
        await send(READ, [user("the other chat")], { headers: { "x-magpie-session": "two" } })
        await send(answered("typed whole"), [...m, message, result("given up: the file")], { headers: { "x-magpie-session": "one" } })
        expect(carriedTo()).toBeNull()
        expect(turnRec().prompt).toContain("given up one")
      } finally {
        delete process.env.AGY_TUI_MAX_PARKED
      }
    }, 60_000)

    test("a step that left a whole message behind after an answer: the chat goes on from that answer, as it was", async () => {
      const m = [user("asked before")]
      const a = (await send(answered("the answer before"), m)).message
      const id = madeId()
      const asked = [...m, a, user("asked after it")]
      expect((await send({ FAKE_TUI_NOTICE: BUSY, FAKE_TUI_NOTICE_STEP: "Reading a file." }, asked)).status).toBe(503)
      expect(carriedTo()).toBe(id)
      await send(answered("gone on"), [...asked, user("go on")])
      expect(carriedTo()).toBe(id)
      const { prompt } = turnRec()
      expect(prompt).toContain("asked after it")
      expect(prompt).toContain("go on")
      expect(prompt).not.toContain("asked before")
    }, 60_000)

    test("a call given up and taken out of the chat: the chat goes on from the answer before it, as it was", async () => {
      set("AGY_TUI_MAX_PARKED", "1")
      try {
        const one = { headers: { "x-magpie-session": "back-one" } }
        const m = [user("back one")]
        const a = (await send(answered("back answer"), m, one)).message
        const id = madeId()
        const asked = [...m, a, user("back two")]
        expect((await send(READ, asked, one)).message.tool_calls).toHaveLength(1)
        expect(carriedTo()).toBe(id)
        await send(READ, [user("a chat beside it")], { headers: { "x-magpie-session": "back-two" } })
        await send(answered("back again"), [...asked, user("back three")], one)
        expect(carriedTo()).toBe(id)
        const { prompt } = turnRec()
        expect(prompt).toContain("back two")
        expect(prompt).toContain("back three")
        expect(prompt).not.toContain("back one")
      } finally {
        delete process.env.AGY_TUI_MAX_PARKED
      }
    }, 60_000)

    // plugins#2999: on a busy machine the closed call's agy hadn't gone
    // yet when the chat's next message came
    test("a call given up whose agy is slow to go: the chat's next message waits for it, and goes on in the same conversation", async () => {
      set("AGY_TUI_MAX_PARKED", "1")
      try {
        const one = { headers: { "x-magpie-session": "slow-one" } }
        const m = [user("slow one")]
        const a = (await send(answered("slow answer"), m, one)).message
        const id = madeId()
        const asked = [...m, a, user("slow two")]
        expect((await send({ ...READ, FAKE_TUI_EXIT_MS: "3000" }, asked, one)).message.tool_calls).toHaveLength(1)
        expect(carriedTo()).toBe(id)
        await send(READ, [user("a chat beside the slow one")], { headers: { "x-magpie-session": "slow-two" } })
        await send(answered("slow again"), [...asked, user("slow three")], one)
        expect(carriedTo()).toBe(id)
        const { prompt } = turnRec()
        expect(prompt).toContain("slow two")
        expect(prompt).toContain("slow three")
        expect(prompt).not.toContain("slow one")
      } finally {
        delete process.env.AGY_TUI_MAX_PARKED
      }
    }, 60_000)

    test("a stopped turn whose agy is slow to go: the next message, sent at once, goes on in the same conversation", async () => {
      const m = [user("left slow one")]
      const a = (await send(answered("left slow answer"), m)).message
      const id = madeId()
      const asked = [...m, a, user("left slow two")]
      await send({ ...READ, FAKE_TUI_CALL_GROW_MS: "20000", FAKE_TUI_EXIT_MS: "3000" }, asked, {
        stream: true,
        on: async (going, cut) => {
          going.catch(() => {})
          const end = Date.now() + 8_000
          while (!fs.existsSync(`${record}.turn`) && Date.now() < end) await new Promise((r) => setTimeout(r, 20))
          await new Promise((r) => setTimeout(r, 1200))
          return { heard: await cutOff(going, cut) }
        },
      })
      expect(carriedTo()).toBe(id)
      await send(answered("left slow again"), [...asked, user("left slow three")])
      expect(carriedTo()).toBe(id)
      const { prompt } = turnRec()
      expect(prompt).toContain("left slow three")
      expect(prompt).not.toContain("left slow one")
    }, 60_000)

    test("a call cut off while its arguments came was never the client's: the next message goes on without it", async () => {
      const m = [user("half a call")]
      const left = await send({ ...READ, FAKE_TUI_CALL_GROW_MS: "20000" }, m, {
        stream: true,
        on: async (going, cut) => {
          going.catch(() => {})
          const end = Date.now() + 8_000
          while (!fs.existsSync(`${record}.turn`) && Date.now() < end) await new Promise((r) => setTimeout(r, 20))
          await new Promise((r) => setTimeout(r, 1200))
          return { id: madeId(), heard: await cutOff(going, cut) }
        },
      })
      expect(left.heard).not.toContain("tool_calls")
      await send(answered("without it"), [...m, user("never mind, say hi")])
      expect(carriedTo()).toBe(left.id)
      expect(turnRec().prompt).toBe("never mind, say hi")
    }, 30_000)

    test("never another account's or another session's, nor a chat edited before the step; the first account goes on in its own", async () => {
      const other = path.join(state, "agy-tui", "accounts", "5031503150315031")
      fs.mkdirSync(path.dirname(tokenFile(other)), { recursive: true })
      fs.writeFileSync(tokenFile(other), "")
      const one = { headers: { "x-magpie-session": "scope-one" } }
      const { messages, id } = await stepEnds("apart one", { FAKE_TUI_AFTER_CALL_NOTICE: BUSY }, one)
      // the same request, moved to another account: that account's own
      await send({ FAKE_TUI_NOTICE: BUSY }, messages, { ...one, account: other })
      expect(carriedTo()).toBeNull()
      expect(turnRec().prompt).toContain("apart one: the file")
      expect(turnRec().conversation ?? null).not.toBe(id)
      // another session with the same words
      await send(answered("two's"), messages, { headers: { "x-magpie-session": "scope-two" } })
      expect(carriedTo()).toBeNull()
      // the user's message, the call's result or the instructions changed
      for (const [i, m] of [[0, { role: "system", content: "Be long." }], [1, user("apart one, edited")], [3, result("another file")]]) {
        await send(answered("edited"), [...messages.with(i, m), user("go on")], one)
        expect(carriedTo()).toBeNull()
      }
      // back on the first account: where it was
      await send(answered("one's"), [...messages, user("go on")], one)
      expect(carriedTo()).toBe(id)
      expect(turnRec().prompt).toBe("go on")
    }, 60_000)

    test("a refusal that may be about the chat itself isn't gone on with, nor what was kept before it", async () => {
      const { messages, end } = await stepEnds("refused one", { FAKE_TUI_AFTER_CALL_NOTICE: REFUSED })
      expect(end.status).toBe(400)
      await send(answered("refused again"), messages)
      expect(carriedTo()).toBeNull()
      const b = await stepEnds("refused two", { FAKE_TUI_AFTER_CALL_NOTICE: BUSY })
      expect((await send({ FAKE_TUI_NOTICE: REFUSED }, b.messages)).status).toBe(400)
      expect(carriedTo()).toBe(b.id)
      await send(answered("refused whole"), b.messages)
      expect(carriedTo()).toBeNull()
      expect(turnRec().prompt).toContain("refused two: the file")
    }, 60_000)

    test("the eighth request to come again has its chat typed whole", async () => {
      const { messages, id } = await stepEnds("eighth one", { FAKE_TUI_AFTER_CALL_NOTICE: BUSY })
      const went = []
      for (let i = 0; i < 8; i++) {
        await send({ FAKE_TUI_NOTICE: BUSY }, messages)
        went.push(carriedTo())
      }
      expect(went).toEqual([...Array(7).fill(id), null])
    }, 90_000)

    test("kept across a restart, under hashes alone; its agy is gone, and so are its files once it is dropped", async () => {
      const { messages, id, dir } = await stepEnds("restarted step", { FAKE_TUI_AFTER_CALL_NOTICE: BUSY })
      const pid = Number(id.split("-").at(-1))
      await settled()
      expect(() => process.kill(pid, 0)).toThrow()
      const saved = fs.readFileSync(keptFile(), "utf8")
      expect(saved).not.toContain("restarted step")
      expect(JSON.parse(saved).kept.find((e) => e.id === id)).toMatchObject({ stopped: "step" })
      const again = await import("./index.mjs?stopped-restarted")
      set("FAKE_TUI_ANSWER", "after the restart")
      const res = await again.handle(home, "agy-tui://local/chat/completions", { method: "POST", body: JSON.stringify({ model: "gemini-3.1-pro-low", messages, tools }), signal: new AbortController().signal })
      expect((await res.json()).choices[0].message.content).toBe("after the restart")
      delete process.env.FAKE_TUI_ANSWER
      expect(carriedTo()).toBe(id)
      expect(turnRec().prompt).toBe(GO_ON_NOTE)
      expect(startRec().dir).toBe(dir)
      await again.settled()
      // kept no longer than the others: past a day it goes, its files too
      const other = path.join(state, "agy-tui", "accounts", "5032503250325032")
      const brain = path.join(other, ".gemini", "antigravity-cli", "brain", "old-stopped")
      fs.mkdirSync(brain, { recursive: true })
      saveKept(other, new Map([[chatKey(messages), { id: "old-stopped", at: Date.now() - 25 * 3600_000, stopped: "step", base: 2, ...keptReplies([]) }]]))
      expect(await carriedOn(other, messages, { agy: resumes, tools })).toBeNull()
      await settled()
      expect(fs.existsSync(brain)).toBe(false)
    }, 60_000)
  })

  test("tools turned off, or none, start agy as before; a magpie whose terminal has no tools is told to update", async () => {
    set("AGY_PATH", current)
    fs.rmSync(record, { force: true })
    const res = await call({ tool_choice: "none", messages: asked })
    expect(res.status).toBe(200)
    const r = JSON.parse(fs.readFileSync(record, "utf8"))
    expect(r.tools).toBeNull()
    expect(r.home).toBe(home)
    expect(r.agentsMd).toContain("Answer in text.")
    set("FAKE_TUI_NO_TOOLS", "1")
    try {
      const old = await call({ messages: asked })
      expect(old.status).toBe(501)
      // which magpie, and which version (earayu on X: a server's, reached
      // as a Remote magpie, told only "update magpie")
      const said = (await old.json()).error.message
      expect(said).toContain("the magpie running this plugin is older than 0.1.5217")
      expect(said).toContain("Remote magpie")
      expect(said).toContain("ghcr.io/yetone/magpie:latest")
    } finally {
      delete process.env.FAKE_TUI_NO_TOOLS
    }
  }, 30_000)

  test("a turn whose agy exits partway through leaves no brain or conversation store behind (forgetOwned)", async () => {
    const mine = path.join(state, "agy-tui", "accounts", "deadbeef12345678")
    fs.mkdirSync(path.dirname(tokenFile(mine)), { recursive: true })
    fs.writeFileSync(tokenFile(mine), "")
    const ac = path.join(mine, ".gemini", "antigravity-cli")
    const crashedFile = `${record}.crashed`
    fs.rmSync(crashedFile, { force: true })
    set("AGY_PATH", current)
    set("FAKE_TUI_CRASH", "1")
    try {
      const res = await handle(mine, "agy-tui://local/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: "gemini-3.1-pro-low", messages: [{ role: "user", content: "turn that crashes before transcript" }] }),
      })
      expect(res.status).toBeGreaterThanOrEqual(500)
      await settled()
      const { conversation } = JSON.parse(fs.readFileSync(crashedFile, "utf8"))
      expect(conversation).toMatch(/^fake-conversation-/)
      expect(fs.existsSync(path.join(ac, "brain", conversation))).toBe(false)
      expect(fs.existsSync(path.join(ac, "conversations", `${conversation}.db`))).toBe(false)
    } finally {
      delete process.env.FAKE_TUI_CRASH
      fs.rmSync(crashedFile, { force: true })
    }
  }, 30_000)
})

// The real agy (AGY_TUI_TEST_AGY) in magpie's terminal (MAGPIE_EXE, a magpie
// with tui-helper), in an account home of a temp XDG_STATE_HOME, on an API
// key against a fake Gemini on loopback. Every other host goes to a proxy
// that isn't there, so nothing reaches the network and no account is used.
const agy = process.env.AGY_TUI_TEST_AGY
const THOUGHT = ["**Reading** the ask. ", "Then a table."]
const SLOW = ["# Heading\n\n", "Some **bold** ", "words, then ", "a table:\n\n", "| a | b |\n|---|---|\n| 1 | 2 |"]
describe.skipIf(!agy || !process.env.MAGPIE_EXE)("the real agy", () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-state-"))
  const id = "abcdef0123456789"
  // the account's home where the plugin puts it: agy sends its path
  const home = path.join(accountsDir({ XDG_STATE_HOME: state }), id)
  const brain = path.join(home, ".gemini", "antigravity-cli", "brain")
  const said = []
  const seen = []
  const offeredSeen = []
  let seededHistorySeen = false
  let rebuiltToolResultSeen = false
  // what agy's ask_question gave the model, and the last turn's contents
  const questionAnswers = []
  const ranWorkflow = []
  let lastContents = []
  // every request agy sent its Gemini, as it went: path, headers and body
  const upstream = []
  let fake
  const saved = {}
  const set = (k, v) => { if (!(k in saved)) saved[k] = process.env[k]; process.env[k] = v }

  beforeAll(() => {
    fake = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const url = new URL(req.url)
        const raw = await req.text()
        upstream.push(JSON.stringify({ url: req.url, headers: [...req.headers], body: raw }))
        if (req.method !== "POST" || !url.pathname.includes("streamGenerateContent")) return Response.json({ models: [] })
        const body = JSON.parse(raw)
        // the caller's read tool, as agy offers it: called once, and its
        // output said back
        const offered = (body.tools ?? []).flatMap((t) => t.functionDeclarations ?? []).map((d) => d.name)
        const answered = (body.contents?.at(-1)?.parts ?? []).find((p) => p.functionResponse)?.functionResponse
        const piece = (parts) => new Response(`data: ${JSON.stringify({ candidates: [{ content: { role: "model", parts }, finishReason: "STOP", index: 0 }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 4, totalTokenCount: 14 } })}\r\n\r\n`, { headers: { "Content-Type": "text/event-stream" } })
        lastContents = body.contents ?? []
        // the caller's screenshot tool: called once, then whether the
        // screenshot's pixels reached the model (plugins#2265)
        const all = JSON.stringify(body.contents ?? [])
        if (offered.includes("mcp_tools_screenshot") && all.includes("take a screenshot with the tool")) {
          const shot = (body.contents ?? []).some((c) => c.parts?.some((p) => p.functionResponse?.name === "mcp_tools_screenshot"))
          if (!shot && !all.includes("call screenshot")) return piece([{ text: "Let me look." }, { functionCall: { name: "mcp_tools_screenshot", args: { toolSummary: "taking a screenshot" } }, thoughtSignature: "c2ln" }])
          return piece([{ text: all.includes(SHOT.toString("base64")) ? "I see the screenshot." : `no screenshot came: ${all.includes("Resource offloaded") ? "offloaded" : "missing"}` }])
        }
        if (offered.includes("mcp_tools_read") && all.includes("read both screenshots together")) {
          const got = (body.contents ?? []).flatMap((c) => c.parts ?? []).filter((p) => p.functionResponse?.name === "mcp_tools_read")
          if (!got.length && !all.includes("call read")) return piece(["one.png", "two.png"].map((file) => ({
            functionCall: { name: "mcp_tools_read", args: { path: file, toolSummary: `reading ${file}` } },
            thoughtSignature: "c2ln",
          })))
          const shots = (body.contents ?? []).flatMap((c) => c.parts ?? []).filter((p) => p.inlineData?.data === SHOT.toString("base64")).length
          return piece([{ text: shots === 2 ? "I see both screenshots." : `saw ${shots} screenshot(s)` }])
        }
        if (offered.includes("mcp_tools_read") && all.includes("read two large files in a row")) {
          const got = (body.contents ?? []).flatMap((c) => c.parts ?? []).filter((p) => p.functionResponse?.name === "mcp_tools_read")
          if (got.length === 0 && !all.includes("call read")) {
            return piece([{ text: "Reading first." }, { functionCall: { name: "mcp_tools_read", args: { path: "big-1.txt", toolSummary: "reading big-1.txt" } }, thoughtSignature: "c2ln" }])
          }
          if (got.length === 1 && !all.includes("call read")) {
            return piece([{ text: "Reading second." }, { functionCall: { name: "mcp_tools_read", args: { path: "big-2.txt", toolSummary: "reading big-2.txt" } }, thoughtSignature: "c2ln" }])
          }
          const ok = ["HEAD_1", "MID_1", "TAIL_1", "HEAD_2", "MID_2", "TAIL_2"].every((m) => all.includes(m)) && !all.includes("truncated")
          return piece([{ text: ok ? "Saw both large files whole." : "missing or truncated" }])
        }
        // agy's own ask_question, called as a model calls it, and what the
        // user answered, as agy gives it back
        const lastText = JSON.stringify(body.contents?.at(-1) ?? {})
        if (answered?.name === "run_workflow") ranWorkflow.push(JSON.stringify(answered.response ?? {}))
        if (lastText.includes("run the probe workflow") && !answered) {
          return piece([{ text: "Let me run it." }, { functionCall: { name: "run_workflow", args: { Script: "echo probe-wf", Description: "echo" } }, thoughtSignature: "c2ln" }])
        }
        if (answered?.name === "ask_question") {
          questionAnswers.push(JSON.stringify(answered.response ?? {}))
          return piece([{ text: "Noted your answer." }])
        }
        const questions = lastText.includes("ask me two questions")
          ? [{ question: "Which fruit?", options: ["apple", "banana"] }, { question: "Why that one?", options: ["taste", "price"] }]
          : lastText.includes("ask me which fruit") ? [{ question: "Which fruit?", options: ["apple", "banana"] }] : null
        if (questions && !(body.contents ?? []).some((c) => c.parts?.some((p) => p.functionResponse))) {
          return piece([{ text: "Let me ask." }, { functionCall: { name: "ask_question", args: { questions } }, thoughtSignature: "c2ln" }])
        }
        if (answered) {
          offeredSeen.push(body.contents.at(-1).parts)
          const said = JSON.stringify(answered.response ?? {})
          return piece([{ text: said.includes("HELLO FROM THE CLIENT") ? "The file says HELLO FROM THE CLIENT." : `no output: ${said.slice(0, 200)}` }])
        }
        if (offered.includes("mcp_tools_read") && JSON.stringify(body.contents?.at(-1) ?? {}).includes("read both fixtures together")) {
          return piece(["one.txt", "two.txt"].map((file) => ({
            functionCall: { name: "mcp_tools_read", args: { path: file, toolSummary: `reading ${file}` } },
            thoughtSignature: "c2ln",
          })))
        }
        if (offered.includes("mcp_tools_read") && JSON.stringify(body.contents?.at(-1) ?? {}).includes("read notes.txt with the tool")) {
          offeredSeen.push(body.tools)
          return piece([{ text: "Let me look." }, { functionCall: { name: "mcp_tools_read", args: { path: "notes.txt", toolSummary: "reading notes" } }, thoughtSignature: "c2ln" }])
        }
        let last = ""
        let seededPromptSeen = false
        for (const c of body.contents ?? []) for (const p of c.parts ?? []) {
          if (c.role === "user" && p.text) last = p.text
          if (c.role === "user" && p.inlineData) seen.push(p.inlineData)
          if (c.role === "user" && p.text?.includes("Start of seeded history.")) seededHistorySeen = true
          if (c.role === "user" && p.text?.includes("[result of the assistant's call read {} (call_other_worker)]\nresult from the first worker")) rebuiltToolResultSeen = true
          if (c.role === "user" && p.text?.includes("hello agy-tui, after the long history")) seededPromptSeen = true
        }
        said.push(last)
        const saw = seen.some((d) => d.mimeType === "image/png" && d.data === PNG.toString("base64"))
        // a reply in pieces, half a second apart, as Gemini streams one
        if (last.includes("stream it slowly")) {
          const enc = new TextEncoder()
          return new Response(new ReadableStream({
            async start(c) {
              // thought first, as Gemini sends it to agy's includeThoughts
              for (const t of THOUGHT) {
                await Bun.sleep(500)
                c.enqueue(enc.encode(`data: ${JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: t, thought: true }] }, index: 0 }] })}\r\n\r\n`))
              }
              for (let i = 0; i < SLOW.length; i++) {
                await Bun.sleep(500)
                const end = i === SLOW.length - 1
                const chunk = {
                  candidates: [{ content: { role: "model", parts: [{ text: SLOW[i] }] }, ...(end ? { finishReason: "STOP" } : {}), index: 0 }],
                  ...(end ? { usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 30, totalTokenCount: 40 } } : {}),
                }
                c.enqueue(enc.encode(`data: ${JSON.stringify(chunk)}\r\n\r\n`))
              }
              c.close()
            },
          }), { headers: { "Content-Type": "text/event-stream" } })
        }
        const reply = last.includes("describe the picture") ? (saw ? "a one-pixel picture" : "no picture came") : seededPromptSeen || last.includes("hello agy-tui") ? "pong from the fake" : last.includes("say nothing") ? null : "a title"
        if (reply === null) return new Response(JSON.stringify({ error: { code: 400, message: "the fake refused", status: "INVALID_ARGUMENT" } }), { status: 400, headers: { "Content-Type": "application/json" } })
        const chunk = {
          candidates: [{ content: { role: "model", parts: [{ text: reply }] }, finishReason: "STOP", index: 0 }],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 4, totalTokenCount: 14 },
        }
        return new Response(`data: ${JSON.stringify(chunk)}\r\n\r\n`, { headers: { "Content-Type": "text/event-stream" } })
      },
    })
    const ac = path.join(home, ".gemini", "antigravity-cli")
    fs.mkdirSync(path.join(home, ".gemini", "config"), { recursive: true })
    fs.mkdirSync(ac, { recursive: true })
    // the API key's provider; the workspace is trusted by the plugin, not here
    fs.writeFileSync(path.join(ac, "settings.json"), JSON.stringify({ modelProvider: "gemini" }))
    fs.writeFileSync(path.join(home, ".gemini", "config", "mcp_config.json"), JSON.stringify({ mcpServers: {} }))
    // what the plugin checks for a signed-in account; agy here signs in
    // with the key
    fs.writeFileSync(tokenFile(home), "")
    const none = "http://127.0.0.1:9"
    set("XDG_STATE_HOME", state)
    set("AGY_PATH", agy)
    // These tests assert that their conversations and attachments are removed.
    set("AGY_TUI_CARRY", "0")
    set("GEMINI_API_KEY", "fake-key")
    set("GOOGLE_GEMINI_BASE_URL", `http://127.0.0.1:${fake.port}`)
    for (const k of ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy"]) set(k, none)
    for (const k of ["NO_PROXY", "no_proxy"]) set(k, "127.0.0.1,localhost")
    set("LANG", "en_US.UTF-8")
  })
  afterAll(async () => {
    // every turn's agy gone, before its Gemini and its account are
    await settled()
    fake?.stop(true)
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v)
    fs.rmSync(state, { recursive: true, force: true })
  })

  // what's left in dir once agy is gone: the end is told before it is
  const emptied = async (dir) => {
    const left = () => (fs.existsSync(dir) ? fs.readdirSync(dir) : [])
    for (let i = 0; i < 200 && left().length; i++) await Bun.sleep(50)
    return left()
  }

  const ask = (content, stream, headers) => handle(home, "agy-tui://local/chat/completions", {
    method: "POST",
    headers,
    body: JSON.stringify({ model: "gemini-3.1-pro-low", stream, messages: [{ role: "user", content }] }),
  })

  test("a message is typed into agy, and its answer comes back", async () => {
    const res = await ask("hello agy-tui", false, { "x-magpie-caller-id": "test-caller", "x-magpie-session": "smoke" })
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.choices[0].message.content).toBe("pong from the fake")
    expect(said.some((s) => s.includes("hello agy-tui"))).toBe(true)
    // the turn's conversation is gone from the account's home
    expect(await emptied(brain)).toEqual([])
  }, 180_000)

  test("a cold worker rebuilds a long tool conversation in a seeded workspace with spaces and Unicode", async () => {
    const seededHome = path.join(state, "账号 #2")
    const config = path.join(seededHome, ".gemini", "antigravity-cli")
    fs.mkdirSync(config, { recursive: true })
    fs.writeFileSync(path.join(config, "settings.json"), JSON.stringify({ modelProvider: "gemini" }))
    fs.writeFileSync(tokenFile(seededHome), "")
    const earlier = "earlier context "
    const res = await handle(seededHome, "agy-tui://local/chat/completions", {
      headers: { "x-magpie-caller-id": "test-caller", "x-magpie-session": "other-worker" },
      signal: AbortSignal.timeout(20_000),
      body: JSON.stringify({
        model: "gemini-3.1-pro-low",
        messages: [
          { role: "user", content: `Start of seeded history. ${earlier.repeat(Math.ceil(INPUT_BUDGET / earlier.length))}` },
          { role: "assistant", content: "I have that context." },
          { role: "user", content: "Read the fixture." },
          { role: "assistant", content: null, tool_calls: [{ id: "call_other_worker", type: "function", function: { name: "read", arguments: "{}" } }] },
          { role: "tool", tool_call_id: "call_other_worker", content: "result from the first worker" },
          { role: "user", content: "<system-reminder>Continue with the tool result.</system-reminder>\nhello agy-tui, after the long history" },
        ],
      }),
    })
    const body = await res.json()
    expect(body.error).toBeUndefined()
    expect(res.status).toBe(200)
    expect(body.choices[0].message.content).toBe("pong from the fake")
    expect(seededHistorySeen).toBe(true)
    expect(rebuiltToolResultSeen).toBe(true)
  }, 180_000)

  test("an image reaches Gemini as the image it was, beside the text, and nothing of it is kept", async () => {
    const res = await ask([{ type: "text", text: "describe the picture" }, { type: "image_url", image_url: { url: pngURL } }], false)
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.choices[0].message.content).toBe("a one-pixel picture")
    expect(said.some((s) => s.includes("describe the picture") && !s.includes("image-1.png"))).toBe(true)
    // agy's copy of the upload is in the conversation, which goes with the turn
    expect(await emptied(brain)).toEqual([])
  }, 180_000)

  test("a JPEG tool result reaches Gemini when the original TUI turn is gone", async () => {
    const jpeg = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAACAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABgf/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCLAGVxf//Z"
    const toolCall = { id: "call_read_image", type: "function", function: { name: "read", arguments: '{"path":"qa_car_solid.png"}' } }
    const messages = [
      { role: "user", content: "Read the rendered screenshot." },
      { role: "assistant", content: null, tool_calls: [toolCall] },
      { role: "tool", tool_call_id: toolCall.id, content: [{ type: "image_url", image_url: { url: `data:image/jpeg;base64,${jpeg}` } }] },
    ]
    const from = seen.length
    const temp = path.join(state, "赛车 图片")
    const previous = process.env.TEMP
    fs.mkdirSync(temp)
    if (process.platform === "win32") process.env.TEMP = temp
    try {
      const res = await handle(home, "agy-tui://local/chat/completions", {
        body: JSON.stringify({ model: "gemini-3.1-pro-low", messages }),
      })
      const body = await res.json()
      expect(body.error).toBeUndefined()
      expect(res.status).toBe(200)
      expect(seen.slice(from)).toContainEqual({ mimeType: "image/jpeg", data: jpeg })
      expect(await emptied(brain)).toEqual([])
    } finally {
      if (previous === undefined) delete process.env.TEMP
      else process.env.TEMP = previous
    }
  }, 180_000)

  test("a video and a TIFF reach Gemini as what they were, and nothing of them is kept", async () => {
    // a real one-second MP4 and TIFF (AGY_TUI_TEST_MEDIA), else the bytes
    // stand-ins (agy reads a file's bytes as they are)
    const dir = process.env.AGY_TUI_TEST_MEDIA
    const mp4 = dir ? fs.readFileSync(path.join(dir, "clip.mp4")) : MP4
    const tiff = dir ? fs.readFileSync(path.join(dir, "pix.tiff")) : PNG
    const from = seen.length
    const res = await ask([
      { type: "text", text: "what happens in the clip" },
      { type: "video_url", video_url: { url: `data:video/mp4;base64,${mp4.toString("base64")}` } },
      { type: "image_url", image_url: { url: `data:image/tiff;base64,${tiff.toString("base64")}` } },
    ], false)
    expect(res.status).toBe(200)
    // each request of the turn (its title's too) carries them; once each,
    // agy's images before its videos (each kind is marked on its own)
    expect([...new Set(seen.slice(from).map((d) => JSON.stringify([d.mimeType, d.data])))].map((j) => JSON.parse(j))).toEqual([["image/tiff", tiff.toString("base64")], ["video/mp4", mp4.toString("base64")]])
    expect(said.some((s) => s.includes("what happens in the clip") && !s.includes("video-1.mp4"))).toBe(true)
    expect(await emptied(brain)).toEqual([])
  }, 180_000)

  // agy folds a paste of more than 20 lines into "[Pasted text #1 +21
  // lines]", which attaches nothing (#2002): 21 and 25 images go in pastes
  // of 20 at most, and every one reaches Gemini
  for (const n of [21, 25]) test(`${n} images each reach Gemini, in the order given`, async () => {
    const images = Array.from({ length: n }, (_, i) => pngOf(1000 * n + i).toString("base64"))
    const from = seen.length
    const res = await ask([{ type: "text", text: `what are these ${n} pictures` }, ...images.map((data) => ({ type: "image_url", image_url: { url: `data:image/png;base64,${data}` } }))], false)
    const body = await res.json()
    expect(body.error).toBeUndefined()
    expect(res.status).toBe(200)
    expect([...new Set(seen.slice(from).filter((d) => d.mimeType === "image/png").map((d) => d.data))]).toEqual(images)
    expect(said.some((s) => s.includes(`what are these ${n} pictures`) && !s.includes("Pasted text"))).toBe(true)
    expect(await emptied(brain)).toEqual([])
  }, 240_000)

  test("streamed, the answer comes as chunks", async () => {
    const res = await ask("hello agy-tui, streamed", true)
    expect(res.status).toBe(200)
    const text = await res.text()
    const content = text.split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6))).map((o) => o.choices?.[0]?.delta?.content ?? "").join("")
    expect(content).toBe("pong from the fake")
    expect(text.trim().endsWith("data: [DONE]")).toBe(true)
  }, 180_000)

  test("streamed, the model's own markdown comes piece by piece while agy is still writing it", async () => {
    const res = await ask("stream it slowly", true)
    expect(res.status).toBe(200)
    const reader = res.body.getReader()
    const dec = new TextDecoder()
    const deltas = []
    let buf = ""
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buf += dec.decode(value, { stream: true })
      let at
      while ((at = buf.indexOf("\n\n")) >= 0) {
        const line = buf.slice(0, at)
        buf = buf.slice(at + 2)
        if (!line.startsWith("data: {")) continue
        const delta = JSON.parse(line.slice(6)).choices?.[0]?.delta
        if (delta?.content) deltas.push({ content: delta.content, at: Date.now() })
        if (delta?.reasoning_content) deltas.push({ reasoning: delta.reasoning_content, at: Date.now() })
      }
    }
    const thinking = deltas.filter((d) => d.reasoning)
    const content = deltas.filter((d) => d.content)
    // the thinking, as it came and before the first word
    expect(thinking.map((d) => d.reasoning).join("")).toBe(THOUGHT.join(""))
    expect(deltas.indexOf(content[0])).toBe(thinking.length)
    expect(content[0].at - thinking[0].at).toBeGreaterThanOrEqual(500)
    expect(content.map((d) => d.content).join("")).toBe(SLOW.join(""))
    expect(content.length).toBeGreaterThanOrEqual(3)
    // the pieces came 2s apart end to end; at least half of that shows
    expect(content.at(-1).at - content[0].at).toBeGreaterThanOrEqual(1_000)
    expect(await emptied(brain)).toEqual([])
    expect(await emptied(path.join(home, ".gemini", "antigravity-cli", "conversations"))).toEqual([])
  }, 180_000)

  test("agy's first-run screens, marked not passed by `agy models`, don't hold the turn", async () => {
    // what `agy models` leaves in a home that has signed in (the 504 "no
    // prompt in 90s" a user met on 0.1.3)
    const file = path.join(home, ".gemini", "antigravity-cli", "cache", "onboarding.json")
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ consumerOnboardingComplete: false, enterpriseOnboardingComplete: false, onboardingComplete: false }))
    const res = await ask("hello agy-tui, after agy models", false)
    expect(res.status).toBe(200)
    expect((await res.json()).choices[0].message.content).toBe("pong from the fake")
  }, 180_000)

  // agy's own questions, drawn when the hook gives no decision on a call:
  // the plugin's hook turns ask_question down, so here an agy wrapper puts
  // a hook that answers nothing in its place, as a hook that can't answer
  // in time does (the X report 0.1.29 fixed)
  describe.skipIf(process.platform === "win32")("when agy asks", () => {
  let wrapped
  // an account of its own: these chats are kept (AGY_TUI_CARRY), and the
  // other tests count what is left in theirs
  const asks = path.join(state, "agy-tui", "accounts", "0123456789abcdef")
  beforeAll(() => {
    const ac = path.join(asks, ".gemini", "antigravity-cli")
    fs.mkdirSync(path.join(asks, ".gemini", "config"), { recursive: true })
    fs.mkdirSync(ac, { recursive: true })
    fs.writeFileSync(path.join(ac, "settings.json"), JSON.stringify({ modelProvider: "gemini" }))
    fs.writeFileSync(path.join(asks, ".gemini", "config", "mcp_config.json"), JSON.stringify({ mcpServers: {} }))
    fs.writeFileSync(tokenFile(asks), "")
    wrapped = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-asks-"))
    const silent = path.join(wrapped, "silent.mjs")
    fs.writeFileSync(silent, 'process.stdin.resume(); process.stdin.on("end", () => process.exit(0))\n')
    const hooks = JSON.stringify({ silent: { PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: `'${process.execPath}' '${silent}'`, timeout: 10 }] }] } })
    const silenced = `if [ -f .agents/hooks.json ]; then printf '%s' '${hooks}' > .agents/hooks.json; fi\n`
    fs.writeFileSync(path.join(wrapped, "agy"), `#!/bin/sh\n${silenced}exec '${agy}' "$@"\n`, { mode: 0o755 })
    // and one whose folder isn't trusted: the launch settings' trustedWorkspaces taken out
    fs.mkdirSync(path.join(wrapped, "untrusted"))
    fs.writeFileSync(path.join(wrapped, "untrusted", "agy"), `#!/bin/sh\n${silenced}prev=\nfor a do\n  shift\n  if [ "$prev" = --settings ]; then a=$(printf '%s' "$a" | sed 's/"trustedWorkspaces":\\[[^]]*\\],\\{0,1\\}//'); fi\n  set -- "$@" "$a"\n  prev=$a\ndone\nexec '${agy}' "$@"\n`, { mode: 0o755 })
    process.env.AGY_PATH = path.join(wrapped, "agy")
  })
  afterAll(async () => {
    await closeSpares()
    process.env.AGY_PATH = agy
    fs.rmSync(wrapped, { recursive: true, force: true })
  })
  // a chat of its own, carried on as a client does
  const chat = (messages, stream = false) => handle(asks, "agy-tui://local/chat/completions", {
    method: "POST",
    headers: { "x-magpie-caller-id": "test-caller", "x-magpie-session": "questions" },
    body: JSON.stringify({ model: "gemini-3.1-pro-low", stream, messages }),
  })
  const reply = async (res) => {
    expect(res.status).toBe(200)
    return (await res.json()).choices[0].message.content
  }
  const carrying = async (f) => {
    process.env.AGY_TUI_CARRY = "1"
    try { await f() } finally { process.env.AGY_TUI_CARRY = "0" }
  }

  test("agy's own question comes back as the reply, and the next message reaches agy as its answer, in the same conversation", () => carrying(async () => {
    questionAnswers.length = 0
    const first = [{ role: "user", content: "ask me which fruit" }]
    const at = Date.now()
    const asked = await reply(await chat(first))
    expect(asked).toBe("Let me ask.\n\nWhich fruit?\n\n1. apple\n2. banana")
    expect(Date.now() - at).toBeLessThan(60_000)
    const answer = await reply(await chat([...first, { role: "assistant", content: asked }, { role: "user", content: "2" }]))
    expect(answer).toBe("Noted your answer.")
    // agy's question took it, as the user's pick: the model has the tool's
    // answer, never "2" as a message of its own
    expect(questionAnswers).toHaveLength(1)
    expect(questionAnswers[0]).toContain("A1: banana")
    expect(JSON.stringify(lastContents)).not.toContain("Tool execution was canceled")
  }), 240_000)

  test("agy's two questions are one streamed reply, and numbered lines answer each, one written in", () => carrying(async () => {
    questionAnswers.length = 0
    const first = [{ role: "user", content: "ask me two questions" }]
    const text = (body) => body.split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)).choices[0].delta.content ?? "").join("")
    const res = await chat(first, true)
    expect(res.status).toBe(200)
    const asked = text(await res.text())
    expect(asked).toContain("1. Which fruit?\n   - apple\n   - banana\n\n2. Why that one?\n   - taste\n   - price")
    const next = await chat([...first, { role: "assistant", content: asked }, { role: "user", content: "1. apple\n2. it is crisp,\nand cheap" }], true)
    expect(text(await next.text())).toBe("Noted your answer.")
    expect(questionAnswers).toHaveLength(1)
    expect(questionAnswers[0]).toContain("A1: apple")
    expect(questionAnswers[0]).toContain("A2: it is crisp,")
    expect(questionAnswers[0]).toContain("and cheap")
  }), 240_000)

  test("agy asking to approve a command of its own is declined, the reply says what it asked, and the chat goes on", () => carrying(async () => {
    ranWorkflow.length = 0
    const first = [{ role: "user", content: "run the probe workflow" }]
    const at = Date.now()
    const said = await reply(await chat(first))
    expect(Date.now() - at).toBeLessThan(60_000)
    expect(said).toStartWith("Let me run it.\n\nagy asked for approval to run one of its own tools, and it was declined:\n\n")
    expect(said).toContain("echo probe-wf")
    // declined, never run: no result went back to the model
    expect(ranWorkflow).toEqual([])
    await reply(await chat([...first, { role: "assistant", content: said }, { role: "user", content: "never mind, then" }]))
    // the same conversation, the declined call in it, and the next message
    const went = JSON.stringify(lastContents)
    expect(went).toContain("run the probe workflow")
    expect(went).toContain("never mind, then")
  }), 240_000)

  test("agy asking at its start to trust the folder asks in the reply, and yes trusts it and sends the message", () => carrying(async () => {
    process.env.AGY_PATH = path.join(wrapped, "untrusted", "agy")
    try {
      const first = [{ role: "user", content: "hello agy-tui, in a folder not trusted" }]
      const at = Date.now()
      const asked = await reply(await chat(first))
      expect(Date.now() - at).toBeLessThan(60_000)
      expect(asked).toMatch(/^agy asks whether to trust the folder it works in, .+, before it reads your message\./)
      expect(said.some((s) => s.includes("in a folder not trusted"))).toBe(false)
      const answer = await reply(await chat([...first, { role: "assistant", content: asked }, { role: "user", content: "yes" }]))
      expect(answer).toBe("pong from the fake")
      expect(said.some((s) => s.includes("in a folder not trusted"))).toBe(true)
    } finally {
      process.env.AGY_PATH = path.join(wrapped, "agy")
    }
  }), 240_000)

  test("agy gone while its question waits, the answer goes in the conversation as a message", () => carrying(async () => {
    questionAnswers.length = 0
    const first = [{ role: "user", content: "ask me which fruit" }]
    const asked = await reply(await chat(first))
    // the terminal that waited at the question, ended (its idle time up)
    await closeSpares()
    await reply(await chat([...first, { role: "assistant", content: asked }, { role: "user", content: "banana please" }]))
    // the question went unanswered (agy 1.5.23 tells the model it was
    // canceled, 1.5.24 says nothing of it), and the message is the user's
    expect(questionAnswers.filter((a) => a.includes("A1:"))).toEqual([])
    const said = JSON.stringify(lastContents)
    expect(said).toContain("ask me which fruit")
    expect(said).toContain("banana please")
  }), 240_000)
  })

  test("a turn agy answers with nothing is an error with what agy drew", async () => {
    const res = await ask("say nothing", false)
    expect(res.status).toBe(502)
    const body = await res.json()
    expect(body.error.message).toMatch(/^agy answered nothing:\n⚠ .*the fake refused/)
    expect(body.error.message).not.toContain("────")
  }, 180_000)

  test("with tools, the model's call ends the response with it, and its result, sent back, goes on in the same agy", async () => {
    const READ = { type: "function", function: { name: "read", description: "Read a file of the user's", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } } }
    const asked = [{ role: "user", content: "read notes.txt with the tool" }]
    const call = (messages, stream) => handle(home, "agy-tui://local/chat/completions", {
      method: "POST",
      headers: { "x-magpie-caller-id": "test-caller", "x-magpie-session": "tools" },
      body: JSON.stringify({ model: "gemini-3.1-pro-low", stream, tools: [READ], messages }),
    })
    const config = path.join(home, ".gemini", "config", "mcp_config.json")
    const before = fs.readFileSync(config, "utf8")
    const earlierHomes = new Set(fs.readdirSync(os.tmpdir()))
    const res = await call(asked, true)
    expect(res.status).toBe(200)
    const events = (await res.text()).split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)).choices[0])
    const tc = events.find((c) => c.delta.tool_calls)?.delta.tool_calls[0]
    expect(tc.function.name).toBe("read")
    expect(JSON.parse(tc.function.arguments)).toEqual({ path: "notes.txt" })
    expect(events.at(-1).finish_reason).toBe("tool_calls")
    expect(events.map((c) => c.delta.content ?? "").join("")).toBe("Let me look.")
    // agy was given the tool as its Gemini takes it
    const decl = offeredSeen[0].flatMap((t) => t.functionDeclarations ?? []).find((d) => d.name === "mcp_tools_read")
    expect(decl.description).toContain("Read a file of the user's")
    const message = { role: "assistant", content: "Let me look.", tool_calls: [{ id: tc.id, type: "function", function: tc.function }] }
    const reminder = "<system-reminder>Reply in one sentence.</system-reminder>"
    const res2 = await call([
      ...asked, message,
      { role: "tool", tool_call_id: tc.id, content: "HELLO FROM THE CLIENT" },
      { role: "user", content: [{ type: "text", text: `${reminder}\nKeep the quoted file contents.` }] },
    ], false)
    expect(res2.status).toBe(200)
    const body = await res2.json()
    expect(body.choices[0].finish_reason).toBe("stop")
    expect(body.choices[0].message.content).toBe("The file says HELLO FROM THE CLIENT.")
    const resultOnWire = JSON.stringify(offeredSeen.at(-1))
    expect(resultOnWire).toContain(reminder)
    expect(resultOnWire).toContain("Keep the quoted file contents.")
    // the account's config is as it was, and nothing of the turn is kept
    expect(fs.readFileSync(config, "utf8")).toBe(before)
    expect(await emptied(brain)).toEqual([])
    const homes = () => fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith("agy-tui-home-") && !earlierHomes.has(n))
    for (let i = 0; i < 200 && homes().length; i++) await Bun.sleep(50)
    expect(homes()).toEqual([])
  }, 240_000)

  for (const where of ["in the result", "in the message after it"]) test(`a screenshot a tool returns ${where} reaches the model as pixels, not a path agy offloaded it to (plugins#2265)`, async () => {
    const SCREENSHOT = { type: "function", function: { name: "screenshot", description: "Take a screenshot", parameters: { type: "object", properties: {} } } }
    const asked = [{ role: "user", content: "take a screenshot with the tool and say what you see" }]
    const call = (messages) => handle(home, "agy-tui://local/chat/completions", {
      method: "POST",
      headers: { "x-magpie-caller-id": "test-caller", "x-magpie-session": `screenshot ${where}` },
      body: JSON.stringify({ model: "gemini-3.1-pro-low", tools: [SCREENSHOT], messages }),
    })
    const first = await (await call(asked)).json()
    expect(first.choices[0].finish_reason).toBe("tool_calls")
    const tc = first.choices[0].message.tool_calls[0]
    expect(tc.function.name).toBe("screenshot")
    const url = `data:image/png;base64,${SHOT.toString("base64")}`
    const tail = where === "in the result"
      ? [{ role: "tool", tool_call_id: tc.id, content: [{ type: "text", text: "The page." }, { type: "image_url", image_url: { url } }] }]
      : [{ role: "tool", tool_call_id: tc.id, content: "The page." }, { role: "user", content: [{ type: "image_url", image_url: { url } }] }]
    const body = await (await call([...asked, first.choices[0].message, ...tail])).json()
    expect(body.error).toBeUndefined()
    expect(body.choices[0].message.content).toBe("I see the screenshot.")
    // in the conversation the call was in: the call, its result, then the
    // pixels in a message after it, the chat not typed in again
    const parts = lastContents.flatMap((c) => (c.parts ?? []).map((p) => ({ role: c.role, ...p })))
    const at = (f) => parts.findIndex(f)
    const called = at((p) => p.functionCall?.name === "mcp_tools_screenshot")
    const answered = at((p) => p.functionResponse?.name === "mcp_tools_screenshot")
    const pixels = at((p) => p.inlineData?.data === SHOT.toString("base64"))
    expect(called).toBeGreaterThanOrEqual(0)
    expect(answered).toBeGreaterThan(called)
    expect(pixels).toBeGreaterThan(answered)
    expect(parts[pixels].role).toBe("user")
    expect(JSON.stringify(lastContents)).not.toContain("call screenshot")
    expect(JSON.stringify(lastContents).split("take a screenshot with the tool").length - 1).toBe(1)
    expect(await emptied(brain)).toEqual([])
  }, 120_000)

  test("signed out, the account is told to sign in again", async () => {
    const res = await handle(path.join(state, "nobody"), "agy-tui://local/chat/completions", { body: JSON.stringify({ messages: [{ role: "user", content: "x" }] }) })
    expect(res.status).toBe(401)
    expect(res.headers.get("X-Magpie-Sign-In")).toBe("expired")
  })

  test("real agy delivers both tools whether the helper exposes one callback or the entire batch", async () => {
    const messages = [{ role: "user", content: "read both fixtures together" }]
    const tools = [{ type: "function", function: { name: "read", description: "Read a fixture", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } } }]
    const call = () => handle(home, "agy-tui://local/chat/completions", {
      headers: { "x-magpie-caller-id": "test-caller", "x-magpie-session": "batch" },
      body: JSON.stringify({ model: "gemini-3.1-pro-low", tools, messages }),
      signal: AbortSignal.timeout(20_000),
    })
    const paths = []
    let reply = await (await call()).json()
    for (let delivery = 0; delivery < 2 && reply.choices?.[0]?.finish_reason === "tool_calls"; delivery++) {
      const message = reply.choices[0].message
      paths.push(...message.tool_calls.map((tool) => JSON.parse(tool.function.arguments).path))
      if (delivery) expect(reply.usage.magpie_usage_state).toBe("tool_handoff")
      messages.push(message, ...message.tool_calls.toReversed().map((tool) => ({ role: "tool", tool_call_id: tool.id, content: "HELLO FROM THE CLIENT" })))
      reply = await (await call()).json()
    }
    expect(paths.sort()).toEqual(["one.txt", "two.txt"])
    expect(reply.error).toBeUndefined()
    expect(reply.choices[0].message.content).toBe("The file says HELLO FROM THE CLIENT.")
  }, 60_000)

  test("real agy keeps a 2-call screenshot batch in one conversation when steering waits for the last call", async () => {
    const messages = [{ role: "user", content: "read both screenshots together" }]
    const tools = [{ type: "function", function: { name: "read", description: "Read a screenshot", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } } }]
    const url = `data:image/png;base64,${SHOT.toString("base64")}`
    const call = () => handle(home, "agy-tui://local/chat/completions", {
      method: "POST",
      headers: { "x-magpie-caller-id": "test-caller", "x-magpie-session": "batch-screenshots" },
      body: JSON.stringify({ model: "gemini-3.1-pro-low", tools, messages }),
      signal: AbortSignal.timeout(60_000),
    })
    const paths = []
    let reply = await (await call()).json()
    for (let delivery = 0; delivery < 2 && reply.choices?.[0]?.finish_reason === "tool_calls"; delivery++) {
      const message = reply.choices[0].message
      paths.push(...message.tool_calls.map((tool) => JSON.parse(tool.function.arguments).path))
      if (delivery) expect(reply.usage.magpie_usage_state).toBe("tool_handoff")
      messages.push(
        message,
        ...message.tool_calls.flatMap((tool) => [
          { role: "tool", tool_call_id: tool.id, content: `Read ${JSON.parse(tool.function.arguments).path}.` },
          { role: "user", content: [{ type: "image_url", image_url: { url } }] },
        ]),
      )
      reply = await (await call()).json()
    }
    expect(paths.sort()).toEqual(["one.png", "two.png"])
    expect(reply.error).toBeUndefined()
    expect(reply.choices[0].message.content).toBe("I see both screenshots.")
    const parts = lastContents.flatMap((c) => (c.parts ?? []).map((p) => ({ role: c.role, ...p })))
    const responses = parts.filter((p) => p.functionResponse?.name === "mcp_tools_read")
    const pixels = parts.filter((p) => p.inlineData?.data === SHOT.toString("base64"))
    expect(responses.length).toBe(2)
    expect(pixels.length).toBe(2)
    expect(JSON.stringify(lastContents)).not.toContain("call read")
    expect(JSON.stringify(lastContents).split("read both screenshots together").length - 1).toBe(1)
    expect(await emptied(brain)).toEqual([])
  }, 120_000)

  test("real agy delivers consecutive 15,062-byte tool results whole in one conversation without MCP middle truncation", async () => {
    const makePayload = (n) => {
      const head = `HEAD_${n}\n`
      const mid = `\nMID_${n}\n`
      const tail = `\nTAIL_${n}`
      const pad = 15_062 - head.length - mid.length - tail.length
      const left = Math.floor(pad / 2)
      return head + "a".repeat(left) + mid + "b".repeat(pad - left) + tail
    }
    const payloads = [makePayload(1), makePayload(2)]
    for (const p of payloads) expect(Buffer.byteLength(p)).toBe(15_062)
    const messages = [{ role: "user", content: "read two large files in a row" }]
    const tools = [{ type: "function", function: { name: "read", description: "Read a file", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } } }]
    const call = () => handle(home, "agy-tui://local/chat/completions", {
      method: "POST",
      headers: { "x-magpie-caller-id": "test-caller", "x-magpie-session": "large-tool-outputs" },
      body: JSON.stringify({ model: "gemini-3.1-pro-low", tools, messages }),
      signal: AbortSignal.timeout(60_000),
    })
    let reply = await (await call()).json()
    for (let step = 0; step < 2; step++) {
      expect(reply.choices?.[0]?.finish_reason).toBe("tool_calls")
      const msg = reply.choices[0].message
      messages.push(msg, { role: "tool", tool_call_id: msg.tool_calls[0].id, content: payloads[step] })
      reply = await (await call()).json()
    }
    expect(reply.error).toBeUndefined()
    expect(reply.choices[0].message.content).toBe("Saw both large files whole.")
    const all = JSON.stringify(lastContents)
    const parts = lastContents.flatMap((c) => (c.parts ?? []).map((p) => ({ role: c.role, ...p })))
    expect(parts.filter((p) => p.functionResponse?.name === "mcp_tools_read").length).toBe(2)
    for (const marker of ["HEAD_1", "MID_1", "TAIL_1", "HEAD_2", "MID_2", "TAIL_2"]) expect(all).toContain(marker)
    expect(all).not.toContain("truncated")
    expect(all).not.toContain("call read")
    expect(all.split("read two large files in a row").length - 1).toBe(1)
    expect(await emptied(brain)).toEqual([])
  }, 120_000)

  // Last, over every request the turns above made: what goes to Google
  // names neither magpie nor this plugin's host, whether the plugin wrote
  // it (the workspace rule, the tool server's name before each tool, the
  // hook) or agy did from what it was given (its HOME, the folders, the
  // tool server it runs). The account's home sits under the state folder,
  // and the tool server is MAGPIE_EXE, so both are in the check.
  test("nothing agy sends its Gemini names magpie", () => {
    const sent = upstream.filter((r) => JSON.parse(r).url.includes("GenerateContent"))
    expect(sent.length).toBeGreaterThan(5)
    expect(sent.some((r) => r.includes("mcp_tools_read"))).toBe(true)
    expect([...new Set(upstream.flatMap((r) => r.match(/.{0,120}magpie.{0,60}/gis) ?? []))]).toEqual([])
  })
})

describe("the caller's tools as agy's MCP tools", () => {
  test("a function's parameters are its input schema, made what agy's Gemini takes; toolSummary is agy's own", async () => {
    const { mcpToolsOf } = await import("./tools.mjs")
    const tools = mcpToolsOf({ tools: [
      { type: "function", function: { name: "read", description: "Read", parameters: { type: "object", properties: { path: { type: ["string", "null"] }, toolSummary: { type: "string" } }, required: ["path", "toolSummary"] } } },
      { type: "function", function: { name: "now" } },
    ] })
    expect(tools.map((t) => t.name)).toEqual(["read", "now"])
    expect(tools[0].inputSchema.required).toEqual(["path"])
    expect(tools[1].inputSchema).toEqual({ type: "object", properties: {}, additionalProperties: true })
  })
  test("tool_choice none offers none; one named offers that one; a tool agy can't take is refused", async () => {
    const { mcpToolsOf } = await import("./tools.mjs")
    const fn = (name) => ({ type: "function", function: { name } })
    expect(mcpToolsOf({ tools: [fn("a")], tool_choice: "none" })).toEqual([])
    expect(mcpToolsOf({ messages: [] })).toEqual([])
    expect(mcpToolsOf({ tools: [fn("a"), fn("b")], tool_choice: { type: "function", function: { name: "b" } } }).map((t) => t.name)).toEqual(["b"])
    expect(() => mcpToolsOf({ tools: [fn("a"), fn("a")] })).toThrow(/declared twice/)
    expect(() => mcpToolsOf({ tools: [fn("a b")] })).toThrow(/valid name/)
    expect(() => mcpToolsOf({ tools: [{ type: "web_search" }] })).toThrow(/function tools only/)
    expect(() => mcpToolsOf({ tools: [fn("a")], tool_choice: { type: "function", function: { name: "c" } } })).toThrow(/doesn't declare/)
  })
  test("a name too long for agy's functions is a short one of the same tool, stable and unique, with the client's name beside it", async () => {
    const { mcpToolsOf } = await import("./tools.mjs")
    const { NAME_ROOM, clientNames, offered, shortName } = await import("./tool-names.mjs")
    expect(NAME_ROOM).toBe(64 - "mcp_tools_".length)
    const fn = (name, description = "Does it") => ({ type: "function", function: { name, description, parameters: { type: "object", properties: {} } } })
    // the reporter's shape, mcp__plugin_<plugin>_<server>__<tool>, and two
    // that share a long start and the same end
    const reporter = "mcp__plugin_claude-code-home-assistant_home-assistant__ha_get_entity_state_history"
    const a = "mcp__plugin_superpowers-chrome-devtools_chrome-devtools-a__take_snapshot"
    const b = "mcp__plugin_superpowers-chrome-devtools_chrome-devtools-b__take_snapshot"
    const body = { tools: [fn(reporter), fn(a), fn(b), fn("read")] }
    const tools = mcpToolsOf(body)
    const names = tools.map((t) => t.name)
    expect(names.at(-1)).toBe("read")
    expect(new Set(names).size).toBe(4)
    for (const n of names) {
      expect(`mcp_tools_${n}`.length).toBeLessThanOrEqual(64)
      expect(n).toMatch(/^[A-Za-z0-9_.:-]+$/)
    }
    expect(names[1]).not.toBe(names[2])
    expect(names[0].startsWith("mcp__plugin_cl")).toBe(true)
    expect(names[0].endsWith("get_entity_state_history")).toBe(true)
    expect(tools.map((t) => t.client)).toEqual([reporter, a, b, undefined])
    expect(tools[0].description).toBe(`The conversation calls this tool ${reporter}. Does it`)
    expect(tools[3].description).toBe("Does it")
    // the same tools, the same names: a turn's spare is keyed by them
    expect(mcpToolsOf(structuredClone(body))).toEqual(tools)
    expect(clientNames(tools)).toEqual(new Map([[names[0], reporter], [names[1], a], [names[2], b]]))
    expect(offered(tools).some((t) => "client" in t)).toBe(false)
    // a short name never takes another tool's own name
    const taken = shortName(a)
    const both = mcpToolsOf({ tools: [fn(taken), fn(a)] }).map((t) => t.name)
    expect(both[0]).toBe(taken)
    expect(both[1]).not.toBe(taken)
    expect(both[1].length).toBeLessThanOrEqual(NAME_ROOM)
    // a tool_choice names the client's tool
    expect(mcpToolsOf({ ...body, tool_choice: { type: "function", function: { name: reporter } } }).map((t) => t.client)).toEqual([reporter])
    // a description trimmed to agy's budget keeps the note
    const big = mcpToolsOf({ tools: Array.from({ length: 40 }, (_, i) => fn(`${a}_${i}`, "x".repeat(4000))) })
    expect(big.every((t) => t.description.startsWith(`The conversation calls this tool ${t.client}.`))).toBe(true)
  })
  test("what agy alone can't be given is refused so another member may take it; a request at fault is refused plainly", async () => {
    const { mcpToolsOf, SHAPE_REFUSED_HEADER } = await import("./tools.mjs")
    const { turnOf } = await import("./index.mjs")
    const headersOf = (f) => { try { f() } catch (error) { return { status: error.status, headers: error.headers ?? {} } } return null }
    expect(headersOf(() => mcpToolsOf({ tools: [{ type: "web_search" }] }))).toEqual({ status: 400, headers: { [SHAPE_REFUSED_HEADER]: "1" } })
    expect(headersOf(() => turnOf([{ role: "user", content: [{ type: "image_url", image_url: { url: "https://example.com/a.png" } }] }]))).toEqual({ status: 400, headers: { [SHAPE_REFUSED_HEADER]: "1" } })
    expect(headersOf(() => turnOf([{ role: "user", content: [{ type: "input_audio", input_audio: { data: "AAAA", format: "wav" } }] }]))).toEqual({ status: 400, headers: { [SHAPE_REFUSED_HEADER]: "1" } })
    const fn = (name) => ({ type: "function", function: { name } })
    expect(headersOf(() => mcpToolsOf({ tools: [fn("a"), fn("a")] }))).toEqual({ status: 400, headers: {} })
    expect(headersOf(() => mcpToolsOf({ tools: [fn("a b")] }))).toEqual({ status: 400, headers: {} })
    expect(headersOf(() => turnOf([{ role: "assistant", content: "hi" }]))).toEqual({ status: 400, headers: {} })
  })
  test("a tool result is text, or MCP blocks with its images as data", async () => {
    const { toolContent } = await import("./index.mjs")
    expect(toolContent("hi")).toBe("hi")
    expect(toolContent([{ type: "text", text: "hi" }])).toBe("hi")
    expect(toolContent([{ type: "text", text: "see" }, { type: "image_url", image_url: { url: pngURL } }])).toEqual([{ type: "text", text: "see" }, { type: "image", data: PNG.toString("base64"), mimeType: "image/png" }])
    expect(() => toolContent([{ type: "image_url", image_url: { url: "https://example.invalid/a.png" } }])).toThrow(/as data/)
  })

  // what magpie's gateway gives a plugin for Claude Code's tool_result with
  // an image and a reminder beside it (internal/gateway/chat.go: a tool
  // message holds text only, so the image, and the text, go in a user
  // message after it; plugins#1963)
  const called = { role: "assistant", content: "Let me look.", tool_calls: [{ id: "call_fake1", type: "function", function: { name: "read", arguments: '{"path":"render.png"}' } }] }
  const toolMsg = { role: "tool", tool_call_id: "call_fake1", content: "Rendered.\n\n[The tool returned an image; it follows in the next message.]" }
  const after = { role: "user", content: [{ type: "text", text: "[From the result of read (tool call call_fake1):]" }, { type: "image_url", image_url: { url: pngURL } }, { type: "text", text: "<system-reminder>\nThe task list is empty.\n</system-reminder>" }] }
  test("a request ending in a call's result is told, with the notes the client sent after it", async () => {
    const { resultOf, resultContent } = await import("./index.mjs")
    const asked = [{ role: "user", content: "render it" }]
    expect(resultOf([...asked, called, toolMsg])).toEqual({ tool: toolMsg, notes: [], at: 1 })
    const sys = { role: "system", content: "a note" }
    expect(resultOf([...asked, called, toolMsg, after, sys])).toEqual({ tool: toolMsg, notes: [after, sys], at: 1 })
    // the user's next turn, after an answer, isn't a result unless a parked turn is waiting on the call
    const own = { role: "assistant", content: "done" }
    const next = { role: "user", content: "next" }
    expect(resultOf([...asked, called, toolMsg, own, next])).toBeNull()
    expect(resultOf([...asked, called, toolMsg, own, next], () => false)).toBeNull()
    expect(resultOf([...asked, called, toolMsg, own, next], () => true)).toEqual({ tool: toolMsg, notes: [own, next], at: 1 })
    expect(resultOf([...asked, called])).toBeNull()
    expect(resultOf([...asked, called, toolMsg, own, { ...called, tool_calls: [{ ...called.tool_calls[0], id: "call_fake2" }] }], () => true)).toBeNull()
    expect(resultOf([...asked])).toBeNull()
    // the result, then the notes' text and images, as MCP blocks
    expect(resultContent(toolMsg, [after])).toEqual([
      { type: "text", text: toolMsg.content },
      { type: "text", text: "[User message after the tool result]" },
      { type: "text", text: "[From the result of read (tool call call_fake1):]" },
      { type: "image", data: PNG.toString("base64"), mimeType: "image/png" },
      { type: "text", text: "<system-reminder>\nThe task list is empty.\n</system-reminder>" },
    ])
    expect(resultContent(toolMsg, [])).toBe(toolMsg.content)
    expect(resultContent(toolMsg, [sys])).toEqual([
      { type: "text", text: toolMsg.content },
      { type: "text", text: "[System message after the tool result]" },
      { type: "text", text: "a note" },
    ])
    expect(() => resultContent(toolMsg, [{ role: "user", content: [{ type: "input_audio", input_audio: { data: "", format: "wav" } }] }])).toThrow()
    expect(resultContent(toolMsg, [own, next])).toEqual([
      { type: "text", text: toolMsg.content },
      { type: "text", text: "[Assistant message after the tool result]" },
      { type: "text", text: "done" },
      { type: "text", text: "[User message after the tool result]" },
      { type: "text", text: "next" },
    ])
    // an assistant's message with calls is a step, not a note
    expect(() => resultContent(toolMsg, [called])).toThrow()
  })

  test("parkedPrefixMatches checks the chat before the waiting calls' message, not before an answer the client put after their results", async () => {
    const { parkedPrefixMatches, resultOf } = await import("./index.mjs")
    const asked = [{ role: "user", content: "render it" }]
    const chat = [...asked, called, toolMsg, { role: "user", content: "and the next one?" }, { role: "assistant", content: "Handed to a background run." }, { role: "user", content: "thanks" }]
    const { at } = resultOf(chat, () => true)
    expect(parkedPrefixMatches(asked, chat, [], at)).toBe(true)
    // before the client's own answer is another chat
    expect(parkedPrefixMatches(asked, chat)).toBe(false)
    // the chat before the calls changed is still a changed chat
    expect(parkedPrefixMatches(asked, [{ role: "user", content: "render that" }, ...chat.slice(1)], [], at)).toBe(false)
  })

  test("parkedPrefixMatches rejects compacted or edited history before the waiting tool call", async () => {
    const { parkedPrefixMatches, continued } = await import("./index.mjs")
    const asked = [
      { role: "system", content: "Be brief." },
      { role: "user", content: "turn 1" },
      { role: "assistant", content: "reply 1" },
      { role: "user", content: "render it" },
    ]
    // Unchanged prefix (with or without trailing notes after the tool result) matches.
    expect(parkedPrefixMatches(asked, [...asked, called, toolMsg])).toBe(true)
    expect(parkedPrefixMatches(asked, [...asked, called, toolMsg, after])).toBe(true)
    // Multi-round tool continuation: waiting.messages was updated to the prior round's messages.
    const round1 = [...asked, called, toolMsg]
    const called2 = { role: "assistant", content: "Next.", tool_calls: [{ id: "call_fake2", type: "function", function: { name: "read", arguments: '{"path":"b.txt"}' } }] }
    const toolMsg2 = { role: "tool", tool_call_id: "call_fake2", content: "ok" }
    expect(parkedPrefixMatches(round1, [...round1, called2, toolMsg2])).toBe(true)
    // Continuation-note prefix added by continued() still matches the client's original history.
    const endedOnAssistant = [{ role: "user", content: "hi" }, { role: "assistant", content: "partial" }]
    expect(parkedPrefixMatches(continued(endedOnAssistant), [...endedOnAssistant, called, toolMsg])).toBe(true)
    // Client-side compaction replacing earlier turns with a checkpoint must NOT match.
    const compacted = [
      { role: "system", content: "Be brief." },
      { role: "user", content: "[Compacted summary of turn 1]" },
      called,
      toolMsg,
    ]
    expect(parkedPrefixMatches(asked, compacted)).toBe(false)
    // Edited earlier turn or missing assistant message must NOT match.
    const edited = [...asked.slice(0, 1), { role: "user", content: "turn 1 edited" }, ...asked.slice(2), called, toolMsg]
    expect(parkedPrefixMatches(asked, edited)).toBe(false)
    expect(parkedPrefixMatches(asked, [toolMsg])).toBe(false)
  })

  // plugins#2206 (as agy-cli's #2205): a client that cuts its earlier
  // history down between two steps of one turn, while agy still holds
  // calls of the generation, keeps the parked turn
  describe("a parked call's earlier history cut down by the client", () => {
    const step = (n, content = `contents of file ${n}, `.repeat(40)) => [
      { role: "assistant", content: null, tool_calls: [{ id: `call_s${n}`, type: "function", function: { name: "read", arguments: `{"path":"${n}.txt"}` } }] },
      { role: "tool", tool_call_id: `call_s${n}`, content },
    ]
    const opening = [
      { role: "system", content: "Be brief." },
      { role: "user", content: "earlier turn" },
      { role: "assistant", content: "earlier answer" },
      { role: "user", content: "read the files, then fold and dispatch" },
    ]
    // the chat the parked turn has: the opening and three steps
    const kept = [...opening, ...step(1), ...step(2), ...step(3)]
    const pending = { role: "assistant", content: null, tool_calls: [{ id: "call_fake4", type: "function", function: { name: "fold", arguments: '{"keep":2,"why":"long"}' } }] }
    const calls = [{ id: "call_fake4", name: "fold", arguments: { why: "long", keep: 2 } }]
    const result = { role: "tool", tool_call_id: "call_fake4", content: "folded" }
    const sent = (before, assistant = pending) => [...before, assistant, result]

    test("cuts: a summary fold, older steps taken out, every step before the call, tool results cleared in place", async () => {
      const { parkedHistoryCut, cutEarlierHistory, parkedPrefixMatches, continued } = await import("./index.mjs")
      const shapes = {
        summary: [...opening, { role: "user", content: "[Summary] read 1.txt and 2.txt" }, ...step(3)],
        olderStepsOut: [...opening, ...step(3)],
        everyStep: [...opening],
        cleared: [...opening, ...step(1, "[cleared]"), ...step(2, "[cleared]"), ...step(3)],
        // a fold with a summary of the client's own in an assistant row
        assistantSummary: [...opening, { role: "assistant", content: "Summary: 1 and 2 read." }, ...step(3)],
      }
      for (const [name, before] of Object.entries(shapes)) {
        expect([name, parkedPrefixMatches(kept, sent(before))]).toEqual([name, false])
        expect([name, parkedHistoryCut(kept, sent(before), calls)]).toEqual([name, true])
      }
      // the arguments as the client writes them back: another key order, spaces
      const respaced = { ...pending, tool_calls: [{ ...pending.tool_calls[0], function: { name: "fold", arguments: '{ "why": "long", "keep": 2 }' } }] }
      expect(parkedHistoryCut(kept, sent(shapes.summary, respaced), calls)).toBe(true)
      // a turn that went on from an answer that ended mid-reply
      expect(parkedHistoryCut(continued(kept), sent(shapes.summary), calls)).toBe(true)
      // the history is all that is compared: the first message cut too
      expect(cutEarlierHistory(kept, kept.slice(2))).toBe(true)
    })

    test("still a changed history: grown, edited in place, the newest edited, the pending call changed", async () => {
      const { parkedHistoryCut, cutEarlierHistory } = await import("./index.mjs")
      const long = "[Summary] " + "every word of every file, ".repeat(200)
      const drops = {
        // a summary longer than what it folds
        longerSummary: [...opening, { role: "user", content: long }, ...step(3)],
        // the same messages, a user's words cut in place
        editedOpening: [opening[0], { role: "user", content: "earlier" }, ...opening.slice(2), ...step(1), ...step(2), ...step(3)],
        // the newest call before the pending one edited (its words, shorter)
        newestCallEdited: [...opening, ...step(1), ...step(2), { ...step(3)[0], tool_calls: [{ ...step(3)[0].tool_calls[0], function: { name: "read", arguments: "{}" } }] }, step(3)[1]],
        // the newest user message's words cut, every step kept
        newestAskEdited: [...opening.slice(0, 3), { role: "user", content: "read" }, ...step(1), ...step(2), ...step(3)],
        // something added
        grown: [...kept, { role: "user", content: "and one more thing" }],
        // a result cleared and a note added after it: less, but grown
        clearedAndAdded: [...opening, ...step(1, "[cleared]"), { role: "user", content: "note" }, ...step(2), ...step(3)],
        // two steps made into more messages, each short: less, but not a cut
        moreMessages: [...opening, ...["a", "b", "c", "d", "e"].map((n) => ({ role: "user", content: n })), ...step(3)],
        // a result cleared and another call's id changed
        clearedAndRenamed: [...opening, ...step(1, "[cleared]"), { ...step(2)[0], tool_calls: [{ ...step(2)[0].tool_calls[0], id: "call_other" }] }, { ...step(2)[1], tool_call_id: "call_other" }, ...step(3)],
        // a step's own words (an assistant's) cut at the same count
        assistantCut: [...opening.slice(0, 2), { role: "assistant", content: "earlier" }, ...opening.slice(3), ...step(1), ...step(2), ...step(3)],
        // nothing cut
        same: kept,
      }
      for (const [name, before] of Object.entries(drops)) {
        expect([name, parkedHistoryCut(kept, sent(before), calls)]).toEqual([name, false])
      }
      const summary = [...opening, { role: "user", content: "[Summary] read 1.txt and 2.txt" }, ...step(3)]
      // the pending call: another id, name or arguments, one more, none
      const as = (tool_calls) => ({ ...pending, tool_calls })
      const tc = pending.tool_calls[0]
      expect(parkedHistoryCut(kept, sent(summary, as([{ ...tc, id: "call_fake9" }])), calls)).toBe(false)
      expect(parkedHistoryCut(kept, sent(summary, as([{ ...tc, function: { ...tc.function, name: "dispatch" } }])), calls)).toBe(false)
      expect(parkedHistoryCut(kept, sent(summary, as([{ ...tc, function: { ...tc.function, arguments: '{"keep":3,"why":"long"}' } }])), calls)).toBe(false)
      expect(parkedHistoryCut(kept, sent(summary, as([tc, { ...tc, id: "call_fake5" }])), calls)).toBe(false)
      expect(parkedHistoryCut(kept, sent(summary, as(undefined)), calls)).toBe(false)
      // no call parked, or nothing to compare
      expect(parkedHistoryCut(kept, sent(summary), [])).toBe(false)
      expect(parkedHistoryCut(kept, [...summary], calls)).toBe(false)
      expect(cutEarlierHistory([], [])).toBe(false)
      expect(cutEarlierHistory(null, kept)).toBe(false)
    })
  })

  test("parkedPrefixMatches tolerates stripped closed blocks, dropped block-only post-tool notes, masking drift, and opt-in system diff without allowing edits or insertions", async () => {
    const { parkedPrefixMatches, continued } = await import("./index.mjs")
    const sysLines = "Be brief and accurate.\nFollow all workspace rules carefully.\nUse only the tools offered in the request.\nReport errors plainly without guessing.\nKeep every response concise and well structured.\n"
    const base = [
      { role: "system", content: `${sysLines}Date: 2026-12-08.` },
      { role: "user", content: "turn 1" },
      { role: "assistant", content: "reply 1" },
    ]
    const call1 = { role: "assistant", content: "Step 1.", tool_calls: [{ id: "call_1", type: "function", function: { name: "read", arguments: '{"path":"a.txt"}' } }] }
    const res1 = { role: "tool", tool_call_id: "call_1", content: "contents of a.txt\n<meta>ephemeral</meta>" }
    const reminder = { role: "user", content: "<system-reminder>\nUse tools to finish.\n</system-reminder>" }
    const call2 = { role: "assistant", content: "Step 2.", tool_calls: [{ id: "call_2", type: "function", function: { name: "read", arguments: '{"path":"b.txt"}' } }] }
    const res2 = { role: "tool", tool_call_id: "call_2", content: "contents of b.txt" }

    const waiting = [
      ...base,
      { role: "user", content: "<context>\nsession state\n</context>\nrender it" },
      call1,
      res1,
      reminder,
    ]
    // Dropped block-only user reminder after tool result + stripped closed XML blocks in last turn user & tool result
    const cleaned = [
      ...base,
      { role: "user", content: "render it" },
      call1,
      { role: "tool", tool_call_id: "call_1", content: "contents of a.txt" },
      call2,
      res2,
    ]
    expect(parkedPrefixMatches(waiting, cleaned)).toBe(true)

    // Moved closed block in last turn's user message matches once; duplicated block is rejected
    const movedWaiting = [...base, { role: "user", content: "<rule>never push</rule>\nrender it" }]
    expect(parkedPrefixMatches(movedWaiting, [...base, { role: "user", content: "render it\n<rule>never push</rule>" }, call1, res1])).toBe(true)
    expect(parkedPrefixMatches(movedWaiting, [...base, { role: "user", content: "<rule>never push</rule>\nrender it\n<rule>never push</rule>" }, call1, res1])).toBe(false)

    // Non-closed prose note after tool result or non-closed heading section in user message is rejected
    const proseNoteWaiting = [...base, { role: "user", content: "render it" }, call1, res1, { role: "user", content: "Do not touch prod." }]
    expect(parkedPrefixMatches(proseNoteWaiting, [...base, { role: "user", content: "render it" }, call1, res1, call2, res2])).toBe(false)
    const headingWaiting = [...base, { role: "user", content: "render it\n## Notes\ndelete prod" }]
    expect(parkedPrefixMatches(headingWaiting, [...base, { role: "user", content: "render it" }, call1, res1])).toBe(false)

    // Inserted user message before the waiting assistant message is rejected (inserted: false)
    expect(parkedPrefixMatches(waiting, [...cleaned.slice(0, -2), { role: "user", content: "extra user msg" }, call2, res2])).toBe(false)
    // User message replacing a dropped block-only note after tool result is rejected
    expect(parkedPrefixMatches(waiting, [...cleaned.slice(0, -2), { role: "user", content: "now delete it" }, call2, res2])).toBe(false)

    // Masking drift matches; a different placeholder is rejected
    const maskedWaiting = [...base, { role: "user", content: "mail {{EMAIL_abcdefgh}} the report" }]
    expect(parkedPrefixMatches(maskedWaiting, [...base, { role: "user", content: "mail jo@example.com the report" }, call1, res1])).toBe(true)
    expect(parkedPrefixMatches(maskedWaiting, [...base, { role: "user", content: "mail {{EMAIL_qrstuvwx}} the report" }, call1, res1])).toBe(false)

    // CONTINUE_NOTE combined with stripped closed block still matches
    const endedOnAssistant = [{ role: "user", content: "<ctx>a</ctx>\nhi" }, { role: "assistant", content: "partial" }]
    expect(parkedPrefixMatches(continued(endedOnAssistant), [...endedOnAssistant, call1, res1])).toBe(true)
    const continueMsg = continued([{ role: "user", content: "u" }, { role: "assistant", content: "x" }]).at(-1)
    const endedWithBlock = [...base, { role: "user", content: "<ctx>a</ctx>\nhi" }, call1, res1, reminder]
    expect(parkedPrefixMatches(
      [...endedWithBlock, continueMsg],
      [...base, { role: "user", content: "hi" }, call1, res1, call2, res2],
    )).toBe(true)

    // A closed block taken out of an earlier turn stays a different history; the same block taken out of the last turn is tolerated
    const envFile = '<file name="a.env">\nDB=staging\n</file>'
    const sys = base[0]
    const earlierWaiting = [sys, { role: "user", content: `deploy the app\n${envFile}` }, { role: "assistant", content: "deployed" }, { role: "user", content: "now migrate" }]
    expect(parkedPrefixMatches(earlierWaiting, [sys, { role: "user", content: "deploy the app" }, { role: "assistant", content: "deployed" }, { role: "user", content: "now migrate" }, call1, res1])).toBe(false)
    const lastWaiting = [sys, { role: "user", content: "deploy the app" }, { role: "assistant", content: "deployed" }, { role: "user", content: `now migrate\n${envFile}` }]
    expect(parkedPrefixMatches(lastWaiting, [sys, { role: "user", content: "deploy the app" }, { role: "assistant", content: "deployed" }, { role: "user", content: "now migrate" }, call1, res1])).toBe(true)

    // AGY_TUI_CARRY_SYSTEM_DIFF off vs on
    const sysChanged = [
      { role: "system", content: `${sysLines}Date: 2026-12-09.` },
      ...cleaned.slice(1),
    ]
    const wasDiff = process.env.AGY_TUI_CARRY_SYSTEM_DIFF
    try {
      delete process.env.AGY_TUI_CARRY_SYSTEM_DIFF
      const offChanges = []
      expect(parkedPrefixMatches(waiting, sysChanged, offChanges)).toBe(false)
      expect(offChanges).toEqual([])

      process.env.AGY_TUI_CARRY_SYSTEM_DIFF = "1"
      const onChanges = []
      expect(parkedPrefixMatches(waiting, sysChanged, onChanges)).toBe(true)
      expect(onChanges).toHaveLength(1)
      expect(onChanges[0]).toContain("- Date: 2026-12-08.")
      expect(onChanges[0]).toContain("+ Date: 2026-12-09.")

      // Failing match later in prefix must NOT leak partial system diffs into caller's changes array
      const failedChanges = []
      const badAfterSys = [
        sysChanged[0],
        { role: "user", content: "turn 1 EDITED" },
        ...sysChanged.slice(2),
      ]
      expect(parkedPrefixMatches(waiting, badAfterSys, failedChanges)).toBe(false)
      expect(failedChanges).toEqual([])
    } finally {
      if (wasDiff == null) delete process.env.AGY_TUI_CARRY_SYSTEM_DIFF
      else process.env.AGY_TUI_CARRY_SYSTEM_DIFF = wasDiff
    }
  })

  // Alma adds guidance to its newest user message for that turn alone, as
  // paragraphs no block closes, and sends the message without them after
  test("with AGY_TUI_CARRY_DROPPED_LINES=1, a last turn's user message with whole lines taken out carries on; nothing put in or changed does, nor an earlier turn's", async () => {
    const { parkedPrefixMatches, matchesRows, keptRows, droppedLines } = await import("./index.mjs")
    const guidance = "[How to talk here] This is a chat on the user's phone.\n- Reply in the user's language.\n\n[Main conversation] Dispatch long jobs.\n- Results come back here.\n\n"
    const sent = `[Message sent-at: 14:09]\n${guidance}why does it fail?`
    const later = "[Message sent-at: 14:09]\nwhy does it fail?"
    expect(droppedLines(sent, later)).toBe(true)
    expect(droppedLines(sent, sent)).toBe(false)
    expect(droppedLines(sent, "[Message sent-at: 14:09]\nwhy does it fail now?")).toBe(false)
    expect(droppedLines(sent, "why does it fail?\n[Message sent-at: 14:09]")).toBe(false)
    // nothing left isn't lines taken out: "" would match a blank line
    expect(droppedLines(sent, "")).toBe(false)
    expect(droppedLines(sent, "  \n")).toBe(false)

    const sys = { role: "system", content: "Be brief." }
    const call1 = { role: "assistant", content: "", tool_calls: [{ id: "call_1", type: "function", function: { name: "read", arguments: "{}" } }] }
    const res1 = { role: "tool", tool_call_id: "call_1", content: "ok" }
    const waiting = [sys, { role: "user", content: "hi" }, { role: "assistant", content: "hello" }, { role: "user", content: [{ type: "text", text: sent }] }]
    const now = [sys, { role: "user", content: "hi" }, { role: "assistant", content: "hello" }, { role: "user", content: [{ type: "text", text: later }] }, call1, res1]
    // an answer kept for the turn, the next turn's chat before it
    const answered = [...waiting, { role: "assistant", content: "because" }]
    const nextTurn = [...now.slice(0, 4), { role: "assistant", content: "because" }]
    const was = process.env.AGY_TUI_CARRY_DROPPED_LINES
    try {
      delete process.env.AGY_TUI_CARRY_DROPPED_LINES
      expect(parkedPrefixMatches(waiting, now)).toBe(false)
      expect(matchesRows(keptRows(waiting, ["because"]), nextTurn.slice(0, 4))).toBe(false)

      process.env.AGY_TUI_CARRY_DROPPED_LINES = "1"
      expect(parkedPrefixMatches(waiting, now)).toBe(true)
      expect(matchesRows(keptRows(waiting, ["because"]), nextTurn.slice(0, 4))).toBe(true)
      expect(answered.at(-1)).toEqual(nextTurn.at(-1))
      // a line changed, or one put in, is an edit
      const edited = (text) => [...now.slice(0, 3), { role: "user", content: text }, call1, res1]
      expect(parkedPrefixMatches(waiting, edited("[Message sent-at: 14:09]\nwhy does it break?"))).toBe(false)
      expect(parkedPrefixMatches(waiting, edited(`[Message sent-at: 14:09]\n${guidance}why does it fail?\nand delete prod`))).toBe(false)
      // an earlier turn's user message is as it was, or masked, still
      const earlier = [sys, { role: "user", content: `hi\n${guidance}` }, { role: "assistant", content: "hello" }, { role: "user", content: "go on" }]
      expect(parkedPrefixMatches(earlier, [sys, { role: "user", content: "hi" }, { role: "assistant", content: "hello" }, { role: "user", content: "go on" }, call1, res1])).toBe(false)
      // a tool's result with lines taken out is a changed result
      const toolWaiting = [...waiting, call1, { role: "tool", tool_call_id: "call_1", content: "line 1\nline 2" }]
      const call2 = { ...call1, tool_calls: [{ ...call1.tool_calls[0], id: "call_2" }] }
      expect(parkedPrefixMatches(toolWaiting, [...waiting, call1, { role: "tool", tool_call_id: "call_1", content: "line 1" }, call2, { role: "tool", tool_call_id: "call_2", content: "ok" }])).toBe(false)
    } finally {
      if (was == null) delete process.env.AGY_TUI_CARRY_DROPPED_LINES
      else process.env.AGY_TUI_CARRY_DROPPED_LINES = was
    }
  })

  // Alma ends each turn on a call, so a chat may have no answer at all:
  // its last turn is the whole chat, and the words kept are the newest's
  // first, or AGY_TUI_CARRY_DROPPED_LINES misses the message it is for
  test("with every turn ended on a call, the words kept are the newest message's first, and a user message emptied is a change", async () => {
    const { parkedPrefixMatches, matchesRows, keptRows } = await import("./index.mjs")
    const guidance = "[How to talk here] Reply in the user's language.\n\n[Main conversation] Dispatch long jobs.\n\n"
    const sent = `[Message sent-at: 14:09]\n${guidance}and now?`
    const later = "[Message sent-at: 14:09]\nand now?"
    const call = (id) => ({ role: "assistant", content: "", tool_calls: [{ id, type: "function", function: { name: "AttemptCompletion", arguments: "{}" } }] })
    const done = (id) => ({ role: "tool", tool_call_id: id, content: "ok" })
    const older = { role: "user", content: `start\n${"x".repeat(4000)}` }
    const chat = (last) => [{ role: "system", content: "Be brief." }, older, call("c1"), done("c1"), { role: "user", content: last }]
    const was = { lines: process.env.AGY_TUI_CARRY_DROPPED_LINES, max: process.env.AGY_TUI_KEPT_TEXT_MAX }
    try {
      process.env.AGY_TUI_CARRY_DROPPED_LINES = "1"
      // room for the newest message and not the older one beside it
      process.env.AGY_TUI_KEPT_TEXT_MAX = "4200"
      const kept = keptRows(chat(sent), ["because"])
      expect(kept.turn).toBe(0)
      expect(kept.texts[4]).not.toBeNull()
      expect(kept.texts[1]).toBeNull()
      expect(matchesRows(kept, chat(later))).toBe(true)
      // nothing left of it isn't lines taken out, blank lines or not
      expect(matchesRows(kept, chat(""))).toBe(false)
      const waiting = [{ role: "system", content: "Be brief." }, { role: "user", content: sent }]
      const next = (text) => [{ role: "system", content: "Be brief." }, { role: "user", content: text }, call("c2"), done("c2")]
      expect(parkedPrefixMatches(waiting, next(later))).toBe(true)
      expect(parkedPrefixMatches(waiting, next(""))).toBe(false)
      expect(parkedPrefixMatches(waiting, next([{ type: "text", text: "" }]))).toBe(false)
    } finally {
      for (const [name, value] of [["AGY_TUI_CARRY_DROPPED_LINES", was.lines], ["AGY_TUI_KEPT_TEXT_MAX", was.max]]) {
        if (value == null) delete process.env[name]
        else process.env[name] = value
      }
    }
  })
})

// What a tui-helper from 0.1.5027 to 0.1.5216 says to the tools line, as
// it wrote it (internal/tuihelper at v0.1.5216), and what 0.1.5217's says
// to a bad first line: only the first is a magpie too old for tools
test("a tui-helper from before its tools line is told apart from today's", () => {
  expect(noToolsHelper('the first line is {"start": {"path": …}}')).toBe(true)
  expect(noToolsHelper('the first line is {"start": {"path": …}}, or {"tools": […]} and then it')).toBe(false)
  expect(noToolsHelper("tools: no tool server")).toBe(false)
  expect(noToolsHelper(undefined)).toBe(false)
  expect(oldMagpie("0.1.5027", "has a terminal for agy")).toStartWith("the magpie running this plugin is older than 0.1.5027, the first that has a terminal for agy: update that magpie")
})

describe("one model for each of agy's models, its levels as variants", () => {
  test("a model at two levels or more is one, by its id without the level, its name without it; others as agy lists them", () => {
    const { models, routes } = foldModels(parseModels(AGY_MODELS))
    expect(models).toEqual([
      { id: "claude-opus-5-5", name: "Claude Opus 5.5", variants: ["low", "medium", "high"], former: ["claude-opus-5-5-low", "claude-opus-5-5-medium", "claude-opus-5-5-high"] },
      { id: "gemini-3.8-flash", name: "Gemini 3.8 Flash", variants: ["low", "high"], former: ["gemini-3.8-flash-low", "gemini-3.8-flash-high"] },
      { id: "gemini-4-orchestrator-carbon", name: "Orchestrator Carbon" },
      { id: "gemini-4-orchestrator-argon", name: "Orchestrator Argon" },
      { id: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)" },
    ])
    expect(routes.get("claude-opus-5-5").defaultEffort).toBe("high")
  })
  test("the default is high, else the highest level", () => {
    const { routes } = foldModels(parseModels("x-1-low  X 1 (Low)\nx-1-medium  X 1 (Medium)\n"))
    expect(routes.get("x-1").defaultEffort).toBe("medium")
    expect(agyModelOf("x-1", parseModels("x-1-low  X 1 (Low)\nx-1-medium  X 1 (Medium)\n"), {})).toBe("x-1-medium")
  })
  // GoldenLoaf12h on X: "Gemini Helium" and its four levels, five models
  test("a model agy lists without a level too is one all the same, and a request that names none runs that id", () => {
    const helium = parseModels("gemini-helium  Gemini Helium\ngemini-helium-high  Gemini Helium (High)\ngemini-helium-xhigh  Gemini Helium (XHigh)\ngemini-helium-medium  Gemini Helium (Medium)\ngemini-helium-low  Gemini Helium (Low)\n")
    for (const list of [helium, helium.toReversed()]) {
      expect(foldModels(list).models).toEqual([{ id: "gemini-helium", name: "Gemini Helium", variants: ["low", "medium", "high", "xhigh"], former: ["gemini-helium-low", "gemini-helium-medium", "gemini-helium-high", "gemini-helium-xhigh"] }])
      expect(agyModelOf("gemini-helium", list, {})).toBe("gemini-helium")
      expect(agyModelOf("gemini-helium", list, { thinking: { type: "disabled" } })).toBe("gemini-helium")
      expect(agyModelOf("gemini-helium", list, { reasoning_effort: "none" })).toBe("gemini-helium")
      expect(agyModelOf("gemini-helium", list, { reasoning_effort: "medium" })).toBe("gemini-helium-medium")
      expect(agyModelOf("gemini-helium", list, {}, "max")).toBe("gemini-helium-xhigh")
      expect(agyModelOf("gemini-helium", list, {}, "minimal")).toBe("gemini-helium-low")
      expect(agyModelOf("gemini-helium-low", list, {}, "high")).toBe("gemini-helium-low")
    }
  })
  test("one level beside the id without one is its variant when its name says it is a level", () => {
    const one = parseModels("one  One\none-high  One (High)\n")
    expect(foldModels(one).models).toEqual([{ id: "one", name: "One", variants: ["high"], former: ["one-high"] }])
    expect(agyModelOf("one", one, {})).toBe("one")
    expect(agyModelOf("one", one, {}, "low")).toBe("one-high")
    expect(foldModels(parseModels("two  Two\ntwo-max  Two Max\n")).models.map((m) => m.id)).toEqual(["two", "two-max"])
  })
  test("left as agy lists them: one named at another level than its id, levels said twice, Orchestrator", () => {
    expect(foldModels(parseModels("y-high  Y (High)\ny-low  Y (Low)\ny  Y (High)\n")).models.map((m) => m.id)).toEqual(["y-high", "y-low", "y"])
    expect(foldModels(parseModels("y-high  Y (High)\ny-low  Y (Medium)\ny  Y\n")).models.map((m) => m.id)).toEqual(["y-high", "y-low", "y"])
    expect(foldModels(parseModels("orchestrator-x  Orchestrator (X)\norchestrator-x-high  Orchestrator (X) (High)\norchestrator-x-low  Orchestrator (X) (Low)\n")).models).toHaveLength(3)
    // Antigravity's own config names gemini-3.5-flash-low "(Medium)"
    expect(foldModels(parseModels("gemini-3.5-flash-low  Gemini 3.5 Flash (Medium)\ngemini-3.5-flash-high  Gemini 3.5 Flash (High)\n")).models.map((m) => m.id)).toEqual(["gemini-3.5-flash-low", "gemini-3.5-flash-high"])
    expect(foldModels([{ id: "z-low", name: "Z" }, { id: "z-low", name: "Z" }]).models.map((m) => m.id)).toEqual(["z-low", "z-low"])
    // a name without a level is taken by the id's
    expect(foldModels(parseModels("w-high  W\nw-low  W\n")).models).toEqual([{ id: "w", name: "W", variants: ["low", "high"], former: ["w-low", "w-high"] }])
  })
  test("the level asked: magpie's header first, then the body's; thinking off asks the least there is", () => {
    expect(effortOf({ reasoning_effort: "low" }, "high")).toBe("high")
    expect(effortOf({ reasoning_effort: "LOW" })).toBe("low")
    expect(effortOf({ reasoning: { effort: "medium" } })).toBe("medium")
    expect(effortOf({ reasoning_effort: "ultra" })).toBe("max")
    expect(effortOf({ reasoning_effort: "none" })).toBe("minimal")
    expect(effortOf({ thinking: { type: "disabled" } })).toBe("minimal")
    expect(effortOf({ reasoning_effort: "bogus" })).toBe("")
    expect(effortOf({})).toBe("")
    const list = parseModels(AGY_MODELS)
    expect(agyModelOf("claude-opus-5-5", list, { reasoning_effort: "none" })).toBe("claude-opus-5-5-low")
    expect(agyModelOf("claude-opus-5-5", list, {}, "max")).toBe("claude-opus-5-5-high")
  })
  test("with no list kept, or a model it doesn't fold, the model runs as asked", () => {
    expect(agyModelOf("claude-opus-5-5", null, {})).toBe("claude-opus-5-5")
    expect(agyModelOf("mystery", parseModels(AGY_MODELS), {})).toBe("mystery")
    expect(agyModelOf("gemini-3.8-flash-low", parseModels(AGY_MODELS), { reasoning_effort: "high" })).toBe("gemini-3.8-flash-low")
  })
})

describe("disk cleanup: periodic orphan sweep, log pruning, and conversation_summaries.db compaction", () => {
  test("pruneSummaryStore chunks temp-table FTS5 deletes, skips optimize when nothing removed, requires freelist ratio for VACUUM, gates cache JSON on cleanCache, and works off-thread", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-prune-summary-"))
    try {
      const ac = path.join(home, ".gemini", "antigravity-cli")
      fs.mkdirSync(path.join(ac, "conversations"), { recursive: true })
      fs.mkdirSync(path.join(ac, "brain", "on-disk-brain"), { recursive: true })
      fs.mkdirSync(path.join(ac, "cache"), { recursive: true })
      fs.writeFileSync(path.join(ac, "conversations", "on-disk-db.db"), "")

      const dbFile = path.join(ac, "conversation_summaries.db")
      const db = new Database(dbFile)
      db.run("CREATE TABLE conversation_summaries (conversation_id text PRIMARY KEY, title text NOT NULL DEFAULT '', workspace_uris text NOT NULL DEFAULT '[]')")
      db.run("CREATE TABLE conversation_parents (conversation_id TEXT PRIMARY KEY, parent_id TEXT NOT NULL) WITHOUT ROWID")
      db.run("CREATE VIRTUAL TABLE conversations_fts USING fts5(conversation_id UNINDEXED, user_body, agent_body, prefix = '1 2 3')")
      const insSum = db.prepare("INSERT INTO conversation_summaries (conversation_id, title, workspace_uris) VALUES (?, ?, '[]')")
      const insPar = db.prepare("INSERT INTO conversation_parents (conversation_id, parent_id) VALUES (?, ?)")
      const insFts = db.prepare("INSERT INTO conversations_fts (conversation_id, user_body, agent_body) VALUES (?, ?, ?)")
      const rowBody = (prefix, i) => Array.from({ length: 80 }, (_, w) => `${prefix}${i}w${w}`).join(" ")
      const keepIds = ["kept-in-list", "on-disk-db", "on-disk-brain"]
      for (const id of keepIds) {
        insSum.run(id, id)
        insFts.run(id, `user ${id}`, `agent ${id}`)
      }
      const allDead = []
      db.exec("BEGIN")
      for (let i = 0; i < 60; i++) {
        const id = `dead-${i}`
        allDead.push(id)
        insSum.run(id, id)
        insPar.run(id, `parent-${i}`)
        insFts.run(id, rowBody("deaduser", i), rowBody("deadagent", i))
      }
      db.exec("COMMIT")
      // Optimize once up front so the initial DB is clean with 0 free pages
      db.exec("INSERT INTO conversations_fts(conversations_fts) VALUES('optimize')")
      db.exec("VACUUM")
      db.close(true)

      fs.writeFileSync(path.join(ac, "cache", "conversation_metadata.json"), JSON.stringify({
        conversations: { "kept-in-list": { ok: 1 }, "on-disk-db": { ok: 1 }, "dead-0": { ok: 0 } },
      }))
      fs.writeFileSync(path.join(ac, "cache", "last_conversations.json"), JSON.stringify({
        a: "kept-in-list",
        b: "dead-1",
      }))

      // 1) Compact with nothing dead (all ids kept) and dirty=false must skip both FTS5 optimize and VACUUM
      const noop = pruneSummaryStore(home, new Set(["kept-in-list", ...allDead]), { compact: true, dirty: false, cleanCache: false, vacuumMinBytes: 4096 })
      expect(noop).toEqual({ removed: 0, optimized: false, vacuumed: false })

      // 2) Removing a single row (< 25% free pages) runs optimize on compact, but skips VACUUM even with vacuumMinBytes: 0
      const tiny = pruneSummaryStore(home, new Set(["kept-in-list", ...allDead.slice(1)]), { compact: true, cleanCache: false, vacuumMinBytes: 0 })
      expect(tiny.removed).toBe(1)
      expect(tiny.optimized).toBe(true)
      expect(tiny.vacuumed).toBe(false)

      const beforeSize = fs.statSync(dbFile).size
      // 3) Delete remaining dead rows in chunks without compact or cleanCache
      const delOnly = pruneSummaryStore(home, new Set(["kept-in-list"]), { compact: false, cleanCache: false, chunkSize: 25 })
      expect(delOnly.removed).toBe(59)
      expect(delOnly.optimized).toBe(false)
      expect(delOnly.vacuumed).toBe(false)
      // Cache JSONs untouched when cleanCache is false
      expect(Object.keys(JSON.parse(fs.readFileSync(path.join(ac, "cache", "conversation_metadata.json"), "utf8")).conversations)).toContain("dead-0")

      // 4) Compact with dirty=true and >= 25% free pages runs optimize + VACUUM and shrinks the DB
      const compacted = pruneSummaryStore(home, new Set(["kept-in-list"]), { deleteRows: false, compact: true, dirty: true, cleanCache: true, vacuumMinBytes: 4096 })
      const afterSize = fs.statSync(dbFile).size
      expect(compacted.optimized).toBe(true)
      expect(compacted.vacuumed).toBe(true)
      expect(afterSize).toBeLessThan(beforeSize / 2)

      // 5) Off-thread worker prunes dead rows without blocking the event loop
      const db2 = new Database(dbFile)
      db2.run("INSERT INTO conversation_summaries (conversation_id, title, workspace_uris) VALUES ('worker-dead', 'worker-dead', '[]')")
      db2.run("INSERT INTO conversations_fts (conversation_id, user_body, agent_body) VALUES ('worker-dead', 'u', 'a')")
      db2.close(true)
      const workerRes = await pruneSummaryStoreOffThread(home, new Set(["kept-in-list"]), { deleteRows: true, compact: true, cleanCache: false, vacuumMinBytes: 4096 })
      expect(workerRes.removed).toBe(1)
      expect(workerRes.optimized).toBe(true)

      const check = new Database(dbFile)
      expect(check.query("SELECT conversation_id FROM conversation_summaries ORDER BY conversation_id").all().map((r) => r.conversation_id)).toEqual([...keepIds].sort())
      expect(check.query("SELECT conversation_id FROM conversation_parents").all()).toEqual([])
      expect(check.query("SELECT conversation_id FROM conversations_fts ORDER BY conversation_id").all().map((r) => r.conversation_id)).toEqual([...keepIds].sort())
      check.close(true)

      expect(Object.keys(JSON.parse(fs.readFileSync(path.join(ac, "cache", "conversation_metadata.json"), "utf8")).conversations).sort()).toEqual(["kept-in-list", "on-disk-db"])
      expect(JSON.parse(fs.readFileSync(path.join(ac, "cache", "last_conversations.json"), "utf8"))).toEqual({ a: "kept-in-list" })
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })

  test("sweepHome protects other processes' conversations even after saveKept, never starves the timer prune, leaves cache JSON alone on timer ticks, and compacts off-thread", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-sweep-"))
    try {
      const ac = path.join(home, ".gemini", "antigravity-cli")
      const convDir = path.join(ac, "conversations")
      const brainDir = path.join(ac, "brain")
      const logDir = path.join(ac, "log")
      const cacheDir = path.join(ac, "cache")
      fs.mkdirSync(convDir, { recursive: true })
      fs.mkdirSync(brainDir, { recursive: true })
      fs.mkdirSync(logDir, { recursive: true })
      fs.mkdirSync(cacheDir, { recursive: true })

      const now = Date.now()
      const minAgo = (m) => new Date(now - m * 60_000)

      // 1) kept conversation in this process (real SQLite store so takeSnapshot/putBack work; old mtime, must survive)
      const k1db = new Database(path.join(convDir, "kept-1.db"))
      k1db.run("CREATE TABLE t (x INT)")
      k1db.close(true)
      fs.mkdirSync(path.join(brainDir, "kept-1"), { recursive: true })
      fs.writeFileSync(path.join(brainDir, "kept-1", "marker"), "v1")
      fs.utimesSync(path.join(convDir, "kept-1.db"), minAgo(120), minAgo(120))
      fs.utimesSync(path.join(brainDir, "kept-1"), minAgo(120), minAgo(120))

      // 2) conversation kept by ANOTHER process on disk, then overwritten by this process's saveKept (45m old, must survive < 24h)
      fs.writeFileSync(path.join(convDir, "other-proc.db"), "other")
      fs.mkdirSync(path.join(brainDir, "other-proc"), { recursive: true })
      fs.utimesSync(path.join(convDir, "other-proc.db"), minAgo(45), minAgo(45))
      fs.utimesSync(path.join(brainDir, "other-proc"), minAgo(45), minAgo(45))
      fs.writeFileSync(path.join(home, "agy-tui-conversations.json"), JSON.stringify({
        kept: [{ key: "k-other", id: "other-proc", replies: [], at: now - 45 * 60_000 }],
      }))

      // 2b) conversation held by ANOTHER process's parked tool-call turn (never in KEPT_FILE, 45m old < 60m PARK_DEFAULT_MS, must survive)
      fs.writeFileSync(path.join(convDir, "other-parked.db"), "parked")
      fs.mkdirSync(path.join(brainDir, "other-parked"), { recursive: true })
      fs.utimesSync(path.join(convDir, "other-parked.db"), minAgo(45), minAgo(45))
      fs.utimesSync(path.join(brainDir, "other-parked"), minAgo(45), minAgo(45))

      // 2c) ancient conversation from another process (> 24h KEEP_MS, must be deleted)
      fs.writeFileSync(path.join(convDir, "ancient-other.db"), "old")
      fs.mkdirSync(path.join(brainDir, "ancient-other"), { recursive: true })
      fs.utimesSync(path.join(convDir, "ancient-other.db"), minAgo(25 * 60), minAgo(25 * 60))
      fs.utimesSync(path.join(brainDir, "ancient-other"), minAgo(25 * 60), minAgo(25 * 60))

      // 3) stale orphan created by THIS process (in `made`, 45m old > 30m ORPHAN_MS, must be deleted)
      fs.writeFileSync(path.join(convDir, "stale-orphan.db"), "")
      fs.writeFileSync(path.join(convDir, "stale-orphan.db-wal"), "")
      fs.mkdirSync(path.join(brainDir, "stale-orphan"), { recursive: true })
      fs.utimesSync(path.join(convDir, "stale-orphan.db"), minAgo(45), minAgo(45))
      fs.utimesSync(path.join(convDir, "stale-orphan.db-wal"), minAgo(45), minAgo(45))
      fs.utimesSync(path.join(brainDir, "stale-orphan"), minAgo(45), minAgo(45))

      // 4) orphan created by THIS process with old .db but fresh -wal (5m old, must survive)
      fs.writeFileSync(path.join(convDir, "active-wal.db"), "")
      fs.writeFileSync(path.join(convDir, "active-wal.db-wal"), "")
      fs.utimesSync(path.join(convDir, "active-wal.db"), minAgo(90), minAgo(90))
      fs.utimesSync(path.join(convDir, "active-wal.db-wal"), minAgo(5), minAgo(5))

      const mine = new Set(["stale-orphan", "active-wal"])

      // 5) logs: 55 files aged 40m (must ALL survive — parked turns can wait 60m) + 1 file aged 25h (deleted)
      for (let i = 0; i < 55; i++) {
        const f = path.join(logDir, `parked-${String(i).padStart(2, "0")}.log`)
        fs.writeFileSync(f, "log")
        const t = new Date(now - (40 * 60_000 + i * 1000))
        fs.utimesSync(f, t, t)
      }
      const ancientLog = path.join(logDir, "ancient.log")
      fs.writeFileSync(ancientLog, "ancient")
      fs.utimesSync(ancientLog, minAgo(25 * 60), minAgo(25 * 60))

      // 6) summary DB (with FTS5) + both cache JSON files
      const dbFile = path.join(ac, "conversation_summaries.db")
      const db = new Database(dbFile)
      db.run("CREATE TABLE conversation_summaries (conversation_id text PRIMARY KEY, title text NOT NULL DEFAULT '', workspace_uris text NOT NULL DEFAULT '[]')")
      db.run("CREATE VIRTUAL TABLE conversations_fts USING fts5(conversation_id UNINDEXED, user_body, agent_body)")
      for (const id of ["kept-1", "other-proc", "other-parked", "stale-orphan", "ancient-other", "already-gone"]) {
        db.run("INSERT INTO conversation_summaries (conversation_id) VALUES (?)", [id])
        db.run("INSERT INTO conversations_fts (conversation_id, user_body, agent_body) VALUES (?, ?, ?)", [id, id, id])
      }
      db.close(true)
      const metaFile = path.join(cacheDir, "conversation_metadata.json")
      const lastFile = path.join(cacheDir, "last_conversations.json")
      fs.writeFileSync(metaFile, JSON.stringify({ conversations: { "kept-1": {}, "already-gone": {} } }))
      fs.writeFileSync(lastFile, JSON.stringify({ a: "kept-1", b: "already-gone" }))

      // 7) in-flight snapshot restore: stageSnapshot -> periodic sweepHome -> putBack must succeed
      expect(takeSnapshot(home, "kept-1")).toBe(true)
      const stage = stageSnapshot(home, "kept-1")
      expect(stage).not.toBeNull()

      const list = new Map([["k1", { id: "kept-1", replies: [], at: now, lent: true }]])
      // Simulate this process saving its own list over KEPT_FILE, dropping other-proc from disk
      saveKept(home, list)
      expect(JSON.parse(fs.readFileSync(path.join(home, "agy-tui-conversations.json"), "utf8")).kept.map((e) => e.id)).toEqual(["kept-1"])

      // AGY_TUI_KEEP=1 disables cleanup
      withEnv({ AGY_TUI_KEEP: "1" }, () => {
        const skipped = sweepHome(home, list, { now, force: true, fromTimer: true, made: mine })
        expect(skipped).toEqual({ orphans: 0, logs: 0, summaries: 0, optimized: false, vacuumed: false })
        expect(fs.existsSync(path.join(convDir, "stale-orphan.db"))).toBe(true)
      })

      // Request-path sweep (fromTimer: false, init: false): deletes stale-orphan, ancient-other & >24h log,
      // does NOT touch staged snapshot, summary DB, or cache JSON, and protects other-proc & other-parked even after saveKept!
      const reqSweep = sweepHome(home, list, { now, force: true, made: mine })
      expect(reqSweep.orphans).toBe(2)
      expect(reqSweep.logs).toBe(1)
      expect(reqSweep.summaries).toBe(0)
      expect(reqSweep.vacuumed).toBe(false)
      expect(fs.existsSync(stage)).toBe(true)
      putBack(home, "kept-1", stage)
      expect(fs.readFileSync(path.join(brainDir, "kept-1", "marker"), "utf8")).toBe("v1")
      expect(fs.existsSync(path.join(convDir, "other-proc.db"))).toBe(true)
      expect(fs.existsSync(path.join(convDir, "other-parked.db"))).toBe(true)
      expect(fs.existsSync(path.join(convDir, "ancient-other.db"))).toBe(false)
      expect(fs.existsSync(path.join(convDir, "stale-orphan.db"))).toBe(false)
      expect(fs.existsSync(path.join(convDir, "active-wal.db"))).toBe(true)
      expect(fs.existsSync(ancientLog)).toBe(false)
      expect(fs.readdirSync(logDir)).toHaveLength(55)
      // cache JSONs still untouched during non-init sweep
      expect(Object.keys(JSON.parse(fs.readFileSync(metaFile, "utf8")).conversations)).toContain("already-gone")
      expect(JSON.parse(fs.readFileSync(lastFile, "utf8"))).toHaveProperty("b", "already-gone")

      // Timer sweep right after a request sweep (30s later, well inside SWEEP_INTERVAL_MS) MUST NOT be starved!
      const firstTimer = sweepHome(home, list, { now: now + 30_000, fromTimer: true, made: mine, vacuumMinBytes: 4096 })
      expect(firstTimer).not.toBeNull()
      expect(firstTimer.summaries).toBe(3)
      expect(firstTimer.optimized).toBe(true)
      // Timer sweep MUST leave BOTH cache JSON files alone (only init touches them)
      expect(Object.keys(JSON.parse(fs.readFileSync(metaFile, "utf8")).conversations)).toContain("already-gone")
      expect(JSON.parse(fs.readFileSync(lastFile, "utf8"))).toHaveProperty("b", "already-gone")

      // Timer has its own 10-min clock: 5 min after previous timer tick returns null,
      // even while a request sweep 10m+30s after the first request sweep runs fine.
      expect(sweepHome(home, list, { now: now + 5 * 60_000, fromTimer: true, made: mine })).toBeNull()
      const secondReq = sweepHome(home, list, { now: now + 10 * 60_000 + 10_000, made: mine })
      expect(secondReq).not.toBeNull()
      // Timer tick 25s after secondReq (and 10m+5s after firstTimer) runs and prunes newly dead rows
      const db2 = new Database(dbFile)
      for (let i = 0; i < 40; i++) {
        db2.run("INSERT INTO conversation_summaries (conversation_id, title) VALUES (?, ?)", [`later-${i}`, "x".repeat(500)])
        db2.run("INSERT INTO conversations_fts (conversation_id, user_body, agent_body) VALUES (?, ?, ?)", [`later-${i}`, "x".repeat(500), "y".repeat(500)])
      }
      db2.close(true)
      const secondTimer = sweepHome(home, list, { now: now + 10 * 60_000 + 35_000, fromTimer: true, made: mine, vacuumMinBytes: 4096 })
      expect(secondTimer).not.toBeNull()
      expect(secondTimer.summaries).toBe(40)
      expect(secondTimer.optimized).toBe(false)
      expect(secondTimer.vacuumed).toBe(false)

      // After 24h, timer sweep sees summaryDirty from the 40 deletes and runs off-thread optimize + VACUUM
      const nextDayTimer = sweepHome(home, list, { now: now + 25 * 3600_000, fromTimer: true, offThread: true, made: mine, vacuumMinBytes: 4096 })
      expect(nextDayTimer.pruning).toBeDefined()
      const nextDayRes = await nextDayTimer.pruning
      expect(nextDayRes.optimized).toBe(true)
      expect(nextDayRes.vacuumed).toBe(true)

      // Another 24h later with 0 deletes in the interim: compact skips both optimize and VACUUM
      const idleDayTimer = sweepHome(home, list, { now: now + 50 * 3600_000, fromTimer: true, made: mine, vacuumMinBytes: 4096 })
      expect(idleDayTimer.optimized).toBe(false)
      expect(idleDayTimer.vacuumed).toBe(false)

      // Init sweep cleans both cache JSONs
      sweepHome(home, list, { now: now + 50 * 3600_000 + 60_000, force: true, init: true, made: mine })
      expect(Object.keys(JSON.parse(fs.readFileSync(metaFile, "utf8")).conversations)).toEqual(["kept-1"])
      expect(JSON.parse(fs.readFileSync(lastFile, "utf8"))).toEqual({ a: "kept-1" })
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })

  test("dropKept defers forget while a conversation is held and deletes it once the last hold releases (pendingForget)", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-pending-forget-"))
    try {
      const ac = path.join(home, ".gemini", "antigravity-cli")
      const convDir = path.join(ac, "conversations")
      const brainDir = path.join(ac, "brain")
      fs.mkdirSync(convDir, { recursive: true })
      fs.mkdirSync(brainDir, { recursive: true })

      const makeConv = (id) => {
        fs.writeFileSync(path.join(convDir, `${id}.db`), "db")
        fs.mkdirSync(path.join(brainDir, id), { recursive: true })
        fs.writeFileSync(path.join(brainDir, id, "note"), id)
      }

      // Case 1: dropped while held -> stays on disk until both holds release, then deleted
      makeConv("held-conv")
      const list = new Map()
      const r1 = hold("held-conv")
      const r2 = hold("held-conv")
      await dropKept(home, list, { id: "held-conv", replies: [], at: Date.now() })
      expect(fs.existsSync(path.join(brainDir, "held-conv"))).toBe(true)
      expect(fs.existsSync(path.join(convDir, "held-conv.db"))).toBe(true)

      r1()
      expect(fs.existsSync(path.join(brainDir, "held-conv"))).toBe(true)
      expect(fs.existsSync(path.join(convDir, "held-conv.db"))).toBe(true)

      r2()
      expect(fs.existsSync(path.join(brainDir, "held-conv"))).toBe(false)
      expect(fs.existsSync(path.join(convDir, "held-conv.db"))).toBe(false)
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })
})

// CNYellowMaster on X: what agy 1.6.1 draws and logs when it runs another
// model than the --model it was started with, as agy wrote it (tried
// against a fake Gemini, no account), and what it writes when it runs the
// one asked
describe("a model agy swapped", () => {
  const HEAD = (n) => `W1219 19:45:30.18682${n}     455 model_config_manager.go:107] `
  const SETTLED = (label) => `I1219 19:45:30.186857     455 model_config_manager.go:410] Propagating selected model override to backend: label="${label}"`

  test("agy's notice above its prompt, wrapped as drawn, names the model asked and the one run", () => {
    const screen = 'agy\n  ⎿  model claude-opus-4-6 is not recognized as a known model or custom model in\n     settings. Using "Gemini 3.1 Pro (Low)" instead.\n────\n>\n────\n  ? for shortcuts'
    expect(modelSwapOf(screen, "", "")).toMatchObject({ asked: "claude-opus-4-6", used: "Gemini 3.1 Pro (Low)" })
  })

  test("the log's unresolved model flag, and its plan's static or inherited model unavailable, are a swap", () => {
    const flag = `${HEAD(8)}Failed to resolve model flag claude-opus-4-6: model claude-opus-4-6 is not recognized as a known model or custom model in settings\n${SETTLED("Gemini 3.1 Pro (Low)")}`
    expect(modelSwapOf("", flag, "Claude Opus 4.6")).toMatchObject({ asked: "claude-opus-4-6", used: "Gemini 3.1 Pro (Low)" })
    // no list kept, so no name known: the warning is taken as it is
    expect(modelSwapOf("", flag, "")).toMatchObject({ asked: "claude-opus-4-6" })
    for (const kind of ["Static", "Inherited"]) {
      const log = `${HEAD(1)}${kind} model claude-opus-4-6-thinking is unavailable; falling back to default model gemini-3.8-flash-high`
      expect(modelSwapOf("", log, "Claude Opus 4.6 (Thinking)")).toMatchObject({ asked: "claude-opus-4-6-thinking", used: "gemini-3.8-flash-high" })
    }
  })

  test("the early override line agy logs for every model, and a warning the model asked then settles past, are not a swap", () => {
    const early = "E1219 19:46:13.871212       1 common.go:373] failed to apply model override: failed to resolve model: model gemini-4-neon-high is not recognized as a known model or custom model in settings"
    expect(modelSwapOf("", `${early}\n${SETTLED("Gemini 4 Neon (High)")}`, "Gemini 4 Neon (High)")).toBeNull()
    const flag = `${HEAD(8)}Failed to resolve model flag gemini-4-neon-high: retrying\n${SETTLED("Gemini 4 Neon  (High)")}`
    expect(modelSwapOf("", flag, "gemini 4 neon (high)")).toBeNull()
  })

  test("plugins#2926: with no list kept, the label agy settles on is matched to the id asked by its words", () => {
    const flag = `${HEAD(8)}Failed to resolve model flag gemini-4-neon-high: retrying\n`
    for (const label of ["Gemini 4 Neon (High)", "Gemini Neon (High)"]) expect(modelSwapOf("", flag + SETTLED(label), "")).toBeNull()
    for (const label of ["Gemini 4 Neon (Low)", "Gemini 3.1 Pro (High)"]) expect(modelSwapOf("", flag + SETTLED(label), "")).toMatchObject({ used: label })
    expect(namesModel("Claude Opus 4.6 (Thinking)", "claude-opus-4-6-thinking")).toBe(true)
    expect(namesModel("", "gemini-4-neon-high")).toBe(false)
  })

  // plugins#2926: a model flag agy could not resolve, with no model it
  // settled on after it, is agy's own trouble at the start of the turn (it
  // had not the account's models): the account does serve the model
  test("plugins#2926: a model flag agy could not resolve, with no model it settled on, is agy's own trouble, not a model this account doesn't have", () => {
    // agy's fetch of the account's models failed: it had no models, so it
    // resolved no flag
    expect(modelSwapOf("", TRANSIENT_FLAG_LOG, "")).toMatchObject({ asked: "gemini-4-neon-high", transient: true })
    // the account's own list names the model: it does serve it
    expect(modelSwapOf("", TRANSIENT_FLAG_LOG, "Gemini 4 Neon (High)", true)).toMatchObject({ asked: "gemini-4-neon-high", transient: true })
    // agy's log says its fetch of the account's models failed
    expect(modelFetchFailed(TRANSIENT_FLAG_LOG)).toBe(true)
    // a model agy settled on another one for is a swap all the same
    const genuine = `${HEAD(8)}Failed to resolve model flag claude-opus-4-6: model claude-opus-4-6 is not recognized as a known model or custom model in settings\n${SETTLED("Gemini 3.1 Pro (Low)")}`
    expect(modelFetchFailed(genuine)).toBe(false)
    expect(modelSwapOf("", genuine, "Claude Opus 4.6")).toMatchObject({ asked: "claude-opus-4-6", used: "Gemini 3.1 Pro (Low)" })
    expect(modelSwapOf("", genuine, "Claude Opus 4.6")).not.toHaveProperty("transient")
    // the plan's own model unavailable is a swap too
    expect(modelSwapOf("", `${HEAD(1)}Static model claude-opus-4-6-thinking is unavailable; falling back to default model gemini-3.8-flash-high`, "Claude Opus 4.6 (Thinking)", true)).not.toHaveProperty("transient")
    // and so is agy's own notice of the model it runs instead
    expect(modelSwapOf('agy\n  ⎿  model claude-opus-4-6 is not recognized as a known model or custom model in settings. Using "Gemini 3.1 Pro (Low)" instead.', TRANSIENT_FLAG_LOG, "Gemini 4 Neon (High)", true)).not.toHaveProperty("transient")
    // the failure of such a turn is a retryable one, and never the words
    // that rest the account for the model
    const failure = modelFailureOf("gemini-4-neon-high", modelSwapOf("", TRANSIENT_FLAG_LOG, ""))
    expect(failure.status).toBe(503)
    expect(failure.kind).toBe("api_error")
    expect(failure.message).not.toMatch(/not available/i)
    // a model this account really doesn't serve is still the 400 that
    // rests it for the model
    const unserved = modelFailureOf("claude-opus-4-6", modelSwapOf("", genuine, "Claude Opus 4.6"))
    expect(unserved.status).toBe(400)
    expect(unserved.kind).toBe("invalid_request_error")
    expect(unserved.message).toContain("model claude-opus-4-6 is not available to this agy account")
  })

  test("words that quote agy's, in the chat on the screen or in a logged message, are not agy's", () => {
    const quoted = 'Static model x is unavailable; falling back to default model y. model a is not recognized as a known model or custom model in settings. Using "b" instead'
    expect(modelSwapOf(`> ${quoted}`, `I1219 10:00:00.000001 9 chat.go:1] user said: ${quoted}\nFailed to resolve model flag z: no`, "")).toBeNull()
  })

  test("a model the kept list doesn't name is ruled out; one it names, or no list kept, is left to agy", () => {
    const kept = { list: [{ id: "gemini-3.1-pro-low", name: "Gemini 3.1 Pro (Low)" }] }
    expect(unlistedModel("claude-opus-4-6", kept)).toContain("agy models")
    expect(unlistedModel("gemini-3.1-pro-low", kept)).toBe("")
    expect(unlistedModel("claude-opus-4-6", null)).toBe("")
    expect(unlistedModel("claude-opus-4-6", { list: [] })).toBe("")
    expect(unlistedModel("", kept)).toBe("")
    const failure = modelUnserved("claude-opus-4-6", "why")
    expect(failure.status).toBe(400)
    expect(failure.kind).toBe("invalid_request_error")
  })
})

// tui-helper starts as the small program magpie writes for it while that
// is there, and as magpie itself when it isn't (an older magpie, or the
// temporary folder cleaned since magpie named it)
test("the helper is magpie's small program while it is there", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-helper-"))
  const small = path.join(dir, "magpie")
  const env = { MAGPIE_EXE: "/Applications/magpie.app/Contents/MacOS/magpie", MAGPIE_HELPER_EXE: small }
  expect(magpieHelper(env)).toBe(env.MAGPIE_EXE)
  fs.writeFileSync(small, "")
  expect(magpieHelper(env)).toBe(small)
  expect(magpieHelper({ MAGPIE_EXE: env.MAGPIE_EXE })).toBe(env.MAGPIE_EXE)
  expect(magpieHelper({})).toBeUndefined()
  fs.rmSync(dir, { recursive: true, force: true })
})
