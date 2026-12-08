import { createHash } from "node:crypto"

const sha = (text) => createHash("sha256").update(text).digest("hex")

function ordered(value) {
  if (Array.isArray(value)) return value.map(ordered)
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, ordered(value[key])]))
  }
  return value
}

function blockKey(block, assets) {
  switch (block.type) {
    case "text": return ["text", block.text]
    case "asset": {
      const asset = assets.get(block.ref)
      const title = asset.kind === "image" || asset.kind === "video" ? null : asset.title ?? null
      return ["asset", asset.kind, asset.mime, asset.sha256, title]
    }
    case "tool_use": return ["tool_use", block.id, block.name, ordered(block.input)]
    case "tool_result": return ["tool_result", block.toolUseId, block.isError, block.content.map((part) => blockKey(part, assets))]
    case "thinking": return null
    default: throw new TypeError("unknown decoded block type")
  }
}

export function identityKey(decoded, { scope = "", version = "m1", upTo = [decoded.turns.length, 0] } = {}) {
  const [endTurn, endBlock] = upTo
  if (!Number.isInteger(endTurn) || endTurn < 0 || endTurn > decoded.turns.length ||
    !Number.isInteger(endBlock) || endBlock < 0 || endBlock > (decoded.turns[endTurn]?.blocks.length ?? 0)) {
    throw new RangeError("identityKey: upTo is outside the decoded history")
  }
  const history = []
  for (const [index, turn] of decoded.turns.entries()) {
    if (index > endTurn || (index === endTurn && endBlock === 0)) break
    const prefix = index === endTurn ? turn.blocks.slice(0, endBlock) : turn.blocks
    const blocks = prefix.map((block) => blockKey(block, decoded.assets)).filter((key) => key !== null)
    history.push([turn.role, blocks])
  }
  return sha(JSON.stringify([version, scope, decoded.system, history]))
}

export function replyKey(visibleAssistantText) {
  return sha(visibleAssistantText.replace(/\s+/g, " ").trim())
}
