// GeminiAgent tools plugin for Magpie: strict-background, zero-popup macOS Gemini.app
// Task Mode subagent tools exposed to every Magpie-connected agent via /mcp/magpie/tools.
import { PREPARE_POOL_DISABLED_RESULT, invokeBridge } from "./magpie_plugin/bridge.mjs"

const defineTool = (pluginCtx, name, description, args) => ({
  description,
  args,
  async execute(input, execCtx) {
    return await invokeBridge(name, input, execCtx, pluginCtx)
  },
})

export const GeminiAgentTools = async (ctx = {}, options = {}) => {
  const allowPreparePool = () =>
    options?.allowPreparePool === true || process.env.GEMINI_AGENT_ALLOW_PREPARE_POOL === "1"

  return {
    tool: {
      submit: defineTool(
        ctx,
        "submit",
        "Preferred async dispatch: submit a new Task Mode job to macOS Gemini.app (strict-background, zero-popup) managed by the local supervisor daemon and return task_id immediately. Use isolation='none' for read-only analysis (instruct no edits) and isolation='worktree' for isolated Git edits. Never place API keys, passwords, private keys, or secrets in brief_text. If code=13 with slot_status='no_slots', the folder is authorized and only needs one initial slot; if code=13 without slot_status, ask the user to authorize the folder in Gemini.app.",
        {
          type: "object",
          properties: {
            dir: { type: "string", description: "Absolute path to the target project directory." },
            brief_text: { type: "string", description: "Full task brief written to the out-of-band IPC file (never include credentials or secrets)." },
            timeout_minutes: { type: "number", description: "Total timeout in minutes (0.1..60, default 15)." },
            isolation: {
              type: "string",
              enum: ["none", "worktree"],
              description: "Use 'none' for read-only analysis or 'worktree' for isolated Git edits.",
            },
            allow_dirty_base: { type: "boolean", description: "Allow creating a worktree from HEAD when the main repo is dirty (default false)." },
            reserve_minutes: { type: "number", description: "Minutes to reserve the slot for follow-ups after completion (0..60, default 0)." },
            quality_gate: { type: "boolean", description: "Require the five-section quality check headings in result.md (default false)." },
          },
          required: ["dir", "brief_text"],
        },
      ),
      submit_followup: defineTool(
        ctx,
        "submit_followup",
        "Preferred async follow-up: continue an existing project conversation (conv_id) without cold-starting a new slot, returning task_id immediately. Never include secrets or credentials in text.",
        {
          type: "object",
          properties: {
            conv_id: { type: "string", description: "Existing conversation ID returned by an earlier task." },
            dir: { type: "string", description: "Absolute path to the target project directory." },
            text: { type: "string", description: "Follow-up task instructions (never include secrets)." },
            timeout_minutes: { type: "number", description: "Total timeout in minutes (0.1..60, default 15)." },
            reserve_minutes: { type: "number", description: "Minutes to reserve the slot after completion (0..60, default 0)." },
          },
          required: ["conv_id", "dir", "text"],
        },
      ),
      get_task: defineTool(
        ctx,
        "get_task",
        "Inspect a task's live state, leased conv_id, waiting_tool_name, and audit events. If state='waiting_approval', stop and ask the user to approve or reject waiting_tool_name in Gemini.app (do not retry or weaken manual approval).",
        {
          type: "object",
          properties: {
            task_id: { type: "string", description: "Task identifier returned by submit or submit_followup." },
          },
          required: ["task_id"],
        },
      ),
      get_result: defineTool(
        ctx,
        "get_result",
        "Read paginated immutable snapshot output (result.md) and optional Git worktree patch preview for a finished task. If truncated=true, continue reading using next_offset_chars.",
        {
          type: "object",
          properties: {
            task_id: { type: "string", description: "Task identifier." },
            offset_chars: { type: "integer", description: "Starting character offset (default 0)." },
            max_chars: { type: "integer", description: "Maximum characters per page (1..262144, default 32768)." },
            include_patch: { type: "boolean", description: "Include exported worktree patch preview when available (default false)." },
          },
          required: ["task_id"],
        },
      ),
      cancel: defineTool(
        ctx,
        "cancel",
        "Cancel a running task and attempt an orderly stop of its Gemini.app conversation; quarantines the slot if stop cannot be verified.",
        {
          type: "object",
          properties: {
            task_id: { type: "string", description: "Task identifier." },
          },
          required: ["task_id"],
        },
      ),
      capabilities: defineTool(
        ctx,
        "capabilities",
        "Read-only environment diagnostics: strict-background zero-popup policy, Accessibility permission, Gemini.app window/sidebar state, anti-abuse guardrails, and observer health.",
        {
          type: "object",
          properties: {},
        },
      ),
      prepare_pool: {
        description:
          "[Disabled by default; requires plugin option allowPreparePool=true] Explicitly initialize background conversation slot(s) for an already-authorized folder in Gemini.app by briefly opening its folder menu. Call ONLY after submit returns code=13 with slot_status='no_slots'.",
        args: {
          type: "object",
          properties: {
            dir: { type: "string", description: "Absolute path to the already-authorized project directory." },
            count: { type: "integer", description: "Number of background slots to initialize (1..4, default 1)." },
          },
          required: ["dir"],
        },
        async execute(input, execCtx) {
          if (!allowPreparePool()) {
            return { ...PREPARE_POOL_DISABLED_RESULT }
          }
          return await invokeBridge("prepare_pool", input, execCtx, ctx, { allowPreparePool: true })
        },
      },
      dispatch: defineTool(
        ctx,
        "dispatch",
        "Synchronous blocking wrapper: submit a new task and wait until terminal state. Prefer async submit + get_task + get_result for long tasks to avoid client/Magpie tool call timeouts. Never include secrets in brief_text.",
        {
          type: "object",
          properties: {
            dir: { type: "string", description: "Absolute path to the target project directory." },
            brief_text: { type: "string", description: "Full task brief (never include secrets)." },
            timeout: { type: "number", description: "Timeout in minutes (0.1..60, default 15)." },
            isolation: {
              type: "string",
              enum: ["none", "worktree"],
              description: "Use 'none' for read-only analysis or 'worktree' for isolated edits (default 'none').",
            },
          },
          required: ["dir", "brief_text"],
        },
      ),
      followup: defineTool(
        ctx,
        "followup",
        "Synchronous blocking follow-up in an existing conversation (conv_id). Prefer async submit_followup for long tasks to avoid tool call timeouts. Never include secrets in text.",
        {
          type: "object",
          properties: {
            conv_id: { type: "string", description: "Existing conversation ID." },
            dir: { type: "string", description: "Absolute path to the target project directory." },
            text: { type: "string", description: "Follow-up prompt text (never include secrets)." },
            timeout: { type: "number", description: "Timeout in minutes (0.1..60, default 15)." },
          },
          required: ["conv_id", "dir", "text"],
        },
      ),
      status: defineTool(
        ctx,
        "status",
        "List active (and optionally terminal) GeminiAgent tasks owned by the current calling agent.",
        {
          type: "object",
          properties: {
            all: { type: "boolean", description: "Include completed/failed historical tasks (default false)." },
          },
        },
      ),
    },
  }
}
