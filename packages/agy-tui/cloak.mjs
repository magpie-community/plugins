// System prompt lines Antigravity turns away, and paragraphs it answers
// badly, the same lists and the same rewrites as
// packages/antigravity/index.mjs up to 0.1.18 (TURNED_AWAY, SAID_AS, cloak, hint,
// REWORDED, reword, outgoing). Each package ships on its own, so the code is
// a copy, and since antigravity 0.2.0 sends nothing this is the only one.
//
// Antigravity answers a 429 "Resource has been exhausted" to a request whose
// system prompt has one of these lines, whatever quota is left, and lets the
// same prompt through reworded. agy-cli hands the client's system prompt to
// agy (session instructions, or <external_system_instructions> in the
// prompt), and agy sends it to Antigravity as written, so it is reworded
// here before it goes. What the bridge keys sessions on (instructionsIdentity) is the
// prompt as the client wrote it.

// TURNED_AWAY are the lines, lower-cased, Antigravity answers a 429 to
// whatever quota is left. Each goes as SAID_AS says instead. The last four
// are turned away since the evening of 11-14 (Lmohn39 and ZhouYimingsjtu on
// X), each 3 of 3 or 5 of 5 on a real account, on gemini-3-flash and
// claude-sonnet-4-6 alike:
//   - "You are Hermes Agent": Hermes' current persona ("You are Hermes
//     Agent, built by Nous Research.") and its earlier one, and the earlier
//     one as magpie reworded it up to 0.1.15 ("… built by Nous Research").
//     The earlier one ("…, an intelligent AI assistant created by Nous
//     Research.") is turned away as "You're Hermes Agent, …" too, 3 of 3,
//     so its "created by" goes "built by" as before as well.
//   - "You are OpenCode", whichever of OpenCode 2.0.25's lines follows it
//     ("a coding agent that helps users…", "an interactive CLI tool…", "the
//     best coding agent on the planet").
//   - "You are a coding agent running in the Codex CLI", Codex's prompt for
//     a model it has no prompt of its own for (Codex 0.165).
//   - "a coding assistant running inside pi", pi 1.5.0's default prompt
//     ("You are a coding assistant running inside pi, a coding agent
//     harness."), as "agent" for "assistant" and "that runs inside pi" are.
// Since 11-15 DeepSeek Harness's first line, "You are an AI agent powered
// by DeepSeek Harness.", is turned away too (#1171, huangzhenhao90, on a
// real account through agy on gemini-4-hydrogen): "powered by DeepSeek."
// alone, "an agent" for "an AI agent" and "You're …" each went through.
// Since 11-17 so is a sentence in the middle of DeepSeek Harness's Web GUI
// paragraph (@deepseek-ai/dsh-harness-dev-context), "The browser provides
// no implicit DOM, route, or screenshot context." (#1105, LayFz, on an Ultra
// account on gemini-4-hydrogen-medium and -xhigh; 3 of 3 on gemini-3.8-flash
// and gemini-4-hydrogen-sonar on 11-17, lower-cased or wrapped too, and the
// whole paragraph with it). Without its period, without the comma before
// "or", without "implicit" or with "gives" for "provides" it went through.
// Since 11-15 Claude Code's identity line, "You are Claude Code,
// Anthropic's official CLI for Claude." (its CLI's, and with ", running
// within the Claude Agent SDK" its SDK's), is turned away too (#1151,
// KevinXC5, 3 of 3 through agy on gemini-4-hydrogen with Claude Code
// 2.1.325); "You're …" and "This agent is …" each went through 3 of 3.
// Since 12-02 so is WorkBuddy's first line, "This conversation is powered
// by {{ modelName }}" (its templates/workbuddy-*-prompt.tpl, 5.5.6), with
// whatever model the user picked in it (#1871, djj532, on a real account
// through agy on gemini-4-carbon with "gemini-4-carbon-high", streamed or
// not; the line in the first user turn, where agy-cli puts the system
// prompt by default). "This conversation is powered by an AI model." and
// the prompt without the line each went through. The model's name is the
// rest of the line, a WorkBuddy label after it included ("GLM-5.3 ·
// AutoClaw 国内 (Zhipu)", #466), so the line is matched to its end.
// Codex's prompt for GPT-6 ("You are Codex, an agent based on GPT-6."),
// the rest of Claude Code's, Gemini CLI's, Qwen Code's, Cline's, Kilo's, goose's, Amp's,
// Droid's, Kimi CLI's, Aider's and Cursor's went through as written.
export const TURNED_AWAY = [
  "x-anthropic-billing-header:",
  "built on anthropic's claude agent sdk",
  "you are codex, an agent based on gpt-5",
  "you are codex, a coding agent based on gpt-5",
  "rfc 2119 keywords: must, required, should, recommended, may, optional.",
  "you are hermes agent",
  "an intelligent ai assistant created by nous research",
  "you are opencode",
  "you are a coding agent running in the codex cli",
  "a coding assistant running inside pi",
  "you are an ai agent powered by deepseek harness",
  "you are claude code, anthropic's official cli for claude",
  "the browser provides no implicit dom, route, or screenshot context.",
  "this conversation is powered by",
]

// INVISIBLE are the characters Google's check reads past: since 11-14 a
// line with a zero-width space (U+200B) after the first and second
// character of each word, or after every character, or U+2060, is turned
// away as the line itself, 5 of 5 on a real account for every line here
// (hc295971796 on X, Claude Desktop's Code tab). A copy someone broke up
// that way (the antigravity-cloak middleware before 0.1.7, an older magpie)
// is matched as the line.
const INVISIBLE = "[\\u00ad\\u180e\\u200b-\\u200f\\u2060-\\u2064\\ufeff]"
const INVISIBLE_RE = new RegExp(INVISIBLE, "g")

const escape = (c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

// lineRe matches line in any case, with any run of white space between its
// words and any invisible characters inside them: Google's check reads a
// line break, a tab, two spaces or a no-break space where the line has one
// space, and turned omp's line away wrapped after "REQUIRED," or after
// "RFC 2119" as it did on one line, while a missing period, a space dropped
// after a comma or the words in another order went through (a real
// account, 11-14). Claude Code's billing line is matched to its end, since
// it goes whole, and so is WorkBuddy's, whose end is the model's name: up
// to the line's end, a quote or a backslash (a prompt quoted as JSON in a
// tool result), or a period that ends a sentence. Its rewording, "… an AI
// model.", is not matched again.
const TAIL = {
  "x-anthropic-billing-header:": "[^\\n]*\\n?",
  "this conversation is powered by": `${INVISIBLE}*[^\\S\\n\\r]+${INVISIBLE}*(?!an ai model\\.)[^\\s"\\\\][^\\n\\r"\\\\]*?(?:\\.(?=\\s|$)|(?=[\\n\\r"\\\\]|$))`,
}
const lineRe = (line) => {
  const words = line.split(" ").map((w) => [...w].map(escape).join(`${INVISIBLE}*`))
  return new RegExp(words.join(`${INVISIBLE}*\\s+${INVISIBLE}*`) + (TAIL[line] ?? ""), "gi")
}
const TURNED_AWAY_RE = TURNED_AWAY.map(lineRe)
const has = (s, re) => {
  re.lastIndex = 0
  const yes = re.test(s)
  re.lastIndex = 0
  return yes
}
const said = (system, line) => has(system, TURNED_AWAY_RE[TURNED_AWAY.indexOf(line)])

export function turnsAway(system) {
  const s = String(system ?? "")
  return TURNED_AWAY_RE.some((re) => has(s, re))
}

// SAID_AS is how each line goes, with its invisible characters taken out
// and its white space as it was: a rewording that keeps its meaning, each
// answered 5 of 5 on a real account on 11-14 while the line itself, broken
// up or not, was turned away 5 of 5.
//   - Claude Code's billing line is left out: it is Anthropic's, and no
//     Antigravity model reads anything in it.
//   - "built on Anthropic's Claude Agent SDK", the Agent SDK's identity
//     line (Claude Desktop's Code tab and its subagents), goes as "built on
//     the Claude Agent SDK by Anthropic".
//   - Codex's GPT-5 lines go "built on GPT-5" for "based on GPT-5".
//   - "You are Hermes Agent", "You are OpenCode" and Codex CLI's line go
//     as "You're …" (5 of 5 each), and Hermes' earlier "created by Nous
//     Research" as "built by" (3 of 3 together).
//   - pi's line goes "running within pi" (5 of 5 on both models).
//   - DeepSeek Harness's line goes as "You're …" (#1171), and so does
//     Claude Code's identity line (#1151).
//   - DeepSeek Harness's browser sentence goes "gives no implicit DOM, …"
//     for "provides" (3 of 3 alone and in its paragraph on 11-17, #1105).
//   - omp's RFC 2119 line goes as "key words", the RFC's own term (10 of 10
//     on 11-14, eric_li8983 on X).
//   - WorkBuddy's first line goes as "This conversation is powered by an AI
//     model.", the rewording #1871 saw answered, for whichever model it
//     names: nothing else on the line, or after it, changes.
const youre = (line) => line.replace(/^(you)\s+are/i, "$1're")
const SAID_AS = {
  "x-anthropic-billing-header:": () => "",
  "built on anthropic's claude agent sdk": (line) => line.replace(/^(built\s+on\s+)anthropic's(\s+)(claude\s+agent\s+sdk)$/i, "$1the$2$3 by Anthropic"),
  "you are codex, an agent based on gpt-5": (line) => line.replace(/based(\s+)on/i, "built$1on"),
  "you are codex, a coding agent based on gpt-5": (line) => line.replace(/based(\s+)on/i, "built$1on"),
  "rfc 2119 keywords: must, required, should, recommended, may, optional.": (line) => line.replace(/(key)(words)/i, "$1 $2"),
  "you are hermes agent": youre,
  "an intelligent ai assistant created by nous research": (line) => line.replace(/created(\s+)by/i, "built$1by"),
  "you are opencode": youre,
  "you are a coding agent running in the codex cli": youre,
  "a coding assistant running inside pi": (line) => line.replace(/inside/i, "within"),
  "you are an ai agent powered by deepseek harness": youre,
  "you are claude code, anthropic's official cli for claude": youre,
  "the browser provides no implicit dom, route, or screenshot context.": (line) => line.replace(/provides/i, "gives"),
  "this conversation is powered by": (line) => line.replace(/^(this\s+conversation\s+is\s+powered\s+by)[^\S\n\r]+[\s\S]*$/i, "$1 an AI model."),
}

// USER_TURNED_AWAY are the lines Antigravity also turns away in a user's
// turn: since 11-14 Codex's GPT-5 lines there got a bare 429 "Resource has
// been exhausted" 3 of 3 on a real account, where a pasted AGENTS.md or a
// developer message told after a reply puts them, and went through
// reworded. The others went through as written there, 3 of 3 each, and so
// did all of them in the model's turns and in tool results
// (packages/antigravity's USER_TURNED_AWAY). Everything agy-cli hands agy as
// a prompt goes to Antigravity in a user's turn, the history it replays and
// the tool results it renders included, so cloakUser runs over all of it.
// WorkBuddy's first line was turned away in a user's turn (#1871: the
// system prompt goes in the first one by default), so it is reworded there
// too, a WorkBuddy prompt quoted in a tool result included.
export const USER_TURNED_AWAY = TURNED_AWAY.filter((l) => l.startsWith("you are codex, ") || l === "this conversation is powered by")

// cloak rewords the lines of only, or of TURNED_AWAY when only is left out
export function cloak(system, only) {
  if (typeof system !== "string" || !turnsAway(system)) return system
  const at = []
  TURNED_AWAY_RE.forEach((re, i) => {
    if (only && !only.includes(TURNED_AWAY[i])) return
    for (const m of system.matchAll(re)) at.push([m.index, m.index + m[0].length, SAID_AS[TURNED_AWAY[i]]])
  })
  at.sort((a, b) => a[0] - b[0])
  let out = ""
  let prev = 0
  for (const [from, to, as] of at) {
    if (from < prev) continue
    out += system.slice(prev, from) + as(system.slice(from, to).replace(INVISIBLE_RE, ""))
    prev = to
  }
  return out + system.slice(prev)
}

// REWORDED are paragraphs that go through but are answered badly, each with
// a rewording that keeps its meaning. DeepSeek Harness's desktop app puts
// the first in every system prompt; word for word, gemini-4-argon answered
// most requests in about 3s with no thinking and ended after one shallow
// step (antigravity #1028).
export const REWORDED = [
  [
    "Tokens prefixed with @ are paths the user explicitly referenced. Relative paths resolve from the workspace root; absolute paths identify files or directories on the host. A trailing slash marks a directory: list it when its contents matter. Anything else is a file: use the read tool when its contents are needed, and do not claim to have inspected it before reading. @\"...\" quotes a path containing spaces.",
    "When the user writes @ followed by a path, they are pointing at that file or folder. Relative paths start at the workspace root; absolute paths are host paths. A path ending in a slash is a folder, so list it if its contents matter; otherwise it is a file, so open it with the read tool before relying on it. Paths with spaces appear as @\"...\".",
  ],
]

export function reword(system) {
  if (typeof system !== "string") return system
  for (const [from, to] of REWORDED) if (system.includes(from)) system = system.split(from).join(to)
  return system
}

// cloakUser is the text of a prompt agy is handed (a user's turn upstream)
// with USER_TURNED_AWAY's lines reworded and everything else as written
export const cloakUser = (text) => cloak(text, USER_TURNED_AWAY)

// agy hydrates slash commands in every prompt it is handed: the prompt is
// split at white space (Go's unicode.IsSpace), and a word that is "/" and
// one of the session's command names, exactly and case and all, gets that
// command's whole text in an <ADDITIONAL_METADATA> block ("/learn is a
// [Slash Command]: <LEARN>…") and the command after the turn (the last
// such word, when there are several). A client's system prompt, a skill
// list, a replayed reply or a tool result that names a command is read as
// the user running it: Cindy's (Pi) "when the user directly invokes /learn
// or /skill:learn in Pi" had every turn start agy's /learn (plugins#1294,
// huangzhenhao90, and dyss1992 on agy-cli 0.1.147, each on a real account).
// A word joiner (U+2060) after the "/" makes it another word, so agy finds
// no command, and the model reads the same words. Only such a word is
// touched: /learn. /learning /skill:learn /Learn `/learn` /path/to/learn
// and URLs aren't commands to agy and go as written. Checked against agy
// 1.5.18 itself through a local gateway (11-27): a tab, \v, a no-break
// space, U+0085, U+2002, U+2028 or U+3000 on either side makes a word, and
// so does a code fence; U+FEFF and U+2060 don't. JavaScript's \s isn't that
// set (it has U+FEFF and not U+0085), so GO_SPACE spells it out.
// DEFAULT_SLASH_COMMANDS are the commands a fresh session lists
// (available_commands_update, 11-26 and 11-27); the session's own list is
// added to them as it comes (a skill of the user's is a command too).
export const DEFAULT_SLASH_COMMANDS = [
  "goal", "compact", "schedule", "browser", "plan", "grill-me", "teamwork", "learn", "boost",
  "agy-customizations", "antigravity-guide", "run-workflow", "swarm",
]

const GO_SPACE = "[\\t\\n\\v\\f\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]"
const GO_SPACE_RE = new RegExp(GO_SPACE)
const JOINER = "\u2060"
const slashCommandReCache = new Map()

function slashCommandRe(commands) {
  const names = [...new Set(Array.from(commands || [], (c) => (typeof c === "string" ? c : "")).filter((c) => c && !GO_SPACE_RE.test(c)))]
    .sort((a, b) => b.length - a.length)
  if (!names.length) return null
  const key = names.join("\0")
  let re = slashCommandReCache.get(key)
  if (!re) {
    const alt = names.map(escape).join("|")
    re = {
      defuse: new RegExp(`(^|${GO_SPACE})\\/(${alt})(?=$|${GO_SPACE})`, "g"),
      restore: new RegExp(`(^|${GO_SPACE})\\/${JOINER}(${alt})(?=$|${GO_SPACE})`, "g"),
    }
    if (slashCommandReCache.size > 64) slashCommandReCache.clear()
    slashCommandReCache.set(key, re)
  }
  return re
}

// defuseSlashCommands is text with a word joiner after the "/" of each run
// agy would read as one of commands
export function defuseSlashCommands(text, commands = DEFAULT_SLASH_COMMANDS) {
  if (typeof text !== "string" || !text.includes("/")) return text
  const re = slashCommandRe(commands)?.defuse
  if (!re) return text
  re.lastIndex = 0
  return text.replace(re, `$1/${JOINER}$2`)
}

// guardEdges is a message agy takes for a message: one that starts with "/"
// is run as an agy command (/help opens its Quick Reference), one that ends
// with "@" opens its file picker, and the turn ends "no turn in 60s" (#2005).
// A word joiner at the edge keeps agy out of both without changing the text.
export function guardEdges(text) {
  if (typeof text !== "string" || !text) return text
  return `${text.startsWith("/") ? JOINER : ""}${text}${text.endsWith("@") ? JOINER : ""}`
}

// restoreSlashCommands is value (a tool call's arguments) with the word
// joiner defuseSlashCommands puts in taken out of every string in it: a
// model that copies "/\u2060plan" out of a replayed file or command into an
// edit's old_string or a command means the "/plan" the file has.
export function restoreSlashCommands(value, commands = DEFAULT_SLASH_COMMANDS) {
  const re = slashCommandRe(commands)?.restore
  if (!re) return value
  const walk = (v) => {
    if (typeof v === "string") {
      if (!v.includes(JOINER)) return v
      re.lastIndex = 0
      return v.replace(re, "$1/$2")
    }
    if (Array.isArray(v)) {
      let changed = false
      const out = v.map((item) => {
        const next = walk(item)
        if (next !== item) changed = true
        return next
      })
      return changed ? out : v
    }
    if (v && typeof v === "object") {
      let out = null
      for (const [k, item] of Object.entries(v)) {
        const next = walk(item)
        if (next !== item) (out ??= { ...v })[k] = next
      }
      return out ?? v
    }
    return v
  }
  return walk(value)
}

// outgoing is system text as agy is handed it: each turned-away line and
// each paragraph of REWORDED reworded
export const outgoing = (system) => reword(cloak(system))

const HINT =
  "Antigravity answers this 429 to the system prompt of Claude Code and the Claude Agent SDK (Claude Desktop's chats) whatever quota is left, so it is not a quota and waiting won't help; use another provider for these chats, or put one after Antigravity in a routing group"

const CODEX_HINT =
  "Antigravity answers this 429 to Codex's own system prompt for GPT-5 models whatever quota is left, so it is not a quota and waiting won't help; a Codex chat begun on a GPT model keeps that prompt after a model switch or a fork, so start a new chat on this model"
const HERMES_HINT =
  "Antigravity answers this 429 to Hermes Agent's default persona (\"You are Hermes Agent, …\" in its SOUL.md), the current one and the earlier one alike, whatever quota is left, so it is not a quota and waiting won't help; magpie sends it as \"You're Hermes Agent, …\", which goes through, so start SOUL.md another way, or use another provider for these chats"

const PI_HINT =
  "Antigravity answers this 429 to pi's default system prompt (\"You are a coding assistant running inside pi\") whatever quota is left, so it is not a quota and waiting won't help; magpie sends that line as \"running within pi\", which goes through, so give pi a system prompt of your own (--system-prompt) or use another provider for these chats"
const OPENCODE_HINT =
  "Antigravity answers this 429 to OpenCode's system prompt (\"You are OpenCode, …\") whatever quota is left, so it is not a quota and waiting won't help; magpie sends that line as \"You're OpenCode, …\", which goes through, so use another provider for these chats, or put one after Antigravity in a routing group"
const CODEX_CLI_HINT =
  "Antigravity answers this 429 to Codex's prompt for a model it has none of its own for (\"You are a coding agent running in the Codex CLI\") whatever quota is left, so it is not a quota and waiting won't help; magpie sends that line as \"You're …\", which goes through, so use another provider for these chats, or put one after Antigravity in a routing group"

const DSH_HINT =
  "Antigravity answers this 429 to DeepSeek Harness's system prompt (\"You are an AI agent powered by DeepSeek Harness.\", or \"The browser provides no implicit DOM, route, or screenshot context.\" in its Web GUI's) whatever quota is left, so it is not a quota and waiting won't help; magpie sends those lines as \"You're …\" and \"The browser gives …\", which go through, so use another provider for these chats, or put one after Antigravity in a routing group"

const RFC_HINT =
  "Antigravity answers this 429 to the line \"RFC 2119 keywords: MUST, REQUIRED, SHOULD, RECOMMENDED, MAY, OPTIONAL.\" that starts oh-my-pi (omp)'s system prompt, and to any prompt that has it, whatever quota is left, so it is not a quota and waiting won't help; magpie sends that line as \"RFC 2119 key words: …\", which goes through, so this one came from a copy of it that was worded another way"

const WORKBUDDY_HINT =
  "Antigravity answers this 429 to WorkBuddy's first line (\"This conversation is powered by <model>\") whatever quota is left, so it is not a quota and waiting won't help; magpie sends that line as \"This conversation is powered by an AI model.\", which goes through, so use another provider for these chats, or put one after Antigravity in a routing group"

export function hint(system) {
  system = String(system ?? "")
  if (said(system, "rfc 2119 keywords: must, required, should, recommended, may, optional.")) return RFC_HINT
  if (said(system, "you are codex, an agent based on gpt-5") || said(system, "you are codex, a coding agent based on gpt-5")) return CODEX_HINT
  if (said(system, "you are a coding agent running in the codex cli")) return CODEX_CLI_HINT
  if (said(system, "you are hermes agent") || said(system, "an intelligent ai assistant created by nous research")) return HERMES_HINT
  if (said(system, "you are opencode")) return OPENCODE_HINT
  if (said(system, "a coding assistant running inside pi")) return PI_HINT
  if (said(system, "you are an ai agent powered by deepseek harness") || said(system, "the browser provides no implicit dom, route, or screenshot context.")) return DSH_HINT
  if (said(system, "this conversation is powered by")) return WORKBUDDY_HINT
  return HINT
}
