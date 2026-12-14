// This extension runs in Pi, never in the gateway. The native session manager
// supplies the active session, including on /resume and /new.
import { deriveTitle } from "../title-policy.mjs";

const marker = "magpie.smart-title.v1";

function text(message) {
  if (typeof message.content === "string") return message.content;
  return Array.isArray(message.content) ? message.content
    .filter(part => part.type === "text" && typeof part.text === "string")
    .map(part => part.text).join("\n") : "";
}

export default function smartTitle(pi) {
  let session, previous, manual;
  pi.on("session_start", (_, ctx) => {
    const manager = ctx.sessionManager;
    session = manager.getSessionId();
    const entries = manager.getEntries();
    const last = entries.findLast(entry => entry.type === "custom" && entry.customType === marker);
    previous = last?.data?.session === session ? last.data : null;
    manual = previous ? pi.getSessionName() !== previous.title :
      Boolean(pi.getSessionName() || entries.some(entry => entry.type === "session_info"));
  });

  pi.on("agent_settled", (event, ctx) => {
    const manager = ctx.sessionManager;
    if (!session || session !== manager.getSessionId() || manual || event.aborted) return;
    if ((pi.getSessionName() || "") !== (previous?.title || "")) {
      manual = true;
      return;
    }
    // Only visit this completed turn, even in long or branched sessions.
    let id = manager.getLeafId(), reply;
    while (id) {
      const entry = manager.getEntry(id);
      if (!entry || entry.id === previous?.turn) return;
      id = entry.parentId;
      if (entry.type !== "message") continue;
      const message = entry.message;
      if (!reply && message.role === "assistant") {
        if (message.stopReason !== "stop") return;
        reply = entry;
      }
      if (message.role !== "user") continue;
      if (!reply || !text(reply.message).trim()) return;
      const next = deriveTitle({ userText: text(message), assistantText: text(reply.message), previous });
      if (!next || next.title === previous?.title) return;
      pi.setSessionName(next.title);
      if (pi.getSessionName() !== next.title) return;
      previous = { session, turn: reply.id, ...next };
      pi.appendEntry(marker, previous);
      return;
    }
  });
}
