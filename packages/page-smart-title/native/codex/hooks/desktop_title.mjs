// Use the same native app-tools bridge as the bundled codex-app-tools plugin.
// Pipe paths and optional tokens come only from the parent Codex environment.
import net from "node:net";
import { randomUUID } from "node:crypto";

const MAX_FRAME_BYTES = 8 * 1024 * 1024;
const TIMEOUT_MS = 8000;

function request(pipePath, method, params) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(pipePath);
    let pending = Buffer.alloc(0);
    let settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error);
      else resolve(result);
    };
    const timer = setTimeout(() => finish(new Error("Desktop title bridge timed out")), TIMEOUT_MS);
    socket.on("error", (error) => finish(error));
    socket.on("close", () => finish(new Error("Desktop title bridge closed before replying")));
    socket.on("connect", () => {
      const body = Buffer.from(JSON.stringify({
        jsonrpc: "2.0", id: 1, method, params,
        token: process.env.CODEX_APP_TOOLS_TOKEN,
      }), "utf8");
      if (body.length > MAX_FRAME_BYTES) return finish(new Error("Desktop title request is too large"));
      const header = Buffer.alloc(4);
      header.writeUInt32LE(body.length);
      socket.write(Buffer.concat([header, body]));
    });
    socket.on("data", (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 4) {
        const size = pending.readUInt32LE(0);
        if (size > MAX_FRAME_BYTES) return finish(new Error("Desktop title reply is too large"));
        if (pending.length < 4 + size) return;
        const body = pending.subarray(4, 4 + size);
        pending = pending.subarray(4 + size);
        let reply;
        try { reply = JSON.parse(body.toString("utf8")); }
        catch { return finish(new Error("Invalid desktop title reply")); }
        if (reply.id !== 1) continue;
        if (reply.error) return finish(new Error(reply.error.message || "Desktop title request failed"));
        if (!Object.hasOwn(reply, "result")) return finish(new Error("Desktop title reply has no result"));
        return finish(null, reply.result);
      }
    });
  });
}

try {
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  const { threadId, title, turnId } = JSON.parse(raw);
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(threadId || "") || typeof title !== "string" || !title.trim()) {
    throw new Error("Invalid desktop title input");
  }
  const pipePath = process.env.CODEX_APP_TOOLS_PIPE_PATH?.trim();
  if (!pipePath) throw new Error("Desktop title bridge is unavailable");
  const result = await request(pipePath, "tools/call", {
    namespace: "codex_app", tool: "set_thread_title",
    arguments: { source: "codex", threadId, title },
    callerSource: "codex",
    hostId: process.env.CODEX_APP_TOOLS_CALLER_HOST_ID || "local",
    threadId,
    turnId: turnId || `smart-title-${randomUUID()}`,
    callId: `smart-title-${randomUUID()}`,
  });
  if (result?.success !== true) throw new Error("Desktop rejected the title update");
  const confirmed = result.contentItems?.some((item) => {
    if (item.type !== "inputText") return false;
    try {
      const value = JSON.parse(item.text);
      return value.threadId === threadId && value.title === title;
    } catch { return false; }
  });
  if (!confirmed) throw new Error("Desktop did not confirm the requested title");
  process.stdout.write(JSON.stringify({ ok: true, channel: "desktop" }) + "\n");
} catch (error) {
  process.stdout.write(JSON.stringify({ ok: false, error: String(error.message || error).slice(0, 300) }) + "\n");
  process.exitCode = 1;
}
