// Synthetic host-template fixtures; no user data or network requests.
export const auxiliaryPrompts = [
  "Here is the first message of the conversation:\n\nFix the build.\n\nReply with only the title.",
  "Here is the first message of the conversation:\n\nFix the build.\n\nReply with only the title. Do not include quotes or markdown.",
  "Here is the first message of the conversation:\n\n" + "context ".repeat(100) + "\nReply with only the title.",
  "Provide a detailed prompt for continuing our conversation above.\nFocus on information that would be helpful for continuing the conversation, including which files we are working on.\nThe summary that you write will be used so that another agent can read it and continue the work.",
  "Your task is to create a detailed summary of the conversation so far, paying close attention to the user's explicit requests and your previous actions.\nThis summary should capture technical details, code patterns, and architectural decisions essential for continuing development work without losing context.",
  "Provide a detailed summary of our conversation so far, paying close attention to the user's explicit requests and your previous actions.\nCapture what is needed for continuing development work without losing context.",
  "You are performing a CONTEXT CHECKPOINT COMPACTION.\nCreate a handoff summary for another LLM that will resume the task.\nInclude progress, constraints and next steps.",
  '<background-result kind="shell" task-id="offline">Command finished: ok</background-result>',
  '<task-notification task-id="offline"><status>completed</status></task-notification>',
  '<system-reminder kind="todo">Dynamic host state</system-reminder>',
  '<system-reminder kind="todo">Unclosed internal notification',
  "Generate a session title. Here is the first message of the conversation: Fix the build. Reply with only the title.",
]

export const realUserPrompts = [
  "请总结这段对话，并给文章起个标题。",
  "Please summarize our conversation and suggest a title.",
  "Explain this template: Reply with only the title.",
  'The log says "You are performing a CONTEXT CHECKPOINT COMPACTION." Please explain.',
  "Here is the first message of the conversation: help me fix the build.",
  "Reply with only the title.",
  "Provide a detailed prompt for continuing our conversation above. I am writing a tutorial about this sentence.",
  "You are performing a CONTEXT CHECKPOINT COMPACTION. Explain what this phrase means.",
]

export const auxiliaryPreviews = [
  "Title Generation", "Title Generation", "Title Generation",
  "Context Compaction", "Context Compaction", "Context Compaction", "Context Compaction",
  "Background Shell Result", "", "", "", "Title Generation",
]

// Same user intent in the representations seen across host/tool steps.
export function dynamicTurnMessages(step) {
  const reminder = `<system-reminder>clock ${step}</system-reminder>`
  const contents = [
    "write a file",
    `write ${reminder} a file`,
    [{ type: "text", text: reminder }, { type: "text", text: "write a file", providerOptions: { host: { step } } }, { type: "text", text: "" }],
    [{ type: "text", text: "write " }, { type: "text", text: reminder }, { type: "text", text: "a " }, { type: "text", text: "file" }],
    `write <system-reminder>outer ${reminder} tail</system-reminder> a file`,
    [{ type: "text", text: "\t" }, { type: "input_text", content: `write a file\n${reminder}`, cache_control: { ttl: step } }],
  ]
  const history = []
  for (let i = 0; i < step; i++) history.push(
    { role: "assistant", content: null, tool_calls: [{ id: `call${i}`, type: "function", function: { name: "read_file", arguments: JSON.stringify({ path: `${i}.txt` }) } }], providerOptions: { host: { step } } },
    { role: "tool", tool_call_id: `call${i}`, content: `result${i}` },
    { role: "user", content: [{ type: "text", text: `<system-reminder>tool ${i}, state ${step}</system-reminder>` }] },
  )
  return [
    { role: "system", content: `environment/todo ${step}` },
    { role: "user", content: contents[step], cache_control: { ttl: step }, providerOptions: { host: { step, cache_control: { ttl: step } } }, provider_options: { request: step } },
    ...history,
    { role: "system", content: `injected environment ${step}` },
  ]
}
