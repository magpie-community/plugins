import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

function readUnlockSource() {
  return fs.readFileSync(path.join(HERE, "unlock.js"), "utf8");
}

const DIAGNOSE_EXPRESSION = "(()=>{try{return JSON.stringify({u:window.__codexToolboxUnlock&&window.__codexToolboxUnlock.status(),d:document.querySelectorAll('[disabled]').length,b:Array.from(document.querySelectorAll('button')).slice(0,8).map(b=>b.textContent.trim().slice(0,16)+'|'+b.disabled+'|'+getComputedStyle(b).pointerEvents+'|'+getComputedStyle(b).opacity)})}catch(e){return JSON.stringify({error:String(e&&e.message||e)})}})()";

export function selectPageTarget(targets) {
  const list = Array.isArray(targets) ? targets : [];
  const pages = list.filter((target) => target && target.type === "page" && String(target.url || "").startsWith("app://"));
  return pages[0] || null;
}

export function createTakeover(options = {}) {
  const port = Number(options.port) || 9229;
  const intervalMs = Number(options.intervalMs) || 2000;
  const callTimeoutMs = Number(options.callTimeoutMs) || 3500;
  const state = {
    running: false,
    connected: false,
    targetId: null,
    targetUrl: null,
    injectedAt: null,
    lastError: null,
    diagnostics: null,
    port,
    attachCount: 0,
    reloadCount: 0,
    lastReloadAt: null
  };

  let socket = null;
  let sessionId = null;
  let timer = null;
  let ticking = false;
  let ticks = 0;
  let nextId = 0;
  let reloading = false;
  const pending = new Map();

  function onMessage(event) {
    const raw = typeof event.data === "string" ? event.data : String(event.data || "");
    let message;
    try { message = JSON.parse(raw); } catch { return; }
    if (!message.id || !pending.has(message.id)) return;
    const entry = pending.get(message.id);
    pending.delete(message.id);
    clearTimeout(entry.timer);
    entry.resolve(message);
  }

  function onClose() {
    socket = null;
    sessionId = null;
    state.connected = false;
    state.targetId = null;
    state.targetUrl = null;
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.resolve({ error: { message: "socket-closed" } });
    }
    pending.clear();
  }

  function call(method, params = {}, session, timeout = callTimeoutMs) {
    if (!socket || socket.readyState !== 1) return Promise.resolve({ error: { message: "socket-closed" } });
    const id = ++nextId;
    const payload = { id, method, params };
    if (session) payload.sessionId = session;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve({ error: { message: "timeout" } });
      }, timeout);
      pending.set(id, { resolve, timer });
      try { socket.send(JSON.stringify(payload)); } catch (error) {
        clearTimeout(timer);
        pending.delete(id);
        resolve({ error: { message: String(error && error.message || error) } });
      }
    });
  }

  async function openSocket(browserUrl) {
    const ws = new WebSocket(browserUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("websocket-open-timeout")), callTimeoutMs);
      ws.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
      ws.addEventListener("error", () => { clearTimeout(timer); reject(new Error("websocket-open-failed")); }, { once: true });
    });
    ws.addEventListener("message", onMessage);
    ws.addEventListener("close", onClose);
    return ws;
  }

  async function attach(target) {
    const attached = await call("Target.attachToTarget", { targetId: target.targetId, flatten: true });
    if (attached.error || !attached.result || !attached.result.sessionId) {
      throw new Error("attach-failed: " + JSON.stringify(attached.error || attached.result || {}));
    }
    sessionId = attached.result.sessionId;
    state.targetId = target.targetId;
    state.targetUrl = target.url || null;

    const source = readUnlockSource();
    await call("Page.enable", {}, sessionId);
    // addScriptToEvaluateOnNewDocument 是会话级的：socket 掉线重连 / stop→start 之后
    // 旧会话的注册会失效，所以每次 attach（新会话）都必须重新注册一次，整页加载才会
    // 跑解锁脚本。同一会话内 tick 不会重复 attach，因此不会叠加。
    await call("Page.addScriptToEvaluateOnNewDocument", { source }, sessionId);
    // 当前文档始终补一次直接注入（幂等：unlock.js 见到 FLAG 只走 resume）。
    await call("Runtime.evaluate", { expression: source, returnByValue: false }, sessionId);
    state.injectedAt = new Date().toISOString();
    state.attachCount += 1;
  }

  async function tick() {
    if (!state.running || ticking) return;
    ticking = true;
    try {
      if (!socket || socket.readyState !== 1) {
        const response = await fetch("http://127.0.0.1:" + port + "/json/version", { signal: AbortSignal.timeout(2000) });
        const version = await response.json();
        if (!version.webSocketDebuggerUrl) throw new Error("no-browser-websocket");
        socket = await openSocket(version.webSocketDebuggerUrl);
        state.connected = true;
        state.lastError = null;
      }

      const targets = await call("Target.getTargets");
      const target = selectPageTarget(targets.result && targets.result.targetInfos);
      if (!target) throw new Error("no-app-page-target");
      if (target.targetId !== state.targetId || !sessionId) await attach(target);

      ticks += 1;
      if (sessionId && ticks % 3 === 0) {
        const diagnosis = await call("Runtime.evaluate", { expression: DIAGNOSE_EXPRESSION, returnByValue: true }, sessionId);
        const value = diagnosis.result && diagnosis.result.result && diagnosis.result.result.value;
        if (typeof value === "string") {
          try { state.diagnostics = JSON.parse(value); } catch { state.diagnostics = value; }
        }
      }
    } catch (error) {
      const message = String(error && error.message || error);
      state.lastError = message;
      const stale = /no-app-page-target|timeout|socket-closed|no-browser-websocket|attach-failed/.test(message) ||
        (socket && socket.readyState !== 1);
      if (stale && socket) {
        try { socket.close(); } catch {}
        onClose();
      }
    } finally {
      ticking = false;
    }
  }

  async function stopInjected() {
    if (socket && socket.readyState === 1 && sessionId) {
      await call("Runtime.evaluate", {
        expression: "window.__codexToolboxUnlock && window.__codexToolboxUnlock.stop()",
        returnByValue: false
      }, sessionId);
    }
  }

  return {
    start() {
      if (state.running) return state;
      state.running = true;
      state.lastError = null;
      tick();
      timer = setInterval(tick, intervalMs);
      if (timer && typeof timer.unref === "function") timer.unref();
      return state;
    },
    async stop() {
      state.running = false;
      if (timer) { clearInterval(timer); timer = null; }
      try { await stopInjected(); } catch {}
      if (socket) {
        try { socket.close(); } catch {}
      }
      onClose();
      return state;
    },
    async reload() {
      // 去重：并发或 1.2 秒内重复调用只算一次。这样「开注入」自身那次 reload 之后，
      // 任何紧接着再来的刷新请求（tick 竞态、重复注入、外部触发）都会被吞掉，
      // 不会把用户刚点开、正在输入的界面整页刷掉——即「再触发一次强制刷新」的根因防护。
      if (reloading) return false;
      if (state.lastReloadAt && Date.now() - Date.parse(state.lastReloadAt) < 1200) return false;
      const deadline = Date.now() + 4000;
      while ((!socket || socket.readyState !== 1 || !sessionId) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      if (!socket || socket.readyState !== 1 || !sessionId) return false;
      reloading = true;
      try {
        const answer = await call("Page.reload", { ignoreCache: false }, sessionId, 5000);
        const ok = !answer.error;
        if (ok) {
          state.reloadCount += 1;
          state.lastReloadAt = new Date().toISOString();
        }
        return ok;
      } finally {
        reloading = false;
      }
    },
    status() {
      return { ...state };
    }
  };
}
