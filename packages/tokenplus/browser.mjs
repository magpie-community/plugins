import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

function browserExecutable() {
  const env = process.env;
  const names = process.platform === "win32"
    ? ["chrome.exe", "msedge.exe", "chromium.exe"]
    : ["google-chrome", "chromium", "chromium-browser", "microsoft-edge"];
  const installed = process.platform === "win32"
    ? [env.LOCALAPPDATA, env.ProgramFiles, env["ProgramFiles(x86)"]].filter(Boolean).flatMap((base) => [
      join(base, "Google/Chrome/Application/chrome.exe"),
      join(base, "Microsoft/Edge/Application/msedge.exe"),
    ])
    : ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"];
  const onPath = (env.PATH ?? "").split(delimiter).filter(isAbsolute).flatMap((dir) => names.map((name) => join(dir, name)));
  return [...installed, ...onPath].find((file) => isAbsolute(file) && existsSync(file));
}

function openBrowser(executable, profile, page) {
  // Edge 继承 Magpie 的兼容层时可能重启，丢失本次登录的调试参数。
  const env = { ...process.env };
  for (const name of ["__COMPAT_LAYER", "COMPAT_LAYER", "CHROME_HEADLESS", "ELECTRON_RUN_AS_NODE"]) delete env[name];
  const child = spawn(executable, [
    `--user-data-dir=${profile}`, "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1",
    "--new-window", "--no-first-run", "--no-default-browser-check", "--disable-background-mode",
    "--disable-sync", "--disable-extensions", page,
  ], { cwd: profile, env, windowsHide: false, stdio: "ignore" });
  const closed = new AbortController();
  const shutdown = () => closed.abort(new Error("TokenPlus 登录浏览器已关闭或无法启动"));
  child.once("error", (error) => {
    closed.abort(new Error(`无法启动 ${executable.split(/[\\/]/).at(-1)}（${error.code ?? "启动失败"}）`));
  });
  child.once("close", shutdown);

  let socket;
  let serial = 0;
  const pending = new Map();

  async function connect(signal) {
    const stop = AbortSignal.any([signal, closed.signal]);
    const portFile = join(profile, "DevToolsActivePort");
    let endpoint;
    while (!endpoint) {
      stop.throwIfAborted();
      const [port, path] = (await readFile(portFile, "utf8").catch(() => "")).split(/\r?\n/);
      if (/^\d{1,5}$/.test(port) && Number(port) > 0 && Number(port) <= 65_535 && /^\/devtools\/browser\/[\da-f-]+$/i.test(path)) {
        endpoint = `ws://127.0.0.1:${port}${path}`;
      } else {
        await delay(150, undefined, { signal: stop });
      }
    }
    socket = new WebSocket(endpoint);
    socket.addEventListener("close", shutdown, { once: true });
    socket.addEventListener("error", shutdown, { once: true });
    socket.addEventListener("message", ({ data }) => {
      try {
        const reply = JSON.parse(data);
        pending.get(reply.id)?.(reply);
      } catch {
        shutdown();
      }
    });
    await new Promise((resolve, reject) => {
      const abort = () => reject(stop.reason);
      stop.throwIfAborted();
      stop.addEventListener("abort", abort, { once: true });
      socket.addEventListener("open", () => {
        stop.removeEventListener("abort", abort);
        resolve();
      }, { once: true });
    });
  }

  async function call(method, params, sessionId, signal) {
    const stop = AbortSignal.any([closed.signal, AbortSignal.timeout(8_000), ...(signal ? [signal] : [])]);
    stop.throwIfAborted();
    const id = ++serial;
    return new Promise((resolve, reject) => {
      const cancel = () => {
        pending.delete(id);
        reject(stop.reason);
      };
      stop.addEventListener("abort", cancel, { once: true });
      pending.set(id, (reply) => {
        pending.delete(id);
        stop.removeEventListener("abort", cancel);
        if (reply.error) reject(new Error(`TokenPlus 浏览器命令失败（${method}）`));
        else resolve(reply.result);
      });
      try {
        socket.send(JSON.stringify({ id, method, params, sessionId }));
      } catch (error) {
        stop.removeEventListener("abort", cancel);
        pending.delete(id);
        reject(error);
      }
    });
  }

  async function close() {
    const running = () => Boolean(child.pid) && child.exitCode === null && child.signalCode === null;
    const exited = running() ? new Promise((resolve) => child.once("close", resolve)) : null;
    if (exited && socket?.readyState === WebSocket.OPEN) {
      try {
        socket.send(JSON.stringify({ id: ++serial, method: "Browser.close" }));
        await Promise.race([exited, delay(1_500, undefined, { ref: false })]);
      } catch {
        // 调试连接和窗口可以同时关闭，必要时结束本次启动的进程。
      }
    }
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    if (running()) {
      child.kill();
      await Promise.race([exited, delay(1_500, undefined, { ref: false })]);
    }
  }

  return { connect, call, close, signal: closed.signal };
}

// 在 Magpie 报告「已打开」前，确认独立浏览器已创建可用的窗口。
export async function startPortalSession({ page, sessionPath, fundUrl, signal }) {
  const executable = browserExecutable();
  if (!executable) throw new Error("未找到 Chrome、Edge 或 Chromium，无法登录 TokenPlus 查询余额");
  const origin = new URL(page).origin;
  const profile = await mkdtemp(join(tmpdir(), "magpie-tokenplus-login-"));
  let browser;
  let closing;
  function close() {
    closing ??= (async () => {
      try {
        await browser?.close();
      } finally {
        await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 }).catch(() => {});
      }
    })();
    return closing;
  }
  try {
    signal?.throwIfAborted();
    browser = openBrowser(executable, profile, page);
    const startup = AbortSignal.timeout(12_000);
    const ready = signal ? AbortSignal.any([signal, startup, browser.signal]) : AbortSignal.any([startup, browser.signal]);
    await browser.connect(ready);
    while (true) {
      const { targetInfos } = await browser.call("Target.getTargets", undefined, undefined, ready);
      const pageTarget = targetInfos.find(({ type }) => type === "page");
      if (pageTarget) {
        await browser.call("Browser.getWindowForTarget", { targetId: pageTarget.targetId }, undefined, ready);
        break;
      }
      await delay(150, undefined, { signal: ready });
    }
  } catch (error) {
    await close();
    signal?.throwIfAborted();
    if (timedOut(error)) throw new Error("TokenPlus 登录浏览器未能在规定时间内打开窗口，请重试");
    throw error;
  }

  const lifetime = AbortSignal.any([browser.signal, AbortSignal.timeout(5 * 60_000)]);
  lifetime.addEventListener("abort", () => { void close(); }, { once: true });
  return {
    async finish(signal) {
      const stop = signal ? AbortSignal.any([lifetime, signal]) : lifetime;
      try {
        return await waitForSession({ browser, origin, sessionPath, fundUrl, stop });
      } catch (error) {
        if (timedOut(error)) throw new Error("TokenPlus 浏览器登录超时，请重试");
        throw error;
      } finally {
        await close();
      }
    },
  };
}

function timedOut(error) {
  return error?.name === "TimeoutError" || error?.cause?.name === "TimeoutError";
}

async function waitForSession({ browser, origin, sessionPath, fundUrl, stop }) {
  const sessions = new Map();
  const expression = `(async () => {
    if (location.origin !== ${JSON.stringify(origin)}) return null;
    const response = await fetch(${JSON.stringify(sessionPath)}, { credentials: 'same-origin', redirect: 'error' });
    if (!response.ok) return null;
    const { data } = await response.json();
    return data?.authenticated === true ? data.current_account?.id ?? null : null;
  })()`;

  while (!stop.aborted) {
    const { targetInfos } = await browser.call("Target.getTargets", undefined, undefined, stop);
    for (const target of targetInfos) {
      if (target.type !== "page" || !target.url.startsWith(`${origin}/`)) continue;
      const pathname = new URL(target.url).pathname;
      if (pathname !== "/" && !/^\/(?:account|workspace)(?:\/|$)/.test(pathname)) continue;
      try {
        let sessionId = sessions.get(target.targetId);
        if (!sessionId) {
          ({ sessionId } = await browser.call("Target.attachToTarget", { targetId: target.targetId, flatten: true }, undefined, stop));
          sessions.set(target.targetId, sessionId);
        }
        const evaluation = await browser.call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId, stop);
        const accountId = evaluation.result?.value;
        const url = fundUrl(accountId);
        if (!url) continue;
        const { cookies } = await browser.call("Network.getCookies", { urls: [url] }, sessionId, stop);
        const cookie = cookies
          .filter(({ name, value }) => /^[\w.-]+$/.test(name) && /^[\x21-\x3a\x3c-\x7e]+$/.test(value))
          .map(({ name, value }) => `${name}=${value}`).join("; ");
        if (cookie) return { accountId, cookie };
      } catch {
        stop.throwIfAborted();
        // 登录会重定向，原来的文档或调试会话可能随之消失。
        sessions.delete(target.targetId);
      }
    }
    await delay(1_400, undefined, { signal: stop });
  }
  stop.throwIfAborted();
}
