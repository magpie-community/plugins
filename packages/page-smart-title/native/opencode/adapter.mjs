import { resolve } from "node:path";
import { deriveTitle } from "../../title-policy.mjs";

function directoryKey(path) {
  if (typeof path !== "string" || !path) return null;
  const canonical = resolve(path);
  return process.platform === "win32" ? canonical.toLowerCase() : canonical;
}

function ownsLocation(session, location) {
  const directory = directoryKey(location.directory);
  return session && !session.parentID && !session.time?.archived &&
    session.projectID === location.project.id && directory &&
    directoryKey(session.location?.directory) === directory;
}

function ownsEventLocation(event, location) {
  if (!event.location) return !location.workspaceID;
  return event.location.workspaceID === location.workspaceID &&
    directoryKey(event.location.directory) === directoryKey(location.directory);
}

function textParts(parts) {
  return Array.isArray(parts) ? parts
    .filter((part) => part?.type === "text" && typeof part.text === "string")
    .map((part) => part.text).join("\n") : "";
}

function latestTurn(messages, completedAt) {
  const userIndex = messages.findLastIndex((message) => message.type === "user");
  if (userIndex < 0) return null;
  const user = messages[userIndex];
  const assistant = messages.slice(userIndex + 1)
    .findLast((message) => message.type === "assistant" && message.finish === "stop");
  if (!assistant || assistant.time?.created > completedAt || user.time?.created > completedAt) return null;
  const assistantText = textParts(assistant.content);
  if (!assistantText.trim()) return null;
  return { id: assistant.id, userText: user.text, assistantText };
}

export async function setupSmartTitle(ctx) {
  const controller = new AbortController();
  const maxTitleChars = ctx.options?.maxTitleChars;
  const key = (id) => `sessions/${id}`;

  const titleRegistration = await ctx.session.hook("title", async (event) => {
    try {
      const session = await ctx.session.get({ sessionID: event.sessionID });
      if (!ownsLocation(session, ctx.location) || session.revert || session.title || event.result !== undefined) return;
      const user = event.messages.findLast((message) => message.role === "user");
      const result = deriveTitle({
        userText: textParts(user?.content),
        phase: "working",
        maxTitleChars,
      });
      if (!result || controller.signal.aborted) return;
      await ctx.storage.set(key(event.sessionID), { last: result, turnID: null });
      event.result = result.title;
    } catch {
      console.warn("OpenCode Smart Title could not provide the initial session title.");
    }
  });

  async function refresh(event) {
    const sessionID = event.data?.sessionID;
    if (typeof sessionID !== "string" || !sessionID || !ownsEventLocation(event, ctx.location)) return;
    const session = await ctx.session.get({ sessionID });
    if (!ownsLocation(session, ctx.location) || session.revert) return;
    const storageKey = key(sessionID);
    const stored = await ctx.storage.get(storageKey);
    // If the server stopped after rename but before saving ownership, verify the
    // new title against the recorded write intent.
    const previous = stored?.pending && stored.pending.last.title === session.title
      ? stored.pending
      : stored;
    if (previous?.last ? previous.last.title !== session.title : session.title) return;

    const turn = latestTurn(await ctx.session.context({ sessionID }), event.created);
    if (!turn || turn.id === previous?.turnID) return;
    const result = deriveTitle({ ...turn, previous: previous?.last, maxTitleChars });
    if (!result) return;
    const next = { last: result, turnID: turn.id };
    if (session.title !== result.title) {
      await ctx.storage.set(storageKey, {
        last: previous?.last ?? null,
        turnID: previous?.turnID ?? null,
        pending: next,
      });
    }
    const current = await ctx.session.get({ sessionID });
    if (controller.signal.aborted || !ownsLocation(current, ctx.location) ||
      current.revert || current.title !== session.title ||
      current.time?.updated !== session.time?.updated) return;
    if (current.title !== result.title) {
      await ctx.session.update({ sessionID, title: result.title });
    }
    await ctx.storage.set(storageKey, next);
  }

  async function consumeEvents() {
    const events = ctx.event.subscribe({
      types: ["session.execution.succeeded", "session.deleted"],
      signal: controller.signal,
    });
    for await (const event of events) {
      if (controller.signal.aborted) break;
      try {
        if (event.type === "session.execution.succeeded") {
          await refresh(event);
        } else if (event.type === "session.deleted" && ownsEventLocation(event, ctx.location) &&
          typeof event.data?.sessionID === "string") {
          await ctx.storage.remove(key(event.data.sessionID));
        }
      } catch {
        console.warn("OpenCode Smart Title could not update a session title.");
      }
    }
  }

  const consumption = consumeEvents().catch(() => {
    if (!controller.signal.aborted) console.warn("OpenCode Smart Title lost its session event subscription.");
  });
  return async () => {
    controller.abort();
    await titleRegistration.dispose();
    await consumption;
  };
}
