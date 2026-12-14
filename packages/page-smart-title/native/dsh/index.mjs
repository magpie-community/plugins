import { deriveTitle } from "../../title-policy.mjs";

export const name = "smart-title-dsh";
export const inject = ["sessionTitle", "sessions"];

function titleFor(messages, inherited, reply) {
  const last = messages.at(-1);
  const options = { userText: last.text, assistantText: reply, phase: reply ? "final" : "working" };
  let result = last.seq >= inherited ? deriveTitle(options) : null;
  const messageSeqs = [last.seq];
  // A follow-up such as “继续” needs a topic. A fork must not borrow its parent's topic.
  for (let i = messages.length - 2; !result && i >= 0 && messages[i].seq >= inherited; i--) {
    const previous = deriveTitle({ userText: messages[i].text });
    if (previous) {
      result = deriveTitle({ ...options, previous });
      messageSeqs.unshift(messages[i].seq);
    }
  }
  return { title: result?.title || "(进行中) 新会话", messageSeqs };
}

export function apply(ctx) {
  const turns = new WeakMap();
  const controller = new AbortController();
  ctx.effect(() => () => controller.abort());
  ctx.sessionTitle.register({
    id: name,
    automatic: "all-prompts",
    async generate({ session, messages, signal }) {
      signal.throwIfAborted();
      const turn = turns.get(session);
      const reply = turn?.done && turn.seq === messages.at(-1).seq ? turn.reply : "";
      return titleFor(messages, session.inheritedEventCount ?? 0, reply);
    },
  });

  ctx.on("session/event", (session, event) => {
    const { type, data } = event;
    if (type === "user/message" && data.source.kind === "user"
      && data.content.some(block => block.type === "text" && block.text.trim())) {
      turns.set(session, { seq: event.seq });
      return;
    }
    const turn = turns.get(session);
    if (!turn) return;
    if (type === "assistant/message") {
      turn.number = data.turn;
      turn.reply = data.message.content.filter(block => block.type === "text")
        .map(block => block.text).join("\n").slice(0, 12000);
    }
    if (type !== "turn/end") return;
    if (data.reason?.kind !== "completed" || data.turn !== turn.number || !turn.reply) {
      turns.delete(session);
      return;
    }
    turn.done = true;
    // DSH forbids nested log appends. Recheck the live object and user pin after dispatch.
    queueMicrotask(async () => {
      try {
        if (controller.signal.aborted || turns.get(session) !== turn || ctx.sessions.get(session.id) !== session) return;
        // refresh() is also the explicit unpin API, so never call it on a manually named chat.
        if (ctx.sessionTitle.get(session)?.source?.kind === "user") return;
        await ctx.sessionTitle.refresh(session, controller.signal);
      } catch {
        // A newer prompt, disposal or a manual rename can supersede this revision.
      } finally {
        if (turns.get(session) === turn) turns.delete(session);
      }
    });
  });
}
