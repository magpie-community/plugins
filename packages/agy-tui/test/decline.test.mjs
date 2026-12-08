import { describe, expect, test } from "bun:test"
import {
  MAX_TOOL_OFF,
  PDF_PATH_OFF_PROMPT,
  TOOL_OFF_PROMPT,
  approvalOf,
  declineState,
  declineStep,
  promptAfterDenial,
} from "../decline.mjs"
import { replaySteps, replayToolResultText } from "../seed.mjs"

const APPROVAL = [
  "> read it",
  "● Explored  1 file (notes.txt) (ctrl+o to expand)",
  "Allow access to this file?",
  "> 1. Yes, allow access",
  "  2. Yes, and always allow non-workspace access",
  "  3. No, deny access",
  "  esc to cancel",
].join("\n")

const SPOOFED = [
  "1. Yes, I will check.",
  "Some other text",
  "● Explored  1 file (secret.pdf) (ctrl+o to expand)",
  "Allow access to this file?",
  "> 1. Yes, allow access",
  "  2. Yes, and always allow non-workspace access",
  "  3. No, deny access",
  "  esc to cancel",
].join("\n")

const COMMAND = [
  "Command",
  "Requesting permission for:",
  "   echo hi",
  "Run this command?",
  "> 1. Yes, run command",
  "  2. Yes, and always allow in this conversation for commands that start with 'echo hi'",
  "  3. No, cancel",
  "esc to cancel",
].join("\n")

const COMMAND_WITH_PHRASE = [
  "Command",
  "Requesting permission for:",
  "   echo 'allow access to this file'",
  "Run this command?",
  "> 1. Yes, run command",
  "  2. No, cancel",
  "esc to cancel",
].join("\n")

const WRITE_APPROVAL = [
  "● Edit /tmp/foo.txt",
  "Allow write access to this file?",
  "> 1. Yes, allow access",
  "  2. No, deny access",
  "esc to cancel",
].join("\n")

const READY = "> read it\nLet me read it.\n  User declined the tool call\n  Interrupted\n────\n>\n────\n  ? for shortcuts"
const BUSY_READY = [READY, "esc to cancel"].join("\n")

function denyAndFinish(state, screen = APPROVAL, rejection = "path") {
  const first = declineStep(state, { kind: "approval", screen })
  expect(first.action).toMatchObject({ kind: "deny", rejection })
  const denied = declineStep(first.state, { kind: "denied" })
  expect(denied.action).toMatchObject({ kind: "wait", reason: "ready" })
  return declineStep(denied.state, { kind: "screen", text: READY })
}

describe("approval detection", () => {
  test("a file approval and a command approval are told apart", () => {
    expect(approvalOf(APPROVAL)).toEqual({
      question: "● Explored  1 file (notes.txt)\nAllow access to this file?",
      rejection: "path",
    })
    expect(approvalOf(COMMAND)).toMatchObject({ rejection: "tool" })
    expect(approvalOf(COMMAND).question).toContain("Run this command?")
    expect(approvalOf("> may I?\n1. Yes, mostly\n2. No, another\n  esc to cancel")).toBe(null)
    expect(approvalOf("")).toBe(null)
  })

  test("an earlier list with 1. Yes does not move the approval block", () => {
    expect(approvalOf(SPOOFED)).toEqual({
      question: "● Explored  1 file (secret.pdf)\nAllow access to this file?",
      rejection: "path",
    })
  })

  test("a command preview quoting the file phrase stays a tool", () => {
    expect(approvalOf(COMMAND_WITH_PHRASE)).toMatchObject({ rejection: "tool" })
    expect(approvalOf(COMMAND_WITH_PHRASE).question).toContain("Run this command?")
  })

  test("a write approval stays a tool", () => {
    expect(approvalOf(WRITE_APPROVAL)).toMatchObject({ rejection: "tool" })
    expect(approvalOf(WRITE_APPROVAL).question).toContain("Allow write access to this file?")
  })
})

describe("decline continuation", () => {
  test("approval -> deny -> ready -> one fixed continuation; never yes", () => {
    const state = declineState({ withTools: true })
    const first = declineStep(state, { kind: "approval", screen: APPROVAL })
    expect(first.state.phase).toBe("deny")
    expect(first.state.retries).toBe(0)
    expect(first.action.kind).toBe("deny")
    expect(first.action).not.toHaveProperty("yes")
    expect(first.action.note).toContain("Allow access to this file?")

    const denied = declineStep(first.state, { kind: "denied" })
    expect(denied.state.phase).toBe("await-ready")
    expect(denied.action).toEqual({ kind: "wait", reason: "ready" })

    const next = declineStep(denied.state, { kind: "screen", text: READY })
    expect(next.action).toEqual({ kind: "continue", retry: 1, text: TOOL_OFF_PROMPT })
    expect(next.state.phase).toBe("continued")
    expect(next.state.retries).toBe(1)

    const after = declineStep(next.state, { kind: "screen", text: READY })
    expect(after.action).toEqual({ kind: "wait", reason: "answer" })
  })

  test("the ready event index sends after the denial continues", () => {
    const state = declineState({ withTools: true })
    const first = declineStep(state, { kind: "approval", screen: APPROVAL })
    const denied = declineStep(first.state, { kind: "denied" })
    const next = declineStep(denied.state, { kind: "ready" })
    expect(next.action).toEqual({ kind: "continue", retry: 1, text: TOOL_OFF_PROMPT })
  })

  test("the continuation is capped, then ends with the declined note", () => {
    let state = declineState({ withTools: true })
    for (let retry = 1; retry <= MAX_TOOL_OFF; retry++) {
      const next = denyAndFinish(state)
      expect(next.action).toMatchObject({ kind: "continue", retry, text: TOOL_OFF_PROMPT })
      state = next.state
    }
    const over = denyAndFinish(state)
    expect(over.action).toMatchObject({ kind: "finish", reason: "retry-limit", includeDeclinedNote: true })
    expect(over.action.declined).toHaveLength(MAX_TOOL_OFF + 1)
  })

  test("streamed text or no tools ends without another prompt", () => {
    const streamed = declineState({ withTools: true, streamed: true })
    expect(denyAndFinish(streamed).action).toMatchObject({ kind: "finish", reason: "streamed" })

    const noTools = declineState({ withTools: false })
    expect(denyAndFinish(noTools).action).toMatchObject({ kind: "finish", reason: "no-tools" })

    const laterStream = declineState({ withTools: true })
    const denied = declineStep(laterStream, { kind: "approval", screen: APPROVAL, streamed: true })
    const ready = declineStep(denied.state, { kind: "denied" })
    expect(declineStep(ready.state, { kind: "screen", text: READY }).action).toMatchObject({
      kind: "finish",
      reason: "streamed",
    })
  })

  test("a screen at READY with BUSY or an approval still waits", () => {
    const state = declineState({ withTools: true })
    const denied = declineStep(state, { kind: "approval", screen: APPROVAL })
    const waiting = declineStep(denied.state, { kind: "denied" }).state

    expect(declineStep(waiting, { kind: "screen", text: BUSY_READY }).action).toEqual({ kind: "wait", reason: "ready" })
    expect(declineStep(waiting, { kind: "screen", text: APPROVAL }).action).toEqual({ kind: "wait", reason: "ready" })
    expect(declineStep(waiting, { kind: "ready", screen: APPROVAL }).action).toEqual({ kind: "wait", reason: "ready" })
    expect(declineStep(waiting, { kind: "screen", text: READY }).action).toMatchObject({ kind: "continue", retry: 1 })
  })

  test("an approval on screen is handled before a READY line", () => {
    const state = declineState({ withTools: true })
    const first = declineStep(state, { kind: "screen", text: [READY, APPROVAL].join("\n") })
    expect(first.action).toMatchObject({ kind: "deny" })
    expect(first.action).not.toHaveProperty("yes")
  })

  test("the state is pure", () => {
    const state = declineState({ withTools: true })
    const before = JSON.stringify(state)
    const first = declineStep(state, { kind: "approval", screen: APPROVAL })
    expect(JSON.stringify(state)).toBe(before)
    expect(state.declined).toHaveLength(0)
    expect(first.state).not.toBe(state)
    expect(first.state.declined).toHaveLength(1)
  })
})

describe("PDF rejection prompts", () => {
  test("a rejected PDF path and a disabled built-in tool get different prompts", () => {
    expect(promptAfterDenial({ pdfMode: true, rejection: "path" })).toBe(PDF_PATH_OFF_PROMPT)
    expect(promptAfterDenial({ pdfMode: true, rejection: "tool" })).toBe(TOOL_OFF_PROMPT)
    expect(promptAfterDenial({ pdfMode: false, rejection: "path" })).toBe(TOOL_OFF_PROMPT)
    expect(PDF_PATH_OFF_PROMPT).not.toBe(TOOL_OFF_PROMPT)
    expect(PDF_PATH_OFF_PROMPT).toContain("Do not retry that path")
  })

  test("a PDF turn denies a file approval with the path prompt and a command approval with the tool prompt", () => {
    const pathState = declineState({ withTools: true, pdfMode: true })
    expect(denyAndFinish(pathState, APPROVAL).action).toMatchObject({
      kind: "continue",
      text: PDF_PATH_OFF_PROMPT,
    })

    const commandState = declineState({ withTools: true, pdfMode: true })
    expect(denyAndFinish(commandState, COMMAND, "tool").action).toMatchObject({
      kind: "continue",
      text: TOOL_OFF_PROMPT,
    })
  })
})

describe("replayed history", () => {
  test("calls leave the model's words and describe themselves beside their results", () => {
    const steps = [
      { role: "user", text: "look" },
      { role: "assistant", text: "I'll read it.\n[called read {\"p\":1} as c1]" },
      { role: "tool", text: "[result of c1]\nthe file" },
      { role: "assistant", text: "[called write {\"p\":2} as c2]\ndone" },
      { role: "tool", text: "[error result of c2]\nread only" },
    ]
    expect(replaySteps(steps)).toEqual([
      { role: "user", text: "look" },
      { role: "assistant", text: "I'll read it." },
      { role: "tool", text: "[result of the assistant's call read {\"p\":1} (c1)]\nthe file" },
      { role: "assistant", text: "done" },
      { role: "tool", text: "[error result of the assistant's call write {\"p\":2} (c2)]\nread only" },
    ])
    expect(JSON.stringify(replaySteps(steps))).not.toContain("[called ")
  })

  test("an unanswered call moves to a user step instead of the model's", () => {
    const steps = [
      { role: "user", text: "look" },
      { role: "assistant", text: "[called read {\"p\":1} as c1]" },
      { role: "user", text: "and?" },
    ]
    expect(replaySteps(steps)).toEqual([
      { role: "user", text: "look" },
      { role: "user", text: "[result of the assistant's call read {\"p\":1} (c1): no result was recorded]\nand?" },
    ])
  })

  test("a call with arguments over several lines is replayed", () => {
    const steps = [
      { role: "assistant", text: "[called read {\n  \"p\": 1\n} as c1]" },
      { role: "tool", text: "[result of c1]\nok" },
    ]
    expect(replaySteps(steps)).toEqual([
      { role: "tool", text: "[result of the assistant's call read {\n  \"p\": 1\n} (c1)]\nok" },
    ])
    expect(JSON.stringify(replaySteps(steps))).not.toContain("[called ")
  })

  test("a repeated or missing id is consumed in order, not overwritten", () => {
    const steps = [
      { role: "assistant", text: "[called read {\"p\":1} as a call]" },
      { role: "tool", text: "[result of a call]\nfirst" },
      { role: "assistant", text: "[called write {\"p\":2} as a call]" },
      { role: "tool", text: "[result of a call]\nsecond" },
    ]
    expect(replaySteps(steps)).toEqual([
      { role: "tool", text: "[result of the assistant's call read {\"p\":1} (a call)]\nfirst" },
      { role: "tool", text: "[result of the assistant's call write {\"p\":2} (a call)]\nsecond" },
    ])
  })

  test("a later result does not take an earlier call's place", () => {
    const steps = [
      { role: "assistant", text: "[called read {\"p\":1} as c1]\n[called write {\"p\":2} as c2]" },
      { role: "tool", text: "[result of c2]\nsecond" },
    ]
    expect(replaySteps(steps)).toEqual([
      {
        role: "tool",
        text: [
          "[result of the assistant's call read {\"p\":1} (c1): no result was recorded]",
          "[result of the assistant's call write {\"p\":2} (c2)]",
          "second",
        ].join("\n"),
      },
    ])
  })

  test("the result helper keeps the call's name, arguments and id", () => {
    expect(replayToolResultText({
      id: "c1",
      type: "function",
      function: { name: "read", arguments: "{\"p\":1}" },
    }, "the file")).toBe("[result of the assistant's call read {\"p\":1} (c1)]\nthe file")
  })
})
