import http from "node:http";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { safeMessage } from "./client.mjs";

const UI = new URL("../page/", import.meta.url);

// A loopback page keeps password entry outside Magpie while returning only the
// same opaque account reference used by the native login form.
export async function browserLogin(connector, { signal, timeoutMs = 300000 } = {}) {
  const nonce = randomBytes(24).toString("hex");
  let origin, resolve, settled = false, handling = false;
  const result = new Promise(yes => { resolve = yes; });
  let timer;
  const finish = value => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    resolve(value);
    server.close();
    server.closeIdleConnections?.();
  };
  const abort = () => finish({ type: "failed", error: "登录已取消" });
  const server = http.createServer(async (request, response) => {
    response.setHeader("cache-control", "no-store");
    response.setHeader("x-content-type-options", "nosniff");
    response.setHeader("referrer-policy", "no-referrer");
    response.setHeader("content-security-policy",
      "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    const send = (status, body) => {
      response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
      response.end(JSON.stringify(body));
    };
    if (request.headers.host !== new URL(origin).host) return send(403, { error: "请求来源无效" });
    const url = new URL(request.url, origin);
    const prefix = `/${nonce}`;
    if (!url.pathname.startsWith(`${prefix}/`)) return send(404, { error: "登录页面已失效" });
    const file = url.pathname.slice(prefix.length + 1);
    if (request.method === "GET" && ["", "login.js", "login.css"].includes(file)) {
      const name = file || "login.html";
      const type = name.endsWith(".js") ? "text/javascript; charset=utf-8"
        : name.endsWith(".css") ? "text/css; charset=utf-8"
        : name.endsWith(".svg") ? "image/svg+xml" : "text/html; charset=utf-8";
      response.writeHead(200, { "content-type": type });
      response.end(await readFile(new URL(name, UI)));
      return;
    }
    if (request.method !== "POST" || file !== "authenticate" || request.headers.origin !== origin ||
        !String(request.headers["content-type"]).startsWith("application/json"))
      return send(403, { error: "只允许本登录页提交" });
    if (settled || handling) return send(409, { error: "正在处理登录，请稍候" });
    handling = true;
    try {
      let text = "";
      for await (const chunk of request) {
        text += chunk;
        if (Buffer.byteLength(text) > 16384) { send(413, { error: "输入过长" }); return; }
      }
      let inputs;
      try { inputs = JSON.parse(text); } catch { return send(400, { error: "输入格式无效" }); }
      text = "";
      if (!inputs.temporary_token && (!inputs.email || !inputs.password))
        return send(400, { error: "请填写邮箱和密码" });
      let auth;
      try { auth = await connector.signIn(inputs, signal, true); }
      finally { inputs.password = ""; inputs.code = ""; inputs.temporary_token = ""; }
      if (auth.twoFactor) return send(200, auth);
      send(200, { success: true, message: "登录和模型同步已完成，可以关闭此页。" });
      finish(auth);
    } catch (error) { send(400, { error: safeMessage(error.message) }); }
    finally { handling = false; }
  });
  server.requestTimeout = 45000;
  server.headersTimeout = 10000;
  await new Promise((yes, no) => { server.once("error", no); server.listen(0, "127.0.0.1", yes); });
  origin = `http://127.0.0.1:${server.address().port}`;
  timer = setTimeout(() => finish({ type: "failed", error: "登录页面已超时，请重新开始登录" }), timeoutMs);
  timer.unref?.();
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  return {
    url: `${origin}/${nonce}/`,
    instructions: "在本地登录页手动输入 Z-API 邮箱和密码。密码只用于本次登录，不保存；令牌和 API Key 使用当前 Windows 用户加密保存。",
    method: "auto",
    async callback(_code, context = {}) {
      context.signal?.addEventListener("abort", abort, { once: true });
      try { return await result; }
      finally { context.signal?.removeEventListener("abort", abort); }
    },
    close: abort,
  };
}
