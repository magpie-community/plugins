// OIDC must stop at the redirect: the console SPA would otherwise consume the code before PKCE exchange.
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  browserCandidates as installed,
  cleanBrowserEnv,
  connectCDP,
  openBrowser,
  openIsolatedTab,
} from "../browser-runtime.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Cookies from `cookies()` → Storage.setCookies 条目：点号域保持 domain（不能扩宽
 *  host-only cookie），普通域改写成 url；缺 name/domain 的丢弃；不改传入对象。 */
export function seedCookies(cookies) {
  return (Array.isArray(cookies) ? cookies : [])
    .filter((c) => c?.name && c?.domain)
    .map(({ domain, ...c }) => (domain.startsWith(".") ? { ...c, domain } : { ...c, url: `https://${domain}/` }));
}

/** 默认只拦官方控制台域名的请求（自测时可用本地域名复现同一流程）。 */
const DEFAULT_CALLBACK_HOST = "platform.sensenova.cn";

/**
 * The explicit SENSENOVA_BROWSER_CDP endpoint, or an error for one that is not
 * an HTTP(S)/WS(S) URL without credentials. Empty means local sign-in.
 */
export function cdpConfig(address) {
  const raw = String(address ?? "").trim();
  if (!raw) return { cdp: "" };
  let url;
  try {
    url = new URL(raw);
  } catch {
    url = null;
  }
  if (!url || url.username || url.password || !["http:", "https:", "ws:", "wss:"].includes(url.protocol)) {
    return {
      cdp: "",
      error: "SENSENOVA_BROWSER_CDP 需要使用 http(s):// 或 ws(s)://，且不能包含用户名或密码。",
    };
  }
  return { cdp: url.href };
}

export function browserCandidates(explicit, { platform = process.platform, env = process.env, exists } = {}) {
  const found = installed({ explicit, preferred: env.MAGPIE_SENSENOVA_BROWSER, edgeFirst: true, platform, env, exists });
  if (explicit && !found.length) throw new Error(`指定的浏览器不存在: ${explicit}`);
  if (!found.length) {
    throw new Error(
      "没有找到 Microsoft Edge、Google Chrome、Chromium、Brave 或 Thorium。请安装其中一个，或在插件选项 browser 里填浏览器的可执行文件或所在文件夹（也可以用环境变量 MAGPIE_SENSENOVA_BROWSER）。",
    );
  }
  return found;
}

/** 找到首选的 Chromium 系浏览器；找不到时给出可操作的报错。 */
export function findBrowser(explicit, options) {
  return browserCandidates(explicit, options)[0];
}

function escapeHtml(text) {
  return String(text ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function htmlPage(title, body, ok) {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: dark light; }
  body { margin:0; min-height:100vh; display:grid; place-items:center;
         font:15px/1.7 system-ui, "Segoe UI", "Microsoft YaHei", sans-serif;
         background:#0f1115; color:#e8e8ea; }
  main { text-align:center; padding:0 32px; max-width:420px; }
  .badge { width:64px; height:64px; margin:0 auto 18px; border-radius:50%;
           display:grid; place-items:center; font-size:32px;
           background:${ok ? "rgba(52,199,123,.15)" : "rgba(255,92,92,.15)"}; }
  h1 { font-size:19px; margin:0 0 8px; font-weight:600; }
  p { margin:0; color:#9aa0a6; font-size:13.5px; }
</style></head>
<body><main><div class="badge">${ok ? "✅" : "⚠️"}</div><h1>${escapeHtml(title)}</h1><p>${escapeHtml(body)}</p></main></body></html>`;
}

/**
 * 删除一次性 profile 目录。
 *
 * Windows 上刻意不用 Bun 的 rmSync：Bun 1.3.1 在"CDP 连接刚关闭 + 递归删除
 * Edge profile"这个组合下会偶发原生崩溃（panic: Segmentation fault），
 * 而插件宿主是长驻进程，崩了会连累整个 magpie。交给系统 rmdir 做，
 * 失败也只是留下一个临时目录，不影响登录结果。
 */
async function removeProfile(dir) {
  for (let i = 0; i < 12; i++) {
    if (process.platform === "win32") {
      // cmd 会把 & ^ | < > 等元字符拆开（实测 `C:\a&b` 会被当成两条命令，
      // 目标目录删不掉还会执行额外片段）。路径含元字符时改走 rmSync：
      // 这条分支只发生在 CDP 从未建立的启动失败场景，无 Bun 崩溃风险。
      if (/[&^|<>"]/.test(dir)) {
        try {
          rmSync(dir, { recursive: true, force: true, maxRetries: 12, retryDelay: 500 });
          return true;
        } catch {
          /* 文件锁：稍后重试 */
        }
      } else {
        // spawnSync 会把带空格的参数正确传给 cmd；不要自己拼一整条命令串，
        // 那会在 cmd 里产生嵌套引号错误（实测 status 123）。
        const r = spawnSync("cmd", ["/c", "rmdir", "/s", "/q", dir], { stdio: "ignore", windowsHide: true });
        if (r.status === 0) return true;
      }
    } else {
      try {
        rmSync(dir, { recursive: true, force: true });
        return true;
      } catch {
        /* 文件锁：稍后重试 */
      }
    }
    await sleep(500); // Edge 释放 profile 文件锁需要一点时间
  }
  return !existsSync(dir);
}

// Only local runtime pages expose request routing; the isolated tab needs its own Fetch subscription.
async function cdpPage(conn, tab) {
  const { sessionId } = await conn.send("Target.attachToTarget", { targetId: tab.targetId, flatten: true });
  if (!sessionId) throw new Error("Chromium 没有返回页面会话");
  const events = new EventEmitter();
  conn.subscribe(sessionId, events);
  const send = (method, params = {}) => conn.send(method, params, sessionId);
  return {
    on: (name, fn) => {
      events.on(name, fn);
      return () => events.off(name, fn);
    },
    async route(pattern, handler) {
      if (events.listenerCount("Fetch.requestPaused")) throw new Error("a request route is already active");
      const listener = ({ requestId, request }) => {
        let answered = false;
        const respond = (method, params) => {
          if (answered) return;
          answered = true;
          return send(method, { requestId, ...params });
        };
        void (async () => {
          try {
            await handler({
              url: () => request.url,
              continue: () => respond("Fetch.continueRequest", {}),
              fulfill: ({ body, contentType = "text/html; charset=utf-8" }) => respond("Fetch.fulfillRequest", {
                responseCode: 200,
                responseHeaders: [{ name: "content-type", value: contentType }],
                body: Buffer.from(body).toString("base64"),
              }),
            });
          } finally {
            // An unanswered interception must neither stall navigation nor reach the network.
            if (!answered) await respond("Fetch.failRequest", { errorReason: "Aborted" });
          }
        })().catch(() => {});
      };
      events.on("Fetch.requestPaused", listener);
      try {
        await send("Fetch.enable", { patterns: [{ urlPattern: pattern, requestStage: "Request" }] });
      } catch (error) {
        events.off("Fetch.requestPaused", listener);
        throw error;
      }
    },
    async goto(url) {
      const { errorText } = await send("Page.navigate", { url });
      if (errorText) throw new Error(`无法打开 ${url}：${errorText}`);
    },
  };
}

/**
 * Watch one tab for the authorization redirect and settle with the code.
 *
 * The route stays active until the tab stops, even on cancellation: an
 * unanswered interception must not reach the network. A closed window rejects
 * too, because a user who closed it will not finish in it.
 */
async function captureRedirect(page, { callbackHost, expectedState, timeoutMs, log }) {
  const { promise, resolve, reject } = Promise.withResolvers();
  let timer;
  const stop = () => clearTimeout(timer);
  const result = promise.finally(stop);
  // The host may abandon the callback when the user cancels sign-in.
  result.catch(() => {});
  page.on("close", () => reject(new Error("登录窗口被关闭了")));
  await page
    .route(`*${callbackHost}*`, async (request) => {
      const url = new URL(request.url());
      const code = url.searchParams.get("code") ?? "";
      const error = url.searchParams.get("error") ?? "";
      const state = url.searchParams.get("state") ?? "";
      if (url.hostname !== callbackHost || (!code && !error)) return request.continue();
      if (expectedState && state !== expectedState) {
        log("回调 state 与本会话不匹配，放行并继续等待");
        return request.continue();
      }
      const detail = url.searchParams.get("error_description") || error;
      const body = error
        ? htmlPage("登录没有完成", detail, false)
        : htmlPage("登录成功", "此窗口可以关闭，凭据正在交给 magpie。", true);
      // A closed window can interrupt the local response without invalidating an issued code.
      await request.fulfill({ body }).catch(() => {});
      if (error) return reject(new Error(`平台拒绝了这次登录：${detail}`));
      log("已捕获授权码");
      resolve({ code, state, redirectUrl: url.href });
    })
    .catch(reject);
  timer = setTimeout(() => reject(new Error("登录超时：没有在浏览器里完成登录")), timeoutMs);
  return { result, stop };
}

function cdpSession({ conn, tab, watch }) {
  let closing;
  return {
    result: watch.result,
    browserContextId: tab.browserContextId,
    cookies: () => tab.cookies(),
    close: ({ keepContext = false } = {}) =>
      (closing ??= (async () => {
        watch.stop();
        try {
          await tab.close({ keepContext });
        } finally {
          await conn.close();
        }
      })()),
  };
}

export async function startCdpCapture({ cdpURL, browserContextId, cookies, authorizeUrl, expectedState, callbackHost = DEFAULT_CALLBACK_HOST, timeoutMs, log }) {
  const conn = await connectCDP(cdpURL, { timeout: 5000 });
  let tab;
  try {
    if (browserContextId) {
      const { browserContextIds } = await conn.send("Target.getBrowserContexts");
      if (browserContextIds.includes(browserContextId)) {
        await conn.close();
        return null;
      }
    }
    tab = await openIsolatedTab(conn, { url: "about:blank", createContext: true });
    if (cookies) {
      // A Domain attribute would widen host-only cookies and invalidate __Host- cookies.
      await conn.send("Storage.setCookies", {
        browserContextId: tab.browserContextId,
        cookies: seedCookies(cookies),
      });
    }
    const page = await cdpPage(conn, tab);
    const watch = await captureRedirect(page, { callbackHost, expectedState, timeoutMs, log });
    const session = cdpSession({ conn, tab, watch });
    const result = session.result.catch(async (error) => {
      await session.close().catch(() => {});
      throw error;
    });
    // The host may abandon the callback when the user cancels sign-in.
    result.catch(() => {});
    void page.goto(authorizeUrl).catch(() => log("授权页面导航未完成"));
    return { ...session, result };
  } catch (error) {
    try { await tab?.close(); } finally { await conn.close(); }
    throw error;
  }
}

/**
 * 打开受控浏览器并等待授权回跳，捕获 code。
 *
 * @param {object} o
 * @param {string} o.authorizeUrl 要导航到的授权地址
 * @param {string} [o.expectedState] 必须匹配的 state（防串会话）
 * @param {number} [o.timeoutMs] 用户完成登录的总预算
 * @param {boolean} [o.headless] 无头（自测用；真实登录必须有头，用户要能看见并操作）
 * @param {string} [o.browserPath] 指定浏览器可执行文件
 * @param {string} [o.cdpURL] 已连接的专用 Chromium；设置后不启动本机浏览器
 * @param {Array<object>} [o.cookies] 要先种进本机一次性 profile 的 cookie
 *   （恢复登录用，形状同 Storage.setCookies 的条目；带 domain 的按
 *   startCdpCapture 同样映射）。不传则不种。
 * @param {(msg: string) => void} [o.log] 诊断日志
 * @returns {Promise<{result: Promise<{code: string, state: string, redirectUrl: string}>, close: (o?: {keepContext?: boolean}) => Promise<void>, cookies: () => Promise<Array<object>>}>}
 *   result 在抓到 code 时兑现；窗口被关 / 用户拒绝 / 超时会拒绝。
 *   close() 关浏览器 + 删临时 profile（幂等；失败路径也会自动收尾）。
 *   cookies() 读当前 profile 的全部 cookie（登录成功后存恢复材料用）。
 *   keepContext 只对 CDP 有意义：登录成功时保留该账号的隔离上下文。
 */
export async function startLoginCapture({
  authorizeUrl,
  expectedState = "",
  callbackHost = DEFAULT_CALLBACK_HOST,
  timeoutMs = 8 * 60 * 1000,
  headless = false,
  browserPath,
  cdpURL = "",
  cookies,
  log = () => {},
}) {
  if (cdpURL) return startCdpCapture({ cdpURL, authorizeUrl, expectedState, callbackHost, timeoutMs, log });
  const exes = browserCandidates(browserPath);
  // 环境变量指定的浏览器不存在时 candidates() 会静默跳过——至少说一声。
  const envBrowser = process.env.MAGPIE_SENSENOVA_BROWSER;
  if (!browserPath && envBrowser && !installed({ explicit: envBrowser }).length) {
    log(`MAGPIE_SENSENOVA_BROWSER 指定的浏览器不存在，已忽略: ${envBrowser}`);
  }
  if (process.env.__COMPAT_LAYER || process.env.COMPAT_LAYER) {
    log("检测到兼容层变量，浏览器启动时会移除，避免 Edge 重启后丢失调试端口");
  }

  let handle, page, profileDir;
  for (const [idx, browser] of exes.entries()) {
    profileDir = mkdtempSync(join(tmpdir(), "magpie-sensenova-login-"));
    log(headless ? `启动无头登录浏览器: ${browser}` : `打开登录窗口（${browser}）`);
    try {
      handle = await openBrowser({
        browser, profile: profileDir, transport: "port", headless, env: cleanBrowserEnv(process.env),
        args: [
          "--disable-background-networking", "--disable-component-update", "--no-service-autorun",
          "--disable-breakpad", "--no-pings", "--window-size=480,800",
        ],
      });
      page = await handle.page();
      if (cookies?.length) {
        const seed = seedCookies(cookies);
        if (seed.length) await handle.send("Storage.setCookies", { cookies: seed });
      }
      break;
    } catch (error) {
      await handle?.close();
      await removeProfile(profileDir);
      if (idx === exes.length - 1) throw error;
      log(`浏览器 ${browser} 启动失败（${error.message}），尝试备选: ${exes[idx + 1]}`);
    }
  }

  const watch = await captureRedirect(page, { callbackHost, expectedState, timeoutMs, log });
  let closing;
  const close = () => closing ??= (async () => {
    watch.stop();
    // Keep the callback route active until the browser stops, even on cancellation.
    await handle.close();
    if (!(await removeProfile(profileDir))) log(`临时 profile 没能删掉（不影响登录）：${profileDir}`);
  })();
  const result = watch.result.catch(async (error) => {
    await close();
    throw error;
  });
  // The host may abandon the callback when the user cancels sign-in.
  result.catch(() => {});
  void page.goto(authorizeUrl).catch((e) => log("授权页面导航未完成: " + (e?.message ?? e)));
  return { result, close, navigate: page.goto, profileDir, cookies: () => handle.cookies() };
}
