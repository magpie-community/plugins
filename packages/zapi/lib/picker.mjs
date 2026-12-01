import http from "node:http";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { safeMessage } from "./client.mjs";

const UI = new URL("../page/", import.meta.url);

// Magpie native options are capped, so a per-account local page handles all
// models without exposing another account's identity or credentials.
export async function openModelPicker(connector, ref, accountLabel, { signal, timeoutMs = 300000 } = {}) {
  const nonce = randomBytes(24).toString("hex");
  let origin, resolve, settled = false, saving = false;
  const result = new Promise(yes => { resolve = yes; });
  let timer;
  const inventory = await connector.modelSelection(ref);
  const finish = value => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    resolve(value);
    server.close();
    server.closeIdleConnections?.();
  };
  const abort = () => finish({ type: "failed", error: "模型快选已取消" });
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
    if (!url.pathname.startsWith(`${prefix}/`)) return send(404, { error: "模型快选页面已失效" });
    const file = url.pathname.slice(prefix.length + 1);
    if (request.method === "GET" && ["", "picker.js", "picker.css"].includes(file)) {
      const name = file || "picker.html";
      response.writeHead(200, { "content-type": name.endsWith(".js") ? "text/javascript; charset=utf-8"
        : name.endsWith(".css") ? "text/css; charset=utf-8" : "text/html; charset=utf-8" });
      response.end(await readFile(new URL(name, UI)));
      return;
    }
    if (request.method === "GET" && file === "inventory") {
      const names = new Map(inventory.models.map(model => [model.id, model.name]));
      return send(200, {
        account: accountLabel,
        selected: inventory.selected,
        models: [...new Set(inventory.selected ?? [])].map(id => ({ id, name: names.get(id) || id }))
          .concat(inventory.models.filter(model => !(inventory.selected ?? []).includes(model.id))),
      });
    }
    if (request.method !== "POST" || file !== "selection" || request.headers.origin !== origin ||
        !String(request.headers["content-type"]).startsWith("application/json"))
      return send(403, { error: "只允许本页面提交选择" });
    if (settled || saving) return send(409, { error: "正在保存模型选择，请稍候" });
    saving = true;
    try {
      let text = "";
      for await (const chunk of request) {
        text += chunk;
        if (Buffer.byteLength(text) > 131072) { send(413, { error: "选择内容过长" }); return; }
      }
      let inputs;
      try { inputs = JSON.parse(text); } catch { return send(400, { error: "选择格式无效" }); }
      if (inputs.selection !== null && !Array.isArray(inputs.selection))
        return send(400, { error: "请选择模型或恢复全部模型" });
      if (inputs.selection === null && !Array.isArray(inventory.selected))
        return send(400, { error: "当前没有自定义选择，无需恢复全部模型" });
      const auth = await connector.saveSelection(ref, inputs.selection, inventory.selected, signal);
      send(200, {
        success: true,
        message: inputs.selection === null ? "已恢复该账号的全部模型，可以关闭此页。"
          : `已保留 ${inputs.selection.length} 个模型，可以关闭此页。`,
      });
      finish(auth);
    } catch (error) { send(400, { error: safeMessage(error.message) }); }
    finally { saving = false; }
  });
  server.requestTimeout = 45000;
  server.headersTimeout = 10000;
  await new Promise((yes, no) => { server.once("error", no); server.listen(0, "127.0.0.1", yes); });
  origin = `http://127.0.0.1:${server.address().port}`;
  timer = setTimeout(() => finish({ type: "failed", error: "模型快选页面已超时，请重新打开" }), timeoutMs);
  timer.unref?.();
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  return {
    url: `${origin}/${nonce}/`,
    instructions: `在本地页面为 ${accountLabel} 快速勾选或恢复模型；其他账号不受影响。`,
    method: "auto",
    async callback(_code, context = {}) {
      context.signal?.addEventListener("abort", abort, { once: true });
      try { return await result; }
      finally { context.signal?.removeEventListener("abort", abort); }
    },
    close: abort,
  };
}
