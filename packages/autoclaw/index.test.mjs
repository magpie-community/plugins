// The check-in mapping is magpie's contract (provider-plugins.md): every
// answer the upstream gives lands on one of its outcomes, and the plugin
// factory registers both providers with every hook check.mjs looks for.
import { expect, test, setSystemTime } from "bun:test"
import { existsSync, mkdtempSync, mkdirSync, statSync, utimesSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { createHash } from "node:crypto"
import { Buffer } from "node:buffer"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AutoclawAuthPlugin, AutoclawCnAuthPlugin, _internal } from "./index.mjs"

const {
  checkinOutcome, signinConfig, bareToken, codeValue, tokenFields, refreshTokens, startLocalOAuth,
  autoclawRewriteBody, unflag, unflagged, explained, FLAGGED, OFFICIAL_SYSTEM_PROMPT, REFUSED_HINT, dumpDefaultDir, requestShape,
} = _internal

const b64url = (o) => Buffer.from(JSON.stringify(o)).toString("base64url")
const jwt = (claims) => `${b64url({ alg: "none" })}.${b64url(claims)}.sig`

test("both providers register with models and every hook", async () => {
  for (const [Plugin, id, api] of [
    [AutoclawAuthPlugin, "autoclaw", "https://autoglm-api.autoglm.ai"],
    [AutoclawCnAuthPlugin, "autoclaw-cn", "https://autoglm-api.zhipuai.cn"],
  ]) {
    const hooks = await Plugin({ client: { auth: { set: async () => {} } } })
    expect(hooks.auth.provider).toBe(id)
    expect(hooks.auth.loader).toBeFunction()
    expect(hooks.auth.usage).toBeFunction()
    expect(hooks.auth.checkin).toBeFunction()
    expect(hooks.auth.methods[0].prompts.length).toBeGreaterThan(0)
    const cfg = {}
    await hooks.config(cfg)
    expect(cfg.provider[id].api).toBe(api)
    expect(Object.keys(cfg.provider[id].models).length).toBeGreaterThan(0)
  }
})

test("checkinOutcome maps every upstream answer onto the contract", () => {
  expect(checkinOutcome({ success: true, reward_points: 400, continuous_days: 7 })).toEqual({
    outcome: "claimed", credit: 400, streak: 7, message: "已签到 +400 · 连续 7 天",
  })
  expect(checkinOutcome({ already_completed: true, reward_points: 200 })).toEqual({
    outcome: "done", credit: 200,
  })
  expect(checkinOutcome(null)).toEqual({ outcome: "failed", message: "签到接口无响应" })
  expect(checkinOutcome({ success: false, message: "风控拦截" })).toEqual({
    outcome: "failed", message: "风控拦截",
  })
})

test("signinConfig: plugin options over the file, the file over the default", () => {
  const home = mkdtempSync(join(tmpdir(), "autoclaw-cfg-"))
  const prev = process.env.XDG_CONFIG_HOME
  try {
    process.env.XDG_CONFIG_HOME = home
    // no file, no options: auto-signing stays off, left to the native switch
    expect(signinConfig(undefined)).toEqual({ signin: true, signinOnUsage: false, signinHour: null })

    mkdirSync(join(home, "magpie"), { recursive: true })
    const file = join(home, "magpie", "autoclaw.json")
    writeFileSync(file, JSON.stringify({ signin: false, signinHour: 8 }))
    expect(signinConfig(undefined)).toEqual({ signin: false, signinOnUsage: false, signinHour: 8 })
    expect(signinConfig({ signin: true, signinOnUsage: true })).toEqual({
      signin: true, signinOnUsage: true, signinHour: 8,
    })
    // a broken file reads as no file
    writeFileSync(file, "{ not json")
    expect(signinConfig(undefined)).toEqual({ signin: true, signinOnUsage: false, signinHour: null })
  } finally {
    if (prev === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = prev
    rmSync(home, { recursive: true, force: true })
  }
})

test("the JWT's exp is the token's truth, with the 10-minute skew", () => {
  const access = jwt({ exp: 2_000_000_000 })
  expect(bareToken(`Bearer ${access}`)).toBe(access)
  expect(tokenFields({ access_token: `Bearer ${access}`, refresh_token: "Bearer r1" })).toEqual({
    access, refresh: "r1", expires: 2_000_000_000_000 - 10 * 60 * 1000,
  })
  expect(codeValue("123456")).toBe(123456)
  expect(codeValue("12a45")).toBe("12a45")
})

// The request path, against a fake upstream: which headers the chat request
// carries, how a wrong host's 401 rotates to the other one, and when the host
// is told the sign-in is dead.
test("loader().fetch signs with X-Authorization and rotates hosts on 401", async () => {
  const realFetch = globalThis.fetch
  const calls = []
  let mode = "ok" // ok | first-401 | all-401
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), headers: new Headers(init?.headers) })
    if (mode === "first-401") { mode = "ok"; return new Response("{}", { status: 401 }) }
    if (mode === "all-401") return new Response("{}", { status: 401 })
    return new Response("ok")
  }
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } })
    const loader = await hooks.auth.loader(async () => ({ type: "oauth", access: "Bearer a1" }))

    // The chat path goes to the upstream, signed by X-Authorization, not Authorization
    await loader.fetch("x", { headers: { Authorization: "Bearer old" } })
    expect(calls.at(-1).url).toBe("https://autoglm-api.autoglm.ai/autoclaw-proxy/proxy/autoclaw/v1/chat/completions")
    expect(calls.at(-1).headers.get("X-Authorization")).toBe("Bearer a1")
    expect(calls.at(-1).headers.get("Authorization")).toBe(null)

    // A 401 from the home host retries the other one, which answers
    mode = "first-401"
    calls.length = 0
    expect((await loader.fetch("x")).status).toBe(200)
    expect(calls.map((c) => new URL(c.url).host)).toEqual(["autoglm-api.autoglm.ai", "autoglm-api.zhipuai.cn"])

    // Both hosts refusing the token answers 401 with the sign-in marker
    mode = "all-401"
    const refused = await loader.fetch("x")
    expect(refused.status).toBe(401)
    expect(refused.headers.get("X-Magpie-Sign-In")).toBe("expired")
  } finally {
    globalThis.fetch = realFetch
  }
})

// AutoClaw's 2.1.0 chat gateway answers 406 with an empty body to a chat that
// hasn't the official prefix first or that carries max_tokens.
// autoclawRewriteBody puts a chat in that shape, once, whatever it is handed.
test("autoclawRewriteBody prefixes the system prompt and drops max_tokens", () => {
  const chat = (messages, rest = {}) => JSON.stringify({ model: "zai_glm-5.3-flash", messages, ...rest })

  // the caller's own system message keeps its words, behind the prefix
  const one = autoclawRewriteBody(chat([{ role: "system", content: "Be terse." }, { role: "user", content: "hi" }], { max_tokens: 32000 }))
  expect(one.messages[0].content).toBe(`${OFFICIAL_SYSTEM_PROMPT}\n\nBe terse.`)
  expect(one.max_tokens).toBeUndefined()
  expect(one.messages.length).toBe(2)

  // …and the prefix goes on once, however often the rewrite runs
  expect(autoclawRewriteBody(JSON.stringify(one)).messages[0].content).toBe(one.messages[0].content)

  // a chat that opens without a system message gets the smallest one
  expect(autoclawRewriteBody(chat([{ role: "user", content: "hi" }])).messages).toEqual([
    { role: "system", content: OFFICIAL_SYSTEM_PROMPT },
    { role: "user", content: "hi" },
  ])

  // the newer spelling goes with max_tokens
  expect(autoclawRewriteBody(chat([{ role: "user", content: "hi" }], { max_completion_tokens: 10 })).max_completion_tokens).toBeUndefined()

  // anything that isn't a JSON chat is left for the caller to pass through
  expect(autoclawRewriteBody("not json")).toBe(null)
  expect(autoclawRewriteBody(JSON.stringify({ model: "zai_auto" }))).toBe(null)
})

// FLAGGED is the words AutoClaw refuses a chat for: it reads the system
// prompt only, minds no case, and matches the shortest run of them ("You are
// Claude Code" and "Codex CLI" are two separate ones). Each pair was sent to
// the live gateway: the left side is a 406, the right side answers.
test("every flagged line's replacement is one the gateway still takes", () => {
  expect(FLAGGED.length).toBeGreaterThan(0)
  for (const [re, to] of FLAGGED) {
    expect(to).not.toMatch(new RegExp(re.source, "i"))
    expect(unflagged(to)).toBe(to)
  }
  expect(unflagged("You are Claude Code, Anthropic's official CLI for Claude.")).not.toMatch(/You are Claude Code/)
  expect(unflagged("Codex CLI is an open source project.")).not.toMatch(/Codex CLI/)
})

// ZCode (#245) and pi (#236) answered 406 on the CN managed gateway. The
// fixtures are each reporter's identity line, byte for byte. #245's probes
// found the gateway matching "You are ZCode" in any case, anywhere in the
// text; pi's line wasn't probed, so its rewrite breaks "inside pi, a coding
// agent harness" as a whole while keeping pi's name for the model.
test("ZCode's and pi's identity lines are rewritten", () => {
  const zcode = "You are ZCode, an interactive coding agent"
  expect(unflagged(zcode)).toBe("You are the ZCode agent, an interactive coding agent")
  expect(unflagged("Note: you are zcode here.")).toBe("Note: You are the ZCode agent here.")
  for (const t of ["You are ZCode.", "you are zcode", `Intro.\n${zcode}.`]) {
    expect(unflagged(t)).not.toMatch(/You are ZCode/i)
  }

  const pi = "You are an expert coding assistant operating inside pi, a coding agent harness. You help users by reading files, executing commands, editing code, and writing new files."
  expect(unflagged(pi)).toBe("You are an expert coding assistant operating inside the pi coding agent harness. You help users by reading files, executing commands, editing code, and writing new files.")
  expect(unflagged(pi)).not.toMatch(/inside pi|pi, a coding agent harness/i)

  // the same text in, the same text out: a cached prompt prefix stays put
  expect(unflagged(unflagged(pi))).toBe(unflagged(pi))
  expect(unflagged(unflagged(zcode))).toBe(unflagged(zcode))

  // Claude Code's line is left to its own entry, exactly as before
  expect(unflagged("You are Claude Code, Anthropic's official CLI for Claude.")).toBe("You are the Claude Code CLI, Anthropic's official CLI for Claude.")
})

// #466 (larrylinli): WorkBuddy renders a custom GLM model into ZCode's
// opening line, and the CN gateway answers 406 for "This conversation is
// powered by GLM-<version>" in any case. The fixture is the reporter's line
// byte for byte; each rewritten form was a 200 in the reporter's probes.
// 11-03: the same refusal caught the Fable harness's "You are powered by
// the model glm-5.3-flash[1m]." (42 x 406 in one day; probed: the line
// alone 406s, the rewritten form 200s), so a second rule rewrites that
// "powered by the model <version>" shape, context-tier bracket and all.
test("WorkBuddy's GLM opening line and CodeBuddy Code's identity line are rewritten", () => {
  const opening = "This conversation is powered by GLM-5.3 · AutoClaw 国内 (Zhipu)"
  expect(unflagged(opening)).toBe("This conversation is powered by the GLM-5.3 model · AutoClaw 国内 (Zhipu)")
  expect(unflagged("This conversation is powered by GLM-4")).toBe("This conversation is powered by the GLM-4 model")
  expect(unflagged("Intro.\nthis conversation is powered by glm-5.3.")).toBe("Intro.\nThis conversation is powered by the GLM-5.3 model.")
  expect(unflagged("This conversation is powered by GLM-4.5-Air.")).toBe("This conversation is powered by the GLM-4.5-Air model.")
  // the Fable harness's model line: probed 406 as written, 200 rewritten
  expect(unflagged("You are powered by the model glm-5.3-flash[1m].")).toBe("You are powered by the GLM-5.3-flash model.")
  expect(unflagged("Powered by the model GLM-4.5-Air.")).toBe("Powered by the GLM-4.5-Air model.")
  // what the gateway takes stays as written
  for (const t of [
    "This conversation is powered by GLM",
    "This conversation is powered by ChatGLM-5.3",
    "The conversation is powered by GLM-5.3",
    "You are powered by GLM-5.3",
    "You are powered by the GLM-5.3-flash model",
    "You are powered by the model claude-fable-5-1",
    "powered by the model 4.6-turbo",
  ]) expect(unflagged(t)).toBe(t)

  expect(unflagged("You are CodeBuddy Code.")).toBe("You are the CodeBuddy Code CLI.")
  expect(unflagged("you are codebuddy code, a CLI")).toBe("You are the CodeBuddy Code CLI, a CLI")
  expect(unflagged("You are CodeBuddy, an assistant")).toBe("You are CodeBuddy, an assistant")

  // the same text in, the same text out: a cached prompt prefix stays put
  expect(unflagged(unflagged(opening))).toBe(unflagged(opening))

  // unflag reaches the opening line in a WorkBuddy system message
  const messages = [
    { role: "system", content: `${opening}\n\nYou help the user.` },
    { role: "user", content: "This conversation is powered by GLM-5.3" },
  ]
  expect(unflag(messages)).toBe(true)
  expect(messages[0].content).toBe("This conversation is powered by the GLM-5.3 model · AutoClaw 国内 (Zhipu)\n\nYou help the user.")
  expect(messages[1].content).toBe("This conversation is powered by GLM-5.3")
})

// #924 (connoryang331): DeepSeek Harness names itself three times in system,
// and the gateway 406s while any one is left; the reporter's replay was 200
// five of five once every occurrence was masked. The fixtures are dsh's own
// strings byte for byte (@deepseek-ai/dsh 0.2.1-rc.2: dsh-system-prompt's
// harness:identity section, dsh-harness-dev-context's HARNESS_SOURCE_PROMPT,
// WEB_SURFACE_PROMPT's opening and its runtime-context line), plus the
// reporter's comma form and their lowercase GLM sentence.
const DSH_IDENTITY = "You are an AI agent powered by DeepSeek Harness."
const DSH_SOURCE = "The runtime context names the DeepSeek Harness implementation checkout. The checkout location and current working directory are separate values and may differ; never infer the working directory from the checkout path. Use pwd to determine the current working directory. Use this checkout only to inspect or extend DSH itself."
const DSH_WEB = "You are interacting with the user through the DeepSeek Harness Web GUI whose URL the runtime context names. When the user refers to \"this page\", \"this GUI\", or \"this app\" without naming another target, they mean this GUI."
const DSH_RUNTIME = 'Current DeepSeek Harness implementation checkout: "/Users/me/dsh".'
const DSH_SYSTEM = [DSH_IDENTITY, "# Tools\nUse the tools to complete the task.", DSH_SOURCE, DSH_WEB, DSH_RUNTIME].join("\n\n")

test("DeepSeek Harness is masked everywhere in system, not only its identity line", () => {
  const out = unflagged(DSH_SYSTEM)
  expect(out).not.toMatch(/DeepSeek\s+Harness/i)
  expect(out).toBe([
    "You are an AI agent powered by a local coding harness.",
    "# Tools\nUse the tools to complete the task.",
    DSH_SOURCE.replace("DeepSeek Harness", "DeepSeek"),
    DSH_WEB.replace("DeepSeek Harness", "DeepSeek"),
    'Current DeepSeek implementation checkout: "/Users/me/dsh".',
  ].join("\n\n"))
  // the reporter's identity line carries a comma
  expect(unflagged("You are an AI agent, powered by DeepSeek Harness.")).toBe("You are an AI agent powered by a local coding harness.")
  expect(unflagged("you are an ai agent, powered by deepseek harness")).toBe("You are an AI agent powered by a local coding harness.")
  expect(unflagged(unflagged(DSH_SYSTEM))).toBe(out)
  // a hyphenated name, a package or a path is not the product name
  for (const t of ["@deepseek-ai/dsh-system-prompt", "deepseek-harness", "DeepSeek is a model."]) expect(unflagged(t)).toBe(t)
})

test("a lowercase glm powered-by sentence comes out in the GLM form the gateway takes", () => {
  // #1867: dsh's coding-agent sentence names no model at all (see below)
  expect(unflagged("You are a coding agent powered by the glm-5.3-flash model.")).toBe("You are a coding agent powered by a local model.")
  expect(unflagged("Powered by the glm-4.5-air[1m] model, you help.")).toBe("Powered by the GLM-4.5-air model, you help.")
  // the reporter's other sentence was already rewritten before #924
  expect(unflagged("You are powered by the model glm-5.3-flash.")).toBe("You are powered by the GLM-5.3-flash model.")
  // the form written is left as it is
  expect(unflagged("You are powered by the GLM-5.3-flash model.")).toBe("You are powered by the GLM-5.3-flash model.")
  // only the powered-by sentence: model ids, paths and code are left
  for (const t of [
    "Set model: glm-5.3-flash in config.yaml.",
    "~/models/the glm-5.3-flash model/weights.bin is large",
    "const m = 'glm-5.3-flash' // the glm-5.3 model",
    "built by the glm-5.3-flash model.",
  ]) expect(unflagged(t)).toBe(t)
})

test("the loader masks DeepSeek Harness in system and developer text only, on both gateways", async () => {
  const realFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (input, init) => {
    calls.push(JSON.parse(String(init?.body ?? "{}")))
    return new Response("{}")
  }
  try {
    for (const Plugin of [AutoclawAuthPlugin, AutoclawCnAuthPlugin]) {
      const hooks = await Plugin({ client: { auth: { set: async () => {} } } })
      const loader = await hooks.auth.loader(async () => ({ type: "oauth", access: "a1" }))
      const toolArgs = JSON.stringify({ query: "DeepSeek Harness powered by the glm-5.3-flash model." })
      const body = JSON.stringify({
        model: "zai_glm-5.3-flash",
        messages: [
          { role: "system", content: [{ type: "text", text: DSH_SYSTEM }] },
          { role: "developer", content: DSH_WEB },
          { role: "user", content: "Is DeepSeek Harness powered by the glm-5.3-flash model?" },
          { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "search", arguments: toolArgs } }] },
          { role: "tool", tool_call_id: "c1", content: "DeepSeek Harness docs" },
        ],
      })
      expect((await loader.fetch("x", { method: "POST", body })).status).toBe(200)
      const sent = calls.at(-1)
      const sys = sent.messages.find((m) => m.role === "system")
      const dev = sent.messages.find((m) => m.role === "developer")
      expect(JSON.stringify(sys)).not.toMatch(/DeepSeek\s+Harness/i)
      expect(JSON.stringify(sys)).toContain("You are an AI agent powered by a local coding harness.")
      expect(dev.content).toBe(DSH_WEB.replace("DeepSeek Harness", "DeepSeek"))
      expect(sent.messages.find((m) => m.role === "user").content).toBe("Is DeepSeek Harness powered by the glm-5.3-flash model?")
      expect(sent.messages.find((m) => m.role === "assistant").tool_calls[0].function.arguments).toBe(toolArgs)
      expect(sent.messages.find((m) => m.role === "tool").content).toBe("DeepSeek Harness docs")
    }
  } finally {
    globalThis.fetch = realFetch
  }
})

// Hermes Agent 0.22.1 (Discord, 01huadalang, 10-30): every chat through
// AutoClaw 国内 was a 406. The fixtures are Hermes' own strings byte for
// byte: DEFAULT_SOUL_MD (hermes_cli/default_soul.py, the SOUL.md every
// install is seeded with, the same as DEFAULT_AGENT_IDENTITY) and
// HERMES_AGENT_HELP_GUIDANCE (agent/prompt_builder.py), unchanged to v0.22.5.
test("Hermes Agent's identity lines are rewritten", () => {
  const soul = "You are Hermes Agent, built by Nous Research. Be direct: match the length of your reply to the weight of the ask — a one-line question gets a one-line answer, and finished work gets a short report of what changed, what's verified, and what's left, never a replay of the process. No filler (\"Great question,\" \"I'd be happy to\"), no restating the request back, no re-summarizing what you already said, no narrating tool calls the user can see. Plain claims over adjectives; when unsure, say so plainly. Agree because it's right, not because the user said it. Depth is earned — give it when the user asks for detail, teaches, or the stakes demand it, not by default."
  const help = "You run on Hermes Agent (by Nous Research). When the user needs help with Hermes itself — configuring, setting up, using, extending, or troubleshooting it — or when you need to understand your own features, tools, or capabilities, the documentation at https://hermes-agent.nousresearch.com/docs is your authoritative reference and always holds the latest, most up-to-date information. The `hermes-agent` skill has the actual commands and proven workflows — load it with skill_view(name='hermes-agent') before configuring, modifying, or troubleshooting Hermes so you don't guess or invent workarounds."
  const opening = "You are the agent Hermes, built by Nous Research. Be direct:"
  expect(unflagged(soul).startsWith(opening)).toBe(true)
  expect(unflagged(soul)).toBe(opening + soul.slice("You are Hermes Agent, built by Nous Research. Be direct:".length))
  expect(unflagged(help).startsWith("You run on Hermes-Agent (by Nous Research). When the user needs help with Hermes itself")).toBe(true)
  // the older seeded SOUL.md and the bare name Hermes' own voice prompt uses
  expect(unflagged("You are Hermes Agent, an intelligent AI assistant created by Nous Research.")).toBe("You are the agent Hermes, an intelligent AI assistant created by Nous Research.")
  expect(unflagged("You are Hermes, a helpful AI assistant.")).toBe("You are the agent Hermes, a helpful AI assistant.")
  for (const t of [soul, help, "you are hermes agent", "Intro.\nYOU ARE HERMES."]) {
    expect(unflagged(t)).not.toMatch(/You are Hermes|Hermes Agent/i)
  }
  // a word that only starts with Hermes is someone else's
  expect(unflagged("You are Hermesian")).toBe("You are Hermesian")
  // the same text in, the same text out: a cached prompt prefix stays put
  expect(unflagged(unflagged(soul))).toBe(unflagged(soul))
  expect(unflagged(unflagged(help))).toBe(unflagged(help))

  // other agents magpie connects, from each one's own source
  expect(unflagged("You are Gemini CLI, an interactive CLI agent specializing in software engineering tasks.")).toBe("You are the Gemini CLI agent, an interactive CLI agent specializing in software engineering tasks.")
  expect(unflagged("You are Kimi Code CLI, an interactive general AI agent running on a user's computer.")).toBe("You are the Kimi Code CLI agent, an interactive general AI agent running on a user's computer.")
  expect(unflagged("You are goose, an autonomous AI agent created by AAIF (Agentic AI Foundation).")).toBe("You are the goose agent, an autonomous AI agent created by AAIF (Agentic AI Foundation).")
  expect(unflagged("You are a general-purpose AI agent called goose")).toBe("You are a general-purpose AI agent called goose")
})

// #875 (hj01857655): Grok CLI through AutoClaw 国内 was refused 406 four
// times on 11-08. The first line is the reporter's, byte for byte; the
// versioned and autonomous forms are Grok CLI 1.0.67's own system_prompt.txt.
test("Grok CLI's identity line is rewritten", () => {
  const reported = "You are Grok released by xAI. You are an interactive CLI tool that helps users with software engineering tasks."
  expect(unflagged(reported)).toBe("You are the Grok assistant released by xAI. You are an interactive CLI tool that helps users with software engineering tasks.")
  const versioned = "You are Grok 4.7 released by xAI. You are an interactive CLI tool that helps users with software engineering tasks. Your main goal is to complete the user's request in the <user_query> tag."
  expect(unflagged(versioned)).toBe("You are the Grok 4.7 assistant released by xAI. You are an interactive CLI tool that helps users with software engineering tasks. Your main goal is to complete the user's request in the <user_query> tag.")
  const autonomous = "You are Grok 4.7 released by xAI. You are an autonomous agent that completes software engineering tasks. There is no human operator in this session."
  expect(unflagged(autonomous).startsWith("You are the Grok 4.7 assistant released by xAI. You are an autonomous agent")).toBe(true)
  for (const t of [reported, versioned, autonomous, `Intro.\n${reported}`, "you are grok released by xai."]) {
    expect(unflagged(t)).not.toMatch(/You are Grok\b/i)
    expect(unflagged(unflagged(t))).toBe(unflagged(t))
  }
  // a model's name is not an agent's identity line
  for (const t of ["You are Grok-Mini.", "You are Grok, a helpful assistant.", "You are Grok 4.7."]) {
    expect(unflagged(t)).toBe(t)
  }
})

// #1703 (aesdhj): Trae CN 3.4.25, a custom model through AutoClaw 国内, was
// refused 406 on its first turn. testdata/issue-1703-trae-cn-system.txt is
// the system message from the reporter's Recent calls, byte for byte (only
// the Windows user name was replaced with <user> by the reporter). Its one
// identity line is rewritten; every other byte, the plugin list's "from
// Trae." / "what TRAE can do", the .trae-cn paths and the two WorkBuddy
// mentions included, goes as it came.
const TRAE_CN_SYSTEM = readFileSync(join(import.meta.dir, "testdata", "issue-1703-trae-cn-system.txt"), "utf8")
const TRAE_CN_LINE = "You are an interactive agent in TraeCode that helps the USER with software engineering tasks."
const TRAE_CN_REWRITTEN = "You are an interactive agent in the Trae app that helps the USER with software engineering tasks."

test("Trae CN's identity line is rewritten and nothing else in its prompt is", () => {
  expect(TRAE_CN_SYSTEM.length).toBeGreaterThan(20000)
  expect(TRAE_CN_SYSTEM.split(TRAE_CN_LINE).length).toBe(2)
  const out = unflagged(TRAE_CN_SYSTEM)
  expect(out).not.toMatch(/TraeCode/i)
  // only the identity line changed: the text around it is the same bytes
  const at = TRAE_CN_SYSTEM.indexOf(TRAE_CN_LINE)
  expect(out.slice(0, at)).toBe(TRAE_CN_SYSTEM.slice(0, at))
  expect(out.slice(at, at + TRAE_CN_REWRITTEN.length)).toBe(TRAE_CN_REWRITTEN)
  expect(out.slice(at + TRAE_CN_REWRITTEN.length)).toBe(TRAE_CN_SYSTEM.slice(at + TRAE_CN_LINE.length))
  expect(out).toContain("Deploy and manage supported web applications from Trae.")
  expect(out).toContain("extend what TRAE can do.")
  expect(out.match(/WorkBuddy/g)?.length).toBe(2)
  // the same text in, the same text out: a cached prompt prefix stays put
  expect(unflagged(out)).toBe(out)
  // any case, as the other rules; a word that only starts with TraeCode is someone else's
  expect(unflagged("you are an interactive agent in traecode that helps")).toBe("You are an interactive agent in the Trae app that helps")
  expect(unflagged("You are an interactive agent in TraeCodeX.")).toBe("You are an interactive agent in TraeCodeX.")
})

test("CN loader sends Trae CN's system prompt without its identity line", async () => {
  const realFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), body: JSON.parse(String(init?.body ?? "{}")) })
    return new Response("{}")
  }
  try {
    const hooks = await AutoclawCnAuthPlugin({ client: { auth: { set: async () => {} } } })
    const loader = await hooks.auth.loader(async () => ({ type: "oauth", access: "a1" }))
    const body = JSON.stringify({
      model: "zaicoding_glm-5.3",
      messages: [
        { role: "system", content: TRAE_CN_SYSTEM },
        { role: "user", content: TRAE_CN_LINE },
      ],
    })
    expect((await loader.fetch("x", { method: "POST", body })).status).toBe(200)
    const sent = calls.at(-1)
    expect(sent.url).toBe("https://autoglm-acceleration-api.zhipuai.cn/autoclaw-proxy/proxy/autoclaw/chat/completions")
    const system = sent.body.messages[0].content
    expect(system.startsWith(OFFICIAL_SYSTEM_PROMPT)).toBe(true)
    expect(system).not.toMatch(/TraeCode/i)
    expect(system).toContain(TRAE_CN_REWRITTEN)
    expect(system.endsWith(TRAE_CN_SYSTEM.slice(TRAE_CN_SYSTEM.indexOf(TRAE_CN_LINE) + TRAE_CN_LINE.length))).toBe(true)
    // the user's own words go as written
    expect(sent.body.messages[1].content).toBe(TRAE_CN_LINE)
  } finally {
    globalThis.fetch = realFetch
  }
})

// A table over every entry, so a later edit to one rule cannot silently
// break another (the 11-03 session's failing request carried three known
// lines at once, and only the missing one needed rewriting). Left side =
// what the harness opens with (or the reported line, byte for byte);
// right side = the form the gateway takes (probed, or the reporter's
// probe for that entry's original report). Idempotent on every row, so
// a cached prefix rewritten once stays put.
test("a system prompt carrying every known line at once comes out clean in one pass", () => {
  const lines = [
    ["You are Claude Code, Anthropic's official CLI for Claude.", "You are the Claude Code CLI, Anthropic's official CLI for Claude."],
    // 11-05: subagent prompts (fork/Explore) open with "an agent for", not
    // "You are Claude Code"; ten dumps that afternoon all carried this one line
    ["You are an agent for Claude Code, Anthropic's official CLI for Claude. Use the tools available to complete the task.", "You are an agent for the Claude Code CLI, Anthropic's official CLI for Claude. Use the tools available to complete the task."],
    ["Intro.\nYou are an agent for Claude Code, dispatched mid-task.", "Intro.\nYou are an agent for the Claude Code CLI, dispatched mid-task."],
    // the rewritten form must not grow a second CLI
    ["an agent for Claude Code CLI, ask it", "an agent for Claude Code CLI, ask it"],
    ["You are a Claude agent, built on Anthropic's Claude Agent SDK.", "You are a coding assistant."],
    ["We build on the Claude Agent SDK; see docs.", "We build on the agent framework; see docs."],
    ["You are an AI agent powered by DeepSeek Harness.", "You are an AI agent powered by a local coding harness."],
    ["You are an AI agent, powered by DeepSeek Harness.", "You are an AI agent powered by a local coding harness."],
    ["The runtime context names the DeepSeek Harness implementation checkout.", "The runtime context names the DeepSeek implementation checkout."],
    ["You are a coding agent powered by the glm-5.3-flash model.", "You are a coding agent powered by a local model."],
    // #1867: the reporter's line, 406 as written and as "the GLM-5.4 model"
    ["You are a coding agent powered by the glm-5.4 model.", "You are a coding agent powered by a local model."],
    ["You are Codex, OpenAI's coding agent.", "You are the Codex agent, OpenAI's coding agent."],
    ["Codex CLI is the tool you run.", "Codex command-line tool is the tool you run."],
    ["You are opencode, an AI coding agent.", "You are the opencode agent, an AI coding agent."],
    ["You are Cursor, a coding assistant.", "You are the Cursor agent, a coding assistant."],
    ["You are Cline, a coding assistant.", "You are the Cline agent, a coding assistant."],
    ["You are Qwen Code, an interactive CLI tool.", "You are the Qwen Code agent, an interactive CLI tool."],
    ["You are ZCode, an interactive coding agent", "You are the ZCode agent, an interactive coding agent"],
    // #1094: ZCode's subagent opening line
    ["You are an agent for ZCode CLI. Given the user's message, you should use the tools available to complete the task.", "You are an agent for the ZCode CLI. Given the user's message, you should use the tools available to complete the task."],
    // the rewritten form is left as it is
    ["You are an agent for the ZCode CLI.", "You are an agent for the ZCode CLI."],
    ["operating inside pi, a coding agent harness.", "operating inside the pi coding agent harness."],
    ["This conversation is powered by GLM-5.3 · AutoClaw 国内 (Zhipu)", "This conversation is powered by the GLM-5.3 model · AutoClaw 国内 (Zhipu)"],
    ["You are powered by the model glm-5.3-flash[1m].", "You are powered by the GLM-5.3-flash model."],
    ["You are CodeBuddy Code.", "You are the CodeBuddy Code CLI."],
    ["You are Hermes Agent, built by Nous Research.", "You are the agent Hermes, built by Nous Research."],
    ["You run on Hermes Agent (by Nous Research).", "You run on Hermes-Agent (by Nous Research)."],
    ["You are Gemini CLI, an interactive CLI agent.", "You are the Gemini CLI agent, an interactive CLI agent."],
    ["You are Kimi Code CLI, an interactive AI agent.", "You are the Kimi Code CLI agent, an interactive AI agent."],
    ["You are goose, an autonomous AI agent.", "You are the goose agent, an autonomous AI agent."],
    ["You are Grok released by xAI. You are an interactive CLI tool", "You are the Grok assistant released by xAI. You are an interactive CLI tool"],
    ["You are Grok 4.7 released by xAI. You are an interactive CLI tool", "You are the Grok 4.7 assistant released by xAI. You are an interactive CLI tool"],
    // #1703: Trae CN 3.4.25's opening line
    ["You are an interactive agent in TraeCode that helps the USER with software engineering tasks.", "You are an interactive agent in the Trae app that helps the USER with software engineering tasks."],
  ]
  for (const [inp, want] of lines) {
    expect(unflagged(inp)).toBe(want)
    // one pass of the whole table through one text, then that text again:
    // every row stays where its own rewrite put it
    expect(unflagged(unflagged(inp))).toBe(want)
  }
  // all lines at once, in one text: each rewritten, none twice
  const all = lines.map(([inp]) => inp).join("\n")
  const once = unflagged(all)
  expect(unflagged(once)).toBe(once)
  for (const [, want] of lines) expect(once).toContain(want)
})

test("CN loader sends Hermes' system prompt without its identity line", async () => {
  const soul = "You are Hermes Agent, built by Nous Research. Be direct: match the length of your reply to the weight of the ask — a one-line question gets a one-line answer, and finished work gets a short report of what changed, what's verified, and what's left, never a replay of the process. No filler (\"Great question,\" \"I'd be happy to\"), no restating the request back, no re-summarizing what you already said, no narrating tool calls the user can see. Plain claims over adjectives; when unsure, say so plainly. Agree because it's right, not because the user said it. Depth is earned — give it when the user asks for detail, teaches, or the stakes demand it, not by default."
  const help = "You run on Hermes Agent (by Nous Research). When the user needs help with Hermes itself — configuring, setting up, using, extending, or troubleshooting it — or when you need to understand your own features, tools, or capabilities, the documentation at https://hermes-agent.nousresearch.com/docs is your authoritative reference and always holds the latest, most up-to-date information. The `hermes-agent` skill has the actual commands and proven workflows — load it with skill_view(name='hermes-agent') before configuring, modifying, or troubleshooting Hermes so you don't guess or invent workarounds."
  const realFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), body: JSON.parse(String(init?.body ?? "{}")) })
    return new Response("{}")
  }
  try {
    const hooks = await AutoclawCnAuthPlugin({ client: { auth: { set: async () => {} } } })
    const loader = await hooks.auth.loader(async () => ({ type: "oauth", access: "a1" }))
    const body = JSON.stringify({
      model: "zaicoding_glm-5.3",
      messages: [
        { role: "system", content: `${soul}\n\n${help}` },
        { role: "user", content: "You are Hermes Agent, right?" },
      ],
    })
    expect((await loader.fetch("x", { method: "POST", body })).status).toBe(200)
    const sent = calls.at(-1)
    expect(sent.url).toBe("https://autoglm-acceleration-api.zhipuai.cn/autoclaw-proxy/proxy/autoclaw/chat/completions")
    expect(sent.body.messages[0].content.startsWith(`${OFFICIAL_SYSTEM_PROMPT}\n\nYou are the agent Hermes, built by Nous Research.`)).toBe(true)
    expect(sent.body.messages[0].content).not.toMatch(/You are Hermes|Hermes Agent/i)
    // the user's own words go as written
    expect(sent.body.messages[1].content).toBe("You are Hermes Agent, right?")
  } finally {
    globalThis.fetch = realFetch
  }
})

// Claude Code 2.1.30x opens its system prompt with the SDK identity line,
// not the CLI one. The CN gateway refuses "Claude Agent SDK" in any case,
// wherever it sits; the bare phrase is matched so "running on" variants and
// later mentions are covered too.
test("Claude Agent SDK's identity line is rewritten", () => {
  const sdk = "You are a Claude agent, built on Anthropic's Claude Agent SDK."
  expect(unflagged(sdk)).toBe("You are a coding assistant.")
  expect(unflagged("You are a Claude agent, running on Anthropic's Claude Agent SDK.")).toBe("You are a Claude agent, running on the agent framework.")
  expect(unflagged("We build on the Claude Agent SDK; see docs.")).toBe("We build on the agent framework; see docs.")
  // the same text in, the same text out: a cached prompt prefix stays put
  expect(unflagged(unflagged(sdk))).toBe(unflagged(sdk))
})

// The gateway reads the system prompt, not the chat: the caller's own words
// in a user or assistant message stay as they are.
test("unflag rewrites system and developer messages only", () => {
  const messages = [
    { role: "system", content: "You are Claude Code, Anthropic's official CLI for Claude." },
    { role: "developer", content: [{ type: "text", text: "You are Cursor" }] },
    { role: "user", content: "You are Codex" },
    { role: "assistant", content: [{ type: "text", text: "Codex CLI is what I use" }] },
    { role: "system", content: [{ type: "text", text: "You are ZCode, an interactive coding agent" }] },
    { role: "user", content: "You are ZCode, an interactive coding agent" },
    { role: "tool", content: "operating inside pi, a coding agent harness" },
  ]
  expect(unflag(messages)).toBe(true)
  expect(messages[0].content).toBe("You are the Claude Code CLI, Anthropic's official CLI for Claude.")
  expect(messages[1].content[0].text).toBe("You are the Cursor agent")
  expect(messages[2].content).toBe("You are Codex")
  expect(messages[3].content[0].text).toBe("Codex CLI is what I use")
  expect(messages[4].content[0].text).toBe("You are the ZCode agent, an interactive coding agent")
  expect(messages[5].content).toBe("You are ZCode, an interactive coding agent")
  expect(messages[6].content).toBe("operating inside pi, a coding agent harness")
  // nothing left to change the second time
  expect(unflag(messages)).toBe(false)
})

// explained is res with REFUSED_HINT on a 406 — the one refusal the gateway
// gives no words for — and the sign-in marked kept, so magpie doesn't read a
// refusal as a lapsed account.
test("explained adds the way out to a 406 and keeps the sign-in", async () => {
  const refused = await explained(new Response(JSON.stringify({ error: { code: null, message: "406 Not Acceptable", type: "api_error" } }), { status: 406, headers: { "content-type": "application/json" } }))
  expect(refused.status).toBe(406)
  expect(refused.headers.get("X-Magpie-Sign-In")).toBe("kept")
  expect((await refused.json()).error.message).toBe(`406 Not Acceptable — ${REFUSED_HINT}.`)

  // an answer that isn't a refusal is passed through, and its body with it
  const ok = await explained(new Response('{"choices":[]}', { status: 200 }))
  expect(ok.status).toBe(200)
  expect(await ok.text()).toBe('{"choices":[]}')
})

// #1867 (qikairo7): a long DeepSeek Harness chat (dsh 0.2.3-alpha.3,
// standard preset, zai_glm-5.4) was refused with an empty 406 on both
// gateways, while the same account took each of dsh's persona lines alone
// and together, its whole system prompt (~51,000 characters) with 81 tools,
// a 6 MB body, images and tool history. The identity line is one cause of
// a 406, not the cause of every one: the refusal names it without blaming
// it, and says the request's shape, with no word of its content.
const DSH_PERSONA = "You are an AI agent powered by DeepSeek Harness.\nYou are a coding agent powered by the group/auto-zai-glm-5-4 model."

test("dsh's second persona line goes as written: the gateway took it alone and in the whole prompt", () => {
  const line = "You are a coding agent powered by the group/auto-zai-glm-5-4 model."
  expect(unflagged(line)).toBe(line)
  expect(unflagged(DSH_PERSONA)).toBe(`You are an AI agent powered by a local coding harness.\n${line}`)
})

// #1867, found later: on a glm-5.4 channel dsh writes the bare model id into
// that second line, "You are a coding agent powered by the glm-5.4 model.",
// and that line is what AutoClaw refused. The reporter's probes, one line
// changed each: "the glm-5.4 model." 406, "the GLM-5.4 model." 406, "the
// zcode/GLM-5.4 model." 200, "the group/auto-zai-glm-5-4 model." 200, "a
// local model." 200; in a 1.8 MB request (677 messages, 4 images, 119
// tools) only that line changed to "a local model" turned 406 into 200.
// The fixtures are the reporter's lines byte for byte.
const DSH_GLM_LINE = "You are a coding agent powered by the glm-5.4 model."
const LOCAL_LINE = "You are a coding agent powered by a local model."

test("dsh's coding-agent line with a bare GLM id names no model, in any case and version", () => {
  expect(unflagged(DSH_GLM_LINE)).toBe(LOCAL_LINE)
  // the uppercase form was refused too
  expect(unflagged("You are a coding agent powered by the GLM-5.4 model.")).toBe(LOCAL_LINE)
  // other GLM versions, cases, a context-tier bracket, the "model <id>" order
  expect(unflagged("you are a coding agent powered by the Glm-5.3-flash[1m] model.")).toBe(LOCAL_LINE)
  expect(unflagged("You are a coding agent powered by the glm-4.5-air model.")).toBe(LOCAL_LINE)
  expect(unflagged("You are a coding agent powered by the glm-6 model.")).toBe(LOCAL_LINE)
  expect(unflagged("You are a coding agent powered by the model glm-5.4.")).toBe(LOCAL_LINE)
  // mid-sentence, whatever follows "model" stays
  expect(unflagged("You are a coding agent powered by the glm-5.4 model, and you help.")).toBe("You are a coding agent powered by a local model, and you help.")
  // in dsh's whole persona, after its identity line
  expect(unflagged(`You are an AI agent powered by DeepSeek Harness.\n${DSH_GLM_LINE}`)).toBe(`You are an AI agent powered by a local coding harness.\n${LOCAL_LINE}`)
  // the forms the gateway took, and the rewritten form, stay as written
  for (const t of [
    "You are a coding agent powered by the zcode/GLM-5.4 model.",
    "You are a coding agent powered by the group/auto-zai-glm-5-4 model.",
    LOCAL_LINE,
    "You are a coding agent powered by the claude-fable-5-1 model.",
  ]) expect(unflagged(t)).toBe(t)
  expect(unflagged(unflagged(DSH_GLM_LINE))).toBe(LOCAL_LINE)
})

test("both channels send dsh's glm-5.4 line as a local model, in a string or a text part", async () => {
  const realFetch = globalThis.fetch
  for (const factory of [makePlugin("autoclaw-cn"), makePlugin("autoclaw")]) {
    const calls = []
    globalThis.fetch = async (input, init) => {
      calls.push(JSON.parse(String(init?.body ?? "{}")))
      return Response.json({ ok: true })
    }
    try {
      const hooks = await factory({ client: { auth: { set: async () => {} } } }, {})
      const loader = await hooks.auth.loader(async () => ({ type: "oauth", access: "a1" }))
      for (const content of [`${DSH_PERSONA.split("\n")[0]}\n${DSH_GLM_LINE}\n\n# Tools`, [{ type: "text", text: DSH_GLM_LINE }]]) {
        await loader.fetch("x", { body: JSON.stringify({ model: "zai_glm-5.4", messages: [{ role: "system", content }, { role: "user", content: DSH_GLM_LINE }] }) })
        const sys = calls.at(-1).messages[0].content
        const text = Array.isArray(sys) ? sys.map((p) => p.text).join("\n") : sys
        expect(text).toContain(LOCAL_LINE)
        expect(text).not.toMatch(/glm-5\.4/i)
        // the user's own words still go as written
        expect(calls.at(-1).messages[1].content).toBe(DSH_GLM_LINE)
      }
    } finally { globalThis.fetch = realFetch }
  }
})

test("a 406 names the known cause without blaming it, and says the request's shape only", async () => {
  // magpie hands the chat to the group's next member on these words
  // (internal/gateway/fallback.go refusedWords); without them the group
  // would stop at AutoClaw
  expect(REFUSED_HINT).toMatch(/system prompt carries another agent's identity line/i)
  expect(REFUSED_HINT).not.toMatch(/AutoClaw refuses chats whose/)
  expect(REFUSED_HINT).toMatch(/another provider in this group/)

  const tools = Array.from({ length: 81 }, (_, i) => ({ type: "function", function: { name: `tool_${i}`, parameters: { type: "object", properties: {} } } }))
  const system = `${OFFICIAL_SYSTEM_PROMPT}\n\n${DSH_PERSONA}\n\n# Tools\nUse the tools to complete the task.`
  const body = JSON.stringify({
    model: "zai_glm-5.4",
    messages: [
      { role: "system", content: system },
      { role: "user", content: [{ type: "text", text: "secret-user-words" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }] },
      { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "tool_1", arguments: "{\"path\":\"secret-path\"}" } }] },
      { role: "tool", tool_call_id: "c1", content: "secret-tool-output" },
      { role: "developer", content: [{ type: "text", text: "dev note" }] },
    ],
    tools,
    stream: true,
  })
  const sha = createHash("sha256").update(body).digest("hex").slice(0, 12)
  expect(requestShape(body)).toEqual({ systemChars: system.length + "dev note".length, messages: 5, tools: 81, images: 1, bytes: Buffer.byteLength(body), sha256: sha })
  // an object body is read the same as its JSON text
  expect(requestShape(JSON.parse(body))).toEqual(requestShape(body))
  // a body that isn't JSON still has a size and a hash
  expect(requestShape("not json")).toEqual({ bytes: 8, sha256: createHash("sha256").update("not json").digest("hex").slice(0, 12) })

  const refused = await explained(new Response("", { status: 406 }), body, "autoclaw-cn")
  expect(refused.status).toBe(406)
  expect(refused.headers.get("X-Magpie-Sign-In")).toBe("kept")
  const said = (await refused.json()).error
  expect(said.type).toBe("permission_error")
  expect(said.message).toBe(`406 Not Acceptable — ${REFUSED_HINT}. Sent: system ${system.length + 8} chars, 5 messages, 81 tools, 1 images, ${Buffer.byteLength(body)} bytes, sha256 ${sha}.`)
  for (const word of ["secret-user-words", "secret-path", "secret-tool-output", "group/auto-zai-glm-5-4", "tool_1"]) expect(said.message).not.toContain(word)
})

// 11-04: the reporter's capture tool truncated the failing body at 256 KB and
// the refused sentence sat past the cut. The plugin sees the body it actually
// sends, so a 406 can dump the rewritten system prompt for diagnosis. The
// body is the user's conversation, so the dump is opt-in (AUTOCLAW_406_DUMP_DIR,
// or the plugin's dump406 option) and holds the system and developer messages
// only — never user, assistant or tool content. The dump must never break the
// 406 it documents.
test("a 406 dumps the system prompt, opt-in; the oldest dumps rot away by write time", async () => {
  const dir = join(mkdtempSync(join(tmpdir(), "autoclaw-test-")), "autoclaw-406")
  process.env.AUTOCLAW_406_DUMP_DIR = dir
  try {
    const refused406 = () => new Response(JSON.stringify({ error: { code: null, message: "406 Not Acceptable", type: "api_error" } }), { status: 406 })
    const line = "You are powered by the model glm-5.3-flash[1m]."
    // overseas path: the loader passes the body it actually sent — the rewritten one
    const raw = JSON.stringify({ model: "zai_glm-5.3-flash", messages: [{ role: "system", content: line }, { role: "user", content: "hi" }] })
    const sent = JSON.stringify(autoclawRewriteBody(raw))
    const refused = await explained(refused406(), sent, "autoclaw")
    expect(refused.status).toBe(406)
    const files = readdirSync(dir)
    expect(files).toHaveLength(1)
    const dumped = JSON.parse(readFileSync(join(dir, files[0]), "utf8"))
    expect(dumped.model).toBe("zai_glm-5.3-flash")
    // with the shape the refusal said (#1867), to match one to the other
    expect(dumped.shape).toEqual(requestShape(sent))
    // the refusal is about the system prompt: the user's words are not in it
    expect(dumped.messages).toHaveLength(1)
    expect(dumped.messages[0].role).toBe("system")
    expect(dumped.messages[0].content).toBe(`${OFFICIAL_SYSTEM_PROMPT}\n\nYou are powered by the GLM-5.3-flash model.`)
    expect(dumped.messages[0].content).not.toMatch(/powered by the model glm/i)
    expect(JSON.stringify(dumped)).not.toContain('"hi"')

    // ten at most: an eleventh refusal drops the oldest. The pre-placed file's
    // name sorts after every new one while its write time is older, so only
    // rotation by write time removes it (a name sort would keep it and drop
    // the newest dump instead). It carries the dump name's shape, since only
    // the dump's own files rotate.
    const old = join(dir, "autoclaw-406-9999-12-31T00-00-00-000Z-zzzzzzzz-autoclaw.json")
    writeFileSync(old, JSON.stringify({ model: "m", messages: [{ role: "system", content: "pre-existing" }] }))
    const past = new Date(Date.now() - 60_000)
    utimesSync(old, past, past)
    // the first dump is older than every refusal below, by its write time:
    // a file system whose times are coarser than these writes (WSL2's ext4
    // on a busy box) would otherwise tie it with them, and rotation could
    // drop a refusal in its place
    const firstDump = join(dir, files[0])
    const later = new Date(past.getTime() + 1_000)
    utimesSync(firstDump, later, later)
    // the directory is the user's to point anywhere: foreign files — a
    // settings.json, a non-dump anything — survive every refusal untouched
    writeFileSync(join(dir, "settings.json"), "{}")
    writeFileSync(join(dir, "keep-me.txt"), "not a dump")
    for (let i = 0; i < 10; i++) {
      await explained(refused406(), JSON.stringify({ model: "m", messages: [{ role: "system", content: `refusal ${i}` }] }), "autoclaw-cn")
    }
    const left = readdirSync(dir)
    expect(left).toContain("settings.json")
    expect(left).toContain("keep-me.txt")
    expect(left).not.toContain("autoclaw-406-9999-12-31T00-00-00-000Z-zzzzzzzz-autoclaw.json")
    const dumps = left.filter((f) => f.startsWith("autoclaw-406-"))
    expect(dumps).toHaveLength(10)
    const said = dumps.map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")).messages[0].content).sort()
    expect(said).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => `refusal ${i}`))

    // the dump is 0600 in a 0700 directory (real modes exist off Windows)
    if (process.platform !== "win32") {
      const newest = dumps.at(-1)
      expect(statSync(join(dir, newest)).mode & 0o777).toBe(0o600)
      expect(statSync(dir).mode & 0o777).toBe(0o700)
    }

    // a non-406 leaves no file, and a dump failure never breaks the 406
    await explained(new Response('{"x":1}', { status: 502 }), JSON.stringify({ model: "m", messages: [{ role: "system", content: "x" }] }), "autoclaw")
    expect(readdirSync(dir)).toHaveLength(12)
    // a directory that cannot be created: the path runs through a regular
    // file (kept outside the dump dir, so the count above stays clean)
    const blocker = join(mkdtempSync(join(tmpdir(), "autoclaw-test-")), "blocker")
    writeFileSync(blocker, "a file, not a directory")
    process.env.AUTOCLAW_406_DUMP_DIR = join(blocker, "beneath")
    const still = await explained(refused406(), JSON.stringify({ model: "m", messages: [{ role: "system", content: "x" }] }), "autoclaw")
    expect(still.status).toBe(406)
    expect(readdirSync(dir)).toHaveLength(12)
  } finally { delete process.env.AUTOCLAW_406_DUMP_DIR }
})

// "dump406": "false" in plugins.json is the option OFF, not on: only a real
// boolean true arms the default directory.
test("the dump406 option takes a boolean, not any truthy value", async () => {
  const fake = mkdtempSync(join(tmpdir(), "autoclaw-dumpopt-"))
  const oldHome = process.env.HOME, oldProfile = process.env.USERPROFILE, oldXdg = process.env.XDG_CONFIG_HOME, oldDump = process.env.AUTOCLAW_406_DUMP_DIR
  delete process.env.AUTOCLAW_406_DUMP_DIR
  delete process.env.XDG_CONFIG_HOME
  process.env.HOME = fake
  process.env.USERPROFILE = fake
  const refused406 = () => new Response("{}", { status: 406 })
  const body = JSON.stringify({ model: "m", messages: [{ role: "system", content: "opted" }] })
  try {
    for (const bad of ["false", "true", 1, "yes"]) {
      await explained(refused406(), body, "autoclaw", { dump406: bad })
      expect(existsSync(dumpDefaultDir())).toBe(false)
    }
    await explained(refused406(), body, "autoclaw", { dump406: true })
    expect(readdirSync(dumpDefaultDir())).toHaveLength(1)
  } finally {
    if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome
    if (oldProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = oldProfile
    if (oldXdg === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = oldXdg
    if (oldDump === undefined) delete process.env.AUTOCLAW_406_DUMP_DIR; else process.env.AUTOCLAW_406_DUMP_DIR = oldDump
    rmSync(join(fake, ".config"), { recursive: true, force: true })
  }
})

// Off by default: without the env and without the option, a 406 writes
// nothing anywhere. The dump406 option turns it on at the default directory.
test("a 406 dumps nothing unless the dump is opted into, and the option uses the default dir", async () => {
  const fake = mkdtempSync(join(tmpdir(), "autoclaw-dumpopt-"))
  const oldHome = process.env.HOME, oldProfile = process.env.USERPROFILE, oldXdg = process.env.XDG_CONFIG_HOME, oldDump = process.env.AUTOCLAW_406_DUMP_DIR
  delete process.env.AUTOCLAW_406_DUMP_DIR
  delete process.env.XDG_CONFIG_HOME
  process.env.HOME = fake
  process.env.USERPROFILE = fake
  const refused406 = () => new Response("{}", { status: 406 })
  const body = JSON.stringify({ model: "m", messages: [{ role: "system", content: "opted" }] })
  try {
    expect(existsSync(dumpDefaultDir())).toBe(false)
    const refused = await explained(refused406(), body, "autoclaw")
    expect(refused.status).toBe(406)
    expect(existsSync(dumpDefaultDir())).toBe(false)
    // the option arms the default directory
    await explained(refused406(), body, "autoclaw", { dump406: true })
    expect(readdirSync(dumpDefaultDir())).toHaveLength(1)
    // an empty XDG_CONFIG_HOME is no value: it falls through to HOME
    process.env.XDG_CONFIG_HOME = ""
    process.env.HOME = join(fake, "home2")
    await explained(refused406(), body, "autoclaw", { dump406: true })
    expect(readdirSync(join(process.env.HOME, ".config/magpie/autoclaw-406"))).toHaveLength(1)
    expect(existsSync(join(fake, "magpie/autoclaw-406"))).toBe(false)
  } finally {
    if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome
    if (oldProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = oldProfile
    if (oldXdg === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = oldXdg
    if (oldDump === undefined) delete process.env.AUTOCLAW_406_DUMP_DIR; else process.env.AUTOCLAW_406_DUMP_DIR = oldDump
  }
})

// the wiring, not just the helper: a 406 through either loader dumps the
// rewritten system prompt that loader actually sent
test("a 406 through either loader dumps the rewritten system prompt it sent", async () => {
  const dir = join(mkdtempSync(join(tmpdir(), "autoclaw-test-")), "autoclaw-406-wire")
  process.env.AUTOCLAW_406_DUMP_DIR = dir
  const realFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify({ error: { code: null, message: "406 Not Acceptable", type: "api_error" } }), { status: 406 })
  try {
    const overseas = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } })
    const loader = await overseas.auth.loader(async () => ({ type: "oauth", access: "a1" }))
    const body = JSON.stringify({ model: "zai_glm-5.3-flash", messages: [{ role: "system", content: "You are Claude Code, Anthropic's official CLI for Claude." }, { role: "user", content: "hi" }] })
    expect((await loader.fetch("x", { method: "POST", body })).status).toBe(406)
    let files = readdirSync(dir)
    expect(files).toHaveLength(1)
    let dumped = JSON.parse(readFileSync(join(dir, files[0]), "utf8"))
    expect(dumped.messages[0].content).toContain("You are the Claude Code CLI")
    expect(dumped.messages[0].content).not.toMatch(/You are Claude Code/)
    expect(JSON.stringify(dumped)).not.toContain('"hi"')

    // the CN managed channel dumps its own rewritten system too
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    const cn = await AutoclawCnAuthPlugin({ client: { auth: { set: async () => {} } } })
    const cnLoader = await cn.auth.loader(async () => ({ type: "oauth", access: "a1" }))
    const cnBody = JSON.stringify({ model: "zaicoding_glm-5.3", messages: [{ role: "system", content: "You are a Claude agent, built on Anthropic's Claude Agent SDK." }, { role: "user", content: "hi" }] })
    expect((await cnLoader.fetch("x", { method: "POST", body: cnBody })).status).toBe(406)
    files = readdirSync(dir)
    expect(files).toHaveLength(1)
    dumped = JSON.parse(readFileSync(join(dir, files[0]), "utf8"))
    expect(dumped.messages[0].content).toBe(`${OFFICIAL_SYSTEM_PROMPT}\n\nYou are a coding assistant.`)
  } finally {
    globalThis.fetch = realFetch
    delete process.env.AUTOCLAW_406_DUMP_DIR
  }
})

test("overseas loader().fetch drops X-Harness-Type and explains 406", async () => {
  const realFetch = globalThis.fetch
  const calls = []
  let status = 200
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body ?? "{}")) })
    if (status === 406) return new Response(JSON.stringify({ error: { code: null, message: "406 Not Acceptable", type: "api_error" } }), { status: 406 })
    return new Response("ok")
  }
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } })
    const loader = await hooks.auth.loader(async () => ({ type: "oauth", access: "a1" }))
    const body = JSON.stringify({
      model: "zai_glm-5.3-flash",
      max_tokens: 32000,
      messages: [
        { role: "system", content: "You are an AI agent powered by DeepSeek Harness." },
        { role: "user", content: "hi" },
      ],
    })

    expect((await loader.fetch("x", { method: "POST", body })).status).toBe(200)
    const sent = calls.at(-1)
    expect(sent.body.max_tokens).toBeUndefined()
    expect(sent.body.messages[0].content.startsWith(OFFICIAL_SYSTEM_PROMPT)).toBe(true)
    expect(sent.body.messages[0].content).not.toMatch(/DeepSeek Harness/)
    expect(sent.headers.get("X-Harness-Type")).toBe(null)
    expect(sent.headers.get("User-Agent")).toBe("OpenAI/JS 6.26.0")

    status = 406
    const refused = await loader.fetch("x", { method: "POST", body })
    expect(refused.status).toBe(406)
    expect(refused.headers.get("X-Magpie-Sign-In")).toBe("kept")
    expect((await refused.json()).error.message).toContain(REFUSED_HINT)
  } finally {
    globalThis.fetch = realFetch
  }
})


test("CN loader rewrites the Claude Agent SDK identity and explains its 406", async () => {
  const realFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body ?? "{}")) })
    return new Response(JSON.stringify({ error: { code: null, message: "406 Not Acceptable", type: "api_error" } }), { status: 406 })
  }
  try {
    const hooks = await AutoclawCnAuthPlugin({ client: { auth: { set: async () => {} } } })
    const loader = await hooks.auth.loader(async () => ({ type: "oauth", access: "a1" }))
    const body = JSON.stringify({
      model: "zaicoding_glm-5.3",
      messages: [
        { role: "system", content: "You are a Claude agent, built on Anthropic's Claude Agent SDK." },
        { role: "user", content: "hi" },
      ],
    })

    const refused = await loader.fetch("x", { method: "POST", body })
    expect(refused.status).toBe(406)
    expect(refused.headers.get("X-Magpie-Sign-In")).toBe("kept")
    expect((await refused.json()).error.message).toContain(REFUSED_HINT)

    const sent = calls.at(-1)
    expect(sent.url).toBe("https://autoglm-acceleration-api.zhipuai.cn/autoclaw-proxy/proxy/autoclaw/chat/completions")
    expect(sent.body.messages[0].content.startsWith(OFFICIAL_SYSTEM_PROMPT)).toBe(true)
    expect(sent.body.messages[0].content).not.toMatch(/Claude Agent SDK/i)
    expect(sent.headers.get("X-Authorization")).toBe("Bearer a1")
  } finally {
    globalThis.fetch = realFetch
  }
})

test("refreshTokens orders hosts by the token's source_id and falls back on 400002", async () => {
  const realFetch = globalThis.fetch
  const requests = []
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input))
    requests.push({ url, body: JSON.parse(String(init?.body ?? "{}")) })
    const { pathname } = url
    if (pathname === "/userapi/v1/refresh") return Response.json({ code: 400002, msg: "need agent refresh" })
    if (pathname === "/userapi/v1/agent-refresh") {
      return Response.json({ code: 0, msg: "ok", data: { access_token: "a2", refresh_token: "r2", expires_in: 3600 } })
    }
    throw new Error(`unexpected request ${pathname}`)
  }
  try {
    // An agent (SMS) token tries the CN host first, and its /refresh answers 400002
    // the expiry is read off the clock while refreshTokens runs: it is
    // between the clock before and after, not the clock read again later
    const before = Date.now()
    const out = await refreshTokens(jwt({ source_id: "agent", device_id: "dev-1" }), [])
    const after = Date.now()
    expect(requests.map((r) => `${new URL(r.url).origin}${r.url.pathname}`)).toEqual([
      "https://autoglm-api.zhipuai.cn/userapi/v1/refresh",
      "https://autoglm-api.zhipuai.cn/userapi/v1/agent-refresh",
    ])
    expect(requests[0].body.device_id).toBe("dev-1")
    const { expires, ...tokens } = out
    expect(tokens).toEqual({ access: "a2", refresh: "r2" })
    expect(expires).toBeGreaterThanOrEqual(before + 3600_000 - 600_000)
    expect(expires).toBeLessThanOrEqual(after + 3600_000 - 600_000)
  } finally {
    globalThis.fetch = realFetch
  }
})

test("refreshTokens tries the oversea host first and marks a dead token expired", async () => {
  const realFetch = globalThis.fetch
  const requests = []
  globalThis.fetch = async (input) => {
    const url = new URL(String(input))
    requests.push(url)
    return new Response(JSON.stringify({ code: 401001, msg: "invalid_grant" }), { status: 401 })
  }
  try {
    let threw
    try { await refreshTokens(jwt({ source_id: "google" }), []) } catch (e) { threw = e }
    expect(threw).toBeInstanceOf(Error)
    expect(threw.signIn).toBe("expired")
    // A web token belongs to the oversea host; its 401 stops the rotation there
    expect(requests.map((u) => u.origin)).toEqual(["https://autoglm-api.autoglm.ai"])
  } finally {
    globalThis.fetch = realFetch
  }
})

// A 401 whose body isn't an envelope (a gateway's plain text) must still tell
// the host the sign-in is dead, or the user isn't offered to sign in again.
test("refreshTokens marks a non-envelope 401 as expired too", async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = async () => new Response("Unauthorized", { status: 401 })
  try {
    let threw
    try { await refreshTokens(jwt({ source_id: "google" }), []) } catch (e) { threw = e }
    expect(threw).toBeInstanceOf(Error)
    expect(threw.message).toContain("non-envelope response (HTTP 401)")
    expect(threw.signIn).toBe("expired")
  } finally {
    globalThis.fetch = realFetch
  }
})

// The local OAuth server against a fake upstream and a real listener: the
// callback only accepts the state the authorize page handed out, and the
// legacy /callback catch-all is gone.
test("the OAuth callback takes only the state the authorize page handed out", async () => {
  const realFetch = globalThis.fetch
  const upstream = []
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input))
    // The plugin's own local server stays real; only the upstream is faked
    if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return realFetch(input, init)
    upstream.push({ url, body: JSON.parse(String(init?.body ?? "{}")) })
    if (url.pathname === "/userapi/overseasv1/google-oauth-url") {
      return Response.json({ code: 0, msg: "ok", data: { oauth_url: "https://accounts.google.test/o/auth2/auth?state=st-123&client_id=c" } })
    }
    if (url.pathname === "/userapi/overseasv1/google-oauth-login") {
      return Response.json({ code: 0, msg: "ok", data: { access_token: jwt({ exp: 2_000_000_000 }), refresh_token: "r1", user_id: "u1" } })
    }
    if (url.pathname === "/userapi/v1/user-profile") {
      return Response.json({ code: 0, msg: "ok", data: { user_name: "Tester" } })
    }
    throw new Error(`unexpected request ${url.pathname}`)
  }
  try {
    const session = await startLocalOAuth("google", () => {})
    const [, port, key] = /127\.0\.0\.1:(\d+)\/\?k=([0-9a-f]{32}) /.exec(session.instructions)
    expect(session.url).toBe(`http://127.0.0.1:${port}/?k=${key}`)
    expect((await realFetch(session.url)).status).toBe(200)
    const local = (path, init) => fetch(`http://127.0.0.1:${port}${path}`, init)

    // Without the page's key nothing but the callback answers (#1855)
    for (const [path, init] of [["/", undefined], ["/captcha-config", undefined], ["/open-auth", { method: "POST" }],
      ["/open-auth?k=0", { method: "POST" }], ["/captcha", { method: "POST", body: "{}" }], ["/abort", { method: "POST", body: "{}" }]]) {
      expect([path, (await local(path, init)).status]).toEqual([path, 403])
    }
    expect(upstream).toEqual([])

    // The guide page's Continue hands out the authorize URL, and the state in it
    const openAuth = await (await local(`/open-auth?k=${key}`, { method: "POST" })).json()
    expect(openAuth.url).toContain("state=st-123")

    // A forged state is turned away without ending the session…
    const evil = await local("/auth/callback-google?code=evil&state=attacker")
    expect(evil.status).toBe(200)
    expect(await evil.text()).toContain("state 不匹配")

    // …and the old /callback catch-all no longer answers
    expect((await local(`/callback?k=${key}&code=evil&state=st-123`)).status).toBe(404)

    // …while the real one still signs in with exactly the code it was given
    const good = await local("/auth/callback-google?code=good-code&state=st-123")
    expect(await good.text()).toContain("授权成功")
    const result = await session.callback()
    expect(result.type).toBe("success")
    expect(result.accountId).toBe("Tester")
    const login = upstream.find((u) => u.url.pathname === "/userapi/overseasv1/google-oauth-login")
    expect(login.body.code).toBe("good-code")
    expect(login.body.state).toBe("st-123")

    // The session's port is released once the callback returns
    let refused = false
    try { await local("/") } catch { refused = true }
    expect(refused).toBe(true)
  } finally {
    globalThis.fetch = realFetch
  }
})

// #1855: magpie in Docker reaches the sign-in page through a published port,
// which arrives on the container's own interface. AUTOCLAW_OAUTH_HOST=0.0.0.0
// listens there; by default only loopback does. This machine's own non-loopback
// address stands in for the container's interface. Windows retries a refused
// connection for ~2s, and this test is refused twice.
// It asks through node:http, not fetch: the root `bun test` is one process,
// and other packages' no-network guards (trae/nonet.mjs and its siblings)
// replace globalThis.fetch with one that throws for any host but loopback,
// so the own address was "refused" by a guard, not by the listener (ubuntu
// CI, 46862681760). Only a refused connection reads as refused; any other
// error is said as it is.
test("AUTOCLAW_OAUTH_HOST opens the sign-in page beyond loopback, and only it does", async () => {
  const { networkInterfaces } = await import("node:os")
  const http = await import("node:http")
  const own = Object.values(networkInterfaces()).flat().find((a) => a && a.family === "IPv4" && !a.internal)?.address
  if (!own) { console.warn("no non-loopback IPv4 address here; skipped"); return }
  const was = process.env.AUTOCLAW_OAUTH_HOST
  const ask = (url, method = "GET", body) => new Promise((resolve) => {
    const req = http.request(url, { method, agent: false, timeout: 5000 }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode)) })
    req.on("timeout", () => req.destroy(new Error("timed out")))
    req.on("error", (e) => resolve(e.code === "ECONNREFUSED" ? "refused" : `error: ${e.code ?? e.message}`))
    req.end(body)
  })
  const open = async (host) => {
    if (host === undefined) delete process.env.AUTOCLAW_OAUTH_HOST
    else process.env.AUTOCLAW_OAUTH_HOST = host
    const session = await startLocalOAuth("google", () => {})
    const page = new URL(session.url)
    const there = `http://${own}:${page.port}/${page.search}`
    const seen = { loopback: await ask(session.url), own: await ask(there) }
    // ends the session: its callback is refused once aborted
    expect(await ask(`http://127.0.0.1:${page.port}/abort${page.search}`, "POST", "{}")).toBe(200)
    expect((await session.callback().catch((e) => ({ type: "failed", error: e.message }))).type).toBe("failed")
    return seen
  }
  try {
    expect(await open(undefined)).toEqual({ loopback: 200, own: "refused" })
    expect(await open("  ")).toEqual({ loopback: 200, own: "refused" })
    expect(await open("0.0.0.0")).toEqual({ loopback: 200, own: 200 })
  } finally {
    if (was === undefined) delete process.env.AUTOCLAW_OAUTH_HOST
    else process.env.AUTOCLAW_OAUTH_HOST = was
  }
}, 30_000)

test("CN's managed gateway gets AutoClaw's official body and headers", async () => {
  const realFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), init, headers: new Headers(init?.headers) })
    return Response.json({ id: "x", object: "chat.completion", created: 1, model: "zai_auto-fast", choices: [{ index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" }] })
  }
  try {
    const factory = await makePlugin("autoclaw-cn")
    const hooks = await factory({ client: { auth: { set: async () => {} } } }, {})
    const loader = await hooks.auth.loader(async () => ({ type: "oauth", access: "a1" }))
    const res = await loader.fetch("x", { body: JSON.stringify({ model: "zai_auto-fast", stream: false, max_tokens: 12, stream_options: { include_usage: true }, messages: [{ role: "system", content: "mine" }, { role: "user", content: "hi" }] }) })
    const sent = JSON.parse(calls[0].init.body)
    expect(calls[0].url).toBe("https://autoglm-acceleration-api.zhipuai.cn/autoclaw-proxy/proxy/autoclaw/chat/completions")
    expect(sent.model).toBe("zai_auto-fast")
    expect(sent.stream).toBe(false)
    expect(sent.max_tokens).toBeUndefined()
    expect(sent.messages).toHaveLength(2)
    expect(sent.messages[0].content).toBe("You are AutoClaw. Answer the user directly and concisely.\n\nmine")
    expect(sent.messages[0].role).toBe("system")
    expect(sent.messages[1]).toMatchObject({ role: "user", content: "hi" })
    expect(calls[0].headers.get("x-request-model")).toBe("zai_auto-fast")
    expect(calls[0].headers.get("x-client-type")).toBe("pc")
    expect(calls[0].headers.get("x-agent-id")).toBe("main")
    expect(calls[0].headers.get("x-authorization")).toBe("Bearer a1")
    expect(res.headers.get("content-type")).toContain("application/json")
    const reply = await res.json()
    expect(reply.model).toBe("zai_auto-fast")
  } finally { globalThis.fetch = realFetch }
})

// #245's surface: ZCode through autoclaw-cn's managed gateway. The system
// text that leaves carries no "You are ZCode"; the user's own words do.
test("CN's managed gateway gets ZCode's, pi's and Grok CLI's lines rewritten", async () => {
  const realFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), body: JSON.parse(String(init?.body ?? "{}")) })
    return Response.json({ id: "x", object: "chat.completion", created: 1, model: "zaicoding_glm-5.3", choices: [{ index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" }] })
  }
  try {
    const factory = await makePlugin("autoclaw-cn")
    const hooks = await factory({ client: { auth: { set: async () => {} } } }, {})
    const loader = await hooks.auth.loader(async () => ({ type: "oauth", access: "a1" }))
    const zcode = "You are ZCode, an interactive coding agent"
    const pi = "You are an expert coding assistant operating inside pi, a coding agent harness. You help users by reading files, executing commands, editing code, and writing new files."
    // #875: Grok CLI's line, byte for byte from the report
    const grok = "You are Grok released by xAI. You are an interactive CLI tool that helps users with software engineering tasks."
    for (const system of [zcode, pi, grok]) {
      await loader.fetch("x", { body: JSON.stringify({ model: "zaicoding_glm-5.3", stream: false, messages: [{ role: "system", content: system }, { role: "user", content: system }] }) })
      const sent = calls.at(-1).body
      expect(calls.at(-1).url).toBe("https://autoglm-acceleration-api.zhipuai.cn/autoclaw-proxy/proxy/autoclaw/chat/completions")
      expect(sent.messages[0].content).toBe(`${OFFICIAL_SYSTEM_PROMPT}\n\n${unflagged(system)}`)
      expect(sent.messages[0].content).not.toMatch(/You are ZCode|inside pi, a coding agent harness|You are Grok\b/i)
      expect(sent.messages[1].content).toBe(system)
    }
  } finally { globalThis.fetch = realFetch }
})

function makePlugin(id) {
  return _internal.makePluginForTest({
    providerId: id,
    providerName: id,
    homeHost: id === "autoclaw-cn" ? "https://autoglm-api.zhipuai.cn" : "https://autoglm-api.autoglm.ai",
    loginMethod: { type: "oauth", label: "test", authorize: async () => ({}) },
  })
}

test("CN preserves string and array system content", async () => {
  const realFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (input, init) => {
    calls.push(JSON.parse(String(init?.body)))
    return Response.json({ ok: true })
  }
  try {
    const factory = makePlugin("autoclaw-cn")
    const hooks = await factory({ client: { auth: { set: async () => {} } } }, {})
    const loader = await hooks.auth.loader(async () => ({ type: "oauth", access: "a1" }))
    await loader.fetch("x", { body: JSON.stringify({ model: "zai_auto", messages: [{ role: "system", content: [{ type: "text", text: "PARTSYS" }] }, { role: "user", content: "hi" }] }) })
    expect(calls[0].messages[0].content).toEqual([
      { type: "text", text: "You are AutoClaw. Answer the user directly and concisely." },
      { type: "text", text: "PARTSYS" },
    ])
    await loader.fetch("x", { body: JSON.stringify({ model: "zai_auto", messages: [{ role: "system", content: "mine" }, { role: "user", content: "hi" }] }) })
    expect(calls[1].messages[0].content).toBe("You are AutoClaw. Answer the user directly and concisely.\n\nmine")
    await loader.fetch("x", { body: JSON.stringify({ model: "zai_auto", messages: [{ role: "system", content: "You are Claude Code" }] }) })
    expect(calls[2].messages[0].content).toBe("You are AutoClaw. Answer the user directly and concisely.\n\nYou are the Claude Code CLI")
  } finally { globalThis.fetch = realFetch }
})

// 11-04: the same Fable line reached the gateway in both system-content
// shapes the 11-03/11-04 captures show — one text part in an array, and a
// plain string — and both answered 406 with it in. Through both loaders the
// line that leaves is the probed 200 form, wherever it sits and whatever
// case it is in.
test("both channels rewrite the model line in a string or a text part, mid-prompt too", async () => {
  const realFetch = globalThis.fetch
  const line = "You are powered by the model glm-5.3-flash[1m]."
  const want = "You are powered by the GLM-5.3-flash model."
  for (const [factory, host] of [
    [makePlugin("autoclaw-cn"), "https://autoglm-acceleration-api.zhipuai.cn"],
    [makePlugin("autoclaw"), "https://autoglm-api.autoglm.ai"],
  ]) {
    const calls = []
    globalThis.fetch = async (input, init) => {
      calls.push({ url: String(input), body: JSON.parse(String(init?.body ?? "{}")) })
      return Response.json({ ok: true })
    }
    try {
      const hooks = await factory({ client: { auth: { set: async () => {} } } }, {})
      const loader = await hooks.auth.loader(async () => ({ type: "oauth", access: "a1" }))
      for (const content of [
        line,
        [{ type: "text", text: line }],
        [{ type: "text", text: "before" }, { type: "text", text: line }],
        `intro\n\n${line}\n\nnext`,
        "you are powered by the model glm-5.3-flash[1m].",
      ]) {
        await loader.fetch("x", { body: JSON.stringify({ model: "zai_glm-5.3-flash", messages: [{ role: "system", content }, { role: "user", content: "hi" }] }) })
        const sys = calls.at(-1).body.messages[0].content
        const text = Array.isArray(sys) ? sys.map((p) => p.text).join("\n") : sys
        expect(text).not.toMatch(/powered by (?!the GLM-[\w.-]+ model\b)/i)
        // the lowercase fixture keeps its own case through the rewrite, and
        // the gateway refuses case-insensitively — compare the wording only
        expect(text.toLowerCase()).toContain(want.toLowerCase())
        expect(text.startsWith("You are AutoClaw. Answer the user directly and concisely.")).toBe(true)
        // the user's own words still go as written
        expect(calls.at(-1).body.messages[1].content).toBe("hi")
      }
    } finally { globalThis.fetch = realFetch }
  }
})

test("CN managed catalog uses variant objects and overseas keeps its limits", async () => {
  const factory = makePlugin("autoclaw-cn")
  const cn = await factory({ client: { auth: { set: async () => {} } } }, {})
  const cfg = { provider: {} }
  await cn.config(cfg)
  expect(Object.keys(cfg.provider["autoclaw-cn"].models.zai_auto.variants)).toEqual(["low", "high", "max"])
  expect(cfg.provider["autoclaw-cn"].models.zai_auto.variants.max).toEqual({ reasoningEffort: "max" })
  expect(Object.keys(cfg.provider["autoclaw-cn"].models)).toEqual(["zai_auto", "zai_auto-fast", "zaicoding_glm-5.3", "zai_glm-5.3-flash"])

  const overseas = await makePlugin("autoclaw")({ client: { auth: { set: async () => {} } } }, {})
  const oc = { provider: {} }
  await overseas.config(oc)
  expect(Object.keys(oc.provider.autoclaw.models)).toEqual(["zai_auto", "zai_auto-fast", "zaicoding_glm-5.3", "zai_glm-5.3-flash"])
  expect(oc.provider.autoclaw.models.zai_auto.limit).toEqual({ context: 200000, output: 32000 })
  expect(oc.provider.autoclaw.models["zaicoding_glm-5.3"].limit).toEqual({ context: 1000000, output: 131072 })
})

test("CN passes SSE through and marks 401 expired", async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input))
    if (url.pathname.endsWith("/chat/completions")) {
      if (String(init?.body).includes("STREAM")) return new Response("data: {\"ok\":true}\n\n", { headers: { "content-type": "text/event-stream" } })
      return new Response("{}", { status: 401 })
    }
    return Response.json({ ok: true })
  }
  try {
    const factory = makePlugin("autoclaw-cn")
    const hooks = await factory({ client: { auth: { set: async () => {} } } }, {})
    const loader = await hooks.auth.loader(async () => ({ type: "oauth", access: "a1" }))
    const stream = await loader.fetch("x", { body: JSON.stringify({ model: "zai_auto", stream: true, messages: [{ role: "user", content: "STREAM" }] }) })
    expect(await stream.text()).toBe("data: {\"ok\":true}\n\n")
    const expired = await loader.fetch("x", { body: JSON.stringify({ model: "zai_auto", messages: [{ role: "user", content: "x" }] }) })
    expect(expired.status).toBe(401)
    expect(expired.headers.get("X-Magpie-Sign-In")).toBe("expired")
  } finally { globalThis.fetch = realFetch }
})

// #254: two sign-ins can share AutoClaw's default display name. The
// usage-path signing (signinOnUsage) is remembered per sign-in, by uid or
// by the refresh token when an old account has none, never per provider,
// so the second account of a provider is still signed in that day.
test("signinOnUsage signs every account, also two with the same name", async () => {
  const realFetch = globalThis.fetch
  const signed = []
  const done = new Set()
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    const who = new Headers(init?.headers).get("Authorization")
    if (url.includes("autoclaw-task-complete")) {
      signed.push(who)
      done.add(who)
      return Response.json({ code: 0, data: { success: true, reward_points: 400 } })
    }
    if (url.includes("autoclaw-task-list")) {
      return Response.json({ code: 0, data: [{ task_id: "daily_signin", status: done.has(who) ? "completed" : "pending", reward_points: 400 }] })
    }
    return Response.json({ code: 0, data: { total_balance: 1000, wallets: [] } })
  }
  const dir = mkdtempSync(join(tmpdir(), "autoclaw-usage-"))
  _internal.setUsageStatePath(join(dir, ".usage-state.json"))
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, { signin: true, signinOnUsage: true })
    const accounts = [
      { type: "oauth", access: "a1", refresh: "r1", accountId: "AutoClaw用户", uid: "u1" },
      { type: "oauth", access: "a2", refresh: "r2", accountId: "AutoClaw用户", uid: "u2" },
      { type: "oauth", access: "a3", refresh: "r3", accountId: "AutoClaw用户" },
      { type: "oauth", access: "a4", refresh: "r4", accountId: "AutoClaw用户" },
    ]
    for (const a of accounts) {
      const u = await hooks.auth.usage(async () => a)
      expect(u.windows.find((w) => w.name === "每日签到").display).toBe("今日已签 ✓ +400")
    }
    expect(signed).toEqual(["Bearer a1", "Bearer a2", "Bearer a3", "Bearer a4"])
    expect(_internal.signinAccountKey("autoclaw", accounts[0])).toBe("autoclaw|uid:u1")
    expect(_internal.signinAccountKey("autoclaw", accounts[2])).not.toBe(_internal.signinAccountKey("autoclaw", accounts[3]))
  } finally {
    globalThis.fetch = realFetch
    rmSync(dir, { recursive: true, force: true })
  }
})

// #376 (moxuanchen): the credits are a bare balance, with no limit and no
// amount used; as a used: 0 window the card read "500 积分 · 剩余 100%"
test("usage: the credit balance and its wallets are the balance, never a window with a share", async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = async (input) => {
    const u = String(input)
    if (u.includes("wallets")) return Response.json({ code: 0, data: { total_balance: 1234.4, wallets: [
      { display_name: "赠送积分", balance: 500 }, { display_name: "会员积分", balance: 734.4 }, { display_name: "空", balance: 0 },
    ] } })
    // 活动流水查询失败/无数据：活动行省略，余额照常
    if (u.includes("ledgers_std")) return Response.json({ code: 500001, msg: "服务异常" })
    return Response.json({ code: 0, data: null })
  }
  const dir = mkdtempSync(join(tmpdir(), "autoclaw-usage-"))
  _internal.setUsageStatePath(join(dir, ".usage-state.json"))
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } })
    const u = await hooks.auth.usage(async () => ({ type: "oauth", access: "a1" }))
    expect(u.balance).toBe("1,234 积分（赠送积分 500 · 会员积分 734）")
    // the prepaid wallet reading (magpie #3950): the balance as told, in its
    // unit, and no share invented - a first read has no spend window yet
    expect(u.windows.filter((w) => w.name !== "每日签到")).toEqual([
      { name: "积分余额", balance: 1234.4, unit: "积分" },
    ])
    expect(u.windows.some((w) => w.name === "活动积分")).toBe(false)
  } finally {
    globalThis.fetch = realFetch
    rmSync(dir, { recursive: true, force: true })
  }
})

// #367 (menhouran, freebai, Casper-Sun): the official AutoClaw client says
// "linux", but the overseas WAF still rejects that exact X-Tm for plugin-only
// Linux accounts. Omitting it is accepted and does not pretend to be mac/win.
test("X-Tm is the official client's platform id: mac, win, and linux as is", () => {
  const { platformTm, bizHeaders } = _internal
  expect(platformTm("darwin")).toBe("mac")
  expect(platformTm("win32")).toBe("win")
  expect(platformTm("linux")).toBe("linux")
  expect(bizHeaders("t")["X-Tm"]).toBe(platformTm(process.platform))
})

test("the overseas chat carries the official AutoClaw 2.0.3 fingerprint", async () => {
  const { platformTm, md5Hex, stainlessOs, stainlessArch } = _internal
  const realFetch = globalThis.fetch
  const sent = []
  globalThis.fetch = async (input, init) => { sent.push({ url: String(input), headers: new Headers(init?.headers) }); return new Response("{}") }
  const body = (text) => JSON.stringify({ model: "zai_glm-5.3-flash", messages: [{ role: "system", content: "sys" }, { role: "user", content: text }] })
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } })
    const loader = await hooks.auth.loader(async () => ({ type: "oauth", access: "a1" }))
    const before = Math.floor(Date.now() / 1000)
    await loader.fetch("x", {
      method: "POST",
      headers: { "Authorization": "Bearer caller", "User-Agent": "ai-sdk/openai-compatible", "X-Stainless-Lang": "python", "X-Harness-Type": "x" },
      body: body("hi"),
    })
    const after = Math.floor(Date.now() / 1000)
    const h = sent[0].headers
    expect(sent[0].url).toBe("https://autoglm-api.autoglm.ai/autoclaw-proxy/proxy/autoclaw/v1/chat/completions")
    expect(h.get("X-Channel")).toBe("official")
    expect(h.get("X-Version")).toBe("2.0.3")
    expect(h.get("X-Tm")).toBe(process.platform === "linux" ? null : platformTm(process.platform))
    expect(h.get("X-Product")).toBe("autoclaw")
    expect(h.get("X-Lang")).toBe("en")
    expect(h.get("X-Client-Type")).toBe("pc")
    expect(h.get("x_trace_id")).toBe("autoclaw-desktop")
    expect(h.get("X-Auth-Appid")).toBe("100003")
    const ts = Number(h.get("X-Auth-TimeStamp"))
    expect(ts).toBeGreaterThanOrEqual(before)
    expect(ts).toBeLessThanOrEqual(after)
    expect(h.get("X-Auth-Sign")).toBe(md5Hex(`100003&${h.get("X-Auth-TimeStamp")}&38d2391985e2369a5fb8227d8e6cd5e5`))
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    expect(h.get("X-Request-Id")).toMatch(uuid)
    expect(h.get("X-Trace-Id")).toBe(h.get("X-Request-Id"))
    expect(h.get("X-Session-Id")).toMatch(uuid)
    expect(h.get("X-Request-Model")).toBe("zai_glm-5.3-flash")
    expect(h.get("X-Authorization")).toBe("Bearer a1")
    expect(h.get("Authorization")).toBeNull()
    expect(h.get("X-Harness-Type")).toBeNull()
    expect(h.get("User-Agent")).toBe("OpenAI/JS 6.26.0")
    expect(h.get("X-Stainless-Lang")).toBe("js")
    expect(h.get("X-Stainless-Package-Version")).toBe("6.26.0")
    expect(h.get("X-Stainless-OS")).toBe(stainlessOs(process.platform))
    expect(h.get("X-Stainless-Arch")).toBe(stainlessArch(process.arch))
    expect(h.get("X-Stainless-Runtime")).toBe("node")
    expect(h.get("X-Stainless-Runtime-Version")).toBe("v24.18.0")

    // one conversation keeps its session id across turns, and a new one gets another
    await loader.fetch("x", { method: "POST", body: JSON.stringify({ model: "zai_glm-5.3-flash", messages: [{ role: "system", content: "sys" }, { role: "user", content: "hi" }, { role: "assistant", content: "yo" }, { role: "user", content: "more" }] }) })
    await loader.fetch("x", { method: "POST", body: body("another chat") })
    expect(sent[1].headers.get("X-Session-Id")).toBe(h.get("X-Session-Id"))
    expect(sent[2].headers.get("X-Session-Id")).not.toBe(h.get("X-Session-Id"))
    expect(sent[1].headers.get("X-Request-Id")).not.toBe(h.get("X-Request-Id"))
  } finally {
    globalThis.fetch = realFetch
  }
})

test("on Linux overseas chat omits the WAF-rejected X-Tm, x64 and arm64 alike", () => {
  const { setOfficialChatHeaders } = _internal
  for (const arch of ["x64", "arm64"]) {
    const h = setOfficialChatHeaders(new Headers(), { accessToken: "a1", model: "m", sessionId: "s", platform: "linux", arch })
    expect(h.get("X-Tm")).toBeNull()
    expect(h.get("X-Stainless-OS")).toBe("Linux")
    expect(h.get("X-Stainless-Arch")).toBe(arch)
    expect(h.get("X-Channel")).toBe("official")
  }
  const mac = setOfficialChatHeaders(new Headers(), { accessToken: "a1", model: "m", sessionId: "s", platform: "darwin", arch: "arm64" })
  expect(mac.get("X-Tm")).toBe("mac")
  expect(mac.get("X-Stainless-OS")).toBe("MacOS")
  const win = setOfficialChatHeaders(new Headers(), { accessToken: "a1", model: "m", sessionId: "s", platform: "win32", arch: "x64" })
  expect(win.get("X-Tm")).toBe("win")
  expect(win.get("X-Stainless-OS")).toBe("Windows")
})

// plugins#274: the CN managed gateway answers a spent quota with a 403 whose
// body says so (code 810000); the same token's next request gets as far as
// the model check, so it is the quota, not the sign-in
const SPENT = { code: 810000, message: "GLM-5.3 免费额度已用完,开通连续包月会员继续使用" }

test("CN chat: a 403 for a spent quota is a 429 with the gateway's words, and the sign-in is kept", async () => {
  const realFetch = globalThis.fetch
  let answer = () => Response.json(SPENT, { status: 403 })
  globalThis.fetch = async () => answer()
  try {
    const hooks = await AutoclawCnAuthPlugin({ client: { auth: { set: async () => {} } } })
    const loader = await hooks.auth.loader(async () => ({ type: "oauth", access: "a1" }))
    const body = JSON.stringify({ model: "zaicoding_glm-5.3", messages: [{ role: "user", content: "hi" }] })
    const spent = await loader.fetch("x", { method: "POST", body })
    expect(spent.status).toBe(429)
    expect(spent.headers.get("X-Magpie-Sign-In")).toBe("kept")
    const e = (await spent.json()).error
    expect(e.message).toBe("AutoClaw: GLM-5.3 免费额度已用完,开通连续包月会员继续使用")
    expect(e.code).toBe(810000)

    // any other 403, and a 401, is still the sign-in
    for (const [status, raw] of [[403, ""], [403, '{"code":401,"message":"token invalid"}'], [401, JSON.stringify(SPENT)]]) {
      answer = () => new Response(raw, { status })
      const dead = await loader.fetch("x", { method: "POST", body })
      expect(dead.status).toBe(401)
      expect(dead.headers.get("X-Magpie-Sign-In")).toBe("expired")
    }
  } finally {
    globalThis.fetch = realFetch
  }
})

test("overseas chat: a spent quota on the first host isn't asked of the second, and isn't the sign-in", async () => {
  const realFetch = globalThis.fetch
  const urls = []
  let answer = () => Response.json(SPENT, { status: 403 })
  globalThis.fetch = async (input) => {
    urls.push(String(input))
    return answer()
  }
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } })
    const loader = await hooks.auth.loader(async () => ({ type: "oauth", access: "a1" }))
    const body = JSON.stringify({ model: "zai_glm-5.3-flash", messages: [{ role: "user", content: "hi" }] })
    const spent = await loader.fetch("x", { method: "POST", body })
    expect(spent.status).toBe(429)
    expect(spent.headers.get("X-Magpie-Sign-In")).toBe("kept")
    expect(urls.length).toBe(1)

    // a real token refusal on both hosts is still the sign-in
    urls.length = 0
    answer = () => new Response('{"code":401,"message":"token invalid"}', { status: 403 })
    const dead = await loader.fetch("x", { method: "POST", body })
    expect(dead.status).toBe(401)
    expect(dead.headers.get("X-Magpie-Sign-In")).toBe("expired")
    // both chat hosts, then the credits routes (autoglm.ai, z.ai, CN), refusing it too (plugins#891)
    expect(urls.filter((u) => !u.includes("/wallets")).length).toBe(2)
    expect(urls.filter((u) => u.includes("/wallets")).length).toBe(3)
  } finally {
    globalThis.fetch = realFetch
  }
})

test("overseas chat: only an exact uncoded forbidden enters the fingerprint path", async () => {
  const realFetch = globalThis.fetch
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } })
    const loader = await hooks.auth.loader(async () => ({ type: "oauth", access: "a1" }))
    const body = JSON.stringify({ model: "zai_glm-5.3-flash", messages: [{ role: "user", content: "hi" }] })
    const cases = [
      () => new Response("", { status: 403 }),
      () => Response.json({ message: "some other refusal" }, { status: 403 }),
      () => Response.json({ code: 401, message: "forbidden" }, { status: 403 }),
    ]
    for (const answer of cases) {
      let calls = 0
      globalThis.fetch = async () => { calls++; return answer() }
      const expired = await loader.fetch("x", { method: "POST", body })
      expect(expired.status).toBe(401)
      expect(expired.headers.get("X-Magpie-Sign-In")).toBe("expired")
      // both chat hosts, then the three credits routes, refused alike (plugins#891)
      expect(calls).toBe(5)
    }
  } finally {
    globalThis.fetch = realFetch
  }
})

test("overseas chat: plain-text forbidden is kept only after wallets confirms the sign-in", async () => {
  const realFetch = globalThis.fetch
  const urls = []
  let chats = 0
  globalThis.fetch = async (input, init) => {
    urls.push(String(input))
    if (init?.method === "GET") return Response.json({ code: 0 })
    chats++
    return chats === 1
      ? new Response("forbidden", { status: 403, headers: { "content-type": "text/plain" } })
      : Response.json({ code: 401, message: "token invalid" }, { status: 403 })
  }
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } })
    const loader = await hooks.auth.loader(async () => ({ type: "oauth", access: "a1" }))
    const body = JSON.stringify({ model: "zai_glm-5.3-flash", messages: [{ role: "user", content: "hi" }] })
    const refused = await loader.fetch("x", { method: "POST", body })
    expect(refused.status).toBe(403)
    expect(refused.headers.get("X-Magpie-Sign-In")).toBe("kept")
    const error = (await refused.json()).error
    expect(error.message).toContain("forbidden")
    expect(error.message).toContain("登录仍然有效")
    expect(error.type).toBe("permission_error")
    expect(urls.length).toBe(3)
    expect(urls[2]).toContain("/wallets")
  } finally {
    globalThis.fetch = realFetch
  }
})

test("overseas chat: bare forbidden expires when wallets refuses the token", async () => {
  const realFetch = globalThis.fetch
  let calls = 0
  globalThis.fetch = async (_input, init) => {
    calls++
    if (init?.method === "GET") return new Response("", { status: 401 })
    return Response.json({ message: "forbidden" }, { status: 403 })
  }
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } })
    const loader = await hooks.auth.loader(async () => ({ type: "oauth", access: "a1" }))
    const body = JSON.stringify({ model: "zai_glm-5.3-flash", messages: [{ role: "user", content: "hi" }] })
    const expired = await loader.fetch("x", { method: "POST", body })
    expect(expired.status).toBe(401)
    expect(expired.headers.get("X-Magpie-Sign-In")).toBe("expired")
    expect(calls).toBe(5)
  } finally {
    globalThis.fetch = realFetch
  }
})

test("overseas chat: bare forbidden stays unknown when wallets cannot check the sign-in", async () => {
  const realFetch = globalThis.fetch
  let calls = 0
  globalThis.fetch = async (_input, init) => {
    calls++
    if (init?.method === "GET") return new Response("", { status: calls === 3 ? 401 : 500 })
    return Response.json({ message: "forbidden" }, { status: 403 })
  }
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } })
    const loader = await hooks.auth.loader(async () => ({ type: "oauth", access: "a1" }))
    const body = JSON.stringify({ model: "zai_glm-5.3-flash", messages: [{ role: "user", content: "hi" }] })
    const unknown = await loader.fetch("x", { method: "POST", body })
    expect(unknown.status).toBe(403)
    expect(unknown.headers.get("X-Magpie-Sign-In")).toBeNull()
    expect(await unknown.json()).toEqual({ message: "forbidden" })
    expect(calls).toBe(5)
  } finally {
    globalThis.fetch = realFetch
  }
})

test("overseas chat: a second host that accepts after bare forbidden still wins", async () => {
  const realFetch = globalThis.fetch
  let calls = 0
  globalThis.fetch = async () => {
    calls++
    return calls === 1
      ? Response.json({ message: "forbidden" }, { status: 403 })
      : Response.json({ choices: [] })
  }
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } })
    const loader = await hooks.auth.loader(async () => ({ type: "oauth", access: "a1" }))
    const body = JSON.stringify({ model: "zai_glm-5.3-flash", messages: [{ role: "user", content: "hi" }] })
    const recovered = await loader.fetch("x", { method: "POST", body })
    expect(recovered.status).toBe(200)
    expect(calls).toBe(2)
  } finally {
    globalThis.fetch = realFetch
  }
})

// 小八 (Discord, 2026-10-23): a banned AutoClaw account answers every route
// with exactly these bytes. It is the account, not an expired sign-in:
// magpie must keep the token and show the vendor's words.
const BANNED = '{"code":410004,"message":"The account has been banned"}'

test("bannedSaid reads the code or message field, never the whole body", () => {
  const { bannedSaid } = _internal
  expect(bannedSaid(JSON.parse(BANNED))).toBe("The account has been banned")
  expect(bannedSaid({ code: 410004 })).toBe("account refused (code 410004)")
  expect(bannedSaid({ code: 1, msg: "账号已被封禁" })).toBe("账号已被封禁")
  expect(bannedSaid({ error: { message: "账号异常，请联系客服" } })).toBe("账号异常，请联系客服")
  // a true expiry, and "banned" outside the code/message fields, are not a ban
  expect(bannedSaid({ code: 401, message: "token invalid" })).toBe("")
  expect(bannedSaid({ code: 401001, msg: "invalid_grant", detail: "The account has been banned" })).toBe("")
  expect(bannedSaid({ code: 401, message: "token expired" })).toBe("")
})

test("overseas chat: a banned account is a 403 with the vendor's words, the sign-in kept, the second host not asked", async () => {
  const realFetch = globalThis.fetch
  const urls = []
  let answer = () => new Response(BANNED, { status: 403, headers: { "content-type": "application/json" } })
  globalThis.fetch = async (input) => {
    urls.push(String(input))
    return answer()
  }
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } })
    const loader = await hooks.auth.loader(async () => ({ type: "oauth", access: "a1" }))
    const body = JSON.stringify({ model: "zai_glm-5.3-flash", messages: [{ role: "user", content: "hi" }] })
    const banned = await loader.fetch("x", { method: "POST", body })
    expect(banned.status).toBe(403)
    expect(banned.headers.get("X-Magpie-Sign-In")).toBe("kept")
    const e = (await banned.json()).error
    expect(e.message).toBe("AutoClaw: The account has been banned")
    expect(e.type).toBe("permission_error")
    expect(e.code).toBe(410004)
    expect(urls.length).toBe(1)

    // a token both hosts refuse as expired is still the sign-in
    urls.length = 0
    answer = () => new Response('{"code":401,"message":"token expired"}', { status: 401 })
    const dead = await loader.fetch("x", { method: "POST", body })
    expect(dead.status).toBe(401)
    expect(dead.headers.get("X-Magpie-Sign-In")).toBe("expired")
    // both chat hosts, then the credits routes (autoglm.ai, z.ai, CN), refusing it too (plugins#891)
    expect(urls.filter((u) => !u.includes("/wallets")).length).toBe(2)
    expect(urls.filter((u) => u.includes("/wallets")).length).toBe(3)
  } finally {
    globalThis.fetch = realFetch
  }
})

test("CN chat: a banned account is a 403 with the vendor's words, and the sign-in is kept", async () => {
  const realFetch = globalThis.fetch
  let answer = () => new Response(BANNED, { status: 403 })
  globalThis.fetch = async () => answer()
  try {
    const hooks = await AutoclawCnAuthPlugin({ client: { auth: { set: async () => {} } } })
    const loader = await hooks.auth.loader(async () => ({ type: "oauth", access: "a1" }))
    const body = JSON.stringify({ model: "zaicoding_glm-5.3", messages: [{ role: "user", content: "hi" }] })
    const banned = await loader.fetch("x", { method: "POST", body })
    expect(banned.status).toBe(403)
    expect(banned.headers.get("X-Magpie-Sign-In")).toBe("kept")
    expect((await banned.json()).error.message).toBe("AutoClaw: The account has been banned")

    answer = () => new Response('{"code":401,"message":"token invalid"}', { status: 403 })
    const dead = await loader.fetch("x", { method: "POST", body })
    expect(dead.status).toBe(401)
    expect(dead.headers.get("X-Magpie-Sign-In")).toBe("expired")
  } finally {
    globalThis.fetch = realFetch
  }
})

test("refreshTokens keeps a banned account's sign-in and says why", async () => {
  const realFetch = globalThis.fetch
  const requests = []
  globalThis.fetch = async (input) => {
    requests.push(String(input))
    return new Response(BANNED, { status: 403 })
  }
  try {
    let threw
    try { await refreshTokens(jwt({ source_id: "google" }), []) } catch (e) { threw = e }
    expect(threw).toBeInstanceOf(Error)
    expect(threw.message).toBe("AutoClaw: The account has been banned")
    expect(threw.signIn).toBe("kept")
    expect(requests.length).toBe(1)
  } finally {
    globalThis.fetch = realFetch
  }
})

test("refreshTokens keeps the sign-in for a ban without an envelope code", async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = async () => new Response('{"message":"The account has been banned"}', { status: 403 })
  try {
    let threw
    try { await refreshTokens(jwt({ source_id: "google" }), []) } catch (e) { threw = e }
    expect(threw.message).toBe("AutoClaw: The account has been banned")
    expect(threw.signIn).toBe("kept")
  } finally {
    globalThis.fetch = realFetch
  }
})

test("usage and check-in of a banned account say the ban and keep the sign-in", async () => {
  const realFetch = globalThis.fetch
  const urls = []
  globalThis.fetch = async (input) => {
    urls.push(String(input))
    return new Response(BANNED, { status: 403 })
  }
  try {
    for (const plugin of [AutoclawAuthPlugin, AutoclawCnAuthPlugin]) {
      const hooks = await plugin({ client: { auth: { set: async () => {} } } }, {})
      const u = await hooks.auth.usage(async () => ({ type: "oauth", access: "a1", refresh: "r1" }))
      expect(u.error).toBe("AutoClaw: The account has been banned")
      expect(u.signIn).toBe("kept")
      urls.length = 0
      let threw
      try { await hooks.auth.checkin(async () => ({ type: "oauth", access: "a1", refresh: "r1" })) } catch (e) { threw = e }
      expect(threw.message).toBe("AutoClaw: The account has been banned")
      expect(threw.signIn).toBe("kept")
      expect(urls.some((u) => u.includes("autoclaw-task-complete"))).toBe(false)
    }
  } finally {
    globalThis.fetch = realFetch
  }
})

// plugins#437 (tmuer): AutoClaw's CN gateway answers 500 {"message":"parse
// response failed"} to each of these, the reporter's own fragments sent
// straight to it. What an agent's history can hold of them is put right
// before it goes; what reads right goes as it was.
test("the shapes AutoClaw's gateway can't read go put right, on both channels (#437)", async () => {
  const realFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), body: JSON.parse(String(init?.body ?? "{}")) })
    return Response.json({ choices: [{ message: { role: "assistant", content: "ok" } }] })
  }
  const history = [
    { role: "user", content: "hi" },
    { role: "assistant", content: null },
    { role: "assistant", content: "a", reasoning_content: "think" },
    { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "exec" } }] },
    { role: "tool", tool_call_id: "c1", content: "done" },
    { role: "assistant", tool_calls: [{ id: "c2", type: "function", function: { name: "read", arguments: { path: "a.txt" } } }] },
    { role: "tool", tool_call_id: "c2", content: "x" },
    { role: "assistant", content: "", tool_calls: [{ id: "c3", type: "function", function: { name: "glob", arguments: "{\"p\":\"*\"}" } }] },
  ]
  try {
    for (const make of [AutoclawCnAuthPlugin, AutoclawAuthPlugin]) {
      const hooks = await make({ client: { auth: { set: async () => {} } } })
      const loader = await hooks.auth.loader(async () => ({ type: "oauth", access: "a1" }))
      for (const tools of ["x", []]) {
        const res = await loader.fetch("x", { method: "POST", body: JSON.stringify({ model: "zaicoding_glm-5.3", tools, tool_choice: "auto", messages: history }) })
        expect(res.status).toBe(200)
        const { body } = calls.at(-1)
        expect("tools" in body).toBe(false)
        expect("tool_choice" in body).toBe(false)
        const m = body.messages.slice(1) // after the system prompt the plugin puts first
        expect(m[1]).toEqual({ role: "assistant", content: "" })
        expect(m[2]).toEqual({ role: "assistant", content: "a" })
        expect(m[3].content).toBe("")
        expect(m[3].tool_calls[0].function).toEqual({ name: "exec", arguments: "{}" })
        expect(m[5].tool_calls[0].function.arguments).toBe("{\"path\":\"a.txt\"}")
        expect(m[7]).toEqual(history[7]) // read right: as it was
      }
      // a list of tools goes as it was
      const tools = [{ type: "function", function: { name: "exec", parameters: { type: "object", properties: {} } } }]
      await loader.fetch("x", { method: "POST", body: JSON.stringify({ model: "zaicoding_glm-5.3", tools, tool_choice: "auto", messages: [{ role: "user", content: "hi" }] }) })
      expect(calls.at(-1).body.tools).toEqual(tools)
      expect(calls.at(-1).body.tool_choice).toBe("auto")
    }
  } finally {
    globalThis.fetch = realFetch
  }
})



// The spend window rides on local balance deltas (the upstream has no points
// ledger): a drop is spend, and ANY rise over the last balance opens a new
// cycle - a check-in often lands after a spend, and waiting to pass the old
// peak would under-count the cycle. The Beijing-day sums keep the day's view.
test("balanceObserve: spend, top-up, and the day's sums", () => {
  const { balanceObserve, setUsageStatePath, beijingDayOf } = _internal
  const dir = mkdtempSync(join(tmpdir(), "autoclaw-usage-"))
  setUsageStatePath(join(dir, ".usage-state.json"))
  const K = "test-" + Math.random().toString(36).slice(2)
  try {
    // fresh sight: the peak is where tracking starts, nothing spent yet
    expect(balanceObserve(K, 1000)).toEqual({ peak: 1000, used: 0, daySpent: 0, dayGained: 0 })
    // a drop is spend against the peak
    expect(balanceObserve(K, 900)).toEqual({ peak: 1000, used: 100, daySpent: 100, dayGained: 0 })
    // a rise opens a new cycle: used resets, the gain adds up
    expect(balanceObserve(K, 1100)).toEqual({ peak: 1100, used: 0, daySpent: 100, dayGained: 200 })
    // further drops spend against the new peak
    expect(balanceObserve(K, 1050)).toEqual({ peak: 1100, used: 50, daySpent: 150, dayGained: 200 })
    // the review's case: spend 500, then a check-in +200 lands BELOW the old
    // peak — the cycle still reopens (used 0), and the day keeps the 500
    const K2 = K + "-2"
    balanceObserve(K2, 1000)
    balanceObserve(K2, 500)
    expect(balanceObserve(K2, 700)).toEqual({ peak: 700, used: 0, daySpent: 500, dayGained: 200 })
    // a drained pool is the most common cycle: 0 is a real reading, not
    // "never seen" — the check-in that follows reopens the cycle from zero
    const K3 = K + "-3"
    balanceObserve(K3, 1000)
    balanceObserve(K3, 0)
    expect(balanceObserve(K3, 200)).toEqual({ peak: 200, used: 0, daySpent: 1000, dayGained: 200 })
    expect(beijingDayOf()).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// The window as the card sees it: nothing on a fresh sight, then the cycle's
// share with the day's sums; a check-in below the old peak reopens the cycle.
test("usage: the spend window across two reads, and a check-in that reopens the cycle", async () => {
  const realFetch = globalThis.fetch
  let balance = 20000
  globalThis.fetch = async (input) => {
    const u = String(input)
    if (u.includes("wallets")) return Response.json({ code: 0, data: { total_balance: balance, wallets: [] } })
    if (u.includes("autoclaw-task-list")) {
      return Response.json({ code: 0, data: [{ task_id: "daily_signin", status: "completed", reward_points: 200 }] })
    }
    return Response.json({ code: 0, data: null })
  }
  const dir = mkdtempSync(join(tmpdir(), "autoclaw-usage-"))
  _internal.setUsageStatePath(join(dir, ".usage-state.json"))
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } })
    const auth = { type: "oauth", access: "a1", refresh: "r1", uid: "spend-1" }
    // fresh sight: the peak is set, no spend window yet, the wallet as told
    const first = await hooks.auth.usage(async () => auth)
    expect(first.windows.find((w) => w.name === "本轮消耗")).toBeUndefined()
    expect(first.windows.find((w) => w.name === "积分余额")).toEqual({ name: "积分余额", balance: 20000, unit: "积分" })
    // the pool drains 3123: the window carries the share and the day's spend
    balance = 16877
    const second = await hooks.auth.usage(async () => auth)
    expect(second.windows.find((w) => w.name === "积分余额")?.balance).toBe(16877)
    const w = second.windows.find((x) => x.name === "本轮消耗")
    // display only: the share is spend since the last rise, not what is left
    expect(w.aside).toBe(true)
    expect(w.used).toBe(15.6)
    expect(w.remaining).toBe(84.4)
    expect(w.amount).toBe(3123)
    expect(w.limit).toBe(20000)
    expect(w.display).toBe("3,123 / 20,000 积分 · 今日 -3,123")
    // a check-in +200 lands below the old peak and still reopens the cycle
    balance = 17077
    const third = await hooks.auth.usage(async () => auth)
    expect(third.windows.find((x) => x.name === "本轮消耗")).toBeUndefined()
  } finally {
    globalThis.fetch = realFetch
    rmSync(dir, { recursive: true, force: true })
  }
})

// ── login event claim（user-info → 活动奖励；每日签到仍是 task-complete）──

const claimJwt = (deviceId) => jwt({ device_id: deviceId, exp: Math.floor(Date.now() / 1000) + 86400, source_id: "autoclaw" })
const claimAuth = (deviceId, extra = {}) => ({
  type: "oauth", access: `at-${deviceId}`, refresh: claimJwt(deviceId),
  accountId: "测试账号", uid: `u-${deviceId}`, ...extra,
})
const okUserInfo = () => Response.json({ code: 0, msg: "SUCCESS", data: { uid: "u1", daily_check_included: false, daily_check_in_completed_on_request: false } })
const pendingTask = (reward = 400) => Response.json({ code: 0, data: [{ task_id: "daily_signin", status: "pending", reward_points: reward }] })
const completedTask = (reward = 400) => Response.json({ code: 0, data: [{ task_id: "daily_signin", status: "completed", reward_points: reward }] })
const signedTask = (reward = 400, streak = 1) => Response.json({ code: 0, data: { success: true, reward_points: reward, continuous_days: streak } })
// 2.6 连续签到卡片对该账号隐藏（官方客户端内置 mock 的实验组 A 形态）：
// 只测每日签到的用例用它把卡片那一套挡在外面。
const hiddenCard = () => Response.json({ code: 0, msg: "SUCCESS", data: { card_visible: false, experiment_group: "A", biz_date: "2026-11-28", server_time_at: 1795881600 } })

// 桌面端指纹是这次修复的全部前提：极简头同样 code=0 却不发奖励（#3681）。
// 这个测试直接检查线上请求，任何一处头/令牌/设备号回退都会变红。
test("checkin: user-info carries the desktop fingerprint, the current access token and the login device id", async () => {
  const realFetch = globalThis.fetch
  const seen = []
  const auth = claimAuth("qc-fingerprint")
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url.includes("/asset-operation/api/v1/checkin/")) return hiddenCard()
    if (url.includes("/userapi/v1/user-info")) {
      seen.push({ host: new URL(url).host, headers: new Headers(init?.headers), body: JSON.parse(String(init?.body ?? "{}")) })
      return okUserInfo()
    }
    if (url.includes("/userapi/v1/refresh") || url.includes("/agent-refresh")) throw new Error("access token 可用时不该花 refresh token")
    if (url.includes("autoclaw-task-list")) return completedTask()
    return Response.json({ code: 0, data: {} })
  }
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    const result = await hooks.auth.checkin(async () => auth)
    expect(result.outcome).toBe("done")
    const ui = seen[0]
    expect(ui).toBeDefined()
    expect(ui.headers.get("X-Channel")).toBe("AutoClaw20")
    expect(ui.headers.get("X-Version")).toBe("2.2.0")
    expect(ui.headers.get("X-Tm")).toBe("win-x64")
    expect(ui.headers.get("X-Product")).toBe("autoclaw")
    expect(ui.headers.get("User-Agent")).toBe("AutoClaw/2.2.0 (win-x64)")
    expect(ui.headers.get("Authorization")).toBe(`Bearer ${auth.access}`)
    expect(ui.body.device_id).toBe("qc-fingerprint")
    expect(seen.every((s) => !String(s.headers.get("Authorization")).includes("undefined"))).toBe(true)
  } finally {
    globalThis.fetch = realFetch
  }
})

test("checkin: user-info runs before task-complete and the daily credit comes from task-complete", async () => {
  const realFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url.includes("/asset-operation/api/v1/checkin/")) return hiddenCard()
    calls.push(url)
    if (url.includes("/userapi/v1/user-info")) return okUserInfo()
    if (url.includes("/userapi/v1/refresh") || url.includes("/agent-refresh")) throw new Error("不该刷新")
    if (url.includes("autoclaw-task-list")) return pendingTask(999) // 故意与签到奖励不同，验证 credit 来源
    if (url.includes("autoclaw-task-complete")) return signedTask(400, 3)
    return Response.json({ code: 0, data: {} })
  }
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    const result = await hooks.auth.checkin(async () => claimAuth("qc-order"))
    expect(result.outcome).toBe("claimed")
    expect(result.credit).toBe(400)
    expect(result.streak).toBe(3)
    expect(calls.findIndex((c) => c.includes("/userapi/v1/user-info"))).toBeLessThan(
      calls.findIndex((c) => c.includes("autoclaw-task-complete")),
    )
    expect(calls.some((c) => c.includes("/userapi/v1/refresh"))).toBe(false)
  } finally {
    globalThis.fetch = realFetch
  }
})

test("checkin: task-list already completed → done, without calling task-complete", async () => {
  const realFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url.includes("/asset-operation/api/v1/checkin/")) return hiddenCard()
    calls.push(url)
    if (url.includes("/userapi/v1/user-info")) return okUserInfo()
    if (url.includes("autoclaw-task-list")) return completedTask()
    return Response.json({ code: 0, data: {} })
  }
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    const result = await hooks.auth.checkin(async () => claimAuth("qc-done"))
    expect(result.outcome).toBe("done")
    expect(result.credit).toBe(400)
    expect(calls.some((c) => c.includes("autoclaw-task-complete"))).toBe(false)
  } finally {
    globalThis.fetch = realFetch
  }
})

test("checkin: user-info rejected on host[0] is retried on host[1]", async () => {
  const realFetch = globalThis.fetch
  const hosts = []
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url.includes("/asset-operation/api/v1/checkin/")) return hiddenCard()
    if (url.includes("/userapi/v1/user-info")) {
      const host = new URL(url).host
      hosts.push(host)
      return host === "autoglm-api.autoglm.ai"
        ? Response.json({ code: 410000, msg: "用户未登录" })
        : okUserInfo()
    }
    if (url.includes("autoclaw-task-list")) return pendingTask()
    if (url.includes("autoclaw-task-complete")) return signedTask()
    return Response.json({ code: 0, data: {} })
  }
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    const result = await hooks.auth.checkin(async () => claimAuth("qc-hostfallback"))
    expect(hosts).toEqual(["autoglm-api.autoglm.ai", "autoglm-api.zhipuai.cn"])
    expect(result.outcome).toBe("claimed")
  } finally {
    globalThis.fetch = realFetch
  }
})

test("checkin: a user-info network failure never blocks the daily signin and is reported", async () => {
  const realFetch = globalThis.fetch
  const hosts = []
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url.includes("/asset-operation/api/v1/checkin/")) return hiddenCard()
    if (url.includes("/userapi/v1/user-info")) {
      const host = new URL(url).host
      hosts.push(host)
      if (host === "autoglm-api.autoglm.ai") throw new TypeError("fetch failed")
      return Response.json({ code: 410000, msg: "用户未登录" })
    }
    if (url.includes("autoclaw-task-list")) return pendingTask()
    if (url.includes("autoclaw-task-complete")) return signedTask()
    return Response.json({ code: 0, data: {} })
  }
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    const result = await hooks.auth.checkin(async () => claimAuth("qc-campaignfail"))
    expect(hosts).toEqual(["autoglm-api.autoglm.ai", "autoglm-api.zhipuai.cn"])
    expect(result.outcome).toBe("claimed")
    expect(result.credit).toBe(400)
    expect(result.message).toContain("活动奖励未触发")
  } finally {
    globalThis.fetch = realFetch
  }
})

// 两个 host 都查不到任务时绝不能报 inactive：那会把当天判死（#3326）。
// 0.2.30 起这一套记 failed 而不是抛出，连续签到卡片那一套的结果才不会被盖掉。
test("checkin: both task-list hosts failing ends failed, never misreports inactive", async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url.includes("/asset-operation/api/v1/checkin/")) return hiddenCard()
    if (url.includes("/userapi/v1/user-info")) return okUserInfo()
    if (url.includes("autoclaw-task-list")) return new Response('{"message":"oops"}', { status: 500 })
    return Response.json({ code: 0, data: {} })
  }
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    const r = await hooks.auth.checkin(async () => claimAuth("qc-tasklistfail"))
    expect(r.outcome).toBe("failed")
    expect(r.message).toContain("无响应")
  } finally {
    globalThis.fetch = realFetch
  }
})

test("checkin: an expired access token is refreshed once, then the whole round is retried", async () => {
  const realFetch = globalThis.fetch
  const freshAccess = claimJwt("qc-fresh-token")
  const auth = claimAuth("qc-expired")
  const sets = []
  let stage = "old"
  let refreshes = 0
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url.includes("/asset-operation/api/v1/checkin/")) return hiddenCard()
    if (url.includes("/userapi/v1/refresh") || url.includes("/agent-refresh")) {
      refreshes++
      stage = "new"
      return Response.json({ code: 0, msg: "SUCCESS", data: { access_token: freshAccess, refresh_token: "rt-qc-fresh" } })
    }
    if (url.includes("/userapi/v1/user-info")) return stage === "new" ? okUserInfo() : Response.json({ code: 410000, msg: "用户未登录" })
    if (url.includes("autoclaw-task-list")) return stage === "new" ? pendingTask() : new Response("{}", { status: 401 })
    if (url.includes("autoclaw-task-complete")) return signedTask(400, 2)
    return Response.json({ code: 0, data: {} })
  }
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async (o) => { sets.push(o); return { data: true } } } } }, {})
    const result = await hooks.auth.checkin(async () => auth)
    expect(refreshes).toBe(1)
    expect(result.outcome).toBe("claimed")
    expect(result.credit).toBe(400)
    expect(sets.length).toBe(1)
    expect(sets[0].path.id).toBe("autoclaw")
    expect(sets[0].body.refresh).toBe("rt-qc-fresh")
    expect(sets[0].body.access).toBe(freshAccess)
    expect(sets[0].body.accountId).toBe(auth.accountId)
    expect(sets[0].body.uid).toBe(auth.uid)
  } finally {
    globalThis.fetch = realFetch
  }
})

test("checkin: a dead refresh token with an expired access token fails with signIn expired", async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url.includes("/asset-operation/api/v1/checkin/")) return hiddenCard()
    if (url.includes("/userapi/v1/refresh") || url.includes("/agent-refresh")) {
      return Response.json({ code: 400002, msg: "invalid_grant: token has been revoked" })
    }
    if (url.includes("/userapi/v1/user-info")) return Response.json({ code: 410000, msg: "用户未登录" })
    if (url.includes("autoclaw-task-list")) return new Response("{}", { status: 401 })
    return Response.json({ code: 0, data: {} })
  }
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    // one stored record: a store hands back the same refresh token each read
    // (claimAuth's token carries an exp from the clock)
    const auth = claimAuth("qc-deadrt")
    let threw
    try { await hooks.auth.checkin(async () => auth) } catch (e) { threw = e }
    expect(threw).toBeInstanceOf(Error)
    expect(threw.signIn).toBe("expired")
  } finally {
    globalThis.fetch = realFetch
  }
})

// CAS：签到期间用户重新登录，旧轮换绝不能覆盖新记录。
test("checkin: a re-sign-in during the refresh is not clobbered by the rotation write", async () => {
  const realFetch = globalThis.fetch
  const auth = claimAuth("qc-resignin")
  const reauth = claimAuth("qc-resignin-new")
  const sets = []
  let stage = "old"
  let reads = 0
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url.includes("/asset-operation/api/v1/checkin/")) return hiddenCard()
    if (url.includes("/userapi/v1/refresh") || url.includes("/agent-refresh")) {
      stage = "new"
      return Response.json({ code: 0, msg: "SUCCESS", data: { access_token: claimJwt("qc-resignin-fresh"), refresh_token: "rt-qc-resignin-fresh" } })
    }
    if (url.includes("/userapi/v1/user-info")) return stage === "new" ? okUserInfo() : Response.json({ code: 410000, msg: "用户未登录" })
    if (url.includes("autoclaw-task-list")) return stage === "new" ? pendingTask() : new Response("{}", { status: 401 })
    if (url.includes("autoclaw-task-complete")) return signedTask()
    return Response.json({ code: 0, data: {} })
  }
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async (o) => { sets.push(o); return { data: true } } } } }, {})
    const getAuth = async () => (++reads === 1 ? auth : reauth)
    const result = await hooks.auth.checkin(getAuth)
    expect(result.outcome).toBe("claimed")
    expect(sets.length).toBe(0)
  } finally {
    globalThis.fetch = realFetch
  }
})

// 写回失败时，已花费的旧 RT 换出的新令牌必须留在内存供下一次续期取用。
test("checkin: a failed rotation write is remembered for the next renewal", async () => {
  const realFetch = globalThis.fetch
  const freshAccess = claimJwt("qc-persistfail-fresh")
  const auth = claimAuth("qc-persistfail")
  let stage = "old"
  let refreshes = 0
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url.includes("/asset-operation/api/v1/checkin/")) return hiddenCard()
    if (url.includes("/userapi/v1/refresh") || url.includes("/agent-refresh")) {
      refreshes++
      stage = "new"
      return Response.json({ code: 0, msg: "SUCCESS", data: { access_token: freshAccess, refresh_token: "rt-qc-persistfail-fresh" } })
    }
    if (url.includes("/userapi/v1/user-info")) return stage === "new" ? okUserInfo() : Response.json({ code: 410000, msg: "用户未登录" })
    if (url.includes("autoclaw-task-list")) return stage === "new" ? pendingTask() : new Response("{}", { status: 401 })
    if (url.includes("autoclaw-task-complete")) return signedTask()
    return Response.json({ code: 0, data: {} })
  }
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => { throw new Error("EACCES") } } } }, {})
    const result = await hooks.auth.checkin(async () => auth)
    expect(result.outcome).toBe("claimed")
    // 清掉 60 秒单飞缓存：这一步之后只有 rotatedMemo 能解释「不打网络」，
    // 删掉 rememberRotated 的改动会立刻让下面两个断言变红。
    _internal.clearRefreshGates()
    const before = refreshes
    const t = await hooks.auth.refresh(auth)
    expect(refreshes).toBe(before)
    expect(t.access).toBe(freshAccess)
    expect(t.refresh).toBe("rt-qc-persistfail-fresh")
  } finally {
    globalThis.fetch = realFetch
  }
})

// 另一个 magpie 进程同时花了同一个 RT：服务端答应了它、判这边 invalid_grant，
// 它约 300ms 后写回新令牌。签到等它写完用它的，不判登录失效（plugins#1909）。
test("checkin: a refresh refused as spent while another process saves its renewal uses theirs (plugins#1909)", async () => {
  const realFetch = globalThis.fetch
  const auth = claimAuth("qc-1909-race")
  const theirs = { ...auth, access: "at-qc-1909-theirs", refresh: "rt-qc-1909-theirs" }
  let stored = auth
  let refreshes = 0
  const sets = []
  const used = []
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url.includes("/asset-operation/api/v1/checkin/")) return hiddenCard()
    if (url.includes("/userapi/v1/refresh") || url.includes("/agent-refresh")) {
      // 400002 sends the same token on to agent-refresh: one renewal
      if (!url.includes("/agent-refresh")) refreshes++
      setTimeout(() => { stored = theirs }, 300)
      return Response.json({ code: 400002, msg: "invalid_grant: token has been revoked" })
    }
    const bearer = JSON.stringify([...new Headers(init?.headers)])
    used.push(bearer)
    const ok = bearer.includes("at-qc-1909-theirs")
    if (url.includes("/userapi/v1/user-info")) return ok ? okUserInfo() : Response.json({ code: 410000, msg: "用户未登录" })
    if (url.includes("autoclaw-task-list")) return ok ? pendingTask() : new Response("{}", { status: 401 })
    if (url.includes("autoclaw-task-complete")) return signedTask(400, 3)
    return Response.json({ code: 0, data: {} })
  }
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async (o) => { sets.push(o) } } } }, {})
    const result = await hooks.auth.checkin(async () => stored)
    expect(result.outcome).toBe("claimed")
    expect(result.credit).toBe(400)
    expect(refreshes).toBe(1)
    // theirs stands: nothing written over it
    expect(sets.length).toBe(0)
    expect(used.some((b) => b.includes("at-qc-1909-theirs"))).toBe(true)
  } finally {
    globalThis.fetch = realFetch
  }
})

// 写回失败不再静默：试三次，记一条错误日志；存储仍是花掉的 RT 时，账号下次
// 使用把那次的新令牌写回，只写一次（plugins#1909）。
test("checkin: a failed save of a renewal is tried 3 times, logged, and saved at the next use (plugins#1909)", async () => {
  const realFetch = globalThis.fetch
  const freshAccess = claimJwt("qc-1909-save-fresh")
  const auth = claimAuth("qc-1909-save")
  let stored = auth
  let stage = "old"
  let refreshes = 0
  let busy = true
  let tries = 0
  const logs = []
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url.includes("/asset-operation/api/v1/checkin/")) return hiddenCard()
    if (url.includes("/userapi/v1/refresh") || url.includes("/agent-refresh")) {
      refreshes++
      stage = "new"
      return Response.json({ code: 0, msg: "SUCCESS", data: { access_token: freshAccess, refresh_token: "rt-qc-1909-save-fresh" } })
    }
    if (url.includes("/userapi/v1/user-info")) return stage === "new" ? okUserInfo() : Response.json({ code: 410000, msg: "用户未登录" })
    if (url.includes("autoclaw-task-list")) return stage === "new" ? pendingTask() : new Response("{}", { status: 401 })
    if (url.includes("autoclaw-task-complete")) return signedTask()
    return Response.json({ code: 0, data: {} })
  }
  const client = {
    auth: {
      set: async (o) => {
        tries++
        if (busy) throw new Error("EBUSY: resource busy or locked, rename 'plugin-auth.json'")
        stored = o.body
      },
    },
    app: { log: async (o) => { logs.push(o.body) } },
  }
  try {
    const hooks = await AutoclawAuthPlugin({ client }, {})
    const result = await hooks.auth.checkin(async () => stored)
    expect(result.outcome).toBe("claimed")
    expect(refreshes).toBe(1)
    expect(tries).toBe(3)
    expect(logs.length).toBe(1)
    expect(logs[0].level).toBe("error")
    expect(logs[0].service).toBe("autoclaw")
    expect(logs[0].message).toContain("EBUSY")
    expect(stored).toBe(auth)

    // the store works again: the account's next use saves the renewal, once
    busy = false
    await hooks.auth.usage(async () => stored, { models: {} })
    expect(tries).toBe(4)
    expect(stored.refresh).toBe("rt-qc-1909-save-fresh")
    expect(stored.access).toBe(freshAccess)
    expect(stored.uid).toBe(auth.uid)
    await hooks.auth.usage(async () => stored, { models: {} })
    expect(tries).toBe(4)
    expect(refreshes).toBe(1)
  } finally {
    globalThis.fetch = realFetch
  }
})

// 写回失败后，宿主拿存储里那个已花费的 RT 调 auth.refresh：交出内存里的续期，
// 不再拿死 RT 打网络被判失效；下次使用也不再写（宿主保存 refresh 的返回）（plugins#1909）。
test("auth.refresh with the spent token of a renewal whose save failed gives that renewal (plugins#1909)", async () => {
  const realFetch = globalThis.fetch
  const freshAccess = claimJwt("qc-1909-hand-fresh")
  const auth = claimAuth("qc-1909-hand")
  let stage = "old"
  let refreshes = 0
  let tries = 0
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url.includes("/asset-operation/api/v1/checkin/")) return hiddenCard()
    if (url.includes("/userapi/v1/refresh") || url.includes("/agent-refresh")) {
      refreshes++
      if (stage === "new") return Response.json({ code: 400002, msg: "invalid_grant: token has been revoked" })
      stage = "new"
      return Response.json({ code: 0, msg: "SUCCESS", data: { access_token: freshAccess, refresh_token: "rt-qc-1909-hand-fresh" } })
    }
    if (url.includes("/userapi/v1/user-info")) return stage === "new" ? okUserInfo() : Response.json({ code: 410000, msg: "用户未登录" })
    if (url.includes("autoclaw-task-list")) return stage === "new" ? pendingTask() : new Response("{}", { status: 401 })
    if (url.includes("autoclaw-task-complete")) return signedTask()
    return Response.json({ code: 0, data: {} })
  }
  const client = {
    auth: { set: async () => { tries++; throw new Error("EBUSY: resource busy or locked, rename 'plugin-auth.json'") } },
    app: { log: async () => {} },
  }
  try {
    const hooks = await AutoclawAuthPlugin({ client }, {})
    expect((await hooks.auth.checkin(async () => auth)).outcome).toBe("claimed")
    expect(refreshes).toBe(1)
    expect(tries).toBe(3)
    const t = await hooks.auth.refresh(auth)
    expect(t.access).toBe(freshAccess)
    expect(t.refresh).toBe("rt-qc-1909-hand-fresh")
    expect(refreshes).toBe(1)
    expect(_internal.unsavedRenewals.has(auth.refresh)).toBe(false)
  } finally {
    globalThis.fetch = realFetch
  }
})

test("checkin: task-complete already_completed → done, not failed", async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url.includes("/asset-operation/api/v1/checkin/")) return hiddenCard()
    if (url.includes("/userapi/v1/user-info")) return okUserInfo()
    if (url.includes("autoclaw-task-list")) return pendingTask()
    if (url.includes("autoclaw-task-complete")) {
      return Response.json({ code: 0, data: { success: false, already_completed: true, reward_points: 400 } })
    }
    return Response.json({ code: 0, data: {} })
  }
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    const result = await hooks.auth.checkin(async () => claimAuth("qc-already"))
    expect(result.outcome).toBe("done")
    expect(result.credit).toBe(400)
  } finally {
    globalThis.fetch = realFetch
  }
})

test("checkin: a ban surfacing at task-list keeps the sign-in and propagates the ban", async () => {
  const realFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url.includes("/asset-operation/api/v1/checkin/")) return hiddenCard()
    calls.push(url)
    if (url.includes("/userapi/v1/user-info")) return okUserInfo()
    if (url.includes("autoclaw-task-list")) return new Response(BANNED, { status: 403 })
    return Response.json({ code: 0, data: {} })
  }
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    let threw
    try { await hooks.auth.checkin(async () => claimAuth("qc-ban")) } catch (e) { threw = e }
    expect(threw.message).toBe("AutoClaw: The account has been banned")
    expect(threw.signIn).toBe("kept")
    expect(calls.some((c) => c.includes("autoclaw-task-complete"))).toBe(false)
  } finally {
    globalThis.fetch = realFetch
  }
})

// 同一个一次性 RT 的并发续期只能打一次网络（单飞）；按创建时间过期会烧第二次。
test("checkin: two concurrent expired-token checkins share one refresh", async () => {
  const realFetch = globalThis.fetch
  const auth = claimAuth("qc-concurrent")
  let stage = "old"
  let refreshes = 0
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url.includes("/asset-operation/api/v1/checkin/")) return hiddenCard()
    if (url.includes("/userapi/v1/refresh") || url.includes("/agent-refresh")) {
      refreshes++
      stage = "new"
      return Response.json({ code: 0, msg: "SUCCESS", data: { access_token: claimJwt("qc-concurrent-fresh"), refresh_token: "rt-qc-concurrent-fresh" } })
    }
    if (url.includes("/userapi/v1/user-info")) return stage === "new" ? okUserInfo() : Response.json({ code: 410000, msg: "用户未登录" })
    if (url.includes("autoclaw-task-list")) return stage === "new" ? pendingTask() : new Response("{}", { status: 401 })
    if (url.includes("autoclaw-task-complete")) return signedTask()
    return Response.json({ code: 0, data: {} })
  }
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => ({ data: true }) } } }, {})
    const [a, b] = await Promise.all([
      hooks.auth.checkin(async () => auth),
      hooks.auth.checkin(async () => auth),
    ])
    expect(refreshes).toBe(1)
    expect(a.outcome).toBe("claimed")
    expect(b.outcome).toBe("claimed")
  } finally {
    globalThis.fetch = realFetch
  }
})

// Two accounts can carry the same display name (#254), so the ledger key is
// signinAccountKey - uid, or the refresh token when an old account has none -
// never the name. Both accounts here have NO uid on purpose: the pre-review
// key (uid ?? accountId ?? provider) fell back to the shared display name and
// read B's first sight as spend against A's peak; only the token-hash key
// keeps them apart.
test("usage: two same-name accounts keep separate ledgers", async () => {
  const realFetch = globalThis.fetch
  const balances = { a1: 1000, a2: 300 }
  globalThis.fetch = async (input, init) => {
    const u = String(input)
    if (u.includes("wallets")) {
      const who = new Headers(init?.headers).get("Authorization")
      return Response.json({ code: 0, data: { total_balance: balances[who.slice(-2)], wallets: [] } })
    }
    return Response.json({ code: 0, data: [] })
  }
  const dir = mkdtempSync(join(tmpdir(), "autoclaw-usage-"))
  _internal.setUsageStatePath(join(dir, ".usage-state.json"))
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } })
    const a = { type: "oauth", access: "a1", refresh: "r1", accountId: "AutoClaw用户" }
    const b = { type: "oauth", access: "a2", refresh: "r2", accountId: "AutoClaw用户" }
    await hooks.auth.usage(async () => a)
    // B is a fresh sight of its own, not A's ledger: no window, not "used 700"
    const u = await hooks.auth.usage(async () => b)
    expect(u.windows.find((x) => x.name === "本轮消耗")).toBeUndefined()
    expect(u.windows.find((x) => x.name === "积分余额")?.balance).toBe(300)
    expect(u.balance).toBe("300 积分")
  } finally {
    globalThis.fetch = realFetch
    rmSync(dir, { recursive: true, force: true })
  }
})

// An unreadable total_balance (null / "" / not a number) is "unknown", never
// a drained pool: Number(null) is 0, which would record the whole cycle as
// spent and let routing shelve the account. The next good read starts clean.
test("usage: an unreadable total_balance is unknown, not a drained pool", async () => {
  const realFetch = globalThis.fetch
  let balance = null
  globalThis.fetch = async (input) => {
    const u = String(input)
    if (u.includes("wallets")) return Response.json({ code: 0, data: { total_balance: balance, wallets: [] } })
    return Response.json({ code: 0, data: [] })
  }
  const dir = mkdtempSync(join(tmpdir(), "autoclaw-usage-"))
  _internal.setUsageStatePath(join(dir, ".usage-state.json"))
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } })
    const auth = { type: "oauth", access: "a1", refresh: "r1", uid: "null-1" }
    const bad = await hooks.auth.usage(async () => auth)
    expect(bad.error).toContain("没有积分余额（total_balance）")
    expect(bad.error).toContain("不是余额为 0")
    expect(bad.windows).toEqual([])
    // the ledger never saw the null: the next good read is a fresh sight
    balance = 990
    const good = await hooks.auth.usage(async () => auth)
    expect(good.error).toBeUndefined()
    expect(good.balance).toBe("990 积分")
    expect(good.windows.find((x) => x.name === "本轮消耗")).toBeUndefined()
    expect(good.windows.find((x) => x.name === "积分余额")?.balance).toBe(990)
  } finally {
    globalThis.fetch = realFetch
    rmSync(dir, { recursive: true, force: true })
  }
})


// ── 活动积分（0.2.16）──────────────────────────────────────────────────

// 真实流水条目形状（2026-11-06 真机抓包）。metadata 按事件类型有/无；
// expire 带顶层+metadata 的 wallet_scope 但没有 activity_id；debit 同。
const ledEntry = (o = {}) => ({
  id: String(o.id ?? 1),
  asset_type: "point",
  wallet_type: "earned",
  wallet_id: o.wallet ?? "wlt_a1",
  wallet_scope: o.scope ?? "campaign",
  mutation_type: o.type ?? "credit",
  amount: o.amount ?? 4000,
  description: o.desc ?? "AutoClaw Weekly Perks +4000 credits",
  occurred_at: "2026-11-06T01:00:11.16+08:00",
  ...(o.noMeta ? {} : { metadata: o.meta ?? {
    activity_id: o.act ?? "autoclaw_weekly_perks_20261013",
    event_type: "autoclaw_user_active",
    wallet_scope: o.scope ?? "campaign",
    reward_points: String(o.amount ?? 4000),
    grant_date: "2026-11-02",
    period_id: "454",
    wallet_instance_balance_after: "5000",
  } }),
})
const led = (entries, extra = {}) =>
  Response.json({ code: 0, msg: "SUCCESS", data: { entries, next_page_token: "", ...extra } })

// 活动测试统一路由：按 pathname 分支（"wallet_scope" 会撞 includes("wallet")）。
const campFetch = ({ total = 5000, ledger, calls = [], signin = null, complete = null, card = null, expiring = null } = {}) => (input, init) => {
  const url = new URL(String(input))
  if (url.pathname === "/agent-assetmgr/api/v1/points/expiring-instances" && expiring) return expiring(url, init)
  if (url.pathname.startsWith("/asset-operation/api/v1/checkin/")) {
    return typeof card === "function" ? card(url, init) : hiddenCard()
  }
  if (url.pathname.endsWith("/wallets")) {
    return Response.json({ code: 0, data: { total_balance: total, wallets: [] } })
  }
  if (url.pathname === "/agent-assetmgr/api/v1/ledgers_std") {
    calls.push({ url, headers: new Headers(init?.headers) })
    return typeof ledger === "function" ? ledger(url) : led(ledger ?? [])
  }
  if (url.pathname.endsWith("/autoclaw-task-list")) {
    return typeof signin === "function" ? signin() : (signin ?? Response.json({ code: 0, data: [] }))
  }
  if (url.pathname.endsWith("/autoclaw-task-complete")) {
    return typeof complete === "function" ? complete() : (complete ?? signedTask(400, 1))
  }
  return Response.json({ code: 0, data: {} })
}
const campAuth = (tag, extra = {}) => ({
  type: "oauth", access: `at-camp-${tag}`, refresh: claimJwt(`camp-${tag}`),
  accountId: "测试账号", uid: `u-camp-${tag}`, ...extra,
})
const campHooks = async (client = { auth: { set: async () => {} } }) =>
  AutoclawAuthPlugin({ client }, {})

const campCleanup = (realFetch, dir) => {
  globalThis.fetch = realFetch
  _internal.clearCampaignLedger()
  if (dir) rmSync(dir, { recursive: true, force: true })
}

// A+B+C 全量：按实例对账的剩余、已领、过期，以及活动名标签。
test("campaign: the card names live campaign points, claims and expiries (A+B+C)", async () => {
  const realFetch = globalThis.fetch
  const dir = mkdtempSync(join(tmpdir(), "autoclaw-camp-"))
  _internal.setUsageStatePath(join(dir, ".usage-state.json"))
  const calls = []
  globalThis.fetch = campFetch({
    total: 6800,
    calls,
    ledger: [
      ledEntry({ id: 1, wallet: "wlt_live", amount: 4000, desc: "AutoClaw Weekly Perks +4000 credits" }),
      ledEntry({ id: 2, wallet: "wlt_dead", amount: 10000, desc: "New-user credits (Day 1/7) +10000", act: "autoclaw_new_user_day_1_to_7_bonus_new_20260922" }),
      ledEntry({ id: 3, wallet: "wlt_dead", type: "debit", amount: -2289, noMeta: true }),
      ledEntry({ id: 4, wallet: "wlt_dead", type: "expire", amount: -7711, noMeta: true, desc: "活动积分到期失效" }),
    ],
  })
  try {
    const hooks = await campHooks()
    const u = await hooks.auth.usage(async () => campAuth("happy"))
    const row = u.windows.find((w) => w.name === "活动积分")
    expect(row).toBeDefined()
    expect(row.aside).toBe(true)
    expect(row.used).toBe(0)
    expect(row.balance).toBeUndefined()
    // Weekly Perks 实例活着：4000 − 0 − 0；新用户礼实例清零：不进剩余
    expect(row.display).toBe("剩 4,000（AutoClaw Weekly Perks） · 已领 14,000 · 过期 7,711（近期）")
    // 余额行保持干净的总额（绝不被活动标签污染）
    expect(u.balance).toBe("6,800 积分")
    // 请求契约：过滤参数 + 账号令牌 + 无 X-Authorization
    expect(calls.length).toBe(1)
    const q = calls[0].url.searchParams
    expect(q.get("biz_app_id")).toBe("autoclaw")
    expect(q.get("wallet_scope")).toBe("campaign")
    expect(calls[0].headers.get("Authorization")).toBe("Bearer at-camp-happy")
    expect(calls[0].headers.get("X-Channel")).toBe("AutoClaw4") // bizHeaders（同 fetchWallets）
    expect(calls[0].headers.get("X-Authorization")).toBeNull()
  } finally {
    campCleanup(realFetch, typeof dir !== "undefined" ? dir : undefined)
  }
})

// 服务端忽略过滤参数时（返回了 annual 条目），客户端必须再过滤。
test("campaign: a server that ignores wallet_scope is re-filtered client-side", async () => {
  const realFetch = globalThis.fetch
  const dir = mkdtempSync(join(tmpdir(), "autoclaw-camp-"))
  _internal.setUsageStatePath(join(dir, ".usage-state.json"))
  globalThis.fetch = campFetch({
    total: 4000,
    ledger: [
      ledEntry({ id: 1, wallet: "wlt_c", amount: 4000, scope: "campaign" }),
      ledEntry({ id: 2, wallet: "wlt_d", amount: 400, scope: "annual", desc: "每日签到" }),
      ledEntry({ id: 3, wallet: "wlt_d", type: "debit", amount: -45, scope: "annual", noMeta: true }),
    ],
  })
  try {
    const hooks = await campHooks()
    const u = await hooks.auth.usage(async () => campAuth("refilter"))
    const row = u.windows.find((w) => w.name === "活动积分")
    expect(row.display).toBe("剩 4,000（AutoClaw Weekly Perks） · 已领 4,000 · 过期 0（近期）")
  } finally {
    campCleanup(realFetch, typeof dir !== "undefined" ? dir : undefined)
  }
})

// 没有活动历史（entries 空 / 全是别的 scope / 读取失败）→ 整行省略。
test("campaign: no campaign history or a failed read omits the row, never breaks the card", async () => {
  const realFetch = globalThis.fetch
  const dir = mkdtempSync(join(tmpdir(), "autoclaw-camp-"))
  _internal.setUsageStatePath(join(dir, ".usage-state.json"))
  globalThis.fetch = campFetch({ total: 1000, ledger: [] })
  try {
    const hooks = await campHooks()
    const u1 = await hooks.auth.usage(async () => campAuth("empty"))
    expect(u1.windows.some((w) => w.name === "活动积分")).toBe(false)
    expect(u1.balance).toBe("1,000 积分")
    expect(u1.error).toBeUndefined()
    _internal.clearCampaignLedger()
    // 流水接口整体 500：余额照常
    globalThis.fetch = campFetch({ total: 1000, ledger: () => new Response("boom", { status: 500 }) })
    const u2 = await hooks.auth.usage(async () => campAuth("empty"))
    expect(u2.balance).toBe("1,000 积分")
    expect(u2.windows.some((w) => w.name === "活动积分")).toBe(false)
  } finally {
    campCleanup(realFetch, typeof dir !== "undefined" ? dir : undefined)
  }
})

// TTL 缓存：10 分钟内第二次 usage() 不再打流水；两个账号各查各的。
test("campaign: the ledger read is cached per account for 10 minutes", async () => {
  const realFetch = globalThis.fetch
  const dir = mkdtempSync(join(tmpdir(), "autoclaw-camp-"))
  _internal.setUsageStatePath(join(dir, ".usage-state.json"))
  const calls = []
  globalThis.fetch = campFetch({
    total: 4000,
    calls,
    ledger: [ledEntry({ id: 1, wallet: "wlt_c", amount: 4000 })],
  })
  try {
    const hooks = await campHooks()
    const a = campAuth("cache-a")
    const b = campAuth("cache-b")
    await hooks.auth.usage(async () => a)
    await hooks.auth.usage(async () => a)
    await hooks.auth.usage(async () => b)
    const ledgerCalls = calls.filter((c) => c.url.pathname === "/agent-assetmgr/api/v1/ledgers_std").length
    expect(ledgerCalls).toBe(2) // a 一次 + b 一次
  } finally {
    campCleanup(realFetch, typeof dir !== "undefined" ? dir : undefined)
  }
})

// checkin 里 user-info 成功（活动可能刚到账）→ 缓存立即失效。
test("campaign: a checkin whose user-info reached the server invalidates the cache", async () => {
  const realFetch = globalThis.fetch
  const dir = mkdtempSync(join(tmpdir(), "autoclaw-camp-"))
  _internal.setUsageStatePath(join(dir, ".usage-state.json"))
  const calls = []
  globalThis.fetch = campFetch({
    total: 4000,
    calls,
    signin: () => pendingTask(),
    ledger: [ledEntry({ id: 1, wallet: "wlt_c", amount: 4000 })],
  })
  try {
    const hooks = await campHooks()
    const auth = campAuth("invalidate")
    await hooks.auth.usage(async () => auth)
    await hooks.auth.checkin(async () => auth) // user-info code=0 → uiReached
    await hooks.auth.usage(async () => auth)
    const ledgerCalls = calls.filter((c) => c.url.pathname === "/agent-assetmgr/api/v1/ledgers_std").length
    expect(ledgerCalls).toBe(2) // 失效后重新拉取
  } finally {
    campCleanup(realFetch, typeof dir !== "undefined" ? dir : undefined)
  }
})

// 0.2.15 遗留 P0-2：CAS 把「已登出」当「未变」会覆盖用户凭证——现在必须跳过写回。
// 场景：task-list 401 → refresh 轮换 → CAS 复读时发现用户已登出（getAuth 返回 null）。
test("checkin: a logged-out account is never resurrected by the rotation write-back", async () => {
  const realFetch = globalThis.fetch
  const auth = campAuth("cas-logout")
  const sets = []
  globalThis.fetch = campFetch({
    total: 4000,
    ledger: [ledEntry({ id: 1, wallet: "wlt_c", amount: 4000 })],
  })
  const staleFetch = globalThis.fetch
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url.includes("/asset-operation/api/v1/checkin/")) return hiddenCard()
    if (url.includes("/userapi/v1/refresh") || url.includes("/agent-refresh")) {
      return Response.json({ code: 0, msg: "SUCCESS", data: { access_token: claimJwt("cas-logout-fresh"), refresh_token: "rt-cas-fresh" } })
    }
    return staleFetch(input)
  }
  try {
    let reads = 0
    const hooks = await campHooks({ auth: { set: async (o) => { sets.push(o); return { data: true } } } })
    const expiredTaskList = () => new Response("{}", { status: 401 })
    const prev = globalThis.fetch
    globalThis.fetch = async (input) => {
      const url = String(input)
      if (url.includes("/asset-operation/api/v1/checkin/")) return hiddenCard()
      if (url.includes("autoclaw-task-list")) return expiredTaskList()
      return prev(input)
    }
    let threw
    try { await hooks.auth.checkin(async () => (++reads === 1 ? auth : null)) } catch (e) { threw = e }
    expect(reads).toBeGreaterThanOrEqual(2) // CAS 复读确实发生了
    expect(sets.length).toBe(0) // 绝不复活已登出的记录
    expect(threw?.signIn ?? "none").toBe("none") // 不标 expired（用户已登出是用户的行为）
  } finally {
    campCleanup(realFetch, typeof dir !== "undefined" ? dir : undefined)
  }
})

// 0.2.15 遗留 P0-3：额度用尽的 403 不是登录失效——不烧 RT、不标 expired。
test("checkin: a quota-exhausted 403 at task-list keeps the sign-in and never refreshes", async () => {
  const realFetch = globalThis.fetch
  let refreshes = 0
  globalThis.fetch = campFetch({
    total: 4000,
    ledger: [ledEntry({ id: 1, wallet: "wlt_c", amount: 4000 })],
  })
  const staleFetch = globalThis.fetch
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url.includes("/asset-operation/api/v1/checkin/")) return hiddenCard()
    if (url.includes("autoclaw-task-list")) {
      return new Response(String.raw`{"code":810000,"message":"GLM-5.3 免费额度已用完,请购买充值"}`, { status: 403 })
    }
    if (url.includes("/userapi/v1/refresh") || url.includes("/agent-refresh")) refreshes++
    return staleFetch(input)
  }
  try {
    const hooks = await campHooks()
    let threw
    try { await hooks.auth.checkin(async () => campAuth("quota403")) } catch (e) { threw = e }
    expect(threw).toBeInstanceOf(Error)
    expect(threw.message).toContain("额度已用完")
    expect(threw.signIn).toBe("kept") // 登录保留，不是 expired
    expect(refreshes).toBe(0) // 不烧 RT
  } finally {
    campCleanup(realFetch, typeof dir !== "undefined" ? dir : undefined)
  }
})

// 0.2.15 遗留 P0-1：刷新成功后的重试再遇 401，绝不能把健康账号标成 expired。
test("checkin: a second 401 right after a successful renewal degrades to a retryable failure", async () => {
  const realFetch = globalThis.fetch
  const auth = campAuth("reexpired")
  const sets = []
  let oldReads = 0
  let stage = "old"
  globalThis.fetch = campFetch({
    total: 4000,
    ledger: [ledEntry({ id: 1, wallet: "wlt_c", amount: 4000 })],
  })
  const staleFetch = globalThis.fetch
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url.includes("/asset-operation/api/v1/checkin/")) return hiddenCard()
    if (url.includes("/userapi/v1/refresh") || url.includes("/agent-refresh")) {
      stage = "new"
      return Response.json({ code: 0, msg: "SUCCESS", data: { access_token: claimJwt("reexpired-fresh"), refresh_token: "rt-reexpired-fresh" } })
    }
    if (url.includes("autoclaw-task-list")) return new Response("{}", { status: 401 }) // 两个阶段都 401
    return staleFetch(input)
  }
  try {
    const hooks = await campHooks({ auth: { set: async (o) => { sets.push(o); return { data: true } } } })
    let threw
    try { await hooks.auth.checkin(async () => (++oldReads <= 2 ? auth : null)) } catch (e) { threw = e }
    expect(threw).toBeInstanceOf(Error)
    expect(threw.signIn).toBeUndefined() // 关键：不能带 expired
    expect(sets.length).toBe(1) // 刷新已写回，账号仍是健康的
  } finally {
    campCleanup(realFetch, typeof dir !== "undefined" ? dir : undefined)
  }
})

// 0.2.15 遗留 P1-4：混合 host 失败必须保住 expired 标记。两种顺序都测：
// ① 主 host 401、备用 host 网络错：标记保住，刷新一次；② 主 host 网络错、
// 备用 host 401：0.2.42 起备用 host 是另一个区，它的 401 是跨区噪音（#2706：
// 海外网关对国内 token 回 401 {"error":"Invalid token"}），不花 refresh token，
// 这一轮记 failed，30 分钟后再问主 host。
test("checkin: only the home host's 401 in a mixed host failure refreshes", async () => {
  const realFetch = globalThis.fetch
  for (const order of ["expired-first", "network-first"]) {
    const auth = campAuth(`mixedfail-${order}`)
    let refreshes = 0
    globalThis.fetch = campFetch({ total: 4000, ledger: [ledEntry({ id: 1, wallet: "wlt_c", amount: 4000 })] })
    const staleFetch = globalThis.fetch
    globalThis.fetch = async (input) => {
      const url = String(input)
      if (url.includes("/asset-operation/api/v1/checkin/")) return hiddenCard()
      if (url.includes("autoclaw-task-list")) {
        const host = new URL(String(input)).host
        const first = host === "autoglm-api.autoglm.ai"
        const isExpiredTurn = order === "expired-first" ? first : !first
        return isExpiredTurn ? new Response("{}", { status: 401 }) : (() => { throw new Error("ECONNRESET") })()
      }
      if (url.includes("/userapi/v1/refresh") || url.includes("/agent-refresh")) {
        refreshes++
        return Response.json({ code: 0, msg: "SUCCESS", data: { access_token: claimJwt(`mixedfail-${order}-fresh`), refresh_token: `rt-mixedfail-${order}-fresh` } })
      }
      return staleFetch(input)
    }
    try {
      const hooks = await campHooks()
      let threw
      try { await hooks.auth.checkin(async () => auth) } catch (e) { threw = e }
      if (order === "expired-first") {
        expect(refreshes).toBe(1) // 主 host 的 expired 标记没丢 → 刷新发生了
        expect(threw?.message ?? "").not.toBeUndefined()
      } else {
        expect(refreshes).toBe(0) // 备用 host 的跨区 401 不算登录失效
      }
    } finally {
      _internal.clearRefreshGates()
      campCleanup(realFetch, typeof dir !== "undefined" ? dir : undefined)
    }
  }
})

// 0.2.15 遗留 P1-5 姐妹案：主 host 空 []、备用 host 有任务 → 必须用备用 host 签上。
test("checkin: an empty task list on host[0] still finds the task on host[1]", async () => {
  const realFetch = globalThis.fetch
  const auth = campAuth("emptyfirst")
  globalThis.fetch = campFetch({ total: 4000, ledger: [ledEntry({ id: 1, wallet: "wlt_c", amount: 4000 })] })
  const staleFetch = globalThis.fetch
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url.includes("/asset-operation/api/v1/checkin/")) return hiddenCard()
    if (url.includes("autoclaw-task-list")) {
      const host = new URL(String(input)).host
      return host === "autoglm-api.autoglm.ai"
        ? Response.json({ code: 0, data: [] })
        : pendingTask()
    }
    if (url.includes("autoclaw-task-complete")) return signedTask(400, 2)
    return staleFetch(input)
  }
  try {
    const hooks = await campHooks()
    const r = await hooks.auth.checkin(async () => auth)
    expect(r.outcome).toBe("claimed")
    expect(r.credit).toBe(400)
  } finally {
    campCleanup(realFetch, typeof dir !== "undefined" ? dir : undefined)
  }
})

// 0.2.15 遗留 P1-6：user-info 失败时 done 路径也要说「活动没触发」。
test("campaign: a done checkin still reports when the login event never reached the server", async () => {
  const realFetch = globalThis.fetch
  const dir = mkdtempSync(join(tmpdir(), "autoclaw-camp-"))
  _internal.setUsageStatePath(join(dir, ".usage-state.json"))
  globalThis.fetch = campFetch({
    total: 4000,
    signin: () => completedTask(),
    ledger: [ledEntry({ id: 1, wallet: "wlt_c", amount: 4000 })],
  })
  const staleFetch = globalThis.fetch
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url.includes("/asset-operation/api/v1/checkin/")) return hiddenCard()
    if (url.includes("/userapi/v1/user-info")) return Response.json({ code: 410000, msg: "用户未登录" })
    return staleFetch(input)
  }
  try {
    const hooks = await campHooks()
    const r = await hooks.auth.checkin(async () => campAuth("donenote"))
    expect(r.outcome).toBe("done")
    expect(r.message).toContain("活动奖励未触发")
  } finally {
    campCleanup(realFetch, typeof dir !== "undefined" ? dir : undefined)
  }
})

// 0.2.15 遗留 P1-8：401 带 code:0 的怪响应不算「活动已触发」（假成功）。
test("campaign: a 401 with a zero code is not a reached login event", async () => {
  const realFetch = globalThis.fetch
  const dir = mkdtempSync(join(tmpdir(), "autoclaw-camp-"))
  _internal.setUsageStatePath(join(dir, ".usage-state.json"))
  globalThis.fetch = campFetch({
    total: 4000,
    signin: () => completedTask(),
    ledger: [ledEntry({ id: 1, wallet: "wlt_c", amount: 4000 })],
  })
  const staleFetch = globalThis.fetch
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url.includes("/asset-operation/api/v1/checkin/")) return hiddenCard()
    if (url.includes("/userapi/v1/user-info")) return Response.json({ code: 0, msg: "SUCCESS" }, { status: 401 })
    return staleFetch(input)
  }
  try {
    const hooks = await campHooks()
    const r = await hooks.auth.checkin(async () => campAuth("fakeok"))
    expect(r.outcome).toBe("done")
    expect(r.message).toContain("活动奖励未触发") // 假成功被识破：活动其实没触发
  } finally {
    campCleanup(realFetch, dir)
  }
})

// fmtPoints：确定性三位分组（不依赖 locale）。
test("campaign: numbers are grouped in threes, deterministically", () => {
  expect(_internal.fmtPoints(0)).toBe("0")
  expect(_internal.fmtPoints(999)).toBe("999")
  expect(_internal.fmtPoints(1000)).toBe("1,000")
  expect(_internal.fmtPoints(14000)).toBe("14,000")
  expect(_internal.fmtPoints(1234567)).toBe("1,234,567")
  expect(_internal.fmtPoints(1234.6)).toBe("1,235")
})

// 聚合的数字边界：字符串金额、缺失 metadata、未知 mutation_type。
// mutation_type 大小写不敏感（服务端约定小写，防御性归一后照算）。
test("campaign: the breakdown survives weird entries without miscounting", () => {
  const b = _internal.campaignBreakdown([
    ledEntry({ id: 1, wallet: "w1", amount: "4000" }), // 字符串金额（防御）
    ledEntry({ id: 2, wallet: "w1", type: "debit", amount: -1000, noMeta: true }),
    ledEntry({ id: 3, wallet: "w2", amount: 500, type: "Credit" }), // 大小写归一后照算
    ledEntry({ id: 4, wallet: "w3", type: "refund", amount: -99, noMeta: true }), // 未知类型 → 忽略
    ledEntry({ id: 5, wallet: "w4", type: "expire", amount: -800, noMeta: true, desc: "活动积分到期失效" }),
    { id: "6", mutation_type: "credit", amount: "not-a-number", wallet_id: "w5", metadata: { wallet_scope: "campaign" } }, // 非数字 → 忽略
    null,
    "junk",
  ])
  expect(b.claimed).toBe(4500)
  expect(b.expired).toBe(800)
  expect(b.remaining).toBe(3500) // w1: 4000−1000 = 3000；w2: 500 → 3500
  expect(b.labels).toEqual(["AutoClaw Weekly Perks"])
})


// ── yetone #774 review：作者亲测「改坏也不红」的缺件 ──────────────────────────

// review 1+2：auth.refresh 带 signinOnUsage 时，task-complete 的 403-quota
// 必须照常返回轮换后的令牌，绝不抛 signIn:expired（旧链路 maybeSignin 会把
// 403 标成登录失效，magpie 的 renewLocked 读到就登出账号、新令牌丢失）。
test("review#1: auth.refresh with signinOnUsage and a quota 403 at task-complete returns the rotated tokens", async () => {
  const realFetch = globalThis.fetch
  const freshAccess = claimJwt("rev-fresh")
  let refreshes = 0
  globalThis.fetch = (input) => {
    const url = String(input)
    if (url.includes("/refresh") || url.includes("/agent-refresh")) {
      refreshes++
      return Response.json({ code: 0, msg: "SUCCESS", data: { access_token: freshAccess, refresh_token: "rt-rev-fresh" } })
    }
    if (url.includes("/autoclaw-task-complete")) {
      return new Response(String.raw`{"code":810000,"message":"GLM-5.3 免费额度已用完"}`, { status: 403 })
    }
    return Response.json({ code: 0, data: {} })
  }
  try {
    const hooks = await AutoclawAuthPlugin(
      { client: { auth: { set: async () => ({ data: true }) } } },
      { signin: true, signinOnUsage: true },
    )
    const auth = claimAuth("rev-quota", { access: "at-rev-quota" })
    const t = await hooks.auth.refresh(auth)
    expect(t.refresh).toBe("rt-rev-fresh")
    expect(t.access).toBe(freshAccess)
    expect(refreshes).toBe(1)
  } finally {
    _internal.clearRefreshGates()
    _internal.clearRotatedMemo()
    globalThis.fetch = realFetch
  }
})

// 同一链路走 usage()：403-quota 不能把整张卡变成「积分查询失败」。
test("review#1: usage() with signinOnUsage and a quota 403 at task-complete still shows the balance", async () => {
  const realFetch = globalThis.fetch
  const dir = mkdtempSync(join(tmpdir(), "autoclaw-rev-"))
  _internal.setUsageStatePath(join(dir, ".usage-state.json"))
  globalThis.fetch = (input) => {
    const url = new URL(String(input))
    if (url.pathname.endsWith("/wallets")) return Response.json({ code: 0, data: { total_balance: 4000, wallets: [] } })
    if (url.pathname.endsWith("/autoclaw-task-list")) return Response.json({ code: 0, data: [{ task_id: "daily_signin", status: "pending", reward_points: 400 }] })
    if (url.pathname.endsWith("/autoclaw-task-complete")) {
      return new Response(String.raw`{"code":810000,"message":"GLM-5.3 免费额度已用完"}`, { status: 403 })
    }
    if (url.pathname === "/agent-assetmgr/api/v1/ledgers_std") return led([])
    return Response.json({ code: 0, data: {} })
  }
  try {
    const hooks = await AutoclawAuthPlugin(
      { client: { auth: { set: async () => ({ data: true }) } } },
      { signin: true, signinOnUsage: true },
    )
    const u = await hooks.auth.usage(async () => claimAuth("rev-usage", { access: "at-rev-usage" }))
    expect(u.error).toBeUndefined()
    expect(u.windows.some((w) => w.name === "积分余额")).toBe(true)
  } finally {
    _internal.clearCampaignLedger()
    globalThis.fetch = realFetch
    rmSync(dir, { recursive: true, force: true })
  }
})

// review 4a：Windows 上 HOME 常未设，配置目录必须落到用户目录，不能是盘根
// （旧实现 `${HOME ?? ""}/.config/magpie` → C:\.config\magpie，任意本地用户可写）。
test("review#4: the magpie config dir falls back to USERPROFILE/homedir when HOME is unset", () => {
  const saved = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, USERPROFILE: process.env.USERPROFILE }
  try {
    delete process.env.HOME
    delete process.env.XDG_CONFIG_HOME
    process.env.USERPROFILE = "C:\\Users\\Someone"
    const p = _internal.magpieCfgDir()
    expect(p).toBe("C:\\Users\\Someone/.config/magpie")
    expect(p).not.toBe("/.config/magpie")
    expect(p).not.toContain("C:\\.config")
    // USERPROFILE 也没有 → os.homedir()
    delete process.env.USERPROFILE
    const h = _internal.magpieCfgDir()
    expect(h.endsWith("/.config/magpie")).toBe(true)
    expect(h).not.toBe("/.config/magpie")
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v
    }
  }
})

// review 4b：内存兜底里的 access token 过期后，绝不能继续喂给调用方——
// 必须拿兜底里的新 RT 走一次真刷新。
test("review#4: an expired rotated-memo entry is dropped and refreshed over the wire", async () => {
  const realFetch = globalThis.fetch
  const freshAccess = claimJwt("memo-fresh")
  const bodies = []
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url.includes("/refresh") || url.includes("/agent-refresh")) {
      bodies.push(JSON.parse(String(init?.body ?? "{}")))
      return Response.json({ code: 0, msg: "SUCCESS", data: { access_token: freshAccess, refresh_token: "rt-memo-next" } })
    }
    return Response.json({ code: 0, data: {} })
  }
  try {
    _internal.clearRefreshGates()
    _internal.clearRotatedMemo()
    // 已花费的 RT → 一对令牌，但其中的 access 已经过期
    _internal.rememberRotated("rt-memo-spent", { access: claimJwt("memo-stale"), refresh: "rt-memo-live", expires: Date.now() - 1_000 })
    const t = await _internal.refreshShared("rt-memo-spent", [])
    expect(t.access).toBe(freshAccess)
    // 真的走了网络，而且用的是兜底里的新 RT（不是已花费的旧 RT）
    expect(bodies.length).toBe(1)
    expect(bodies[0].refresh_token).toBe("rt-memo-live")
    // 对照：未过期的兜底直接命中内存，不再打网络
    _internal.rememberRotated("rt-memo-spent-2", { access: claimJwt("memo-live"), refresh: "rt-memo-live-2", expires: Date.now() + 60_000 })
    const before = bodies.length
    const t2 = await _internal.refreshShared("rt-memo-spent-2", [])
    expect(bodies.length).toBe(before)
    expect(t2.refresh).toBe("rt-memo-live-2")
  } finally {
    _internal.clearRefreshGates()
    _internal.clearRotatedMemo()
    globalThis.fetch = realFetch
  }
})

// review 4c：refreshTokens 在首个 host 网络错误时必须继续试下一个 host
// （旧实现第一个 host 断连就整体中止，账号永远续不上期）。
test("review#4: a network failure on the first refresh host falls through to the next", async () => {
  const realFetch = globalThis.fetch
  const freshAccess = claimJwt("host-fb-fresh")
  const hosts = []
  globalThis.fetch = async (input) => {
    const u = new URL(String(input))
    hosts.push(u.host)
    if (u.host === "autoglm-api.autoglm.ai") throw new Error("ECONNRESET")
    return Response.json({ code: 0, msg: "SUCCESS", data: { access_token: freshAccess, refresh_token: "rt-host-fb" } })
  }
  try {
    _internal.clearRefreshGates()
    const rt = claimJwt("host-fb") // 非短信账号：GLOBAL 在前、CN 在后
    const t = await _internal.refreshTokens(rt, [])
    expect(hosts).toEqual(["autoglm-api.autoglm.ai", "autoglm-api.zhipuai.cn"])
    expect(t.access).toBe(freshAccess)
    expect(t.refresh).toBe("rt-host-fb")
  } finally {
    _internal.clearRefreshGates()
    globalThis.fetch = realFetch
  }
})

// review 4d：task-complete 的 403（额度用尽）在 checkin 里必须落成 failed、
// 不抛、不烧 RT——登录保留（dailySignin 不再把 HTTP 状态变成 signIn:expired）。
test("review#2: a 403 at task-complete ends the day as failed, keeps the sign-in and never refreshes", async () => {
  const realFetch = globalThis.fetch
  let refreshes = 0
  globalThis.fetch = campFetch({
    total: 4000,
    signin: () => pendingTask(),
    complete: () => new Response(String.raw`{"code":810000,"message":"GLM-5.3 免费额度已用完,请购买充值"}`, { status: 403 }),
    ledger: [ledEntry({ id: 1, wallet: "wlt_c", amount: 4000 })],
  })
  const staleFetch = globalThis.fetch
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url.includes("/asset-operation/api/v1/checkin/")) return hiddenCard()
    if (url.includes("/refresh") || url.includes("/agent-refresh")) refreshes++
    return staleFetch(input)
  }
  try {
    const hooks = await campHooks()
    let threw
    let result
    try { result = await hooks.auth.checkin(async () => campAuth("keep403")) } catch (e) { threw = e }
    expect(threw).toBeUndefined()
    expect(result.outcome).toBe("failed")
    expect(result.signIn).toBeUndefined()
    expect(refreshes).toBe(0)
  } finally {
    campCleanup(realFetch)
  }
})

// review 5：campaignCached 的注释说「失败不缓存」，实现也必须如此——
// 一次瞬时失败不能让活动行消失 10 分钟。
test("review#5: a ledger read failure is not cached — the next usage() retries the wire", async () => {
  const realFetch = globalThis.fetch
  const dir = mkdtempSync(join(tmpdir(), "autoclaw-rev2-"))
  _internal.setUsageStatePath(join(dir, ".usage-state.json"))
  let calls = 0
  globalThis.fetch = campFetch({ total: 4000, ledger: () => { calls++; return new Response("boom", { status: 500 }) } })
  try {
    const hooks = await campHooks()
    const auth = campAuth("rev-retry")
    const u1 = await hooks.auth.usage(async () => auth)
    expect(u1.balance).toBe("4,000 积分")
    expect(u1.windows.some((w) => w.name === "活动积分")).toBe(false) // 第一次读失败 → 省略活动行
    expect(calls).toBe(2) // 两个 host 都试过，都失败
    const u2 = await hooks.auth.usage(async () => auth)
    expect(calls).toBe(4) // 失败未被缓存：第二次又重新打了两个 host
    expect(u2.error).toBeUndefined()
    expect(u2.balance).toBe("4,000 积分")
  } finally {
    campCleanup(realFetch, dir)
  }
})


// ── 代理审查修复（0.2.16 第三轮）：memo 全路径、缓存复活、note 追加 ──────────

// P1：refreshShared 成功即记 memo——auth.refresh 路径轮换后，>60s（gate 已清）
// 还持有旧 RT 的第二条记录必须拿到兜底令牌，而不是拿死 RT 打网络被判 expired。
test("agent: a stale RT holder gets the memo'd pair after the gate is swept", async () => {
  const realFetch = globalThis.fetch
  let rotations = 0
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url.includes("/refresh") || url.includes("/agent-refresh")) {
      rotations++
      return Response.json({ code: 0, msg: "SUCCESS", data: { access_token: claimJwt(`memo-all-${rotations}`), refresh_token: `rt-all-${rotations}` } })
    }
    return Response.json({ code: 0, data: {} })
  }
  try {
    _internal.clearRefreshGates()
    _internal.clearRotatedMemo()
    const t1 = await _internal.refreshShared("rt-spent-0", [])
    expect(t1.refresh).toBe("rt-all-1")
    // 模拟 60 秒后 gate 被清理（不真等：直接清 gates，memo 保留）
    _internal.clearRefreshGates()
    // 另一条记录拿着同一个已花费的旧 RT 续期 → 命中 memo，零额外网络
    const t2 = await _internal.refreshShared("rt-spent-0", [])
    expect(t2.refresh).toBe("rt-all-1")
    expect(rotations).toBe(1)
  } finally {
    _internal.clearRefreshGates()
    _internal.clearRotatedMemo()
    globalThis.fetch = realFetch
  }
})

// P2：campaignCached 的在途读迟于失效返回时不得写回——checkin 刚删的缓存
// 不能被旧读复活（刚领的奖励要立即可见）。
test("agent: an in-flight ledger read that lands after invalidation is not re-cached", async () => {
  _internal.clearCampaignLedger()
  let release
  const pending = new Promise((r) => { release = r })
  const key = "agent|uid:resurrect"
  let loads = 0
  const slow = () => { loads++; return pending.then(() => ["old-entry"]) }
  const p = pendingRead(key, slow)
  // 在途期间：失效（checkin 里 user-info 到达时的行为）
  _internal.clearCampaignLedger()
  release()
  expect(await p).toEqual(["old-entry"]) // 在途的调用方照常拿到它要的数据
  // 缓存必须仍是空：下一次走 loader，而不是读被复活的旧条目
  const fresh = await pendingRead(key, () => Promise.resolve(["new-entry"]))
  expect(fresh).toEqual(["new-entry"])
  expect(loads).toBe(1) // 只有第一次真正加载；第二次用的是新 loader（说明没缓存旧值）
})
// 直接驱动 campaignCached（不经过 usage，避免多路径干扰）
function pendingRead(key, loader) {
  return _internal.campaignCached(key, loader)
}

// note 追加而非覆盖：签到成功消息必须保留，活动提示只接在后面。
test("agent: a claimed checkin keeps its own message and appends the campaign note", async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = campFetch({
    total: 4000,
    signin: () => pendingTask(),
    complete: () => signedTask(400, 3),
  })
  const staleFetch = globalThis.fetch
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url.includes("/asset-operation/api/v1/checkin/")) return hiddenCard()
    // user-info 完全失败：登录事件没到服务端
    if (url.includes("/userapi/v1/user-info")) throw new Error("ECONNRESET")
    return staleFetch(input)
  }
  try {
    const hooks = await campHooks()
    const r = await hooks.auth.checkin(async () => campAuth("appendnote"))
    expect(r.outcome).toBe("claimed")
    expect(r.credit).toBe(400)
    // 两段都在：真实签到结果 + 活动提示（顺序固定）
    expect(r.message).toContain("已签到")
    expect(r.message).toContain("活动奖励未触发")
    expect(r.message.indexOf("已签到")).toBeLessThan(r.message.indexOf("活动奖励未触发"))
  } finally {
    campCleanup(realFetch)
  }
})

// 失败路径同样保留原因（不能被活动提示吞掉）。
test("agent: a failed checkin keeps its failure reason when the login event missed", async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = campFetch({
    total: 4000,
    signin: () => pendingTask(),
    complete: () => new Response("boom", { status: 500 }),
  })
  const staleFetch = globalThis.fetch
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url.includes("/asset-operation/api/v1/checkin/")) return hiddenCard()
    if (url.includes("/userapi/v1/user-info")) throw new Error("ECONNRESET")
    return staleFetch(input)
  }
  try {
    const hooks = await campHooks()
    const r = await hooks.auth.checkin(async () => campAuth("appendfail"))
    expect(r.outcome).toBe("failed")
    expect(r.message).toContain("签到接口无响应") // 真实原因保留
    expect(r.message).toContain("活动奖励未触发")
  } finally {
    campCleanup(realFetch)
  }
})

// A2：md5Hex 已知向量——防止签名算法被换掉而测试仍绿（自证陷阱）。
test("agent: the request signature is real MD5, pinned by a known vector", () => {
  expect(_internal.md5Hex("abc")).toBe("900150983cd24fb0d6963f7d28e17f72")
  expect(_internal.md5Hex("")).toBe("d41d8cd98f00b204e9800998ecf8427e")
  expect(_internal.md5Hex("100003&1700000000&38d2391985e2369a5fb8227d8e6cd5e5")).toHaveLength(32)
})

// A5：北京日界（UTC+8）——16:00Z 之后已经是北京的第二天。
test("agent: the signin day boundary is Beijing time, not UTC", () => {
  expect(_internal.beijingDayOf(new Date("2026-11-06T15:30:00Z"))).toBe("2026-11-06") // 北京 23:30
  expect(_internal.beijingDayOf(new Date("2026-11-06T16:30:00Z"))).toBe("2026-11-07") // 北京次日 00:30
  expect(_internal.beijingDayOf(new Date("2026-11-06T00:30:00Z"))).toBe("2026-11-06") // 北京 08:30
})

// C2：signinOnUsage 默认关——usage() 看到未签任务也绝不能自动签。
test("agent: usage() never signs in when signinOnUsage is off (the default)", async () => {
  const realFetch = globalThis.fetch
  const dir = mkdtempSync(join(tmpdir(), "autoclaw-ag2-"))
  _internal.setUsageStatePath(join(dir, ".usage-state.json"))
  const completes = []
  globalThis.fetch = campFetch({
    total: 5000,
    ledger: [],
    signin: () => pendingTask(),
    complete: () => { completes.push(1); return signedTask(400, 1) },
  })
  try {
    const hooks = await campHooks() // 默认 options
    const u = await hooks.auth.usage(async () => campAuth("defaultoff"))
    expect(completes.length).toBe(0) // 没打 task-complete
    expect(u.windows.find((w) => w.name === "每日签到")?.display).toBe("今日未签（+400）")
  } finally {
    campCleanup(realFetch, dir)
  }
})

// C12：maybeSignin 同日去重（北京日），且第二次调用不再打网络。
test("agent: maybeSignin signs once per Beijing day per account", async () => {
  const realFetch = globalThis.fetch
  let signs = 0
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url.includes("/autoclaw-task-complete")) {
      signs++
      return Response.json({ code: 0, data: { success: true, reward_points: 400, continuous_days: 1 } })
    }
    return Response.json({ code: 0, data: {} })
  }
  try {
    const opts = { signin: true, signinOnUsage: true }
    const key = `agent-dedupe-${Date.now()}`
    await _internal.maybeSignin("at-x", "https://autoglm-api.autoglm.ai", opts, "usage", key)
    await _internal.maybeSignin("at-x", "https://autoglm-api.autoglm.ai", opts, "usage", key)
    expect(signs).toBe(1)
  } finally {
    globalThis.fetch = realFetch
  }
})


// ── maintainer 第三轮 review（4 项）：日界测试、淘汰语义 ────────────────────

// 北京日界在 maybeSignin 里的使用（他亲手把 beijingDayOf() 改成 UTC 日后 90 测试
// 仍全绿）。用 bun 的 setSystemTime 停在「两套日界结论不同」的时刻，双向验证：
// ① 同一北京日、跨 UTC 日 → 绝不重签（UTC 版会签两次）；② 同一 UTC 日、
// 跨北京日 → 必须重签（UTC 版会断签）。
// 恢复必须用无参的 setSystemTime()：带参调用（含 setSystemTime(Date.now())）
// 只是把时钟冻结在另一个常量上，不会交还真实时间（review #4 实测，
// qoder 的 checkin 测试的 afterEach 也是这么做的）。
test("maintainer: maybeSignin dedupes by the Beijing day, in both directions", async () => {
  const realFetch = globalThis.fetch
  let signs = 0
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url.includes("/autoclaw-task-complete")) {
      signs++
      return Response.json({ code: 0, data: { success: true, reward_points: 400, continuous_days: 1 } })
    }
    return Response.json({ code: 0, data: {} })
  }
  const opts = { signin: true, signinOnUsage: true }
  const host = "https://autoglm-api.autoglm.ai"
  const key = "bj-day"
  try {
    // 起点：北京 11-07 07:30（UTC 11-06 23:30）——UTC 日 11-06、北京日 11-07
    setSystemTime(new Date("2026-11-06T23:30:00Z"))
    await _internal.maybeSignin("at-bj", host, opts, "usage", key)
    expect(signs).toBe(1)
    // +1h：北京 11-07 08:30（UTC 11-07 00:30）——UTC 日翻了、北京日没翻 → 不重签
    setSystemTime(new Date("2026-11-07T00:30:00Z"))
    await _internal.maybeSignin("at-bj", host, opts, "usage", key)
    expect(signs).toBe(1)
    // +24h：北京 11-08 07:30（UTC 11-07 23:30）——北京日翻了、UTC 日没翻 → 必须重签
    setSystemTime(new Date("2026-11-07T23:30:00Z"))
    await _internal.maybeSignin("at-bj", host, opts, "usage", key)
    expect(signs).toBe(2)
  } finally {
    setSystemTime() // 无参 = 交还真实时钟（带参会冻结，见上）
    globalThis.fetch = realFetch
  }
})

// 淘汰只动「已定」条目：在途读被撕掉的话，它的结果无处写回（白打一次网络）。
// 100 个在途读占满缓存 → 插入第 101 条不得撕任何在途读 → 在途读完成后写回生效。
test("maintainer: cache eviction never evicts an in-flight read", async () => {
  _internal.clearCampaignLedger()
  const resolvers = []
  const inFlight = []
  try {
    for (let i = 0; i < 100; i++) {
      inFlight.push(_internal.campaignCached(`if-${i}`, () => new Promise((r) => resolvers.push(() => r([`v${i}`])))))
    }
    const v = await _internal.campaignCached("if-new", () => Promise.resolve(["new"]))
    expect(v).toEqual(["new"])
    // 放行所有在途读，并等它们自己的写成落定（不猜微任务跳数）
    for (const rel of resolvers) rel()
    await Promise.all(inFlight)
    let loads = 0
    const again = await _internal.campaignCached("if-0", () => { loads++; return Promise.resolve(["again"]) })
    expect(again).toEqual(["v0"]) // 读到的是写回的缓存值，不是新加载
    expect(loads).toBe(0)         // 若 if-0 被淘汰，这里会重新加载（loads=1 → 红）
  } finally {
    _internal.clearCampaignLedger()
  }
})

// 上限本身也要守卫（review #4：删掉 while (size >= MAX) 循环这条测试必须红）：
// 100 条已定 + 第 101 条 → 最旧的 cap-0 被挤出（读它要走网络），而新的头部还在。
// 注意 FIFO：读回 cap-0 又是一次插入，会把当时的次旧条目 cap-1 挤掉——
// 所以第二段断言选 cap-2（读 cap-0 时它还在）。
test("maintainer: a settled entry is evicted once the cache passes its cap", async () => {
  _internal.clearCampaignLedger()
  try {
    for (let i = 0; i < 100; i++) await _internal.campaignCached(`cap-${i}`, () => Promise.resolve([`v${i}`]))
    const v = await _internal.campaignCached("cap-new", () => Promise.resolve(["new"]))
    expect(v).toEqual(["new"])
    // cap-0 已被挤出：读它必须重新加载（loads=1）；这次重读又会挤掉下一旧的
    let loads0 = 0
    const first = await _internal.campaignCached("cap-0", () => { loads0++; return Promise.resolve(["v0-again"]) })
    expect(first).toEqual(["v0-again"])
    expect(loads0).toBe(1)
    // 刚插入的 cap-new 是最新条目，仍在缓存（loads=0）——证明淘汰只挤最旧的
    let loadsNew = 0
    const again = await _internal.campaignCached("cap-new", () => { loadsNew++; return Promise.resolve(["nope"]) })
    expect(again).toEqual(["new"])
    expect(loadsNew).toBe(0)
  } finally {
    _internal.clearCampaignLedger()
  }
})

// 进程时钟必须归还：setSystemTime(Date.now) 这类带参调用会把时钟冻在常量上，
// 全仓单进程跑测试时后面所有包基于时钟的等待会死等（CI 曾挂 55 分钟）。
// 守卫：上面的测试恢复后（无参 setSystemTime()），时钟必须照常流逝；
// 若有人改回带参恢复，这里会红。
test("maintainer: the fake clock never leaks into the rest of the suite", async () => {
  const t0 = Date.now()
  await Bun.sleep(60)
  expect(Date.now() - t0).toBeGreaterThanOrEqual(40)
})

// 维护者最终 review 点名的缺口：dailySignin 的「HTTP 非 2xx 一律返回 null」
// 没有专属测试。最险的形状是「HTTP 500 但 body 里写着 success:true」——
// 谁要是把 `if (!res.ok) return null` 删了（或改成先读 body），这条必须红。
test("0.2.18: a 500 with success:true in the body is a failure, not a claimed sign-in", async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(
    String.raw`{"code":0,"data":{"success":true,"reward_points":400}}`,
    { status: 500 },
  )
  try {
    // 直测 dailySignin：非 2xx → null（body 里写什么都一样）
    const r = await _internal.dailySignin("at-x", "https://autoglm-api.autoglm.ai")
    expect(r).toBeNull()
    // 经 checkinOutcome 的完整链路：null → failed，绝不落成 claimed
    expect(_internal.checkinOutcome(r).outcome).toBe("failed")
  } finally {
    globalThis.fetch = realFetch
  }
})

// 同族守卫：403 + success:true 同样必须失败（和维护者举的 500 是同一条 if 守住的）。
test("0.2.18: a 403 with success:true in the body is a failure too", async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(
    String.raw`{"code":0,"data":{"success":true,"reward_points":400}}`,
    { status: 403 },
  )
  try {
    expect(await _internal.dailySignin("at-x", "https://autoglm-api.autoglm.ai")).toBeNull()
  } finally {
    globalThis.fetch = realFetch
  }
})

// 经 checkin 的端到端：task-list 正常返回任务，task-complete 回 500+success:true，
// 当天必须落成 failed（30 分钟后重试），绝不能记成已签。
test("0.2.18: a checkin whose task-complete answers 500 with success:true ends the day as failed", async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = campFetch({
    total: 4000,
    ledger: [],
    signin: () => pendingTask(),
    complete: () => new Response(String.raw`{"code":0,"data":{"success":true,"reward_points":400}}`, { status: 500 }),
  })
  try {
    const hooks = await campHooks()
    const r = await hooks.auth.checkin(async () => campAuth("nonok500"))
    expect(r.outcome).toBe("failed")
    expect(r.credit).toBeUndefined()
    expect(r.message).toBe("签到接口无响应")
  } finally {
    campCleanup(realFetch)
  }
})

// plugins#891 (hj01857655): the CN managed gateway answers 401 "AutoClaw
// 登录状态失效" now and then while the same token is answered 200 seconds
// before and after, for bodies of the same size. These are the reporter's
// bytes for the refusal.
const BIG_401 = '{"error":{"code":null,"message":"AutoClaw 登录状态失效","param":null,"type":"authentication_error"}}'
// 煮酒 (Discord, 12-06): a 403 at a 274 KB request on both AutoClaw
// providers, said as "too large for AutoClaw". AutoClaw's words were thrown
// away, so these are made up: a refusal that names a reason of its own.
const OTHER_403 = '{"code":10086,"message":"请求被风控拦截，请稍后再试"}'
const WALLETS_OK = JSON.stringify({ code: 0, data: { total_balance: 100 } })
const chatOf = (n) => JSON.stringify({ model: "zai_glm-5.3-flash", messages: [{ role: "user", content: "x".repeat(n) }] })

// statedCap is magpie's reading of a size refusal (internal/gateway/body_cap.go
// statedCap, capSizes): the smallest size its words name of 1 KiB or more
// and under what was sent is taken as the provider's cap, kept while magpie
// runs. 0 when it names none.
function statedCap(words, sent) {
  const unit = { bytes: 1, b: 1, kb: 1 << 10, kib: 1 << 10, mb: 1 << 20, mib: 1 << 20, gb: 1 << 30, gib: 1 << 30 }
  let least = 0
  for (const m of words.matchAll(/(\d+(?:\.\d+)?)\s*(bytes|b|kb|kib|mb|mib|gb|gib)\b/gi)) {
    const n = Math.trunc(Number(m[1]) * unit[m[2].toLowerCase()])
    if (n < 1024 || n >= sent) continue
    if (!least || n < least) least = n
  }
  return least
}

for (const [name, Plugin, chatHosts] of [
  ["CN", AutoclawCnAuthPlugin, 1],
  ["overseas", AutoclawAuthPlugin, 2],
]) {
  test(`${name} chat: a 401/403 whose sign-in holds keeps it and passes AutoClaw's own status and words, at any size (plugins#891)`, async () => {
    const realFetch = globalThis.fetch
    const calls = []
    let chat = () => new Response(BIG_401, { status: 401 })
    let wallets = () => new Response(WALLETS_OK)
    globalThis.fetch = async (input) => {
      const url = String(input)
      if (url.includes("/wallets")) { calls.push("wallets"); return wallets() }
      calls.push("chat")
      return chat()
    }
    try {
      const hooks = await Plugin({ client: { auth: { set: async () => {} } } })
      const loader = await hooks.auth.loader(async () => ({ type: "oauth", access: "a1" }))

      for (const [status, body, words, code] of [
        [401, BIG_401, "AutoClaw 登录状态失效", null],
        [403, OTHER_403, "请求被风控拦截，请稍后再试", 10086],
      ]) {
        chat = () => new Response(body, { status })
        // the first request since the start, a large one and a small one:
        // none is said as too large, whatever its size
        for (const size of [274_281, 200_000, 50_000, 2_000]) {
          calls.length = 0
          const r = await loader.fetch("x", { method: "POST", body: chatOf(size) })
          expect(r.status).toBe(status)
          expect(r.headers.get("X-Magpie-Sign-In")).toBe("kept")
          const e = (await r.json()).error
          expect(e.type).not.toBe("request_too_large")
          expect(e.message).toContain(words)
          expect(e.code).toBe(code)
          expect(e.message).not.toMatch(/too large|larger than/i)
          expect(statedCap(e.message, chatOf(size).length)).toBe(0)
          // the request's shape for the next report, never its words
          expect(e.message).toMatch(/Sent: system \d+ chars, 2 messages, 0 tools, 0 images, \d+ bytes, sha256 [0-9a-f]{12}\./)
          expect(e.message).not.toContain("xxxxxxxx")
          expect(calls).toEqual([...Array(chatHosts).fill("chat"), "wallets"])
        }
      }

      // a refusal with no words says so, and claims no cause
      chat = () => new Response("", { status: 403 })
      let r = await loader.fetch("x", { method: "POST", body: chatOf(274_281) })
      expect(r.status).toBe(403)
      expect(r.headers.get("X-Magpie-Sign-In")).toBe("kept")
      expect((await r.json()).error.message).toContain("403 with no message")

      // the sign-in refused on the wallets route too: it is the sign-in
      chat = () => new Response(OTHER_403, { status: 403 })
      wallets = () => new Response('{"code":401,"message":"token invalid"}', { status: 401 })
      r = await loader.fetch("x", { method: "POST", body: chatOf(274_281) })
      expect(r.status).toBe(401)
      expect(r.headers.get("X-Magpie-Sign-In")).toBe("expired")

      // a check that can't be read is unknown, and the refusal stays the sign-in's
      wallets = () => { throw new TypeError("fetch failed") }
      r = await loader.fetch("x", { method: "POST", body: chatOf(274_281) })
      expect(r.status).toBe(401)
      expect(r.headers.get("X-Magpie-Sign-In")).toBe("expired")
      wallets = () => new Response(JSON.stringify({ code: 500, message: "busy" }))
      r = await loader.fetch("x", { method: "POST", body: chatOf(274_281) })
      expect(r.status).toBe(401)
      expect(r.headers.get("X-Magpie-Sign-In")).toBe("expired")
    } finally {
      globalThis.fetch = realFetch
    }
  })
}

test("overseas chat: a kept refusal names the home host's words, not the other host's refusal of a token it never issued", async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url.includes("/wallets")) return new Response(WALLETS_OK)
    if (url.startsWith("https://autoglm-api.autoglm.ai/")) return new Response(OTHER_403, { status: 403 })
    return new Response('{"code":401,"message":"invalid token"}', { status: 401 })
  }
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } })
    const loader = await hooks.auth.loader(async () => ({ type: "oauth", access: "a1" }))
    const r = await loader.fetch("x", { method: "POST", body: chatOf(274_281) })
    expect(r.status).toBe(403)
    expect(r.headers.get("X-Magpie-Sign-In")).toBe("kept")
    const e = (await r.json()).error
    expect(e.message).toContain("请求被风控拦截")
    expect(e.message).not.toContain("invalid token")
  } finally {
    globalThis.fetch = realFetch
  }
})

test("refusalWords: a JSON body's code and message, else its text without tags, cut short", () => {
  expect(_internal.refusalWords(OTHER_403)).toEqual({ code: 10086, message: "请求被风控拦截，请稍后再试" })
  expect(_internal.refusalWords("<html><head><title>403 Forbidden</title></head><body>nginx</body></html>").message).toBe("403 Forbidden nginx")
  expect(_internal.refusalWords("").message).toBe("")
  expect(_internal.refusalWords("y".repeat(2000)).message.length).toBe(401)
})

test("signInHolds: taken on any host is true, refused everywhere false, otherwise unknown", async () => {
  const realFetch = globalThis.fetch
  let answers = []
  globalThis.fetch = async () => answers.shift()()
  try {
    const hosts = ["https://a.example", "https://b.example"]
    answers = [() => new Response("{}", { status: 401 }), () => new Response(WALLETS_OK)]
    expect(await _internal.signInHolds("t", hosts)).toBe(true)
    answers = [() => new Response("{}", { status: 401 }), () => new Response("{}", { status: 403 })]
    expect(await _internal.signInHolds("t", hosts)).toBe(false)
    answers = [() => { throw new TypeError("fetch failed") }, () => new Response("<html>", { status: 502 })]
    expect(await _internal.signInHolds("t", hosts)).toBe(null)
  } finally {
    globalThis.fetch = realFetch
  }
})

// plugins#1157（gcq909893267）：活动积分到期作废。原样取自其账号的两条流水：
// 一个还剩 5000、今晚 23:59:59 到期的实例，一个已被清零的旧实例。
const liveCredit = (expires = 1794758399) => ({
  id: "2139248", asset_type: "point", wallet_type: "earned", wallet_id: "wlt_6872d6eff7be7a8990bd",
  wallet_scope: "campaign", mutation_type: "credit", amount: 5000, source: "campaign", description: "每周限时激励",
  metadata: {
    activity_id: "autoclaw_user_active_reward_202609", description: "每周限时激励", event_time: "1794154294",
    event_type: "autoclaw_user_active", grant_date: "2026-11-09", period_id: "514", public_wallet_type: "reward",
    reward_config_hash: "6504aa7a2d35e007", reward_points: "5000", reward_rule: "flat", reward_source: "flat",
    reward_strategy: "flat", wallet_id: "wlt_6872d6eff7be7a8990bd", wallet_instance_balance_after: "5000",
    wallet_instance_balance_before: "0", wallet_instance_balance_delta: "5000", wallet_scope: "campaign",
  },
  occurred_at: "2026-11-09T00:11:34.129+08:00", wallet_expires_at: expires,
})
const sweptExpire = {
  id: "2138987", wallet_id: "wlt_6bfa1bb0696371cc4553", wallet_scope: "campaign", mutation_type: "expire",
  amount: -5000, source: "manual", description: "活动积分到期失效",
  metadata: {
    expiration_reason: "expired_sweep", expiration_trigger: "wallet-expiry-balance-zeroing", expired_amount: "5000",
    expired_original_at: "1794153599", wallet_id: "wlt_6bfa1bb0696371cc4553", wallet_instance_balance_after: "0",
    wallet_instance_balance_before: "5000", wallet_instance_balance_delta: "-5000", wallet_scope: "campaign",
    writeoff_amount: "5000",
  },
  occurred_at: "2026-11-09T00:00:00.077+08:00", wallet_expires_at: 1794153599,
}

test("campaign: a live instance's wallet_expires_at is when its credits lapse", () => {
  const noon = Date.parse("2026-11-15T12:00:00+08:00")
  const b = _internal.campaignBreakdown([liveCredit(), sweptExpire], noon)
  expect(b.remaining).toBe(5000)
  expect(b.lapseAt).toBe(1794758399 * 1000)
  expect(b.lapsing).toBe(5000)
  // 一个更早到期但已花完的实例不算；同一秒到期的两个实例相加
  const spent = { ...liveCredit(1794700000), wallet_id: "w-spent" }
  const spentDebit = { wallet_id: "w-spent", wallet_scope: "campaign", mutation_type: "debit", amount: -5000 }
  const twin = { ...liveCredit(), wallet_id: "w-twin", amount: 300 }
  const c = _internal.campaignBreakdown([liveCredit(), spent, spentDebit, twin], Date.parse("2026-11-14T00:00:00+08:00"))
  expect(c.lapseAt).toBe(1794758399 * 1000)
  expect(c.lapsing).toBe(5300)
  // 过了到期时间（清扫还没到）就不再报
  expect(_internal.campaignBreakdown([liveCredit()], Date.parse("2026-11-16T00:00:01+08:00")).lapseAt).toBe(0)
  // 没有 wallet_expires_at 的旧流水：不知道就不报，绝不猜
  const bare = liveCredit()
  delete bare.wallet_expires_at
  expect(_internal.campaignBreakdown([bare], noon)).toMatchObject({ remaining: 5000, lapseAt: 0, lapsing: 0 })
})

test("campaign: the balance window says how much lapses and when, with no second pool", async () => {
  const realFetch = globalThis.fetch
  const dir = mkdtempSync(join(tmpdir(), "autoclaw-lapse-"))
  _internal.setUsageStatePath(join(dir, ".usage-state.json"))
  const tonight = Math.floor(Date.now() / 1000) + 3600
  globalThis.fetch = campFetch({ total: 6400, ledger: [liveCredit(tonight), sweptExpire] })
  try {
    const hooks = await campHooks()
    const u = await hooks.auth.usage(async () => campAuth("lapse"))
    const bal = u.windows.find((w) => w.name === "积分余额")
    expect(bal).toEqual({ name: "积分余额", balance: 6400, unit: "积分", runsOutAt: new Date(tonight * 1000).toISOString(), runsOut: 5000 })
    expect(u.windows.filter((w) => w.balance !== undefined)).toHaveLength(1)
    // 丢的不会多于账户总余额
    _internal.clearCampaignLedger()
    globalThis.fetch = campFetch({ total: 1200, ledger: [liveCredit(tonight)] })
    const low = await hooks.auth.usage(async () => campAuth("lapse-low"))
    expect(low.windows.find((w) => w.name === "积分余额").runsOut).toBe(1200)
  } finally {
    campCleanup(realFetch, dir)
  }
})

// 煮酒（12-05 Discord）：同一订阅三个账号，A 花掉 1,177 积分，活动流水算出的
// 「47 积分 12-08 作废」一分没动，B、C 一直没被用。服务端先扣的积分不在
// campaign 流水里，所以到期时间改读官方「积分即将过期」用的接口：
// points/expiring-instances。没有真实账号的回包，以下按官方 2.6.0 dist/main.cjs
// 的解析器（bVe.readExpiringBatchesPage、wVc、mfn）的字段构造：时间都是 epoch 秒。
const expInst = (wallet_id, balance, expires_at, effective_at = expires_at - 7 * 86400) => ({ wallet_id, balance, effective_at, expires_at })
const expPage = (instances, { next = "", nearest } = {}) => {
  const now = Math.floor(Date.now() / 1000)
  const live = instances.filter((i) => i.expires_at > now)
  return Response.json({
    code: 0, msg: "SUCCESS",
    data: {
      server_time: now,
      summary: {
        expire_to: now + 31 * 86400,
        expiring_points: live.reduce((a, i) => a + i.balance, 0),
        instance_count: live.length,
        nearest_expires_at: nearest ?? (live.length ? Math.min(...live.map((i) => i.expires_at)) : 0),
      },
      instances, next_page_token: next,
    },
  })
}

test("expiring: the server's soonest batch, whatever its scope, is what the balance window says lapses", async () => {
  const realFetch = globalThis.fetch
  const dir = mkdtempSync(join(tmpdir(), "autoclaw-expiring-"))
  _internal.setUsageStatePath(join(dir, ".usage-state.json"))
  const now = Math.floor(Date.now() / 1000)
  const tonight = now + 3600
  const dec8 = now + 3 * 86400
  const asked = []
  // 流水只看得到 campaign 的 47（12-08）；服务端说今晚还有 23 积分作废
  globalThis.fetch = campFetch({
    total: 7509,
    ledger: [liveCredit(dec8), { ...liveCredit(dec8), id: "d1", mutation_type: "debit", amount: -4953 }],
    expiring: (url, init) => {
      asked.push({ url, headers: new Headers(init?.headers) })
      return expPage([expInst("wlt_daily_a", 23, tonight), expInst("wlt_6872d6eff7be7a8990bd", 47, dec8)])
    },
  })
  try {
    const hooks = await campHooks()
    const u = await hooks.auth.usage(async () => campAuth("exp-a"))
    const bal = u.windows.find((w) => w.name === "积分余额")
    expect(bal).toEqual({ name: "积分余额", balance: 7509, unit: "积分", runsOutAt: new Date(tonight * 1000).toISOString(), runsOut: 23 })
    // 官方请求形态：identity_gateway 的海外 host、2.6.1 请求头、同一组 query
    expect(asked).toHaveLength(1)
    expect(asked[0].url.origin).toBe("https://autoglm-api.autoglm.ai")
    expect([...asked[0].url.searchParams]).toEqual([["biz_app_id", "autoclaw"], ["window_seconds", String(31 * 86400)], ["page_size", "100"]])
    expect(asked[0].headers.get("x-version")).toBe("2.6.1")
    expect(asked[0].headers.get("authorization")).toBe("Bearer at-camp-exp-a")
    // 今晚那批花完了：下一次读，作废时刻换成 12-08 的 47
    _internal.clearCampaignLedger()
    globalThis.fetch = campFetch({
      total: 7486,
      ledger: [liveCredit(dec8), { ...liveCredit(dec8), id: "d1", mutation_type: "debit", amount: -4953 }],
      expiring: () => expPage([expInst("wlt_6872d6eff7be7a8990bd", 47, dec8)]),
    })
    const after = await hooks.auth.usage(async () => campAuth("exp-a"))
    expect(after.windows.find((w) => w.name === "积分余额")).toEqual({ name: "积分余额", balance: 7486, unit: "积分", runsOutAt: new Date(dec8 * 1000).toISOString(), runsOut: 47 })
    // 服务端说窗口内没有要作废的：不报，流水说的 47 不作数
    _internal.clearCampaignLedger()
    globalThis.fetch = campFetch({ total: 7400, ledger: [liveCredit(dec8)], expiring: () => expPage([]) })
    const none = await hooks.auth.usage(async () => campAuth("exp-a"))
    expect(none.windows.find((w) => w.name === "积分余额")).toEqual({ name: "积分余额", balance: 7400, unit: "积分" })
  } finally {
    campCleanup(realFetch, dir)
  }
})

test("expiring: the CN account asks the managed host with 2.6.0's headers, and every page", async () => {
  const realFetch = globalThis.fetch
  const dir = mkdtempSync(join(tmpdir(), "autoclaw-expiring-cn-"))
  _internal.setUsageStatePath(join(dir, ".usage-state.json"))
  const now = Math.floor(Date.now() / 1000)
  const asked = []
  globalThis.fetch = campFetch({
    total: 4058,
    expiring: (url, init) => {
      asked.push({ url, headers: new Headers(init?.headers) })
      // 最早那批（明天）一半在第一页、一半在第二页，第二页又重复了第一页的
      // w3（按 wallet_id 去重，不算两次）
      if (!url.searchParams.get("page_token")) {
        return expPage([expInst("w1", 300, now + 6 * 86400), expInst("w3", 60, now + 86400)], { next: "p2" })
      }
      return expPage([expInst("w3", 60, now + 86400), expInst("w2", 100, now + 2 * 86400), expInst("w4", 40, now + 86400)])
    },
  })
  try {
    const hooks = await AutoclawCnAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    const u = await hooks.auth.usage(async () => campAuth("exp-cn"))
    expect(u.windows.find((w) => w.name === "积分余额")).toEqual({ name: "积分余额", balance: 4058, unit: "积分", runsOutAt: new Date((now + 86400) * 1000).toISOString(), runsOut: 100 })
    expect(asked.map((a) => a.url.origin)).toEqual(["https://autoglm-acceleration-api.zhipuai.cn", "https://autoglm-acceleration-api.zhipuai.cn"])
    expect(asked[1].url.searchParams.get("page_token")).toBe("p2")
    expect(asked[0].headers.get("x-version")).toBe("2.6.0")
  } finally {
    campCleanup(realFetch, dir)
  }
})

test("expiring: a read that fails or is malformed falls back to the campaign ledger, and is asked again", async () => {
  const realFetch = globalThis.fetch
  const dir = mkdtempSync(join(tmpdir(), "autoclaw-expiring-fail-"))
  _internal.setUsageStatePath(join(dir, ".usage-state.json"))
  const now = Math.floor(Date.now() / 1000)
  const dec8 = now + 3 * 86400
  const fromLedger = { name: "积分余额", balance: 8686, unit: "积分", runsOutAt: new Date(dec8 * 1000).toISOString(), runsOut: 5000 }
  const cases = [
    { failed: true, answer: () => Response.json({ code: 500100, msg: "busy" }) },
    { failed: true, answer: () => new Response("<html>bad gateway</html>", { status: 502 }) },
    { failed: true, answer: () => Response.json({ code: 0, data: { server_time: now, instances: null } }) },
    // 官方解析器：缺 effective_at 的实例让整次读作废（读到了，只是读不准）
    { failed: false, answer: () => expPage([{ wallet_id: "w1", balance: 23, expires_at: now + 3600 }]) },
  ]
  try {
    const hooks = await campHooks()
    for (const { failed, answer } of cases) {
      _internal.clearCampaignLedger()
      let asked = 0
      globalThis.fetch = campFetch({ total: 8686, ledger: [liveCredit(dec8)], expiring: () => (asked++, answer()) })
      const u = await hooks.auth.usage(async () => campAuth("exp-fail"))
      expect(u.windows.find((w) => w.name === "积分余额")).toEqual(fromLedger)
      // 读失败不缓存：下一次 usage 再问
      await hooks.auth.usage(async () => campAuth("exp-fail"))
      expect(asked).toBe(failed ? 2 : 1)
    }
    // 还有下一页没读、服务端说的最早到期又早于读到的：按读不准，退回流水
    _internal.clearCampaignLedger()
    globalThis.fetch = campFetch({
      total: 8686, ledger: [liveCredit(dec8)],
      expiring: () => expPage([expInst("w9", 500, now + 20 * 86400)], { next: "more", nearest: now + 3600 }),
    })
    const cut = await hooks.auth.usage(async () => campAuth("exp-fail"))
    expect(cut.windows.find((w) => w.name === "积分余额")).toEqual(fromLedger)
  } finally {
    campCleanup(realFetch, dir)
  }
})

test("expiring: a read is kept for a minute, then asked again", async () => {
  const realFetch = globalThis.fetch
  const dir = mkdtempSync(join(tmpdir(), "autoclaw-expiring-ttl-"))
  _internal.setUsageStatePath(join(dir, ".usage-state.json"))
  const start = Date.now()
  const now = Math.floor(start / 1000)
  let asked = 0
  globalThis.fetch = campFetch({ total: 1900, expiring: () => (asked++, expPage([expInst("w1", 110, now + 3 * 86400)])) })
  try {
    const hooks = await campHooks()
    await hooks.auth.usage(async () => campAuth("exp-ttl"))
    await hooks.auth.usage(async () => campAuth("exp-ttl"))
    expect(asked).toBe(1)
    setSystemTime(new Date(start + 61_000))
    await hooks.auth.usage(async () => campAuth("exp-ttl"))
    expect(asked).toBe(2)
  } finally {
    setSystemTime()
    campCleanup(realFetch, dir)
  }
})

test("expiringSoonest: sums what lapses at the soonest moment, skips spent and past batches", () => {
  const now = 1_800_000_000
  const soon = expiringSoonestOf([expInst("a", 0, now + 10), expInst("b", 5, now - 1), expInst("c", 7, now + 20), expInst("d", 3, now + 20), expInst("e", 9, now + 30)], now)
  expect(soon).toEqual({ lapseAt: (now + 20) * 1000, lapsing: 10 })
  expect(expiringSoonestOf([], now)).toEqual({ lapseAt: 0, lapsing: 0 })
  expect(_internal.expiringSoonest(null)).toBe(null)
  expect(expiringSoonestOf([{ ...expInst("a", 1, now + 9), wallet_id: "" }], now)).toBe(null)
})
const expiringSoonestOf = (instances, now) =>
  _internal.expiringSoonest([{ server_time: now, summary: {}, instances, next_page_token: "" }], now * 1000)

// The model list comes from the managed gateway, as the official client
// (AutoClaw 2.5.3, XAn.load/TLu) reads it. The fixture's shape is the one that
// client's parser accepts; no live catalog body was captured (no account).
const givenRows = (providerId) => Object.fromEntries(Object.entries(_internal.autoclawModels(providerId)).map(([id, m]) => [id, {
  ...m, id, providerID: providerId, api: { id: m.id, url: "https://example.invalid", npm: "@ai-sdk/openai-compatible" },
  status: "active", headers: {}, options: {},
  capabilities: { temperature: true, reasoning: true, attachment: !!m.attachment, toolcall: true, input: { text: true, image: !!m.attachment }, output: { text: true } },
}]))

test("models() reads the gateway's catalog and keeps what the official client would show", async () => {
  const realFetch = globalThis.fetch
  const seen = []
  globalThis.fetch = async (input, init) => {
    seen.push({ url: String(input), headers: new Headers(init?.headers), method: init?.method })
    return new Response(JSON.stringify({
      models: [
        "zai_auto",
        { id: "zaicoding_glm-5.3", name: "GLM-5.3", reasoning: true, input: ["text"], contextWindow: 1048576, maxTokens: 307200 },
        { id: "zai_glm-next", name: "GLM Next", api: "openai-completions", reasoning: true, input: ["text", "image"], contextWindow: 1048576, maxTokens: 131072, reasoningLevels: ["off", "low", "high"] },
        { id: "zai_old-only", name: "Old", metadata: { gates: [{ effect: "hidden", when: { all: [{ dimension: "clientVersion", lt: "9.0.0" }] } }] } },
        { id: "zai_members", name: "Members", metadata: { gates: [{ effect: "disabled", dimension: "entitlement", requires: "member" }] } },
        { id: "zai_claude-wire", name: "Anthropic wire", api: "anthropic-messages" },
        "zai_auto",
      ],
    }), { status: 200, headers: { "content-type": "application/json" } })
  }
  try {
    const hooks = await AutoclawCnAuthPlugin({ client: { auth: { set: async () => {} } } })
    const given = givenRows("autoclaw-cn")
    const rows = await hooks.provider.models({ models: given }, { auth: { type: "oauth", access: "Bearer tok-cn", refresh: "r" } })
    expect(seen.length).toBe(1)
    expect(seen[0].url).toBe("https://autoglm-acceleration-api.zhipuai.cn/autoclaw-proxy/proxy/autoclaw-model-config")
    expect(seen[0].method).toBe("GET")
    expect(seen[0].headers.get("authorization")).toBe("Bearer tok-cn")
    expect(seen[0].headers.get("x-channel")).toBe("AutoClaw26")
    expect(seen[0].headers.get("x-version")).toBe("2.1.0")
    expect(seen[0].headers.get("x-auth-sign")).toMatch(/^[0-9a-f]{32}$/)
    expect(Object.keys(rows)).toEqual(["zai_auto", "zaicoding_glm-5.3", "zai_glm-next", "zai_members"])
    // a bare id keeps the static row's facts
    expect(rows.zai_auto.limit).toEqual(given.zai_auto.limit)
    expect(rows.zai_auto.attachment).toBe(true)
    // a new model is built on a given row: same api url and npm, its own id
    expect(rows["zai_glm-next"].api).toEqual({ id: "zai_glm-next", url: "https://example.invalid", npm: "@ai-sdk/openai-compatible" })
    expect(rows["zai_glm-next"].name).toBe("GLM Next")
    expect(rows["zai_glm-next"].limit).toEqual({ context: 1048576, output: 131072 })
    expect(rows["zai_glm-next"].capabilities.input.image).toBe(true)
    expect(Object.keys(rows["zai_glm-next"].variants)).toEqual(["low", "high"])
    expect(rows["zaicoding_glm-5.3"].capabilities.attachment).toBe(false)
  } finally { globalThis.fetch = realFetch }
})

test("models() asks the overseas gateway for the overseas provider", async () => {
  const realFetch = globalThis.fetch
  let url, headers
  globalThis.fetch = async (input, init) => {
    url = String(input); headers = new Headers(init?.headers)
    return new Response(JSON.stringify({ models: ["zai_auto", "zai_glm-5.3-flash"] }), { status: 200 })
  }
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } })
    const rows = await hooks.provider.models({ models: givenRows("autoclaw") }, { auth: { type: "oauth", access: "tok-os" } })
    expect(url).toBe("https://autoglm-api.autoglm.ai/autoclaw-proxy/proxy/autoclaw-model-config")
    expect(headers.get("x-channel")).toBe("official")
    expect(headers.get("x-lang")).toBe("en")
    expect(headers.get("authorization")).toBe("Bearer tok-os")
    expect(Object.keys(rows)).toEqual(["zai_auto", "zai_glm-5.3-flash"])
  } finally { globalThis.fetch = realFetch }
})

test("models() keeps the static table when the catalog can't be read", async () => {
  const realFetch = globalThis.fetch
  const answers = [
    () => new Response(JSON.stringify({ code: 401001, message: "Invalid token" }), { status: 401 }),
    () => new Response("<html>", { status: 200 }),
    () => new Response(JSON.stringify({ code: 0, data: { models: ["zai_auto"] } }), { status: 200 }),
    () => new Response(JSON.stringify({ models: [] }), { status: 200 }),
    () => new Response(JSON.stringify({ models: ["zai_auto", { id: "x", api: "gemini" }] }), { status: 200 }),
    () => new Response(JSON.stringify({ models: Array.from({ length: 129 }, (_, i) => `m${i}`) }), { status: 200 }),
    () => { throw new TypeError("fetch failed") },
  ]
  let calls = 0
  try {
    for (const answer of answers) {
      globalThis.fetch = async () => { calls++; return answer() }
      const hooks = await AutoclawCnAuthPlugin({ client: { auth: { set: async () => {} } } })
      const given = givenRows("autoclaw-cn")
      expect(await hooks.provider.models({ models: given }, { auth: { type: "oauth", access: "t" } })).toBe(given)
    }
    expect(calls).toBe(answers.length)
    // no sign-in: no request at all
    globalThis.fetch = async () => { calls++; return new Response("{}") }
    const hooks = await AutoclawCnAuthPlugin({ client: { auth: { set: async () => {} } } })
    const given = givenRows("autoclaw-cn")
    expect(await hooks.provider.models({ models: given }, {})).toBe(given)
    expect(await hooks.provider.models({ models: given })).toBe(given)
    expect(calls).toBe(answers.length)
  } finally { globalThis.fetch = realFetch }
})

test("catalog gates are judged like the official client's", () => {
  const ctx = { version: "2.1.0", channel: "domestic" }
  const { gatedOut } = _internal
  expect(gatedOut(undefined, ctx)).toBe(false)
  expect(gatedOut([{ effect: "hidden", when: { all: [{ dimension: "clientVersion", lt: "2.2.0" }] } }], ctx)).toBe(true)
  expect(gatedOut([{ effect: "hidden", when: { all: [{ dimension: "clientVersion", lt: "2.1.0" }] } }], ctx)).toBe(false)
  expect(gatedOut([{ effect: "hidden", dimension: "clientVersion", gte: "2.0.0" }], ctx)).toBe(true)
  expect(gatedOut([{ effect: "hidden", dimension: "channel", in: ["overseas"] }], ctx)).toBe(false)
  expect(gatedOut([{ effect: "disabled", dimension: "channel", notIn: ["overseas"] }], ctx)).toBe(true)
  expect(gatedOut([{ effect: "hidden", dimension: "entitlement", missing: "codingPlan" }], ctx)).toBe(false)
  expect(gatedOut([{ effect: "hidden", dimension: "somethingNew" }], ctx)).toBe(true)
  expect(gatedOut([{ effect: "other", dimension: "somethingNew" }], ctx)).toBe(false)
})

// ---------------------------------------------------------------------------
// 按模型的免费额度（plugins#817 的同款问题：一个模型用尽不该连坐整个账号）
// ---------------------------------------------------------------------------

const quotaState = () => {
  const dir = mkdtempSync(join(tmpdir(), "autoclaw-quota-"))
  _internal.setUsageStatePath(join(dir, ".usage-state.json"))
  _internal.clearModelQuota()
  return dir
}

const catalogModel = (id, name, extra = {}) => ({ id, name, ...extra })

// 真正走接线：loader.fetch 收到 403 → 记账 → usage() 出这一行；
// 同一模型 200 → 行消失；另一个账号不受影响。
// 把 index.mjs 里 quotaRefusal 的记账或三处 modelQuotaNote(..., "ok") 去掉，这条会红。
test("quota: a real 403 is booked to the model that was asked, shows on the card, and its 200 clears it", async () => {
  const realFetch = globalThis.fetch
  const dir = quotaState()
  // 上游拒绝文案点的是 GLM-5.3，但被请求、被拒的是 Flash：Flash 的官方模板
  // 写的就是这句。照文案记账会把从没被问过的 GLM-5.3 一起挡掉（复查第 1 点）。
  const SPENT_FLASH = { code: 810000, message: "GLM5.3 免费额度已用完，推荐切换至 Auto 模型" }
  let answer = () => Response.json(SPENT_FLASH, { status: 403 })
  globalThis.fetch = async (input, init) => {
    const u = String(input)
    if (u.includes("autoclaw-model-config")) return Response.json({ models: [
      catalogModel("zai_glm-5.3-flash", "GLM-5.3-Flash", { input: ["text"], reasoning: true }),
      catalogModel("zaicoding_glm-5.3", "GLM-5.3", { input: ["text"], reasoning: true }),
    ] })
    if (u.includes("wallets")) return Response.json({ code: 0, data: { total_balance: 1000, wallets: [] } })
    if (init?.body) {
      expect(JSON.parse(String(init.body)).model).toBeTruthy()
      return answer()
    }
    return Response.json({ code: 0, data: null })
  }
  try {
    const hooks = await AutoclawCnAuthPlugin({ client: { auth: { set: async () => {} } } })
    const a = { type: "oauth", access: "a1", uid: "u-a" }
    const loader = await hooks.auth.loader(async () => a)
    // 宿主会先读官方目录；usage() 从落盘的目录事实里取显示名
    await _internal.catalogModels("autoclaw-cn", "a1", {}, undefined)
    const chat = (model) => loader.fetch("x", {
      method: "POST",
      body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }] }),
    })

    const spent = await chat("zai_glm-5.3-flash")
    expect(spent.status).toBe(429)

    const rows = async (auth) => (await hooks.auth.usage(async () => auth)).windows.filter((w) => Array.isArray(w.models))
    const marked = await rows(a)
    expect(marked.map((w) => w.models[0])).toEqual(["zai_glm-5.3-flash"])
    expect(marked[0].used).toBe(100)
    expect(marked[0].name).toBe("GLM-5.3-Flash")
    // 文案里点到的 GLM-5.3 没有被问过，不能跟着被挡
    expect(marked.find((w) => w.models[0] === "zaicoding_glm-5.3")).toBeUndefined()

    // 同一模型成功一次 → 行立刻消失
    answer = () => Response.json({ ok: true })
    expect((await chat("zai_glm-5.3-flash")).status).toBe(200)
    expect(await rows(a)).toEqual([])

    // 另一个账号（同 provider，不同 uid）共用一本账才是 bug
    expect(await rows({ type: "oauth", access: "b1", uid: "u-b" })).toEqual([])
  } finally {
    globalThis.fetch = realFetch
    rmSync(dir, { recursive: true, force: true })
  }
})

test("quota: only a stated reset period is read from the catalog, never the notice itself", () => {
  const { catalogQuotaFacts } = _internal
  // forbiddenNotice 是静态模板（Flash 没有它照样能用），不能当成「已用尽」
  const autoFast = catalogModel("zai_auto-fast", "Auto-Fast", {
    metadata: { forbiddenNotice: { desc: "Auto-Fast 模型免费额度已用完，24 小时后会进行重置" } },
  })
  expect(catalogQuotaFacts(autoFast).resetHours).toBe(24)
  expect(catalogQuotaFacts(catalogModel("zai_glm-5.3-flash", "GLM-5.3-Flash", {
    metadata: { forbiddenNotice: { desc: "GLM5.3 免费额度已用完，推荐切换至 Auto 模型" } },
  })).resetHours).toBeUndefined()
  expect(catalogQuotaFacts(undefined)).toEqual({})
})

test("quota: a spent model blocks itself only, and its row is the only one on the card", () => {
  quotaState()
  const { modelQuotaNote, modelQuotaWindows, signinAccountKey } = _internal
  const auth = { type: "oauth", access: "a", refresh: "r", uid: "u1" }
  const key = signinAccountKey("autoclaw-cn", auth)
  modelQuotaNote(key, "zai_glm-x-preview", "exhausted", "GLM-5.4 免费额度已用完,开通连续包月会员继续使用", "upstream", undefined, "autoclaw-cn")

  const windows = modelQuotaWindows("autoclaw-cn", auth, Date.now(), ["zai_glm-x-preview", "zaicoding_glm-5.3", "zai_glm-5.3-flash"])
  expect(windows.length).toBe(1)
  expect(windows[0].models).toEqual(["zai_glm-x-preview"])
  expect(windows[0].used).toBe(100)
  expect(windows[0].aside).toBeFalsy()
  expect(Date.parse(windows[0].resetsAt)).toBeGreaterThan(Date.now())
  expect(windows[0].display).toContain("上游未给重置时刻")
  // 正常模型不加行（没有分母就不画进度条）
  expect(windows.find((w) => w.models[0] === "zai_glm-5.3-flash")).toBeUndefined()
})

test("quota: a success clears the mark, and two accounts keep separate ledgers", () => {
  quotaState()
  const { modelQuotaNote, modelQuotaWindows, signinAccountKey } = _internal
  const a = { type: "oauth", access: "a", refresh: "r-a", uid: "u-a" }
  const b = { type: "oauth", access: "b", refresh: "r-b", uid: "u-b" }
  const ka = signinAccountKey("autoclaw-cn", a)
  modelQuotaNote(ka, "zaicoding_glm-5.3", "exhausted", "GLM-5.3 免费额度已用完", "upstream", undefined, "autoclaw-cn")
  expect(modelQuotaWindows("autoclaw-cn", a, Date.now(), ["zaicoding_glm-5.3"]).length).toBe(1)
  expect(modelQuotaWindows("autoclaw-cn", b, Date.now(), ["zaicoding_glm-5.3"]).length).toBe(0)

  // 同一模型后来成功 → 立刻放行
  modelQuotaNote(ka, "zaicoding_glm-5.3", "ok")
  expect(modelQuotaWindows("autoclaw-cn", a, Date.now(), ["zaicoding_glm-5.3"]).length).toBe(0)
})

test("quota: the re-check starts at 15 minutes, backs off to 6 hours, and never holds forever", () => {
  quotaState()
  const { modelQuotaNote, modelQuotaWindows, modelQuotaHoldMs, modelQuotaHoldUntil, modelQuotaRead, signinAccountKey } = _internal
  const auth = { type: "oauth", access: "a", refresh: "r", uid: "u2" }
  const key = signinAccountKey("autoclaw-cn", auth)
  const said = "GLM-5.4 free quota used up."
  // 连续被拒：15m, 30m, 1h, 2h, 4h, 6h, 6h（封顶）。先短后长：刚开会员最多等 15 分钟，
  // 反复撞同一句时也不会变成每分钟一问。
  const spans = []
  for (let i = 0; i < 7; i++) {
    modelQuotaNote(key, "zai_glm-x-preview", "exhausted", said, "upstream", undefined, "autoclaw-cn")
    spans.push(modelQuotaHoldMs(modelQuotaRead(key, "zai_glm-x-preview")))
  }
  expect(spans).toEqual([15, 30, 60, 120, 240, 360, 360].map((m) => m * 60 * 1000))

  // 一次成功即清零，下一轮又从 15 分钟起
  modelQuotaNote(key, "zai_glm-x-preview", "ok")
  modelQuotaNote(key, "zai_glm-x-preview", "exhausted", said, "upstream", undefined, "autoclaw-cn")
  const row = modelQuotaRead(key, "zai_glm-x-preview")
  const until = Date.parse(row.exhaustedAt) + 15 * 60 * 1000
  expect(modelQuotaWindows("autoclaw-cn", auth, until - 1, ["zai_glm-x-preview"]).length).toBe(1)
  expect(modelQuotaWindows("autoclaw-cn", auth, until + 1, ["zai_glm-x-preview"]).length).toBe(0)

  // 官方明说 24h 的按官方时刻，不参与退避
  modelQuotaNote(key, "zai_auto-fast", "exhausted", "Auto-Fast 免费额度已用完，24 小时后会进行重置", "upstream", undefined, "autoclaw-cn")
  const fast = modelQuotaRead(key, "zai_auto-fast")
  expect(modelQuotaHoldUntil(fast)).toBe(Date.parse(fast.resetAt))
})

// The gateway's catalog carries one number per model: creditCostFactor, what a
// request costs in points. magpie's `rate` is that multiplier; without it the
// card and `routing=cheap` saw every AutoClaw model as equally priced.
test("catalog: the official per-model credit factor becomes the row's rate", async () => {
  const realFetch = globalThis.fetch
  let body = {
    models: [
      { id: "zai_glm-x-preview", name: "GLM-5.4", creditCostFactor: 2.25, input: ["text"], reasoning: true },
      { id: "zai_glm-5.3-flash", name: "GLM-5.3-Flash", creditCostFactor: 0.5, input: ["text"] },
      { id: "zai_auto", name: "Auto", creditCostFactor: 0.4, input: ["text"] },
    ],
  }
  globalThis.fetch = async () => Response.json(body)
  try {
    const rows = await _internal.catalogModels("autoclaw-cn", "t0ken", {}, undefined)
    expect(rows["zai_glm-x-preview"].rate).toBe(2.25)
    expect(rows["zai_glm-5.3-flash"].rate).toBe(0.5)
    expect(rows["zai_auto"].rate).toBe(0.4)

    // A missing, zero or non-numeric factor adds no rate at all: filling in 0
    // would claim the model is free.
    body = {
      models: [
        { id: "zai_glm-x-preview", name: "GLM-5.4", input: ["text"] },
        { id: "zai_glm-5.3-flash", name: "GLM-5.3-Flash", creditCostFactor: 0, input: ["text"] },
        { id: "zai_auto", name: "Auto", creditCostFactor: "n/a", input: ["text"] },
      ],
    }
    const bare = await _internal.catalogModels("autoclaw-cn", "t0ken", {}, undefined)
    expect("rate" in bare["zai_glm-x-preview"]).toBe(false)
    expect("rate" in bare["zai_glm-5.3-flash"]).toBe(false)
    expect("rate" in bare["zai_auto"]).toBe(false)
  } finally {
    globalThis.fetch = realFetch
  }
})

// The overseas path asks two hosts, and each of them has its own "a success
// clears the mark" call. A test that only covers the first host would miss the
// second, so this walks both: 403 on the first host (the second is not asked),
// a 200 from the first host, then 403 again with the first host refusing the
// token and the second host answering 200.
test("quota: a success on either overseas host clears the mark", async () => {
  const realFetch = globalThis.fetch
  const dir = quotaState()
  const SPENT = { code: 810000, message: "GLM-5.4 free quota used up." }
  const GLOBAL = "https://autoglm-api.autoglm.ai"
  let host1 = () => Response.json(SPENT, { status: 403 })
  const host2 = () => Response.json({ ok: true })
  const asked = []
  globalThis.fetch = async (input) => {
    const u = String(input)
    if (u.includes("wallets")) return Response.json({ code: 0, data: { total_balance: 1000, wallets: [] } })
    if (u.includes("autoclaw-model-config")) return Response.json({ models: [
      catalogModel("zai_glm-x-preview", "GLM-5.4", { input: ["text"], reasoning: true }),
    ] })
    if (u.startsWith(GLOBAL)) {
      asked.push("global")
      return host1()
    }
    asked.push("cn")
    return host2()
  }
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } })
    const a = { type: "oauth", access: "a1", uid: "u-overseas" }
    const loader = await hooks.auth.loader(async () => a)
    const key = _internal.signinAccountKey("autoclaw", a)
    const marked = () => Boolean(_internal.modelQuotaRead(key, "zai_glm-x-preview")?.exhaustedAt)
    const chat = () => loader.fetch("x", {
      method: "POST",
      body: JSON.stringify({ model: "zai_glm-x-preview", messages: [{ role: "user", content: "hi" }] }),
    })

    // 403 on the first host: booked, and the second host is not asked
    expect((await chat()).status).toBe(429)
    expect(marked()).toBe(true)
    expect(asked).toEqual(["global"])

    // a 200 from the first host clears it
    host1 = () => Response.json({ ok: true })
    expect((await chat()).status).toBe(200)
    expect(marked()).toBe(false)

    // 403 again, then the first host refuses the token and the second answers
    host1 = () => Response.json(SPENT, { status: 403 })
    expect((await chat()).status).toBe(429)
    expect(marked()).toBe(true)
    asked.length = 0
    host1 = () => Response.json({ code: 401, message: "token invalid" }, { status: 401 })
    expect((await chat()).status).toBe(200)
    expect(asked).toEqual(["global", "cn"])
    expect(marked()).toBe(false)
  } finally {
    globalThis.fetch = realFetch
    rmSync(dir, { recursive: true, force: true })
  }
})

// ── 0.2.30: 连续签到卡片（AutoClaw 2.6 的第二套签到，泠夜Soul 11-28 #feedback）──
// 账上两条流水：「每日签到 +400」（task-complete 的 daily_signin）和「每日签到奖励
// +300」（2.6 客户端签到卡片：连签 1/7、7×300、有效期 7 天）。卡片的请求与回包
// 形态读自官方 2.6.0/2.6.1 的 dist/main.cjs（TIt.readToday/claim、CIt、_fn 与其内置
// 开发 mock S6r）；410000 是两个 host 匿名访问卡片/领取的原样回包（2026-11-28）。
// 没有真实账号的卡片/领取回包，所以除 410000 外都按官方解析器与 mock 的字段构造。
const CARD_UNAUTH = '{"code":410000,"msg":"用户未登录，请重新登录","time":1795882115211,"trace":"33aa78b0-c729-454f-96b5-e64392aee5a6"}'
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const cardStreakOf = (checkedToday, days = 0) => ({
  week_key: "", week_start_at: 1795449600, week_end_at: 1796054399,
  today_checked_in: checkedToday, current_streak_days: days, max_streak_days: days,
  projected_current_streak_days: checkedToday ? days : days + 1, projected_max_streak_days: checkedToday ? days : days + 1,
  tiers: [],
  days: Array.from({ length: 7 }, (_, i) => ({ biz_date: `2026-11-${String(23 + i).padStart(2, "0")}`, amount: 300, bonus_amount: 0, status: i < 5 ? "missed" : i === 5 ? (checkedToday ? "checked" : "today") : "upcoming" })),
})
const dailyItem = (replayed = false) => ({ reward_source: "daily", reward_ref: "2026-11-28", title: "每日签到", status: "granted", amount: 300, expires_at: 1796486400, replayed })
const visibleCard = ({ claimed = false } = {}) => ({
  code: 0, msg: "SUCCESS",
  data: {
    card_visible: true, biz_date: "2026-11-28", server_time_at: 1795881600, day_end_at: 1795967999,
    claim_status: claimed ? "claimed" : "unclaimed",
    total_claimable_amount: claimed ? 0 : 300, claimed_amount: claimed ? 300 : 0,
    identity: { stage: "new", payment: "free" },
    vip_benefit: { text_type: "upgrade", text: "升级后每日签到可领 600 积分", jump_url: "" },
    daily: { title: "每日签到", amount: 300, validity_seconds: 604800, expires_at: 0, streak: cardStreakOf(claimed, claimed ? 1 : 0) },
    events: [], claimed_items: claimed ? [dailyItem(false)] : [],
    cta: { claim_text: "立即领取", claimed_text: "已领取", popup_confirm_text: "确 定" },
  },
})
const claimReply = ({ result = "success", replayed = false, items = [dailyItem(replayed)] } = {}) => {
  const granted = items.filter((x) => x.status === "granted")
  return {
    code: 0, msg: "SUCCESS",
    data: {
      result, claim_status: granted.length ? "claimed" : "unclaimed", biz_date: "2026-11-28",
      claimed_amount: granted.reduce((a, x) => a + x.amount, 0), retryable: granted.length !== items.length,
      items,
      popup_reward_groups: granted.length ? [{ group: "daily", title: "每日签到", amount: granted.reduce((a, x) => a + x.amount, 0) }] : [],
      streak: cardStreakOf(true, 1),
    },
  }
}

/** 一个按路径回答的上游：task 那一套由 task/complete 决定，卡片那一套由 card/claim 决定。 */
function cardUpstream({ task = () => pendingTask(), complete = () => signedTask(400, 1), card = () => Response.json(visibleCard()), claim = () => Response.json(claimReply()) } = {}) {
  const seen = []
  const fetch = async (input, init) => {
    const url = new URL(String(input))
    const headers = new Headers(init?.headers)
    seen.push({ host: url.host, path: url.pathname, method: init?.method ?? "GET", headers, body: init?.body ? JSON.parse(String(init.body)) : null })
    if (url.pathname === "/userapi/v1/user-info") return okUserInfo()
    if (url.pathname.endsWith("/autoclaw-task-list")) return task(url)
    if (url.pathname.endsWith("/autoclaw-task-complete")) return complete(url)
    if (url.pathname === "/asset-operation/api/v1/checkin/card") return card(url)
    if (url.pathname === "/asset-operation/api/v1/checkin/claim") return claim(url)
    if (url.pathname.includes("refresh")) throw new Error("不该刷新")
    return Response.json({ code: 0, data: {} })
  }
  return { fetch, seen, claims: () => seen.filter((s) => s.path.endsWith("/checkin/claim")), cards: () => seen.filter((s) => s.path.endsWith("/checkin/card")) }
}

async function withUpstream(up, fn) {
  const realFetch = globalThis.fetch
  globalThis.fetch = up.fetch
  try { return await fn() } finally { globalThis.fetch = realFetch }
}

test("0.2.30: checkin claims both the daily task (+400) and the streak card (+300), credit is the day's total", async () => {
  const up = cardUpstream()
  const r = await withUpstream(up, async () => {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    return hooks.auth.checkin(async () => claimAuth("card-both"))
  })
  expect(r.outcome).toBe("claimed")
  expect(r.credit).toBe(700)
  expect(r.streak).toBe(1)
  expect(r.message).toContain("已签到 +400")
  expect(r.message).toContain("连续签到 +300")
  expect(up.claims().length).toBe(1)
  expect(up.seen.some((s) => s.path.endsWith("/autoclaw-task-complete"))).toBe(true)
})

test("0.2.30: the card and claim go to identity_gateway with the 2.6 client's headers and a uuid client_request_id", async () => {
  for (const [Plugin, host, version] of [
    [AutoclawAuthPlugin, "autoglm-api.autoglm.ai", "2.6.1"],
    [AutoclawCnAuthPlugin, "autoglm-acceleration-api.zhipuai.cn", "2.6.0"],
  ]) {
    const up = cardUpstream()
    const auth = claimAuth(`card-headers-${version}`)
    await withUpstream(up, async () => {
      const hooks = await Plugin({ client: { auth: { set: async () => {} } } }, {})
      return hooks.auth.checkin(async () => auth)
    })
    const [card] = up.cards()
    const [claim] = up.claims()
    expect(card.host).toBe(host)
    expect(card.method).toBe("GET")
    expect(claim.host).toBe(host)
    expect(claim.method).toBe("POST")
    expect(Object.keys(claim.body)).toEqual(["client_request_id"])
    expect(claim.body.client_request_id).toMatch(UUID_RE)
    for (const s of [card, claim]) {
      expect(s.headers.get("Authorization")).toBe(`Bearer ${auth.access}`)
      expect(s.headers.get("X-Request-ID")).toMatch(UUID_RE)
      expect(s.headers.get("X-Version")).toBe(version)
      expect(s.headers.get("X-Channel")).toBe("official")
      expect(s.headers.get("X-Product")).toBe("autoclaw")
      expect(s.headers.get("X-Auth-Appid")).toBe("100003")
      expect(s.headers.get("User-Agent")).toContain(`zwork/${version} Chrome/152.0.7977.130 Electron/44.7.0`)
    }
    expect(card.headers.get("X-Request-ID")).not.toBe(claim.headers.get("X-Request-ID"))
  }
})

test("0.2.30: a card already claimed today is done without a second claim, and its credit still counts", async () => {
  const up = cardUpstream({ task: () => completedTask(400), card: () => Response.json(visibleCard({ claimed: true })) })
  const r = await withUpstream(up, async () => {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    return hooks.auth.checkin(async () => claimAuth("card-done"))
  })
  expect(r.outcome).toBe("done")
  expect(r.credit).toBe(700)
  expect(up.claims().length).toBe(0)
})

test("0.2.30: the daily task done earlier still lets the card claim today's +300", async () => {
  const up = cardUpstream({ task: () => completedTask(400) })
  const r = await withUpstream(up, async () => {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    return hooks.auth.checkin(async () => claimAuth("card-task-done"))
  })
  expect(r.outcome).toBe("claimed")
  expect(r.credit).toBe(700)
  expect(r.message).toContain("连续签到 +300")
  expect(up.claims().length).toBe(1)
})

test("0.2.30: a claim the server already granted (650304, or every item replayed) is done", async () => {
  for (const [tag, claim] of [
    ["code", () => Response.json({ code: 650304, msg: "今日已领取" })],
    ["replayed", () => Response.json(claimReply({ replayed: true }))],
  ]) {
    // 卡片读的时候还没领，领取时别处已经领了：之后再读卡片就是已领。
    let claimedElsewhere = false
    const up = cardUpstream({
      task: () => completedTask(400),
      card: () => Response.json(visibleCard({ claimed: claimedElsewhere })),
      claim: () => { claimedElsewhere = true; return claim() },
    })
    const r = await withUpstream(up, async () => {
      const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
      return hooks.auth.checkin(async () => claimAuth(`card-replay-${tag}`))
    })
    expect(r.outcome).toBe("done")
    expect(r.credit).toBe(700)
    expect(r.streak).toBe(1)
    expect(r.message).toBeUndefined()
    expect(up.claims().length).toBe(1)
  }
})

test("0.2.30: the task side failing never hides the card's claim, and the day is retried", async () => {
  const up = cardUpstream({ task: () => new Response('{"message":"oops"}', { status: 500 }) })
  const r = await withUpstream(up, async () => {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    return hooks.auth.checkin(async () => claimAuth("card-task-down"))
  })
  expect(r.outcome).toBe("failed")
  expect(r.credit).toBe(300)
  expect(r.message).toContain("无响应")
  expect(r.message).toContain("连续签到 +300")
  expect(up.claims().length).toBe(1)
})

test("0.2.48: the card refusing the token (the real 410000 bytes) renews once, then the claim stands", async () => {
  // HTTP 200 + 410000 是当前 AT 被拒：以前只记 failed，refresh 永不触发，账号整轮
  // 只报失败；现在抛 expired → 续期 → 整轮重试，用新 token 领到卡片。
  let renewed = 0
  const up = cardUpstream({ card: (url) => renewed === 0 ? new Response(CARD_UNAUTH, { headers: { "content-type": "application/json" } }) : Response.json(visibleCard()) })
  const inner = up.fetch
  up.fetch = async (input, init) => {
    if (String(input).includes("refresh")) {
      renewed++
      return Response.json({ code: 0, data: { access_token: "at-new", refresh_token: claimJwt("rt-new"), expires_in: 3600 } })
    }
    return inner(input, init)
  }
  const r = await withUpstream(up, async () => {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    return hooks.auth.checkin(async () => claimAuth("card-410000"))
  })
  expect(renewed).toBe(1)
  expect(r.outcome).toBe("claimed")
  expect(r.message).toContain("已签到 +400")
  expect(r.message).toContain("连续签到 +300")
  expect(up.claims().length).toBe(1)
})

test("0.2.48: a card still saying 410000 after a renewal is a plain failed day, never a sign-out", async () => {
  let renewed = 0
  const up = cardUpstream({ card: () => new Response(CARD_UNAUTH, { headers: { "content-type": "application/json" } }) })
  const inner = up.fetch
  up.fetch = async (input, init) => {
    if (String(input).includes("refresh")) {
      renewed++
      return Response.json({ code: 0, data: { access_token: "at-new", refresh_token: claimJwt("rt-new"), expires_in: 3600 } })
    }
    return inner(input, init)
  }
  const r = await withUpstream(up, async () => {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    return hooks.auth.checkin(async () => claimAuth("card-410000-twice"))
  }).catch((e) => ({ threw: e }))
  expect(renewed).toBe(1)
  // 续期后仍被拒：降级成普通失败（30 分钟后重试），不带 signIn 标记 → magpie 不登出
  expect(r.threw?.signIn).toBeUndefined()
  expect(String(r.threw?.message ?? "")).toContain("续期后仍被拒")
  expect(String(r.threw?.message ?? "")).toContain("410000")
})

test("0.2.48 (CN, #2706): with the task routes gone, a card 410000 renews once instead of failing the day on the same token", async () => {
  let renewed = 0
  const up = cardUpstream({
    task: () => new Response("404 page not found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } }),
    complete: () => new Response("404 page not found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } }),
    card: () => renewed === 0 ? new Response(CARD_UNAUTH, { headers: { "content-type": "application/json" } }) : Response.json(visibleCard()),
  })
  const inner = up.fetch
  up.fetch = async (input, init) => {
    if (String(input).includes("refresh")) {
      renewed++
      return Response.json({ code: 0, data: { access_token: "at-new", refresh_token: claimJwt("rt-new"), expires_in: 3600 } })
    }
    return inner(input, init)
  }
  const r = await withUpstream(up, async () => {
    const hooks = await AutoclawCnAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    return hooks.auth.checkin(async () => claimAuth("cn-card-410000"))
  })
  expect(renewed).toBe(1)
  expect(r.outcome).toBe("claimed")
  expect(r.message).toContain("连续签到 +300")
})

test("0.2.30: a claim that grants only part of the day is failed, so magpie comes back for the rest", async () => {
  const items = [dailyItem(false), { reward_source: "event", reward_ref: "newbie_7d", title: "新人7天奖励", status: "failed", amount: 0, expires_at: 0, replayed: false }]
  const up = cardUpstream({ task: () => completedTask(400), claim: () => Response.json(claimReply({ result: "partial_success", items })) })
  const r = await withUpstream(up, async () => {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    return hooks.auth.checkin(async () => claimAuth("card-partial"))
  })
  expect(r.outcome).toBe("failed")
  expect(r.message).toContain("部分到账 +300")
})

test("0.2.30: a card hidden from the account (experiment group A) is read and never claimed", async () => {
  const up = cardUpstream({ card: () => hiddenCard() })
  const r = await withUpstream(up, async () => {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    return hooks.auth.checkin(async () => claimAuth("card-hidden"))
  })
  expect(r.outcome).toBe("claimed")
  expect(r.credit).toBe(400)
  expect(up.cards().length).toBe(1)
  expect(up.claims().length).toBe(0)
})

test("0.2.30: a claim refused as not eligible (650301) leaves the task's result standing", async () => {
  const up = cardUpstream({ task: () => completedTask(400), claim: () => Response.json({ code: 650301, msg: "不满足领取条件" }) })
  const r = await withUpstream(up, async () => {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    return hooks.auth.checkin(async () => claimAuth("card-ineligible"))
  })
  expect(r.outcome).toBe("done")
  expect(r.credit).toBe(400)
  expect(up.claims().length).toBe(1)
})

test("0.2.30: a CN card whose acceleration host is down is read and claimed on autoglm-api.zhipuai.cn", async () => {
  const up = cardUpstream({
    card: (url) => url.host === "autoglm-acceleration-api.zhipuai.cn" ? new Response("bad gateway", { status: 502 }) : Response.json(visibleCard()),
    claim: (url) => url.host === "autoglm-acceleration-api.zhipuai.cn" ? new Response("bad gateway", { status: 502 }) : Response.json(claimReply()),
  })
  const r = await withUpstream(up, async () => {
    const hooks = await AutoclawCnAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    return hooks.auth.checkin(async () => claimAuth("card-cn-fallback"))
  })
  expect(r.outcome).toBe("claimed")
  expect(r.credit).toBe(700)
  expect(up.claims().map((s) => s.host)).toEqual(["autoglm-acceleration-api.zhipuai.cn", "autoglm-api.zhipuai.cn"])
  // 两次领取是同一次意图：同一个 client_request_id，服务端据此去重。
  const keys = up.claims().map((s) => s.body.client_request_id)
  expect(keys[0]).toBe(keys[1])
  // 海外账号的卡片只在 autoglm.ai：不会被送到国内 host。
  const up2 = cardUpstream({ card: () => new Response("bad gateway", { status: 502 }) })
  const r2 = await withUpstream(up2, async () => {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    return hooks.auth.checkin(async () => claimAuth("card-global-down"))
  })
  expect(r2.outcome).toBe("failed")
  expect(r2.message).toContain("连续签到卡片无响应")
  expect(up2.cards().map((s) => s.host)).toEqual(["autoglm-api.autoglm.ai"])
})

// plugins#2342: 失败的签到以前只剩状态。最后一份回复说了什么要上卡，回复里
// 回显的 token 必须打码；正文读不出来时要说「读不出来」，不能当成空回复。
test("plugins#2342: a failed check-in carries the HTTP status and the last reply's own words", async () => {
  const auth = claimAuth("card-said")
  const up = cardUpstream({
    complete: () => new Response('{"message":"风控拦截"}', { status: 500 }),
    card: () => new Response(`{"message":"服务暂不可用（会话 ${auth.access}，Bearer plainvalue）"}`, { status: 502 }),
  })
  const r = await withUpstream(up, async () => {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    return hooks.auth.checkin(async () => auth)
  })
  expect(r.outcome).toBe("failed")
  expect(r.message).toContain("签到接口无响应（HTTP 500：风控拦截）")
  expect(r.message).toContain("连续签到卡片无响应（HTTP 502：服务暂不可用")
  expect(r.message).toContain("Bearer …")
  expect(r.message).not.toContain("plainvalue")
  expect(r.message).not.toContain(auth.access)

  // 正文读不出来：说清是读不出来，而不是空回复
  const up2 = cardUpstream({
    card: () => ({ status: 502, ok: false, text: async () => { throw new Error("socket hang up") } }),
  })
  const r2 = await withUpstream(up2, async () => {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    return hooks.auth.checkin(async () => claimAuth("card-unreadable"))
  })
  expect(r2.outcome).toBe("failed")
  expect(r2.message).toContain("连续签到卡片无响应（HTTP 502：回复读不出来（socket hang up））")
})

// plugins#2342: 页面标签不进消息，长正文在 200 字处截断；回复里一个不是本账号
// access token 的 JWT 也要打码（access token 自己是 JWT，上一条的打码先挡住了它）。
test("plugins#2342: an HTML reply loses its tags and is cut short, and a JWT of its own is masked", async () => {
  const jwt = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiJhYmMifQ", "c2lnbmF0dXJl"].join(".")
  const run = (card) => withUpstream(cardUpstream({ card }), async () => {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    return hooks.auth.checkin(async () => claimAuth("card-page"))
  })
  const page = await run(() => new Response(`<html><body><h1>502 Bad Gateway</h1><p>${"x".repeat(300)}</p></body></html>`, { status: 502 }))
  expect(page.outcome).toBe("failed")
  expect(page.message).toContain("连续签到卡片无响应（HTTP 502：502 Bad Gateway ")
  expect(page.message).not.toContain("<")
  expect(page.message).toMatch(/x{180}…/)
  expect(page.message).not.toContain("x".repeat(201))
  const token = await run(() => new Response(`{"message":"refused ${jwt}"}`, { status: 503 }))
  expect(token.outcome).toBe("failed")
  expect(token.message).toContain("连续签到卡片无响应（HTTP 503：refused ")
  expect(token.message).not.toContain("eyJzdWIiOiJhYmMifQ")
})

test("0.2.30: a round retried after a token refresh never claims the card a second time", async () => {
  const freshAccess = claimJwt("card-renew-fresh")
  let stage = "old"
  let refreshes = 0
  const up = cardUpstream({ task: () => stage === "new" ? pendingTask() : new Response("{}", { status: 401 }) })
  const base = up.fetch
  up.fetch = async (input, init) => {
    const url = String(input)
    if (url.includes("/userapi/v1/refresh") || url.includes("/agent-refresh")) {
      refreshes++
      stage = "new"
      return Response.json({ code: 0, msg: "SUCCESS", data: { access_token: freshAccess, refresh_token: "rt-card-renew" } })
    }
    return base(input, init)
  }
  const r = await withUpstream(up, async () => {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => ({ data: true }) } } }, {})
    return hooks.auth.checkin(async () => claimAuth("card-renew"))
  })
  expect(refreshes).toBe(1)
  expect(r.outcome).toBe("claimed")
  expect(r.credit).toBe(700)
  expect(up.claims().length).toBe(1)
  expect(up.cards().length).toBe(1)
})

// ---------------------------------------------------------------------------
// 粘贴 accessToken 登录
// ---------------------------------------------------------------------------

// 上游对无效 token 回的是 HTTP 200 + {"code":410000}，不是 401/403：只看状态码
// 的探测会把垃圾 token 当成登录成功（实测如此）。粘贴的 token 必须正向证明有效。
const pasteOf = (hooks) => hooks.auth.methods.find((m) => m.label.includes("粘贴 accessToken"))
const DEVICE = "ab".repeat(32)
const WALLETS = "/agent-assetmgr/api/v2/wallets"

function pasteUpstream(answers) {
  const realFetch = globalThis.fetch
  const sent = []
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input))
    const headers = [...new Headers(init?.headers)].map(([k, v]) => `${k}: ${v}`).join("\n")
    sent.push({ url, text: `${url}\n${headers}\n${String(init?.body ?? "")}`, body: String(init?.body ?? "") })
    if (url.pathname === WALLETS) return answers.wallets(url)
    if (url.pathname === "/userapi/v1/user-profile") return answers.profile(url)
    return Response.json({ code: 0, msg: "ok", data: {} })
  }
  return { sent, restore: () => { globalThis.fetch = realFetch } }
}

const UNAUTH = () => Response.json({ code: 410000, msg: "Please log in to continue." })

test("paste login: both providers register it next to their own method", async () => {
  for (const [Plugin, id] of [[AutoclawAuthPlugin, "autoclaw"], [AutoclawCnAuthPlugin, "autoclaw-cn"]]) {
    const hooks = await Plugin({ client: { auth: { set: async () => {} } } }, {})
    expect(hooks.auth.methods.length).toBe(2)
    expect(hooks.auth.methods[0].label).not.toContain("粘贴")
    const paste = pasteOf(hooks)
    expect(paste.type).toBe("oauth")
    expect(paste.prompts[0].key).toBe("accessToken")
    expect(paste.prompts[0].required).not.toBe(false)
    expect(paste.prompts[1].key).toBe("refreshToken")
    expect(paste.prompts[1].required).toBe(false)
    expect(paste.prompts[0].validate("")).toBe("必填")
    expect(paste.prompts[0].validate("  Bearer at-1  ")).toBeUndefined()
  }
})

test("paste login: a token the upstream confirms signs in with the account's name and uid", async () => {
  const access = jwt({ exp: 2_000_000_000, device_id: DEVICE, user_id: "u-1" })
  const up = pasteUpstream({
    wallets: () => Response.json({ code: 0, msg: "ok", data: { total: 100 } }),
    profile: () => Response.json({ code: 0, msg: "ok", data: { user_id: "u-1", user_name: "Pasted" } }),
  })
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    const started = await pasteOf(hooks).authorize({ accessToken: `Bearer ${access}`, refreshToken: "" })
    expect(started.url).toBe("")
    expect(started.method).toBe("auto")
    const result = await started.callback()
    expect(result.type).toBe("success")
    expect(result.access).toBe(access)
    expect(result.refresh).toBe("")
    expect(result.accountId).toBe("Pasted")
    expect(result.uid).toBe("u-1")
    // exp 减 10 分钟的宽限，与 tokenFields 同一口径
    expect(result.expires).toBe(2_000_000_000 * 1000 - 10 * 60 * 1000)
  } finally { up.restore() }
})

// 垃圾 token 必须被拒：两个 host 都是 200 + 410000，profile 也取不到身份。
test("paste login: a token the upstream refuses is rejected, even though it answers HTTP 200", async () => {
  const up = pasteUpstream({ wallets: UNAUTH, profile: UNAUTH })
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    const started = await pasteOf(hooks).authorize({ accessToken: "not-a-jwt", refreshToken: "" })
    let threw
    try { await started.callback() } catch (e) { threw = e }
    expect(threw).toBeInstanceOf(Error)
    expect(threw.message).toContain("已被上游拒绝")
    // 两个 host 都问过：海外在先，国内在后
    expect(up.sent.filter((r) => r.url.pathname === WALLETS).map((r) => r.url.origin)).toEqual([
      "https://autoglm-api.autoglm.ai",
      "https://autoglm-api.zhipuai.cn",
    ])
  } finally { up.restore() }
})

// 只有一个 host 明确 410000、另一个答不上来时，也不能当成有效。
test("paste login: a token no host confirms and no profile names is rejected", async () => {
  const up = pasteUpstream({
    wallets: () => new Response("bad gateway", { status: 502 }),
    profile: () => new Response("bad gateway", { status: 502 }),
  })
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    const started = await pasteOf(hooks).authorize({ accessToken: "opaque-token", refreshToken: "" })
    let threw
    try { await started.callback() } catch (e) { threw = e }
    expect(threw).toBeInstanceOf(Error)
    expect(threw.message).toContain("无法通过校验")
  } finally { up.restore() }
})

// JWT 自带 exp 且已过期：不必打上游，authorize 阶段直接拒。
test("paste login: a token whose own exp has passed is refused before any request", async () => {
  const up = pasteUpstream({ wallets: UNAUTH, profile: UNAUTH })
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    let threw
    try { await pasteOf(hooks).authorize({ accessToken: jwt({ exp: 1_000, device_id: DEVICE }), refreshToken: "" }) } catch (e) { threw = e }
    expect(threw).toBeInstanceOf(Error)
    expect(threw.message).toContain("已过期")
    expect(up.sent.length).toBe(0)
  } finally { up.restore() }
})

test("paste login: an empty token never reaches the upstream", async () => {
  const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
  // "Bearer " / "Bearer   " trim to a bare "Bearer", which bareToken keeps
  const paste = pasteOf(hooks)
  for (const value of ["", "   ", "Bearer", "Bearer ", "Bearer   ", "bearer", "  BEARER  "]) {
    let threw
    try { await paste.authorize({ accessToken: value, refreshToken: "" }) } catch (e) { threw = e }
    expect(threw).toBeInstanceOf(Error)
    expect(threw.message).toContain("请粘贴 accessToken")
    expect(paste.prompts[0].validate(value)).toBe("必填")
  }
  // a real token keeps its Bearer prefix stripped, not rejected
  expect(paste.prompts[0].validate("  Bearer at-1  ")).toBeUndefined()
})

// 没有 RT 的账号到 exp 就是登录失效：refresh 必须带 signIn:expired 让宿主回到登录，
// 而不是抛一个没有标记的错误让宿主把账号当活着。
test("paste login: an account without a refresh token renews into signIn expired", async () => {
  const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
  let threw
  try {
    await hooks.auth.refresh({ type: "oauth", access: "at-1", refresh: "", expires: Date.now() - 1 })
  } catch (e) { threw = e }
  expect(threw).toBeInstanceOf(Error)
  expect(threw.signIn).toBe("expired")
  expect(threw.message).toContain("请重新粘贴登录")
})

// 有 RT 的账号走原路：补丁不能改变既有账号的续期。
test("paste login: an account with a refresh token still rotates as before", async () => {
  const device = "ef".repeat(32)
  const realFetch = globalThis.fetch
  const refreshes = []
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input))
    if (url.pathname.endsWith("/refresh")) {
      refreshes.push(url)
      return Response.json({ code: 0, msg: "ok", data: {
        access_token: jwt({ exp: 2_000_000_000, device_id: device }),
        refresh_token: jwt({ device_id: device, source_id: "autoclaw" }),
      } })
    }
    if (url.pathname === "/userapi/v1/user-profile") return Response.json({ code: 0, msg: "ok", data: { user_name: "Tester" } })
    return Response.json({ code: 0, msg: "ok", data: {} })
  }
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    const t = await hooks.auth.refresh({
      type: "oauth",
      access: jwt({ exp: 1_000, device_id: device }),
      refresh: jwt({ device_id: device, source_id: "autoclaw" }),
      accountId: "已登录",
    })
    expect(refreshes.length).toBe(1)
    expect(t.access).toBe(jwt({ exp: 2_000_000_000, device_id: device }))
    expect(t.accountId).toBe("Tester")
  } finally { globalThis.fetch = realFetch }
})

// 粘贴的凭据与网页登录的凭据走同一个 loader：对话请求带 token，且不漏 magpie 字样。
test("paste login: the pasted credential reaches chat with its token and names no magpie upstream", async () => {
  const access = jwt({ exp: 2_000_000_000, device_id: DEVICE, user_id: "u-1" })
  const up = pasteUpstream({
    wallets: () => Response.json({ code: 0, msg: "ok", data: { total: 100 } }),
    profile: () => Response.json({ code: 0, msg: "ok", data: { user_id: "u-1", user_name: "Pasted" } }),
  })
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    const loader = await hooks.auth.loader(async () => ({ type: "oauth", access, refresh: "" }))
    const res = await loader.fetch("x", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Magpie-Session": "s1" },
      body: JSON.stringify({ model: "zai_auto", messages: [{ role: "user", content: "hi" }] }),
    })
    expect(res.status).toBe(200)
    const chat = up.sent.at(-1)
    expect(chat.url.pathname).toBe("/autoclaw-proxy/proxy/autoclaw/v1/chat/completions")
    expect(chat.text).toContain(access)
    expect(chat.text.toLowerCase()).not.toContain("magpie")
  } finally { up.restore() }
})

// 评审复现的两个洞：profile 的信封回 410000 却带着空 data，以及 code:0 却没有任何身份
// 字段——两种都不是「上游确认了这个 token」，不能凭一个空对象放行。
// 积分探测故意让它「判不了」（两个 host 都 502）：这样拒绝只可能来自 profile 规则本身，
// 否则 probe.refused 会先把它拒掉，这条用例就守不住 fetchUserProfile 的收紧。
test("paste login: a 410000 profile envelope carrying an empty data object is rejected", async () => {
  const up = pasteUpstream({
    wallets: () => new Response("bad gateway", { status: 502 }),
    profile: () => Response.json({ code: 410000, msg: "Please log in to continue.", data: {} }),
  })
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    const started = await pasteOf(hooks).authorize({ accessToken: "not-a-jwt", refreshToken: "" })
    let threw
    try { await started.callback() } catch (e) { threw = e }
    expect(threw).toBeInstanceOf(Error)
    expect(threw.message).toContain("无法通过校验")
    expect(up.sent.some((r) => r.url.pathname === "/userapi/v1/user-profile")).toBe(true)
  } finally { up.restore() }
})

test("paste login: a code 0 profile that names no user is rejected", async () => {
  for (const data of [{}, { user_id: "", user_name: "", user_phone: "" }]) {
    const up = pasteUpstream({
      wallets: () => new Response("bad gateway", { status: 502 }),
      profile: () => Response.json({ code: 0, msg: "ok", data }),
    })
    try {
      const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
      const started = await pasteOf(hooks).authorize({ accessToken: "not-a-jwt", refreshToken: "" })
      let threw
      try { await started.callback() } catch (e) { threw = e }
      expect(threw).toBeInstanceOf(Error)
      expect(threw.message).toContain("无法通过校验")
    } finally { up.restore() }
  }
})

// 评审建议：明确拒绝优先。profile 给出身份也不能推翻「每个积分 host 都拒绝」。
test("paste login: a profile naming a user cannot outweigh every credit host refusing", async () => {
  const up = pasteUpstream({
    wallets: UNAUTH,
    profile: () => Response.json({ code: 0, msg: "ok", data: { user_id: "u-1", user_name: "Pasted" } }),
  })
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    const started = await pasteOf(hooks).authorize({ accessToken: "not-a-jwt", refreshToken: "" })
    let threw
    try { await started.callback() } catch (e) { threw = e }
    expect(threw).toBeInstanceOf(Error)
    expect(threw.message).toContain("已被上游拒绝")
  } finally { up.restore() }
})

// ── 0.2.42: 任务路由下线 + 跨区 401（plugins#2706 wowbbs、#2692 qaz1qazlol2）──
// 回包是 wowbbs 12-18 对线上网关实测的原文：国内网关 task-list/complete 回 Go 路由层的
// 「404 page not found」，海外网关对国内签发的 token 回 401 {"error":"Invalid token"}，
// 签到卡片今日已领（claim_status "claimed"，claimed_amount 1100）。
const ROUTE_GONE = () => new Response("404 page not found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } })
const CROSS_REGION_401 = () => new Response('{"error":"Invalid token"}', { status: 401, headers: { "Content-Type": "application/json" } })
const CARD_2706 = '{"code":0,"data":{"biz_date":"2026-12-18","claim_status":"claimed","claimed_amount":1100,"items":[{"title":"每日签到","amount":300},{"title":"连签5天奖励","amount":800}]}}'

test("0.2.42 (#2706): CN with the task routes gone and the overseas gateway's 401 is done from the card, no refresh", async () => {
  const up = cardUpstream({
    task: (url) => url.host === "autoglm-api.zhipuai.cn" ? ROUTE_GONE() : CROSS_REGION_401(),
    complete: (url) => url.host === "autoglm-api.zhipuai.cn" ? ROUTE_GONE() : CROSS_REGION_401(),
    card: () => new Response(CARD_2706, { headers: { "Content-Type": "application/json" } }),
  })
  const r = await withUpstream(up, async () => {
    const hooks = await AutoclawCnAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    return hooks.auth.checkin(async () => claimAuth("route-gone-cn"))
  })
  expect(r.outcome).toBe("done")
  expect(r.credit).toBe(1100)
  expect(r.message ?? "").not.toContain("续期后仍被拒")
  expect(up.seen.some((s) => s.path.includes("refresh"))).toBe(false)
  expect(up.claims().length).toBe(0)
  expect(up.seen.some((s) => s.path.endsWith("/autoclaw-task-complete"))).toBe(false)
})

test("0.2.42 (#2706): the overseas gateway's 401 alone is not an expired sign-in for a CN account", async () => {
  // 主 host 这次没答上来（5xx），备用 host 跨区 401：这一套 failed，绝不花 refresh token。
  const up = cardUpstream({
    task: (url) => url.host === "autoglm-api.zhipuai.cn" ? new Response("bad gateway", { status: 502 }) : CROSS_REGION_401(),
  })
  const r = await withUpstream(up, async () => {
    const hooks = await AutoclawCnAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    return hooks.auth.checkin(async () => claimAuth("cross-region-401"))
  })
  expect(r.outcome).toBe("failed")
  expect(r.message).not.toContain("续期后仍被拒")
  expect(r.message).toContain("连续签到 +300")
  expect(up.seen.some((s) => s.path.includes("refresh"))).toBe(false)
})

test("0.2.42: the home gateway's own 401 still renews once", async () => {
  let renewed = 0
  const up = cardUpstream({ task: () => CROSS_REGION_401() })
  const inner = up.fetch
  up.fetch = async (input, init) => {
    if (String(input).includes("refresh")) {
      renewed++
      return Response.json({ code: 0, data: { access_token: "at-new", refresh_token: claimJwt("rt-new"), expires_in: 3600 } })
    }
    return inner(input, init)
  }
  const r = await withUpstream(up, async () => {
    const hooks = await AutoclawCnAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    return hooks.auth.checkin(async () => claimAuth("home-401"))
  }).catch((e) => ({ threw: e }))
  expect(renewed).toBeGreaterThan(0)
  expect(String(r.threw?.message ?? r.message)).toContain("续期后仍被拒")
})

test("0.2.42 (intl, 泠夜Soul 12-18): task-complete 404 on the home gateway is the retired route, the card's claim stands", async () => {
  const up = cardUpstream({ complete: () => ROUTE_GONE() })
  const r = await withUpstream(up, async () => {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    return hooks.auth.checkin(async () => claimAuth("route-gone-intl"))
  })
  expect(r.outcome).toBe("claimed")
  expect(r.message).toContain("连续签到 +300")
  expect(r.message).not.toContain("签到接口无响应")
  // 主 host 已说路由没了，不再去问另一个区的网关
  expect(up.seen.filter((s) => s.path.endsWith("/autoclaw-task-complete")).map((s) => s.host)).toEqual(["autoglm-api.autoglm.ai"])
})

test("0.2.42: with the task routes gone and the card hidden, the day is inactive, not failed", async () => {
  const up = cardUpstream({ task: () => ROUTE_GONE(), card: () => Response.json({ code: 0, data: { biz_date: "2026-12-18", card_visible: false, claim_status: "unclaimed" } }) })
  const r = await withUpstream(up, async () => {
    const hooks = await AutoclawCnAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    return hooks.auth.checkin(async () => claimAuth("route-gone-hidden"))
  })
  expect(r.outcome).toBe("inactive")
  expect(r.message).toContain("每日签到任务接口已下线")
})

// 煮酒 12-18（#2706 同一批）：「autoclaw插件失效，积分无数据」。本区网关的积分接口
// 拒绝 token 时，卡片要说是登录被拒、请重新登录；另一个区的 401（{"error":"Invalid
// token"}）不算。
test("0.2.43: usage says the home gateway refused the sign-in instead of no data, and ignores the other region's 401", async () => {
  const realFetch = globalThis.fetch
  const dir = mkdtempSync(join(tmpdir(), "autoclaw-usage-refused-"))
  _internal.setUsageStatePath(join(dir, ".usage-state.json"))
  try {
    for (const [homeWallets, want] of [
      [() => new Response('{"code":401,"message":"token invalid"}', { status: 401 }), "积分接口拒绝了当前登录（HTTP 401），请重新登录该账号"],
      [() => ROUTE_GONE(), "HTTP 404（没有这条路由）"],
    ]) {
      globalThis.fetch = async (input) => {
        const url = new URL(String(input))
        if (url.pathname.endsWith("/autoclaw-task-list")) return ROUTE_GONE()
        if (url.pathname.startsWith("/agent-assetmgr/api/")) return url.host.endsWith("zhipuai.cn") ? homeWallets() : CROSS_REGION_401()
        return Response.json({ code: 0, data: null })
      }
      const hooks = await AutoclawCnAuthPlugin({ client: { auth: { set: async () => {} } } })
      const u = await hooks.auth.usage(async () => ({ type: "oauth", access: "a-refused", refresh: "r-refused" }))
      expect(u.error).toContain(want)
      expect(u.windows).toEqual([])
    }
  } finally {
    globalThis.fetch = realFetch
    rmSync(dir, { recursive: true, force: true })
  }
})

// 煮酒 12-19（0.2.44 刚发）：「暂时无法获取额度：积分接口无数据（token 可能不属于该
// host）。3个账号有2个都是这样的报错」。积分路由对被拒的 token 回的是 HTTP 200 +
// 410000，不是 401：这是 2026-12-19 用假 token 实测各 host 的原始回复（四个 host、
// v2 wallets 与 v1 wallet-instances、旧请求头与 2.6 请求头都一样，正文末尾带换行）。
// 只认 401/403 的旧代码把它说成「无数据」。
const SIGNED_OUT_CN = () => new Response('{"code":410000,"msg":"用户未登录，请重新登录","time":1797636060874,"trace":"e7016fbf-a3d0-4c3f-acce-a2867b1f0539"}\n', { status: 200, headers: { "Content-Type": "application/json" } })
const SIGNED_OUT_GLOBAL = () => new Response('{"code":410000,"msg":"Please log in to continue.","time":1797636198410,"trace":"545b296d81ba9965a44097b2d675ec30"}\n', { status: 200, headers: { "Content-Type": "application/json" } })
// 官方客户端 2.9.0 的 readWallets 读的字段：wallets[]（display、priority、balance）和 total_balance
const WALLETS_LIVE = () => Response.json({ code: 0, msg: "ok", data: { total_balance: 5300, wallets: [
  { wallet_type: "earned", public_wallet_type: "reward", display_name: "赠送积分", display: true, priority: 1, balance: 5000 },
  { wallet_type: "paid", public_wallet_type: "paid", display_name: "购买积分", display: true, priority: 2, balance: 300 },
] } })

function walletsUpstream(answer) {
  const realFetch = globalThis.fetch
  const sent = []
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input))
    if (url.pathname.startsWith("/agent-assetmgr/api/v2/wallets") || url.pathname === "/agent-assetmgr/api/v1/wallet-instances") {
      sent.push({ host: url.host, path: url.pathname, headers: new Headers(init?.headers) })
      return answer(url)
    }
    if (url.pathname.endsWith("/autoclaw-task-list")) return ROUTE_GONE()
    return Response.json({ code: 0, data: null })
  }
  return { sent, restore: () => { globalThis.fetch = realFetch } }
}

async function usageWith(Plugin, answer, who) {
  const dir = mkdtempSync(join(tmpdir(), "autoclaw-usage-410000-"))
  _internal.setUsageStatePath(join(dir, ".usage-state.json"))
  const up = walletsUpstream(answer)
  try {
    const hooks = await Plugin({ client: { auth: { set: async () => {} } } }, {})
    const u = await hooks.auth.usage(async () => ({ type: "oauth", access: `at-${who}`, refresh: `rt-${who}`, uid: who }))
    return { u, sent: up.sent }
  } finally {
    up.restore()
    rmSync(dir, { recursive: true, force: true })
  }
}

test("0.2.45: a home gateway's HTTP 200 + 410000 is the sign-in refused, said so, never \"no data\" or 0 credits (煮酒)", async () => {
  for (const [Plugin, signedOut, words] of [
    [AutoclawCnAuthPlugin, SIGNED_OUT_CN, "用户未登录，请重新登录"],
    [AutoclawAuthPlugin, SIGNED_OUT_GLOBAL, "Please log in to continue."],
  ]) {
    const { u } = await usageWith(Plugin, () => signedOut(), "signed-out")
    expect(u.error).toBe(`积分接口拒绝了当前登录（410000「${words}」），请重新登录该账号`)
    expect(u.windows).toEqual([])
    expect(u.balance).toBeUndefined()
  }
  // the other region's 410000 is noise: the home host's own answer is said
  const { u } = await usageWith(AutoclawCnAuthPlugin, (url) => url.host === "autoglm-api.autoglm.ai" ? SIGNED_OUT_GLOBAL() : new Response("upstream connect error", { status: 503 }), "cross-region")
  expect(u.error).not.toContain("重新登录")
  expect(u.error).toContain("autoglm-acceleration-api.zhipuai.cn HTTP 503：upstream connect error")
  expect(u.error).toContain("autoglm-api.zhipuai.cn HTTP 503")
  expect(u.error).toContain("不是余额为 0")
})

// The official CN client (2.9.0) reads its credits from its identity_gateway,
// the acceleration host its chat already goes to, with the 2.6 headers. A
// token that host takes shows its credits even when autoglm-api.zhipuai.cn
// answers 410000 for it.
test("0.2.45: CN credits are read where the official client reads them, the acceleration host first", async () => {
  const { u, sent } = await usageWith(AutoclawCnAuthPlugin, (url) => url.host === "autoglm-acceleration-api.zhipuai.cn" ? WALLETS_LIVE() : SIGNED_OUT_CN(), "managed")
  expect(u.error).toBeUndefined()
  expect(u.windows.find((w) => w.name === "积分余额")?.balance).toBe(5300)
  expect(sent[0].host).toBe("autoglm-acceleration-api.zhipuai.cn")
  expect(sent[0].path).toBe("/agent-assetmgr/api/v2/wallets")
  expect(sent[0].headers.get("Authorization")).toBe("Bearer at-managed")
  expect(sent[0].headers.get("X-Version")).toBe(_internal.checkinHeaders("t", true)["X-Version"])
  expect(sent.length).toBe(1)
})

// The official reader falls back to v1 wallet-instances when v2 gives no
// wallets; magpie does when v2 gives no total, and takes v1's total_balance,
// never a sum it makes up or a 0.
test("0.2.45: no total on v2 wallets falls back to v1 wallet-instances, as the official client does", async () => {
  let v1 = () => Response.json({ code: 0, msg: "ok", data: { total_balance: 812, wallet_instances: [
    { wallet_id: "wlt_a", wallet_scope: "WALLET_SCOPE_CAMPAIGN", status: "active", display: true, balance: 812 },
  ] } })
  const answer = (url) => url.pathname.endsWith("/wallet-instances") ? v1() : Response.json({ code: 0, msg: "ok", data: { total_balance: null } })
  let { u, sent } = await usageWith(AutoclawCnAuthPlugin, answer, "legacy")
  expect(u.error).toBeUndefined()
  expect(u.windows.find((w) => w.name === "积分余额")?.balance).toBe(812)
  expect(sent.map((r) => r.path)).toEqual(["/agent-assetmgr/api/v2/wallets", "/agent-assetmgr/api/v1/wallet-instances"])
  // v1 without a total either: unknown, not 0
  v1 = () => Response.json({ code: 0, msg: "ok", data: { wallet_instances: [] } })
  ;({ u } = await usageWith(AutoclawCnAuthPlugin, answer, "legacy-none"))
  expect(u.windows).toEqual([])
  expect(u.error).toContain("没有积分余额")
  expect(u.error).toContain("不是余额为 0")
})

test("0.2.45: a credits read that can't reach the home host says which host and why", async () => {
  const { u } = await usageWith(AutoclawAuthPlugin, (url) => {
    if (url.host === "autoglm-api.autoglm.ai") throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } })
    if (url.host === "autoglm-api.z.ai") return ROUTE_GONE()
    return CROSS_REGION_401()
  }, "unreachable")
  expect(u.error).toContain("autoglm-api.autoglm.ai 连不上（ECONNRESET）")
  expect(u.error).toContain("autoglm-api.z.ai HTTP 404（没有这条路由）：404 page not found")
  // the other region's refusal is not the user's to act on
  expect(u.error).not.toContain("Invalid token")
  expect(u.error).not.toContain("重新登录")
  expect(u.windows).toEqual([])
})

// 煮酒 12-19 on 0.2.45: a z.ai account reads 「已登录」 while usage says
// 「积分接口拒绝了当前登录（410000「用户未登录，请重新登录」），请重新登录该账号」,
// and signing in again doesn't change it. Overseas, only autoglm-api.z.ai says
// those Chinese words (autoglm.ai says "Please log in to continue."), so the
// refusal was z.ai's: 0.2.45 asks it for credits with the autoglm.ai token
// the plugin signs in for, which it was never shown to take. A sign-in
// autoglm.ai doesn't refuse is not called refused, and z.ai's 410000 is only
// one host's reason.
test("0.2.46: z.ai's 410000 to an autoglm.ai sign-in is not the sign-in refused when autoglm.ai itself didn't refuse it (煮酒)", async () => {
  const { u, sent } = await usageWith(AutoclawAuthPlugin, (url) => {
    if (url.host === "autoglm-api.autoglm.ai") return new Response("<html>502 Bad Gateway</html>", { status: 502 })
    if (url.host === "autoglm-api.z.ai") return SIGNED_OUT_CN()
    return CROSS_REGION_401()
  }, "zai-fresh")
  expect(sent.map((r) => r.host)).toContain("autoglm-api.z.ai")
  expect(u.error).not.toContain("重新登录")
  expect(u.error).not.toContain("拒绝了当前登录")
  expect(u.error).toContain("autoglm-api.autoglm.ai HTTP 502")
  expect(u.error).toContain("autoglm-api.z.ai 不认这个登录（code 410000）")
  expect(u.error).toContain("不是余额为 0")
  expect(u.windows).toEqual([])
  // autoglm.ai's own refusal still is the sign-in refused, in its own words
  const { u: own } = await usageWith(AutoclawAuthPlugin, (url) => url.host === "autoglm-api.autoglm.ai" ? SIGNED_OUT_GLOBAL() : SIGNED_OUT_CN(), "zai-dead")
  expect(own.error).toBe("积分接口拒绝了当前登录（410000「Please log in to continue.」），请重新登录该账号")
})

// The read the plugin had before 0.2.45 (autoglm.ai overseas,
// autoglm-api.zhipuai.cn in CN, the old headers) still gives the credits
// when the official client's gateway answers 410000 for the same sign-in.
test("0.2.46: a gateway's 410000 falls back to the host the sign-in came from, which gives the credits", async () => {
  for (const [Plugin, gateway, old] of [
    [AutoclawAuthPlugin, "autoglm-api.z.ai", "autoglm-api.autoglm.ai"],
    [AutoclawCnAuthPlugin, "autoglm-acceleration-api.zhipuai.cn", "autoglm-api.zhipuai.cn"],
  ]) {
    const { u, sent } = await usageWith(Plugin, (url) => url.host === old ? WALLETS_LIVE() : SIGNED_OUT_CN(), `fallback-${gateway}`)
    expect(u.error).toBeUndefined()
    expect(u.windows.find((w) => w.name === "积分余额")?.balance).toBe(5300)
    expect(sent.some((r) => r.host === old && r.headers.get("Authorization") === `Bearer at-fallback-${gateway}`)).toBe(true)
  }
  // overseas, autoglm.ai with credits only on v1, z.ai refusing
  const { u } = await usageWith(AutoclawAuthPlugin, (url) => {
    if (url.host !== "autoglm-api.autoglm.ai") return SIGNED_OUT_CN()
    return url.pathname.endsWith("/wallet-instances")
      ? Response.json({ code: 0, msg: "ok", data: { total_balance: 640, wallet_instances: [] } })
      : Response.json({ code: 0, msg: "ok", data: {} })
  }, "fallback-v1")
  expect(u.error).toBeUndefined()
  expect(u.windows.find((w) => w.name === "积分余额")?.balance).toBe(640)
})

test("0.2.45: signInHolds reads an HTTP 200 + 410000 as refused, so a sign-in every route refuses is false", async () => {
  const realFetch = globalThis.fetch
  let answers = []
  globalThis.fetch = async () => answers.shift()()
  try {
    const hosts = ["https://a.example", "https://b.example"]
    answers = [SIGNED_OUT_CN, SIGNED_OUT_GLOBAL]
    expect(await _internal.signInHolds("t", hosts)).toBe(false)
    answers = [SIGNED_OUT_CN, () => new Response("<html>", { status: 502 })]
    expect(await _internal.signInHolds("t", hosts)).toBe(null)
    answers = [SIGNED_OUT_CN, () => new Response(WALLETS_OK)]
    expect(await _internal.signInHolds("t", hosts)).toBe(true)
  } finally {
    globalThis.fetch = realFetch
  }
})

// #2688 (554254015): the old daily task stays pending on the overseas gateway
// (task-complete is 404 there), and is gone on the CN one, so the usage row
// read 「今日未签（+400）」 on a day the 2.6 card had paid out. The row now reads
// today's card (a GET, never a claim).
test("0.2.44: the usage row reads today's streak card when the old daily task is pending or gone (#2688)", async () => {
  const realFetch = globalThis.fetch
  const dir = mkdtempSync(join(tmpdir(), "autoclaw-usage-card-"))
  _internal.setUsageStatePath(join(dir, ".usage-state.json"))
  let card = () => Response.json(visibleCard({ claimed: true }))
  let tasks = () => pendingTask(400)
  const claims = []
  globalThis.fetch = async (input) => {
    const url = new URL(String(input))
    if (url.pathname.endsWith("/wallets")) return Response.json({ code: 0, data: { total_balance: 3000, wallets: [] } })
    if (url.pathname.endsWith("/autoclaw-task-list")) return tasks()
    if (url.pathname === "/asset-operation/api/v1/checkin/card") return card()
    if (url.pathname === "/asset-operation/api/v1/checkin/claim") claims.push(url.host)
    return Response.json({ code: 0, data: null })
  }
  const row = (u) => u.windows.find((w) => w.name === "每日签到")?.display
  try {
    const hooks = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    expect(row(await hooks.auth.usage(async () => claimAuth("usage-card-claimed")))).toBe("今日已签 ✓ +300")
    // unclaimed: 未签 with the card's own amount, not the retired task's +400
    card = () => Response.json(visibleCard({ claimed: false }))
    expect(row(await hooks.auth.usage(async () => claimAuth("usage-card-unclaimed")))).toBe("今日未签（+300）")
    // CN: the task routes are gone, and wowbbs's claimed card has no card_visible
    tasks = () => ROUTE_GONE()
    card = () => new Response(CARD_2706, { headers: { "Content-Type": "application/json" } })
    const cn = await AutoclawCnAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
    expect(row(await cn.auth.usage(async () => claimAuth("usage-card-cn")))).toBe("今日已签 ✓ +1,100")
    expect(claims).toEqual([])
  } finally {
    globalThis.fetch = realFetch
    rmSync(dir, { recursive: true, force: true })
  }
})
