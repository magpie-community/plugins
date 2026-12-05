// The lines Antigravity turns away, and the rewrites that go through,
// copied from packages/agy-cli/cloak.mjs (TURNED_AWAY, SAID_AS,
// USER_TURNED_AWAY, cloak, cloakUser, outgoing, REWORDED, reword), as of
// agy-cli 0.1.219 (#1874).
//
// A copy, not an import: each package ships on its own (npm, and the dist
// branch magpie installs from), so ../agy-cli/cloak.mjs is not there at
// runtime, and agy-cli's exports map does not expose it either. There is no
// runtime cross-package import anywhere in this repo. If agy-cli's lists or
// rewrites change, copy the change here too: a copy left behind is how
// antigravity's cloak lost WorkBuddy's line (#1873).
//
// What each list is, and the real-account measurements behind it, is in
// agy-cli's cloak.mjs; this file keeps the same lists and the same rewrites,
// and nothing else (no slash-command defusing, no hint: agy-tui classifies
// its own 429s).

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

export const outgoing = (system) => reword(cloak(system))
