// Writes test/fixtures/messages/*.json: Messages request bodies as magpie sends them.
// Run from packages/agy-tui: node test/fixtures/make-fixtures.mjs. Expected outcomes are in INDEX.json.
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const here = path.dirname(fileURLToPath(import.meta.url))
const out = path.join(here, "messages")
fs.mkdirSync(out, { recursive: true })

const pdf = fs.readFileSync(path.join(here, "source.pdf")).toString("base64")
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
const patch = "*** Begin Patch\n*** Update File: notes.txt\n@@\n-alpha\n+beta  \n\n*** End Patch\n"

const system = [{ type: "text", text: "You are a coding agent.", cache_control: { type: "ephemeral" } }]
const tools = [
  {
    name: "exec_command",
    description: "Runs a command.",
    input_schema: { type: "object", properties: { cmd: { type: "string" }, yield_time_ms: { type: "number" } }, required: ["cmd"] },
  },
  {
    name: "apply_patch",
    description: "Edit files with a patch. Freeform grammar follows.\n...",
    input_schema: { type: "object", properties: { input: { type: "string" } }, required: ["input"], additionalProperties: false },
  },
  {
    name: "view_image",
    description: "View a local image.",
    input_schema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  },
]
const base = { model: "gemini-4-hydrogen", max_tokens: 32000 }
const user = (content) => ({ role: "user", content })
const assistant = (content) => ({ role: "assistant", content })
const pdfBlock = { type: "document", source: { type: "base64", media_type: "application/pdf", data: pdf } }

const F = {
  "text-stream": { ok: true, body: { ...base, stream: true, system, messages: [user([{ type: "text", text: "Say hi." }])] } },
  "text-json": { ok: true, body: { ...base, stream: false, system: "Plain string system.", messages: [user("Say hi.")] } },
  "text-nostream-flag": { ok: true, note: "stream absent = non-streaming", body: { ...base, messages: [user("Say hi.")] } },
  "tools-first": {
    ok: true,
    body: { ...base, stream: true, system, tools, tool_choice: { type: "auto" }, messages: [user([{ type: "text", text: "Change alpha to beta in notes.txt." }])] },
  },
  "tools-result": {
    ok: true,
    note: "pure tool_result continuation of tools-first",
    body: {
      ...base, stream: true, system, tools, tool_choice: { type: "auto" },
      messages: [
        user([{ type: "text", text: "Change alpha to beta in notes.txt." }]),
        assistant([{ type: "text", text: "Patching." }, { type: "tool_use", id: "call_1", name: "apply_patch", input: { input: patch } }, { type: "tool_use", id: "call_2", name: "exec_command", input: { cmd: "git diff", yield_time_ms: 1000 } }]),
        user([
          { type: "tool_result", tool_use_id: "call_2", content: "diff --git a/notes.txt b/notes.txt" },
          { type: "tool_result", tool_use_id: "call_1", content: [{ type: "text", text: "Success." }] },
        ]),
      ],
    },
  },
  "tools-result-error": {
    ok: true,
    body: {
      ...base, stream: false, system, tools,
      messages: [
        user("Run tests."),
        assistant([{ type: "tool_use", id: "call_9", name: "exec_command", input: { cmd: "npm test" } }]),
        user([{ type: "tool_result", tool_use_id: "call_9", is_error: true, content: "exit 1" }, { type: "text", text: "Fix it." }]),
      ],
    },
  },
  "image-in-tool-result": {
    ok: true,
    body: {
      ...base, stream: true, system, tools,
      messages: [
        user("Look at shot.png."),
        assistant([{ type: "tool_use", id: "call_v", name: "view_image", input: { path: "shot.png" } }]),
        user([{ type: "tool_result", tool_use_id: "call_v", content: [{ type: "text", text: "image:" }, { type: "image", source: { type: "base64", media_type: "image/png", data: png } }] }]),
      ],
    },
  },
  "image-interleaved": {
    ok: true,
    body: { ...base, stream: true, messages: [user([{ type: "text", text: "First" }, { type: "image", source: { type: "base64", media_type: "image/png", data: png } }, { type: "text", text: "then this." }])] },
  },
  "pdf-new-turn": {
    ok: true,
    note: "PDF in the latest user message: readable set = {this pdf}",
    body: { ...base, stream: true, system, tools, messages: [user([pdfBlock, { type: "text", text: "What is the pass phrase in the PDF?" }])] },
  },
  "pdf-history": {
    ok: true,
    note: "PDF only in history: identity only, readable set empty",
    body: {
      ...base, stream: true, system,
      messages: [user([pdfBlock, { type: "text", text: "Summarize." }]), assistant([{ type: "text", text: "It says ZEBRA-7341." }]), user("Thanks, and what colour?")],
    },
  },
  "thinking-history": {
    ok: true,
    body: {
      ...base, stream: true,
      messages: [user("Q1"), assistant([{ type: "thinking", thinking: "hmm", signature: "sig" }, { type: "redacted_thinking", data: "xx" }, { type: "text", text: "A1" }]), user("Q2")],
    },
  },
  "continue-tail": {
    ok: true,
    note: "trailing assistant messages to merge",
    body: { ...base, stream: true, messages: [user("Write a poem."), assistant([{ type: "thinking", thinking: "x", signature: "s" }, { type: "text", text: "Roses are" }]), assistant("red,")] },
  },
  "effort-output-config": { ok: true, body: { ...base, stream: true, output_config: { effort: "high" }, messages: [user("hi")] } },
  "thinking-disabled": { ok: true, body: { ...base, stream: true, thinking: { type: "disabled" }, output_config: { effort: "max" }, messages: [user("hi")] } },
  "tool-choice-none": { ok: true, body: { ...base, stream: true, tools, tool_choice: { type: "none" }, messages: [user("hi")] } },
  "tool-choice-any": { ok: true, note: "tool_choice any decodes; catalog narrows and forces", body: { ...base, stream: true, tools, tool_choice: { type: "any" }, messages: [user("hi")] } },
  "tool-choice-serial": { ok: true, body: { ...base, stream: true, tools, tool_choice: { type: "auto", disable_parallel_tool_use: true }, messages: [user("hi")] } },
  "text-document": {
    ok: true,
    body: { ...base, stream: true, messages: [user([{ type: "document", title: "a.txt", source: { type: "text", media_type: "text/plain", data: "plain text body" } }, { type: "text", text: "Read it." }])] },
  },
  "audio": { ok: false, status: 400, shape: true, body: { ...base, stream: true, messages: [user([{ type: "audio", source: { type: "base64", media_type: "audio/wav", data: "UklGRg==" } }])] } },
  "docx": {
    ok: true, note: "document bytes with a PK header are binary; office or a note decides later",
    body: { ...base, stream: true, messages: [user([{ type: "document", source: { type: "base64", media_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", data: "UEsDBA==" } }])] },
  },
  "image-url": { ok: true, note: "a URL attachment becomes a note; this route does not fetch URLs", body: { ...base, stream: true, messages: [user([{ type: "image", source: { type: "url", url: "https://example.com/a.png" } }])] } },
  "hosted-tool": { ok: true, note: "a typed hosted tool passes decode; catalog shape-refuses it", body: { ...base, stream: true, tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 5 }], messages: [user("hi")] } },
  "bad-role": { ok: false, status: 400, shape: false, body: { ...base, stream: true, messages: [{ role: "tool", content: "x" }] } },
  "bad-base64": { ok: false, status: 400, shape: false, body: { ...base, stream: true, messages: [user([{ type: "image", source: { type: "base64", media_type: "image/png", data: "@@not base64@@" } }])] } },
  "orphan-tool-result": { ok: false, status: 400, shape: false, body: { ...base, stream: true, tools, messages: [user([{ type: "tool_result", tool_use_id: "nope", content: "x" }])] } },
}

const index = {}
for (const [name, { body, ...expect }] of Object.entries(F)) {
  fs.writeFileSync(path.join(out, `${name}.json`), JSON.stringify(body, null, 2) + "\n")
  index[name] = expect
}
fs.writeFileSync(path.join(out, "INDEX.json"), JSON.stringify(index, null, 2) + "\n")
console.log(`${Object.keys(F).length} fixtures`)
