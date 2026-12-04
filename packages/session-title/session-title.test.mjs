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

test("the default rule builds the exact 0.1.0 title prompt", () => {
  const out = run({ today: "12.3" })
  const text = out.messages[0].content
  expect(text).toContain("Title format (exact): 12.3 | {verb}丨{topic}")
  expect(text).toContain("调研 排查 优化")
  expect(text).toContain("at most 12 characters")
  expect(text).toContain("If it is a question or discussion, still pick the closest verb and use the topic;")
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

describe("0.1.0 defaults preserved (opt-in targets and no default cap/sanitization)", () => {
  test("claude-code, codex, and dsh title requests pass through unchanged with no options set", () => {
    const claudeCodeReq = {
      model: "claude-haiku-4-5",
      tools: [],
      system: [
        { type: "text", text: "x-anthropic-billing-header: cc_version=2.1.316; cc_entrypoint=cli" },
        { type: "text", text: "You are Claude Code, Anthropic's official CLI for Claude." },
        { type: "text", text: "You are naming a coding session so the user can pick it out." },
      ],
      messages: [
        {
          role: "user",
          content: [{ type: "text", text: "<session>\nFix timeout\n</session>\n\nWrite the title in the predominant language of the session." }],
        },
      ],
    }
    expect(mod.onRequest(claudeCodeReq, { protocol: "anthropic", options: {}, state: {} })).toBeUndefined()

    const codexReq = {
      model: "gpt-5.2-codex",
      stream: true,
      instructions: "You are Codex, based on GPT-5.",
      tools: [],
      text: {
        format: {
          type: "json_schema",
          name: "codex_output_schema",
          strict: true,
          schema: { type: "object", properties: { title: { type: "string" } }, required: ["title"], additionalProperties: false },
        },
      },
      input: [
        {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "Generate a concise, single-line task title of at most 36 characters.\n\nUser prompt:\nFix flaky test" }],
        },
      ],
    }
    expect(mod.onRequest(codexReq, { protocol: "responses", options: {}, state: {} })).toBeUndefined()

    const dshReq = {
      model: "deepseek-chat",
      stream: true,
      messages: [
        { role: "system", content: "Create a concise title for an AI coding-assistant session from the supplied human messages." },
        { role: "user", content: 'Generate the session title from this JSON array of human messages:\n[{"seq":1,"text":"Fix leak"}]' },
      ],
    }
    expect(mod.onRequest(dshReq, { protocol: "chat", options: {}, state: {} })).toBeUndefined()
  })

  test("descriptions are uncapped by default and replies are not rewritten unless sanitizeResponse is opted in", () => {
    const longDesc = "x".repeat(5500)
    const ctx = { protocol: "anthropic", options: { today: "12.3" }, state: {} }
    const out = mod.onRequest(
      request(`git branch name for a coding session\n<description>${longDesc}</description>`),
      ctx,
    )
    expect(out.messages[0].content).toContain(longDesc)

    const res = mod.onResponse(
      { content: [{ type: "text", text: '<title>"12.3 | 排查｜测试"</title>' }] },
      { ...ctx, status: 200 },
    )
    expect(res).toBeUndefined()
  })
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
    expect(zh).toContain("still follow the format and use the topic")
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

  test("maxDescriptionChars truncates without splitting UTF-16 surrogate pairs when configured", () => {
    const emoji = "😀"
    const longText = "a".repeat(99) + emoji + "tail"
    const out = run(
      { prompt: "{session_description}<title>x</title>", branch: false, maxDescriptionChars: 100 },
      `git branch name for a coding session\n<description>${longText}</description>`,
    )
    const desc = out.messages[0].content.replace("<title>x</title>", "")
    expect(desc).toBe("a".repeat(99))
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
        { type: "text", text: "x-anthropic-billing-header: cc_version=2.1.316" },
        { type: "text", text: "You are Claude Code, Anthropic's official CLI for Claude." },
        { type: "text", text: "You are naming a coding session." },
      ],
      messages: [{ role: "user", content: [{ type: "text", text: "<session>\nRefactor router\n</session>" }] }],
    }
    const reqSnap = JSON.stringify(reqBody)
    const ctx = { protocol: "anthropic", options: { targets: ["claude-code"], sanitizeResponse: true, today: "12.3" }, state: {} }
    const outReq = mod.onRequest(reqBody, ctx)
    expect(outReq).toBeDefined()
    expect(JSON.stringify(reqBody)).toBe(reqSnap)

    const resBody = { content: [{ type: "text", text: '```json\n{"title":"\\"12.3 | 重构｜路由\\""}\n```' }] }
    const resSnap = JSON.stringify(resBody)
    const outRes = mod.onResponse(resBody, { ...ctx, status: 200 })
    expect(outRes).toBeDefined()
    expect(JSON.stringify(resBody)).toBe(resSnap)
  })

  test("a system marker split across blocks doesn't match", () => {
    const splitReq = {
      model: "claude-haiku-4-5",
      tools: [],
      system: [
        { type: "text", text: "x-anthropic-billing-header: cc_version=2.1.316" },
        { type: "text", text: "You are naming" },
        { type: "text", text: "a coding session." },
      ],
      messages: [{ role: "user", content: [{ type: "text", text: "<session>\nFix bug\n</session>" }] }],
    }
    const out = mod.onRequest(splitReq, { protocol: "anthropic", options: { targets: ["claude-code"], today: "12.3" }, state: {} })
    expect(out).toBeUndefined()
  })

  test("replaceBlockList never falls back to block 0 when a multiline marker spans adjacent blocks", () => {
    const req = {
      model: "m",
      system: [
        { type: "text", text: "x-anthropic-billing-header: keep-me" },
        { type: "text", text: "alpha" },
        { type: "text", text: "beta" },
      ],
      messages: [{ role: "user", content: "Title request: fix bug" }],
    }
    const out = mod.onRequest(req, {
      protocol: "anthropic",
      options: {
        targets: [],
        matchers: [
          {
            protocol: "anthropic",
            systemIncludes: "alpha\nbeta",
            promptIncludes: "Title request:",
            outputFormat: "plain",
            rewriteSystem: true,
          },
        ],
      },
      state: {},
    })
    expect(out).toBeUndefined()
  })

  test("custom matcher with rewriteSystem true and empty systemIncludes leaves system blocks and chat system messages unchanged", () => {
    const options = {
      targets: [],
      today: "12.3",
      matchers: [{ promptIncludes: "Conversation:", rewriteSystem: true }],
    }
    const anthReq = {
      model: "claude-sonnet-4-5",
      tools: [{ name: "Bash", input_schema: { type: "object" } }],
      system: [
        { type: "text", text: "x-anthropic-billing-header: cc_version=2.1.316" },
        { type: "text", text: "You are Claude Code, Anthropic's official CLI for Claude." },
        { type: "text", text: "Main coding agent prompt." },
      ],
      messages: [{ role: "user", content: "Conversation: please summarise the bug in auth.go" }],
    }
    const anthOut = mod.onRequest(anthReq, { protocol: "anthropic", options, state: {} })
    expect(anthOut).toBeDefined()
    expect(anthOut.system).toEqual(anthReq.system)

    const chatReq = {
      model: "gpt-4o-mini",
      messages: [
        { role: "system", content: "You are a helpful coding agent." },
        { role: "user", content: "Conversation: please summarise the bug in auth.go" },
      ],
    }
    const chatOut = mod.onRequest(chatReq, { protocol: "chat", options, state: {} })
    expect(chatOut).toBeDefined()
    expect(chatOut.messages[0]).toEqual(chatReq.messages[0])
  })

  test("chat rewriteSystem never falls back to the first system message when a multiline marker spans separate system messages", () => {
    const chatReq = {
      model: "gpt-4o-mini",
      messages: [
        { role: "system", content: "keep-first-system" },
        { role: "system", content: "alpha" },
        { role: "system", content: "beta" },
        { role: "user", content: "Title request: fix bug" },
      ],
    }
    const out = mod.onRequest(chatReq, {
      protocol: "chat",
      options: {
        targets: [],
        matchers: [
          {
            protocol: "chat",
            systemIncludes: "alpha\nbeta",
            promptIncludes: "Title request:",
            outputFormat: "plain",
            rewriteSystem: true,
          },
        ],
      },
      state: {},
    })
    expect(out).toBeUndefined()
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

  test("onResponse caps excessively long titles at 200 chars and branch at 60 chars when opted in", () => {
    const ctx = { protocol: "anthropic", options: { today: "12.3", sanitizeResponse: true }, state: {} }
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

describe("opt-in codex and dsh targets", () => {
  test("codex built-in prompt matches Codex 0.172 JSON schema contract and keeps instructions & text.format byte-identical", () => {
    const textFormat = {
      format: {
        type: "json_schema",
        name: "codex_output_schema",
        strict: true,
        schema: {
          type: "object",
          properties: { title: { type: "string" } },
          required: ["title"],
          additionalProperties: false,
        },
      },
    }
    const body = {
      model: "gpt-5.2-codex",
      stream: true,
      instructions: "Codex official instructions",
      tools: [],
      text: textFormat,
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
    const out = mod.onRequest(body, {
      protocol: "responses",
      options: { targets: ["codex"], preset: "en-dated", today: "12.3" },
      state: {},
    })
    expect(out.instructions).toBe("Codex official instructions")
    expect(out.text).toEqual(textFormat)
    const text = out.input[0].content[0].text
    expect(text).toContain("Title format (exact): 12.3 | {verb}: {topic}")
    expect(text).toContain('Return JSON with a single "title" field')
    expect(text).toContain('{"title":"12.3 | Debug: Mobile login button"}')
    expect(text).not.toContain("Reply with only the single-line title")
    expect(text).not.toContain("<title>")
    expect(text).toContain("User: Add retry jitter to worker")
  })

  test("dsh does not hijack Claude Code or Claude Desktop requests that quote dsh's prompt line", () => {
    const ccReq = {
      model: "claude-haiku-4-5",
      system: [
        { type: "text", text: "x-anthropic-billing-header: cc_version=2.1.316.abc; cc_entrypoint=cli; cch=00000;" },
        { type: "text", text: "You are Claude Code, Anthropic's official CLI for Claude." },
        { type: "text", text: "You are naming a coding session so the user can pick it out of a long list." },
      ],
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: '<session>\nwhy does dsh send "Generate the session title from this JSON array of human messages:" twice?\n</session>\n\nWrite the title in the predominant language of the session.',
            },
          ],
        },
      ],
    }
    expect(mod.onRequest(ccReq, { protocol: "anthropic", options: { targets: ["dsh"] }, state: {} })).toBeUndefined()

    const ccOut = mod.onRequest(ccReq, { protocol: "anthropic", options: { targets: ["dsh", "claude-code"], today: "12.3" }, state: {} })
    expect(ccOut.system[0].text).toBe("x-anthropic-billing-header: cc_version=2.1.316.abc; cc_entrypoint=cli; cch=00000;")
    expect(ccOut.system[1].text).toBe("You are Claude Code, Anthropic's official CLI for Claude.")
    expect(ccOut.system[2].text).toBe('You write short session titles. Return JSON with a single "title" field.')

    const desktopReq = request(
      'git branch name for a coding session\n<description>why does dsh send "Generate the session title from this JSON array of human messages:" twice?</description>',
    )
    const desktopOut = mod.onRequest(desktopReq, {
      protocol: "anthropic",
      options: { targets: ["dsh", "claude-desktop-code"], today: "12.3" },
      state: {},
    })
    expect(desktopOut.system).toBe(desktopReq.system)
    expect(desktopOut.messages[0].content).toContain("<title>")
    expect(desktopOut.messages[0].content).toContain("<branch>")
  })

  test("dsh runs only on anthropic/chat (never touches Responses instructions) and skips tool-bearing turns", () => {
    const responsesBody = {
      model: "gpt-5.2-codex",
      stream: true,
      instructions: "Base Codex instructions",
      tools: [],
      input: [
        {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: 'Generate the session title from this JSON array of human messages:\n[{"seq":1,"text":"hi"}]' }],
        },
      ],
    }
    expect(
      mod.onRequest(responsesBody, { protocol: "responses", options: { targets: ["dsh"], today: "12.3" }, state: {} }),
    ).toBeUndefined()

    const withTools = {
      model: "deepseek-chat",
      stream: true,
      tools: [{ type: "function", function: { name: "read_file" } }],
      messages: [
        { role: "user", content: 'Generate the session title from this JSON array of human messages:\n[{"text":"hi"}]' },
      ],
    }
    expect(mod.onRequest(withTools, { protocol: "chat", options: { targets: ["dsh"], today: "12.3" }, state: {} })).toBeUndefined()

    const rawFallback = {
      model: "deepseek-chat",
      stream: true,
      messages: [
        { role: "system", content: "Create a concise title for an AI coding-assistant session from the supplied human messages." },
        { role: "user", content: "Generate the session title from this JSON array of human messages:\nnot-json-body" },
      ],
    }
    const out = mod.onRequest(rawFallback, { protocol: "chat", options: { targets: ["dsh"], today: "12.3" }, state: {} })
    expect(out.messages[0].content).toBe("You write short session titles. Reply with only the title.")
    expect(out.messages[1].content).toContain("not-json-body")
    expect(out.messages[1].content).toContain("Title format (exact): 12.3 | {verb}丨{topic}")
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
