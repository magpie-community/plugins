import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { catalog, chatCatalogOf, mcpToolsOf, SHAPE_REFUSED_HEADER } from "../tools.mjs"
import { decodeMessages } from "../messages-in.mjs"
import { NAME_ROOM, offered } from "../tool-names.mjs"

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/messages/${name}`, import.meta.url), "utf8"))
const AUTO = { type: "auto" }

const refusalOf = (fn) => {
  try {
    fn()
  } catch (error) {
    return { status: error.status, headers: error.headers ?? {} }
  }
  return null
}

const expectShape = (fn) => {
  expect(refusalOf(fn)).toEqual({ status: 400, headers: { [SHAPE_REFUSED_HEADER]: "1" } })
}

const expectBad = (fn) => {
  expect(refusalOf(fn)).toEqual({ status: 400, headers: {} })
}

const errorOf = (fn) => {
  try {
    fn()
  } catch (error) {
    return error
  }
  return null
}

const schema = (properties = { cmd: { type: "string" } }, required = ["cmd"]) => ({
  type: "object",
  properties,
  required,
})

const tool = (name = "exec_command", description = "Runs a command.") => ({
  name,
  description,
  input_schema: schema(),
})

describe("Messages tools", () => {
  test("reads input_schema and maps the client's names to agy's", () => {
    const body = fixture("tools-first.json")
    const got = catalog(body.tools, body.tool_choice, true)
    expect(got.internal.map((entry) => entry.name)).toEqual(["exec_command", "apply_patch", "view_image"])
    expect(got.internal[0].schema.required).toEqual(["cmd"])
    expect(got.internal[1].schema.additionalProperties).toBe(false)
    expect(got.helper.map((entry) => entry.name)).toEqual(got.internal.map((entry) => entry.helperName))
    expect(got.helper.some((entry) => "client" in entry)).toBe(false)
    expect(got.helper[0].inputSchema).toBe(got.internal[0].schema)
    expect(got.nameMap.toHelper.get("apply_patch")).toBe("apply_patch")
    expect(got.nameMap.toWire.get("apply_patch")).toBe("apply_patch")
  })

  test("the helper catalog is the existing Chat catalog's offered shape", () => {
    const body = fixture("tools-first.json")
    const chatTools = body.tools.map((entry) => ({
      type: "function",
      function: { name: entry.name, description: entry.description, parameters: entry.input_schema },
    }))
    expect(catalog(body.tools, AUTO, true).helper).toEqual(offered(mcpToolsOf({ tools: chatTools })))
  })

  test("keeps schema cleanup, array items and agy's own toolSummary", () => {
    const got = catalog([{
      name: "read",
      description: "Read",
      input_schema: {
        type: "object",
        properties: {
          tags: { type: "array" },
          path: { type: ["string", "null"] },
          toolSummary: { type: "string" },
        },
        required: ["path", "toolSummary"],
      },
    }], AUTO, true)
    const cleaned = got.internal[0].schema
    expect(cleaned.type).toBe("object")
    expect(cleaned.required).toEqual(["path"])
    expect(cleaned.properties.tags.items).toBeDefined()
    expect(cleaned.properties.path.type).toEqual(["string", "null"])
  })

  test("a long name goes to agy short, and both ways of the map lead back", () => {
    const wire = "mcp__plugin_claude-code-home-assistant_home-assistant__ha_get_entity_state_history"
    const got = catalog([{ ...tool(wire), name: wire }], AUTO, true)
    const helper = got.internal[0].helperName
    expect(got.internal[0].name).toBe(wire)
    expect(helper).not.toBe(wire)
    expect(helper.length).toBeLessThanOrEqual(NAME_ROOM)
    expect(got.helper[0].name).toBe(helper)
    expect(got.nameMap.toHelper.get(wire)).toBe(helper)
    expect(got.nameMap.toWire.get(helper)).toBe(wire)
  })

  test("none registers no tool at all", () => {
    const body = fixture("tool-choice-none.json")
    const got = catalog(body.tools, body.tool_choice, true)
    expect(got.internal).toEqual([])
    expect(got.helper).toEqual([])
    expect(got.nameMap.toHelper.size).toBe(0)
    expect(got.nameMap.toWire.size).toBe(0)
    expect(catalog(body.tools, AUTO, true).policyKey).not.toBe(got.policyKey)
  })

  test("none still validates every tool before returning an empty catalog", () => {
    expectShape(() => catalog(fixture("hosted-tool.json").tools, { type: "none" }, true))
    expect(catalog([{ name: "read", description: "Read" }], { type: "none" }, true).internal).toEqual([])
    expect(catalog([{ type: "custom", name: "x", input_schema: schema() }], { type: "none" }, true).internal).toEqual([])
    expectBad(() => catalog([{ name: "a b", input_schema: schema() }], { type: "none" }, true))
    expectBad(() => catalog([tool("a"), tool("a")], { type: "none" }, true))
    expect(catalog([tool("a")], { type: "none" }, true).internal).toEqual([])
  })

  test("rawTools that is neither an array nor absent is a bad request", () => {
    expectBad(() => catalog("not-an-array", AUTO, true))
    expectBad(() => catalog({ tools: [tool()] }, AUTO, true))
    expectBad(() => catalog(42, AUTO, true))
    expect(catalog(undefined, AUTO, true).internal).toEqual([])
    expect(catalog(null, AUTO, true).internal).toEqual([])
  })

  test("custom and schemaless tools are client tools; unsupported hosted tools are shape refusals", () => {
    const custom = catalog([{ type: "custom", name: "patch", input_schema: schema() }], AUTO, true)
    expect(custom.internal.map((entry) => entry.name)).toEqual(["patch"])
    expect(custom.internal[0].schema.required).toEqual(["cmd"])

    const missing = catalog([{ name: "read", description: "Read" }], AUTO, true)
    expect(missing.internal.map((entry) => entry.name)).toEqual(["read"])
    expect(missing.internal[0].schema).toEqual({ type: "object", properties: {}, additionalProperties: true })
    expect(catalog([{ name: "read", input_schema: null }], AUTO, true).internal[0].schema)
      .toEqual({ type: "object", properties: {}, additionalProperties: true })

    expectShape(() => catalog(fixture("hosted-tool.json").tools, AUTO, true))
    expectShape(() => catalog([{ type: "namespace", name: "ns", input_schema: schema() }], AUTO, true))
  })

  test("Anthropic-defined client tools are added without a client input_schema", () => {
    const got = catalog([
      { type: "bash_20250124", name: "bash" },
      { type: "memory_20250818", name: "memory" },
    ], AUTO, true)
    expect(got.internal.map((entry) => entry.name)).toEqual(["bash", "memory"])
    expect(got.internal[0].schema.properties.command.type).toBe("string")
    expect(got.internal[0].schema.properties.restart.type).toBe("boolean")
    expect(got.internal[1].schema.properties.command.enum)
      .toEqual(["view", "create", "str_replace", "insert", "delete", "rename"])
    expect(got.helper[0].inputSchema).toBe(got.internal[0].schema)
  })

  test("text_editor versions keep their documented schema through catalog and round-trip the selected name", () => {
    const cases = [
      ["text_editor_20241022", "str_replace_editor"],
      ["text_editor_20250124", "str_replace_editor"],
      ["text_editor_20250429", "str_replace_based_edit_tool"],
      ["text_editor_20250728", "str_replace_based_edit_tool"],
    ]
    for (const [type, name] of cases) {
      const got = catalog([{ type, name }, tool("exec_command")], { type: "tool", name }, true)
      expect(got.internal.map((entry) => entry.name)).toEqual([name])
      const schema = got.internal[0].schema
      expect(schema.required).toEqual(["command", "path"])
      expect(schema.properties.command.enum).toEqual(["view", "str_replace", "create", "insert"])
      expect(schema.properties.view_range).toEqual({
        type: "array",
        items: { type: "integer" },
        minItems: 2,
        maxItems: 2,
        description:
          "Optional for view: two 1-indexed line numbers. -1 as the end line means read to the end of the file.",
      })
      expect(schema.properties.insert_line).toEqual({
        type: "integer",
        description:
          "The line number after which to insert the text; 0 inserts at the beginning. Required when command is insert.",
      })
      expect(got.nameMap.toHelper.size).toBe(1)
      expect(got.nameMap.toHelper.get(name)).toBe(name)
      expect(got.nameMap.toWire.get(name)).toBe(name)
    }
  })

  test("undocumented bash, text_editor and memory versions are shape refusals", () => {
    for (const type of [
      "bash",
      "bash_20990101",
      "text_editor",
      "text_editor_20990101",
      "memory",
      "memory_20990101",
    ]) {
      expectShape(() => catalog([{ type, name: "tool" }], AUTO, true))
    }
  })

  test("tool_choice any keeps every tool and carries forced; tool keeps only the named one", () => {
    const base = [tool("exec_command"), tool("view_image")]
    const any = catalog(base, { type: "any" }, true)
    expect(any.internal.map((entry) => entry.name)).toEqual(["exec_command", "view_image"])
    expect(any.forced).toEqual({ mode: "any" })
    expect(any.policyKey).not.toBe(catalog(base, AUTO, true).policyKey)

    const named = catalog(base, { type: "tool", name: "view_image" }, true)
    expect(named.internal.map((entry) => entry.name)).toEqual(["view_image"])
    expect(named.helper.map((entry) => entry.name)).toEqual(["view_image"])
    expect(named.nameMap.toHelper.has("exec_command")).toBe(false)
    expect(named.forced).toEqual({ mode: "tool", name: "view_image" })
    expect(named.policyKey).not.toBe(catalog([base[1]], AUTO, true).policyKey)
    expectBad(() => catalog(base, { type: "tool", name: "missing_tool" }, true))
  })

  test("tool_choice any needs a declared tool, unless only a hosted web_fetch is declared", () => {
    for (const tools of [undefined, null, []]) {
      expectBad(() => catalog(tools, { type: "any" }, true))
    }
    const error = errorOf(() => catalog(undefined, { type: "any" }, true))
    expect(error.status).toBe(400)
    expect(error.message).toBe("tool_choice any requires at least one declared tool")

    const hosted = catalog([{ type: "web_fetch_20250910", name: "web_fetch" }], {
      type: "any",
    }, true, { hostedFetch: true })
    expect(hosted.internal).toEqual([])
    expect(hosted.forced).toEqual({ mode: "any" })
    expect(hosted.hostedFetchDeclared).toBe(true)
  })

  test("a declared hosted web_fetch is removed only when the native option is on", () => {
    const tools = [
      tool("exec_command"),
      { type: "web_fetch_20250910", name: "web_fetch" },
    ]
    expectShape(() => catalog(tools, AUTO, true, { hostedFetch: false }))
    expectShape(() => catalog(tools, AUTO, true))

    const on = catalog(tools, AUTO, true, { hostedFetch: true })
    expect(on.internal.map((entry) => entry.name)).toEqual(["exec_command"])
    expect(on.helper.map((entry) => entry.name)).toEqual(["exec_command"])
    expect(on.hostedFetchDeclared).toBe(true)

    const undeclared = catalog([tool("exec_command")], AUTO, true, { hostedFetch: true })
    expect(undeclared.hostedFetchDeclared).toBe(false)

    const narrowed = catalog(tools, { type: "tool", name: "exec_command" }, true, { hostedFetch: true })
    expect(narrowed.internal.map((entry) => entry.name)).toEqual(["exec_command"])
    expect(narrowed.forced).toEqual({ mode: "tool", name: "exec_command" })
    expect(narrowed.hostedFetchDeclared).toBe(true)

    const fetchOnly = catalog([{ type: "web_fetch_20250910", name: "web_fetch" }], {
      type: "tool",
      name: "web_fetch",
    }, true, { hostedFetch: true })
    expect(fetchOnly.internal).toEqual([])
    expect(fetchOnly.forced).toEqual({ mode: "tool", name: "web_fetch" })
    expect(fetchOnly.hostedFetchDeclared).toBe(true)
  })

  test("hosted web fetch types are strict and must not carry an input_schema", () => {
    for (const type of ["web_fetch", "web_fetch_latest", "web_fetch_20250910"]) {
      const got = catalog([{ type, name: "web_fetch" }], AUTO, true, { hostedFetch: true })
      expect(got.internal).toEqual([])
      expect(got.hostedFetchDeclared).toBe(true)
    }
    for (const entry of [
      { type: "web_fetch_2025091", name: "web_fetch" },
      { type: "web_fetch_foo", name: "web_fetch" },
      { type: "web_fetching", name: "web_fetch" },
      { type: "web_fetch_20250910", name: "web_fetch", input_schema: {} },
    ]) {
      expectShape(() => catalog([entry], AUTO, true, { hostedFetch: true }))
    }
  })

  test("web_search, code_execution, computer and unknown types stay shape refusals", () => {
    for (const type of [
      "web_search_20250305",
      "code_execution_20250522",
      "computer_20250124",
      "something_else_20260101",
    ]) {
      expectShape(() => catalog([{ type, name: "hosted" }], AUTO, true, { hostedFetch: true }))
    }
  })

  test("bad names, duplicates and schemas are plain bad requests", () => {
    expectBad(() => catalog([{ description: "no name", input_schema: schema() }], AUTO, true))
    expectBad(() => catalog([{ name: "a b", input_schema: schema() }], AUTO, true))
    expectBad(() => catalog([tool("a"), tool("a")], AUTO, true))
    expectBad(() => catalog([{ name: "a", input_schema: [] }], AUTO, true))
    expectBad(() => catalog([tool()], { type: "sometimes" }, true))
    expectBad(() => catalog([tool()], { type: "tool" }, true))
  })

  test("the tool catalog is validated before a tool choice is narrowed", () => {
    expectBad(() => catalog([{ name: "a b", input_schema: schema() }], { type: "any" }, true))
    expectBad(() => catalog([tool("exec_command")], { type: "tool", name: "missing_tool" }, true))
    expectBad(() => catalog([{ name: "a b", input_schema: schema() }], { type: "tool", name: "missing_tool" }, true))
    expectShape(() => catalog([{ type: "web_search_20250305", name: "web_search" }], { type: "any" }, true))
    expect(catalog([tool("exec_command")], { type: "tool", name: "exec_command" }, true).forced)
      .toEqual({ mode: "tool", name: "exec_command" })
    expect(catalog([tool("exec_command")], { type: "any" }, true).forced).toEqual({ mode: "any" })
  })

  test("policyKey changes with the tool set, schema, choice and parallel, not JSON key order", () => {
    const base = [tool("exec_command"), tool("view_image")]
    const key = (tools = base, choice = AUTO, parallel = true) => catalog(tools, choice, parallel).policyKey
    const reordered = [{
      name: "exec_command",
      description: "Runs a command.",
      input_schema: { required: ["cmd"], properties: { cmd: { type: "string" } }, type: "object" },
    }, base[1]]
    expect(key(reordered)).toBe(key())
    expect(key([...base].reverse())).toBe(key())
    expect(key([base[0]])).not.toBe(key())
    expect(key([tool("exec_command", "Changed."), base[1]])).not.toBe(key())
    expect(key([tool("exec_command"), { ...base[1], input_schema: schema({ path: { type: "string" } }, ["path"]) }])).not.toBe(key())
    expect(key(base, { type: "none" })).not.toBe(key())
    expect(key(base, AUTO, false)).not.toBe(key())

    const serialA = { type: "auto", disable_parallel_tool_use: true }
    const serialB = { disable_parallel_tool_use: true, type: "auto" }
    expect(key(base, serialA, true)).toBe(key(base, serialB, true))
    expect(key(base, serialA, true)).toBe(key(base, serialA, false))
    expect(key(base, serialA, true)).not.toBe(key())

    const serial = fixture("tool-choice-serial.json")
    expect(catalog(serial.tools, serial.tool_choice, true).policyKey)
      .toBe(catalog(serial.tools, serial.tool_choice, false).policyKey)
  })

  test("a raw choice and decoded controls give the same policyKey", () => {
    const base = [tool("exec_command"), tool("view_image")]
    const raw = catalog(base, { type: "auto", disable_parallel_tool_use: true }, true).policyKey
    const decoded = decodeMessages({
      model: "gemini-4-hydrogen",
      tools: base,
      tool_choice: { type: "auto", disable_parallel_tool_use: true },
      messages: [{ role: "user", content: "hi" }],
    })
    expect(decoded.controls.parallel).toBe(false)
    expect(decoded.controls.toolChoice).toEqual({ type: "auto" })
    expect(catalog(decoded.tools, decoded.controls.toolChoice, decoded.controls.parallel).policyKey).toBe(raw)
    expect(catalog(base, { type: "auto" }, false).policyKey).toBe(raw)
    expect(catalog(base, { type: "auto" }, true).policyKey).not.toBe(raw)

    const none = decodeMessages({
      model: "gemini-4-hydrogen",
      tools: base,
      tool_choice: { type: "none" },
      messages: [{ role: "user", content: "hi" }],
    })
    expect(catalog(none.tools, none.controls.toolChoice, none.controls.parallel).policyKey)
      .toBe(catalog(base, { type: "none" }, true).policyKey)
  })

  test("apply_patch input survives nameMap and the wire JSON byte for byte", () => {
    const wireName = "mcp__plugin_claude-code-home-assistant_home-assistant__ha_apply_patch"
    const got = catalog([{
      name: wireName,
      description: "Edit files with a patch.",
      input_schema: {
        type: "object",
        properties: { input: { type: "string" } },
        required: ["input"],
        additionalProperties: false,
      },
    }], AUTO, true)
    const unit = "+中文🚀\u200B\t  \r\n"
    const filler = unit.repeat(Math.floor((100 * 1024) / Buffer.byteLength(unit, "utf8")))
    const patch = [
      "*** Begin Patch\r\n",
      "*** Update File: 路径/notes.txt\r\n",
      "@@\r\n",
      "-old line  \r\n",
      "+new line\t\r\n",
      filler,
      "\r\n*** End Patch\n",
    ].join("")
    expect(Buffer.byteLength(patch, "utf8")).toBeGreaterThanOrEqual(100 * 1024)
    const helperCall = { id: "call_1", name: got.helper[0].name, arguments: { input: patch } }

    // index.mjs's clientCall restores the outer name and leaves arguments as
    // they are; Messages-out turns that into a tool_use with an object input.
    const clientCall = (call) => ({ ...call, name: got.nameMap.toWire.get(call.name) ?? call.name })
    const toolUse = (call) => ({ type: "tool_use", id: call.id, name: call.name, input: call.arguments })
    const wire = JSON.parse(JSON.stringify(toolUse(clientCall(helperCall))))

    expect(wire.name).toBe(wireName)
    expect(wire.input.input).toBe(patch)
    expect(wire.input.input).toContain("中文🚀\u200B\t  ")
    expect(wire.input.input).toContain("路径/notes.txt")
    expect(Buffer.from(wire.input.input, "utf8").equals(Buffer.from(patch, "utf8"))).toBe(true)
  })

  test("an over-budget fitTools leaves apply_patch's input schema unchanged", () => {
    const patchTool = {
      name: "apply_patch",
      description: "Edit files with a patch.",
      input_schema: {
        type: "object",
        properties: { input: { type: "string", description: "The patch " + "y".repeat(500) } },
        required: ["input"],
        additionalProperties: false,
      },
    }
    const many = [patchTool, ...Array.from({ length: 30 }, (_, i) => tool(`extra_${i}`, "D".repeat(3000)))]
    const alone = catalog([patchTool], AUTO, true).internal[0].schema
    const got = catalog(many, AUTO, true)
    const applyPatch = got.internal.find((entry) => entry.name === "apply_patch")
    expect(applyPatch.schema).toEqual(alone)
    expect(applyPatch.schema.properties.input.description).toBe("The patch " + "y".repeat(500))
    expect(got.internal.some((entry) => entry.name.startsWith("extra_") && entry.description.length < 3000)).toBe(true)
  })
})

describe("Chat tool policy", () => {
  const fn = (name) => ({ type: "function", function: { name } })

  test("an empty Chat toolbox still parses tool_choice and rejects an undeclared name or required", () => {
    expect(chatCatalogOf({})).toEqual({ tools: [], forced: null })
    expect(chatCatalogOf({ tools: [], tool_choice: "auto" })).toEqual({ tools: [], forced: null })
    expect(chatCatalogOf({ tools: [], tool_choice: "none" })).toEqual({ tools: [], forced: null })
    expect(chatCatalogOf({ tools: [], tool_choice: { type: "none" } })).toEqual({ tools: [], forced: null })
    expectBad(() => chatCatalogOf({ tools: [], tool_choice: { type: "function", function: { name: "a" } } }))
    expectBad(() => chatCatalogOf({ tool_choice: { type: "function", function: { name: "a" } } }))
    expectBad(() => chatCatalogOf({ tools: [], tool_choice: "required" }))
    expectBad(() => chatCatalogOf({ tool_choice: "required" }))
    expectBad(() => chatCatalogOf({ tools: [], tool_choice: { type: "sometimes" } }))
    expectBad(() => chatCatalogOf({ tools: [], tool_choice: "sometimes" }))

    const missing = errorOf(() => chatCatalogOf({
      tools: [],
      tool_choice: { type: "function", function: { name: "a" } },
    }))
    expect(missing.message).toBe("tool_choice names a, which the request doesn't declare")
    const required = errorOf(() => chatCatalogOf({ tools: [], tool_choice: "required" }))
    expect(required.message).toBe("tool_choice required requires at least one declared tool")
  })

  test("Chat tool_choice none validates every tool before returning an empty catalog", () => {
    expect(chatCatalogOf({ tools: [fn("a")], tool_choice: "none" })).toEqual({ tools: [], forced: null })
    expectBad(() => chatCatalogOf({ tools: [fn("a b")], tool_choice: "none" }))
    expectBad(() => chatCatalogOf({ tools: [fn("a"), fn("a")], tool_choice: "none" }))
    expectShape(() => chatCatalogOf({ tools: [{ type: "web_search" }], tool_choice: "none" }))
    expectBad(() => chatCatalogOf({
      tools: [{ type: "function", function: { name: "a", parameters: [] } }],
      tool_choice: "none",
    }))
  })

  test("an object tool_choice with an unknown type is a bad request", () => {
    expectBad(() => chatCatalogOf({ tools: [fn("a")], tool_choice: { type: "sometimes" } }))
    expectBad(() => chatCatalogOf({ tools: [fn("a")], tool_choice: { type: "any" } }))
  })

  test("tool_choice required keeps every tool and asks for any tool", () => {
    const got = chatCatalogOf({ tools: [fn("a"), fn("b")], tool_choice: "required" })
    expect(got.tools.map((entry) => entry.name)).toEqual(["a", "b"])
    expect(got.forced).toEqual({ mode: "any" })
    expect(mcpToolsOf({ tools: [fn("a"), fn("b")], tool_choice: "required" }).map((entry) => entry.name))
      .toEqual(["a", "b"])
  })

  test("a named function leaves only that tool and carries forced", () => {
    const got = chatCatalogOf({
      tools: [fn("a"), fn("b")],
      tool_choice: { type: "function", function: { name: "b" } },
    })
    expect(got.tools.map((entry) => entry.name)).toEqual(["b"])
    expect(got.forced).toEqual({ mode: "tool", name: "b" })
    expectBad(() => chatCatalogOf({
      tools: [fn("a")],
      tool_choice: { type: "function", function: { name: "missing" } },
    }))
  })

  test("auto and none carry no force", () => {
    expect(chatCatalogOf({ tools: [fn("a")], tool_choice: "auto" }).forced).toBeNull()
    expect(chatCatalogOf({ tools: [fn("a")], tool_choice: "none" })).toEqual({ tools: [], forced: null })
  })
})
