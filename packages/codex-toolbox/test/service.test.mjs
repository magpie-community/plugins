import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(HERE, "..");
const read = (rel) => fs.readFileSync(path.join(PKG, rel), "utf8");
const pkg = JSON.parse(read("package.json"));

const { daemonListening, daemonStatus } = await import("../lib/chatgpt-compat.mjs");
const { evictStalePanelProcesses, uiServiceStatus, PANEL_PORT, portAlive } = await import("../lib/ui-service.mjs");

// 一个几乎不可能被占用的高位端口，用来验证「端口没人监听」这一侧
const CLOSED_PORT = 59;

test("心跳新鲜但端口没人监听时不算在跑（daemonListening 只认端口占用者）", () => {
  assert.equal(daemonListening(CLOSED_PORT), false);
  const status = daemonStatus();
  assert.equal(typeof status.listening, "boolean");
  assert.equal(status.listening, daemonListening(status.port));
  // running 必须是「心跳 + 端口」同时成立，不能只看心跳
  assert.equal(status.running, status.listening, "running 与 listening 不一致说明又只看心跳了");
});

test("面板端口与 package.json 的选项一致", () => {
  assert.equal(PANEL_PORT, pkg.magpie.options.port);
  const status = uiServiceStatus();
  assert.equal(status.port, PANEL_PORT);
  assert.match(status.entry, /index\.mjs$/);
});

test("旧版本常驻进程可被识别（dryRun 不杀进程）", () => {
  const result = evictStalePanelProcesses({ dryRun: true });
  assert.ok(Array.isArray(result.matched), "matched 必须是数组");
  assert.deepEqual(result.killed, [], "dryRun 不能真的杀");
  for (const pid of result.matched) assert.ok(Number.isInteger(pid) && pid > 0);
});

test("不再创建/启动脱离 magpie 生命周期的面板计划任务（卸载后才不会留进程）", () => {
  const code = read("lib/ui-service.mjs");
  assert.doesNotMatch(code, /["']\/Create["']/, "ensureUiService 不该再创建计划任务");
  assert.doesNotMatch(code, /["']\/Run["']/, "ensureUiService 不该再启动计划任务");
  // 但必须保留清理旧任务的路径
  assert.match(code, /["']\/Delete["']/, "要保留删除旧任务的能力");
});

test("端口探测对关闭的端口返回 false（供 evict 后等待端口松手使用）", async () => {
  assert.equal(await portAlive(CLOSED_PORT), false);
});