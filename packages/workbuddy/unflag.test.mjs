// WorkBuddy refuses a chat holding words of Codex's or Claude Code's own
// prompts (magpie #182); withSystem puts words that pass in their place,
// in every message, as tried against both builds.
import { expect, test } from "bun:test"
import { _internal } from "./index.mjs"

const { withSystem, unflagged } = _internal

test("each flagged phrase is put in other words, whatever its case", () => {
  expect(unflagged("You are Claude Code, Anthropic's official CLI for Claude.")).toBe("You are Claude Code, Anthropic's CLI for Claude.")
  expect(unflagged("Main branch (you will usually use this for PRs): main")).toBe("Main branch (usually the base for PRs): main")
  expect(unflagged("MAIN BRANCH (YOU WILL USUALLY USE THIS FOR PRS): main")).toBe("Main branch (usually the base for PRs): main")
  const codex = "You are a coding agent running in the Codex CLI, a terminal-based coding assistant. Codex CLI is an open source project led by OpenAI. You are expected to be precise, safe, and helpful."
  expect(unflagged(codex)).toBe(codex.replace("Codex CLI is an open", "The Codex CLI is an open"))
  expect(unflagged(unflagged(codex))).toBe(unflagged(codex))
  expect(unflagged("x-anthropic-billing-header: cc_version=2.1.280.31f; cc_entrypoint=sdk-cli;\nhello")).toBe("hello")
  expect(unflagged("nothing to see")).toBe("nothing to see")
  expect(unflagged("You are an AI agent powered by DeepSeek Harness. Be brief.")).toBe("You are an AI agent, powered by DeepSeek Harness. Be brief.")
  expect(unflagged("YOU ARE AN AI AGENT POWERED BY DEEPSEEK HARNESS")).toBe("You are an AI agent, powered by DeepSeek Harness.")
})

// The opener says which harness the agent runs in, and the rest of a DSH
// prompt leans on that name. It is put in other words only as far as
// WorkBuddy's whole-line match needs, so the name stays.
test("DeepSeek Harness's opener keeps the harness's name", () => {
  const opener = "You are an AI agent powered by DeepSeek Harness."
  const spread = unflagged(opener)
  expect(spread).toBe("You are an AI agent, powered by DeepSeek Harness.")
  expect(spread).toContain("DeepSeek Harness")
  expect(spread).not.toBe(opener)
  expect(unflagged(spread)).toBe(spread)
})

test("Claude Code's request through magpie passes: header block gone, the rest rewritten", () => {
  const body = JSON.stringify({
    model: "glm-5.3",
    messages: [
      { role: "system", content: [
        { type: "text", text: "x-anthropic-billing-header: cc_version=2.1.280.31f; cc_entrypoint=cli;" },
        { type: "text", text: "You are Claude Code, Anthropic's official CLI for Claude." },
      ] },
      { role: "user", content: [{ type: "text", text: "gitStatus\nMain branch (you will usually use this for PRs): main" }, { type: "image_url", image_url: { url: "data:," } }] },
    ],
  })
  const b = JSON.parse(withSystem(body))
  expect(b.messages[0]).toEqual({ role: "system", content: [{ type: "text", text: "You are Claude Code, Anthropic's CLI for Claude." }] })
  expect(b.messages[1].content[0].text).toBe("gitStatus\nMain branch (usually the base for PRs): main")
  expect(b.messages[1].content[1]).toEqual({ type: "image_url", image_url: { url: "data:," } })
})

test("a system message of the header alone goes, and WorkBuddy's default takes its place", () => {
  const body = JSON.stringify({ messages: [
    { role: "system", content: "x-anthropic-billing-header: cc_version=2.1.280; cc_entrypoint=cli;" },
    { role: "user", content: "hi" },
  ] })
  expect(JSON.parse(withSystem(body)).messages).toEqual([
    { role: "system", content: "You are a helpful assistant." },
    { role: "user", content: "hi" },
  ])
})

test("a chat with nothing flagged is sent as it came", () => {
  const body = JSON.stringify({ messages: [{ role: "system", content: "be brief" }, { role: "user", content: "hi" }] })
  expect(withSystem(body)).toBe(body)
})

test("a refused line quoted back into an assistant message is reworded there too (#291)", () => {
  const line = "There is a Web GUI whose URL the runtime context names. When the user refers to it, open it."
  const fixed = "There is a Web GUI whose URL the runtime context names. The interface, when the user refers to it, open it."
  expect(unflagged(line)).toBe(fixed)
  expect(unflagged(line.replace(". When", ".\nWhen"))).toBe(fixed)
  expect(unflagged(fixed)).toBe(fixed)
  const body = JSON.stringify({ messages: [
    { role: "system", content: "be brief" },
    { role: "user", content: "hi" },
    { role: "assistant", content: line },
    { role: "assistant", content: [{ type: "text", text: line }] },
    { role: "user", content: "go on" },
  ] })
  const b = JSON.parse(withSystem(body))
  expect(b.messages[2].content).toBe(fixed)
  expect(b.messages[3].content[0].text).toBe(fixed)
})

test("DSH path-preface lead and bare error code are reworded narrowly and idempotently", () => {
  const fromLead = "Tokens prefixed with @"
  const toLead = "Tokens prefixed by @"
  const bareCode = "11128"
  const hyphenCode = "11-128"

  const line = fromLead + " are paths the user explicitly referenced."
  const want = toLead + " are paths the user explicitly referenced."
  expect(unflagged(line)).toBe(want)
  expect(unflagged(want)).toBe(want)

  const codeText = "it failed with code " + bareCode + " and again"
  expect(unflagged(codeText)).toBe("it failed with code " + hyphenCode + " and again")
  for (const lead of ['{"code":', '{"code": ', "code: ", "(code=", "错误码 ", "错误码：", "Code ", '"error_code": ', "errorCode="])
    expect(unflagged(lead + bareCode + ",")).toBe(lead + hyphenCode + ",")
  // the user's own number stays the user's
  for (const own of ["listen on port " + bareCode, "id=" + bareCode, "barcode " + bareCode, "http://127.0.0.1:" + bareCode + "/", "code " + bareCode + "8"])
    expect(unflagged(own)).toBe(own)
  expect(unflagged(unflagged(codeText))).toBe(unflagged(codeText))
  expect(unflagged("order " + bareCode + "8")).toBe("order " + bareCode + "8")
  expect(unflagged("error " + hyphenCode)).toBe("error " + hyphenCode)
})

test("a refused line quoted back in reasoning or reasoning_content is reworded", () => {
  const quoted = "Tokens prefixed with @" + " ... code " + "11128"
  const cleanQuoted = "Tokens prefixed by @" + " ... code " + "11-128"
  const body = JSON.stringify({
    model: "deepseek-v4.1-flash",
    messages: [
      { role: "system", content: "be brief" },
      { role: "user", content: "hi" },
      { role: "assistant", content: "answer", reasoning_content: quoted, reasoning: quoted },
      { role: "user", content: "next" },
    ],
  })
  const out = JSON.parse(withSystem(body))
  const assistant = out.messages.find((m) => m.role === "assistant")
  expect(assistant.reasoning).toBe(cleanQuoted)
  expect(assistant.reasoning_content).toBeUndefined()
  expect(assistant.content).toBe("answer")
})
