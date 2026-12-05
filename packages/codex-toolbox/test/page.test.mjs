import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(HERE, "..");
const read = (rel) => fs.readFileSync(path.join(PKG, rel), "utf8");
const pkg = JSON.parse(read("package.json"));

test("package.json 是 magpie page 插件形态", () => {
  assert.match(pkg.name, /^@magpie-community\/page-[a-z0-9-]+$/);
  assert.equal(pkg.type, "module");
  assert.equal(pkg.main, "./index.mjs");
  assert.equal(pkg.magpie.page.file, "page/index.html");
  assert.ok(fs.existsSync(path.join(PKG, pkg.magpie.page.file)), "page file 必须存在");
  // 页面靠本地服务出界面，端口在 page.service 与 options 里必须一致
  assert.equal(typeof pkg.magpie.page.service.port, "number");
  assert.equal(pkg.magpie.page.service.port, pkg.magpie.options.port);
  assert.equal(pkg.magpie.page.service.option, "port");
});

test("permissions 只声明页面真正读的东西（本页不读任何数据 => 空）", () => {
  assert.ok(Array.isArray(pkg.magpie.permissions));
  assert.deepEqual(pkg.magpie.permissions, []);
});

test("页面没有内联脚本，只加载 bridge.js 与本地脚本", () => {
  const html = read(pkg.magpie.page.file);
  // 不允许 <script> 里直接写代码（沙箱 page 的约定）
  const inline = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
    .filter(([, attrs, body]) => !/\bsrc\s*=/.test(attrs) && body.trim() !== "");
  assert.equal(inline.length, 0, "发现内联脚本：" + inline.map((m) => m[2].slice(0, 40)).join(" | "));
  // 外链脚本只能是 bridge 或本地相对路径
  const srcs = [...html.matchAll(/<script\b[^>]*\bsrc\s*=\s*"([^"]+)"/gi)].map((m) => m[1]);
  assert.ok(srcs.includes("_magpie/bridge.js"), "必须通过 _magpie/bridge.js 与 magpie 通信");
  for (const s of srcs) {
    assert.ok(s.startsWith("_magpie/") || !/^[a-z]+:\/\//i.test(s), "外链脚本不能指向外部地址：" + s);
  }
});

test("页面脚本不发起网络请求（沙箱 connect-src 'none'）", () => {
  const files = fs.readdirSync(path.join(PKG, "page")).filter((f) => /\.(js|mjs)$/.test(f));
  assert.ok(files.length > 0, "page 目录里应有脚本");
  const banned = [
    [/\bfetch\s*\(/, "fetch("],
    [/\bXMLHttpRequest\b/, "XMLHttpRequest"],
    [/\bWebSocket\b/, "WebSocket"],
    [/\bEventSource\b/, "EventSource"],
    [/navigator\s*\.\s*sendBeacon/, "navigator.sendBeacon"],
  ];
  for (const f of files) {
    const code = read(path.join("page", f));
    for (const [re, name] of banned) {
      assert.ok(!re.test(code), `${f} 里出现了 ${name}，与沙箱 no-network 约定冲突`);
    }
  }
});

test("入口文件只导出插件对象：不许有裸函数导出（每个导出函数都会被当成插件调用）", () => {
  const code = read("index.mjs");
  const exports = [...code.matchAll(/^export\s+(?:async\s+)?(function|const|let|var|class)\s+([A-Za-z0-9_$]+)/gm)];
  const fnExports = exports.filter(([, kind]) => kind === "function");
  assert.equal(fnExports.length, 0, "裸函数导出：" + fnExports.map((m) => m[2]).join(", "));
  // 测试要用的工具必须挂在 _internal 上
  const named = exports.map((m) => m[2]);
  assert.deepEqual(named, ["_internal"], "具名导出只应有 _internal，实际：" + named.join(", "));
  assert.match(code, /^export default\s*\{/m, "必须有 export default { id, server }");
  assert.match(code, /\bid\s*:\s*"codex-toolbox"/);
  assert.match(code, /\bserver\s*:\s*async\s*\(/);
});

test("端口契约：插件选项优先，非法值回落 package.json 的默认端口", async () => {
  const { _internal } = await import("../index.mjs");
  const fallback = pkg.magpie.options.port;
  assert.equal(_internal.resolvePort(undefined), fallback);
  assert.equal(_internal.resolvePort({}), fallback);
  assert.equal(_internal.resolvePort({ port: 4499 }), 4499);
  assert.equal(_internal.resolvePort({ port: "4500" }), 4500);
  for (const bad of [0, -1, 70000, "abc", NaN, null]) {
    assert.equal(_internal.resolvePort({ port: bad }), fallback, "非法端口应回落：" + String(bad));
  }
});

test("带路页读插件选项里的端口，不写死端口", () => {
  const code = read(path.join("page", "boot.js"));
  assert.match(code, /magpie\??\.options\??\.get/, "必须从 magpie 的 options 读端口");
  assert.match(code, /magpie\??\.service/, "magpie web 时要走 service 转发");
  // 导航目标必须由变量拼出来；写死的 127.0.0.1:4399 说明端口没跟着选项走
  assert.doesNotMatch(code, /location\.replace\(\s*["']http:\/\/127\.0\.0\.1:\d+\//, "跳转地址不能写死端口");
});
