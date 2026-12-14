import { deriveTitle } from "../../title-policy.mjs";

// Claude Code starts a new process for each event. Only persist a redacted
// short topic and the names we actually supplied, never the transcript.
export async function updateClaude(input, sdk, store) {
  const { hook_event_name: event, session_id: id, cwd } = input;
  if (input.agent_id || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id) || !cwd) return;
  if (event !== "UserPromptSubmit" && event !== "Stop") return;
  const state = await store.read(id);
  if (state?.manual) return;
  const options = { dir: cwd };
  const info = await sdk.getSessionInfo(id, options);
  if (info && info.sessionId !== id) return;
  const current = info?.customTitle || input.session_title;
  if (current && current !== state?.last?.title && current !== state?.working?.title) {
    await store.write(id, { manual: true });
    return;
  }
  if (event === "UserPromptSubmit") {
    if (input.source && !["user", "sdk"].includes(input.source)) return;
    const working = deriveTitle({ userText: input.prompt, previous: state?.last });
    if (!working) return;
    await store.write(id, { last: state?.last, working });
    return { hookSpecificOutput: { hookEventName: event, sessionTitle: working.title } };
  }
  if (!info || !state?.working || !input.last_assistant_message) return;
  const last = deriveTitle({ userText: state.working.status === "已完成" ? "验证通过" : "继续", previous: state.working,
    assistantText: input.last_assistant_message, phase: input.background_tasks?.length ? "working" : "final" });
  if (!last) return;
  const check = await sdk.getSessionInfo(id, options);
  if (check?.sessionId !== id || check.customTitle !== info.customTitle) return;
  if (last.title !== check.customTitle) await sdk.renameSession(id, last.title, options);
  if ((await sdk.getSessionInfo(id, options))?.customTitle === last.title) {
    await store.write(id, { last });
  }
}
