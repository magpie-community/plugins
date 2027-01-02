// A tool's union may name $defs that are unions themselves. Six branches that
// each name the next $def, seven deep, are 280,000 of the last one, and 3 KB
// of such a schema held the plugin host, and every agent with it, for
// minutes. A $def is read once for each depth it is met at.
import { expect, test } from "bun:test"
import { _internal } from "./index.mjs"

// chain is $defs d0 … dn, where level(ref) makes each from a $ref to the next
const chain = (n, level, last) =>
  Object.fromEntries(Array.from({ length: n + 1 }, (_, i) => ["d" + i, i === n ? last : level({ $ref: "#/$defs/d" + (i + 1) })]))
const times = (n, f) => Array.from({ length: n }, (_, i) => f(i))

const last = { type: "object", properties: { z: { type: "string" } }, required: ["z"] }

// counted is schema s with every read of its `key` counted; reading it more
// than most times throws, so code that would go on for minutes ends
function counted(s, key, most) {
  const v = s[key]
  const seen = { reads: 0 }
  Object.defineProperty(s, key, {
    enumerable: true,
    configurable: true,
    get() {
      if (++seen.reads > most) throw new Error(`${key} read more than ${most} times`)
      return v
    },
  })
  return seen
}
const folded = (s) => {
  const b = { tools: [{ type: "function", function: { name: "f", parameters: s } }] }
  _internal.fitTools(b)
  return b.tools[0].function.parameters
}

for (const union of ["oneOf", "anyOf", "allOf"]) {
  test(`${union} of $defs that name each other is folded without going through each path`, () => {
    const end = structuredClone(last)
    const seen = counted(end, "properties", 2000)
    const got = folded({ [union]: times(6, () => ({ $ref: "#/$defs/d0" })), $defs: chain(5, (r) => ({ [union]: times(6, () => ({ ...r })) }), end) })
    expect(got.type).toBe("object")
    expect(got[union]).toBeUndefined()
    expect(got.properties).toEqual({ z: { type: "string" } })
    expect(got.required).toEqual(["z"])
    expect(seen.reads).toBeGreaterThan(0)
  })
}

test("a field many branches describe differently isn't compared with each of them again", () => {
  const first = { type: "string", description: "d0" }
  const seen = counted(first, "description", 200)
  const got = folded({ anyOf: times(1000, (i) => ({ type: "object", properties: { f: i ? { type: "string", description: "d" + i } : first }, required: ["f"] })) })
  expect(got.required).toEqual(["f"])
  expect(got.properties.f.anyOf ?? got.properties.f).toBeDefined()
  expect(seen.reads).toBeGreaterThan(0)
})
