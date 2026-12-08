// Anthropic-defined client tools. The official API keeps these schema-less,
// so the schemas below are built from the documented input fields.
//
// Sources checked 2026-12-07:
// https://platform.claude.com/docs/en/agents-and-tools/tool-use/bash-tool
// https://platform.claude.com/docs/en/agents-and-tools/tool-use/text-editor-tool
// https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool
// https://platform.claude.com/docs/en/api/messages
// https://platform.claude.com/docs/en/api/beta/messages

const BASH_TYPES = new Set(["bash_20241022", "bash_20250124"])
const TEXT_EDITOR_TYPES = new Set([
  "text_editor_20241022",
  "text_editor_20250124",
  "text_editor_20250429",
  "text_editor_20250728",
])
const MEMORY_TYPES = new Set(["memory_20250818"])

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

function bashSchema() {
  return {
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
}

function textEditorSchema() {
  return {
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
}

function memorySchema() {
  return {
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
}

// anthropicDefinedTool identifies a documented Anthropic-defined client tool.
// The returned name is the name the client declared, as required by the
// plugin's wire-name mapping.
export function anthropicDefinedTool(tool) {
  if (!tool || typeof tool !== "object" || Array.isArray(tool)) return null
  const type = tool.type
  if (typeof type !== "string") return null

  if (BASH_TYPES.has(type)) {
    return {
      name: tool.name,
      description: BASH_DESCRIPTION,
      input_schema: bashSchema(),
      definedType: type,
    }
  }
  if (TEXT_EDITOR_TYPES.has(type)) {
    const legacy = type === "text_editor_20241022" || type === "text_editor_20250124"
    return {
      name: tool.name,
      description: TEXT_EDITOR_DESCRIPTION + (legacy ? LEGACY_TEXT_EDITOR_NOTE : ""),
      input_schema: textEditorSchema(),
      definedType: type,
    }
  }
  if (MEMORY_TYPES.has(type)) {
    return {
      name: tool.name,
      description: MEMORY_DESCRIPTION,
      input_schema: memorySchema(),
      definedType: type,
    }
  }
  return null
}
