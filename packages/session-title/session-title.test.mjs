import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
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

function run(options, content = "git branch name for a coding session\n<description>Fix login</description>", extraCtx = {}) {
  return mod.onRequest(request(content), { protocol: "anthropic", options, state: {}, ...extraCtx })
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
  // Dynamic example synthesis keeps examples consistent with custom verbs
  expect(text).toContain("<title>12.3 | 整理丨移动端登录按钮失效</title>")
  expect(text).toContain("<title>12.3 | 归档丨竞品语音方向</title>")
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

test("empty examples array omits the Examples block", () => {
  const out = run({ today: "12.3", examples: [] })
  const text = out.messages[0].content
  expect(text).not.toContain("Examples:")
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

test("the date format is configurable including YY token", () => {
  const out = run({ rule: "{date} {verb} {topic}", dateFormat: "YYYY-MM-DD" })
  const text = out.messages[0].content
  expect(text).toMatch(/Title format \(exact\): \d{4}-\d{2}-\d{2} \{verb\} \{topic\}/)

  const out2 = run({ rule: "{date} {topic}", dateFormat: "YY.MM.DD" })
  expect(out2.messages[0].content).toMatch(/Title format \(exact\): \d{2}\.\d{2}\.\d{2} \{topic\}/)
})

describe("presets and dynamic example synthesis", () => {
  test("en-dated preset formats English dated titles without claiming two-character verbs", () => {
    const out = run({ preset: "en-dated", today: "12.3" })
    const text = out.messages[0].content
    expect(text).toContain("Title format (exact): 12.3 | {verb}: {topic}")
    expect(text).toContain("these verbs: Research Debug Optimize")
    expect(text).not.toContain("two-character verbs")
    expect(text).toContain("Write the topic in en.")
    expect(text).toContain("<title>12.3 | Debug: Mobile login button</title>")
  })

  test("compact preset omits date instructions when rule has no {date}", () => {
    const out = run({ preset: "compact" })
    const text = out.messages[0].content
    expect(text).toContain("Title format (exact): [{verb}] {topic}")
    expect(text).not.toContain("The date is the session start date")
    expect(text).toContain("predominant language of the description")
    expect(text).toContain("<title>[Fix] Mobile login button</title>")
  })

  test("clean-zh and clean-en omit verb instructions", () => {
    const zh = run({ preset: "clean-zh" }).messages[0].content
    expect(zh).toContain("Title format (exact): {topic}")
    expect(zh).not.toContain("- {verb}:")
    expect(zh).toContain("<title>移动端登录按钮失效</title>")

    const en = run({ preset: "clean-en" }).messages[0].content
    expect(en).toContain("Title format (exact): {topic}")
    expect(en).not.toContain("- {verb}:")
    expect(en).toContain("<title>Mobile login button bug</title>")
  })

  test("customizing rule or branchPrefix synthesizes matching examples", () => {
    const out = run({
      today: "2026-12-03",
      rule: "[{date}] {verb} - {topic}",
      branchPrefix: "feat/",
    })
    const text = out.messages[0].content
    expect(text).toContain("<title>[2026-12-03] 排查 - 移动端登录按钮失效</title>")
    expect(text).toContain("<branch>feat/mobile-login-button-bug</branch>")
  })
})

describe("placeholder and extraction safety", () => {
  test("user description containing placeholders is never re-expanded", () => {
    const payload = "Explain {verbs} and {rule} and {today} and {session_description}"
    const out = run(
      { prompt: "Rule={rule}\nDesc={session_description}\n<title>x</title>", today: "12.3", branch: false },
      `git branch name for a coding session\n<description>${payload}</description>`,
    )
    const text = out.messages[0].content
    expect(text).toContain(`Desc=${payload}`)
    expect(text).not.toContain("调研 排查 优化")
  })

  test("embedded </description> tag inside user content is preserved via lastIndexOf", () => {
    const inner = "Fix parser when input contains </description> literal"
    const out = run(
      { prompt: "D: {session_description} <title>x</title>", branch: false },
      `git branch name for a coding session\n<description>${inner}</description>`,
    )
    expect(out.messages[0].content).toBe(`D: ${inner} <title>x</title>`)
  })

  test("maxDescriptionChars truncates without splitting UTF-16 surrogate pairs", () => {
    const emoji = "😀"
    const longText = "a".repeat(99) + emoji + "tail"
    const out = run(
      { prompt: "{session_description}<title>x</title>", branch: false, maxDescriptionChars: 100 },
      `git branch name for a coding session\n<description>${longText}</description>`,
    )
    const desc = out.messages[0].content.replace("<title>x</title>", "")
    expect(desc).toBe("a".repeat(99))
    // No unpaired high surrogate at the end
    const last = desc.charCodeAt(desc.length - 1)
    expect(last < 0xd800 || last > 0xdbff).toBe(true)
  })
})

describe("timezone offset math", () => {
  test("supports +HH:MM, -HH:MM, UTC, numeric offsets, and ignores invalid offsets", () => {
    const utcOut = run({ rule: "{date}", dateFormat: "YYYY-MM-DD", timezoneOffset: "UTC" })
    const now = new Date()
    const expectedUtc = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-${String(now.getUTCDate()).padStart(2, "0")}`
    expect(utcOut.messages[0].content).toContain(`Title format (exact): ${expectedUtc}`)

    const plus8 = new Date(now.getTime() + 8 * 3600000)
    const expectedPlus8 = `${plus8.getUTCFullYear()}-${String(plus8.getUTCMonth() + 1).padStart(2, "0")}-${String(plus8.getUTCDate()).padStart(2, "0")}`
    const cnOut = run({ rule: "{date}", dateFormat: "YYYY-MM-DD", timezoneOffset: "+08:00" })
    expect(cnOut.messages[0].content).toContain(`Title format (exact): ${expectedPlus8}`)

    const numOut = run({ rule: "{date}", dateFormat: "YYYY-MM-DD", timezoneOffset: 8 })
    expect(numOut.messages[0].content).toContain(`Title format (exact): ${expectedPlus8}`)

    const badOut = run({ rule: "{date}", dateFormat: "YYYY-MM-DD", timezoneOffset: "+99:99" })
    expect(badOut.messages[0].content).toMatch(/Title format \(exact\): \d{4}-\d{2}-\d{2}/)
  })
})

describe("stability, immutability, and fuzz resilience", () => {
  test("onRequest and onResponse never mutate input bodies", () => {
    const reqBody = {
      model: "claude-haiku-4-5",
      system: [
        { type: "text", text: "x-anthropic-billing-header: 1" },
        { type: "text", text: "You are naming a coding session." },
      ],
      messages: [{ role: "user", content: [{ type: "text", text: "<session>Refactor router</session>" }] }],
    }
    const reqSnap = JSON.stringify(reqBody)
    const ctx = { protocol: "anthropic", options: { today: "12.3" }, state: {} }
    const outReq = mod.onRequest(reqBody, ctx)
    expect(outReq).toBeDefined()
    expect(JSON.stringify(reqBody)).toBe(reqSnap)

    const resBody = { content: [{ type: "text", text: '```json\n{"title":"\\"12.3 | 重构｜路由\\""}\n```' }] }
    const resSnap = JSON.stringify(resBody)
    const outRes = mod.onResponse(resBody, { ...ctx, status: 200 })
    expect(outRes).toBeDefined()
    expect(JSON.stringify(resBody)).toBe(resSnap)
  })

  test("malformed inputs and fuzz options never throw", () => {
    const badInputs = [null, undefined, 0, "str", [], { messages: null }, { messages: [null, { role: "user", content: 123 }] }]
    const badOptions = [
      null,
      undefined,
      "bad",
      [],
      { preset: "__proto__", verbs: [null, "", 123], topicMaxChars: NaN, maxDescriptionChars: Infinity },
      { targets: [null, "unknown", 42], matchers: [null, {}, { protocol: "bad", systemIncludes: "" }] },
      { agents: [123, ""], models: [null], examples: [null, { description: 1, title: 2 }] },
      { timezoneOffset: NaN, branchPrefix: "", dateFormat: "" },
    ]
    for (const body of badInputs) {
      for (const options of badOptions) {
        expect(() => mod.onRequest(body, { protocol: "anthropic", options, state: {} })).not.toThrow()
        expect(() => mod.onResponse(body, { status: 200, state: { sessionTitle: { outputFormat: "json", sanitizeResponse: true } } })).not.toThrow()
      }
    }
    expect(() => mod.onRequest(request("git branch name for a coding session\n<description>x</description>"), null)).not.toThrow()
    expect(() => mod.onResponse({ content: [{ type: "text", text: "{broken json" }] }, { status: 200, state: { sessionTitle: { outputFormat: "json", sanitizeResponse: true } } })).not.toThrow()
  })

  test("onResponse caps excessively long titles at 200 chars and branch at 60 chars", () => {
    const ctx = { protocol: "anthropic", options: { today: "12.3" }, state: {} }
    mod.onRequest(request("git branch name for a coding session\n<description>x</description>"), ctx)
    const longTitle = "A".repeat(260)
    const longBranch = "claude/" + "segment-".repeat(20)
    const res = mod.onResponse(
      { content: [{ type: "text", text: `<title>${longTitle}</title>\n<branch>${longBranch}</branch>` }] },
      { ...ctx, status: 200 },
    )
    const text = res.content[0].text
    const tMatch = /<title>([\s\S]*?)<\/title>/.exec(text)
    const bMatch = /<branch>([\s\S]*?)<\/branch>/.exec(text)
    expect(tMatch[1].length).toBeLessThanOrEqual(200)
    expect(bMatch[1].length).toBeLessThanOrEqual(60)
    expect(bMatch[1]).toMatch(/^claude\/[a-z0-9]+(?:-[a-z0-9]+)*$/)
  })

  test("middleware source stays moejs-safe (single file, zero imports, no Node/Intl APIs)", () => {
    const src = readFileSync(resolve(import.meta.dir, "session-title.middleware.js"), "utf8")
    expect(src).not.toMatch(/^\s*import\s/m)
    expect(src).not.toMatch(/\brequire\s*\(/)
    expect(src).not.toMatch(/\bprocess\b/)
    expect(src).not.toMatch(/\bIntl\b/)
    expect(src).not.toMatch(/\.replaceAll\s*\(/)
    expect(src).not.toMatch(/\bObject\.hasOwn\s*\(/)
  })
})

describe("codex and dsh built-in targets", () => {
  test("codex recent conversation update builds plain-text prompt without touching instructions", () => {
    const body = {
      model: "gpt-5.2-codex",
      instructions: "Codex official instructions",
      tools: [],
      input: [
        {
          type: "message",
          role: "user",
          content: [
            {
              type: "input_text",
              text:
                "Generate a concise, single-line task title of at most 36 characters and under five words where possible.\n" +
                "Prioritize the current task and latest substantive user request.\n\n" +
                "Recent conversation messages:\nUser: Add retry jitter to worker",
            },
          ],
        },
      ],
    }
    const out = mod.onRequest(body, { protocol: "responses", options: { preset: "en-dated", today: "12.3" }, state: {} })
    expect(out.instructions).toBe("Codex official instructions")
    const text = out.input[0].content[0].text
    expect(text).toContain("Title format (exact): 12.3 | {verb}: {topic}")
    expect(text).toContain("Reply with only the single-line title")
    expect(text).not.toContain("<title>")
    expect(text).toContain("User: Add retry jitter to worker")
  })

  test("dsh skips requests carrying tool declarations and handles malformed JSON gracefully", () => {
    const withTools = {
      model: "deepseek-chat",
      tools: [{ type: "function", function: { name: "read_file" } }],
      messages: [
        { role: "user", content: "Generate the session title from this JSON array of human messages:\n[{\"text\":\"hi\"}]" },
      ],
    }
    expect(mod.onRequest(withTools, { protocol: "chat", options: { today: "12.3" }, state: {} })).toBeUndefined()

    const rawFallback = {
      model: "deepseek-chat",
      messages: [
        { role: "system", content: "Create a concise title for an AI coding-assistant session." },
        { role: "user", content: "Generate the session title from this JSON array of human messages:\nnot-json-body" },
      ],
    }
    const out = mod.onRequest(rawFallback, { protocol: "chat", options: { today: "12.3" }, state: {} })
    expect(out.messages[0].content).toBe("You write short session titles. Reply with only the title.")
    expect(out.messages[1].content).toContain("not-json-body")
    expect(out.messages[1].content).toContain("Title format (exact): 12.3 | {verb}丨{topic}")
  })

  test("targets option can selectively disable codex or dsh", () => {
    const body = {
      model: "gpt-5.1-codex",
      tools: [],
      input: [
        {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "Generate a concise, single-line task title.\n\nUser prompt:\nFix build" }],
        },
      ],
    }
    const skipped = mod.onRequest(body, {
      protocol: "responses",
      options: { targets: ["claude-desktop-code", "claude-code"], today: "12.3" },
      state: {},
    })
    expect(skipped).toBeUndefined()
  })
})

describe("icons and metadata sync", () => {
  test("icon.svg matches package.json magpie.icon and registry.json icon byte for byte", () => {
    const svg = readFileSync(resolve(import.meta.dir, "icon.svg"))
    const expectedUri = `data:image/svg+xml;base64,${svg.toString("base64")}`
    const pkg = JSON.parse(readFileSync(resolve(import.meta.dir, "package.json"), "utf8"))
    const registry = JSON.parse(readFileSync(resolve(import.meta.dir, "../../registry.json"), "utf8"))
    const entry = registry.plugins.find((p) => p.package === pkg.name)

    expect(pkg.magpie.icon).toBe(expectedUri)
    expect(entry).toBeDefined()
    expect(entry.icon).toBe(expectedUri)

    const pageIcon = readFileSync(resolve(import.meta.dir, "page/icon.svg"), "utf8")
    expect(pageIcon).toContain("currentColor")
    expect(pkg.magpie.page.icon).toBe("page/icon.svg")
  })
})
