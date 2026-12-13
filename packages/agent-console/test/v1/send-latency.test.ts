// 1.3 (Nolan, Windows): the user's message must not wait for the Agent to start. The daemon persists and pushes the
// user_message (with the page's clientId) before detection / spawn / ACP initialize, and a start that fails afterwards
// leaves the message with an error card instead of dropping it.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentManager } from "../../daemon/src/agents/manager.js";
import { ThreadsStore } from "../../daemon/src/store/threads.js";
import { ProjectsStore } from "../../daemon/src/store/projects.js";
import { SettingsStore } from "../../daemon/src/store/settings.js";
import { AttachmentStore } from "../../daemon/src/store/attachments.js";
import { Gateway } from "../../daemon/src/ws/gateway.js";
import { initProviders, getProvider } from "../../daemon/src/providers/registry.js";
import { clearProviderCache } from "../../daemon/src/providers/infoCache.js";
import { AsyncQueue } from "../../daemon/src/util/queue.js";
import type { ProviderEvent } from "../../daemon/src/timeline/types.js";
import type { Config } from "../../daemon/src/config.js";

process.env.AGENT_CONSOLE_MOCK = "1";
const cfg: Config = { port: 0, dataDir: "", token: "t", version: "0.0.0", idleExitMinutes: 60, buildStamp: "0" };

let dir: string;
let threads: ThreadsStore;
let projects: ProjectsStore;
let gw: Gateway;
let attachments: AttachmentStore;
let manager: AgentManager;
let threadId: string;
let projectId: string;
let pushed: { at: number; ch: string; data: { type?: string; status?: string; event?: { type: string; clientId?: string; text?: string } } }[];

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "ac-lat-"));
  threads = new ThreadsStore(dir);
  projects = new ProjectsStore(dir);
  gw = new Gateway(cfg);
  pushed = [];
  const orig = gw.publish.bind(gw);
  vi.spyOn(gw, "publish").mockImplementation((ch, data) => { pushed.push({ at: Date.now(), ch, data: data as never }); orig(ch, data); });
  initProviders();
  attachments = new AttachmentStore(join(dir, "attachments"));
  manager = new AgentManager(gw, threads, projects, new SettingsStore(dir), attachments);
  const proj = await projects.create(dir);
  projectId = proj.id;
  threadId = (await threads.create({ projectId, provider: "mock" })).id;
});

afterEach(async () => {
  delete process.env.AGENT_CONSOLE_MOCK_START_MS;
  delete process.env.AGENT_CONSOLE_MOCK_DETECT_MS;
  vi.restoreAllMocks();
  await manager.shutdown();
  // a status / title patch may still be renaming meta.json.tmp-*: wait for it before the directory goes (Windows ENOENT)
  await threads.idle();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn: () => boolean | Promise<boolean>, ms = 15000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await fn()) return; await sleep(20); }
  throw new Error("waitFor 超时");
};
const userPush = (clientId?: string) => pushed.find((p) => p.ch === `thread:${threadId}` && p.data.type === "event" && p.data.event?.type === "user_message" && (!clientId || p.data.event.clientId === clientId));
const statusPush = (s: string) => pushed.find((p) => p.ch === `thread:${threadId}` && p.data.type === "status" && p.data.status === s);

function latch() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

describe("send latency (1.3)", () => {
  it("user_message (with clientId) is pushed before a slow Agent start finishes", async () => {
    process.env.AGENT_CONSOLE_MOCK_START_MS = "1500";
    const t0 = Date.now();
    const sending = manager.send(threadId, { text: "你好", clientId: "c-test-1" });
    await waitFor(() => !!userPush("c-test-1"), 3000);
    const echo = userPush("c-test-1")!;
    expect(echo.at - t0).toBeLessThan(300);
    // the working state follows right after (pushed once the title patch is on disk), the Agent is still starting
    await waitFor(() => !!statusPush("initializing"), 1000);
    expect(statusPush("running")).toBeFalsy();
    await sending;
    expect(statusPush("running")!.at - t0).toBeGreaterThanOrEqual(1400);
    // persisted with the clientId, ahead of turn_started (snapshot reconcile works after a reload)
    const evs = await threads.readEvents(threadId, 0, 1000);
    const iu = evs.findIndex((e) => e.type === "user_message");
    expect((evs[iu] as { clientId?: string }).clientId).toBe("c-test-1");
    await waitFor(async () => (await threads.get(threadId))?.status === "idle", 20000);
    const ev2 = await threads.readEvents(threadId, 0, 1000);
    expect(ev2.findIndex((e) => e.type === "turn_started")).toBeGreaterThan(iu);
    expect(ev2.filter((e) => e.type === "user_message").length).toBe(1);
  }, 30000);

  it("a slow detection (cold CLI probe) does not hold the message back either", async () => {
    process.env.AGENT_CONSOLE_MOCK_DETECT_MS = "1200";
    clearProviderCache("mock"); // a cold (or >60 s old) detection cache
    const t0 = Date.now();
    const sending = manager.send(threadId, { text: "检测慢", clientId: "c-test-2" });
    await waitFor(() => !!userPush("c-test-2"), 3000);
    expect(userPush("c-test-2")!.at - t0).toBeLessThan(300);
    await sending;
    expect(statusPush("running")!.at - t0).toBeGreaterThanOrEqual(1100); // detection did run, after the message
    await waitFor(async () => (await threads.get(threadId))?.status === "idle", 20000);
  }, 30000);

  it("a failed Agent start keeps the message, adds the error card, and doesn't lock the Agent", async () => {
    const mock = getProvider("mock")!;
    const spy = vi.spyOn(mock, "createSession").mockRejectedValue(new Error("spawn EPERM"));
    await expect(manager.send(threadId, { text: "启动失败", clientId: "c-test-3" })).rejects.toThrow(/EPERM/);
    const evs = await threads.readEvents(threadId, 0, 1000);
    expect(evs.map((e) => e.type)).toEqual(["user_message", "notice", "turn_ended"]);
    expect((evs[2] as { status?: string }).status).toBe("failed");
    spy.mockRestore();
    // the Agent never ran: switching it is still allowed (mock is the only one here, so switch to itself)
    await expect(manager.setProvider(threadId, "mock")).resolves.toBeUndefined();
  }, 20000);

  it("an unknown Agent is refused before anything is saved", async () => {
    const t = await threads.create({ projectId, provider: "nope-agent" });
    await expect(manager.send(t.id, { text: "x", clientId: "c-test-4" })).rejects.toThrow();
    expect((await threads.readEvents(t.id, 0, 100)).length).toBe(0);
  });

  it.each(["while saving the exit", "after saving the exit", "while saving a send failure"] as const)(
    "records one failed turn when startup and Agent exit overlap %s (#748)",
    async (when) => {
      const sendFailsFirst = when === "while saving a send failure";
      const provider = getProvider("mock")!;
      const createSession = vi.spyOn(provider, "createSession");
      const attachment = await attachments.save("example.png", Buffer.from("image"));
      const reading = latch();
      const readAttachment = latch();
      const endWriting = latch();
      const writeEnd = latch();
      const getAttachment = attachments.get.bind(attachments);
      vi.spyOn(attachments, "get").mockImplementationOnce(async (id) => {
        reading.release();
        await readAttachment.promise;
        if (sendFailsFirst) throw new Error("attachment read failed");
        return getAttachment(id);
      });
      const append = threads.appendEvent.bind(threads);
      let firstEnd = true;
      vi.spyOn(threads, "appendEvent").mockImplementation(async (id, event) => {
        if (event.type === "turn_ended" && firstEnd) {
          firstEnd = false;
          endWriting.release();
          await writeEnd.promise;
        }
        return append(id, event);
      });

      const sending = manager.send(threadId, {
        text: "看看这张图",
        clientId: "c-exit",
        attachments: [{ path: attachment.id, mime: attachment.mime }],
      }).then(() => null, (error: unknown) => error);
      try {
        await Promise.race([reading.promise, sending.then(() => { throw new Error("send ended before attachment lookup"); })]);
        const session = await createSession.mock.results[0]!.value;
        const sentToExitedAgent = vi.spyOn(session, "send");
        if (sendFailsFirst) {
          readAttachment.release();
          await endWriting.promise;
        }
        await session.close();
        await endWriting.promise;
        if (when === "after saving the exit") {
          writeEnd.release();
          await waitFor(() => !!statusPush("closed"));
        }
        if (sendFailsFirst) writeEnd.release();

        readAttachment.release();
        const error = await sending;
        writeEnd.release();
        await waitFor(() => !!statusPush("closed"));

        const history = await threads.readEvents(threadId, 0, 1000);
        expect({
          sent: sentToExitedAgent.mock.calls.length,
          ends: history.filter((e) => e.type === "turn_ended").map((e) => e.status),
          status: (await threads.get(threadId))?.status,
        }).toEqual({ sent: 0, ends: ["failed"], status: "closed" });
        expect(error).toMatchObject(sendFailsFirst ? { message: "attachment read failed" } : { code: "agent_exited" });
        expect(history.filter((e) => e.type === "user_message")).toMatchObject([{ clientId: "c-exit" }]);

        const priorSessionId = (await threads.get(threadId))?.providerSessionId;
        expect(priorSessionId).toBeTruthy();
        await expect(manager.send(threadId, { text: "继续" })).resolves.toBe("started");
        await waitFor(async () => (await threads.get(threadId))?.status === "idle");
        expect(createSession).toHaveBeenCalledTimes(2);
        expect(createSession.mock.calls[1]?.[0].resumeId).toBe(priorSessionId);
        const resumed = await threads.readEvents(threadId, history.at(-1)!.seq, 1000);
        expect(resumed.find((e) => e.type === "turn_ended")).toMatchObject({ status: "completed" });
      } finally {
        readAttachment.release();
        writeEnd.release();
        await sending;
      }
    },
  );

  it.each([false, true])("preserves streamed text and rejects a late send acknowledgement after Agent exit (deltasOnly=%s, #748)", async (deltasOnly) => {
    const provider = getProvider("mock")!;
    const capabilities = provider.capabilities;
    provider.capabilities = { ...capabilities, deltasOnly };
    const events = new AsyncQueue<ProviderEvent>();
    const enteredSend = latch();
    const finishSend = latch();
    const createSession = provider.createSession.bind(provider);
    vi.spyOn(provider, "createSession").mockImplementationOnce(async (opts) => {
      const session = await createSession(opts);
      session.events = events;
      vi.spyOn(session, "send").mockImplementationOnce(async () => {
        events.push({ type: "turn_started", turnId: "exiting", model: null, mode: "default", effort: null });
        events.push({ type: "assistant_delta", itemId: "partial", text: "Partial reply" });
        enteredSend.release();
        await finishSend.promise;
      });
      return session;
    });
    const sending = manager.send(threadId, { text: "hello" }).then(() => null, (error: unknown) => error);
    try {
      await enteredSend.promise;
      events.close();
      await waitFor(() => !!statusPush("closed"), 5000);
      finishSend.release();
      const error = await sending;
      const history = await threads.readEvents(threadId, 0, 1000);
      expect({
        error,
        tail: history.slice(-2),
      }).toMatchObject({
        error: { code: "agent_exited" },
        tail: [
          { type: "assistant_message", text: "Partial reply" },
          { type: "turn_ended", turnId: "exiting", status: "failed" },
        ],
      });
    } finally {
      provider.capabilities = capabilities;
      events.close();
      finishSend.release();
      await sending;
    }
  });

  it.each(["close", "deleteThread"] as const)("keeps queued messages from starting during %s (#748)", async (operation) => {
    const createSession = vi.spyOn(getProvider("mock")!, "createSession");
    await manager.send(threadId, { text: "/perm" });
    await waitFor(() => !!manager.runtimeInfo(threadId)?.pending.length);
    const session = await createSession.mock.results[0]!.value;
    const streamEnded = latch();
    const finishClose = latch();
    const close = session.close.bind(session);
    vi.spyOn(session, "close").mockImplementationOnce(async () => {
      await close();
      streamEnded.release();
      await finishClose.promise;
    });
    expect(await manager.send(threadId, { text: "queued", clientId: "c-queue" })).toBe("queued");
    const closing = manager[operation](threadId);
    try {
      await streamEnded.promise;
      finishClose.release();
      await closing;
      expect(pushed.filter((p) => p.ch === `thread:${threadId}` && p.data.type === "queue")).toHaveLength(1);
      expect(createSession).toHaveBeenCalledTimes(1);
      if (operation === "close") {
        expect(manager.runtimeInfo(threadId)).toMatchObject({ status: "closed", queue: [{ clientId: "c-queue" }] });
        const history = await threads.readEvents(threadId, 0, 1000);
        expect(history.filter((e) => e.type === "turn_ended")).toMatchObject([{ status: "interrupted" }]);
      } else {
        expect(manager.runtimeInfo(threadId)).toBeNull();
      }
    } finally {
      finishClose.release();
      await closing;
    }
  });

  it("waits for an in-flight provider close during daemon shutdown (#748)", async () => {
    const createSession = vi.spyOn(getProvider("mock")!, "createSession");
    await manager.send(threadId, { text: "/perm" });
    await waitFor(() => !!manager.runtimeInfo(threadId)?.pending.length);
    const session = await createSession.mock.results[0]!.value;
    const enteredClose = latch();
    const finishClose = latch();
    const close = session.close.bind(session);
    vi.spyOn(session, "close").mockImplementationOnce(async () => {
      enteredClose.release();
      await finishClose.promise;
      await close();
    });
    const closing = manager.close(threadId);
    await enteredClose.promise;
    let didShutDown = false;
    const shuttingDown = manager.shutdown().then(() => { didShutDown = true; });
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(didShutDown).toBe(false);
    } finally {
      finishClose.release();
      await Promise.all([closing, shuttingDown]);
    }
  });

  it("interrupts the same turn when its provider ID arrives during Stop (#748)", async () => {
    const provider = getProvider("mock")!;
    const events = new AsyncQueue<ProviderEvent>();
    const createSession = provider.createSession.bind(provider);
    vi.spyOn(provider, "createSession").mockImplementationOnce(async (opts) => {
      const session = await createSession(opts);
      session.events = events;
      vi.spyOn(session, "send").mockImplementationOnce(async () => {
        events.push({ type: "turn_started", turnId: "starting", model: null, mode: "default", effort: null });
        await manager.interrupt(threadId);
      });
      vi.spyOn(session, "interrupt").mockImplementationOnce(async () => {
        events.push({ type: "turn_ended", turnId: "starting", status: "interrupted" });
      });
      return session;
    });
    try {
      await manager.send(threadId, { text: "hello" });
      const session = await vi.mocked(provider.createSession).mock.results[0]!.value;
      expect(session.interrupt).toHaveBeenCalledTimes(1);
      await waitFor(() => !!statusPush("idle"));
      const history = await threads.readEvents(threadId, 0, 1000);
      expect(history.filter((e) => e.type === "turn_ended")).toMatchObject([{ turnId: "starting", status: "interrupted" }]);
    } finally {
      events.close();
    }
  });

  it("observes Agent exit while starting the next queued message (#748)", async () => {
    const provider = getProvider("mock")!;
    const createSession = vi.spyOn(provider, "createSession");
    await manager.send(threadId, { text: "/perm", clientId: "c-first" });
    await waitFor(() => !!manager.runtimeInfo(threadId)?.pending.length);
    const [permission] = manager.runtimeInfo(threadId)!.pending as { requestId: string }[];
    const session = await createSession.mock.results[0]!.value;
    const attachment = await attachments.save("example.png", Buffer.from("image"));
    const reading = latch();
    const readAttachment = latch();
    const getAttachment = attachments.get.bind(attachments);
    vi.spyOn(attachments, "get").mockImplementationOnce(async (id) => {
      reading.release();
      await readAttachment.promise;
      return getAttachment(id);
    });
    expect(await manager.send(threadId, {
      text: "第二条",
      clientId: "c-queued",
      attachments: [{ path: attachment.id, mime: attachment.mime }],
    })).toBe("queued");
    expect(await manager.send(threadId, { text: "第三条", clientId: "c-next" })).toBe("queued");
    await manager.respond(threadId, permission!.requestId, { optionId: "accept" });

    try {
      await reading.promise;
      const sentToExitedAgent = vi.spyOn(session, "send");
      await session.close();
      // The first event stream must be able to observe EOF even while attachment I/O is in progress.
      await waitFor(() => !!statusPush("closed"), 5000);
      readAttachment.release();
      await waitFor(async () => {
        const history = await threads.readEvents(threadId, 0, 1000);
        return history.filter((e) => e.type === "turn_ended").length >= 3;
      });
      await waitFor(async () => (await threads.get(threadId))?.status === "idle");
      const history = await threads.readEvents(threadId, 0, 1000);
      expect(sentToExitedAgent).not.toHaveBeenCalled();
      expect(history.filter((e) => e.type === "user_message").map((e) => e.clientId)).toEqual(["c-first", "c-queued", "c-next"]);
      expect(history.filter((e) => e.type === "turn_ended").map((e) => e.status)).toEqual(["completed", "failed", "completed"]);
      expect(createSession).toHaveBeenCalledTimes(2);
    } finally {
      readAttachment.release();
      await waitFor(() => !manager.runtimeInfo(threadId)?.starting);
    }
  });

  it("a queued message keeps its clientId until its turn starts; steer carries it too", async () => {
    await manager.send(threadId, { text: "/slow", clientId: "c-a" });
    await waitFor(async () => (await threads.get(threadId))?.status === "running");
    expect(await manager.send(threadId, { text: "排队的", clientId: "c-q" })).toBe("queued");
    expect(userPush("c-q")).toBeFalsy();
    await waitFor(() => !!userPush("c-q"), 25000);
    // "running" is stored before session.send returns, and until then (rt.starting) a steer is queued by design:
    // wait for the turn to have really started, not just for the status (under load the poll lands in that window)
    await waitFor(async () => (await threads.get(threadId))?.status === "running" && manager.runtimeInfo(threadId)?.starting === false);
    expect(await manager.send(threadId, { text: "插话", clientId: "c-s" }, "steer")).toBe("steered");
    expect(userPush("c-s")).toBeTruthy();
    await waitFor(async () => (await threads.get(threadId))?.status === "idle", 25000);
  }, 60000);
});
