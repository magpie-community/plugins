// Names agy can offer the caller's tools under. agy gives the model each
// MCP tool as the function mcp_<server>_<name>, and a function's name is
// 64 characters at most, so a tool whose own name leaves no room for the
// prefix (Claude Code's plugin MCP tools, mcp__plugin_<plugin>_<server>__
// <tool>, run past it easily) is offered under a short name made from its
// own: its start, a hash of the whole name, and its end. The same tools
// always get the same short names (a turn's spare is keyed by its tools),
// two long names that share a start and an end still differ by the hash,
// and a call of the short name goes back to the client under its own.
import { createHash } from "node:crypto"

// The tool server's name, which agy puts before each tool's own
// (mcp_tools_<name>) and in its permission rule (mcp(tools/*)). It goes to
// Google with every tool, so it names nothing but tools, and it is short:
// a tool's own name has 54 characters of the 64 (it had 53 under
// "magpie", so no tool that fit then is renamed now). Conversations agy
// kept from before had their calls under LEGACY_MCP_SERVERS.
export const MCP_SERVER = "tools"
export const LEGACY_MCP_SERVERS = ["magpie"]
// a function name's longest, and what of it is left for the tool's own
export const FUNCTION_NAME_MAX = 64
export const NAME_ROOM = FUNCTION_NAME_MAX - `mcp_${MCP_SERVER}_`.length

// bareName is a function agy names mcp_<server>_<name> as the tool's own
// name, under this server's name or an older one's
const SERVER_PREFIX = new RegExp(`^mcp_(?:${[MCP_SERVER, ...LEGACY_MCP_SERVERS].map((s) => s.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&")).join("|")})_`)
export const bareName = (name) => String(name ?? "").replace(SERVER_PREFIX, "")

// shortName is name within room characters: name itself when it fits,
// else its start, a hash of it and its end, the hash grown until the short
// name is none of taken's.
export function shortName(name, room = NAME_ROOM, taken = new Set()) {
  if (name.length <= room) return name
  const hash = createHash("sha256").update(name).digest("hex")
  for (let n = 8; n <= 32; n += 4) {
    const left = room - n - 2
    const head = Math.floor(left / 3)
    const short = `${name.slice(0, head)}_${hash.slice(0, n)}_${name.slice(name.length - (left - head))}`
    if (!taken.has(short)) return short
  }
  throw new Error(`no short name for the tool ${name}`)
}

// clientNote is what a renamed tool's description starts with: the name
// the conversation knows it by, which the history's calls name.
export const clientNote = (name) => `The conversation calls this tool ${name}.`

// shortenTools gives each tool whose name is over room a short one, with
// `client`, its own name, beside it; the rest are as they were. A short
// name never takes the name of another tool of the list.
export function shortenTools(tools, room = NAME_ROOM) {
  const taken = new Set(tools.map((t) => t.name).filter((n) => n.length <= room))
  return tools.map((t) => {
    if (t.name.length <= room) return t
    const name = shortName(t.name, room, taken)
    taken.add(name)
    return { ...t, name, client: t.name }
  })
}

// noted is a renamed tool with clientNote at the start of its description,
// once: a description trimmed to fit agy's budget keeps its start, and one
// dropped whole gets the note back.
export function noted(tool) {
  if (!tool.client) return tool
  const note = clientNote(tool.client)
  const d = typeof tool.description === "string" ? tool.description : ""
  return d.startsWith(note) ? tool : { ...tool, description: d ? `${note} ${d}` : note }
}

// offered is the tools as agy's tool server and its config take them,
// without the client's own names
export const offered = (tools) => tools.map(({ client, ...t }) => t)

// clientNames is each renamed tool's short name to its own
export const clientNames = (tools) => new Map(tools.filter((t) => t.client).map((t) => [t.name, t.client]))
