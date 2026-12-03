import { expect, test } from "bun:test"
import * as mod from "./session-title.middleware.js"
import { check } from "../../scripts/middleware.mjs"

check(import.meta.dir, mod)

function request(content) {
  return {
    model: "m",
    system: "You write short session titles. Reply with only the tagged fields the prompt asks for.",
    messages: [{ role: "user", content }],
  }
}

function run(options, content = "git branch name for a coding session\n<description>Fix login</description>") {
  return mod.onRequest(request(content), { protocol: "anthropic", options })
}

test("the default rule builds the title prompt", () => {
  const out = run({ today: "12.3" })
  const text = out.messages[0].content
  expect(text).toContain("Title format (exact): 12.3 | {verb}丨{topic}")
  expect(text).toContain("调研 排查 优化")
  expect(text).toContain("at most 12 characters")
  expect(text).toContain("<title>12.3 | 排查丨移动端登录按钮失效</title>")
  expect(text).toContain("<branch>claude/mobile-login-button-bug</branch>")
  expect(text).toContain("<description>Fix login</description>")
})

test("verbs and the topic length are configurable", () => {
  const out = run({ today: "12.3", verbs: ["整理", "归档"], topicMaxChars: 8 })
  const text = out.messages[0].content
  expect(text).toContain("整理 归档")
  expect(text).not.toContain("调研 排查")
  expect(text).toContain("at most 8 characters")
})

test("branch can be turned off", () => {
  const out = run({ today: "12.3", branch: false })
  const text = out.messages[0].content
  expect(text).not.toContain("<branch>")
  expect(text).not.toContain("branch name")
})

test("examples take the date and can be replaced", () => {
  const out = run({
    today: "12.3",
    examples: [{ description: "把报表导出来", title: "{date} | 整理丨报表导出", branch: "claude/report-export" }],
  })
  const text = out.messages[0].content
  expect(text).toContain("<title>12.3 | 整理丨报表导出</title>")
  expect(text).toContain("<branch>claude/report-export</branch>")
  expect(text).not.toContain("移动端登录按钮失效")
})

test("a custom prompt gets the branch contract appended when it lacks one", () => {
  const out = run({ prompt: "T: {session_description}", today: "12.3" })
  const text = out.messages[0].content
  expect(text).toContain("T: Fix login")
  expect(text).toContain("<branch>")
  expect(text).toContain("claude/")
})

test("invalid option types fall back to the defaults", () => {
  const out = run({ today: "12.3", verbs: "not an array", topicMaxChars: -1, rule: "" })
  const text = out.messages[0].content
  expect(text).toContain("调研 排查 优化")
  expect(text).toContain("at most 12 characters")
  expect(text).toContain("Title format (exact): 12.3 | {verb}丨{topic}")
})

test("the date format is configurable", () => {
  const out = run({ rule: "{date} {verb} {topic}", dateFormat: "YYYY-MM-DD" })
  const text = out.messages[0].content
  expect(text).toMatch(/Title format \(exact\): \d{4}-\d{2}-\d{2} \{verb\} \{topic\}/)
})
