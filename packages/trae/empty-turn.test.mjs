// plugins#2961: a stream is committed the moment its Response is made, so an
// error can only go in-band after that and no host can retry the turn. Trae's
// agent task can stream reasoning and then end with nothing said, which is what
// the report hit, so that path holds its turn until it has text or a call.
import "./nonet.mjs"
import { expect, test } from "bun:test"
import { _internal } from "./index.mjs"

const site = _internal.SITES["trae-cn"]
async function* events(list) {
  for (const event of list) yield event
}
// the agent-v3 path's own call shape: commitAtFirstWord
const v3 = (list) => _internal.openai({ model: "deepseek-v4.1-flash", stream: true }, events(list), null, site, 0, 0, null, { commitAtFirstWord: true })
const chat = (list) => _internal.openai({ model: "deepseek-v4.1-flash", stream: true }, events(list), null, site, 0, 0, null)

test("an agent-v3 turn that ends having said nothing is a failed request, not a started stream (#2961)", async () => {
  // the report's turn: reasoning streamed, then the task ended unfinished
  const reasoned = await v3([
    { reasoning: "thinking about it" },
    { error: "Trae's agent task ended its turn unfinished, with nothing said" },
  ])
  expect(reasoned.status).toBe(502)
  const said = await reasoned.text()
  expect(said).toContain("nothing said")
  expect(said).not.toContain("chat.completion.chunk")

  // an error before anything at all
  expect((await v3([{ error: "Trae's agent task answered nothing" }])).status).toBe(502)

  // a turn that ends without text, thinking or a call
  const silent = await v3([{ finish: "stop" }])
  expect(silent.status).toBe(502)
  expect(await silent.text()).toContain("said nothing")
})

test("an agent-v3 turn that says something still streams, and its thinking reaches the client (#2961)", async () => {
  const res = await v3([{ reasoning: "hm" }, { text: "hello" }, { finish: "stop" }])
  expect(res.status).toBe(200)
  const body = await res.text()
  expect(body).toContain("chat.completion.chunk")
  expect(body).toContain("hm")
  expect(body).toContain("hello")
  expect(body).toContain("[DONE]")
})

test("an agent-v3 turn whose first word is a call streams too (#2961)", async () => {
  const res = await v3([{ call: { id: "call_1", name: "run_code", arguments: "{}" } }, { finish: "tool_calls" }])
  expect(res.status).toBe(200)
  expect(await res.text()).toContain("run_code")
})

test("the chat path keeps its error in the stream, as its own rounds tests pin (#2961)", async () => {
  const res = await chat([{ reasoning: "hm" }, { error: "the next ask failed: busy" }])
  expect(res.status).toBe(200)
  const body = await res.text()
  expect(body).toContain("the next ask failed: busy")
  expect(body).toContain("[DONE]")
})
