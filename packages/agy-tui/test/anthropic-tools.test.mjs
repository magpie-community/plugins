import { describe, expect, test } from "bun:test"
import { anthropicDefinedTool } from "../anthropic-tools.mjs"

// Official Anthropic documentation checked 2026-12-07:
// https://platform.claude.com/docs/en/agents-and-tools/tool-use/bash-tool
// https://platform.claude.com/docs/en/agents-and-tools/tool-use/text-editor-tool
// https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool
// https://platform.claude.com/docs/en/api/messages
// https://platform.claude.com/docs/en/api/beta/messages

const BASH_DESCRIPTION =
  "Run a command in a persistent bash session owned by the application. " +
  "The client executes each call and returns stdout and stderr together. " +
  "`command` is required unless `restart` is true; `restart: true` starts a clean session."

const TEXT_EDITOR_DESCRIPTION =
  "View and modify text files. The client executes the view, create, str_replace, and insert commands."

const LEGACY_TEXT_EDITOR_NOTE =
  " The older undo_edit command is not offered because the current official documentation does not define its parameters."

const MEMORY_DESCRIPTION =
  "Store and retrieve information across conversations in the application's /memories directory. " +
  "The client executes the view, create, str_replace, insert, delete, and rename commands."

const bashSchema = {
  type: "object",
  properties: {
    command: {
      type: "string",
      description: "The bash command to run. Required unless restart is true.",
    },
    restart: {
      type: "boolean",
      description: "Set to true to restart the bash session. When true, command is not required.",
    },
  },
  required: [],
}

const textEditorSchema = {
  type: "object",
  properties: {
    command: {
      type: "string",
      enum: ["view", "str_replace", "create", "insert"],
      description: "The operation to perform.",
    },
    path: {
      type: "string",
      description: "The path of the file or directory.",
    },
    view_range: {
      type: "array",
      items: { type: "integer" },
      minItems: 2,
      maxItems: 2,
      description:
        "Optional for view: two 1-indexed line numbers. -1 as the end line means read to the end of the file.",
    },
    old_str: {
      type: "string",
      description: "The exact text to replace. Required when command is str_replace.",
    },
    new_str: {
      type: "string",
      description: "The replacement text. Required when command is str_replace.",
    },
    file_text: {
      type: "string",
      description: "The content to write to the new file. Required when command is create.",
    },
    insert_line: {
      type: "integer",
      description:
        "The line number after which to insert the text; 0 inserts at the beginning. Required when command is insert.",
    },
    insert_text: {
      type: "string",
      description: "The text to insert. Required when command is insert.",
    },
  },
  required: ["command", "path"],
}

const memorySchema = {
  type: "object",
  properties: {
    command: {
      type: "string",
      enum: ["view", "create", "str_replace", "insert", "delete", "rename"],
      description: "The memory operation to perform.",
    },
    path: {
      type: "string",
      description:
        "The path under /memories. Required when command is view, create, str_replace, insert, or delete.",
    },
    view_range: {
      type: "array",
      items: { type: "integer" },
      minItems: 2,
      maxItems: 2,
      description:
        "Optional for view: two 1-indexed line numbers. -1 as the end line means read to the end of the file.",
    },
    file_text: {
      type: "string",
      description: "The content to write to the new file. Required when command is create.",
    },
    old_str: {
      type: "string",
      description: "The exact text to replace. Required when command is str_replace.",
    },
    new_str: {
      type: "string",
      description:
        "The replacement text. Optional when command is str_replace; when omitted, old_str is deleted.",
    },
    insert_line: {
      type: "integer",
      description:
        "The line number after which to insert the text; 0 inserts at the beginning. Required when command is insert.",
    },
    insert_text: {
      type: "string",
      description: "The text to insert. Required when command is insert.",
    },
    old_path: {
      type: "string",
      description: "The current path of the file or directory. Required when command is rename.",
    },
    new_path: {
      type: "string",
      description: "The destination path. Required when command is rename.",
    },
  },
  required: ["command"],
}

const textEditor = (type, { legacy = false, name = "str_replace_editor" } = {}) => ({
  name,
  description: TEXT_EDITOR_DESCRIPTION + (legacy ? LEGACY_TEXT_EDITOR_NOTE : ""),
  input_schema: textEditorSchema,
  definedType: type,
})

describe("Anthropic-defined client tools", () => {
  test("bash_20241022 uses the documented bash inputs", () => {
    expect(anthropicDefinedTool({ type: "bash_20241022", name: "bash" })).toEqual({
      name: "bash",
      description: BASH_DESCRIPTION,
      input_schema: bashSchema,
      definedType: "bash_20241022",
    })
  })

  test("bash_20250124 uses the documented bash inputs", () => {
    expect(anthropicDefinedTool({ type: "bash_20250124", name: "bash" })).toEqual({
      name: "bash",
      description: BASH_DESCRIPTION,
      input_schema: bashSchema,
      definedType: "bash_20250124",
    })
  })

  test("text_editor_20241022 is recognized with the four documented commands", () => {
    expect(anthropicDefinedTool({ type: "text_editor_20241022", name: "str_replace_editor" }))
      .toEqual(textEditor("text_editor_20241022", { legacy: true }))
  })

  test("text_editor_20250124 is recognized with the four documented commands", () => {
    expect(anthropicDefinedTool({ type: "text_editor_20250124", name: "str_replace_editor" }))
      .toEqual(textEditor("text_editor_20250124", { legacy: true }))
  })

  test("text_editor_20250429 has no max_characters call input", () => {
    const got = anthropicDefinedTool({ type: "text_editor_20250429", name: "str_replace_based_edit_tool" })
    expect(got).toEqual(textEditor("text_editor_20250429", { name: "str_replace_based_edit_tool" }))
    expect(Object.hasOwn(got.input_schema.properties, "max_characters")).toBe(false)
  })

  test("text_editor_20250728 keeps max_characters as tool config, not a call input", () => {
    const got = anthropicDefinedTool({
      type: "text_editor_20250728",
      name: "str_replace_based_edit_tool",
      max_characters: 10_000,
    })
    expect(got).toEqual(textEditor("text_editor_20250728", { name: "str_replace_based_edit_tool" }))
    expect(Object.hasOwn(got.input_schema.properties, "max_characters")).toBe(false)
  })

  test("memory_20250818 uses all six documented memory commands", () => {
    expect(anthropicDefinedTool({ type: "memory_20250818", name: "memory" })).toEqual({
      name: "memory",
      description: MEMORY_DESCRIPTION,
      input_schema: memorySchema,
      definedType: "memory_20250818",
    })
  })

  test("unknown or undated types are not identified", () => {
    for (const type of [
      "bash",
      "bash_20990101",
      "text_editor",
      "text_editor_20990101",
      "memory",
      "memory_20990101",
      "computer_20250124",
      "web_fetch_20250910",
    ]) {
      expect(anthropicDefinedTool({ type, name: "tool" })).toBeNull()
    }
    expect(anthropicDefinedTool(null)).toBeNull()
    expect(anthropicDefinedTool([])).toBeNull()
  })

  test("the client's declared name is preserved", () => {
    expect(anthropicDefinedTool({ type: "bash_20250124", name: "my_bash" }).name).toBe("my_bash")
  })
})
