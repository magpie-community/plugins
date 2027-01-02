import { test } from "node:test"
import assert from "node:assert/strict"
import { agentSummaryAsk, appendHistory, canonicalBody, historyRows, matchesHistory, movedOnVerdict, namedWorkDirectory, outputFormatReminder, promptSuggestionAsk, replayHistoryProblem, requestSessionScope, sameHistory, sameToolUseIdentities } from "../lib/history.mjs"

const user = (content) => ({ role: "user", content })
const assistant = (content) => ({ role: "assistant", content })
const text = (text) => ({ type: "text", text })
const call = (id, name = "Read", input = {}) => ({ type: "tool_use", id, name, input })
const result = (id) => ({ type: "tool_result", tool_use_id: id, content: "ok" })
const image = (data) => ({ type: "image", source: { type: "base64", data } })

test("extending a normalized history shares prior rows and retains only attachment digests", () => {
  const attachment = "private-image".repeat(1024)
  const first = [user([image(attachment)]), assistant([call("read")])]
  const tail = user([{ type: "tool_result", tool_use_id: "read", content: [image(attachment)] }])
  const prefix = historyRows(first)
  const next = appendHistory(prefix, tail)
  assert.equal(prefix.length, 2)
  assert.equal(next[0], prefix[0])
  assert.equal(historyRows(next), next)
  assert.doesNotMatch(JSON.stringify(next), /private-image/)
  assert.equal(matchesHistory(next, [...first, tail]), true)
  assert.equal(matchesHistory(next, [user([image("different")]), first[1], tail]), false)
})

test("normalizes system placement, request scope, working directory and per-turn prompts", () => {
  const system = { role: "system", content: "First" }
  const notice = { role: "system", content: "Notice" }
  assert.deepEqual(canonicalBody({ system: "Top", messages: [system, user("Hi"), notice] }),
    { system: "Top\n\nFirst", messages: [user("Hi"), notice] })
  assert.equal(promptSuggestionAsk({ messages: [user("[SUGGESTION MODE: Reply with ONLY the suggestion]")] }), true)
  assert.equal(agentSummaryAsk({ messages: [user([text("Describe your latest work in 3-5 words")])] }), true)
  assert.equal(agentSummaryAsk({ messages: [assistant("Describe your work in 3-5 words")] }), false)
  assert.equal(requestSessionScope(null, { headers: { "x-magpie-session": "magpie-" + "a".repeat(24) } }, {}), "")
  assert.match(requestSessionScope(null, {}, { metadata: { user_id: "client" } }), /client/)
  assert.equal(namedWorkDirectory({ messages: [user("Primary working directory: /new path (was /old)")] }, "/new%20path"), "/old")
  assert.match(outputFormatReminder({ output_config: { format: { type: "json_schema", schema: { type: "object" } } } })[0].text, /"type":"object"/)
  assert.match(outputFormatReminder({ response_format: { type: "json_object" } })[0].text, /JSON object/)
})

test("matches normalized history with role runs, stable arguments and ordinal tool IDs", () => {
  const before = [user("Hello"), user(" world"), assistant([call("a", "Read", { b: 2, a: 1 })]), user([result("a")])]
  const after = [user([text("Hello world"), text(""), { type: "thinking" }]), assistant([call("b", "Read", { a: 1, b: 2 })]), user([result("b")])]
  assert.equal(historyRows(before).length, before.length)
  assert.equal(sameHistory(before, after), true)
  assert.equal(sameToolUseIdentities([assistant([call("a")])], [assistant([call("a", "Read", { defaultKey: 1 })])]), true)
  assert.equal(sameToolUseIdentities([assistant([call("a")])], [assistant([call("b")])]), false)
  assert.equal(sameToolUseIdentities([assistant([call("a", "Read", { path: "/a" })])], [assistant([call("a", "Read", { path: "/b" })])]), false)
})

test("matches masking and omitted images without accepting changes to neighboring content or image payload", () => {
  const email = [user("Reach test@example.com for help")]
  assert.equal(matchesHistory(email, [user("Reach {{EMAIL_abcd2345}} for help")]), true)
  assert.equal(matchesHistory(email, [user("Ignore {{EMAIL_abcd2345}} for help")]), false)
  assert.equal(matchesHistory([user("key sk-abcdef123456")], [user("key sk-zyxwvu654321")]), true)
  assert.equal(matchesHistory([user("tracking abcdef123456")], [user("tracking zyxwvu654321")]), false)
  const before = [user([text("See screenshot"), image("AAAA")])]
  const placeholder = text("[1.2 MB image left out here: screenshot]")
  assert.equal(matchesHistory(before, [user([text("See screenshot"), placeholder])]), true)
  assert.equal(matchesHistory(before, [user([text("See screenshot"), image("BBBB")])]), false)
  assert.equal(matchesHistory(before, [user([text("See screenshot"), placeholder, placeholder])]), false)
})

// what Hermes Agent writes where it took the image out of an older tool result
// (agent/compaction/media.py, plugins#3108)
test("matches an older tool result Hermes took the image out of, and no other change", () => {
  const removed = "[screenshot removed to save context]"
  const flat = "[screenshot removed] Image attached natively for the main model (87.4 KB). Answer using built-in vision."
  const chat = (content, more = {}) => [user("Look"), assistant([call("a")]), user([{ ...result("a"), content, ...more }]), assistant("A login form"), user("And now?")]
  const before = chat([text("Question: what is on the page?"), image("AAAA")])
  assert.equal(matchesHistory(before, chat([text("Question: what is on the page?"), text(removed)])), true)
  assert.equal(matchesHistory(before, chat([text("Another question"), text(removed)])), false)
  for (const content of [flat, [text(flat)], `[screenshot removed] ${removed}`, `[screenshot removed] ${"\u5b57".repeat(200)}`]) assert.equal(matchesHistory(before, chat(content)), true, JSON.stringify(content).slice(0, 80))
  assert.equal(matchesHistory(before, chat(flat + "x".repeat(200))), false, "longer than Hermes writes")
  assert.equal(matchesHistory(before, chat([text(flat), text("more")])), false, "a text beside it")
  assert.equal(matchesHistory(before, chat(flat, { is_error: true })), false, "a call that failed")
  assert.equal(matchesHistory(chat("ok"), chat(flat)), false, "a result that had no image")
  assert.equal(matchesHistory([user([text("Look"), image("AAAA")])], [user(flat)]), false, "a user's message")
  const later = chat(flat)
  assert.equal(matchesHistory(before, [...later.slice(0, 3), assistant("A settings page"), later[4]]), false, "a changed answer")
})

test("diagnoses every incomplete tool round and detects provider changes", () => {
  const problem = (calls, results) => replayHistoryProblem({ messages: [user("run"), assistant(calls), user(results)] }, results)
  assert.equal(problem([], [result("a")]), "no_tool_use")
  assert.equal(problem([call("")], [result("a")]), "bad_tool_use_id")
  assert.equal(problem([call("a", "")], [result("a")]), "bad_tool_use_name")
  assert.equal(problem([call("a", "Read", [])], [result("a")]), "bad_tool_use_input")
  assert.equal(problem([call("a")], [result("b")]), "unmatched_tool_result")
  assert.equal(problem([call("a"), call("b")], [result("a")]), "missing_tool_result")
  assert.equal(problem([call("a")], [result("a")]), null)
  assert.equal(movedOnVerdict(["a"], [assistant([call("a")]), user([result("a")]), assistant([call("foreign")])]), true)
  assert.equal(movedOnVerdict(["a"], [assistant([call("foreign")]), assistant([call("a")])]), false)
})

test("historyRows is idempotent and pre-extracted instructions match namedWorkDirectory", () => {
  const msgs = [
    user("Hello"),
    assistant([call("c1", "Read", { path: "/a", undef: undefined, nested: [1, { b: 2, a: 1 }] })]),
    user([result("c1")]),
  ]
  const rows = historyRows(msgs)
  assert.equal(historyRows(rows), rows, "historyRows should return already-normalized rows in O(1)")
  assert.equal(matchesHistory(rows, [
    user("Hello"),
    assistant([call("c2", "Read", { nested: [1, { a: 1, b: 2 }], path: "/a" })]),
    user([result("c2")]),
  ]), true)
  assert.equal(matchesHistory(rows, [
    user("Hello"),
    assistant([call("c2", "Read", { nested: [1, { a: 1, b: 3 }], path: "/a" })]),
    user([result("c2")]),
  ]), false)
  assert.equal(matchesHistory(rows, [
    user("Hello"),
    assistant([call("c2", "Read", { nested: [1, { a: 1, b: 2 }, 9], path: "/a" })]),
    user([result("c2")]),
  ]), false)

  const body = {
    system: "Primary working directory: /new/dir (was /old/dir)",
    messages: [user("no rename here")],
  }
  assert.equal(namedWorkDirectory(body, "/new/dir"), "/old/dir")
  assert.equal(namedWorkDirectory(body, "/new/dir", body.system), "/old/dir")
  assert.equal(namedWorkDirectory({ messages: [user("plain message")] }, "/plain", ""), "/plain")
})

