// Claude Code's billing line never reaches amr-link (#1782, as kiro's
// #1774). Claude Code 2.1.327 with a first-party base URL (or
// _CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL), and earlier versions with any
// base URL (magpie #1600, 2.1.114), open the system with a line whose cch,
// cc_prompt_id and cc_turn_index change every turn. magpie hands it on to a
// Claude model (claude-haiku-5.5 here), on Responses where it is declared or
// on Anthropic's messages as Claude Code sent it, and the plugin sent it on
// at the head of the instructions, so every turn's request differed from its
// first characters on and a prefix cache could not match.
import { afterEach, expect, test } from "bun:test"
import { _internal } from "./index.mjs"

const real = globalThis.fetch
afterEach(() => {
  globalThis.fetch = real
})

// the lines of two turns of one Claude Code 2.1.327 -p session, as sent
// (kiro's billing-line.test.mjs)
const LINES = [
  "x-anthropic-billing-header: cc_version=2.1.327.07e; cc_entrypoint=sdk-cli; cch=272b3; cc_prompt_id=23a95644-0b75-48a5-a2a6-40a92d93e453; cc_turn_origin=sdk; cc_prompt_index=0; cc_turn_index=1;",
  "x-anthropic-billing-header: cc_version=2.1.327.07e; cc_entrypoint=sdk-cli; cch=5b041; cc_prompt_id=e36ce7fa-db48-4fda-afda-157fb2cf22a3; cc_turn_origin=sdk; cc_prompt_index=0; cc_turn_index=2;",
]
const EPH = { type: "ephemeral" }
const system = (line) => [
  { type: "text", text: line },
  { type: "text", text: "You are a Claude agent, built on Anthropic's Claude Agent SDK.", cache_control: EPH },
  { type: "text", text: "\nYou are an agent working with the user toward their goals …", cache_control: EPH },
]
const messages = (line, model = "claude-haiku-5.5") => ({ model, max_tokens: 64000, stream: true, system: system(line), messages: [{ role: "user", content: "What is the capital of France?" }] })

// send asks the plugin's fetch at path with body, and gives back what
// reached amr-link
async function send(path, body) {
  const sent = []
  globalThis.fetch = async (input, init = {}) => {
    sent.push({ url: String(input instanceof Request ? input.url : input), body: init.body ?? (input instanceof Request ? await input.text() : undefined), key: new Headers(init.headers).get("x-api-key") })
    return Response.json({})
  }
  await _internal.signFor("sk-amr-b")("https://amr-link.open-design.ai/v1" + path, { method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) })
  expect(sent.length).toBe(1)
  return sent[0]
}

test("on Anthropic's messages, the next turn's instructions are this turn's, word for word", async () => {
  const a = JSON.parse((await send("/messages", messages(LINES[0]))).body)
  const b = JSON.parse((await send("/messages", messages(LINES[1]))).body)
  expect(JSON.stringify(b.system)).toBe(JSON.stringify(a.system))
  expect(JSON.stringify(a)).not.toContain("x-anthropic-billing-header")
  // the instructions' marks stay where they were
  expect(a.system).toEqual(system(LINES[0]).slice(1))
})

test("a request as a Request goes the same way, signed as before", async () => {
  const sent = []
  globalThis.fetch = async (input, init = {}) => {
    sent.push({ input, body: init.body, method: init.method, key: new Headers(init.headers).get("x-api-key") })
    return Response.json({})
  }
  const req = new Request("https://amr-link.open-design.ai/v1/messages", { method: "POST", body: JSON.stringify(messages(LINES[0])) })
  await _internal.signFor("sk-amr-b")(req)
  expect(sent[0].method).toBe("POST")
  expect(sent[0].key).toBe("sk-amr-b")
  expect(sent[0].body).not.toContain("x-anthropic-billing-header")
  expect(JSON.parse(sent[0].body).system).toEqual(system(LINES[0]).slice(1))
})

test("the line goes, and only the line, as a block or a string, before other text or alone", async () => {
  for (const s of [LINES[0], [{ type: "text", text: LINES[0] }], [{ type: "text", text: LINES[0] + "\nKeep it short." }], LINES[0] + "\nKeep it short."]) {
    const out = JSON.parse((await send("/messages", { model: "claude-haiku-5.5", system: s, messages: [{ role: "user", content: "hi" }] })).body)
    expect(JSON.stringify(out)).not.toContain("cch=")
    const text = typeof out.system === "string" ? out.system : out.system?.map((b) => b.text).join("")
    expect(text ?? "").toBe(JSON.stringify(s).includes("Keep it short.") ? "Keep it short." : "")
  }
  // a mention of it anywhere but the head of a block is the caller's text
  const quoted = "Explain this header:\nx-anthropic-billing-header: cc_version=1;"
  const body = JSON.stringify({ model: "claude-haiku-5.5", system: quoted, messages: [{ role: "user", content: "hi" }] })
  expect((await send("/messages", body)).body).toBe(body)
})

test("on chat completions and Responses too", async () => {
  const chat = (line) => ({ model: "claude-haiku-5.5", messages: [{ role: "system", content: line + "\nYou are a Claude agent." }, { role: "user", content: "hi" }] })
  const [c1, c2] = [JSON.parse((await send("/chat/completions", chat(LINES[0]))).body), JSON.parse((await send("/chat/completions", chat(LINES[1]))).body)]
  expect(c1.messages).toEqual([{ role: "system", content: "You are a Claude agent." }, { role: "user", content: "hi" }])
  expect(c2).toEqual(c1)
  const resp = (line) => ({ model: "claude-haiku-5.5", instructions: line + "\nYou are a Claude agent.", input: [{ role: "developer", content: [{ type: "input_text", text: line }] }, { role: "user", content: "hi" }] })
  const [r1, r2] = [JSON.parse((await send("/responses", resp(LINES[0]))).body), JSON.parse((await send("/responses", resp(LINES[1]))).body)]
  expect(r1).toEqual({ model: "claude-haiku-5.5", instructions: "You are a Claude agent.", input: [{ role: "user", content: "hi" }] })
  expect(r2).toEqual(r1)
})

test("a request without the line goes byte for byte", async () => {
  const body = JSON.stringify({ model: "claude-haiku-5.5", system: system("").slice(1), messages: [{ role: "user", content: "hi" }] })
  expect((await send("/messages", body)).body).toBe(body)
})
